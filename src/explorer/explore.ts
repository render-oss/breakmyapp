import path from "node:path";
import type { Request } from "playwright";
import { fromForeignFrame, type BrowserSession, type SessionContext, type StorageSnapshot } from "../browser/session.js";
import { linkTo, navigate, performAction, resolveLocator } from "../browser/actions.js";
import { detect, failedApiCall, isAppRequest, isServerFailure, rateLimited, refusesInput, type DetectContext } from "../detectors/index.js";
import { plural } from "../core/output.js";
import { canonicalUrl, inScope, isWriteMethod, namesRecord, NO_LIMIT, requestName, routeParts, routePath, routePattern } from "../core/scope.js";
import { isGraphQLRead } from "../core/graphql.js";
import { isConnectRead, isEngineIoControlPost } from "../core/rpc.js";
import { isAppTraffic, thirdPartyVendor } from "../detectors/thirdparty.js";
import { isUnreadApiCall } from "../findings/assertion.js";
import { HELD_AFTER_DISMISS, type A11yViolation, type BrowserAction, type Candidate, type Capture, type FormRecord, type InputTarget, type Interactive, type Locator, type NetworkEvent, type PageRecord, type TestConfig, type Viewport } from "../core/types.js";
import { detectA11y } from "../detectors/a11y.js";
import { detectResponsive } from "../detectors/responsive.js";
import { Signups, submitAccepted, submitWrites } from "../findings/identity.js";
import type { ReproduceOptions, Verifier } from "../findings/reproduce.js";
import { discover, listedAs } from "./discover.js";
import { deleteTargetCheck } from "./deletes.js";
import { coverControls, responsiveVerifier } from "./mobile.js";
import { APOSTROPHE_ADDRESS_ONLY, applicableVariants, dateField, fillActions, formLabel, IMPOSSIBLE_DATE, isDateTextField, isEmailField, submitAction, syntheticValue, VARIANTS, type FormVariant } from "./forms.js";
import { brokenText, brokenTextCandidate, escapedCandidate, escapedCounts, escapedValues, formCameBack, newMatches, refusedEmailCandidate, listensForKeys, refusedUploadCandidate, refusesAllowedType, rejectionTexts, rolledBefore, rolledDate, rolledDateCandidate, SHORTCUT_KEYS, shownMatches, uploadActions, type Shown } from "./contentchecks.js";
import { DESTRUCTIVE, hasSignInForm, isSafeForm, isSafeToClick, isSafeToFollow, priorityOf, unsafeFormMessage } from "./priority.js";
import { classifyChangedRoute } from "./diff.js";
import { loginCommandHint } from "../core/auth.js";
import { redactString } from "../findings/redact.js";
import { BLOCKED_WRITE, CHECKS, checkOff, type CheckId, type Coverage } from "../core/coverage.js";
import { checkVerifier, countText, dismissedCandidate, ENTER_TYPES, type EnterProbe, dragStep, heldWrites, editProbe, enterCandidate, enterProbe, enterStep, notSavedCandidate, rejectionShown, reloadStep, revertedFields, savedFields, savedVerifier } from "./statechecks.js";

/** The account a context is signed in to, when the run signed up for it: the steps of that signup. */
export interface Account {
  setup?: BrowserAction[];
}

/**
 * What a replay of a failure seen in this context may need, once the run has signed itself up: the
 * signup steps, to make an account of its own, and the context's cookies. A fresh context has
 * neither, so it would meet the login page instead of the failure.
 */
export async function replayOptions(ctx: SessionContext, account: Account | undefined): Promise<ReproduceOptions> {
  if (!account?.setup) return {};
  return { setup: account.setup, storageState: await ctx.context.storageState().catch(() => undefined) };
}

/**
 * How the crawl came to the page of a record that one of its forms created. The steps on that
 * page start with these, so a replay in a new account or a reset database creates a record of its
 * own and opens it, where it has another number (see findings/records.ts).
 */
export interface Arrival {
  /**
   * The steps on the page with the form: its load, the fills, and the submit. When the submit ended
   * on the record's page, it says so (`lands`). When it did not, the load that showed the link to
   * the record comes last.
   */
  steps: BrowserAction[];
  /** The link there that points to the record's page, by role and name. Undefined when the submit ended on it. */
  via?: Locator;
}

/** The steps that load a page: the ones that led to it, if any, then the load itself. */
function openingSteps(url: string, arrival?: Arrival): BrowserAction[] {
  return [...(arrival?.steps ?? []), { kind: "navigate", url, description: routePath(url), ...(arrival?.via ? { via: arrival.via } : {}) }];
}

/** A submit of the crawl: the steps since its page loaded, and whether the application accepted what it sent. */
export interface Submit {
  steps: BrowserAction[];
  accepted: boolean;
}

/**
 * The steps of the submit that created the record a new link points to: the last one that typed
 * what the link says, or the last one. One the application accepted goes before one it refused or
 * answered with a failure.
 */
export function creatorOf(submits: Submit[], linkText: string): BrowserAction[] | undefined {
  const text = linkText.toLowerCase();
  const typed = (submit: Submit) => submit.steps.some((step) => step.kind === "fill" && (step.value ?? "").length >= 3 && text.includes((step.value ?? "").toLowerCase()));
  const latest = [...submits].reverse();
  const found = latest.find((submit) => submit.accepted && typed(submit)) ?? latest.find(typed) ?? latest.find((submit) => submit.accepted) ?? latest[0];
  return found?.steps;
}

export interface ExploreHooks {
  onPage(page: PageRecord): PageRecord | void;
  /** `replay` is what a replay of the candidate may need from the context that saw it. */
  onCandidate(candidate: Candidate, context: DetectContext, replay?: ReproduceOptions): Promise<string[]>;
  /** The addresses the run has registered. The crawl adds the ones its own forms register. */
  signups?: Signups;
  /** For a candidate with a check of its own. `replay` is as for onCandidate. */
  onVerifiedCandidate?(candidate: Candidate, verify: Verifier, replay?: ReproduceOptions): Promise<string[]>;
  onAccessibility?(violations: A11yViolation[] | undefined): void;
  /** What a check could not test, for the normal output. */
  onWarn?(message: string): void;
  /** Called when an explicit --auth storage state appears signed out or expired on the landing page. */
  onAuthWarning?(message: string): void;
  /** Where the checks of the crawl run, and where they cannot and why. */
  coverage: Coverage;
  shouldStop(): string | undefined;
  log(message: string): void;
}

export interface ExploreResult {
  pages: PageRecord[];
  interactions: number;
  stopped?: string;
}

interface QueueItem {
  url: string;
  depth: number;
  priority: number;
  order: number;
  fromNav?: boolean;
  source?: string;
  linkText?: string;
  /** The link appeared after the run submitted a form: the page of a record the run created. */
  created?: boolean;
  /** For such a page with a record's address: the steps that created the record and led to it. */
  arrival?: Arrival;
}

const MAX_BUTTONS_PER_PAGE = 12;
/** Forms with fields, filled and submitted per page. */
const MAX_FORMS_PER_PAGE = 3;
/** Standalone single-line <input> controls outside a <form>, filled and submitted with Enter per page. */
const MAX_STANDALONE_INPUTS_PER_PAGE = 3;
/** One-click controls tried per page after its forms: one-button forms such as Archive, and the controls of a new row. */
const MAX_ROW_CONTROLS_PER_PAGE = 4;
/** Forms that a button click shows, such as the form in a New project dialog, filled per page. */
const MAX_REVEALED_FORMS_PER_PAGE = 2;
/**
 * Pages explored per route with an identifier, such as /projects/:id: they share one template.
 * One more is explored when none of them is a record the run created, because only there may it edit and delete freely.
 */
export const MAX_PAGES_PER_ROUTE = 2;
const MAX_SELECTS_PER_PAGE = 4;
const MAX_A11Y_PAGES = 10;
/** Menus and hover cards opened per page, and the items clicked in each. */
const MAX_POPUPS_PER_PAGE = 4;
const MAX_MENU_ITEMS = 4;
/** Reloads per page to see what a click or a choice left in cookies and local storage. */
const MAX_STATE_RELOADS_PER_PAGE = 4;
/** Forms per page that are submitted once more with Enter. */
const MAX_ENTER_CHECKS_PER_PAGE = 2;
/** Findings of broken text a page may report, so one bad template does not fill the report. */
const MAX_BROKEN_TEXT_PER_PAGE = 3;
/** Text that names a PNG file, to read the message an upload of one gets. */
const NAMES_PNG = "\\b[Pp][Nn][Gg]\\b";

/**
 * Where a link of a page goes when the page loads again. The same address when the page still has it,
 * or has no such link any more. Otherwise the address of the link with the same text, path, and
 * query names, and the fewest other values: the same link, with an address made for this load. A link
 * to another record is not the same link: its path differs, or only numbers in its query do.
 */
async function linkNow(ctx: SessionContext, config: TestConfig, source: string, url: string, text: string): Promise<string> {
  const loaded = await navigate(ctx, source);
  if (loaded.error) return url;
  const { links, linkText } = await discover(ctx.page, config.origin);
  if (links.includes(url)) return url;
  const params = (address: string) => [...new URL(address).searchParams];
  const names = (address: string) => params(address).map(([name]) => name).join("&");
  const changed = (address: string) => params(address).flatMap(([, value], index) => (value === params(url)[index]?.[1] ? [] : [value]));
  const same = links.filter(
    (link) =>
      (linkText.get(link) ?? "") === text &&
      isSafeToFollow(link, text, config.allowWrites) &&
      routeParts(link).join("/") === routeParts(url).join("/") &&
      names(link) === names(url) &&
      changed(link).some((value) => Number.isNaN(Number(value))),
  );
  return same.sort((a, b) => changed(a).length - changed(b).length)[0] ?? url;
}

