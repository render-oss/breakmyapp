import { BrowserSession } from "../browser/session.js";
import { explore } from "../explorer/explore.js";
import { runMobilePass } from "../explorer/mobile.js";
import { describeModels, runAgentLoop, type AgentLoopOptions } from "../agent/loop.js";
import { runDeletePass } from "../explorer/deletes.js";
import path from "node:path";
import { WriteLedger } from "./ledger.js";
import type { Output } from "./output.js";
import { makeRunTag, Recorder } from "./recorder.js";
import type { BaselineComparison, Finding, PageRecord, RunSummary, TestConfig } from "./types.js";
import type { LoadedRun } from "./runs.js";
import { compareWithBaseline } from "../findings/baseline.js";
import { applyIgnores, type IgnoreEntry } from "../findings/ignore.js";

export { VERSION, makeRunId, makeRunTag } from "./recorder.js";

export interface RunResult {
  summary: RunSummary;
  findings: Finding[];
  pages: PageRecord[];
  dir: string;
  paths: { report: string; findings: string; tests: string };
  /** The state-changing requests the run sent to the target origin or the application's API, also in writes.json. */
  ledger: WriteLedger;
  /** With a baseline: the comparison, also in findings.json. */
  baseline?: BaselineComparison;
}

export interface RunOptions {
  output: Output;
  signal?: AbortSignal;
  agent?: AgentLoopOptions;
  /** The run to compare with: each finding is labeled new, still open, or flaky, and the baseline's other findings are replayed. */
  baseline?: LoadedRun;
  /** The entries of .breakmyapp/ignore.json. Ignored findings stay in the report and leave the counts and the score. */
  ignored?: IgnoreEntry[];
}

export async function runTest(input: TestConfig, options: RunOptions): Promise<RunResult> {
  const { output, signal } = options;
  const config: TestConfig = { ...input, runTag: input.runTag ?? makeRunTag() };
  const ledger = new WriteLedger(config.origin);
  const session = await BrowserSession.launch({
    headed: config.headed,
    storageStatePath: config.storageStatePath,
    viewport: config.viewport === "mobile" ? "mobile" : "desktop",
    browser: config.browser,
    origin: config.origin,
    ignore: config.ignore,
    ledger,
    // Without --allow-writes, the browser may send no write at all; with it, none to an API origin missing from writeOrigins.
    writes: { origin: config.origin, allowWrites: config.allowWrites, writeOrigins: config.writeOrigins ?? [] },
  });
  const recorder = new Recorder({ session, config, output, signal });
  ledger.open(path.join(recorder.dir, "writes.json"), { runId: recorder.runId, tag: config.runTag! });

  try {
    const result = await explore(session, config, recorder.dir, {
      onPage: (page) => recorder.addPage(page),
      onCandidate: (candidate, context, replay) => recorder.record(candidate, context, replay),
      onVerifiedCandidate: (candidate, verify, replay) => recorder.recordWith(candidate, verify, replay),
      signups: recorder.signups,
      coverage: recorder.coverage,
      onAccessibility: (violations) => recorder.addAccessibility(violations),
      onAccessibilityError: (message) => output.warn(message),
      onAuthWarning: (message) => output.warn(message),
      shouldStop: () => recorder.shouldStop(),
      log: (message) => {
        if (config.verbose) output.info(message);
      },
    });
    recorder.interactions = result.interactions;
    recorder.stoppedEarly = result.stopped;

    if (config.viewport === "both" && !recorder.shouldStop()) {
      await runMobilePass(recorder, recorder.pages, (message) => output.info(message), (message) => output.warn(message));
    }

    // The pass returns at once when the run must stop, and records why.
    recorder.interactions += await runDeletePass(session, config, recorder.pages, {
      onCandidate: (candidate, context) => recorder.record(candidate, context),
      shouldStop: () => recorder.shouldStop(),
      cover: (url, skipped) => recorder.coverage.record("delete-records", url, skipped),
      log: (message) => {
        if (config.verbose) output.info(message);
      },
    });

    // The time cap bounds the crawl. AI exploration has its own caps (steps, actions, tokens, cost),
    // so a crawl that used the whole time budget does not cancel the exploration the user asked for.
    recorder.liftDeadline();
    if (options.agent && !recorder.shouldStop()) {
      output.info(`AI exploration with ${describeModels(options.agent)}`);
      try {
        const agentResult = await runAgentLoop(recorder, options.agent);
        recorder.agentSummary = agentResult.summary;
        recorder.agentTokens = { ...agentResult.usage, total: agentResult.tokens };
        recorder.agentCostUsd = agentResult.costUsd;
        recorder.agentConfirmed = agentResult.confirmed;
        output.info(agentResult.summary);
      } catch (error) {
        const message = error instanceof Error ? error.message.split("\n")[0] ?? "" : String(error);
        recorder.agentSummary = `${describeModels(options.agent)} · failed: ${message}`;
        recorder.agentError = message;
        output.warn(`AI exploration stopped: ${message}. The deterministic results are kept.`);
      }
    }
    if (options.agent && config.briefPath && !recorder.briefUsed) {
      output.warn(`Product brief (${config.briefPath}) was not evaluated because AI exploration did not complete.`);
    }
  } finally {
    await ledger.flush();
    await session.close();
  }

  if (options.ignored?.length) {
    const count = applyIgnores(recorder.findings, options.ignored);
    if (count > 0) output.info(`${count} finding${count === 1 ? "" : "s"} ignored by .breakmyapp/ignore.json`);
  }
  if (options.baseline) {
    const label = options.baseline.data.summary.runId;
    output.info(`Comparing with the baseline run ${label}`);
    recorder.baseline = await compareWithBaseline(recorder.findings, options.baseline, {
      target: config.targetUrl,
      writes: { allowWrites: config.allowWrites, writeOrigins: config.writeOrigins ?? [] },
      storageStatePath: config.storageStatePath,
      authFromSetup: config.authFromSetup,
      signal,
      log: (message) => output.info(message),
    });
  }

  output.done();
  const { file, paths } = await recorder.finalize();
  return { summary: file.summary, findings: recorder.findings, pages: recorder.pages, dir: recorder.dir, paths, ledger, baseline: recorder.baseline };
}
