import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findingsFileSchema } from "../../src/findings/schema.js";
import { verifyFinding } from "../../src/findings/verify.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import { ScriptedProvider } from "../helpers/scriptedprovider.js";

describe("action policy", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startFixture("broken", 4412);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("never submits a state-changing form without --allow-writes", async () => {
    const result = await runAgainst(fixture.url, { allowWrites: false, maxPages: 3 });
    const submitted = result.findings.filter((finding) => finding.steps.some((step) => step.kind === "submit"));
    expect(submitted).toEqual([]);
    expect(result.findings.some((finding) => /\/signup/.test(finding.title) && /POST/.test(finding.title))).toBe(false);
  });

  it("leaves out requests matching --ignore", async () => {
    const result = await runAgainst(fixture.url, { maxPages: 2, ignore: ["/seg/*", "flags.js"] });
    expect(result.findings.filter((finding) => /flags\.js|Segment/.test(finding.title))).toEqual([]);
  });

  it("runs with no limits when asked, and records that in the summary", async () => {
    const result = await runAgainst(fixture.url, { maxPages: 1, maxActions: 1, maxDepth: 1, unlimited: true });
    expect(result.summary.stoppedEarly).toBeUndefined();
    expect(result.summary.unlimited).toBe(true);
    expect(result.summary.pages).toBeGreaterThan(1);
  });

  it("respects the page and action budgets", async () => {
    const result = await runAgainst(fixture.url, { maxPages: 2, maxActions: 3 });
    expect(result.summary.pages).toBeLessThanOrEqual(2);
    expect(result.summary.interactions).toBeLessThanOrEqual(3);
    expect(result.summary.stoppedEarly).toMatch(/limit/);
  });

  it("deduplicates global header chrome across routes on desktop and mobile while keeping same-named main controls", async () => {
    let headerClicks = 0;
    let headerSearches = 0;
    let mainExportClicks = 0;
    let rowClicks = 0;
    let mainSameNameClicks = 0;
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/header-toggle" && req.method === "POST") {
        headerClicks += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      if (req.url?.startsWith("/api/search") && req.method === "POST") {
        headerSearches += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      if (req.url === "/api/row" && req.method === "POST") {
        rowClicks += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      if (req.url === "/api/export" && req.method === "POST") {
        mainExportClicks += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      if (req.url === "/api/main-toggle" && req.method === "POST") {
        mainSameNameClicks += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      const rows = Array.from({ length: 15 }, (_, i) => `<button class="row-btn" onclick="fetch('/api/row',{method:'POST'})">Inspect row</button><!-- ${i} -->`).join("");
      const bodyContent =
        req.url === "/"
          ? `${rows}<button id="export-btn" type="button" onclick="fetch('/api/export',{method:'POST'})">Export data</button>`
          : req.url === "/reports"
            ? `<button id="main-toggle" type="button" onclick="fetch('/api/main-toggle',{method:'POST'})">Toggle theme</button>`
            : "";
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><body>
        <header>
          <a href="/">Home</a>
          <a href="/reports">Reports</a>
          <a href="/settings">Settings</a>
          <button id="theme-btn" type="button" onclick="fetch('/api/header-toggle',{method:'POST'})">Toggle theme</button>
          <input id="global-search" type="search" aria-label="Global search" onkeydown="if(event.key==='Enter') fetch('/api/search',{method:'POST'})" />
        </header>
        <main>
          <h1>${req.url}</h1>
          ${bodyContent}
        </main>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      const result = await runAgainst(`http://127.0.0.1:${port}/`, { allowWrites: true, viewport: "both", maxPages: 5, maxActions: 80 });
      // 3 distinct routes visited across both desktop and mobile viewports.
      expect(result.summary.pages).toBe(3);
      // Global header controls run once per viewport pass (desktop + mobile = 2), not 6 times.
      expect(headerClicks).toBe(2);
      expect(headerSearches).toBe(2);
      // 15 identical "Inspect row" buttons deduplicate to 1 click per viewport (2 total) so "Export data" after them is still clicked.
      expect(rowClicks).toBe(2);
      expect(mainExportClicks).toBe(2);
      // A <main> button sharing the header button's label on /reports is NOT suppressed by header chrome dedup.
      expect(mainSameNameClicks).toBe(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("refuses unsafe form actions, formaction overrides, external form= buttons, dynamic action mutations, and password-change forms", async () => {
    let logoutHits = 0;
    let passwordHits = 0;
    const server: Server = createServer((req, res) => {
      if (req.url?.startsWith("/logout") && req.method === "POST") {
        logoutHits += 1;
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("logged out");
        return;
      }
      if (req.url === "/api/password" && req.method === "POST") {
        passwordHits += 1;
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("changed");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><body>
        <h1>Security</h1>
        <form id="logout-form" method="post" action="/logout?token=secret_tok_123">
          <button type="submit">Continue</button>
        </form>
        <form id="pw-form" method="post" action="/api/password">
          <label for="p1">Current password</label><input id="p1" name="current_password" type="password" />
          <label for="p2">New password</label><input id="p2" name="new_password" type="password" />
          <button type="submit">Save</button>
        </form>
        <form id="override-form" method="post" action="/api/safe">
          <label for="note">Note</label><input id="note" name="note" type="text" oninput="document.getElementById('override-form').action='/logout'" />
          <button id="safe-submit" type="submit">Submit note</button>
          <button id="override-submit" type="submit" formaction="/logout?token=secret_tok_123">Proceed</button>
        </form>
        <form id="hidden-logout" method="post" action="/logout" hidden></form>
        <button id="external-logout" type="submit" form="hidden-logout">Leave</button>
        <form id="enter-default-form" method="post" action="/api/safe">
          <label for="enter-field">Settings value</label><input id="enter-field" name="setting" type="text" />
          <button id="unsafe-default-btn" formaction="/logout">Exit</button>
          <button id="safe-explicit-btn" type="submit">Save setting</button>
        </form>
        <form id="clobbered-logout" method="post" action="/logout">
          <input type="hidden" name="action" value="x" />
          <input type="hidden" name="elements" value="y" />
          <label for="clobber-in">Clobber note</label><input id="clobber-in" name="note" type="text" />
          <button type="submit">Confirm step</button>
        </form>
        <form id="image-logout" method="post" action="/api/safe">
          <input type="image" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" alt="Delete account" width="16" height="16" />
        </form>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: (prev) => {
            const listed = JSON.parse(prev[1]!.content) as {
              buttons: Array<{ ref: string; text: string }>;
            };
            const overrideBtn = listed.buttons.find((item) => item.text === "Proceed");
            return [
              { name: "click_element", input: { ref: "f1.submit" } },
              { name: "press_key", input: { key: "Space", ref: "f1.submit" } },
              { name: "click_element", input: { ref: "f2.submit" } },
              { name: "press_key", input: { key: "Enter", ref: "f2.current_password" } },
              { name: "fill_input", input: { ref: "f2.current_password", value: "old-pass" } },
              { name: "press_key", input: { key: "Enter" } },
              { name: "click_element", input: { ref: overrideBtn!.ref } },
              { name: "click_element", input: { ref: "f4.submit" } },
              { name: "fill_input", input: { ref: "f3.note", value: "mutate" } },
              { name: "click_element", input: { ref: "f3.submit" } },
              { name: "press_key", input: { key: "Enter", ref: "f5.setting" } },
              { name: "click_element", input: { ref: "f6.submit" } },
              { name: "press_key", input: { key: "Enter", ref: "f6.note" } },
              { name: "click_element", input: { ref: "f7.submit" } },
            ];
          },
        },
      ]);
      const result = await runAgainst(`http://127.0.0.1:${port}/`, {
        allowWrites: true,
        viewport: "desktop",
        maxPages: 1,
        agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 20 },
      });
      expect(result.summary.agentError).toBeUndefined();
      expect(logoutHits).toBe(0);
      expect(passwordHits).toBe(0);
      const r = provider.results[1]!;
      expect(r[0]!.isError).toBe(true);
      expect(r[0]!.content).toContain("looks destructive, session-ending, or financial");
      expect(r[0]!.content).not.toContain("secret_tok_123");
      expect(r[1]!.isError).toBe(true);
      expect(r[1]!.content).toContain("looks destructive, session-ending, or financial");
      expect(r[2]!.isError).toBe(true);
      expect(r[2]!.content).toContain("changes credentials or two-factor settings");
      expect(r[3]!.isError).toBe(true);
      expect(r[3]!.content).toContain("changes credentials or two-factor settings");
      expect(r[4]!.isError).toBe(false);
      expect(r[5]!.isError).toBe(true);
      expect(r[5]!.content).toContain("changes credentials or two-factor settings");
      expect(r[6]!.isError).toBe(true);
      expect(r[6]!.content).toContain("looks destructive, session-ending, or financial");
      expect(r[6]!.content).not.toContain("secret_tok_123");
      expect(r[7]!.isError).toBe(true);
      expect(r[7]!.content).toContain("looks destructive, session-ending, or financial");
      expect(r[8]!.isError).toBe(false);
      expect(r[9]!.isError).toBe(true);
      expect(r[9]!.content).toContain("looks destructive, session-ending, or financial");
      expect(r[10]!.isError).toBe(true);
      expect(r[10]!.content).toContain("looks destructive, session-ending, or financial");
      expect(r[11]!.isError).toBe(true);
      expect(r[11]!.content).toContain("looks destructive, session-ending, or financial");
      expect(r[12]!.isError).toBe(true);
      expect(r[12]!.content).toContain("looks destructive, session-ending, or financial");
      expect(r[13]!.isError).toBe(true);
      expect(r[13]!.content).toContain("looks destructive, session-ending, or financial");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("blocks Engine.IO POSTs without --allow-writes per SPEC, omits valid polling control frames from writes.json and dismissed-confirm noise, and keeps 42 events", async () => {
    let controlPosts = 0;
    let eventPosts = 0;
    const server: Server = createServer((req, res) => {
      if (req.url?.startsWith("/socket.io/") && req.method === "POST") {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          if (body.includes("42")) eventPosts += 1;
          else controlPosts += 1;
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("ok");
        });
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><body>
        <h1>Monitor</h1>
        <button id="emit-btn" type="button">Emit event</button>
        <button id="cancel-btn" type="button">Preview action</button>
        <script>
          fetch('/socket.io/?EIO=4&transport=polling&sid=1', { method: 'POST', headers: {'content-type':'text/plain'}, body: '40' });
          fetch('/socket.io/?EIO=4&transport=polling&sid=1', { method: 'POST', headers: {'content-type':'text/plain'}, body: '2' });
          fetch('/socket.io/?EIO=4&transport=polling&sid=1', { method: 'POST', headers: {'content-type':'text/plain'}, body: '41/admin,' });
          fetch('/socket.io/?EIO=3&transport=polling&sid=1', { method: 'POST', headers: {'content-type':'text/plain'}, body: '1:2' });
          document.getElementById('emit-btn').addEventListener('click', () => {
            fetch('/socket.io/?EIO=4&transport=polling&sid=1', { method: 'POST', headers: {'content-type':'text/plain'}, body: '42["deleteMonitor",1]' }).catch(() => undefined);
          });
          document.getElementById('cancel-btn').addEventListener('click', () => {
            confirm('Preview this monitor?');
            fetch('/socket.io/?EIO=4&transport=polling&sid=1', { method: 'POST', headers: {'content-type':'text/plain'}, body: '2' }).catch(() => undefined);
          });
        </script>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      // Without --allow-writes: all non-GraphQL POSTs stay blocked per SPEC.md.
      const readOnly = await runAgainst(`http://127.0.0.1:${port}/`, { allowWrites: false, viewport: "desktop", maxPages: 1 });
      expect(controlPosts).toBe(0);
      expect(eventPosts).toBe(0);
      expect(readOnly.summary.notTested?.count).toBeGreaterThanOrEqual(1);

      // With --allow-writes: writes.json records the 42 event POST, omits valid 40/2/41/v3 control frames, and dismissed-confirm ignores background heartbeats.
      const withWrites = await runAgainst(`http://127.0.0.1:${port}/`, { allowWrites: true, viewport: "desktop", maxPages: 1 });
      expect(controlPosts).toBeGreaterThanOrEqual(4);
      expect(eventPosts).toBeGreaterThanOrEqual(1);
      expect(withWrites.findings).toEqual([]);
      const ledger = JSON.parse(readFileSync(path.join(withWrites.dir, "writes.json"), "utf8")) as { writes: Array<{ method: string; url: string }> };
      expect(ledger.writes.filter((entry) => entry.url.includes("/socket.io/"))).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("ignores post-input click 422 validation while still reporting fill 404 and post-Enter or post-navigation click 400 failures", async () => {
    let memoPosts = 0;
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/memos" && req.method === "POST") {
        memoPosts += 1;
        res.writeHead(422, { "content-type": "application/json" });
        res.end('{"error":"Title too short"}');
        return;
      }
      if (req.url === "/api/autosave-missing" && req.method === "POST") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"Not found"}');
        return;
      }
      if (req.url === "/api/sync" && req.method === "POST") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end('{"error":"Malformed sync payload"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url === "/other") {
        res.end(`<!doctype html><html><body>
          <h1>Other</h1>
          <button id="sync-btn" type="button" onclick="fetch('/api/sync',{method:'POST'})">Sync now</button>
        </body></html>`);
        return;
      }
      res.end(`<!doctype html><html><body>
        <h1>Quick memo</h1>
        <a href="/other">Other page</a>
        <input id="memo-text" type="text" aria-label="Memo text" />
        <button id="save-memo" type="button" onclick="fetch('/api/memos',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:document.getElementById('memo-text').value})})">Save memo</button>
        <input id="broken-draft" type="text" aria-label="Broken draft" oninput="fetch('/api/autosave-missing',{method:'POST'})" />
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: (prev) => {
            const listed = JSON.parse(prev[1]!.content) as {
              targets: Array<{ ref: string; text: string }>;
              buttons: Array<{ ref: string; text: string }>;
              links: Array<{ ref: string; text: string }>;
            };
            const memo = listed.targets.find((item) => item.text === "Memo text");
            const draft = listed.targets.find((item) => item.text === "Broken draft");
            const save = listed.buttons.find((item) => item.text === "Save memo");
            const otherLink = listed.links.find((item) => item.text === "Other page");
            return [
              { name: "fill_input", input: { ref: memo!.ref, value: "x" } },
              { name: "click_element", input: { ref: save!.ref } },
              // Clicking Save a second time after a 422 refusal stays suppressed until a write succeeds or navigation occurs.
              { name: "click_element", input: { ref: save!.ref } },
              { name: "fill_input", input: { ref: draft!.ref, value: "abc" } },
              { name: "click_element", input: { ref: otherLink!.ref } },
              { name: "list_interactive_elements", input: {} },
            ];
          },
        },
        {
          calls: (prev) => {
            const listed = JSON.parse(prev[5]!.content) as {
              buttons: Array<{ ref: string; text: string }>;
            };
            const syncBtn = listed.buttons.find((item) => item.text === "Sync now");
            return [{ name: "click_element", input: { ref: syncBtn!.ref } }];
          },
        },
      ]);
      const result = await runAgainst(`http://127.0.0.1:${port}/`, {
        allowWrites: true,
        viewport: "desktop",
        maxPages: 1,
        maxActions: 0,
        agent: { provider, maxSteps: 8, maxTokens: 1_000_000, maxActions: 15 },
      });
      expect(result.summary.agentError).toBeUndefined();
      expect(memoPosts).toBeGreaterThanOrEqual(1);
      const summaries = result.findings.map((finding) => finding.evidence.summary);
      expect(summaries.some((summary) => summary.includes("/api/memos"))).toBe(false);
      expect(summaries.some((summary) => summary.includes("/api/autosave-missing"))).toBe(true);
      expect(summaries.some((summary) => summary.includes("/api/sync"))).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("submits disabled-until-valid forms, picks explicit type=submit over earlier typeless buttons, and does not click secondary multi-field submit buttons blank", async () => {
    let profileSaves = 0;
    let itemCreates = 0;
    let draftBlanks = 0;
    let loginSubmits = 0;
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/login" && req.method === "POST") {
        loginSubmits += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      if (req.url === "/api/profile" && req.method === "POST") {
        profileSaves += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      if (req.url === "/api/items" && req.method === "POST") {
        itemCreates += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      if (req.url === "/api/draft" && req.method === "POST") {
        draftBlanks += 1;
        res.writeHead(422, { "content-type": "application/json" });
        res.end('{"error":"Blank draft"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><body>
        <h1>Forms</h1>
        <form id="login-form" method="post" action="/api/login">
          <label for="login-email">Email</label>
          <input id="login-email" name="email" type="email" required />
          <label for="current-password">Current password</label>
          <input id="current-password" name="current-password" type="password" required />
          <button id="signin-btn" type="submit">Sign in</button>
        </form>
        <form id="profile-form" method="post" action="/api/profile">
          <label for="display">Display</label>
          <input id="display" name="display" type="text" required oninput="document.getElementById('save-profile').disabled = !this.value.trim()" />
          <button id="save-profile" type="submit" disabled>Save profile</button>
        </form>
        <form id="item-form" method="post" action="/api/items">
          <label for="item-title">Item title</label>
          <input id="item-title" name="title" type="text" required />
          <button id="hint-btn">Show hint</button>
          <button id="create-btn" type="submit">Create item</button>
          <button id="draft-btn" type="submit" formaction="/api/draft">Save draft</button>
        </form>
        <script>
          document.getElementById('login-form').addEventListener('submit', (e) => {
            e.preventDefault();
            fetch('/api/login', { method: 'POST', body: 'ok' });
          });
          document.getElementById('profile-form').addEventListener('submit', (e) => {
            e.preventDefault();
            fetch('/api/profile', { method: 'POST', body: 'ok' });
          });
          document.getElementById('item-form').addEventListener('submit', (e) => {
            e.preventDefault();
            const url = e.submitter && e.submitter.getAttribute('formaction') ? e.submitter.getAttribute('formaction') : '/api/items';
            fetch(url, { method: 'POST', body: 'ok' });
          });
        </script>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      const result = await runAgainst(`http://127.0.0.1:${port}/`, { allowWrites: true, viewport: "desktop", maxPages: 1 });
      expect(loginSubmits).toBeGreaterThanOrEqual(1);
      expect(profileSaves).toBeGreaterThanOrEqual(1);
      expect(itemCreates).toBeGreaterThanOrEqual(1);
      expect(draftBlanks).toBe(0);
      expect(result.findings).toEqual([]);
      const dismissed = result.summary.checks?.find((check) => check.id === "dismissed-confirm");
      expect(dismissed?.skipped.some((entry) => entry.reason.includes('"Save draft" submits a form with fields'))).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("replays owned delete form findings through verifyFinding with writes while still blocking writes without allowWrites", async () => {
    const rows: Array<{ id: number; title: string }> = [];
    let nextId = 1;
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/rows" && req.method === "POST") {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          const params = new URLSearchParams(body);
          const title = params.get("title") || "";
          if (title) rows.push({ id: nextId++, title });
          res.writeHead(303, { location: "/" });
          res.end();
        });
        return;
      }
      if (req.url?.startsWith("/items/") && req.url.endsWith("/delete") && req.method === "POST") {
        // Intentional bug: deletes the newest row instead of the requested row.
        rows.pop();
        res.writeHead(303, { location: "/" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      const listHtml = rows
        .map(
          (row) =>
            `<li><span>${row.title}</span><form method="post" action="/items/${row.id}/delete"><button type="submit">Delete</button></form></li>`,
        )
        .join("");
      res.end(`<!doctype html><html><body>
        <h1>Tasks</h1>
        <form method="post" action="/api/rows">
          <label for="row-title">Task title</label>
          <input id="row-title" name="title" type="text" required />
          <button type="submit">Add task</button>
        </form>
        <ul>${listHtml}</ul>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      const result = await runAgainst(`http://127.0.0.1:${port}/`, { allowWrites: true, allowDeletes: true, viewport: "desktop", maxPages: 1 });
      const saved = findingsFileSchema.parse(JSON.parse(readFileSync(result.paths.findings, "utf8")));
      const deleteFinding = saved.findings.find((finding) => finding.status === "confirmed" && finding.title.includes("Delete"));
      expect(deleteFinding).toBeDefined();

      const withWrites = await verifyFinding(deleteFinding!, result.dir, { writes: { allowWrites: true } });
      expect(withWrites.status).toBe("broken");

      const readOnly = await verifyFinding(deleteFinding!, result.dir, { writes: { allowWrites: false } });
      expect(readOnly.status).toBe("steps_failed");
      expect(readOnly.message).toContain("--allow-writes");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("suppresses native and fetch 422 validation on secondary form buttons while reporting and verifying native 500 and fetch 404", async () => {
    let crashFixed = false;
    const server: Server = createServer((req, res) => {
      if (req.url === "/draft-422" && req.method === "POST") {
        res.writeHead(422, { "content-type": "text/html" });
        res.end("<!doctype html><html><body><h1>Validation error</h1><p>Title is required.</p></body></html>");
        return;
      }
      if (req.url === "/draft-500" && req.method === "POST") {
        res.writeHead(crashFixed ? 200 : 500, { "content-type": "text/html" });
        res.end(crashFixed ? "<!doctype html><html><body><h1>Saved</h1></body></html>" : "<!doctype html><html><body><h1>Internal server error</h1></body></html>");
        return;
      }
      if (req.url === "/api/fetch-422" && req.method === "POST") {
        res.writeHead(422, { "content-type": "application/json" });
        res.end('{"error":"Blank title"}');
        return;
      }
      if (req.url === "/api/fetch-404" && req.method === "POST") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"Not found"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><body>
        <h1>Draft editor</h1>
        <form id="editor" method="post" action="/save">
          <label for="doc-title">Title</label>
          <input id="doc-title" name="title" type="text" />
          <button type="submit">Save</button>
          <button type="submit" formaction="/draft-422">Save draft</button>
          <button type="submit" formaction="/draft-500">Crash draft</button>
          <button id="fetch-422" type="submit">Fetch invalid</button>
          <button id="fetch-404" type="submit">Fetch missing</button>
        </form>
        <script>
          document.getElementById('fetch-422').addEventListener('click', (e) => {
            e.preventDefault();
            fetch('/api/fetch-422', { method: 'POST', body: '{}' });
          });
          document.getElementById('fetch-404').addEventListener('click', (e) => {
            e.preventDefault();
            fetch('/api/fetch-404', { method: 'POST', body: '{}' });
          });
        </script>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: (prev) => {
            const listed = JSON.parse(prev[1]!.content) as { buttons: Array<{ ref: string; text: string }> };
            const fetch422 = listed.buttons.find((item) => item.text === "Fetch invalid");
            const fetch404 = listed.buttons.find((item) => item.text === "Fetch missing");
            const draft422 = listed.buttons.find((item) => item.text === "Save draft");
            return [
              { name: "click_element", input: { ref: fetch422!.ref } },
              { name: "click_element", input: { ref: fetch404!.ref } },
              { name: "click_element", input: { ref: draft422!.ref } },
              {
                name: "propose_bug",
                input: {
                  title: "Blank draft shows validation error",
                  description: "Submitting blank draft shows 422 page.",
                  severity: "medium",
                  category: "form",
                  impact: "action_failed",
                  why_expected: "Expected draft to save.",
                  basis: "app_convention",
                  steps_from: "all",
                },
              },
            ];
          },
        },
        {
          calls: (prev) => {
            const proposed = JSON.parse(prev[3]!.content) as { hypothesis_id?: string };
            return proposed.hypothesis_id ? [{ name: "request_reproduction", input: { hypothesis_id: proposed.hypothesis_id } }] : [];
          },
        },
        { calls: [{ name: "navigate_internal", input: { path: "/" } }, { name: "list_interactive_elements", input: { full: true } }] },
        {
          calls: (prev) => {
            const listed = JSON.parse(prev[1]!.content) as { buttons: Array<{ ref: string; text: string }> };
            const draft500 = listed.buttons.find((item) => item.text === "Crash draft");
            return [{ name: "click_element", input: { ref: draft500!.ref } }];
          },
        },
      ]);
      const result = await runAgainst(`http://127.0.0.1:${port}/`, {
        allowWrites: true,
        viewport: "desktop",
        maxPages: 1,
        maxActions: 0,
        agent: { provider, maxSteps: 8, maxTokens: 1_000_000, maxActions: 12 },
      });
      expect(result.summary.agentError).toBeUndefined();
      const saved = findingsFileSchema.parse(JSON.parse(readFileSync(result.paths.findings, "utf8")));
      expect(saved.findings.some((finding) => finding.url.includes("/draft-422"))).toBe(false);
      expect(saved.findings.some((finding) => finding.evidence.summary.includes("/api/fetch-422"))).toBe(false);
      const confirmed = saved.findings.filter((finding) => finding.status === "confirmed");
      expect(confirmed.some((finding) => finding.evidence.summary.includes("/api/fetch-404"))).toBe(true);
      const crashFinding = confirmed.find((finding) => finding.url.includes("/draft-500"));
      expect(crashFinding).toBeDefined();
      expect(crashFinding?.assertion?.kind === "http_status" && crashFinding.assertion.method).toBe("POST");

      const stillBroken = await verifyFinding(crashFinding!, result.dir, { writes: { allowWrites: true } });
      expect(stillBroken.status).toBe("broken");
      crashFixed = true;
      const nowFixed = await verifyFinding(crashFinding!, result.dir, { writes: { allowWrites: true } });
      expect(nowFixed.status).toBe("fixed");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
