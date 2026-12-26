import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ToolResultMessage } from "../../src/agent/provider.js";
import { verifyFinding } from "../../src/findings/verify.js";
import { findingsFileSchema } from "../../src/findings/schema.js";
import type { Finding } from "../../src/core/types.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst, TEST_BROWSER } from "../helpers/run.js";
import { ScriptedProvider, type ScriptCall, type ScriptStep } from "../helpers/scriptedprovider.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 4460;

interface Listed {
  buttons: Array<{ ref: string; text: string }>;
  forms: Array<{ ref: string; fields: Array<{ ref: string; label: string }>; submit?: { ref: string; text?: string } }>;
  targets?: Array<{ ref: string; text: string }>;
}

const listed = (results: ToolResultMessage[], index = 0) => JSON.parse(results[index]!.content) as Listed;
const fieldRef = (list: Listed, label: string) => {
  const found = list.forms.flatMap((form) => form.fields).find((field) => field.label === label) ?? list.targets?.find((target) => target.text === label);
  if (!found) throw new Error(`no field "${label}" in ${JSON.stringify(list)}`);
  return found.ref;
};
const buttonRef = (list: Listed, text: string) => {
  const found = list.buttons.find((button) => button.text === text);
  if (!found) throw new Error(`no button "${text}" in ${JSON.stringify(list.buttons)}`);
  return found.ref;
};
const submitRef = (list: Listed) => list.forms[0]!.submit!.ref;

const propose = (title: string, checks: Record<string, unknown>): ScriptCall => ({
  name: "propose_bug",
  input: { title, impact: "wrong_information", why_expected: "The page should do what it says it does.", basis: "convention", expected: "The page behaves correctly.", actual: "It does not.", ...checks },
});
const reproduce = (n: number): ScriptStep => ({ calls: [{ name: "request_reproduction", input: { hypothesis_id: `H-${n}` } }] });
const open = (page: string): ScriptStep => ({ calls: [{ name: "navigate_internal", input: { path: page } }, { name: "list_interactive_elements", input: {} }] });

/** One bug per new kind of check, each stated the way the agent would state what it saw. */
function script(): ScriptStep[] {
  let save = "";
  let due = "";
  return [
    // 0-4: a rename that is gone after a reload: the new name is hidden. The steps start at the first navigation.
    open("/rename"),
    { calls: (previous) => [{ name: "fill_input", input: { ref: fieldRef(listed(previous, 1), "New name"), value: "Launch plan" } }, { name: "click_element", input: { ref: submitRef(listed(previous, 1)) } }] },
    { calls: [{ name: "navigate_internal", input: { path: "/rename" } }] },
    { calls: [propose("A renamed project shows its old name again after a reload", { steps_from: "all", element: { text: "Launch plan" }, element_state: "hidden" })] },
    reproduce(1),
    // 5-8: one Enter adds the task twice.
    open("/tasks"),
    {
      calls: (previous) => {
        const title = fieldRef(listed(previous, 1), "Task title");
        return [
          { name: "fill_input", input: { ref: title, value: "Buy milk" } },
          { name: "press_key", input: { ref: title, key: "Enter" } },
        ];
      },
    },
    { calls: [propose("Pressing Enter in the task title field adds the task twice", { element: { text: "Buy milk" }, element_count: 2 })] },
    reproduce(2),
    // 9-12: Save stays enabled with a name over the limit.
    open("/profile"),
    {
      calls: (previous) => {
        save = submitRef(listed(previous, 1));
        return [{ name: "fill_input", input: { ref: fieldRef(listed(previous, 1), "Name"), value: "A name much longer than twenty characters" } }];
      },
    },
    { calls: () => [propose("The Save button stays enabled with a name over 20 characters", { element: { ref: save }, element_state: "enabled" })] },
    reproduce(3),
    // 13-16: checking an impossible date changes the field to another date.
    open("/dates"),
    {
      calls: (previous) => {
        due = fieldRef(listed(previous, 1), "Due date");
        return [
          { name: "fill_input", input: { ref: due, value: "2026-02-30" } },
          { name: "click_element", input: { ref: buttonRef(listed(previous, 1), "Check date") } },
        ];
      },
    },
    { calls: () => [propose("Checking the due date 2026-02-30 changes it to 2026-03-02", { element: { ref: due }, field_value: "2026-03-02" })] },
    reproduce(4),
    // 17-20: an error in the console and a message on the page, both stated: all must hold.
    open("/widget"),
    { calls: (previous) => [{ name: "click_element", input: { ref: buttonRef(listed(previous, 1), "Load widget") } }] },
    { calls: [propose("Loading the widget fails with an error", { visible_text: "Could not load the widget.", console_error: "Widget failed:" })] },
    reproduce(5),
    // 21-26: a dismissed prompt still sends the archive request. Then a claim the page showed before the click: the control check refuses it.
    open("/archive"),
    { calls: (previous) => [{ name: "click_element", input: { ref: buttonRef(listed(previous, 1), "Archive list") } }] },
    { calls: [{ name: "respond_dialog", input: { action: "dismiss" } }] },
    { calls: [propose("Dismissing the Archive this list prompt still archives the list", { request: { method: "POST", path: "/api/archive", status: 200 } })] },
    reproduce(6),
    { calls: [propose("Dismissing the archive prompt shows the list as Active", { element: { text: "Active" }, element_state: "visible" })] },
    reproduce(7),
    // 27-30: a claim the page showed before the click, and a request that fails only when a replay sends it again.
    // The failure is real but is not the claim: it is a finding of its own, and the claim is not confirmed.
    open("/status"),
    { calls: (previous) => [{ name: "click_element", input: { ref: buttonRef(listed(previous, 1), "Refresh status") } }] },
    { calls: [propose("Refreshing the status leaves it Active", { visible_text: "Active" })] },
    reproduce(8),
    // 31-34: a claim with no check, and a request that fails only when a replay sends it again. The claim is
    // attached to the failure's own finding, which keeps the failure's title.
    open("/status"),
    { calls: (previous) => [{ name: "click_element", input: { ref: buttonRef(listed(previous, 1), "Sync status") } }] },
    { calls: [propose("Syncing the status does nothing", {})] },
    reproduce(9),
  ];
}

