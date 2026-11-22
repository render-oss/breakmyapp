import type { Locator as PwLocator, Page } from "playwright";
import type { BrowserAction, Locator } from "../core/types.js";
import type { SessionContext } from "./session.js";
import { canonicalUrl, routeHash, sameDocument, sameRoute } from "../core/scope.js";
import { listedAs } from "../explorer/discover.js";
import { netErrorCode } from "./engines.js";
import { isUploadKind, syntheticFile } from "./files.js";

/** The inputs a run without --allow-writes may use, as long as they send no state-changing request. */
const INPUT_KINDS = new Set<BrowserAction["kind"]>(["hover", "press", "scroll", "drag", "upload"]);

export const SCROLL_DIRECTIONS = ["down", "up", "bottom", "top"] as const;
export type ScrollDirection = (typeof SCROLL_DIRECTIONS)[number];

export interface NavigationResult {
  status?: number;
  finalUrl: string;
  error?: string;
  loadMs: number;
}

/**
 * What a replay keeps from step to step: where the records that the steps open are this time.
 * See findings/records.ts.
 */
export interface ReplayMemory {
  /** The step as this replay performs it: with the addresses its records have here. */
  step(step: BrowserAction): BrowserAction;
  /** A step ended on `actual` where the run had `recorded`. */
  opened(recorded: string, actual: string): void;
}

/** Today's date as the page sees it, in the browser's timezone: "2026-11-09". */
export async function browserToday(page: Page): Promise<string> {
  return page.evaluate(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  });
}

export function resolveLocator(page: Page, locator: Locator): PwLocator {
  // Only a visible match: a link in an open menu, not the same link in a closed one.
  if (locator.css) return page.locator(locator.css).filter({ visible: true }).first();
  if (locator.label) return page.getByLabel(locator.label, { exact: true }).first();
  if (locator.role && locator.name !== undefined) {
    return page.getByRole(locator.role as Parameters<Page["getByRole"]>[0], { name: locator.name, exact: true }).first();
  }
  if (locator.role) return page.getByRole(locator.role as Parameters<Page["getByRole"]>[0]).first();
  throw new Error("Locator has no selector");
}

/**
 * Whether the element at a step's selector is a control that the page now lists under another name
 * than the step's. A selector by position, such as li:nth-of-type(3), finds whatever is third now:
 * after a row was added, that is the button of another row. A link is found by its address and is
 * not listed as a control, so its text does not count.
 */
async function renamed(target: PwLocator, name: string): Promise<boolean> {
  const controls = ((await listedAs(target)) ?? []).filter((item) => item.kind === "button" || item.kind === "submit");
  return controls.length > 0 && !controls.some((item) => item.name === name);
}

function byRoleAndName(page: Page, role: string, name: string): PwLocator {
  return page.getByRole(role as Parameters<Page["getByRole"]>[0], { name, exact: true }).first();
}

/**
 * The element a click acts on. A link is found by its address first. When no visible link has that
 * address any more, as after a fix of a wrong link, its role and text find it. So they do when the
 * selector of a button now finds a button with another name: clicking that one is another step.
 */
async function clickTarget(page: Page, locator: Locator): Promise<PwLocator> {
  const target = resolveLocator(page, locator);
  if (!locator.css || !locator.role || !locator.name) return target;
  if ((await target.count()) === 0 || (await renamed(target, locator.name))) return byRoleAndName(page, locator.role, locator.name);
  return target;
}

/** The submit button a step clicks: the one at its selector, or the one with its name when the selector now finds a button with another name. */
async function submitTarget(page: Page, locator: Locator): Promise<PwLocator> {
  const target = resolveLocator(page, locator);
  if (!locator.css || !locator.role || !locator.name || !(await renamed(target, locator.name))) return target;
  return byRoleAndName(page, locator.role, locator.name);
}

/** The links a visitor can see on the page: where each points, and its text. */
async function visibleLinks(page: Page): Promise<Array<{ href: string; name: string }>> {
  const links = await page
    .locator("a[href]")
    .filter({ visible: true })
    .evaluateAll((anchors) => anchors.map((anchor) => ({ href: (anchor as HTMLAnchorElement).href, name: (anchor.getAttribute("aria-label") ?? anchor.textContent ?? "").replace(/\s+/g, " ").trim() })));
  return links.flatMap((link) => {
    try {
      return [{ href: canonicalUrl(link.href), name: link.name }];
    } catch {
      return [];
    }
  });
}

/**
 * The address of the first visible link with this name.
 *
 * The name of a `via` is the link's text as `visibleLinks` reads it, so the link is looked for by
 * that text first. Its accessible name, which a lookup by role compares, can differ: for a card
 * that is one link around a heading and a paragraph it has a space between the two, and the text
 * has none. The lookup by role stays for a name that was recorded as an accessible name.
 */
