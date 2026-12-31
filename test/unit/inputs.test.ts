import { stripTypeScriptTypes } from "node:module";
import { describe, expect, it } from "vitest";
import { checkDialog, checkDrop, checkKey } from "../../src/agent/policy.js";
import { ElementLists } from "../../src/agent/elements.js";
import { TOOLS, toolByName } from "../../src/agent/tools.js";
import { assertionError, describeInputs } from "../../src/agent/session.js";
import { surveyMessage } from "../../src/agent/review.js";
import { syntheticFile, syntheticFileCode, TOO_LARGE_BYTES, UPLOAD_KINDS } from "../../src/browser/files.js";
import type { BrowserAction, Capture } from "../../src/core/types.js";
import { detect } from "../../src/detectors/index.js";
import { deterministicVerifier } from "../../src/findings/reproduce.js";
import { replayValues } from "../../src/findings/identity.js";
import type { Discovery } from "../../src/explorer/discover.js";
import { popupControls } from "../../src/explorer/explore.js";
import { actionSchema } from "../../src/findings/schema.js";
import { stepsCode } from "../../src/report/tests.js";

const origin = "http://app.test";
const navigate: BrowserAction = { kind: "navigate", url: `${origin}/tasks`, description: "/tasks" };
const badge = { css: '#tasks span.priority[data-priority="High"]' };
const item = (id: number) => ({ css: `#tasks li[data-id="${id}"]` });

/** One step of each new kind, as the agent records them. */
const STEPS: BrowserAction[] = [
  { kind: "hover", locator: badge, description: 'hover "High"' },
  { kind: "press", value: "/", description: "press /" },
  { kind: "press", value: "Enter", locator: { label: "Title" }, description: 'press Enter in "Title"' },
  { kind: "scroll", value: "bottom", description: "scroll bottom" },
  { kind: "scroll", value: "down", locator: { css: "#feed" }, description: 'scroll down in "feed"' },
  { kind: "drag", locator: item(1), target: item(3), description: 'drag "a" onto "c"' },
  { kind: "upload", value: "image", locator: { css: "#avatar-file" }, description: 'upload a PNG image to "Avatar"' },
  { kind: "click", locator: { role: "button", name: "Archive" }, description: 'click "Archive"' },
  { kind: "dialog", value: "dismiss", description: 'dismiss the dialog "Archive this?"' },
];

describe("new action kinds in the findings schema", () => {
  it("accepts every kind, with a drop target and a prompt answer", () => {
    for (const step of STEPS) expect(actionSchema.safeParse(step).success, step.kind).toBe(true);
    expect(actionSchema.safeParse({ kind: "dialog", value: "accept", text: "Ada", description: "accept" }).success).toBe(true);
    expect(actionSchema.safeParse({ kind: "wiggle", description: "x" }).success).toBe(false);
  });
});

describe("the policy gate for the new inputs", () => {
  it("allows one key with modifiers, and refuses text and deletes outside a text field", () => {
    for (const key of ["Enter", "Escape", "Tab", "Shift+Tab", "ArrowDown", "/", "?", "a", "Control+k", "ControlOrMeta+Shift+P", "F5", "Space"]) {
      expect(checkKey(key).allowed, key).toBe(true);
    }
    for (const key of ["hello", "Enter Enter", "", "Shift+", "Hyper+a"]) expect(checkKey(key).allowed, key).toBe(false);
    expect(checkKey("Delete").reason).toMatch(/outside a text field/);
    expect(checkKey("Backspace", { editable: false }).allowed).toBe(false);
    expect(checkKey("Backspace", { editable: true }).allowed).toBe(true);
    expect(checkKey("Shift+Delete", { editable: true }).allowed).toBe(true);
  });

  it("always dismisses, accepts only with --allow-writes, and never accepts a delete or a payment", () => {
    const archive = { type: "confirm", message: "Archive this project?" };
    expect(checkDialog(false, archive, false).allowed).toBe(true);
    expect(checkDialog(true, archive, false).reason).toMatch(/--allow-writes/);
    expect(checkDialog(true, archive, true).allowed).toBe(true);
    expect(checkDialog(true, { type: "confirm", message: "Delete this task?" }, true).allowed).toBe(false);
    expect(checkDialog(true, { type: "confirm", message: "Pay $20 now?" }, true).allowed).toBe(false);
    expect(checkDialog(true, { type: "alert", message: "Saved." }, false).allowed).toBe(true);
  });

  it("refuses destructive, financial, and session-ending drop targets while allowing drop prompts and columns", () => {
    for (const ok of ["Drop here", "Drop tasks here", "In Progress", "Archive", "Published"]) {
      expect(checkDrop(ok).allowed, ok).toBe(true);
    }
    for (const bad of ["Trash", "Delete task", "Remove item", "Wipe board", "Checkout", "Log out"]) {
      expect(checkDrop(bad).allowed, bad).toBe(false);
    }
    expect(checkDrop("Trash").reason).toMatch(/looks destructive/);
    expect(checkDrop("Log out").reason).toMatch(/ends the session/);
    // Draggable task rows with nested Delete buttons or titles like "Pay rent" are sibling records, not delete zones.
    expect(checkDrop({ name: "Review analytics setup Due 2026-12-01 Low Mark done Delete", draggable: true }).allowed).toBe(true);
    expect(checkDrop({ name: "Pay rent", draggable: true }).allowed).toBe(true);
    // Drop containers whose own label is safe (or empty because all text sits inside draggable children) stay allowed.
    expect(checkDrop({ name: "In Progress Review analytics Delete", dropLabel: "In Progress" }).allowed).toBe(true);
    expect(checkDrop({ name: "Draft homepage copy Mark done Delete", dropLabel: "" }).allowed).toBe(true);
  });
});

