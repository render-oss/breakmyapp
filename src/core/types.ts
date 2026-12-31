import type { CheckCoverage, NotTested } from "./coverage.js";
import type { ChangedRoute } from "../explorer/diff.js";
export type Viewport = "desktop" | "mobile";
export type BrowserName = "chromium" | "firefox" | "webkit";
export type ViewportChoice = Viewport | "both";

export interface TestConfig {
  targetUrl: string;
  origin: string;
  maxPages: number;
  maxActions: number;
  maxDepth: number;
  timeoutMs: number;
  viewport: ViewportChoice;
  storageStatePath?: string;
  /** True when storageStatePath came from --setup rather than --auth. */
  authFromSetup?: boolean;
  outDir: string;
  headed: boolean;
  allowWrites: boolean;
  verbose: boolean;
  json: boolean;
  footer: boolean;
  ignore: string[];
  /** No cap on pages, actions, depth, or time. The cost cap still applies. */
  unlimited?: boolean;
  /** Run axe-core accessibility checks. Off by default. */
  a11y?: boolean;
  /** The browser engine. Chromium when not given. */
  browser?: BrowserName;
  /** The writeOrigins of breakmyapp.config.json: with allowWrites, the remote origins of the application's API the run may write to (WritePolicy). */
  writeOrigins?: string[];
  /** Allow delete controls on records this run created and listed in writes.json. Needs allowWrites. */
  allowDeletes?: boolean;
  /** The run ID, when the caller needs it before the run starts, for example for the setup command. */
  runId?: string;
  /** The tag that synthetic names, emails, and titles carry, for example "bma-7f3a1c". */
  runTag?: string;
  /** The project folder a coding agent opens to fix findings. Defaults to the git root of the working directory. */
  projectDir?: string;
  /** Routes prioritized from --diff git changes. */
  changedRoutes?: ChangedRoute[];
  /** Redacted text of the --brief product specification, treated as untrusted product context. */
  productBrief?: string;
  /** Project-relative path or filename of --brief, recorded in summary.brief when evaluated. */
  briefPath?: string;
}

export type ActionKind = "navigate" | "click" | "fill" | "select" | "submit" | "hover" | "press" | "scroll" | "drag" | "upload" | "dialog";

/** The synthetic files BreakMyApp can upload. It never uploads a file from disk. */
export type UploadKind = "image" | "pdf" | "csv" | "empty" | "too_large";

export interface Locator {
  role?: string;
  name?: string;
  css?: string;
  label?: string;
}

/**
 * One step of a reproduction. `value` is the text to type or the option for fill and select, the key
 * for press (for example "Enter" or "Shift+Tab"), the direction for scroll, the file kind for upload,
 * and "accept" or "dismiss" for dialog. `target` is where a drag drops. A dialog step answers the
 * dialog that the step before it opened; `text` is what an accepted prompt gets.
 */
export interface BrowserAction {
  kind: ActionKind;
  url?: string;
  locator?: Locator;
  target?: Locator;
  value?: string;
  text?: string;
  description: string;
  /**
   * fill only: the value is one the application may take only once, such as the email of a signup
   * it accepted for the first time, or a name and an address that a replay after a fix would
   * register. A replay types a value of its own here, and the same one wherever the steps use this
   * value again.
   */
  unique?: boolean;
  /**
   * fill only: the value is the date of the day of the run, in the browser's timezone. A replay on
   * another day types the date of its own day, so a check on how the application treats "today"
   * still tests today.
   */
  today?: boolean;
  /**
   * navigate only, to the address of a record: the link on the page before this step that pointed
   * to the address, by role and name. A record the steps created has another number in a new
   * account or a reset database. A replay that finds no visible link with the recorded address goes
   * where this link points, when that is the same page with another number.
   */
  via?: Locator;
  /**
   * dialog only, with "dismiss": the state-changing requests that the page sends to its own
   * origin or its API after the dismissal are held back, in the run and in every replay, so the
   * check does not carry out what the user declined. What was held back is the finding.
   */
  guard?: boolean;
  /**
   * Any other step that left the page for the address of a record: that address. A replay that
   * ends on the same page with another number uses that number in the steps and checks that follow.
   */
  lands?: string;
  /** Runtime-only flag set when a delete step proved ownership of a record created in this run (stripped by actionSchema). */
  ownedRecord?: true;
}

