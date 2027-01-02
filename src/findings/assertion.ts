import type { Locator as PwLocator, Page } from "playwright";
import type { NavigationResult } from "../browser/actions.js";
import { HELD_AFTER_DISMISS, type Assertion, type BrowserAction, type Capture, type ElementTarget, type NetworkEvent } from "../core/types.js";
import { failedApiCall, normalizeMessage, QUOTED_STRING_PATTERN, rateLimited } from "../detectors/index.js";
import { inScope, originOf, requestName } from "../core/scope.js";
import { CONNECTION_ERROR, isConnectionError } from "../core/outage.js";
import { CORS_BLOCKED_PATTERN, FIREFOX_CODES, WEBKIT_PATTERNS } from "../browser/engines.js";
import { isAppTraffic } from "../detectors/thirdparty.js";
import { detectLayout, UNREACHABLE_CONTROLS_SOURCE, unreachableControls } from "../detectors/responsive.js";
import { readVisibleText, VISIBLE_TEXT_SOURCE } from "../browser/visibletext.js";
import { redactString } from "./redact.js";

/**
 * One definition per assertion kind, with three uses: the live verifier during a run,
 * `breakmyapp verify`, and the Playwright code of the exported test. Keep the three in step.
 */

/** A validation message often shows after an asynchronous check, so text gets this many polls, 500 ms apart. */
const TEXT_POLLS = 6;

export interface Observation {
  capture: Capture;
  navigation?: NavigationResult;
  page: Page;
  steps: BrowserAction[];
  /** What the page held right before the last step, for checks that count what the last step added. */
  baseline?: Baseline;
  /** Look once, without waiting for text to show. The control check before the last step uses it. */
  once?: boolean;
}

/** Counts and network offset taken right before the last step, to isolate what the last step did. */
export interface Baseline {
  counts: number[];
  /** Number of network events already captured before the last step ran. */
  networkCount?: number;
}

/** The single checks of an assertion: the assertion itself, or every check of an `all`. */
export function checksOf(assertion: Assertion): Assertion[] {
  return assertion.kind === "all" ? (assertion.all ?? []).flatMap(checksOf) : [assertion];
}

/** Every check of an assertion as one, or the single check alone. */
export function allOf(checks: Assertion[]): Assertion | undefined {
  if (checks.length <= 1) return checks[0];
  return { kind: "all", value: "", all: checks.flatMap(checksOf) };
}

/**
 * The index of the step whose effect the control check isolates: the last step that is not the
 * answer to a dialog, since a dialog step belongs to the step that opened it. -1 when the steps
 * have fewer than two such steps, as for an error at page load: there is nothing to compare with.
 */
export function lastActionIndex(steps: BrowserAction[]): number {
  const actions = steps.flatMap((step, index) => (step.kind === "dialog" ? [] : [index]));
  return actions.length < 2 ? -1 : actions.at(-1)!;
}

/** Every element a target names that a user can see. */
export function elementLocator(page: Page, target: ElementTarget = {}): PwLocator {
  let locator: PwLocator;
  if (target.css) locator = page.locator(target.css);
  else if (target.label) locator = page.getByLabel(target.label, { exact: true });
  else if (target.role) locator = page.getByRole(target.role as Parameters<Page["getByRole"]>[0], target.name !== undefined ? { name: target.name, exact: true } : {});
  else locator = page.getByText(target.text ?? "", { exact: true });
  return locator.filter({ visible: true });
}

/** The counts and network offset the checks compare with, taken right before the last step. */
export async function baselineOf(assertion: Assertion, page: Page, capture?: Capture): Promise<Baseline> {
  const counts = await Promise.all(
    checksOf(assertion).map((check) => (check.kind === "element_count" ? elementLocator(page, check.element).count().catch(() => 0) : Promise.resolve(0))),
  );
  return { counts, ...(capture ? { networkCount: capture.network.length } : {}) };
}

/** Checks that read the page, which can change for a moment after the steps, so they are read several times. */
const POLLED = new Set<Assertion["kind"]>(["visible_text", "element_state", "element_count", "field_value"]);

