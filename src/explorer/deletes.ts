import type { Page } from "playwright";
import type { BrowserSession } from "../browser/session.js";
import { navigate, performAction, resolveLocator } from "../browser/actions.js";
import { canonicalUrl, inScope, routePath } from "../core/scope.js";
import type { SessionContext } from "../browser/session.js";
import { routePattern } from "../core/scope.js";
import type { Assertion, BrowserAction, Candidate, Locator, PageRecord, RowAdder, TestConfig } from "../core/types.js";
import { detect, type DetectContext } from "../detectors/index.js";
import { bugShows, isUnreadApiCall } from "../findings/assertion.js";
import { submitWrites, writesAccepted } from "../findings/identity.js";
import type { Verifier } from "../findings/reproduce.js";
import { countText } from "./statechecks.js";
import { discover } from "./discover.js";
import { DELETE_WORDS, isDeleteControl, isSafeToClick } from "./priority.js";
import { checkOff } from "../core/coverage.js";

/** At most this many deletes in one run's delete pass, and per page. */
const MAX_DELETES = 10;
const MAX_DELETES_PER_PAGE = 3;

interface Ownership {
  owned: boolean;
  selector?: string;
}

/**
 * Runs in the page. A delete control belongs to a record the run created when its record
 * container (the nearest ancestor with more text than the control) holds a link or form
 * address that names one of `records`, such as /items/17. When the container names no record
 * at all, the page address counts instead, for a Delete button on the record's own page.
 * Returns a selector scoped to that record, so a replay or an exported test clicks the same one.
 */
