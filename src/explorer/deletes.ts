import type { Page } from "playwright";
import type { BrowserSession } from "../browser/session.js";
import { navigate, performAction, resolveLocator } from "../browser/actions.js";
import { canonicalUrl, inScope, routePath } from "../core/scope.js";
import type { BrowserAction, Candidate, Locator, PageRecord, TestConfig } from "../core/types.js";
import { detect, type DetectContext } from "../detectors/index.js";
import { discover } from "./discover.js";
import { isDeleteControl, isSafeToClick } from "./priority.js";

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
    const label = el.getAttribute("aria-label");
    const elTag = el.tagName.toLowerCase();
    const target = label ? `${elTag}[aria-label=${quote(label)}]` : el instanceof HTMLInputElement ? `input[value=${quote(el.value)}]` : `${elTag}:text-is(${quote(own)})`;
    return { owned: true, selector: `${scope} >> ${target}` };
  }
  if (evidence || (!namesARecord && matches(location.pathname))) return { owned: true, selector: cssPath(el) };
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
    const result = await original.evaluate(inspectOwnership, { records });
    if (!result.owned || !result.selector) return undefined;
    const scoped: Locator = { css: result.selector, role: locator.role, name: locator.name };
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

export interface DeletePassHooks {
  onCandidate(candidate: Candidate, context: DetectContext): Promise<string[]>;
  shouldStop(): string | undefined;
  log(message: string): void;
}

/**
 * With --allow-deletes, revisit the pages that showed a delete control and delete the records
 * this run created, one at a time, recording any failure the delete causes. It runs after the
 * crawl, so the run's records are edited before they are deleted.
 */
export async function runDeletePass(session: BrowserSession, config: TestConfig, pages: PageRecord[], hooks: DeletePassHooks): Promise<number> {
  const ledger = session.ledger;
  if (!config.allowDeletes || !config.allowWrites || !ledger) return 0;
  const urls = [...new Set(pages.filter((page) => page.buttons.some((button) => isDeleteControl(button.name))).map((page) => page.url))];
  if (urls.length === 0 || ledger.createdRecords().length === 0) return 0;
  let deletes = 0;
  const ctx = await session.newContext({ viewport: config.viewport === "mobile" ? "mobile" : "desktop" });
  try {
    for (const pageUrl of urls) {
      for (let onPage = 0; onPage < MAX_DELETES_PER_PAGE && deletes < MAX_DELETES; onPage += 1) {
        if (hooks.shouldStop()) return deletes;
        const records = ledger.createdRecords();
        ctx.resetCapture();
        const nav = await navigate(ctx, pageUrl);
        ctx.flushCapture();
        if (nav.error || (nav.status !== undefined && nav.status >= 400)) break;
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
        if (!target) break;
        const action: BrowserAction = { kind: "click", locator: target.locator, description: `click "${target.name}"` };
        ctx.resetCapture();
        ctx.takeDialogs();
        ctx.acceptDialogs = true;
        try {
          await performAction(ctx, action);
        } catch {
          ctx.flushCapture();
          break;
        } finally {
          ctx.acceptDialogs = false;
        }
        deletes += 1;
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
