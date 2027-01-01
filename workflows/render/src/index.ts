import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flow, task, type FlowContext, type TaskContext } from "@renderinc/sdk/workflows";
import {
  buildQaPreviewResult,
  checkUrlReady,
  formatWorkflowPrComment,
  normalizeQaInput,
  readinessSleepSchedule,
  redactUrl,
  upsertGitHubPrComment,
  type BrowserPassInput,
  type BrowserPassResult,
  type PassFinding,
  type QaPreviewInput,
  type QaPreviewResult,
  type WorkflowSeverity,
} from "./logic.js";

interface RawFindingsFile {
  summary: {
    runId: string;
    target: string;
    pages: number;
    interactions: number;
    durationMs: number;
    score: { value: number | null };
    counts: { critical: number; high: number; medium: number; low: number; suspected: number };
    checks?: Array<{ name: string; ran: string[] }>;
    notTested?: { count: number };
    unreadRequests?: string[];
    rateLimitedRequests?: string[];
    stoppedEarly?: string;
    agentError?: string;
  };
  findings: Array<{
    id: string;
    title: string;
    severity: WorkflowSeverity;
    category: string;
    status: "confirmed" | "suspected";
    route: string;
    signature: string;
    ignored?: unknown;
    steps: Array<{ description: string }>;
    proof?: { observed?: string[] };
  }>;
}

function resolveBreakMyAppCommand(): { file: string; prefixArgs: string[] } {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // When running inside the breakmyapp repository (for example render workflows dev), use the local build.
  const monorepoBin = path.resolve(here, "..", "..", "..", "bin", "breakmyapp.js");
  const monorepoDist = path.resolve(here, "..", "..", "..", "dist", "cli", "index.js");
  if (existsSync(monorepoBin) && existsSync(monorepoDist)) {
    return { file: process.execPath, prefixArgs: [monorepoBin] };
  }
  const pinnedVersion = process.env.BREAKMYAPP_VERSION?.trim();
  const pkgSpec = pinnedVersion ? `breakmyapp@${pinnedVersion}` : "breakmyapp";
  return { file: "npx", prefixArgs: ["--yes", pkgSpec] };
}

function runCommand(file: string, args: readonly string[]): Promise<{ exitCode: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...args], {
      env: { ...process.env, BREAKMYAPP_TELEMETRY: "0" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderr += text;
      if (stderr.length > 32_768) stderr = stderr.slice(-32_768);
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ exitCode: code ?? 1, stderr }));
  });
}

/**
 * Runs a single BreakMyApp browser pass (in a Render Sandbox by default, or locally when
 * `sandbox: "local"` is explicitly requested during development) and returns structured results.
 */
