import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isLocalHost } from "../core/scope.js";
import type { BrowserName, Finding } from "../core/types.js";
import { failedVendor } from "../detectors/thirdparty.js";
import type { VerifyOptions, VerifyResult } from "../findings/verify.js";
import { writeBrief } from "../fix/brief.js";
import { branchName, compareLink, headlessArgs, headlessPrompt, pullRequestBody, type FixOutcome, type HeadlessAgent } from "../fix/headless.js";
import { onPath } from "../fix/launch.js";
import { fixContext, projectPath, type FixContext } from "../fix/prompt.js";
import { resolveRenderAuth, type RenderAuth } from "./auth.js";
import {
  createdSandboxIdFromError,
  createRenderSandboxesClient,
  ensureBreakMyAppSnapshot,
  resolveSandboxGroup,
  sandboxRunName,
  sanitizeRenderName,
  shellQuote,
  type SandboxClientLike,
} from "./render.js";

const SANDBOX_PLAN = "2c-4g";
const PLAYWRIGHT_BROWSERS_DIR = "/ms-playwright";
const REMOTE_BMA_DIR = "/opt/breakmyapp";
const REMOTE_REPO_DIR = "/work/repo";
/**
 * Place each worker's run files inside the repo (excluded via `.git/info/exclude`) so headless
 * Claude Code (`acceptEdits`) can read the brief without requiring external-directory approval.
 */
const REMOTE_RUN_REL_ROOT = ".breakmyapp-sandbox-run";
const REMOTE_RUN_ROOT = `${REMOTE_REPO_DIR}/${REMOTE_RUN_REL_ROOT}`;
const HEARTBEAT_LINE = "[breakmyapp] sandbox fix still running...";
/** Temporary project snapshot TTL (24 hours) as a fallback safety net if host cleanup is interrupted. */
const TEMP_PROJECT_SNAPSHOT_TTL_SECONDS = 86_400;
/** Timeout for waiting on `--start` to begin answering HTTP requests inside a worker sandbox. */
const START_READY_TIMEOUT_SECONDS = 60;

