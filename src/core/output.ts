import pc from "picocolors";
import type { BaselineComparison, BrowserName, Finding, PageRecord, RunSummary, Severity } from "./types.js";
import { routePath } from "./scope.js";
import { redactString } from "../findings/redact.js";
import { describeNotRun, describeNotTested, describeRateLimited, describeUnattributed, describeUnread, untestedCount } from "./coverage.js";

export interface Output {
  header(version: string, target: string, viewport: string, browser?: BrowserName): void;
  page(page: PageRecord): void;
  finding(finding: Finding): void;
  info(message: string): void;
  warn(message: string): void;
  done(): void;
  summary(summary: RunSummary, findings: Finding[], paths: { report: string; findings: string; tests: string }, baseline?: BaselineComparison): void;
  elapsed(): string;
}

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "CRIT",
  high: "HIGH",
  medium: "MED ",
  low: "LOW ",
  informational: "INFO",
};

function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

export function describePage(page: PageRecord): string {
  const parts: string[] = [];
  if (page.links.length) parts.push(plural(page.links.length, "link"));
  if (page.buttons.length) parts.push(plural(page.buttons.length, "button"));
  for (const form of page.forms) {
    const fields = form.fields.map((field) => field.label || field.name).filter(Boolean).slice(0, 4);
    parts.push(fields.length ? `form: ${fields.join(", ")}` : "form");
  }
  if (page.status && page.status >= 400) parts.unshift(`HTTP ${page.status}`);
  if (page.redirectedTo) parts.unshift(`→ ${routePath(page.redirectedTo)}`);
  return parts.join(", ");
}