const TITLES = [
  "A renamed project",
  "Pressing Enter in the task title",
  "The Save button stays enabled",
  "Checking the due date",
  "Loading the widget fails",
  "Dismissing the Archive this list prompt",
];

/** Runs every exported test of a run folder with Playwright Test and returns each test's status by finding ID. */
function runExportedTests(testsDir: string): Map<string, string> {
  const config = path.join(testsDir, "playwright.config.mjs");
  writeFileSync(config, `export default { testDir: ".", timeout: 30000, workers: 3 };\n`);
  const result = spawnSync(process.execPath, [path.join(root, "node_modules", "@playwright", "test", "cli.js"), "test", "--config", config, "--reporter=json"], {
    cwd: testsDir,
    encoding: "utf8",
    env: { ...process.env, CI: "1", NODE_PATH: path.join(root, "node_modules") },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 180_000,
  });
  if (!result.stdout.trim()) throw new Error(`Playwright gave no report:\n${result.stderr.slice(0, 4000)}`);
  const report = JSON.parse(result.stdout) as { suites: Array<{ specs: Array<{ title: string; tests: Array<{ results: Array<{ status: string; error?: { message?: string } }> }> }> }> };
  const statuses = new Map<string, string>();
  for (const suite of report.suites) {
    for (const spec of suite.specs) {
      const outcome = spec.tests[0]!.results[0]!;
      statuses.set(spec.title.split(" ")[0]!, `${outcome.status}${outcome.error?.message ? `: ${outcome.error.message.slice(0, 600)}` : ""}`);
    }
  }
  return statuses;
}

