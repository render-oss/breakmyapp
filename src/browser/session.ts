import { request as apiRequest, type APIRequestContext, type Browser, type BrowserContext, type BrowserContextOptions, type Dialog, type Page, type Request, type Route } from "playwright";
import { HELD_AFTER_DISMISS, type BrowserName, type Capture, type ConsoleEvent, type NetworkEvent, type Viewport } from "../core/types.js";
import { canonicalUrl, inScope, isWriteMethod, originOf, requestName, routePattern } from "../core/scope.js";
import { isAppTraffic, isIgnored, thirdPartyVendor } from "../detectors/thirdparty.js";
import { redactString } from "../findings/redact.js";
import { clipboardPermissions, corsBlockedAddress, launchBrowser, netErrorCode, stripRejectionPrefix } from "./engines.js";
import { isConnectionError } from "../core/outage.js";
import type { WriteLedger } from "../core/ledger.js";
import { writeAllowed, type WritePolicy } from "../core/config.js";
import { preflightRefused } from "./cors.js";
import { isGraphQLRead, isGraphQLRequest } from "../core/graphql.js";
import { isConnectRead, isEngineIoControlPost } from "../core/rpc.js";
import { isAppRequest } from "../detectors/index.js";

export const VIEWPORTS: Record<Viewport, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

// The browser's own lines about a request. The network capture reports the request itself.
const NOISE_CONSOLE = [/Failed to load resource/i, /the server responded with a status/i];

const URL_CONTINUATION_PUNCT = "/_?&#=%~:+@,;-";

function isAsciiAlnum(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/** True when a console line references `url` at a URL boundary (not as a prefix of `/ws-other`). */
function mentionsSocketUrl(text: string, url: string): boolean {
  let from = 0;
  for (;;) {
    const idx = text.indexOf(url, from);
    if (idx < 0) return false;
    const after = idx + url.length;
    const next = text[after];
    const continuation =
      next !== undefined &&
      (isAsciiAlnum(next.charCodeAt(0)) ||
        URL_CONTINUATION_PUNCT.includes(next) ||
        (next === "." && text[after + 1] !== undefined && isAsciiAlnum(text.charCodeAt(after + 1))));
    if (!continuation) return true;
    from = after;
  }
}

/** Normalize ws:// and wss:// to the same host/path key (Playwright's Firefox driver reports wss:// sockets as ws://). */
function socketKey(url: string): string {
  if (url.startsWith("wss://")) return url.slice(6);
  if (url.startsWith("ws://")) return url.slice(5);
  return url;
}

function mentionsSocketKey(text: string, key: string): boolean {
  return mentionsSocketUrl(text, `wss://${key}`) || mentionsSocketUrl(text, `ws://${key}`);
}

/** True when a console line ends with ": <3-digit HTTP status>" other than ": 429". */
function hasNon429StatusSuffix(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 5 || trimmed.slice(-5, -3) !== ": ") return false;
  const code = trimmed.slice(-3);
  if (code === "429") return false;
  return (
    code.charCodeAt(0) >= 48 &&
    code.charCodeAt(0) <= 57 &&
    code.charCodeAt(1) >= 48 &&
    code.charCodeAt(1) <= 57 &&
    code.charCodeAt(2) >= 48 &&
    code.charCodeAt(2) <= 57
  );
}

/**
 * True when a frame of another origin than its page sent a request, such as an embedded widget or
 * video: its traffic is the embed's, not the application's. A request with no frame, such as a
 * service worker's, is not.
 */
