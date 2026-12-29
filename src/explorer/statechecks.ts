import type { Page } from "playwright";
import { resolveLocator, type NavigationResult } from "../browser/actions.js";
import { inScope, originOf, requestName, routePath, routePattern } from "../core/scope.js";
import { HELD_AFTER_DISMISS, type Assertion, type BrowserAction, type Candidate, type Capture, type FormField, type FormRecord, type InputTarget, type NetworkEvent } from "../core/types.js";
import { thirdPartyVendor } from "../detectors/thirdparty.js";
import { allOf, baselineOf, bugShows, collapseSpace, elementLocator, pageText, type Baseline } from "../findings/assertion.js";
import { submitAccepted, type ReplayValues } from "../findings/identity.js";
import type { Verifier } from "../findings/reproduce.js";
import { isSafeDropTarget } from "./priority.js";

/**
 * Checks on what the application keeps, which no exception or failed request shows: a saved value
 * that is gone after a reload, and one Enter that saves twice. Each compares the application with
 * itself (the value it accepted, what its own button adds), so none needs to know what the page means.
 */

/** Field types whose value the reload check compares. An email or a password is left out: a wrong one can lock the account. */
const TEXT_TYPES = new Set(["text", "textarea", "tel", "url"]);
/**
 * What the button of a form that edits a record says. A form with a size and a quantity under
 * "Add to cart" also shows values when the page loads, and shows them again after every order.
 */
const SAVES = /\b(save|update|rename|apply|change|edit|set)\b/i;
/** Single-line fields, where Enter submits the form. */
export const ENTER_TYPES = new Set(["text", "search", "tel", "url", "number", "email"]);
/** Selects the reload check leaves alone: another language, role, or plan changes more than one value. */
const RISKY_SELECT = /lang|locale|role|permission|plan|billing|owner|visib|privacy|access|status|currency|country/i;

/**
 * A verifier for a candidate whose proof is its own check on the page. The check must hold after
 * the steps, and must not hold right before the last one: the last step is then what causes it.
 */
export function checkVerifier(candidate: Candidate): Verifier {
  const assertion = candidate.assertion;
  let baseline: Baseline | undefined;
  let showedBefore = false;
  return Object.assign(
    async (capture: Capture, navigation: NavigationResult | undefined, page: Page, values: ReplayValues): Promise<Assertion | boolean> => {
      try {
        if (!assertion || showedBefore) return false;
        return (await bugShows(values.fresh(assertion), { capture, navigation, page, steps: values.steps(candidate.steps), baseline })) ? assertion : false;
      } finally {
        // Each replay runs its own control check.
        baseline = undefined;
        showedBefore = false;
      }
    },
    {
      beforeLast: async (page: Page, capture: Capture, values: ReplayValues) => {
        if (!assertion) return;
        const check = values.fresh(assertion);
        baseline = await baselineOf(check, page);
        showedBefore = await bugShows(check, { capture, page, steps: values.steps(candidate.steps), baseline, once: true });
      },
    },
  );
}

/**
 * A verifier for a save that was lost: after the steps the field holds its old value, and the
 * application accepted the form in the replay too. It has no control check before the last step,
 * the reload: a page that the server renders shows the old value as soon as the form is sent.
 */
export function savedVerifier(candidate: Candidate, origin: string): Verifier {
  return async (capture, navigation, page, values) => {
    const assertion = candidate.assertion;
    if (!assertion || !submitAccepted(capture, origin)) return false;
    return (await bugShows(values.fresh(assertion), { capture, navigation, page, steps: values.steps(candidate.steps) })) ? assertion : false;
  };
}

interface FieldValue {
  value: string;
  /** A select's options that can be chosen, without the empty one. */
  options?: Array<{ value: string; label: string }>;
}

async function readField(page: Page, field: FormField): Promise<FieldValue | undefined> {
  if (field.type !== "select" && field.type !== "email" && !TEXT_TYPES.has(field.type)) return undefined;
  return resolveLocator(page, field.locator)
    .evaluate(
      (el) => {
        const control = el as HTMLInputElement | HTMLSelectElement;
        if (!(control instanceof HTMLSelectElement)) return { value: control.value ?? "" };
        const options = Array.from(control.options)
          .filter((option) => !option.disabled && option.value !== "")
          .map((option) => ({ value: option.value, label: option.label || option.text }));
        return { value: control.value, options };
      },
      undefined,
      { timeout: 1_000 },
    )
    .catch(() => undefined);
}

/** What the reload check needs from a form that edits a record, read before the form is filled. */
export interface EditProbe {
  /** The value each compared field holds, by the field's index in the form. */
  before: Map<number, string>;
  /** Steps that choose another option in the form's selects: the form variants leave a select as it is. */
  selects: BrowserAction[];
  /** The value of the option each of those steps chooses, by the field's index in the form. */
  chosen: Map<number, string>;
  /** What the page shows before the form is filled, to tell what a save added to it. */
  text: string;
}

