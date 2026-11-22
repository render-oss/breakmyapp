import type { Browser, BrowserContext, BrowserContextOptions, Dialog, Page, Request, Route } from "playwright";
import { HELD_AFTER_DISMISS, type BrowserName, type Capture, type ConsoleEvent, type NetworkEvent, type Viewport } from "../core/types.js";
import { canonicalUrl, requestTarget } from "../core/scope.js";
import { FOREIGN_FRAME_SOURCE, isAppTraffic } from "../detectors/thirdparty.js";
import { browserType, clipboardPermissions, launchOptions, netErrorCode, stripRejectionPrefix } from "./engines.js";
import type { WriteLedger } from "../core/ledger.js";

export const VIEWPORTS: Record<Viewport, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

const NOISE_CONSOLE = [/Failed to load resource/i, /the server responded with a status/i];

export type StorageState = NonNullable<BrowserContextOptions["storageState"]>;

/** The cookies and local storage of a context at one moment. `key` is equal for two snapshots that hold the same. */
export interface StorageSnapshot {
  key: string;
  state?: Awaited<ReturnType<BrowserContext["storageState"]>>;
}

/**
 * Records which event types each element listens for, so the element list can show what a control
 * reacts to: a hover, a drop, a key. It wraps addEventListener before the page's own scripts run and
 * changes nothing else. `__breakmyappListeners(el)` returns the types.
 */
