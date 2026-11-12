export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultMessage {
  id: string;
  content: string;
  isError: boolean;
  image?: { base64: string; mediaType: "image/png" };
}

export interface ProviderTurn {
  toolCalls: ToolCall[];
  text: string;
  stop: "tool_use" | "end" | "max_tokens" | "refusal";
  usage: TokenUsage;
}

export interface TokenUsage {
  /** Uncached input tokens, billed at the full rate. */
  input: number;
  /** Input tokens served from the prompt cache. */
  cachedInput: number;
  /** Input tokens written to the prompt cache. */
  cacheWrite: number;
  output: number;
}

export function addUsage(total: TokenUsage, turn: TokenUsage): TokenUsage {
  return {
    input: total.input + turn.input,
    cachedInput: total.cachedInput + turn.cachedInput,
    cacheWrite: total.cacheWrite + turn.cacheWrite,
    output: total.output + turn.output,
  };
}

export const ZERO_USAGE: TokenUsage = { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 };

export function totalTokens(usage: TokenUsage): number {
  return usage.input + usage.cachedInput + usage.cacheWrite + usage.output;
}

/** Tokens the model processed in full: everything except prompt-cache reads. */
export function uncachedTokens(usage: TokenUsage): number {
  return usage.input + usage.cacheWrite + usage.output;
}

function k(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

export function formatUsage(usage: TokenUsage): string {
  const cached = usage.cachedInput ? `, ${k(usage.cachedInput)} cached` : "";
  return `${k(totalTokens(usage))} tokens (${k(usage.input + usage.cachedInput + usage.cacheWrite)} in${cached}, ${k(usage.output)} out)`;
}

export interface CompleteOptions {
  effort?: "low";
}

/** The answer to one stateless request. */
export interface Completion {
  text: string;
  usage: TokenUsage;
}

/** A model that drives the toolbox. The provider keeps its own transcript. */
export interface Provider {
  readonly name: string;
  readonly model: string;
  start(system: string, userMessage: string): Promise<ProviderTurn>;
  continue(results: ToolResultMessage[]): Promise<ProviderTurn>;
  /** Send a plain message after the model stopped calling tools, for example to ask it to go on. */
  prompt(message: string): Promise<ProviderTurn>;
  /**
   * One request outside the transcript, answered as JSON that matches the schema. Every property of
   * the schema is required. Low effort asks the model to answer without thinking first, which
   * costs far fewer output tokens.
   */
  complete(system: string, message: string, schema: Record<string, unknown>, options?: CompleteOptions): Promise<Completion>;
}

/**
 * Above this many tokens of context, old tool results are elided before the next request.
 * The three numbers below come from replaying a 100-step render.com run under each candidate
 * policy at Opus, Sonnet, Haiku, and gpt-6.1-sol prices: 60k, 20 turns, and 4 kept turns cost
 * the least at every price, 17% less than 120k, 10, and 6 for the cache reads and writes.
 */
export const COMPACT_ABOVE_TOKENS = 60_000;
/**
 * Compacting rewrites the cached transcript after the last compaction boundary, so the next
 * request pays the write rate for those turns again. Compactions are at least this many
 * tool-result turns apart; between them the cache serves every step.
 */
export const MIN_TURNS_BETWEEN_COMPACTIONS = 20;
/** How many recent tool-result turns stay intact when the transcript is compacted. */
export const KEEP_RECENT_TURNS = 4;
/** Tool results longer than this in old turns are elided. Results with an image are always elided. */
export const ELIDE_ABOVE_CHARS = 1_500;
export const ELIDED_PREFIX = "Result elided to keep the transcript short";

/** The note that replaces an elided tool result. The model keeps its own messages, so it knows what it did. */
export function elidedNote(chars: number, toolName: string | undefined): string {
  return `${ELIDED_PREFIX} (${chars} characters from ${toolName ?? "a tool"}). Call the tool again if you need it.`;
}

/**
 * Decides when a provider compacts its transcript. Every provider uses the same rule, so runs
 * with different vendors spend tokens the same way: compact above the context threshold, and
 * never more often than every MIN_TURNS_BETWEEN_COMPACTIONS tool-result turns.
 */
export class CompactionPolicy {
  private contextTokens = 0;
  private turnsAtCompaction = 0;

  /** Record the context size of the last request, cached or not. */
  observe(contextTokens: number): void {
    this.contextTokens = contextTokens;
  }

  /** True when the transcript must be compacted before the next request. */
  shouldCompact(resultTurns: number): boolean {
    if (this.contextTokens <= COMPACT_ABOVE_TOKENS || resultTurns - this.turnsAtCompaction < MIN_TURNS_BETWEEN_COMPACTIONS) return false;
    this.turnsAtCompaction = resultTurns;
    this.contextTokens = 0;
    return true;
  }
}