export async function explore(session: BrowserSession, config: TestConfig, artifactDir: string, hooks: ExploreHooks): Promise<ExploreResult> {
  const pages: PageRecord[] = [];
  const visited = new Set<string>();
  const queued = new Set<string>();
  const queue: QueueItem[] = [];
  let order = 0;
  let interactions = 0;
  let stopped: string | undefined;
  // A menu in the site header shows on every page. It is opened once per run.
  const popupsOpened = new Set<string>();
  // Global header/nav/aside/footer buttons and standalone inputs are tried once per auth state.
  const chromeTried = new Set<string>();
  // The checks that add records of their own run once per route pattern.
  const checkedOnce = new Set<string>();
  const pagesPerRoute = new Map<string, { explored: number; created: boolean; logged: boolean }>();
  const signups = hooks.signups ?? new Signups(config.runTag);
  // Set when a form of the crawl signs the context in to an account of its own.
  const account: Account = {};

  const enqueue = (url: string, depth: number, source?: string, linkText?: string, fromNav = false, created = false, arrival?: Arrival) => {
    if (!inScope(url, config.origin)) return;
    const key = canonicalUrl(url);
    if (visited.has(key) || queued.has(key)) return;
    if (depth > config.maxDepth) return;
    queued.add(key);
    queue.push({
      url: key,
      depth,
      priority: priorityOf(key, depth, fromNav, {
        changedRoutes: config.changedRoutes,
        hasAuth: Boolean(config.storageStatePath) || Boolean(account.setup),
      }),
      order: order++,
      fromNav,
      source,
      linkText,
      ...(created ? { created } : {}),
      ...(created && arrival ? { arrival } : {}),
    });
  };

  const budget = (): string | undefined => {
    const external = hooks.shouldStop();
    if (external) return external;
    if (interactions >= config.maxActions) return `reached the limit of ${plural(config.maxActions, "action")}`;
    return undefined;
  };

  const viewport: Viewport = config.viewport === "mobile" ? "mobile" : "desktop";
  enqueue(config.targetUrl, 0);
  // Cancel must send nothing: what a page sends after the crawl dismisses a confirm is held back.
  const newContext = async (): Promise<SessionContext> => {
    const context = await session.newContext({ viewport });
    context.guardDismiss = true;
    return context;
  };
  let ctx: SessionContext = await newContext();
  hooks.coverage.start();

  try {
    while (queue.length > 0) {
      if (pages.length >= config.maxPages) {
        stopped = `reached the limit of ${plural(config.maxPages, "page")}`;
        break;
      }
      stopped = budget();
      if (stopped) break;

      queue.sort((a, b) => a.priority - b.priority || a.depth - b.depth || a.order - b.order);
      const item = queue.shift()!;
      queued.delete(item.url);
      if (visited.has(item.url)) continue;
      visited.add(item.url);
      // /projects/1 to /projects/40 are one template. Two of them show it with different data.
      const template = routePattern(item.url);
      if (template.includes(":id") && config.maxPages < NO_LIMIT) {
        const seen = pagesPerRoute.get(template) ?? { explored: 0, created: false, logged: false };
        pagesPerRoute.set(template, seen);
        const extra = Boolean(item.created) && !seen.created;
        if (seen.explored >= MAX_PAGES_PER_ROUTE && !extra) {
          if (!seen.logged) hooks.log(`skipped ${routePath(item.url)} and other ${template} pages: ${seen.explored} were explored`);
          seen.logged = true;
          continue;
        }
        seen.explored += 1;
        seen.created = seen.created || Boolean(item.created);
      }

      if (ctx.page.isClosed()) ctx = await newContext();
      ctx.resetCapture();
      let nav = await navigate(ctx, item.url);
      if (nav.download && item.depth > 0) {
        hooks.log(`skipped ${routePath(item.url)}: it is a file to download`);
        continue;
      }
      // The link was read when its page loaded, and can be good for that load only: one signed for a
      // session that the crawl has since renewed is refused. Go back and follow the link as it is now.
      // When the address is the same, the answer it gave stands.
      let capture = ctx.flushCapture();
      const screenshotFile = path.join(artifactDir, "screenshots", `page-${pages.length + 1}.png`);
      let screenshot: string | undefined;
      if (item.source && nav.status !== undefined && nav.status >= 400 && nav.status < 500 && !rateLimited(nav)) {
        screenshot = await ctx.screenshot(screenshotFile);
        const now = await linkNow(ctx, config, item.source, item.url, item.linkText ?? "");
        // What the link's own page sent or had blocked as it loaded is not about this page.
        ctx.flushCapture();
        if (now !== item.url) {
          hooks.log(`${routePath(item.url)} answered ${nav.status}: its link on ${routePath(item.source)} now goes to ${routePath(now)}`);
          if (visited.has(now)) continue;
          visited.add(now);
          item.url = now;
          nav = await navigate(ctx, item.url);
          capture = ctx.flushCapture();
          screenshot = undefined;
        }
      }
      // A page that writes as it loads, as an analytics call or a read sent as a POST does: the write
      // was blocked, so the page is not what the application shows, and neither its load nor its controls test anything.
      let loadBlocked = hooks.coverage.blocked(item.url, "loading the page", capture.blockedWrites, { page: true });
      const finalUrl = nav.finalUrl || item.url;
      const redirected = !nav.error && canonicalUrl(finalUrl) !== item.url;
      // /login and /signup both send a logged-in visitor to the dashboard: explore it once.
      const exploredBefore = redirected && visited.has(canonicalUrl(finalUrl));
      if (redirected && inScope(finalUrl, config.origin)) visited.add(canonicalUrl(finalUrl));

      const record: PageRecord = {
        url: item.url,
        route: routePattern(item.url),
        title: "",
        status: nav.status,
        depth: item.depth,
        source: item.source,
        viewport,
        links: [],
        buttons: [],
        forms: [],
        selects: [],
        interactions: 0,
        findingIds: [],
        loadMs: nav.loadMs,
        redirectedTo: redirected ? finalUrl : undefined,
      };
      pages.push(record);

      const outOfScope = redirected && !inScope(finalUrl, config.origin);
      const loadable = !nav.error && !outOfScope && (nav.status === undefined || nav.status < 400);
      const discoveryLinkText = new Map<string, string>();
      let targets: InputTarget[] = [];
      if (loadable) {
        const discovery = await discover(ctx.page, config.origin);
        for (const [href, text] of discovery.linkText) discoveryLinkText.set(href, text);
        record.title = discovery.title;
        record.links = discovery.links;
        record.buttons = discovery.buttons;
        record.forms = discovery.forms;
        record.selects = discovery.selects;
        targets = discovery.targets;
      }
      record.screenshot = screenshot ?? (await ctx.screenshot(screenshotFile));
      const stored = hooks.onPage(record) ?? record;
      pages[pages.length - 1] = stored;
      if (item.depth === 0 && config.storageStatePath && hooks.onAuthWarning) {
        let authDetail: string | undefined;
        const unresolvedApp401 = capture.network.some((event, index) => {
          if (event.status !== 401 || !isAppRequest(event)) return false;
          if (!inScope(event.url, config.origin) && !isAppTraffic(event.url, event.resourceType, config.origin)) return false;
          const target = canonicalUrl(event.url);
          return !capture.network.slice(index + 1).some(
            (later) =>
              later.method === event.method &&
              later.status !== undefined &&
              later.status >= 200 &&
              later.status < 400 &&
              canonicalUrl(later.url) === target,
          );
        });
        if (nav.status === 401 || nav.status === 403) {
          authDetail = `landing page answered HTTP ${nav.status}`;
        } else if (unresolvedApp401) {
          authDetail = "landing page received HTTP 401";
        } else if (redirected && hasSignInForm(record.forms)) {
          authDetail = `${redactString(routePath(item.url))} redirected to ${redactString(routePath(finalUrl))} with a sign-in form`;
        }
        if (authDetail) {
          const guidance = config.authFromSetup
            ? "Check that --setup writes a valid signed-in storage state to $BREAKMYAPP_STORAGE_STATE."
            : `Run "${loginCommandHint(config.origin, config.storageStatePath)}" to save a fresh session.`;
          const source = config.authFromSetup ? "from --setup" : `in ${config.storageStatePath}`;
          hooks.onAuthWarning(`The session ${source} appears signed out or expired (${authDetail}). ${guidance}`);
        }
      }
      if (loadable && !loadBlocked && config.a11y && hooks.onAccessibility && pages.length <= MAX_A11Y_PAGES) {
        hooks.onAccessibility(await detectA11y(ctx.page, item.url, viewport, hooks.onWarn));
      }
      if (loadable && !loadBlocked && viewport === "mobile" && hooks.onVerifiedCandidate) {
        for (const candidate of await detectResponsive(ctx.page, item.url, coverControls(hooks.coverage, item.url, hooks.onWarn))) {
          stored.findingIds.push(...(await hooks.onVerifiedCandidate(candidate, responsiveVerifier(candidate))));
        }
        ctx.resetCapture();
        await navigate(ctx, item.url);
        loadBlocked = hooks.coverage.blocked(item.url, "reloading the page", ctx.flushCapture().blockedWrites, { page: true });
      }

      const loadContext: DetectContext = { kind: "load", linkText: item.linkText, sourceUrl: item.source };
      const loadCandidates = detect({
        capture,
        pageUrl: item.url,
        origin: config.origin,
        steps: openingSteps(item.url, item.arrival),
        context: loadContext,
        navigation: nav,
        isLanding: item.depth === 0,
        ignore: config.ignore,
      });
      for (const candidate of loadCandidates) {
        stored.findingIds.push(...(await hooks.onCandidate(candidate, loadContext, await replayOptions(ctx, account))));
      }
      if (!loadable || exploredBefore) continue;

      const pageUrl = finalUrl && inScope(finalUrl, config.origin) ? canonicalUrl(finalUrl) : item.url;
      const isNavLink = (href: string) => record.links.indexOf(href) < 8;
      for (const link of record.links) {
        if (!isSafeToFollow(link, discoveryLinkText.get(link) ?? "", config.allowWrites)) {
          hooks.log(`skipped the link "${discoveryLinkText.get(link) ?? ""}" to ${routePath(link)}: it looks destructive`);
          continue;
        }
        enqueue(link, item.depth + 1, pageUrl, discoveryLinkText.get(link), isNavLink(link));
      }
      if (loadBlocked) {
        untriedControls(hooks.coverage, item.url, hooks.log, true);
        continue;
      }

      stopped = await interactWithPage({
        ctx,
        record: stored,
        pageUrl,
        config,
        viewport,
        onCandidate: hooks.onCandidate,
        onVerifiedCandidate: hooks.onVerifiedCandidate,
        loadSignatures: new Set(loadCandidates.map((candidate) => candidate.signature)),
        log: hooks.log,
        budget,
        countInteraction: () => {
          interactions += 1;
        },
        onDestination: (url, linkText, created, arrival) => enqueue(url, item.depth + 1, pageUrl, linkText, false, created, arrival),
        arrival: item.arrival,
        targets,
        popupsOpened,
        chromeTried,
        signups,
        checkedOnce,
        account,
        onSignedIn: () => {
          chromeTried.clear();
          // Recalculate queued priorities now that the session is authenticated so changed routes
          // jump ahead of untouched auth routes such as /login.
          if (config.changedRoutes?.length) {
            for (const queuedItem of queue) {
              if (queuedItem.priority < 99) {
                queuedItem.priority = priorityOf(queuedItem.url, queuedItem.depth, Boolean(queuedItem.fromNav), {
                  changedRoutes: config.changedRoutes,
                  hasAuth: true,
                });
              }
            }
          }
          for (const earlier of pages) {
            if (earlier.redirectedTo && inScope(earlier.redirectedTo, config.origin)) {
              visited.delete(earlier.url);
              if (!queued.has(earlier.url)) {
                queued.add(earlier.url);
                // Revisit non-landing changed routes at their authenticated changed priority (0.5/0.75) so
                // they do not wait behind untouched nav links after signup; keep landing (depth 0) and
                // untouched pages at 99 so post-signup destinations such as /dashboard run under their own URL first.
                const requeuePriority =
                  earlier.depth > 0 && config.changedRoutes?.length && classifyChangedRoute(earlier.url, config.changedRoutes)
                    ? priorityOf(earlier.url, earlier.depth, false, { changedRoutes: config.changedRoutes, hasAuth: true })
                    : 99;
                queue.push({ url: earlier.url, depth: earlier.depth, priority: requeuePriority, order: order++, source: earlier.source });
              }
            }
          }
        },
        coverage: hooks.coverage,
        cover: (check, url, skipped) => hooks.coverage.record(check, url, skipped),
      });
      if (stopped) break;
    }
  } finally {
    await ctx.close();
  }

  return { pages, interactions, stopped };
}

