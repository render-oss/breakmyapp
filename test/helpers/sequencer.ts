import path from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/**
 * Seconds each browser test file takes in Firefox, the slowest engine, on CI. Used only to balance
 * `--shard`; a file that is missing gets DEFAULT_SECONDS. Update a figure when a file's time on CI
 * moves by a minute or more.
 */
export const SECONDS: Record<string, number> = {
  "test/browser/fixloop.test.ts": 357,
  "test/browser/mobile.test.ts": 167,
  "test/browser/accounts.test.ts": 240,
  "test/browser/agent.test.ts": 150,
  "test/browser/agent-replay.test.ts": 150,
  "test/browser/agent-budget.test.ts": 125,
  "test/browser/safety.test.ts": 107,
  "test/browser/bugbench.test.ts": 75,
  "test/browser/apiforms.test.ts": 67,
  "test/browser/inputs.test.ts": 67,
  "test/browser/mcp.test.ts": 63,
  "test/browser/broken.test.ts": 57,
  "test/browser/writes.test.ts": 53,
  "test/browser/healthy.test.ts": 21,
  "test/browser/signups.test.ts": 35,
  "test/browser/exported-navigation.test.ts": 12,
  "test/browser/visibletext.test.ts": 1,
};

export const DEFAULT_SECONDS = 60;

/**
 * Splits files into `count` shards of about equal running time: longest file first, each into the
 * shard with the least time so far. Ties go by path, so every shard job computes the same split.
 * Returns the files of shard `index` (1-based).
 */
export function shardByTime(files: string[], index: number, count: number): string[] {
  const load = new Array<number>(count).fill(0);
  const shards: string[][] = Array.from({ length: count }, () => []);
  const weight = (file: string) => SECONDS[file] ?? DEFAULT_SECONDS;
  const ordered = [...files].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0));
  for (const file of ordered) {
    const lightest = load.indexOf(Math.min(...load));
    shards[lightest]!.push(file);
    load[lightest]! += weight(file);
  }
  return shards[index - 1] ?? [];
}

/** Vitest's own `--shard` splits by file count, so one shard could get all the slow files. This splits by time. */
export class TimedSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) return files;
    const relative = (spec: TestSpecification) => path.relative(root, spec.moduleId).split(path.sep).join("/");
    const keep = new Set(shardByTime(files.map(relative), shard.index, shard.count));
    return files.filter((spec) => keep.has(relative(spec)));
  }
}
