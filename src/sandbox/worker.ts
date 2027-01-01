import { readFileSync } from "node:fs";
import { agentLimits, createProvider, createReviewer } from "../agent/registry.js";
import { createOutput } from "../core/output.js";
import { runTest, type RunOptions } from "../core/run.js";
import type { LoadedRun } from "../core/runs.js";
import type { TestConfig } from "../core/types.js";
import type { IgnoreEntry } from "../findings/ignore.js";

export interface SandboxWorkerAiInput {
  providerName: string;
  aiModel?: string;
  aiReviewModel?: string;
  aiMaxCost: number;
  unlimited: boolean;
}

export interface SandboxWorkerInput {
  config: TestConfig;
  baseline?: LoadedRun;
  ignored?: IgnoreEntry[];
  ai?: SandboxWorkerAiInput;
}

async function runWorker(inputFile: string): Promise<void> {
  const raw = readFileSync(inputFile, "utf8");
  const input = JSON.parse(raw) as SandboxWorkerInput;
  const output = createOutput(process.stderr);

  let agent: RunOptions["agent"];
  if (input.ai) {
    const provider = createProvider(input.ai.providerName, input.ai.aiModel);
    const reviewer = createReviewer(input.ai.providerName, input.ai.aiReviewModel);
    agent = {
      provider,
      reviewer,
      ...agentLimits(input.ai.providerName, { explore: provider.model, review: reviewer?.model }, input.ai.unlimited),
      maxCostUsd: input.ai.aiMaxCost,
      log: (message) => output.info(message),
    };
  }

  const controller = new AbortController();
  let interrupts = 0;
  const onInterrupt = () => {
    interrupts += 1;
    if (interrupts === 1) {
      output.warn("Interrupted. Finishing the current step and writing the report.");
      controller.abort();
    } else {
      process.exit(130);
    }
  };
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onInterrupt);

  try {
    await runTest(input.config, {
      output,
      signal: controller.signal,
      agent,
      baseline: input.baseline,
      ignored: input.ignored,
    });
  } finally {
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onInterrupt);
  }
}

const inputPath = process.argv[2];
if (inputPath) {
  runWorker(inputPath).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 2;
  });
}
