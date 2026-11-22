import { chromium, firefox, webkit, type BrowserType, type LaunchOptions } from "playwright";
import type { BrowserName } from "../core/types.js";

export const BROWSER_NAMES: readonly BrowserName[] = ["chromium", "firefox", "webkit"];

export function isBrowserName(value: string): value is BrowserName {
  return (BROWSER_NAMES as readonly string[]).includes(value);
}

export function browserType(name: BrowserName): BrowserType {
  return { chromium, firefox, webkit }[name];
}

/**
 * Firefox keeps what forms sent and lists it under a field with the same name. The list opens on
 * top of the page, over a button below the field, and takes the click meant for that button: the
 * form is not sent. A run types the same values into many forms, so it runs Firefox without the list.
 */
export const FIREFOX_PREFS: Record<string, string | number | boolean> = { "browser.formfill.enable": false };

/** What an engine is launched with, besides headless or headed. */
export function launchOptions(name: BrowserName): LaunchOptions {
  return name === "firefox" ? { firefoxUserPrefs: { ...FIREFOX_PREFS } } : {};
}

/**
 * The clipboard permissions each engine accepts. A real user's browser lets the page write to the
 * clipboard, so without them every "Copy" button logs an error. Firefox rejects both names and
 * WebKit rejects clipboard-write, so an unsupported name would stop the context from opening.
 */
export function clipboardPermissions(name: BrowserName): string[] {
  if (name === "chromium") return ["clipboard-read", "clipboard-write"];
  if (name === "webkit") return ["clipboard-read"];
  return [];
}

// Firefox reports network errors as NS_* codes.
const FIREFOX_CODES: Record<string, string> = {
  NS_BINDING_ABORTED: "ERR_ABORTED",
  NS_ERROR_ABORT: "ERR_ABORTED",
  NS_ERROR_REDIRECT_LOOP: "ERR_TOO_MANY_REDIRECTS",
  NS_ERROR_CONNECTION_REFUSED: "ERR_CONNECTION_REFUSED",
  NS_ERROR_NET_RESET: "ERR_CONNECTION_RESET",
  NS_ERROR_NET_INTERRUPT: "ERR_CONNECTION_CLOSED",
  NS_ERROR_NET_TIMEOUT: "ERR_TIMED_OUT",
  NS_ERROR_UNKNOWN_HOST: "ERR_NAME_NOT_RESOLVED",
  NS_ERROR_OFFLINE: "ERR_INTERNET_DISCONNECTED",
  NS_ERROR_CONTENT_BLOCKED: "ERR_BLOCKED_BY_CLIENT",
  NS_ERROR_PORT_ACCESS_NOT_ALLOWED: "ERR_UNSAFE_PORT",
  NS_ERROR_CORRUPTED_CONTENT: "ERR_INVALID_RESPONSE",
  NS_ERROR_NET_EMPTY_RESPONSE: "ERR_EMPTY_RESPONSE",
  NS_ERROR_FAILURE: "ERR_FAILED",
};

// WebKit's sentence for a response CORS keeps from the page, in its console and as a failed request.
const WEBKIT_CORS =
  /^(?:Origin \S+ is not allowed by Access-Control-Allow-Origin\.(?: Status code: \d+)?|Cannot use wildcard in Access-Control-Allow-Origin when credentials flag is true\.|Credentials flag is true, but Access-Control-Allow-Credentials is not "true"\.)$/;

// Each engine's whole sentence for its report that CORS kept a response from the page, as Playwright
// 1.65 hands it over: Chromium's console line, Firefox's console line, WebKit's console line, and the
// page error WebKit raises even when the page catches the failed fetch. Only these sentences are the
// browser's: an application's own error that mentions a CORS header is kept.
const CORS_SENTENCES = [
  /^Access to (?:fetch|XMLHttpRequest) at '[^']*' from origin '[^']*' has been blocked by CORS policy: /,
  /^\[JavaScript Error: "Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at /,
  WEBKIT_CORS,
  /^(?:Fetch API|XMLHttpRequest) cannot load .+ due to access control checks\.$/,
];

/**
 * True when a console line or page error is the browser's own report of a CORS block. The network
 * capture records the request itself, as net::ERR_FAILED in every engine.
 */
export function isCorsReport(text: string): boolean {
  return CORS_SENTENCES.some((pattern) => pattern.test(text));
}

/**
 * The address a Firefox CORS report names. Firefox hands Playwright the response CORS kept from the
 * page, with its status, where Chromium and WebKit report a failed request; the session records the
 * request as they do once Firefox reports the block.
 */
export function corsBlockedAddress(text: string): string | undefined {
  return /Cross-Origin Request Blocked: .*? at \u2018?(\S+?)\u2019?\. \(Reason/.exec(text)?.[1];
}

// WebKit reports network errors as sentences. They differ between macOS (CFNetwork) and Linux (libsoup).
const WEBKIT_PATTERNS: Array<[RegExp, string]> = [
  [/too many (http )?redirects|cannot follow more than \d+ redirections/i, "ERR_TOO_MANY_REDIRECTS"],
  [/could not connect|connection refused/i, "ERR_CONNECTION_REFUSED"],
  [/hostname could not be found|name or service not known|error resolving/i, "ERR_NAME_NOT_RESOLVED"],
  [/network connection was lost|connection (was )?(reset|closed|terminated)/i, "ERR_CONNECTION_CLOSED"],
  [/timed out/i, "ERR_TIMED_OUT"],
  [/internet connection appears to be offline/i, "ERR_INTERNET_DISCONNECTED"],
  [/^(load request )?cancell?ed\.?$|operation was cancell?ed|frame load interrupted/i, "ERR_ABORTED"],
  // A response CORS keeps from the page. WebKit names its status; Chromium does not, so neither does the code.
  [WEBKIT_CORS, "ERR_FAILED"],
];

/**
 * The Chromium net:: code for a network error reported by any engine, so the same failure gets the
 * same title and signature in every engine. Returns undefined when the text is not a known network error.
 */
export function netErrorCode(text: string): string | undefined {
  const line = (text.split("\n")[0] ?? "").replace(/^\w+\.\w+: /, "").trim();
  const chromium = line.match(/net::[A-Z_]+/);
  if (chromium) return chromium[0];
  const firefox = line.match(/\bNS_[A-Z_]+\b/);
  if (firefox && FIREFOX_CODES[firefox[0]]) return `net::${FIREFOX_CODES[firefox[0]]}`;
  for (const [pattern, code] of WEBKIT_PATTERNS) {
    if (pattern.test(line)) return `net::${code}`;
  }
  return undefined;
}

/** WebKit puts this before the error of a rejected promise. Chromium and Firefox report the error alone. */
export function stripRejectionPrefix(text: string): string {
  return text.replace(/^Unhandled Promise Rejection: /, "");
}
