import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { agentLimits, createProvider, createReviewer, DEFAULT_MAX_AGENT_ACTIONS, DEFAULT_MAX_TOKENS, DEFAULT_MODELS, defaultMaxSteps, NO_REVIEW } from "../../src/agent/registry.js";
import { NO_LIMIT } from "../../src/core/scope.js";

describe("model roles", () => {
  // The clients need a key to be made. These tests send no requests, so a dummy key is enough.
  beforeAll(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    vi.stubEnv("OPENAI_API_KEY", "test-key");
  });
  afterAll(() => vi.unstubAllEnvs());

  it("gives each provider a cheaper exploring model and a reviewing model", () => {
    for (const name of ["anthropic", "openai"] as const) {
      expect(createProvider(name).model).toBe(DEFAULT_MODELS[name].explore);
      expect(createReviewer(name)?.model).toBe(DEFAULT_MODELS[name].review);
    }
  });

  it("takes an explicit model for each role, and none turns the review off", () => {
    expect(createProvider("anthropic", "claude-opus-5-6").model).toBe("claude-opus-5-6");
    expect(createReviewer("openai", "gpt-6.2-sol")?.model).toBe("gpt-6.2-sol");
    expect(createReviewer("anthropic", NO_REVIEW)).toBeUndefined();
    expect(() => createProvider("gemini")).toThrow(/Unknown AI provider "gemini"/);
  });

  it("gives both providers 100 steps and 100 actions by default", () => {
    expect(defaultMaxSteps("anthropic")).toBe(100);
    expect(defaultMaxSteps("openai")).toBe(100);
    expect(DEFAULT_MAX_AGENT_ACTIONS).toBe(100);
    expect(agentLimits("anthropic", { explore: "claude-haiku-5-5", review: "claude-opus-5-6" })).toEqual({
      maxSteps: 100,
      maxActions: 100,
      maxTokens: DEFAULT_MAX_TOKENS,
    });
  });

  it("lifts step, action, and token caps under --unlimited for priced models, and keeps the token cap for unpriced ones", () => {
    expect(agentLimits("anthropic", { explore: "claude-sonnet-5-6", review: "claude-opus-5-6" }, true)).toEqual({
      maxSteps: NO_LIMIT,
      maxActions: NO_LIMIT,
      maxTokens: NO_LIMIT,
    });
    expect(agentLimits("openai", { explore: "gpt-6-luna" }, true)).toEqual({
      maxSteps: NO_LIMIT,
      maxActions: NO_LIMIT,
      maxTokens: NO_LIMIT,
    });
    expect(agentLimits("anthropic", { explore: "custom-unpriced-model", review: "claude-opus-5-6" }, true)).toEqual({
      maxSteps: NO_LIMIT,
      maxActions: NO_LIMIT,
      maxTokens: DEFAULT_MAX_TOKENS,
    });
    expect(agentLimits("openai", { explore: "gpt-6-luna", review: "custom-unpriced-reviewer" }, true)).toEqual({
      maxSteps: NO_LIMIT,
      maxActions: NO_LIMIT,
      maxTokens: DEFAULT_MAX_TOKENS,
    });
    expect(agentLimits("openai", { explore: "gpt-6-luna", review: "gpt-5-30b" }, true)).toEqual({
      maxSteps: NO_LIMIT,
      maxActions: NO_LIMIT,
      maxTokens: DEFAULT_MAX_TOKENS,
    });
  });
});
