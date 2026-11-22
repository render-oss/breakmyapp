import type { Browser, BrowserContext, BrowserContextOptions, Dialog, Page, Request, Route } from "playwright";
import { HELD_AFTER_DISMISS, type BrowserName, type Capture, type ConsoleEvent, type NetworkEvent, type Viewport } from "../core/types.js";
import { canonicalUrl, inScope, routePath } from "../core/scope.js";
import { browserType, clipboardPermissions, launchOptions, netErrorCode, stripRejectionPrefix } from "./engines.js";
import type { WriteLedger } from "../core/ledger.js";

export const VIEWPORTS: Record<Viewport, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

// The browser's own lines about a request. The network capture reports the request itself. A
// response kept from the page under CORS is worded by each engine in its own way: Chromium, Firefox, WebKit.
const NOISE_CONSOLE = [
  /Failed to load resource/i,
  /the server responded with a status/i,
  /has been blocked by CORS policy/,
  /Cross-Origin Request Blocked/,
  /is not allowed by Access-Control-Allow-Origin/,
];

// WebKit also reports a CORS block as a page error, "Fetch API cannot load <address> due to access
// control checks.", even when the page catches the failed fetch. A fetch the page does not catch
// still throws its own error ("TypeError: Load failed"), which is kept.
const CORS_PAGE_ERROR = /cannot load .* due to access control checks\.?$/;

/** What every engine records for a response CORS keeps from the page: Chromium's error for it. */
const CORS_BLOCKED = "net::ERR_FAILED";

function originOf(url: string): string | undefined {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

/**
 * The origin of the document that sent a request, and whether that document is a frame of another
 * origin than its page, such as an embedded widget or video: its traffic is the embed's, not the
 * application's. A request with no frame, such as a service worker's, has no sender here.
 */
function sender(request: Request): { origin?: string; foreign: boolean } {
  try {
    const frame = request.frame();
    const origin = originOf(frame.url());
    const top = frame.page().mainFrame();
    return { origin, foreign: frame !== top && origin !== undefined && origin !== originOf(top.url()) };
  } catch {
    return { foreign: false };
  }
}

/**
 * True when CORS keeps a response from the page that asked for it: a fetch or XHR to another origin
 * answered without an Access-Control-Allow-Origin for the page's origin. Chromium and WebKit report
 * such a request as failed, with no status. Firefox hands Playwright the response, so it is recorded
 * here as the other two record it.
 */
function blockedByCors(request: Request, headers: Record<string, string>, from: string | undefined): boolean {
  if (!from || originOf(request.url()) === from || !["fetch", "xhr"].includes(request.resourceType())) return false;
  const allowed = headers["access-control-allow-origin"];
  return allowed !== "*" && allowed !== from;
}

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
   * The target origin, when the run may not write. A hover, key, scroll, drag, or upload then cannot
   * send a state-changing request to it: the request is blocked, in the run and in every replay.
   */
  blockInputWrites?: string;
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
    return new SessionContext(context, page, opts.trace === true, viewport, this.options.blockInputWrites);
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
   * When a confirm dialog is dismissed, hold back the state-changing requests the page then sends to
   * its own origin: Cancel must send nothing, and a page that sends it anyway must not get it
   * through. The crawl sets it. Held requests show in the capture with HELD_AFTER_DISMISS as failure.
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
  private blockedWrites: string[] = [];

  constructor(
    readonly context: BrowserContext,
    readonly page: Page,
    private readonly tracing: boolean,
    readonly viewport: Viewport,
    /** The origin whose writes a hover, key, scroll, drag, or upload may not make. */
    private readonly blockInputWritesTo?: string,
  ) {
    page.setDefaultTimeout(5_000);
    page.setDefaultNavigationTimeout(15_000);
    page.on("pageerror", (error) => {
      const text = stripRejectionPrefix(`${error.name}: ${error.message}`);
      if (CORS_PAGE_ERROR.test(text)) return;
      this.lastCaptureAt = Date.now();
      this.pageErrors.push({ type: "pageerror", text, stack: error.stack });
    });
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      if (NOISE_CONSOLE.some((pattern) => pattern.test(text))) return;
      this.lastCaptureAt = Date.now();
      this.consoleErrors.push({ type: "console", text, url: message.location().url });
    });
    page.on("requestfailed", (request) => {
      if (this.blockedRequests.has(request) || sender(request).foreign) return;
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
      const from = sender(request);
      if (from.foreign) return;
      this.lastCaptureAt = Date.now();
      this.network.push({
        method: request.method(),
        url: response.url(),
        ...(blockedByCors(request, response.headers(), from.origin) ? { failure: CORS_BLOCKED } : { status: response.status() }),
        resourceType: request.resourceType(),
      });
    });
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) this.navigations.push(frame.url());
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
   * Run a click or a submit that may open a confirm dialog. When the confirm is dismissed under
   * guard, the state-changing requests the page then sends to its own origin are held back and
   * recorded with HELD_AFTER_DISMISS. The route is set before the action: a browser answers no
   * routing command while a dialog is open. Requests before the dismissal pass as always.
   */
  async guarding<T>(run: () => Promise<T>): Promise<T> {
    if (!this.guardDismiss && !this.armed?.guard) return run();
    let origin = "";
    try {
      origin = new URL(this.page.url()).origin;
    } catch {
      return run();
    }
    this.confirmDismissed = false;
    const guard = (route: Route) => {
      const request = route.request();
      if (!this.confirmDismissed || !WRITE_METHODS.has(request.method().toUpperCase()) || !inScope(request.url(), origin)) return route.fallback();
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

  /**
   * Run an input action. When the run may not write, a state-changing request to the target that it
   * sends is blocked: it never reaches the server, and it is not a failure of the application.
   */
  async blockingWrites<T>(run: () => Promise<T>): Promise<T> {
    const origin = this.blockInputWritesTo;
    if (!origin) return run();
    const handler = (route: Route) => {
      const request = route.request();
      if (WRITE_METHODS.has(request.method().toUpperCase()) && inScope(request.url(), origin)) {
        this.blockedRequests.add(request);
        this.blockedWrites.push(`${request.method()} ${routePath(request.url())}`);
        return route.abort("blockedbyclient");
      }
      return route.fallback();
    };
    await this.page.route("**/*", handler);
    try {
      return await run();
    } finally {
      await this.page.unroute("**/*", handler).catch(() => undefined);
    }
  }

  /** The writes blocked since the last call, as "POST /path". */
  takeBlockedWrites(): string[] {
    const blocked = this.blockedWrites;
    this.blockedWrites = [];
    return blocked;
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
  }

  /** What the context has seen since the last flush, without clearing it. */
  peekCapture(): Capture {
    return {
      pageErrors: [...this.pageErrors],
      consoleErrors: [...this.consoleErrors],
      network: [...this.network],
      navigations: [...this.navigations],
    };
  }

  flushCapture(): Capture {
    const capture: Capture = {
      pageErrors: [...this.pageErrors],
      consoleErrors: [...this.consoleErrors],
      network: [...this.network],
      navigations: [...this.navigations],
    };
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