/**
 * The `failure` of a state-changing request that the page sent after a confirm dialog was
 * dismissed, and that BreakMyApp held back before it reached the server. It is what a
 * dismissed dialog must not send, not a failed request of the application.
 */
export const HELD_AFTER_DISMISS = "held back after the dialog was dismissed";

export interface ConsoleEvent {
  type: string;
  text: string;
  url?: string;
  stack?: string;
}

export interface NetworkEvent {
  method: string;
  url: string;
  status?: number;
  failure?: string;
  resourceType: string;
  /** True when the request is a GraphQL POST whose operations are all queries (not a write). */
  graphqlRead?: true;
  /** True when the request is a GraphQL operation POST (HTTP 200 can still hold GraphQL errors). */
  graphql?: true;
  /** True when the request is a Connect/gRPC-Web Get, List, or BatchGet read POST or an Engine.IO HTTP polling control POST. */
  rpcRead?: true;
  /** True when the request is an Engine.IO HTTP polling control POST (expired session 400s are not treated as write failures). */
  engineIoControl?: true;
  /** For a state-changing response: whether the request URL or body carried the invalid-email probe value. */
  sentInvalidEmail?: boolean;
  /** For a document response: whether it loaded the page's main frame (false for subframes). */
  mainFrame?: boolean;
}

export interface Capture {
  pageErrors: ConsoleEvent[];
  consoleErrors: ConsoleEvent[];
  network: NetworkEvent[];
  navigations: string[];
  /**
   * Without --allow-writes: the writes the browser sent in this capture and the run blocked, as
   * "POST /path". A GraphQL query sent by POST is not one (isGraphQLRead). A capture with any tests nothing: what the page showed after a blocked write is
   * what the run did to it, not what the application does.
   */
  blockedWrites?: string[];
}

export interface FormField {
  name: string;
  type: string;
  label: string;
  required: boolean;
  locator: Locator;
}

export interface FormRecord {
  index: number;
  method: string;
  action: string;
  fields: FormField[];
  submitLocator?: Locator;
  /** The control to click before the form can be filled: the summary of the closed <details> it sits in. */
  opener?: Locator;
  stateChanging: boolean;
}

export interface SelectControl {
  label: string;
  locator: Locator;
  options: string[];
}

export interface Interactive {
  role: string;
  name: string;
  locator: Locator;
  href?: string;
  /** The control declares a popup it opens: aria-haspopup, or aria-expanded with aria-controls. */
  popup?: boolean;
  /** The control has its own hover handler. */
  hover?: boolean;
  /** The control is explicitly marked draggable="true". */
  draggable?: boolean;
  /** The element's own label for drop-target policy, excluding nested controls and draggable items. */
  dropLabel?: string;
  /** True when the control sits in site-wide landmark chrome (header, nav, aside, footer) outside main/article/dialog. */
  chrome?: boolean;
  /** Effective form metadata when a secondary or externally associated button submits a form (stripped by pageRecordSchema). */
  submitForm?: {
    action: string;
    stateChanging: boolean;
    fields: Array<{ name: string; type: string; label: string }>;
  };
}

/**
 * An element the agent can hover, drag, drop on, type into, or give a file, that is not a button, a
 * link, or a form field. Found by what the element listens for, so a span with a hover handler counts.
 */
