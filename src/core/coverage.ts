import { routePattern } from "./scope.js";
import type { TestConfig } from "./types.js";

/**
 * The crawler's checks that test only what a page gives them: a form that adds a row, a signup, a
 * date field, and so on. Each one tells `Coverage.record` where it ran and where it could not, so a
 * clean run says which checks it covered instead of reading as if every check passed.
 * `needs` completes "found no …". `flag` is the flag that turns the check on.
 */
export const CHECKS = {
  enter: { name: "Enter check", needs: "form that adds a row, shown as the page loads", flag: "--allow-writes" },
  "lost-save": { name: "lost-save check", needs: "form whose button it reads as a save (it reads English names only)", flag: "--allow-writes" },
  "second-signup": { name: "second-signup check", needs: "signup form the application accepted", flag: "--allow-writes" },
  "delete-row": { name: "delete check", needs: "form that adds a row the Enter check could use", flag: "--allow-deletes" },
  "delete-records": { name: "delete pass", needs: "button it reads as delete (it reads English names only) on a record the run created", flag: "--allow-deletes" },
  "impossible-date": { name: "impossible-date check", needs: "date field that takes typed text (a text field counts by its English name or label)" },
  "apostrophe-email": { name: "apostrophe-email check", needs: "form with an email field (an email input, or a field whose name or label has \"mail\")" },
  "upload-type": { name: "upload check", needs: "form with a file field" },
  "shortcut-keys": { name: "shortcut-key check", needs: "page that listens for keys" },
  drag: { name: "drag check", needs: "draggable item with a place to drop it" },
  "dismissed-confirm": { name: "dismissed-confirm check", needs: "click that asks to confirm" },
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

/** "delete check (needs --allow-deletes)", or "second-signup check (/signup: …)": a check that did not run, with its first reason. */
export function describeNotRun(check: CheckCoverage): string {
  const [first, ...rest] = check.skipped;
  const reason = first ? `${first.route ? `${first.route}: ` : ""}${first.reason}` : "no reason recorded";
  return `${check.name} (${reason}${rest.length ? `; and ${rest.length} more` : ""})`;
}

/** What the crawler's checks covered in one run. The recorder owns one; the crawl reports to it. */
export class Coverage {
  private started = false;
  private readonly ran = new Map<CheckId, Set<string>>();
  private readonly skips = new Map<CheckId, Map<string, CheckSkip>>();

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
        skipped.push({ reason: `found no ${CHECKS[id].needs}${stoppedEarly ? ` before the run stopped: ${stoppedEarly}` : ""}` });
      } else if (stoppedEarly) {
        // A check that ran on some pages did not get to the pages the run never finished.
        skipped.push({ reason: `the run stopped before it finished: ${stoppedEarly}` });
      }
      return { id, name: CHECKS[id].name, ran, skipped };
    });
  }
}
