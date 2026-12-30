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

  it("reports background controls trapped behind a dead modal and clears when fixed", async () => {
    const brokenDead = await runAgainst(new URL("/dead-modal", fixture.url).toString(), { viewport: "mobile", maxPages: 1 });
    expect(brokenDead.findings.map((finding) => finding.title)).toContain(
      '"Save changes" on /dead-modal cannot be tapped on mobile because div#dead-backdrop.backdrop covers it',
    );
    const fixedFixture = await startFixture("broken", 4417, { FIXED: "1" });
    try {
      const fixedDead = await runAgainst(new URL("/dead-modal", fixedFixture.url).toString(), { viewport: "mobile", maxPages: 1 });
      expect(fixedDead.findings.map((finding) => finding.title)).toEqual([]);
    } finally {
      await fixedFixture.stop();
    }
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

  it("produces no findings and no accessibility violations when an onboarding modal is open on load", async () => {
    const result = await runAgainst(new URL("/welcome", fixture.url).toString(), { viewport: "both", a11y: true, maxPages: 1 });
    expect(result.findings.map((finding) => finding.title)).toEqual([]);
    expect(result.summary.counts.accessibility).toBe(0);
    expect(result.summary.accessibilityChecked).toBe(true);
    expect(result.pages.filter((page) => page.viewport === "mobile").length).toBe(1);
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
      if (request.method === "GET" && request.url === "/modal-cases") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
          <style>
            body{margin:0}
            header{position:fixed;top:0;left:0;right:0;height:48px;display:flex;align-items:center;padding:0 12px}
            .viewport{position:fixed;inset:0;z-index:50;display:grid;place-items:center;background:rgba(0,0,0,.4)}
            .popup{background:#fff;padding:24px;width:280px}
            .cookie-bar{position:fixed;bottom:0;left:0;right:0;height:260px;z-index:50;background:#111;color:#fff;display:none}
            .body-scrim{position:fixed;inset:0;z-index:45;background:rgba(0,0,0,.4);display:none}
            .body-dlg{position:fixed;top:240px;left:55px;width:280px;padding:24px;z-index:55;background:#fff;display:none}
          </style></head><body>
          <header><button id="bg-nav" type="button">Open navigation</button></header>
          <main style="padding-top:760px"><button id="page-cta" type="button">Start free</button></main>
          <div id="vp" class="viewport" role="presentation"><div id="dlg" class="popup" role="dialog"><p>Welcome</p><button id="skip-btn" type="button">Skip</button></div></div>
          <dialog id="native-dlg"><p>Native modal</p><button id="native-close" type="button">Close</button></dialog>
          <div id="body-scrim" class="body-scrim"></div>
          <div id="body-dlg" class="body-dlg" role="dialog"><p>Portal modal</p><input id="portal-close" type="button" value="Close"></div>
          <div id="cookie" class="cookie-bar" role="dialog"><p>Cookies</p><button type="button">Accept</button></div>
        </body></html>`);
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

  it("ignores background controls behind an active modal dialog while still reporting dead modals, covered modal controls, and non-modal banners", async () => {
    const session = await BrowserSession.launch({ headed: false, viewport: "mobile", browser: TEST_BROWSER });
    const ctx = await session.newContext({ viewport: "mobile" });
    try {
      await ctx.page.goto(`${url}modal-cases`, { waitUntil: "load" });

      // 1. Active full-viewport modal wrapper containing role="dialog" with a reachable Skip button:
      // background "Open navigation" and "Start free" are intentionally blocked and must not be reported.
      const withActiveModal = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withActiveModal).toEqual([]);

      // 2. Dead modals whose only control is hidden, disabled, aria-disabled, inert, or pointer-events:none
      // trap the user and MUST still report the blocked background controls.
      for (const mode of ["hidden", "disabled", "aria-disabled", "inert", "pointer-events"] as const) {
        await ctx.page.evaluate((m) => {
          const btn = document.getElementById("skip-btn") as HTMLButtonElement;
          btn.style.display = "";
          btn.disabled = false;
          btn.removeAttribute("aria-disabled");
          btn.removeAttribute("inert");
          btn.style.pointerEvents = "";
          if (m === "hidden") btn.style.display = "none";
          if (m === "disabled") btn.disabled = true;
          if (m === "aria-disabled") btn.setAttribute("aria-disabled", "true");
          if (m === "inert") btn.setAttribute("inert", "");
          if (m === "pointer-events") btn.style.pointerEvents = "none";
        }, mode);
        const withDeadModal = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
        expect(withDeadModal.map((item) => item.name), `mode=${mode}`).toContain("Open navigation");
      }

      // 3. A scrollable dialog whose only control sits below the fold is still reachable (and restores scrollTop),
      // while a scroll-locked (overflow:hidden) dialog with an unreachable control is reported as a dead modal.
      await ctx.page.evaluate(() => {
        const btn = document.getElementById("skip-btn") as HTMLButtonElement;
        btn.style.display = "";
        btn.disabled = false;
        btn.removeAttribute("aria-disabled");
        btn.removeAttribute("inert");
        btn.style.pointerEvents = "";
        const dlg = document.getElementById("dlg")!;
        dlg.style.maxHeight = "160px";
        dlg.style.overflowY = "auto";
        const spacer = document.createElement("div");
        spacer.id = "dlg-spacer";
        spacer.style.height = "360px";
        dlg.insertBefore(spacer, btn);
      });
      const withScrollableModal = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withScrollableModal).toEqual([]);
      const dlgScrollTop = await ctx.page.evaluate(() => document.getElementById("dlg")!.scrollTop);
      expect(dlgScrollTop).toBe(0);

      await ctx.page.evaluate(() => {
        document.getElementById("dlg")!.style.overflowY = "hidden";
      });
      const withScrollLockedModal = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withScrollLockedModal.map((item) => item.name)).toContain("Open navigation");

      // 4. A control inside an active modal covered by a higher-z overlay IS still reported.
      await ctx.page.evaluate(() => {
        document.getElementById("dlg-spacer")!.remove();
        const dlg = document.getElementById("dlg")!;
        dlg.style.maxHeight = "";
        dlg.style.overflowY = "";
        const extra = document.createElement("button");
        extra.id = "inside-blocked";
        extra.type = "button";
        extra.textContent = "Inside modal";
        extra.style.position = "relative";
        dlg.appendChild(extra);
        const blocker = document.createElement("div");
        blocker.id = "inside-blocker";
        blocker.className = "blocker";
        const r = extra.getBoundingClientRect();
        blocker.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;z-index:99;background:red`;
        document.body.appendChild(blocker);
      });
      const withCoveredInside = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withCoveredInside).toEqual([{ name: "Inside modal", coveredBy: "div#inside-blocker.blocker" }]);

      // 5. Native <dialog>.showModal() also suppresses background-control noise.
      await ctx.page.evaluate(() => {
        document.getElementById("inside-blocker")!.remove();
        document.getElementById("vp")!.style.display = "none";
        (document.getElementById("native-dlg") as HTMLDialogElement).showModal();
      });
      const withNativeModal = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withNativeModal).toEqual([]);

      // 6. Direct body-sibling scrim + dialog whose only control is <input type="button"> suppresses background noise.
      await ctx.page.evaluate(() => {
        (document.getElementById("native-dlg") as HTMLDialogElement).close();
        document.getElementById("body-scrim")!.style.display = "block";
        document.getElementById("body-dlg")!.style.display = "block";
      });
      const withBodySiblingPortal = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withBodySiblingPortal).toEqual([]);

      // 7. Non-modal floating role="dialog" cookie bar covering a page CTA IS reported.
      await ctx.page.evaluate(() => {
        document.getElementById("body-scrim")!.style.display = "none";
        document.getElementById("body-dlg")!.style.display = "none";
        document.getElementById("cookie")!.style.display = "block";
      });
      const withCookieBanner = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})("start free")`)) as Array<{ name: string; coveredBy: string }>;
      expect(withCookieBanner).toEqual([{ name: "Start free", coveredBy: "div#cookie.cookie-bar" }]);

      // 8. Fixed app shell (position:fixed;inset:0), aria-modal="false", off-screen drawer (translateX(-100%)),
      // and a separate header blocker MUST NOT suppress genuine obstructions.
      await ctx.page.evaluate(() => {
        const shell = document.createElement("div");
        shell.id = "fixed-shell";
        shell.style.cssText = "position:fixed;inset:0;z-index:1";
        const header = document.querySelector("header")!;
        const main = document.querySelector("main")!;
        const cookie = document.getElementById("cookie")!;
        cookie.setAttribute("aria-modal", "false");
        shell.append(header, main, cookie);
        document.body.appendChild(shell);

        const drawer = document.createElement("div");
        drawer.id = "offscreen-drawer";
        drawer.style.cssText = "position:fixed;inset:0;transform:translateX(-100%);z-index:40";
        shell.appendChild(drawer);

        const headerBlocker = document.createElement("div");
        headerBlocker.id = "header-blocker";
        headerBlocker.className = "header-blocker";
        headerBlocker.style.cssText = "position:fixed;top:0;left:0;right:0;height:48px;z-index:60;background:rgba(255,0,0,.2)";
        document.body.appendChild(headerBlocker);
      });
      const withFixedShell = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withFixedShell).toEqual([
        { name: "Open navigation", coveredBy: "div#header-blocker.header-blocker" },
        { name: "Start free", coveredBy: "div#cookie.cookie-bar" },
      ]);
      // Even without aria-modal="false", the fixed app shell + off-screen drawer must still report both findings.
      await ctx.page.evaluate(() => {
        document.getElementById("cookie")!.removeAttribute("aria-modal");
      });
      const withFixedShellNoAttr = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withFixedShellNoAttr).toEqual([
        { name: "Open navigation", coveredBy: "div#header-blocker.header-blocker" },
        { name: "Start free", coveredBy: "div#cookie.cookie-bar" },
      ]);

      // 9. A z-index:-1 decorative background or full-screen map behind a non-modal role="dialog" or
      // role="alertdialog" cookie bar MUST NOT count as an intercepting modal backdrop.
      await ctx.page.evaluate(() => {
        const header = document.querySelector("header")!;
        const main = document.querySelector("main")!;
        const cookie = document.getElementById("cookie")!;
        document.getElementById("header-blocker")!.remove();
        document.body.append(header, main, cookie);
        document.getElementById("fixed-shell")!.remove();
        header.style.zIndex = "10";
        main.style.position = "relative";
        main.style.zIndex = "10";

        const bg = document.createElement("div");
        bg.id = "bg-gradient";
        bg.style.cssText = "position:fixed;inset:0;z-index:-1;background:linear-gradient(#eef,#dde)";
        document.body.prepend(bg);

        const mapCanvas = document.createElement("div");
        mapCanvas.id = "map-layer";
        mapCanvas.style.cssText = "position:fixed;inset:0;z-index:0;background:#cfe8ff";
        document.body.prepend(mapCanvas);
      });
      const withDecorativeBg = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withDecorativeBg).toEqual([{ name: "Start free", coveredBy: "div#cookie.cookie-bar" }]);

      await ctx.page.evaluate(() => {
        document.getElementById("cookie")!.setAttribute("role", "alertdialog");
      });
      const withNonModalAlertDialog = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withNonModalAlertDialog).toEqual([{ name: "Start free", coveredBy: "div#cookie.cookie-bar" }]);

      // 10. Zero-height Headless UI / Tailwind dialog root (position:relative;z-index:70 with only
      // position:fixed;inset:0 children): active modal suppresses background noise; disabled button still reports.
      await ctx.page.evaluate(() => {
        document.getElementById("cookie")!.style.display = "none";
        const headlessRoot = document.createElement("div");
        headlessRoot.id = "headless-dlg";
        headlessRoot.setAttribute("role", "dialog");
        headlessRoot.setAttribute("aria-modal", "true");
        headlessRoot.style.cssText = "position:relative;z-index:70";
        headlessRoot.innerHTML =
          '<div id="headless-scrim" style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div>' +
          '<div style="position:fixed;inset:0;display:grid;place-items:center">' +
          '<div style="background:#fff;padding:24px"><button id="headless-close" type="button">Done</button></div></div>';
        document.body.appendChild(headlessRoot);
      });
      const headlessRectHeight = await ctx.page.evaluate(() => document.getElementById("headless-dlg")!.getBoundingClientRect().height);
      expect(headlessRectHeight).toBe(0);
      const withHeadlessActive = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withHeadlessActive).toEqual([]);

      await ctx.page.evaluate(() => {
        (document.getElementById("headless-close") as HTMLButtonElement).disabled = true;
      });
      const withHeadlessDead = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withHeadlessDead.map((item) => item.name)).toContain("Open navigation");

      // 11. Explicit aria-modal="true" dialog inside a full-viewport wrapper that also holds a sibling close button.
      await ctx.page.evaluate(() => {
        document.getElementById("headless-dlg")!.remove();
        const wrap = document.createElement("div");
        wrap.id = "chrome-wrap";
        wrap.style.cssText = "position:fixed;inset:0;z-index:80;display:grid;place-items:center;background:rgba(0,0,0,.4)";
        wrap.innerHTML =
          '<button id="outer-close" type="button" style="position:fixed;top:16px;right:16px;z-index:81">Dismiss</button>' +
          '<div role="dialog" aria-modal="true" style="background:#fff;padding:24px"><button type="button">Confirm</button></div>';
        document.body.appendChild(wrap);
      });
      const withSiblingCloseChrome = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withSiblingCloseChrome).toEqual([]);

      // 12. Tall page with a non-zero scrollbar track (e.g. 8px ::-webkit-scrollbar or classic desktop
      // scrollbar): position:fixed;inset:0 sizes to clientWidth/clientHeight rather than innerWidth.
      await ctx.page.evaluate(() => {
        document.getElementById("chrome-wrap")!.remove();
        const style = document.createElement("style");
        style.id = "scrollbar-style";
        style.textContent = "html{overflow-y:scroll}::-webkit-scrollbar{width:8px;height:8px}::-webkit-scrollbar-thumb{background:#999}";
        document.head.appendChild(style);
        const tall = document.createElement("div");
        tall.style.height = "1200px";
        document.body.appendChild(tall);
        document.getElementById("vp")!.style.display = "grid";
      });
      const withScrollbarModal = (await ctx.page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`)) as Array<{ name: string; coveredBy: string }>;
      expect(withScrollbarModal).toEqual([]);
    } finally {
      await ctx.close();
      await session.close();
    }
  });
});