const LISTENER_SCRIPT = `(() => {
  if (globalThis.__breakmyappListeners) return;
  const seen = new WeakMap();
  const original = EventTarget.prototype.addEventListener;
  Object.defineProperty(globalThis, "__breakmyappListeners", {
    value: (target) => Array.from(seen.get(target) || []),
    enumerable: false,
  });
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    try {
      let types = seen.get(this);
      if (!types) seen.set(this, (types = new Set()));
      types.add(String(type));
    } catch {}
    return original.call(this, type, listener, options);
  };
})();`;

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function originOf(url: string): string | undefined {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

/** CORS headers that let the page read the run's stub answer to a vendor's write, with or without credentials. */
function vendorStubHeaders(request: Request, origin: string): Record<string, string> {
  if (!origin || originOf(request.url()) === origin) return {};
  return { "access-control-allow-origin": origin, "access-control-allow-credentials": "true" };
}

/** See FOREIGN_FRAME_SOURCE. */
export const fromForeignFrame = new Function(`return ${FOREIGN_FRAME_SOURCE}`)() as (request: Request) => boolean;

/** A native dialog: alert, confirm, prompt, or beforeunload. */
export interface DialogInfo {
  type: string;
  message: string;
  /** How it was answered, when it was. */
  answer?: "accept" | "dismiss";
}

export interface SessionOptions {
  headed: boolean;
  storageStatePath?: string;
  viewport: Viewport;
  /** The browser engine. Chromium when not given. */
  browser?: BrowserName;
  /** Lists the state-changing requests of every context this session opens. */
  ledger?: WriteLedger;
  /**
   * True when the run may not write. No action then sends a state-changing request to any origin:
   * the request is blocked, in the run and in every replay. Page loads are not actions.
   */
  blockWrites?: boolean;
}

export class BrowserSession {
  private constructor(
    private readonly browser: Browser,
    private readonly options: SessionOptions,
  ) {}

  static async launch(options: SessionOptions): Promise<BrowserSession> {
    const name = options.browser ?? "chromium";
    const browser = await browserType(name).launch({ headless: !options.headed, ...launchOptions(name) });
    return new BrowserSession(browser, options);
  }

  get ledger(): WriteLedger | undefined {
    return this.options.ledger;
  }

  async newContext(opts: { trace?: boolean; viewport?: Viewport; storageState?: StorageState } = {}): Promise<SessionContext> {
    const viewport = opts.viewport ?? this.options.viewport;
    const context = await this.browser.newContext({
      viewport: VIEWPORTS[viewport],
      // isMobile is off on purpose: Chromium's mobile emulation zooms out pages that overflow, which hides the overflow.
      isMobile: false,
      hasTouch: viewport === "mobile",
      deviceScaleFactor: viewport === "mobile" ? 2 : 1,
      storageState: opts.storageState ?? this.options.storageStatePath,
      ignoreHTTPSErrors: true,
      serviceWorkers: "block",
      permissions: clipboardPermissions(this.options.browser ?? "chromium"),
    });
    // esbuild-based dev runners (tsx, vitest) can inject a `__name` helper into functions passed to page.evaluate.
    // Define it in the page so those functions run. The tsc build never emits the helper.
    await context.addInitScript("globalThis.__name = globalThis.__name || ((fn) => fn);");
    await context.addInitScript(LISTENER_SCRIPT);
    this.options.ledger?.watch(context);
    if (opts.trace) {
      await context.tracing.start({ screenshots: true, snapshots: true });
    }
    const page = await context.newPage();
    const ctx = new SessionContext(context, page, opts.trace === true, viewport, this.options.blockWrites === true);
    await ctx.blockWritesBetweenLoads();
    return ctx;
  }

  async close(): Promise<void> {
    await this.browser.close().catch(() => undefined);
  }
}

export class SessionContext {
  private pageErrors: ConsoleEvent[] = [];
  private consoleErrors: ConsoleEvent[] = [];
  private network: NetworkEvent[] = [];
  private navigations: string[] = [];
  private popups = 0;
  /** When the last page error, console error, response, or dialog arrived. */
  private lastCaptureAt = 0;
  /** Accept confirm dialogs instead of dismissing them, while a permitted delete runs. */
  acceptDialogs = false;
  /**
   * Keep a dialog open until answerDialog is called, instead of dismissing it, so the agent can read it
   * and choose. Only for contexts whose every action goes through withDialogs: a click waits as long as
   * a dialog is open.
   */
  holdDialogs = false;
  /**
   * When a confirm dialog is dismissed, hold back the state-changing requests the application then
   * sends: Cancel must send nothing, and a page that sends it anyway must not get it through. The
   * crawl sets it. Held requests show in the capture with HELD_AFTER_DISMISS as failure.
   */
  guardDismiss = false;
  /** A confirm was dismissed during the action that `guarding` runs now. */
  private confirmDismissed = false;
  private armed?: { accept: boolean; text?: string; guard?: boolean };
  private pending?: { dialog: Dialog; info: DialogInfo };
  private pendingAction?: Promise<unknown>;
  private dialogWaiter?: (dialog: Dialog) => void;
  private dialogs: DialogInfo[] = [];
  private readonly blockedRequests = new WeakSet<Request>();
  /** The application's writes blocked since the capture was last reset. */
  private blockedWrites: string[] = [];
  /**
   * Where a page load is (`whileLoading`): "leaving" while the old document is left for about:blank,
   * "pending" until the new document commits, "open" from then until the load returns. Writes pass
   * only while it is "open", so what the old document sends as it is left, a save on pagehide or a
   * late autosave, is blocked.
   */
  private loading: "no" | "leaving" | "pending" | "open" = "no";

  constructor(
    readonly context: BrowserContext,
    readonly page: Page,
    private readonly tracing: boolean,
    readonly viewport: Viewport,
    /** True when no action may send a state-changing request (no --allow-writes). */
    private readonly blockWrites = false,
  ) {
    page.setDefaultTimeout(5_000);
    page.setDefaultNavigationTimeout(15_000);
    page.on("pageerror", (error) => {
      this.lastCaptureAt = Date.now();
      this.pageErrors.push({ type: "pageerror", text: stripRejectionPrefix(`${error.name}: ${error.message}`), stack: error.stack });
    });
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      if (NOISE_CONSOLE.some((pattern) => pattern.test(text))) return;
      this.lastCaptureAt = Date.now();
      this.consoleErrors.push({ type: "console", text, url: message.location().url });
    });
    page.on("requestfailed", (request) => {
      if (this.blockedRequests.has(request) || fromForeignFrame(request)) return;
      const errorText = request.failure()?.errorText ?? "failed";
      const failure = netErrorCode(errorText) ?? errorText;
      if (failure === "net::ERR_ABORTED") return;
      this.lastCaptureAt = Date.now();
      this.network.push({
        method: request.method(),
        url: request.url(),
        failure,
        resourceType: request.resourceType(),
      });
    });
    page.on("response", (response) => {
      const request = response.request();
      if (response.status() < 400 && !["fetch", "xhr", "document"].includes(request.resourceType())) return;
      if (fromForeignFrame(request)) return;
      this.lastCaptureAt = Date.now();
      this.network.push({
        method: request.method(),
        url: response.url(),
        status: response.status(),
        resourceType: request.resourceType(),
      });
    });
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      // The blank page between two documents of a load (see whileLoading) is not a navigation of the app's.
      if (this.loading === "leaving") return;
      this.navigations.push(frame.url());
      // The new document of a load has committed: what it sends as it loads goes through until it settles.
      if (this.loading === "pending") this.loading = "open";
    });
    page.on("dialog", (dialog) => {
      this.lastCaptureAt = Date.now();
      const info: DialogInfo = { type: dialog.type(), message: dialog.message().slice(0, 300) };
      this.dialogs.push(info);
      const answer = (accept: boolean, text?: string) => {
        info.answer = accept ? "accept" : "dismiss";
        // From here on, `guarding` holds back what the page sends: the page waits for this answer.
        if (!accept && dialog.type() === "confirm") this.confirmDismissed = true;
        (accept ? dialog.accept(text) : dialog.dismiss()).catch(() => undefined);
      };
      // A beforeunload prompt asks "leave this page?". Dismissing it keeps the page, and every
      // later navigation in this tab then fails with ERR_ABORTED. Leave the page, as a tester would.
      if (dialog.type() === "beforeunload" || (this.acceptDialogs && dialog.type() === "confirm")) return answer(true);
      // A replay answers the dialog the way the recorded dialog step did.
      if (this.armed) {
        const armed = this.armed;
        this.armed = undefined;
        return answer(armed.accept, armed.text);
      }
      if (this.holdDialogs && !this.pending) {
        this.pending = { dialog, info };
        this.dialogWaiter?.(dialog);
        return;
      }
      answer(false);
    });
    context.on("page", (popup) => {
      if (popup === page) return;
      this.popups += 1;
      popup.close().catch(() => undefined);
    });
  }

  /**
   * Answer the next dialog this way instead of dismissing it. A replay arms it before the step that
   * opens the dialog. With `guard`, that step holds back what the page sends after a dismissed confirm.
   */
  armDialog(accept: boolean, text?: string, guard = false): void {
    this.armed = { accept, text, guard };
  }

  disarmDialog(): void {
    this.armed = undefined;
  }

  /**
   * Without --allow-writes, stop every state-changing request the context sends, to any origin,
   * except what a newly loaded page sends until it settles (`whileLoading`). So no action can
   * write, not by a late change handler, a debounced autosave, a save as a page is left, or a key or
   * click outside the step player. The application's own write is blocked and listed in the
   * capture's `blockedWrites`; a known vendor's is answered with a stub success instead. A context
   * route: the page routes of `guarding` run first. A request Chromium sends with keepalive while a
   * page unloads, such as a beacon, does not reach the route: the README lists it.
   */
  async blockWritesBetweenLoads(): Promise<void> {
    if (!this.blockWrites) return;
    await this.context.route("**/*", (route) => {
      const request = route.request();
      if (this.loading === "open" || !WRITE_METHODS.has(request.method().toUpperCase())) return route.fallback();
      this.blockedRequests.add(request);
      // During a load, what is blocked is the old document's, sent as it is left, or comes before the
      // new one commits: it is not the new page's, whose load capture would drop its findings for it.
      // An embed of another origin is not the page's either.
      if (this.loading !== "no" || fromForeignFrame(request)) return route.abort("blockedbyclient");
      const origin = originOf(this.page.url()) ?? "";
      if (!isAppTraffic({ url: request.url(), resourceType: request.resourceType() }, origin)) {
        // A known vendor's write (analytics, monitoring, support, forms, payments): the run answers it
        // itself with an empty success, so nothing reaches the vendor and the page goes on as if it
        // had. Failing it instead would make the page handle a failure the run caused.
        this.blockedRequests.delete(request);
        return route.fulfill({ status: 200, contentType: "application/json", body: "{}", headers: vendorStubHeaders(request, origin) });
      }
      this.lastCaptureAt = Date.now();
      this.blockedWrites.push(`${request.method()} ${requestTarget(request.url(), origin)}`);
      return route.abort("blockedbyclient");
    });
  }

  /**
   * Load a page. Once its new document commits, what it sends is not blocked (see
   * `blockWritesBetweenLoads`), until `run` returns: `navigate` returns once the page settles, and
   * settle's own bound (load, network idle, each capped) ends the window.
   *
   * When the run may not write, the old document is left first, for about:blank, with writes still
   * blocked: what it sends as it goes, on pagehide or unload, is then sent before the load begins.
   * Firefox reports the new document committed before the old one's pagehide requests, so the
   * commit alone does not tell them apart.
   */
  async whileLoading<T>(run: () => Promise<T>): Promise<T> {
    if (this.blockWrites && this.page.url() !== "about:blank") {
      this.loading = "leaving";
      await this.page.goto("about:blank", { waitUntil: "load" }).catch(() => undefined);
    }
    this.loading = "pending";
    try {
      return await run();
    } finally {
      this.loading = "no";
    }
  }

  /**
   * Run a click or a submit that may open a confirm dialog. When the confirm is dismissed under
   * guard, the application's state-changing requests that the page then sends are held back and
   * recorded with HELD_AFTER_DISMISS. The route is set before the action: a browser answers no
   * routing command while a dialog is open. Requests before the dismissal pass on to the context's
   * routes as always.
   */
  async guarding<T>(run: () => Promise<T>): Promise<T> {
    if (!this.guardDismiss && !this.armed?.guard) return run();
    const origin = originOf(this.page.url()) ?? "";
    this.confirmDismissed = false;
    const guard = (route: Route) => {
      const request = route.request();
      const own = !fromForeignFrame(request) && isAppTraffic({ url: request.url(), resourceType: request.resourceType() }, origin);
      if (!this.confirmDismissed || !WRITE_METHODS.has(request.method().toUpperCase()) || !own) return route.fallback();
      this.blockedRequests.add(request);
      this.lastCaptureAt = Date.now();
      this.network.push({ method: request.method(), url: request.url(), failure: HELD_AFTER_DISMISS, resourceType: request.resourceType() });
      return route.abort("blockedbyclient");
    };
    await this.page.route("**/*", guard);
    try {
      return await run();
    } finally {
      this.confirmDismissed = false;
      await this.page.unroute("**/*", guard).catch(() => undefined);
    }
  }

  /** The dialog waiting for an answer, if one is open. */
  get pendingDialog(): DialogInfo | undefined {
    return this.pending ? { type: this.pending.info.type, message: this.pending.info.message } : undefined;
  }

  /** The dialogs that opened since the last call, with how each was answered. */
  takeDialogs(): DialogInfo[] {
    const dialogs = this.dialogs;
    this.dialogs = [];
    return dialogs;
  }

  /**
   * Run an action. With holdDialogs on, a dialog the action opens stays open and the action is left
   * waiting for it: the result then names the dialog, and answerDialog finishes the action.
   */
  async withDialogs<T>(run: () => Promise<T>): Promise<{ result?: T; dialog?: DialogInfo }> {
    if (!this.holdDialogs) return { result: await run() };
    if (this.pending) await this.answerDialog(false);
    const opened = new Promise<Dialog>((resolve) => {
      this.dialogWaiter = resolve;
    });
    const action = run();
    try {
      const winner = await Promise.race([action.then((result) => ({ result })), opened.then((dialog) => ({ dialog }))]);
      if ("result" in winner) return { result: winner.result };
      // The action cannot finish while the dialog is open. answerDialog waits for it.
      this.pendingAction = action.catch(() => undefined);
      return { dialog: this.pendingDialog };
    } finally {
      this.dialogWaiter = undefined;
    }
  }

  /** Accept or dismiss the open dialog and let the action that opened it finish. False when no dialog is open. */
  async answerDialog(accept: boolean, text?: string): Promise<boolean> {
    if (!this.pending) return false;
    const { dialog, info } = this.pending;
    this.pending = undefined;
    info.answer = accept ? "accept" : "dismiss";
    await (accept ? dialog.accept(text) : dialog.dismiss()).catch(() => undefined);
    const action = this.pendingAction;
    this.pendingAction = undefined;
    await action;
    return true;
  }

  /** How many new tabs opened since the last call. They are closed as they open. */
  takePopups(): number {
    const count = this.popups;
    this.popups = 0;
    return count;
  }

  /** The HTTP status of the most recent main document loaded at this URL, if it was captured. */
  documentStatus(url: string): number | undefined {
    const target = canonicalUrl(url);
    for (let index = this.network.length - 1; index >= 0; index -= 1) {
      const event = this.network[index]!;
      if (event.resourceType === "document" && canonicalUrl(event.url) === target) return event.status;
    }
    return undefined;
  }

  /**
   * The cookies and local storage of the context as one string, to tell whether a step changed
   * them, as a signup that signs the visitor in does. Expiry times stay out: they move on every answer.
   */
  async storedState(): Promise<string> {
    return (await this.storageSnapshot()).key;
  }

  /** The cookies and local storage of the context, with `storedState` as the key that tells two snapshots apart. */
  async storageSnapshot(): Promise<StorageSnapshot> {
    const state = await this.context.storageState().catch(() => undefined);
    if (!state) return { key: "" };
    return { key: JSON.stringify({ cookies: state.cookies.map(({ name, value, domain, path }) => ({ name, value, domain, path })), origins: state.origins }), state };
  }

  /**
   * Put the cookies, and the local storage of the page's origin, back to what a snapshot holds.
   * The page must be on that origin. It does not reload the page.
   */
  async restoreStorage(snapshot: StorageSnapshot): Promise<void> {
    const state = snapshot.state;
    if (!state) return;
    await this.context.clearCookies().catch(() => undefined);
    await this.context.addCookies(state.cookies).catch(() => undefined);
    let origin = "";
    try {
      origin = new URL(this.page.url()).origin;
    } catch {
      return;
    }
    const items = state.origins.find((entry) => entry.origin === origin)?.localStorage ?? [];
    await this.page
      .evaluate((saved) => {
        localStorage.clear();
        for (const item of saved) localStorage.setItem(item.name, item.value);
      }, items)
      .catch(() => undefined);
  }

  resetCapture(): void {
    this.pageErrors = [];
    this.consoleErrors = [];
    this.network = [];
    this.navigations = [];
    this.blockedWrites = [];
  }

  /** What the context has seen since the last flush, without clearing it. */
  peekCapture(): Capture {
    return {
      pageErrors: [...this.pageErrors],
      consoleErrors: [...this.consoleErrors],
      network: [...this.network],
      navigations: [...this.navigations],
      ...(this.blockedWrites.length > 0 ? { blockedWrites: [...this.blockedWrites] } : {}),
    };
  }

  flushCapture(): Capture {
    const capture = this.peekCapture();
    this.resetCapture();
    return capture;
  }

  /**
   * Waits until no page error, console error, response, or dialog has arrived for quietMs, and at most maxMs.
   * An action can return before the errors it caused are reported: Firefox delivers the exception a
   * change handler throws just after selectOption resolves. A flush right after the action misses it.
   */
  async waitForQuietCapture(quietMs = 150, maxMs = 1_000): Promise<void> {
    const start = Date.now();
    const deadline = start + maxMs;
    for (;;) {
      const now = Date.now();
      const wait = Math.min(Math.max(start, this.lastCaptureAt) + quietMs, deadline) - now;
      if (wait <= 0) return;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  async settle(ms = 2_500): Promise<void> {
    await this.page.waitForLoadState("load", { timeout: ms }).catch(() => undefined);
    await this.page.waitForLoadState("networkidle", { timeout: ms }).catch(() => undefined);
    await this.page.waitForTimeout(250);
  }

  async screenshot(path: string): Promise<string | undefined> {
    try {
      await this.page.screenshot({ path, fullPage: false, timeout: 5_000 });
      return path;
    } catch {
      return undefined;
    }
  }

  async stopTrace(path: string): Promise<string | undefined> {
    if (!this.tracing) return undefined;
    try {
      await this.context.tracing.stop({ path });
      return path;
    } catch {
      return undefined;
    }
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => undefined);
  }
}
