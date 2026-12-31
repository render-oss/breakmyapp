import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { BrowserContext, Page } from "playwright";
import { z } from "zod";
import { launchBrowser } from "../browser/engines.js";
import { VIEWPORTS } from "../browser/session.js";
import type { BrowserName } from "./types.js";

/** Default Playwright storage state path written by `breakmyapp login`. */
export const DEFAULT_AUTH_FILE = path.join(".breakmyapp", "auth.json");

const cookieSchema = z.looseObject({
  name: z.string().min(1),
  value: z.string(),
  domain: z.string().min(1),
  path: z.string().min(1),
  expires: z.number().optional(),
  httpOnly: z.boolean().optional(),
  secure: z.boolean().optional(),
  sameSite: z.enum(["Strict", "Lax", "None"]).optional(),
});

const originStateSchema = z.looseObject({
  origin: z.string().min(1),
  localStorage: z.array(z.looseObject({ name: z.string(), value: z.string() })),
});

const storageStateSchema = z
  .looseObject({
    cookies: z.array(cookieSchema).optional(),
    origins: z.array(originStateSchema).optional(),
  })
  .refine((value) => value.cookies !== undefined || value.origins !== undefined, {
    message: "Storage state must include cookies or origins.",
  });

export interface AuthInspection {
  cookies: number;
  origins: number;
  localStorageEntries: number;
  warning?: string;
}

/**
 * Formats a `npx breakmyapp login ...` recovery hint using bare origin only (stripping path,
 * query, and hash so sensitive URL parameters never appear in diagnostics) and adding `--out`
 * when a non-default storage state path was used.
 */
export function loginCommandHint(targetUrlOrOrigin?: string, outFile?: string, cwd = process.cwd()): string {
  let target = "<url>";
  if (targetUrlOrOrigin) {
    try {
      target = new URL(targetUrlOrOrigin).origin;
    } catch {
      target = "<url>";
    }
  }
  if (!outFile) return `npx breakmyapp login ${target}`;
  const resolvedOut = path.resolve(cwd, outFile);
  const resolvedDefault = path.resolve(cwd, DEFAULT_AUTH_FILE);
  if (resolvedOut === resolvedDefault) return `npx breakmyapp login ${target}`;
  const rel = path.relative(cwd, resolvedOut);
  const displayOut = rel && !rel.startsWith("..") ? rel : outFile;
  return `npx breakmyapp login ${target} --out ${displayOut}`;
}

/** RFC 6265 domain matching: leading-dot domains match subdomains, host-only domains match exact host only. */
function cookieMatchesHost(cookieDomain: string, hostname: string): boolean {
  const host = hostname.toLowerCase();
  const raw = cookieDomain.toLowerCase();
  if (!raw) return false;
  if (raw.startsWith(".")) {
    const domain = raw.slice(1);
    return Boolean(domain) && (host === domain || host.endsWith(`.${domain}`));
  }
  return host === raw;
}

/**
 * Validates a Playwright storage state JSON file and warns when it is empty or contains expired
 * cookies for the target origin. Throws a single-line Error without echoing file contents when
 * the file is missing or malformed.
 */
