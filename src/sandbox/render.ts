import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Render, type Sandbox, type SandboxCreateInput, type SandboxExecEvent, type SandboxGroup, type SandboxSnapshot, type SandboxSnapshotWithCursor } from "@renderinc/sdk";
import { anthropicGithubFederation, openaiGithubFederation } from "../agent/credentials.js";
import type { Output } from "../core/output.js";
import { linkLatest, VERSION } from "../core/recorder.js";
import { loadRunDir, type LoadedRun } from "../core/runs.js";
import { isLocalHost, NO_LIMIT } from "../core/scope.js";
import type { BrowserName, Finding, RunSummary, TestConfig } from "../core/types.js";
import type { IgnoreEntry } from "../findings/ignore.js";
import { writeBriefs } from "../fix/brief.js";
import { fixContext } from "../fix/prompt.js";
import { writeHtml } from "../report/html.js";
import { writeFindingsFile } from "../report/json.js";
import { extractTar, packTar } from "./archive.js";
import { resolveRenderAuth, type RenderAuth } from "./auth.js";
import type { SandboxWorkerAiInput, SandboxWorkerInput } from "./worker.js";

export const SANDBOX_PROVIDERS = ["render"] as const;
export type SandboxProvider = (typeof SANDBOX_PROVIDERS)[number];

/** Render Sandboxes documented runtime timeout bounds (60 seconds to 30 days). */
const RENDER_MIN_TIMEOUT_SECONDS = 60;
const RENDER_MAX_TIMEOUT_SECONDS = 2_592_000;
/** Finite 24-hour Render default backstop for `--unlimited` runs in case the host dies abruptly. */
const RENDER_UNLIMITED_BACKSTOP_SECONDS = 86_400;

/**
 * Extra sandbox lifetime beyond the crawl timeout so baseline replay and artifact transfer can
 * finish cleanly after the crawl deadline lifts. AI-enabled runs lift the crawl deadline for
 * exploration and review, so they receive a 1-hour allowance on top of the crawl timeout.
 */
const SANDBOX_FINALIZE_BUFFER_SECONDS = 600;
const SANDBOX_AI_BUFFER_SECONDS = 3600;
/** Minimum sandbox idle timeout (seconds) so Render does not auto-suspend mid-run. */
const RENDER_MIN_IDLE_TIMEOUT_SECONDS = 900;
const RENDER_MAX_IDLE_TIMEOUT_SECONDS = 86_400;

/**
 * One-time warm-up timeout for installing BreakMyApp and Playwright browsers and capturing a
 * filesystem snapshot (Render snapshot capture waits up to 5 minutes).
 */
const SANDBOX_WARMUP_TIMEOUT_SECONDS = 900;

const SANDBOX_PLAN = "2c-4g";
const REMOTE_BMA_DIR = "/opt/breakmyapp";
const REMOTE_WORK_DIR = "/work";
const PLAYWRIGHT_BROWSERS_DIR = "/ms-playwright";
const DEFAULT_IMAGE_NAME = "breakmyapp";

export type SandboxExecLike = Promise<AsyncIterable<SandboxExecEvent>> & {
  result(): Promise<{ stdout: string; stderr: string; exitCode: number }>;
};

