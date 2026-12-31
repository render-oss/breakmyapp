import path from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/**
 * Seconds each browser test file takes in Firefox, the slowest engine, on CI. Used only to balance
 * `--shard`; a file that is missing gets DEFAULT_SECONDS. Update a figure when a file's time on CI
 * moves by a minute or more.
 */
export const SECONDS: Record<string, number> = {
  "test/browser/accounts.test.ts": 489,
  "test/browser/fixloop.test.ts": 412,
  "test/browser/assertions.test.ts": 241,
  "test/browser/baseline.test.ts": 230,
  "test/browser/agent-budget.test.ts": 212,
  "test/browser/mobile.test.ts": 203,
  "test/browser/agent-replay.test.ts": 169,
  "test/browser/agent.test.ts": 160,
  "test/browser/safety.test.ts": 127,
  "test/browser/statechecks.test.ts": 88,
  "test/browser/coverage-caps.test.ts": 83,
  "test/browser/apiforms.test.ts": 81,
  "test/browser/inputs.test.ts": 80,
  "test/browser/mcp.test.ts": 78,
  "test/browser/bugbench.test.ts": 76,
  "test/browser/broken.test.ts": 73,
  "test/browser/login.test.ts": 90,
  "test/browser/diff.test.ts": 120,
  "test/browser/brief.test.ts": 60,
  "test/browser/healthy.test.ts": 65,
  "test/browser/apiledger.test.ts": 64,
  "test/browser/nowrites.test.ts": 63,
  "test/browser/shapes.test.ts": 57,
  "test/browser/writes.test.ts": 54,
  "test/browser/signups.test.ts": 43,
  "test/browser/exported-navigation.test.ts": 40,
  "test/browser/stale-refs.test.ts": 24,
  "test/browser/graphql.test.ts": 17,
  "test/browser/apiwrites.test.ts": 12,
  "test/browser/deletecheck.test.ts": 2,
  "test/browser/today.test.ts": 1,
  "test/browser/visibletext.test.ts": 1,
  "test/browser/echoes.test.ts": 1,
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
