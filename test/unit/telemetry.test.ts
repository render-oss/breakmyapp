import { describe, expect, it } from "vitest";
import { buildPayload, isDisabledByEnv, send } from "../../src/core/telemetry.js";
import type { Finding, RunSummary } from "../../src/core/types.js";

const summary: RunSummary = {
  schemaVersion: 1,
  version: "0.1.0",
  runId: "run-1",
  target: "http://secret.internal.test/admin?token=abc",
  startedAt: "2026-11-06T00:00:00.000Z",
  finishedAt: "2026-11-06T00:01:00.000Z",
  durationMs: 60_000,
  pages: 10,
  interactions: 30,
  viewports: ["desktop"],
  limits: { maxPages: 25, maxActions: 100, maxDepth: 4, timeoutMs: 300_000 },
  counts: { critical: 0, high: 1, medium: 0, low: 0, informational: 0, confirmed: 1, suspected: 0, accessibility: 2 },
  score: { value: 88, pages: 10, interactions: 30 },
  timeToFirstFindingMs: 4_000,
};

const finding = {
  id: "BMA-0001",
  title: "Loading /admin throws TypeError: secret things",
  category: "javascript-error",
  severity: "high",
  status: "confirmed",
  url: "http://secret.internal.test/admin",
} as Finding;

describe("telemetry payload", () => {
  it("contains only the documented fields and never the target or finding content", () => {
    const payload = buildPayload(summary, [finding], { ran: true, mode: "standalone" });
    expect(Object.keys(payload).sort()).toEqual(
      ["accessibility", "ai", "durationMs", "findings", "interactions", "nodeVersion", "os", "pages", "schemaVersion", "timeToFirstFindingMs", "version"].sort(),
    );
    expect(payload.findings).toEqual([{ category: "javascript-error", severity: "high", status: "confirmed" }]);
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("admin");
    expect(serialized).not.toContain("BMA-0001");
  });

  it("is disabled by BREAKMYAPP_TELEMETRY=0 and by CI", () => {
    expect(isDisabledByEnv({ BREAKMYAPP_TELEMETRY: "0" } as NodeJS.ProcessEnv)).toBe(true);
    expect(isDisabledByEnv({ BREAKMYAPP_TELEMETRY: "false" } as NodeJS.ProcessEnv)).toBe(true);
    expect(isDisabledByEnv({ CI: "true" } as NodeJS.ProcessEnv)).toBe(true);
    expect(isDisabledByEnv({ BREAKMYAPP_TELEMETRY: "1", CI: "true" } as NodeJS.ProcessEnv)).toBe(false);
    expect(isDisabledByEnv({} as NodeJS.ProcessEnv)).toBe(false);
  });

  it("never throws when the endpoint is unreachable", async () => {
    const ok = await send(buildPayload(summary, [], { ran: false }), "http://127.0.0.1:1/unreachable");
    expect(ok).toBe(false);
  });
});
