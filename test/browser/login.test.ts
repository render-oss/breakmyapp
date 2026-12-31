import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { captureLoginSession, DEFAULT_AUTH_FILE } from "../../src/core/auth.js";
import { runTest } from "../../src/core/run.js";
import { findingsFileSchema } from "../../src/findings/schema.js";
import { verifyFinding } from "../../src/findings/verify.js";
import { runAgainst, TEST_BROWSER } from "../helpers/run.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function mcpJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const block = (result.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text");
  return JSON.parse(block?.text ?? "{}") as Record<string, unknown>;
}

describe("interactive login, MCP --auth, and expired-session guidance", () => {
  let server: Server;
  let port: number;
  let baseUrl: string;
  let authMode: "valid" | "redirect_login" | "api_401" | "doc_403" = "valid";
  let reportFixed = false;
  let resetFixed = false;
  let signupFixed = false;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const hasCookie = (req.headers.cookie ?? "").includes("bma_sid=live-token");
      const reqPath = (req.url ?? "/").split("?")[0];
      if (reqPath === "/login" && req.method === "POST") {
        res.writeHead(303, {
          location: "/dashboard",
          "set-cookie": "bma_sid=live-token; Path=/; HttpOnly; SameSite=Lax",
        });
        res.end();
        return;
      }
      if (reqPath === "/login" && hasCookie && authMode === "valid") {
        res.writeHead(302, { location: "/dashboard" });
        res.end();
        return;
      }
      if (reqPath === "/password/reset" && req.method === "POST") {
        if (resetFixed) {
          res.writeHead(303, { location: "/login" });
          res.end();
          return;
        }
        res.writeHead(500, { "content-type": "text/html" });
        res.end("<!doctype html><html><body><h1>Reset crashed</h1></body></html>");
        return;
      }
      if (reqPath === "/password/reset") {
        // Signed-out GET to the POST target redirects to /login (tests Path B).
        res.writeHead(302, { location: "/login" });
        res.end();
        return;
      }
      if (reqPath === "/forgot-password") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><body>
          <h1>Forgot password</h1>
          <form method="post" action="/password/reset">
            <label for="reset-email">Email</label>
            <input id="reset-email" name="email" type="email" required />
            <button type="submit">Send reset</button>
          </form>
        </body></html>`);
        return;
      }
      if (reqPath === "/signup" && req.method === "POST") {
        let body = "";
        req.on("data", (chunk) => {
          body += String(chunk);
        });
        req.on("end", () => {
          const email = new URLSearchParams(body).get("email") ?? "";
          if (signupFixed && !email.includes("@")) {
            res.writeHead(400, { "content-type": "text/html" });
            res.end(`<!doctype html><html><body>
              <h1>Sign up</h1>
              <p role="alert">Enter a valid email address.</p>
              <form method="post" action="/signup" novalidate>
                <label for="su-email">Email</label>
                <input id="su-email" name="email" type="email" required />
                <label for="su-pass">Password</label>
                <input id="su-pass" name="password" type="password" required />
                <button type="submit">Create account</button>
              </form>
            </body></html>`);
            return;
          }
          res.writeHead(303, { location: "/welcome" });
          res.end();
        });
        return;
      }
      if (reqPath === "/signup") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><body>
          <h1>Sign up</h1>
          <form method="post" action="/signup" novalidate>
            <label for="su-email">Email</label>
            <input id="su-email" name="email" type="email" required />
            <label for="su-pass">Password</label>
            <input id="su-pass" name="password" type="password" required />
            <button type="submit">Create account</button>
          </form>
        </body></html>`);
        return;
      }
      if (reqPath === "/welcome") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<!doctype html><html><body><h1>Welcome aboard</h1></body></html>");
        return;
      }
      if (reqPath === "/public") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><body>
          <h1>Welcome</h1>
          <a href="/dashboard">Open dashboard</a>
        </body></html>`);
        return;
      }
      if (reqPath === "/avatar.png") {
        res.writeHead(401, { "content-type": "text/plain" });
        res.end("Unauthorized image");
        return;
      }
      if (reqPath === "/api/report") {
        if (!hasCookie || authMode === "api_401") {
          res.writeHead(401, { "content-type": "application/json" });
          res.end('{"error":"Unauthorized"}');
          return;
        }
        res.writeHead(reportFixed ? 200 : 500, { "content-type": "application/json" });
        res.end(reportFixed ? '{"ok":true}' : '{"error":"Report query crashed"}');
        return;
      }
      if (reqPath === "/") {
        if (hasCookie && authMode !== "redirect_login") {
          res.writeHead(302, { location: "/dashboard" });
          res.end();
          return;
        }
        res.writeHead(302, { location: "/login?return_to=%2F&token=secret_redirect_tok_777" });
        res.end();
        return;
      }
      if (reqPath === "/dashboard") {
        if (authMode === "doc_403") {
          res.writeHead(403, { "content-type": "text/html" });
          res.end("<!doctype html><html><body><h1>Forbidden</h1></body></html>");
          return;
        }
        if (!hasCookie || authMode === "redirect_login") {
          res.writeHead(302, { location: "/login?return_to=%2Fdashboard&token=secret_redirect_tok_777" });
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><body>
          <h1>Dashboard</h1>
          <img src="/avatar.png" alt="avatar" />
          <script>
            localStorage.setItem("workspace", "alpha");
            fetch("/api/report");
          </script>
        </body></html>`);
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><body>
        <h1>Sign in</h1>
        <form method="post" action="/login">
          <label for="email">Email</label>
          <input id="email" name="email" type="email" required />
          <label for="password">Password</label>
          <input id="password" name="password" type="password" required />
          <button type="submit">Sign in</button>
        </form>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    authMode = "valid";
    reportFixed = false;
    resetFixed = false;
    signupFixed = false;
  });

  function writeValidAuthFile(): { repo: string; authFile: string } {
    const repo = mkdtempSync(path.join(os.tmpdir(), "bma-login-auth-"));
    const authFile = path.join(repo, DEFAULT_AUTH_FILE);
    mkdirSync(path.dirname(authFile), { recursive: true });
    writeFileSync(
      authFile,
      JSON.stringify({
        cookies: [{ name: "bma_sid", value: "live-token", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }],
        origins: [{ origin: baseUrl, localStorage: [{ name: "workspace", value: "alpha" }] }],
      }),
      { mode: 0o600 },
    );
    return { repo, authFile };
  }

  it("atomically captures 0600 auth.json on window close, writes .breakmyapp/.gitignore, and leaves existing files intact on cancel or disconnect", async () => {
    const repo = mkdtempSync(path.join(os.tmpdir(), "bma-login-capture-"));
    execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
    const authPath = path.join(repo, DEFAULT_AUTH_FILE);
    mkdirSync(path.dirname(authPath), { recursive: true });
    const sentinel = '{"sentinel":true}\n';
    writeFileSync(authPath, sentinel, { mode: 0o644 });
    chmodSync(authPath, 0o644);

    const cancelled = await captureLoginSession({
      targetUrl: `${baseUrl}/login`,
      outFile: DEFAULT_AUTH_FILE,
      cwd: repo,
      browser: TEST_BROWSER,
      headed: false,
      waitForDone: async () => "cancel",
    });
    expect(cancelled.cancelled).toBe(true);
    expect(readFileSync(authPath, "utf8")).toBe(sentinel);

    await expect(
      captureLoginSession({
        targetUrl: `${baseUrl}/login`,
        outFile: DEFAULT_AUTH_FILE,
        cwd: repo,
        browser: TEST_BROWSER,
        headed: false,
        waitForDone: async () => "disconnect",
      }),
    ).rejects.toThrow(/disconnected/);
    expect(readFileSync(authPath, "utf8")).toBe(sentinel);

    const saved = await captureLoginSession({
      targetUrl: `${baseUrl}/login`,
      outFile: DEFAULT_AUTH_FILE,
      cwd: repo,
      browser: TEST_BROWSER,
      headed: false,
      waitForDone: async ({ page }) => {
        await page.fill("#email", "user@example.com");
        await page.fill("#password", "secret-pass");
        await Promise.all([page.waitForURL("**/dashboard"), page.click('button[type="submit"]')]);
        await page.waitForFunction(() => localStorage.getItem("workspace") === "alpha");
        await page.close();
        return "window_close";
      },
    });
    expect(saved.cancelled).toBe(false);
    if (saved.cancelled) return;
    expect(saved.cookies).toBeGreaterThanOrEqual(1);
    expect(saved.origins).toBe(1);
    expect(saved.gitignored).toBe(true);
    expect(statSync(saved.file).mode & 0o777).toBe(0o600);
    expect(readFileSync(path.join(repo, ".breakmyapp", ".gitignore"), "utf8")).toContain("/auth.json");
  });

  it("distinguishes normal redirects, unrelated 401s, fixed submits landing on /login, and signed-in /login->/dashboard expiry without leaking query tokens", async () => {
    const { authFile } = writeValidAuthFile();

    // Valid authenticated run with unrelated /avatar.png 401 emits zero auth warnings.
    const validWarnings: string[] = [];
    await runTest(
      {
        targetUrl: `${baseUrl}/dashboard`,
        origin: baseUrl,
        maxPages: 1,
        maxActions: 2,
        maxDepth: 1,
        timeoutMs: 30_000,
        viewport: "desktop",
        storageStatePath: authFile,
        outDir: mkdtempSync(path.join(os.tmpdir(), "bma-valid-run-")),
        headed: false,
        allowWrites: false,
        allowDeletes: false,
        verbose: false,
        json: false,
        footer: false,
        ignore: [],
        browser: TEST_BROWSER,
      },
      {
        output: {
          header: () => undefined,
          page: () => undefined,
          finding: () => undefined,
          info: () => undefined,
          warn: (msg) => validWarnings.push(msg),
          done: () => undefined,
          summary: () => undefined,
        },
      },
    );
    expect(validWarnings.some((msg) => msg.includes("appears signed out or expired"))).toBe(false);

    // Crawl starting on /login while signed in redirects to /dashboard and records reproduction.firstNavLanded = /dashboard.
    const loginRun = await runAgainst(`${baseUrl}/login`, {
      storageStatePath: authFile,
      viewport: "desktop",
      maxPages: 1,
    });
    const loginParsed = findingsFileSchema.parse(JSON.parse(readFileSync(loginRun.paths.findings, "utf8")));
    const loginRedirectBug = loginParsed.findings.find((finding) => finding.status === "confirmed" && finding.evidence.summary.includes("/api/report"));
    expect(loginRedirectBug?.url).toBe(`${baseUrl}/login`);
    expect(loginRedirectBug?.reproduction.firstNavLanded).toBe(`${baseUrl}/dashboard`);

    // Normal / -> /dashboard redirect + unrelated /avatar.png 401 verifies cleanly broken -> fixed.
    const run = await runAgainst(`${baseUrl}/`, {
      storageStatePath: authFile,
      viewport: "desktop",
      maxPages: 2,
    });
    const parsed = findingsFileSchema.parse(JSON.parse(readFileSync(run.paths.findings, "utf8")));
    const reportBug = parsed.findings.find((finding) => finding.status === "confirmed" && finding.evidence.summary.includes("/api/report"))!;
    expect((await verifyFinding(reportBug, run.dir, { storageStatePath: authFile })).status).toBe("broken");
    reportFixed = true;
    expect((await verifyFinding(reportBug, run.dir, { storageStatePath: authFile })).status).toBe("fixed");
    reportFixed = false;

    // Checked API 401 -> steps_failed (not broken); landing doc 403 -> steps_failed (not fixed).
    authMode = "api_401";
    const apiDenied = await verifyFinding(reportBug, run.dir, { storageStatePath: authFile });
    expect(apiDenied.status).toBe("steps_failed");
    expect(apiDenied.message).toContain("HTTP 401");

    authMode = "doc_403";
    const docDenied = await verifyFinding(reportBug, run.dir, { storageStatePath: authFile });
    expect(docDenied.status).toBe("steps_failed");
    expect(docDenied.message).toContain("HTTP 403");

    // Expired session: /login stays on /login (detected via reproduction.firstNavLanded), /dashboard redirects to /login with redacted token, and multi-step click -> /login returns steps_failed.
    authMode = "redirect_login";
    const expiredLoginFinding = await verifyFinding(loginRedirectBug!, loginRun.dir, { storageStatePath: authFile });
    expect(expiredLoginFinding.status).toBe("steps_failed");
    expect(expiredLoginFinding.message).toContain("stayed on a sign-in form");

    const redirectDenied = await verifyFinding(reportBug, run.dir, { storageStatePath: authFile });
    expect(redirectDenied.status).toBe("steps_failed");
    expect(redirectDenied.message).not.toContain("secret_redirect_tok_777");

    const hiddenBug = {
      ...reportBug,
      id: "BMA-0099",
      assertion: { kind: "element_state" as const, target: { role: "heading", name: "Dashboard" }, value: "hidden" },
    };
    expect((await verifyFinding(hiddenBug, run.dir, { storageStatePath: authFile })).status).toBe("steps_failed");

    const multiStepFinding = {
      ...reportBug,
      id: "BMA-0100",
      url: `${baseUrl}/dashboard`,
      steps: [
        { kind: "navigate" as const, url: `${baseUrl}/public`, description: "/public" },
        { kind: "click" as const, locator: { role: "link", name: "Open dashboard" }, description: 'click "Open dashboard"' },
      ],
    };
    expect((await verifyFinding(multiStepFinding, run.dir, { storageStatePath: authFile })).status).toBe("steps_failed");
  });

  it("verifies fixed form submits whose broken replay ended on another route without false expired-session errors", async () => {
    const { authFile } = writeValidAuthFile();

    // Real crawler run on /forgot-password -> POST /password/reset (500 when broken, redirects to /login when fixed,
    // while signed-out GET /password/reset also redirects to /login): verifies as fixed (not expired session).
    const resetRun = await runAgainst(`${baseUrl}/forgot-password`, {
      storageStatePath: authFile,
      viewport: "desktop",
      maxPages: 1,
      allowWrites: true,
    });
    const resetParsed = findingsFileSchema.parse(JSON.parse(readFileSync(resetRun.paths.findings, "utf8")));
    const resetFinding = resetParsed.findings.find((finding) => finding.status === "confirmed" && finding.evidence.summary.includes("/password/reset"));
    expect(resetFinding?.reproduction.firstNavLanded).toBe(`${baseUrl}/forgot-password`);
    resetFixed = true;
    const resetVerified = await verifyFinding(resetFinding!, resetRun.dir, { storageStatePath: authFile, writes: { allowWrites: true, writeOrigins: [] } });
    expect(resetVerified.status).toBe("fixed");
    expect(resetVerified.exitCode).toBe(0);

    // Real crawler run on /signup invalid-email bug (redirects to /welcome when broken, stays on 1-password /signup when fixed):
    // verifies as fixed (not "stayed on a sign-in form").
    const signupRun = await runAgainst(`${baseUrl}/signup`, {
      storageStatePath: authFile,
      viewport: "desktop",
      maxPages: 1,
      allowWrites: true,
    });
    const signupParsed = findingsFileSchema.parse(JSON.parse(readFileSync(signupRun.paths.findings, "utf8")));
    const signupFinding = signupParsed.findings.find((finding) => finding.status === "confirmed" && finding.url === `${baseUrl}/signup`);
    expect(signupFinding?.reproduction.firstNavLanded).toBe(`${baseUrl}/signup`);
    signupFixed = true;
    const signupVerified = await verifyFinding(signupFinding!, signupRun.dir, { storageStatePath: authFile, writes: { allowWrites: true, writeOrigins: [] } });
    expect(signupVerified.status).toBe("fixed");
    expect(signupVerified.exitCode).toBe(0);
  });

  it("wires MCP --auth with schemeless --url, passes auth to verify_finding, enforces pinning, and surfaces redacted auth_warnings", async () => {
    const { authFile } = writeValidAuthFile();
    const mcpOut = mkdtempSync(path.join(os.tmpdir(), "bma-mcp-auth-"));
    const client = new Client({ name: "auth-mcp-test", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        path.join(root, "node_modules", "tsx", "dist", "cli.mjs"),
        path.join(root, "src", "cli", "index.ts"),
        "mcp",
        "--url",
        `127.0.0.1:${port}/dashboard`,
        "--auth",
        authFile,
        "--browser",
        TEST_BROWSER,
        "--out",
        mcpOut,
      ],
      stderr: "pipe",
    });
    await client.connect(transport);
    try {
      const mcpRun = mcpJson(await client.callTool({ name: "run_test", arguments: { max_pages: 1, max_actions: 2 } }, undefined, { timeout: 60_000 }));
      expect(mcpRun.auth_warnings).toBeUndefined();
      const mcpFindings = mcpRun.findings as Array<{ id: string; status: string }>;
      expect(mcpFindings.length).toBeGreaterThanOrEqual(1);
      const id = mcpFindings[0]!.id;

      const mcpBroken = mcpJson(await client.callTool({ name: "verify_finding", arguments: { finding_id: id } }, undefined, { timeout: 60_000 }));
      expect(mcpBroken.status).toBe("broken");

      const mcpPinned = await client.callTool({ name: "verify_finding", arguments: { finding_id: id, url: "http://127.0.0.1:9" } });
      expect(mcpPinned.isError).toBe(true);
      expect(String(mcpJson(mcpPinned).error)).toContain("pinned to");

      authMode = "redirect_login";
      const mcpExpiredRun = mcpJson(
        await client.callTool({ name: "run_test", arguments: { max_pages: 1, max_actions: 2 } }, undefined, { timeout: 60_000 }),
      );
      const mcpAuthWarnings = (mcpExpiredRun.auth_warnings ?? []) as string[];
      expect(mcpAuthWarnings.some((msg) => msg.includes("appears signed out or expired"))).toBe(true);
      expect(mcpAuthWarnings.some((msg) => msg.includes("secret_redirect_tok_777"))).toBe(false);
      expect(existsSync(authFile)).toBe(true);
    } finally {
      await client.close();
    }
  });
});