export function inspectAuthFile(filePath: string, targetOrigin?: string, nowMs = Date.now()): AuthInspection {
  if (!existsSync(filePath)) {
    throw new Error(`Storage state file not found: ${filePath}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    throw new Error(`${filePath} is not valid JSON.`);
  }
  const parsed = storageStateSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `${filePath} is not a valid Playwright storage state: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`).join("; ")}`,
    );
  }
  const { cookies = [], origins = [] } = parsed.data;
  const localStorageEntries = origins.reduce((total, entry) => total + entry.localStorage.length, 0);
  const originsWithStorage = origins.filter((entry) => entry.localStorage.length > 0).length;
  const loginHint = loginCommandHint(targetOrigin, filePath);

  if (cookies.length === 0 && localStorageEntries === 0) {
    return {
      cookies: 0,
      origins: 0,
      localStorageEntries: 0,
      warning: `${filePath} contains no cookies or localStorage entries. Run "${loginHint}" to sign in and save a session.`,
    };
  }

  let host: string | undefined;
  let normalizedOrigin: string | undefined;
  if (targetOrigin) {
    try {
      const parsedUrl = new URL(targetOrigin);
      host = parsedUrl.hostname.toLowerCase();
      normalizedOrigin = parsedUrl.origin;
    } catch {
      // Ignore malformed origin hints and fall back to checking all cookies.
    }
  }

  const isExpired = (expires: number | undefined): boolean => expires !== undefined && expires > 0 && expires * 1000 <= nowMs;

  if (host) {
    const matching = cookies.filter((cookie) => cookieMatchesHost(cookie.domain, host));
    const matchingExpired = matching.filter((cookie) => isExpired(cookie.expires)).length;
    const matchingLive = matching.length - matchingExpired;
    const matchingStorage = origins
      .filter((entry) => entry.origin === normalizedOrigin)
      .reduce((total, entry) => total + entry.localStorage.length, 0);
    if (matchingExpired > 0 && matchingLive === 0 && matchingStorage === 0) {
      return {
        cookies: cookies.length,
        origins: originsWithStorage,
        localStorageEntries,
        warning: `All saved cookies for ${host} in ${filePath} have expired. Run "${loginHint}" to refresh the session.`,
      };
    }
    if (matchingExpired > 0) {
      return {
        cookies: cookies.length,
        origins: originsWithStorage,
        localStorageEntries,
        warning: `${matchingExpired} saved cookie${matchingExpired === 1 ? "" : "s"} for ${host} in ${filePath} ${matchingExpired === 1 ? "has" : "have"} expired. If pages redirect to sign-in, run "${loginHint}" to refresh the session.`,
      };
    }
  } else {
    const totalExpired = cookies.filter((cookie) => isExpired(cookie.expires)).length;
    const totalLive = cookies.length - totalExpired;
    if (totalExpired > 0 && totalLive === 0 && localStorageEntries === 0) {
      return {
        cookies: cookies.length,
        origins: originsWithStorage,
        localStorageEntries,
        warning: `All saved cookies in ${filePath} have expired. Run "${loginHint}" to refresh the session.`,
      };
    }
  }

  return { cookies: cookies.length, origins: originsWithStorage, localStorageEntries };
}

function nearestExistingDir(targetPath: string, fallback: string): string {
  let current = path.dirname(targetPath);
  while (current !== path.dirname(current)) {
    if (existsSync(current)) return current;
    current = path.dirname(current);
  }
  return existsSync(fallback) ? fallback : process.cwd();
}

