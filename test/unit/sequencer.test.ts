import { describe, expect, it } from "vitest";
import { DEFAULT_SECONDS, SECONDS, shardByTime } from "../helpers/sequencer.js";

const files = Object.keys(SECONDS);

const SHARD_COUNT = 10;
const indices = Array.from({ length: SHARD_COUNT }, (_, i) => i + 1);

describe("shardByTime", () => {
  it("puts every file in exactly one shard", () => {
    const shards = indices.map((index) => shardByTime(files, index, SHARD_COUNT));
    expect(shards.flat().sort()).toEqual([...files].sort());
  });

  it("keeps the slowest shard close to the ideal", () => {
    const time = (shard: string[]) => shard.reduce((sum, file) => sum + (SECONDS[file] ?? DEFAULT_SECONDS), 0);
    const times = indices.map((index) => time(shardByTime(files, index, SHARD_COUNT)));
    const longestFile = Math.max(...Object.values(SECONDS));
    expect(Math.max(...times)).toBeLessThanOrEqual(Math.max(longestFile, time(files) / SHARD_COUNT) * 1.1);
  });

  it("gives the same split whatever order the files come in", () => {
    const reversed = [...files].reverse();
    for (const index of indices) expect(shardByTime(reversed, index, SHARD_COUNT)).toEqual(shardByTime(files, index, SHARD_COUNT));
  });

  it("still places a file it has no time for", () => {
    const withNew = [...files, "test/browser/new.test.ts"];
    const shards = indices.map((index) => shardByTime(withNew, index, SHARD_COUNT));
    expect(shards.flat()).toContain("test/browser/new.test.ts");
  });
});
