import type { Assertion, Candidate, ConsoleEvent, Finding, Impact, NetworkEvent, Proof, Rationale, Severity } from "../core/types.js";
import { normalizeMessage } from "../detectors/index.js";
import { checksOf, collapseSpace } from "./assertion.js";
import type { ReplayAttempt } from "./reproduce.js";

/**
 * The severity rubric: each impact has one severity. The agent names the impact and the severity
 * follows, so a reviewer who disagrees can point at a rule. The README lists the same rules.
 */
export const SEVERITY_OF: Record<Impact, Exclude<Severity, "informational">> = {
  data_loss: "critical",
  blocked_task: "high",
  wrong_information: "medium",
  cosmetic: "low",
};

export const IMPACT_OF: Partial<Record<Severity, Impact>> = {
  critical: "data_loss",
  high: "blocked_task",
  medium: "wrong_information",
  low: "cosmetic",
};

export const IMPACT_LABEL: Record<Impact, string> = {
  data_loss: "data loss",
  blocked_task: "blocked task",
  wrong_information: "wrong information",
  cosmetic: "cosmetic",
};

/** The rules, one line each, for the agent's tool, the reviewer, and the README. */
export const RUBRIC: Record<Impact, string> = {
  data_loss: "saved data is lost, changed, or shown to someone who should not see it",
  blocked_task: "a main task cannot be finished, or the app does something the user did not ask for: a page or request fails, a save is refused, a declined action goes ahead",
  wrong_information: "the page shows a wrong value, total, date, or message, or a secondary feature misbehaves, such as a form that accepts invalid input",
  cosmetic: "a minor problem that changes nothing the user learns or can do, such as a console error with no visible effect",
};

export const BASIS_LABEL: Record<Rationale["basis"], string> = {
  page_text: "text on the page",
  convention: "a convention",
  other_page: "another page of the app",
};

/**
 * Why the expected behavior is right, for a finding whose candidate gave no reason of its own: the
 * rule its detector checks. An agent's finding always carries its own.
 */
export function defaultRationale(candidate: Pick<Candidate, "category" | "assertion" | "expected">): Rationale {
  const http = candidate.assertion ? checksOf(candidate.assertion).find((check) => check.kind === "http_status") : undefined;
  switch (candidate.category) {
    case "navigation":
      return { basis: "convention", text: "A page the site links to, or the application itself, should load." };
    case "http-failure":
      return Number(http?.value) >= 500 || (http && !/^\d+$/.test(http.value))
        ? { basis: "convention", text: "The page sends this request itself, and a server error or a dropped connection is never the answer it is meant to get." }
        : { basis: "convention", text: "The page sends this request itself, so the server should accept the address and the data it sends." };
    case "resource-failure":
      return { basis: "convention", text: "A script, style, or image the page loads should load, or the page should work without it." };
    case "javascript-error":
      return { basis: "convention", text: "A working page throws no uncaught exception and logs no console error: each one is code that failed." };
    case "responsive":
      return { basis: "convention", text: "A page should fit and work on a phone-sized screen, as it does on a desktop." };
    case "form":
      return { basis: "convention", text: "An email field should refuse an address that is not one, as the browser's own email validation does." };
    default:
      return { basis: "convention", text: candidate.expected };
  }
}