export interface InputTarget {
  /** Its text, or its tag when it has none. */
  name: string;
  /** Its own label for drop-target policy, excluding nested controls and draggable items. */
  dropLabel?: string;
  locator: Locator;
  /** It reacts to a hover: its own handler, or one on the list it sits in. */
  hover?: boolean;
  /** Its own hover handler, not one on the list it sits in. The crawler hovers these. */
  ownHover?: boolean;
  draggable?: boolean;
  acceptsDrop?: boolean;
  editable?: boolean;
  /** The HTML input type when this target is a standalone <input> outside a <form>. */
  inputType?: string;
  /** A file input outside a form. */
  file?: boolean;
  /** True when the control sits in site-wide landmark chrome (header, nav, aside, footer) outside main/article/dialog. */
  chrome?: boolean;
}

export interface PageRecord {
  url: string;
  route: string;
  title: string;
  status?: number;
  depth: number;
  source?: string;
  viewport: Viewport;
  screenshot?: string;
  links: string[];
  buttons: Interactive[];
  forms: FormRecord[];
  selects: SelectControl[];
  interactions: number;
  findingIds: string[];
  loadMs: number;
  redirectedTo?: string;
  /** A form on the page that adds a row showing what was typed, as the crawl saw it. The delete check adds its own rows with it. */
  adder?: RowAdder;
}

/** How to add a row on a page: the fills of a submit that added one, the field whose text the row shows, and the submit. */
export interface RowAdder {
  fills: BrowserAction[];
  field: Locator;
  submit: BrowserAction;
}

export type Severity = "critical" | "high" | "medium" | "low" | "informational";
export type Confidence = "high" | "medium" | "low";
export type FindingStatus = "confirmed" | "suspected";
export type Category =
  | "javascript-error"
  | "navigation"
  | "http-failure"
  | "resource-failure"
  | "interaction"
  | "form"
  | "responsive";

/**
 * The check a verifier ran to confirm a finding. It describes what the bug does, so the bug
 * shows while the check holds and the finding is fixed when it no longer holds.
 * - visible_text: the page shows `value`.
 * - url_contains: the steps end on an address that contains `value`.
 * - no_page_error: the page throws or logs the error `value`.
 * - http_status: the request `method url` gets `value`, a status or a network error.
 * - layout: the responsive check `value` fails: "overflow", "covered:<control>", or "menu:<button>".
 * - element_state: `element` is in the state `value`: enabled, disabled, visible, hidden, checked, unchecked, or focused.
 * - element_count: the last step adds `value` elements that match `element`, such as 2 rows for one Enter.
 * - field_value: the field `element` holds `value`, such as a date other than the one typed.
 * - console_error: the page throws or logs an error that contains `value`.
 * - all: every check in `all` holds. `value` is empty.
 */
export type AssertionKind =
  | "visible_text"
  | "url_contains"
  | "no_page_error"
  | "http_status"
  | "layout"
  | "element_state"
  | "element_count"
  | "field_value"
  | "console_error"
  | "all";

export type ElementState = "enabled" | "disabled" | "visible" | "hidden" | "checked" | "unchecked" | "focused";

/** The element a check is about: a locator as steps use one, or the exact text the element shows. */
export interface ElementTarget extends Locator {
  text?: string;
}

export interface Assertion {
  kind: AssertionKind;
  value: string;
  /** http_status only. */
  method?: string;
  /** http_status only: the address of the request. */
  url?: string;
  /** element_state, element_count, and field_value: the element. */
  element?: ElementTarget;
  /** all only: the checks that must all hold. */
  all?: Assertion[];
}

export interface Evidence {
  screenshot?: string;
  /** The screenshot cropped to the element the check names, or the one the last step used, with a box drawn around it. */
  marked?: string;
  trace?: string;
  console: ConsoleEvent[];
  network: NetworkEvent[];
  element?: Locator;
  summary: string;
}

