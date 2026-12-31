import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolveGitDiff } from "../../src/explorer/diff.js";
import { findingsFileSchema } from "../../src/findings/schema.js";
import { runAgainst, TEST_BROWSER } from "../helpers/run.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function mcpJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const block = (result.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text");
  return JSON.parse(block?.text ?? "{}") as Record<string, unknown>;
}

describe("diff-aware route prioritization", () => {
  let server: Server;
  let baseUrl: string;
  let diffRepo: string;
  let hideLandingSignup = false;
  let redirectLanding = false;
  let gatedSingleLoad = false;
  let gatedLoads = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const reqPath = (req.url ?? "/").split("?")[0];
      if (reqPath === "/api/billing-summary") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end('{"error":"Billing summary crashed"}');
        return;
      }
      if (reqPath === "/signup" && req.method === "POST") {
        res.writeHead(303, {
          location: "/dashboard",
          "set-cookie": "bma_diff_sid=ok; Path=/; HttpOnly; SameSite=Lax",
        });
        res.end();
        return;
      }
      if (reqPath === "/gated-settings") {
        const signedIn = (req.headers.cookie ?? "").includes("bma_diff_sid=ok");
        const expiredOnMobile = gatedSingleLoad && gatedLoads >= 1;
        if (!signedIn || expiredOnMobile) {
          res.writeHead(302, { location: "/login" });
          res.end();
          return;
        }
        gatedLoads += 1;
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><head><title>Gated Settings</title></head><body>
          <h1>Gated Settings</h1>
          <script>fetch("/api/billing-summary");</script>
        </body></html>`);
        return;
      }
      if (reqPath === "/login" && req.method === "POST") {
        res.writeHead(401, { "content-type": "text/html" });
        res.end("<!doctype html><html><head><title>Sign in</title></head><body><h1>Invalid credentials</h1></body></html>");
        return;
      }
      if (reqPath === "/login") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><head><title>Sign in</title></head><body>
          <h1>Sign in</h1>
          <a href="/signup">Create an account</a>
          <form method="post" action="/login">
            <label for="lemail">Email</label>
            <input id="lemail" name="email" type="email" required />
            <label for="lpass">Password</label>
            <input id="lpass" name="password" type="password" required />
            <button type="submit">Sign in</button>
          </form>
        </body></html>`);
        return;
      }
      if (reqPath === "/settings/billing") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><body>
          <h1>Billing</h1>
          <div style="width:1200px">Wide billing table</div>
          <script>fetch("/api/billing-summary");</script>
        </body></html>`);
        return;
      }
      if (reqPath === "/settings") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><body>
          <h1>Settings</h1>
          <a href="/settings/billing">Billing</a>
        </body></html>`);
        return;
      }
      if (reqPath === "/signup") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><body>
          <h1>Sign up</h1>
          <form method="post" action="/signup">
            <label for="email">Email</label>
            <input id="email" name="email" type="email" required />
            <label for="password">Password</label>
            <input id="password" name="password" type="password" required />
            <button type="submit">Create account</button>
          </form>
        </body></html>`);
        return;
      }
      if (reqPath === "/pricing") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><head><title>Pricing</title></head><body>
          <h1>Pricing</h1>
          <a href="/signup">Sign up</a>
        </body></html>`);
        return;
      }
      if (reqPath === "/" && redirectLanding) {
        const signedIn = (req.headers.cookie ?? "").includes("bma_diff_sid=ok");
        res.writeHead(302, { location: signedIn ? "/dashboard" : "/pricing" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><head><title>Home</title></head><body>
        <h1>Home</h1>
        <nav>
          ${hideLandingSignup ? "" : '<a href="/signup">Sign up</a><a href="/login">Log in</a>'}
          <a href="/dashboard">Dashboard</a>
          <a href="/projects">Projects</a>
          <a href="/team">Team</a>
          <a href="/about">About</a>
          <a href="/contact">Contact</a>
          <a href="/help">Help</a>
          <a href="/status">Status</a>
          <a href="/gated-settings">Gated Settings</a>
        </nav>
        <footer><a href="/settings">Settings</a></footer>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;

    diffRepo = mkdtempSync(path.join(os.tmpdir(), "bma-diff-browser-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: diffRepo,
        stdio: "ignore",
        env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
      });
    git("init", "-q", "-b", "main");
    mkdirSync(path.join(diffRepo, "app", "dashboard"), { recursive: true });
    writeFileSync(path.join(diffRepo, "app", "dashboard", "page.tsx"), "export default function Dashboard() {}\n");
    git("add", ".");
    git("commit", "-q", "--no-gpg-sign", "-m", "Initial commit");

    mkdirSync(path.join(diffRepo, "app", "settings", "billing"), { recursive: true });
    writeFileSync(path.join(diffRepo, "app", "settings", "billing", "page.tsx"), "export default function Billing() {}\n");
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("reaches a deep changed route and its mobile check within a tight page budget, unlike default order", async () => {
    const defaultRun = await runAgainst(baseUrl, { maxPages: 5, viewport: "desktop" });
    const defaultParsed = findingsFileSchema.parse(JSON.parse(readFileSync(defaultRun.paths.findings, "utf8")));
    expect(defaultParsed.pages.some((page) => page.route === "/settings/billing")).toBe(false);
    expect(defaultParsed.summary.prioritizedRoutes).toBeUndefined();

    const diff = resolveGitDiff(true, diffRepo);
    expect(diff.routes.map((route) => route.pattern)).toEqual(["/settings/billing"]);

    const tightDiffRun = await runAgainst(baseUrl, {
      maxPages: 5,
      viewport: "desktop",
      changedRoutes: diff.routes,
    });
    const tightDiffParsed = findingsFileSchema.parse(JSON.parse(readFileSync(tightDiffRun.paths.findings, "utf8")));
    expect(tightDiffParsed.summary.prioritizedRoutes).toEqual(["/settings/billing"]);
    expect(tightDiffParsed.pages.some((page) => page.route === "/settings/billing" && page.viewport === "desktop")).toBe(true);
    expect(tightDiffParsed.findings.some((finding) => finding.status === "confirmed" && finding.evidence.summary.includes("/api/billing-summary"))).toBe(true);

    // With 8 desktop pages against the 6-page mobile subset cap, /settings/billing still wins mobile contention.
    const mobileDiffRun = await runAgainst(baseUrl, {
      maxPages: 8,
      viewport: "both",
      changedRoutes: diff.routes,
    });
    const mobileDiffParsed = findingsFileSchema.parse(JSON.parse(readFileSync(mobileDiffRun.paths.findings, "utf8")));
    expect(mobileDiffParsed.pages.filter((page) => page.viewport === "desktop").length).toBeGreaterThan(6);
    expect(mobileDiffParsed.pages.some((page) => page.route === "/settings/billing" && page.viewport === "mobile")).toBe(true);
  });

  it("requeues pre-signup changed routes ahead of untouched nav links once signup completes", async () => {
    // Landing does NOT link to /signup directly: /gated-settings redirects to /login -> /signup.
    // After desktop signup, /gated-settings is requeued at authenticated changed priority (0.5) ahead of untouched nav links.
    hideLandingSignup = true;
    try {
      const gatedChanged = [{ pattern: "/gated-settings", segments: ["gated-settings"], prefix: false }];
      const postSignupRun = await runAgainst(baseUrl, {
        maxPages: 4,
        viewport: "desktop",
        allowWrites: true,
        changedRoutes: gatedChanged,
      });
      const postSignupParsed = findingsFileSchema.parse(JSON.parse(readFileSync(postSignupRun.paths.findings, "utf8")));
      const desktopGated = postSignupParsed.pages.filter((page) => page.route === "/gated-settings" && page.viewport === "desktop");
      expect(desktopGated.some((page) => !page.redirectedTo)).toBe(true);
      expect(postSignupParsed.pages.some((page) => page.route === "/projects" && page.viewport === "desktop")).toBe(false);
    } finally {
      hideLandingSignup = false;
    }
  });

  it("skips misattributed mobile redirects when a desktop-loaded gated page redirects to /login on mobile", async () => {
    const gatedChanged = [{ pattern: "/gated-settings", segments: ["gated-settings"], prefix: false }];
    const authDir = mkdtempSync(path.join(os.tmpdir(), "bma-diff-auth-"));
    const authFile = path.join(authDir, "auth.json");
    writeFileSync(
      authFile,
      JSON.stringify({
        cookies: [{ name: "bma_diff_sid", value: "ok", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }],
        origins: [],
      }),
    );
    gatedSingleLoad = true;
    gatedLoads = 0;
    try {
      const mobileRedirectRun = await runAgainst(baseUrl, {
        maxPages: 2,
        viewport: "both",
        storageStatePath: authFile,
        changedRoutes: gatedChanged,
      });
      const mobileRedirectParsed = findingsFileSchema.parse(JSON.parse(readFileSync(mobileRedirectRun.paths.findings, "utf8")));
      expect(mobileRedirectParsed.pages.some((page) => page.route === "/gated-settings" && page.viewport === "desktop" && !page.redirectedTo)).toBe(true);
      expect(mobileRedirectParsed.pages.some((page) => page.route === "/" && page.viewport === "mobile")).toBe(true);
      expect(mobileRedirectParsed.pages.some((page) => page.route === "/gated-settings" && page.viewport === "mobile")).toBe(false);
    } finally {
      gatedSingleLoad = false;
      gatedLoads = 0;
    }
  });

  it("keeps changed landing redirects at low requeue priority so /dashboard gets its own desktop and mobile record", async () => {
    redirectLanding = true;
    try {
      const bothChanged = [
        { pattern: "/", segments: [], prefix: false },
        { pattern: "/dashboard", segments: ["dashboard"], prefix: false },
      ];
      const run = await runAgainst(baseUrl, {
        maxPages: 5,
        viewport: "both",
        allowWrites: true,
        changedRoutes: bothChanged,
      });
      const parsed = findingsFileSchema.parse(JSON.parse(readFileSync(run.paths.findings, "utf8")));
      expect(parsed.pages.some((page) => page.route === "/dashboard" && page.viewport === "desktop" && !page.redirectedTo)).toBe(true);
      expect(parsed.pages.some((page) => page.route === "/dashboard" && page.viewport === "mobile")).toBe(true);
    } finally {
      redirectLanding = false;
    }
  });

  it("wires MCP run_test diff parameter and returns prioritized_routes", async () => {
    const mcpOut = mkdtempSync(path.join(os.tmpdir(), "bma-diff-mcp-"));
    const client = new Client({ name: "diff-mcp-test", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        path.join(root, "node_modules", "tsx", "dist", "cli.mjs"),
        path.join(root, "src", "cli", "index.ts"),
        "mcp",
        "--url",
        baseUrl,
        "--browser",
        TEST_BROWSER,
        "--out",
        mcpOut,
      ],
      cwd: diffRepo,
      stderr: "pipe",
    });
    await client.connect(transport);
    try {
      const result = mcpJson(
        await client.callTool({ name: "run_test", arguments: { max_pages: 5, max_actions: 20, diff: "auto" } }, undefined, { timeout: 60_000 }),
      );
      expect(result.prioritized_routes).toEqual(["/settings/billing"]);
      const findings = result.findings as Array<{ status: string; title: string }>;
      expect(findings.some((finding) => finding.status === "confirmed" && finding.title.includes("/api/billing-summary"))).toBe(true);
    } finally {
      await client.close();
    }
  });
});
