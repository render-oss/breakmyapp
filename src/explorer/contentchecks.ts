import type { Page } from "playwright";
import { routePath, routePattern } from "../core/scope.js";
import type { BrowserAction, Candidate, FormField, FormRecord } from "../core/types.js";

/**
 * Checks on what a page shows after an action, which no exception or failed request shows: text
 * that only a bug produces (NaN, [object Object], an HTML entity shown as text), a typed value the
 * page shows escaped, a date the application changed into another one, a valid value it refused,
 * and an upload refused with a message that allows the file. Each compares the page after the
 * action with the page before it, so text the page always shows is never a finding.
 */

/**
 * Text that a person is never meant to read: a number that failed to compute, an object turned into
 * text, and markup escaped twice. Case matters: "Nan" is a name.
 */
const BROKEN = /\bNaN\b|\[object Object\]|\bundefined\b|\bInvalid Date\b|&(?:#\d{2,5}|#x[0-9a-fA-F]{2,4}|amp|lt|gt|quot|apos|nbsp);/g;

/** The longest element text a check counts by its exact text. A longer one is a paragraph that other changes can touch. */
const MAX_ELEMENT_TEXT = 120;

/** One element that shows a match, with its whole text. */
export interface Shown {
  match: string;
  /** The element's text, with runs of space collapsed. */
  text: string;
}

/**
 * The visible elements whose own text matches `source`, one entry per match. Code, editable fields,
 * and hidden elements are left out: a code sample may show `undefined` on purpose.
 */
export async function shownMatches(page: Page, source: string, flags = "g"): Promise<Shown[]> {
  return page
    .evaluate(
      ({ source, flags }) => {
        const pattern = new RegExp(source, flags.includes("g") ? flags : `${flags}g`);
        const found: Array<{ match: string; text: string }> = [];
        const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement;
          const value = node.nodeValue ?? "";
          if (!parent || value.trim() === "") continue;
          if (parent.closest("script, style, noscript, template, code, pre, kbd, samp, textarea, [contenteditable=''], [contenteditable='true']")) continue;
          const rect = parent.getBoundingClientRect();
          const style = getComputedStyle(parent);
          if (rect.width === 0 || rect.height === 0 || style.visibility === "hidden" || style.display === "none") continue;
          const text = (parent.textContent ?? "").replace(/\s+/g, " ").trim();
          for (const match of value.matchAll(pattern)) found.push({ match: match[0], text });
        }
        return found;
      },
      { source, flags },
    )
    .catch(() => []);
}

export async function brokenText(page: Page): Promise<Shown[]> {
  return shownMatches(page, BROKEN.source);
}

/** The matches the page shows more often now than before, one per distinct match. */
export function newMatches(before: Shown[], after: Shown[]): Shown[] {
  const seen = new Map<string, number>();
  for (const entry of before) seen.set(entry.match, (seen.get(entry.match) ?? 0) + 1);
  const counted = new Map<string, number>();
  const fresh: Shown[] = [];
  for (const entry of after) {
    const count = (counted.get(entry.match) ?? 0) + 1;
    counted.set(entry.match, count);
    if (count > (seen.get(entry.match) ?? 0) && !fresh.some((other) => other.match === entry.match)) fresh.push(entry);
  }
  return fresh;
}

/**
 * The check for text the last step made the page show: one more element with exactly this text
 * when the element is short, which holds however many times a replay has run before; the text
 * itself when the element is a long one.
 */
function shownCheck(shown: Shown): Candidate["assertion"] {
  if (shown.text.length > 0 && shown.text.length <= MAX_ELEMENT_TEXT) return { kind: "element_count", value: "1", element: { text: shown.text } };
  return { kind: "visible_text", value: shown.match };
}

const clip = (text: string, max = 80) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** What a broken text is, for the finding's title. */
function brokenKind(match: string): string {
  if (match.startsWith("&")) return `the HTML entity "${match}" as text`;
  return `"${match}"`;
}

