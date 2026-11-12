import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createOutput } from "../../src/core/output.js";
import type { RunSummary } from "../../src/core/types.js";

function summaryText(suspected: number): string {
  let text = "";
  const stream = new Writable({
    write(chunk, _encoding, done) {
      text += String(chunk);
      done();
    },
  }) as unknown as NodeJS.WriteStream;
  const summary = {
    pages: 7,
    interactions: 121,
    durationMs: 293_000,
    counts: { critical: 0, high: 0, medium: 0, low: 0, informational: 0, confirmed: 0, suspected, accessibility: 0 },
    score: { value: 100, pages: 7, interactions: 121 },
  } as RunSummary;
  createOutput(stream).summary(summary, [], { report: "index.html", findings: "findings.json", tests: "tests" });
  return text;
}

describe("terminal summary", () => {
  it("calls a run with nothing confirmed and nothing suspected clean", () => {
    const text = summaryText(0);
    expect(text).toContain("No confirmed bugs in 7 pages and 121 interactions\n");
    expect(text).toContain("100 / 100");
    expect(text).not.toContain("not counted");
  });

  it("says a suspected finding is not counted in the score, and asks for a check by hand", () => {
    const text = summaryText(1);
    expect(text).toContain("No confirmed bugs in 7 pages and 121 interactions, and 1 suspected finding to check by hand");
    expect(text).toContain("100 / 100");
    expect(text).toContain("1 suspected finding not counted: the replay did not confirm it");
    expect(summaryText(2)).toContain("2 suspected findings not counted: the replay did not confirm them");
  });
});
