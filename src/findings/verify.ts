import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { BrowserSession } from "../browser/session.js";
import { navigate, performStepAt, type NavigationResult } from "../browser/actions.js";
import type { BrowserAction, Capture, Finding } from "../core/types.js";
import { baselineOf, checksOf, deniedRequest, describeAssertion, inspect, lastActionIndex, movedRequest, rateLimitedRequest, retarget, retargetAssertion, throttledDocument, unreadRequest, type Baseline } from "./assertion.js";
import { replayValues } from "./identity.js";
import { LATE_ERROR_GRACE_MS } from "./reproduce.js";
import { canonicalUrl, inScope, originOf, routePath, routePattern } from "../core/scope.js";
import { BLOCKED_WRITE } from "../core/coverage.js";
import type { WriteFlags } from "../core/config.js";
import { loginCommandHint } from "../core/auth.js";
import { discover } from "../explorer/discover.js";
import { hasSignInForm } from "../explorer/priority.js";
import { redactString } from "./redact.js";

export type VerifyStatus = "fixed" | "broken" | "steps_failed" | "no_check";

export interface VerifyResult {
  status: VerifyStatus;
  /** 0 fixed, 1 the bug still shows, 2 the steps no longer run or there is no saved check. */
  exitCode: 0 | 1 | 2;
  message: string;
  /** The page after the steps, for the agent to look at. */
  screenshot?: string;
}

export interface VerifyOptions {
  /** Replay against this origin instead of the one the run tested, such as a dev server on a new port. */
  url?: string;
  headed?: boolean;
  /**
   * A Playwright storage state to start from, such as the --auth file of the run, when the finding
   * saved no cookies of its own. A finding seen behind a login replays on the login page without it.
   */
  storageStatePath?: string;
  /** True when storageStatePath came from --setup rather than --auth. */
  authFromSetup?: boolean;
  /**
   * Block the writes a run with these flags blocks (WritePolicy). Steps that send one check nothing:
   * the result is steps_failed. Without it, every write goes through.
   */
  writes?: WriteFlags;
}

/** The finding's steps with every address on the run's origin moved to `to`. */
export function retargetSteps(steps: BrowserAction[], from: string, to: string): BrowserAction[] {
  if (from === to) return steps;
  return steps.map((step) => ({
    ...step,
    url: step.url ? retarget(step.url, from, to) : undefined,
    lands: step.lands ? retarget(step.lands, from, to) : undefined,
    // A link selector carries the absolute address as well as the relative one.
    locator: step.locator?.css ? { ...step.locator, css: step.locator.css.split(from).join(to) } : step.locator,
  }));
}

/**
 * Replays a finding's steps in a fresh browser context and runs its saved check, the same check
 * that confirmed the bug. Needs no Playwright install in the user's project: it uses BreakMyApp's own.
 */
