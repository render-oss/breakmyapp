import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserSession } from "../../src/browser/session.js";
import { performAction } from "../../src/browser/actions.js";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { HELD_AFTER_DISMISS, type Finding } from "../../src/core/types.js";
import { verifyFinding } from "../../src/findings/verify.js";
import { TEST_BROWSER } from "../helpers/run.js";

// The application's API on another origin is its own traffic, so the run's write guards cover it as
// they cover the target's origin: a hover or a key without --allow-writes, and a dismissed confirm.
const APP_PORT = 4481 + Number(process.env.BMA_PORT_OFFSET ?? 0);
const API_PORT = APP_PORT + 1000;
const app = `http://127.0.0.1:${APP_PORT}`;
const api = `http://127.0.0.1:${API_PORT}`;

// text/plain keeps each POST simple, with no preflight: the guard, not CORS, is what must stop it.
const post = (path: string) => `fetch('${api}${path}', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' }).catch(() => {})`;
const page = `<!doctype html><html lang="en"><title>Board</title>
<div id="card" style="padding:20px">Card</div>
<input id="title" aria-label="Title">
<button id="archive" type="button">Archive</button>
<button id="sync" type="button">Sync</button>
<script>
fetch('${api}/prices').catch(() => {});
document.getElementById('sync').addEventListener('click', () => console.error('Access-Control-Allow-Origin is missing on the sync API'));
document.getElementById('card').addEventListener('mouseenter', () => ${post("/hover")});
document.getElementById('title').addEventListener('keydown', (event) => { if (event.key === 'Enter') ${post("/key")}; });
document.getElementById('archive').addEventListener('click', () => { confirm('Archive the board?'); ${post("/archive")}; });
</script></html>`;

describe("writes to the application's API on another origin", () => {
  const received: string[] = [];
  const servers: Server[] = [];

  beforeAll(async () => {
    const listen = (server: Server, port: number) => new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    servers.push(
      createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(page);
      }),
      createServer((request, response) => {
        if (request.url === "/prices") {
          // A 500 without CORS headers: the browser keeps it from the page, so its status is not known.
          response.writeHead(500, { "content-type": "application/json" });
          return response.end("{}");
        }
        if (request.method !== "OPTIONS") received.push(`${request.method} ${request.url}`);
        response.writeHead(200, { "access-control-allow-origin": app, "content-type": "application/json" });
        response.end("{}");
      }),
    );
    await listen(servers[0]!, APP_PORT);
    await listen(servers[1]!, API_PORT);
  });

  afterAll(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  });

  it("blocks the POST a hover or a key sends to the API on another origin when the run may not write", async () => {
    const session = await BrowserSession.launch({ headed: false, viewport: "desktop", browser: TEST_BROWSER, writes: { origin: app, allowWrites: false, writeOrigins: [] } });
    try {
      const ctx = await session.newContext();
      await performAction(ctx, { kind: "navigate", url: `${app}/`, description: "/" });
      ctx.flushCapture();
      await performAction(ctx, { kind: "hover", locator: { css: "#card" }, description: 'hover "Card"' });
      await performAction(ctx, { kind: "press", value: "Enter", locator: { css: "#title" }, description: "press Enter" });
      expect(ctx.flushCapture().blockedWrites).toEqual([`POST 127.0.0.1:${API_PORT}/hover`, `POST 127.0.0.1:${API_PORT}/key`]);
      expect(received).toEqual([]);
    } finally {
      await session.close();
    }
  });

  // Only each engine's own CORS sentence is the browser's report. An application's error that names the header is its own.
  it("keeps the application's own console error that names a CORS header", async () => {
    const session = await BrowserSession.launch({ headed: false, viewport: "desktop", browser: TEST_BROWSER });
    try {
      const ctx = await session.newContext();
      await performAction(ctx, { kind: "navigate", url: `${app}/`, description: "/" });
      ctx.flushCapture();
      await performAction(ctx, { kind: "click", locator: { css: "#sync" }, description: 'click "Sync"' });
      expect(ctx.flushCapture().consoleErrors.map((event) => event.text)).toEqual(["Access-Control-Allow-Origin is missing on the sync API"]);
    } finally {
      await session.close();
    }
  });

  // A replay or verify against a build whose API's CORS does not allow the page cannot see the status,
  // so a failed request there does not show "GET …/prices → 500": only a 5xx or no connection does.
  it("says a check on the API cannot be checked, neither fixed nor still showing, when CORS kept the answer from the page", async () => {
    const finding = {
      id: "BMA-0001",
      title: `Loading / fails: GET 127.0.0.1:${API_PORT}/prices → 500`,
      url: `${app}/`,
      browser: TEST_BROWSER,
      viewport: "desktop",
      steps: [{ kind: "navigate", url: `${app}/`, description: "/" }],
      reproduction: { attempted: true, succeeded: true, note: "" },
      assertion: { kind: "http_status", method: "GET", url: `${api}/prices`, value: "500" },
    } as unknown as Finding;
    const result = await verifyFinding(finding, mkdtempSync(path.join(os.tmpdir(), "bma-verify-")));
    expect(result.status, result.message).toBe("steps_failed");
    expect(result.exitCode).toBe(2);
    expect(result.message).toContain(`BMA-0001 cannot be checked: the page got no answer to GET 127.0.0.1:${API_PORT}/prices that it could read`);
  });

  it("holds the POST a page sends there after a confirm was dismissed", async () => {
    const session = await BrowserSession.launch({ headed: false, viewport: "desktop", browser: TEST_BROWSER });
    try {
      const ctx = await session.newContext();
      ctx.guardDismiss = true;
      await performAction(ctx, { kind: "navigate", url: `${app}/`, description: "/" });
      ctx.flushCapture();
      await performAction(ctx, { kind: "click", locator: { css: "#archive" }, description: 'click "Archive"' });
      const held = ctx.flushCapture().network.filter((event) => event.failure === HELD_AFTER_DISMISS);
      expect(held.map((event) => `${event.method} ${event.url}`)).toEqual([`POST ${api}/archive`]);
      expect(received).toEqual([]);
    } finally {
      await session.close();
    }
  });
});
