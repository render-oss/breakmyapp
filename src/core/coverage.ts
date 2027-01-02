import { canonicalUrl, routePattern } from "./scope.js";
import type { RunSummary, TestConfig } from "./types.js";

/**
 * The crawler's checks that test only what a page gives them: a form that adds a row, a signup, a
 * date field, and so on. Each one tells `Coverage.record` where it ran and where it could not, so a
 * clean run says which checks it covered instead of reading as if every check passed.
 * `needs` completes "tried no …". `flag` is the flag that turns the check on.
 */
export const CHECKS = {
  enter: { name: "Enter check", needs: "form that adds a row, shown as the page loads", flag: "--allow-writes" },
  "lost-save": { name: "lost-save check", needs: "form whose button it reads as a save, by its English name", flag: "--allow-writes" },
  "delete-row": { name: "delete check", needs: "form that adds a row the Enter check could use", flag: "--allow-deletes" },
  "delete-records": { name: "delete pass", needs: "button it reads as delete, by its English name, on a record the run created", flag: "--allow-deletes" },
  "impossible-date": { name: "impossible-date check", needs: "date field that takes typed text, by its type or its English name or label" },
  "apostrophe-email": { name: "apostrophe-email check", needs: "form with an email field, by its type or a name or label with \"mail\"" },
  "upload-type": { name: "upload check", needs: "form with a file field" },
  "shortcut-keys": { name: "shortcut-key check", needs: "page that listens for keys" },
  drag: { name: "drag check", needs: "draggable item with a place to drop it" },
  "dismissed-confirm": { name: "dismissed-confirm check", needs: "click that asks to confirm" },
  "covered-control": { name: "covered-control check", needs: "control under another element on a phone" },
  reload: { name: "reload check", needs: "click or choice that changes what the browser stores" },
} as const satisfies Record<string, { name: string; needs: string; flag?: "--allow-writes" | "--allow-deletes" }>;

export type CheckId = keyof typeof CHECKS;

/** Where a check did not run, and why. A reason for the whole run has no route. */
export interface CheckSkip {
  route?: string;
  reason: string;
}

/** One check in findings.json: the route patterns it ran on, and where it did not and why. It ran nowhere when `ran` is empty. */
export interface CheckCoverage {
  /** A stable name, such as "delete-row". A file from a later version may have ids this one does not know. */
  id: string;
  name: string;
  ran: string[];
  skipped: CheckSkip[];
}

/**
 * "needs --allow-deletes" when the run's flags keep the check off, otherwise undefined. Every gate on
 * a check's flag asks this, so the reason the report gives is the gate's own.
 */
export function checkOff(check: CheckId, config: Pick<TestConfig, "allowWrites" | "allowDeletes">): string | undefined {
  const flag: string | undefined = (CHECKS[check] as { flag?: string }).flag;
  if (flag === "--allow-writes" && !config.allowWrites) return "needs --allow-writes";
  if (flag === "--allow-deletes" && !(config.allowWrites && config.allowDeletes)) return "needs --allow-deletes";
  return undefined;
}

/** "delete check (needs --allow-deletes)", or "apostrophe-email check (/signup: …)": a check that did not run, with its first reason. */
export function describeNotRun(check: CheckCoverage): string {
  const [first, ...rest] = check.skipped;
  const reason = first ? `${first.route ? `${first.route}: ` : ""}${first.reason}` : "no reason recorded";
  return `${check.name} (${reason}${rest.length ? `; and ${rest.length} more` : ""})`;
}

/** Why an action, a page load, or a replay tested nothing: "its submit sent a write that was blocked …". */
export const BLOCKED_WRITE = "sent a write that was blocked (needs --allow-writes, and writeOrigins for a remote API)";

/**
 * The actions and page loads during which the browser sent a write that the run blocked: any write
 * without --allow-writes, and with it a write to the application's API on a remote origin that
 * writeOrigins does not list, which are the `origins`. Each tested nothing: it reported no finding,
 * and no check read what followed it. `routes` are the route patterns of the pages they were on.
 */
