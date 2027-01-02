import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createOutput } from "../../src/core/output.js";
import { NO_LIMIT } from "../../src/core/scope.js";
import { runTest, type RunResult } from "../../src/core/run.js";
import type { BrowserName, TestConfig } from "../../src/core/types.js";
import type { AgentLoopOptions } from "../../src/agent/loop.js";
import type { LoadedRun } from "../../src/core/runs.js";

/** The engine for the browser tests. Set BMA_BROWSER=firefox or webkit to run the suite in another engine. */
export const TEST_BROWSER = (process.env.BMA_BROWSER ?? "chromium") as BrowserName;

export async function runAgainst(
  url: string,
  overrides: Partial<TestConfig> & { agent?: AgentLoopOptions; baseline?: LoadedRun } = {},
): Promise<RunResult & { log: string }> {
  const { agent, baseline, ...configOverrides } = overrides;
  if (configOverrides.unlimited) {
    configOverrides.maxPages = Number.MAX_SAFE_INTEGER;
    configOverrides.maxActions = Number.MAX_SAFE_INTEGER;
    configOverrides.maxDepth = Number.MAX_SAFE_INTEGER;
  }
  const outDir = mkdtempSync(path.join(os.tmpdir(), "bma-test-"));
  let log = "";
  const stream = new PassThrough();
  stream.on("data", (chunk: Buffer) => (log += chunk.toString()));
  const output = createOutput(stream as unknown as NodeJS.WriteStream);
  const config: TestConfig = {
    targetUrl: url,
    origin: new URL(url).origin,
    maxPages: 25,
    maxActions: 100,
    maxDepth: 4,
    // Vitest's own timeouts bound a run. With a limit here, a slow machine leaves the last findings without a replay.
    timeoutMs: NO_LIMIT,
    viewport: "desktop",
    outDir,
    headed: false,
    allowWrites: true,
    verbose: false,
    json: false,
    footer: true,
    ignore: [],
    a11y: false,
    browser: TEST_BROWSER,
    ...configOverrides,
  };
  const result = await runTest(config, { output, agent, baseline });
  output.summary(result.summary, result.findings, result.paths, result.baseline);
  return { ...result, log };
}