export const runBrowserPass = task(
  {
    name: "runBrowserPass",
    plan: "flex",
    timeoutSeconds: 1800,
    retry: {
      maxRetries: 1,
      waitDurationMs: 2000,
      backoffScaling: 2,
    },
  },
  async (_ctx: TaskContext, input: BrowserPassInput): Promise<BrowserPassResult> => {
    const outDir = mkdtempSync(path.join(os.tmpdir(), `bma-wf-${input.browser}-`));
    try {
      const cli = resolveBreakMyAppCommand();
      const args = [
        ...cli.prefixArgs,
        "test",
        input.url,
        "--browser",
        input.browser,
        "--yes",
        "--max-pages",
        String(input.maxPages),
        "--max-actions",
        String(input.maxActions),
        "--ai",
        input.ai,
        "--out",
        outDir,
      ];
      if (input.sandbox === "render") args.push("--sandbox", "render");
      if (input.allowWrites) args.push("--allow-writes");

      const { exitCode, stderr } = await runCommand(cli.file, args);
      const findingsPath = path.join(outDir, "latest", "findings.json");
      if (exitCode !== 0 || !existsSync(findingsPath)) {
        const tail = stderr.trim().split("\n").slice(-8).join("\n");
        throw new Error(
          `BreakMyApp ${input.browser} pass failed (exit ${exitCode})${tail ? `:\n${tail}` : "."}`,
        );
      }

      const raw = JSON.parse(readFileSync(findingsPath, "utf8")) as RawFindingsFile;
      const activeFindings = raw.findings.filter((item) => item.ignored === undefined);
      const findings: PassFinding[] = activeFindings.map((item) => ({
        id: item.id,
        title: item.title,
        severity: item.severity,
        category: item.category,
        status: item.status,
        route: item.route,
        signature: item.signature,
        repro: item.steps.map((step) => step.description).join(" -> "),
        ...(item.proof?.observed?.length ? { observed: item.proof.observed.join("; ") } : {}),
      }));

      const confirmedCount = findings.filter((item) => item.status === "confirmed").length;
      const suspectedCount = findings.filter((item) => item.status === "suspected").length;
      const checksTotal = raw.summary.checks?.length;
      const checksRan = raw.summary.checks?.filter((check) => check.ran.length > 0).length;

      return {
        browser: input.browser,
        runId: raw.summary.runId,
        target: redactUrl(raw.summary.target),
        score: raw.summary.score.value,
        pages: raw.summary.pages,
        interactions: raw.summary.interactions,
        durationMs: raw.summary.durationMs,
        confirmedCount,
        suspectedCount,
        ...(checksRan !== undefined ? { checksRan } : {}),
        ...(checksTotal !== undefined ? { checksTotal } : {}),
        ...(raw.summary.notTested?.count ? { notTestedCount: raw.summary.notTested.count } : {}),
        ...(raw.summary.unreadRequests?.length ? { unreadCount: raw.summary.unreadRequests.length } : {}),
        ...(raw.summary.rateLimitedRequests?.length ? { rateLimitedCount: raw.summary.rateLimitedRequests.length } : {}),
        ...(raw.summary.stoppedEarly ? { stoppedEarly: raw.summary.stoppedEarly } : {}),
        ...(raw.summary.agentError ? { agentError: raw.summary.agentError } : {}),
        findings,
      };
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  },
);

async function postCommentIfConfigured(
  repo: string,
  prNumber: number,
  result: QaPreviewResult,
): Promise<"created" | "updated" | "skipped"> {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) return "skipped";
  const body = formatWorkflowPrComment(result);
  return upsertGitHubPrComment(repo, prNumber, body, token);
}

/**
 * Durable multi-browser QA flow for Render Preview Environments:
 * 1. Waits durably with `ctx.sleep` between readiness probes until the preview URL is ready.
 * 2. Fans out `runBrowserPass` in parallel across Chromium, Firefox, and WebKit.
 * 3. Aggregates cross-browser findings (highlighting single-engine regressions) and optionally
 *    posts or updates a single GitHub PR comment.
 */
export const qaPreviewFlow = flow(
  {
    name: "qaPreviewFlow",
    plan: "flex",
    timeoutSeconds: 3600,
  },
  async (ctx: FlowContext, rawInput: QaPreviewInput): Promise<QaPreviewResult> => {
    const input = normalizeQaInput(rawInput);

    const sleeps = readinessSleepSchedule(input.readyTimeoutSeconds, input.pollIntervalSeconds);
    let ready = false;
    let lastReason = "no response";
    for (let index = 0; index <= sleeps.length; index += 1) {
      const probe = await ctx.step(
        `probePreview-${index + 1}`,
        checkUrlReady,
        [input.url, input.expectedHeader],
      );
      if (probe.ready) {
        ready = true;
        break;
      }
      lastReason = probe.reason ?? `HTTP ${probe.status ?? "error"}`;
      const sleepSeconds = sleeps[index];
      if (sleepSeconds !== undefined) {
        await ctx.sleep(sleepSeconds * 1000);
      }
    }
    if (!ready) {
      throw new Error(
        `Preview URL ${redactUrl(input.url)} did not become ready within ${input.readyTimeoutSeconds}s (last check: ${lastReason}).`,
      );
    }

    const passes = await Promise.all(
      input.browsers.map((browser) =>
        ctx.invoke(runBrowserPass, [
          {
            url: input.url,
            browser,
            sandbox: input.sandbox,
            maxPages: input.maxPages,
            maxActions: input.maxActions,
            ai: input.ai,
            allowWrites: input.allowWrites,
          },
        ]),
      ),
    );

    const aggregated = await ctx.step("aggregateResults", buildQaPreviewResult, [input, passes]);

    if (input.githubRepo && input.prNumber) {
      const commentAction = await ctx.step("postPrComment", postCommentIfConfigured, [
        input.githubRepo,
        input.prNumber,
        aggregated,
      ]);
      return { ...aggregated, commentAction };
    }

    return aggregated;
  },
);
