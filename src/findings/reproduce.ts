import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import type { BrowserSession, StorageState } from "../browser/session.js";
import { navigate, performSteps, type NavigationResult } from "../browser/actions.js";
import { markElement } from "../browser/mark.js";
import { baselineOf, checksOf, elementLocator, inspect, lastActionIndex, requestShows, throttledDocument, type Baseline, type Inspection } from "./assertion.js";
import { replayValues, uniqueValues, type ReplayValues } from "./identity.js";
import { detect, normalizeMessage, type DetectContext } from "../detectors/index.js";
import { failedVendor } from "../detectors/thirdparty.js";
import { canonicalUrl, originOf, routePath } from "../core/scope.js";
import { BLOCKED_WRITE } from "../core/coverage.js";
import type { Assertion, BrowserAction, Candidate, Capture } from "../core/types.js";

/** Errors thrown after the page settles, such as a React hydration mismatch, need a moment to show. */
export const LATE_ERROR_GRACE_MS = 1_500;

export interface ReproductionResult {
  succeeded: boolean;
  note: string;
  screenshot?: string;
  trace?: string;
  /** The check that showed the bug. */
  assertion?: Assertion;
  /** The storage state file the reproduction needed. */
  storageState?: string;
  /** With `storageState`: where the same steps ended without it, when that is another address. */
  signedOutUrl?: string;
  /** The steps the replay performed, when they are more than the candidate's: the signup first. */
  steps?: BrowserAction[];
  /** Where the replay ended. */
  endedOn?: string;
  /** Where the first navigation step landed during this replay, for comparing signed-out redirects. */
  firstNavLanded?: string;
  /** The screenshot cropped to the element the check is about, with a box around it. */
  marked?: string;
  /** The replays this call ran, in order, as the proof of the finding reports them. */
  attempts: ReplayAttempt[];
  /** Index in `candidate.steps` where `performSteps` threw, when the replay could not complete. */
  failedStepIndex?: number;
  /**
   * Without --allow-writes: the writes the replay sent, which were blocked. The replay then tested
   * nothing, and neither did the action it replays: the caller drops the candidate.
   */
  blocked?: string[];
}

/** One replay of the steps, as the proof of a finding reports it. */
export interface ReplayAttempt {
  /** How the replay ran, such as "4 steps in a fresh browser context". */
  how: string;
  shown: boolean;
  /** What each check found after the steps. */
  observed?: string[];
  /** What each check found right before the last step. Only when the check after the steps is the same one. */
  before?: string[];
  /** True when every check already held right before the last step, so that step did not cause it. */
  heldBefore?: boolean;
  /** Why the steps could not run, when they could not. */
  error?: string;
}

/**
 * Replays nothing itself: it gets what a replay observed and says whether the bug showed.
 * Returns the check that showed it, `true` when it showed without a check to save, or `false`.
 *
 * A replay of steps that registered an address types an address of its own (see identity.ts), and
 * a record the steps created has another number in it (see records.ts), so the capture and the page
 * hold the replay's values. `values.recorded` puts what the replay saw in
 * the recorded values, for the detectors; `values.fresh` puts a recorded check in the replay's
 * values, to hold against the page. The check a verifier returns is in the recorded values.
 *
 * A verifier whose check changes the page, as a layout check that taps does, returns what that check
 * saw. The proof then says what decided it: the check run again could see another page.
 */
export type Verifier = ((capture: Capture, navigation: NavigationResult | undefined, page: Page, values: ReplayValues, steps: BrowserAction[]) => Promise<Assertion | Inspection | boolean>) & {
  /**
   * Runs right before the last step (see `lastActionIndex`), with what the replay has seen so far.
   * A verifier with a check of its own uses it for the control check: the bug must not show yet.
   */
  beforeLast?: (page: Page, capture: Capture, values: ReplayValues, steps: BrowserAction[]) => Promise<void>;
};

