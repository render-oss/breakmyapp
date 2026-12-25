import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { commentBody } from "../../action/body.mjs";
import { createOutput } from "../../src/core/output.js";
import type { FindingsFile } from "../../src/findings/schema.js";
import { buildBadge } from "../../src/report/badge.js";
import { renderCardHtml } from "../../src/report/cards.js";
import { renderHtml } from "../../src/report/html.js";
import type { Finding, RunSummary } from "../../src/core/types.js";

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

  it("uses singular nouns for 1 page and 1 interaction across terminal, HTML, badge, card, and PR comment outputs", () => {
    let text = "";
    const stream = new Writable({
      write(chunk, _encoding, done) {
        text += String(chunk);
        done();
      },
    }) as unknown as NodeJS.WriteStream;
    const single: RunSummary = {
      schemaVersion: 1,
      version: "0.6.0",
      runId: "run-1",
      target: "http://app.test/",
      startedAt: "2026-12-25T00:00:00.000Z",
      finishedAt: "2026-12-25T00:00:05.000Z",
      durationMs: 5_000,
      pages: 1,
      interactions: 1,
      viewports: ["desktop"],
      limits: { maxPages: 1, maxActions: 1, maxDepth: 4, timeoutMs: 60_000 },
      counts: { critical: 0, high: 0, medium: 0, low: 0, informational: 0, confirmed: 0, suspected: 0, accessibility: 0 },
      score: { value: null, reason: "Not enough coverage for a score", pages: 1, interactions: 1 },
      timeToFirstFindingMs: null,
    };
    createOutput(stream).summary(single, [], { report: "index.html", findings: "findings.json", tests: "tests" });
    expect(text).toContain("No confirmed bugs in 1 page and 1 interaction\n");
    expect(text).toContain("Results   1 page  ·  1 interaction  ·  5s");
    expect(text).toContain("Score     Not enough coverage for a score (1 page, 1 interaction)");

    const file: FindingsFile = { schemaVersion: 1, summary: single, findings: [], pages: [], accessibility: [] };
    const html = renderHtml(file, { footer: false });
    expect(html).toContain("No confirmed bugs in 1 page and 1 interaction");
    expect(html).toContain("<span>page explored</span>");
    expect(html).toContain("<span>interaction</span>");
    expect(html).toContain("Limits: 1 page, 1 action, depth 4, 60s.");
    expect(html).toContain("No findings. 1 page and 1 interaction were tested.");

    expect(buildBadge(single).message).toBe("not enough coverage · 1 page");
    expect(buildBadge({ ...single, score: { value: 100, pages: 1, interactions: 1 } }).message).toBe("0 bugs · 1 page");

    const oneFinding: Finding = {
      id: "BMA-0001",
      title: "Broken link",
      category: "navigation",
      severity: "medium",
      confidence: "high",
      status: "confirmed",
      url: "http://app.test/",
      route: "/",
      browser: "chromium",
      viewport: "desktop",
      description: "",
      expected: "",
      actual: "GET /missing → 404",
      steps: [{ kind: "navigate", url: "http://app.test/", description: "/" }],
      evidence: { console: [], network: [], summary: "GET /missing → 404" },
      timestamp: "2026-12-25T00:00:01.000Z",
      reproduction: { attempted: true, succeeded: true, note: "ok" },
      signature: "x",
    };
    expect(renderCardHtml(oneFinding, single, undefined, { showUrl: false, version: "0.6.0" })).toContain("No score yet · 1 page, 1 interaction");
    expect(commentBody(file, {})).toContain("No confirmed bugs in 1 page and 1 interaction");
    expect(commentBody(file, {})).toContain("Not enough coverage for a score (1 page, 1 interaction)");
  });
});
