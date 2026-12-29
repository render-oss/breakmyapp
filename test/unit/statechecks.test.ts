import { describe, expect, it } from "vitest";
import { HELD_AFTER_DISMISS, type BrowserAction, type Capture, type FormField, type FormRecord, type InputTarget, type NetworkEvent } from "../../src/core/types.js";
import { detect } from "../../src/detectors/index.js";
import { syntheticValue } from "../../src/explorer/forms.js";
import { dismissedCandidate, dragStep, enterCandidate, heldWrites, notSavedCandidate, savedFields, type EditProbe } from "../../src/explorer/statechecks.js";
import { describeAssertion } from "../../src/findings/assertion.js";
import { stepsCode } from "../../src/report/tests.js";

const field = (name: string, type = "text"): FormField => ({ name, type, label: name, required: false, locator: { css: `#${name}` } });
const form = (fields: FormField[]): FormRecord => ({ index: 1, method: "post", action: "http://a.test/settings", fields, submitLocator: { role: "button", name: "Save" }, stateChanging: true });
const fill = (target: FormField, value: string): BrowserAction => ({ kind: "fill", locator: target.locator, value, description: `fill ${target.label}` });

describe("saved fields", () => {
  const name = field("name");
  const zone = field("zone", "select");
  const bio = field("bio", "textarea");
  const settings = form([name, zone, bio]);
  const probe: EditProbe = { before: new Map([[0, "Sam"], [1, "UTC"], [2, "Hello"]]), selects: [], chosen: new Map([[1, "berlin"]]), text: "" };
  const choose = (target: FormField, label: string): BrowserAction => ({ kind: "select", locator: target.locator, value: label, description: `select ${target.label}` });

  it("lists the fields that were submitted with another value than they held", () => {
    const saved = savedFields(settings, [fill(name, "Test User"), choose(zone, "Europe/Berlin"), fill(bio, "Hello ")], probe);
    // The bio was typed as it was, give or take a space: nothing to lose. A select is saved as its option's value, not the text chosen.
    expect(saved.map((entry) => `${entry.field.name}: ${entry.before} -> ${entry.saved}`)).toEqual(["name: Sam -> Test User", "zone: UTC -> berlin"]);
  });

  it("takes the last value typed into a field", () => {
    expect(savedFields(settings, [fill(name, "First"), fill(name, "Second")], probe)[0]?.saved).toBe("Second");
  });

  it("leaves out a field the form did not fill", () => {
    expect(savedFields(settings, [choose(zone, "Europe/Berlin")], probe).map((entry) => entry.field.name)).toEqual(["zone"]);
  });
});

describe("lost save candidate", () => {
  const zone = field("timezone", "select");
  const steps: BrowserAction[] = [{ kind: "navigate", url: "http://a.test/settings", description: "/settings" }, fill(zone, "Europe/Berlin"), { kind: "submit", description: 'click "Save"' }];
  const candidate = notSavedCandidate({
    form: form([zone]),
    formLabel: '"Save" form',
    pageUrl: "http://a.test/settings",
    steps,
    reverted: [{ field: zone, before: "UTC", saved: "Europe/Berlin" }],
    writes: [{ method: "POST", url: "http://a.test/settings", status: 200, resourceType: "fetch" }],
  });

  it("ends its steps with a reload and checks the field for the old value", () => {
    expect(candidate.steps.at(-1)).toEqual({ kind: "navigate", url: "http://a.test/settings", description: "reload /settings" });
    expect(candidate.assertion).toEqual({ kind: "field_value", value: "UTC", element: { css: "#timezone" } });
  });

  it("says what was saved, what came back, and that the application accepted it", () => {
    expect(candidate.title).toBe('The "Save" form does not save timezone: the old value is back after a reload');
    expect(candidate.actual).toBe('timezone was saved as "Europe/Berlin" and holds "UTC" after a reload.');
    expect(candidate.description).toContain("POST /settings → 200");
  });

  it("has one signature per form and field, whatever the values", () => {
    expect(candidate.signature).toBe("state:/settings:not-saved:1:timezone");
  });
});

describe("Enter candidate", () => {
  const title = field("title");
  const candidate = enterCandidate({
    form: form([title]),
    formLabel: '"Add task" form',
    pageUrl: "http://a.test/projects/7",
    steps: [{ kind: "navigate", url: "http://a.test/projects/7", description: "/projects/7" }, fill(title, "Test title bma-1")],
    probe: { field: title, text: "Test title bma-1" },
    enterAdded: 2,
    buttonAdded: 1,
    writes: [
      { method: "POST", url: "http://a.test/api/tasks", status: 201, resourceType: "fetch" },
      { method: "POST", url: "http://a.test/api/tasks", status: 201, resourceType: "fetch" },
    ],
  });

  it("ends its steps with the Enter and counts the rows that it adds", () => {
    expect(candidate.steps.at(-1)).toMatchObject({ kind: "press", value: "Enter", locator: { css: "#title" } });
    expect(candidate.assertion).toEqual({ kind: "element_count", value: "2", element: { text: "Test title bma-1" } });
  });

  it("names the route by its template, so every project page is one finding", () => {
    expect(candidate.signature).toBe("state:/projects/:id:enter:1");
    expect(candidate.title).toBe('Pressing Enter in title submits the "Add task" form twice');
  });
});