function isInsideGitWorkTree(dir: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: dir, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Keeps saved session files out of version control without hiding committable `.breakmyapp/ignore.json`
 * and `.breakmyapp/badge.json`: files inside `.breakmyapp/` are added to `.breakmyapp/.gitignore`
 * (verified with `git check-ignore` inside a git worktree), and files elsewhere inside a git worktree
 * trigger a warning when not already ignored.
 */
export function ensureAuthGitignored(outFile: string, cwd = process.cwd()): { gitignored: boolean; warning?: string } {
  const resolved = path.resolve(cwd, outFile);
  const dir = path.dirname(resolved);
  const base = path.basename(resolved);
  if (path.basename(dir) === ".breakmyapp") {
    mkdirSync(dir, { recursive: true });
    const ignorePath = path.join(dir, ".gitignore");
    const existing = existsSync(ignorePath) ? readFileSync(ignorePath, "utf8") : "";
    const lines = existing
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const entry = `/${base}`;
    if (!lines.includes(entry) && !lines.includes(base) && !lines.includes("*")) {
      const prefix = existing.length === 0 ? "" : existing.endsWith("\n") ? existing : `${existing}\n`;
      writeFileSync(ignorePath, `${prefix}${entry}\n`);
    }
    if (isInsideGitWorkTree(dir)) {
      try {
        execFileSync("git", ["check-ignore", "-q", "--", resolved], { cwd: dir, stdio: "ignore" });
      } catch {
        throw new Error(`Git still does not ignore ${path.relative(cwd, resolved) || outFile}. Check repository .gitignore rules before saving session cookies.`);
      }
    }
    return { gitignored: true };
  }

  const probeDir = nearestExistingDir(resolved, cwd);
  if (!isInsideGitWorkTree(probeDir)) return { gitignored: false };
  try {
    execFileSync("git", ["check-ignore", "-q", "--", resolved], { cwd: probeDir, stdio: "ignore" });
    return { gitignored: true };
  } catch {
    const rel = path.relative(cwd, resolved) || outFile;
    return { gitignored: false, warning: `Keep ${rel} out of version control: it holds live session cookies.` };
  }
}

/**
 * Validates and prepares the destination path BEFORE launching the browser or writing session
 * cookies: refuses git-tracked paths and establishes `.breakmyapp/.gitignore` protection upfront.
 */
export function prepareAuthDestination(outFile: string, cwd = process.cwd()): { resolved: string; gitignored: boolean; warning?: string } {
  const resolved = path.resolve(cwd, outFile);
  if (existsSync(resolved) && statSync(resolved).isDirectory()) {
    throw new Error(`Cannot write storage state to directory ${outFile}. Pass a file path such as ${DEFAULT_AUTH_FILE}.`);
  }
  const probeDir = nearestExistingDir(resolved, cwd);
  const rel = path.relative(cwd, resolved) || outFile;
  if (isInsideGitWorkTree(probeDir)) {
    let tracked = false;
    try {
      execFileSync("git", ["ls-files", "--error-unmatch", "--", resolved], { cwd: probeDir, stdio: "ignore" });
      tracked = true;
    } catch {
      tracked = false;
    }
    if (tracked) {
      throw new Error(`Refusing to write live session cookies to git-tracked file ${rel}. Untrack it with "git rm --cached ${rel}" or use ${DEFAULT_AUTH_FILE}.`);
    }
  }
  const gitignore = ensureAuthGitignored(resolved, cwd);
  return { resolved, ...gitignore };
}

/** Atomically writes a secret JSON payload through a private 0600 sibling temporary file. */
function writePrivateFileAtomically(resolved: string, payload: string): void {
  const dir = path.dirname(resolved);
  const base = path.basename(resolved);
  mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    writeFileSync(fd, payload, "utf8");
    closeSync(fd);
    fd = undefined;
    renameSync(tmpPath, resolved);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors during cleanup.
      }
    }
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup errors.
    }
    throw error;
  }
}

export type LoginWaitOutcome = "save" | "enter" | "window_close" | "disconnect" | "cancel";

export interface CaptureLoginOptions {
  targetUrl: string;
  outFile: string;
  browser?: BrowserName;
  headed?: boolean;
  cwd?: string;
  waitForDone?: (ctx: { page: Page; context: BrowserContext }) => Promise<LoginWaitOutcome>;
  log?: (message: string) => void;
}

export type CaptureLoginResult =
  | { cancelled: true }
  | {
      cancelled: false;
      file: string;
      cookies: number;
      origins: number;
      localStorageEntries: number;
      gitignored: boolean;
      warning?: string;
    };

function defaultWaitForDone(
  page: Page,
  context: BrowserContext,
  browser: { once: (event: "disconnected", listener: () => void) => unknown; off: (event: "disconnected", listener: () => void) => unknown },
): Promise<LoginWaitOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const rl = process.stdin.isTTY ? createInterface({ input: process.stdin }) : undefined;
    const finish = (outcome: LoginWaitOutcome) => {
      if (settled) return;
      settled = true;
      page.off("close", onWindowClose);
      context.off("close", onWindowClose);
      browser.off("disconnected", onDisconnect);
      process.off("SIGINT", onCancel);
      process.off("SIGTERM", onCancel);
      rl?.close();
      resolve(outcome);
    };
    const onWindowClose = () => finish("window_close");
    const onDisconnect = () => finish("disconnect");
    const onCancel = () => finish("cancel");
    page.once("close", onWindowClose);
    context.once("close", onWindowClose);
    browser.once("disconnected", onDisconnect);
    process.once("SIGINT", onCancel);
    process.once("SIGTERM", onCancel);
    rl?.once("line", () => finish("enter"));
  });
}

/**
 * Opens a browser window at `targetUrl` so the user can sign in interactively, then atomically
 * saves the Playwright storage state to `outFile` with mode 0600 and Git exclusion verified upfront.
 */
