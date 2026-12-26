import { AnthropicProvider } from "./anthropic.js";
import { hasAnthropicCredentials, hasOpenAICredentials } from "./credentials.js";
import { OpenAIProvider } from "./openai.js";
import type { Provider } from "./provider.js";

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
 * The default step limit of each provider, with the default models. Haiku's steps are cheap enough
 * that 60 of them cost less per confirmed bug on bugbench than 40 did before, and it finds more
 * bugs with them. gpt-6-luna found no more bugs on bugbench at 60 or 120 steps than at 40, but on
 * the builder apps 30 steps ended after signup, a project, and a few tasks, before the agent
 * reached settings or archive. 60 steps cost about two cents there, so it gets 60 as well.
 */
export const DEFAULT_MAX_STEPS: Record<(typeof PROVIDERS)[number], number> = {
  anthropic: 60,
  openai: 60,
};

/** The step limit of AI exploration for a provider. */
export function defaultMaxSteps(name: string): number {
  return DEFAULT_MAX_STEPS[name as (typeof PROVIDERS)[number]] ?? 40;
}

/**
 * The other limits of AI exploration, the same for both providers. A user sets only the dollar cap,
 * --ai-max-cost. The token cap is also what stops a model the price table has no price for.
 */
export const DEFAULT_MAX_TOKENS = 400_000;
export const DEFAULT_MAX_AGENT_ACTIONS = 60;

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
