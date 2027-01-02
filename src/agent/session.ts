import path from "node:path";
import type { Page } from "playwright";
import { readFileSync } from "node:fs";
import type { DialogInfo, SessionContext, StorageState } from "../browser/session.js";
import { browserToday, inspectLink, navigate, performAction, resolveLocator, settlesItself, uploadTarget, visibleNavigationLinks, type NavigationResult } from "../browser/actions.js";
import type { Recorder } from "../core/recorder.js";
import { canonicalUrl, isRecordId, isWriteMethod, namesRecord, NO_LIMIT, originOf, requestName, routeParts, routePath, routePattern } from "../core/scope.js";
import type { Assertion, BrowserAction, Candidate, Capture, ConsoleEvent, ElementState, ElementTarget, Finding, Impact, NetworkEvent, PageRecord, Rationale, RationaleBasis, Severity, Category } from "../core/types.js";
import { keyEvidence, namedBy, SEVERITY_OF } from "../findings/proof.js";
import { allOf, baselineOf, bugShows, checksOf, describeAssertion, lastActionIndex, namesError, namesFailure, namesRequest, requestShows, type Baseline } from "../findings/assertion.js";
import { readVisibleText } from "../browser/visibletext.js";
import { detect, failedApiCall, isTypedProbeMissing, landingDocument, normalizeMessage, rateLimited, refusesInput, refusesValidationInput, resourceStem, typedProbeStatus, withoutTypedProbeMissing, type DetectContext } from "../detectors/index.js";
import { CANNOT_REPLAY, reproductionSequences } from "../findings/reproduce.js";
import { submitAccepted, type ReplayValues } from "../findings/identity.js";
import { replayOptions, type Account } from "../explorer/explore.js";
import { discover, listedAs, type Discovery } from "../explorer/discover.js";
import { redactFinding, redactString } from "../findings/redact.js";
import { inScope } from "../core/scope.js";
import { checkBudget, checkClick, checkDialog, checkDrop, checkFill, checkKey, checkNavigation } from "./policy.js";
import { toolByName } from "./tools.js";
import { failedVendor, isAppTraffic, isIgnored, thirdPartyVendor } from "../detectors/thirdparty.js";
import { evidenceContainsText, type ReviewRequest, type ReviewVerdict, type SurveyRequest } from "./review.js";
import { ElementLists, type ElementRef, type ListRequest } from "./elements.js";
import { ownedDeleteLocator } from "../explorer/deletes.js";
import { syntheticValue } from "../explorer/forms.js";
import { edgeValue, fieldKind, freshEmail, type EdgeVariant } from "./edgecases.js";
import { collectSightings, matchEchoes, watchValue, type Echo, type WatchedValue } from "./echoes.js";
import { isDeleteControl, isSafeToFollow } from "../explorer/priority.js";
import type { ScrollDirection } from "../browser/actions.js";
import type { UploadKind } from "../core/types.js";

/** How each synthetic file reads in a step. */
const FILE_LABELS: Record<UploadKind, string> = {
  image: "a PNG image",
  pdf: "a PDF",
  csv: "a CSV file",
  empty: "an empty file",
  too_large: "a 12 MB PNG",
};

/** The controls of a page that need more than a click, one line per kind, for the reviewing model's survey. */
export function describeInputs(discovery: Discovery): string[] {
  const names = (list: string[]) => [...new Set(list)].slice(0, 8).map((name) => `"${name.slice(0, 40)}"`).join(", ");
  const lines: string[] = [];
  const add = (label: string, list: string[]) => {
    if (list.length > 0) lines.push(`${label}: ${names(list)}`);
  };
  add("opens a menu or popup", discovery.buttons.filter((button) => button.popup).map((button) => button.name));
  add("reacts to hover", [...discovery.buttons.filter((button) => button.hover).map((button) => button.name), ...discovery.targets.filter((target) => target.hover).map((target) => target.name)]);
  add("draggable", discovery.targets.filter((target) => target.draggable).map((target) => target.name));
  add("takes a file", [
    ...discovery.forms.flatMap((form) => form.fields.filter((field) => field.type === "file").map((field) => field.label)),
    ...discovery.targets.filter((target) => target.file).map((target) => target.name),
  ]);
  if (discovery.keys) lines.push("the page listens for keyboard shortcuts");
  return lines;
}

/** Tools that may run while a dialog is open. Every other tool dismisses it first. */
const DIALOG_SAFE_TOOLS = new Set(["respond_dialog", "get_page_state", "get_findings", "get_console_errors", "get_network_failures"]);

export { linkSelector } from "./elements.js";

export interface ToolResult {
  ok: boolean;
  data: unknown;
  image?: { base64: string; mediaType: "image/png" };
}

interface Hypothesis {
  id: string;
  title: string;
  severity: Severity;
  /** Why the expected behavior is right, as the agent said it. */
  rationale: Rationale;
  category: Category;
  expected: string;
  actual: string;
  description: string;
  visibleText?: string;
  urlContains?: string;
  /** Every check the agent stated, combined: the replay confirms the hypothesis when all of them hold. */
  assertion?: Assertion;
  url: string;
  steps: BrowserAction[];
  /** Unlinked paths typed by the agent in `steps`, so replays keep ignoring their expected 404/410s. */
  typedProbes: string[];
  /** True when the last step in `steps` is an unlinked typed-probe navigation. */
  endsOnTypedProbe: boolean;
  /** What the detectors saw during the agent's own steps, in load context like the replay. */
  seen: Candidate[];
  /** Browser cookies and local storage captured when the hypothesis was proposed. */
  storageState: StorageState;
}

export function summarizeCapture(capture: Capture, origin: string, ignore: readonly string[] = []) {
  return {
    console_errors: [...capture.pageErrors, ...capture.consoleErrors].map((event) => redactString(event.text.split("\n")[0] ?? "")).slice(0, 10),
    network_failures: capture.network
      .filter(
        (event) =>
          !isIgnored(event.url, ignore) &&
          !(event.engineIoControl && event.status === 400) &&
          !rateLimited(event) &&
          (inScope(event.url, origin) ? (event.status ?? 0) >= 400 || event.failure : failedApiCall(event, origin)),
      )
      .map((event) => redactString(`${event.method} ${requestName(event.url, origin)} → ${event.status ?? event.failure}`))
      .slice(0, 10),
  };
}

/**
 * Console errors and server failures that `requestReproduction` can confirm with `proof: "error"`
 * (excluding ignored URLs, known third-party vendors, 4xx write refusals, expired Engine.IO 400s, and 429 rate limits).
 */
export function reviewFailures(capture: Capture, origin: string, ignore: readonly string[] = []) {
  return {
    console_errors: [...capture.pageErrors, ...capture.consoleErrors]
      .filter((event) => !(event.url && (isIgnored(event.url, ignore) || thirdPartyVendor(event.url))))
      .map((event) => redactString(event.text.split("\n")[0] ?? ""))
      .slice(0, 10),
    network_failures: capture.network
      .filter(
        (event) =>
          !isIgnored(event.url, ignore) &&
          !thirdPartyVendor(event.url) &&
          !refusesInput(event) &&
          !(event.engineIoControl && event.status === 400) &&
          !rateLimited(event) &&
          (inScope(event.url, origin) ? (event.status ?? 0) >= 400 || Boolean(event.failure) : failedApiCall(event, origin)),
      )
      .map((event) => redactString(`${event.method} ${requestName(event.url, origin)} → ${event.status ?? event.failure}`))
      .slice(0, 10),
  };
}

function mergeCapture(into: Capture, from: Capture): void {
  into.pageErrors.push(...from.pageErrors);
  into.consoleErrors.push(...from.consoleErrors);
  into.network.push(...from.network);
  into.navigations.push(...from.navigations);
}

const emptyCapture = (): Capture => ({ pageErrors: [], consoleErrors: [], network: [], navigations: [] });

/**
 * True when a detector failure is the application refusing a write's input, such as a form that
 * rejects a blank name, or turning a request away for coming too fast (429). Neither is a failure of
 * the application. The crawler ignores these after an input for the same reason.
 */
function rejectsInput(candidate: Candidate): boolean {
  const event = candidate.signature.startsWith("net:") ? candidate.evidence.network[0] : undefined;
  return event !== undefined && (refusesInput(event) || rateLimited(event));
}

// Words that say nothing about which failure it is.
const COMMON_WORDS = new Set(["get", "post", "put", "patch", "delete", "head", "the", "and", "for", "with", "from", "http", "https", "api", "net", "err", "error", "uncaught"]);

function failureWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 3 && !COMMON_WORDS.has(word))
      .map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word)),
  );
}

/**
 * How much of a detected failure a hypothesis is about, from 0 to 1. A hypothesis whose checks all
 * name a request or an error is about the failure each of whose own lines one of them names: 1,
 * whatever its words say. A check names a request by method and path, failing or succeeding as the
 * check says, and an error by its text. A failure's own lines are the key lines of its evidence,
 * the ones its check names, and any uncaught exception in it: a detector puts one there only for
 * the failure it is about, as in "fails: GET …, then throws …", whose check is the request alone.
 * The rest is context from the same step, such as console messages beside a failed request or the
 * failed requests beside an exception. A line that is only context there may or may not be the
 * same bug (an app often logs "Failed to load" after a failed request), so when every check names
 * a line in the failure's evidence but not all are its own, the words decide, as for a hypothesis
 * that names nothing, at half weight, so that the failure whose own lines they are wins. A failure
 * whose evidence lacks a named line is not it: 0. A hypothesis that also checks the page, such as a
 * text that should show, is about more than a failure's lines, so its words decide, as on main;
 * when its words name a held failure, it is attached to that finding even if its page check fails.
 */
export function describes(hypothesis: { text: string; assertion?: Assertion }, failure: Candidate): number {
  const checks = hypothesis.assertion ? checksOf(hypothesis.assertion) : [];
  if (checks.length === 0 || !checks.every(namesFailure)) return sharedWords(hypothesis.text, failure);
  const own = keyEvidence(failure);
  const ownErrors = [...own.console.key, ...failure.evidence.console.filter((event) => event.type === "pageerror")];
  const names = (check: Assertion, network: NetworkEvent[], console: ConsoleEvent[]) =>
    network.some((event) => requestShows(check, event)) || console.some((event) => namesError(check, event));
  if (checks.every((check) => names(check, own.network.key, ownErrors))) return 1;
  if (checks.every((check) => names(check, failure.evidence.network, failure.evidence.console))) return sharedWords(hypothesis.text, failure) / 2;
  return 0;
}

/**
 * For a hypothesis whose checks do not all name a request or an error, its words are all that can
 * tie it to a failure (describes() also uses them, at half weight, for a named line that is only
 * context in the failure's evidence): the share of the failure's words (the request's path and
 * status, or the error message) that the hypothesis uses. 0 when it uses fewer than two of them, so
 * a hypothesis about something else on a page with a known failure stays its own. It depends on the
 * agent naming the path or the error in its title, its actual behavior, or its description; the
 * tool description asks it to state the request or the error as a check instead.
 */
function sharedWords(hypothesis: string, failure: Candidate): number {
  const event = failure.evidence.network[0];
  const keys = failureWords([failure.evidence.summary, event ? `${routePath(event.url)} ${event.status ?? ""}` : ""].join(" "));
  if (keys.size === 0) return 0;
  const words = failureWords(hypothesis);
  let named = 0;
  for (const key of keys) if (words.has(key)) named += 1;
  return named >= Math.min(2, keys.size) ? named / keys.size : 0;
}

interface ProposeInput {
  title: string;
  impact: Impact;
  category: Category;
  expected: string;
  why_expected: string;
  basis: RationaleBasis;
  actual: string;
  description: string;
  visible_text?: string;
  url_contains?: string;
  element?: { ref?: string; text?: string };
  element_state?: ElementState;
  element_count?: number;
  field_value?: string;
  console_error?: string;
  request?: { method: string; path: string; status: number };
  steps_from?: "last_navigation" | "all";
}

/** The evidence a replay showed for the checks the agent stated: a summary, and the console and network lines they are about. */
function statedEvidence(stated: Assertion, capture: Capture, url: string): { console: ConsoleEvent[]; network: NetworkEvent[]; summary: string } {
  const checks = checksOf(stated);
  const summary = checks
    .map((check) => {
      if (check.kind === "visible_text") return `The page shows "${check.value}"`;
      if (check.kind === "url_contains") return `The steps end on ${routePath(url)}`;
      return describeAssertion(check, originOf(url)).replace(/\.$/, "");
    })
    .join("; ");
  // The lines the checks name, by the rule the report and the fix brief use to pick them out.
  const named = namedBy(stated);
  return {
    summary,
    console: [...capture.pageErrors, ...capture.consoleErrors].filter(named.console).slice(0, 5),
    network: capture.network.filter(named.network).slice(0, 5),
  };
}