function firstLine(text: string): string {
  return text.split("\n")[0]?.trim() ?? text;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** Whether a check is about an error or a request, a line the console or the network shows, rather than the page. */
export function namesFailure(check: Assertion): boolean {
  return check.kind === "no_page_error" || check.kind === "console_error" || check.kind === "http_status";
}

/**
 * Whether a check names this error: for no_page_error, the same first line; for console_error, an
 * error whose text contains the check's. The replay's check and namedBy() in proof.ts both use it,
 * so the line a check is confirmed by is the line the report, the fix brief, and the agent pick out.
 */
export function namesError(check: Assertion, event: { text: string }): boolean {
  if (check.kind === "no_page_error") return normalizeMessage(firstLine(event.text)) === normalizeMessage(firstLine(check.value));
  const wanted = collapseSpace(check.value);
  return check.kind === "console_error" && wanted.length > 0 && collapseSpace(event.text).includes(wanted);
}

/**
 * The host and path an http_status check names. The host counts too, so a check on an API of another
 * origin is not shown by the page's own request to the same path. `verify --url` moves a check's
 * address on the run's origin to the new one (retargetAssertion), so the host still matches there.
 * A check saved with a bare path names no host.
 */
function requestTarget(url: string): { host?: string; path: string } {
  try {
    const parsed = new URL(url);
    return { host: parsed.host, path: parsed.pathname };
  } catch {
    return { path: url };
  }
}

/** Whether an http_status check names this request: the same method, host, and path. Used as namesError is. */
export function namesRequest(check: Assertion, event: { method: string; url: string }): boolean {
  if (check.kind !== "http_status" || event.method.toUpperCase() !== (check.method ?? "GET").toUpperCase()) return false;
  const wanted = requestTarget(check.url ?? "");
  const seen = requestTarget(event.url);
  return seen.path === wanted.path && (wanted.host === undefined || seen.host === wanted.host);
}

/**
 * The origin an http_status check names and the origin the page sent that request to instead, such
 * as a preview or dev build that calls its own API: the method and path match, the origin does not,
 * and nothing went to the named one. `verify` then runs the check on the request the build sent.
 * Only a request that is the application's own traffic (isAppTraffic) at `origin`, the origin the
 * steps ran on, counts: the same path on a vendor's host is another service's request.
 */
export function movedRequest(assertion: Assertion, network: Array<{ method: string; url: string; resourceType: string }>, origin: string): { from: string; to: string } | undefined {
  for (const check of checksOf(assertion)) {
    if (check.kind !== "http_status") continue;
    const { host, path } = requestTarget(check.url ?? "");
    if (host === undefined || network.some((event) => namesRequest(check, event))) continue;
    const other = network.find((event) => namesRequest({ ...check, url: path }, event) && isAppTraffic(event.url, event.resourceType, origin));
    if (other) return { from: new URL(check.url!).origin, to: new URL(other.url).origin };
  }
  return undefined;
}

/**
 * True when a request to another origin than `origin` failed without a readable status, without being
 * held after a dismissed dialog, and without a connection error: CORS kept the answer from the page.
 */
export function isUnreadApiCall(event: NetworkEvent, origin: string): boolean {
  return originOf(event.url) !== origin && event.status === undefined && event.failure !== HELD_AFTER_DISMISS && !isConnectionError(event.failure);
}

/**
 * URL of a main-frame document load that answered HTTP 429 during the replay, or undefined.
 * When a main document is throttled, dependent API calls and page elements cannot be trusted.
 */
export function throttledDocument(capture: Capture, navigation?: NavigationResult, origin?: string): string | undefined {
  if (navigation?.status === 429) return navigation.finalUrl || "the page";
  const hit = capture.network.find(
    (event) =>
      event.resourceType === "document" &&
      event.mainFrame !== false &&
      rateLimited(event) &&
      (origin === undefined || inScope(event.url, origin)),
  );
  return hit?.url;
}

/**
 * The captured requests matching `check` that belong to the action under test: requests sent after
 * `baseline.networkCount` when the last step sent any matching request, otherwise all matching
 * requests across the capture.
 */
function relevantRequests(check: Assertion, network: NetworkEvent[], baseline?: Baseline): NetworkEvent[] {
  const all = network.filter((event) => namesRequest(check, event));
  if (baseline?.networkCount === undefined) return all;
  const after = network.slice(baseline.networkCount).filter((event) => namesRequest(check, event));
  return after.length > 0 ? after : all;
}

/**
 * The request an http_status check on another origin than `origin` names, when the page sent it and
 * every time got no answer it could read and no connection error: a CORS block. Its status is
 * unknown, so the check can say neither that the bug still shows nor that it is gone.
 */
export function unreadRequest(assertion: Assertion, network: NetworkEvent[], origin: string, baseline?: Baseline): string | undefined {
  for (const check of checksOf(assertion)) {
    if (check.kind !== "http_status") continue;
    const sent = relevantRequests(check, network, baseline);
    if (sent.length > 0 && originOf(sent[0]!.url) !== origin && sent.every((event) => isUnreadApiCall(event, origin))) {
      return `${(check.method ?? "GET").toUpperCase()} ${requestName(check.url ?? "", origin, pathOf)}`;
    }
  }
  return undefined;
}

/**
 * The request an http_status check names, when the page sent it and every response for the action
 * under test was HTTP 429 or an unreadable cross-origin error (with at least one 429): the check
 * can say neither that the bug still shows nor that it is gone.
 */
export function rateLimitedRequest(assertion: Assertion, network: NetworkEvent[], origin: string, baseline?: Baseline): string | undefined {
  for (const check of checksOf(assertion)) {
    if (check.kind !== "http_status" || check.value === HELD_AFTER_DISMISS) continue;
    const sent = relevantRequests(check, network, baseline);
    if (sent.length > 0 && sent.some((event) => rateLimited(event)) && sent.every((event) => rateLimited(event) || isUnreadApiCall(event, origin))) {
      return `${(check.method ?? "GET").toUpperCase()} ${requestName(check.url ?? "", origin, pathOf)}`;
    }
  }
  return undefined;
}

/**
 * The request an http_status check names, when the check expects a non-auth failure status
 * (not 401/403 and not a success < 400 status where 403 may be the fix) and every observed
 * response for the action under test was 401 or 403 (or rate-limited/unread, with at least one
 * 401/403): access denial prevents checking whether the underlying failure still shows.
 */
export function deniedRequest(assertion: Assertion, network: NetworkEvent[], origin: string, baseline?: Baseline): string | undefined {
  for (const check of checksOf(assertion)) {
    if (check.kind !== "http_status" || check.value === HELD_AFTER_DISMISS || check.value === "401" || check.value === "403") continue;
    const expectedCode = Number(check.value);
    if (Number.isFinite(expectedCode) && expectedCode < 400) continue;
    const sent = relevantRequests(check, network, baseline);
    const denied = sent.find((event) => event.status === 401 || event.status === 403);
    if (denied && sent.every((event) => event.status === 401 || event.status === 403 || rateLimited(event) || isUnreadApiCall(event, origin))) {
      return redactString(`${(check.method ?? "GET").toUpperCase()} ${requestName(check.url ?? "", origin, pathOf)} answered HTTP ${denied.status}`);
    }
  }
  return undefined;
}

/** True when an observed status or network error is a failure: 4xx, 5xx, or no response. */
function isFailure(value: string): boolean {
  const status = Number(value);
  return !Number.isFinite(status) || status >= 400;
}

/** What a request got: its status, or its network error. */
function outcomeOf(event: { status?: number; failure?: string }): string {
  return event.status !== undefined ? String(event.status) : (event.failure ?? "failed");
}

/**
 * Whether this request shows the bug an http_status check describes: the check names it, and the
 * request failed (4xx, 5xx, no response) or succeeded as the check says. A 429 rate limit never
 * confirms a bug, and a check that expects a 2xx is not shown by that request failing.
 */
export function requestShows(check: Assertion, event: NetworkEvent, origin?: string): boolean {
  if (!namesRequest(check, event)) return false;
  if (check.value === HELD_AFTER_DISMISS) return event.failure === HELD_AFTER_DISMISS;
  if (rateLimited(event)) return false;
  // On another origin than the page's, a failure is what the run counts there (failedApiCall): a 5xx or no
  // connection. That service's 4xx, or an answer CORS kept from the page, does not show the bug.
  if (origin !== undefined && originOf(event.url) !== origin && isFailure(check.value)) return failedApiCall(event, origin);
  return isFailure(outcomeOf(event)) === isFailure(check.value);
}

/**
 * Text with each run of white space as one space. A check spans lines, such as two options of one
 * select, so a line break in the page and a space in the assertion must match, as in `toHaveText`.
 */
export function collapseSpace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The text a user can see in every frame, the title, and the values of the visible fields. Passwords stay out. */
export async function pageText(page: Page): Promise<string> {
  // Every frame counts: a widget's message, such as a CAPTCHA badge, lives in its own iframe.
  const parts = await Promise.all(page.frames().map((frame) => readVisibleText(frame, true).catch(() => "")));
  return parts.join("\n");
}

/** True when the bug the assertion describes shows in this observation. Every check of an `all` must hold. */
export async function bugShows(assertion: Assertion, observation: Observation): Promise<boolean> {
  return (await inspect(assertion, observation)).shows;
}

/** Whether the bug showed, and what the page held for each check, in `checksOf` order. */
export interface Inspection {
  shows: boolean;
  /** One short clause per check, such as `the button "Save" was enabled` or `GET /api/export.csv got 500`. */
  observed: string[];
  /** A check could not be answered, so "does not show" does not mean that the bug is gone. */
  unknown?: true;
}

/** How long an observed value may be in a clause. */
const MAX_OBSERVED = 200;

function clip(text: string): string {
  const one = collapseSpace(text);
  return one.length > MAX_OBSERVED ? `${one.slice(0, MAX_OBSERVED - 1)}…` : one;
}

/**
 * The checks of `bugShows`, with what the page held for each: the value a reviewer compares with the
 * expectation. The last poll reads every check, so a check that failed says what was there instead.
 */
export async function inspect(assertion: Assertion, observation: Observation): Promise<Inspection> {
  const checks = checksOf(assertion);
  if (checks.length === 0) return { shows: false, observed: [] };
  const polls = observation.once || !checks.some((check) => POLLED.has(check.kind)) ? 1 : TEXT_POLLS;
  let observed: string[] = [];
  let unknown = false;
  for (let poll = 0; poll < polls; poll += 1) {
    if (poll > 0) await observation.page.waitForTimeout(500);
    const last = poll === polls - 1;
    observed = [];
    unknown = false;
    let all = true;
    for (const [index, check] of checks.entries()) {
      const result = await observeCheck(check, index, observation);
      observed.push(result.observed);
      unknown ||= result.unknown === true;
      if (result.shows) continue;
      all = false;
      if (!last) break;
    }
    if (all) return { shows: true, observed };
  }
  return { shows: false, observed, ...(unknown ? { unknown } : {}) };
}

interface CheckResult {
  shows: boolean;
  observed: string;
  unknown?: true;
}

async function observeCheck(assertion: Assertion, index: number, observation: Observation): Promise<CheckResult> {
  const { capture, navigation, page, steps } = observation;
  switch (assertion.kind) {
    case "visible_text": {
      const shows = collapseSpace(await pageText(page)).includes(collapseSpace(assertion.value));
      return { shows, observed: `the page ${shows ? "showed" : "did not show"} "${clip(assertion.value)}"` };
    }
    case "url_contains": {
      // An address the steps go to directly is not evidence: only a click or a submit that ends there is.
      const navigatedTo = steps.filter((step) => step.kind === "navigate").map((step) => step.url ?? "");
      const shows = page.url().includes(assertion.value) && !navigatedTo.some((url) => url.includes(assertion.value));
      return { shows, observed: `the steps ended on ${clip(addressOf(page.url()))}` };
    }
    case "no_page_error":
    case "console_error":
      return errorResult([...capture.pageErrors, ...capture.consoleErrors], (event) => namesError(assertion, event));
    case "http_status": {
      const method = (assertion.method ?? "GET").toUpperCase();
      // With its host when it went to another origin than the page's, as the finding's title names it.
      const target = requestName(assertion.url ?? "", originOf(page.url()), pathOf);
      if (navigation?.error && navigation.error === assertion.value) return { shows: true, observed: `loading ${target} failed with ${navigation.error}` };
      const relevant = relevantRequests(assertion, capture.network, observation.baseline);
      const outcomes = relevant.map(outcomeOf);
      const shows = relevant.some((event) => requestShows(assertion, event, originOf(page.url())));
      if (outcomes.length === 0) return { shows, observed: `the page sent no ${method} ${target}` };
      if (outcomes.includes(HELD_AFTER_DISMISS)) return { shows, observed: `the page sent ${method} ${target} after the dialog was dismissed` };
      return { shows, observed: `${method} ${target} got ${[...new Set(outcomes)].map(clip).join(", then ")}` };
    }
    case "layout": {
      const wanted = assertion.value.toLowerCase();
      if (wanted.startsWith("covered:")) {
        const name = wanted.slice("covered:".length);
        const found = await unreachableControls(page, name).catch(() => []);
        const match = found.find((item) => !item.untapped);
        if (!match && found[0]) return { shows: false, unknown: true, observed: `${found[0].coveredBy} covers the link, and it was not tapped because its words or the link's look destructive` };
        return { shows: match !== undefined, observed: match ? `${match.coveredBy} receives the tap` : "the layout check passed" };
      }
      const candidates = await detectLayout(page, page.url());
      const match = candidates.find((candidate) => candidate.assertion?.value.toLowerCase() === wanted);
      // The detector's sentence goes mid-sentence in the proof: "After the steps, no navigation link becomes visible".
      const actual = match ? clip(match.actual.replace(/\.$/, "")).replace(/^[A-Z](?=[a-z ])/, (letter) => letter.toLowerCase()) : undefined;
      return { shows: match !== undefined, observed: actual ?? "the layout check passed" };
    }
    case "element_state":
      return elementState(elementLocator(page, assertion.element), assertion.value, nameElement(assertion.element));
    case "element_count": {
      const count = await elementLocator(page, assertion.element).count().catch(() => 0);
      const before = observation.baseline?.counts[index];
      const added = count - (before ?? 0);
      const name = nameElement(assertion.element);
      return {
        shows: added === Number(assertion.value),
        observed:
          before === undefined
            ? `${count} visible element${count === 1 ? "" : "s"} matched ${name}`
            : added >= 0
              ? `the last step added ${added} visible element${added === 1 ? "" : "s"} that match ${name}`
              : `the last step removed ${-added} visible element${added === -1 ? "" : "s"} that match ${name}`,
      };
    }
    case "field_value": {
      const name = nameElement(assertion.element);
      const field = elementLocator(page, assertion.element).first();
      if ((await field.count().catch(() => 0)) === 0) return { shows: false, observed: `no visible element matched ${name}` };
      const value = await field.inputValue({ timeout: 2_000 }).catch(() => undefined);
      return { shows: value === assertion.value, observed: value === undefined ? `${name} has no value to read` : `${name} held "${clip(value)}"` };
    }
    case "all": {
      const result = await inspect(assertion, { ...observation, once: true });
      return { shows: result.shows, observed: result.observed.join("; ") };
    }
  }
}

/** The path and query of an address, which is what tells two pages of one site apart. */
function addressOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

function errorResult(events: Capture["pageErrors"], matches: (event: Capture["pageErrors"][number]) => boolean): CheckResult {
  const match = events.find(matches);
  if (match) return { shows: true, observed: `the page logged "${clip(firstLine(match.text))}"` };
  if (events.length === 0) return { shows: false, observed: "the page logged no error" };
  return { shows: false, observed: `the page logged ${events.length} other error${events.length === 1 ? "" : "s"}, not this one` };
}

async function elementState(locator: PwLocator, state: string, name: string): Promise<CheckResult> {
  const count = await locator.count().catch(() => 0);
  if (count === 0) return { shows: state === "hidden", observed: `no visible element matched ${name}` };
  if (state === "hidden" || state === "visible") return { shows: state === "visible", observed: `${name} was visible` };
  const first = locator.first();
  const options = { timeout: 2_000 };
  const unread = { shows: false, observed: `${name} could not be read` };
  switch (state) {
    case "enabled":
    case "disabled": {
      const disabled = await first.isDisabled(options).catch(() => undefined);
      if (disabled === undefined) return unread;
      return { shows: disabled === (state === "disabled"), observed: `${name} was ${disabled ? "disabled" : "enabled"}` };
    }
    case "checked":
    case "unchecked": {
      const checked = await first.isChecked(options).catch(() => undefined);
      if (checked === undefined) return unread;
      return { shows: checked === (state === "checked"), observed: `${name} was ${checked ? "checked" : "unchecked"}` };
    }
    case "focused": {
      const focused = await first.evaluate((el) => el === document.activeElement).catch(() => undefined);
      if (focused === undefined) return unread;
      return { shows: focused, observed: `${name} ${focused ? "had" : "did not have"} focus` };
    }
    default:
      return { shows: false, observed: `${name} was visible` };
  }
}

/** How a sentence names the element a check is about. */
export function nameElement(target: ElementTarget = {}): string {
  if (target.text !== undefined && !target.css && !target.label && !target.role) return `"${target.text}"`;
  if (target.label) return `the field "${target.label}"`;
  if (target.role && target.name !== undefined) return `the ${target.role} "${target.name}"`;
  if (target.css) return `the element ${target.css}`;
  return `the ${target.role ?? "element"}`;
}

/** One sentence that says what the bug does, for the report, the fix brief, and verify output. */
export function describeAssertion(assertion: Assertion, origin?: string): string {
  switch (assertion.kind) {
    case "visible_text":
      return `The page shows "${assertion.value}".`;
    case "url_contains":
      return `The steps end on an address that contains "${assertion.value}".`;
    case "no_page_error":
      return `The page throws or logs the error "${assertion.value}".`;
    case "http_status": {
      // With its host when it is on another origin than the finding's, as its title names it.
      const request = `${assertion.method ?? "GET"} ${requestName(assertion.url ?? "", origin, pathOf)}`;
      if (assertion.value === HELD_AFTER_DISMISS) return `The page sends ${request} after the dialog was dismissed.`;
      return isFailure(assertion.value) ? `${request} fails with ${assertion.value}.` : `${request} succeeds with ${assertion.value}, but it should be rejected or not sent.`;
    }
    case "layout": {
      const [check, ...rest] = assertion.value.split(":");
      const name = rest.join(":");
      if (check === "overflow") return "The page scrolls sideways on a phone-sized screen.";
      if (check === "covered") return `"${name}" is covered by another element, so a tap does not reach it.`;
      return `Tapping "${name}" does not show the navigation links.`;
    }
    case "element_state":
      return assertion.value === "hidden"
        ? `No visible element shows ${nameElement(assertion.element)}.`
        : `${capitalize(nameElement(assertion.element))} is ${assertion.value}.`;
    case "element_count":
      return `The last step adds ${assertion.value} visible element${assertion.value === "1" ? "" : "s"} that match ${nameElement(assertion.element)}.`;
    case "field_value":
      return `${capitalize(nameElement(assertion.element))} holds "${assertion.value}".`;
    case "console_error":
      return `The page throws or logs an error that contains "${assertion.value}".`;
    case "all":
      return checksOf(assertion).map((check) => describeAssertion(check, origin)).join(" ");
  }
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function js(value: string): string {
  return JSON.stringify(value);
}

function suffix(index: number): string {
  return index === 0 ? "" : String(index);
}

/** Test code for `elementLocator`: the same elements, found the same way. */
function elementLocatorCode(target: ElementTarget = {}): string {
  let base: string;
  if (target.css) base = `page.locator(${js(target.css)})`;
  else if (target.label) base = `page.getByLabel(${js(target.label)}, { exact: true })`;
  else if (target.role) base = `page.getByRole(${js(target.role)}${target.name !== undefined ? `, { name: ${js(target.name)}, exact: true }` : ""})`;
  else base = `page.getByText(${js(target.text ?? "")}, { exact: true })`;
  return `${base}.filter({ visible: true })`;
}

/** The setup code of one check. Checks that share a listener share its key, so it is set up once. */
function setupBlock(assertion: Assertion, index: number): { key: string; lines: string[] } | undefined {
  switch (assertion.kind) {
    case "visible_text":
      // The same function the live verifier runs, so the test and verify agree on what is visible.
      return { key: "visible_text", lines: [`  const visibleText = ${VISIBLE_TEXT_SOURCE.split("\n").join("\n  ")};`] };
    case "no_page_error":
    case "console_error":
      return {
        key: "errors",
        lines: [
          `  const errors: string[] = [];`,
          `  page.on("pageerror", (error) => errors.push(\`\${error.name}: \${error.message}\`));`,
          `  page.on("console", (message) => {`,
          `    if (message.type() === "error") errors.push(message.text());`,
          `  });`,
        ],
      };
    case "http_status": {
      const n = suffix(index);
      // The same request namesRequest() names: the method, the path, and the host when the check has one.
      const target = requestTarget(assertion.url ?? "");
      const where = `new URL(request.url()).pathname === ${js(target.path)}${target.host === undefined ? "" : ` && new URL(request.url()).host === ${js(target.host)}`}`;
      return {
        key: `http_status${index}`,
        lines: [
          `  const outcomes${n}: string[] = [];`,
          `  const outcomeUrls${n}: string[] = [];`,
          `  let earlierOutcomes${n}: string[] = [];`,
          `  const matches${n} = (request: { method(): string; url(): string }) =>`,
          `    request.method() === ${js((assertion.method ?? "GET").toUpperCase())} && ${where};`,
          `  page.on("response", (response) => {`,
          `    if (matches${n}(response.request())) {`,
          `      outcomes${n}.push(String(response.status()));`,
          `      outcomeUrls${n}.push(response.url());`,
          `    }`,
          `  });`,
          `  page.on("console", (message) => {`,
          `    if (message.type() !== "error") return;`,
          `    const blocked = /${CORS_BLOCKED_PATTERN.source}/.exec(message.text())?.[1];`,
          `    if (!blocked) return;`,
          `    for (let idx = outcomeUrls${n}.length - 1; idx >= 0; idx -= 1) {`,
          `      if (outcomeUrls${n}[idx] === blocked && /^\\d{3}$/.test(outcomes${n}[idx] ?? "")) {`,
          `        outcomes${n}[idx] = "net::ERR_FAILED";`,
          `        break;`,
          `      }`,
          `    }`,
          `  });`,
          `  page.on("requestfailed", (request) => {`,
          `    const failure = normalizeNetError(request.failure()?.errorText ?? "failed");`,
          `    if (matches${n}(request) && !failure.includes("ERR_ABORTED")) {`,
          `      outcomes${n}.push(failure);`,
          `      outcomeUrls${n}.push(request.url());`,
          `    }`,
          `  });`,
        ],
      };
    }
    default:
      return undefined;
  }
}

const NET_ERROR_HELPER_CODE = [
  `  const normalizeNetError = (text: string) => {`,
  `    const line = (text.split("\\n")[0] ?? "").replace(/^\\w+\\.\\w+: /, "").trim();`,
  `    const chromium = line.match(/net::[A-Z_]+/);`,
  `    if (chromium) return chromium[0];`,
  `    const firefoxCodes: Record<string, string> = ${JSON.stringify(FIREFOX_CODES)};`,
  `    const firefox = line.match(/\\bNS_[A-Z_]+\\b/);`,
  `    if (firefox && firefoxCodes[firefox[0]]) return \`net::\${firefoxCodes[firefox[0]]}\`;`,
  `    const webkitPatterns: Array<[RegExp, string]> = [${WEBKIT_PATTERNS.map(([pattern, code]) => `[${pattern.toString()}, ${js(code)}]`).join(", ")}];`,
  `    for (const [pattern, code] of webkitPatterns) if (pattern.test(line)) return \`net::\${code}\`;`,
  `    return text;`,
  `  };`,
];

/** Playwright test code that registers the listeners the check needs. Runs before the steps. */
export function assertionSetupCode(assertion: Assertion): string[] {
  const lines: string[] = [];
  const checks = checksOf(assertion);
  if (checks.some((check) => check.kind === "http_status")) lines.push(...NET_ERROR_HELPER_CODE);
  const done = new Set<string>();
  checks.forEach((check, index) => {
    const block = setupBlock(check, index);
    if (!block || done.has(block.key)) return;
    done.add(block.key);
    lines.push(...block.lines);
  });
  return lines;
}

/** Playwright test code that runs right before the last step: counts and earlier request outcomes. */
export function assertionBeforeLastCode(assertion: Assertion): string[] {
  return checksOf(assertion).flatMap((check, index) => {
    const n = suffix(index);
    if (check.kind === "element_count") return [`  const before${n} = await ${elementLocatorCode(check.element)}.count();`];
    if (check.kind === "http_status") return [`  earlierOutcomes${n} = [...outcomes${n}];`, `  outcomes${n}.length = 0;`, `  outcomeUrls${n}.length = 0;`];
    return [];
  });
}

function isCrossOriginCheck(check: Assertion, origin?: string): boolean {
  if (!origin) return false;
  const host = requestTarget(check.url ?? "").host;
  if (!host) return false;
  try {
    return host !== new URL(origin).host;
  } catch {
    return false;
  }
}

function inconclusiveExpr(check: Assertion, origin?: string): string {
  if (isCrossOriginCheck(check, origin)) {
    return `(outcome: string) => outcome === "429" || (!/^\\d{3}$/.test(outcome) && outcome !== ${js(HELD_AFTER_DISMISS)} && !/${CONNECTION_ERROR.source}/.test(outcome))`;
  }
  return `(outcome: string) => outcome === "429"`;
}

/** The kinds that kept their own test code from before checks could be combined. */
const OWN_CODE = new Set<Assertion["kind"]>(["visible_text", "url_contains", "no_page_error", "http_status", "layout"]);

/** Playwright test code that fails while the bug shows and passes once it is fixed. Runs after the steps. */
export function assertionCheckCode(assertion: Assertion, origin?: string): string[] {
  const why = describeAssertion(assertion, origin);
  const checks = checksOf(assertion);
  if (checks.length === 1 && OWN_CODE.has(checks[0]!.kind)) return ownCheckCode(checks[0]!, why, origin);
  // Combined checks, and the newer kinds: the bug shows only while every check holds, as in the live verifier.
  const lines = [`  // Bug: ${why}`];
  if (checks.some((check) => check.kind === "no_page_error" || check.kind === "console_error")) {
    lines.push(`  // Errors thrown after the page settles, such as a hydration mismatch, need a moment to show.`, `  await page.waitForTimeout(1500);`);
  }
  if (checks.some((check) => check.kind === "no_page_error")) lines.push(...NORMALIZE_CODE);
  checks.forEach((check, index) => {
    if (check.kind !== "http_status") return;
    const n = suffix(index);
    lines.push(
      `  for (let poll = 0; poll < ${TEXT_POLLS} && outcomes${n}.length === 0; poll += 1) await page.waitForTimeout(500);`,
      `  const checkedOutcomes${n} = outcomes${n}.length > 0 ? outcomes${n} : earlierOutcomes${n};`,
      `  const inconclusive${n} = ${inconclusiveExpr(check, origin)};`,
    );
  });
  const expression = checks.map((check, index) => `(${checkExpression(check, index, origin)})`).join(" &&\n      ");
  lines.push(
    `  let shows = false;`,
    `  for (let poll = 0; poll < ${TEXT_POLLS} && !shows; poll += 1) {`,
    `    if (poll > 0) await page.waitForTimeout(500);`,
    `    shows =`,
    `      ${expression};`,
    `  }`,
  );
  checks.forEach((check, index) => {
    if (check.kind !== "http_status" || check.value === HELD_AFTER_DISMISS) return;
    const n = suffix(index);
    lines.push(
      `  if (!shows) expect(checkedOutcomes${n}.length > 0 && checkedOutcomes${n}.every(inconclusive${n}), "rate limited or unreadable response; could not check").toBe(false);`,
    );
  });
  lines.push(`  expect(shows, ${js("this should no longer happen")}).toBe(false);`);
  return lines;
}

const NORMALIZE_CODE = [
  `  const normalize = (text: string) =>`,
  `    (text.split("\\n")[0] ?? "")`,
  `      .trim()`,
  `      .replace(/https?:\\/\\/[^\\s)]+/g, "<url>")`,
  `      .replace(/\\b\\d+\\b/g, "<n>")`,
  `      .replace(/${QUOTED_STRING_PATTERN.source}/g, "<str>")`,
  `      .replace(/\\s+/g, " ")`,
  `      .trim()`,
  `      .toLowerCase()`,
  `      .slice(0, 160);`,
];

/** A test-code expression that is true while one check holds, as `checkShows` decides it. */
function checkExpression(assertion: Assertion, index: number, origin?: string): string {
  const n = suffix(index);
  switch (assertion.kind) {
    case "visible_text":
      return `(await Promise.all(page.frames().map((frame) => frame.evaluate(visibleText, true).catch(() => "")))).join(" ").replace(/\\s+/g, " ").includes(${js(collapseSpace(assertion.value))})`;
    case "url_contains":
      return `page.url().includes(${js(assertion.value)})`;
    case "no_page_error":
      return `errors.map(normalize).includes(normalize(${js(assertion.value)}))`;
    case "console_error":
      return `errors.some((error) => error.replace(/\\s+/g, " ").includes(${js(collapseSpace(assertion.value))}))`;
    case "http_status":
      if (assertion.value === HELD_AFTER_DISMISS) return `checkedOutcomes${n}.some((outcome) => !/^\\d{3}$/.test(outcome))`;
      if (isFailure(assertion.value) && isCrossOriginCheck(assertion, origin)) {
        return `checkedOutcomes${n}.some((outcome) => /^5\\d\\d$/.test(outcome) || /${CONNECTION_ERROR.source}/.test(outcome))`;
      }
      return isFailure(assertion.value)
        ? `checkedOutcomes${n}.some((outcome) => !inconclusive${n}(outcome) && !/^[123]\\d\\d$/.test(outcome))`
        : `checkedOutcomes${n}.some((outcome) => /^[123]\\d\\d$/.test(outcome))`;
    case "layout":
      // The crawler's layout checks stand alone; only the overflow check has an expression.
      return assertion.value === "overflow" ? `(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) >= 24` : "false";
    case "element_state": {
      const locator = elementLocatorCode(assertion.element);
      const found = `(await ${locator}.count()) > 0`;
      switch (assertion.value) {
        case "hidden":
          return `(await ${locator}.count()) === 0`;
        case "visible":
          return found;
        case "enabled":
          return `${found} && (await ${locator}.first().isEnabled())`;
        case "disabled":
          return `${found} && (await ${locator}.first().isDisabled())`;
        case "checked":
          return `${found} && (await ${locator}.first().isChecked().catch(() => false))`;
        case "unchecked":
          return `${found} && !(await ${locator}.first().isChecked().catch(() => true))`;
        case "focused":
          return `${found} && (await ${locator}.first().evaluate((el) => el === document.activeElement))`;
        default:
          return "false";
      }
    }
    case "element_count":
      return `(await ${elementLocatorCode(assertion.element)}.count()) - before${n} === ${Number(assertion.value)}`;
    case "field_value":
      return `(await ${elementLocatorCode(assertion.element)}.first().inputValue({ timeout: 2000 }).catch(() => null)) === ${js(assertion.value)}`;
    case "all":
      return "false";
  }
}

/** The test code of the kinds that check one thing with their own expectation. */
function ownCheckCode(assertion: Assertion, why: string, origin?: string): string[] {
  switch (assertion.kind) {
    case "visible_text":
      return [
        `  // Bug: ${why}`,
        `  for (let poll = 0; poll < ${TEXT_POLLS}; poll += 1) {`,
        `    if (poll > 0) await page.waitForTimeout(500);`,
        `    const texts = await Promise.all(page.frames().map((frame) => frame.evaluate(visibleText, true).catch(() => "")));`,
        `    expect(texts.join(" ").replace(/\\s+/g, " "), "the page should not show this text").not.toContain(${js(collapseSpace(assertion.value))});`,
        `  }`,
      ];
    case "url_contains":
      return [`  // Bug: ${why}`, `  expect(page.url(), "the steps should end on another address").not.toContain(${js(assertion.value)});`];
    case "no_page_error":
      return [
        `  // Bug: ${why}`,
        `  // Errors thrown after the page settles, such as a hydration mismatch, need a moment to show.`,
        `  await page.waitForTimeout(1500);`,
        ...NORMALIZE_CODE,
        `  expect(errors.map(normalize), "the page should not throw this error").not.toContain(normalize(${js(assertion.value)}));`,
      ];
    case "http_status": {
      const failed = isFailure(assertion.value);
      const crossOrigin = isCrossOriginCheck(assertion, origin);
      const failingFilter = crossOrigin
        ? `(outcome) => /^5\\d\\d$/.test(outcome) || /${CONNECTION_ERROR.source}/.test(outcome)`
        : `(outcome) => !inconclusive(outcome) && !/^[123]\\d\\d$/.test(outcome)`;
      return [
        `  // Bug: ${why}`,
        `  // The network-idle wait ends at once when the page was idle before the steps, so wait for the request itself.`,
        `  for (let poll = 0; poll < ${TEXT_POLLS} && outcomes.length === 0; poll += 1) await page.waitForTimeout(500);`,
        `  const checkedOutcomes = outcomes.length > 0 ? outcomes : earlierOutcomes;`,
        `  const inconclusive = ${inconclusiveExpr(assertion, origin)};`,
        ...(assertion.value === HELD_AFTER_DISMISS
          ? [`  expect(checkedOutcomes.filter((outcome) => !/^\\d{3}$/.test(outcome)), "the request should not be sent").toEqual([]);`]
          : failed
            ? [
                `  const failingOutcomes = checkedOutcomes.filter(${failingFilter});`,
                `  if (failingOutcomes.length === 0) expect(checkedOutcomes.length > 0 && checkedOutcomes.every(inconclusive), "rate limited or unreadable response; could not check").toBe(false);`,
                `  expect(failingOutcomes, "the request should not fail").toEqual([]);`,
              ]
            : [
                `  const acceptedOutcomes = checkedOutcomes.filter((outcome) => /^[123]\\d\\d$/.test(outcome));`,
                `  if (acceptedOutcomes.length === 0) expect(checkedOutcomes.length > 0 && checkedOutcomes.every(inconclusive), "rate limited or unreadable response; could not check").toBe(false);`,
                `  expect(acceptedOutcomes, "the request should be rejected").toEqual([]);`,
              ]),
      ];
    }
    case "layout":
      return [`  // Bug: ${why}`, ...layoutCheckCode(assertion.value)];
    default:
      return [];
  }
}

function layoutCheckCode(value: string): string[] {
  const [check, ...rest] = value.split(":");
  const name = rest.join(":");
  if (check === "overflow") {
    return [`  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);`, `  expect(overflow, "the page should fit the screen width").toBeLessThan(24);`];
  }
  if (check === "covered") {
    return [
      `  // Taps what covers a link to see whether it opens the link, with page loads and writes held back.`,
      `  const unreachableControls = ${UNREACHABLE_CONTROLS_SOURCE.split("\n").join("\n  ")};`,
      `  expect(await unreachableControls(page, ${js(name.toLowerCase())}), "the control should not be covered").toEqual([]);`,
    ];
  }
  return [
    `  // The steps tap the menu button. Every navigation link should be visible after the tap.`,
    `  const hidden = await page.locator("nav a[href], header a[href]").evaluateAll((links) => links.filter((link) => !(link as HTMLElement).checkVisibility()).length);`,
    `  expect(hidden, "the menu should show the navigation links").toBe(0);`,
  ];
}

/** The assertion with every request address on the run's origin moved to `to`. */
export function retargetAssertion(assertion: Assertion, from: string, to: string): Assertion {
  return {
    ...assertion,
    ...(assertion.url ? { url: retarget(assertion.url, from, to) } : {}),
    ...(assertion.all ? { all: assertion.all.map((check) => retargetAssertion(check, from, to)) } : {}),
  };
}

/** Moves an address to another origin, for `verify --url`. Leaves addresses on other origins alone. */
export function retarget(url: string, from: string, to: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== from) return url;
    const target = new URL(to);
    parsed.protocol = target.protocol;
    parsed.host = target.host;
    return parsed.toString();
  } catch {
    return url;
  }
}