export interface SandboxClientLike {
  listGroups(input?: { limit?: number }): Promise<Array<{ sandboxGroup: Pick<SandboxGroup, "id" | "name" | "isDefault" | "concurrencyLimit"> }>>;
  createGroup(input: { name: string }): Promise<Pick<SandboxGroup, "id" | "name" | "isDefault" | "concurrencyLimit">>;
  create(input?: SandboxCreateInput): Promise<Pick<Sandbox, "id" | "status" | "sandboxGroupId">>;
  list(input?: { sandboxGroupId?: string; name?: string; status?: Array<"creating" | "running" | "suspending" | "suspended" | "resuming" | "terminated" | "errored">; limit?: number }): Promise<Array<{ sandbox: { id: string; status: string } }>>;
  terminate(sandboxId: string): Promise<void>;
  upload(sandboxId: string, remotePath: string, data: Buffer | Uint8Array | string, ownerId?: undefined, options?: { contentType?: "application/octet-stream" | "application/x-tar" | "application/gzip" }): Promise<void>;
  download(sandboxId: string, remotePath: string): Promise<{ data: Buffer; size: number }>;
  copyTo(sandboxId: string, input: { localPath: string; remotePath: string }): Promise<void>;
  copyFrom(sandboxId: string, input: { remotePath: string; localPath: string }): Promise<{ localPath: string; size: number }>;
  exec(sandboxId: string, command: string): SandboxExecLike;
  snapshots: {
    list(input: { sandboxGroupId: string; status?: Array<"creating" | "available" | "failed">; limit?: number; cursor?: string }): Promise<Array<Pick<SandboxSnapshotWithCursor, "cursor"> & { snapshot: Pick<SandboxSnapshot, "id" | "name" | "status" | "sandboxGroupId"> }>>;
    create(input: { sandboxId: string; kind?: "filesystem" | "runtime"; name?: string; ttlSeconds?: number; wait?: boolean }): Promise<Pick<SandboxSnapshot, "id" | "name" | "status" | "sandboxGroupId">>;
    delete(input: { sandboxGroupId: string; snapshotId: string }): Promise<void>;
  };
  images: {
    list(input: { sandboxGroupId: string; name?: string; status?: Array<"pending" | "running" | "succeeded" | "failed">; limit?: number }): Promise<Array<{ image: { id: string; name: string; status: string } }>>;
  };
}

export interface ResolvedSandboxGroup {
  id: string;
  concurrencyLimit: number;
}

export interface SandboxTestOptions {
  config: TestConfig;
  projectDir: string;
  output: Output;
  baseline?: LoadedRun;
  ignored?: IgnoreEntry[];
  ai?: SandboxWorkerAiInput;
  env?: NodeJS.ProcessEnv;
  auth?: RenderAuth;
  client?: SandboxClientLike;
  packageRoot?: string;
  /** Called synchronously on a second Ctrl-C before force-exiting (for example hooks.teardownSync). */
  onForcedExit?: () => void;
}

export interface SandboxTestResult {
  summary: RunSummary;
  findings: Finding[];
  dir: string;
  paths: { report: string; findings: string; tests: string };
  writesCount: number;
  baseline?: LoadedRun["data"]["baseline"];
}

export function isSandboxProvider(value: string): value is SandboxProvider {
  return (SANDBOX_PROVIDERS as readonly string[]).includes(value);
}

/** Sanitizes a Render sandbox or snapshot name to lowercase `[a-z0-9-]`, max 64 chars, avoiding reserved prefixes. */
export function sanitizeRenderName(raw: string, forbiddenPrefix: "sbx-" | "snp-"): string {
  let out = "";
  let prevDash = false;
  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index]!.toLowerCase();
    const code = ch.charCodeAt(0);
    const isAlnum = (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
    if (isAlnum) {
      out += ch;
      prevDash = false;
    } else if (!prevDash && out.length > 0) {
      out += "-";
      prevDash = true;
    }
  }
  while (out.endsWith("-")) out = out.slice(0, -1);
  if (!out || out.startsWith(forbiddenPrefix)) out = `bma-${out || "run"}`;
  let trimmed = out.slice(0, 64);
  while (trimmed.endsWith("-")) trimmed = trimmed.slice(0, -1);
  return trimmed;
}

export function envSnapshotName(version: string, browser: BrowserName): string {
  return sanitizeRenderName(`bma-env-${version}-${browser}`, "snp-");
}

