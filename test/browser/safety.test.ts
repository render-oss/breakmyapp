import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";

describe("action policy", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startFixture("broken", 4412);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("never submits a state-changing form without --allow-writes", async () => {
    const result = await runAgainst(fixture.url, { allowWrites: false, maxPages: 3 });
    const submitted = result.findings.filter((finding) => finding.steps.some((step) => step.kind === "submit"));
    expect(submitted).toEqual([]);
    expect(result.findings.some((finding) => /\/signup/.test(finding.title) && /POST/.test(finding.title))).toBe(false);
  });

  it("leaves out requests matching --ignore", async () => {
    const result = await runAgainst(fixture.url, { maxPages: 2, ignore: ["/seg/*", "flags.js"] });
    expect(result.findings.filter((finding) => /flags\.js|Segment/.test(finding.title))).toEqual([]);
  });

  it("runs with no limits when asked, and records that in the summary", async () => {
    const result = await runAgainst(fixture.url, { maxPages: 1, maxActions: 1, maxDepth: 1, unlimited: true });
    expect(result.summary.stoppedEarly).toBeUndefined();
    expect(result.summary.unlimited).toBe(true);
    expect(result.summary.pages).toBeGreaterThan(1);
  });

  it("respects the page and action budgets", async () => {
    const result = await runAgainst(fixture.url, { maxPages: 2, maxActions: 3 });
    expect(result.summary.pages).toBeLessThanOrEqual(2);
    expect(result.summary.interactions).toBeLessThanOrEqual(3);
    expect(result.summary.stoppedEarly).toMatch(/limit/);
  });
});