export function deterministicVerifier(candidate: Candidate, context: DetectContext, origin: string, isLanding: boolean, ignore: readonly string[] = []): Verifier {
  return async (seen, navigated, _page, values) => {
    // In the recorded values, so a failure that names the signup's address has the signature it had in the run.
    const capture = values.recorded(seen);
    const navigation = values.recorded(navigated);
    const match = detect({ capture, pageUrl: candidate.url, origin, steps: candidate.steps, context, navigation, isLanding, ignore }).find(
      (item) => item.signature === candidate.signature,
    );
    if (match && failedVendor(candidate) && candidate.assertion?.kind === "http_status") {
      const expected = candidate.assertion;
      const sameEndpoint = capture.network.some(
        (event) => requestShows(expected, event, origin) && String(event.status ?? event.failure) === expected.value,
      );
      return sameEndpoint ? expected : false;
    }
    if (match) return match.assertion ?? candidate.assertion ?? true;
    // The replay sees every step at once. When the page also failed a request as it loaded, the
    // detectors fold the exception into that request's finding, so its own signature is missing.
    // The same exception after the same steps is the bug all the same.
    const assertion = candidate.assertion;
    if (candidate.signature.startsWith("js:") && assertion?.kind === "no_page_error") {
      const thrown = normalizeMessage(assertion.value.split("\n")[0] ?? "");
      if (capture.pageErrors.some((error) => normalizeMessage(error.text.split("\n")[0] ?? "") === thrown)) return assertion;
    }
    return false;
  };
}

/**
 * The step sequences to replay, shortest first. A bug seen after a navigation usually needs only
 * the steps from that navigation on; the earlier steps are the agent's wandering. The whole
 * sequence is the fallback for bugs that depend on state built up before the navigation.
 */
export function reproductionSequences(steps: BrowserAction[]): BrowserAction[][] {
  let last = -1;
  steps.forEach((step, index) => {
    if (step.kind === "navigate") last = index;
  });
  if (last <= 0) return [steps];
  const short = steps.slice(last);
  // The link that led to a record's address is on the page before it, which the short steps do not load.
  if (short[0]?.via) {
    short[0] = { ...short[0] };
    delete short[0].via;
  }
  return [short, steps];
}

/** True when a step supplies user input that may establish application state for later steps. */
export function isInputStep(step: BrowserAction): boolean {
  return (
    step.kind === "fill" ||
    step.kind === "submit" ||
    step.kind === "upload" ||
    step.kind === "select" ||
    (step.kind === "dialog" && step.value === "accept" && step.text !== undefined)
  );
}

/**
 * Shorter suffixes to try only after a full-sequence replay fails to perform an earlier step
 * (`afterStepIndex`). Each suffix starts at a later `navigate` step, keeps at least one in-page
 * interaction step after that navigation, and satisfies `lastActionIndex(suffix) > 0` so the
 * before-last-step control check still runs. Ordered shortest-first; strips `via` on the first step.
 */
export function fallbackSuffixSequences(steps: BrowserAction[], afterStepIndex: number): BrowserAction[][] {
  const navIndices: number[] = [];
  for (let index = afterStepIndex + 1; index < steps.length; index += 1) {
    if (steps[index]?.kind === "navigate") navIndices.push(index);
  }
  const result: BrowserAction[][] = [];
  for (let cursor = navIndices.length - 1; cursor >= 0; cursor -= 1) {
    const start = navIndices[cursor]!;
    const suffix = steps.slice(start);
    if (suffix.length >= steps.length) continue;
    if (lastActionIndex(suffix) <= 0) continue;
    if (!suffix.some((step, pos) => pos > 0 && step.kind !== "navigate" && step.kind !== "dialog")) continue;
    if (suffix[0]?.via) {
      suffix[0] = { ...suffix[0] };
      delete suffix[0].via;
    }
    result.push(suffix);
  }
  return result;
}

export interface ReproduceOptions {
  /** Cookies and local storage of the context that found the bug, for a second attempt when a fresh context does not show it. */
  storageState?: StorageState;
  /**
   * The steps that signed the run up for the account it was signed in to when it saw the failure.
   * When a fresh context does not show the failure, a replay signs up for an account of its own
   * with these steps first. Only for a failure the detectors find again by its signature: an
   * exception or a failed request is the same bug in a new account, but a check on what the page
   * shows could hold there for another reason, such as an empty list.
   */
  setup?: BrowserAction[];
  /**
   * The result of `reproduce` for the same steps without `storageState`, when the caller has it:
   * those replays are not run again. The recorder tries every step sequence without the cookies
   * before it tries any with them.
   */
  tried?: ReproductionResult;
  /**
   * Replay only with `storageState`, skipping the signed-out replay. Used for fallback suffixes
   * whose omitted prefix contained input steps that created the session state.
   */
  stateOnly?: boolean;
}

