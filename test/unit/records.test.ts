import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Assertion, BrowserAction, Capture, Finding } from "../../src/core/types.js";
import { namesRecord, sameRoute } from "../../src/core/scope.js";
import { creatorOf } from "../../src/explorer/explore.js";
import { replayValues } from "../../src/findings/identity.js";
import { RecordAddresses, recordAddressCode, recordPairs } from "../../src/findings/records.js";
import { findingSchema } from "../../src/findings/schema.js";
import { retargetSteps } from "../../src/findings/verify.js";
import { renderTest } from "../../src/report/tests.js";

const APP = "http://app.test";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** [recorded, where the replay ended, what the replay learns] */
const ENDINGS: Array<[string, string, Array<[string, string]>]> = [
  [`${APP}/app/projects/4`, `${APP}/app/projects/9`, [["/projects/4", "/projects/9"]]],
  // A hash route names the page of a single-page app.
  [`${APP}/#/projects/4`, `${APP}/#/projects/12`, [["/projects/4", "/projects/12"]]],
  [`${APP}/#/projects/4?tab=tasks`, `${APP}/#/projects/12?tab=tasks`, [["/projects/4", "/projects/12"]]],
  [`${APP}/orgs/3/projects/4/tasks`, `${APP}/orgs/7/projects/9/tasks`, [["/orgs/3", "/orgs/7"], ["/projects/4", "/projects/9"]]],
  [`${APP}/items/0b0f3a2e-5a1c-4c8e-9d2f-1a2b3c4d5e6f`, `${APP}/items/7c9e6679-7425-40de-944b-e07fc1f90ae7`, [["/items/0b0f3a2e-5a1c-4c8e-9d2f-1a2b3c4d5e6f", "/items/7c9e6679-7425-40de-944b-e07fc1f90ae7"]]],
  // The same address teaches nothing.
  [`${APP}/app/projects/4`, `${APP}/app/projects/4`, []],
  [`${APP}/app/projects/4`, `${APP}/app/projects/4/`, []],
  // Another page is not the record at another number: a redirect to the login page, a renamed page, another site.
  [`${APP}/app/projects/4`, `${APP}/login`, []],
  [`${APP}/app/dashboard`, `${APP}/app/projects`, []],
  [`${APP}/app/projects/4`, `${APP}/app/tasks/4`, []],
  [`${APP}/app/projects/4`, `${APP}/app/projects/4/edit`, []],
  [`${APP}/app/projects/4`, "http://other.test/app/projects/9", []],
  [`${APP}/app/projects/4`, `${APP}/app/projects/new`, []],
  // A number without a name before it could be any record's.
  [`${APP}/4`, `${APP}/9`, []],
  [`${APP}/#/4`, `${APP}/#/9`, []],
  [`${APP}/app/projects/4`, "about:blank", []],
];

const steps = (): BrowserAction[] => [
  { kind: "navigate", url: `${APP}/app`, description: "/app" },
  { kind: "fill", locator: { label: "Project name" }, value: "See /projects/4", description: 'fill Project name "See /projects/4"' },
  { kind: "submit", locator: { role: "button", name: "Create project" }, description: 'click "Create project"' },
  { kind: "navigate", url: `${APP}/app/projects/4`, description: "/app/projects/4", via: { role: "link", name: "Roadmap" } },
  { kind: "click", locator: { css: `a[href="${APP}/app/projects/4/tasks"], a[href="/app/projects/4/tasks"]`, role: "link", name: "Tasks" }, description: 'click "Tasks"', lands: `${APP}/app/projects/4/tasks` },
  { kind: "navigate", url: `${APP}/app/projects/4`, description: "/app/projects/4" },
  { kind: "drag", locator: { css: "#task-1" }, target: { css: '[data-drop="/projects/4/done"]' }, description: "drag the task" },
];

const capture = (network: Capture["network"]): Capture => ({ pageErrors: [], consoleErrors: [], network, navigations: [] });

