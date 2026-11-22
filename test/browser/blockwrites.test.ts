import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserSession, type SessionContext } from "../../src/browser/session.js";
import { navigate, performAction } from "../../src/browser/actions.js";
import { TEST_BROWSER } from "../helpers/run.js";

const PORT = 4482 + Number(process.env.BMA_PORT_OFFSET ?? 0);
const API = PORT + 1;

// Without --allow-writes, a write to the application's API is blocked and listed, and a write to a known
// vendor is answered by the run itself, so the page never handles a failure the run caused.
describe("the write block without --allow-writes", () => {
  const received: string[] = [];
  let app: Server;
  let api: Server;
  let session: BrowserSession;
  let ctx: SessionContext;

  beforeAll(async () => {
    const page = `<!doctype html><title>start</title>
<button id="track" onclick="fetch('https://api.segment.io/v1/t', { method: 'POST', body: 'event' }).then((r) => (document.title = 'vendor ' + r.status), () => (document.title = 'vendor failed'))">Track</button>
<button id="save" onclick="fetch('http://127.0.0.1:${API}/save', { method: 'POST', body: 'draft' }).then((r) => (document.title = 'app ' + r.status), () => (document.title = 'app failed'))">Save</button>`;
    app = createServer((req, res) => {
      if (req.method !== "GET") received.push(`app ${req.method} ${req.url}`);
      res.writeHead(200, { "content-type": "text/html" });
      res.end(page);
    });
    api = createServer((req, res) => {
      if (req.method !== "GET" && req.method !== "OPTIONS") received.push(`api ${req.method} ${req.url}`);
      res.writeHead(204, { "access-control-allow-origin": "*" });
      res.end();
    });
    await new Promise<void>((resolve) => app.listen(PORT, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => api.listen(API, "127.0.0.1", resolve));
    session = await BrowserSession.launch({ headed: false, viewport: "desktop", browser: TEST_BROWSER, blockWrites: true });
    ctx = await session.newContext();
    await navigate(ctx, `http://127.0.0.1:${PORT}/`);
  });

  afterAll(async () => {
    await session?.close();
    await new Promise((resolve) => app.close(resolve));
    await new Promise((resolve) => api.close(resolve));
  });

  it("answers a known vendor's write itself, so the page sees a success and nothing is listed as blocked", async () => {
    ctx.resetCapture();
    await performAction(ctx, { kind: "click", locator: { css: "#track" }, description: 'click "Track"' });
    await ctx.page.waitForFunction(() => document.title.startsWith("vendor"));
    expect(await ctx.page.title()).toBe("vendor 200");
    expect(ctx.peekCapture().blockedWrites).toBeUndefined();
  });

  it("blocks the application's write to its API on another origin, and lists it", async () => {
    ctx.resetCapture();
    await performAction(ctx, { kind: "click", locator: { css: "#save" }, description: 'click "Save"' });
    await ctx.page.waitForFunction(() => document.title.startsWith("app"));
    expect(await ctx.page.title()).toBe("app failed");
    expect(ctx.peekCapture().blockedWrites).toEqual([`POST 127.0.0.1:${API}/save`]);
    expect(received).toEqual([]);
  });
});
