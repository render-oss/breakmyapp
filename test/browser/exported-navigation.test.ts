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
 *   /signup    a form whose page is busy for a moment once it is sent, as a page is that renders or
 *              runs its scripts on a loaded machine. The account exists, and /account shows it, only
 *              once the browser has stored the cookie of the answer to the form.
 *   /gone      the server closes the connection without an answer: the test's own navigation fails,
 *              and nothing of the page's took its place.
 *   /no-content  answers 204: the browser drops the test's own navigation, and nothing of the page's
 *              took its place. Counted, so a test that goes again shows.
 *   /export    a link and a form whose answer is a file to save (/export.csv): a navigation the page
 *              starts that commits no document. /done is where the test goes next.
 */
/** How many requests for /no-content the server has had. */
let noContent = 0;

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
    if (url.pathname === "/signup" && request.method === "POST") {
      request.resume();
      return void request.on("end", () => {
        response.writeHead(303, { location: "/account", "set-cookie": "session=new; Path=/" });
        response.end();
      });
    }
    if (url.pathname === "/signup") {
      const busy = "setTimeout(() => { const until = Date.now() + 300; while (Date.now() < until); })";
      return html(response, `<form method="post" action="/signup" onsubmit="${busy}"><input name="name" aria-label="Name"><button type="submit">Create account</button></form>`);
    }
    if (url.pathname === "/gone") return void request.socket.destroy();
    if (url.pathname === "/no-content") {
      noContent += 1;
      response.writeHead(204);
      return void response.end();
    }
    if (url.pathname === "/export") return html(response, `<a href="/export.csv">Export CSV</a><form method="post" action="/export.csv"><button type="submit">Download</button></form>`);
    if (url.pathname === "/export.csv") {
      request.resume();
      response.writeHead(200, { "content-type": "text/csv", "content-disposition": 'attachment; filename="projects.csv"' });
      return void response.end("name\nRoadmap\n");
    }
    if (url.pathname === "/done") return html(response, "<h1>Done</h1>");
    if (url.pathname === "/account") return html(response, /session=new/.test(request.headers.cookie ?? "") ? "<h1>Account</h1>" : "<h1>Log in</h1>");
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
  return (await runReport(name, body)).outcome;
}

/** As runSpec, with the annotations the test added to its report. */
async function runReport(name: string, body: string[]): Promise<{ outcome: string; notes: string[] }> {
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
  type Note = { type: string; description?: string };
  const report = JSON.parse(stdout) as {
    stderr?: string;
    suites: Array<{ specs: Array<{ tests: Array<{ annotations?: Note[]; results: Array<{ status: string; error?: { message?: string }; annotations?: Note[] }> }> }> }>;
  };
  if (report.stderr !== undefined) throw new Error(`Playwright gave no report:\n${report.stderr}`);
  const test = report.suites[0]?.specs[0]?.tests[0];
  const last = test?.results.at(-1);
  const notes = [...(test?.annotations ?? []), ...(last?.annotations ?? [])].map((note) => `${note.type}: ${note.description ?? ""}`);
  return { outcome: last?.status === "passed" ? "passed" : `failed: ${last?.error?.message ?? last?.status ?? "no result"}`, notes: [...new Set(notes)] };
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

  it("goes again once the page the application went to has loaded, and says so in the test's report", async () => {
    const code = stepsCode(steps("/timed"));
    expect(code.at(-1)).toBe(`  await visit(${JSON.stringify(`${base}/app`)});`);
    const { outcome, notes } = await runReport("timed", [...code, ...arrived]);
    expect(outcome).toBe("passed");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(new RegExp(`^navigation: The page went to ${base}/app\\?from=page itself while the test was going to ${base}/app\\.`));
  });

  it("fails with the browser's error, at once, when the test's own navigation fails and nothing of the page's took its place", async () => {
    const code = stepsCode([...steps("/timed").slice(0, 1), { kind: "navigate", url: `${base}/gone`, description: "/gone" }]);
    const { outcome, notes } = await runReport("gone", code);
    expect(outcome).toMatch(/^failed: Error: page\.goto: /);
    expect(notes).toEqual([]);
  });

  // An answer with no content drops the test's own navigation with the error a page's navigation would
  // cause (ERR_ABORTED in Chromium, NS_BINDING_ABORTED in Firefox), though the page started none. The
  // test fails with it the first time, and asks the server once.
  it("fails with the browser's error the first time when an answer with no content drops the test's own navigation", async () => {
    noContent = 0;
    const code = stepsCode([...steps("/timed").slice(0, 1), { kind: "navigate", url: `${base}/no-content`, description: "/no-content" }]);
    const { outcome, notes } = await runReport("no-content", code);
    expect(outcome).toMatch(/^failed: Error: page\.goto: /);
    expect(notes).toEqual([]);
    expect(noContent).toBe(1);
  });

  it("waits until nothing loads before it goes again, so its own dropped navigation cannot interrupt the next", async () => {
    expect(await runSpec("released", [...stepsCode(steps("/released")), ...arrived])).toBe("passed");
  });

  // WebKit sends a form a moment after the click, and Playwright's click can return before WebKit says
  // it is navigating. The test's navigation then stops the form's without an error, and the cookie of
  // the answer is never stored: the account is not signed in, and every later step fails.
  it("lets a form the last step sent finish before it goes, so the account the form created is signed in", async () => {
    const signUp: BrowserAction[] = [
      { kind: "navigate", url: `${base}/signup`, description: "/signup" },
      { kind: "click", locator: { role: "button", name: "Create account" }, description: 'click "Create account"' },
      { kind: "navigate", url: `${base}/account`, description: "/account" },
    ];
    const signedIn = [`  await expect(page.getByRole("heading", { name: "Account" })).toBeVisible({ timeout: 2000 });`];
    for (const round of [1, 2, 3]) expect(await runSpec(`signup-${round}`, [...stepsCode(signUp), ...signedIn]), `round ${round}`).toBe("passed");
  });

  // A file to save is a navigation the page started that never commits a document. Firefox reports
  // neither a failure nor a new document for it, only the download, so that has to end the wait too.
  it.each([
    ["a link", { kind: "click", locator: { role: "link", name: "Export CSV" }, description: 'click "Export CSV"' }],
    ["a form", { kind: "click", locator: { role: "button", name: "Download" }, description: 'click "Download"' }],
  ] satisfies Array<[string, BrowserAction]>)("goes on after %s whose answer is a file to save", async (name, click) => {
    const exported: BrowserAction[] = [{ kind: "navigate", url: `${base}/export`, description: "/export" }, click, { kind: "navigate", url: `${base}/done`, description: "/done" }];
    const { outcome, notes } = await runReport(`download-${name.replace(" ", "-")}`, [...stepsCode(exported), `  await expect(page.getByRole("heading", { name: "Done" })).toBeVisible();`]);
    expect(outcome).toBe("passed");
    expect(notes).toEqual([]);
  });
});
