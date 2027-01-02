import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium, firefox, webkit, type Browser, type BrowserType, type LaunchOptions } from "playwright";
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

/** Path to the Playwright CLI of the Playwright package that BreakMyApp resolved. */
export function playwrightCliPath(): string {
  const require = createRequire(import.meta.url);
  return path.join(path.dirname(require.resolve("playwright/package.json")), "cli.js");
}

/**
 * What Playwright says in every engine when a load becomes a file to save. The page's `download` event
 * can come later than this error in WebKit.
 */
export const DOWNLOAD_STARTED = "Download is starting";

/** Arguments passed to Node to download a missing Playwright browser binary. */
export function installArgs(name: BrowserName, headless: boolean, isTTY = Boolean(process.stderr.isTTY)): string[] {
  const args = [playwrightCliPath(), "install"];
  if (!isTTY) args.push("--no-progress");
  if (name === "chromium" && headless) args.push("--only-shell");
  args.push(name);
  return args;
}

// Playwright attaches no error code when a browser binary is missing; both BrowserType.launch paths
// in playwright-core put this exact text before the missing binary path.
function isMissingBrowserError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("Executable doesn't exist");
}

function installerErrorDetail(output: string): string | undefined {
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const errorLine = lines.find((line) => line.startsWith("Error:") || line.includes("Error: "));
  if (errorLine) return errorLine;
  return [...lines].reverse().find((line) => !line.startsWith("at ") && line !== "}" && line !== "};");
}

const inFlightInstalls = new Map<string, Promise<void>>();
const completedInstalls = new Map<string, number>();

function installBrowser(name: BrowserName, headless: boolean, launchError: unknown): Promise<void> {
  const key = `${name}:${headless ? "headless" : "headed"}`;
  const running = inFlightInstalls.get(key);
  if (running) return running;
  const task = new Promise<void>((resolve, reject) => {
    process.stderr.write(`Downloading ${name} for Playwright (first run)...\n`);
    const child = spawn(process.execPath, installArgs(name, headless), {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdoutText = "";
    let stderrText = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutText += chunk.toString();
      process.stderr.write(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrText += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on("error", (err) => {
      reject(new Error(`Failed to run Playwright browser installer for ${name}: ${err.message}`, { cause: launchError }));
    });
    child.on("close", (code, signal) => {
      if (code === 0) {
        completedInstalls.set(key, (completedInstalls.get(key) ?? 0) + 1);
        resolve();
        return;
      }
      const detail = installerErrorDetail(`${stderrText}\n${stdoutText}`);
      const why = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`;
      reject(
        new Error(
          `Failed to download ${name} for Playwright (${why})${detail ? `: ${detail}` : ""}`,
          { cause: launchError },
        ),
      );
    });
  }).finally(() => {
    inFlightInstalls.delete(key);
  });
  inFlightInstalls.set(key, task);
  return task;
}

/**
 * Launch the requested Playwright browser. When the binary for BreakMyApp's Playwright version is
 * not installed yet, download it once (writing progress only to stderr so JSON and MCP stdout stay
 * clean) and retry the launch.
 */
export async function launchBrowser(name: BrowserName, options: { headed?: boolean } = {}): Promise<Browser> {
  const headless = !options.headed;
  const key = `${name}:${headless ? "headless" : "headed"}`;
  const launchOpts: LaunchOptions = { headless, ...launchOptions(name) };
  const completedBefore = completedInstalls.get(key) ?? 0;
  try {
    return await browserType(name).launch(launchOpts);
  } catch (error) {
    if (!isMissingBrowserError(error)) throw error;
    if ((completedInstalls.get(key) ?? 0) === completedBefore) {
      await installBrowser(name, headless, error);
    }
  }
  try {
    return await browserType(name).launch(launchOpts);
  } catch (error) {
    if (!isMissingBrowserError(error)) throw error;
    await installBrowser(name, headless, error);
  }
  return browserType(name).launch(launchOpts);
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
export const FIREFOX_CODES: Record<string, string> = {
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


/**
 * The address a Firefox CORS report names. Firefox hands Playwright the response CORS kept from the
 * page, with its status, where Chromium and WebKit report a failed request; the session records the
 * request as they do once Firefox reports the block.
 */
export const CORS_BLOCKED_PATTERN = /Cross-Origin Request Blocked: .*? at \u2018?(\S+?)\u2019?\. \(Reason/;

export function corsBlockedAddress(text: string): string | undefined {
  return CORS_BLOCKED_PATTERN.exec(text)?.[1];
}

// WebKit reports network errors as sentences. They differ between macOS (CFNetwork) and Linux (libsoup).
export const WEBKIT_PATTERNS: Array<[RegExp, string]> = [
  [/too many (http )?redirects|cannot follow more than \d+ redirections/i, "ERR_TOO_MANY_REDIRECTS"],
  [/could not connect|connection refused/i, "ERR_CONNECTION_REFUSED"],
  [/hostname could not be found|name or service not known|error resolving/i, "ERR_NAME_NOT_RESOLVED"],
  [/network connection was lost|connection (was )?(reset|closed|terminated)/i, "ERR_CONNECTION_CLOSED"],
  [/timed out/i, "ERR_TIMED_OUT"],
  [/internet connection appears to be offline/i, "ERR_INTERNET_DISCONNECTED"],
  [/^(load request )?cancell?ed\.?$|operation was cancell?ed|frame load interrupted/i, "ERR_ABORTED"],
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
