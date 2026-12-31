import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { loadRun, loadRunDir, type LoadedRun } from "../core/runs.js";
import { routePattern } from "../core/scope.js";
import type { Assertion, BaselineComparison, BaselineEntry, Finding, RunSummary, Viewport } from "../core/types.js";
import { verifyFinding, type VerifyOptions, type VerifyResult } from "./verify.js";
import { checksOf } from "./assertion.js";
import type { WriteFlags } from "../core/config.js";

/**
 * Two runs of the same application find the same bug under the same signature, but not in the same
 * words: the target can be another preview address, and synthetic data carries each run's own tag.
 * These are taken out before two findings are compared.
 */
const RUN_TAG = /bma-[0-9a-f]{6}(?:\.\d+)?(?:-[0-9a-z]{6})?/g;
/** The number of a record in an address: /projects/12/archive. A new database numbers records again. */
const RECORD_NUMBER = /\/\d+(?=[/?#"]|$)/g;

/** A text of a finding without what changes from run to run: its origin and the run's tag. */
export function normalizeText(text: string, origin: string): string {
  return text.split(origin).join("").replace(RUN_TAG, "bma-*");
}

function originOf(finding: Pick<Finding, "url">): string {
  try {
    return new URL(finding.url).origin;
  } catch {
    return "";
  }
}

/**
 * The origin of another host that a finding's saved request check names, such as its API's. A
 * preview deployment moves it along with the application's own origin, so it is taken out too.
 */
function otherOrigin(finding: Pick<Finding, "url" | "assertion">): string | undefined {
  const own = originOf(finding);
  for (const check of finding.assertion ? checksOf(finding.assertion) : []) {
    if (check.kind !== "http_status" || !check.url) continue;
    try {
      const origin = new URL(check.url).origin;
      if (origin !== own) return origin;
    } catch {
      // A bare path: on the application's own origin.
    }
  }
  return undefined;
}

/** A text of this finding without what changes from run to run, its other origin included. */
function stableText(text: string, finding: Pick<Finding, "url" | "assertion">): string {
  const normalized = normalizeText(text, originOf(finding));
  const other = otherOrigin(finding);
  return other ? normalized.split(other).join("<other>").split(new URL(other).host).join("<other>") : normalized;
}

/** The signature as two runs of the same application can share it. */
export function stableSignature(finding: Pick<Finding, "url" | "signature" | "assertion">): string {
  return stableText(finding.signature, finding);
}

function routeOf(url: string): string {
  try {
    return routePattern(url);
  } catch {
    return url;
  }
}

/**
 * The second way to tell that two findings are the same bug: the same page pattern, viewport, and
 * saved check. It holds when the signature does not, as for an agent's finding, whose signature
 * carries its title in the model's words. Undefined for a finding without a saved check.
 */
export function checkKey(finding: Pick<Finding, "url" | "viewport" | "assertion">): string | undefined {
  if (!finding.assertion) return undefined;
  const check = stableText(JSON.stringify(canonical(finding.assertion)), finding).replace(RECORD_NUMBER, "/:id");
  return `${finding.viewport} ${routeOf(finding.url)} ${check}`;
}

/** Normalized route patterns for each concrete routePath in `finding.occurrences`, excluding the primary route. */
function occurrenceRoutes(finding: Pick<Finding, "url" | "occurrences">): string[] {
  if (!finding.occurrences?.length) return [];
  const base = originOf(finding) || "http://bma.local";
  const primary = routeOf(finding.url);
  const seen = new Set<string>([primary]);
  const routes: string[] = [];
  for (const occurrence of finding.occurrences) {
    let route: string;
    try {
      route = routePattern(new URL(occurrence, base).toString());
    } catch {
      route = occurrence;
    }
    if (!seen.has(route)) {
      seen.add(route);
      routes.push(route);
    }
  }
  return routes;
}

/**
 * Route-scoped signatures for every other route folded into `finding.occurrences`. Only rewrites
 * route-scoped signatures of the shape `<category>:${primaryRoute}:<rest>` (so route-less
 * signatures like `net:GET:/:500` or `js:load:...` are left untouched).
 */
export function occurrenceSignatures(finding: Pick<Finding, "url" | "signature" | "assertion" | "occurrences">): string[] {
  const routes = occurrenceRoutes(finding);
  if (routes.length === 0) return [];
  const base = stableSignature(finding);
  const primary = routeOf(finding.url);
  const marker = `:${primary}:`;
  const at = base.indexOf(marker);
  if (at <= 0 || base.slice(0, at).includes(":")) return [];
  const prefix = base.slice(0, at + 1);
  const suffix = base.slice(at + marker.length - 1);
  return routes.map((route) => `${prefix}${route}${suffix}`);
}

/** The check with its keys in a fixed order, so two runs that write them in another order still match. */
function canonical(assertion: Assertion): unknown {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(assertion).sort()) {
    const value = (assertion as unknown as Record<string, unknown>)[key];
    if (value === undefined) continue;
    sorted[key] = key === "all" && Array.isArray(value) ? value.map((item) => canonical(item as Assertion)) : value;
  }
  return sorted;
}

/**
 * Pairs each finding of this run with the finding of the baseline that is the same bug, one to one:
 * by primary signature first, then by primary page pattern and saved check, and finally across
 * routes folded into `occurrences` when crawl order visited another route first.
 */
export function matchFindings(current: Finding[], baseline: Finding[]): Map<Finding, Finding> {
  const pairs = new Map<Finding, Finding>();
  const taken = new Set<Finding>();
  const pick = (finding: Finding, candidates: Finding[]) => {
    const free = candidates.filter((candidate) => !taken.has(candidate));
    const chosen = free.find((candidate) => candidate.viewport === finding.viewport) ?? free[0];
    if (!chosen) return;
    pairs.set(finding, chosen);
    taken.add(chosen);
  };
  const bySignature = groupBy(baseline, stableSignature);
  for (const finding of current) pick(finding, bySignature.get(stableSignature(finding)) ?? []);
  const byCheck = groupBy(baseline, (finding) => checkKey(finding));
  for (const finding of current) {
    if (pairs.has(finding)) continue;
    const key = checkKey(finding);
    if (key) pick(finding, byCheck.get(key) ?? []);
  }
  const byAnySignature = groupByMany(baseline, (finding) => [stableSignature(finding), ...occurrenceSignatures(finding)]);
  for (const finding of current) {
    if (pairs.has(finding)) continue;
    const keys = [stableSignature(finding), ...occurrenceSignatures(finding)];
    pick(finding, collectCandidates(byAnySignature, keys));
  }
  return pairs;
}

function groupBy(findings: Finding[], keyOf: (finding: Finding) => string | undefined): Map<string, Finding[]> {
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    const key = keyOf(finding);
    if (key === undefined) continue;
    groups.set(key, [...(groups.get(key) ?? []), finding]);
  }
  return groups;
}