export function brokenTextCandidate(input: { pageUrl: string; steps: BrowserAction[]; action: string; shown: Shown; category: Candidate["category"] }): Candidate {
  const { pageUrl, shown, action } = input;
  const where = shown.text && shown.text !== shown.match ? ` in "${clip(shown.text)}"` : "";
  return {
    title: `After ${action}, ${routePath(pageUrl)} shows ${brokenKind(shown.match)}${where}`,
    category: input.category,
    // Wrong information by the severity rubric: the page shows a value it failed to compute or escape.
    severity: "medium",
    rationale: {
      basis: "convention",
      text: `"${shown.match}" is what a page shows when a value was computed, converted, or escaped wrongly; no part of the application is meant to show it to a person.`,
    },
    url: pageUrl,
    description: `After ${action}, the page shows ${brokenKind(shown.match)}${where}. It did not show it before that step.`,
    expected: "The page shows a real value, such as a number or the text that was typed.",
    actual: `The page shows "${clip(shown.text || shown.match)}".`,
    steps: input.steps,
    evidence: { console: [], network: [], summary: `The page shows "${clip(shown.text || shown.match)}".` },
    signature: `content:${routePattern(pageUrl)}:broken:${shown.match.startsWith("&") ? "entity" : shown.match}`,
    assertion: shownCheck(shown),
  };
}