export function fromForeignFrame(request: Request): boolean {
  try {
    const frame = request.frame();
    const top = frame.page().mainFrame();
    const origin = originOf(frame.url());
    return frame !== top && origin !== undefined && origin !== originOf(top.url());
  } catch {
    return false;
  }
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


/**
 * Playwright's `serviceWorkers: "block"` stubs `navigator.serviceWorker.register()` to resolve to
 * `undefined`, which violates `Promise<ServiceWorkerRegistration>` and throws TypeError in Workbox
 * and register-service-worker apps when they read `registration.waiting`. Keep service workers
 * blocked at the context level, and return an inert EventTarget shaped like a registration when
 * Playwright resolves to `undefined`.
 */
const SERVICE_WORKER_STUB = `(() => {
  const sw = globalThis.navigator && globalThis.navigator.serviceWorker;
  if (!sw || typeof sw.register !== "function") return;
  const original = sw.register.bind(sw);
  sw.register = function register(scriptURL, options) {
    return Promise.resolve(original(scriptURL, options)).then((reg) => {
      if (reg !== undefined) return reg;
      let scope = location.origin + "/";
      try {
        const base = new URL(String(scriptURL), location.href);
        scope = new URL((options && options.scope) || "./", base).href;
      } catch {}
      const stub = Object.assign(new EventTarget(), {
        installing: null,
        waiting: null,
        active: null,
        scope,
        updateViaCache: (options && options.updateViaCache) || "imports",
        onupdatefound: null,
        navigationPreload: {
          enable: () => Promise.resolve(),
          disable: () => Promise.resolve(),
          setHeaderValue: () => Promise.resolve(),
          getState: () => Promise.resolve({ enabled: false, headerValue: "" }),
        },
        pushManager: {
          getSubscription: () => Promise.resolve(null),
          permissionState: () => Promise.resolve("denied"),
          subscribe: () => Promise.reject(new DOMException("Push unavailable", "NotAllowedError")),
        },
        getNotifications: () => Promise.resolve([]),
        showNotification: () => Promise.resolve(),
        update: () => Promise.resolve(stub),
        unregister: () => Promise.resolve(false),
      });
      return stub;
    });
  };
})();`;

/** The page function a blocked SharedWorker reports to: it lists the attempt with the blocked writes. */
const BLOCKED_BINDING = "__breakmyappBlocked";

/** Replaces SharedWorker with one that reports the attempt as "SharedWorker /path" and throws, as a blocked request fails. */
const SHARED_WORKER_STUB = `(() => {
  if (typeof globalThis.SharedWorker !== "function") return;
  const report = globalThis.${BLOCKED_BINDING};
  globalThis.SharedWorker = function SharedWorker(url) {
    let where = String(url);
    try { where = new URL(url, location.href).pathname; } catch {}
    try { report("SharedWorker " + where); } catch {}
    throw new DOMException("BreakMyApp blocks SharedWorker without --allow-writes: its requests cannot be blocked", "SecurityError");
  };
})();`;

/** Where a blocked write went: its path on the target's origin, or its host and path on another. */
const pathOnly = (url: string): string => new URL(url).pathname;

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
  /** The target origin under test, used to classify application traffic even after redirects. */
  origin?: string;
  /** User patterns for requests to leave out of findings and coverage warnings. */
  ignore?: readonly string[];
  /** Lists the state-changing requests of every context this session opens. */
  ledger?: WriteLedger;
  /**
   * Which writes a context of this session may send, in the run and in every replay (WritePolicy).
   * Without --allow-writes, every POST, PUT, PATCH, and DELETE, to any origin and at any time, is
   * blocked before it leaves the browser, except a GraphQL POST whose operations are all queries
   * (isGraphQLRead), which only reads; with it, a write to the application's API on a remote
   * origin missing from writeOrigins is. The capture lists each one (`blockedWrites`): what the page
   * did after a blocked write is not what the application does, so it tests nothing. Chromium does
   * not route a beacon or a keepalive fetch from a page being left, so those still go out there;
   * GET requests and WebSocket messages are never blocked. Without a policy every write goes
   * through, as in `verify` and `replay`, which a person runs on purpose.
   */
  writes?: WritePolicy;
}

/** Resource types that can change routes, scripts, styles, or application state after an action. */
const SETTLE_TYPES = new Set(["document", "script", "stylesheet", "fetch", "xhr"]);
/** Quiet window after a main-frame document navigation (Playwright's 500 ms networkidle window plus 250 ms post-load). */
const LOAD_QUIET_MS = 750;
/** Quiet window after an in-page interaction once in-flight requests finish. */
const ACTION_QUIET_MS = 250;

/** How long a submit or a click waits for the page to load and its network to go quiet, at most. */
export const SETTLE_MS = 2_500;

export class BrowserSession {
  private constructor(
    private readonly browser: Browser,
    private readonly options: SessionOptions,
    /** In Chromium, where a route makes Playwright answer CORS preflights, what sends the real ones (preflightRefused). */
    private readonly preflights?: APIRequestContext,
  ) {}

  static async launch(options: SessionOptions): Promise<BrowserSession> {
    const name = options.browser ?? "chromium";
    const browser = await launchBrowser(name, { headed: options.headed });
    const preflights = options.writes && name === "chromium" ? await apiRequest.newContext({ ignoreHTTPSErrors: true }) : undefined;
    return new BrowserSession(browser, options, preflights);
  }

  get ledger(): WriteLedger | undefined {
    return this.options.ledger;
  }

