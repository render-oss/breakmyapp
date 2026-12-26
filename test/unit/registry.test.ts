import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createProvider, createReviewer, DEFAULT_MODELS, defaultMaxSteps, NO_REVIEW } from "../../src/agent/registry.js";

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

  it("gives both providers 60 steps by default, enough to get past signup and a first project", () => {
    expect(defaultMaxSteps("anthropic")).toBe(60);
    expect(defaultMaxSteps("openai")).toBe(60);
  });
});