/** How the note of a replay that could not perform a step starts. */
export const CANNOT_REPLAY = "Could not replay the steps";
const REPLAYED = "Reproduced in a fresh browser context.";
const SIGNED_UP = "Reproduced in a fresh browser context, after signing up for a new account with the steps the run signed up with. Without an account the steps do not reach the failure.";
const OWN_RECORD = "A record the steps created has another number there, and the replay opened it where the link or the step that led to it did.";
const OWN_ADDRESS = "The replay signed up with an email address of its own, because the application accepts each address once.";

function saveStorageState(artifactDir: string, id: string, storageState: StorageState): string {
  const stateFile = path.join(artifactDir, "state", `${id}.json`);
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(storageState));
  return stateFile;
}

/** Read-only navigation probe without cookies to detect login redirects for `verify`'s session-loss check. */
async function probeSignedOutUrl(session: BrowserSession, candidate: Candidate, signedInLanding?: string): Promise<string | undefined> {
  const first = candidate.steps[0];
  if (!first || first.kind !== "navigate" || !first.url) return undefined;
  const ctx = await session.newContext({ viewport: candidate.viewport });
  try {
    const nav = await navigate(ctx, first.url);
    if (nav.error) return undefined;
    const landed = nav.finalUrl || ctx.page.url();
    // Only treat the landing page as a signed-out address when it differs from where the signed-in navigation landed.
    return endedElsewhere(landed, signedInLanding ?? first.url);
  } catch {
    return undefined;
  } finally {
    await ctx.close();
  }
}

export async function reproduce(
  session: BrowserSession,
  candidate: Candidate,
  verify: Verifier,
  artifactDir: string,
  id: string,
  options: ReproduceOptions = {},
): Promise<ReproductionResult> {
  if (options.stateOnly && options.storageState) {
    const withState = await attempt(session, candidate, verify, artifactDir, id, { storageState: options.storageState });
    if (!withState.succeeded) return withState;
    const stateFile = saveStorageState(artifactDir, id, options.storageState);
    const signedOutLanding = await probeSignedOutUrl(session, candidate, withState.firstNavLanded);
    return {
      ...withState,
      storageState: stateFile,
      signedOutUrl: endedElsewhere(signedOutLanding, withState.endedOn),
      note: "Reproduced in a fresh browser context with the session's cookies and local storage.",
    };
  }
  const fresh = options.tried ?? (await withoutState(session, candidate, verify, artifactDir, id, options.setup));
  // The replays this call ran: a result passed in as `tried` was counted by the caller.
  const ran = options.tried ? [] : fresh.attempts;
  if (fresh.succeeded || fresh.blocked || !options.storageState) return { ...fresh, attempts: ran };
  // A bug that needs state the run built up, such as a collapsed sidebar kept in local storage, shows only with that state.
  const withState = await attempt(session, candidate, verify, artifactDir, id, { storageState: options.storageState });
  const attempts = [...ran, ...withState.attempts];
  // A replay with the stored state that sent a blocked write tested nothing either: the caller drops the candidate.
  if (!withState.succeeded) {
    const { failedStepIndex: _freshFailed, ...freshRest } = fresh;
    return {
      ...freshRest,
      attempts,
      ...(withState.blocked ? { blocked: withState.blocked } : {}),
      ...(withState.failedStepIndex !== undefined ? { failedStepIndex: withState.failedStepIndex } : {}),
    };
  }
  // Keep the state, so `breakmyapp verify` replays with it too. It stays in the run folder, like the trace.
  const stateFile = saveStorageState(artifactDir, id, options.storageState);
  return {
    ...withState,
    attempts,
    storageState: stateFile,
    // Where a visitor without the state ends up, usually the login page. A later replay that ends there has lost its session.
    signedOutUrl: endedElsewhere(fresh.endedOn, withState.endedOn),
    note: "Reproduced in a fresh browser context with the session's cookies and local storage. It did not reproduce without them, so it depends on stored state.",
  };
}

