import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BrowserAction } from "../../src/core/types.js";
import { stepsCode } from "../../src/report/tests.js";
import { TEST_BROWSER } from "../helpers/run.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * An application whose "Save" button takes the page to /app a moment later, as a form does that
 * redirects once it is saved. The server answers the test's own first request for /app three
 * seconds late, so the page's navigation starts while the test's is waiting for its answer.
 *
 *   /timed     the page goes one second after the click: the two overlap in every engine
 *   /released  the page goes as soon as the server has the test's request for /app. In Chromium
 *              the test's navigation is then dropped, and one started at once after it is
 *              interrupted too. Firefox and WebKit stop the page's request when the test
 *              navigates, so there the page never goes and nothing overlaps.
 */
function startApp(): Promise<Server> {
  let asked = 0;
  let waiting: ServerResponse | undefined;
  const html = (response: ServerResponse, body: string) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>Overlap</title>${body}`);
  };
  const start = (response: ServerResponse, onclick: string) => {
    asked = 0;
    waiting = undefined;
    html(response, `<button onclick="${onclick}">Save</button>`);
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://overlap.test");
    if (url.pathname === "/timed") return start(response, "setTimeout(() => { location.href = '/app?from=page'; }, 1000)");
    if (url.pathname === "/released") return start(response, "fetch('/when-asked').then(() => { location.href = '/app?from=page'; })");
    if (url.pathname === "/when-asked") {
      waiting = response;
      return;
    }
    if (url.pathname === "/app") {
      if (url.searchParams.has("from")) return html(response, "<h1>App</h1>");
      asked += 1;
      waiting?.end("go");
      waiting = undefined;
      return void setTimeout(() => html(response, "<h1>App</h1>"), asked === 1 ? 3_000 : 0);
    }
    response.writeHead(404);
    response.end();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/**
 * Runs one Playwright test made of these lines and returns "passed" or the error it failed with.
 * The application is served by this process, so the run must not block it.
 */
async function runSpec(name: string, body: string[]): Promise<string> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bma-overlap-"));
  writeFileSync(path.join(dir, "playwright.config.mjs"), `export default { testDir: ".", timeout: 30000, workers: 1 };\n`);
  writeFileSync(
    path.join(dir, `${name}.spec.ts`),
    [`import { test, expect } from "@playwright/test";`, ``, `test.use({ browserName: ${JSON.stringify(TEST_BROWSER)} });`, ``, `test(${JSON.stringify(name)}, async ({ page }) => {`, ...body, `});`, ``].join("\n"),
  );
  const stdout = await new Promise<string>((resolve) => {
    const args = [path.join(root, "node_modules", "@playwright", "test", "cli.js"), "test", "--config", path.join(dir, "playwright.config.mjs"), "--reporter=json"];
    const options = { cwd: dir, env: { ...process.env, CI: "1", NODE_PATH: path.join(root, "node_modules") }, maxBuffer: 16 * 1024 * 1024, timeout: 120_000 };
    // A failed test ends the command with an error; the report on stdout says which.
    execFile(process.execPath, args, options, (_error, out, err) => resolve(out.trim() ? out : JSON.stringify({ suites: [], stderr: err.slice(0, 4000) })));
  });
  const report = JSON.parse(stdout) as { stderr?: string; suites: Array<{ specs: Array<{ tests: Array<{ results: Array<{ status: string; error?: { message?: string } }> }> }> }> };
  if (report.stderr !== undefined) throw new Error(`Playwright gave no report:\n${report.stderr}`);
  const last = report.suites[0]?.specs[0]?.tests[0]?.results.at(-1);
  return last?.status === "passed" ? "passed" : `failed: ${last?.error?.message ?? last?.status ?? "no result"}`;
}

describe("an exported test whose navigation overlaps one the page started", () => {
  let server: Server;
  let base: string;
  const DROPPED = /interrupted by another navigation|ERR_ABORTED|NS_BINDING_ABORTED/;
  const steps = (start: string): BrowserAction[] => [
    { kind: "navigate", url: `${base}${start}`, description: start },
    { kind: "click", locator: { role: "button", name: "Save" }, description: 'click "Save"' },
    { kind: "navigate", url: `${base}/app`, description: "/app" },
  ];
  // The test ends on the page it went to, not on the one the application took it to.
  const arrived = [`  await page.waitForLoadState();`, `  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe("/app");`, `  await expect(page.getByRole("heading", { name: "App" })).toBeVisible();`];

  beforeAll(async () => {
    server = await startApp();
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("is dropped by the browser when the test only calls page.goto", async () => {
    // The control: the same steps as a test wrote them before, to show the overlap is real in this engine.
    const plain = [`  await page.goto(${JSON.stringify(`${base}/timed`)});`, `  await page.getByRole("button", { name: "Save", exact: true }).first().click();`, `  await page.goto(${JSON.stringify(`${base}/app`)});`];
    expect(await runSpec("plain", [...plain, ...arrived])).toMatch(DROPPED);
  });

  it("goes again once the page the application went to has loaded", async () => {
    const code = stepsCode(steps("/timed"));
    expect(code.at(-1)).toBe(`  await visit(${JSON.stringify(`${base}/app`)});`);
    expect(await runSpec("timed", [...code, ...arrived])).toBe("passed");
  });

  it("waits until nothing loads before it goes again, so its own dropped navigation cannot interrupt the next", async () => {
    expect(await runSpec("released", [...stepsCode(steps("/released")), ...arrived])).toBe("passed");
  });
});
