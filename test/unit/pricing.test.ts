import { describe, expect, it } from "vitest";
import { estimateCost, formatCost, formatRunCost, priceFor } from "../../src/agent/pricing.js";

describe("pricing", () => {
  it("matches the longest model prefix", () => {
    expect(priceFor("claude-opus-5-6")?.input).toBe(4);
    expect(priceFor("claude-opus-5-5")?.input).toBe(4);
    expect(priceFor("claude-opus-5")?.input).toBe(5);
    expect(priceFor("claude-sonnet-5-6-20261101")?.cachedInput).toBe(0.1);
    expect(priceFor("claude-haiku-4-5")?.input).toBe(1);
    expect(priceFor("claude-haiku-4-5-20251001")?.input).toBe(1);
    expect(priceFor("claude-sonnet-4-6")?.input).toBe(3);
    expect(priceFor("claude-sonnet-4-5-20250929")?.input).toBe(3);
    expect(priceFor("claude-fable-5-2")?.input).toBe(8);
  });

  it("prices OpenAI models without confusing their families", () => {
    expect(priceFor("gpt-6.2-sol")?.cachedInput).toBe(0.1);
    expect(priceFor("gpt-6.3-astra")?.input).toBe(8);
    expect(priceFor("gpt-6.1-sol")?.cachedInput).toBe(0.1);
    expect(priceFor("gpt-5")?.input).toBe(1.25);
    expect(priceFor("gpt-5-2025-08-07")?.input).toBe(1.25);
    expect(priceFor("gpt-5-mini")?.input).toBe(0.25);
    expect(priceFor("gpt-5.4-pro")?.output).toBe(180);
    // A family or size variant the table does not list stays unpriced instead of borrowing a shorter key's price.
    expect(priceFor("gpt-5.6-cyber")).toBeUndefined();
    expect(priceFor("gpt-5-codex")).toBeUndefined();
    expect(priceFor("gpt-5-30b")).toBeUndefined();
    expect(priceFor("claude-sonnet-5-200k")).toBeUndefined();
  });

  it("charges OpenAI cache writes on gpt-5.6 and later", () => {
    const usd = estimateCost("gpt-6.1-sol", { input: 100_000, cachedInput: 1_000_000, cacheWrite: 10_000, output: 20_000 });
    expect(usd).toBeCloseTo(0.2 + 0.1 + 0.025 + 0.2, 6);
  });

  it("estimates spend from the four token buckets", () => {
    const usd = estimateCost("claude-opus-5-5", { input: 100_000, cachedInput: 1_000_000, cacheWrite: 10_000, output: 20_000 });
    expect(usd).toBeCloseTo(0.4 + 0.2 + 0.05 + 0.4, 6);
    expect(estimateCost("unknown-model", { input: 1, cachedInput: 0, cacheWrite: 0, output: 0 })).toBeUndefined();
  });

  it("formats small and normal amounts", () => {
    expect(formatCost(0.004)).toBe("<$0.01");
    expect(formatCost(1.2345)).toBe("$1.23");
  });

  it("shows dollars per confirmed finding beside the total", () => {
    expect(formatRunCost(1.5, 3)).toBe("est. $1.50 · $0.50 per confirmed finding (3)");
    expect(formatRunCost(1.5, 0)).toBe("est. $1.50 · no confirmed findings");
    expect(formatRunCost(undefined, 2)).toBe("cost unknown");
  });
});
