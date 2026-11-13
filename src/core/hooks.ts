import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Environment that BreakMyApp gives the --setup and --teardown commands. The setup command
 * writes a Playwright storage state file to BREAKMYAPP_STORAGE_STATE. The teardown command
 * reads BREAKMYAPP_WRITES to find and remove what the run created.
 */
export interface HookEnv {
  BREAKMYAPP_URL: string;
  BREAKMYAPP_ORIGIN: string;
  BREAKMYAPP_RUN_ID: string;
  BREAKMYAPP_RUN_TAG: string;
  BREAKMYAPP_RUN_DIR: string;
  BREAKMYAPP_STORAGE_STATE: string;
  BREAKMYAPP_WRITES: string;
}

// The command's own output goes to stderr, so `--json` keeps stdout for the findings.
const STDIO = ["ignore", 2, 2] as const;

/** Run a hook command in a shell. Resolves to its exit code. */
export function runHook(command: string, env: HookEnv, onStart?: (child: ChildProcess) => void): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, stdio: [...STDIO], env: { ...process.env, ...env } });
    onStart?.(child);
    child.on("error", () => resolve(127));
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });
}

/** Run a hook command and wait for it, for use while the process is about to exit. */
export function runHookSync(command: string, env: HookEnv): number {
  const result = spawnSync(command, { shell: true, stdio: [...STDIO], env: { ...process.env, ...env } });
  return result.status ?? 1;
}

export interface RunHooks {
  setup(): Promise<{ ok: boolean; interrupted?: boolean; storageStatePath?: string }>;
  /** Runs the teardown command once. Later calls do nothing. */
  teardown(): Promise<void>;
  teardownSync(): void;
}

/**
 * The --setup and --teardown commands of one run. The setup command writes a storage state to a
 * private temporary file, not to the run folder, because the run folder is shared as a report.
 */
export function createRunHooks(
  opts: { setup?: string; teardown?: string; auth?: string },
  run: { targetUrl: string; origin: string; runId: string; runTag: string; runDir: string },
): RunHooks {
  const stateDir = mkdtempSync(path.join(os.tmpdir(), "breakmyapp-"));
  const statePath = opts.setup ? path.join(stateDir, "storage-state.json") : (opts.auth ?? "");
  const writes = path.join(run.runDir, "writes.json");
  const env: HookEnv = {
    BREAKMYAPP_URL: run.targetUrl,
    BREAKMYAPP_ORIGIN: run.origin,
    BREAKMYAPP_RUN_ID: run.runId,
    BREAKMYAPP_RUN_TAG: run.runTag,
    BREAKMYAPP_RUN_DIR: run.runDir,
    BREAKMYAPP_STORAGE_STATE: statePath,
    BREAKMYAPP_WRITES: writes,
  };
  let tornDown = false;
  // The teardown command always finds a ledger, even when the run failed before it wrote one.
  const beforeTeardown = (): string | undefined => {
    if (tornDown || !opts.teardown) return undefined;
    tornDown = true;
    if (!existsSync(writes)) {
      mkdirSync(run.runDir, { recursive: true });
      writeFileSync(writes, `${JSON.stringify({ runId: run.runId, tag: run.runTag, origin: run.origin, writes: [] }, null, 2)}\n`);
    }
    process.stderr.write(`Running teardown: ${opts.teardown}\n`);
    return opts.teardown;
  };
  const afterTeardown = (code: number) => {
    rmSync(stateDir, { recursive: true, force: true });
    if (code === 0) return;
    process.stderr.write(`Teardown exited with code ${code}. Records may be left behind: see ${writes} and search for the tag ${run.runTag}.\n`);
    process.exitCode = 1;
  };
  return {
    async setup() {
      process.stderr.write(`Running setup: ${opts.setup}\n`);
      // Ctrl-C or SIGTERM during setup stops the setup command, not BreakMyApp, so the
      // caller can still run teardown for an account that setup may have half created.
      let interrupted = false;
      let child: ChildProcess | undefined;
      const onSignal = (signal: NodeJS.Signals) => {
        interrupted = true;
        child?.kill(signal);
      };
      process.on("SIGINT", onSignal);
      process.on("SIGTERM", onSignal);
      let code: number;
      try {
        code = await runHook(opts.setup!, env, (started) => {
          child = started;
        });
      } finally {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
      }
      if (interrupted) {
        process.stderr.write("Setup was interrupted. The run did not start.\n");
        return { ok: false, interrupted: true };
      }
      if (code !== 0) {
        process.stderr.write(`Setup exited with code ${code}. The run did not start.\n`);
        return { ok: false };
      }
      if (!existsSync(statePath)) {
        process.stderr.write("Setup wrote no storage state to $BREAKMYAPP_STORAGE_STATE. The run continues without a signed-in session.\n");
        return { ok: true };
      }
      return { ok: true, storageStatePath: statePath };
    },
    async teardown() {
      const command = beforeTeardown();
      if (command) afterTeardown(await runHook(command, env));
      else if (!opts.teardown) rmSync(stateDir, { recursive: true, force: true });
    },
    teardownSync() {
      const command = beforeTeardown();
      if (command) afterTeardown(runHookSync(command, env));
    },
  };
}