describe("records at another number in a replay", () => {
  it("tells an address that names a record by its number", () => {
    expect(namesRecord(`${APP}/app/projects/4`)).toBe(true);
    expect(namesRecord(`${APP}/#/projects/4`)).toBe(true);
    expect(namesRecord(`${APP}/app/projects/4/activity`)).toBe(true);
    expect(namesRecord(`${APP}/app/settings`)).toBe(false);
    expect(namesRecord(`${APP}/app/projects?page=4`)).toBe(false);
    expect(namesRecord(`${APP}/#pricing`)).toBe(false);
    expect(namesRecord("about:blank")).toBe(false);
  });

  it.each(ENDINGS)("learns from %s ending on %s", (recorded, actual, pairs) => {
    expect(recordPairs(recorded, actual)).toEqual(pairs);
    // A replay follows a link only to the same page with other numbers.
    if (pairs.length > 0) expect(sameRoute(recorded, actual)).toBe(true);
  });

  it("uses what it learned in the steps that follow, and leaves what they type and how they are described", () => {
    const records = new RecordAddresses();
    const recorded = steps();
    expect(records.changed).toBe(false);
    expect(records.step(recorded[3]!)).toBe(recorded[3]);

    records.opened(`${APP}/app/projects/4`, `${APP}/app/projects/9`);
    expect(records.changed).toBe(true);
    const replayed = recorded.map((step) => records.step(step));
    expect(replayed[3]).toEqual({ kind: "navigate", url: `${APP}/app/projects/9`, description: "/app/projects/4", via: { role: "link", name: "Roadmap" } });
    expect(replayed[4]).toMatchObject({ locator: { css: `a[href="${APP}/app/projects/9/tasks"], a[href="/app/projects/9/tasks"]`, role: "link", name: "Tasks" }, lands: `${APP}/app/projects/9/tasks` });
    expect(replayed[5]!.url).toBe(`${APP}/app/projects/9`);
    expect(replayed[6]!.target).toEqual({ css: '[data-drop="/projects/9/done"]' });
    expect(replayed[1]).toEqual(recorded[1]);
    // The recorded steps are not touched.
    expect(recorded[3]!.url).toBe(`${APP}/app/projects/4`);
  });

  it("changes a number only where it is that record's", () => {
    const records = new RecordAddresses();
    records.opened(`${APP}/app/projects/4`, `${APP}/app/projects/9`);
    expect(records.inReplay("/api/projects/4/done")).toBe("/api/projects/9/done");
    expect(records.inReplay("/api/projects/4")).toBe("/api/projects/9");
    expect(records.inReplay("/api/projects/4?full=1 and /projects/4.json")).toBe("/api/projects/9?full=1 and /projects/9.json");
    expect(records.inReplay("/api/projects/42/done")).toBe("/api/projects/42/done");
    expect(records.inReplay("/api/projects/4-archived")).toBe("/api/projects/4-archived");
    expect(records.inReplay("/api/tasks/4")).toBe("/api/tasks/4");
    expect(records.inReplay("/api/subprojects/4")).toBe("/api/subprojects/4");
    expect(records.inRun("POST /api/projects/9/done failed, /api/projects/4/done did not")).toBe("POST /api/projects/4/done failed, /api/projects/4/done did not");
  });

  it("keeps two records apart when the replay's number for one is the run's number for the other", () => {
    const records = new RecordAddresses();
    records.opened(`${APP}/app/projects/4`, `${APP}/app/projects/5`);
    records.opened(`${APP}/app/projects/5`, `${APP}/app/projects/6`);
    expect(records.inReplay("/projects/4 then /projects/5")).toBe("/projects/5 then /projects/6");
    expect(records.inRun("/projects/5 then /projects/6")).toBe("/projects/4 then /projects/5");
  });

  it("puts a check in the replay's numbers when it is held, and what the replay saw back in the run's", () => {
    const recorded = steps();
    const values = replayValues(recorded);
    const check: Assertion = { kind: "http_status", value: "500", method: "POST", url: `${APP}/api/projects/4/done` };
    // Before the step that opens the record, the replay knows nothing.
    expect(values.fresh(check)).toBe(check);
    expect(values.steps(recorded)).toBe(recorded);
    expect(values.typed(recorded)).toBe(recorded);

    values.records.opened(`${APP}/app/projects/4`, `${APP}/app/projects/9`);
    expect(values.changed).toBe(false);
    expect(values.fresh(check)).toEqual({ ...check, url: `${APP}/api/projects/9/done` });
    expect(values.steps(recorded)[5]!.url).toBe(`${APP}/app/projects/9`);
    // The step player puts the numbers in itself, as it learns them.
    expect(values.typed(recorded)).toBe(recorded);
    const seen = capture([{ method: "POST", url: `${APP}/api/projects/9/done`, status: 500, resourceType: "fetch" }]);
    expect(values.recorded(seen).network[0]!.url).toBe(`${APP}/api/projects/4/done`);
    expect(values.recorded(`${APP}/app/projects/9`)).toBe(`${APP}/app/projects/4`);
  });

  it("works together with the address a replay signs up with", () => {
    const email = "qa.tester+bma-7f3a1c@example.com";
    const recorded: BrowserAction[] = [
      { kind: "fill", locator: { label: "Email" }, value: email, description: `fill Email "${email}"`, unique: true },
      { kind: "navigate", url: `${APP}/users/12?invited=${encodeURIComponent(email)}`, description: "/users/12" },
    ];
    const values = replayValues(recorded, "k3x9aa");
    values.records.opened(`${APP}/users/12`, `${APP}/users/30`);
    const own = "qa.tester+bma-7f3a1c-k3x9aa@example.com";
    expect(values.steps(recorded)[1]!.url).toBe(`${APP}/users/30?invited=${encodeURIComponent(own)}`);
    expect(values.typed(recorded)[1]!.url).toBe(`${APP}/users/12?invited=${encodeURIComponent(own)}`);
    expect(values.recorded(`${own} opened /users/30`)).toBe(`${email} opened /users/12`);
  });

  it("moves the address a step ended on with the others for verify --url", () => {
    const moved = retargetSteps(steps(), APP, "http://localhost:5173");
    expect(moved[3]).toMatchObject({ url: "http://localhost:5173/app/projects/4", via: { role: "link", name: "Roadmap" } });
    expect(moved[4]!.lands).toBe("http://localhost:5173/app/projects/4/tasks");
  });
});