/** The forms of a typed value that a page shows when it escapes the value twice. */
export function escapedForms(value: string): string[] {
  if (!/['"&<>]/.test(value)) return [];
  const base = value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return [...new Set([base.replace(/'/g, "&#39;"), base.replace(/'/g, "&#x27;"), base.replace(/'/g, "&apos;"), base.replace(/'/g, "&#039;")])].filter((form) => form !== value);
}

export interface Escaped {
  field: string;
  typed: string;
  shown: Shown;
}

/** How many times the page shows each escaped form of the typed values, to compare after the submit. */
export async function escapedCounts(page: Page, fills: BrowserAction[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const fill of fills) {
    if (fill.kind !== "fill" || !fill.value) continue;
    for (const form of escapedForms(fill.value)) counts.set(form, (await shownMatches(page, escapeRegExp(form))).length);
  }
  return counts;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A typed value the page now shows with its quotes or ampersands turned into entities. */
export async function escapedValues(page: Page, fills: BrowserAction[], before: Map<string, number>): Promise<Escaped[]> {
  const found: Escaped[] = [];
  for (const fill of fills) {
    if (fill.kind !== "fill" || !fill.value) continue;
    for (const form of escapedForms(fill.value)) {
      const now = await shownMatches(page, escapeRegExp(form));
      if (now.length > (before.get(form) ?? 0)) {
        found.push({ field: fill.description.replace(/^fill /, "").replace(/ ".*$/, ""), typed: fill.value, shown: now[0] as Shown });
        break;
      }
    }
  }
  return found;
}

export function escapedCandidate(input: { formLabel: string; pageUrl: string; steps: BrowserAction[]; escaped: Escaped }): Candidate {
  const { escaped, pageUrl } = input;
  return {
    title: `The ${input.formLabel} saves "${escaped.typed}" and the page shows it as "${clip(escaped.shown.match)}"`,
    category: "form",
    severity: "medium",
    rationale: { basis: "convention", text: "A value the user typed is shown back as they typed it; entities such as &#39; are markup, escaped twice when they show as text." },
    url: pageUrl,
    description: `${escaped.field} was submitted as "${escaped.typed}". After the save the page shows "${clip(escaped.shown.text)}", with the value escaped as HTML a second time.`,
    expected: `The page shows "${escaped.typed}".`,
    actual: `The page shows "${clip(escaped.shown.text)}".`,
    steps: input.steps,
    evidence: { console: [], network: [], summary: `The page shows "${clip(escaped.shown.text)}".` },
    signature: `content:${routePattern(pageUrl)}:escaped:${escaped.field}`,
    assertion: shownCheck(escaped.shown),
  };
}

/** A date that does not exist, and the dates an application that rolls it over shows instead. */
export const IMPOSSIBLE_DATE = "2026-02-30";
const ROLLED = /2026-03-0[12]|0?3\/0?[12]\/2026|Mar(?:ch)? 0?[12],? 2026|0?[12] Mar(?:ch)? 2026/;

export function isDateTextField(field: FormField): boolean {
  if (field.type !== "text" && field.type !== "") return false;
  return /\b(date|due|birthday|deadline|dob)\b/i.test(`${field.name} ${field.label}`);
}

/** The element that shows the rolled-over date, when the page shows one more than before and not the typed one. */
export async function rolledDate(page: Page, before: Shown[]): Promise<Shown | undefined> {
  const now = await shownMatches(page, ROLLED.source);
  if (now.length <= before.length) return undefined;
  const typed = await shownMatches(page, IMPOSSIBLE_DATE);
  if (typed.length > 0) return undefined;
  return now.find((entry) => !before.some((old) => old.text === entry.text)) ?? now.at(-1);
}

export async function rolledBefore(page: Page): Promise<Shown[]> {
  return shownMatches(page, ROLLED.source);
}

export function rolledDateCandidate(input: { formLabel: string; pageUrl: string; steps: BrowserAction[]; field: string; shown: Shown }): Candidate {
  const { shown, pageUrl } = input;
  return {
    title: `The ${input.formLabel} saves the date ${IMPOSSIBLE_DATE}, which does not exist, as ${shown.match} without a warning`,
    category: "form",
    severity: "medium",
    rationale: { basis: "convention", text: "February has no 30th. A form refuses a date that does not exist rather than save a different one." },
    url: pageUrl,
    description: `${input.field} was submitted as ${IMPOSSIBLE_DATE}. The application accepted it without an error and shows "${clip(shown.text)}".`,
    expected: `The form refuses ${IMPOSSIBLE_DATE} with a message, or keeps it as typed.`,
    actual: `The page shows "${clip(shown.text)}".`,
    steps: input.steps,
    evidence: { console: [], network: [], summary: `The page shows "${clip(shown.text)}".` },
    signature: `content:${routePattern(pageUrl)}:date-rollover:${input.field}`,
    assertion: shownCheck(shown),
  };
}

/** The text of the messages the page shows to refuse a form, as rejectionShown finds them. */
export async function rejectionTexts(page: Page): Promise<string[]> {
  return page
    .evaluate(() => {
      const selector = '[role="alert"], .error, .errors, .error-message, .form-error, .invalid-feedback, .field_with_errors, .alert-danger, .alert-error, .text-danger';
      return Array.from(document.querySelectorAll(selector))
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        })
        .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim())
        .filter((text) => text !== "");
    })
    .catch(() => []);
}

/**
 * A message that refuses an email address as malformed. One about the password or the account, such
 * as "Invalid email or password" on a login form, is about credentials: an address the application
 * does not know is rightly refused there.
 */
export function refusesEmailFormat(message: string): boolean {
  return /e-?mail/i.test(message) && !/password|credential|account|not found|no user|exists|registered|taken|incorrect|wrong/i.test(message);
}

export function refusedEmailCandidate(input: { formLabel: string; pageUrl: string; steps: BrowserAction[]; address: string; message: string }): Candidate {
  const { pageUrl, address, message } = input;
  return {
    title: `The ${input.formLabel} refuses the valid email address ${address}`,
    category: "form",
    // A blocked task by the severity rubric: a person with such an address cannot go on.
    severity: "high",
    rationale: {
      basis: "convention",
      text: "An apostrophe is allowed before the @ of an email address (RFC 5322), and people named O'Brien or D'Angelo use one. The same form accepted an address without it.",
    },
    url: pageUrl,
    description: `The form accepted an address without an apostrophe. Submitted with ${address}, it shows "${clip(message, 120)}".`,
    expected: `The form accepts ${address}.`,
    actual: `The form shows "${clip(message, 120)}".`,
    steps: input.steps,
    evidence: { console: [], network: [], summary: `The form shows "${clip(message, 120)}".` },
    signature: `content:${routePattern(pageUrl)}:refused-email`,
    assertion: { kind: "visible_text", value: message.length <= MAX_ELEMENT_TEXT ? message : message.slice(0, MAX_ELEMENT_TEXT) },
  };
}

/** A message that refuses a file and names the file's own type among the allowed ones. */
export function refusesAllowedType(message: string, extension: string): boolean {
  const names = new RegExp(`\\b${extension}\\b`, "i");
  return names.test(message) && /\b(only|not allowed|isn'?t allowed|not supported|unsupported|invalid|must be|rejected|cannot|can'?t)\b/i.test(message);
}

export function refusedUploadCandidate(input: { formLabel: string; pageUrl: string; steps: BrowserAction[]; file: string; message: string }): Candidate {
  const { pageUrl, message, file } = input;
  return {
    title: `The ${input.formLabel} refuses the image ${file} with "${clip(message, 80)}"`,
    category: "form",
    severity: "high",
    rationale: { basis: "page_text", text: `The message itself names ${file.split(".").pop()?.toUpperCase()} files as allowed, and the file is a valid one.` },
    url: pageUrl,
    description: `A valid ${file.split(".").pop()?.toUpperCase()} image was uploaded and the form submitted. The page refuses it with "${clip(message, 120)}".`,
    expected: `The form accepts ${file}.`,
    actual: `The page shows "${clip(message, 120)}".`,
    steps: input.steps,
    evidence: { console: [], network: [], summary: `The page shows "${clip(message, 120)}".` },
    signature: `content:${routePattern(pageUrl)}:refused-upload`,
    assertion: { kind: "visible_text", value: message.length <= MAX_ELEMENT_TEXT ? message : message.slice(0, MAX_ELEMENT_TEXT) },
  };
}

/** The keys the crawler presses on a page that listens for keys, where a keyboard shortcut is often bound. */
export const SHORTCUT_KEYS = ["/", "?"] as const;

/**
 * Whether the page listens for keys on the whole page (the window, the document, or the body), as a
 * keyboard shortcut does. A page that does not cannot have a shortcut to press.
 */
export async function listensForKeys(page: Page): Promise<boolean> {
  return page
    .evaluate(() => {
      const tracked = (globalThis as unknown as { __breakmyappListeners?: (target: EventTarget) => string[] }).__breakmyappListeners;
      const keys = new Set(["keydown", "keyup", "keypress"]);
      const targets: Array<EventTarget | null> = [window, document, document.body, document.documentElement];
      return targets.some((target) => {
        if (!target) return false;
        const handlers = target as unknown as Record<string, unknown>;
        if (handlers.onkeydown || handlers.onkeyup || handlers.onkeypress) return true;
        return (tracked?.(target) ?? []).some((type) => keys.has(type));
      });
    })
    .catch(() => false);
}

/** The form's file fields, as upload steps of a valid image. */
export function uploadActions(form: FormRecord): BrowserAction[] {
  return form.fields
    .filter((field) => field.type === "file")
    .map((field) => ({ kind: "upload" as const, locator: field.locator, value: "image", description: `upload breakmyapp-test.png to ${field.label || field.name || "the file field"}` }));
}


/** A message that says something failed without saying what. */
const GENERIC_FAILURE = /something went wrong|went wrong|unexpected error|an error occurred|error occurred|unknown error|internal (server )?error|please try again|try again later/i;
/** A message that says the address is already in use. */
const NAMES_TAKEN = /already|registered|exists|in use|taken|duplicate|have an account|sign in instead|log in instead/i;

/** The message a second signup with the same address got, when it is a generic failure and says nothing about the address. */
export function genericDuplicateMessage(messages: string[]): string | undefined {
  if (messages.some((message) => NAMES_TAKEN.test(message))) return undefined;
  return messages.find((message) => GENERIC_FAILURE.test(message));
}

/** A message that says the form is still at work. */
const PROGRESS = /^(checking|loading|saving|submitting|sending|signing up|creating|please wait|processing|working)\b.*$|^[^.!?]*(…|\.\.\.)$/i;

/**
 * Wait for the refusal a submit gets. A form that says it is at work ("Checking…") is waited for, up
 * to `ms`, since a check for a taken address can be slow; one that shows nothing for 1.5 seconds, or
 * leaves the page, has answered.
 */
export async function waitForRejection(page: Page, ms: number): Promise<string[]> {
  const started = Date.now();
  const address = page.url();
  for (;;) {
    const texts = await rejectionTexts(page);
    const answers = texts.filter((text) => !PROGRESS.test(text));
    const working = texts.length > answers.length;
    const waited = Date.now() - started;
    if (answers.length > 0 || page.url() !== address || waited >= ms || (!working && waited >= 1_500)) return answers;
    await page.waitForTimeout(250).catch(() => undefined);
  }
}

export function duplicateSignupCandidate(input: { formLabel: string; pageUrl: string; steps: BrowserAction[]; address: string; message: string }): Candidate {
  const { pageUrl, address, message } = input;
  return {
    title: `The ${input.formLabel} answers a second signup with ${address} with "${clip(message, 80)}", not that the address is taken`,
    category: "form",
    // A blocked task by the severity rubric: a person who already has an account is not told to sign in.
    severity: "high",
    rationale: { basis: "convention", text: "A signup with an address that already has an account says so, so the person knows to sign in or reset the password instead." },
    url: pageUrl,
    description: `The form registered ${address}. Submitted again with the same values, it shows "${clip(message, 120)}", which does not say the address is already registered.`,
    expected: "The form says the email address is already registered.",
    actual: `The form shows "${clip(message, 120)}".`,
    steps: input.steps,
    evidence: { console: [], network: [], summary: `The form shows "${clip(message, 120)}".` },
    signature: `content:${routePattern(pageUrl)}:duplicate-signup`,
    assertion: { kind: "visible_text", value: message.length <= MAX_ELEMENT_TEXT ? message : message.slice(0, MAX_ELEMENT_TEXT) },
  };
}