export interface PageInteraction {
  ctx: SessionContext;
  record: PageRecord;
  /** The loaded page. The context shows it when the call starts. */
  pageUrl: string;
  config: TestConfig;
  /** The viewport the candidates are reproduced in. */
  viewport: Viewport;
  onCandidate: ExploreHooks["onCandidate"];
  /**
   * With it, the page also gets the state checks: a reload after a save and after a click that
   * changed what the browser stores, Enter in a form, and a drag. The desktop crawl passes it.
   */
  onVerifiedCandidate?: ExploreHooks["onVerifiedCandidate"];
  /** The signatures of what failed when the page loaded, so a reload does not report them as new. */
  loadSignatures?: Set<string>;
  log(message: string): void;
  /** The reason to stop, such as a spent action budget, or undefined to go on. */
  budget(): string | undefined;
  countInteraction(): void;
  /**
   * A same-origin page that a click or a submit led to. `created` marks a link that appeared after a
   * form was submitted, and `arrival` is how a replay comes to it when it is the page of a record.
   */
  onDestination?(url: string, linkText: string, created?: boolean, arrival?: Arrival): void;
  /** How the crawl came to this page, when it is the page of a record the run created. Its steps come before the page's own. */
  arrival?: Arrival;
  /** The page's input targets: an element with its own hover handler opens like a menu. */
  targets?: InputTarget[];
  /** The menus already opened in this run, so a menu on every page is opened once. */
  popupsOpened?: Set<string>;
  /** Site-wide chrome buttons and standalone inputs already tried in the current auth state. */
  chromeTried?: Set<string>;
  /** The addresses the run has registered. A form that registers one is noted here. */
  signups?: Signups;
  /** Checks that run once per route pattern in the whole run, by key: the delete check. */
  checkedOnce?: Set<string>;
  /** The account the context is signed in to. A signup form that the page submits sets it. */
  account?: Account;
  /** Called once when the crawl first signs in to an account of its own. */
  onSignedIn?(): void;
  /** Where a check of the page ran (no `skipped`), or why it did not. The desktop crawl passes it, with `onVerifiedCandidate`. */
  cover?(check: CheckId, url: string | undefined, skipped?: string): void;
  /** The run's coverage, told of each action that tested nothing because a write was blocked, in both passes. */
  coverage: Coverage;
}

interface PopupControl {
  name: string;
  locator: Locator;
  via: "click" | "hover";
}

/** The controls that open a menu, a popup, or a hover card: declared with ARIA, or with their own hover handler. */
export function popupControls(buttons: Interactive[], targets: InputTarget[], allowWrites: boolean): PopupControl[] {
  const safePopupButton = (button: Interactive): boolean => {
    if (!button.popup || !isSafeToClick(button.name, allowWrites)) return false;
    if (!button.submitForm) return true;
    if (button.submitForm.fields.length > 0) return false;
    return (
      unsafeFormMessage(
        {
          action: button.submitForm.action,
          stateChanging: button.submitForm.stateChanging,
          fields: [],
          submitLocator: { name: button.name },
        },
        allowWrites,
      ) === undefined
    );
  };
  return [
    ...buttons.filter(safePopupButton).map((button) => ({ name: button.name, locator: button.locator, via: "click" as const })),
    ...buttons.filter((button) => button.hover && !button.popup).map((button) => ({ name: button.name, locator: button.locator, via: "hover" as const })),
    ...targets.filter((target) => target.ownHover).map((target) => ({ name: target.name, locator: target.locator, via: "hover" as const })),
  ];
}

function locatorKey(locator: Locator): string {
  return `${locator.css ?? ""}|${locator.role ?? ""}|${locator.name ?? ""}|${locator.label ?? ""}`;
}

/**
 * Click the buttons, choose each option of the selects, and fill and submit the forms of one page,
 * within the per-page caps, the action policy, and the budget. Returns the reason the run must stop, if any.
 */