function groupByMany(findings: Finding[], keysOf: (finding: Finding) => string[]): Map<string, Finding[]> {
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    for (const key of new Set(keysOf(finding))) {
      groups.set(key, [...(groups.get(key) ?? []), finding]);
    }
  }
  return groups;
}

function collectCandidates(groups: Map<string, Finding[]>, keys: string[]): Finding[] {
  const seen = new Set<Finding>();
  const candidates: Finding[] = [];
  for (const key of keys) {
    for (const candidate of groups.get(key) ?? []) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      candidates.push(candidate);
    }
  }
  return candidates;
}

/**
 * Labels each finding of this run against the baseline, in place: new when the baseline does not
 * have it, flaky when the baseline confirmed it and this run only suspects it, and still open
 * otherwise. Returns the confirmed findings of the baseline that this run did not see.
 */
export function labelFindings(current: Finding[], baseline: Finding[]): Finding[] {
  const pairs = matchFindings(current, baseline);
  const coveredSigs = new Map<Viewport, Set<string>>();
  for (const finding of current) {
    const before = pairs.get(finding);
    if (!before) {
      finding.change = "new";
      delete finding.baselineId;
      continue;
    }
    finding.change = before.status === "confirmed" && finding.status === "suspected" ? "flaky" : "open";
    finding.baselineId = before.id;
    if (finding.status === "confirmed") {
      const sigs = coveredSigs.get(finding.viewport) ?? new Set<string>();
      for (const sig of occurrenceSignatures(finding)) sigs.add(sig);
      coveredSigs.set(finding.viewport, sigs);
    }
  }
  const seen = new Set(pairs.values());
  return baseline.filter((finding) => {
    if (seen.has(finding) || finding.status !== "confirmed" || finding.ignored !== undefined) return false;
    if (coveredSigs.get(finding.viewport)?.has(stableSignature(finding))) return false;
    return true;
  });
}

/**
 * The run that `--baseline` names: "latest", a run ID under the output directory, a run folder, an
 * output directory (its latest run), or the path of a findings.json file.
 */
