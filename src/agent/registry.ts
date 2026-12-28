import { AnthropicProvider } from "./anthropic.js";
import { hasAnthropicCredentials, hasOpenAICredentials } from "./credentials.js";
import { OpenAIProvider } from "./openai.js";
import { priceFor } from "./pricing.js";
import type { Provider } from "./provider.js";
import { NO_LIMIT } from "../core/scope.js";

export const PROVIDERS = ["anthropic", "openai"] as const;

/**
 * The default model for each role. The exploring model drives the browser on every step, so it is
 * the cheaper one. The reviewing model gets one call per proposed bug, so it is the stronger one.
 */
export const DEFAULT_MODELS: Record<(typeof PROVIDERS)[number], { explore: string; review: string }> = {
  anthropic: { explore: "claude-haiku-5-5", review: "claude-opus-5-6" },
  openai: { explore: "gpt-6-luna", review: "gpt-6.2-sol" },
};

/**
 * The default step limit of each provider, with the default models. Two of the four builder
 * comparison runs hit 60 steps mid-exploration at $0.05 to $0.06, so both providers get 100 steps
 * by default to match the crawler's 100-action budget (typically $0.10 to $0.20 with Haiku and
 * prompt caching).
 */
export const DEFAULT_MAX_STEPS: Record<(typeof PROVIDERS)[number], number> = {
  anthropic: 100,
  openai: 100,
};

/** The step limit of AI exploration for a provider. */
export function defaultMaxSteps(name: string): number {
  return DEFAULT_MAX_STEPS[name as (typeof PROVIDERS)[number]] ?? 100;
}

/**
 * The other limits of AI exploration, the same for both providers. A user sets only the dollar cap,
 * --ai-max-cost. The token cap is also what stops a model the price table has no price for.
 */
export const DEFAULT_MAX_TOKENS = 400_000;
export const DEFAULT_MAX_AGENT_ACTIONS = 100;

/**
 * Step, action, and uncached-token caps for an AI exploration pass. `--unlimited` lifts the step
 * and action caps, and lifts the token cap when every configured model has a known price so
 * `--ai-max-cost` bounds the run; an unpriced model keeps DEFAULT_MAX_TOKENS as its safety bound.
 */
export function agentLimits(
  providerName: string,
  models: { explore: string; review?: string },
  unlimited = false,
): { maxSteps: number; maxActions: number; maxTokens: number } {
  if (!unlimited) {
    return {
      maxSteps: defaultMaxSteps(providerName),
      maxActions: DEFAULT_MAX_AGENT_ACTIONS,
      maxTokens: DEFAULT_MAX_TOKENS,
    };
  }
  const priced = priceFor(models.explore) !== undefined && (models.review === undefined || priceFor(models.review) !== undefined);
  return {
    maxSteps: NO_LIMIT,
    maxActions: NO_LIMIT,
    maxTokens: priced ? NO_LIMIT : DEFAULT_MAX_TOKENS,
  };
}

/** The value of --ai-review-model that turns the review off. */
export const NO_REVIEW = "none";

function create(name: string, model: string): Provider {
  switch (name) {
    case "anthropic":
      return new AnthropicProvider(model);
    case "openai":
      return new OpenAIProvider(model);
    default:
      throw new Error(`Unknown AI provider "${name}". Available: ${PROVIDERS.join(", ")}.`);
  }
}

function defaults(name: string): { explore: string; review: string } {
  const found = DEFAULT_MODELS[name as (typeof PROVIDERS)[number]];
  if (!found) throw new Error(`Unknown AI provider "${name}". Available: ${PROVIDERS.join(", ")}.`);
  return found;
}

/** The exploring model. */
export function createProvider(name: string, model?: string): Provider {
  return create(name, model ?? defaults(name).explore);
}

/** The reviewing model, or undefined when the review is off. */
export function createReviewer(name: string, model?: string): Provider | undefined {
  if (model === NO_REVIEW) return undefined;
  return create(name, model ?? defaults(name).review);
}

/** The provider whose credentials are in the environment. Anthropic wins when both are set. */
export function detectProvider(): string | undefined {
  if (hasAnthropicCredentials()) return "anthropic";
  if (hasOpenAICredentials()) return "openai";
  return undefined;
}