export async function captureLoginSession(options: CaptureLoginOptions): Promise<CaptureLoginResult> {
  const cwd = options.cwd ?? process.cwd();
  const destination = prepareAuthDestination(options.outFile, cwd);
  const browser = await launchBrowser(options.browser ?? "chromium", { headed: options.headed ?? true });
  let context: BrowserContext | undefined;
  let latestCookies: Awaited<ReturnType<BrowserContext["cookies"]>> | undefined;
  const latestOrigins = new Map<string, Array<{ name: string; value: string }>>();
  let lastSnapshotFailed = false;
  let snapshotting: Promise<void> | undefined;
  let snapshotQueued = false;

  // Collect cookies and live-page localStorage without calling context.storageState() while the user
  // is signing in (Playwright's storageState opens new foreground tabs for closed cross-origin SSO origins).
  const snapshot = (): Promise<void> => {
    if (!context) return Promise.resolve();
    if (snapshotting) {
      snapshotQueued = true;
      return snapshotting;
    }
    const active = context;
    snapshotting = (async () => {
      do {
        snapshotQueued = false;
        try {
          const cookies = await active.cookies();
          for (const openPage of active.pages()) {
            if (openPage.isClosed()) continue;
            const url = openPage.url();
            if (!url.startsWith("http://") && !url.startsWith("https://")) continue;
            try {
              const origin = new URL(url).origin;
              const entries = await openPage.evaluate(() =>
                Object.entries(window.localStorage).map(([name, value]) => ({ name, value })),
              );
              latestOrigins.set(origin, entries);
            } catch {
              // Ignore mid-navigation frames; cookies and previously captured origins stay intact.
            }
          }
          latestCookies = cookies;
          lastSnapshotFailed = false;
        } catch {
          lastSnapshotFailed = true;
        }
      } while (snapshotQueued && context === active);
      snapshotting = undefined;
    })();
    return snapshotting;
  };

  try {
    context = await browser.newContext({ viewport: VIEWPORTS.desktop });
    const page = await context.newPage();
    const onPageEvent = () => {
      void snapshot();
    };
    page.on("load", onPageEvent);
    page.on("framenavigated", onPageEvent);

    await page.goto(options.targetUrl, { waitUntil: "domcontentloaded" });
    await snapshot();

    const wait = options.waitForDone ?? ((ctx) => defaultWaitForDone(ctx.page, ctx.context, browser));
    const outcome = await wait({ page, context });

    page.off("load", onPageEvent);
    page.off("framenavigated", onPageEvent);

    if (outcome === "cancel") {
      return { cancelled: true };
    }
    if (outcome === "disconnect") {
      throw new Error("Browser disconnected before the session could be saved. Existing session file was left unchanged.");
    }

    if (snapshotting) await snapshotting;
    let finalState: Awaited<ReturnType<BrowserContext["storageState"]>>;
    let usedFallbackSnapshot = false;
    if (outcome === "window_close") {
      try {
        finalState = await context.storageState();
      } catch {
        if (!latestCookies || lastSnapshotFailed) {
          throw new Error("Could not capture browser storage state before the window closed. Existing session file was left unchanged.");
        }
        usedFallbackSnapshot = true;
        finalState = {
          cookies: latestCookies,
          origins: [...latestOrigins.entries()]
            .filter(([, entries]) => entries.length > 0)
            .map(([origin, localStorage]) => ({ origin, localStorage })),
        };
      }
    } else {
      finalState = await context.storageState();
    }

    writePrivateFileAtomically(destination.resolved, `${JSON.stringify(finalState, null, 2)}\n`);
    const localStorageEntries = finalState.origins.reduce((total, entry) => total + entry.localStorage.length, 0);
    const origins = finalState.origins.filter((entry) => entry.localStorage.length > 0).length;
    const warnings: string[] = [];
    if (usedFallbackSnapshot) {
      warnings.push("Browser window closed before live capture; saved the most recent snapshot. Press Enter in the terminal before closing to capture live state.");
    }
    if (finalState.cookies.length === 0 && localStorageEntries === 0) {
      warnings.push("No cookies or localStorage entries were recorded. Check that sign-in completed before closing the browser.");
    }
    if (destination.warning) warnings.push(destination.warning);

    return {
      cancelled: false,
      file: destination.resolved,
      cookies: finalState.cookies.length,
      origins,
      localStorageEntries,
      gitignored: destination.gitignored,
      ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
    };
  } finally {
    await context?.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}
