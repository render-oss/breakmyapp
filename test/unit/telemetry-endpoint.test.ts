import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPayload, send } from "../../src/core/telemetry.js";
import type { RunSummary } from "../../src/core/types.js";
// @ts-expect-error The endpoint is plain JavaScript with no type declarations.
import { createTelemetryServer } from "../../telemetry/server.mjs";
// @ts-expect-error The endpoint is plain JavaScript with no type declarations.
import { parsePayload } from "../../telemetry/payload.mjs";

const summary = {
  version: "0.1.3",
  durationMs: 47_210,
  pages: 10,
  interactions: 30,
  counts: { accessibility: 2 },
  timeToFirstFindingMs: 4_120,
} as RunSummary;

describe("telemetry endpoint", () => {
  const stored: unknown[] = [];
  let server: ReturnType<typeof createTelemetryServer>;
  let url: string;

  beforeAll(async () => {
    server = createTelemetryServer({ insert: async (payload: unknown) => void stored.push(payload) });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const post = (body: string) => fetch(`${url}/v1/runs`, { method: "POST", headers: { "content-type": "application/json" }, body });

  it("stores what the CLI sends", async () => {
    stored.length = 0;
    const payload = buildPayload(summary, [], { ran: true, mode: "standalone" });
    expect(await send(payload, `${url}/v1/runs`)).toBe(true);
    expect(stored).toEqual([payload]);
  });

  it("accepts the example payload in docs/telemetry.md", () => {
    const doc = readFileSync(new URL("../../docs/telemetry.md", import.meta.url), "utf8");
    const example = JSON.parse(doc.match(/```json\n([\s\S]*?)```/)![1]!);
    expect(parsePayload(example)).toEqual(example);
  });

  it("refuses a field the documentation does not list, and stores nothing", async () => {
    stored.length = 0;
    const payload = { ...buildPayload(summary, [], { ran: false }), target: "http://secret.test/" };
    expect((await post(JSON.stringify(payload))).status).toBe(400);
    const finding = { ...buildPayload(summary, [], { ran: false }), findings: [{ category: "form", severity: "high", status: "confirmed", title: "secret" }] };
    expect((await post(JSON.stringify(finding))).status).toBe(400);
    expect(stored).toEqual([]);
  });

  it("refuses a body that is not the payload", async () => {
    expect((await post("not json")).status).toBe(400);
    expect((await post(JSON.stringify({ ...buildPayload(summary, [], { ran: false }), pages: -1 }))).status).toBe(400);
    expect((await post(JSON.stringify({ ...buildPayload(summary, [], { ran: false }), schemaVersion: 2 }))).status).toBe(400);
  });

  it("refuses a body larger than 64 KB", async () => {
    expect((await post("x".repeat(70 * 1024))).status).toBe(413);
  });

  it("answers the health check and nothing else", async () => {
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
    expect((await fetch(`${url}/v1/runs`)).status).toBe(405);
    expect((await fetch(`${url}/`)).status).toBe(404);
  });

  it("answers 503 when the store fails, so the CLI's send reports false", async () => {
    const failing = createTelemetryServer({ insert: async () => Promise.reject(new Error("down")) });
    await new Promise<void>((resolve) => failing.listen(0, "127.0.0.1", resolve));
    const address = `http://127.0.0.1:${(failing.address() as AddressInfo).port}/v1/runs`;
    const original = console.error;
    console.error = () => undefined;
    try {
      expect(await send(buildPayload(summary, [], { ran: false }), address)).toBe(false);
    } finally {
      console.error = original;
      await new Promise((resolve) => failing.close(resolve));
    }
  });
});
