import { randomBytes } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { BrowserSession } from "../browser/session.js";
import type { DetectContext } from "../detectors/index.js";
import { Deduper, nextId } from "../findings/dedup.js";
import { buildProof, defaultRationale, IMPACT_OF } from "../findings/proof.js";
import { redactFinding, redactPage, redactString } from "../findings/redact.js";
import { Signups } from "../findings/identity.js";
import { deterministicVerifier, fallbackSuffixSequences, isInputStep, reproduce, reproductionSequences, type ReproduceOptions, type ReproductionResult, type Verifier } from "../findings/reproduce.js";
import { computeScore, countFindings } from "../findings/score.js";
import { writeHtml } from "../report/html.js";
import { buildFindingsFile, writeFindingsFile } from "../report/json.js";
import { writeTests } from "../report/tests.js";
import type { FindingsFile } from "../findings/schema.js";
import { writeBrief, writeBriefs } from "../fix/brief.js";
import { findProjectDir, fixContext } from "../fix/prompt.js";
import { Coverage, type NotTested } from "./coverage.js";
import { connectionError, isConnectionError, originAnswers } from "./outage.js";
import type { Output } from "./output.js";
import { canonicalUrl, routePath, routePattern } from "./scope.js";
import { countChanges } from "../findings/baseline.js";
import type { A11yViolation, BaselineComparison, Candidate, Finding, PageRecord, RunSummary, TestConfig, Viewport } from "./types.js";
import { MAX_A11Y_NODES } from "../detectors/a11y.js";

const require = createRequire(import.meta.url);
export const VERSION: string = (require("../../package.json") as { version: string }).version;

export function makeRunId(date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
}

/** Pick a run ID whose directory does not exist yet under `outDir`, so two runs in the same second do not overwrite each other. */
export function uniqueRunId(outDir: string, base = makeRunId()): string {
  if (!existsSync(path.resolve(outDir, base))) return base;
  let suffix = 2;
  while (existsSync(path.resolve(outDir, `${base}-${suffix}`))) suffix += 1;
  return `${base}-${suffix}`;
}

/** A short tag for the data a run creates, for example "bma-7f3a1c". */
export function makeRunTag(): string {
  return `bma-${randomBytes(3).toString("hex")}`;
}