export interface Finding {
  id: string;
  title: string;
  category: Category;
  severity: Severity;
  confidence: Confidence;
  status: FindingStatus;
  url: string;
  route: string;
  browser: BrowserName;
  viewport: Viewport;
  description: string;
  expected: string;
  actual: string;
  steps: BrowserAction[];
  evidence: Evidence;
  timestamp: string;
  reproduction: {
    attempted: boolean;
    succeeded: boolean;
    note: string;
    /** Run-folder path of the cookies and local storage the bug needed, when a fresh context did not show it. */
    storageState?: string;
    /**
     * With `storageState`: where the same steps ended without it, when that is another address, such
     * as the login page. A later replay that ends there has cookies that no longer sign in.
     */
    signedOutUrl?: string;
    /** URL where the confirming replay's opening navigation landed, when it succeeded. */
    firstNavLanded?: string;
  };
  testFile?: string;
  /** The check that confirmed the finding. `breakmyapp verify` and the exported test run it again. */
  assertion?: Assertion;
  signature: string;
  /** Routes where the same failure was seen again after it was first recorded. */
  occurrences?: string[];
  /** Against the baseline run of `--baseline`: new, still open, or flaky (confirmed then, suspected now). */
  change?: FindingChange;
  /** With `change` open or flaky: the ID the same finding has in the baseline run. */
  baselineId?: string;
  /** The reason in .breakmyapp/ignore.json. An ignored finding leaves the counts, the score, and fail-on. */
  ignored?: string;
  /** What the replays saw: the observed value beside the check, and for a suspected finding why it stayed one. */
  proof?: Proof;
  /** Why the expected behavior is right, and what that rests on. */
  rationale?: Rationale;
  /** The rule of the severity rubric the severity follows. */
  impact?: Impact;
}

/**
 * The severity rubric. Each impact has one severity, so a reviewer can disagree with a rule rather
 * than with a number. The README lists the rules.
 */
export type Impact = "data_loss" | "blocked_task" | "wrong_information" | "cosmetic";

/** What the expected behavior rests on: text on the page, an explicit requirement in --brief, a convention such as HTML validation, or another page of the same app. */
export type RationaleBasis = "page_text" | "brief" | "convention" | "other_page";

export interface Rationale {
  basis: RationaleBasis;
  /** One sentence on why the expected behavior is right. */
  text: string;
}

/** What the replays of a finding saw, for a reviewer who did not run BreakMyApp. */
export interface Proof {
  /** One sentence: what was expected, and what the replay saw instead. */
  line: string;
  /** Each check of the saved check as the deciding replay saw it after the steps, such as `the button "Save" was enabled`. */
  observed: string[];
  /** The same checks right before the last step, when the steps have one: the page before the step that causes the bug. */
  before?: string[];
  /** The replays of the steps in a fresh browser context, and how many of them showed the bug. */
  replays: number;
  shown: number;
  /** A suspected finding only: why the replays did not confirm it, in one sentence. */
  suspected?: string;
}

export type FindingChange = "new" | "open" | "flaky";

/** A confirmed finding of the baseline run that this run did not see. */
export interface BaselineEntry {
  /** Its ID in the baseline run. */
  id: string;
  title: string;
  severity: Severity;
  route: string;
  viewport: Viewport;
  signature: string;
  /** What the replay of its steps against this run's target showed. */
  note: string;
}

/**
 * The comparison with the run passed to `--baseline`. Findings of this run carry their own label;
 * the confirmed findings of the baseline that this run did not see are listed here, by what a
 * replay of their saved check against this run's target showed.
 */
export interface BaselineComparison {
  runId: string;
  target: string;
  startedAt: string;
  /** Its check no longer holds: fixed. */
  fixed: BaselineEntry[];
  /** This run did not reach it, but its check still holds: still open. */
  open: BaselineEntry[];
  /** Its steps no longer run, it has no saved check, or the replay cap was reached: neither fixed nor open. */
  unchecked: BaselineEntry[];
}

