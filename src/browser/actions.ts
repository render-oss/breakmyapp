import type { Locator as PwLocator, Page, Response } from "playwright";
import type { BrowserAction, Locator } from "../core/types.js";
import type { SessionContext } from "./session.js";
import { canonicalUrl, isNavigationHref, routeHash, sameDocument, sameRoute } from "../core/scope.js";
import { inspectSubmissionTarget, listedAs, type EffectiveSubmission } from "../explorer/discover.js";
import { unsafeFormMessage } from "../explorer/priority.js";
import { DOWNLOAD_STARTED, netErrorCode } from "./engines.js";
import { isUploadKind, syntheticFile } from "./files.js";

/** The actions that move the pointer, press a key, or set a file, rather than click or fill. */
const INPUT_KINDS = new Set<BrowserAction["kind"]>(["hover", "press", "scroll", "drag", "upload"]);

export const SCROLL_DIRECTIONS = ["down", "up", "bottom", "top"] as const;
export type ScrollDirection = (typeof SCROLL_DIRECTIONS)[number];

export interface NavigationResult {
  status?: number;
  finalUrl: string;
  error?: string;
  /** The address answered with a file, which the browser saves. No page loads, so `error` is set too. */
  download?: true;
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
 * Whether the element at a step's selector is a control (button, submit, or link) that the page
 * now lists under another name than the step's. A selector by position, such as li:nth-of-type(3),
 * finds whatever is third now: after a row was added, that is the control of another row.
 */
async function renamed(target: PwLocator, name: string): Promise<boolean> {
  const controls = ((await listedAs(target)) ?? []).filter((item) => item.kind === "button" || item.kind === "submit" || item.kind === "link");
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

/** The navigation links a visitor can see on the page: where each points, and its text. */
async function visibleLinks(page: Page): Promise<Array<{ href: string; name: string }>> {
  const links = await page
    .locator("a[href]")
    .filter({ visible: true })
    .evaluateAll((anchors) =>
      anchors.map((anchor) => ({
        rawHref: anchor.getAttribute("href") ?? "",
        download: anchor.hasAttribute("download"),
        href: (anchor as HTMLAnchorElement).href,
        name: (anchor.getAttribute("aria-label") ?? anchor.textContent ?? "").replace(/\s+/g, " ").trim(),
      })),
    );
  return links.flatMap((link) => {
    if (!isNavigationHref(link.rawHref, link.download)) return [];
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

export interface LinkInspection {
  /** True when a visible navigation link points to the URL, false when none does, or "unknown" if the page could not be read. */
  linked: boolean | "unknown";
  /** Role-and-name locator for the link when its name uniquely resolves to the URL on this page. */
  via?: Locator;
}

/**
 * Inspect visible navigation links on `page` in one DOM snapshot to determine whether any points to
 * `url` and, if so, whether its visible name uniquely identifies it for replay (`via`).
 */
export async function inspectLink(page: Page, url: string): Promise<LinkInspection> {
  let links: Array<{ href: string; name: string }>;
  try {
    links = await visibleLinks(page);
  } catch {
    return { linked: "unknown" };
  }
  const target = canonicalUrl(url);
  const matching = links.filter((link) => link.href === target);
  if (matching.length === 0) return { linked: false };
  const named = matching.find((link) => link.name.length > 0 && links.find((other) => other.name === link.name)?.href === target);
  return { linked: true, ...(named ? { via: { role: "link", name: named.name } } : {}) };
}

/**
 * The link on the page that points to this address, by role and name, for the `via` of a navigate
 * step. Undefined when no visible link points there, or when its name finds another link first.
 */
export async function linkTo(page: Page, url: string): Promise<Locator | undefined> {
  return (await inspectLink(page, url)).via;
}

/** Canonical URLs of visible navigation links on `page`, or empty when the page cannot be read. */
export async function visibleNavigationLinks(page: Page): Promise<string[]> {
  try {
    return [...new Set((await visibleLinks(page)).map((link) => link.href))];
  } catch {
    return [];
  }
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

/** The statuses that send a load on to another address. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export async function navigate(ctx: SessionContext, url: string): Promise<NavigationResult> {
  const started = Date.now();
  const answers = (response: Response) =>
    response.request().isNavigationRequest() && response.frame() === ctx.page.mainFrame() && !REDIRECTS.has(response.status());
  let answered: number | undefined;
  const onResponse = (response: Response) => {
    if (answers(response)) answered = response.status();
  };
  ctx.page.on("response", onResponse);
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
    const file = message.includes(DOWNLOAD_STARTED);
    // A file came in an answer, but WebKit can report the answer after the load has failed.
    if (file && answered === undefined) answered = await ctx.page.waitForResponse(answers).then((response) => response.status(), () => undefined);
    // An error answer sent as a file is still an error, and its status says which.
    const refused = answered !== undefined && answered >= 400;
    return {
      ...(refused ? { status: answered } : {}),
      finalUrl: ctx.page.url(),
      error: netErrorCode(message) ?? message.split("\n")[0],
      ...(file && !refused ? { download: true as const } : {}),
      loadMs: Date.now() - started,
    };
  } finally {
    ctx.page.off("response", onResponse);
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

/**
 * Interpolated pointer moves for a drag. Distance-threshold pointer sensors (such as @dnd-kit
 * MouseSensor) spend the first move past the threshold activating the drag at the start position
 * and update the drop target only on later mousemove events. Delay-gated press-and-hold sensors are
 * not covered by step interpolation alone.
 */
export const DRAG_STEPS = 10;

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
      const base = key.split("+").at(-1) ?? key;
      if (ctx.writePolicy && ctx.enforceFormPolicy && (base === "Enter" || base === "Space")) {
        const opts = { onlyIfSubmitter: base === "Space" };
        if (action.locator) await assertSafeTarget(resolveLocator(page, action.locator), ctx.writePolicy.allowWrites, action.ownedRecord === true, opts);
        else await assertSafeActiveElement(page, ctx.writePolicy.allowWrites, action.ownedRecord === true, opts);
      }
      if (action.locator) await resolveLocator(page, action.locator).press(key, { timeout: 5_000 });
      else await page.keyboard.press(key);
      break;
    }
    case "scroll":
      if (action.locator) await resolveLocator(page, action.locator).evaluate(scrollElement, action.value ?? "down");
      else await page.evaluate(scrollPage, action.value ?? "down");
      break;
    case "drag":
      await resolveLocator(page, action.locator ?? {}).dragTo(resolveLocator(page, action.target ?? {}), { steps: DRAG_STEPS, timeout: 5_000 });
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

/** Refuses an action if the live element's effective HTML form submission violates the active write policy. Fails closed on evaluation errors. */
function enforceEffectiveSubmission(live: EffectiveSubmission | null, allowWrites: boolean, ownedRecord: boolean): void {
  if (!live) return;
  const reason = unsafeFormMessage(
    {
      action: live.action,
      stateChanging: live.stateChanging,
      fields: live.fields.map((field) => ({ ...field, required: false, locator: {} })),
      ...(live.submitName ? { submitLocator: { name: live.submitName } } : {}),
    },
    allowWrites,
    ownedRecord,
  );
  if (reason) throw new Error(reason);
}

async function assertSafeTarget(
  target: PwLocator,
  allowWrites: boolean,
  ownedRecord: boolean,
  opts: { onlyIfSubmitter: boolean },
): Promise<void> {
  const live = await target.evaluate(inspectSubmissionTarget, opts, { timeout: 5_000 });
  enforceEffectiveSubmission(live, allowWrites, ownedRecord);
}

async function assertSafeActiveElement(
  page: Page,
  allowWrites: boolean,
  ownedRecord: boolean,
  opts: { onlyIfSubmitter: boolean },
): Promise<void> {
  const handle = await page.evaluateHandle(() => document.activeElement);
  try {
    const el = handle.asElement();
    if (!el) return;
    const live = await el.evaluate(inspectSubmissionTarget, opts);
    enforceEffectiveSubmission(live, allowWrites, ownedRecord);
  } finally {
    await handle.dispose().catch(() => undefined);
  }
}

export async function performAction(ctx: SessionContext, action: BrowserAction): Promise<NavigationResult | void> {
  // A click, submit, or key press can open a confirm. Under guard, what the page sends after it is dismissed is held back.
  if (action.kind === "click" || action.kind === "submit" || action.kind === "press") return ctx.guarding(() => perform(ctx, action));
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
      if (ctx.writePolicy && ctx.enforceFormPolicy) {
        await assertSafeTarget(target, ctx.writePolicy.allowWrites, action.ownedRecord === true, { onlyIfSubmitter: true });
      }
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
      const before = page.url();
      const started = Date.now();
      if (action.locator) {
        const target = await submitTarget(page, action.locator);
        if (ctx.writePolicy && ctx.enforceFormPolicy) {
          await assertSafeTarget(target, ctx.writePolicy.allowWrites, action.ownedRecord === true, { onlyIfSubmitter: false });
        }
        await target.click({ timeout: 5_000 });
      } else {
        if (ctx.writePolicy && ctx.enforceFormPolicy) {
          await assertSafeActiveElement(page, ctx.writePolicy.allowWrites, action.ownedRecord === true, { onlyIfSubmitter: false });
        }
        await page.keyboard.press("Enter");
      }
      await ctx.settle();
      if (page.url() !== before) return { status: ctx.documentStatus(page.url()), finalUrl: page.url(), loadMs: Date.now() - started };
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