describe("drag step", () => {
  const item = (name: string): InputTarget => ({ name, locator: { css: `#${name}` }, draggable: true, acceptsDrop: true });

  it("drags the first item onto the third of its list", () => {
    expect(dragStep([item("a"), item("b"), item("c"), item("d")])).toMatchObject({ kind: "drag", locator: { css: "#a" }, target: { css: "#c" } });
  });

  it("drags onto the second when the list has two", () => {
    expect(dragStep([item("a"), item("b")])).toMatchObject({ locator: { css: "#a" }, target: { css: "#b" } });
  });

  it("drags a single item onto an element that takes a drop", () => {
    const zone: InputTarget = { name: "Done", locator: { css: "#done" }, acceptsDrop: true };
    expect(dragStep([item("a"), zone])).toMatchObject({ locator: { css: "#a" }, target: { css: "#done" } });
  });

  it("is nothing without an item to drag or a place to drop it", () => {
    expect(dragStep([{ name: "Done", locator: { css: "#done" }, acceptsDrop: true }])).toBeUndefined();
    expect(dragStep([item("a")])).toBeUndefined();
  });

  it("skips destructive drop targets and still uses safe drop prompts", () => {
    const trash: InputTarget = { name: "Trash", locator: { css: "#trash" }, acceptsDrop: true };
    const prompt: InputTarget = { name: "Drop here", locator: { css: "#drop" }, acceptsDrop: true };
    expect(dragStep([item("a"), trash])).toBeUndefined();
    expect(dragStep([item("a"), trash, prompt])).toMatchObject({ locator: { css: "#a" }, target: { css: "#drop" } });
    // Draggable task rows whose joined text contains a nested Delete button still reorder.
    const rowA: InputTarget = { name: "Draft copy Mark done Delete", dropLabel: "Draft copy", locator: { css: "#r1" }, draggable: true, acceptsDrop: true };
    const rowB: InputTarget = { name: "Review analytics Mark done Delete", dropLabel: "Review analytics", locator: { css: "#r2" }, draggable: true, acceptsDrop: true };
    expect(dragStep([rowA, rowB])).toMatchObject({ locator: { css: "#r1" }, target: { css: "#r2" } });
  });
});

describe("synthetic value of a date typed as text", () => {
  it("is a date, so the form is accepted", () => {
    expect(syntheticValue({ name: "due", label: "Due date (optional)", type: "text", required: false }, "bma-1")).toBe("2026-01-15");
    expect(syntheticValue({ name: "title", label: "Title", type: "text", required: true }, "bma-1")).toBe("Test title bma-1");
  });
});

describe("a confirm that was dismissed", () => {
  const held = (url: string, resourceType = "fetch"): NetworkEvent => ({ method: "POST", url, failure: HELD_AFTER_DISMISS, resourceType });
  const capture = (network: NetworkEvent[]): Capture => ({ pageErrors: [], consoleErrors: [], network, navigations: [] });
  const archive = held("http://a.test/api/projects/7/archive");
  const click: BrowserAction = { kind: "click", locator: { css: "#archive" }, description: 'click "Archive project"' };
  const steps: BrowserAction[] = [{ kind: "navigate", url: "http://a.test/projects/7", description: "/projects/7" }, click];
  const candidate = dismissedCandidate({ pageUrl: "http://a.test/projects/7", steps, control: "Archive project", message: "Archive this project?", held: [archive] });

  it("counts a held request, and not the page's telemetry about the click", () => {
    const network = [archive, held("http://a.test/api/events"), held("http://a.test/track/click"), held("http://a.test/api/audit", "ping"), { method: "POST", url: "http://a.test/api/save", status: 200, resourceType: "fetch" }];
    expect(heldWrites(capture(network))).toEqual([archive]);
  });

  it("drops same-origin proxied vendor beacons from held writes while keeping cross-origin API writes", () => {
    const apiIngest = held("https://api.myapp.com/ingest/batch");
    const network = [archive, apiIngest, held("http://a.test/__l5e/trackevents"), held("http://a.test/_vercel/insights/view")];
    expect(heldWrites(capture(network), "http://a.test")).toEqual([archive, apiIngest]);
  });

  it("ends its steps with a guarded dismissal and checks for the held request", () => {
    expect(candidate.steps.at(-1)).toEqual({ kind: "dialog", value: "dismiss", guard: true, description: 'dismiss the dialog "Archive this project?"' });
    expect(candidate.assertion).toEqual({ kind: "http_status", method: "POST", url: "http://a.test/api/projects/7/archive", value: HELD_AFTER_DISMISS });
    expect(candidate.title).toBe('Dismissing "Archive this project?" still sends POST /api/projects/7/archive');
    expect(candidate.signature).toBe("state:/projects/:id:dismissed:POST:/api/projects/:id/archive");
  });

  it("says in words what the check means", () => {
    expect(describeAssertion(candidate.assertion!)).toBe("The page sends POST /api/projects/7/archive after the dialog was dismissed.");
  });

  it("is not a failed request to the detectors", () => {
    const found = detect({ capture: capture([archive]), pageUrl: "http://a.test/projects/7", origin: "http://a.test", steps, context: { kind: "click", elementName: "Archive project" }, isLanding: false });
    expect(found).toEqual([]);
  });

  it("holds the request back in the exported test too, from the dismissal on", () => {
    const code = stepsCode(candidate.steps).join("\n");
    expect(code).toContain("let dismissed1 = false;");
    expect(code).toContain('return held ? route.abort("blockedbyclient") : route.fallback();');
    expect(code.indexOf("page.route(")).toBeLessThan(code.indexOf(".click()"));
    // A dismissal without the guard keeps the plain handler.
    const plain = stepsCode([...steps, { kind: "dialog", value: "dismiss", description: "dismiss" }]).join("\n");
    expect(plain).toContain('page.once("dialog", (dialog) => dialog.dismiss());');
    expect(plain).not.toContain("page.route(");
  });
});