export interface Candidate {
  viewport?: Viewport;
  title: string;
  category: Category;
  severity: Severity;
  url: string;
  description: string;
  expected: string;
  actual: string;
  steps: BrowserAction[];
  evidence: Evidence;
  signature: string;
  /** The check that shows the bug. A verifier that runs another check replaces it. */
  assertion?: Assertion;
  /** For an error seen during an interaction: the signature the same error has when it shows at page load. */
  loadSignature?: string;
  /** For an interaction error with an in-scope call stack: the route-independent signature shared across routes. */
  sharedSignature?: string;
  /** Why the expected behavior is right. A finding without one gets the rule of its check (see proof.ts). */
  rationale?: Rationale;
}

export interface A11yViolation {
  id: string;
  rule: string;
  impact: "critical" | "serious" | "moderate" | "minor";
  description: string;
  help: string;
  helpUrl: string;
  url: string;
  route: string;
  viewport: Viewport;
  nodes: Array<{ target: string; html: string; failure: string }>;
}

export interface RunSummary {
  schemaVersion: 1;
  version: string;
  runId: string;
  target: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  pages: number;
  interactions: number;
  viewports: Viewport[];
  limits: { maxPages: number; maxActions: number; maxDepth: number; timeoutMs: number };
  unlimited?: boolean;
  /** Whether axe-core ran in this run. */
  accessibilityChecked: boolean;
  counts: Record<Severity, number> & {
    confirmed: number;
    suspected: number;
    accessibility: number;
    /** Findings in .breakmyapp/ignore.json. They are in no other count. */
    ignored?: number;
  };
  /** With `--baseline`: how this run's findings compare with that run's. Ignored findings are in no count. */
  changes?: { baseline: string; new: number; open: number; fixed: number; flaky: number; unchecked: number };
  score: { value: number | null; reason?: string; pages: number; interactions: number };
  timeToFirstFindingMs: number | null;
  stoppedEarly?: string;
  /**
   * The crawler's checks that need something on a page to test: where each ran, and where it did
   * not and why. A check with no `ran` did not run anywhere. Absent when no crawl ran, and in files
   * from before 0.6.
   */
  checks?: CheckCoverage[];
  /**
   * The application's calls to another origin that got no answer the page could read, such as a CORS
   * block, as "GET api.example.com/stats": their status was not checked. Absent when there were none.
   */
  unreadRequests?: string[];
  /**
   * Endpoints of the application's own traffic that answered HTTP 429 during the run, as
   * "GET /api/tasks" or "GET api.example.com/tasks". Absent when there were none.
   */
  rateLimitedRequests?: string[];
  /**
   * The actions and page loads during which the browser sent a write that the run blocked, and the
   * routes they were on (NotTested). Each tested nothing. Absent when there were none.
   */
  notTested?: NotTested;
  /**
   * With --allow-deletes: the successful POSTs to a collection that named no record the ledger could
   * tell was new (describeUnattributed), as "POST /api/login". Absent when there were none.
   */
  unattributedWrites?: string[];
  agent?: string;
  agentTokens?: { input: number; cachedInput: number; cacheWrite: number; output: number; total: number };
  /** Estimated spend in US dollars, when the model's price is known. */
  agentCostUsd?: number;
  /** Confirmed findings recorded during AI exploration, the divisor of the cost per confirmed finding. */
  agentConfirmed?: number;
  /** Set when AI exploration was asked for and stopped on an error, such as refused credentials: the first line of the error. The deterministic results are kept. */
  agentError?: string;
  /** The folder of the project under test, where a coding agent opens to fix a finding. Local only: shared cards leave it out. */
  projectDir?: string;
  /** With --diff: URL route patterns inferred from git diff and prioritized during the crawl and mobile pass. */
  prioritizedRoutes?: string[];
  /** With --brief: project-relative path (or filename) of the product brief evaluated in this run. */
  brief?: string;
}