const finding = (recorded: BrowserAction[], assertion: Assertion): Finding =>
  findingSchema.parse({
    id: "BMA-0001",
    title: "Marking all tasks done fails",
    category: "http-failure",
    severity: "high",
    confidence: "high",
    status: "confirmed",
    url: `${APP}/app/projects/4`,
    route: "/app/projects/:id",
    browser: "chromium",
    viewport: "desktop",
    description: "",
    expected: "",
    actual: "",
    signature: "net:POST:/api/projects/:id/done:500",
    steps: recorded,
    evidence: { console: [], network: [], summary: "" },
    timestamp: "2026-11-09T00:00:00.000Z",
    reproduction: { attempted: true, succeeded: true, note: "" },
    assertion,
  }) as Finding;

describe("the form of the crawl that created a record", () => {
  const submit = (accepted: boolean, ...values: string[]) => ({
    accepted,
    steps: [
      { kind: "navigate", url: `${APP}/app`, description: "/app" },
      ...values.map((value): BrowserAction => ({ kind: "fill", value, description: `fill "${value}"` })),
      { kind: "submit", description: 'click "Create"' },
    ] satisfies BrowserAction[],
  });
  const valid = submit(true, "Test User bma-1a2b3c", "42");
  const apostrophe = submit(true, "O'Brien bma-1a2b3c", "42");
  // The same name with an address the application refused.
  const refused = submit(false, "Test User bma-1a2b3c", "not-an-email");

  it("is the submit that typed what the link to the record says", () => {
    expect(creatorOf([valid, apostrophe], "Test User bma-1a2b3c")).toBe(valid.steps);
    expect(creatorOf([valid, apostrophe], "O'Brien bma-1a2b3c")).toBe(apostrophe.steps);
    // The link may say more than the name, in another case.
    expect(creatorOf([valid, apostrophe], "TEST USER BMA-1A2B3C · 0 tasks")).toBe(valid.steps);
    // The last of two that typed it.
    const again = submit(true, "Test User bma-1a2b3c");
    expect(creatorOf([valid, apostrophe, again], "Test User bma-1a2b3c")).toBe(again.steps);
  });

  it("is one the application accepted before one it refused", () => {
    expect(creatorOf([valid, apostrophe, refused], "Test User bma-1a2b3c")).toBe(valid.steps);
    expect(creatorOf([valid, refused], "View")).toBe(valid.steps);
    // A submit that created the record and then failed a request is still the one that typed its name.
    expect(creatorOf([apostrophe, refused], "Test User bma-1a2b3c")).toBe(refused.steps);
    expect(creatorOf([refused], "View")).toBe(refused.steps);
  });

  it("is the last submit when the link says nothing a form typed", () => {
    expect(creatorOf([valid, apostrophe], "View")).toBe(apostrophe.steps);
    // A short value, such as a number, is in many texts by chance.
    expect(creatorOf([submit(true, "42"), apostrophe], "Order 42")).toBe(apostrophe.steps);
    expect(creatorOf([], "Test User bma-1a2b3c")).toBeUndefined();
  });
});

