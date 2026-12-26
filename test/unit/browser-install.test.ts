import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// Point Playwright at an empty cache directory before importing it, so launchBrowser hits
// Playwright's real missing-executable error path.
const originalCachePath = process.env.PLAYWRIGHT_BROWSERS_PATH;
const emptyCacheRoot = mkdtempSync(path.join(os.tmpdir(), "bma-pw-cache-"));

// Locate the host machine's real Playwright cache directory in a fresh child expression before overriding env.
const { execFileSync } = await import("node:child_process");
const realExecutable = execFileSync(
  process.execPath,
  ["--input-type=module", "-e", 'import { chromium } from "playwright"; process.stdout.write(chromium.executablePath());'],
  { encoding: "utf8", env: { ...process.env } },
);
// Walk up from `<cache>/chromium-<rev>/...` to `<cache>`.
function findCacheRoot(executablePath: string): string {
  let current = path.dirname(executablePath);
  while (current !== path.dirname(current)) {
    if (/^(chromium|firefox|webkit)/.test(path.basename(current))) return path.dirname(current);
    current = path.dirname(current);
  }
  throw new Error(`Could not locate Playwright cache root from ${executablePath}`);
}
const realCacheRoot = findCacheRoot(realExecutable);

process.env.PLAYWRIGHT_BROWSERS_PATH = emptyCacheRoot;

type SpawnPlan = (cmd: string, args: string[]) => { code: number | null; signal?: NodeJS.Signals; stdout?: string; stderr?: string };
let spawnPlan: SpawnPlan | undefined;
const spawnCalls: Array<{ cmd: string; args: string[]; stdio: unknown }> = [];

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (cmd: string, args: string[], opts: { stdio?: unknown }) => {
      spawnCalls.push({ cmd, args: [...args], stdio: opts?.stdio });
      const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough };
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      queueMicrotask(() => {
        const result = spawnPlan ? spawnPlan(cmd, args) : { code: 0 };
        if (result.stdout) child.stdout.write(result.stdout);
        child.stdout.end();
        if (result.stderr) child.stderr.write(result.stderr);
        child.stderr.end();
        child.emit("close", result.code, result.signal ?? null);
      });
      return child;
    },
  };
});

const { installArgs, launchBrowser, playwrightCliPath } = await import("../../src/browser/engines.js");

function clearEmptyCache(): void {
  for (const entry of readdirSync(emptyCacheRoot)) {
    rmSync(path.join(emptyCacheRoot, entry), { recursive: true, force: true });
  }
}

function linkRealBrowsers(): void {
  if (!existsSync(realCacheRoot)) return;
  for (const entry of readdirSync(realCacheRoot)) {
    const target = path.join(emptyCacheRoot, entry);
    if (!existsSync(target)) symlinkSync(path.join(realCacheRoot, entry), target);
  }
}

afterEach(() => {
  spawnCalls.length = 0;
  spawnPlan = undefined;
  clearEmptyCache();
});