/**
 * Whether the form edits something that exists, and what it shows of it. Such a form shows the
 * record, so every text field is filled in when the page loads, and its button says that it
 * saves. A form that adds a record has an empty field to type in, or a button that says Add, and
 * is left to the other checks: its fields go back to their defaults after a save on purpose.
 */
export async function editProbe(page: Page, form: FormRecord): Promise<EditProbe | undefined> {
  if (form.fields.some((field) => field.type === "password" || field.type === "file")) return undefined;
  if (!SAVES.test(form.submitLocator?.name ?? "")) return undefined;
  const values = await Promise.all(form.fields.map((field) => readField(page, field)));
  const before = new Map<number, string>();
  const selects: BrowserAction[] = [];
  const chosen = new Map<number, string>();
  let texts = 0;
  for (const [index, field] of form.fields.entries()) {
    const read = values[index];
    if (field.type === "select") {
      if (!read?.options || RISKY_SELECT.test(`${field.name} ${field.label}`)) continue;
      const others = read.options.filter((option) => option.value !== read.value);
      if (others.length === 0) continue;
      // The option after the one chosen now, so two runs in a row do not choose the same.
      const at = read.options.findIndex((option) => option.value === read.value);
      const next = read.options[(at + 1) % read.options.length] ?? others[0]!;
      const choice = next.value === read.value ? others[0]! : next;
      before.set(index, read.value);
      chosen.set(index, choice.value);
      // A select step chooses by the option's text, in the replay and in the exported test alike.
      selects.push({ kind: "select", locator: field.locator, value: choice.label, description: `select ${field.label} "${choice.label}"` });
      continue;
    }
    if (field.type !== "email" && !TEXT_TYPES.has(field.type)) continue;
    if (!read || read.value.trim() === "") return undefined;
    texts += 1;
    if (field.type !== "email") before.set(index, read.value);
  }
  if ((texts === 0 && selects.length === 0) || before.size === 0) return undefined;
  return { before, selects, chosen, text: collapseSpace(await pageText(page).catch(() => "")) };
}

/** A field the form saved with another value than it held. */
export interface SavedField {
  field: FormField;
  before: string;
  saved: string;
}

/** The compared fields that the fills gave another value. */
export function savedFields(form: FormRecord, fills: BrowserAction[], probe: EditProbe): SavedField[] {
  const saved: SavedField[] = [];
  for (const [index, before] of probe.before) {
    const field = form.fields[index];
    // The last fill of a field is the value it was submitted with. A select was submitted with the option chosen for it.
    const fill = field && fills.filter((action) => action.locator === field.locator).at(-1);
    const value = fill?.kind === "select" ? probe.chosen.get(index) : fill?.value;
    if (!field || value === undefined || value.trim() === before.trim()) continue;
    saved.push({ field, before, saved: value });
  }
  return saved;
}

/** How often a text shows in another. */
function occurrences(text: string, part: string): number {
  return part === "" ? 0 : text.split(part).length - 1;
}

/**
 * Of the saved fields, the ones that hold their old value again on the page as it is now. A typed
 * value that the page shows in a new place was kept, as a new row for example: that is a form
 * that adds, and its field is back at the default on purpose. `textBefore` is what the page
 * showed before the form was filled, since the same synthetic name can be there already, as the
 * name of the account in the header.
 */
export async function revertedFields(page: Page, saved: SavedField[], textBefore: string): Promise<SavedField[]> {
  const reverted: SavedField[] = [];
  const shown = collapseSpace(await pageText(page).catch(() => ""));
  for (const entry of saved) {
    const now = (await readField(page, entry.field))?.value;
    if (now === undefined || now.trim() !== entry.before.trim() || now.trim() === entry.saved.trim()) continue;
    const typed = collapseSpace(entry.saved);
    if (entry.field.type !== "select" && typed.length >= 4 && occurrences(shown, typed) > occurrences(textBefore, typed)) continue;
    reverted.push(entry);
  }
  return reverted;
}

/**
 * Whether the page shows that it refused the form: an alert with text, a field marked invalid, or
 * an element with one of the usual error classes. A refused save is not a lost one.
 */
export async function rejectionShown(page: Page): Promise<boolean> {
  return page
    .evaluate(() => {
      const shown = (el: Element) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const selector = '[role="alert"], [aria-invalid="true"], .error, .errors, .error-message, .form-error, .invalid-feedback, .field_with_errors, .alert-danger, .alert-error, .text-danger';
      return Array.from(document.querySelectorAll(selector)).some((el) => shown(el) && (el.getAttribute("aria-invalid") === "true" || (el.textContent ?? "").trim() !== ""));
    })
    .catch(() => false);
}