export function resolveBaseline(spec: string, outDir: string): LoadedRun {
  const asPath = path.resolve(spec);
  if (existsSync(asPath)) {
    if (statSync(asPath).isFile()) return loadRunDir(path.dirname(asPath));
    if (existsSync(path.join(asPath, "findings.json"))) return loadRunDir(asPath);
    if (existsSync(path.join(asPath, "latest", "findings.json"))) return loadRun(asPath);
  }
  if (spec !== "latest" && !existsSync(path.join(path.resolve(outDir), spec, "findings.json"))) {
    throw new Error(`No baseline run at ${spec}. Pass "latest", a run ID under ${outDir}, a run folder, or the path of a findings.json file.`);
  }
  return loadRun(outDir, spec === "latest" ? undefined : spec);
}

export interface CompareOptions {
  /** The address this run tested. The baseline's findings that this run did not see are replayed there. */
  target: string;
  /** What this run may write. The replays block what the run blocks, and one that sends a blocked write is not checked. */
  writes: WriteFlags;
  /** This run's --auth storage state. The replays start signed in with it, as this run did. */
  storageStatePath?: string;
  /** True when storageStatePath came from --setup rather than --auth. */
  authFromSetup?: boolean;
  /** The most replays to spend on the baseline's findings that this run did not see. */
  maxReplays?: number;
  signal?: AbortSignal;
  log?: (message: string) => void;
  /** Replaces `breakmyapp verify` in tests. */
  verify?: (finding: Finding, runDir: string, options: VerifyOptions) => Promise<VerifyResult>;
}

export const MAX_BASELINE_REPLAYS = 25;

/**
 * Compares this run's findings with the baseline run: labels each finding of this run, and replays
 * the saved check of each confirmed finding of the baseline that this run did not see, against this
 * run's target. A check that no longer holds is fixed; one that still holds is still open.
 */
export async function compareWithBaseline(current: Finding[], baseline: LoadedRun, options: CompareOptions): Promise<BaselineComparison> {
  const missing = labelFindings(current, baseline.data.findings);
  const verify = options.verify ?? verifyFinding;
  const max = options.maxReplays ?? MAX_BASELINE_REPLAYS;
  const comparison: BaselineComparison = {
    runId: baseline.data.summary.runId,
    target: baseline.data.summary.target,
    startedAt: baseline.data.summary.startedAt,
    fixed: [],
    open: [],
    unchecked: [],
  };
  let replays = 0;
  for (const finding of missing) {
    const entry = (note: string): BaselineEntry => ({
      id: finding.id,
      title: finding.title,
      severity: finding.severity,
      route: finding.route,
      viewport: finding.viewport,
      signature: finding.signature,
      note,
    });
    if (options.signal?.aborted) {
      comparison.unchecked.push(entry("Not replayed: the run was interrupted."));
      continue;
    }
    if (!finding.assertion) {
      comparison.unchecked.push(entry("Not replayed: it has no saved check."));
      continue;
    }
    if (replays >= max) {
      comparison.unchecked.push(entry(`Not replayed: the cap of ${max} replays was reached.`));
      continue;
    }
    replays += 1;
    options.log?.(`Baseline ${finding.id}: replaying "${finding.title}"`);
    let result: VerifyResult;
    try {
      // A replay that sends a write the run would block is blocked as the run is, and checks nothing.
      result = await verify(finding, baseline.dir, {
        url: options.target,
        storageStatePath: options.storageStatePath,
        authFromSetup: options.authFromSetup,
        writes: options.writes,
      });
    } catch (error) {
      comparison.unchecked.push(entry(`The replay failed: ${error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error)}`));
      continue;
    }
    if (result.status === "fixed") comparison.fixed.push(entry(result.message));
    else if (result.status === "broken") comparison.open.push(entry(`This run did not reach it, and its check still holds. ${result.message}`));
    else comparison.unchecked.push(entry(result.message));
  }
  return comparison;
}

/**
 * The counts of a comparison. New and still open count confirmed findings, as the severity counts
 * do; a suspected finding keeps its label in the report. Ignored findings are in none of them.
 */
export function countChanges(findings: Finding[], comparison: BaselineComparison): NonNullable<RunSummary["changes"]> {
  const counted = findings.filter((finding) => finding.ignored === undefined);
  const confirmed = counted.filter((finding) => finding.status === "confirmed");
  return {
    baseline: comparison.runId,
    new: confirmed.filter((finding) => finding.change === "new").length,
    open: confirmed.filter((finding) => finding.change === "open").length + comparison.open.length,
    fixed: comparison.fixed.length,
    flaky: counted.filter((finding) => finding.change === "flaky").length,
    unchecked: comparison.unchecked.length,
  };
}
