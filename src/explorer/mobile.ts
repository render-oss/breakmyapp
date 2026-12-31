import path from "node:path";
import type { Recorder } from "../core/recorder.js";
import { plural } from "../core/output.js";
import { routePath } from "../core/scope.js";
import type { Candidate, PageRecord } from "../core/types.js";
import { detectA11y } from "../detectors/a11y.js";
import { detectResponsive } from "../detectors/responsive.js";
import { navigate } from "../browser/actions.js";
import type { Verifier } from "../findings/reproduce.js";
import { bugShows } from "../findings/assertion.js";
import { discover } from "./discover.js";
import { interactWithPage, untriedControls } from "./explore.js";

export const MOBILE_SUBSET = 6;

export function responsiveVerifier(candidate: Candidate): Verifier {
  return async (capture, navigation, page) => {
    const assertion = candidate.assertion;
    if (!assertion) return (await detectResponsive(page, candidate.url)).some((item) => item.signature === candidate.signature);
    return (await bugShows(assertion, { capture, navigation, page, steps: candidate.steps })) ? assertion : false;
  };
}

/** Pick the pages worth a second look on a phone: the landing page first, then the most interactive ones. */
export function mobileSubset(pages: PageRecord[], limit = MOBILE_SUBSET): PageRecord[] {
  const loadable = pages.filter((page) => !page.redirectedTo && (page.status === undefined || page.status < 400) && page.viewport === "desktop");
  const [landing, ...rest] = loadable;
  if (!landing) return [];
  const ranked = rest.sort((a, b) => b.forms.length * 3 + b.buttons.length + b.links.length - (a.forms.length * 3 + a.buttons.length + a.links.length) || a.depth - b.depth);
  // One page of each route first: /projects/1 and /projects/2 share a template, and a phone shows it once.
  const routes = new Set([landing.route]);
  const distinct = ranked.filter((page) => !routes.has(page.route) && Boolean(routes.add(page.route)));
  const repeats = ranked.filter((page) => !distinct.includes(page));
  return [landing, ...[...distinct, ...repeats].slice(0, limit - 1)];
}

/**
 * Revisit a subset of pages at 390×844. On each, run the responsive checks and axe-core, then the
 * same button, select, and form interactions as the desktop pass, on the controls a phone shows.
 * The interactions share the run's action budget and policy.
 */
export async function runMobilePass(
  recorder: Recorder,
  pages: PageRecord[],
  log: (message: string) => void,
  onWarn?: (message: string) => void,
): Promise<void> {
  const subset = mobileSubset(pages);
  if (subset.length === 0) return;
  log(`mobile 390×844: ${subset.map((page) => routePath(page.url)).join(", ")}`);
  const ctx = await recorder.session.newContext({ viewport: "mobile" });
  // As in the desktop crawl: what a page sends after a dismissed confirm is held back.
  ctx.guardDismiss = true;
  const popupsOpened = new Set<string>();
  const chromeTried = new Set<string>();
  try {
    for (const [index, page] of subset.entries()) {
      if (recorder.shouldStop()) break;
      ctx.resetCapture();
      const nav = await navigate(ctx, page.url);
      // A page that writes as it loads: the write was blocked, so neither the load nor the page's controls test anything.
      let loadBlocked = recorder.coverage.blocked(page.url, "loading the page on a phone", ctx.flushCapture().blockedWrites, { page: true });
      if (nav.error || (nav.status !== undefined && nav.status >= 400)) continue;
      // A phone shows other controls than a desktop: a menu button, a filter drawer, a different form.
      const discovery = await discover(ctx.page, recorder.config.origin);
      const record: PageRecord = {
        ...page,
        viewport: "mobile",
        links: discovery.links,
        buttons: discovery.buttons,
        forms: discovery.forms,
        selects: discovery.selects,
        interactions: 0,
        findingIds: [],
        loadMs: nav.loadMs,
        screenshot: await ctx.screenshot(path.join(recorder.dir, "screenshots", `mobile-${index + 1}.png`)),
      };
      recorder.pages.push(record);
      if (recorder.config.a11y && !loadBlocked) recorder.addAccessibility(await detectA11y(ctx.page, page.url, "mobile", onWarn));
      const candidates = loadBlocked ? [] : await detectResponsive(ctx.page, page.url);
      for (const candidate of candidates) {
        record.findingIds.push(...(await recorder.recordWith(candidate, responsiveVerifier(candidate))));
      }
      // The responsive checks can open the menu. Start the interactions from a fresh load.
      ctx.resetCapture();
      await navigate(ctx, page.url);
      loadBlocked = recorder.coverage.blocked(page.url, "reloading the page on a phone", ctx.flushCapture().blockedWrites, { page: true }) || loadBlocked;
      if (loadBlocked) {
        untriedControls(recorder.coverage, page.url, (message) => {
          if (recorder.config.verbose) log(message);
        }, false);
        continue;
      }
      const stopped = await interactWithPage({
        ctx,
        record,
        pageUrl: page.url,
        config: recorder.config,
        viewport: "mobile",
        onCandidate: (candidate, context) => recorder.record(candidate, context),
        log: (message) => {
          if (recorder.config.verbose) log(message);
        },
        budget: () => recorder.shouldStop() ?? (recorder.interactions >= recorder.config.maxActions ? `reached the limit of ${plural(recorder.config.maxActions, "action")}` : undefined),
        countInteraction: () => {
          recorder.interactions += 1;
        },
        targets: discovery.targets,
        popupsOpened,
        chromeTried,
        coverage: recorder.coverage,
      });
      // A spent action budget ends the interactions, not the responsive checks on the other pages.
      if (stopped) recorder.stoppedEarly ??= stopped;
    }
  } finally {
    await ctx.close();
  }
}
