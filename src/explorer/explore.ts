import path from "node:path";
import type { Request, Route } from "playwright";
import { SETTLE_MS, type BrowserSession, type SessionContext, type StorageSnapshot } from "../browser/session.js";
import { linkTo, navigate, performAction, resolveLocator } from "../browser/actions.js";
import { detect, type DetectContext } from "../detectors/index.js";
import { canonicalUrl, inScope, isWriteMethod, namesRecord, NO_LIMIT, routePath, routePattern } from "../core/scope.js";
import { HELD_AFTER_DISMISS, type A11yViolation, type BrowserAction, type Candidate, type Capture, type FormRecord, type InputTarget, type Interactive, type Locator, type PageRecord, type TestConfig, type Viewport } from "../core/types.js";
import { detectA11y } from "../detectors/a11y.js";
import { detectResponsive } from "../detectors/responsive.js";
import { Signups, submitAccepted, submitWrites, writeRateLimited } from "../findings/identity.js";
import type { ReproduceOptions, Verifier } from "../findings/reproduce.js";
import { discover } from "./discover.js";
import { deleteTargetCheck } from "./deletes.js";
import { responsiveVerifier } from "./mobile.js";
import { APOSTROPHE_ADDRESS_ONLY, applicableVariants, fillActions, formLabel, isEmailField, submitAction } from "./forms.js";
import { duplicateSignupCandidate, genericDuplicateMessage, brokenText, brokenTextCandidate, IMPOSSIBLE_DATE, escapedCandidate, escapedCounts, escapedValues, newMatches, refusedEmailCandidate, listensForKeys, refusedUploadCandidate, refusesAllowedType, rejectionTexts, rolledBefore, rolledDate, rolledDateCandidate, SHORTCUT_KEYS, shownMatches, uploadActions, type Shown } from "./contentchecks.js";
import { DESTRUCTIVE, isSafeToClick, isSafeToFollow, priorityOf } from "./priority.js";
import { checkVerifier, countText, dismissedCandidate, type EnterProbe, dragStep, heldWrites, editProbe, enterCandidate, enterProbe, enterStep, notSavedCandidate, rejectionShown, reloadStep, revertedFields, savedFields, savedVerifier } from "./statechecks.js";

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
  onPage(page: PageRecord): void;
  /** `replay` is what a replay of the candidate may need from the context that saw it. */
  onCandidate(candidate: Candidate, context: DetectContext, replay?: ReproduceOptions): Promise<string[]>;
  /** The addresses the run has registered. The crawl adds the ones its own forms register. */
  signups?: Signups;
  /** For a candidate with a check of its own. `replay` is as for onCandidate. */
  onVerifiedCandidate?(candidate: Candidate, verify: Verifier, replay?: ReproduceOptions): Promise<string[]>;
  onAccessibility?(violations: A11yViolation[]): void;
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
    queue.push({ url: key, depth, priority: priorityOf(key, depth, fromNav), order: order++, source, linkText, ...(created ? { created } : {}), ...(created && arrival ? { arrival } : {}) });
  };

  const budget = (): string | undefined => {
    const external = hooks.shouldStop();
    if (external) return external;
    if (interactions >= config.maxActions) return `reached the limit of ${config.maxActions} actions`;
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

  try {
    while (queue.length > 0) {
      if (pages.length >= config.maxPages) {
        stopped = `reached the limit of ${config.maxPages} pages`;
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
      const nav = await navigate(ctx, item.url);
      const capture = ctx.flushCapture();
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
      record.screenshot = await ctx.screenshot(path.join(artifactDir, "screenshots", `page-${pages.length}.png`));
      hooks.onPage(record);
      if (loadable && config.a11y && hooks.onAccessibility && pages.length <= MAX_A11Y_PAGES) {
        hooks.onAccessibility(await detectA11y(ctx.page, item.url, viewport));
      }
      if (loadable && viewport === "mobile" && hooks.onVerifiedCandidate) {
        for (const candidate of await detectResponsive(ctx.page, item.url)) {
          record.findingIds.push(...(await hooks.onVerifiedCandidate(candidate, responsiveVerifier(candidate))));
        }
        ctx.resetCapture();
        await navigate(ctx, item.url);
        ctx.flushCapture();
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
        record.findingIds.push(...(await hooks.onCandidate(candidate, loadContext, await replayOptions(ctx, account))));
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

      stopped = await interactWithPage({
        ctx,
        record,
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
        signups,
        checkedOnce,
        account,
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
  /** The addresses the run has registered. A form that registers one is noted here. */
  signups?: Signups;
  /** Checks that run once per route pattern in the whole run, by key: the delete check, the second signup. */
  checkedOnce?: Set<string>;
  /** The account the context is signed in to. A signup form that the page submits sets it. */
  account?: Account;
}

interface PopupControl {
  name: string;
  locator: Locator;
  via: "click" | "hover";
}

/** The controls that open a menu, a popup, or a hover card: declared with ARIA, or with their own hover handler. */
export function popupControls(buttons: Interactive[], targets: InputTarget[], allowWrites: boolean): PopupControl[] {
  return [
    ...buttons.filter((button) => button.popup && isSafeToClick(button.name, allowWrites)).map((button) => ({ name: button.name, locator: button.locator, via: "click" as const })),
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
  const count = () => {
    input.countInteraction();
    record.interactions += 1;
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
  const reload = async () => {
    ctx.resetCapture();
    await navigate(ctx, pageUrl);
    ctx.flushCapture();
    needsReload = false;
  };

  // The state checks run once per page, in the desktop crawl.
  const checks = input.onVerifiedCandidate;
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
    if (!capture.network.some((event) => event.failure === HELD_AFTER_DISMISS)) return false;
    const held = heldWrites(capture);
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
  const reloadCheck = async (action: BrowserAction, before: StorageSnapshot | undefined): Promise<void> => {
    if (!before || (await ctx.storedState()) === before.key) return;
    stateReloads += 1;
    ctx.resetCapture();
    const navigation = await navigate(ctx, pageUrl);
    const capture = ctx.flushCapture();
    needsReload = false;
    const loadContext: DetectContext = { kind: "load" };
    const found = detect({ capture, pageUrl, origin: config.origin, steps: [...navigateSteps(pageUrl), action, reloadStep(pageUrl)], context: loadContext, navigation, isLanding: false, ignore: config.ignore })
      .filter((candidate) => !input.loadSignatures?.has(candidate.signature))
      .map((candidate) => ({ ...candidate, description: `${candidate.description} It shows only on a visit after "${action.description}": the page loads without it before.` }));
    if (found.length === 0) return;
    input.log(`a reload of ${routePath(pageUrl)} after ${action.description} shows ${found.length} new failure${found.length === 1 ? "" : "s"}`);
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
      if (stop) return stop;
      try {
        await performAction(ctx, fill);
        count();
      } catch {
        needsReload = true;
        return undefined;
      }
    }
    const before = await countText(ctx.page, probe.text);
    const press = enterStep(probe.field);
    ctx.resetCapture();
    try {
      await performAction(ctx, press);
    } catch {
      ctx.flushCapture();
      needsReload = true;
      return undefined;
    }
    count();
    await ctx.waitForQuietCapture(300, 1_500);
    const capture = ctx.flushCapture();
    needsReload = true;
    const steps = [...navigateSteps(pageUrl), ...fills, press];
    const pressContext: DetectContext = { kind: "input", action: `Pressing Enter in ${probe.field.label || probe.field.name || "a field"}` };
    await report(detect({ capture, pageUrl, origin: config.origin, steps, context: pressContext, isLanding: false, ignore: config.ignore }), pressContext);
    if (canonicalUrl(ctx.page.url()) !== pageUrl) return undefined;
    const enterAdded = (await countText(ctx.page, probe.text)) - before;
    const writes = submitWrites(capture, (url) => inScope(url, config.origin));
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
    const canSubmit = Boolean(form.submitLocator) && (!form.stateChanging || config.allowWrites);
    const variants = canSubmit ? applicableVariants(form) : applicableVariants(form).slice(0, 1);
    // The steps of a submit of the valid values that the application accepted. A finding of another
    // variant starts with them, so each replay begins from the same saved values.
    let validSteps: BrowserAction[] | undefined;
    let duplicateTried = false;
    /** What the browser stores before a submit, when the form has a password: a signup may sign the visitor in, and its cookies or local storage then change. */
    const storedBeforeSubmit = async () => (input.signups && form.fields.some((field) => field.type === "password") ? ctx.storedState() : undefined);
    /**
     * Record a submit with the run's signups. A signup the application accepted cannot register the
     * same address again in a replay, so its step is marked, and what the crawl finds from here on is
     * found signed in to that account.
     */
    const recordSignup = async (steps: BrowserAction[], accepted: boolean, before: string | undefined) => {
      const signedUp = input.signups?.submitted(steps, { accepted, signedIn: before !== undefined && (await ctx.storedState()) !== before });
      if (signedUp && input.account) input.account.setup = signedUp;
    };
    /**
     * Load the page again, fill the form with `fills`, submit it, and wait for the application's
     * answer: a response to every request the submit sent to the application, including one the page
     * sends only after an earlier one is answered, up to `ms` in all. What the page shows while a
     * request is in flight, such as "Checking…", is the form at work, not its answer. With
     * `failWrites`, the state-changing requests get a 500 from the browser and never reach the
     * application: the control for what the page shows when a request fails. Returns what the page
     * then shows as a refusal that it did not show before the submit, and the steps after the load.
     * Undefined, after a log line, when the form is not there again or could not be submitted.
     */
    const submitOnce = async (fills: BrowserAction[], options: { failWrites?: boolean; ms?: number } = {}) => {
      const label = formLabel(form, pageUrl);
      const stop = budget();
      if (stop) {
        input.log(`the ${label} on ${routePath(pageUrl)} was not submitted again: ${stop}`);
        return undefined;
      }
      await reload();
      needsReload = true;
      if (canonicalUrl(ctx.page.url()) !== pageUrl) {
        input.log(`the ${label} is not on ${routePath(pageUrl)} again: a reload leads to ${routePath(ctx.page.url())}`);
        return undefined;
      }
      const open = form.opener ? await detailsOpen(ctx, form.opener) : false;
      const steps = [...(open ? [] : reveal), ...fills, submitAction(form)];
      const shownBefore = new Set(await rejectionTexts(ctx.page));
      const before = await storedBeforeSubmit();
      // The requests to the application the page sends from here on: a fetch, an XHR, or a page load.
      const sent: Request[] = [];
      const done = new Set<Request>();
      const onRequest = (request: Request) => {
        if (["fetch", "xhr", "document"].includes(request.resourceType()) && inScope(request.url(), config.origin)) sent.push(request);
      };
      const isWrite = (request: Request) => isWriteMethod(request.method()) && inScope(request.url(), config.origin);
      const fail = (route: Route) => (isWrite(route.request()) ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.fallback());
      ctx.page.on("request", onRequest);
      if (options.failWrites) await ctx.page.route("**/*", fail);
      try {
        ctx.resetCapture();
        // One interaction, as a second submit of values the crawl already typed always was.
        for (const step of steps) await performAction(ctx, step);
        count();
        // Without `ms`, the answer is waited for as long as a submit waits for its page to settle.
        const deadline = Date.now() + (options.ms ?? SETTLE_MS);
        const answered = (request: Request) =>
          request
            .response()
            .then((response) => response?.finished())
            .catch(() => undefined)
            .then(() => {
              done.add(request);
            });
        for (;;) {
          const left = deadline - Date.now();
          if (left <= 0) break;
          const pending = sent.filter((request) => !done.has(request));
          if (pending.length > 0) {
            await Promise.race([Promise.all(pending.map(answered)), new Promise((resolve) => setTimeout(resolve, left).unref())]);
            continue;
          }
          // Every request so far has its answer. One the page sends on that answer starts within
          // the quiet window the crawl waits for after any input.
          await ctx.waitForQuietCapture(300, Math.min(left, 1_500));
          if (sent.every((request) => done.has(request))) break;
        }
        // The page shows its answer once it has the response.
        if (sent.length > 0) await ctx.settle(1_500);
      } catch {
        input.log(`the ${label} on ${routePath(pageUrl)} could not be filled and submitted again`);
        return undefined;
      } finally {
        ctx.page.off("request", onRequest);
        if (options.failWrites) await ctx.page.unroute("**/*", fail).catch(() => undefined);
      }
      const capture = ctx.flushCapture();
      const unanswered = sent.filter((request) => !done.has(request)).length;
      const writes = submitWrites(capture, (url) => inScope(url, config.origin));
      const accepted = submitAccepted(capture, (url) => inScope(url, config.origin));
      if (!options.failWrites) await recordSignup([...navigateSteps(pageUrl), ...steps], accepted, before);
      const stayed = canonicalUrl(ctx.page.url()) === pageUrl;
      const answers = writes.map((event) => event.status ?? 0);
      return {
        steps,
        capture,
        accepted,
        /** What the page shows as a refusal now and did not before the submit. Nothing when the submit left the page. */
        messages: stayed ? (await rejectionTexts(ctx.page)).filter((text) => !shownBefore.has(text)) : [],
        /** The page refused the values itself: the submit sent the application nothing at all. */
        refusedByPage: sent.length === 0,
        /** The application answered every write with a 4xx: it refused the input rather than failed on it. A 429 is a rate limit. */
        refusedInput: unanswered === 0 && answers.length > 0 && answers.every((status) => status >= 400 && status < 500 && status !== 429),
        /** The application answered every write, with a 4xx or a 5xx. */
        refused: unanswered === 0 && answers.length > 0 && answers.every((status) => status >= 400),
        writes,
      };
    };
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
      const stateful = Boolean(checks) && config.allowWrites && ready && canSubmit && variant.name === "valid" && reveal.length === 0;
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
        ctx.flushCapture();
        needsReload = true;
        if (stop) return stop;
        continue;
      }
      if (!canSubmit) {
        ctx.flushCapture();
        needsReload = true;
        input.log(`skipped submitting the ${formLabel(form, pageUrl)} on ${routePath(pageUrl)} (use --allow-writes to submit state-changing forms)`);
        break;
      }
      stop = budget();
      if (stop) {
        ctx.flushCapture();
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
        ctx.flushCapture();
        needsReload = true;
        continue;
      }
      count();
      submitted = true;
      const submitCapture = ctx.flushCapture();
      const accepted = submitAccepted(submitCapture, (url) => inScope(url, config.origin));
      submits.push({ steps, accepted });
      await recordSignup(steps, accepted, before);
      const submitContext: DetectContext = { kind: "submit", formLabel: formLabel(form, pageUrl), variant: variant.label, variantName: variant.name, formIndex: form.index };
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
        if (variant.name === "impossible-date" && accepted && !(await rejectionShown(ctx.page))) {
          const rolled = await rolledDate(ctx.page, content.rolled);
          const field = form.fields.find((candidate) => fills.some((fill) => fill.locator === candidate.locator && fill.value === IMPOSSIBLE_DATE));
          if (rolled && field) {
            input.log(`the ${label} on ${routePath(pageUrl)} saved ${IMPOSSIBLE_DATE} as ${rolled.match}`);
            await reportChecked(rolledDateCandidate({ formLabel: label, pageUrl: shownUrl, steps, field: field.label || field.name || "the date", shown: rolled }));
          }
        }
        // An image refused with a message that names its own type as allowed.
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
      // apostrophe values also change the name and the password, so the form is submitted once more
      // with the valid values and only the address changed: refused then, the address is the cause.
      const address = fills.find((fill) => fill.kind === "fill" && form.fields.some((field) => field.locator === fill.locator && isEmailField(field)))?.value;
      if (content && variant.name === "apostrophe" && validSteps && !accepted && address?.includes("'")) {
        const label = formLabel(form, pageUrl);
        // A form whose valid values registered a new address makes accounts. One that accepted an
        // address the run had registered already signs in to it, and rightly refuses one it does not know.
        if (!validSteps.some((step) => step.kind === "fill" && step.unique)) {
          input.log(`the ${label} on ${routePath(pageUrl)} refused ${address}, but its valid values registered no new address, as a sign-in form's do; not checked`);
        } else if (submitWrites(submitCapture, () => true).some((event) => (event.status ?? 0) >= 500 || event.failure !== undefined)) {
          input.log(`the ${label} on ${routePath(pageUrl)} failed on ${address} rather than refused it; the failure is reported on its own`);
        } else {
          const isolated = fillActions(form, APOSTROPHE_ADDRESS_ONLY, config.runTag ? `${config.runTag}2` : undefined);
          const alone = isolated.find((fill) => form.fields.some((field) => field.locator === fill.locator && isEmailField(field)))?.value ?? address;
          const control = await submitOnce(isolated);
          const message = control?.messages[0];
          if (!control) {
            // Logged by submitOnce.
          } else if (control.accepted) {
            input.log(`the ${label} on ${routePath(pageUrl)} accepted ${alone} with the valid values: its refusal of the apostrophe values was about another field`);
          } else if (!control.refusedByPage && !control.refusedInput) {
            const answers = control.writes.map((event) => event.status ?? event.failure ?? "no answer").join(", ") || "no answer";
            const failed = control.writes.some((event) => (event.status ?? 0) >= 500 || event.failure !== undefined);
            input.log(`the ${label} on ${routePath(pageUrl)} did not refuse ${alone} as input (${answers}); not checked${failed ? ". The failure of this control submit is not reported" : ""}`);
          } else if (!message) {
            input.log(`the ${label} on ${routePath(pageUrl)} refused ${alone} without a message on the page; not reported`);
          } else {
            input.log(`the ${label} on ${routePath(pageUrl)} refused ${alone}`);
            await reportChecked(refusedEmailCandidate({ formLabel: label, pageUrl, steps: [...navigateSteps(pageUrl), ...control.steps], address: alone, message }));
          }
        }
      }
      // A signup that registered a new address: the same values again must say the address is taken.
      const registered = fills.find((fill) => fill.kind === "fill" && fill.unique)?.value;
      if (checks && variant.name === "valid" && accepted && registered && form.fields.some((field) => field.type === "password") && !duplicateTried && firstOnRoute("duplicate-signup")) {
        duplicateTried = true;
        const where = `a second signup with ${registered} on ${routePath(pageUrl)}`;
        const again = fills.map((fill) => ({ ...fill }));
        // A check for a taken address can be slow, so the answer is waited for up to 6 seconds.
        const second = await submitOnce(again, { ms: 6_000 });
        const message = second?.messages[0];
        if (!second) {
          // Logged by submitOnce.
        } else if (writeRateLimited(second.capture)) {
          // A second signup the application turned away for coming too fast (429) is right to fail.
          input.log(`${where} was rate limited; not a finding`);
        } else if (!second.refused) {
          const answers = second.writes.map((event) => event.status ?? event.failure ?? "no answer").join(", ");
          input.log(`${where} ${second.refusedByPage ? "sent the application nothing" : `was not refused by the application (${answers || "no answer"})`}; not checked`);
        } else if (!message) {
          input.log(`${where} was refused without a message on the page; not checked`);
        } else {
          // The control: the same submit answered with a 500. A page that shows the same message for
          // both answers the taken address as it answers any failure.
          const failed = await submitOnce(again, { failWrites: true });
          const generic = failed ? genericDuplicateMessage(second.messages, failed.messages) : undefined;
          if (failed && failed.messages.length === 0) input.log(`${where} shows "${message}", and the page shows nothing when the request fails, to compare it with; not checked`);
          else if (failed && !generic) input.log(`${where} shows "${message}", which the page does not show when the request fails; not a finding`);
          if (generic) {
            input.log(`${where} shows "${generic}", as for a request that fails`);
            const candidate = duplicateSignupCandidate({ formLabel: formLabel(form, pageUrl), pageUrl, steps: [...steps, reloadStep(pageUrl), ...second.steps], address: registered, message: generic });
            // A replay whose second signup was rate limited proves nothing either.
            const base = checkVerifier(candidate);
            const verify: Verifier = Object.assign(
              async (...args: Parameters<Verifier>) => (writeRateLimited(args[0]) ? false : base(...args)),
              { beforeLast: base.beforeLast },
            );
            await reportChecked(candidate, verify);
          }
        }
        needsReload = true;
      }
      if (variant.name === "valid" && accepted) validSteps = [...steps];
      // Where a submit leads is often the page of the record it created. A replay that submits the
      // same form ends on the page of its own record.
      if (canonicalUrl(now) !== pageUrl && inScope(now, config.origin)) {
        const arrival: Arrival | undefined = namesRecord(now) ? { steps: [...steps.slice(0, -1), { ...submit, lands: canonicalUrl(now) }] } : undefined;
        input.onDestination?.(now, submit.description, true, arrival);
      }
      needsReload = true;
      const writes = submitWrites(submitCapture, (url) => inScope(url, config.origin));
      // A form that edits a record: what it saved must be there on the next visit.
      const saved = edit && accepted ? savedFields(form, fills, edit) : [];
      if (saved.length > 0 && !(await rejectionShown(ctx.page))) {
        await reload();
        const reverted = canonicalUrl(ctx.page.url()) === pageUrl ? await revertedFields(ctx.page, saved, edit?.text ?? "") : [];
        if (reverted.length > 0) {
          const candidate = notSavedCandidate({ form, formLabel: formLabel(form, pageUrl), pageUrl, steps, reverted, writes });
          await reportChecked(candidate, savedVerifier(candidate, config.origin));
        }
      }
      // A form that adds a row: one Enter must add as many as one click on its button did.
      if (enter && accepted && canonicalUrl(now) === pageUrl) {
        const buttonAdded = (await countText(ctx.page, enter.text)) - shownBefore;
        if (buttonAdded >= 1) {
          // The delete check adds its own rows with this form, after the crawl.
          if (reveal.length === 0 && !record.adder) record.adder = { fills: fills.map((fill) => ({ ...fill })), field: enter.field.locator, submit };
          enterChecks += 1;
          stop = await tryEnter(form, fills, enter, { added: buttonAdded, writes: writes.length });
          if (stop) return stop;
          // A delete in a row must remove that row: checked on two rows the run adds itself.
          if (config.allowDeletes && record.adder && !budget() && firstOnRoute("delete")) {
            await deleteTargetCheck(ctx, config, pageUrl, record.adder, { onVerifiedCandidate: (candidate, verify) => reportChecked(candidate, verify), log: input.log, count });
            needsReload = true;
          }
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
    if (stopped) return stopped;
    if (needsReload) await reload();
    await ctx.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.()).catch(() => undefined);
    const press: BrowserAction = { kind: "press", value: key, description: `press "${key}"` };
    ctx.resetCapture();
    try {
      await performAction(ctx, press);
    } catch {
      ctx.flushCapture();
      continue;
    }
    count();
    await ctx.waitForQuietCapture(200, 1_000);
    const keyCapture = ctx.flushCapture();
    const keyContext: DetectContext = { kind: "input", action: `Pressing ${key}` };
    await report(detect({ capture: keyCapture, pageUrl, origin: config.origin, steps: [...navigateSteps(pageUrl), press], context: keyContext, isLanding: false, ignore: config.ignore }), keyContext);
    await ctx.page.keyboard.press("Escape").catch(() => undefined);
    needsReload = true;
  }

  // Menus first: open each one, try what appears in it, and close it with Escape.
  const opened = new Set<string>();
  for (const control of popupControls(record.buttons, input.targets ?? [], config.allowWrites)) {
    if (opened.size >= MAX_POPUPS_PER_PAGE) break;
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
      ctx.flushCapture();
      continue;
    }
    count();
    const openCapture = ctx.flushCapture();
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
    input.log(`opened "${control.name}" on ${routePath(pageUrl)}: ${shownLinks.length} links and ${items.length} buttons appeared`);
    for (const href of shownLinks) {
      if (isSafeToFollow(href, after.linkText.get(href) ?? "", config.allowWrites)) input.onDestination?.(href, after.linkText.get(href) ?? "");
    }
    for (const item of items.filter((button) => isSafeToClick(button.name, config.allowWrites)).slice(0, MAX_MENU_ITEMS)) {
      stopped = budget();
      if (stopped) return stopped;
      const click: BrowserAction = { kind: "click", locator: item.locator, description: `click "${item.name}"` };
      ctx.resetCapture();
      try {
        // The menu may have closed after the last item: open it again.
        if (!(await resolveLocator(ctx.page, item.locator).isVisible().catch(() => false))) await performAction(ctx, open);
        await performAction(ctx, click);
      } catch {
        ctx.flushCapture();
        continue;
      }
      count();
      const itemCapture = ctx.flushCapture();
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
        if (inScope(now, config.origin)) input.onDestination?.(now, item.name);
        await reload();
      }
    }
    await ctx.page.keyboard.press("Escape").catch(() => undefined);
    await ctx.page.mouse.move(0, 0).catch(() => undefined);
    await ctx.settle(500);
    ctx.flushCapture();
  }

  for (const button of record.buttons.slice(0, MAX_BUTTONS_PER_PAGE)) {
    stopped = budget();
    if (stopped) return stopped;
    if (!isSafeToClick(button.name, config.allowWrites)) continue;
    // A menu button was opened above, with what is in its menu.
    if (opened.has(locatorKey(button.locator))) continue;
    if (needsReload) await reload();
    const action: BrowserAction = { kind: "click", locator: button.locator, description: `click "${button.name}"` };
    const stored = await storedBefore();
    const brokenBefore = checks && brokenReported < MAX_BROKEN_TEXT_PER_PAGE ? await brokenText(ctx.page) : undefined;
    ctx.resetCapture();
    try {
      await performAction(ctx, action);
    } catch {
      ctx.flushCapture();
      continue;
    }
    count();
    const clickCapture = ctx.flushCapture();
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
      if (inScope(now, config.origin)) input.onDestination?.(now, button.name);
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
    } else {
      await reloadCheck(action, stored);
    }
  }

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
        ctx.flushCapture();
        continue;
      }
      count();
      const selectCapture = ctx.flushCapture();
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
    if (stopped) return stopped;
    if (needsReload) await reload();
    ctx.resetCapture();
    try {
      await performAction(ctx, drag);
      count();
      await ctx.waitForQuietCapture(300, 1_500);
      const dragCapture = ctx.flushCapture();
      const dragContext: DetectContext = { kind: "input", action: `Dragging ${drag.description.replace(/^drag /, "")}` };
      await report(detect({ capture: dragCapture, pageUrl, origin: config.origin, steps: [...navigateSteps(pageUrl), drag], context: dragContext, isLanding: false, ignore: config.ignore }), dragContext);
    } catch {
      ctx.flushCapture();
    }
    needsReload = true;
  }

  // A form that is one button, such as Log out, does not use up the cap: it is handled below.
  for (const form of record.forms.filter((candidate) => candidate.fields.length > 0).slice(0, MAX_FORMS_PER_PAGE)) {
    // A form in a closed <details> shows after a click on its summary. A click above may have opened it,
    // so start from the page as it loads: the saved steps then open it too.
    const reveal: BrowserAction[] = form.opener ? [{ kind: "click", locator: form.opener, description: `click "${form.opener.name ?? "Details"}"` }] : [];
    if (form.opener) needsReload = true;
    stopped = await tryForm(form, reveal);
    if (stopped) return stopped;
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
    const oneButtonForms = now.forms.filter((form) => form.fields.length === 0 && form.submitLocator?.name && isSafeToClick(form.submitLocator.name, config.allowWrites));
    const skipped = oneButtonForms.filter((form) => form.stateChanging && !config.allowWrites);
    if (skipped.length > 0) {
      input.log(`skipped ${[...new Set(skipped.map((form) => `"${form.submitLocator?.name}"`))].join(", ")} on ${routePath(pageUrl)} (use --allow-writes to submit state-changing forms)`);
    }
    const atLoad = new Set(record.buttons.map((button) => locatorKey(button.locator)));
    const controls: Array<{ name: string; locator: Locator }> = [
      // The same action on every row of a list is tried once.
      ...oneButtonForms
        .filter((form) => !skipped.includes(form) && once(`${form.method} ${actionPattern(form.action)} ${form.submitLocator?.name}`))
        .map((form) => ({ name: form.submitLocator?.name ?? "", locator: form.submitLocator ?? {} })),
      ...(submitted ? now.buttons : [])
        .filter((button) => !atLoad.has(locatorKey(button.locator)) && isSafeToClick(button.name, config.allowWrites) && once(`${button.role} ${button.name}`))
        .map((button) => ({ name: button.name, locator: button.locator })),
    ]
      // What changes the page most goes last: Archive after Mark done.
      .sort((a, b) => Number(DESTRUCTIVE.test(a.name)) - Number(DESTRUCTIVE.test(b.name)))
      .slice(0, MAX_ROW_CONTROLS_PER_PAGE);
    for (const control of controls) {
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
        ctx.flushCapture();
        needsReload = true;
        continue;
      }
      count();
      const clickCapture = ctx.flushCapture();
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
      if (navigatedAway) input.onDestination?.(after, control.name);
      needsReload = true;
    }
  }
  return undefined;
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
  const label = (el: Element) => (el.getAttribute("aria-label") || (el as HTMLInputElement).value || el.textContent || el.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (locator.css) {
    const atSelector = await ctx.page.locator(locator.css).filter({ visible: true }).first().evaluate(label, undefined, { timeout: 1_000 }).catch(() => undefined);
    if (atSelector === name) return locator;
  }
  if (!locator.role || !name) return undefined;
  const byName: Locator = { role: locator.role, name };
  const found = await resolveLocator(ctx.page, byName).count().catch(() => 0);
  return found > 0 ? byName : undefined;
}