/** The replays that need nothing from the context that saw the failure: the steps alone, then the run's signup and the steps. */
async function withoutState(
  session: BrowserSession,
  candidate: Candidate,
  verify: Verifier,
  artifactDir: string,
  id: string,
  setup: BrowserAction[] | undefined,
): Promise<ReproductionResult> {
  const fresh = await attempt(session, candidate, verify, artifactDir, id);
  if (fresh.succeeded || fresh.blocked) return fresh;
  // A failure behind a login the run made for itself: sign up again, for a new account, then run the steps.
  // Steps that sign up themselves need no help.
  if (setup?.length && uniqueValues(candidate.steps).length === 0) {
    const signedUp = await attempt(session, candidate, verify, artifactDir, id, { setup });
    const attempts = [...fresh.attempts, ...signedUp.attempts];
    if (signedUp.succeeded) return { ...signedUp, attempts, steps: [...setup, ...candidate.steps] };
    const { failedStepIndex: _freshFailed, ...freshRest } = fresh;
    return {
      ...freshRest,
      attempts,
      ...(signedUp.blocked ? { blocked: signedUp.blocked } : {}),
      ...(signedUp.failedStepIndex !== undefined ? { failedStepIndex: signedUp.failedStepIndex } : {}),
    };
  }
  return fresh;
}

/** Where the replay without the state ended, when the replay with it ended on another page of the site. */
function endedElsewhere(without: string | undefined, withState: string | undefined): string | undefined {
  if (!without || !withState || !/^https?:/.test(without)) return undefined;
  return canonicalUrl(without) === canonicalUrl(withState) ? undefined : canonicalUrl(without);
}

async function attempt(
  session: BrowserSession,
  candidate: Candidate,
  verify: Verifier,
  artifactDir: string,
  id: string,
  options: ReproduceOptions = {},
): Promise<ReproductionResult> {
  const setup = options.setup ?? [];
  const recorded = [...setup, ...candidate.steps];
  // Steps that registered an address get an address of their own for this replay.
  const values = replayValues(recorded);
  const steps = values.typed(recorded);
  const how = describeReplay(candidate.steps.length, options);
  // The check to read right before the last step, for the proof: what the page held before the step that causes the bug.
  // A layout check runs the whole responsive scan, so it is read only after the steps.
  const watched = candidate.assertion && !checksOf(candidate.assertion).some((check) => check.kind === "layout") ? candidate.assertion : undefined;
  let baseline: Baseline | undefined;
  let before: Inspection | undefined;
  const ctx = await session.newContext({ trace: true, viewport: candidate.viewport, storageState: options.storageState });
  try {
    let navigation;
    let runningIndex = 0;
    let firstNavLanded: string | undefined;
    try {
      const last = lastActionIndex(candidate.steps);
      const split = last < 0 ? -1 : setup.length + last;
      navigation = await performSteps(
        ctx,
        steps,
        async (index) => {
          runningIndex = index;
          if (index === setup.length + 1 && candidate.steps[0]?.kind === "navigate") firstNavLanded = ctx.page.url();
          // What signing up shows is not what the candidate's steps show.
          if (setup.length > 0 && index === setup.length) ctx.resetCapture();
          if (index !== split) return;
          if (watched) {
            const check = values.fresh(watched);
            baseline = await baselineOf(check, ctx.page, ctx.peekCapture());
            // Without the counts: before the last step a count reads as how many elements match, not how many the step added.
            before = await inspect(check, { capture: ctx.peekCapture(), page: ctx.page, steps: values.steps(candidate.steps.slice(0, last)), once: true }).catch(() => undefined);
          }
          await verify.beforeLast?.(ctx.page, ctx.peekCapture(), values, candidate.steps);
        },
        // A record the steps created has another number here: the replay finds where it is as it goes.
        values.records,
      );
      await ctx.page.waitForTimeout(LATE_ERROR_GRACE_MS);
    } catch (error) {
      // A step that failed after a blocked write failed because of the block.
      const writes = ctx.peekCapture().blockedWrites;
      if (writes?.length) return blockedReplay(how, writes, ctx.page.url());
      const message = error instanceof Error ? error.message.split("\n")[0] ?? "" : String(error);
      const failedStepIndex = Math.max(0, runningIndex - setup.length);
      return {
        succeeded: false,
        note: `${CANNOT_REPLAY} in a fresh browser context: ${message}`,
        endedOn: ctx.page.url(),
        failedStepIndex,
        attempts: [{ how, shown: false, error: message }],
      };
    }
    const capture = ctx.flushCapture();
    if (capture.blockedWrites?.length) return blockedReplay(how, capture.blockedWrites, ctx.page.url());
    const throttledDoc = throttledDocument(capture, navigation, originOf(candidate.url));
    if (throttledDoc) {
      const error = `loading ${routePath(throttledDoc)} answered 429 (rate limited)`;
      return {
        succeeded: false,
        note: `The replay ran the steps in a fresh browser context, but ${error}, so it confirms nothing.`,
        endedOn: ctx.page.url(),
        attempts: [{ how, shown: false, error }],
      };
    }
    const answer = await verify(capture, navigation, ctx.page, values, candidate.steps);
    const inspected = typeof answer === "object" && "observed" in answer ? answer : undefined;
    const verdict = typeof answer === "object" && "observed" in answer ? answer.shows && (candidate.assertion ?? true) : answer;
    // A write blocked while the check was read: the page it read may be the block's doing.
    const late = ctx.peekCapture().blockedWrites;
    if (late?.length) return blockedReplay(how, late, ctx.page.url());
    const succeeded = verdict !== false;
    // What each check found, in the recorded values, as the finding stores its check. A failed replay says what was there instead.
    const decided = typeof verdict === "object" ? verdict : candidate.assertion;
    const same = decided !== undefined && watched !== undefined && JSON.stringify(decided) === JSON.stringify(watched);
    const after = inspected ?? (decided
      ? await inspect(values.fresh(decided), { capture, navigation, page: ctx.page, steps: values.steps(candidate.steps), baseline: same ? baseline : undefined, once: true }).catch(() => undefined)
      : undefined);
    const record: ReplayAttempt = {
      how,
      shown: succeeded,
      ...(after?.observed.length ? { observed: values.recorded(after.observed) } : {}),
      ...(same && before?.observed.length ? { before: values.recorded(before.observed), heldBefore: before.shows } : {}),
    };
    const screenshot = await ctx.screenshot(path.join(artifactDir, "screenshots", `${id}.png`));
    const marked = succeeded ? await markTarget(ctx.page, decided, values.steps(candidate.steps), path.join(artifactDir, "screenshots", `${id}-marked.png`)) : undefined;
    const trace = await ctx.stopTrace(path.join(artifactDir, "traces", `${id}.zip`));
    const openingLanding = firstNavLanded ?? (candidate.steps[0]?.kind === "navigate" ? ctx.page.url() : undefined);
    return {
      succeeded,
      note: succeeded
        ? [...(setup.length > 0 ? [SIGNED_UP, OWN_ADDRESS] : [REPLAYED, ...(values.changed ? [OWN_ADDRESS] : [])]), ...(values.records.changed ? [OWN_RECORD] : [])].join(" ")
        : "The steps ran in a fresh browser context, but the failure did not occur again. It may depend on state or timing.",
      screenshot,
      marked,
      trace,
      assertion: typeof verdict === "object" ? verdict : undefined,
      endedOn: ctx.page.url(),
      ...(openingLanding ? { firstNavLanded: openingLanding } : {}),
      attempts: [record],
    };
  } finally {
    await ctx.close();
  }
}

