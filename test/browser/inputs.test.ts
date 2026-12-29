import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ToolResultMessage } from "../../src/agent/provider.js";
import { findingsFileSchema } from "../../src/findings/schema.js";
import type { Finding } from "../../src/core/types.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst, TEST_BROWSER } from "../helpers/run.js";
import { ScriptedProvider, type ScriptCall } from "../helpers/scriptedprovider.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 4440;

interface Listed {
  buttons: Array<{ ref: string; text: string; opens_popup?: boolean }>;
  forms: Array<{ ref: string; fields: Array<{ ref: string; label: string; type: string; takes_file?: boolean }>; submit?: { ref: string } }>;
  targets?: Array<{ ref: string; text: string; hover?: boolean; draggable?: boolean; accepts_drop?: boolean; editable?: boolean }>;
  keyboard_shortcuts?: string;
}

const data = (results: ToolResultMessage[], index = 0) => JSON.parse(results[index]!.content) as Record<string, unknown>;
const listed = (results: ToolResultMessage[], index = 0) => data(results, index) as unknown as Listed;
const targetRef = (list: Listed, text: string) => {
  const found = list.targets?.find((target) => target.text === text);
  if (!found) throw new Error(`no target "${text}" in ${JSON.stringify(list.targets)}`);
  return found.ref;
};
const buttonRef = (list: Listed, text: string) => {
  const found = list.buttons.find((button) => button.text === text);
  if (!found) throw new Error(`no button "${text}" in ${JSON.stringify(list.buttons)}`);
  return found.ref;
};

/** Runs the exported Playwright tests and returns how many passed and failed. */
function runExportedTests(testsDir: string): { passed: number; failed: number; output: string } {
  const config = path.join(testsDir, "playwright.config.mjs");
  writeFileSync(config, `export default { testDir: ".", timeout: 30000, reporter: "line", workers: 2 };\n`);
  const result = spawnSync(process.execPath, [path.join(root, "node_modules", "@playwright", "test", "cli.js"), "test", "--config", config], {
    cwd: testsDir,
    encoding: "utf8",
    // The specs sit in a temporary run folder: @playwright/test resolves from this checkout.
    env: { ...process.env, CI: "1", NODE_PATH: path.join(root, "node_modules") },
    timeout: 120_000,
  });
  const output = `${result.stdout}\n${result.stderr}`;
  const count = (word: string) => Number(output.match(new RegExp(`(\\d+) ${word}`))?.[1] ?? 0);
  return { passed: count("passed"), failed: count("failed"), output };
}