/** What the steps type, into a field or an accepted prompt. */
function typedValues(steps: BrowserAction[]): string[] {
  return steps
    .filter((step) => step.kind === "fill" || step.kind === "dialog")
    .map((step) => (step.kind === "fill" ? step.value : step.text) ?? "")
    .filter((value) => value.length > 0);
}

/**
 * True when the steps since the last navigation omit an earlier fill step that created a value the
 * short steps or a non-visible element/field check depend on (for example, a duplicate signup
 * reusing an email registered earlier, or a hidden/field_value check naming an earlier fill).
 */
export function needsEarlierSteps(
  allSteps: BrowserAction[],
  shortSteps: BrowserAction[],
  input: Pick<ProposeInput, "element" | "element_state" | "field_value">,
  tag: string | undefined,
): boolean {
  if (shortSteps.length >= allSteps.length) return false;
  const earlier = allSteps.slice(0, allSteps.length - shortSteps.length);
  const earlierCreated = new Set<string>();
  for (const step of earlier) {
    if (step.kind !== "fill" || !step.value) continue;
    if ((tag && step.value.includes(tag)) || step.value.includes("@")) earlierCreated.add(step.value);
  }
  if (earlierCreated.size === 0) return false;
  const shortTyped = new Set(shortSteps.filter((step) => step.kind === "fill" && step.value).map((step) => step.value as string));
  for (const value of shortTyped) {
    if (earlierCreated.has(value)) return true;
  }
  const elementText = input.element_state !== "visible" ? input.element?.text : undefined;
  const checkTexts = [elementText, input.field_value].filter((value): value is string => Boolean(value));
  for (const value of earlierCreated) {
    if (!shortTyped.has(value) && checkTexts.some((text) => text.includes(value))) return true;
  }
  return false;
}

/**
 * Why a check on an element proves nothing for these steps, or undefined when it can stand. Text the
 * steps type shows because they typed it, and a field that holds what was typed into it is no bug.
 * Text that is gone, or shows twice, is evidence all the same: the control check before the last
 * step makes sure the last step caused it.
 */
export function elementCheckError(steps: BrowserAction[], check: Assertion): string | undefined {
  const text = check.element?.text;
  if (check.kind === "element_state" && check.value === "visible" && text && typedValues(steps).some((value) => value.includes(text) || text.includes(value))) {
    return `element "${text}" is text the steps type, so seeing it proves nothing. Give an element the application produces.`;
  }
  if (check.kind === "field_value") {
    const typed = steps.filter((step) => step.kind === "fill" && sameTarget(step.locator, check.element)).map((step) => step.value ?? "");
    if (typed.includes(check.value)) return `field_value "${check.value}" is what the steps type into that field, so it proves nothing. Give the value the field holds instead when it differs.`;
  }
  return undefined;
}

function sameTarget(a: ElementTarget | undefined, b: ElementTarget | undefined): boolean {
  if (!a || !b) return false;
  return (a.css ?? "") === (b.css ?? "") && (a.label ?? "") === (b.label ?? "") && (a.role ?? "") === (b.role ?? "") && (a.name ?? "") === (b.name ?? "");
}

/** Why an assertion proves nothing for these steps, or undefined when it can stand. */
export function assertionError(steps: BrowserAction[], visibleText: string | undefined, urlContains: string | undefined): string | undefined {
  if (visibleText) {
    const typed = steps.filter((step) => step.kind === "fill" || step.kind === "dialog").map((step) => (step.kind === "fill" ? step.value : step.text) ?? "");
    if (typed.some((value) => value.length > 0 && (value.includes(visibleText) || visibleText.includes(value)))) {
      return `visible_text "${visibleText}" is text the steps type into a field, so the page showing it proves nothing. Give text the application produces, such as an error message, or leave it out.`;
    }
  }
  if (urlContains) {
    if (!steps.some((step) => step.kind !== "navigate")) {
      return "url_contains needs a click or a submit in the steps. Going to an address and finding it in the address bar proves nothing. Click the link instead, or pass steps_from: \"all\".";
    }
    if (steps.some((step) => step.kind === "navigate" && (step.url ?? "").includes(urlContains))) {
      return `url_contains "${urlContains}" is part of an address the steps go to directly, so it proves nothing. Click the link instead of going to its address, or give the part of the address that only the bug produces.`;
    }
  }
  return undefined;
}

/** The hypothesis with the reviewer's corrections. A sharpened assertion that proves nothing is dropped for the agent's own. */
export function sharpen(
  input: ProposeInput,
  verdict: ReviewVerdict,
  steps: BrowserAction[],
  evidence?: Pick<ReviewRequest, "pageTitle" | "pageText" | "fieldValues" | "url">,
): ProposeInput {
  const out: ProposeInput = {
    ...input,
    title: verdict.title.length >= 8 ? verdict.title.slice(0, 160) : input.title,
    impact: verdict.impact || input.impact,
    expected: verdict.expected.length >= 4 ? verdict.expected.slice(0, 500) : input.expected,
    actual: verdict.actual.length >= 4 ? verdict.actual.slice(0, 500) : input.actual,
  };
  // An error proves itself in the replay. Text that a working page also shows, such as the heading, would confirm the bug forever.
  if (verdict.proof === "error") return { ...out, visible_text: undefined, url_contains: undefined };
  if (verdict.visible_text) {
    const candidate = verdict.visible_text.slice(0, 300);
    if (!assertionError(steps, candidate, undefined) && (!evidence || evidenceContainsText(evidence, candidate))) out.visible_text = candidate;
  }
  if (verdict.url_contains) {
    const candidate = verdict.url_contains.slice(0, 200);
    if (!assertionError(steps, undefined, candidate) && (!evidence || evidence.url.includes(candidate))) out.url_contains = candidate;
  }
  if (verdict.proof === "address" && !verdict.visible_text && out.url_contains) out.visible_text = undefined;
  if (verdict.proof === "text" && !verdict.url_contains && out.visible_text) out.url_contains = undefined;
  return out;
}

function changedFields(before: ProposeInput, after: ProposeInput): string[] {
  return (["title", "impact", "expected", "actual", "visible_text", "url_contains"] as const).filter((key) => before[key] !== after[key]);
}

export interface AgentSessionOptions {
  /** Reviews each hypothesis before it is recorded. Undefined means no review: the hypothesis goes on as proposed. */
  review?: (request: ReviewRequest) => Promise<ReviewVerdict | undefined>;
  /** Reads a page the first time the agent lands on it and returns leads to test. Undefined means no survey. */
  survey?: (request: SurveyRequest) => Promise<string[]>;
}

/** How much of a new page's text an action that opened it returns. get_page_state returns more. */
const PAGE_EXCERPT_CHARS = 600;
/** How much visible page text is sent to the reviewing model for before/after and survey snapshots. */
const REVIEW_TEXT_CHARS = 4000;
/** How many earlier steps of the session the reviewer gets with a hypothesis that comes back with fewer steps, and how much of each. */
const RETRY_STEPS = 60;
const RETRY_STEP_CHARS = 160;
/** What fill_input says with the "today" variant: what to look for, and how to state the check. */
const TODAY_NOTE =
  "This is today's date in the browser's timezone. After saving, the application must treat it as today: not overdue, not due tomorrow, not on another day. In a check, give the wrong word the page shows (such as Overdue) with the record's title, not the date: a replay on another day types that day's date.";
/** How much text that appeared after an action its result returns. */
const APPEARED_CHARS = 400;

/** The most pages the reviewing model surveys in one session. */
export const MAX_SURVEYS = 20;

/** Main-frame document status and failure outcome for a navigation to `landedUrl`. */
function documentOutcome(capture: Capture, landedUrl: string, navigation?: NavigationResult | void): { status?: number; failed: boolean } {
  const nav = navigation || undefined;
  let doc: NetworkEvent | undefined;
  for (let index = capture.network.length - 1; index >= 0; index -= 1) {
    const event = capture.network[index]!;
    if (event.resourceType !== "document" || event.mainFrame === false) continue;
    try {
      if (canonicalUrl(event.url) === landedUrl) {
        doc = event;
        break;
      }
    } catch {
      // Ignore malformed URLs.
    }
  }
  const status = nav?.status ?? doc?.status;
  const failed = Boolean(nav?.error || doc?.failure || (status !== undefined && status >= 400));
  return { status, failed };
}

/** One agent-driven browser session. Every tool call passes through the policy gate and the recorder. */
export class AgentSession {
  private ctx!: SessionContext;
  private refs = new Map<string, ElementRef>();
  /** Canonical URL of the page that populated `this.refs`, so stale refs never label another page. */
  private refsPageUrl = "";
  private readonly lists = new ElementLists();
  /** The model step the current tool calls belong to. The loop sets it; element lists use it to know what the transcript still holds. */
  turn = 0;
  private steps: BrowserAction[] = [];
  private sinceNavigate: Capture = emptyCapture();
  private hypotheses = new Map<string, Hypothesis>();
  private hypothesisCount = 0;
  /** The plain values this run typed, for the "duplicate" edge case: the last email, and the last value per field label. */
  private lastEmail?: string;
  private readonly usedEmails = new Set<string>();
  private readonly usedValues = new Set<string>();
  private readonly lastValues = new Map<string, string>();
  /** The account this context is signed in to, when a form the agent submitted signed it up. */
  private readonly account: Account = {};
  /** The context's cookies and local storage before the agent typed a password on this page: a signup or login changes them. */
  private beforePassword?: string;
  /** The writes the load of the current page sent, which were blocked: every action on the page then tests nothing. */
  private loadWrites?: string[];
  /** Edge-case values this run typed, and the sightings of them already reported, so each is reported once. */
  private watched: WatchedValue[] = [];
  private readonly echoesSent = new Set<string>();
  private screenshotCount = 0;
  actionsUsed = 0;
  private readonly reportedFailures = new Set<string>();
  /** Hypotheses the reviewing model accepted and rejected, and the pages it surveyed. */
  readonly reviews = { accepted: 0, rejected: 0, surveyed: 0 };
  /** Route pattern -> whether the survey already ran with special inputs (`inputs.length > 0`). */
  private readonly surveyedRoutes = new Map<string, boolean>();
  /** Visible text read when the current page loaded, so the reviewer sees before-and-after state for in-page actions. */
  private loadText = "";
  /** Visible links on the previous page when an action navigated away from it, keyed to that step. */
  private sourcePage?: { action: BrowserAction; url: string; links: string[] };
  /** The hypotheses the reviewing model rejected, per route, so a reworded one meets the same reason. */
  private readonly rejections = new Map<string, string[]>();
  /** Canonical URLs of the in-scope pages the agent has been on. */
  readonly visited = new Set<string>();
  /** Canonical URLs of genuine navigation links observed in the current account context. */
  private readonly knownLinks = new Set<string>();
  /** Navigate step objects in `this.steps` that were unlinked typed probes (unlinked steps never carry `via`, so `reproductionSequences` preserves their identity). */
  private readonly typedProbeSteps = new Set<BrowserAction>();
  /** Canonical URL of the current page when opened via an unlinked typed probe. */
  private currentTypedProbe?: string;
  /** The recorder PageRecord for the page the agent is currently on, when it is a loadable tested page. */
  private currentPage?: PageRecord;
  private hadCookies = false;
  private hadLocalStorage = false;
  /** True when user input (fill/upload/prompt) happened on the current page without a subsequent navigation, submission, or write click. */
  private pendingInputForClick = false;

  private constructor(
    private readonly recorder: Recorder,
    private readonly maxActions: number,
    private readonly options: AgentSessionOptions,
  ) {}

  static async start(recorder: Recorder, maxActions: number, options: AgentSessionOptions = {}): Promise<AgentSession> {
    const session = new AgentSession(recorder, maxActions, options);
    session.ctx = await recorder.session.newContext();
    // A dialog stays open for the agent to read and answer with respond_dialog.
    session.ctx.holdDialogs = true;
    const snapshot = await session.ctx.storageSnapshot();
    session.hadCookies = (snapshot.state?.cookies.length ?? 0) > 0;
    session.hadLocalStorage = (snapshot.state?.origins.find((entry) => entry.origin === session.origin)?.localStorage.length ?? 0) > 0;
    // When the crawler never signed up for an account of its own, its discovered links share this
    // session's initial auth context. When it did sign up, only non-record routes are shared.
    const crawlerSignedUp = recorder.signups.addresses().length > 0;
    for (const page of recorder.pages) {
      if (page.status !== undefined && page.status >= 400) continue;
      if (!crawlerSignedUp || !namesRecord(page.url)) session.rememberLinks([page.url]);
      if (!crawlerSignedUp) session.rememberLinks(page.links);
    }
    return session;
  }