async function addressOf(page: Page, locator: Locator): Promise<string | undefined> {
  if (!locator.role || !locator.name) return undefined;
  if (locator.role === "link") {
    const byText = (await visibleLinks(page)).find((link) => link.name === locator.name);
    if (byText) return byText.href;
  }
  const link = page.getByRole(locator.role as Parameters<Page["getByRole"]>[0], { name: locator.name, exact: true }).filter({ visible: true }).first();
  if ((await link.count()) === 0) return undefined;
  const href = await link.evaluate((el) => (el as HTMLAnchorElement).href ?? "");
  return href ? canonicalUrl(href) : undefined;
}

/**
 * The link on the page that points to this address, by role and name, for the `via` of a navigate
 * step. Undefined when no visible link points there, or when its name finds another link first.
 */
export async function linkTo(page: Page, url: string): Promise<Locator | undefined> {
  try {
    const target = canonicalUrl(url);
    for (const link of await visibleLinks(page)) {
      if (link.href !== target || !link.name) continue;
      const via: Locator = { role: "link", name: link.name };
      if ((await addressOf(page, via)) === target) return via;
    }
  } catch {
    // A page that is navigating away has no links to read.
  }
  return undefined;
}

/**
 * The address a navigate step opens: the recorded one, unless the page before it shows that the
 * record has another number here. That is when no visible link has the recorded address, and the
 * link that led to it in the run (`via`) points to the same page with another number.
 */
async function addressToOpen(page: Page, action: BrowserAction): Promise<string> {
  const url = action.url ?? "";
  if (!action.via) return url;
  try {
    const recorded = canonicalUrl(url);
    if ((await visibleLinks(page)).some((link) => link.href === recorded)) return url;
    const now = await addressOf(page, action.via);
    return now && now !== recorded && sameRoute(recorded, now) ? now : url;
  } catch {
    return url;
  }
}

export async function navigate(ctx: SessionContext, url: string): Promise<NavigationResult> {
  // Without --allow-writes, what the page sends as it loads still goes through: every visitor sends it.
  return ctx.whileLoading(() => load(ctx, url));
}

async function load(ctx: SessionContext, url: string): Promise<NavigationResult> {
  const started = Date.now();
  try {
    // Going to a hash route of the document already open changes the view and loads nothing, so
    // what an earlier visit left open would stay. Load it again, as a first visit does.
    const inPlace = routeHash(new URL(url).hash) !== "" && sameDocument(ctx.page.url(), url);
    let response = await ctx.page.goto(url, { waitUntil: "domcontentloaded" });
    if (inPlace) response = await ctx.page.reload({ waitUntil: "domcontentloaded" });
    await ctx.settle();
    return {
      status: response?.status(),
      finalUrl: ctx.page.url(),
      loadMs: Date.now() - started,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      finalUrl: ctx.page.url(),
      error: netErrorCode(message) ?? message.split("\n")[0],
      loadMs: Date.now() - started,
    };
  }
}

/** The element an upload sets the file on. File inputs are often hidden behind a styled label, so a hidden one counts. */
export function uploadTarget(page: Page, locator: Locator): PwLocator {
  if (locator.css) return page.locator(locator.css).first();
  return resolveLocator(page, locator);
}

// Scroll by most of a screen, or to one end. Each runs in the page, so each is self-contained.
function scrollPage(direction: string): void {
  const area = document.scrollingElement ?? document.documentElement;
  const step = Math.round(window.innerHeight * 0.9) || 600;
  if (direction === "top") area.scrollTo({ top: 0 });
  else if (direction === "bottom") area.scrollTo({ top: area.scrollHeight });
  else area.scrollBy({ top: direction === "up" ? -step : step });
}

function scrollElement(area: Element, direction: string): void {
  const step = Math.round(area.clientHeight * 0.9) || 600;
  if (direction === "top") area.scrollTo({ top: 0 });
  else if (direction === "bottom") area.scrollTo({ top: area.scrollHeight });
  else area.scrollBy({ top: direction === "up" ? -step : step });
}

async function performInput(ctx: SessionContext, action: BrowserAction): Promise<NavigationResult | void> {
  const page = ctx.page;
  const before = page.url();
  const started = Date.now();
  switch (action.kind) {
    case "hover":
      await resolveLocator(page, action.locator ?? {}).hover({ timeout: 5_000 });
      break;
    case "press": {
      const key = action.value ?? "";
      if (action.locator) await resolveLocator(page, action.locator).press(key, { timeout: 5_000 });
      else await page.keyboard.press(key);
      break;
    }
    case "scroll":
      if (action.locator) await resolveLocator(page, action.locator).evaluate(scrollElement, action.value ?? "down");
      else await page.evaluate(scrollPage, action.value ?? "down");
      break;
    case "drag":
      await resolveLocator(page, action.locator ?? {}).dragTo(resolveLocator(page, action.target ?? {}), { timeout: 5_000 });
      break;
    case "upload": {
      if (!isUploadKind(action.value)) throw new Error(`"${action.value}" is not a kind of file BreakMyApp makes.`);
      await uploadTarget(page, action.locator ?? {}).setInputFiles(syntheticFile(action.value), { timeout: 5_000 });
      break;
    }
  }
  await ctx.settle();
  if (page.url() !== before) return { status: ctx.documentStatus(page.url()), finalUrl: page.url(), loadMs: Date.now() - started };
}

