import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import type { RunResult } from "../../src/core/run.js";

describe("healthy fixture", () => {
  let fixture: Fixture;
  let result: RunResult & { log: string };

  beforeAll(async () => {
    fixture = await startFixture("healthy", 4411);
    result = await runAgainst(fixture.url);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("produces zero findings", () => {
    expect(result.findings.map((finding) => finding.title)).toEqual([]);
  });

  it("explores every page and prints the clean headline", () => {
    expect(result.summary.pages).toBeGreaterThanOrEqual(7);
    expect(result.summary.interactions).toBeGreaterThanOrEqual(20);
    expect(result.log).toContain(`No confirmed bugs in ${result.summary.pages} pages and ${result.summary.interactions} interactions`);
    expect(result.summary.score.value).toBe(100);
    expect(result.summary.accessibilityChecked).toBe(false);
    expect(result.summary.counts.accessibility).toBe(0);
  });
});