export function reloadStep(pageUrl: string): BrowserAction {
  return { kind: "navigate", url: pageUrl, description: `reload ${routePath(pageUrl)}` };
}

/** The finding for a form that the application accepted and whose values are the old ones after a reload. */
export function notSavedCandidate(input: { form: FormRecord; formLabel: string; pageUrl: string; steps: BrowserAction[]; reverted: SavedField[]; writes: NetworkEvent[] }): Candidate {
  const { form, formLabel, pageUrl, reverted, writes } = input;
  const names = reverted.map((entry) => entry.field.label || entry.field.name || "a field");
  const origin = originOf(pageUrl) ?? "";
  const answered = writes.map((event) => `${event.method} ${requestName(event.url, origin)} → ${event.status ?? event.failure ?? "no answer"}`).join(", ");
  const each = reverted.map((entry, index) => `${names[index]} was saved as "${entry.saved}" and holds "${entry.before}" after a reload`);
  return {
    title: `The ${formLabel} does not save ${names.join(" and ")}: the old value is back after a reload`,
    category: "form",
    // Data loss by the severity rubric: the user saved a value and the application dropped it.
    severity: "critical",
    rationale: { basis: "page_text", text: "The application accepted the form without an error, so the saved values are what a reload should show." },
    url: pageUrl,
    description: `The form was submitted with a new value and the application accepted it${answered ? ` (${answered})` : ""}, without showing an error. After a reload of the page the field holds the value it had before, so the change was lost.`,
    expected: `After a reload, ${reverted.map((entry, index) => `${names[index]} holds "${entry.saved}"`).join(" and ")}.`,
    actual: `${each.join("; ")}.`,
    steps: [...input.steps, reloadStep(pageUrl)],
    evidence: { console: [], network: writes, summary: `${each.join("; ")}.` },
    signature: `state:${routePattern(pageUrl)}:not-saved:${form.index}:${reverted.map((entry) => entry.field.name || entry.field.label).join(",")}`,
    assertion: allOf(reverted.map((entry) => ({ kind: "field_value" as const, value: entry.before, element: entry.field.locator }))),
  };
}

/** How many visible elements show exactly this text. */
export async function countText(page: Page, text: string): Promise<number> {
  return elementLocator(page, { text }).count().catch(() => 0);
}

/** What the Enter check of a form needs: the field to press Enter in, and the typed text to count on the page. */
export interface EnterProbe {
  field: FormField;
  text: string;
}

/**
 * The field of a form to press Enter in, and a value the fills type that the page can show as a
 * row. A field with a key handler of its own comes first: a handler that saves on Enter, beside
 * the form's own submit, is how one Enter saves twice. Undefined for a form that Enter does not
 * fit: one with a password, or without a single-line field.
 */
export async function enterProbe(page: Page, form: FormRecord, fills: BrowserAction[]): Promise<EnterProbe | undefined> {
  if (form.fields.some((field) => field.type === "password")) return undefined;
  const lines = form.fields.filter((field) => ENTER_TYPES.has(field.type) && fills.some((fill) => fill.locator === field.locator));
  if (lines.length === 0) return undefined;
  const typed = fills.find((fill) => {
    const field = form.fields.find((candidate) => candidate.locator === fill.locator);
    return field !== undefined && ["text", "textarea", "search"].includes(field.type) && (fill.value ?? "").trim().length >= 4;
  });
  if (!typed?.value) return undefined;
  let field = lines.at(-1)!;
  for (const line of lines) {
    const listens = await resolveLocator(page, line.locator)
      .evaluate((el) => {
        const types = (globalThis as unknown as { __breakmyappListeners?: (target: Element) => string[] }).__breakmyappListeners?.(el) ?? [];
        return types.some((type) => type === "keydown" || type === "keypress" || type === "keyup");
      }, undefined, { timeout: 1_000 })
      .catch(() => false);
    if (listens) {
      field = line;
      break;
    }
  }
  return { field, text: typed.value };
}

export function enterStep(field: Pick<FormField, "locator" | "label" | "name">): BrowserAction {
  return { kind: "press", locator: field.locator, value: "Enter", description: `press Enter in ${field.label || field.name || "the field"}` };
}