/**
 * Whether performAction waits for the page to settle after this kind of action. A fill or select
 * returns as soon as the value is set, so a caller that reads the capture must wait for late errors itself.
 */
export function settlesItself(kind: BrowserAction["kind"]): boolean {
  return kind !== "fill" && kind !== "select";
}

export async function performAction(ctx: SessionContext, action: BrowserAction): Promise<NavigationResult | void> {
  // A click or a submit can open a confirm. Under guard, what the page sends after it is dismissed is held back.
  if (action.kind === "click" || action.kind === "submit") return ctx.guarding(() => perform(ctx, action));
  return perform(ctx, action);
}

async function perform(ctx: SessionContext, action: BrowserAction): Promise<NavigationResult | void> {
  const page = ctx.page;
  if (INPUT_KINDS.has(action.kind)) return performInput(ctx, action);
  switch (action.kind) {
    case "navigate":
      return navigate(ctx, await addressToOpen(page, action));
    case "click": {
      const target = await clickTarget(page, action.locator ?? {});
      const before = page.url();
      const started = Date.now();
      await target.click({ timeout: 5_000 });
      await ctx.settle();
      // A click that leaves the page is a navigation, with the status of the document it landed on.
      if (page.url() !== before) return { status: ctx.documentStatus(page.url()), finalUrl: page.url(), loadMs: Date.now() - started };
      return;
    }
    case "fill": {
      const target = resolveLocator(page, action.locator ?? {});
      const tag = await target.evaluate((el) => (el as HTMLElement).tagName.toLowerCase()).catch(() => "input");
      const type = await target.getAttribute("type").catch(() => null);
      if (type === "checkbox" || type === "radio") {
        if (action.value === "true") await target.check({ timeout: 5_000 });
        return;
      }
      if (tag === "select") {
        await target.selectOption(action.value ?? "", { timeout: 5_000 });
        return;
      }
      // A step that typed the date of its day types the date of this day.
      await target.fill(action.today ? await browserToday(page) : (action.value ?? ""), { timeout: 5_000 });
      return;
    }
    case "select": {
      const target = resolveLocator(page, action.locator ?? {});
      await target.selectOption({ label: action.value ?? "" }, { timeout: 5_000 });
      return;
    }
    case "submit": {
      if (action.locator) {
        const target = await submitTarget(page, action.locator);
        await target.click({ timeout: 5_000 });
      } else {
        await page.keyboard.press("Enter");
      }
      await ctx.settle();
      return;
    }
    case "dialog":
      // A replay armed the answer before the step that opened the dialog; a dialog still open gets it now.
      await ctx.answerDialog(action.value === "accept", action.text);
      ctx.disarmDialog();
      await ctx.settle(1_000);
      return;
  }
}

/**
 * Perform one step of a sequence. A dialog stops the page until it is answered, so the answer a
 * dialog step gives is armed before the step that opens the dialog.
 *
 * With `memory`, the step uses the addresses that the records of the steps have in this replay, and
 * the memory learns from where the step ends.
 */
export async function performStepAt(ctx: SessionContext, steps: BrowserAction[], index: number, memory?: ReplayMemory): Promise<NavigationResult | void> {
  const recorded = steps[index];
  if (!recorded) return;
  const next = steps[index + 1];
  if (next?.kind === "dialog") ctx.armDialog(next.value === "accept", next.text, next.guard === true);
  if (!memory) return performAction(ctx, recorded);
  const result = await performAction(ctx, memory.step(recorded));
  // Where the run ended after this step, when that was the page of a record, and where the replay did.
  // Only for a step that recorded how it came there: any other step is performed as it always was.
  const ended = recorded.kind === "navigate" ? (recorded.via ? recorded.url : undefined) : recorded.lands;
  const now = ctx.page.url();
  if (ended && /^https?:/.test(now)) memory.opened(ended, canonicalUrl(now));
  return result;
}

export async function performSteps(
  ctx: SessionContext,
  steps: BrowserAction[],
  beforeStep?: (index: number) => Promise<void>,
  memory?: ReplayMemory,
): Promise<NavigationResult | undefined> {
  let navigation: NavigationResult | undefined;
  for (let index = 0; index < steps.length; index += 1) {
    await beforeStep?.(index);
    const result = await performStepAt(ctx, steps, index, memory);
    if (result) navigation = result;
  }
  return navigation;
}