export function sandboxRunName(prefix: string, runId: string, nonce = randomBytes(4).toString("hex")): string {
  // Include a per-invocation nonce so concurrent runs in the same second never share a sandbox name.
  const suffix = sanitizeRenderName(nonce, "sbx-").slice(0, 8) || "00000000";
  const baseMax = 64 - suffix.length - 1;
  let base = sanitizeRenderName(`bma-${prefix}-${runId}`, "sbx-").slice(0, baseMax);
  while (base.endsWith("-")) base = base.slice(0, -1);
  return `${base}-${suffix}`;
}

export function computeSandboxTimeoutSeconds(timeoutMs: number, aiEnabled = false): number {
  if (timeoutMs === NO_LIMIT) return RENDER_UNLIMITED_BACKSTOP_SECONDS;
  const buffer = aiEnabled ? SANDBOX_AI_BUFFER_SECONDS : SANDBOX_FINALIZE_BUFFER_SECONDS;
  const seconds = Math.ceil(timeoutMs / 1000) + buffer;
  return Math.min(RENDER_MAX_TIMEOUT_SECONDS, Math.max(RENDER_MIN_TIMEOUT_SECONDS, seconds));
}

export function shellQuote(value: string): string {
  return `'${value.split("'").join("'\\''")}'`;
}

/**
 * Builds the environment variables forwarded to an ephemeral worker sandbox.
 * Never includes `RENDER_API_KEY`, `RENDER_WORKSPACE_ID`, git tokens, or unrelated host env vars.
 */
export function buildWorkerSandboxEnv(
  aiProvider: string | undefined,
  hostEnv: NodeJS.ProcessEnv = process.env,
  isTty = false,
): Record<string, string> {
  const env: Record<string, string> = {
    PLAYWRIGHT_BROWSERS_PATH: PLAYWRIGHT_BROWSERS_DIR,
    BREAKMYAPP_TELEMETRY: "0",
  };
  if (isTty && !hostEnv.NO_COLOR) env.FORCE_COLOR = "1";
  if (aiProvider === "anthropic") {
    if (hostEnv.ANTHROPIC_API_KEY) env.ANTHROPIC_API_KEY = hostEnv.ANTHROPIC_API_KEY;
    if (hostEnv.ANTHROPIC_AUTH_TOKEN) env.ANTHROPIC_AUTH_TOKEN = hostEnv.ANTHROPIC_AUTH_TOKEN;
    if (hostEnv.ANTHROPIC_BASE_URL) env.ANTHROPIC_BASE_URL = hostEnv.ANTHROPIC_BASE_URL;
  } else if (aiProvider === "openai") {
    if (hostEnv.OPENAI_API_KEY) env.OPENAI_API_KEY = hostEnv.OPENAI_API_KEY;
    if (hostEnv.OPENAI_BASE_URL) env.OPENAI_BASE_URL = hostEnv.OPENAI_BASE_URL;
  }
  return env;
}

/** Validates that a `test --sandbox render` request can run in a remote Render Sandbox before provisioning. */
export function validateSandboxTestPreflight(
  config: Pick<TestConfig, "targetUrl" | "headed">,
  aiProvider: string | undefined,
  hostEnv: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (config.headed) {
    return "--headed opens a browser window on this machine and cannot be combined with --sandbox render.";
  }
  const hostname = new URL(config.targetUrl).hostname;
  if (isLocalHost(hostname)) {
    return `Cannot test local target ${config.targetUrl} with --sandbox render because remote sandboxes cannot reach localhost on this machine. Deploy a preview URL or omit --sandbox.`;
  }
  if (aiProvider === "anthropic" && !hostEnv.ANTHROPIC_API_KEY && !hostEnv.ANTHROPIC_AUTH_TOKEN && anthropicGithubFederation(hostEnv)) {
    return "Remote sandboxes cannot reach GitHub Actions OIDC on this runner. Set ANTHROPIC_API_KEY or pass --ai none with --sandbox render.";
  }
  if (aiProvider === "openai" && !hostEnv.OPENAI_API_KEY && openaiGithubFederation(hostEnv)) {
    return "Remote sandboxes cannot reach GitHub Actions OIDC on this runner. Set OPENAI_API_KEY or pass --ai none with --sandbox render.";
  }
  return undefined;
}

