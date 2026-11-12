import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadRunDir } from "../../src/core/runs.js";
import { findingsFileSchema, type FindingsFile } from "../../src/findings/schema.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import type { RunResult } from "../../src/core/run.js";

const PORT = 4470;

function findingsOf(result: RunResult): FindingsFile {
  return findingsFileSchema.parse(JSON.parse(readFileSync(path.join(result.dir, "findings.json"), "utf8")));
}

// Phase 6 end to end: a run compared with an earlier run of the same app on another address
// reports nothing new and nothing fixed, and a run of the fixed app reports every bug fixed.
describe("baselines on the broken fixture", () => {
  const fixtures: Fixture[] = [];
  let baseline: RunResult;
  let same: FindingsFile;
  let fixed: FindingsFile;
  let fixedRun: RunResult & { log: string };

  beforeAll(async () => {
    const broken = await startFixture("broken", PORT);
    fixtures.push(broken);
    baseline = await runAgainst(broken.url);
    const run = loadRunDir(baseline.dir);

    // The same app on another port: another origin, as a preview deployment of an unchanged branch has.
    const again = await startFixture("broken", PORT + 1);
    fixtures.push(again);
    same = findingsOf(await runAgainst(again.url, { baseline: run }));

    const repaired = await startFixture("broken", PORT + 2, { FIXED: "1" });
    fixtures.push(repaired);
    fixedRun = await runAgainst(repaired.url, { baseline: run });
    fixed = findingsOf(fixedRun);
  }, 600_000);

  afterAll(async () => {
    await Promise.all(fixtures.map((fixture) => fixture.stop()));
  });

  it("finds nothing new and nothing fixed in an unchanged app on another address", () => {
    const confirmed = baseline.findings.filter((finding) => finding.status === "confirmed");
    expect(confirmed.length).toBeGreaterThan(5);
    const fresh = same.findings.filter((finding) => finding.change === "new" && finding.status === "confirmed");
    expect(fresh.map((finding) => finding.title)).toEqual([]);
    expect(same.baseline?.fixed.map((entry) => entry.title)).toEqual([]);
    expect(same.summary.changes).toMatchObject({ new: 0, fixed: 0, open: confirmed.length });
    for (const finding of same.findings.filter((item) => item.change === "open")) expect(finding.baselineId).toMatch(/^BMA-\d{4}$/);
  });

  it("reports every confirmed bug of the baseline fixed once the app is fixed, and nothing new", () => {
    const confirmed = baseline.findings.filter((finding) => finding.status === "confirmed");
    expect(fixed.findings.filter((finding) => finding.status === "confirmed").map((finding) => finding.title)).toEqual([]);
    expect(fixed.baseline?.open.map((entry) => `${entry.title}: ${entry.note}`)).toEqual([]);
    expect(fixed.baseline?.unchecked.map((entry) => `${entry.title}: ${entry.note}`)).toEqual([]);
    expect(fixed.baseline?.fixed.map((entry) => entry.id).sort()).toEqual(confirmed.map((finding) => finding.id).sort());
    expect(fixed.summary.changes).toMatchObject({ new: 0, open: 0, fixed: confirmed.length, unchecked: 0 });
  });

  it("shows the comparison in the report and the terminal summary", () => {
    const html = readFileSync(path.join(fixedRun.dir, "index.html"), "utf8");
    expect(html).toContain("Compared with the baseline");
    expect(html).toContain(`Baseline run <code>${baseline.summary.runId}</code>`);
    expect(fixedRun.log).toMatch(new RegExp(`Baseline\\s+against run ${baseline.summary.runId}: 0 new {2}· {2}0 still open {2}· {2}\\d+ fixed`));
  });
});