  get origin(): string {
    return this.recorder.config.origin;
  }

  get currentUrl(): string {
    return this.ctx.page.url();
  }

  async close(): Promise<void> {
    await this.ctx.close();
  }

  async call(name: string, rawInput: unknown): Promise<ToolResult> {
    const tool = toolByName(name);
    if (!tool) return { ok: false, data: { error: `Unknown tool ${name}` } };
    const parsed = tool.schema.safeParse(rawInput ?? {});
    if (!parsed.success) return { ok: false, data: { error: `Invalid input for ${name}: ${parsed.error.issues.map((issue) => issue.message).join("; ")}` } };
    const input = parsed.data as Record<string, string>;
    try {
      // Only a few tools can run while a dialog is open: the page cannot do anything else until it is answered.
      const open = !DIALOG_SAFE_TOOLS.has(name) ? this.ctx.pendingDialog : undefined;
      if (open) await this.dismissOpenDialog();
      const result = await this.dispatch(name, input, parsed.data);
      if (open && result.data && typeof result.data === "object") (result.data as Record<string, unknown>).dialog_dismissed_first = open.message;
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0] ?? "" : String(error);
      return { ok: false, data: { error: redactString(message) } };
    }
  }

  private async dispatch(name: string, input: Record<string, string>, data: unknown): Promise<ToolResult> {
    const parsed = { data };
    {
      switch (name) {
        case "get_page_state":
          return { ok: true, data: await this.pageState() };
        case "list_interactive_elements":
          return { ok: true, data: await this.listElements(parsed.data as ListRequest) };
        case "click_element":
          return await this.click(input.ref ?? "");
        case "fill_input":
          return await this.fill(input.ref ?? "", input.value, input.variant as EdgeVariant | undefined);
        case "select_option":
          return await this.select(input.ref ?? "", input.option ?? "");
        case "hover_element":
          return await this.hover(input.ref ?? "");
        case "press_key":
          return await this.press(input.key ?? "", input.ref);
        case "scroll":
          return await this.scroll((input.direction ?? "down") as ScrollDirection, input.ref);
        case "drag_element":
          return await this.drag(input.ref ?? "", input.to ?? "");
        case "upload_file":
          return await this.upload(input.ref ?? "", input.kind as UploadKind);
        case "respond_dialog":
          return await this.respondDialog(input.action === "accept", input.text);
        case "navigate_internal":
          return await this.navigateTo(input.path ?? "");
        case "take_screenshot":
          return await this.screenshot();
        case "get_console_errors":
          return { ok: true, data: { console_errors: summarizeCapture(this.sinceNavigate, this.origin, this.recorder.config.ignore).console_errors } };
        case "get_network_failures":
          return { ok: true, data: { network_failures: summarizeCapture(this.visibleSinceNavigate(), this.origin, this.recorder.config.ignore).network_failures } };
        case "inspect_element":
          return await this.inspect(input.ref ?? "");
        case "propose_bug":
          return await this.propose(parsed.data as unknown as ProposeInput);
        case "request_reproduction":
          return await this.requestReproduction(input.hypothesis_id ?? "");
        case "get_findings":
          return { ok: true, data: this.findings() };
        default:
          return { ok: false, data: { error: `Unknown tool ${name}` } };
      }
    }
  }

  /** Dismiss the dialog the agent left open, and keep what the action that opened it went on to do. */
  private async dismissOpenDialog(): Promise<void> {
    await this.ctx.answerDialog(false);
    await this.ctx.settle(1_000);
    const capture = this.ctx.flushCapture();
    this.blockedWrites(canonicalUrl(this.currentUrl), "dismissing the dialog an action left open", capture);
    mergeCapture(this.sinceNavigate, capture);
    this.ctx.takeDialogs();
  }

  /** What the agent needs to answer a dialog that an action left open. */
  private dialogNote(dialog: DialogInfo): Record<string, unknown> {
    return {
      dialog_open: { type: dialog.type, message: redactString(dialog.message) },
      next: "The page waits for an answer. Call respond_dialog with dismiss or accept. Any other action dismisses it first.",
    };
  }

  /**
   * Console and network failures, without the ones already reported in this session: a site-wide
   * error repeats on every page, and the agent saw it the first time. get_console_errors and
   * get_network_failures still return every one.
   */
  private newFailures(capture: Capture) {
    const all = summarizeCapture(capture, this.origin, this.recorder.config.ignore);
    const fresh = (lines: string[]) => lines.filter((line) => !this.reportedFailures.has(line));
    const console_errors = fresh(all.console_errors);
    const network_failures = fresh(all.network_failures);
    const repeated = all.console_errors.length + all.network_failures.length - console_errors.length - network_failures.length;
    for (const line of [...console_errors, ...network_failures]) this.reportedFailures.add(line);
    return { console_errors, network_failures, ...(repeated ? { failures_reported_before: repeated } : {}) };
  }

  private async settleAndCapture(): Promise<Capture> {
    const capture = this.ctx.flushCapture();
    mergeCapture(this.sinceNavigate, capture);
    return capture;
  }

  /** New places on this page where an edge-case value the run typed shows up again. */
  private async echoes(): Promise<Echo[]> {
    const tag = this.recorder.config.runTag;
    if (!tag || !this.watched.length || this.ctx.pendingDialog) return [];
    const page = canonicalUrl(this.ctx.page.url());
    const fresh = matchEchoes(await collectSightings(this.ctx.page, tag), this.watched, tag).filter((echo) => {
      const key = `${page} ${echo.where} ${echo.shown}`;
      if (this.echoesSent.has(key)) return false;
      this.echoesSent.add(key);
      return true;
    });
    return fresh.slice(0, 4).map((echo) => ({ ...echo, typed: redactString(echo.typed), shown: redactString(echo.shown) }));
  }

  private remainingActions(): { actions_remaining?: number } {
    return this.maxActions === NO_LIMIT ? {} : { actions_remaining: Math.max(0, this.maxActions - this.actionsUsed) };
  }

  private async pageState() {
    const page = this.ctx.page;
    const dialog = this.ctx.pendingDialog;
    // The page can run nothing while a dialog is open, so the dialog is the state.
    if (dialog) return { url: redactString(page.url()), path: routePath(page.url()), ...this.dialogNote(dialog), ...this.remainingActions() };
    const state = await page
      .evaluate(() => {
        const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
        return {
          title: document.title,
          headings: Array.from(document.querySelectorAll("h1, h2, h3")).map((el) => clean(el.textContent)).filter(Boolean).slice(0, 12),
          counts: {
            links: document.querySelectorAll("a[href]").length,
            buttons: document.querySelectorAll("button, [role=button]").length,
            forms: document.querySelectorAll("form").length,
            selects: document.querySelectorAll("select").length,
          },
        };
      })
      .catch(() => ({ title: "", headings: [], counts: { links: 0, buttons: 0, forms: 0, selects: 0 } }));
    const text = await this.readableText(1500);
    return {
      url: redactString(page.url()),
      path: routePath(page.url()),
      ...state,
      text: redactString(text),
      ...this.newFailures(this.visibleSinceNavigate()),
      actions_used: this.actionsUsed,
      ...this.remainingActions(),
      steps_since_navigation: this.steps.map((step) => step.description),
    };
  }

  /** Capture since the last navigation with expected typed-probe 404/410s removed when on a typed probe. */
  private visibleSinceNavigate(): Capture {
    return this.currentTypedProbe
      ? withoutTypedProbeMissing(this.sinceNavigate, undefined, [this.currentTypedProbe], true, this.origin, this.recorder.config.ignore).capture
      : this.sinceNavigate;
  }

  private rememberLinks(urls: Iterable<string>, exclude?: string): void {
    for (const href of urls) {
      try {
        if (!inScope(href, this.origin)) continue;
        const canonical = canonicalUrl(href);
        if (exclude !== undefined && canonical === exclude) continue;
        this.knownLinks.add(canonical);
      } catch {
        // Ignore malformed URLs.
      }
    }
  }

  private async rememberVisiblePageLinks(): Promise<void> {
    let current: string | undefined;
    try {
      current = canonicalUrl(this.ctx.page.url());
    } catch {
      current = undefined;
    }
    this.rememberLinks(await visibleNavigationLinks(this.ctx.page), current);
  }

  /** Removes known record links whose deepest record (id + resource stem) was deleted by an accepted DELETE request. */
  private dropDeletedLinks(capture: Capture): void {
    const deleted: Array<{ id: string; stem?: string }> = [];
    for (const event of capture.network) {
      if (event.method.toUpperCase() !== "DELETE" || event.status === undefined || event.status < 200 || event.status >= 400) continue;
      if (!inScope(event.url, this.origin)) continue;
      try {
        const parts = routeParts(event.url).slice(1).filter((part) => part.length > 0 && part !== "#" && part !== "#!");
        let lastIndex = -1;
        for (let index = 0; index < parts.length; index += 1) {
          if (isRecordId(parts[index]!)) lastIndex = index;
        }
        if (lastIndex < 0) continue;
        const stem = resourceStem(parts[lastIndex - 1]);
        deleted.push({ id: parts[lastIndex]!.toLowerCase(), stem });
      } catch {
        // Ignore malformed URLs.
      }
    }
    if (deleted.length === 0) return;
    for (const link of [...this.knownLinks]) {
      try {
        const parts = routeParts(link).slice(1).filter((part) => part.length > 0 && part !== "#" && part !== "#!");
        let lastIndex = -1;
        for (let index = 0; index < parts.length; index += 1) {
          if (isRecordId(parts[index]!)) lastIndex = index;
        }
        if (lastIndex < 0) continue;
        const id = parts[lastIndex]!.toLowerCase();
        const prev = parts[lastIndex - 1]?.toLowerCase();
        if (deleted.some((item) => item.id === id && (!item.stem || !prev || prev.includes(item.stem)))) {
          this.knownLinks.delete(link);
        }
      } catch {
        // Ignore malformed URLs.
      }
    }
  }

  private async listElements(request: ListRequest) {
    const discovery = await discover(this.ctx.page, this.origin);
    const pageUrl = canonicalUrl(this.currentUrl);
    // Remember all in-scope navigation links (including hidden menu links, which clickLink advises
    // opening via navigate_internal) while excluding self-links to the current page.
    this.rememberLinks(discovery.links, pageUrl);
    const { data, refs } = this.lists.list(pageUrl, discovery, this.turn, this.visited, request, this.recorder.config.allowWrites);
    this.refs = refs;
    this.refsPageUrl = pageUrl;
    return { url: redactString(this.ctx.page.url()), ...data };
  }

  private requireRef(ref: string, kinds: ElementRef["kind"][]): ElementRef {
    const element = this.refs.get(ref);
    if (!element) throw new Error(`Unknown ref "${ref}". Call list_interactive_elements first; refs change after navigation.`);
    if (!kinds.includes(element.kind)) throw new Error(`Ref "${ref}" is a ${element.kind}, which this tool cannot act on.`);
    return element;
  }

  /**
   * The element of a ref, once the page still has it where the list found it. A ref with a selector
   * names a place on the page, such as the button of the third row, and the page may have changed
   * since the list: a form that reloads the page, or a view that renders again, puts another row
   * third. Acting on what is there now would click one control and record a click on another, and
   * the policy would judge the name of the wrong one. So the element is read again, the way the
   * list reads it, and a ref whose element has another name, or is no longer listed, is refused.
   */
  private async currentRef(ref: string, kinds: ElementRef["kind"][]): Promise<ElementRef> {
    const element = this.requireRef(ref, kinds);
    // A label or a role and name find non-link controls by what they are called. Links always verify
    // their live href so an in-page mutation cannot retarget a listed safe link to another URL.
    if (element.kind !== "link" && !element.locator.css) return element;
    const page = this.ctx.page;
    // A file input is often hidden, and an upload takes it hidden.
    const listed = (await listedAs(resolveLocator(page, element.locator))) ?? (element.file ? await listedAs(uploadTarget(page, element.locator)) : undefined);
    // Nothing is there now: the action waits for the element, and fails when it does not come.
    if (!listed) return element;
    const same = listed.filter((item) => item.kind === element.kind);
    if (element.kind === "link") {
      const wantedHref = element.href ? canonicalUrl(element.href) : undefined;
      const matchesLink = same.some((item) => {
        const liveHref = item.href ? canonicalUrl(item.href) : undefined;
        const hrefOk = !wantedHref || liveHref === wantedHref;
        const liveLabel = item.name || (item.href ? routePath(item.href) : "");
        const nameOk = liveLabel === element.name;
        return hrefOk && nameOk;
      });
      if (matchesLink) return element;
    } else {
      const live = same.find((item) => item.name === element.name || (item.typed && element.editable));
      // The name of a rich text editor is the text in it, which the run itself changes.
      if (live) {
        return {
          ...element,
          draggable: live.draggable === true,
          dropLabel: live.dropLabel,
        };
      }
    }
    const word = (kind: ElementRef["kind"]) => (kind === "submit" ? "submit button" : kind);
    const other = same[0] ?? listed[0];
    const now = other
      ? `the ${word(other.kind)} "${other.name}"${other.kind === "link" && other.href ? ` (${other.href})` : ""}`
      : `not a ${word(element.kind)} the page offers: it may be disabled, or another element took its place`;
    throw new Error(
      `Ref "${ref}" was listed as the ${word(element.kind)} "${element.name}", and the element there is now ${now}. Nothing was done. Call list_interactive_elements again and use the ref it gives.`,
    );
  }

  private async afterAction(
    action: BrowserAction,
    context: DetectContext,
    pageUrl: string,
    extra: { navigation?: NavigationResult | void; linkText?: string; before?: Set<string> } = {},
  ): Promise<Record<string, unknown>> {
    this.actionsUsed += 1;
    this.recorder.interactions += 1;
    this.steps.push(action);
    // A select or fill returns without settling, and the errors or dialogs its handlers cause can
    // arrive just after it, in Firefox above all. Wait for them before reading either.
    if (!settlesItself(action.kind)) await this.ctx.waitForQuietCapture();
    // A confirm accepted by the run itself, as for a permitted delete, is a step too: a replay must accept it again.
    const dialogs = this.ctx.takeDialogs();
    for (const dialog of dialogs) {
      if (dialog.answer === "accept" && (dialog.type === "confirm" || dialog.type === "prompt")) {
        this.steps.push({ kind: "dialog", value: "accept", description: `accept the dialog "${dialog.message}"` });
      }
    }
    const dismissed = dialogs.filter((dialog) => dialog.answer === "dismiss" && dialog.type !== "beforeunload").map((dialog) => redactString(dialog.message));
    const settled = await this.settleAndCapture();
    const now = this.ctx.page.url();
    const navigated = canonicalUrl(now) !== canonicalUrl(pageUrl);
    // On a page whose load sent a blocked write, the page is not what the application shows, so no
    // action on it tests anything. An action that leaves it is judged by what it sent and the next load.
    const loadWrites = navigated ? undefined : this.loadWrites;
    const capture: Capture = settled.blockedWrites?.length || !loadWrites ? settled : { ...settled, blockedWrites: loadWrites };
    if (navigated) this.loadWrites = settled.blockedWrites;
    const blocked = this.blockedWrites(pageUrl, action.description, capture, { actions: 1 });
    if (action.kind !== "fill" && action.kind !== "select") {
      this.dropDeletedLinks(capture);
      await this.noteSignup(capture);
    }
    const landed = navigated && inScope(now, this.origin);
    const acceptedWrite = settled.network.some(
      (event) =>
        isWriteMethod(event.method, { withDelete: true }) &&
        !event.graphqlRead &&
        !event.rpcRead &&
        event.status !== undefined &&
        event.status >= 200 &&
        event.status < 400 &&
        isAppTraffic(event.url, event.resourceType, this.origin),
    );
    const enterPress = action.kind === "press" && (action.value ?? "").split("+").at(-1) === "Enter";
    if (navigated || action.kind === "submit" || enterPress || (action.kind === "click" && acceptedWrite)) {
      this.pendingInputForClick = false;
    } else if (
      action.kind === "fill" ||
      action.kind === "upload" ||
      (action.kind === "dialog" && action.value === "accept" && action.text !== undefined)
    ) {
      this.pendingInputForClick = true;
    }
    if (navigated) this.currentTypedProbe = undefined;
    if (landed) {
      this.visited.add(canonicalUrl(now));
      if (extra.navigation?.status === undefined || extra.navigation.status < 400) await this.rememberVisiblePageLinks();
    }
    // The page of a record, as after a form that creates one: in a replay it has another number.
    if (landed && namesRecord(now)) action.lands = canonicalUrl(now);
    const effectiveContext: DetectContext = landed ? { kind: "load", sourceUrl: pageUrl, linkText: extra.linkText } : context;
    const actionCapture =
      !navigated && this.currentTypedProbe
        ? withoutTypedProbeMissing(capture, undefined, [this.currentTypedProbe], false, this.origin, this.recorder.config.ignore, this.sinceNavigate).capture
        : capture;
    const validationContext =
      context.kind === "submit" || context.kind === "input" || (context.kind === "click" && context.hadInput === true);
    const landingDoc = landed ? landingDocument(actionCapture, canonicalUrl(now)) : undefined;
    const submitValidationNav = validationContext && landingDoc !== undefined && refusesValidationInput(landingDoc);
    const candidates = detect({
      capture: actionCapture,
      pageUrl: landed ? canonicalUrl(now) : pageUrl,
      origin: this.origin,
      steps: [...this.steps],
      context: effectiveContext,
      navigation: landed && extra.navigation && !submitValidationNav ? extra.navigation : undefined,
      isLanding: false,
      ignore: this.recorder.config.ignore,
    });
    const recorded: string[] = [];
    for (const candidate of candidates) recorded.push(...(await this.recorder.record(candidate, effectiveContext, await replayOptions(this.ctx, this.account))));
    if (landed) {
      const landedUrl = canonicalUrl(now);
      const outcome = documentOutcome(capture, landedUrl, extra.navigation);
      if (
        !outcome.failed &&
        !this.loadWrites?.length &&
        !blocked.blocked_writes &&
        !this.recorder.coverage.untestedPage(landedUrl)
      ) {
        await this.recordVisitedPage(landedUrl, { status: outcome.status, loadMs: extra.navigation?.loadMs, source: pageUrl, findingIds: recorded });
      } else {
        this.currentPage = undefined;
      }
    } else if (navigated) {
      this.currentPage = undefined;
    } else if (!blocked.blocked_writes) {
      if (this.currentPage) this.currentPage.interactions += 1;
      for (const id of recorded) this.attachFindingToPage(pageUrl, id);
    }
    if (navigated) {
      const links = this.refsPageUrl === pageUrl ? this.visibleLinksFromRefs(action) : [];
      this.sourcePage = links.length ? { action, url: pageUrl, links } : undefined;
      this.refs.clear();
      this.refsPageUrl = "";
      this.loadText = landed ? await this.readableText(REVIEW_TEXT_CHARS) : "";
    }
    const leads = landed ? await this.surveyOnce() : undefined;
    // What the action did to the page, so the agent need not call get_page_state after every action:
    // the start of the new page after a navigation, or the lines of text that appeared.
    let page: Record<string, unknown> = {};
    if (landed) {
      page = { title: await this.ctx.page.title().catch(() => ""), text: redactString(await this.readableText(PAGE_EXCERPT_CHARS)) };
    } else if (extra.before && !this.ctx.pendingDialog) {
      const appeared = [...(await this.visibleLines())].filter((line) => !extra.before?.has(line));
      if (appeared.length > 0) page = { appeared: redactString(appeared.join(" | ").slice(0, APPEARED_CHARS)) };
    }
    const echoes = await this.echoes();
    return {
      url: redactString(now),
      navigated,
      ...page,
      ...(echoes.length ? { shown_again: echoes } : {}),
      ...(leads ? { reviewer_leads: leads } : {}),
      ...(dismissed.length ? { dialogs_dismissed: dismissed } : {}),
      ...blocked,
      ...this.newFailures(actionCapture),
      findings_recorded: recorded,
      ...this.remainingActions(),
    };
  }

  /**
   * Without --allow-writes: the writes the browser sent during an action or a page load, which the
   * run blocked. The action tested nothing: no finding comes from it, and the agent is told not to
   * read what the page did next as the application's doing.
   */
  private blockedWrites(pageUrl: string, what: string, capture: Capture, untested: { actions?: number; page?: boolean } = {}): { blocked_writes?: string[]; note?: string } {
    if (!this.recorder.coverage.blocked(pageUrl, what, capture.blockedWrites, untested)) return {};
    return {
      blocked_writes: capture.blockedWrites,
      note: "The run may not write (no --allow-writes), so these requests, sent by this action or by the load of the page it acted on, were blocked before they left the browser. This action tested nothing: what the page shows or logs after a blocked write is caused by the block, not by the application, and no replay that sends a write can confirm a bug.",
    };
  }

  /**
   * After an action that sent something the application accepted: the addresses typed since the
   * page loaded are now registered. The steps that typed them are marked, so a replay types an
   * address of its own, and with a password in the form the context is signed in to that account.
   */
  private async noteSignup(capture: Capture): Promise<void> {
    if (!submitAccepted(capture, this.origin)) return;
    const snapshot = await this.ctx.storageSnapshot();
    const cookies = snapshot.state?.cookies ?? [];
    const originStorage = snapshot.state?.origins.find((entry) => entry.origin === this.origin)?.localStorage ?? [];
    const signedIn = this.beforePassword !== undefined && snapshot.key !== this.beforePassword;
    const cleared = (this.hadCookies && cookies.length === 0) || (this.hadLocalStorage && originStorage.length === 0);
    if (signedIn || cleared) this.knownLinks.clear();
    if (signedIn) this.beforePassword = snapshot.key;
    this.hadCookies = cookies.length > 0;
    this.hadLocalStorage = originStorage.length > 0;
    const sinceLoad = reproductionSequences(this.steps)[0] ?? this.steps;
    const signedUp = this.recorder.signups.submitted(sinceLoad, { accepted: true, signedIn });
    if (signedUp) this.account.setup = signedUp;
  }

  private async click(ref: string): Promise<ToolResult> {
    const element = await this.currentRef(ref, ["button", "link", "submit"]);
    const budget = checkBudget(this.actionsUsed, this.maxActions);
    if (!budget.allowed) return { ok: false, data: { error: budget.reason } };
    if (element.kind === "link" && element.href) {
      if (!inScope(element.href, this.origin)) return { ok: false, data: { error: `Link "${element.name}" leaves the target origin and is not followed.` } };
      if (!isSafeToFollow(element.href, element.name, this.recorder.config.allowWrites)) {
        return { ok: false, data: { error: `Link "${element.name}" looks destructive. BreakMyApp never follows it.` } };
      }
      return this.clickLink(element);
    }
    const { allowWrites, allowDeletes } = this.recorder.config;
    // A delete is allowed only on a record this run created, and is clicked by a locator scoped to that record.
    const owned =
      allowDeletes && element.kind === "button" && isDeleteControl(element.name)
        ? await ownedDeleteLocator(this.ctx.page, element.locator, this.recorder.session.ledger?.createdRecords() ?? [])
        : undefined;
    if (element.unsafeFormReason && !owned) return { ok: false, data: { error: element.unsafeFormReason } };
    const decision = checkClick(element.name, { allowWrites, allowDeletes, ownedRecord: owned !== undefined, submitsStateChangingForm: element.submitsStateChangingForm === true });
    if (!decision.allowed) return { ok: false, data: { error: decision.reason } };
    const locator = owned ?? element.locator;
    const action: BrowserAction =
      element.kind === "submit"
        ? { kind: "submit", locator, description: `click "${element.name}"` }
        : { kind: "click", locator, description: `click "${element.name}"`, ...(owned ? { ownedRecord: true } : {}) };
    const pageUrl = canonicalUrl(this.currentUrl);
    const before = await this.visibleLines();
    this.ctx.resetCapture();
    this.ctx.acceptDialogs = owned !== undefined;
    const { result: navigation, dialog } = await this.ctx.withDialogs(() => performAction(this.ctx, action)).finally(() => {
      this.ctx.acceptDialogs = false;
    });
    const context: DetectContext =
      element.kind === "submit"
        ? { kind: "submit", formLabel: `"${element.name}" form`, variant: "the agent's input", variantName: "agent", formIndex: 0 }
        : { kind: "click", elementName: element.name, hadInput: this.pendingInputForClick || element.submitsFormWithFields === true };
    const data = await this.afterAction(action, context, pageUrl, { navigation, before });
    return { ok: true, data: dialog ? { ...data, ...this.dialogNote(dialog) } : data };
  }

  /**
   * Clicks a link as a user would, so the page the link really opens is what gets tested, and a
   * link to the wrong or a missing page reproduces as "click the link". Falls back to going to
   * the link's address when the link cannot be clicked by its text or opens a new tab.
   */
  private async clickLink(element: ElementRef): Promise<ToolResult> {
    const href = element.href ?? "";
    if (element.visible === false) {
      return {
        ok: false,
        data: {
          error: `Link "${element.name}" is not visible, probably inside a closed menu. Open the menu and call list_interactive_elements again, or go to ${routePath(href)} with navigate_internal.`,
        },
      };
    }
    const action: BrowserAction = { kind: "click", locator: element.locator, description: `click "${element.name}"` };
    const pageUrl = canonicalUrl(this.currentUrl);
    const before = await this.visibleLines();
    this.ctx.resetCapture();
    this.ctx.takePopups();
    let navigation: NavigationResult | void;
    let dialog: DialogInfo | undefined;
    try {
      ({ result: navigation, dialog } = await this.ctx.withDialogs(() => performAction(this.ctx, action)));
    } catch {
      return this.navigateTo(href, true);
    }
    if (!dialog && this.ctx.takePopups() > 0 && canonicalUrl(this.ctx.page.url()) === pageUrl) return this.navigateTo(href, true);
    const data = await this.afterAction(action, { kind: "click", elementName: element.name }, pageUrl, { navigation, linkText: element.name, before });
    return { ok: true, data: dialog ? { ...data, ...this.dialogNote(dialog) } : data };
  }

  private async fill(ref: string, given: string | undefined, variant?: EdgeVariant): Promise<ToolResult> {
    const element = await this.currentRef(ref, ["field", "target"]);
    if (element.kind === "target" && !element.editable) return { ok: false, data: { error: `"${element.name}" takes no typed text. Give a field, or a target marked editable.` } };
    const budget = checkBudget(this.actionsUsed, this.maxActions);
    if (!budget.allowed) return { ok: false, data: { error: budget.reason } };
    const tag = this.recorder.config.runTag;
    const kind = element.fieldKind ?? fieldKind({ label: element.name, type: element.type });
    const knownEmails = new Set([...this.recorder.signups.addresses(), ...this.usedEmails]);
    const knownValues = new Set([...this.recorder.signups.values(), ...this.usedValues]);
    const lastEmail = this.lastEmail ?? this.recorder.signups.addresses().at(-1);
    // Without a value, type the same tagged synthetic value the crawler would, with a fresh email when one was already used.
    const fallback = kind === "email" ? freshEmail("qa.tester", tag, knownEmails) : syntheticValue({ name: element.name, label: element.name, type: element.type ?? "text", required: true }, tag);
    // A variant makes a concrete value, so the step replays and exports like any other fill.
    // Today is the browser's day, which is the day the application's user is in.
    const today = variant === "today" ? await browserToday(this.ctx.page).catch(() => undefined) : undefined;
    const value = variant
      ? edgeValue(variant, kind, { tag, lastEmail, lastValue: this.lastValues.get(element.name), fallback, usedEmails: knownEmails, usedValues: knownValues, today })
      : (given ?? fallback);
    if (!value) return { ok: false, data: { error: `Give a value for "${element.name}"; there is no synthetic default for a ${element.type ?? "field"}.` } };
    const decision = checkFill(value);
    if (!decision.allowed) return { ok: false, data: { error: decision.reason } };
    if (element.file) return { ok: false, data: { error: `"${element.name}" takes a file. Use upload_file.` } };
    const shown = value.length > 80 ? `${value.slice(0, 60)}… (${value.length} characters)` : value;
    const action: BrowserAction = { kind: "fill", locator: element.locator, value, description: `fill ${element.name} "${shown}"${variant ? ` (${variant.replace("_", " ")} edge case)` : ""}` };
    // A replay on another day types the date of its own day.
    if (today) action.today = true;
    const pageUrl = canonicalUrl(this.currentUrl);
    const before = await this.visibleLines();
    this.ctx.resetCapture();
    let dialog: DialogInfo | undefined;
    try {
      ({ dialog } = await this.ctx.withDialogs(() => performAction(this.ctx, action)));
    } catch (error) {
      // A date or number input refuses some edge values outright, which is the browser's doing, not a bug.
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      return { ok: false, data: { error: `The field refused "${shown}": ${message}` } };
    }
    // "duplicate" reuses a plain value, not an edge case the application probably rejected.
    // An address typed again by hand is often one the application already registered in this run.
    const retyped = kind === "email" && variant !== "duplicate" && (this.usedEmails.has(value) || this.recorder.signups.has(value));
    if (kind === "email") this.usedEmails.add(value);
    if (tag && value.includes(tag) && variant !== "duplicate") this.usedValues.add(value);
    if (element.type === "password") this.beforePassword ??= await this.ctx.storedState();
    if (!variant || variant === "duplicate") {
      if (kind === "email" && value.includes("@")) this.lastEmail = value;
      if (value.trim()) this.lastValues.set(element.name, value);
    } else {
      this.watched = watchValue(this.watched, { value, variant, field: element.name }, tag);
    }
    const data = {
      ...(variant ? { typed: shown } : {}),
      ...(today ? { note: TODAY_NOTE } : {}),
      ...(retyped ? { note: "This run already typed this address, so a signup with it may meet an account the run created. That is not a bug. For a fresh address pass a variant." } : {}),
      ...(await this.afterAction(action, { kind: "input", action: `Filling "${element.name}"` }, pageUrl, { before })),
    };
    return { ok: true, data: dialog ? { ...data, ...this.dialogNote(dialog) } : data };
  }

  private async select(ref: string, option: string): Promise<ToolResult> {
    const element = await this.currentRef(ref, ["select"]);
    const budget = checkBudget(this.actionsUsed, this.maxActions);
    if (!budget.allowed) return { ok: false, data: { error: budget.reason } };
    if (element.options && !element.options.includes(option)) {
      return { ok: false, data: { error: `"${option}" is not an option. Options: ${element.options.join(", ")}` } };
    }
    const action: BrowserAction = { kind: "select", locator: element.locator, value: option, description: `select ${element.name} "${option}"` };
    const pageUrl = canonicalUrl(this.currentUrl);
    const before = await this.visibleLines();
    this.ctx.resetCapture();
    const { dialog } = await this.ctx.withDialogs(() => performAction(this.ctx, action));
    const data = await this.afterAction(action, { kind: "select", label: element.name, option }, pageUrl, { before });
    return { ok: true, data: dialog ? { ...data, ...this.dialogNote(dialog) } : data };
  }

  /** The lines of text a user can see, to tell what an input made appear. */
  private async visibleLines(): Promise<Set<string>> {
    const text = await readVisibleText(this.ctx.page, false).catch(() => "");
    return new Set(text.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean));
  }

  /**
   * Perform a hover, key, scroll, drag, or upload, and report what changed: the detected failures,
   * the text that appeared, and a dialog it opened. afterAction adds the writes that were blocked.
   */
  private async input(action: BrowserAction, label: string): Promise<ToolResult> {
    const budget = checkBudget(this.actionsUsed, this.maxActions);
    if (!budget.allowed) return { ok: false, data: { error: budget.reason } };
    const pageUrl = canonicalUrl(this.currentUrl);
    const before = await this.visibleLines();
    this.ctx.resetCapture();
    const { result: navigation, dialog } = await this.ctx.withDialogs(() => performAction(this.ctx, action));
    const data = await this.afterAction(action, { kind: "input", action: label }, pageUrl, { navigation, before });
    if (dialog) Object.assign(data, this.dialogNote(dialog));
    return { ok: true, data };
  }

  private async hover(ref: string): Promise<ToolResult> {
    const element = await this.currentRef(ref, ["button", "link", "field", "submit", "select", "target"]);
    return this.input({ kind: "hover", locator: element.locator, description: `hover "${element.name}"` }, `Hovering "${element.name}"`);
  }

  private async press(key: string, ref: string | undefined): Promise<ToolResult> {
    const element = ref ? await this.currentRef(ref, ["button", "link", "field", "submit", "select", "target"]) : undefined;
    const decision = checkKey(key, { editable: element?.editable === true });
    if (!decision.allowed) return { ok: false, data: { error: decision.reason } };
    const base = key.split("+").at(-1) ?? key;
    if (element?.unsafeFormReason && (base === "Enter" || (base === "Space" && (element.kind === "submit" || element.kind === "button")))) {
      return { ok: false, data: { error: element.unsafeFormReason } };
    }
    const where = element ? ` in "${element.name}"` : "";
    return this.input({ kind: "press", value: key, ...(element ? { locator: element.locator } : {}), description: `press ${key}${where}` }, `Pressing ${key}${where}`);
  }

  private async scroll(direction: ScrollDirection, ref: string | undefined): Promise<ToolResult> {
    const element = ref ? await this.currentRef(ref, ["button", "link", "field", "submit", "select", "target"]) : undefined;
    const where = element ? ` in "${element.name}"` : "";
    return this.input({ kind: "scroll", value: direction, ...(element ? { locator: element.locator } : {}), description: `scroll ${direction}${where}` }, `Scrolling ${direction}${where}`);
  }

  private async drag(ref: string, to: string): Promise<ToolResult> {
    const source = await this.currentRef(ref, ["button", "link", "field", "select", "target"]);
    const target = await this.currentRef(to, ["button", "link", "field", "submit", "select", "target"]);
    if (ref === to) return { ok: false, data: { error: "Drop it on a different element." } };
    const decision = checkDrop(target);
    if (!decision.allowed) return { ok: false, data: { error: decision.reason } };
    return this.input(
      { kind: "drag", locator: source.locator, target: target.locator, description: `drag "${source.name}" onto "${target.name}"` },
      `Dragging "${source.name}" onto "${target.name}"`,
    );
  }

  private async upload(ref: string, kind: UploadKind): Promise<ToolResult> {
    const element = await this.currentRef(ref, ["field", "target"]);
    if (!element.file) return { ok: false, data: { error: `"${element.name}" is not a file input. Give a field or target marked takes_file.` } };
    const file = FILE_LABELS[kind];
    return this.input({ kind: "upload", value: kind, locator: element.locator, description: `upload ${file} to "${element.name}"` }, `Uploading ${file} to "${element.name}"`);
  }

  private async respondDialog(accept: boolean, text: string | undefined): Promise<ToolResult> {
    const dialog = this.ctx.pendingDialog;
    if (!dialog) return { ok: false, data: { error: "No dialog is open. When an action opens one, its result says dialog_open." } };
    const budget = checkBudget(this.actionsUsed, this.maxActions);
    if (!budget.allowed) {
      await this.dismissOpenDialog();
      return { ok: false, data: { error: `${budget.reason} The open dialog was dismissed.` } };
    }
    const decision = checkDialog(accept, dialog, this.recorder.config.allowWrites);
    if (!decision.allowed) return { ok: false, data: { error: decision.reason, ...this.dialogNote(dialog) } };
    if (accept && text !== undefined) {
      const fill = checkFill(text);
      if (!fill.allowed) return { ok: false, data: { error: fill.reason } };
    }
    const answer = accept ? "accept" : "dismiss";
    const action: BrowserAction = {
      kind: "dialog",
      value: answer,
      ...(accept && text !== undefined ? { text } : {}),
      description: `${answer} the dialog "${dialog.message}"`,
    };
    const pageUrl = canonicalUrl(this.currentUrl);
    // What the action that opened the dialog does next belongs to this answer, so it is not reset.
    await this.ctx.answerDialog(accept, accept ? text : undefined);
    await this.ctx.settle();
    const label = `${accept ? "Accepting" : "Dismissing"} the dialog "${dialog.message.slice(0, 60)}"`;
    return { ok: true, data: await this.afterAction(action, { kind: "input", action: label }, pageUrl) };
  }

  private async navigateTo(target: string, viaLink = false): Promise<ToolResult> {
    const decision = checkNavigation(target, this.origin);
    if (!decision.allowed) return { ok: false, data: { error: decision.reason } };
    if (!isSafeToFollow(target, "", this.recorder.config.allowWrites)) return { ok: false, data: { error: `${routePath(new URL(target, this.origin).toString())} looks destructive. BreakMyApp never opens it.` } };
    const url = canonicalUrl(new URL(target, this.origin).toString());
    let fromUrl: string | undefined;
    try {
      fromUrl = canonicalUrl(this.ctx.page.url());
    } catch {
      fromUrl = undefined;
    }
    // Inspect visible navigation links on the current page in one DOM snapshot: `via` lets a replay
    // in a new account locate a renamed record ID, and self-links on the current URL do not prove
    // another page links to it.
    const inspection = await inspectLink(this.ctx.page, url);
    const via = namesRecord(url) && fromUrl !== url ? inspection.via : undefined;
    const positiveLink =
      viaLink ||
      (inspection.linked === true && fromUrl !== url) ||
      this.knownLinks.has(url) ||
      (!namesRecord(url) && this.recorder.hasCrawledPage(url));
    this.ctx.resetCapture();
    // A dialog that opens while a page loads would stop the load, so it is dismissed as it opens.
    this.ctx.holdDialogs = false;
    const nav = await navigate(this.ctx, url).finally(() => {
      this.ctx.holdDialogs = true;
    });
    // When DOM inspection fails ("unknown"), never fabricate a document broken-link finding without
    // positive link evidence, while still keeping SPA API failures unsuppressed on 2xx loads.
    const linked = positiveLink || (inspection.linked === "unknown" && nav.status !== 404 && nav.status !== 410);
    this.sinceNavigate = emptyCapture();
    this.beforePassword = undefined;
    this.pendingInputForClick = false;
    const capture = await this.settleAndCapture();
    const blocked = this.blockedWrites(url, "loading the page", capture, { page: true });
    this.loadWrites = capture.blockedWrites;
    const landedNow = this.ctx.page.url();
    const landedInScope = inScope(landedNow, this.origin);
    const landedUrl = landedInScope ? canonicalUrl(landedNow) : url;
    this.visited.add(url);
    if (landedInScope) this.visited.add(landedUrl);
    if (!nav.error && landedInScope && (nav.status === undefined || nav.status < 400)) {
      await this.rememberVisiblePageLinks();
    }
    // A navigation after interactions extends the sequence so a reload can show state that did not persist.
    // A navigation after nothing but navigations starts a new sequence.
    const navigateStep: BrowserAction = { kind: "navigate", url, description: routePath(url) };
    // The link is on the page the steps before this one end on, so it is of use only with them.
    const extendsSteps = this.steps.some((step) => step.kind !== "navigate");
    const recordedStep = extendsSteps && via ? { ...navigateStep, via } : navigateStep;
    if (extendsSteps) this.steps.push(recordedStep);
    else this.steps = [recordedStep];
    if (!linked) this.typedProbeSteps.add(recordedStep);
    this.sourcePage = undefined;
    this.refs.clear();
    this.refsPageUrl = "";
    // A 404 or 410 for an unlinked path the agent typed is expected: on a server-rendered app the
    // document answers 404, and on an SPA the shell answers 200 while its data read answers 404.
    // A 404 behind a link the site shows is a broken link, so it stays a finding.
    const context: DetectContext = linked ? { kind: "load" } : { kind: "load", typedProbe: true };
    const probeStatus = !linked
      ? typedProbeStatus({ capture, pageUrl: url, origin: this.origin, navigation: nav, ignore: this.recorder.config.ignore })
      : undefined;
    // Only keep in-page typed-probe filtering active when the typed load itself actually missed.
    this.currentTypedProbe = !linked && probeStatus !== undefined ? url : undefined;
    const candidates = detect({
      capture,
      pageUrl: url,
      origin: this.origin,
      steps: [...this.steps],
      context,
      navigation: nav,
      isLanding: false,
      ignore: this.recorder.config.ignore,
    });
    const recorded: string[] = [];
    for (const candidate of candidates) recorded.push(...(await this.recorder.record(candidate, context, await replayOptions(this.ctx, this.account))));
    const outcome = landedInScope ? documentOutcome(capture, landedUrl, nav) : { status: nav.status, failed: true };
    if (
      !outcome.failed &&
      landedInScope &&
      probeStatus === undefined &&
      !this.loadWrites?.length &&
      !blocked.blocked_writes &&
      !this.recorder.coverage.untestedPage(url) &&
      !this.recorder.coverage.untestedPage(landedUrl)
    ) {
      await this.recordVisitedPage(landedUrl, { status: outcome.status, loadMs: nav.loadMs, source: fromUrl, findingIds: recorded });
    } else {
      this.currentPage = undefined;
    }
    const title = await this.ctx.page.title().catch(() => "");
    this.loadText = nav.error ? "" : await this.readableText(REVIEW_TEXT_CHARS);
    const leads = !nav.error && !probeStatus ? await this.surveyOnce() : undefined;
    const echoes = nav.error ? [] : await this.echoes();
    const visibleCapture = !linked
      ? withoutTypedProbeMissing(capture, nav, [url], true, this.origin, this.recorder.config.ignore).capture
      : capture;
    return {
      ok: !nav.error,
      data: {
        url: redactString(this.ctx.page.url()),
        status: nav.status,
        error: nav.download ? "The address is a file to download, not a page." : nav.error,
        title,
        ...(nav.error ? {} : { text: redactString(await this.readableText(PAGE_EXCERPT_CHARS)) }),
        ...(echoes.length ? { shown_again: echoes } : {}),
        ...(leads ? { reviewer_leads: leads } : {}),
        ...this.newFailures(visibleCapture),
        findings_recorded: recorded,
        ...(probeStatus ? { note: `A ${probeStatus} for a path you typed is expected and is not a finding. Report a missing page only when a link on the site points to it.` } : {}),
        ...blocked,
      },
    };
  }

  private async screenshot(): Promise<ToolResult> {
    this.screenshotCount += 1;
    const file = path.join(this.recorder.dir, "screenshots", `agent-${this.screenshotCount}.png`);
    const saved = await this.ctx.screenshot(file);
    if (!saved) return { ok: false, data: { error: "Could not capture a screenshot of this page." } };
    return { ok: true, data: { path: saved }, image: { base64: readFileSync(saved).toString("base64"), mediaType: "image/png" } };
  }

  private async inspect(ref: string): Promise<ToolResult> {
    const element = await this.currentRef(ref, ["button", "link", "field", "submit", "select", "target"]);
    const locator = resolveLocator(this.ctx.page, element.locator);
    const info = await locator.evaluate((el) => {
      const rect = (el as HTMLElement).getBoundingClientRect();
      const attributes: Record<string, string> = {};
      for (const name of ["id", "class", "type", "name", "href", "disabled", "aria-label", "aria-disabled", "role", "placeholder", "value"]) {
        const value = el.getAttribute(name);
        if (value !== null) attributes[name] = value.slice(0, 200);
      }
      return {
        tag: el.tagName.toLowerCase(),
        attributes,
        text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
        box: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
        visible: rect.width > 0 && rect.height > 0,
        in_viewport: rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth,
      };
    });
    if (info.attributes.value && /pass|secret|token/i.test(`${info.attributes.type} ${info.attributes.name}`)) info.attributes.value = "[redacted]";
    return { ok: true, data: info };
  }

  private async propose(input: ProposeInput): Promise<ToolResult> {
    if (this.steps.length === 0) return { ok: false, data: { error: "Navigate and interact first. A hypothesis needs a reproduction sequence." } };
    if (input.basis === "brief" && !this.recorder.config.productBrief) {
      return {
        ok: false,
        data: {
          error: 'basis "brief" requires --brief, and no product brief was provided for this run. Base why_expected on page_text, convention, or other_page.',
        },
      };
    }
    const shortSteps = reproductionSequences(this.steps)[0] ?? this.steps;
    const retryShort = this.similarSuspected(input.title)?.reproduction.note.startsWith(CANNOT_REPLAY) === true;
    const steps =
      input.steps_from === "all" || (!retryShort && needsEarlierSteps(this.steps, shortSteps, input, this.recorder.config.runTag))
        ? this.steps
        : shortSteps;
    const invalid = assertionError(steps, input.visible_text, input.url_contains);
    if (invalid) return { ok: false, data: { error: invalid } };
    let stated: Assertion[];
    try {
      stated = await this.statedChecks(input);
    } catch (error) {
      return { ok: false, data: { error: error instanceof Error ? error.message : String(error) } };
    }
    const elementInvalid = stated.map((check) => elementCheckError(steps, check)).find(Boolean);
    if (elementInvalid) return { ok: false, data: { error: elementInvalid } };
    const typedProbes = [...new Set(steps.filter((step) => this.typedProbeSteps.has(step) && step.url).map((step) => step.url!))];
    const lastStep = steps.at(-1);
    const endsOnTypedProbe = lastStep !== undefined && this.typedProbeSteps.has(lastStep);
    if (typedProbes.length > 0) {
      const cleaned = withoutTypedProbeMissing(this.sinceNavigate, undefined, typedProbes, endsOnTypedProbe, this.origin, this.recorder.config.ignore).capture;
      for (const check of stated) {
        if (check.kind !== "http_status") continue;
        const code = Number(check.value);
        if (Number.isFinite(code) && code < 400) continue;
        const matching = this.sinceNavigate.network.filter((event) => namesRequest(check, event) && ((event.status ?? 0) >= 400 || event.failure !== undefined));
        const remaining = cleaned.network.filter((event) => namesRequest(check, event) && ((event.status ?? 0) >= 400 || event.failure !== undefined));
        const syntheticMissing =
          matching.length === 0 &&
          (code === 404 || code === 410) &&
          check.url !== undefined &&
          typedProbes.some((probeUrl) => {
            const probeEvent: NetworkEvent = { method: check.method ?? "GET", url: check.url!, status: code, resourceType: "fetch" };
            if (isTypedProbeMissing(probeEvent, probeUrl, this.sinceNavigate, this.origin, this.recorder.config.ignore)) return true;
            try {
              return canonicalUrl(check.url!) === canonicalUrl(probeUrl);
            } catch {
              return false;
            }
          });
        if ((matching.length > 0 && remaining.length === 0) || syntheticMissing) {
          return {
            ok: false,
            data: { error: "A 404 or 410 for a path you typed is expected and is not a finding. Report a missing page only when a link on the site points to it." },
          };
        }
      }
    }
    let proposal = input;
    let review: { reason: string; changed: string[] } | undefined;
    if (this.options.review) {
      const request = { ...(await this.reviewRequest(input, steps)), ...this.retryContext(input.title, steps) };
      const verdict = await this.options.review(request);
      if (verdict?.verdict === "reject") {
        this.reviews.rejected += 1;
        const route = routePattern(this.currentUrl);
        this.rejections.set(route, [...(this.rejections.get(route) ?? []), `${input.title}: ${verdict.reason}`].slice(-5));
        return { ok: false, data: { error: `The reviewer rejected this hypothesis: ${verdict.reason} Gather stronger evidence, or move on.` } };
      }
      if (verdict) {
        this.reviews.accepted += 1;
        proposal = sharpen(input, verdict, steps, { ...request, url: this.ctx.page.url() });
        if (verdict.proof === "error") stated = stated.filter(namesFailure);
        review = { reason: verdict.reason, changed: changedFields(input, proposal) };
      }
    }
    const similar = this.similarSuspected(proposal.title);
    this.hypothesisCount += 1;
    const id = `H-${this.hypothesisCount}`;
    this.hypotheses.set(id, {
      id,
      title: proposal.title,
      severity: SEVERITY_OF[proposal.impact],
      rationale: { basis: proposal.basis, text: proposal.why_expected },
      category: proposal.category,
      expected: proposal.expected,
      actual: proposal.actual,
      description: proposal.description,
      visibleText: proposal.visible_text,
      urlContains: proposal.url_contains,
      assertion: allOf([
        ...(proposal.url_contains ? [{ kind: "url_contains", value: proposal.url_contains } as Assertion] : []),
        ...(proposal.visible_text ? [{ kind: "visible_text", value: proposal.visible_text } as Assertion] : []),
        ...stated,
      ]),
      url: canonicalUrl(this.currentUrl),
      steps: steps.map((step) => ({ ...step })),
      typedProbes,
      endsOnTypedProbe,
      seen: detect({
        capture: this.sinceNavigate,
        pageUrl: canonicalUrl(this.currentUrl),
        origin: this.origin,
        steps,
        context: typedProbes.length > 0 ? { kind: "load", typedProbe: endsOnTypedProbe, typedProbes } : { kind: "load" },
        isLanding: false,
        ignore: this.recorder.config.ignore,
      }),
      storageState: await this.ctx.context.storageState(),
    });
    return {
      ok: true,
      data: {
        hypothesis_id: id,
        steps: steps.map((step) => step.description),
        ...(review ? { review: review.reason, ...(review.changed.length ? { reviewer_changed: Object.fromEntries(review.changed.map((key) => [key, proposal[key as keyof ProposeInput]])) } : {}) } : {}),
        next: `Call request_reproduction with ${id} to verify it.`,
        ...(similar ? { note: `${similar.id} ("${similar.title}") on this page was already proposed and did not reproduce. Reproduce it with different evidence, or move on.` } : {}),
      },
    };
  }

  /** The checks beyond visible_text and url_contains that a proposal states, in the order the replay runs them. Throws when one cannot be used. */
  private async statedChecks(input: ProposeInput): Promise<Assertion[]> {
    const checks: Assertion[] = [];
    const wantsElement = input.element_state !== undefined || input.element_count !== undefined || input.field_value !== undefined;
    let element: ElementTarget | undefined;
    if (wantsElement) {
      if (input.element?.ref) {
        const found = await this.currentRef(input.element.ref, ["button", "link", "field", "submit", "select", "target"]);
        const holdsValue = found.kind === "field" || found.kind === "select" || (found.kind === "target" && found.editable === true);
        if (input.field_value !== undefined && !holdsValue) throw new Error(`field_value needs a field or a select as element.ref; "${found.name}" is a ${found.kind}.`);
        element = { ...found.locator };
      } else if (input.element?.text) {
        if (input.field_value !== undefined) throw new Error("field_value needs element.ref: the field from list_interactive_elements.");
        element = { text: input.element.text };
      } else {
        throw new Error("element_state, element_count, and field_value need element: a ref, or the exact text the element shows.");
      }
    }
    if (input.element_state !== undefined && input.element_count !== undefined) {
      throw new Error(
        'Pass either element_state or element_count, not both. element_count checks how many new elements the last step added (such as 2 when one Enter adds a row twice); for an element that stayed or became visible, pass element_state alone.',
      );
    }
    if (input.element_state) checks.push({ kind: "element_state", value: input.element_state, element });
    if (input.element_count !== undefined) {
      if (!element?.text && !element?.css) throw new Error("element_count needs element.text: the exact text of each added element, such as the title of a list row.");
      checks.push({ kind: "element_count", value: String(input.element_count), element });
    }
    if (input.field_value !== undefined) checks.push({ kind: "field_value", value: input.field_value, element });
    if (input.console_error) checks.push({ kind: "console_error", value: input.console_error });
    if (input.request) {
      if (input.request.status === 429) {
        throw new Error("HTTP 429 is a rate limit, not an application bug. Do not propose rate-limited responses as findings.");
      }
      const url = new URL(input.request.path, this.origin);
      if (!isAppTraffic(url.toString(), "fetch", this.origin) || thirdPartyVendor(url.toString())) {
        throw new Error(`request.path ${input.request.path} is not on the target origin or its API.`);
      }
      checks.push({ kind: "http_status", method: input.request.method.toUpperCase(), url: url.toString(), value: String(input.request.status) });
    }
    return checks;
  }

  /** The text a user can see on the page, on one line: screen-reader-only labels and other hidden text stay out. */
  private async readableText(max: number): Promise<string> {
    const text = await readVisibleText(this.ctx.page, false).catch(() => "");
    return text.replace(/\s+/g, " ").trim().slice(0, max);
  }

  /**
   * Asks the reviewing model for leads the first time the agent lands on a route, so the cheap
   * exploring model gets a strong model's reading of the page once. Returns undefined when no
   * survey ran or it found nothing.
   */
  private async surveyOnce(): Promise<string[] | undefined> {
    if (!this.options.survey || this.reviews.surveyed >= MAX_SURVEYS) return undefined;
    const route = routePattern(this.currentUrl);
    if (this.surveyedRoutes.get(route) === true) return undefined;
    const discovery = await discover(this.ctx.page, this.origin);
    const inputs = describeInputs(discovery);
    if (this.surveyedRoutes.has(route) && inputs.length === 0) return undefined;
    const page = await this.ctx.page
      .evaluate(() => ({
        title: document.title,
        selects: Array.from(document.querySelectorAll("select"))
          .slice(0, 10)
          .map((select) => `${select.getAttribute("name") ?? select.id ?? "select"}: ${Array.from(select.options).map((option) => option.text.trim()).slice(0, 30).join(" | ")}`.slice(0, 600)),
      }))
      .catch(() => undefined);
    const text = await this.readableText(REVIEW_TEXT_CHARS);
    if (!page || !text) return undefined;
    this.surveyedRoutes.set(route, inputs.length > 0);
    this.reviews.surveyed += 1;
    const anchors = discovery.anchors ?? discovery.links.map((href) => ({ href, name: discovery.linkText.get(href) ?? "", visible: discovery.linkVisible.get(href) !== false }));
    const links = anchors
      .filter((anchor) => anchor.visible)
      .slice(0, 25)
      .map((anchor) => `"${(anchor.name || routePath(anchor.href)).slice(0, 60)}" -> ${routePath(anchor.href)}`);
    const leads = await this.options.survey({
      url: redactString(this.currentUrl),
      title: page.title,
      text: redactString(text),
      selects: page.selects.map(redactString),
      inputs: inputs.map(redactString),
      ...(links.length ? { links: links.map(redactString) } : {}),
      ...(this.recorder.config.productBrief ? { productBrief: this.recorder.config.productBrief } : {}),
    });
    return leads.length ? leads : undefined;
  }

  private visibleLinksFromRefs(action: BrowserAction): string[] {
    const all: Array<{ element: ElementRef; formatted: string }> = [];
    for (const element of this.refs.values()) {
      if (element.kind !== "link" || element.visible === false || !element.href) continue;
      all.push({ element, formatted: redactString(`"${element.name.slice(0, 60)}" -> ${routePath(element.href)}`) });
    }
    if (all.length <= 25) return all.map((item) => item.formatted);
    const clickedIndex = all.findIndex(
      ({ element }) =>
        action.locator !== undefined &&
        element.locator.css === action.locator.css &&
        element.locator.role === action.locator.role &&
        element.locator.name === action.locator.name,
    );
    if (clickedIndex < 0) return all.slice(0, 25).map((item) => item.formatted);
    const start = Math.max(0, Math.min(clickedIndex - 12, all.length - 25));
    return all.slice(start, start + 25).map((item) => item.formatted);
  }

  /** The evidence the reviewing model gets: the hypothesis, the steps, and what the page shows now. */
  private async reviewRequest(input: ProposeInput, steps: BrowserAction[]): Promise<ReviewRequest> {
    const page = await this.ctx.page
      .evaluate(() => ({
        title: document.title,
        values: Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select"))
          .filter((el) => !["password", "hidden"].includes(el.getAttribute("type") ?? "") && el.value)
          .map((el) => `${el.getAttribute("name") ?? el.id ?? el.tagName.toLowerCase()}: ${el.value}`.slice(0, 200))
          .slice(0, 20),
      }))
      .catch(() => ({ title: "", values: [] as string[] }));
    const text = await this.readableText(REVIEW_TEXT_CHARS);
    const failures = reviewFailures(this.visibleSinceNavigate(), this.origin, this.recorder.config.ignore);
    const shortSteps = reproductionSequences(steps)[0] ?? steps;
    const hasInPageAction = shortSteps.length > 1 && shortSteps[0]?.kind === "navigate" && canonicalUrl(shortSteps[0].url ?? "") === canonicalUrl(this.currentUrl);
    const pageTextBefore = hasInPageAction && this.loadText && this.loadText !== text ? redactString(this.loadText) : undefined;
    const actionIndex = this.sourcePage ? steps.lastIndexOf(this.sourcePage.action) : -1;
    const hasLaterStep = actionIndex >= 0 && steps.slice(actionIndex + 1).some((step) => step.kind !== "dialog");
    const sourcePage =
      this.sourcePage && actionIndex >= 0 && !hasLaterStep && canonicalUrl(this.currentUrl) !== this.sourcePage.url
        ? this.sourcePage
        : undefined;
    return {
      title: input.title,
      impact: input.impact,
      expected: input.expected,
      whyExpected: input.why_expected,
      basis: input.basis,
      actual: input.actual,
      description: input.description,
      visibleText: input.visible_text,
      urlContains: input.url_contains,
      checks: (await this.statedChecksOrNone(input)).map((check) => describeAssertion(check, this.origin)),
      steps: steps.map((step) => step.description),
      ...(steps.some((step) => step.today) ? { typesToday: true } : {}),
      url: redactString(this.ctx.page.url()),
      pageTitle: page.title,
      pageText: redactString(text),
      ...(pageTextBefore ? { pageTextBefore } : {}),
      ...(sourcePage ? { sourceUrl: redactString(routePath(sourcePage.url)), sourceLinks: sourcePage.links } : {}),
      fieldValues: page.values.map(redactString),
      consoleErrors: failures.console_errors,
      networkFailures: failures.network_failures,
      rejectedBefore: this.rejections.get(routePattern(this.currentUrl)),
      ...(this.recorder.config.productBrief ? { productBrief: this.recorder.config.productBrief } : {}),
    };
  }

  private async statedChecksOrNone(input: ProposeInput): Promise<Assertion[]> {
    try {
      return await this.statedChecks(input);
    } catch {
      return [];
    }
  }

  /** A suspected finding on the current page whose title says much the same thing. */
  /**
   * For the reviewer, when the agent proposes with the steps since the last navigation what the
   * replay of the whole session could not perform: the finding it restates, and the steps left out.
   * Request_reproduction recommends exactly this after such a replay, and the short replay can use
   * the session's cookies. Without the earlier steps the reviewer sees a claim about state that
   * nothing in its evidence creates, and rejects what it accepted a moment before.
   */
  private retryContext(title: string, steps: BrowserAction[]): Pick<ReviewRequest, "retryOf"> {
    const left = this.steps.length - steps.length;
    if (left <= 0) return {};
    const earlier = this.similarSuspected(title);
    if (!earlier || !earlier.reproduction.note.startsWith(CANNOT_REPLAY) || earlier.steps.length <= steps.length) return {};
    const shorten = (text: string) => (text.length > RETRY_STEP_CHARS ? `${text.slice(0, RETRY_STEP_CHARS)}…` : text);
    return { retryOf: { title: earlier.title, earlierSteps: this.steps.slice(Math.max(0, left - RETRY_STEPS), left).map((step) => shorten(step.description)) } };
  }

  private similarSuspected(title: string): Finding | undefined {
    const words = (text: string) => new Set(normalizeMessage(text).split(/[^a-z0-9]+/).filter((word) => word.length > 3));
    const mine = words(title);
    if (mine.size === 0) return undefined;
    const route = routePattern(this.currentUrl);
    return this.recorder.findings.find((finding) => {
      if (finding.status !== "suspected" || routePattern(finding.url) !== route) return false;
      const theirs = words(finding.title);
      let shared = 0;
      for (const word of mine) if (theirs.has(word)) shared += 1;
      return shared / Math.min(mine.size, Math.max(theirs.size, 1)) >= 0.6;
    });
  }

  /**
   * The failure among these that the run already holds as a finding and that the hypothesis
   * describes, with that finding. A third-party failure, or a 4xx answer to a submit, is never it.
   */
  private knownFailure(hypothesis: Hypothesis, failures: Candidate[]): { failure: Candidate; finding: Finding } | undefined {
    const about = { text: [hypothesis.title, hypothesis.actual, hypothesis.description].join(" "), assertion: hypothesis.assertion };
    let best: { failure: Candidate; finding: Finding; score: number } | undefined;
    for (const failure of failures) {
      if (failedVendor(failure) || rejectsInput(failure)) continue;
      const finding = this.recorder.holder(failure);
      const score = finding ? describes(about, failure) : 0;
      if (finding && score > (best?.score ?? 0)) best = { failure, finding, score };
    }
    return best && { failure: best.failure, finding: best.finding };
  }

  private async requestReproduction(id: string): Promise<ToolResult> {
    const hypothesis = this.hypotheses.get(id);
    if (!hypothesis) return { ok: false, data: { error: `Unknown hypothesis ${id}.` } };
    const route = routePattern(hypothesis.url);
    const candidate: Candidate = {
      title: hypothesis.title,
      category: hypothesis.category,
      severity: hypothesis.severity,
      rationale: hypothesis.rationale,
      url: hypothesis.url,
      description: hypothesis.description || `Proposed by the AI QA agent and verified by replaying the recorded steps in a fresh browser context.`,
      expected: hypothesis.expected,
      actual: hypothesis.actual,
      steps: hypothesis.steps,
      evidence: { console: [], network: [], summary: hypothesis.actual },
      signature: `agent:${route}:${normalizeMessage(hypothesis.title)}`,
      // The check the agent stated. A suspected finding keeps it, so `verify` can try it again.
      assertion: hypothesis.assertion,
    };
    const stated = hypothesis.assertion;
    // The control check: right before the last step, the bug must not show yet. Otherwise the page
    // was like that already, and the last step did not cause it. Steps with one action skip it.
    let baseline: Baseline | undefined;
    let control: boolean | undefined;
    // True when a replay's control check showed the bug already, for the note to the agent.
    let controlShowed = false;
    let observed: { console: ConsoleEvent[]; network: NetworkEvent[]; summary: string } | undefined;
    // The first new failure a replay showed when no stated check confirmed the hypothesis. It goes to
    // `record`, to be a finding under its own title and check, never this hypothesis's proof.
    let unclaimed: Candidate | undefined;
    // A failure the run already holds, which the replay showed and the hypothesis describes.
    let known: { failure: Candidate; finding: Finding } | undefined;
    // The finding the hypothesis was attached to instead of becoming a new one, and its status before.
    let attached: { id: string; status: Finding["status"] } | undefined;
    const origin = this.origin;
    const probeStateFor = (replayedSteps: BrowserAction[]) => {
      const replayedUrls = new Set(replayedSteps.filter((step) => step.kind === "navigate" && step.url).map((step) => canonicalUrl(step.url!)));
      const typedProbes = hypothesis.typedProbes.filter((probeUrl) => replayedUrls.has(canonicalUrl(probeUrl)));
      const lastReplayed = replayedSteps.at(-1);
      const endsOnTypedProbe =
        hypothesis.endsOnTypedProbe &&
        lastReplayed?.kind === "navigate" &&
        lastReplayed.url !== undefined &&
        typedProbes.some((probeUrl) => canonicalUrl(probeUrl) === canonicalUrl(lastReplayed.url!));
      const context: DetectContext = typedProbes.length > 0 ? { kind: "load", typedProbe: endsOnTypedProbe, typedProbes } : { kind: "load" };
      return { typedProbes, endsOnTypedProbe, context };
    };
    let unclaimedProbeContext: DetectContext = probeStateFor(hypothesis.steps).context;
    const verifier = async (
      seen: Capture,
      navigation: NavigationResult | undefined,
      page: Page,
      values: ReplayValues,
      replayedSteps: BrowserAction[] = hypothesis.steps,
    ): Promise<Assertion | boolean> => {
      // A replay that signed up with an address of its own shows that address. The detectors and the
      // evidence get what it saw in the recorded values; the stated checks are held against the page in the replay's.
      const capture = values.recorded(seen);
      const probe = probeStateFor(replayedSteps);
      const deterministic = detect({
        capture,
        pageUrl: hypothesis.url,
        origin,
        steps: replayedSteps,
        // Load context, so site-wide failures that are already recorded keep their known signature.
        context: probe.context,
        navigation: values.recorded(navigation),
        isLanding: false,
        ignore: this.recorder.config.ignore,
      });
      // The checks the agent stated come first, and all must hold. Only they can prove the hypothesis.
      const cleaned = withoutTypedProbeMissing(
        seen,
        navigation,
        probe.typedProbes.map((probeUrl) => values.records.inReplay(probeUrl)),
        probe.endsOnTypedProbe,
        origin,
        this.recorder.config.ignore,
      );
      if (stated && control !== true && (await bugShows(values.fresh(stated), { capture: cleaned.capture, navigation: cleaned.navigation, page, steps: values.steps(replayedSteps), baseline }))) {
        // A stated console error or request that the run already holds is that finding seen again, as for the detectors below.
        const failuresOnly = checksOf(stated).every(namesFailure);
        known = failuresOnly ? this.knownFailure(hypothesis, deterministic) : undefined;
        if (known) {
          observed = { console: known.failure.evidence.console, network: known.failure.evidence.network, summary: known.failure.evidence.summary };
          return known.failure.assertion ?? true;
        }
        observed = statedEvidence(stated, values.recorded(cleaned.capture), values.recorded(page.url()));
        return stated;
      }
      // Failures already recorded in this run are not evidence for a new hypothesis. This includes
      // suspected failures: the agent's own steps already went to `record`, which replays a
      // suspected failure again in each new context, so it does not need this hypothesis to confirm it.
      // A 4xx answer to a submit is the application rejecting the input, usually from an earlier step,
      // so it is not proof either.
      const fresh = deterministic.find((item) => !this.recorder.holder(item) && !failedVendor(item) && !rejectsInput(item));
      // A new failure is not this hypothesis's proof: nothing ties it to what the agent described, and
      // confirming the hypothesis with it would put the agent's title on that failure's evidence. It
      // goes to `record` instead. A hypothesis with no stated check is about such a failure, so it is
      // then attached to the failure's own finding (`belongsTo` below), as for a failure the run holds.
      if (fresh && !unclaimed) {
        unclaimed = fresh;
        unclaimedProbeContext = probe.context;
      }
      // A hypothesis whose stated check already held right before the last step cannot confirm via a known failure.
      if (stated && control === true) return false;
      // A hypothesis about a failure the run already holds is that finding seen again, not a new one.
      known = this.knownFailure(hypothesis, deterministic);
      if (known) {
        observed = { console: known.failure.evidence.console, network: known.failure.evidence.network, summary: known.failure.evidence.summary };
        return known.failure.assertion ?? true;
      }
      return false;
    };
    const verify = Object.assign(
      async (capture: Capture, navigation: NavigationResult | undefined, page: Page, values: ReplayValues, replayedSteps: BrowserAction[] = hypothesis.steps) => {
        try {
          return await verifier(capture, navigation, page, values, replayedSteps);
        } finally {
          // Each replay runs its own control check.
          baseline = undefined;
          control = undefined;
        }
      },
      {
        beforeLast: async (page: Page, capture: Capture, values: ReplayValues, replayedSteps: BrowserAction[] = hypothesis.steps) => {
          if (!stated) return;
          const check = values.fresh(stated);
          baseline = await baselineOf(check, page);
          const controlSteps = replayedSteps.slice(0, Math.max(0, lastActionIndex(replayedSteps)));
          control = await bugShows(check, { capture, page, steps: values.steps(controlSteps), baseline, once: true });
          if (control) controlShowed = true;
        },
      },
    );
    // The new failure goes through `record`, as one the agent's own step showed would: its own replay, title, and check. Once.
    let recording: Promise<Finding | undefined> | undefined;
    const recordUnclaimed = () =>
      (recording ??= unclaimed
        ? (async () => {
            const otherIds = await this.recorder.record(unclaimed, unclaimedProbeContext, await replayOptions(this.ctx, this.account));
            return this.recorder.findings.find((item) => otherIds.includes(item.id));
          })()
        : Promise.resolve(undefined));
    const ids = await this.recorder.recordWith(candidate, verify, {
      storageState: hypothesis.storageState,
      fallbackOnCannotReplay: true,
      belongsTo: async () => {
        // A hypothesis proved by its own check is a finding of its own. One with no stated check is the
        // new failure its replay showed, recorded on its own. One that did not reproduce still belongs
        // to a known failure that the agent's own steps showed.
        const other = await recordUnclaimed();
        const owner = known?.finding ?? (stated ? undefined : other) ?? (observed ? undefined : this.knownFailure(hypothesis, hypothesis.seen)?.finding);
        if (!owner) return undefined;
        attached = { id: owner.id, status: owner.status };
        return { id: owner.id, evidence: known && observed };
      },
    });
    const finding = this.recorder.findings.find((item) => ids.includes(item.id));
    // A candidate the run already had is not asked `belongsTo`, so the new failure may not be recorded yet.
    const other = await recordUnclaimed();
    const also =
      other && other.id !== finding?.id
        ? ` The replay also showed a failure your checks do not describe. It is recorded on its own as ${other.id} ("${other.title}"), ${other.status}.`
        : unclaimed && !other
          ? ` The replay also showed a failure your checks do not describe (${unclaimed.evidence.summary}), but it was not recorded.`
          : "";
    if (finding && attached) {
      const confirmedNow = attached.status === "suspected" && finding.status === "confirmed";
      return {
        ok: true,
        data: {
          finding_id: finding.id,
          status: finding.status,
          note: `The run already records this failure as ${finding.id} ("${finding.title}"). The hypothesis was added to it, not recorded as a new finding.${confirmedNow ? " Its replay confirmed the finding." : ""}${also}`,
          evidence: finding.evidence.summary,
        },
      };
    }
    if (finding) {
      const attachedPage = this.attachFindingToPage(hypothesis.url, finding.id);
      if (observed) {
        const redacted = redactFinding({ ...finding, evidence: { ...finding.evidence, ...observed } }).evidence;
        finding.evidence.console = redacted.console;
        finding.evidence.network = redacted.network;
        finding.evidence.summary = redacted.summary;
      }
      if (observed || attachedPage) this.recorder.persist();
    }
    if (!finding && this.recorder.droppedForBlockedWrite(candidate.signature)) {
      return {
        ok: true,
        data: {
          status: "not_tested",
          note: `The replay sent a write that was blocked (no --allow-writes), so what the page showed after it can be the block's doing. Nothing is recorded, and the steps tested nothing.${also}`,
        },
      };
    }
    if (!finding) return { ok: true, data: { status: "duplicate", note: `A finding with the same signature already exists.${also}` } };
    return {
      ok: true,
      data: {
        finding_id: finding.id,
        status: finding.status,
        note:
          (finding.status !== "confirmed" && controlShowed
            ? `${finding.reproduction.note} Your checks already held right before the last step, so that step did not cause them: the page was like that before. Give a check that only the last step makes true, or, for a bug that shows as the page loads, propose it right after navigating there.`
            : finding.status === "confirmed"
              ? finding.reproduction.note
              : hypothesis.steps.length !== this.steps.length
                ? `${finding.reproduction.note} The replay used only the steps since the last navigation. If the bug depends on earlier state, propose it again with steps_from: "all".`
                : finding.reproduction.note.startsWith(CANNOT_REPLAY) && (reproductionSequences(this.steps)[0] ?? this.steps).length < this.steps.length
                  ? `${finding.reproduction.note} A step of the session could not be performed again, as happens with a step that goes to a record by its number from a page with no link to it: in the replay's new account the record has another number. Click the link to the record, or go to it from the page that links to it, and propose again. Or, if the bug shows on the page as it loads, whatever came before, propose it again with steps_from: "last_navigation": that replay starts on the page, with this session's cookies.`
                  : finding.reproduction.note) + also,
        evidence: finding.evidence.summary,
      },
    };
  }

  /** Record a loadable in-scope page visited during AI exploration if the recorder does not hold it yet. */
  private async recordVisitedPage(pageUrl: string, info: { status?: number; loadMs?: number; source?: string; findingIds?: string[] } = {}): Promise<void> {
    if (!inScope(pageUrl, this.origin) || this.recorder.coverage.untestedPage(pageUrl)) {
      this.currentPage = undefined;
      return;
    }
    let record = this.recorder.pageFor(pageUrl);
    if (!record) {
      const discovery = await discover(this.ctx.page, this.origin);
      record = this.recorder.addPage(
        {
          url: pageUrl,
          route: routePattern(pageUrl),
          title: discovery.title,
          ...(info.status !== undefined ? { status: info.status } : {}),
          depth: 1,
          ...(info.source && info.source !== pageUrl && inScope(info.source, this.origin) ? { source: info.source } : {}),
          viewport: this.recorder.defaultViewport,
          links: discovery.links,
          buttons: discovery.buttons,
          forms: discovery.forms,
          selects: discovery.selects,
          interactions: 0,
          findingIds: [...new Set(info.findingIds ?? [])],
          loadMs: info.loadMs ?? 0,
        },
        { crawled: false },
      );
    } else {
      if (record.status !== undefined && record.status >= 400) record.status = info.status;
      for (const id of info.findingIds ?? []) {
        if (!record.findingIds.includes(id)) record.findingIds.push(id);
      }
    }
    this.currentPage = record;
  }

  /** Attach a finding ID to the canonical PageRecord matching `pageUrl`, returning true when added. */
  private attachFindingToPage(pageUrl: string, findingId: string): boolean {
    const page = this.recorder.pageFor(pageUrl);
    if (!page || page.findingIds.includes(findingId)) return false;
    page.findingIds.push(findingId);
    return true;
  }

  private findings() {
    return {
      findings: this.recorder.findings.map((finding) => ({ id: finding.id, status: finding.status, severity: finding.severity, title: finding.title, route: finding.route })),
      pages_explored: this.recorder.pages.map((page) => ({ path: redactString(routePath(page.url)), title: redactString(page.title), status: page.status, findings: page.findingIds })),
      ...this.remainingActions(),
    };
  }
}
