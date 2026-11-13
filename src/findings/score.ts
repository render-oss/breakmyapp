import type { Finding, RunSummary, Severity } from "../core/types.js";

export const COVERAGE_FLOOR = { pages: 5, interactions: 20 };

const DEDUCTION: Record<Severity, number> = {
  critical: 25,
  high: 12,
  medium: 5,
  low: 1,
  informational: 0,
};

export function computeScore(findings: Finding[], pages: number, interactions: number): RunSummary["score"] {
  if (pages < COVERAGE_FLOOR.pages || interactions < COVERAGE_FLOOR.interactions) {
    return { value: null, reason: "Not enough coverage for a score", pages, interactions };
  }
  let score = 100;
  for (const finding of findings) {
    if (finding.status !== "confirmed" || finding.ignored !== undefined) continue;
    score -= DEDUCTION[finding.severity];
  }
  return { value: Math.max(0, Math.min(100, score)), pages, interactions };
}

export function countFindings(findings: Finding[], accessibility = 0): RunSummary["counts"] {
  const counts: RunSummary["counts"] = { critical: 0, high: 0, medium: 0, low: 0, informational: 0, confirmed: 0, suspected: 0, accessibility };
  for (const finding of findings) {
    if (finding.ignored !== undefined) {
      counts.ignored = (counts.ignored ?? 0) + 1;
    } else if (finding.status === "confirmed") {
      counts.confirmed += 1;
      counts[finding.severity] += 1;
    } else {
      counts.suspected += 1;
    }
  }
  return counts;
}