describe("richer assertions: element state, counts, field values, console errors, requests, and the control check", () => {
  let fixture: Fixture;
  let provider: ScriptedProvider;
  let result: Awaited<ReturnType<typeof runAgainst>>;
  let mine: Finding[];

  beforeAll(async () => {
    fixture = await startFixture("assertions", PORT);
    provider = new ScriptedProvider(script());
    result = await runAgainst(fixture.url, { maxPages: 1, agent: { provider, maxSteps: 40, maxTokens: 10_000_000, maxActions: 60 } });
    mine = TITLES.map((title) => result.findings.find((finding) => finding.title.startsWith(title))!);
  }, 400_000);

  afterAll(async () => {
    await fixture.stop();
  });

  it("confirms each bug by the check the agent stated, and saves that check", () => {
    const errors = provider.results.flatMap((turn, index) => turn.filter((message) => message.isError).map((message) => `${index}: ${message.content}`));
    expect(errors).toEqual([]);
    for (const [index, finding] of mine.entries()) expect(finding?.status, `${TITLES[index]}: ${JSON.stringify(finding?.reproduction)}`).toBe("confirmed");
    const [rename, enter, save, date, widget, archive] = mine.map((finding) => finding.assertion);
    expect(rename).toEqual({ kind: "element_state", value: "hidden", element: { text: "Launch plan" } });
    expect(enter).toEqual({ kind: "element_count", value: "2", element: { text: "Buy milk" } });
    expect(save).toMatchObject({ kind: "element_state", value: "enabled" });
    expect(save?.element).toBeDefined();
    expect(date).toMatchObject({ kind: "field_value", value: "2026-03-02" });
    expect(widget).toEqual({
      kind: "all",
      value: "",
      all: [
        { kind: "visible_text", value: "Could not load the widget." },
        { kind: "console_error", value: "Widget failed:" },
      ],
    });
    expect(archive).toMatchObject({ kind: "http_status", method: "POST", value: "200" });
    expect(mine[1]!.evidence.summary).toBe('The last step adds 2 visible elements that match "Buy milk"');
    expect(mine[4]!.evidence.console[0]?.text).toMatch(/Widget failed:/);
    expect(mine[5]!.evidence.network[0]).toMatchObject({ method: "POST", status: 200 });
    const file = JSON.parse(readFileSync(result.paths.findings, "utf8"));
    expect(() => findingsFileSchema.parse(file)).not.toThrow();
  });

  it("refuses a check that already held right before the last step", () => {
    const control = provider.resultData(27, 0);
    expect(control.status).toBe("suspected");
    expect(control.note).toMatch(/already held right before the last step/);
    // The finding says so too, for a reviewer who reads the report and not the agent's transcript.
    const suspected = result.findings.find((finding) => finding.id === control.finding_id);
    expect(suspected?.proof?.suspected).toMatch(/already held right before the last step/);
  });

  it("records a new failure in the replay under its own title, not as proof of a claim whose check did not show it", () => {
    const refused = provider.resultData(31, 0);
    expect(refused.status, JSON.stringify(refused)).toBe("suspected");
    expect(refused.note).toMatch(/already held right before the last step/);
    const claim = result.findings.find((item) => item.id === refused.finding_id);
    expect(claim?.title).toBe("Refreshing the status leaves it Active");
    expect(claim?.status).toBe("suspected");
    expect(claim?.evidence.network).toEqual([]);
    // The replay's POST /api/refresh got a 500 the live click did not. It is recorded with a title and evidence about that request.
    const refresh = result.findings.filter((item) => item.evidence.network.some((event) => event.url.endsWith("/api/refresh")));
    expect(refresh).toHaveLength(1);
    expect(refresh[0]!.status).toBe("confirmed");
    expect(refresh[0]!.signature).toMatch(/^net:POST:.*\/api\/refresh:500$/);
    expect(refresh[0]!.title).toMatch(/\/api\/refresh/);
    expect(refresh[0]!.evidence.summary).toMatch(/POST \/api\/refresh.*500/);
    expect(refused.note).toContain(`recorded on its own as ${refresh[0]!.id}`);
  });

  it("attaches a claim with no check to the new failure its replay showed, which keeps its own title and evidence", () => {
    const attached = provider.resultData(35, 0);
    const sync = result.findings.filter((item) => item.evidence.network.some((event) => event.url.endsWith("/api/sync")));
    expect(sync).toHaveLength(1);
    expect(attached.finding_id, JSON.stringify(attached)).toBe(sync[0]!.id);
    expect(attached.status).toBe("confirmed");
    expect(attached.note).toMatch(/already records this failure/);
    expect(sync[0]!.signature).toMatch(/^net:POST:.*\/api\/sync:500$/);
    expect(sync[0]!.title).toMatch(/\/api\/sync/);
    expect(sync[0]!.evidence.summary).toMatch(/POST \/api\/sync.*500/);
    expect(result.findings.some((item) => item.title === "Syncing the status does nothing")).toBe(false);
  });

  it("records what the replay saw beside each check, what the page held before the last step, and a marked screenshot", () => {
    const [rename, enter, save, date, widget, archive] = mine.map((finding) => finding.proof);
    expect(rename?.observed).toEqual(['no visible element matched "Launch plan"']);
    expect(rename?.before).toEqual(['"Launch plan" was visible']);
    expect(enter?.observed).toEqual(['the last step added 2 visible elements that match "Buy milk"']);
    // Before the last step the count is how many rows there were: the fixture keeps the ones earlier replays added.
    expect(enter?.before?.[0]).toMatch(/^\d+ visible elements? matched "Buy milk"$/);
    expect(enter?.line).toMatch(
      /^Expected: The page behaves correctly\. After the steps, the last step added 2 visible elements that match "Buy milk", and right before the last step, \d+ visible elements? matched "Buy milk"\.$/,
    );
    expect(save?.observed[0]).toMatch(/ was enabled$/);
    expect(save?.before?.[0]).toMatch(/ was disabled$/);
    expect(date?.observed[0]).toMatch(/ held "2026-03-02"$/);
    expect(widget?.observed).toEqual(['the page showed "Could not load the widget."', expect.stringMatching(/^the page logged "Widget failed:/)]);
    expect(archive?.observed[0]).toMatch(/^the page sent POST \/\S+ after the dialog was dismissed$|^POST \/\S+ got 200$/);
    for (const finding of mine) {
      expect(finding.proof?.shown, finding.title).toBeGreaterThanOrEqual(1);
      expect(finding.rationale?.text, finding.title).toBe("The page should do what it says it does.");
      expect(finding.impact).toBe("wrong_information");
      expect(finding.severity).toBe("medium");
    }
    // The element the check names, boxed: a crop of the screen, not the whole of it.
    const marked = mine[2]!.evidence.marked;
    expect(marked).toBe(`screenshots/${mine[2]!.id}-marked.png`);
    const png = readFileSync(path.join(path.dirname(result.paths.findings), marked!));
    expect(png.readUInt32BE(16)).toBeLessThan(1440);
  });

  it("refuses checks that prove nothing: a field holding what was typed, a field_value without a field", async () => {
    const guard = new ScriptedProvider([
      open("/dates"),
      {
        calls: (previous) => {
          const due = fieldRef(listed(previous, 1), "Due date");
          return [
            { name: "fill_input", input: { ref: due, value: "2026-02-30" } },
            propose("The due date field keeps an impossible date", { element: { ref: due }, field_value: "2026-02-30" }),
            propose("The due date field changes the date", { element: { text: "Due date" }, field_value: "2026-03-02" }),
            propose("Some element count changes", { element_count: 2 }),
            propose("Visible and added at once", { element: { text: "Due date" }, element_state: "visible", element_count: 1 }),
          ];
        },
      },
    ]);
    await runAgainst(fixture.url, { maxPages: 1, agent: { provider: guard, maxSteps: 5, maxTokens: 1_000_000, maxActions: 10 } });
    expect(guard.resultData(1, 1).error).toMatch(/is what the steps type into that field/);
    expect(guard.resultData(1, 2).error).toMatch(/field_value needs element.ref/);
    expect(guard.resultData(1, 3).error).toMatch(/need element/);
    expect(guard.resultData(1, 4).error).toMatch(/Pass either element_state or element_count, not both/);
  }, 120_000);

  it("types the browser's date for the today edge case, and says what to look for", async () => {
    const agent = new ScriptedProvider([
      open("/dates"),
      { calls: (previous) => [{ name: "fill_input", input: { ref: fieldRef(listed(previous, 1), "Due date"), variant: "today" } }] },
    ]);
    await runAgainst(fixture.url, { maxPages: 1, agent: { provider: agent, maxSteps: 5, maxTokens: 1_000_000, maxActions: 10 } });
    // The test's browser is in this machine's timezone.
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    expect(agent.resultData(1, 0).typed).toBe(today);
    expect(agent.resultData(1, 0).note).toMatch(/today's date in the browser's timezone.*not overdue/);
  }, 120_000);

  it("fails every check while the bug shows and passes it after the fix, through verify and the exported test", async () => {
    const before = new Map<string, number>();
    for (const finding of mine) before.set(finding.id, (await verifyFinding(finding, result.dir)).exitCode);
    const testsDir = path.join(result.dir, "tests");
    const spec = readFileSync(path.join(testsDir, `${mine[1]!.id}.spec.ts`), "utf8");
    // The count is taken right before the last step, as the live verifier takes it.
    expect(spec).toMatch(/const before = await page\.getByText\("Buy milk", \{ exact: true \}\)\.filter\(\{ visible: true \}\)\.count\(\);\n {2}await .*\.press\("Enter"\);/);
    const checks = TEST_BROWSER === "chromium" ? runExportedTests(testsDir) : undefined;

    await fixture.stop();
    fixture = await startFixture("assertions", PORT, { BUGS: "0" });
    const after = new Map<string, number>();
    for (const finding of mine) after.set(finding.id, (await verifyFinding(finding, result.dir)).exitCode);
    const fixedChecks = TEST_BROWSER === "chromium" ? runExportedTests(testsDir) : undefined;

    for (const finding of mine) {
      const label = `${finding.id} ${finding.title}`;
      expect(before.get(finding.id), `verify before: ${label}`).toBe(1);
      expect(after.get(finding.id), `verify after: ${label}`).toBe(0);
      if (checks) expect(checks.get(finding.id), `test before: ${label}`).toMatch(/^failed/);
      if (fixedChecks) expect(fixedChecks.get(finding.id), `test after: ${label}`).toBe("passed");
    }
  }, 600_000);

  it("confirms none of them on the clean build", async () => {
    // The previous test left the clean build running.
    const clean = new ScriptedProvider(script());
    const run = await runAgainst(fixture.url, { maxPages: 1, agent: { provider: clean, maxSteps: 40, maxTokens: 10_000_000, maxActions: 60 } });
    const agentConfirmed = run.findings.filter((finding) => finding.status === "confirmed" && finding.signature.startsWith("agent:"));
    expect(agentConfirmed.map((finding) => finding.title)).toEqual([]);
    // The clean build answers every refresh and sync, so no request finding comes from them either.
    expect(run.findings.filter((finding) => /\/api\/(refresh|sync)/.test(finding.signature)).map((finding) => finding.title)).toEqual([]);
  }, 400_000);
});