describe("synthetic upload files", () => {
  it("makes each kind itself, and writes the same bytes into the exported test", () => {
    expect(syntheticFile("image").buffer.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(syntheticFile("pdf").buffer.toString().startsWith("%PDF-")).toBe(true);
    expect(syntheticFile("csv").mimeType).toBe("text/csv");
    expect(syntheticFile("empty").buffer.length).toBe(0);
    expect(syntheticFile("too_large").buffer.length).toBe(TOO_LARGE_BYTES);
    for (const kind of UPLOAD_KINDS) {
      const file = syntheticFile(kind);
      const exported = new Function("Buffer", `return ${syntheticFileCode(kind)};`)(Buffer) as typeof file;
      expect({ ...exported, buffer: exported.buffer.equals(file.buffer) }, kind).toEqual({ ...file, buffer: true });
    }
  });
});

describe("the exported Playwright steps", () => {
  it("writes each input, and sets the dialog answer before the step that opens the dialog", () => {
    const code = stepsCode([navigate, ...STEPS]).join("\n");
    expect(code).toContain(`await page.locator(${JSON.stringify(badge.css)}).filter({ visible: true }).first().hover();`);
    expect(code).toContain('await page.keyboard.press("/");');
    expect(code).toContain('await page.getByLabel("Title", { exact: true }).first().press("Enter");');
    expect(code).toContain("area.scrollTo({ top: area.scrollHeight })");
    expect(code).toContain('await page.locator("#feed").filter({ visible: true }).first().evaluate((area) => {');
    expect(code).toContain(`.dragTo(page.locator(${JSON.stringify(item(3).css)}).filter({ visible: true }).first(), { steps: 10 });`);
    // A file input may be hidden behind a styled label, so the upload does not filter for visible ones.
    expect(code).toContain('await page.locator("#avatar-file").first().setInputFiles({ name: "breakmyapp-test.png", mimeType: "image/png", buffer: Buffer.from(');
    expect(code).toMatch(/page\.once\("dialog", \(dialog\) => dialog\.dismiss\(\)\);\n {2}await page\.getByRole\("button", \{ name: "Archive", exact: true \}\)\.first\(\)\.click\(\);/);
    const accept = stepsCode([STEPS[7]!, { kind: "dialog", value: "accept", text: "Ada", description: "accept" }]).join("\n");
    expect(accept).toContain('page.once("dialog", (dialog) => dialog.accept("Ada"));');
  });
});

describe("a navigation in the exported steps", () => {
  const to = (address: string): BrowserAction => ({ kind: "navigate", url: `http://a.test${address}`, description: address });
  const save: BrowserAction = { kind: "submit", locator: { role: "button", name: "Save" }, description: 'click "Save"' };

  it("goes with page.goto from the first step, where nothing is loading yet", () => {
    expect(stepsCode([to("/signup"), save])).toEqual(['  await page.goto("http://a.test/signup");', '  await page.getByRole("button", { name: "Save", exact: true }).first().click();']);
  });

  it("goes through visit after another step, which waits for what that step started", () => {
    const code = stepsCode([to("/signup"), save, to("/app"), to("/app/settings")]);
    expect(code.slice(-4)).toEqual([
      '  await page.goto("http://a.test/signup");',
      '  await page.getByRole("button", { name: "Save", exact: true }).first().click();',
      '  await visit("http://a.test/app");',
      '  await visit("http://a.test/app/settings");',
    ]);
    // Declared once, before the first step: it counts the page's own navigations from the start, and
    // the click may start one before Playwright hears of it.
    const helper = code.slice(0, -4).join("\n");
    expect(helper.match(/const visit = /g)).toHaveLength(1);
    // What it waits for, and that it fails with the browser's error, is tested in a browser (test/browser/exported-navigation.test.ts).
    // The helper is the test's own code: valid TypeScript as written.
    const js = stripTypeScriptTypes(helper);
    expect(() => new Function("page", "test", `return (async () => {\n${js}\n})`)).not.toThrow();
  });
});

describe("the agent tools for the new inputs", () => {
  it("offers each one, with only synthetic files and a dismiss by default", () => {
    for (const name of ["hover_element", "press_key", "scroll", "drag_element", "upload_file", "respond_dialog"]) expect(toolByName(name), name).toBeDefined();
    expect(TOOLS.length).toBe(19);
    expect(toolByName("upload_file")!.schema.safeParse({ ref: "f1.avatar", kind: "/etc/passwd" }).success).toBe(false);
    expect(toolByName("respond_dialog")!.schema.parse({})).toEqual({ action: "dismiss" });
    expect(toolByName("scroll")!.schema.parse({})).toEqual({ direction: "down" });
  });

  it("does not take the answer typed into a prompt as proof", () => {
    const steps: BrowserAction[] = [navigate, STEPS[7]!, { kind: "dialog", value: "accept", text: "Renamed list", description: "accept" }];
    expect(assertionError(steps, "Renamed list", undefined)).toMatch(/type into a field/);
  });
});

describe("the element list marks how to reach each control", () => {
  const discovery: Discovery = {
    title: "",
    links: [],
    linkText: new Map(),
    linkVisible: new Map(),
    buttons: [{ role: "button", name: "Account", locator: { role: "button", name: "Account" }, popup: true }],
    forms: [
      {
        index: 0,
        method: "post",
        action: `${origin}/api/avatar`,
        fields: [{ name: "avatar", type: "file", label: "Avatar", required: false, locator: { css: "#avatar-file" } }],
        submitLocator: { css: "#upload", role: "button", name: "Upload" },
        stateChanging: true,
      },
    ],
    selects: [],
    targets: [
      { name: "A", locator: { css: "#avatar" }, hover: true, ownHover: true },
      { name: "Write tests High", locator: item(1), draggable: true, acceptsDrop: true },
      { name: "Notes", locator: { css: "#notes" }, editable: true },
    ],
    keys: true,
  };

  it("lists targets with refs and marks, a file field, a popup button, and keyboard shortcuts", () => {
    const { data, refs } = new ElementLists().list(`${origin}/`, discovery, 1, new Set(), {}, true);
    expect(data.targets).toEqual([
      { ref: "t1", text: "A", hover: true },
      { ref: "t2", text: "Write tests High", draggable: true, accepts_drop: true },
      { ref: "t3", text: "Notes", editable: true },
    ]);
    expect(data.buttons).toEqual([{ ref: "b1", text: "Account", opens_popup: true }]);
    expect((data.forms as Array<{ fields: unknown[] }>)[0]!.fields).toEqual([{ ref: "f1.avatar", label: "Avatar", type: "file", required: false, takes_file: true }]);
    expect(data.keyboard_shortcuts).toBeTruthy();
    expect(refs.get("f1.avatar")).toMatchObject({ kind: "field", file: true, editable: false });
    expect(refs.get("t3")).toMatchObject({ kind: "target", editable: true });
    // A match finds targets by text too.
    expect(new ElementLists().list(`${origin}/`, discovery, 1, new Set(), { match: "write" }, true).data.targets).toEqual([
      { ref: "t2", text: "Write tests High", draggable: true, accepts_drop: true },
    ]);
  });

  it("tells the reviewing model's survey which controls need more than a click", () => {
    const inputs = describeInputs(discovery);
    expect(inputs).toEqual([
      'opens a menu or popup: "Account"',
      'reacts to hover: "A"',
      'draggable: "Write tests High"',
      'takes a file: "Avatar"',
      "the page listens for keyboard shortcuts",
    ]);
    const message = surveyMessage({ url: `${origin}/`, title: "Home", text: "Home", selects: [], inputs });
    expect(message).toContain('Controls that react to more than a click:\n- opens a menu or popup: "Account"');
    expect(surveyMessage({ url: `${origin}/`, title: "Home", text: "Home", selects: [] })).not.toContain("more than a click");
  });

  it("gives the crawler the controls that open a menu or a hover card", () => {
    expect(popupControls(discovery.buttons, discovery.targets, true)).toEqual([
      { name: "Account", locator: { role: "button", name: "Account" }, via: "click" },
      { name: "A", locator: { css: "#avatar" }, via: "hover" },
    ]);
    // A menu button that looks destructive or submits a multi-field form is not opened.
    expect(popupControls([{ role: "button", name: "Delete", locator: { role: "button", name: "Delete" }, popup: true }], [], true)).toEqual([]);
    expect(
      popupControls(
        [
          {
            role: "button",
            name: "Priority",
            locator: { role: "button", name: "Priority" },
            popup: true,
            submitForm: { action: "http://app.test/tasks", stateChanging: true, fields: [{ name: "title", type: "text", label: "Title" }] },
          },
          {
            role: "button",
            name: "Continue",
            locator: { role: "button", name: "Continue" },
            popup: true,
            submitForm: { action: "http://app.test/logout", stateChanging: true, fields: [] },
          },
        ],
        [],
        true,
      ),
    ).toEqual([]);
  });
});

describe("findings from an input", () => {
  const empty = (): Capture => ({ pageErrors: [], consoleErrors: [], network: [], navigations: [] });
  const dashboard = `${origin}/dashboard`;
  const steps: BrowserAction[] = [{ kind: "navigate", url: dashboard, description: "/dashboard" }, { kind: "press", value: "/", description: "press /" }];
  const input = (capture: Capture) => detect({ capture, pageUrl: dashboard, origin, steps, context: { kind: "input", action: "Pressing /" }, isLanding: false });

  it("treats a 4xx answer to a write as the application rejecting the input, and keeps 5xx and failed reads", () => {
    const capture = empty();
    capture.network.push(
      { method: "POST", url: `${origin}/api/tasks`, status: 400, resourceType: "fetch" },
      { method: "POST", url: `${origin}/api/avatar`, status: 413, resourceType: "fetch" },
      { method: "POST", url: `${origin}/api/reorder`, status: 500, resourceType: "fetch" },
      { method: "GET", url: `${origin}/api/tooltip`, status: 404, resourceType: "fetch" },
    );
    expect(input(capture).map((finding) => finding.signature)).toEqual(["net:POST:/api/reorder:500", "net:GET:/api/tooltip:404"]);
  });

  it("confirms an exception from an input when the replay folds it into a request that failed as the page loaded", async () => {
    const live = empty();
    live.pageErrors.push({ type: "pageerror", text: "TypeError: Cannot read properties of null (reading 'focus')" });
    const [candidate] = input(live);
    expect(candidate!.signature).toBe("js:/dashboard:input:pressing:typeerror: cannot access properties of null");
    // The replay sees the load too, with its failed request: the detectors report one merged finding.
    const replay = empty();
    replay.network.push({ method: "GET", url: `${origin}/api/stats`, status: 500, resourceType: "fetch" });
    replay.pageErrors.push({ type: "pageerror", text: "TypeError: Cannot read properties of null (reading 'focus')" });
    expect(input(replay).map((finding) => finding.signature)).toEqual(["net:GET:/api/stats:500"]);
    const verify = deterministicVerifier(candidate!, { kind: "input", action: "Pressing /" }, origin, false);
    // The steps registered no address, so the replay's values are the recorded ones.
    const values = replayValues(candidate!.steps);
    expect(await verify(replay, undefined, undefined as never, values)).toEqual({ kind: "no_page_error", value: "TypeError: Cannot read properties of null (reading 'focus')" });
    // Another exception is not this bug.
    const other = empty();
    other.pageErrors.push({ type: "pageerror", text: "ReferenceError: init is not defined" });
    expect(await verify(other, undefined, undefined as never, values)).toBe(false);
  });

  it("never accepts a dialog that logs out", () => {
    expect(checkDialog(true, { type: "confirm", message: "Log out of Bugbench?" }, true).reason).toMatch(/ends the session/);
    expect(checkDialog(true, { type: "confirm", message: "Sign out now?" }, true).allowed).toBe(false);
    expect(checkDialog(false, { type: "confirm", message: "Log out of Bugbench?" }, true).allowed).toBe(true);
  });
});