function isSymlink(target: string): boolean {
  try {
    return lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

export function linkLatest(outDir: string, runDir: string): void {
  const latest = path.join(outDir, "latest");
  try {
    if (existsSync(latest) || isSymlink(latest)) rmSync(latest, { recursive: true, force: true });
    symlinkSync(path.basename(runDir), latest, "dir");
  } catch {
    rmSync(latest, { recursive: true, force: true });
    cpSync(runDir, latest, { recursive: true });
  }
}

/** The number of new contexts in which a suspected finding is replayed again. */
export const MAX_REVERIFY_ATTEMPTS = 2;

/**
 * The maximum number of shorter navigable suffixes tried when full-sequence replay cannot run.
 * Bounds browser contexts, traces, and repeated `--allow-writes` mutations during an AI tool call
 * whose crawl deadline is lifted (`liftDeadline`).
 */
export const MAX_FALLBACK_SUFFIXES = 3;

type Replay = Omit<ReproductionResult, "succeeded"> & { attempted: boolean; succeeded: boolean };

/** The finding a replayed candidate turned out to be about, and the evidence the replay saw of it. */
export interface Owner {
  id: string;
  evidence?: Candidate["evidence"];
}

export interface RecordOptions extends ReproduceOptions {
  minimize?: boolean;
  /**
   * When full-sequence replay cannot perform an earlier step in any context, fall back to shorter
   * navigable interaction suffixes that still run the before-last-step control check.
   */
  fallbackOnCannotReplay?: boolean;
  /**
   * Asked after the replay of a new candidate. When it names a finding of this run, the candidate is
   * that finding seen again, such as an agent's hypothesis about a failure a detector recorded: it
   * becomes an occurrence of that finding, and a replay that reproduced confirms it if it was suspected.
   * It may record findings of its own first, such as a new failure the candidate's replay showed.
   */
  belongsTo?: () => Owner | undefined | Promise<Owner | undefined>;
}

export interface RecorderOptions {
  session: BrowserSession;
  config: TestConfig;
  output: Output;
  signal?: AbortSignal;
  startedAt?: Date;
  /** Whether the origin still accepts connections. Tests replace it. */
  originAnswers?: (origin: string) => Promise<boolean>;
}

/** Delete the files a replay wrote. */
function removeArtifacts(reproduction: Replay): void {
  for (const file of [reproduction.screenshot, reproduction.marked, reproduction.trace, reproduction.storageState]) if (file) rmSync(file, { force: true });
}

/** Rename the files a replay wrote to `name`, keeping their folders and extensions. */
function moveArtifacts(reproduction: Replay, name: string): Replay {
  const move = (file: string | undefined, suffix = "") => {
    if (!file || !existsSync(file)) return file;
    const target = path.join(path.dirname(file), `${name}${suffix}${path.extname(file)}`);
    renameSync(file, target);
    return target;
  };
  return {
    ...reproduction,
    screenshot: move(reproduction.screenshot),
    marked: move(reproduction.marked, "-marked"),
    trace: move(reproduction.trace),
    storageState: move(reproduction.storageState),
  };
}

/** Owns the findings of one run: reproduction, deduplication, persistence, and live output. */
export class Recorder {
  readonly findings: Finding[] = [];
  readonly pages: PageRecord[] = [];
  readonly accessibility: A11yViolation[] = [];
  readonly runId: string;
  readonly dir: string;
  readonly startedAt: Date;
  readonly projectDir: string;
  private deadline: number;
  interactions = 0;
  stoppedEarly?: string;
  agentSummary?: string;
  agentTokens?: RunSummary["agentTokens"];
  agentCostUsd?: number;
  agentConfirmed?: number;
  agentError?: string;
  /** Project-relative path or filename of --brief once evaluated by AI or an MCP session. */
  briefUsed?: string;
  /** With --baseline: the comparison with that run, set after the run's own findings are in. */
  baseline?: BaselineComparison;
  private readonly deduper = new Deduper();
  /** Ids of findings whose error was first seen on an interaction, by the signature the error has at load. */
  private readonly loadKeys = new Map<string, string[]>();
  /** Id of the finding that owns a route-independent shared-stack interaction error in this run. */
  private readonly sharedKeys = new Map<string, string>();
  /** For each suspected finding, the step sequences already replayed. */
  private readonly retried = new Map<string, Set<string>>();
  private firstFindingAt: number | null = null;
  /** Set when the application stopped answering: the one finding for it, and the reason the run stops. */
  private outage?: { id: string; reason: string };
  /** The addresses the application accepted in this run, from the crawler and the agent alike. */
  readonly signups: Signups;
  /** Where the crawler's checks ran, and where they did not and why. Every check reports here. */
  readonly coverage: Coverage;
  /** The signatures of candidates dropped because their replay sent a blocked write. */
  private readonly droppedSignatures = new Set<string>();
  /** True once axe-core completed on at least one page of this run. */
  private a11yRan = false;
  /** Non-redirected PageRecords indexed by `${viewport}:${canonicalUrl}` for O(1) lookup and merge. */
  private readonly canonicalPages = new Map<string, PageRecord>();
  /** Canonical URLs visited by the deterministic crawler with a non-error response (link evidence). */
  private readonly crawledUrls = new Set<string>();

  /** Whether a candidate with this signature was dropped because its replay sent a blocked write. */
  droppedForBlockedWrite(signature: string): boolean {
    return this.droppedSignatures.has(signature);
  }

  constructor(private readonly options: RecorderOptions) {
    this.signups = new Signups(options.config.runTag);
    this.coverage = new Coverage((message) => {
      if (options.config.verbose) options.output.info(message);
    });
    this.startedAt = options.startedAt ?? new Date();
    this.runId = options.config.runId ?? uniqueRunId(options.config.outDir, makeRunId(this.startedAt));
    this.dir = path.resolve(options.config.outDir, this.runId);
    this.projectDir = options.config.projectDir ?? findProjectDir();
    this.deadline = options.config.timeoutMs >= Number.MAX_SAFE_INTEGER / 2 ? Number.POSITIVE_INFINITY : this.startedAt.getTime() + options.config.timeoutMs;
    mkdirSync(path.join(this.dir, "screenshots"), { recursive: true });
    mkdirSync(path.join(this.dir, "traces"), { recursive: true });
  }

  get config(): TestConfig {
    return this.options.config;
  }

  get defaultViewport(): Viewport {
    return this.options.config.viewport === "mobile" ? "mobile" : "desktop";
  }

  addAccessibility(violations: A11yViolation[] | undefined): void {
    if (violations === undefined) return;
    this.a11yRan = true;
    // The same rule on an element already recorded is one violation, whatever page it was seen on:
    // a header button without a name is one bug, not one per page. New elements on the same route
    // and viewport (such as a row added during the crawl) merge into that entry for the rule.
    const seenTargets = new Set(
      this.accessibility.flatMap((item) => item.nodes.map((node) => `${item.rule}:${node.target}`)),
    );
    for (const violation of violations) {
      const fresh = violation.nodes.filter((node) => !seenTargets.has(`${violation.rule}:${node.target}`));
      if (fresh.length === 0) continue;
      for (const node of fresh) seenTargets.add(`${violation.rule}:${node.target}`);
      const sameRoute = this.accessibility.find(
        (item) => item.rule === violation.rule && item.route === violation.route && item.viewport === violation.viewport,
      );
      if (sameRoute) {
        for (const node of fresh) {
          if (sameRoute.nodes.length < MAX_A11Y_NODES) sameRoute.nodes.push(node);
        }
        continue;
      }
      this.accessibility.push({
        ...violation,
        nodes: fresh.slice(0, MAX_A11Y_NODES),
        id: `A11Y-${String(this.accessibility.length + 1).padStart(4, "0")}`,
      });
    }
  }

  get session(): BrowserSession {
    return this.options.session;
  }

  /** The crawl time cap no longer applies: AI exploration is bounded by its own caps. Ctrl-C still stops the run. */
  liftDeadline(): void {
    this.deadline = Number.POSITIVE_INFINITY;
  }

  shouldStop(): string | undefined {
    if (this.options.signal?.aborted) return "interrupted";
    if (this.outage) return this.outage.reason;
    if (Date.now() > this.deadline) return `reached the timeout of ${Math.round(this.options.config.timeoutMs / 1000)}s`;
    return undefined;
  }

  /** The canonical non-redirected PageRecord for `url` and `viewport`, if recorded. */
  pageFor(url: string, viewport: Viewport = this.defaultViewport): PageRecord | undefined {
    return this.canonicalPages.get(`${viewport}:${canonicalUrl(url)}`);
  }

  /** True when the deterministic crawler loaded `url` without an HTTP error status. */
  hasCrawledPage(url: string): boolean {
    return this.crawledUrls.has(canonicalUrl(url));
  }

  /**
   * Record a visited page and return the canonical PageRecord owned by the recorder. Non-redirected
   * records for the same canonical URL and viewport merge in place so callers that mutate the
   * returned record (such as explore.ts after an MCP agent visit) keep every update on one entry.
   */
  addPage(page: PageRecord, options: { crawled?: boolean } = {}): PageRecord {
    const target = canonicalUrl(page.url);
    if (options.crawled !== false && (page.status === undefined || page.status < 400)) {
      this.crawledUrls.add(target);
    }
    if (!page.redirectedTo) {
      const key = `${page.viewport}:${target}`;
      const existing = this.canonicalPages.get(key);
      if (existing) {
        existing.title = page.title || existing.title;
        if (page.status !== undefined && (existing.status === undefined || existing.status >= 400 || page.status < 400)) {
          existing.status = page.status;
        } else if (existing.status !== undefined && existing.status >= 400 && page.status === undefined) {
          existing.status = undefined;
        }
        if (page.status === undefined || page.status < 400) {
          existing.links = page.links;
          existing.buttons = page.buttons;
          existing.forms = page.forms;
          existing.selects = page.selects;
        }
        existing.interactions += page.interactions;
        existing.findingIds = [...new Set([...existing.findingIds, ...page.findingIds])];
        existing.loadMs = page.loadMs || existing.loadMs;
        if (page.screenshot) existing.screenshot = page.screenshot;
        if (page.adder) existing.adder = page.adder;
        return existing;
      }
      this.canonicalPages.set(key, page);
    }
    this.pages.push(page);
    this.options.output.page(page);
    return page;
  }

  /**
   * The finding of this run that already holds this failure: one with its signature, or, for an
   * exception or a console error, one with the same message seen on an
   * interaction. A replay detects errors in load context, where that message has a load signature.
   * Prefers a finding on the failure's route.
   */
  holder(candidate: Pick<Candidate, "signature" | "url">): Finding | undefined {
    const byId = (id: string | undefined) => (id === undefined ? undefined : this.findings.find((finding) => finding.id === id));
    const exact = this.findings.find((finding) => finding.signature === candidate.signature);
    if (exact) return exact;
    const same = (this.loadKeys.get(candidate.signature) ?? []).map(byId).filter((finding): finding is Finding => finding !== undefined);
    const route = routePattern(candidate.url);
    return same.find((finding) => finding.route === route) ?? same[0];
  }

  /**
   * Record a candidate found by the deterministic detectors. Reproduces it with the same detectors.
   * `replay` is what the context that saw it had: the signup that signed it in, and its cookies.
   */
  async record(candidate: Candidate, context: DetectContext, replay: ReproduceOptions = {}): Promise<string[]> {
    const outage = await this.recordOutage(candidate);
    if (outage) return outage;
    const isLanding = candidate.steps.length === 1 && candidate.url === this.options.config.targetUrl;
    return this.recordWith(candidate, deterministicVerifier(candidate, context, this.options.config.origin, isLanding, this.options.config.ignore), { ...replay, minimize: true });
  }

  /**
   * A page or a request that fails to connect is checked against the origin. When the origin no
   * longer accepts connections at all, the application is down: that is one finding, not one for
   * each address the run tries next, and the run stops, because nothing else can be tested.
   * Returns undefined when the failure is about one address and goes on as a finding of its own.
   */
  private async recordOutage(candidate: Candidate): Promise<string[] | undefined> {
    const error = connectionError(candidate);
    if (!error) return undefined;
    if (this.outage) return [this.outage.id];
    const { origin, targetUrl } = this.options.config;
    if (await (this.options.originAnswers ?? originAnswers)(origin)) return undefined;
    // The check waited a few seconds, and another failure may have recorded the outage meanwhile.
    const meanwhile = this.outage as { id: string } | undefined;
    if (meanwhile) return [meanwhile.id];

    const answered = this.pages.filter((page) => page.status !== undefined || page.title !== "" || page.links.length + page.buttons.length + page.forms.length > 0).length;
    const lastWrite = this.options.session.ledger?.writes.at(-1);
    const assertion = { kind: "http_status" as const, method: "GET", url: targetUrl, value: error };
    const down: Candidate = {
      viewport: candidate.viewport,
      title: answered > 0 ? `The application stopped answering during the run (${error})` : `The application does not answer (${error})`,
      category: "navigation",
      severity: "high",
      url: targetUrl,
      description:
        answered > 0
          ? `${origin} stopped accepting connections after ${answered} page${answered === 1 ? "" : "s"} had loaded. ${lastWrite ? `The last write it answered was ${lastWrite.method} ${routePath(lastWrite.url)} → ${lastWrite.status}. ` : ""}Either the server crashed or it was stopped from outside. The run stopped here, because nothing else could be tested.`
          : `${origin} does not accept connections. Start the application and run again.`,
      expected: "The application keeps answering for the whole run.",
      rationale: { basis: "convention", text: "A running application answers every request until it is stopped." },
      actual: `Every request to ${origin} fails with ${error}. It was first seen on ${routePath(candidate.url)}.`,
      steps: [{ kind: "navigate", url: targetUrl, description: routePath(targetUrl) }],
      evidence: { console: [], network: [], summary: `${error}: ${origin} no longer accepts connections` },
      signature: `outage:${origin}`,
      assertion,
    };
    const verify: Verifier = async (_capture, navigation) => (isConnectionError(navigation?.error) ? assertion : false);
    const [id] = await this.recordWith(down, verify);
    const finding = this.findings.find((item) => item.id === id);
    // A replay that loads the page means the application is back. The run goes on.
    if (!finding || finding.status !== "confirmed") return id ? [id] : undefined;
    this.outage = { id: finding.id, reason: `the application stopped answering (${error})` };
    this.options.output.warn("The application stopped answering. The run stops here.");
    return [finding.id];
  }

  /**
   * Record a candidate with a custom verifier, for hypotheses that need more than the detectors.
   * With `minimize`, reproduction first replays only the steps since the last navigation. That is
   * safe for an objective signal such as a failed request; a hypothesis about state is replayed as given.
   */
  async recordWith(candidate: Candidate, verify: Verifier, options: RecordOptions = {}): Promise<string[]> {
    // An error that already shows when the page loads is one bug, whatever interaction logs it again.
    const atLoad = candidate.loadSignature ? this.findings.find((finding) => finding.signature === candidate.loadSignature) : undefined;
    if (atLoad) return [atLoad.id];
    // An interaction error thrown from the same shared in-scope call stack on another route is the same bug.
    // Check before deduper so folded route signatures are never orphaned in Deduper.seen.
    const sharedId = candidate.sharedSignature ? this.sharedKeys.get(candidate.sharedSignature) : undefined;
    const shared = sharedId ? this.findings.find((finding) => finding.id === sharedId) : undefined;
    if (shared) {
      const resolved = shared.status === "suspected" ? await this.reverify(shared, candidate, verify, options) : undefined;
      if (resolved) return [resolved];
      this.addOccurrence(shared, candidate.url);
      return [shared.id];
    }
    if (!this.deduper.isNew(candidate)) {
      const existing = this.findings.find((finding) => finding.signature === candidate.signature);
      if (!existing) return [];
      const resolved = existing.status === "suspected" ? await this.reverify(existing, candidate, verify, options) : undefined;
      if (resolved) return [resolved];
      this.addOccurrence(existing, candidate.url);
      return [existing.id];
    }
    // `belongsTo` can record findings of its own, which take the next ids and write their files under
    // them. A candidate that asks it replays under a name no finding takes, and gets its id after.
    const replayedAs = options.belongsTo ? `${nextId(this.findings.length)}-pending` : nextId(this.findings.length);
    const replayed = await this.replay(candidate, verify, replayedAs, options);
    const { steps } = replayed;
    // Its replay sent a write the run blocked, so what it shows can be the block's doing: it is not a
    // finding, suspected or not. The action it came from is counted as not tested.
    if (replayed.reproduction.blocked) {
      removeArtifacts(replayed.reproduction);
      this.droppedSignatures.add(candidate.signature);
      const fromLoad = candidate.steps.at(-1)?.kind === "navigate";
      this.coverage.blocked(candidate.url, `"${candidate.title}" (its replay)`, replayed.reproduction.blocked, fromLoad ? { page: true } : { actions: 1 });
      return [];
    }
    const owner = await options.belongsTo?.();
    const existing = owner && this.findings.find((finding) => finding.id === owner.id);
    if (owner && existing) {
      this.deduper.forget(candidate.signature);
      const attachedId = this.attach(existing, owner, candidate, replayed.reproduction, steps);
      const updated = this.findings.find((item) => item.id === attachedId);
      if (updated?.status === "confirmed") await this.writeFindingBrief(updated);
      return [attachedId];
    }
    const id = nextId(this.findings.length);
    const reproduction = id === replayedAs ? replayed.reproduction : moveArtifacts(replayed.reproduction, id);
    const finding = this.buildFinding(id, candidate, reproduction, steps);
    this.findings.push(finding);
    if (candidate.loadSignature) this.loadKeys.set(candidate.loadSignature, [...(this.loadKeys.get(candidate.loadSignature) ?? []), id]);
    if (candidate.sharedSignature) this.sharedKeys.set(candidate.sharedSignature, id);
    if (finding.status === "confirmed" && this.firstFindingAt === null) this.firstFindingAt = Date.now();
    this.options.output.finding(finding);
    this.persist();
    if (finding.status === "confirmed") await this.writeFindingBrief(finding);
    return [id];
  }

  private addOccurrence(finding: Finding, url: string): void {
    const route = routePath(url);
    if (routePath(finding.url) === route || (finding.occurrences ?? []).includes(route)) return;
    finding.occurrences = [...(finding.occurrences ?? []), route];
    this.persist();
  }

  /**
   * Replay a new context of a suspected finding. The first context can fail to replay for a reason
   * that is not the bug, for example a signup that cannot use the same email two times. When the new
   * context reproduces, the finding becomes confirmed with the new steps and evidence, and keeps its ID.
   * Each finding gets a small number of retries, so a failure that shows on every page does not cost
   * one replay for each page.
   */
  private async reverify(existing: Finding, candidate: Candidate, verify: Verifier, options: RecordOptions): Promise<string | undefined> {
    if (this.shouldStop()) return undefined;
    const tried = this.triedFor(existing);
    const key = JSON.stringify(candidate.steps);
    if (tried.has(key) || tried.size > MAX_REVERIFY_ATTEMPTS) return undefined;
    tried.add(key);
    // Separate artifact names, so a failed retry does not replace the evidence of the first attempt.
    const { reproduction, steps } = await this.replay(candidate, verify, `${existing.id}-retry${tried.size - 1}`, options);
    if (!reproduction.succeeded) {
      removeArtifacts(reproduction);
      return undefined;
    }
    const owner = await options.belongsTo?.();
    const target = owner && this.findings.find((finding) => finding.id === owner.id);
    if (owner && target && target.id !== existing.id) {
      const attachedId = this.attach(target, owner, candidate, reproduction, steps);
      const updated = this.findings.find((item) => item.id === attachedId);
      if (updated?.status === "confirmed") await this.writeFindingBrief(updated);
      return attachedId;
    }
    this.upgrade(existing, candidate, reproduction, steps, "The first context it was seen in did not reproduce; this one did.");
    const upgraded = this.findings.find((item) => item.id === existing.id);
    if (upgraded?.status === "confirmed") await this.writeFindingBrief(upgraded);
    return existing.id;
  }

  /** The step sequences already replayed for a suspected finding. */
  private triedFor(existing: Finding): Set<string> {
    const tried = this.retried.get(existing.id) ?? new Set([JSON.stringify(existing.steps)]);
    this.retried.set(existing.id, tried);
    return tried;
  }

  /** Replace a suspected finding with a confirmed one built from a replay that reproduced it. It keeps its ID. */
  private upgrade(existing: Finding, candidate: Candidate, reproduction: Replay, steps: Candidate["steps"], note: string): void {
    const firstRoute = routePath(existing.url);
    const upgraded = this.buildFinding(existing.id, candidate, reproduction, steps);
    const occurrences = [...new Set([firstRoute, ...(existing.occurrences ?? [])])].filter((route) => route !== routePath(upgraded.url));
    if (occurrences.length > 0) upgraded.occurrences = occurrences;
    upgraded.reproduction.note = `${upgraded.reproduction.note} ${note}`;
    for (const file of [existing.evidence.screenshot, existing.evidence.trace]) if (file) rmSync(path.join(this.dir, file), { force: true });
    if (candidate.signature !== existing.signature) {
      this.deduper.forget(existing.signature);
      this.deduper.isNew(candidate);
    }
    this.findings[this.findings.indexOf(existing)] = upgraded;
    if (this.firstFindingAt === null) this.firstFindingAt = Date.now();
    this.options.output.finding(upgraded);
    this.persist();
  }

  /**
   * Attach a replayed candidate to the finding it turned out to be about. A suspected finding that the
   * replay reproduced becomes confirmed with the candidate's steps, and keeps its ID, title, and
   * signature. Otherwise the candidate is one more occurrence of the finding.
   */
  private attach(existing: Finding, owner: Owner, candidate: Candidate, reproduction: Replay, steps: Candidate["steps"]): string {
    if (reproduction.succeeded && existing.status === "suspected") {
      const tried = this.triedFor(existing);
      tried.add(JSON.stringify(steps));
      // The replay wrote its files under the id a new finding would have had. Give them the finding's own name.
      const moved = moveArtifacts(reproduction, `${existing.id}-retry${tried.size - 1}`);
      // The finding keeps its own page: the agent may have proposed it from another one, such as an API address it opened.
      const { title, category, severity, description, expected, actual, signature, url } = existing;
      this.upgrade(
        existing,
        { ...candidate, title, category, severity, description, expected, actual, signature, url, evidence: owner.evidence ?? existing.evidence },
        moved,
        steps,
        "The first context it was seen in did not reproduce; the replay of an AI agent's hypothesis about it did.",
      );
      const upgraded = this.findings.find((finding) => finding.id === existing.id);
      if (upgraded) this.addOccurrence(upgraded, candidate.url);
      return existing.id;
    }
    removeArtifacts(reproduction);
    this.addOccurrence(existing, candidate.url);
    return existing.id;
  }

  /**
   * Replay the candidate in a fresh context. With `minimize`, first replay only the steps since the
   * last navigation. Returns the result of the last attempt and the steps it used.
   *
   * Every sequence is tried without the cookies of the context that saw the failure before any is
   * tried with them. The short sequence can open the page of a record the run created only with
   * those cookies, while the whole sequence creates a record of its own in a fresh context, and a
   * finding confirmed that way still replays when the session is gone. The whole sequence runs
   * only when the short one did not show the failure, as it always did.
   */
  private async replay(candidate: Candidate, verify: Verifier, artifactId: string, options: RecordOptions): Promise<{ reproduction: Replay; steps: Candidate["steps"] }> {
    let reproduction: Replay = { attempted: false, succeeded: false, note: "Reproduction was not attempted because the run was stopping.", attempts: [] };
    // Every replay of this call, for the proof: a sequence that did not show the bug counts as a replay too.
    const attempts: ReproductionResult["attempts"] = [];
    let steps = candidate.steps;
    if (this.shouldStop()) return { reproduction, steps };
    const sequences = options.minimize ? reproductionSequences(candidate.steps) : [candidate.steps];
    const run = async (sequence: Candidate["steps"], how: ReproduceOptions): Promise<ReproductionResult> => {
      const attempt = await reproduce(this.options.session, { ...candidate, steps: sequence }, verify, this.dir, artifactId, how);
      attempts.push(...attempt.attempts);
      reproduction = { attempted: true, ...attempt, attempts: [...attempts] };
      steps = attempt.steps ?? sequence;
      return attempt;
    };
    const trySequences = async (list: Candidate["steps"][]): Promise<{ hit: boolean; failedIndices: number[]; allFailedToRun: boolean }> => {
      const without: ReproductionResult[] = [];
      const failedIndices: number[] = [];
      let allFailedToRun = true;
      for (const sequence of list) {
        const attempt = await run(sequence, { setup: options.setup });
        // A replay that sent a blocked write tested nothing; a longer one would send it too.
        if (attempt.succeeded || attempt.blocked) return { hit: true, failedIndices, allFailedToRun: false };
        if (attempt.failedStepIndex !== undefined) failedIndices.push(attempt.failedStepIndex);
        else allFailedToRun = false;
        without.push(attempt);
      }
      if (!options.storageState) return { hit: false, failedIndices, allFailedToRun };
      for (const [index, sequence] of list.entries()) {
        const attempt = await run(sequence, { storageState: options.storageState, tried: without[index] });
        if (attempt.succeeded || attempt.blocked) return { hit: true, failedIndices, allFailedToRun: false };
        if (attempt.failedStepIndex !== undefined) failedIndices.push(attempt.failedStepIndex);
        else allFailedToRun = false;
      }
      return { hit: false, failedIndices, allFailedToRun };
    };
    const primary = await trySequences(sequences);
    if (primary.hit) return { reproduction, steps };
    const primaryNote = reproduction.note;
    if (options.fallbackOnCannotReplay && !options.minimize && primary.allFailedToRun && primary.failedIndices.length > 0 && !this.shouldStop()) {
      // Use Math.max so automatic suffix fallback only skips steps that failed in every primary context.
      // When a fresh context replayed past setup and failed on the target page (as in accounts.test.ts),
      // keep the hypothesis suspected so the agent re-proposes with steps_from: "last_navigation" through the reviewer.
      const fallbacks = fallbackSuffixSequences(candidate.steps, Math.max(...primary.failedIndices)).slice(0, MAX_FALLBACK_SUFFIXES);
      for (const suffix of fallbacks) {
        if (this.shouldStop()) break;
        const omitted = candidate.steps.slice(0, candidate.steps.length - suffix.length);
        const omitsInput = omitted.some(isInputStep);
        if (omitsInput) {
          if (!options.storageState) continue;
          const withState = await run(suffix, { storageState: options.storageState, stateOnly: true });
          if (withState.succeeded || withState.blocked) break;
        } else {
          const fresh = await run(suffix, { setup: options.setup });
          if (fresh.succeeded || fresh.blocked) break;
          if (options.storageState && !this.shouldStop()) {
            const withState = await run(suffix, { storageState: options.storageState, tried: fresh });
            if (withState.succeeded || withState.blocked) break;
          }
        }
      }
      if (reproduction.succeeded) {
        reproduction = {
          ...reproduction,
          note: `${reproduction.note} Earlier session steps before this page could not replay, so reproduction started from this navigation.`,
        };
      }
    }
    if (!reproduction.succeeded) {
      steps = candidate.steps;
      if (!reproduction.blocked) reproduction = { ...reproduction, note: primaryNote };
    }
    return { reproduction, steps };
  }

  private buildFinding(id: string, candidate: Candidate, reproduction: Replay, steps: Candidate["steps"]): Finding {
    const status = reproduction.succeeded ? "confirmed" : "suspected";
    const proof = buildProof(reproduction.attempts, { status, expected: candidate.expected, actual: candidate.actual });
    const impact = IMPACT_OF[candidate.severity];
    return redactFinding({
      id,
      title: candidate.title,
      category: candidate.category,
      severity: candidate.severity,
      confidence: reproduction.succeeded ? "high" : reproduction.attempted ? "low" : "medium",
      status,
      url: candidate.url,
      route: routePattern(candidate.url),
      browser: this.options.config.browser ?? "chromium",
      viewport: candidate.viewport ?? this.defaultViewport,
      description: candidate.description,
      expected: candidate.expected,
      actual: candidate.actual,
      steps,
      evidence: {
        ...candidate.evidence,
        screenshot: reproduction.screenshot ? path.relative(this.dir, reproduction.screenshot) : undefined,
        marked: reproduction.marked ? path.relative(this.dir, reproduction.marked) : undefined,
        trace: reproduction.trace ? path.relative(this.dir, reproduction.trace) : undefined,
      },
      timestamp: new Date().toISOString(),
      reproduction: {
        attempted: reproduction.attempted,
        succeeded: reproduction.succeeded,
        note: reproduction.note,
        storageState: reproduction.storageState ? path.relative(this.dir, reproduction.storageState) : undefined,
        signedOutUrl: reproduction.storageState ? reproduction.signedOutUrl : undefined,
        ...(reproduction.succeeded && reproduction.firstNavLanded ? { firstNavLanded: reproduction.firstNavLanded } : {}),
      },
      assertion: reproduction.succeeded ? (reproduction.assertion ?? candidate.assertion) : candidate.assertion,
      signature: candidate.signature,
      ...(proof ? { proof } : {}),
      rationale: candidate.rationale ?? defaultRationale(candidate),
      ...(impact ? { impact } : {}),
    });
  }

  /** The coverage's untested actions, with the API origins writeOrigins left out when those were why. */
  private notTested(): NotTested | undefined {
    const notTested = this.coverage.notTested();
    const origins = [...(this.options.session.unlistedOrigins ?? [])];
    return notTested && origins.length ? { ...notTested, origins } : notTested;
  }

  summary(): RunSummary {
    const finishedAt = new Date();
    const config = this.options.config;
    // Only what tested something counts: a page whose load sent a blocked write, a page whose every
    // visit was rate-limited with 429, and an action that sent a blocked write are excluded from the
    // headline, the score, and its coverage floor.
    const pages = new Set(this.pages.filter((page) => page.status !== 429 && !this.coverage.untestedPage(page.url)).map((page) => page.url)).size;
    const interactions = Math.max(0, this.interactions - this.coverage.untestedActions());
    const rateLimited = [...new Set([...(this.options.session.rateLimitedRequests ?? [])].map((entry) => redactString(entry)))].sort();
    return {
      schemaVersion: 1,
      version: VERSION,
      runId: this.runId,
      target: config.targetUrl,
      startedAt: this.startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - this.startedAt.getTime(),
      pages,
      interactions,
      viewports: config.viewport === "both" ? ["desktop", "mobile"] : [config.viewport],
      limits: { maxPages: config.maxPages, maxActions: config.maxActions, maxDepth: config.maxDepth, timeoutMs: config.timeoutMs },
      unlimited: config.unlimited || undefined,
      accessibilityChecked: config.a11y === true && this.a11yRan,
      counts: countFindings(this.findings, this.accessibility.length),
      score: computeScore(this.findings, pages, interactions),
      timeToFirstFindingMs: this.firstFindingAt === null ? null : this.firstFindingAt - this.startedAt.getTime(),
      stoppedEarly: this.outage?.reason ?? this.stoppedEarly,
      checks: this.coverage.summarize(config, this.outage?.reason ?? this.stoppedEarly),
      unreadRequests: this.options.session.unreadRequests?.size ? [...this.options.session.unreadRequests] : undefined,
      rateLimitedRequests: rateLimited.length ? rateLimited : undefined,
      notTested: this.notTested(),
      unattributedWrites: config.allowDeletes && this.options.session.ledger?.unattributed().length ? this.options.session.ledger.unattributed() : undefined,
      agent: this.agentSummary,
      agentTokens: this.agentTokens,
      agentCostUsd: this.agentCostUsd,
      agentConfirmed: this.agentConfirmed,
      agentError: this.agentError,
      projectDir: this.projectDir,
      prioritizedRoutes: config.changedRoutes?.length ? config.changedRoutes.map((route) => route.pattern) : undefined,
      brief: this.briefUsed,
      changes: this.baseline ? countChanges(this.findings, this.baseline) : undefined,
    };
  }

  private async writeFindingBrief(finding: Finding): Promise<void> {
    await writeBrief(finding, fixContext(this.dir, this.runId, this.projectDir));
  }

  /** Write Playwright tests, findings.json, and the HTML report with the current state. Safe to call often. */
  persist(): FindingsFile {
    const testFiles = writeTests(this.dir, this.findings);
    for (const finding of this.findings) {
      const file = testFiles.get(finding.id);
      if (file) finding.testFile = file;
    }
    const pages = this.pages.map((page) =>
      redactPage({ ...page, screenshot: page.screenshot ? path.relative(this.dir, page.screenshot) : undefined }),
    );
    const file = buildFindingsFile(this.summary(), this.findings, pages, this.accessibility, this.baseline);
    writeFindingsFile(this.dir, file);
    writeHtml(this.dir, file, { footer: this.options.config.footer, runDir: this.dir });
    return file;
  }

  /** Write every artifact, including the Playwright tests and the fix briefs, and point `latest` at this run. */
  async finalize(): Promise<{ file: FindingsFile; paths: { report: string; findings: string; tests: string } }> {
    const file = this.persist();
    await writeBriefs(this.findings, fixContext(this.dir, this.runId, this.projectDir));
    const outDir = path.resolve(this.options.config.outDir);
    linkLatest(outDir, this.dir);
    const latestDir = path.join(outDir, "latest");
    return {
      file,
      paths: {
        report: path.join(latestDir, "index.html"),
        findings: path.join(latestDir, "findings.json"),
        tests: path.join(latestDir, "tests", "*.spec.ts"),
      },
    };
  }
}
