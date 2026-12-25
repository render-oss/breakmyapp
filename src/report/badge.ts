import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { untestedCount } from "../core/coverage.js";
import { plural } from "../core/output.js";
import type { RunSummary } from "../core/types.js";

export interface BadgeData {
  schemaVersion: 1;
  label: string;
  message: string;
  color: string;
  score: number | null;
  pages: number;
  interactions: number;
  bugs: number;
  runId: string;
}

export function buildBadge(summary: RunSummary): BadgeData {
  const bugs = summary.counts.confirmed;
  const pages = summary.score.pages;
  // Actions and page loads that tested nothing because a write was blocked, and calls whose answer the
  // browser kept from the page: a run with some is not a clean run.
  const untested = untestedCount(summary);
  const notTested = untested ? ` · ${untested} not tested` : "";
  const pageCount = plural(pages, "page");
  let message: string;
  let color: string;
  if (summary.score.value === null) {
    message = `not enough coverage${notTested} · ${pageCount}`;
    color = "lightgrey";
  } else if (bugs === 0 && (summary.counts.suspected > 0 || untested > 0)) {
    // Nothing was confirmed, but the run is not clean: it saw something the replay could not confirm, or left something untested.
    message = `0 bugs${summary.counts.suspected ? ` · ${summary.counts.suspected} suspected` : ""}${notTested} · ${pageCount}`;
    color = "yellowgreen";
  } else if (bugs === 0) {
    message = `0 bugs · ${pageCount}`;
    color = "brightgreen";
  } else {
    message = `${summary.score.value} / 100${notTested} · ${pageCount}`;
    color = summary.score.value >= 90 ? "green" : summary.score.value >= 70 ? "yellow" : summary.score.value >= 40 ? "orange" : "red";
  }
  return { schemaVersion: 1, label: "BreakMyApp", message, color, score: summary.score.value, pages, interactions: summary.score.interactions, bugs, runId: summary.runId };
}

export function writeBadge(projectDir: string, badge: BadgeData): string {
  const dir = path.join(projectDir, ".breakmyapp");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "badge.json");
  writeFileSync(file, `${JSON.stringify(badge, null, 2)}\n`);
  return file;
}

export function badgeMarkdown(repo: string | undefined, branch = "main"): string {
  const slug = repo ?? "OWNER/REPO";
  const raw = `https://raw.githubusercontent.com/${slug}/${branch}/.breakmyapp/badge.json`;
  return `[![BreakMyApp](https://img.shields.io/endpoint?url=${encodeURIComponent(raw)})](https://breakmyapp.ai)`;
}