export function createRenderSandboxesClient(auth: RenderAuth): SandboxClientLike {
  const render = new Render({ token: auth.token, ownerId: auth.ownerId });
  return render.sandboxes as unknown as SandboxClientLike;
}

export function defaultPackageRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "..");
}

/** Resolves the workspace's default sandbox group, or creates a `breakmyapp` group when none exists. */
export async function resolveSandboxGroup(client: SandboxClientLike): Promise<ResolvedSandboxGroup> {
  const entries = await client.listGroups({ limit: 100 });
  const defaultGroup = entries.find((entry) => entry.sandboxGroup.isDefault)?.sandboxGroup;
  const namedGroup = entries.find((entry) => entry.sandboxGroup.name === "breakmyapp")?.sandboxGroup;
  const chosen = defaultGroup ?? namedGroup ?? (await client.createGroup({ name: "breakmyapp" }));
  return {
    id: chosen.id,
    concurrencyLimit: Math.max(1, chosen.concurrencyLimit || 1),
  };
}

/** Extracts a newly created sandbox ID from `SandboxCreateWaitError` so callers can always terminate it. */
export function createdSandboxIdFromError(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = (error as { sandboxId?: unknown }).sandboxId;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : undefined;
}

async function terminateBestEffort(
  client: SandboxClientLike,
  sandboxId: string | undefined,
  warn?: (message: string) => void,
): Promise<void> {
  if (!sandboxId) return;
  try {
    await client.terminate(sandboxId);
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== 404 && warn) {
      const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
      warn(`Failed to terminate Render Sandbox ${sandboxId}: ${detail}`);
    }
  }
}

async function terminateByNameBestEffort(
  client: SandboxClientLike,
  sandboxGroupId: string,
  name: string,
  warn?: (message: string) => void,
): Promise<void> {
  try {
    const running = await client.list({ sandboxGroupId, name, status: ["creating", "running"], limit: 10 });
    for (const entry of running) {
      await terminateBestEffort(client, entry.sandbox.id, warn);
    }
  } catch (error) {
    if (warn) {
      const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
      warn(`Failed to sweep Render Sandbox "${name}" after interrupted creation: ${detail}`);
    }
  }
}