describe("the exported test of steps that open a record", () => {
  const check: Assertion = { kind: "http_status", value: "500", method: "POST", url: `${APP}/api/projects/4/done` };

  it("keeps the fields in findings.json", () => {
    const parsed = finding(steps(), check);
    expect(parsed.steps[3]!.via).toEqual({ role: "link", name: "Roadmap" });
    expect(parsed.steps[4]!.lands).toBe(`${APP}/app/projects/4/tasks`);
  });

  it("goes where the link points, waits for the page a step ended on, and puts the number in what follows", () => {
    const spec = renderTest(finding(steps(), check));
    expect(spec).toContain(`import { test, expect, type Page } from "@playwright/test";`);
    // It reads the links once the page the last step left has stopped loading.
    expect(spec).toContain(`  await visit(() => through(page, here("${APP}/app/projects/4"), "link", "Roadmap"));`);
    expect(spec).toContain(`  await page.waitForURL((url) => opened(here("${APP}/app/projects/4/tasks"), url.href), { timeout: 5000 }).catch(() => undefined);`);
    // The later visit by address, the link's selector, and the request the check waits for.
    expect(spec).toContain(`  await visit(here("${APP}/app/projects/4"));`);
    expect(spec).toContain(`page.locator(here("a[href=\\"${APP}/app/projects/4/tasks\\"], a[href=\\"/app/projects/4/tasks\\"]"))`);
    expect(spec).toContain(`new URL(request.url()).pathname === here("/api/projects/4/done") && new URL(request.url()).host === "${new URL(APP).host}";`);
    // Nothing else goes through it: not the first page, not what the steps type.
    expect(spec).toContain(`  await page.goto("${APP}/app");`);
    expect(spec).toContain(`.fill("See /projects/4");`);
  });

  it("leaves a test alone when no step recorded how it came to a record", () => {
    const plain = steps().map(({ via: _via, lands: _lands, ...step }) => step);
    const spec = renderTest(finding(plain, check));
    expect(recordAddressCode(plain)).toBeUndefined();
    expect(spec).not.toMatch(/here\(|through\(|opened\(|type Page/);
    expect(spec).toContain(`  await visit("${APP}/app/projects/4");`);
  });

  it("learns in its own code what the replay learns", () => {
    // The code of the test file, run as the test would run it: what each ending teaches, then what `here` makes of some texts.
    const later: Array<[string, string]> = [
      [`${APP}/app/projects/4`, `${APP}/app/projects/5`],
      [`${APP}/app/projects/5`, `${APP}/app/projects/6`],
      [`${APP}/#/tasks/11`, `${APP}/#/tasks/2`],
    ];
    const texts = ["/projects/4 then /projects/5", "/api/projects/42/done", "/api/projects/4/done?x=/tasks/11", 'a[href="/#/tasks/11"]', "/tasks/11-old (/tasks/11)"];
    const endings = ENDINGS.filter(([, actual]) => actual.startsWith("http"));
    const script = [
      `type Page = any;`,
      ...recordAddressCode(steps())!.header,
      `const endings = ${JSON.stringify(endings.map(([recorded, actual]) => [recorded, actual]))}.map(([recorded, actual]: string[]) => {`,
      `  moved.clear();`,
      `  return { same: opened(recorded!, actual!), pairs: [...moved.entries()] };`,
      `});`,
      `moved.clear();`,
      `for (const [recorded, actual] of ${JSON.stringify(later)}) opened(recorded, actual);`,
      `console.log(JSON.stringify({ endings, texts: ${JSON.stringify(texts)}.map(here), through: typeof through }));`,
    ].join("\n");
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "bma-records-")), "header.ts");
    writeFileSync(file, script);
    const result = spawnSync(process.execPath, ["--import", "tsx", file], { cwd: root, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    const out = JSON.parse(result.stdout) as { endings: Array<{ same: boolean; pairs: Array<[string, string]> }>; texts: string[]; through: string };
    endings.forEach(([recorded, actual, pairs], index) => {
      expect(out.endings[index], `${recorded} -> ${actual}`).toEqual({ same: sameRoute(recorded, actual), pairs });
    });
    const records = new RecordAddresses();
    for (const [recorded, actual] of later) records.opened(recorded, actual);
    expect(out.texts).toEqual(texts.map(records.inReplay));
    expect(out.through).toBe("function");
  });
});
