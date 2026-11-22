import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { badgeMarkdown, buildBadge } from "../../src/report/badge.js";
import { renderCardHtml } from "../../src/report/cards.js";
import type { Finding, RunSummary } from "../../src/core/types.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function summary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    schemaVersion: 1,
    version: "0.1.0",
    runId: "run-1",
    target: "http://app.test/",
    startedAt: "2026-11-06T00:00:00.000Z",
    finishedAt: "2026-11-06T00:01:00.000Z",
    durationMs: 60_000,
    pages: 18,
    interactions: 74,
    viewports: ["desktop"],
    limits: { maxPages: 25, maxActions: 100, maxDepth: 4, timeoutMs: 300_000 },
    counts: { critical: 0, high: 2, medium: 1, low: 0, informational: 0, confirmed: 3, suspected: 0, accessibility: 6 },
    score: { value: 71, pages: 18, interactions: 74 },
    timeToFirstFindingMs: 14_000,
    ...overrides,
  };
}

const finding: Finding = {
  id: "BMA-0001",
  title: "Signup fails when the password contains an apostrophe",
  category: "http-failure",
  severity: "high",
  confidence: "high",
  status: "confirmed",
  url: "http://app.test/signup",
  route: "/signup",
  browser: "chromium",
  viewport: "desktop",
  description: "",
  expected: "",
  actual: "POST /api/signup → 500",
  steps: [
    { kind: "navigate", url: "http://app.test/signup", description: "/signup" },
    { kind: "fill", locator: { label: "Password" }, value: "O'Brien1!", description: 'fill Password "O\'Brien1!"' },
  ],
  evidence: { console: [], network: [], summary: "POST /api/signup → 500" },
  timestamp: "2026-11-06T00:00:30.000Z",
  reproduction: { attempted: true, succeeded: true, note: "ok" },
  signature: "x",
};

describe("badge", () => {
  it("formats the score with its coverage", () => {
    const badge = buildBadge(summary());
    expect(badge.message).toBe("71 / 100 · 18 pages");
    expect(badge.color).toBe("yellow");
    expect(badge.schemaVersion).toBe(1);
  });

  it("celebrates a clean run and withholds a score below the coverage floor", () => {
    const clean = buildBadge(summary({ counts: { critical: 0, high: 0, medium: 0, low: 0, informational: 0, confirmed: 0, suspected: 0, accessibility: 0 }, score: { value: 100, pages: 18, interactions: 74 } }));
    expect(clean.message).toBe("0 bugs · 18 pages");
    expect(clean.color).toBe("brightgreen");
    // Nothing confirmed, but one finding the replay could not confirm: not a clean run.
    const unconfirmed = buildBadge(summary({ counts: { critical: 0, high: 0, medium: 0, low: 0, informational: 0, confirmed: 0, suspected: 1, accessibility: 0 }, score: { value: 100, pages: 18, interactions: 74 } }));
    expect(unconfirmed.message).toBe("0 bugs · 1 suspected · 18 pages");
    expect(unconfirmed.color).toBe("yellowgreen");
    expect(unconfirmed.score).toBe(100);
    // Nothing confirmed, but actions the run left untested because it blocked their writes: not a clean run either.
    const untested = buildBadge(summary({ counts: { critical: 0, high: 0, medium: 0, low: 0, informational: 0, confirmed: 0, suspected: 0, accessibility: 0 }, score: { value: 100, pages: 18, interactions: 74 }, blockedActions: 2 }));
    expect(untested.message).toBe("0 bugs · 2 not tested · 18 pages");
    expect(untested.color).toBe("yellowgreen");
    const low = buildBadge(summary({ score: { value: null, reason: "Not enough coverage for a score", pages: 2, interactions: 3 } }));
    expect(low.message).toBe("not enough coverage · 2 pages");
  });

  it("prints shields.io endpoint markdown pointing at the repository file", () => {
    const markdown = badgeMarkdown("acme/tasks");
    expect(markdown).toContain("img.shields.io/endpoint?url=");
    expect(markdown).toContain(encodeURIComponent("https://raw.githubusercontent.com/acme/tasks/main/.breakmyapp/badge.json"));
    expect(badgeMarkdown(undefined)).toContain("OWNER%2FREPO");
  });
});

describe("card template", () => {
  it("shows the route, not the target URL, unless asked", () => {
    const html = renderCardHtml(finding, summary(), undefined, { showUrl: false, version: "0.1.0" });
    expect(html).toContain("Score 71 / 100 · 18 pages, 74 interactions");
    expect(html).toContain("Found by BreakMyApp");
    expect(html).toContain("/signup");
    expect(html).not.toContain("http://app.test/signup");
    expect(renderCardHtml(finding, summary(), undefined, { showUrl: true, version: "0.1.0" })).toContain("http://app.test/signup");
  });

  it("never shows a score without coverage", () => {
    const html = renderCardHtml(finding, summary({ score: { value: null, pages: 2, interactions: 3 } }), undefined, { showUrl: false, version: "0.1.0" });
    expect(html).toContain("No score yet · 2 pages, 3 interactions");
  });
});

describe("action fail-on script", () => {
  it("fails only at or above the threshold", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bma-action-"));
    const file = path.join(dir, "findings.json");
    writeFileSync(file, JSON.stringify({ summary: summary(), findings: [finding, { ...finding, id: "BMA-0002", severity: "medium" }] }));
    const script = path.join(root, "action", "failon.mjs");
    const run = (threshold: string) => {
      try {
        execFileSync(process.execPath, [script, file, threshold], { encoding: "utf8", stdio: "pipe" });
        return 0;
      } catch (error) {
        return (error as { status: number }).status;
      }
    };
    expect(run("none")).toBe(0);
    expect(run("critical")).toBe(0);
    expect(run("high")).toBe(1);
    expect(run("low")).toBe(1);
    expect(run("bogus")).toBe(2);
  });

  it("prints workflow outputs from a findings file", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bma-action-"));
    const file = path.join(dir, "findings.json");
    writeFileSync(file, JSON.stringify({ summary: summary(), findings: [] }));
    const out = execFileSync(process.execPath, [path.join(root, "action", "summary.mjs"), file], { encoding: "utf8" });
    expect(out).toContain("score=71");
    expect(out).toContain("confirmed=3");
  });
});