export async function interactWithPage(input: PageInteraction): Promise<string | undefined> {
  const { ctx, record, pageUrl, config, viewport, budget } = input;
  const navigateSteps = (url: string): BrowserAction[] => openingSteps(url, input.arrival);
  /** The interactions counted since the last capture was read: what a capture that tested nothing takes back. */
  let sinceCapture = 0;
  const count = () => {
    input.countInteraction();
    record.interactions += 1;
    sinceCapture += 1;
  };
  const report = async (candidates: Candidate[], context: DetectContext) => {
    for (const candidate of candidates) {
      record.findingIds.push(...(await input.onCandidate({ ...candidate, viewport }, context, await replayOptions(ctx, input.account))));
    }
  };
  let stopped: string | undefined;
  let needsReload = false;
  let submitted = false;
  // One of these created the record that a link new to the page points to.
  const submits: Submit[] = [];
  /** Set when a load of this page sent a blocked write: from then on, no action on it tests anything. */
  let loadWrites: string[] | undefined;
  const reload = async () => {
    ctx.resetCapture();
    await navigate(ctx, pageUrl);
    const writes = ctx.flushCapture().blockedWrites;
    if (writes?.length && !loadWrites) {
      loadWrites = writes;
      input.coverage.blocked(pageUrl, "reloading the page", writes);
    }
    needsReload = false;
  };
  /**
   * Queues the page an action led to, for the crawl to visit. A page that answered a POST, as a
   * form the browser posted with no redirect after it does, stays out: a visit loads its address
   * with GET, which is not what the application did, and the address need not answer one.
   */
  const followed = (capture: Capture, url: string, name: string, created?: boolean, arrival?: Arrival) => {
    if (!inScope(url, config.origin)) return;
    const target = canonicalUrl(url);
    const load = capture.network.filter((event) => event.resourceType === "document" && canonicalUrl(event.url) === target).at(-1);
    if (load && load.method.toUpperCase() !== "GET") {
      input.log(`${name} on ${routePath(pageUrl)} led to ${routePath(url)} with a ${load.method.toUpperCase()}; not visited, since a visit would send a GET`);
      return;
    }
    input.onDestination?.(url, name, created, arrival);
  };

  /**
   * Without --allow-writes: the action sent a write, and the run blocked it. The action tested
   * nothing, so neither the detectors nor any check read what followed it, and the next action
   * starts from a fresh load. True when that is so.
   */
  const untested = (capture: Capture, what: string): boolean => {
    const actions = sinceCapture;
    sinceCapture = 0;
    if (!input.coverage.blocked(pageUrl, what, capture.blockedWrites?.length ? capture.blockedWrites : loadWrites, { actions })) return false;
    // A dialog it opened is not one the next action opened.
    ctx.takeDialogs();
    needsReload = true;
    return true;
  };

  // The state checks run once per page, in the desktop crawl.
  const checks = input.onVerifiedCandidate;
  /** A check of this page ran, or, with `skipped`, did not, for that reason. Only the checks of the desktop crawl report. */
  const cover = (check: CheckId, skipped?: string) => {
    if (checks) input.cover?.(check, pageUrl, skipped);
  };
  /** A form whose own checks cannot add rows here: the Enter check, and the delete check that uses its rows. */
  const skipRows = (reason: string) => {
    cover("enter", reason);
    if (!checkOff("delete-row", config)) cover("delete-row", reason);
  };
  /** Why the action policy leaves a control alone. */
  const leftAlone = (name: string) => `does not click "${name}"${!config.allowWrites && isSafeToClick(name, true) ? " without --allow-writes" : ""}`;
  /** Why the action policy leaves a form alone. */
  const leftFormAlone = (form: Pick<FormRecord, "action" | "fields" | "submitLocator">) => {
    const name = form.submitLocator?.name ?? "";
    const label = name ? `"${name}"` : `the ${formLabel(form as FormRecord, pageUrl)}`;
    return `does not click ${label}${!config.allowWrites && isSafeForm(form, true) ? " without --allow-writes" : ""}`;
  };
  const buttonForm = (button: Interactive) =>
    button.submitForm
      ? {
          action: button.submitForm.action,
          stateChanging: button.submitForm.stateChanging,
          fields: button.submitForm.fields.map((field) => ({ ...field, required: false, locator: {} })),
          submitLocator: { name: button.name },
        }
      : undefined;
  const isSafeButton = (button: Interactive): boolean => {
    if (!isSafeToClick(button.name, config.allowWrites)) return false;
    const form = buttonForm(button);
    return !form || unsafeFormMessage(form, config.allowWrites) === undefined;
  };
  const leftButtonAlone = (button: Interactive): string => {
    const form = buttonForm(button);
    if (form && !isSafeForm(form, config.allowWrites)) return leftFormAlone(form);
    if (form && form.stateChanging && !config.allowWrites) return `does not click "${button.name}" without --allow-writes`;
    return leftAlone(button.name);
  };
  /** When the page no longer shows itself, as a signup page that sends a signed-in visitor on: where it sends the run, by route pattern, so one reason covers every record's page. */
  const elsewhere = () => (canonicalUrl(ctx.page.url()) !== pageUrl ? `${routePattern(pageUrl)} now sends the run on to ${routePattern(ctx.page.url())}` : undefined);
  const reportChecked = async (candidate: Candidate, verify: Verifier = checkVerifier(candidate)) => {
    if (!checks) return;
    record.findingIds.push(...(await checks({ ...candidate, viewport }, verify, await replayOptions(ctx, input.account))));
  };
  let brokenReported = 0;
  /** Report the broken text the page shows now and did not show in `before`. */
  const reportBroken = async (before: Shown[], steps: BrowserAction[], action: string, category: Candidate["category"], skipEntities = false) => {
    if (!checks || brokenReported >= MAX_BROKEN_TEXT_PER_PAGE || !inScope(ctx.page.url(), config.origin)) return;
    const fresh = newMatches(before, await brokenText(ctx.page)).filter((entry) => !(skipEntities && entry.match.startsWith("&")));
    for (const shown of fresh) {
      if (brokenReported >= MAX_BROKEN_TEXT_PER_PAGE) break;
      brokenReported += 1;
      input.log(`after ${action}, ${routePath(ctx.page.url())} shows "${shown.match}"`);
      await reportChecked(brokenTextCandidate({ pageUrl: canonicalUrl(ctx.page.url()), steps, action, shown, category }));
    }
  };
  /**
   * After a click: a confirm that the click opened was dismissed, and the page sent a
   * state-changing request anyway. The request was held back, and is a finding. True when a
   * request was held: what the page then throws or logs is about the held request, not a bug of
   * its own, and a replay without the guard would let the request through.
   */
  const reportHeld = async (capture: Capture, steps: BrowserAction[], control: string): Promise<boolean> => {
    const dismissed = ctx.takeDialogs().filter((dialog) => dialog.type === "confirm" && dialog.answer === "dismiss").at(-1);
    if (dismissed) cover("dismissed-confirm");
    if (!capture.network.some((event) => event.failure === HELD_AFTER_DISMISS)) return false;
    const held = heldWrites(capture, config.origin);
    if (checks && dismissed && held.length > 0) {
      input.log(`"${control}" on ${routePath(pageUrl)} sent ${held.length} request${held.length === 1 ? "" : "s"} after its dialog was dismissed`);
      await reportChecked(dismissedCandidate({ pageUrl, steps, control, message: dismissed.message, held }));
    }
    needsReload = true;
    return true;
  };
  let stateReloads = 0;
  /** What the browser stores now, when a reload check may still follow the next action. */
  const storedBefore = async (): Promise<StorageSnapshot | undefined> => (checks && stateReloads < MAX_STATE_RELOADS_PER_PAGE ? ctx.storageSnapshot() : undefined);
  /**
   * After an action that changed the cookies or the local storage and stayed on the page: load
   * the page again, as the next visit does, and report what fails now that did not fail before.
   * A filter kept in local storage that the page cannot read back shows only this way.
   */
  const reloadCheck = async (actions: BrowserAction | BrowserAction[], before: StorageSnapshot | undefined): Promise<void> => {
    if (!before || (await ctx.storedState()) === before.key) return;
    const list = Array.isArray(actions) ? actions : [actions];
    const description = list.map((action) => action.description).join(" then ");
    stateReloads += 1;
    ctx.resetCapture();
    const navigation = await navigate(ctx, pageUrl);
    const capture = ctx.flushCapture();
    needsReload = false;
    if (untested(capture, `reloading the page after ${description}`)) {
      cover("reload", `the reload ${BLOCKED_WRITE}`);
      return;
    }
    cover("reload");
    const loadContext: DetectContext = { kind: "load" };
    const found = detect({ capture, pageUrl, origin: config.origin, steps: [...navigateSteps(pageUrl), ...list, reloadStep(pageUrl)], context: loadContext, navigation, isLanding: false, ignore: config.ignore })
      .filter((candidate) => !input.loadSignatures?.has(candidate.signature))
      .map((candidate) => ({ ...candidate, description: `${candidate.description} It shows only on a visit after "${description}": the page loads without it before.` }));
    if (found.length === 0) return;
    input.log(`a reload of ${routePath(pageUrl)} after ${description} shows ${found.length} new failure${found.length === 1 ? "" : "s"}`);
    await report(found, loadContext);
    // Go on with the page as it was, so the rest of its controls are tried on a page that works.
    await ctx.restoreStorage(before);
    await reload();
  };
  let enterChecks = 0;
  /** True the first time a check runs on this route pattern in the run. */
  const firstOnRoute = (check: string): boolean => {
    const key = `${check}:${routePattern(pageUrl)}`;
    if (input.checkedOnce?.has(key)) return false;
    input.checkedOnce?.add(key);
    return true;
  };

  /** Fill the form again with the same values and submit it with Enter instead of its button. */
  const tryEnter = async (form: FormRecord, fills: BrowserAction[], probe: EnterProbe, button: { added: number; writes: number }): Promise<string | undefined> => {
    await reload();
    for (const fill of fills) {
      const stop = budget();
      if (stop) {
        cover("enter", `the run stopped first: ${stop}`);
        return stop;
      }
      try {
        await performAction(ctx, fill);
        count();
      } catch {
        needsReload = true;
        cover("enter", elsewhere() ?? "the form could not be filled in again");
        return undefined;
      }
    }
    const before = await countText(ctx.page, probe.text);
    const press = enterStep(probe.field);
    ctx.resetCapture();
    try {
      await performAction(ctx, press);
    } catch {
      untested(ctx.flushCapture(), "an action that did not complete");
      needsReload = true;
      cover("enter", `Enter could not be pressed in ${probe.field.label || probe.field.name || "the field"}`);
      return undefined;
    }
    count();
    await ctx.waitForQuietCapture(300, 1_500);
    const capture = ctx.flushCapture();
    needsReload = true;
    if (untested(capture, press.description)) {
      cover("enter", `Enter ${BLOCKED_WRITE}`);
      return undefined;
    }
    const steps = [...navigateSteps(pageUrl), ...fills, press];
    const pressContext: DetectContext = { kind: "input", action: `Pressing Enter in ${probe.field.label || probe.field.name || "a field"}` };
    await report(detect({ capture, pageUrl, origin: config.origin, steps, context: pressContext, isLanding: false, ignore: config.ignore }), pressContext);
    if (canonicalUrl(ctx.page.url()) !== pageUrl) {
      cover("enter", `Enter left the page for ${routePattern(ctx.page.url())}, where its button stayed`);
      return undefined;
    }
    cover("enter");
    const enterAdded = (await countText(ctx.page, probe.text)) - before;
    const writes = submitWrites(capture, config.origin);
    // Both must say so: more requests than the button sent, and more rows than it added. Rows alone
    // can differ because the page shows another view now, such as a filter the run chose meanwhile.
    if (writes.length <= button.writes || enterAdded <= button.added) return undefined;
    await reportChecked(enterCandidate({ form, formLabel: formLabel(form, pageUrl), pageUrl, steps: [...navigateSteps(pageUrl), ...fills], probe, enterAdded, buttonAdded: button.added, writes }));
    return undefined;
  };

  const knownForms = new Set(record.forms.map(formKey));
  let revealedForms = 0;
  /**
   * Fill and submit one form with each of its variants. `reveal` is what shows the form after the
   * page loads: a click on the summary of its <details>, or on the button that opens its dialog.
   */
  const tryForm = async (form: FormRecord, reveal: BrowserAction[]): Promise<string | undefined> => {
    // A form whose submit was blocked, such as a sign-in form in every page's header, is tried once in the run.
    if (input.coverage.blockedForms.has(shapeKey(form))) {
      input.log(`skipped the ${formLabel(form, pageUrl)} on ${routePath(pageUrl)}: its submit ${BLOCKED_WRITE} earlier in the run`);
      for (const [check] of checks ? formChecks(form) : []) cover(check, `its submit ${BLOCKED_WRITE}`);
      return undefined;
    }
    const submitAllowed = Boolean(form.submitLocator) && isSafeForm(form, config.allowWrites);
    const canSubmit = submitAllowed && (!form.stateChanging || config.allowWrites);
    const variants = canSubmit ? applicableVariants(form) : applicableVariants(form).slice(0, 1);
    // The steps of a submit of the valid values that the application accepted. A finding of another
    // variant starts with them, so each replay begins from the same saved values.
    let validSteps: BrowserAction[] | undefined;
    /** What the browser stores before a submit, when the form has a password: a signup may sign the visitor in, and its cookies or local storage then change. */
    const storedBeforeSubmit = async () => (input.signups && form.fields.some((field) => field.type === "password") ? ctx.storedState() : undefined);
    /**
     * Record a submit with the run's signups. A signup the application accepted cannot register the
     * same address again in a replay, so its step is marked, and what the crawl finds from here on is
     * found signed in to that account.
     */
    const recordSignup = async (steps: BrowserAction[], accepted: boolean, before: string | undefined) => {
      const hadAccount = Boolean(input.account?.setup);
      const signedUp = input.signups?.submitted(steps, { accepted, signedIn: before !== undefined && (await ctx.storedState()) !== before });
      if (signedUp && input.account) {
        input.account.setup = signedUp;
        if (!hadAccount) input.onSignedIn?.();
      }
    };
    /** Whether the form came back after the submit of the valid values. */
    let validCameBack: boolean | undefined;
    /**
     * Whether the application answered the submit with the form again and did not keep its values. Only
     * an application that answers the browser's own POST with a page, not with a redirect, leaves this
     * open: a redirect or a script's request says it in the status.
     */
    const cameBack = async (capture: Capture, fills: BrowserAction[]): Promise<boolean | undefined> => {
      if (!submitWrites(capture, config.origin).some((event) => event.resourceType === "document" && event.status !== undefined && event.status < 300)) return false;
      const typed = fills.flatMap((fill) => {
        const name = form.fields.find((field) => field.locator === fill.locator)?.name;
        return fill.kind === "fill" && name && fill.value ? [{ name, value: fill.value }] : [];
      });
      const back = await formCameBack(ctx.page, pageUrl, typed);
      if (back === undefined) input.log(`could not read ${routePath(pageUrl)} again, so HTTP 200 counts as the ${formLabel(form, pageUrl)} accepting its values`);
      return back;
    };
    /**
     * Whether the application refused these values with HTTP 200 and the form again. The valid values
     * are the control: a form that comes back for them too says nothing by coming back.
     */
    const refusedWithForm = async (capture: Capture, fills: BrowserAction[]) => validCameBack === false && (await cameBack(capture, fills)) === true;
    /**
     * Load the page again, fill the form with `fills`, submit it, and wait for the application's
     * answer: a response to every request the submit sent to the application, including one the page
     * sends only after an earlier one is answered, for as long as a submit waits for its page to
     * settle. What the page shows while a request is in flight, such as "Checking…", is the form at
     * work, not its answer. Returns what the page then shows as a refusal that it did not show before
     * the submit, and the steps after the load. When the form could not be submitted again, it
     * returns why instead, for the check's coverage.
     */
    const submitOnce = async (fills: BrowserAction[]) => {
      const stop = budget();
      if (stop) return `the run stopped first: ${stop}`;
      await reload();
      needsReload = true;
      const away = elsewhere();
      if (away) return `the form is not there again: ${away}`;
      const open = form.opener ? await detailsOpen(ctx, form.opener) : false;
      const steps = [...(open ? [] : reveal), ...fills, submitAction(form)];
      const shownBefore = new Set(await rejectionTexts(ctx.page));
      const before = await storedBeforeSubmit();
      // The requests to the application the page sends from here on: a fetch, an XHR, or a page load.
      const sent: Request[] = [];
      const done = new Set<Request>();
      const onRequest = (request: Request) => {
        const url = request.url();
        const type = request.resourceType();
        if (!fromForeignFrame(request) && isAppRequest({ resourceType: type }) && isAppTraffic(url, type, config.origin) && !thirdPartyVendor(url)) {
          sent.push(request);
        }
      };
      const markDone = (request: Request) => {
        done.add(request);
      };
      const onResponse = (response: { request(): Request }) => markDone(response.request());
      ctx.page.on("request", onRequest);
      ctx.page.on("response", onResponse);
      ctx.page.on("requestfailed", markDone);
      try {
        ctx.resetCapture();
        // One interaction, as a submit of values the crawl already typed once always was.
        for (const step of steps) {
          try {
            await performAction(ctx, step);
          } catch (error) {
            ctx.flushCapture();
            return `the form could not be submitted again: "${step.description}" failed (${String(error instanceof Error ? error.message : error).split("\n")[0]})`;
          }
        }
        count();
        await ctx.waitForQuietCapture(300, 1_500);
      } finally {
        ctx.page.off("request", onRequest);
        ctx.page.off("response", onResponse);
        ctx.page.off("requestfailed", markDone);
      }
      const capture = ctx.flushCapture();
      const isPendingWrite = (request: Request) =>
        isWriteMethod(request.method()) && !isGraphQLRead(request) && !isConnectRead(request) && !isEngineIoControlPost(request) && !done.has(request);
      // A write still unanswered is not in the capture yet. Requests the next page sends as it loads do not count.
      const unansweredWrites = sent.filter(isPendingWrite).length;
      // The writes the application answered, then the ones still waiting for an answer, which the
      // capture does not hold yet: each with no status, so the log says "no answer".
      const pending = sent.filter(isPendingWrite);
      const writes: NetworkEvent[] = [
        ...submitWrites(capture, config.origin),
        ...pending.map((request) => ({ method: request.method(), url: request.url(), resourceType: request.resourceType() })),
      ];
      const accepted = unansweredWrites === 0 && submitAccepted(capture, config.origin) && !(await refusedWithForm(capture, fills));
      await recordSignup([...navigateSteps(pageUrl), ...steps], accepted, before);
      const stayed = canonicalUrl(ctx.page.url()) === pageUrl;
      return {
        steps,
        capture,
        accepted,
        /** What the page shows as a refusal now and did not before the submit. Nothing when the submit left the page. */
        messages: stayed ? (await rejectionTexts(ctx.page)).filter((text) => !shownBefore.has(text)) : [],
        /** The page refused the values itself: the submit sent the application nothing at all. */
        refusedByPage: sent.length === 0,
        /** The application answered every write with a 4xx: it refused the input rather than failed on it. A 429 is a rate limit. */
        refusedInput: unansweredWrites === 0 && writes.length > 0 && writes.every(refusesInput),
        writes,
      };
    };
    const ownChecks = checks ? formChecks(form) : [];
    /** The checks that read the submit of this variant, when it cannot be made. */
    const skipVariant = (variant: FormVariant, reason: string) => {
      for (const [check, name] of ownChecks) if (name === variant.name) cover(check, reason);
    };
    const unsent = !form.submitLocator
      ? "the form has no submit button"
      : !submitAllowed
        ? leftFormAlone(form)
        : !canSubmit
          ? "needs --allow-writes to submit this form"
          : undefined;
    if (unsent) for (const [check] of ownChecks) cover(check, unsent);
    if (checks && !form.fields.some(isDateTextField) && form.fields.some((field) => dateField(field) === "picker")) {
      cover("impossible-date", "its date field is a date picker, which cannot hold a day that does not exist");
    }
    for (const variant of variants) {
      let stop = budget();
      if (stop) return stop;
      if (needsReload) await reload();
      const fills = fillActions(form, variant, config.runTag);
      // The valid values go with a valid image in each file field.
      if (variant.name === "valid" && canSubmit) fills.push(...uploadActions(form));
      if (fills.length === 0) continue;
      const steps: BrowserAction[] = navigateSteps(pageUrl);
      ctx.resetCapture();
      let ready = true;
      // A <details> that the page renders open, as after a failed save, needs no click.
      const shown = form.opener ? await detailsOpen(ctx, form.opener) : false;
      for (const step of shown ? [] : reveal) {
        try {
          await performAction(ctx, step);
          count();
          steps.push(step);
        } catch {
          ready = false;
          break;
        }
      }
      // The checks on what the form keeps go with the valid values, on a form the page shows as it loads,
      // in a run that may write. Whether the form wrote is read from the requests it sent: a form that a
      // script submits often has no method of its own.
      const writable = Boolean(checks) && !checkOff("enter", config) && ready && canSubmit && variant.name === "valid";
      const stateful = writable && reveal.length === 0;
      if (writable && !stateful) {
        const reason = `the form opens only behind "${reveal.at(-1)?.locator?.name ?? "a click"}"`;
        skipRows(reason);
        cover("lost-save", reason);
      }
      const edit = stateful ? await editProbe(ctx.page, form) : undefined;
      if (edit) fills.push(...edit.selects);
      steps.push(...fills);
      for (const fill of ready ? fills : []) {
        stop = budget();
        if (stop) {
          ready = false;
          break;
        }
        try {
          await performAction(ctx, fill);
          count();
        } catch {
          ready = false;
          break;
        }
      }
      if (!ready) {
        untested(ctx.flushCapture(), `filling the ${formLabel(form, pageUrl)}`);
        needsReload = true;
        if (stop) return stop;
        const reason = elsewhere() ?? "the form could not be filled in";
        skipVariant(variant, reason);
        // The Enter and lost-save checks ride on the valid values: a fill that failed stopped them too.
        if (edit) cover("lost-save", reason);
        else if (stateful) skipRows(reason);
        continue;
      }
      if (!canSubmit) {
        untested(ctx.flushCapture(), `filling the ${formLabel(form, pageUrl)}`);
        if (!submitAllowed && !checkOff("enter", config) && reveal.length === 0) {
          if (await editProbe(ctx.page, form)) cover("lost-save", leftFormAlone(form));
          else skipRows(leftFormAlone(form));
        }
        needsReload = true;
        input.log(
          !submitAllowed
            ? `skipped submitting the ${formLabel(form, pageUrl)} on ${routePath(pageUrl)} (${leftFormAlone(form)})`
            : `skipped submitting the ${formLabel(form, pageUrl)} on ${routePath(pageUrl)} (use --allow-writes to submit state-changing forms)`,
        );
        break;
      }
      stop = budget();
      if (stop) {
        untested(ctx.flushCapture(), "an action that did not complete");
        return stop;
      }
      const enter = stateful && !edit && enterChecks < MAX_ENTER_CHECKS_PER_PAGE ? await enterProbe(ctx.page, form, fills) : undefined;
      const shownBefore = enter ? await countText(ctx.page, enter.text) : 0;
      const submit = submitAction(form);
      steps.push(submit);
      // What the page shows before the submit, to tell what the submit made it show.
      const content = checks
        ? {
            broken: await brokenText(ctx.page),
            escaped: await escapedCounts(ctx.page, fills),
            rolled: variant.name === "impossible-date" ? await rolledBefore(ctx.page) : [],
            png: fills.some((fill) => fill.kind === "upload") ? await shownMatches(ctx.page, NAMES_PNG) : [],
          }
        : undefined;
      const before = await storedBeforeSubmit();
      try {
        await performAction(ctx, submit);
      } catch {
        untested(ctx.flushCapture(), "an action that did not complete");
        needsReload = true;
        skipVariant(variant, "the form could not be submitted");
        if (edit) cover("lost-save", "the form could not be submitted");
        if (enter) skipRows("the form could not be submitted");
        continue;
      }
      count();
      const submitCapture = ctx.flushCapture();
      if (untested(submitCapture, `submitting the ${formLabel(form, pageUrl)}`)) {
        // Its other values would be blocked the same way, here and on every other page that shows it.
        input.coverage.blockedForms.add(shapeKey(form));
        const reason = `its submit ${BLOCKED_WRITE}`;
        for (const [check] of ownChecks) cover(check, reason);
        if (edit) cover("lost-save", reason);
        if (enter) skipRows(reason);
        return undefined;
      }
      submitted = true;
      const writes = submitWrites(submitCapture, config.origin);
      const answeredOk = submitAccepted(submitCapture, config.origin);
      if (variant.name === "valid" && answeredOk) validCameBack = await cameBack(submitCapture, fills);
      const refused = variant.name !== "valid" && answeredOk && (await refusedWithForm(submitCapture, fills));
      const accepted = answeredOk && !refused;
      const unreadSave = writes.length > 0 && writes.every((event) => isUnreadApiCall(event, config.origin));
      submits.push({ steps, accepted });
      await recordSignup(steps, accepted, before);
      const submitContext: DetectContext = { kind: "submit", formLabel: formLabel(form, pageUrl), variant: variant.label, variantName: variant.name, formIndex: form.index, refused };
      await report(
        detect({ capture: submitCapture, pageUrl, origin: config.origin, steps, context: submitContext, isLanding: false, ignore: config.ignore }),
        submitContext,
      );
      const now = ctx.page.url();
      if (content && inScope(now, config.origin)) {
        const shownUrl = canonicalUrl(now);
        const label = formLabel(form, pageUrl);
        const escaped = await escapedValues(ctx.page, fills, content.escaped);
        for (const entry of escaped.slice(0, 1)) {
          input.log(`the ${label} on ${routePath(pageUrl)} shows "${entry.typed}" escaped`);
          await reportChecked(escapedCandidate({ formLabel: label, pageUrl: shownUrl, steps: [...(variant.name === "valid" ? [] : (validSteps ?? [])), ...steps], escaped: entry }));
        }
        await reportBroken(content.broken, [...steps], `submitting the ${label}`, "form", escaped.length > 0);
        if (variant.name === "impossible-date") {
          cover(
            "impossible-date",
            writes.length === 0
              ? "the form sent nothing to save"
              : unreadSave
                ? "CORS kept the API's answer from the page, so whether it accepted the save is unknown"
                : undefined,
          );
        }
        if (variant.name === "impossible-date" && accepted && !(await rejectionShown(ctx.page))) {
          const rolled = await rolledDate(ctx.page, content.rolled);
          const field = form.fields.find((candidate) => fills.some((fill) => fill.locator === candidate.locator && fill.value === IMPOSSIBLE_DATE));
          if (rolled && field) {
            input.log(`the ${label} on ${routePath(pageUrl)} saved ${IMPOSSIBLE_DATE} as ${rolled.match}`);
            await reportChecked(rolledDateCandidate({ formLabel: label, pageUrl: shownUrl, steps, field: field.label || field.name || "the date", shown: rolled }));
          }
        }
        // An image refused with a message that names its own type as allowed.
        if (fills.some((fill) => fill.kind === "upload")) cover("upload-type");
        if (content.png.length > 0 || fills.some((fill) => fill.kind === "upload")) {
          const before = new Set(content.png.map((entry) => entry.text));
          const refusal = (await shownMatches(ctx.page, NAMES_PNG)).find((entry) => !before.has(entry.text) && refusesAllowedType(entry.text, "png"));
          if (refusal) {
            input.log(`the ${label} on ${routePath(pageUrl)} refused a PNG: ${refusal.text}`);
            await reportChecked(refusedUploadCandidate({ formLabel: label, pageUrl, steps, file: "breakmyapp-test.png", message: refusal.text }));
          }
        }
      }
      // A valid address with an apostrophe, refused by a form that accepted the plain one. The
      // apostrophe values also change the name and the password, and values without the run tag,
      // such as a phone number, are the ones the valid signup already registered. So the form is
      // submitted twice more with the same fresh values: with the apostrophe address, and with a plain
      // one. Only the first refused and the second accepted makes the address the cause.
      const emailOf = (fills: BrowserAction[]) => fills.find((fill) => fill.kind === "fill" && form.fields.some((field) => field.locator === fill.locator && isEmailField(field)))?.value ?? "";
      const address = emailOf(fills);
      if (content && variant.name === "apostrophe" && address.includes("'")) {
        const label = formLabel(form, pageUrl);
        const where = `the ${label} on ${routePath(pageUrl)}`;
        const tag = config.runTag ? `${config.runTag}2` : undefined;
        const reportedFailure = (event: NetworkEvent) => (inScope(event.url, config.origin) && isServerFailure(event)) || failedApiCall(event, config.origin);
        /** The check could not decide here, for this reason. */
        const skip = (reason: string) => cover("apostrophe-email", reason);
        /** How the application answered a submit's writes, for the log, and whether it failed on one. */
        const answersOf = (events: NetworkEvent[]) => {
          const answers =
            events
              .map((event) => {
                const outcome = isUnreadApiCall(event, config.origin) ? "CORS kept the answer from the page" : (event.status ?? event.failure ?? "no answer");
                return `${event.method} ${requestName(event.url, config.origin)} → ${outcome}`;
              })
              .join(", ") || "no write";
          return events.some(reportedFailure) ? `${answers}; that failure is not reported from this check` : answers;
        };
        if (writes.some((event) => event.graphql)) skip("the form submits through GraphQL, where HTTP 200 does not say whether the server accepted the address");
        else if (!validSteps) skip("the plain address it compares with was not accepted here");
        else if (accepted) cover("apostrophe-email");
        // A form whose valid values registered a new address makes accounts. One that accepted an
        // address the run had registered already signs in to it, and rightly refuses one it does not know.
        else if (!validSteps.some((step) => step.kind === "fill" && step.unique)) skip(`it refused ${address}, but its valid values registered no new address, as a sign-in form's do`);
        else if (unreadSave) skip(`CORS kept the API's answer for ${address} from the page`);
        else if (writes.some(reportedFailure)) skip(`the application failed on ${address} rather than refused it (${answersOf(writes)})`);
        else {
          const apostropheFills = fillActions(form, APOSTROPHE_ADDRESS_ONLY, tag);
          const alone = emailOf(apostropheFills);
          const refused = await submitOnce(apostropheFills);
          const message = typeof refused === "string" ? undefined : refused.messages[0];
          if (typeof refused === "string") skip(refused);
          else if (refused.accepted) {
            cover("apostrophe-email");
            input.log(`${where} accepted ${alone} with the valid values: its refusal of the apostrophe values was about another field`);
          } else if (!refused.refusedByPage && !refused.refusedInput) skip(`it did not refuse ${alone} as input (${answersOf(refused.writes)})`);
          else if (!message) skip(`it refused ${alone} without a message on the page`);
          else {
            // The control: the same values with a plain address.
            const plainFills = fillActions(form, VARIANTS[0]!, tag);
            const plain = await submitOnce(plainFills);
            if (typeof plain === "string") skip(plain);
            else if (plain.refusedByPage || plain.refusedInput) {
              skip(`it refused ${alone}, and the same values with ${emailOf(plainFills)} as well (${plain.refusedByPage ? "at the page" : answersOf(plain.writes)}): the refusal is not about the apostrophe`);
            } else if (!plain.accepted) skip(`it neither accepted nor refused the same values with ${emailOf(plainFills)} (${answersOf(plain.writes)})`);
            else {
              cover("apostrophe-email");
              input.log(`${where} refused ${alone} and accepted the same values with ${emailOf(plainFills)}`);
              // The plain-address control registered values with the same tag, and a replay after a fix
              // registers these: each replay types values of its own for the fills that carry the run tag.
              const replayed = refused.steps.map((step) => (step.kind === "fill" && config.runTag && step.value?.includes(config.runTag) ? { ...step, unique: true } : step));
              await reportChecked(refusedEmailCandidate({ formLabel: label, pageUrl, steps: [...navigateSteps(pageUrl), ...replayed], address: alone, plain: emailOf(plainFills), message }));
            }
          }
        }
      }
      if (variant.name === "valid" && accepted) validSteps = [...steps];
      // Where a submit leads is often the page of the record it created. A replay that submits the
      // same form ends on the page of its own record.
      if (canonicalUrl(now) !== pageUrl && inScope(now, config.origin)) {
        const arrival: Arrival | undefined = namesRecord(now) ? { steps: [...steps.slice(0, -1), { ...submit, lands: canonicalUrl(now) }] } : undefined;
        followed(submitCapture, now, submit.description, true, arrival);
      }
      needsReload = true;
      // A form that edits a record: what it saved must be there on the next visit.
      const saved = edit && accepted ? savedFields(form, fills, edit) : [];
      if (edit && !accepted) {
        cover("lost-save", unreadSave ? "CORS kept the API's answer from the page, so whether it accepted the save is unknown" : "the application did not accept the save");
      }
      else if (edit && saved.length === 0) cover("lost-save", "the values the run typed are the ones the form held");
      if (saved.length > 0 && (await rejectionShown(ctx.page))) cover("lost-save", "the page showed an error after the save");
      else if (saved.length > 0) {
        await reload();
        const away = elsewhere();
        cover("lost-save", away ? `after the save, ${away}` : undefined);
        const reverted = away ? [] : await revertedFields(ctx.page, saved, edit?.text ?? "");
        if (reverted.length > 0) {
          const candidate = notSavedCandidate({ form, formLabel: formLabel(form, pageUrl), pageUrl, steps, reverted, writes });
          await reportChecked(candidate, savedVerifier(candidate, config.origin));
        }
      }
      // A form that adds a row: one Enter must add as many as one click on its button did.
      if (enter && !accepted) {
        skipRows(unreadSave ? "CORS kept the API's answer from the page, so whether it accepted the form's values is unknown" : "the application did not accept the form's values");
      }
      else if (enter && canonicalUrl(now) !== pageUrl) skipRows(`the form's submit leaves the page for ${routePattern(now)}`);
      if (enter && accepted && canonicalUrl(now) === pageUrl) {
        const buttonAdded = (await countText(ctx.page, enter.text)) - shownBefore;
        if (buttonAdded >= 1) {
          // The delete check adds its own rows with this form, after the crawl.
          if (reveal.length === 0 && !record.adder) record.adder = { fills: fills.map((fill) => ({ ...fill })), field: enter.field.locator, submit };
          enterChecks += 1;
          stop = await tryEnter(form, fills, enter, { added: buttonAdded, writes: writes.length });
          // A delete in a row must remove that row: checked on two rows the run adds itself.
          if (!checkOff("delete-row", config) && record.adder && firstOnRoute("delete")) {
            const spent = stop ?? budget();
            if (spent) cover("delete-row", `the run stopped first: ${spent}`);
            else {
              await deleteTargetCheck(ctx, config, pageUrl, record.adder, {
                onVerifiedCandidate: (candidate, verify) => reportChecked(candidate, verify),
                log: input.log,
                cover: (skipped) => cover("delete-row", skipped),
                count,
              });
              needsReload = true;
            }
          }
          if (stop) return stop;
        }
      }
    }
    return undefined;
  };

  // Keys that pages often bind to a shortcut, pressed with nothing focused, on a page that listens for keys. Once per page, in the desktop crawl.
  if (checks && needsReload) await reload();
  const shortcuts = checks && (await listensForKeys(ctx.page)) ? SHORTCUT_KEYS : [];
  for (const key of shortcuts) {
    stopped = budget();
    if (stopped) {
      if (key === shortcuts[0]) cover("shortcut-keys", `the run stopped first: ${stopped}`);
      return stopped;
    }
    if (needsReload) await reload();
    await ctx.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.()).catch(() => undefined);
    const press: BrowserAction = { kind: "press", value: key, description: `press "${key}"` };
    ctx.resetCapture();
    try {
      await performAction(ctx, press);
    } catch {
      untested(ctx.flushCapture(), "an action that did not complete");
      cover("shortcut-keys", `${press.description} could not be done`);
      continue;
    }
    count();
    await ctx.waitForQuietCapture(200, 1_000);
    const keyCapture = ctx.flushCapture();
    if (untested(keyCapture, press.description)) {
      cover("shortcut-keys", `${press.description} ${BLOCKED_WRITE}`);
      continue;
    }
    cover("shortcut-keys");
    const keyContext: DetectContext = { kind: "input", action: `Pressing ${key}` };
    await report(detect({ capture: keyCapture, pageUrl, origin: config.origin, steps: [...navigateSteps(pageUrl), press], context: keyContext, isLanding: false, ignore: config.ignore }), keyContext);
    await ctx.page.keyboard.press("Escape").catch(() => undefined);
    needsReload = true;
  }

  // A control the crawl leaves unclicked could have asked to confirm or changed what the browser stores:
  // the checks on clicks say it was left alone, not that the page had no such click.
  const unclicked = (reason: string) => {
    cover("dismissed-confirm", reason);
    cover("reload", reason);
  };

  // Menus first: open each one, try what appears in it, and close it with Escape.
  const opened = new Set<string>();
  for (const control of popupControls(record.buttons, input.targets ?? [], config.allowWrites)) {
    if (opened.size >= MAX_POPUPS_PER_PAGE) {
      unclicked(`the page's menus past the first ${MAX_POPUPS_PER_PAGE} were not opened`);
      break;
    }
    const key = `${viewport}:${control.via}:${locatorKey(control.locator)}`;
    if (input.popupsOpened?.has(key)) continue;
    input.popupsOpened?.add(key);
    opened.add(locatorKey(control.locator));
    stopped = budget();
    if (stopped) return stopped;
    if (needsReload) await reload();
    const open: BrowserAction =
      control.via === "click"
        ? { kind: "click", locator: control.locator, description: `click "${control.name}"` }
        : { kind: "hover", locator: control.locator, description: `hover "${control.name}"` };
    const before = await discover(ctx.page, config.origin);
    ctx.resetCapture();
    try {
      await performAction(ctx, open);
    } catch {
      untested(ctx.flushCapture(), "an action that did not complete");
      unclicked(`"${control.name}" could not be opened`);
      continue;
    }
    count();
    const openCapture = ctx.flushCapture();
    if (untested(openCapture, open.description)) continue;
    const openContext: DetectContext = control.via === "click" ? { kind: "click", elementName: control.name } : { kind: "input", action: `Hovering "${control.name}"` };
    await report(
      detect({ capture: openCapture, pageUrl, origin: config.origin, steps: [...navigateSteps(pageUrl), open], context: openContext, isLanding: false, ignore: config.ignore }),
      openContext,
    );
    if (canonicalUrl(ctx.page.url()) !== pageUrl) {
      needsReload = true;
      continue;
    }
    // What appeared: links that were hidden, and buttons that were not there.
    const after = await discover(ctx.page, config.origin);
    const shownLinks = after.links.filter((href) => after.linkVisible.get(href) && !before.linkVisible.get(href));
    const knownButtons = new Set(before.buttons.map((button) => locatorKey(button.locator)));
    const items = after.buttons.filter((button) => !knownButtons.has(locatorKey(button.locator)));
    input.log(`opened "${control.name}" on ${routePath(pageUrl)}: ${plural(shownLinks.length, "link")} and ${plural(items.length, "button")} appeared`);
    for (const href of shownLinks) {
      if (isSafeToFollow(href, after.linkText.get(href) ?? "", config.allowWrites)) input.onDestination?.(href, after.linkText.get(href) ?? "");
    }
    for (const item of items.filter((button) => Boolean(button.submitForm && button.submitForm.fields.length > 0))) {
      unclicked(`"${item.name}" submits a form with fields`);
    }
    const clickableItems = items.filter((button) => !(button.submitForm && button.submitForm.fields.length > 0));
    for (const item of clickableItems.filter((button) => !isSafeButton(button))) unclicked(leftButtonAlone(item));
    const safeItems = clickableItems.filter(isSafeButton);
    if (safeItems.length > MAX_MENU_ITEMS) unclicked(`the items past the first ${MAX_MENU_ITEMS} in "${control.name}" were not clicked`);
    for (const item of safeItems.slice(0, MAX_MENU_ITEMS)) {
      stopped = budget();
      if (stopped) return stopped;
      const click: BrowserAction = { kind: "click", locator: item.locator, description: `click "${item.name}"` };
      ctx.resetCapture();
      try {
        // The menu may have closed after the last item: open it again.
        if (!(await resolveLocator(ctx.page, item.locator).isVisible().catch(() => false))) await performAction(ctx, open);
        await performAction(ctx, click);
      } catch {
        untested(ctx.flushCapture(), "an action that did not complete");
        unclicked(`"${item.name}" could not be clicked`);
        continue;
      }
      count();
      const itemCapture = ctx.flushCapture();
      if (untested(itemCapture, click.description)) {
        await reload();
        continue;
      }
      if (await reportHeld(itemCapture, [...navigateSteps(pageUrl), open, click], item.name)) {
        await reload();
        continue;
      }
      const now = ctx.page.url();
      const navigatedAway = canonicalUrl(now) !== pageUrl && inScope(now, config.origin);
      const itemContext: DetectContext = navigatedAway ? { kind: "load", linkText: item.name, sourceUrl: pageUrl } : { kind: "click", elementName: item.name };
      await report(
        detect({
          capture: itemCapture,
          pageUrl: navigatedAway ? canonicalUrl(now) : pageUrl,
          origin: config.origin,
          steps: [...navigateSteps(pageUrl), open, click],
          context: itemContext,
          isLanding: false,
          ignore: config.ignore,
        }),
        itemContext,
      );
      if (canonicalUrl(now) !== pageUrl) {
        followed(itemCapture, now, item.name);
        await reload();
      }
    }
    await ctx.page.keyboard.press("Escape").catch(() => undefined);
    await ctx.page.mouse.move(0, 0).catch(() => undefined);
    await ctx.settle(500);
    untested(ctx.flushCapture(), "closing a menu");
  }

  const seenPageButtons = new Set<string>();
  const candidateButtons: Interactive[] = [];
  for (const button of record.buttons) {
    // A menu button was opened above, with what is in its menu.
    if (opened.has(locatorKey(button.locator))) continue;
    // Secondary submit buttons on a multi-field form (such as "Save draft") belong to the form and
    // would submit blank fields if clicked directly by the crawler; keep them for agent listing and policy.
    if (button.submitForm && button.submitForm.fields.length > 0) {
      unclicked(`"${button.name}" submits a form with fields`);
      continue;
    }
    const chromeKey = `button:${viewport}:${button.role}:${button.name}`;
    if (button.chrome && input.chromeTried?.has(chromeKey)) {
      unclicked(`site-wide "${button.name}" was already tried on another page`);
      continue;
    }
    const samePageKey = `${button.chrome ? "chrome" : "main"}:${button.role}:${button.name}`;
    if (seenPageButtons.has(samePageKey)) {
      unclicked(`another "${button.name}" button on this page was already clicked`);
      continue;
    }
    if (!isSafeButton(button)) {
      unclicked(leftButtonAlone(button));
      continue;
    }
    seenPageButtons.add(samePageKey);
    candidateButtons.push(button);
  }
  if (candidateButtons.length > MAX_BUTTONS_PER_PAGE) unclicked(`the page's buttons past the first ${MAX_BUTTONS_PER_PAGE} were not clicked`);
  for (const button of candidateButtons.slice(0, MAX_BUTTONS_PER_PAGE)) {
    stopped = budget();
    if (stopped) return stopped;
    if (needsReload) await reload();
    const action: BrowserAction = { kind: "click", locator: button.locator, description: `click "${button.name}"` };
    const stored = await storedBefore();
    const brokenBefore = checks && brokenReported < MAX_BROKEN_TEXT_PER_PAGE ? await brokenText(ctx.page) : undefined;
    ctx.resetCapture();
    try {
      await performAction(ctx, action);
    } catch {
      untested(ctx.flushCapture(), "an action that did not complete");
      unclicked(`"${button.name}" could not be clicked`);
      continue;
    }
    count();
    const clickCapture = ctx.flushCapture();
    if (untested(clickCapture, action.description)) continue;
    if (button.chrome) input.chromeTried?.add(`button:${viewport}:${button.role}:${button.name}`);
    if (await reportHeld(clickCapture, [...navigateSteps(pageUrl), action], button.name)) continue;
    const now = ctx.page.url();
    const navigatedAway = canonicalUrl(now) !== pageUrl && inScope(now, config.origin);
    // A click that navigates: what failed belongs to the destination's load, not to the click.
    const clickContext: DetectContext = navigatedAway ? { kind: "load", linkText: button.name, sourceUrl: pageUrl } : { kind: "click", elementName: button.name };
    await report(
      detect({
        capture: clickCapture,
        pageUrl: navigatedAway ? canonicalUrl(now) : pageUrl,
        origin: config.origin,
        steps: [...navigateSteps(pageUrl), action],
        context: clickContext,
        isLanding: false,
        ignore: config.ignore,
      }),
      clickContext,
    );
    if (brokenBefore && canonicalUrl(now) === pageUrl) await reportBroken(brokenBefore, [...navigateSteps(pageUrl), action], `clicking "${button.name}"`, "interaction");
    if (canonicalUrl(now) !== pageUrl) {
      followed(clickCapture, now, button.name);
      needsReload = true;
      continue;
    }
    // The click may have opened a dialog or a panel with a form, such as New project: fill it in.
    const revealed = (await discover(ctx.page, config.origin)).forms.find((form) => form.fields.length > 0 && !knownForms.has(formKey(form)));
    if (revealed && revealedForms < MAX_REVEALED_FORMS_PER_PAGE) {
      revealedForms += 1;
      knownForms.add(formKey(revealed));
      input.log(`"${button.name}" on ${routePath(pageUrl)} showed the ${formLabel(revealed, pageUrl)}`);
      needsReload = true;
      stopped = await tryForm(revealed, [action]);
      if (stopped) return stopped;
    } else if (revealed || (await modalOpen(ctx))) {
      // An open dialog covers the other buttons: start the next one from the page as it loads.
      needsReload = true;
      if (revealed) {
        // A form past the cap is one the run found and did not try: its checks say so.
        const reason = `the forms past the first ${MAX_REVEALED_FORMS_PER_PAGE} that a click opens were not tried`;
        for (const [check] of formChecks(revealed)) cover(check, reason);
        skipRows(reason);
        cover("lost-save", reason);
      } else cover("reload", `"${button.name}" opened a dialog, so the reload check did not compare what the browser stores`);
    } else {
      await reloadCheck(action, stored);
    }
  }

  if (record.selects.length > MAX_SELECTS_PER_PAGE) cover("reload", `the page's selects past the first ${MAX_SELECTS_PER_PAGE} were not changed`);
  for (const select of record.selects.slice(0, MAX_SELECTS_PER_PAGE)) {
    for (const option of select.options) {
      stopped = budget();
      if (stopped) return stopped;
      if (needsReload) await reload();
      const action: BrowserAction = { kind: "select", locator: select.locator, value: option, description: `select ${select.label} "${option}"` };
      const stored = await storedBefore();
      ctx.resetCapture();
      try {
        await performAction(ctx, action);
        await ctx.settle(1_000);
      } catch {
        untested(ctx.flushCapture(), "an action that did not complete");
        cover("reload", `${action.description} could not be done`);
        continue;
      }
      count();
      const selectCapture = ctx.flushCapture();
      if (untested(selectCapture, action.description)) continue;
      const selectContext: DetectContext = { kind: "select", label: select.label, option };
      await report(
        detect({
          capture: selectCapture,
          pageUrl,
          origin: config.origin,
          steps: [...navigateSteps(pageUrl), action],
          context: selectContext,
          isLanding: false,
          ignore: config.ignore,
        }),
        selectContext,
      );
      if (canonicalUrl(ctx.page.url()) !== pageUrl) needsReload = true;
      else await reloadCheck(action, stored);
    }
  }

  // Drag one item of a list onto another, as a user reorders it.
  const drag = checks ? dragStep(input.targets ?? []) : undefined;
  if (drag) {
    stopped = budget();
    if (stopped) {
      cover("drag", `the run stopped first: ${stopped}`);
      return stopped;
    }
    if (needsReload) await reload();
    ctx.resetCapture();
    try {
      await performAction(ctx, drag);
      count();
      await ctx.waitForQuietCapture(300, 1_500);
      const dragCapture = ctx.flushCapture();
      if (untested(dragCapture, drag.description)) cover("drag", `the drag ${BLOCKED_WRITE}`);
      else {
        cover("drag");
        const dragContext: DetectContext = { kind: "input", action: `Dragging ${drag.description.replace(/^drag /, "")}` };
        await report(detect({ capture: dragCapture, pageUrl, origin: config.origin, steps: [...navigateSteps(pageUrl), drag], context: dragContext, isLanding: false, ignore: config.ignore }), dragContext);
      }
    } catch {
      untested(ctx.flushCapture(), "an action that did not complete");
      cover("drag", `${drag.description} could not be done`);
    }
    needsReload = true;
  }

  // A form that is one button, such as Log out, does not use up the cap: it is handled below.
  const filled = record.forms.filter((candidate) => candidate.fields.length > 0);
  // A form past the cap is one the run found and did not try: its checks say so, not that the page had no such form.
  const pastCap = `the page's forms past the first ${MAX_FORMS_PER_PAGE} were not tried`;
  for (const form of filled.slice(MAX_FORMS_PER_PAGE)) {
    for (const [check] of formChecks(form)) cover(check, pastCap);
  }
  if (filled.length > MAX_FORMS_PER_PAGE) {
    skipRows(pastCap);
    cover("lost-save", pastCap);
  }
  for (const form of filled.slice(0, MAX_FORMS_PER_PAGE)) {
    // A form in a closed <details> shows after a click on its summary. A click above may have opened it,
    // so start from the page as it loads: the saved steps then open it too.
    const reveal: BrowserAction[] = form.opener ? [{ kind: "click", locator: form.opener, description: `click "${form.opener.name ?? "Details"}"` }] : [];
    if (form.opener) needsReload = true;
    stopped = await tryForm(form, reveal);
    if (stopped) return stopped;
  }

  // Single-line <input> controls outside a <form>, such as a search box or a quick-add field submitted with Enter.
  const standaloneInputs = (input.targets ?? []).filter(
    (target) =>
      target.editable &&
      target.inputType &&
      ENTER_TYPES.has(target.inputType) &&
      !(target.chrome && input.chromeTried?.has(`input:${viewport}:${target.inputType}:${target.name}`)),
  );
  if (standaloneInputs.length > MAX_STANDALONE_INPUTS_PER_PAGE) {
    unclicked(`the standalone text fields past the first ${MAX_STANDALONE_INPUTS_PER_PAGE} were not submitted`);
  }
  for (const target of standaloneInputs.slice(0, MAX_STANDALONE_INPUTS_PER_PAGE)) {
    const blockedKey = `standalone:${target.inputType}:${target.name}`;
    if (input.coverage.blockedForms.has(blockedKey)) {
      input.log(`skipped "${target.name}" on ${routePath(pageUrl)}: pressing Enter in it ${BLOCKED_WRITE} earlier in the run`);
      continue;
    }
    stopped = budget();
    if (stopped) return stopped;
    if (!isSafeToClick(target.name, config.allowWrites)) {
      unclicked(leftAlone(target.name));
      continue;
    }
    const value = syntheticValue({ name: target.name, label: target.name, type: target.inputType!, required: false }, config.runTag);
    if (value === undefined) continue;
    if (needsReload) await reload();
    const current = await listedAs(resolveLocator(ctx.page, target.locator));
    if (!current?.some((item) => item.kind === "target" && item.name === target.name)) {
      unclicked(`"${target.name}" was no longer on the page`);
      continue;
    }
    const fill: BrowserAction = { kind: "fill", locator: target.locator, value, description: `fill ${target.name} "${value}"` };
    const press = enterStep({ locator: target.locator, label: target.name, name: target.name });
    const stored = await storedBefore();
    const brokenBefore = checks && brokenReported < MAX_BROKEN_TEXT_PER_PAGE ? await brokenText(ctx.page) : undefined;
    ctx.resetCapture();
    try {
      await performAction(ctx, fill);
      count();
      stopped = budget();
      if (stopped) {
        untested(ctx.flushCapture(), "an action that did not complete");
        return stopped;
      }
      await performAction(ctx, press);
      count();
      await ctx.waitForQuietCapture(300, 1_500);
    } catch {
      untested(ctx.flushCapture(), "an action that did not complete");
      unclicked(`"${target.name}" could not be submitted with Enter`);
      needsReload = true;
      continue;
    }
    const enterCapture = ctx.flushCapture();
    if (untested(enterCapture, press.description)) {
      input.coverage.blockedForms.add(blockedKey);
      continue;
    }
    if (target.chrome) input.chromeTried?.add(`input:${viewport}:${target.inputType}:${target.name}`);
    const steps = [...navigateSteps(pageUrl), fill, press];
    input.signups?.submitted(steps, { accepted: submitAccepted(enterCapture, config.origin), signedIn: false });
    if (await reportHeld(enterCapture, steps, target.name)) continue;
    const now = ctx.page.url();
    const navigatedAway = canonicalUrl(now) !== pageUrl && inScope(now, config.origin);
    const enterContext: DetectContext = { kind: "input", action: `Pressing Enter in "${target.name}"`, submitted: true };
    await report(
      detect({
        capture: enterCapture,
        pageUrl: navigatedAway ? canonicalUrl(now) : pageUrl,
        origin: config.origin,
        steps,
        context: enterContext,
        isLanding: false,
        ignore: config.ignore,
      }),
      enterContext,
    );
    if (brokenBefore && canonicalUrl(now) === pageUrl) {
      await reportBroken(brokenBefore, steps, `pressing Enter in "${target.name}"`, "form");
    }
    submitted = true;
    submits.push({ steps, accepted: submitAccepted(enterCapture, config.origin) });
    if (canonicalUrl(now) !== pageUrl) {
      if (inScope(now, config.origin)) {
        const arrival: Arrival | undefined = namesRecord(now) ? { steps: [...steps.slice(0, -1), { ...press, lands: canonicalUrl(now) }] } : undefined;
        followed(enterCapture, now, press.description, true, arrival);
      }
      needsReload = true;
      continue;
    }
    await reloadCheck([fill, press], stored);
    needsReload = true;
  }

  // Controls that are one click: the forms a server-rendered app uses to archive a project or mark a
  // task done, and the buttons and boxes of a row that a form above added. Read the page again first.
  if (record.forms.some((form) => form.fields.length === 0) || submitted) {
    stopped = budget();
    if (stopped) return stopped;
    // As the page loads, not as the clicks above left it: a tab they chose may hide the new row.
    await reload();
    const now = await discover(ctx.page, config.origin);
    // A record that a form above created has a page of its own: follow the link to it.
    for (const href of now.links) {
      const text = now.linkText.get(href) ?? "";
      if (!submitted || record.links.includes(href) || !isSafeToFollow(href, text, config.allowWrites)) continue;
      // A replay submits the same form, loads this page again, and goes where the link with this name points there.
      const creator = namesRecord(href) ? creatorOf(submits, text) : undefined;
      const via = creator ? await linkTo(ctx.page, href) : undefined;
      input.onDestination?.(href, text, true, creator && via ? { steps: [...creator, ...openingSteps(pageUrl)], via } : undefined);
    }
    const seen = new Set<string>();
    const once = (key: string) => !seen.has(key) && Boolean(seen.add(key));
    const buttonForms = now.forms.filter((form) => form.fields.length === 0 && form.submitLocator?.name);
    for (const form of buttonForms) if (!isSafeForm(form, config.allowWrites)) unclicked(leftFormAlone(form));
    const oneButtonForms = buttonForms.filter((form) => isSafeForm(form, config.allowWrites));
    const skipped = oneButtonForms.filter((form) => form.stateChanging && !config.allowWrites);
    if (skipped.length > 0) {
      input.log(`skipped ${[...new Set(skipped.map((form) => `"${form.submitLocator?.name}"`))].join(", ")} on ${routePath(pageUrl)} (use --allow-writes to submit state-changing forms)`);
      for (const form of skipped) unclicked(`does not submit "${form.submitLocator?.name}" without --allow-writes`);
    }
    const atLoad = new Set(record.buttons.map((button) => locatorKey(button.locator)));
    const addedButtons = submitted ? now.buttons.filter((button) => !atLoad.has(locatorKey(button.locator))) : [];
    for (const button of addedButtons) {
      if (button.submitForm && button.submitForm.fields.length > 0) unclicked(`"${button.name}" submits a form with fields`);
    }
    const newButtons = addedButtons.filter((button) => !(button.submitForm && button.submitForm.fields.length > 0));
    for (const button of newButtons) if (!isSafeButton(button)) unclicked(leftButtonAlone(button));
    const controls: Array<{ name: string; locator: Locator }> = [
      // The same action on every row of a list is tried once.
      ...oneButtonForms
        .filter((form) => !skipped.includes(form) && once(`${form.method} ${actionPattern(form.action)} ${form.submitLocator?.name}`))
        .map((form) => ({ name: form.submitLocator?.name ?? "", locator: form.submitLocator ?? {} })),
      ...newButtons
        .filter((button) => isSafeButton(button) && once(`${button.role} ${button.name}`))
        .map((button) => ({ name: button.name, locator: button.locator })),
    ]
      // What changes the page most goes last: Archive after Mark done.
      .sort((a, b) => Number(DESTRUCTIVE.test(a.name)) - Number(DESTRUCTIVE.test(b.name)));
    if (controls.length > MAX_ROW_CONTROLS_PER_PAGE) unclicked(`the one-click controls past the first ${MAX_ROW_CONTROLS_PER_PAGE} were not clicked`);
    for (const control of controls.slice(0, MAX_ROW_CONTROLS_PER_PAGE)) {
      stopped = budget();
      if (stopped) return stopped;
      if (needsReload) await reload();
      // An earlier click may have changed the page: the control must still be there, under the same name.
      const locator = await currentLocator(ctx, control.locator);
      if (!locator) continue;
      const action: BrowserAction = { kind: "click", locator, description: `click "${control.name}"` };
      ctx.resetCapture();
      try {
        await performAction(ctx, action);
      } catch {
        untested(ctx.flushCapture(), "an action that did not complete");
        needsReload = true;
        unclicked(`"${control.name}" could not be clicked`);
        continue;
      }
      count();
      const clickCapture = ctx.flushCapture();
      if (untested(clickCapture, action.description)) continue;
      if (await reportHeld(clickCapture, [...navigateSteps(pageUrl), action], control.name)) continue;
      const after = ctx.page.url();
      const navigatedAway = canonicalUrl(after) !== pageUrl && inScope(after, config.origin);
      const clickContext: DetectContext = navigatedAway ? { kind: "load", linkText: control.name, sourceUrl: pageUrl } : { kind: "click", elementName: control.name };
      await report(
        detect({
          capture: clickCapture,
          pageUrl: navigatedAway ? canonicalUrl(after) : pageUrl,
          origin: config.origin,
          steps: [...navigateSteps(pageUrl), action],
          context: clickContext,
          isLanding: false,
          ignore: config.ignore,
        }),
        clickContext,
      );
      if (navigatedAway) followed(clickCapture, after, control.name);
      needsReload = true;
    }
  }
  return undefined;
}