afterAll(() => {
  if (originalCachePath === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
  else process.env.PLAYWRIGHT_BROWSERS_PATH = originalCachePath;
  rmSync(emptyCacheRoot, { recursive: true, force: true });
});

describe("first-run Playwright browser installation", () => {
  it("resolves Playwright's own cli.js and builds engine-appropriate install flags", () => {
    const cli = playwrightCliPath();
    expect(existsSync(cli)).toBe(true);
    expect(cli.endsWith(path.join("playwright", "cli.js"))).toBe(true);

    expect(installArgs("chromium", true, false)).toEqual([cli, "install", "--no-progress", "--only-shell", "chromium"]);
    expect(installArgs("chromium", false, true)).toEqual([cli, "install", "chromium"]);
    expect(installArgs("firefox", true, false)).toEqual([cli, "install", "--no-progress", "firefox"]);
    expect(installArgs("webkit", true, true)).toEqual([cli, "install", "webkit"]);
  });

  it("downloads a missing browser once with output on stderr only, then launches the real browser", async () => {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdoutChunks.push(String(chunk));
      return true;
    });
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    });

    try {
      spawnPlan = () => {
        linkRealBrowsers();
        return { code: 0, stdout: "Downloading Chrome Headless Shell...\n", stderr: "" };
      };

      // Concurrent launches when the binary is missing share a single installer run.
      const [first, second] = await Promise.all([launchBrowser("chromium"), launchBrowser("chromium")]);
      try {
        expect(spawnCalls).toHaveLength(1);
        expect(spawnCalls[0]!.cmd).toBe(process.execPath);
        expect(spawnCalls[0]!.args).toContain("--only-shell");
        expect(spawnCalls[0]!.args.at(-1)).toBe("chromium");
        expect(stdoutChunks).toEqual([]);
        expect(stderrChunks.join("")).toContain("Downloading chromium for Playwright (first run)...");
        expect(stderrChunks.join("")).toContain("Downloading Chrome Headless Shell...");
      } finally {
        await first.close();
        await second.close();
      }

      // Once installed, a later launch starts directly without invoking the installer.
      spawnCalls.length = 0;
      const third = await launchBrowser("chromium");
      await third.close();
      expect(spawnCalls).toHaveLength(0);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });

  it("preserves multi-line stderr and stdout installer errors alongside the original launch error", async () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      spawnPlan = () => ({
        code: 1,
        stderr: [
          "Downloading Chrome Headless Shell...",
          "Error: getaddrinfo ENOTFOUND cdn.playwright.dev",
          "    at GetAddrInfoReqWrap.onlookupall [as oncomplete] (node:dns:120:26) {",
          "  errno: -3008,",
          "  code: 'ENOTFOUND'",
          "}",
        ].join("\n"),
      });
      let caught: unknown;
      try {
        await launchBrowser("chromium");
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const err = caught as Error;
      expect(err.message).toBe("Failed to download chromium for Playwright (exit code 1): Error: getaddrinfo ENOTFOUND cdn.playwright.dev");
      expect(err.cause).toBeInstanceOf(Error);
      expect((err.cause as Error).message).toContain("Executable doesn't exist");

      spawnPlan = () => ({
        code: 1,
        stdout: "Failed to install browsers\nError: ENOTDIR: not a directory, mkdir '/dev/null/bma-readonly-probe'\n",
        stderr: "",
      });
      let stdoutFailure: unknown;
      try {
        await launchBrowser("chromium");
      } catch (error) {
        stdoutFailure = error;
      }
      expect(stdoutFailure).toBeInstanceOf(Error);
      expect((stdoutFailure as Error).message).toBe(
        "Failed to download chromium for Playwright (exit code 1): Error: ENOTDIR: not a directory, mkdir '/dev/null/bma-readonly-probe'",
      );
      expect((stdoutFailure as Error).cause).toBeInstanceOf(Error);
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it("rethrows non-missing-binary launch errors without running the installer", async () => {
    // Create a non-executable directory where Playwright expects the binary, so launch fails with EACCES/spawn error rather than missing binary.
    linkRealBrowsers();
    const { chromium } = await import("playwright");
    const badLaunch = vi.spyOn(chromium, "launch").mockRejectedValueOnce(new Error("browserType.launch: Target page, context or browser has been closed"));
    try {
      await expect(launchBrowser("chromium")).rejects.toThrow("Target page, context or browser has been closed");
      expect(spawnCalls).toHaveLength(0);
    } finally {
      badLaunch.mockRestore();
      mkdirSync(emptyCacheRoot, { recursive: true });
    }
  });

  it("does not spawn a second installer when a concurrent launch rejects after the first install completes", async () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { chromium } = await import("playwright");
    const missing = new Error("browserType.launch: Executable doesn't exist at /missing/chrome-headless-shell");
    let releaseSecondRejection!: () => void;
    const secondInitialLaunch = new Promise<never>((_resolve, reject) => {
      releaseSecondRejection = () => reject(missing);
    });
    let calls = 0;
    const fakeBrowser = { close: async () => {} } as unknown as Awaited<ReturnType<typeof chromium.launch>>;
    const launchSpy = vi.spyOn(chromium, "launch").mockImplementation(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(missing);
      if (calls === 2) return secondInitialLaunch;
      return Promise.resolve(fakeBrowser);
    });

    try {
      spawnPlan = () => {
        // Release the second launch's missing-binary error only after this install completes and
        // clears inFlightInstalls.
        queueMicrotask(() => queueMicrotask(() => releaseSecondRejection()));
        return { code: 0, stdout: "", stderr: "" };
      };
      const [first, second] = await Promise.all([launchBrowser("chromium"), launchBrowser("chromium")]);
      expect(first).toBe(fakeBrowser);
      expect(second).toBe(fakeBrowser);
      expect(spawnCalls).toHaveLength(1);
    } finally {
      launchSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });
});