/** The finding for a form that adds more rows for one Enter than for one click on its button. */
export function enterCandidate(input: {
  form: FormRecord;
  formLabel: string;
  pageUrl: string;
  steps: BrowserAction[];
  probe: EnterProbe;
  enterAdded: number;
  buttonAdded: number;
  writes: NetworkEvent[];
}): Candidate {
  const { form, formLabel, pageUrl, probe, enterAdded, buttonAdded, writes } = input;
  const name = probe.field.label || probe.field.name || "the field";
  const times = enterAdded === 2 * buttonAdded ? "twice" : `${enterAdded} times`;
  const origin = originOf(pageUrl) ?? "";
  const sent = writes.length > 0 ? ` The Enter sent ${writes.length} request${writes.length === 1 ? "" : "s"}: ${writes.map((event) => `${event.method} ${requestName(event.url, origin)}`).join(", ")}.` : "";
  const summary = `One Enter in ${name} added ${enterAdded} elements that show "${probe.text}"; the form's button adds ${buttonAdded}.`;
  return {
    title: `Pressing Enter in ${name} submits the ${formLabel} ${times}`,
    category: "form",
    severity: "medium",
    rationale: { basis: "convention", text: "Enter in a field submits a form the way its own button does, and that button submits the same values once." },
    url: pageUrl,
    description: `The same values were submitted two ways. A click on the form's button added ${buttonAdded} element${buttonAdded === 1 ? "" : "s"} that show${buttonAdded === 1 ? "s" : ""} "${probe.text}". One Enter in ${name} added ${enterAdded}, so the Enter key saves the form more than once.${sent}`,
    expected: `Enter in ${name} submits the form once, as the button does.`,
    actual: summary,
    steps: [...input.steps, enterStep(probe.field)],
    evidence: { console: [], network: writes, summary },
    signature: `state:${routePattern(pageUrl)}:enter:${form.index}`,
    assertion: { kind: "element_count", value: String(enterAdded), element: { text: probe.text } },
  };
}

/**
 * The drag to try on a page: the first draggable item onto another one further down its list, or
 * onto an element that takes a drop when the page has one item. Undefined when nothing can be dragged.
 */
export function dragStep(targets: InputTarget[]): BrowserAction | undefined {
  const items = targets.filter((target) => target.draggable);
  const source = items[0];
  if (!source) return undefined;
  const sibling = items.slice(1).find((item) => isSafeDropTarget(item));
  const preferred = items[2] && isSafeDropTarget(items[2]) ? items[2] : sibling;
  const onto = preferred ?? targets.find((target) => target.acceptsDrop && target !== source && isSafeDropTarget(target));
  if (!onto) return undefined;
  return { kind: "drag", locator: source.locator, target: onto.locator, description: `drag "${source.name}" onto "${onto.name}"` };
}

/** Requests a page sends whatever the user does: a beacon or a log line about the click is not what the dialog asked about. */
const TELEMETRY = /(^|[\/_.-])(track|tracking|analytics?|telemetry|beacon|metrics?|collect|events?|logs?|ping|heartbeat)([\/_.-]|$)/i;

/** The requests that were held back after a confirm was dismissed, without the page's telemetry or same-origin proxied vendors. */
export function heldWrites(capture: Capture, origin?: string): NetworkEvent[] {
  return capture.network.filter(
    (event) =>
      event.failure === HELD_AFTER_DISMISS &&
      !event.rpcRead &&
      event.resourceType !== "ping" &&
      !TELEMETRY.test(routePath(event.url)) &&
      !(origin && inScope(event.url, origin) && thirdPartyVendor(event.url)),
  );
}

/**
 * The finding for a confirm dialog that was dismissed and whose action the page sent anyway.
 * The request was held back, so the record is as it was and the steps can run again.
 */
export function dismissedCandidate(input: { pageUrl: string; steps: BrowserAction[]; control: string; message: string; held: NetworkEvent[] }): Candidate {
  const { pageUrl, control, message, held } = input;
  const first = held[0]!;
  const sent = held.map((event) => `${event.method} ${requestName(event.url, new URL(pageUrl).origin)}`).join(", ");
  const summary = `${sent} was sent after "${message}" was dismissed.`;
  return {
    title: `Dismissing "${message}" still sends ${first.method} ${requestName(first.url, new URL(pageUrl).origin)}`,
    category: "interaction",
    severity: "high",
    rationale: { basis: "convention", text: "Cancel on a confirm dialog means do nothing: the page asked, and the user said no." },
    url: pageUrl,
    description: `Clicking "${control}" opened the dialog "${message}". It was dismissed, as by a user who clicks Cancel, and the page sent ${sent} all the same. BreakMyApp held the request back before it reached the server, so nothing was changed. For a user it goes through: Cancel does what OK does.`,
    expected: "Dismissing the dialog sends nothing, and leaves things as they are.",
    actual: summary,
    steps: [...input.steps, { kind: "dialog", value: "dismiss", guard: true, description: `dismiss the dialog "${message}"` }],
    evidence: { console: [], network: held, summary },
    signature: `state:${routePattern(pageUrl)}:dismissed:${first.method}:${requestName(first.url, new URL(pageUrl).origin, routePattern)}`,
    assertion: { kind: "http_status", method: first.method, url: first.url, value: HELD_AFTER_DISMISS },
  };
}