export interface SandboxHeadlessOptions {
  agent: HeadlessAgent;
  timeoutMinutes: number;
  verify: VerifyOptions;
  /** Command to start the application inside each worker sandbox before verify. */
  start?: string;
  /** Optional command to restart the application before the authoritative verify gate. */
  restart?: string;
  remote: string;
  targetUrl: string;
  browser: BrowserName;
  env?: NodeJS.ProcessEnv;
  auth?: RenderAuth;
  client?: SandboxClientLike;
  packageRoot?: string;
  /** For tests: custom command executed inside each worker sandbox instead of the coding agent CLI. */
  command?: { file: string; args: (prompt: string) => string[] };
  log(message: string): void;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function tryGit(cwd: string, args: string[]): string | undefined {
  try {
    return git(cwd, args);
  } catch {
    return undefined;
  }
}

/** Validates credentials and startup configuration for `fix --headless --sandbox render` before provisioning. */
export function validateSandboxFixPreflight(options: {
  agent: HeadlessAgent;
  verifyUrl: string;
  start?: string;
  hasCustomCommand: boolean;
  env?: NodeJS.ProcessEnv;
}): string | undefined {
  const env = options.env ?? process.env;
  const verifyHost = new URL(options.verifyUrl).hostname;
  const localVerify = isLocalHost(verifyHost);
  if (!options.start) {
    return `--sandbox render requires --start "<command>"${localVerify ? "" : " and --url http://127.0.0.1:<port>"} so each sandbox runs and verifies the edited app locally.`;
  }
  if (!localVerify) {
    return `--start runs the application inside each sandbox, so --url must be a local origin (for example --url http://127.0.0.1:3000), not ${options.verifyUrl}.`;
  }
  if (options.hasCustomCommand) return undefined;
  if (options.agent === "agy") {
    return "--sandbox render supports --agent claude (with ANTHROPIC_API_KEY) and --agent codex (with OPENAI_API_KEY); Antigravity CLI runs locally without --sandbox.";
  }
  if (options.agent === "claude" && !env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN && !env.CLAUDE_CODE_OAUTH_TOKEN) {
    return "Remote sandboxes cannot read your local Claude login. Set ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN to run --agent claude with --sandbox render, or omit --sandbox to run locally.";
  }
  if (options.agent === "codex" && !env.OPENAI_API_KEY && !env.CODEX_API_KEY) {
    return "Remote sandboxes cannot read your local Codex login. Set OPENAI_API_KEY or CODEX_API_KEY to run --agent codex with --sandbox render, or omit --sandbox to run locally.";
  }
  return undefined;
}

/** Builds per-worker env vars for `fix --headless --sandbox render`, excluding Render and git secrets. */
export function buildFixWorkerEnv(agent: HeadlessAgent, hostEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {
    PLAYWRIGHT_BROWSERS_PATH: PLAYWRIGHT_BROWSERS_DIR,
    BREAKMYAPP_TELEMETRY: "0",
  };
  if (agent === "claude") {
    if (hostEnv.ANTHROPIC_API_KEY) env.ANTHROPIC_API_KEY = hostEnv.ANTHROPIC_API_KEY;
    if (hostEnv.ANTHROPIC_AUTH_TOKEN) env.ANTHROPIC_AUTH_TOKEN = hostEnv.ANTHROPIC_AUTH_TOKEN;
    if (hostEnv.CLAUDE_CODE_OAUTH_TOKEN) env.CLAUDE_CODE_OAUTH_TOKEN = hostEnv.CLAUDE_CODE_OAUTH_TOKEN;
    if (hostEnv.ANTHROPIC_BASE_URL) env.ANTHROPIC_BASE_URL = hostEnv.ANTHROPIC_BASE_URL;
  } else if (agent === "codex") {
    const key = hostEnv.CODEX_API_KEY || hostEnv.OPENAI_API_KEY;
    if (hostEnv.OPENAI_API_KEY) env.OPENAI_API_KEY = hostEnv.OPENAI_API_KEY;
    if (key) env.CODEX_API_KEY = key;
    if (hostEnv.OPENAI_BASE_URL) env.OPENAI_BASE_URL = hostEnv.OPENAI_BASE_URL;
  }
  return env;
}

function shellArgs(file: string, args: readonly string[]): string {
  return [file, ...args].map(shellQuote).join(" ");
}

function buildStartServerSnippet(startCommand: string, verifyUrl: string): string {
  const waitScript = `const u = process.argv[1]; const deadline = Date.now() + ${START_READY_TIMEOUT_SECONDS * 1000}; (async () => { while (Date.now() < deadline) { try { await fetch(u, { signal: AbortSignal.timeout(2000) }); process.exit(0); } catch {} await new Promise((r) => setTimeout(r, 250)); } process.exit(1); })();`;
  return [
    "stop_app() { if [ -f /tmp/bma-app.pid ]; then PID=$(cat /tmp/bma-app.pid); kill -TERM -- -$PID 2>/dev/null || kill -TERM $PID 2>/dev/null || true; for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do kill -0 -- -$PID 2>/dev/null || kill -0 $PID 2>/dev/null || break; sleep 0.25; done; kill -KILL -- -$PID 2>/dev/null || kill -KILL $PID 2>/dev/null || true; rm -f /tmp/bma-app.pid; fi; }",
    `start_app() { stop_app; setsid sh -c ${shellQuote(startCommand)} > /tmp/bma-app.log 2>&1 < /dev/null & echo $! > /tmp/bma-app.pid; node -e ${shellQuote(waitScript)} ${shellQuote(verifyUrl)}; }`,
  ].join("\n");
}

/**
 * Node scripts executed inside a worker sandbox to snapshot pre-agent file hashes after startup
 * and stage only files edited, created, or deleted by the coding agent.
 */
export function buildAgentChangeScripts(stateDir = "/work"): { recordBefore: string; detectChanges: string; stageChanges: string } {
  const beforeFile = JSON.stringify(`${stateDir}/before-hashes.json`);
  const changedFile = JSON.stringify(`${stateDir}/agent-changed.json`);
  const hashFn =
    'const hashFile = (f) => { if (!fs.existsSync(f)) return null; const st = fs.lstatSync(f); if (st.isDirectory()) return "dir"; return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"); };';
  const recordBefore = [
    'const fs = require("node:fs"); const crypto = require("node:crypto"); const cp = require("node:child_process");',
    hashFn,
    'const untracked = cp.execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], { encoding: "utf8" }).split("\\0").filter(Boolean);',
    'const modified = cp.execFileSync("git", ["diff", "--name-only", "-z", "HEAD"], { encoding: "utf8" }).split("\\0").filter(Boolean);',
    'const map = {}; for (const f of new Set([...untracked, ...modified])) map[f] = hashFile(f);',
    `fs.writeFileSync(${beforeFile}, JSON.stringify(map));`,
  ].join(" ");
  const detectChanges = [
    'const fs = require("node:fs"); const crypto = require("node:crypto"); const cp = require("node:child_process");',
    hashFn,
    `const before = fs.existsSync(${beforeFile}) ? JSON.parse(fs.readFileSync(${beforeFile}, "utf8")) : {};`,
    'const untracked = cp.execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], { encoding: "utf8" }).split("\\0").filter(Boolean);',
    'const modified = cp.execFileSync("git", ["diff", "--name-only", "-z", "HEAD"], { encoding: "utf8" }).split("\\0").filter(Boolean);',
    'const changed = [];',
    'for (const f of new Set([...untracked, ...modified])) {',
    '  const nowHash = hashFile(f);',
    '  if (!(f in before) || before[f] !== nowHash) changed.push(f);',
    '}',
    `fs.writeFileSync(${changedFile}, JSON.stringify(changed));`,
    'process.exit(changed.length > 0 ? 0 : 10);',
  ].join(" ");
  const stageChanges = [
    'const fs = require("node:fs"); const cp = require("node:child_process");',
    `const files = JSON.parse(fs.readFileSync(${changedFile}, "utf8"));`,
    'if (files.length === 0) process.exit(10);',
    'cp.execFileSync("git", ["add", "-A", "--", ...files], { stdio: "inherit" });',
  ].join(" ");
  return { recordBefore, detectChanges, stageChanges };
}

/**
 * Builds the shell commands that unpack a single-commit shallow bundle into `repoDir` while
 * preserving the exact `headSha` commit hash even when the source repo has multiple commits.
 */
export function buildShallowBundleInitCommands(bundlePath: string, repoDir: string, startBranch: string, headSha: string): string[] {
  return [
    `git init --quiet -b ${shellQuote(startBranch)} ${shellQuote(repoDir)}`,
    `cd ${shellQuote(repoDir)}`,
    `printf '%s\\n' ${shellQuote(headSha)} > .git/shallow`,
    `git fetch --quiet ${shellQuote(bundlePath)} HEAD`,
    `git checkout --quiet -B ${shellQuote(startBranch)} FETCH_HEAD`,
  ];
}

/**
 * Strictly validates the JSON and process exit code returned by `breakmyapp verify --json` inside
 * a worker sandbox. Refuses contradictory exit codes, missing JSON, or mismatched finding IDs.
 */
export function parseVerifiedSandboxResult(
  expectedFindingId: string,
  stdout: string,
  processExitCode: number | undefined,
  stderr: string,
): VerifyResult {
  if (processExitCode === undefined || !Number.isInteger(processExitCode)) {
    return { status: "steps_failed", exitCode: 2, message: "verify did not report a process exit code" };
  }
  const trimmed = stdout.trim();
  if (!trimmed) {
    const detail = stderr.trim().split("\n").at(-1) || `verify exited with ${processExitCode} without JSON output`;
    return { status: "steps_failed", exitCode: 2, message: detail };
  }
  let parsed: { id?: unknown; exitCode?: unknown; status?: unknown; message?: unknown; screenshot?: unknown };
  try {
    parsed = JSON.parse(trimmed) as typeof parsed;
  } catch {
    return { status: "steps_failed", exitCode: 2, message: `verify emitted invalid JSON (process exit ${processExitCode})` };
  }
  if (parsed.id !== expectedFindingId) {
    return { status: "steps_failed", exitCode: 2, message: `verify reported finding "${String(parsed.id ?? "")}", expected ${expectedFindingId}` };
  }
  if (typeof parsed.exitCode !== "number" || parsed.exitCode !== processExitCode) {
    return {
      status: "steps_failed",
      exitCode: 2,
      message: `verify exit code mismatch (process=${processExitCode}, json=${String(parsed.exitCode ?? "")})`,
    };
  }
  if (
    parsed.status !== "fixed" &&
    parsed.status !== "broken" &&
    parsed.status !== "steps_failed" &&
    parsed.status !== "no_check"
  ) {
    return { status: "steps_failed", exitCode: 2, message: `verify reported unknown status "${String(parsed.status ?? "")}"` };
  }
  if (typeof parsed.message !== "string" || !parsed.message.trim()) {
    return { status: "steps_failed", exitCode: 2, message: "verify omitted its status message" };
  }
  if (processExitCode === 0 && parsed.status !== "fixed") {
    return { status: "steps_failed", exitCode: 2, message: `verify exited 0 with non-fixed status "${parsed.status}"` };
  }
  return {
    status: parsed.status,
    exitCode: (processExitCode === 0 ? 0 : processExitCode === 1 ? 1 : 2) as 0 | 1 | 2,
    message: parsed.message,
    screenshot: typeof parsed.screenshot === "string" ? parsed.screenshot : undefined,
  };
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const count = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (next < items.length) {
        const current = next;
        next += 1;
        results[current] = await worker(items[current]!, current);
      }
    }),
  );
  return results;
}

