import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import { renderCards } from "../../src/report/cards.js";
import { VERSION } from "../../src/core/recorder.js";
import type { RunResult } from "../../src/core/run.js";
import { COVERED_CONTROLS_SOURCE } from "../../src/detectors/responsive.js";
import { BrowserSession } from "../../src/browser/session.js";
import { TEST_BROWSER } from "../helpers/run.js";

describe("mobile subset, accessibility, and cards on the broken fixture", () => {
  let fixture: Fixture;
  let result: RunResult & { log: string };

  beforeAll(async () => {
    fixture = await startFixture("broken", 4415);
    result = await runAgainst(fixture.url, { viewport: "both", a11y: true });
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("confirms the responsive defects once each", () => {
    const responsive = result.findings.filter((finding) => finding.category === "responsive" && finding.status === "confirmed");
    const titles = responsive.map((finding) => finding.title);
    expect(titles.filter((title) => /does not open the menu/.test(title))).toHaveLength(1);
    expect(titles.find((title) => /\/pricing overflows horizontally on mobile/.test(title))).toBeDefined();
    expect(titles.find((title) => /"Start free trial" on \/pricing cannot be tapped on mobile/.test(title))).toBeDefined();
    expect(responsive.every((finding) => finding.viewport === "mobile")).toBe(true);
    expect(result.log).toMatch(/mobile 390×844: \//);
  });

  it("taps the controls only a phone shows, and confirms the bug behind one", () => {
    const search = result.findings.filter((finding) => /^Clicking "Search" on \/ throws TypeError/.test(finding.title));
    expect(search.map((finding) => finding.title), result.findings.map((finding) => finding.title).join(" | ")).toHaveLength(1);
    expect(search[0]).toMatchObject({ status: "confirmed", viewport: "mobile", category: "javascript-error", severity: "high" });
    expect(search[0]?.steps.map((step) => step.kind)).toEqual(["navigate", "click"]);
    const mobilePages = result.pages.filter((page) => page.viewport === "mobile");
    expect(mobilePages.reduce((sum, page) => sum + page.interactions, 0)).toBeGreaterThan(0);
    expect(mobilePages.find((page) => page.route === "/")?.buttons.map((button) => button.name)).toContain("Search");
  });

  it("finds nothing on a phone that the desktop pass already found", () => {
    const mobileOnly = result.findings.filter((finding) => finding.viewport === "mobile" && finding.category !== "responsive");
    expect(mobileOnly.map((finding) => finding.title)).toEqual([expect.stringMatching(/^Clicking "Search" on \/ throws/)]);
  });

  it("keeps the desktop findings and counts unique pages", () => {
    const desktop = result.findings.filter((finding) => finding.viewport === "desktop" && finding.status === "confirmed");
    expect(desktop.length).toBe(14);
    const uniquePages = new Set(result.pages.map((page) => page.url)).size;
    expect(result.summary.pages).toBe(uniquePages);
    expect(result.pages.some((page) => page.viewport === "mobile")).toBe(true);
  });

  it("reports accessibility violations separately and outside the score", () => {
    const rules = result.summary.counts.accessibility;
    expect(rules).toBeGreaterThanOrEqual(2);
    expect(result.log).toMatch(/\d+ accessibility/);
    const confirmed = result.findings.filter((finding) => finding.status === "confirmed");
    const expectedScore = Math.max(0, 100 - confirmed.reduce((sum, finding) => sum + ({ critical: 25, high: 12, medium: 5, low: 1, informational: 0 }[finding.severity] ?? 0), 0));
    expect(result.summary.score.value).toBe(expectedScore);
  });

  it("renders a card per confirmed finding", async () => {
    const confirmed = result.findings.filter((finding) => finding.status === "confirmed").slice(0, 2);
    const written = await renderCards(result.dir, confirmed, result.summary, { showUrl: false, version: VERSION });
    expect(written).toHaveLength(2);
    for (const file of written) expect(existsSync(file)).toBe(true);
    expect(path.basename(written[0]!)).toBe(`${confirmed[0]!.id}.png`);
  });
});

describe("mobile subset on the healthy fixture", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startFixture("healthy", 4416);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("produces no findings and no accessibility violations", async () => {
    const result = await runAgainst(fixture.url, { viewport: "both", a11y: true });
    expect(result.findings.map((finding) => finding.title)).toEqual([]);
    expect(result.summary.counts.accessibility).toBe(0);
    expect(result.summary.accessibilityChecked).toBe(true);
    expect(result.pages.filter((page) => page.viewport === "mobile").length).toBeGreaterThan(0);
  });
});

describe("strict CSP accessibility, username form filling, and coveredControls scroll behavior", () => {
  let server: Server;
  let url: string;
  let registered = 0;

  beforeAll(async () => {
    registered = 0;
    server = createServer((request, response) => {
      if (request.method === "GET" && request.url === "/app.js") {
        response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
        response.end(`
          document.getElementById("reg").addEventListener("submit", async (event) => {
            event.preventDefault();
            const payload = Object.fromEntries(new FormData(event.target));
            const res = await fetch("/api/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
            if (!res.ok) {
              const err = await res.json();
              document.getElementById("status").textContent = "Invalid: " + err.error;
            } else {
              document.getElementById("status").textContent = "Registered";
            }
          });
        `);
        return;
      }
      if (request.method === "GET" && request.url === "/scroll-layout") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
          <style>
            body{margin:0}
            .bar{position:fixed;bottom:0;left:0;right:0;height:60px;background:#111;color:#fff;z-index:100}
            .sticky-wrap{position:sticky;bottom:0;height:40px;z-index:10}
            .locked{position:fixed;top:0;left:0;right:0;height:200px;overflow:hidden}
            .locked-cover{position:fixed;top:140px;left:0;right:0;height:60px;background:#333;z-index:50}
            .app-shell{height:844px;overflow-x:hidden;overflow-y:auto}
          </style></head><body>
          <div class="locked"><div style="height:150px"></div><button id="locked-btn" type="button">Locked CTA</button><div style="height:300px"></div></div>
          <div class="locked-cover"></div>
          <div class="app-shell">
            <div style="height:795px"></div>
            <button id="reach-btn" type="button">Reachable CTA</button>
            <div style="height:600px"></div>
          </div>
          <div style="height:600px"></div>
          <div class="sticky-wrap"><button id="sticky-btn" type="button">Sticky Save</button></div>
          <div style="height:200px"></div>
          <div class="bar">Bottom nav</div>
        </body></html>`);
        return;
      }
      if (request.method === "POST" && request.url === "/api/register") {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
          const data = JSON.parse(body || "{}") as { username?: string };
          const valid = /^[a-z0-9-]+$/.test(String(data.username ?? ""));
          if (valid) registered += 1;
          response.writeHead(valid ? 201 : 400, { "content-type": "application/json" });
          response.end(JSON.stringify(valid ? { ok: true } : { error: data.username ?? "" }));
        });
        return;
      }
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src * data:;",
      });
      response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Strict CSP</title></head><body>
        <main>
          <h1>Create account</h1>
          <button type="button" id="unnamed"></button>
          <form id="reg" method="post" action="/api/register">
            <label for="u">Username</label><input id="u" name="username" type="text" required>
            <label for="p">Password</label><input id="p" name="password" type="password" required>
            <button type="submit">Register</button>
          </form>
          <p id="status"></p>
        </main>
        <script src="/app.js"></script>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("runs axe-core under strict CSP without console errors and fills username handles without spaces", async () => {
    const result = await runAgainst(url, { allowWrites: true, a11y: true, viewport: "desktop" });
    expect(result.findings.map((finding) => finding.title)).toEqual([]);
    expect(registered).toBe(1);
    expect(result.summary.accessibilityChecked).toBe(true);
    const file = JSON.parse(readFileSync(result.paths.findings, "utf8")) as { accessibility: Array<{ rule: string }> };
    expect(file.accessibility.map((item) => item.rule)).toContain("button-name");
  });

  it("skips controls reachable by scrolling, keeps sticky and scroll-locked overlaps, filters by name, and restores scroll position", async () => {
    const session = await BrowserSession.launch({ headed: false, viewport: "mobile", browser: TEST_BROWSER });
    const ctx = await session.newContext({ viewport: "mobile" });
    try {
      await ctx.page.goto(`${url}scroll-layout`, { waitUntil: "load" });
      // Confirm Reachable CTA actually starts covered by .bar at scrollY = 0 so the check cannot pass vacuously.
      const coveredAtZero = await ctx.page.evaluate(() => {
        const btn = document.getElementById("reach-btn")!;
        const r = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return hit ? hit.className : "";
      });
      expect(coveredAtZero).toBe("bar");

      const all = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(all.map((item) => item.name)).toEqual(["Locked CTA", "Sticky Save"]);
      const onlySticky = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})("sticky save")`)) as Array<{ name: string; coveredBy: string }>;
      expect(onlySticky).toEqual([{ name: "Sticky Save", coveredBy: "div.bar" }]);
      const scrollAfter = await ctx.page.evaluate(() => ({
        x: window.scrollX,
        y: window.scrollY,
        shellTop: document.querySelector(".app-shell")!.scrollTop,
        lockedTop: document.querySelector(".locked")!.scrollTop,
      }));
      expect(scrollAfter).toEqual({ x: 0, y: 0, shellTop: 0, lockedTop: 0 });
      // Also verify body { overflow-x: hidden } does not block vertical window scrolling.
      await ctx.page.evaluate(() => {
        document.body.style.overflowX = "hidden";
      });
      const reachWithOverflowX = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})("reachable cta")`)) as Array<{ name: string; coveredBy: string }>;
      expect(reachWithOverflowX).toEqual([]);
    } finally {
      await ctx.close();
      await session.close();
    }
  });
});