function sentence(text: string): string {
  const one = collapseSpace(text);
  return /[.!?]$/.test(one) ? one : `${one}.`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** The checks before the last step that read otherwise than after it: the change the last step made. */
function changedBefore(attempt: ReplayAttempt): string[] {
  const { observed = [], before = [] } = attempt;
  return before.filter((line, index) => line !== observed[index]);
}

/**
 * The proof of a finding from its replays: what was expected, what the deciding replay saw, and
 * for a suspected finding why no replay confirmed it. Undefined when no replay ran.
 */
export function buildProof(attempts: ReplayAttempt[], finding: Pick<Finding, "status" | "expected" | "actual">): Proof | undefined {
  if (attempts.length === 0) return undefined;
  const shown = attempts.filter((attempt) => attempt.shown).length;
  const confirmed = finding.status === "confirmed";
  const deciding = confirmed ? [...attempts].reverse().find((attempt) => attempt.shown) : attempts.at(-1);
  const observed = deciding?.observed ?? [];
  const before = deciding?.before;
  const expected = `Expected: ${sentence(finding.expected)}`;
  if (!confirmed) {
    const suspected = whySuspected(attempts);
    return { line: `${expected} ${suspected}`, observed, ...(before ? { before } : {}), replays: attempts.length, shown, suspected };
  }
  const changed = deciding ? changedBefore(deciding) : [];
  const seen = observed.length
    ? `After the steps, ${observed.join("; ")}${changed.length ? `, and right before the last step, ${changed.join("; ")}` : ""}.`
    : `Seen: ${sentence(finding.actual)}`;
  return { line: `${expected} ${seen}`, observed, ...(before ? { before } : {}), replays: attempts.length, shown };
}

/** Why the replays did not confirm a finding, in one sentence that tells a reader whether to rerun or dismiss it. */
export function whySuspected(attempts: ReplayAttempt[]): string {
  const total = attempts.length;
  const ran = attempts.filter((attempt) => attempt.error === undefined);
  if (ran.length === 0) {
    const error = attempts.at(-1)?.error ?? "";
    return `The steps could not run again in ${total === 1 ? "the replay" : `any of ${total} replays`}: ${sentence(error)} Record the steps again rather than dismiss it.`;
  }
  const held = ran.filter((attempt) => attempt.heldBefore);
  if (held.length > 0) {
    const what = held.at(-1)?.before?.join("; ");
    return `The check already held right before the last step in ${held.length} of ${plural(ran.length, "replay")}${what ? ` (${what})` : ""}, so the last step did not cause it. The page was like that before; dismiss it unless an earlier step is the bug.`;
  }
  const last = ran.at(-1)!;
  const hows = [...new Set(ran.map((attempt) => attempt.how))].join("; ");
  if (last.observed?.length) {
    return `The bug did not show in ${ran.length === 1 ? "the replay" : `any of ${ran.length} replays`} (${hows}): ${last.observed.join("; ")}. It may depend on timing or on state the steps do not create; rerun before you dismiss it.`;
  }
  return `No new console error or failed request showed in ${ran.length === 1 ? "the replay" : `any of ${ran.length} replays`} (${hows}). It may depend on timing or on state the steps do not create; rerun before you dismiss it.`;
}

/** The console and network lines a check names, first, and the rest. */
export interface KeyEvidence {
  console: { key: ConsoleEvent[]; rest: ConsoleEvent[] };
  network: { key: NetworkEvent[]; rest: NetworkEvent[] };
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function firstLine(text: string): string {
  return text.split("\n")[0]?.trim() ?? text;
}

function failed(event: NetworkEvent): boolean {
  return event.failure !== undefined || (event.status ?? 0) >= 400;
}

/**
 * The console and network lines a check names: an error whose text it gives, or a request with its
 * method and path. `any` is false when the check names no error or request.
 */
export function namedBy(assertion: Assertion | undefined): { any: boolean; console: (event: ConsoleEvent) => boolean; network: (event: NetworkEvent) => boolean } {
  const checks = assertion ? checksOf(assertion) : [];
  return {
    any: checks.some((check) => check.kind === "no_page_error" || check.kind === "console_error" || check.kind === "http_status"),
    console: (event) =>
      checks.some((check) =>
        check.kind === "no_page_error"
          ? normalizeMessage(firstLine(event.text)) === normalizeMessage(firstLine(check.value))
          : check.kind === "console_error" && collapseSpace(check.value).length > 0 && collapseSpace(event.text).includes(collapseSpace(check.value)),
      ),
    network: (event) => checks.some((check) => check.kind === "http_status" && event.method.toUpperCase() === (check.method ?? "GET").toUpperCase() && pathOf(event.url) === pathOf(check.url ?? "")),
  };
}

/**
 * Splits a finding's console and network evidence into the lines its check is about and the rest.
 * Without a check about an error or a request, the failures are the key lines.
 */
export function keyEvidence(finding: Pick<Finding, "evidence"> & { assertion?: Assertion }): KeyEvidence {
  const named = namedBy(finding.assertion);
  const split = <T>(events: T[], matches: (event: T) => boolean, fallback: (event: T) => boolean) => {
    const key = events.filter(matches);
    const chosen = key.length ? key : events.filter(fallback).slice(0, 1);
    return { key: chosen, rest: events.filter((event) => !chosen.includes(event)) };
  };
  return {
    console: split(finding.evidence.console, named.console, () => !named.any),
    network: split(finding.evidence.network, named.network, (event) => !named.any && failed(event)),
  };
}