describe("agent inputs: hover, keys, scroll, drag, upload, and dialogs", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startFixture("inputs", PORT);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("confirms a bug through each input, writes valid findings, and exports tests that fail on the bugs and pass on the fix", async () => {
    let tasks: Listed | undefined;
    const propose = (title: string, visible_text: string): ScriptCall => ({
      name: "propose_bug",
      input: { title, impact: "wrong_information", why_expected: "The page should do what it says it does.", basis: "convention", expected: "The page behaves correctly.", actual: `The page shows "${visible_text}".`, visible_text },
    });
    const provider = new ScriptedProvider([
      // 0-1: a page-wide shortcut with no target.
      { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
      { calls: [{ name: "press_key", input: { key: "/" } }] },
      // 2-3: Enter in a search field outside any form.
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const search = targetRef(listed(previous), "Search");
          return [
            { name: "fill_input", input: { ref: search, value: "apple" } },
            { name: "press_key", input: { ref: search, key: "Enter" } },
          ];
        },
      },
      // 4-7: a tooltip shown on hover, proposed and reproduced.
      { calls: [{ name: "navigate_internal", input: { path: "/tasks" } }, { name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          tasks = listed(previous, 1);
          return [{ name: "hover_element", input: { ref: targetRef(tasks, "High") } }];
        },
      },
      { calls: [propose("Hovering the High priority badge shows the tooltip Low priority", "Low priority")] },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
      // 8: a drag that saves and fails.
      { calls: () => [{ name: "drag_element", input: { ref: targetRef(tasks!, "Write tests High"), to: targetRef(tasks!, "Ship it Low") } }] },
      // 9-12: a confirm left open, read in the page state, dismissed, and the dismissal still archives.
      { calls: () => [{ name: "navigate_internal", input: { path: "/tasks" } }, { name: "list_interactive_elements", input: {} }] },
      { calls: (previous) => [{ name: "click_element", input: { ref: buttonRef(listed(previous, 1), "Archive list") } }] },
      { calls: [{ name: "get_page_state", input: {} }] },
      { calls: [{ name: "respond_dialog", input: { action: "dismiss" } }] },
      { calls: [propose("Dismissing the Archive this list prompt archives the list anyway", "Archived")] },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-2" } }] },
      // 15-18: an upload of a PNG that the form rejects.
      { calls: [{ name: "navigate_internal", input: { path: "/upload" } }, { name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const form = listed(previous, 1).forms[0]!;
          const file = form.fields.find((field) => field.takes_file)!;
          return [
            { name: "upload_file", input: { ref: file.ref, kind: "image" } },
            { name: "click_element", input: { ref: form.submit!.ref } },
          ];
        },
      },
      { calls: [propose("Uploading a PNG avatar is rejected as not a JPG or PNG", "Only JPG and PNG images are allowed.")] },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-3" } }] },
      // 19-20: scrolling to the end of a page that loads more.
      { calls: [{ name: "navigate_internal", input: { path: "/feed" } }] },
      { calls: [{ name: "scroll", input: { direction: "bottom" } }] },
      // 21-22: a pointer-sensor drag with a movement activation threshold onto a "Drop here" target.
      { calls: [{ name: "navigate_internal", input: { path: "/board" } }, { name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const board = listed(previous, 1);
          return [{ name: "drag_element", input: { ref: buttonRef(board, "Move Draft"), to: buttonRef(board, "Drop here") } }];
        },
      },
    ]);

    const result = await runAgainst(fixture.url, { maxPages: 1, agent: { provider, maxSteps: 40, maxTokens: 10_000_000, maxActions: 60 } });

    const errors = provider.results.flatMap((turn, index) => turn.filter((message) => message.isError).map((message) => `${index}: ${message.content}`));
    expect(errors).toEqual([]);

    // The shortcut and the Enter key throw, and each is replayed with its key.
    // Each engine words the error its own way: "reading 'focus'", "can't access property \"focus\"", "evaluating '….focus'".
    expect(JSON.stringify(provider.resultData(1, 0).console_errors)).toMatch(/TypeError: .*focus/);
    expect(JSON.stringify(provider.resultData(3, 1).console_errors)).toMatch(/TypeError: .*(apple|index)/);
    // The element list marks what each target reacts to.
    const home = listed(provider.results[2]!);
    expect(home.keyboard_shortcuts).toBeTruthy();
    expect(home.buttons.find((button) => button.text === "Account")?.opens_popup).toBe(true);
    expect(tasks!.targets!.find((target) => target.text === "High")?.hover).toBe(true);
    expect(tasks!.targets!.find((target) => target.text === "Write tests High")).toMatchObject({ draggable: true, accepts_drop: true });
    // A hover reports the text it made appear.
    expect(provider.resultData(5, 0).appeared).toMatch(/Low priority/);
    expect(provider.resultData(7, 0).status).toBe("confirmed");
    expect(JSON.stringify(provider.resultData(8, 0).network_failures)).toMatch(/POST \/api\/reorder → 500/);
    // The dialog stays open: the action, the page state, and the answer all name it.
    expect(provider.resultData(10, 0).dialog_open).toEqual({ type: "confirm", message: "Archive this list?" });
    expect(provider.resultData(11, 0).dialog_open).toEqual({ type: "confirm", message: "Archive this list?" });
    expect(provider.resultData(14, 0).status).toBe("confirmed");
    expect(provider.resultData(18, 0).status).toBe("confirmed");
    expect(JSON.stringify(provider.resultData(20, 0).network_failures)).toMatch(/GET \/api\/more → 500/);
    expect(JSON.stringify(provider.resultData(22, 0).network_failures)).toMatch(/POST \/api\/board-move → 500/);

    // Every input confirmed a finding, with its step in the reproduction.
    const confirmed = result.findings.filter((finding) => finding.status === "confirmed");
    const withStep = (kind: string, value?: string) =>
      confirmed.find((finding: Finding) => finding.steps.some((step) => step.kind === kind && (value === undefined || step.value === value)));
    expect(withStep("press", "/")?.title).toMatch(/Pressing \/ on \/ throws/);
    expect(withStep("press", "Enter")?.title).toMatch(/Pressing Enter in "Search"/);
    expect(withStep("hover")).toBeDefined();
    expect(confirmed.filter((finding) => finding.steps.some((step) => step.kind === "drag"))).toHaveLength(2);
    expect(withStep("drag")?.steps.at(-1)?.target).toBeDefined();
    expect(withStep("dialog", "dismiss")?.steps.map((step) => step.kind)).toEqual(["navigate", "click", "dialog"]);
    expect(withStep("upload", "image")).toBeDefined();
    expect(withStep("scroll", "bottom")).toBeDefined();

    // The findings file is valid with the new action kinds.
    const file = JSON.parse(readFileSync(result.paths.findings, "utf8"));
    expect(() => findingsFileSchema.parse(file)).not.toThrow();

    // The exported tests replay each input: they pass on the fixed build and fail while the bugs show.
    const testsDir = path.join(result.dir, "tests");
    const specs = readdirSync(testsDir).filter((name) => name.endsWith(".spec.ts"));
    expect(specs.length).toBe(confirmed.length);
    const dialogSpec = readFileSync(path.join(testsDir, `${withStep("dialog", "dismiss")!.id}.spec.ts`), "utf8");
    expect(dialogSpec).toMatch(/page\.once\("dialog", \(dialog\) => dialog\.dismiss\(\)\);\n {2}await page\.getByRole\("button", \{ name: "Archive list"/);

    if (TEST_BROWSER !== "chromium") return;
    await fixture.stop();
    fixture = await startFixture("inputs", PORT, { BUGS: "0" });
    const fixed = runExportedTests(testsDir);
    expect(fixed.failed, fixed.output).toBe(0);
    expect(fixed.passed, fixed.output).toBe(specs.length);
    await fixture.stop();
    fixture = await startFixture("inputs", PORT);
    const broken = runExportedTests(testsDir);
    expect(broken.passed, broken.output).toBe(0);
    expect(broken.failed, broken.output).toBe(specs.length);
  });

  it("finds the bugs behind a hover card, a declared menu, and a standalone search input without the agent", async () => {
    const result = await runAgainst(fixture.url, { maxPages: 1, viewport: "desktop" });
    const titles = result.findings.filter((finding) => finding.status === "confirmed").map((finding) => finding.title);
    expect(titles).toContainEqual(expect.stringMatching(/^Hovering "A" on \/ throws TypeError: .*planName/));
    expect(titles).toContainEqual(expect.stringMatching(/^Clicking "Show plan" on \/ throws/));
    expect(titles).toContainEqual(expect.stringMatching(/^Pressing Enter in "Search" on \/ throws TypeError/));
    const menu = result.findings.find((finding) => /Show plan/.test(finding.title))!;
    expect(menu.steps.map((step) => step.description)).toEqual(["/", 'click "Account"', 'click "Show plan"']);
  });

  it("keeps the inputs inside the policy without --allow-writes", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/tasks" } }, { name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const list = listed(previous, 1);
          return [
            { name: "drag_element", input: { ref: targetRef(list, "Write tests High"), to: targetRef(list, "Ship it Low") } },
            { name: "press_key", input: { key: "Delete" } },
            { name: "press_key", input: { key: "type a sentence" } },
            { name: "respond_dialog", input: { action: "accept" } },
            { name: "upload_file", input: { ref: targetRef(list, "High"), kind: "image" } },
            { name: "click_element", input: { ref: buttonRef(list, "Archive list") } },
          ];
        },
      },
    ]);
    const result = await runAgainst(fixture.url, { maxPages: 1, allowWrites: false, agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 20 } });

    // The drop's save never reaches the server, so it is neither a write nor a failure.
    const drag = provider.resultData(1, 0);
    expect(drag.blocked_writes).toEqual(["POST /api/reorder"]);
    expect(drag.network_failures).toEqual([]);
    expect(result.ledger.writes.filter((entry) => entry.method === "POST")).toEqual([]);
    expect(provider.resultData(1, 1).error).toMatch(/Delete outside a text field/);
    expect(provider.resultData(1, 2).error).toMatch(/is not a key/);
    expect(provider.resultData(1, 3).error).toMatch(/No dialog is open/);
    expect(provider.resultData(1, 4).error).toMatch(/not a file input/);
    expect(provider.resultData(1, 5).error).toMatch(/looks destructive/);
  });

  it("refuses destructive drop targets under --allow-writes without sending a mutation", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/board" } }, { name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const board = listed(previous, 1);
          return [
            { name: "drag_element", input: { ref: buttonRef(board, "Move Draft"), to: buttonRef(board, "Trash") } },
            { name: "drag_element", input: { ref: buttonRef(board, "Move Draft"), to: buttonRef(board, "Trash link") } },
            { name: "drag_element", input: { ref: buttonRef(board, "Move Draft"), to: buttonRef(board, "Trash input") } },
            { name: "drag_element", input: { ref: buttonRef(board, "Move Draft"), to: buttonRef(board, "Review analytics Delete") } },
          ];
        },
      },
    ]);
    const result = await runAgainst(fixture.url, { maxPages: 1, allowWrites: true, allowDeletes: false, agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 10 } });
    expect(provider.resultData(1, 0).error).toMatch(/looks destructive/);
    expect(provider.resultData(1, 1).error).toMatch(/looks destructive/);
    expect(provider.resultData(1, 2).error).toMatch(/looks destructive/);
    expect(result.ledger.writes.filter((entry) => entry.method === "DELETE")).toEqual([]);
    expect(JSON.stringify(provider.resultData(1, 3).network_failures)).toMatch(/POST \/api\/board-move → 500/);
  });
});