export function createOutput(stream: NodeJS.WriteStream = process.stderr, startedAt = Date.now()): Output {
  const color = Boolean(stream.isTTY && !process.env.NO_COLOR);
  const paint = pc.createColors(color);
  const mark = color ? "✗" : "x";
  const write = (line = "") => stream.write(`${line}\n`);
  const stamp = () => paint.dim(formatElapsed(Date.now() - startedAt).padStart(6));

  const severityPaint = (severity: Severity, text: string) => {
    if (severity === "critical" || severity === "high") return paint.red(text);
    if (severity === "medium") return paint.yellow(text);
    return paint.dim(text);
  };

  return {
    elapsed: () => formatElapsed(Date.now() - startedAt),
    header(version, target, viewport, browser = "chromium") {
      write(`${paint.bold(`BreakMyApp ${version}`)}${paint.dim(" · by Render")}`);
      write(`Target  ${target}   Browser  ${{ chromium: "Chromium", firefox: "Firefox", webkit: "WebKit" }[browser]}   Viewport  ${viewport}`);
      write();
    },
    page(page) {
      const route = redactString(routePath(page.url)).padEnd(22);
      write(`${stamp()}  ${route} ${paint.dim(redactString(describePage(page)))}`);
    },
    finding(finding) {
      const label = SEVERITY_LABEL[finding.severity];
      const status = `${finding.viewport === "mobile" ? paint.dim(" @ mobile") : ""}${finding.status === "suspected" ? paint.dim(" (suspected)") : ""}`;
      write(`${stamp()}  ${severityPaint(finding.severity, `${mark} ${label}`)}  ${paint.bold(finding.title)}${status}`);
      write(`               ${paint.dim(finding.evidence.summary)}`);
      // What the replay saw, or why it did not confirm the finding: the line that says whether to trust it.
      if (finding.status === "suspected" && finding.proof?.suspected) write(`               ${paint.dim(`why suspected: ${finding.proof.suspected}`)}`);
      else if (finding.proof?.observed.length) write(`               ${paint.dim(`seen: ${finding.proof.observed.join("; ")}`)}`);
      write(`               ${paint.dim(`repro: ${describeSteps(finding)}`)}`);
    },
    info(message) {
      write(`${stamp()}  ${paint.dim(message)}`);
    },
    warn(message) {
      write(`${stamp()}  ${paint.yellow(message)}`);
    },
    done() {
      write(`${stamp()}  done`);
      write();
    },
    summary(summary, findings, paths, baseline) {
      const confirmed = findings.filter((f) => f.status === "confirmed" && f.ignored === undefined);
      const counts = summary.counts;
      const coverage = `${plural(summary.pages, "page")}  ·  ${plural(summary.interactions, "interaction")}  ·  ${formatDuration(summary.durationMs)}`;
      // A finding the replay could not confirm is not deducted, and a blocked write or unread cross-origin
      // call tested nothing: a run with any of those is not a clean run.
      const unconfirmed = counts.suspected ? plural(counts.suspected, "suspected finding") : "";
      if (confirmed.length === 0) {
        const headline = `No confirmed bugs in ${plural(summary.pages, "page")} and ${plural(summary.interactions, "interaction")}`;
        const full = unconfirmed ? `${headline}, and ${unconfirmed} to check by hand` : headline;
        write(paint.bold(unconfirmed || untestedCount(summary) > 0 ? paint.yellow(full) : paint.green(full)));
        write(`Results   ${coverage}`);
      } else {
        write(`${paint.bold("Results")}   ${coverage}`);
      }
      write(
        `  ${counts.critical ? `${counts.critical} critical  ·  ` : ""}${counts.high} high  ·  ${counts.medium} medium  ·  ${counts.low} low  ·  ${counts.suspected} suspected${counts.accessibility ? `  ·  ${counts.accessibility} accessibility` : ""}${counts.ignored ? `  ·  ${counts.ignored} ignored` : ""}`,
      );
      // A check that never ran found nothing because it tested nothing: say which, so a clean run is read for what it covered.
      if (summary.checks) {
        const notRun = summary.checks.filter((check) => check.ran.length === 0);
        write(`Checks    ${summary.checks.length - notRun.length} of the crawler's ${summary.checks.length} page checks ran`);
        if (notRun.length) write(paint.yellow(`Not run   ${notRun.map(describeNotRun).join(", ")}`));
      }
      // A call the browser gave the page no answer to, such as a CORS block, was not checked: say so rather than count it as passing.
      if (summary.unreadRequests?.length) write(paint.yellow(describeUnread(summary.unreadRequests)));
      if (summary.rateLimitedRequests?.length) write(paint.yellow(describeRateLimited(summary.rateLimitedRequests)));
      if (summary.notTested) write(paint.yellow(describeNotTested(summary.notTested)));
      if (summary.unattributedWrites?.length) write(paint.yellow(describeUnattributed(summary.unattributedWrites)));
      if (summary.changes) {
        const changes = summary.changes;
        write();
        write(`${paint.bold("Baseline")}  ${describeChanges(changes)}`);
        for (const entry of (baseline?.fixed ?? []).slice(0, 5)) write(`  ${paint.green("fixed")}  ${entry.id} in the baseline: ${entry.title}`);
        if ((baseline?.fixed.length ?? 0) > 5) write(paint.dim(`  and ${baseline!.fixed.length - 5} more fixed in the report`));
        for (const finding of findings.filter((item) => item.change === "new" && item.status === "confirmed" && item.ignored === undefined).slice(0, 5)) {
          write(`  ${severityPaint(finding.severity, "new  ")}  ${finding.id}: ${finding.title}`);
        }
      }
      write();
      if (summary.score.value === null) {
        write(`Score     Not enough coverage for a score (${plural(summary.score.pages, "page")}, ${plural(summary.score.interactions, "interaction")})`);
      } else {
        write(`Score     ${paint.bold(`${summary.score.value} / 100`)}   (coverage: ${plural(summary.score.pages, "page")}, ${plural(summary.score.interactions, "interaction")})`);
        if (unconfirmed) write(paint.yellow(`          ${unconfirmed} not counted: the replay did not confirm ${counts.suspected === 1 ? "it" : "them"}`));
      }
      write();
      write(`Report    ${paths.report}`);
      write(`Findings  ${paths.findings}`);
      if (confirmed.length) write(`Tests     ${paths.tests}`);
      if (summary.agent) write(`AI        ${summary.agent}`);
      if (summary.stoppedEarly) {
        write();
        write(paint.yellow(`Stopped early: ${summary.stoppedEarly}`));
      }
    },
  };
}

/** "run 2026-11-10_08-13-24: 1 new · 3 still open · 1 fixed · 0 flaky", with the findings it could not check. */
export function describeChanges(changes: NonNullable<RunSummary["changes"]>): string {
  const parts = [`${changes.new} new`, `${changes.open} still open`, `${changes.fixed} fixed`, `${changes.flaky} flaky`];
  return `against run ${changes.baseline}: ${parts.join("  ·  ")}${changes.unchecked ? `  ·  ${changes.unchecked} not checked` : ""}`;
}

export function describeSteps(finding: Finding): string {
  return finding.steps.map((step) => step.description).join(" → ");
}