/** A replay that sent a write the run blocked: what the page showed after it is what the block did, so it confirms nothing. */
function blockedReplay(how: string, writes: string[], endedOn: string): ReproductionResult {
  const error = `it ${BLOCKED_WRITE}: ${writes.join(", ")}`;
  return { succeeded: false, blocked: writes, note: `The replay ran the steps in a fresh browser context, but ${error}, so it confirms nothing.`, endedOn, attempts: [{ how, shown: false, error }] };
}

/** How a replay ran, for the proof: "4 steps in a fresh browser context, after a new signup". */
function describeReplay(count: number, options: ReproduceOptions): string {
  const steps = `${count} step${count === 1 ? "" : "s"}`;
  if (options.storageState) return `${steps} with the session's cookies and local storage`;
  if (options.setup?.length) return `${steps} in a fresh browser context, after a new signup`;
  return `${steps} in a fresh browser context`;
}

/**
 * The marked screenshot of a replay that showed the bug: the element the check names, or the text
 * it looks for, or else the control the last step used.
 */
async function markTarget(page: Page, assertion: Assertion | undefined, steps: BrowserAction[], file: string): Promise<string | undefined> {
  const checks = assertion ? checksOf(assertion) : [];
  const element = checks.find((check) => check.element && !(check.kind === "element_state" && check.value === "hidden"))?.element;
  const text = checks.find((check) => check.kind === "visible_text")?.value;
  const step = [...steps].reverse().find((item) => item.locator && item.kind !== "navigate" && item.kind !== "dialog");
  const locator = element
    ? elementLocator(page, element)
    : text
      ? page.getByText(text).filter({ visible: true })
      : step?.locator
        ? elementLocator(page, step.locator)
        : undefined;
  if (!locator) return undefined;
  mkdirSync(path.dirname(file), { recursive: true });
  return markElement(page, locator, file);
}