/**
 * The checks that read a form's submits because of its fields, each with the variant whose submit
 * it reads. The Enter and lost-save checks decide on the page whether a form is theirs.
 */
function formChecks(form: FormRecord): Array<[CheckId, string]> {
  const has = (test: (field: FormRecord["fields"][number]) => boolean) => form.fields.some(test);
  return [
    ...(has((field) => field.type === "file") ? [["upload-type", "valid"] as [CheckId, string]] : []),
    ...(has(isEmailField) ? [["apostrophe-email", "apostrophe"] as [CheckId, string]] : []),
    ...(has(isDateTextField) ? [["impossible-date", "impossible-date"] as [CheckId, string]] : []),
  ];
}

/**
 * The controls of a page whose load sent a blocked write are not tried: what they would show comes
 * from a page the block broke, and no replay, which loads it again, could confirm it. With `checks`,
 * the crawler's checks say why they did not run there.
 */
export function untriedControls(coverage: Coverage, url: string, log: (message: string) => void, checks: boolean): void {
  const reason = `its controls were not tried: loading the page ${BLOCKED_WRITE}`;
  log(`not tested: the controls of ${routePath(url)}: loading the page ${BLOCKED_WRITE}`);
  if (checks) for (const check of Object.keys(CHECKS) as CheckId[]) coverage.record(check, url, reason);
}