function inspectOwnership(el: Element, input: { records: string[] }): Ownership {
  const norm = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
  const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = (path: string) => input.records.some((record) => new RegExp(`(^|/)${escapeRe(record)}($|[/?#])`, "i").test(path));
  const recordLike = /(^|\/)[a-z][\w-]*\/(?=[\w-]*\d)[\w-]+($|[/?#])/i;
  const quote = (text: string) => JSON.stringify(text);
  const cssPath = (node0: Element): string => {
    if (node0.id && /^[A-Za-z][\w-]*$/.test(node0.id)) return `#${node0.id}`;
    const parts: string[] = [];
    let node: Element | null = node0;
    while (node && node !== document.body && parts.length < 8) {
      const parent: Element | null = node.parentElement;
      let part = node.tagName.toLowerCase();
      if (parent) {
        const siblings = Array.from(parent.children).filter((child) => child.tagName === node!.tagName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(" > ");
  };

  const own = norm(el.textContent);
  /** The control by its accessible name: its aria-label, its value, or its exact text. `path` is where it is, or "" for its tag alone. */
  const named = (path: string): string => {
    const label = el.getAttribute("aria-label");
    const at = path || el.tagName.toLowerCase();
    if (label) return `${at}[aria-label=${quote(label)}]`;
    if (el instanceof HTMLInputElement) return `${path || "input"}[value=${quote(el.value)}]`;
    return `${at}:text-is(${quote(own)})`;
  };
  let container: Element | null = el.parentElement;
  while (container && container !== document.body && norm(container.textContent) === own) container = container.parentElement;
  const pageLevel = !container || container === document.body;

  const holders: Element[] = [];
  for (let node: Element | null = el; node && node !== container; node = node.parentElement) holders.push(node);
  if (!pageLevel && container) holders.push(container, ...Array.from(container.querySelectorAll("[href], [action], [formaction]")));

  let evidence: { holder: Element; attr: string; value: string } | undefined;
  let namesARecord = false;
  for (const holder of holders) {
    for (const attr of ["href", "action", "formaction"]) {
      const value = holder.getAttribute(attr);
      if (!value) continue;
      let path = value;
      try {
        path = new URL(value, location.href).pathname;
      } catch {
        // keep the value as written
      }
      if (recordLike.test(path)) namesARecord = true;
      if (!evidence && matches(path)) evidence = { holder, attr, value };
    }
  }

  if (evidence && container && !pageLevel) {
    const classes = Array.from(container.classList)
      .slice(0, 3)
      .map((name) => `.${CSS.escape(name)}`)
      .join("");
    const tag = container.tagName.toLowerCase();
    const has = `${evidence.holder.tagName.toLowerCase()}[${evidence.attr}=${quote(evidence.value)}]`;
    const scope = evidence.holder === container ? `${tag}${classes}[${evidence.attr}=${quote(evidence.value)}]` : `${tag}${classes}:has(${has})`;
    return { owned: true, selector: `${scope} >> ${named("")}` };
  }
  // A control on the record's own page is found by its place, and its name too: a replay whose
  // page now has another control in that place, such as Log out, finds nothing to click.
  if (evidence || (!namesARecord && matches(location.pathname))) return { owned: true, selector: named(cssPath(el)) };
  return { owned: false };
}

/**
 * The locator of a delete control when it belongs to a record listed as created in the ledger,
 * scoped to that record. Undefined when ownership cannot be proved; the caller must not click then.
 */
export async function ownedDeleteLocator(page: Page, locator: Locator, records: string[]): Promise<Locator | undefined> {
  if (records.length === 0) return undefined;
  try {
    const original = resolveLocator(page, locator);
    // A delete through a link is never followed, even with --allow-deletes (isSafeToFollow): a link
    // dressed as a button, or a button inside a link, is a link.
    if (await original.evaluate((el) => Boolean(el.closest("a[href]")))) return undefined;
    const result = await original.evaluate(inspectOwnership, { records });
    if (!result.owned || !result.selector) return undefined;
    // The selector alone: with a role and name too, a replay that no longer finds this control would
    // click the first button of that name instead, which may be a record the run did not create.
    const scoped: Locator = { css: result.selector };
    // The scoped selector must find the very element that was checked, or nothing is clicked.
    const handle = await resolveLocator(page, scoped).elementHandle({ timeout: 2_000 });
    if (!handle) return undefined;
    const same = await original.evaluate((a, b) => a === b, handle);
    await handle.dispose();
    return same ? scoped : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs in the page. The delete control of the row that shows exactly `text`: the nearest ancestor of
 * that text holding a delete control and not the text of `other`. Returns a selector scoped to the
 * row, so a replay clicks the delete of its own row.
 */
export function rowDeleteSelector(_: Element, input: { text: string; other: string; deletes: string }): string | undefined {
  const norm = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
  const quote = (value: string) => JSON.stringify(value);
  const named = new RegExp(input.deletes, "i");
  const label = (el: Element) => norm(el.getAttribute("aria-label") || el.textContent || (el as HTMLInputElement).value);
  const shown = Array.from(document.querySelectorAll("body *")).find((el) => norm(el.textContent) === input.text && Array.from(el.children).every((child) => norm(child.textContent) !== input.text));
  for (let row = shown?.parentElement ?? null; row && row !== document.body; row = row.parentElement) {
    if (norm(row.textContent).includes(input.other)) return undefined;
    // Buttons only: a delete through a link is never followed, even with --allow-deletes (isSafeToFollow).
    // A link dressed as a button, or a button inside a link, is a link.
    const control = Array.from(row.querySelectorAll("button, input[type=button], input[type=submit], [role=button]")).find(
      (el) => !el.closest("a[href]") && named.test(label(el)),
    );
    if (!control) continue;
    const classes = Array.from(row.classList).slice(0, 3).map((name) => `.${CSS.escape(name)}`).join("");
    const aria = control.getAttribute("aria-label");
    const tag = control.tagName.toLowerCase();
    const target = aria ? `${tag}[aria-label=${quote(aria)}]` : control instanceof HTMLInputElement ? `input[value=${quote(control.value)}]` : `${tag}:text-is(${quote(norm(control.textContent))})`;
    return `${row.tagName.toLowerCase()}${classes}:has(:text-is(${quote(input.text)})) >> ${target}`;
  }
  return undefined;
}

/**
 * The verifier of a wrong-row delete: the replay's two adds and its delete each reached the
 * application and were accepted, and after the reload its first row is still there and its second
 * gone. A replay whose second add or delete did not go through proves nothing.
 */
function afterVerifier(candidate: Candidate, origin: string): Verifier {
  return async (capture, navigation, page, values) => {
    const assertion = candidate.assertion;
    if (!assertion) return false;
    // Two adds and a delete: at least three writes, and the application refused none.
    if (!writesAccepted(capture, origin, { withDelete: true, atLeast: 3 })) return false;
    return (await bugShows(values.fresh(assertion), { capture, navigation, page, steps: values.steps(candidate.steps) })) ? assertion : false;
  };
}

export function wrongDeleteCandidate(input: { pageUrl: string; steps: BrowserAction[]; control: string; deleted: string; removed: string }): Candidate {
  const { pageUrl, control, deleted, removed } = input;
  const assertion: Assertion = {
    kind: "all",
    value: "",
    all: [
      // Each replay adds rows with texts of its own, so the page shows this one only if the delete missed it.
      { kind: "visible_text", value: deleted },
      { kind: "element_count", value: "0", element: { text: removed } },
    ],
  };
  return {
    title: `"${control}" on ${routePath(pageUrl)} removes another row: "${removed}" is gone and "${deleted}" is still there`,
    category: "interaction",
    // Data loss by the severity rubric: the user deleted one record and lost another.
    severity: "critical",
    rationale: { basis: "convention", text: "A delete control in a row deletes the record of that row, and no other." },
    url: pageUrl,
    description: `The run added two rows, "${deleted}" and then "${removed}". It clicked "${control}" in the row "${deleted}" and confirmed. After a reload, "${deleted}" is still listed and "${removed}" is gone.`,
    expected: `After the delete and a reload, "${deleted}" is gone and "${removed}" is still listed.`,
    actual: `"${deleted}" is still listed and "${removed}" is gone.`,
    steps: input.steps,
    evidence: { console: [], network: [], summary: `"${deleted}" is still listed and "${removed}" is gone.` },
    signature: `content:${routePattern(pageUrl)}:delete-wrong-row`,
    assertion,
  };
}

/**
 * With --allow-deletes, during the crawl: add two rows of this run with the page's own form, delete the first, and reload: the first must be
 * gone and the second still there. Each row shows text the run typed, with the run tag, so the
 * control clicked belongs to a row the run just made. True when a delete was clicked.
 */
export interface DeleteCheckHooks {
  onVerifiedCandidate(candidate: Candidate, verify: Verifier): Promise<unknown>;
  log(message: string): void;
  /** The check ran on the page, or, with `skipped`, could not, for that reason. */
  cover(skipped?: string): void;
  /** Called once per action the check takes, against the run's action limit. */
  count(): void;
}

export async function deleteTargetCheck(ctx: SessionContext, config: TestConfig, pageUrl: string, adder: RowAdder, hooks: DeleteCheckHooks): Promise<boolean> {
  /** A check that cannot run says so, so a quiet run is not read as a page whose deletes work. */
  const skip = (reason: string): false => {
    hooks.cover(reason);
    return false;
  };
  const tag = config.runTag ?? "bma";
  const [first, second] = [`Delete check first ${tag}`, `Delete check second ${tag}`];
  const steps: BrowserAction[] = [{ kind: "navigate", url: pageUrl, description: routePath(pageUrl) }];
  ctx.resetCapture();
  const nav = await navigate(ctx, pageUrl);
  if (nav.error || (nav.status !== undefined && nav.status >= 400)) return skip("the page did not load again");
  for (const text of [first, second]) {
    // A replay types texts of its own, so its rows are told from the ones this run left.
    const fills = adder.fills.map((fill) =>
      fill.locator === adder.field || JSON.stringify(fill.locator) === JSON.stringify(adder.field) ? { ...fill, value: text, unique: true, description: fill.description.replace(/"[^"]*"$/, `"${text}"`) } : { ...fill },
    );
    try {
      for (const fill of fills) {
        await performAction(ctx, fill);
        hooks.count();
      }
      await performAction(ctx, adder.submit);
      hooks.count();
    } catch {
      ctx.flushCapture();
      return skip("its form could not add a row again");
    }
    await ctx.waitForQuietCapture(300, 1_500);
    steps.push(...fills, adder.submit);
  }
  ctx.flushCapture();
  if ((await countText(ctx.page, first)) !== 1 || (await countText(ctx.page, second)) !== 1) return skip("the two rows it added are not each shown once");
  const selector = await ctx.page
    .locator("body")
    .evaluate(rowDeleteSelector, { text: first, other: second, deletes: DELETE_WORDS.source })
    .catch(() => undefined);
  if (!selector || (await ctx.page.locator(selector).count().catch(() => 0)) !== 1) return skip("the row has no delete button of its own (a delete link is never followed)");
  const name = (await ctx.page.locator(selector).first().evaluate((el) => (el.getAttribute("aria-label") || el.textContent || (el as HTMLInputElement).value || "").replace(/\s+/g, " ").trim()).catch(() => "")) || "Delete";
  if (!isDeleteControl(name)) return skip(`"${name}" is not a control that deletes one record`);
  const action: BrowserAction = { kind: "click", locator: { css: selector }, description: `click "${name}" in the row "${first}"`, ownedRecord: true };
  ctx.resetCapture();
  ctx.takeDialogs();
  ctx.acceptDialogs = true;
  try {
    await performAction(ctx, action);
  } catch {
    ctx.flushCapture();
    return skip(`"${name}" could not be clicked`);
  } finally {
    ctx.acceptDialogs = false;
  }
  hooks.count();
  const confirmed = ctx.takeDialogs().find((dialog) => dialog.answer === "accept" && dialog.type === "confirm");
  await ctx.waitForQuietCapture(300, 1_500);
  const deleteCapture = ctx.flushCapture();
  const deleteWrites = submitWrites(deleteCapture, config.origin, { withDelete: true });
  const reload: BrowserAction = { kind: "navigate", url: pageUrl, description: `reload ${routePath(pageUrl)}` };
  const reloaded = await navigate(ctx, pageUrl);
  ctx.flushCapture();
  steps.push(action, ...(confirmed ? [{ kind: "dialog" as const, value: "accept", description: `accept the dialog "${confirmed.message}"` }] : []), reload);
  if (deleteCapture.blockedWrites?.length) {
    skip("a write the delete sent was blocked");
    return true;
  }
  if (deleteWrites.length > 0 && deleteWrites.every((event) => isUnreadApiCall(event, config.origin))) {
    skip("CORS kept the API's answer from the page, so whether it accepted the delete is unknown");
    return true;
  }
  if (!writesAccepted(deleteCapture, config.origin, { withDelete: true })) {
    skip(deleteWrites.length === 0 ? `"${name}" sent nothing to delete` : "the application did not accept the delete");
    return true;
  }
  // The delete was clicked: true either way, but a reload that fails or lands elsewhere checks nothing.
  if (reloaded.error || canonicalUrl(ctx.page.url()) !== pageUrl) {
    skip(reloaded.error ? `the reload after the delete failed (${reloaded.error})` : `the reload after the delete landed on ${routePath(ctx.page.url())}`);
    return true;
  }
  const kept = await countText(ctx.page, first);
  const left = await countText(ctx.page, second);
  hooks.cover();
  hooks.log(`deleted the row "${first}" on ${routePath(pageUrl)}: ${kept} left of it, ${left} of "${second}"`);
  if (kept === 1 && left === 0) {
    const candidate = wrongDeleteCandidate({ pageUrl, steps, control: name, deleted: first, removed: second });
    await hooks.onVerifiedCandidate(candidate, afterVerifier(candidate, config.origin));
  }
  return true;
}

export interface DeletePassHooks {
  onCandidate(candidate: Candidate, context: DetectContext): Promise<string[]>;
  shouldStop(): string | undefined;
  log(message: string): void;
  /** Where the pass deleted a record (no `skipped`), or why it could not. A reason for the whole pass has no `url`. */
  cover(url: string | undefined, skipped?: string): void;
}

/**
 * With --allow-deletes, revisit the pages that showed a delete control and delete the records
 * this run created, one at a time, recording any failure the delete causes. It runs after the
 * crawl, so the run's records are edited before they are deleted.
 */
export async function runDeletePass(session: BrowserSession, config: TestConfig, pages: PageRecord[], hooks: DeletePassHooks): Promise<number> {
  const ledger = session.ledger;
  // The report says why when the flag is off (checkOff).
  if (checkOff("delete-records", config) || !ledger) return 0;
  const stopped = hooks.shouldStop();
  if (stopped) {
    hooks.cover(undefined, `the run stopped first: ${stopped}`);
    return 0;
  }
  const urls = [...new Set(pages.filter((page) => page.buttons.some((button) => isDeleteControl(button.name))).map((page) => page.url))];
  if (urls.length === 0) hooks.cover(undefined, "no page the crawl reached showed a button it reads as delete, by its English name");
  else if (ledger.createdRecords().length === 0) hooks.cover(undefined, "the run created no records it could delete");
  if (urls.length === 0 || ledger.createdRecords().length === 0) return 0;
  let deletes = 0;
  const ctx = await session.newContext({ viewport: config.viewport === "mobile" ? "mobile" : "desktop" });
  try {
    for (const pageUrl of urls) {
      for (let onPage = 0; onPage < MAX_DELETES_PER_PAGE && deletes < MAX_DELETES; onPage += 1) {
        const stop = hooks.shouldStop();
        if (stop) {
          // The pass did not finish its pages: say so, so its coverage does not read as complete.
          hooks.cover(undefined, `the run stopped first: ${stop}`);
          return deletes;
        }
        const records = ledger.createdRecords();
        ctx.resetCapture();
        const nav = await navigate(ctx, pageUrl);
        ctx.flushCapture();
        if (nav.error || (nav.status !== undefined && nav.status >= 400)) {
          hooks.cover(pageUrl, "the page did not load again");
          break;
        }
        const discovery = await discover(ctx.page, config.origin);
        let target: { name: string; locator: Locator } | undefined;
        for (const button of discovery.buttons) {
          if (!isDeleteControl(button.name)) continue;
          const scoped = await ownedDeleteLocator(ctx.page, button.locator, records);
          if (scoped && isSafeToClick(button.name, true, true)) {
            target = { name: button.name, locator: scoped };
            break;
          }
        }
        if (!target) {
          if (onPage === 0) hooks.cover(pageUrl, "no delete button there belongs to a record the run created");
          break;
        }
        const action: BrowserAction = { kind: "click", locator: target.locator, description: `click "${target.name}"`, ownedRecord: true };
        ctx.resetCapture();
        ctx.takeDialogs();
        ctx.acceptDialogs = true;
        try {
          await performAction(ctx, action);
        } catch {
          ctx.flushCapture();
          hooks.cover(pageUrl, `"${target.name}" could not be clicked`);
          break;
        } finally {
          ctx.acceptDialogs = false;
        }
        deletes += 1;
        hooks.cover(pageUrl);
        // The confirm the delete asked for was accepted. A replay must accept it too.
        const confirmed = ctx.takeDialogs().find((dialog) => dialog.answer === "accept" && dialog.type === "confirm");
        hooks.log(`deleted a record this run created on ${routePath(pageUrl)} with "${target.name}"`);
        const capture = ctx.flushCapture();
        const now = ctx.page.url();
        const navigatedAway = canonicalUrl(now) !== pageUrl && inScope(now, config.origin);
        const context: DetectContext = navigatedAway ? { kind: "load", linkText: target.name, sourceUrl: pageUrl } : { kind: "click", elementName: target.name };
        const candidates = detect({
          capture,
          pageUrl: navigatedAway ? canonicalUrl(now) : pageUrl,
          origin: config.origin,
          steps: [
            { kind: "navigate", url: pageUrl, description: routePath(pageUrl) },
            action,
            ...(confirmed ? [{ kind: "dialog" as const, value: "accept", description: `accept the dialog "${confirmed.message}"` }] : []),
          ],
          context,
          isLanding: false,
          ignore: config.ignore,
        });
        for (const candidate of candidates) await hooks.onCandidate(candidate, context);
      }
      if (deletes >= MAX_DELETES) break;
    }
  } finally {
    await ctx.close();
  }
  return deletes;
}