async function findAvailableSnapshot(
  client: SandboxClientLike,
  sandboxGroupId: string,
  name: string,
): Promise<string | undefined> {
  let cursor: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const entries = await client.snapshots.list({
      sandboxGroupId,
      status: ["available"],
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    const match = entries.find((entry) => entry.snapshot.name === name);
    if (match) return match.snapshot.id;
    if (entries.length < 100) return undefined;
    cursor = entries.at(-1)?.cursor;
    if (!cursor) return undefined;
  }
  return undefined;
}

async function findImportedBreakMyAppImage(client: SandboxClientLike, sandboxGroupId: string): Promise<string | undefined> {
  try {
    const images = await client.images.list({
      sandboxGroupId,
      name: DEFAULT_IMAGE_NAME,
      status: ["succeeded"],
      limit: 5,
    });
    return images[0]?.image.name;
  } catch {
    return undefined;
  }
}

export interface EnsureSnapshotOptions {
  packageRoot?: string;
  isAborted?: () => boolean;
  onSandboxCreated?: (id: string) => void;
  onSandboxCleared?: (id: string) => void;
}

/**
 * Ensures a warm, secret-free filesystem snapshot containing BreakMyApp (`VERSION`) and the
 * requested Playwright browser exists in `group.id`, creating it once when missing.
 */
export async function ensureBreakMyAppSnapshot(
  client: SandboxClientLike,
  group: ResolvedSandboxGroup,
  browser: BrowserName,
  log: (message: string) => void,
  optionsOrRoot: string | EnsureSnapshotOptions = defaultPackageRoot(),
): Promise<string> {
  const opts: EnsureSnapshotOptions = typeof optionsOrRoot === "string" ? { packageRoot: optionsOrRoot } : optionsOrRoot;
  const packageRoot = opts.packageRoot ?? defaultPackageRoot();
  const snapshotName = envSnapshotName(VERSION, browser);
  const existing = await findAvailableSnapshot(client, group.id, snapshotName);
  if (existing) return existing;
  if (opts.isAborted?.()) throw new Error("Interrupted before snapshot preparation.");

  const distEntry = path.join(packageRoot, "dist", "sandbox", "worker.js");
  if (!existsSync(distEntry)) {
    throw new Error(`BreakMyApp build output is missing at ${distEntry}. Run "npm run build" first.`);
  }

  log(`Preparing BreakMyApp ${VERSION} (${browser}) snapshot on Render Sandboxes (first run only)...`);
  const importedImage = await findImportedBreakMyAppImage(client, group.id);
  const setupName = sandboxRunName("warm", `${VERSION}-${browser}`);
  let setupId: string | undefined;
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "bma-sbx-warm-"));

  try {
    const createInput: SandboxCreateInput = {
      sandboxGroupId: group.id,
      name: setupName,
      plan: SANDBOX_PLAN,
      timeoutSeconds: SANDBOX_WARMUP_TIMEOUT_SECONDS,
      networkPolicy: { type: "allow-all" },
      // Zero user secrets in snapshot creation environments.
      env: {
        PLAYWRIGHT_BROWSERS_PATH: PLAYWRIGHT_BROWSERS_DIR,
        BREAKMYAPP_TELEMETRY: "0",
      },
      wait: true,
      ...(importedImage ? { image: importedImage } : {}),
    };
    try {
      const setup = await client.create(createInput);
      setupId = setup.id;
      opts.onSandboxCreated?.(setupId);
    } catch (error) {
      setupId = createdSandboxIdFromError(error);
      if (setupId) opts.onSandboxCreated?.(setupId);
      throw error;
    }
    if (opts.isAborted?.()) throw new Error("Interrupted during snapshot preparation.");

    const tarFile = path.join(tempDir, "breakmyapp.tar");
    const packEntries = ["package.json", "bin", "dist"];
    if (existsSync(path.join(packageRoot, "package-lock.json"))) packEntries.push("package-lock.json");
    packTar(packageRoot, tarFile, packEntries);

    await client.exec(setupId, `mkdir -p ${REMOTE_BMA_DIR} ${REMOTE_WORK_DIR}`).result();
    await client.upload(setupId, REMOTE_BMA_DIR, readFileSync(tarFile), undefined, {
      contentType: "application/x-tar",
    });
    if (opts.isAborted?.()) throw new Error("Interrupted during snapshot preparation.");

    const installCmd = [
      "set -euo pipefail",
      `cd ${REMOTE_BMA_DIR}`,
      "if [ -f package-lock.json ]; then npm ci --omit=dev --ignore-scripts --no-audit --no-fund; else npm install --omit=dev --ignore-scripts --no-audit --no-fund; fi",
      `chmod +x ${REMOTE_BMA_DIR}/bin/breakmyapp.js`,
      `ln -sf ${REMOTE_BMA_DIR}/bin/breakmyapp.js /usr/local/bin/breakmyapp`,
      `{ node -e ${shellQuote("const fs = require('node:fs'); const pw = require('playwright'); process.exit(fs.existsSync(pw[process.argv[1]].executablePath()) ? 0 : 1);")} ${shellQuote(browser)} || npx playwright install --with-deps ${shellQuote(browser)}; }`,
    ].join("\n");

    const installResult = await client.exec(setupId, installCmd).result();
    if (installResult.exitCode !== 0) {
      const detail = (installResult.stderr || installResult.stdout).trim().split("\n").slice(-8).join("\n");
      throw new Error(`Failed to prepare Render Sandbox snapshot (exit ${installResult.exitCode})${detail ? `:\n${detail}` : "."}`);
    }
    if (opts.isAborted?.()) throw new Error("Interrupted during snapshot preparation.");

    const snapshot = await client.snapshots.create({
      sandboxId: setupId,
      kind: "filesystem",
      name: snapshotName,
      wait: true,
    });
    log(`Saved warm Render Sandbox snapshot "${snapshotName}".`);
    return snapshot.id;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
    if (setupId) {
      await terminateBestEffort(client, setupId, log);
      opts.onSandboxCleared?.(setupId);
    } else {
      await terminateByNameBestEffort(client, group.id, setupName, log);
    }
  }
}