/**
 * What tells one form from another on any page: its fields and its button. A form with no action of
 * its own, as a script submits, has the address of each page it is on, so the address stays out.
 */
function shapeKey(form: FormRecord): string {
  return `${form.method} ${form.fields.map((field) => field.name).join(",")} ${form.submitLocator?.name ?? ""}`;
}

/** What tells one form of a page from another: where it goes, its fields, and its button. */
function formKey(form: FormRecord): string {
  return `${form.method} ${actionPattern(form.action)} ${form.fields.map((field) => field.name).join(",")} ${form.submitLocator?.name ?? ""}`;
}

/** Whether a modal dialog is open. It covers the rest of the page. */
async function modalOpen(ctx: SessionContext): Promise<boolean> {
  return ctx.page
    .evaluate(() =>
      Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')).some((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }),
    )
    .catch(() => false);
}

/** A form's action without identifiers, so the Mark done forms of every row count as one. */
function actionPattern(action: string): string {
  try {
    return routePattern(action);
  } catch {
    return action;
  }
}

/** Whether the <details> that a summary belongs to is open. True when the summary cannot be read, so nothing is clicked. */
async function detailsOpen(ctx: SessionContext, opener: Locator): Promise<boolean> {
  if (!opener.css) return true;
  return ctx.page
    .locator(opener.css)
    .first()
    .evaluate((summary) => (summary.parentElement as HTMLDetailsElement | null)?.open !== false)
    .catch(() => true);
}

/**
 * The locator of a control as the page is now: its selector when the element there still has the
 * name, its role and name otherwise, or undefined when the control is gone.
 */
async function currentLocator(ctx: SessionContext, locator: Locator): Promise<Locator | undefined> {
  const name = locator.name ?? "";
  if (locator.css) {
    const listed = await listedAs(ctx.page.locator(locator.css).filter({ visible: true }).first());
    if (listed?.some((item) => (item.kind === "button" || item.kind === "submit") && item.name === name)) return locator;
  }
  if (!locator.role || !name) return undefined;
  const byName: Locator = { role: locator.role, name };
  const found = await resolveLocator(ctx.page, byName).count().catch(() => 0);
  return found > 0 ? byName : undefined;
}
