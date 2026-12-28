import type { TokenUsage } from "./provider.js";

/** USD per million tokens. Cache writes are billed at 1.25× input where the provider does not publish a rate. */
interface Price {
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
}

/**
 * List prices per provider: Anthropic and OpenAI as of 2026-12.
 * A key matches its exact model ID, or the ID followed by a dated snapshot suffix such as `-20260901`.
 * OpenAI cache writes cost 1.25x input on gpt-5.6 and later (30-minute retention); earlier OpenAI
 * models report no cache writes. OpenAI's surcharge for inputs above 272K tokens is not modeled:
 * compaction keeps the transcript far below that.
 */
const PRICES: Array<[string, Price]> = [
  ["claude-fable-5-2", { input: 8, cachedInput: 0.2, cacheWrite: 10, output: 40 }],
  ["claude-fable-5-1", { input: 10, cachedInput: 0.25, cacheWrite: 12.5, output: 50 }],
  ["claude-fable-5", { input: 10, cachedInput: 1, cacheWrite: 12.5, output: 50 }],
  ["claude-opus-5-6", { input: 4, cachedInput: 0.2, cacheWrite: 5, output: 20 }],
  ["claude-opus-5-5", { input: 4, cachedInput: 0.2, cacheWrite: 5, output: 20 }],
  ["claude-opus-5", { input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 }],
  ["claude-opus-4", { input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 }],
  ["claude-sonnet-5-6", { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 }],
  ["claude-sonnet-5-5", { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 10 }],
  ["claude-sonnet-5", { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 10 }],
  ["claude-sonnet-4", { input: 3, cachedInput: 0.3, cacheWrite: 3.75, output: 15 }],
  ["claude-haiku-5-5", { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5 }],
  ["claude-haiku-4", { input: 1, cachedInput: 0.1, cacheWrite: 1.25, output: 5 }],
  ["gpt-6.3-astra", { input: 8, cachedInput: 0.4, cacheWrite: 10, output: 40 }],
  ["gpt-6-astra", { input: 10, cachedInput: 1, cacheWrite: 12.5, output: 50 }],
  ["gpt-6.2-sol", { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 }],
  ["gpt-6.1-sol", { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 }],
  ["gpt-6.1-terra", { input: 1, cachedInput: 0.05, cacheWrite: 1.25, output: 5 }],
  ["gpt-6-sol", { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 10 }],
  ["gpt-6-luna", { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5 }],
  ["gpt-5.6-sol", { input: 4, cachedInput: 0.4, cacheWrite: 5, output: 20 }],
  ["gpt-5.6-terra", { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 12 }],
  ["gpt-5.6-luna", { input: 0.2, cachedInput: 0.02, cacheWrite: 0.25, output: 1.2 }],
  ["gpt-5.5", { input: 5, cachedInput: 0.5, cacheWrite: 5, output: 30 }],
  ["gpt-5.5-pro", { input: 30, cachedInput: 30, cacheWrite: 30, output: 180 }],
  ["gpt-5.4", { input: 2.5, cachedInput: 0.25, cacheWrite: 2.5, output: 15 }],
  ["gpt-5.4-pro", { input: 30, cachedInput: 30, cacheWrite: 30, output: 180 }],
  ["gpt-5.4-mini", { input: 0.75, cachedInput: 0.075, cacheWrite: 0.75, output: 4.5 }],
  ["gpt-5.4-nano", { input: 0.2, cachedInput: 0.02, cacheWrite: 0.2, output: 1.25 }],
  ["gpt-5.3-codex", { input: 1.75, cachedInput: 0.175, cacheWrite: 1.75, output: 14 }],
  ["gpt-5.2", { input: 1.75, cachedInput: 0.175, cacheWrite: 1.75, output: 14 }],
  ["gpt-5.2-pro", { input: 21, cachedInput: 21, cacheWrite: 21, output: 168 }],
  ["gpt-5.1", { input: 1.25, cachedInput: 0.125, cacheWrite: 1.25, output: 10 }],
  ["gpt-5", { input: 1.25, cachedInput: 0.125, cacheWrite: 1.25, output: 10 }],
  ["gpt-5-pro", { input: 15, cachedInput: 15, cacheWrite: 15, output: 120 }],
  ["gpt-5-mini", { input: 0.25, cachedInput: 0.025, cacheWrite: 0.25, output: 2 }],
  ["gpt-5-nano", { input: 0.05, cachedInput: 0.005, cacheWrite: 0.05, output: 0.4 }],
];

function allDigits(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return text.length > 0;
}

/** True for dated snapshot suffixes such as `-20261101` or `-2025-08-07`, and false for model sizes like `-30b`. */
function isDateSuffix(rest: string): boolean {
  if (rest.length === 9 && rest[0] === "-") return allDigits(rest.slice(1));
  if (rest.length === 11 && rest[0] === "-" && rest[5] === "-" && rest[8] === "-") {
    return allDigits(rest.slice(1, 5)) && allDigits(rest.slice(6, 8)) && allDigits(rest.slice(9, 11));
  }
  return false;
}

/**
 * True when `model` is `key` itself, a dated snapshot of it (`-YYYYMMDD` or `-YYYY-MM-DD`), or
 * for Claude family keys (such as `claude-haiku-4`), a 1- or 2-digit minor-version suffix (`-5`)
 * with an optional dated snapshot (`-5-20251001`). Rejects unpriced sizes like `gpt-5-30b`.
 */
function matches(model: string, key: string): boolean {
  if (model === key) return true;
  if (!model.startsWith(key)) return false;
  const rest = model.slice(key.length);
  if (isDateSuffix(rest)) return true;
  if (key.startsWith("claude-") && rest[0] === "-") {
    const nextDash = rest.indexOf("-", 1);
    const minor = nextDash === -1 ? rest.slice(1) : rest.slice(1, nextDash);
    if (minor.length >= 1 && minor.length <= 2 && allDigits(minor)) {
      return nextDash === -1 || isDateSuffix(rest.slice(nextDash));
    }
  }
  return false;
}

export function priceFor(model: string): Price | undefined {
  let best: [string, Price] | undefined;
  for (const entry of PRICES) {
    if (matches(model, entry[0]) && (!best || entry[0].length > best[0].length)) best = entry;
  }
  return best?.[1];
}

/** Estimated USD for the usage so far, or undefined when the model's price is unknown. */
export function estimateCost(model: string, usage: TokenUsage): number | undefined {
  const price = priceFor(model);
  if (!price) return undefined;
  return (usage.input * price.input + usage.cachedInput * price.cachedInput + usage.cacheWrite * price.cacheWrite + usage.output * price.output) / 1_000_000;
}

export function formatCost(usd: number): string {
  return usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`;
}

/**
 * The cost line of a run: the total, then dollars per confirmed finding beside it, so a cheap run
 * that confirms nothing does not look like a win.
 */
export function formatRunCost(usd: number | undefined, confirmed: number): string {
  if (usd === undefined) return "cost unknown";
  const perFinding = confirmed > 0 ? `${formatCost(usd / confirmed)} per confirmed finding (${confirmed})` : "no confirmed findings";
  return `est. ${formatCost(usd)} · ${perFinding}`;
}