export async function verifyFinding(finding: Finding, runDir: string, options: VerifyOptions = {}): Promise<VerifyResult> {
  const assertion = finding.assertion;
  if (!assertion) {
    return {
      status: "no_check",
      exitCode: 2,
      message: `${finding.id} has no saved check. Findings recorded before BreakMyApp 0.2.0 do not save one. Run "breakmyapp test" again.`,
    };
  }
  const from = new URL(finding.url).origin;
  const to = options.url ? new URL(options.url).origin : from;
  // Steps that registered an address get one of their own, as in the replay that confirmed the finding:
  // the application accepts each address once, here and in a database that still holds the run's account.
  const values = replayValues(finding.steps);
  const recorded = retargetSteps(finding.steps, from, to);
  const steps = values.typed(recorded);
  const saved = retargetAssertion(assertion, from, to);
  // In the replay's values when it is held: a record the steps created has another number in each
  // replay, and the replay knows it only after the step that opens the record.
  const check = () => values.fresh(saved);
  // A failed load is the bug only when the check is about that failure.
  const loadErrors = new Set(checksOf(saved).flatMap((item) => (item.kind === "http_status" ? [item.value] : [])));
  const split = lastActionIndex(steps);
  const stateFile = finding.reproduction.storageState ? path.join(runDir, finding.reproduction.storageState) : undefined;
  const usingAuthFile = !(stateFile && existsSync(stateFile)) && options.storageStatePath !== undefined;
  const httpChecks = checksOf(saved).filter((item) => item.kind === "http_status");
  const expectsAuthError = httpChecks.some((item) => item.value === "401" || item.value === "403");
  const expectsSuccessStatus = httpChecks.some((item) => {
    const code = Number(item.value);
    return Number.isFinite(code) && code < 400;
  });
  const findingTargetUrl = retarget(finding.url, from, to);
  const recordedFirstNav = finding.reproduction.firstNavLanded ? retarget(finding.reproduction.firstNavLanded, from, to) : undefined;
  const expectedOpeningRoute = recordedFirstNav ?? findingTargetUrl;
  const sameOriginRoute = (a: string, b: string): boolean => {
    try {
      return originOf(a) === originOf(b) && routePattern(a) === routePattern(b);
    } catch {
      return false;
    }
  };
  // Where the steps end for a visitor without the saved cookies. Ending there means the cookies no longer sign in.
  const signedOut = stateFile && finding.reproduction.signedOutUrl ? retarget(finding.reproduction.signedOutUrl, from, to) : undefined;
  const sessionLost = (url: string): VerifyResult | undefined => {
    if (!signedOut || !/^https?:/.test(url) || canonicalUrl(url) !== canonicalUrl(signedOut)) return undefined;
    return {
      status: "steps_failed",
      exitCode: 2,
      message: `${finding.id} cannot be checked: the cookies saved with it no longer sign in. The replay ended on ${redactString(routePath(url))}, where a visitor who is not signed in ends up. The session expired or the database was reset. Run "breakmyapp test" again to record the finding with a live session.`,
    };
  };
  let reachedFindingRoute = false;
  let openingStayedUrl: string | undefined;
  let redirectedFrom: string | undefined;
  let redirectedTo: string | undefined;
  const authDeniedResult = (reason: string): VerifyResult => {
    const source = options.authFromSetup ? "from --setup" : `in ${options.storageStatePath}`;
    const guidance = options.authFromSetup
      ? "Check that --setup writes a valid signed-in storage state to $BREAKMYAPP_STORAGE_STATE."
      : `Run "${loginCommandHint(to, options.storageStatePath)}" to refresh the session, then run verify again.`;
    return {
      status: "steps_failed",
      exitCode: 2,
      message: `${finding.id} cannot be checked: the session ${source} no longer signs in (${reason}). ${guidance}`,
    };
  };
  const checkAuthDenied = async (
    capture: Capture,
    nav: NavigationResult | undefined,
    checkedAssertion: typeof saved,
    baselineForCheck: Baseline | undefined,
    opts: { stepFailed: boolean },
  ): Promise<VerifyResult | undefined> => {
    if (!usingAuthFile || !options.storageStatePath) return undefined;
    if (!expectsAuthError) {
      const deniedDocStatus = (status: number | undefined): boolean => status === 401 || (status === 403 && !expectsSuccessStatus);
      if (deniedDocStatus(nav?.status)) {
        return authDeniedResult(`loading ${redactString(routePath(nav!.finalUrl || findingTargetUrl))} answered HTTP ${nav!.status}`);
      }
      const deniedDoc = capture.network.find(
        (event) => event.resourceType === "document" && event.mainFrame !== false && inScope(event.url, to) && deniedDocStatus(event.status),
      );
      if (deniedDoc) {
        return authDeniedResult(`loading ${redactString(routePath(deniedDoc.url))} answered HTTP ${deniedDoc.status}`);
      }
    }
    const deniedApi = deniedRequest(checkedAssertion, capture.network, to, baselineForCheck);
    if (deniedApi) return authDeniedResult(deniedApi);
    if (redirectedTo && redirectedFrom && !sameOriginRoute(redirectedTo, expectedOpeningRoute) && !sameOriginRoute(redirectedTo, findingTargetUrl)) {
      const crossOriginRedirect = originOf(redirectedTo) !== to;
      const discovery = crossOriginRedirect ? undefined : await discover(ctx.page, to).catch(() => undefined);
      const looksLikeAuthWall = opts.stepFailed || crossOriginRedirect || (discovery !== undefined && hasSignInForm(discovery.forms));
      if (!looksLikeAuthWall) return undefined;
      const probeCtx = await session.newContext({ viewport: finding.viewport, storageState: { cookies: [], origins: [] } });
      try {
        const unauthNav = await navigate(probeCtx, redirectedFrom);
        const unauthLanded = unauthNav.finalUrl || redirectedFrom;
        if (sameOriginRoute(unauthLanded, redirectedTo)) {
          const why = discovery && hasSignInForm(discovery.forms) ? " with a sign-in form" : ", where a signed-out visitor lands";
          return authDeniedResult(
            `opening ${redactString(routePath(redirectedFrom))} redirected to ${redactString(routePath(redirectedTo))}${why}`,
          );
        }
      } catch {
        // Ignore probe errors; do not misclassify when session loss cannot be confirmed.
      } finally {
        await probeCtx.close().catch(() => undefined);
      }
    } else if (openingStayedUrl && recordedFirstNav) {
      return authDeniedResult(
        `loading ${redactString(routePath(openingStayedUrl))} stayed on a sign-in form instead of reaching ${redactString(routePath(recordedFirstNav))}`,
      );
    }
    return undefined;
  };

  const session = await BrowserSession.launch({
    headed: options.headed === true,
    viewport: finding.viewport,
    browser: finding.browser,
    storageStatePath: stateFile && existsSync(stateFile) ? stateFile : options.storageStatePath,
    writes: options.writes ? { origin: to, ...options.writes } : undefined,
  });
  const ctx = await session.newContext({ viewport: finding.viewport });
  // Recorded steps were already authorized when captured (including owned deletes whose runtime proof
  // is not stored in actionSchema); guardWrites still blocks writes when allowWrites is false.
  ctx.enforceFormPolicy = false;
  // What the page did after a blocked write is what the block did to it: the check would read nothing of the application.
  const blocked = (): VerifyResult | undefined => {
    const writes = ctx.peekCapture().blockedWrites;
    if (!writes?.length) return undefined;
    return { status: "steps_failed", exitCode: 2, message: `${finding.id} cannot be checked without --allow-writes: its steps ${BLOCKED_WRITE}: ${writes.join(", ")}.` };
  };
  try {
    let navigation: NavigationResult | undefined;
    let baseline: Baseline | undefined;
    for (const [index, step] of steps.entries()) {
      // Counts and network offset compare with the page right before the last step, as when the bug was confirmed.
      if (index === split) baseline = await baselineOf(check(), ctx.page, ctx.peekCapture());
      let result: NavigationResult | void;
      try {
        result = await performStepAt(ctx, steps, index, values.records);
      } catch (error) {
        const message = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
        return (
          blocked() ??
          sessionLost(ctx.page.url()) ??
          (await checkAuthDenied(ctx.peekCapture(), navigation, check(), baseline, { stepFailed: true })) ??
          { status: "steps_failed", exitCode: 2, message: `The step "${step.description}" no longer runs: ${message}` }
        );
      }
      if (result) {
        navigation = result;
        const landed = result.finalUrl || ctx.page.url();
        if (landed) {
          if (index === 0 && step.kind === "navigate") {
            if (sameOriginRoute(landed, expectedOpeningRoute)) {
              if (sameOriginRoute(landed, findingTargetUrl) || steps.length === 1) reachedFindingRoute = true;
              redirectedFrom = undefined;
              redirectedTo = undefined;
            } else if (step.url && !sameOriginRoute(landed, step.url)) {
              redirectedFrom = step.url;
              redirectedTo = landed;
            } else if (
              usingAuthFile &&
              recordedFirstNav &&
              (landed.startsWith("http://") || landed.startsWith("https://")) &&
              !sameOriginRoute(landed, recordedFirstNav)
            ) {
              const discovery = await discover(ctx.page, to).catch(() => undefined);
              if (discovery && hasSignInForm(discovery.forms)) openingStayedUrl = landed;
            }
          } else if (sameOriginRoute(landed, findingTargetUrl)) {
            reachedFindingRoute = true;
            redirectedFrom = undefined;
            redirectedTo = undefined;
          } else if (step.kind === "navigate") {
            if (step.url && !sameOriginRoute(landed, step.url)) {
              redirectedFrom = step.url;
              redirectedTo = landed;
            }
          } else if (step.kind !== "submit" && !reachedFindingRoute) {
            redirectedFrom = findingTargetUrl;
            redirectedTo = landed;
          }
        }
      }
      const stopped = blocked();
      if (stopped) return stopped;
      // A file, or an error sent as one, answers a check on its own address. For any other check, no page means no answer.
      const answered = (result?.download || result?.status !== undefined) && httpChecks.some((item) => item.url && step.url && sameOriginRoute(item.url, step.url));
      if (result?.error && !answered && !loadErrors.has(result.error)) {
        return {
          status: "steps_failed",
          exitCode: 2,
          message: `The step "${step.description}" could not load ${step.url ?? "the page"} (${result.error}). Start the app, or pass --url with its address.`,
        };
      }
    }
    const lost = sessionLost(ctx.page.url());
    if (lost) return lost;
    await ctx.page.waitForTimeout(LATE_ERROR_GRACE_MS);
    const late = blocked();
    if (late) return late;
    const capture = ctx.flushCapture();
    const throttledDoc = throttledDocument(capture, navigation, to);
    if (throttledDoc) {
      return {
        status: "steps_failed",
        exitCode: 2,
        message: `${finding.id} cannot be checked: loading ${routePath(throttledDoc)} answered 429 (rate limited), so whether the bug is fixed is unknown.`,
      };
    }
    // A build that sends the request to another origin, such as a preview or dev build that calls its
    // own API, sends nothing to the one the check names. The check runs on the request it did send:
    // nothing sent there would otherwise read as fixed.
    const moved = movedRequest(check(), capture.network, to);
    const checked = moved ? retargetAssertion(check(), moved.from, moved.to) : check();
    const { shows, observed, unknown } = await inspect(checked, { capture, navigation, page: ctx.page, steps: values.steps(recorded), baseline });
    // A write blocked while the check was read: the page it read may be the block's doing.
    const whileReading = blocked();
    if (whileReading) return whileReading;
    // What the page held, in the recorded values: the reader compares it with the check.
    const where = moved ? ` This build sent the request to ${new URL(moved.to).host} instead of ${new URL(moved.from).host}, and the check ran on it.` : "";
    const seen = `${observed.length ? ` Seen: ${values.recorded(observed).join("; ")}.` : ""}${where}`;
    if (unknown) return { status: "steps_failed", exitCode: 2, message: `${finding.id} cannot be checked, so whether the bug is fixed is unknown.${seen}` };
    // A request to another origin whose answer the browser kept from the page, as CORS does: its status is
    // unknown, so neither "fixed" nor "still shows" would be true.
    const unread = shows ? undefined : unreadRequest(checked, capture.network, to, baseline);
    if (unread) {
      return { status: "steps_failed", exitCode: 2, message: `${finding.id} cannot be checked: the page got no answer to ${unread} that it could read, as when CORS blocks it, so its status is unknown.${seen}` };
    }
    const throttled = shows ? undefined : rateLimitedRequest(checked, capture.network, to, baseline);
    if (throttled) {
      return { status: "steps_failed", exitCode: 2, message: `${finding.id} cannot be checked: ${throttled} answered 429 (rate limited), so whether the bug is fixed is unknown.${seen}` };
    }
    const denied = await checkAuthDenied(capture, navigation, checked, baseline, { stepFailed: false });
    if (denied) return denied;
    const dir = path.join(runDir, "verify");
    mkdirSync(dir, { recursive: true });
    const screenshot = await ctx.screenshot(path.join(dir, `${finding.id}.png`));
    // The check as it ran: on the request this build sent, when it went to another origin.
    const what = describeAssertion(moved ? retargetAssertion(saved, moved.from, moved.to) : saved, to);
    return shows
      ? { status: "broken", exitCode: 1, message: `${finding.id} still shows. ${what}${seen}`, screenshot }
      : { status: "fixed", exitCode: 0, message: `${finding.id} is fixed. The steps ran, and this no longer happens: ${what}${seen}`, screenshot };
  } finally {
    await ctx.close();
    await session.close();
  }
}