function readWritesCount(runDir: string): number {
  const writesPath = path.join(runDir, "writes.json");
  if (!existsSync(writesPath)) return 0;
  try {
    const parsed = JSON.parse(readFileSync(writesPath, "utf8")) as { writes?: unknown[] };
    return Array.isArray(parsed.writes) ? parsed.writes.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Runs `breakmyapp test` inside an ephemeral Render Sandbox, streams live progress, downloads
 * artifacts into `config.outDir/<runId>`, rebuilds host-specific metadata (`projectDir`, fix briefs,
 * HTML fix links, and `latest`), and always terminates the sandbox on exit or interrupt.
 */
export async function runSandboxTest(options: SandboxTestOptions): Promise<SandboxTestResult> {
  const { config, projectDir, output, baseline, ignored, ai } = options;
  const hostEnv = options.env ?? process.env;
  const preflightError = validateSandboxTestPreflight(config, ai?.providerName, hostEnv);
  if (preflightError) throw new Error(preflightError);

  const auth = options.auth ?? resolveRenderAuth({ env: hostEnv });
  const client = options.client ?? createRenderSandboxesClient(auth);
  const browser = config.browser ?? "chromium";
  const runId = config.runId!;
  const workerName = sandboxRunName("test", runId);
  const workerEnv = buildWorkerSandboxEnv(ai?.providerName, hostEnv, Boolean(process.stderr.isTTY));
  const timeoutSeconds = computeSandboxTimeoutSeconds(config.timeoutMs, Boolean(ai));
  const idleTimeoutSeconds = Math.min(RENDER_MAX_IDLE_TIMEOUT_SECONDS, Math.max(RENDER_MIN_IDLE_TIMEOUT_SECONDS, timeoutSeconds));

  let groupId: string | undefined;
  let sandboxId: string | undefined;
  let workerStarted = false;
  let aborted = false;
  let interrupts = 0;
  const activeSandboxes = new Set<string>();
  const pendingNames = new Set<string>([workerName]);
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "bma-sbx-test-"));

  const signalRemoteWorker = (id: string) => {
    void client
      .exec(id, `if [ -f ${REMOTE_WORK_DIR}/worker.pid ]; then kill -TERM $(cat ${REMOTE_WORK_DIR}/worker.pid) 2>/dev/null || true; fi`)
      .result()
      .catch(() => undefined);
  };

  // Register interrupt handling before any remote API call (including snapshot warm-up and create).
  const onInterrupt = () => {
    interrupts += 1;
    aborted = true;
    if (interrupts === 1) {
      output.warn("Interrupted. Stopping the sandbox run and cleaning up. Press Ctrl-C again to quit immediately.");
      if (sandboxId && workerStarted) signalRemoteWorker(sandboxId);
    } else {
      options.onForcedExit?.();
      rmSync(tempDir, { recursive: true, force: true });
      const cleanups: Promise<void>[] = [...activeSandboxes].map((id) => terminateBestEffort(client, id));
      if (groupId && !sandboxId) {
        for (const name of pendingNames) cleanups.push(terminateByNameBestEffort(client, groupId, name));
      }
      void Promise.all(cleanups).finally(() => process.exit(130));
    }
  };
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onInterrupt);

  try {
    const group = await resolveSandboxGroup(client);
    groupId = group.id;
    if (aborted) throw new Error("Interrupted before starting Render Sandbox.");

    const snapshotId = await ensureBreakMyAppSnapshot(
      client,
      group,
      browser,
      (message) => output.info(message),
      {
        packageRoot: options.packageRoot,
        isAborted: () => aborted,
        onSandboxCreated: (id) => activeSandboxes.add(id),
        onSandboxCleared: (id) => activeSandboxes.delete(id),
      },
    );
    if (aborted) throw new Error("Interrupted before starting Render Sandbox.");

    output.info(`Starting Render Sandbox (${SANDBOX_PLAN}, ${browser})...`);
    try {
      const sandbox = await client.create({
        sandboxGroupId: group.id,
        snapshotId,
        name: workerName,
        plan: SANDBOX_PLAN,
        timeoutSeconds,
        idleTimeoutSeconds,
        networkPolicy: { type: "allow-all" },
        env: workerEnv,
        wait: true,
      });
      sandboxId = sandbox.id;
      activeSandboxes.add(sandboxId);
      pendingNames.delete(workerName);
    } catch (error) {
      sandboxId = createdSandboxIdFromError(error);
      if (sandboxId) {
        activeSandboxes.add(sandboxId);
        pendingNames.delete(workerName);
      }
      throw error;
    }
    if (aborted) throw new Error("Interrupted while starting Render Sandbox.");

    await client.exec(sandboxId, `mkdir -p ${REMOTE_WORK_DIR}/out ${REMOTE_WORK_DIR}/baseline`).result();
    if (aborted) throw new Error("Interrupted before starting crawl in Render Sandbox.");

    let remoteStorageStatePath: string | undefined;
    if (config.storageStatePath) {
      remoteStorageStatePath = `${REMOTE_WORK_DIR}/auth.json`;
      await client.copyTo(sandboxId, {
        localPath: path.resolve(config.storageStatePath),
        remotePath: remoteStorageStatePath,
      });
    }

    let remoteBaseline: LoadedRun | undefined;
    if (baseline) {
      const baselineTar = path.join(tempDir, "baseline.tar");
      packTar(baseline.dir, baselineTar);
      await client.upload(sandboxId, `${REMOTE_WORK_DIR}/baseline`, readFileSync(baselineTar), undefined, {
        contentType: "application/x-tar",
      });
      remoteBaseline = { dir: `${REMOTE_WORK_DIR}/baseline`, data: baseline.data };
    }

    const workerInput: SandboxWorkerInput = {
      config: {
        ...config,
        outDir: `${REMOTE_WORK_DIR}/out`,
        storageStatePath: remoteStorageStatePath,
      },
      baseline: remoteBaseline,
      ignored,
      ai,
    };
    const inputFile = path.join(tempDir, "input.json");
    writeFileSync(inputFile, JSON.stringify(workerInput));
    await client.copyTo(sandboxId, {
      localPath: inputFile,
      remotePath: `${REMOTE_WORK_DIR}/input.json`,
    });
    if (aborted) throw new Error("Interrupted before starting crawl in Render Sandbox.");

    workerStarted = true;
    const events = await client.exec(
      sandboxId,
      `echo $$ > ${REMOTE_WORK_DIR}/worker.pid && exec node ${REMOTE_BMA_DIR}/dist/sandbox/worker.js ${REMOTE_WORK_DIR}/input.json`,
    );
    if (aborted) signalRemoteWorker(sandboxId);

    let exitCode = 1;
    let capturedStdout = "";
    let capturedStderr = "";
    for await (const event of events) {
      if (event.type === "output") {
        process.stderr.write(event.data);
        if (event.stream === "stderr") {
          capturedStderr = (capturedStderr + event.data).slice(-16_384);
        } else {
          capturedStdout = (capturedStdout + event.data).slice(-16_384);
        }
      } else if (event.type === "exit") {
        exitCode = event.exit_code;
      }
    }

    const remoteRunDir = `${REMOTE_WORK_DIR}/out/${runId}`;
    const outDir = path.resolve(config.outDir);
    const localRunDir = path.resolve(outDir, runId);

    // Always retrieve partial artifacts (including writes.json for teardown) before checking exitCode.
    const checkDir = await client.exec(sandboxId, `test -d ${shellQuote(remoteRunDir)}`).result();
    if (checkDir.exitCode === 0) {
      try {
        const download = await client.download(sandboxId, remoteRunDir);
        const outTar = path.join(tempDir, "run.tar");
        writeFileSync(outTar, download.data);
        extractTar(outTar, localRunDir);
      } catch (downloadError) {
        const detail = downloadError instanceof Error ? downloadError.message.split("\n")[0] : String(downloadError);
        output.warn(`Could not download full sandbox run folder (${detail}); checking for writes.json.`);
        const remoteWrites = `${remoteRunDir}/writes.json`;
        const hasWrites = await client.exec(sandboxId, `test -f ${shellQuote(remoteWrites)}`).result();
        if (hasWrites.exitCode === 0) {
          mkdirSync(localRunDir, { recursive: true });
          const writesPath = path.join(localRunDir, "writes.json");
          try {
            await client.copyFrom(sandboxId, { remotePath: remoteWrites, localPath: writesPath });
          } catch (copyError) {
            const copyDetail = copyError instanceof Error ? copyError.message.split("\n")[0] : String(copyError);
            output.warn(`Could not recover writes.json from sandbox (${copyDetail}); --teardown may be incomplete.`);
          }
        }
      }
    }

    const hasLocalFindings = existsSync(path.join(localRunDir, "findings.json"));
    if (exitCode !== 0) {
      const detail = (capturedStderr || capturedStdout).trim().split("\n").slice(-8).join("\n");
      const partialNote = hasLocalFindings ? ` Partial artifacts saved in ${localRunDir}.` : "";
      throw new Error(`Render Sandbox run failed (exit ${exitCode}).${partialNote}${detail ? `\n${detail}` : ""}`);
    }
    if (!hasLocalFindings) {
      const detail = (capturedStderr || capturedStdout).trim().split("\n").slice(-8).join("\n");
      throw new Error(`Render Sandbox run finished without writing findings.json${detail ? `:\n${detail}` : "."}`);
    }

    const loaded = loadRunDir(localRunDir);
    loaded.data.summary.projectDir = projectDir;
    writeFindingsFile(localRunDir, loaded.data);
    await writeBriefs(loaded.data.findings as Finding[], fixContext(localRunDir, runId, projectDir));
    writeHtml(localRunDir, loaded.data, { footer: config.footer, runDir: localRunDir });
    linkLatest(outDir, localRunDir);

    const latestDir = path.join(outDir, "latest");
    return {
      summary: loaded.data.summary,
      findings: loaded.data.findings as Finding[],
      dir: localRunDir,
      paths: {
        report: path.join(latestDir, "index.html"),
        findings: path.join(latestDir, "findings.json"),
        tests: path.join(latestDir, "tests", "*.spec.ts"),
      },
      writesCount: readWritesCount(localRunDir),
      baseline: loaded.data.baseline,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
    if (sandboxId) {
      await terminateBestEffort(client, sandboxId, (msg) => output.warn(msg));
      activeSandboxes.delete(sandboxId);
    } else if (groupId) {
      await terminateByNameBestEffort(client, groupId, workerName, (msg) => output.warn(msg));
    }
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onInterrupt);
  }
}