export interface NotTested {
  count: number;
  routes: string[];
  origins?: string[];
}

/** Actions/page loads whose write was blocked, cross-origin calls whose answer could not be read, plus endpoints rate-limited with 429. */
export function untestedCount(summary: Pick<RunSummary, "notTested" | "unreadRequests" | "rateLimitedRequests">): number {
  return (summary.notTested?.count ?? 0) + (summary.unreadRequests?.length ?? 0) + (summary.rateLimitedRequests?.length ?? 0);
}

/**
 * "Not tested: 3 actions or page loads sent a write that was blocked (/, /projects/:id). --allow-writes would test them.",
 * or, with --allow-writes, which origins to add to writeOrigins.
 */
export function describeNotTested(notTested: NotTested): string {
  const many = notTested.count === 1 ? "1 action or page load" : `${notTested.count} actions or page loads`;
  const [first, more] = [notTested.routes.slice(0, 5), notTested.routes.length - 5];
  const where = `${first.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
  const them = notTested.count === 1 ? "it" : "them";
  const origins = notTested.origins ?? [];
  if (origins.length) {
    return `Not tested: ${many} sent a write to ${origins.join(", ")}, which writeOrigins in breakmyapp.config.json does not list, so the run blocked it (${where}). Listing ${origins.length === 1 ? "that origin" : "those origins"} would test ${them}.`;
  }
  return `Not tested: ${many} sent a write that was blocked (${where}). --allow-writes would test ${them}.`;
}

/**
 * "Not attributed: successful POSTs to 2 addresses named no record the run could tell was new (POST /api/login, …)": with
 * --allow-deletes, what they may have created is left, and writes.json does not list it as created.
 */
export function describeUnattributed(writes: string[]): string {
  const [first, more] = [writes.slice(0, 5), writes.length - 5];
  return `Not attributed: successful POSTs to ${writes.length === 1 ? "1 address" : `${writes.length} addresses`} named no record the run could tell was new (${first.join(", ")}${more > 0 ? `, and ${more} more` : ""}). Any record they created was left by --allow-deletes, and writes.json marks those writes "unattributed" instead of listing a created record.`;
}

/**
 * "Not checked: 2 calls to another origin got no answer the page could read, as when CORS blocks
 * them, so their status is unknown (GET api.example.com/stats, …)." The terminal, the HTML report,
 * and the Action comment say it this way.
 */
export function describeUnread(requests: string[]): string {
  const [first, more] = [requests.slice(0, 5), requests.length - 5];
  const many = requests.length === 1 ? "1 call to another origin" : `${requests.length} calls to another origin`;
  return `Not checked: ${many} got no answer the page could read, as when CORS blocks ${requests.length === 1 ? "it" : "them"}, so ${requests.length === 1 ? "its" : "their"} status is unknown (${first.join(", ")}${more > 0 ? `, and ${more} more` : ""}).`;
}

/**
 * "Rate limited: 2 endpoints answered HTTP 429 during the run, so responses there were not checked (GET /api/tasks, ...)."
 * The terminal, the HTML report, and the Action comment say it this way.
 */
export function describeRateLimited(requests: string[]): string {
  const [first, more] = [requests.slice(0, 5), requests.length - 5];
  const many = requests.length === 1 ? "1 endpoint" : `${requests.length} endpoints`;
  return `Rate limited: ${many} answered HTTP 429 during the run, so responses there were not checked (${first.join(", ")}${more > 0 ? `, and ${more} more` : ""}).`;
}

/** What the crawler's checks covered in one run. The recorder owns one; the crawl and the agent report to it. */
export class Coverage {
  private started = false;
  private readonly ran = new Map<CheckId, Set<string>>();
  private readonly skips = new Map<CheckId, Map<string, CheckSkip>>();
  private untested = 0;
  private readonly untestedRoutes = new Set<string>();
  private actionsUntested = 0;
  private readonly pagesUntested = new Set<string>();
  /**
   * The forms whose submit sent a write that was blocked, by a key the caller gives. Such a form,
   * as a sign-in form in every page's header, is tried once per run, in both passes.
   */
  readonly blockedForms = new Set<string>();

  /** `log` hears every skip, for --verbose. */
  constructor(private readonly log: (message: string) => void = () => undefined) {}

  /** The crawl began. Without a crawl, as in an MCP session that only uses the agent's tools, the run reports no checks. */
  start(): void {
    this.started = true;
  }

  /** The check ran on the page at `url`, or, with `skipped`, did not, for that reason. A reason for the whole run has no `url`. */
  record(check: CheckId, url: string | undefined, skipped?: string): void {
    const route = url === undefined ? undefined : routePattern(url);
    if (skipped === undefined) {
      if (route === undefined) return;
      const routes = this.ran.get(check) ?? new Set<string>();
      routes.add(route);
      this.ran.set(check, routes);
      return;
    }
    const entries = this.skips.get(check) ?? new Map<string, CheckSkip>();
    const key = `${route ?? ""}\n${skipped}`;
    if (entries.has(key)) return;
    entries.set(key, route === undefined ? { reason: skipped } : { route, reason: skipped });
    this.skips.set(check, entries);
    this.log(`skipped the ${CHECKS[check].name}${route ? ` on ${route}` : ""}: ${skipped}`);
  }

  /**
   * The action or the page load `what` on the page at `url` sent these writes, and the run blocked
   * them: it tested nothing. Returns true when there were any, so the caller reads nothing after it.
   * `actions` is how many of the run's counted interactions it was, and `page` says that the page
   * itself was not tested: neither counts toward the pages and interactions a run reports as tested.
   */
  blocked(url: string, what: string, writes: readonly string[] | undefined, untested: { actions?: number; page?: boolean } = {}): boolean {
    if (!writes?.length) return false;
    this.untested += 1;
    this.actionsUntested += untested.actions ?? 0;
    if (untested.page) this.pagesUntested.add(canonicalUrl(url));
    this.untestedRoutes.add(routePattern(url));
    this.log(`not tested: ${what} on ${routePattern(url)} ${BLOCKED_WRITE}: ${writes.join(", ")}`);
    return true;
  }

  /** How many counted interactions tested nothing because a write was blocked. */
  untestedActions(): number {
    return this.actionsUntested;
  }

  /** Whether the page at this address was not tested because its load sent a blocked write. */
  untestedPage(url: string): boolean {
    return this.pagesUntested.has(canonicalUrl(url));
  }

  /** The actions and page loads that tested nothing because a write was blocked, or undefined when there were none. */
  notTested(): NotTested | undefined {
    return this.untested > 0 ? { count: this.untested, routes: [...this.untestedRoutes] } : undefined;
  }

  /**
   * Every check, in a fixed order. A check that a flag keeps off says so first; one that nothing
   * ran or skipped says what it needs, and that the run stopped early when it did.
   */
  summarize(config: Pick<TestConfig, "allowWrites" | "allowDeletes">, stoppedEarly?: string): CheckCoverage[] | undefined {
    if (!this.started) return undefined;
    return (Object.keys(CHECKS) as CheckId[]).map((id) => {
      const ran = [...(this.ran.get(id) ?? [])];
      const skipped = [...(this.skips.get(id)?.values() ?? [])];
      const off = checkOff(id, config);
      if (off) skipped.unshift({ reason: off });
      else if (ran.length === 0 && skipped.length === 0) {
        // A run that stopped early may have had such a page further on, or on a page it reached but did not finish.
        skipped.push({ reason: `tried no ${CHECKS[id].needs}${stoppedEarly ? ` before the run stopped: ${stoppedEarly}` : ""}` });
      } else if (stoppedEarly) {
        // A check that ran on some pages did not get to the pages the run never finished.
        skipped.push({ reason: `the run stopped before it finished: ${stoppedEarly}` });
      }
      return { id, name: CHECKS[id].name, ran, skipped };
    });
  }
}
