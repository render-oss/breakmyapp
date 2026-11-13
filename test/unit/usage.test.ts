import { describe, expect, it } from "vitest";
import { addUsage, formatUsage, totalTokens, ZERO_USAGE } from "../../src/agent/provider.js";

describe("token usage", () => {
  it("adds turns and counts cached and written input in the total", () => {
    const usage = addUsage(addUsage(ZERO_USAGE, { input: 1200, cachedInput: 8000, cacheWrite: 500, output: 300 }), { input: 800, cachedInput: 9000, cacheWrite: 0, output: 200 });
    expect(usage).toEqual({ input: 2000, cachedInput: 17000, cacheWrite: 500, output: 500 });
    expect(totalTokens(usage)).toBe(20000);
  });

  it("prints a readable breakdown with cached input called out", () => {
    expect(formatUsage({ input: 2000, cachedInput: 17000, cacheWrite: 500, output: 500 })).toBe("20k tokens (20k in, 17k cached, 500 out)");
    expect(formatUsage({ input: 400, cachedInput: 0, cacheWrite: 0, output: 120 })).toBe("520 tokens (400 in, 120 out)");
  });
});