/**
 * Runs `fix --headless` in parallel Render Sandboxes without touching the local working tree.
 * Exports committed `HEAD` into a secret-free temporary project snapshot, fans out one Firecracker
 * sandbox per finding, imports verified branches via `git bundle`, pushes and opens PRs on the
 * host, and cleans up every sandbox and the temporary snapshot on exit.
 */
export async function runSandboxHeadlessFixes(
  findings: Finding[],
  ctx: FixContext,
  options: SandboxHeadlessOptions,
): Promise<FixOutcome[]> {
  const cwd = ctx.projectDir;
  if (tryGit(cwd, ["rev-parse", "--is-inside-work-tree"]) !== "true") {
    throw new Error("The project folder is not a git repository.");
  }
  const startBranch = tryGit(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (!startBranch) {
    throw new Error("HEAD is detached. Check out the branch the fixes should start from.");
  }
  const headSha = tryGit(cwd, ["rev-parse", "--verify", "HEAD"]);
  if (!headSha) {
    throw new Error("The repository has no commits yet. Make an initial commit first.");
  }

  const verifyUrl = options.verify.url ?? options.targetUrl;
  const hostEnv = options.env ?? process.env;
  const preflightError = validateSandboxFixPreflight({
    agent: options.agent,
    verifyUrl,
    start: options.start,
    hasCustomCommand: Boolean(options.command),
    env: hostEnv,
  });
  if (preflightError) throw new Error(preflightError);

  if (git(cwd, ["status", "--porcelain", "--untracked-files=no"]) !== "") {
    options.log("Working tree has uncommitted changes; Render Sandboxes start from committed HEAD and will not touch your local files.");
  }

  const remoteUrl = tryGit(cwd, ["remote", "get-url", options.remote]);
  const gh = Boolean(remoteUrl && compareLink(remoteUrl, startBranch, startBranch)) && onPath("gh", hostEnv);

  interface EligibleFinding {
    index: number;
    finding: Finding;
    branch: string;
    briefFile: string;
  }

  const outcomes = new Array<FixOutcome>(findings.length);
  const eligible: EligibleFinding[] = [];

  for (let index = 0; index < findings.length; index += 1) {
    const finding = findings[index]!;
    const summary = { id: finding.id, title: finding.title, severity: finding.severity };
    if (finding.status !== "confirmed") {
      outcomes[index] = { finding: summary, outcome: { kind: "skipped", reason: "suspected: it did not reproduce, so verify cannot tell a fix" } };
      continue;
    }
    if (!finding.assertion) {
      outcomes[index] = { finding: summary, outcome: { kind: "skipped", reason: "no saved check to verify a fix with" } };
      continue;
    }
    const vendor = failedVendor(finding);
    if (vendor) {
      outcomes[index] = {
        finding: summary,
        outcome: {
          kind: "skipped",
          reason: `a request to ${vendor}, a third-party service, failed. That usually comes from outside this code, and verify can't tell a fix here from a change in how the request is answered where verify runs. If the team accepts it, leave it out with breakmyapp ignore ${finding.id} --reason "…"`,
        },
      };
      continue;
    }
    const branch = branchName(finding.id);
    if (tryGit(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])) {
      outcomes[index] = { finding: summary, outcome: { kind: "skipped", reason: `the branch ${branch} exists already` } };
      continue;
    }
    const briefFile = (await writeBrief(finding, ctx)).file;
    eligible.push({ index, finding, branch, briefFile });
  }

  if (eligible.length === 0) return outcomes;

  const auth = options.auth ?? resolveRenderAuth({ env: hostEnv });
  const client = options.client ?? createRenderSandboxesClient(auth);
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "bma-sbx-fix-"));
  let groupId: string | undefined;
  let setupSandboxId: string | undefined;
  let projectSnapshotId: string | undefined;
  let aborted = false;
  let interrupts = 0;
  const activeSandboxes = new Set<string>();

  let snapshotDeletePromise: Promise<void> | undefined;
  const cleanupAllBestEffort = async () => {
    await Promise.all(
      [...activeSandboxes].map((id) =>
        client.terminate(id).catch((err) => {
          const detail = err instanceof Error ? err.message.split("\n")[0] : String(err);
          options.log(`Failed to terminate Render Sandbox ${id}: ${detail}`);
        }),
      ),
    );
    activeSandboxes.clear();
    if (projectSnapshotId && groupId && !snapshotDeletePromise) {
      const snapId = projectSnapshotId;
      snapshotDeletePromise = client.snapshots
        .delete({ sandboxGroupId: groupId, snapshotId: snapId })
        .then(() => {
          projectSnapshotId = undefined;
        })
        .catch((err) => {
          const detail = err instanceof Error ? err.message.split("\n")[0] : String(err);
          options.log(`Failed to delete temporary Render Sandbox snapshot ${snapId}: ${detail}`);
        });
    }
    if (snapshotDeletePromise) await snapshotDeletePromise;
  };

  const onInterrupt = () => {
    interrupts += 1;
    aborted = true;
    if (interrupts === 1) {
      options.log("Interrupted. Stopping sandbox fixes and cleaning up Render Sandboxes and temporary snapshots...");
      void cleanupAllBestEffort();
    } else {
      rmSync(tempDir, { recursive: true, force: true });
      void cleanupAllBestEffort().finally(() => process.exit(130));
    }
  };
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onInterrupt);

  try {
    const group = await resolveSandboxGroup(client);
    groupId = group.id;
    if (aborted) throw new Error("Interrupted before starting Render Sandboxes.");

    const envSnapshotId = await ensureBreakMyAppSnapshot(
      client,
      group,
      options.browser,
      options.log,
      {
        packageRoot: options.packageRoot,
        isAborted: () => aborted,
        onSandboxCreated: (id) => activeSandboxes.add(id),
        onSandboxCleared: (id) => activeSandboxes.delete(id),
      },
    );
    if (aborted) throw new Error("Interrupted before preparing project snapshot.");

    // Export only the single HEAD commit (no historical commit secrets) while preserving the exact HEAD SHA.
    const shallowDir = path.join(tempDir, "shallow");
    execFileSync("git", ["clone", "--quiet", "--depth=1", "--no-local", pathToFileURL(cwd).toString(), shallowDir], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const baseBundle = path.join(tempDir, "base.bundle");
    execFileSync("git", ["bundle", "create", baseBundle, "HEAD"], {
      cwd: shallowDir,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const projectSnapshotName = sanitizeRenderName(`bma-proj-${ctx.runId}-${Date.now()}`, "snp-");
    options.log(`Preparing project snapshot on Render Sandboxes for ${eligible.length} finding${eligible.length === 1 ? "" : "s"}...`);
    try {
      const setup = await client.create({
        sandboxGroupId: group.id,
        snapshotId: envSnapshotId,
        name: sandboxRunName("fix-setup", ctx.runId),
        plan: SANDBOX_PLAN,
        timeoutSeconds: 900,
        networkPolicy: { type: "allow-all" },
        // Zero API keys, run artifacts, or auth storageState files in the project snapshot.
        env: {
          PLAYWRIGHT_BROWSERS_PATH: PLAYWRIGHT_BROWSERS_DIR,
          BREAKMYAPP_TELEMETRY: "0",
        },
        wait: true,
      });
      setupSandboxId = setup.id;
      activeSandboxes.add(setupSandboxId);
    } catch (error) {
      setupSandboxId = createdSandboxIdFromError(error);
      if (setupSandboxId) activeSandboxes.add(setupSandboxId);
      throw error;
    }
    if (aborted) throw new Error("Interrupted while preparing project snapshot.");

    const remoteRunDir = `${REMOTE_RUN_ROOT}/${ctx.runId}`;
    await client.exec(setupSandboxId, `mkdir -p ${REMOTE_RUN_ROOT} ${shellQuote(remoteRunDir)}`).result();
    await client.copyTo(setupSandboxId, { localPath: baseBundle, remotePath: "/work/base.bundle" });

    const installAgentStep = options.command
      ? "true"
      : options.agent === "claude"
        ? "{ command -v claude >/dev/null 2>&1 || npm install -g @anthropic-ai/claude-code --no-audit --no-fund; }"
        : "{ command -v codex >/dev/null 2>&1 || npm install -g @openai/codex --no-audit --no-fund; }";

    const setupCmd = [
      "set -euo pipefail",
      ...buildShallowBundleInitCommands("/work/base.bundle", REMOTE_REPO_DIR, startBranch, headSha),
      'git config user.name "BreakMyApp"',
      'git config user.email "noreply@breakmyapp.ai"',
      `printf '%s\\n' ${shellQuote(`${REMOTE_RUN_REL_ROOT}/`)} >> .git/info/exclude`,
      "rm -f /work/base.bundle",
      "if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; elif [ -f pnpm-lock.yaml ]; then corepack enable && pnpm install --frozen-lockfile; elif [ -f yarn.lock ]; then corepack enable && yarn install --immutable; fi",
      installAgentStep,
    ].join("\n");

    const setupResult = await client.exec(setupSandboxId, setupCmd).result();
    if (setupResult.exitCode !== 0) {
      const detail = (setupResult.stderr || setupResult.stdout).trim().split("\n").slice(-8).join("\n");
      throw new Error(`Failed to prepare project sandbox (exit ${setupResult.exitCode})${detail ? `:\n${detail}` : "."}`);
    }
    if (aborted) throw new Error("Interrupted while preparing project snapshot.");

    const projectSnapshot = await client.snapshots.create({
      sandboxId: setupSandboxId,
      kind: "filesystem",
      name: projectSnapshotName,
      ttlSeconds: TEMP_PROJECT_SNAPSHOT_TTL_SECONDS,
      wait: true,
    });
    projectSnapshotId = projectSnapshot.id;
    await client.terminate(setupSandboxId).catch(() => undefined);
    activeSandboxes.delete(setupSandboxId);
    setupSandboxId = undefined;

    const workerEnv = buildFixWorkerEnv(options.agent, hostEnv);
    const workerTimeoutSeconds = Math.min(2_592_000, Math.max(60, options.timeoutMinutes * 60 + 600));
    const workerIdleTimeoutSeconds = Math.min(86_400, Math.max(900, workerTimeoutSeconds));
    const changeScripts = buildAgentChangeScripts("/work");

    await runWithConcurrency(eligible, group.concurrencyLimit, async (item) => {
      const { finding, branch, briefFile, index } = item;
      const summary = { id: finding.id, title: finding.title, severity: finding.severity };
      if (aborted) {
        outcomes[index] = { finding: summary, outcome: { kind: "not_fixed", reason: "interrupted" } };
        return;
      }
      let workerId: string | undefined;
      let importedBranch: string | undefined;
      try {
        options.log(`${finding.id}: launching Render Sandbox for "${finding.title}" on ${branch}`);
        try {
          const worker = await client.create({
            sandboxGroupId: group.id,
            snapshotId: projectSnapshotId!,
            name: sandboxRunName("fix", `${finding.id}-${ctx.runId}`),
            plan: SANDBOX_PLAN,
            timeoutSeconds: workerTimeoutSeconds,
            idleTimeoutSeconds: workerIdleTimeoutSeconds,
            networkPolicy: { type: "allow-all" },
            env: workerEnv,
            wait: true,
          });
          workerId = worker.id;
          activeSandboxes.add(workerId);
        } catch (error) {
          workerId = createdSandboxIdFromError(error);
          if (workerId) activeSandboxes.add(workerId);
          throw error;
        }
        if (aborted) {
          outcomes[index] = { finding: summary, outcome: { kind: "not_fixed", reason: "interrupted" } };
          return;
        }

        // Transfer only this finding's run files to the ephemeral worker (never stored in snapshots).
        await client.exec(workerId, `mkdir -p ${shellQuote(`${remoteRunDir}/fixes`)}`).result();
        const findingsFile = path.join(ctx.runDir, "findings.json");
        if (existsSync(findingsFile)) {
          await client.copyTo(workerId, { localPath: findingsFile, remotePath: `${remoteRunDir}/findings.json` });
        }

        // Render the brief with sandbox-relative paths so the agent's verify instructions match /work/repo.
        const remoteCtx = fixContext(remoteRunDir, ctx.runId, REMOTE_REPO_DIR);
        const stagingRunDir = path.join(tempDir, `brief-${finding.id}`);
        mkdirSync(stagingRunDir, { recursive: true });
        const stagedBrief = await writeBrief(finding, { ...remoteCtx, runDir: stagingRunDir, projectDir: cwd });
        await client.copyTo(workerId, { localPath: stagedBrief.file, remotePath: `${remoteRunDir}/fixes/${finding.id}.md` });

        if (finding.reproduction.storageState) {
          const localState = path.resolve(ctx.runDir, finding.reproduction.storageState);
          if (existsSync(localState)) {
            const remoteState = path.posix.join(remoteRunDir, finding.reproduction.storageState.split(path.sep).join("/"));
            await client.exec(workerId, `mkdir -p ${shellQuote(path.posix.dirname(remoteState))}`).result();
            await client.copyTo(workerId, { localPath: localState, remotePath: remoteState });
          }
        }

        let remoteAuthPath: string | undefined;
        if (options.verify.storageStatePath) {
          remoteAuthPath = "/work/auth.json";
          await client.copyTo(workerId, {
            localPath: path.resolve(options.verify.storageStatePath),
            remotePath: remoteAuthPath,
          });
        }

        const remoteBrief = `${remoteRunDir}/fixes/${finding.id}.md`;
        let prompt = headlessPrompt(finding, remoteCtx, remoteBrief);
        if (verifyUrl !== options.targetUrl || remoteAuthPath) {
          prompt = `${prompt}\nRun verify with --out ${REMOTE_RUN_REL_ROOT} --url ${verifyUrl}${remoteAuthPath ? ` --auth ${remoteAuthPath}` : ""}.`;
        }
        const agentCmd = options.command
          ? { file: options.command.file, args: options.command.args(prompt) }
          : headlessArgs(options.agent, prompt, hostEnv);

        const verifyArgs = [
          `${REMOTE_BMA_DIR}/bin/breakmyapp.js`,
          "verify",
          finding.id,
          "--run",
          ctx.runId,
          "--out",
          REMOTE_RUN_ROOT,
          "--url",
          verifyUrl,
          "--yes",
          "--json",
          ...(remoteAuthPath ? ["--auth", remoteAuthPath] : []),
        ];

        const scriptLines: string[] = [
          "set -u",
          `cd ${REMOTE_REPO_DIR} || exit 14`,
          `git checkout --quiet -b ${shellQuote(branch)} || exit 14`,
          `(while true; do sleep 30; echo ${shellQuote(HEARTBEAT_LINE)}; done) &`,
          "HB_PID=$!",
          "cleanup_worker() { kill $HB_PID 2>/dev/null || true; if type stop_app >/dev/null 2>&1; then stop_app; fi; }",
          "trap cleanup_worker EXIT",
        ];
        if (options.start) {
          scriptLines.push(buildStartServerSnippet(options.start, verifyUrl));
          scriptLines.push("start_app || { echo 'Failed to start application with --start' > /work/agent.log; cat /tmp/bma-app.log >> /work/agent.log 2>/dev/null || true; exit 11; }");
        }
        scriptLines.push(
          `node -e ${shellQuote(changeScripts.recordBefore)} || exit 14`,
          `timeout ${options.timeoutMinutes * 60} ${shellArgs(agentCmd.file, agentCmd.args)} > /work/agent.log 2>&1`,
          "AGENT_EXIT=$?",
          "echo $AGENT_EXIT > /work/agent.exit",
          `node -e ${shellQuote(changeScripts.detectChanges)} || exit $?`,
        );
        if (options.restart) {
          scriptLines.push(`sh -c ${shellQuote(options.restart)} >> /work/agent.log 2>&1 || { echo 'Restart command failed before verify' >> /work/agent.log; exit 13; }`);
        } else if (options.start) {
          scriptLines.push("start_app || { echo 'Failed to restart application before verify' >> /work/agent.log; cat /tmp/bma-app.log >> /work/agent.log 2>/dev/null || true; exit 12; }");
        }
        scriptLines.push(
          `node ${verifyArgs.map(shellQuote).join(" ")} > /work/verify.json 2> /work/verify.err`,
          "VERIFY_EXIT=$?",
          "echo $VERIFY_EXIT > /work/verify.exit",
          `node -e ${shellQuote(changeScripts.stageChanges)} || exit 14`,
          `if [ "$VERIFY_EXIT" -eq 0 ]; then COMMIT_TITLE=${shellQuote(`Fix ${finding.id}: ${finding.title}`)}; else COMMIT_TITLE=${shellQuote(`Unverified fix for ${finding.id}: ${finding.title}`)}; fi`,
          `git commit -q -m "$COMMIT_TITLE" -m "Made by a coding agent through breakmyapp fix --headless --sandbox render." || exit 14`,
          `git bundle create /work/fix.bundle ${shellQuote(`${headSha}..${branch}`)} || exit 14`,
          "exit 0",
        );

        const scriptFile = path.join(tempDir, `${finding.id}.sh`);
        writeFileSync(scriptFile, `${scriptLines.join("\n")}\n`);
        await client.copyTo(workerId, { localPath: scriptFile, remotePath: "/work/run-fix.sh" });

        const execRes = await client.exec(workerId, "bash /work/run-fix.sh").result();

        const localLogFile = path.join(ctx.runDir, "fixes", `${finding.id}.agent.log`);
        mkdirSync(path.dirname(localLogFile), { recursive: true });
        await client.copyFrom(workerId, { remotePath: "/work/agent.log", localPath: localLogFile }).catch(() => undefined);

        if (execRes.exitCode === 10) {
          const exitText = (await client.download(workerId, "/work/agent.exit").catch(() => undefined))?.data.toString("utf8").trim();
          const agentCode = exitText ? Number.parseInt(exitText, 10) : undefined;
          const why =
            agentCode === 124
              ? `the agent ran past ${options.timeoutMinutes} minutes and changed nothing`
              : `the agent changed nothing (exit ${agentCode ?? "unknown"})`;
          outcomes[index] = {
            finding: summary,
            outcome: { kind: "not_fixed", reason: `${why}; log in ${projectPath(ctx, localLogFile)}` },
          };
          return;
        }

        if (execRes.exitCode !== 0) {
          const filteredOut = execRes.stdout
            .split("\n")
            .filter((line) => line.trim() !== HEARTBEAT_LINE)
            .join("\n");
          const detail = (execRes.stderr || filteredOut).trim().split("\n").at(-1) || `sandbox fix script exited with ${execRes.exitCode}`;
          outcomes[index] = {
            finding: summary,
            outcome: { kind: "not_fixed", reason: `${detail}; log in ${projectPath(ctx, localLogFile)}` },
          };
          return;
        }

        const verifyOut = (await client.download(workerId, "/work/verify.json")).data.toString("utf8");
        const verifyErr = (await client.download(workerId, "/work/verify.err").catch(() => undefined))?.data.toString("utf8") ?? "";
        const verifyExitText = (await client.download(workerId, "/work/verify.exit")).data.toString("utf8").trim();
        const verifyExit = Number.parseInt(verifyExitText, 10);
        const verify = parseVerifiedSandboxResult(
          finding.id,
          verifyOut,
          Number.isFinite(verifyExit) ? verifyExit : undefined,
          verifyErr,
        );

        const localBundle = path.join(tempDir, `${finding.id}.bundle`);
        await client.copyFrom(workerId, { remotePath: "/work/fix.bundle", localPath: localBundle });

        // Synchronous host git operations cannot interleave on Node's single-threaded event loop.
        git(cwd, ["fetch", "--quiet", localBundle, `refs/heads/${branch}:refs/heads/${branch}`]);
        importedBranch = branch;

        if (verify.exitCode !== 0 || verify.status !== "fixed") {
          outcomes[index] = {
            finding: summary,
            outcome: { kind: "not_fixed", branch, reason: `verify still fails: ${verify.message}` },
          };
          return;
        }

        if (!remoteUrl) {
          options.log(`${finding.id}: verified; no remote "${options.remote}", so the branch stays local`);
          outcomes[index] = { finding: summary, outcome: { kind: "pushed", branch } };
          return;
        }

        git(cwd, ["push", "-q", "-u", options.remote, branch]);
        if (!gh) {
          outcomes[index] = { finding: summary, outcome: { kind: "pushed", branch, compare: compareLink(remoteUrl, startBranch, branch) } };
          return;
        }

        const bodyFile = path.join(ctx.runDir, "fixes", `${finding.id}.pr.md`);
        writeFileSync(bodyFile, pullRequestBody(finding, ctx, verify, briefFile));
        const url = execFileSync(
          "gh",
          ["pr", "create", "--base", startBranch, "--head", branch, "--title", `Fix ${finding.id}: ${finding.title}`, "--body-file", bodyFile],
          { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
        ).trim();
        outcomes[index] = { finding: summary, outcome: { kind: "pull_request", url: url.split("\n").at(-1) ?? url } };
      } catch (error) {
        const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
        outcomes[index] = {
          finding: summary,
          outcome: { kind: "not_fixed", ...(importedBranch ? { branch: importedBranch } : {}), reason: message ?? "failed" },
        };
      } finally {
        if (workerId) {
          await client.terminate(workerId).catch((err) => {
            const detail = err instanceof Error ? err.message.split("\n")[0] : String(err);
            options.log(`${finding.id}: failed to terminate Render Sandbox ${workerId}: ${detail}`);
          });
          activeSandboxes.delete(workerId);
        }
      }
    });

    return outcomes;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
    if (setupSandboxId) activeSandboxes.add(setupSandboxId);
    await cleanupAllBestEffort();
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onInterrupt);
  }
}
