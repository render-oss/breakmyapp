import { describe, expect, it } from "vitest";
import { DEFAULT_SECONDS, SECONDS, shardByTime } from "../helpers/sequencer.js";

const files = Object.keys(SECONDS);

describe("shardByTime", () => {
  it("puts every file in exactly one shard", () => {
    const shards = [1, 2, 3, 4].map((index) => shardByTime(files, index, 4));
    expect(shards.flat().sort()).toEqual([...files].sort());
  });

  it("keeps the slowest shard close to the ideal", () => {
    const time = (shard: string[]) => shard.reduce((sum, file) => sum + (SECONDS[file] ?? DEFAULT_SECONDS), 0);
    const times = [1, 2, 3, 4].map((index) => time(shardByTime(files, index, 4)));
    const longestFile = Math.max(...Object.values(SECONDS));
    expect(Math.max(...times)).toBeLessThanOrEqual(Math.max(longestFile, time(files) / 4) * 1.1);
  });

  it("gives the same split whatever order the files come in", () => {
    const reversed = [...files].reverse();
    for (const index of [1, 2, 3, 4]) expect(shardByTime(reversed, index, 4)).toEqual(shardByTime(files, index, 4));
  });

  it("still places a file it has no time for", () => {
    const withNew = [...files, "test/browser/new.test.ts"];
    const shards = [1, 2, 3, 4].map((index) => shardByTime(withNew, index, 4));
    expect(shards.flat()).toContain("test/browser/new.test.ts");
  });
});