  /**
   * The application's calls to another origin that got no answer the page could read and never
   * failed to connect, as "GET api.example.com/stats": a CORS block, in every engine. Their status
   * was not checked, so the run lists them instead of reading their silence as a pass.
   */
  readonly unreadRequests = new Set<string>();

  /**
   * Redacted, deduplicated application-traffic endpoints that answered HTTP 429 in non-replay
   * contexts, recorded after CORS demotion has run.
   */
  readonly rateLimitedRequests = new Set<string>();

  /**
   * With --allow-writes: the remote origins of the application's API that the run did not write to
   * because writeOrigins does not list them, so the report can say which to add.
   */
  readonly unlistedOrigins = new Set<string>();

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
    await context.addInitScript(SERVICE_WORKER_STUB);
    this.options.ledger?.watch(context);
    if (opts.trace) {
      await context.tracing.start({ screenshots: true, snapshots: true });
    }
    const page = await context.newPage();
    const session = new SessionContext(
      context,
      page,
      opts.trace === true,
      viewport,
      this.unreadRequests,
      this.rateLimitedRequests,
      this.options.origin ?? this.options.writes?.origin,
      this.options.ignore ?? [],
      this.options.writes,
    );
    if (this.options.writes) await session.guardWrites(this.options.writes, this.unlistedOrigins, this.preflights);
    return session;
  }

  async close(): Promise<void> {
    await this.browser.close().catch(() => undefined);
    await this.preflights?.dispose().catch(() => undefined);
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
  /** Enforce live effective HTML form-submission policy inside performAction (disabled only when verifying already-recorded steps). */
  enforceFormPolicy = true;
  /**
   * Keep a dialog open until answerDialog is called, instead of dismissing it, so the agent can read it
   * and choose. Only for contexts whose every action goes through withDialogs: a click waits as long as
   * a dialog is open.
   */
  holdDialogs = false;
  /**
   * When a confirm dialog is dismissed, hold back the state-changing requests the page then sends to
   * its own origin or its API (isAppTraffic): Cancel must send nothing, and a page that sends it anyway must not get it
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
  /** Calls this context saw get no answer the page could read (noteUnread). */
  private unread: Array<{ address: string; errorText: string }> = [];
  /** Count of HTTP 429 WebSocket handshake rejections in this capture, keyed by scheme-free host/path. */
  private readonly rateLimitedSockets = new Map<string, number>();
  private readonly inFlight = new Set<Request>();
  private readonly requestWaiters = new Set<() => void>();
  private readonly idleWaiters = new Set<() => void>();
  private settlingDocument = false;

  constructor(
    readonly context: BrowserContext,
    readonly page: Page,
    private readonly tracing: boolean,
    readonly viewport: Viewport,
    /** Where this context lists the calls whose status it could not check (BrowserSession.unreadRequests). */
    private readonly unreadRequests = new Set<string>(),
    /** Where this context lists application-traffic endpoints answered with HTTP 429 (BrowserSession.rateLimitedRequests). */
    private readonly rateLimitedRequests = new Set<string>(),
    /** Configured target origin under test, when known. */
    private readonly targetOrigin?: string,
    /** User --ignore patterns excluded from rate-limit coverage notes. */
    private readonly ignore: readonly string[] = [],
    /** Active run write policy, when write guarding is configured. */
    readonly writePolicy?: WritePolicy,
  ) {
    page.setDefaultTimeout(5_000);
    page.setDefaultNavigationTimeout(15_000);
    page.on("pageerror", (error) => {
      const text = stripRejectionPrefix(`${error.name}: ${error.message}`);
      this.lastCaptureAt = Date.now();
      this.pageErrors.push({ type: "pageerror", text, stack: error.stack });
    });
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      const blocked = corsBlockedAddress(text);
      if (blocked) this.markCorsBlocked(blocked);
      if (NOISE_CONSOLE.some((pattern) => pattern.test(text))) return;
      this.lastCaptureAt = Date.now();
      this.consoleErrors.push({ type: "console", text, url: message.location().url });
    });
    page.on("websocket", (ws) => {
      ws.on("socketerror", (error) => {
        this.lastCaptureAt = Date.now();
        if (error.trim().endsWith(": 429")) {
          const key = socketKey(ws.url());
          this.rateLimitedSockets.set(key, (this.rateLimitedSockets.get(key) ?? 0) + 1);
        }
      });
    });
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) this.settlingDocument = true;
      const previous = request.redirectedFrom();
      if (previous) this.inFlight.delete(previous);
      if (!this.shouldTrackForSettle(request)) {
        if (previous && this.inFlight.size === 0) this.wakeAll(this.idleWaiters);
        return;
      }
      this.inFlight.add(request);
      this.wakeAll(this.requestWaiters);
    });
    page.on("requestfinished", (request) => {
      this.finishInFlight(request);
    });
    page.on("requestfailed", (request) => {
      this.finishInFlight(request);
      if (this.blockedRequests.has(request) || fromForeignFrame(request)) return;
      const errorText = request.failure()?.errorText ?? "failed";
      const failure = netErrorCode(errorText) ?? errorText;
      if (failure === "net::ERR_ABORTED") return;
      this.lastCaptureAt = Date.now();
      const event: NetworkEvent = {
        method: request.method(),
        url: request.url(),
        failure,
        resourceType: request.resourceType(),
        ...(isGraphQLRead(request) ? { graphqlRead: true } : {}),
        ...(isGraphQLRequest(request) ? { graphql: true } : {}),
        ...(isConnectRead(request) || isEngineIoControlPost(request) ? { rpcRead: true } : {}),
        ...(isEngineIoControlPost(request) ? { engineIoControl: true } : {}),
      };
      this.network.push(event);
      this.noteUnread(event, errorText);
    });
    page.on("response", (response) => {
      const request = response.request();
      const type = request.resourceType();
      const disposition = (response.headers()["content-disposition"] ?? "").split(";")[0]?.trim().toLowerCase();
      if ((type !== "script" && type !== "stylesheet") || response.status() >= 400 || disposition === "attachment") {
        this.finishInFlight(request);
      }
      if (response.status() < 400 && !isAppRequest({ resourceType: type })) return;
      if (fromForeignFrame(request)) return;
      const write = isWriteMethod(request.method(), { withDelete: true });
      const body = write ? request.postDataBuffer() : null;
      const sentInvalidEmail = write
        ? request.url().toLowerCase().includes("not-an-email") || Boolean(body && body.toString("latin1").toLowerCase().includes("not-an-email"))
        : undefined;
      this.lastCaptureAt = Date.now();
      this.network.push({
        method: request.method(),
        url: response.url(),
        status: response.status(),
        resourceType: type,
        ...(isGraphQLRead(request) ? { graphqlRead: true } : {}),
        ...(isGraphQLRequest(request) ? { graphql: true } : {}),
        ...(isConnectRead(request) || isEngineIoControlPost(request) ? { rpcRead: true } : {}),
        ...(isEngineIoControlPost(request) ? { engineIoControl: true } : {}),
        ...(sentInvalidEmail !== undefined ? { sentInvalidEmail } : {}),
        ...(type === "document" ? { mainFrame: request.frame() === page.mainFrame() } : {}),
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
    page.on("close", () => {
      this.inFlight.clear();
      this.wakeAll(this.idleWaiters);
      this.wakeAll(this.requestWaiters);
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
   * guard, the state-changing requests the page then sends to its own origin or its API
   * (isAppTraffic), other than a GraphQL query (isGraphQLRead), are held back and recorded with
   * HELD_AFTER_DISMISS. ConnectRPC/gRPC-Web POSTs stay held here because Protobuf POST bodies carry
   * no wire-level side-effect-free guarantee (unlike parsed GraphQL queries), while heldWrites
   * filters out `rpcRead` so background Connect polls do not trigger false dismissed-confirm
   * findings. The route is set before the action: a browser answers no routing command while a
   * dialog is open. Requests before the dismissal pass as always.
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
      if (!this.confirmDismissed || !isWriteMethod(request.method(), { withDelete: true }) || isGraphQLRead(request) || !isAppTraffic(request.url(), request.resourceType(), origin)) return route.fallback();
      this.blockedRequests.add(request);
      this.finishInFlight(request);
      this.lastCaptureAt = Date.now();
      this.network.push({
        method: request.method(),
        url: request.url(),
        failure: HELD_AFTER_DISMISS,
        resourceType: request.resourceType(),
        ...(isConnectRead(request) || isEngineIoControlPost(request) ? { rpcRead: true } : {}),
        ...(isEngineIoControlPost(request) ? { engineIoControl: true } : {}),
      });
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
   * Block every write the context sends from now on that the policy does not allow (writeAllowed):
   * a POST, PUT, PATCH, or DELETE, from the page or a page load, while an action runs or after it
   * returned. A GraphQL POST whose operations are all queries reads, so it is not one (isGraphQLRead).
   * A context route sees them all, since service workers are blocked, except in Chromium a
   * beacon or a keepalive fetch from a page being left, which skips routing (test/browser/nowrites.test.ts
   * pins it), and a SharedWorker's, which is why one cannot start without --allow-writes. Each one
   * goes into the capture as "POST /path" on the target's origin and "POST host/path" on another,
   * and a remote origin that writeOrigins does not list goes into `unlisted`. Page routes, such as
   * the guard after a dismissed confirm, run first.
   */
  async guardWrites(policy: WritePolicy, unlisted: Set<string>, preflights?: APIRequestContext): Promise<void> {
    const { origin } = policy;
    // A SharedWorker's requests skip context routing in every engine, so without --allow-writes one
    // cannot start: the page gets a SharedWorker that throws. Like a blocked request, the attempt goes
    // into the capture's blocked writes, so what the page does without its worker is not read as the
    // application's doing: no finding comes from it and no replay that meets it confirms anything.
    // With --allow-writes it starts, and what it writes is not held to writeOrigins.
    if (!policy.allowWrites) {
      await this.context.exposeBinding(BLOCKED_BINDING, (_source, what: unknown) => {
        this.lastCaptureAt = Date.now();
        this.blockedWrites.push(String(what));
      });
      await this.context.addInitScript(SHARED_WORKER_STUB);
    }
    await this.context.route("**/*", async (route) => {
      const request = route.request();
      const write = isWriteMethod(request.method(), { withDelete: true }) && !isGraphQLRead(request);
      if (!write || writeAllowed(request.url(), request.resourceType(), policy)) {
        // This route makes Playwright answer Chromium's CORS preflights, so the real one is sent here,
        // and a request the server refuses there fails as the browser would fail it.
        const refused = preflights ? await preflightRefused(request, preflights) : false;
        if (refused === false) return route.fallback();
        return route.abort(refused ? "failed" : "connectionrefused");
      }
      if (policy.allowWrites) unlisted.add(new URL(request.url()).origin);
      this.blockedRequests.add(request);
      this.finishInFlight(request);
      this.lastCaptureAt = Date.now();
      this.blockedWrites.push(`${request.method().toUpperCase()} ${requestName(request.url(), origin, pathOnly)}`);
      return route.abort("blockedbyclient");
    });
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

  /** Harvests redacted, deduplicated HTTP 429 app-traffic endpoints from pending network events. */
  private collectRateLimited(): void {
    if (this.tracing) return;
    const origin = this.targetOrigin ?? originOf(this.page.url());
    if (!origin) return;
    for (const event of this.network) {
      if (
        event.status === 429 &&
        isAppTraffic(event.url, event.resourceType, origin) &&
        !(inScope(event.url, origin) && thirdPartyVendor(event.url)) &&
        !isIgnored(event.url, this.ignore)
      ) {
        this.rateLimitedRequests.add(redactString(`${event.method} ${requestName(event.url, origin, routePattern)}`));
      }
    }
  }

  /**
   * Start a capture afresh. A write blocked since the last flush stays: it can be the late save of
   * the action before, such as a debounced autosave, and the capture it lands in then tests
   * nothing. Only a flush hands it on.
   */
  resetCapture(): void {
    this.collectRateLimited();
    this.pageErrors = [];
    this.consoleErrors = [];
    this.network = [];
    this.navigations = [];
    this.rateLimitedSockets.clear();
  }

  /** What the context has seen since the last flush, without clearing it. */
  peekCapture(): Capture {
    // The browser's own lines about a call it gave the page no answer to are about that call, which the
    // network capture holds: each engine words them its own way, so they are told by the call, not the words.
    const own = (event: ConsoleEvent) => !this.unread.some(({ address, errorText }) => event.text === errorText || event.text.includes(address));
    const remaining = new Map(this.rateLimitedSockets);
    const consoleErrors = this.consoleErrors.filter((event) => {
      if (!own(event)) return false;
      if (hasNon429StatusSuffix(event.text)) return true;
      for (const [key, count] of remaining) {
        if (count > 0 && mentionsSocketKey(event.text, key)) {
          remaining.set(key, count - 1);
          return false;
        }
      }
      return true;
    });
    return {
      pageErrors: this.pageErrors.filter(own),
      consoleErrors,
      network: [...this.network],
      navigations: [...this.navigations],
      ...(this.blockedWrites.length ? { blockedWrites: [...this.blockedWrites] } : {}),
    };
  }

  /**
   * A call to another origin than the page's that failed without an answer and without a connection
   * error: the browser kept the answer from the page, as CORS does. Its status is not checked: the
   * run lists it (unreadRequests), and the console lines and page errors the browser writes about it,
   * which name its address or repeat its error text, are left out of the capture.
   */
  private noteUnread(event: NetworkEvent, errorText: string): void {
    const page = originOf(this.page.url());
    if (!page || originOf(event.url) === page || isConnectionError(event.failure)) return;
    const url = new URL(event.url);
    this.unread.push({ address: `${url.host}${url.pathname}`, errorText });
    if (isAppTraffic(event.url, event.resourceType, page)) this.unreadRequests.add(`${event.method} ${url.host}${url.pathname}`);
  }

  /**
   * Firefox hands Playwright the response CORS kept from the page, with its status, and reports the
   * block afterwards in a console line that names the address: its only report of it. Record the
   * response as Chromium and WebKit record such a call: failed, with no status.
   */
  private markCorsBlocked(address: string): void {
    const event = [...this.network].reverse().find((item) => item.url === address && item.status !== undefined);
    if (!event) return;
    delete event.status;
    event.failure = "net::ERR_FAILED";
    this.noteUnread(event, "");
  }

  flushCapture(): Capture {
    const capture = this.peekCapture();
    this.resetCapture();
    this.blockedWrites = [];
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

  private wakeAll(waiters: Set<() => void>): void {
    for (const wake of [...waiters]) wake();
  }

  private shouldTrackForSettle(request: Request): boolean {
    const type = request.resourceType();
    if (!SETTLE_TYPES.has(type)) return false;
    if (this.blockedRequests.has(request) || fromForeignFrame(request)) return false;
    const url = request.url();
    if (!url.startsWith("http://") && !url.startsWith("https://")) return false;
    if (request.isNavigationRequest() && request.frame() === this.page.mainFrame()) return true;
    const pageOrigin = originOf(this.page.url());
    if (pageOrigin === undefined) return !thirdPartyVendor(url);
    if (!isAppTraffic(url, type, pageOrigin)) return false;
    return originOf(url) !== pageOrigin || !thirdPartyVendor(url);
  }

  private finishInFlight(request: Request): void {
    if (!this.inFlight.delete(request)) return;
    if (this.inFlight.size === 0) this.wakeAll(this.idleWaiters);
  }

  private waitForIdle(timeoutMs: number): Promise<void> {
    if (this.inFlight.size === 0 || timeoutMs <= 0 || this.page.isClosed()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.idleWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      timer.unref();
      this.idleWaiters.add(done);
    });
  }

  private waitForRequest(timeoutMs: number): Promise<boolean> {
    if (this.inFlight.size > 0) return Promise.resolve(true);
    if (timeoutMs <= 0 || this.page.isClosed()) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const finish = (started: boolean) => {
        clearTimeout(timer);
        this.requestWaiters.delete(onStart);
        resolve(started);
      };
      const onStart = () => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref();
      this.requestWaiters.add(onStart);
    });
  }

  /**
   * Wait for the document to load and for in-flight application requests (including follow-up
   * route chunks and API calls started within a quiet window) to finish, up to `ms` after load.
   * Playwright's `networkidle` state resolves immediately after a document's first idle period, so
   * SPA submissions and client-side navigations need explicit request tracking.
   */
  async settle(ms = SETTLE_MS): Promise<void> {
    await this.page.waitForLoadState("load", { timeout: ms }).catch(() => undefined);
    const deadline = Date.now() + ms;
    try {
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0 || this.page.isClosed()) break;
        if (this.inFlight.size > 0) {
          await this.waitForIdle(remaining);
          continue;
        }
        await this.page.waitForLoadState("load", { timeout: remaining }).catch(() => undefined);
        const afterLoad = deadline - Date.now();
        if (afterLoad <= 0 || this.page.isClosed()) break;
        const quietMs = this.settlingDocument ? LOAD_QUIET_MS : ACTION_QUIET_MS;
        const started = await this.waitForRequest(Math.min(quietMs, afterLoad));
        if (!started && this.inFlight.size === 0) break;
      }
    } finally {
      // Evict any unanswered long-polling request so it does not stall later actions.
      this.settlingDocument = false;
      this.inFlight.clear();
    }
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
    if (!this.tracing && !this.page.isClosed() && this.network.some((event) => event.status === 429)) {
      // Allow any late Firefox console CORS-demotion event to clear status before collecting 429s.
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    this.collectRateLimited();
    await this.context.close().catch(() => undefined);
  }
}
