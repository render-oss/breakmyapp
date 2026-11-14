import { defineConfig } from "vitest/config";
import { TimedSequencer } from "./test/helpers/sequencer.js";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 120_000,
    // A setup that crawls a whole fixture grows with every check the crawler gains; Firefox in CI is the slowest.
    hookTimeout: 240_000,
    fileParallelism: false,
    // CI splits the browser tests into shards with --shard; this balances them by running time.
    sequence: { sequencer: TimedSequencer },
  },
});
