// Run BreakMyApp against the all-bugs build and the clean build of bugbench, score the findings
// against bugs.json, and append recall, precision, and the other numbers per pass to history.jsonl.
//
//   node benchmark/bugbench/bench.mjs                    crawler pass, plus an AI pass per provider with credentials
//   node benchmark/bugbench/bench.mjs --crawler-only     crawler pass only (what CI runs)
//   node benchmark/bugbench/bench.mjs --passes openai    one AI pass
//
// Options: --budget <usd> (AI spend cap per provider over both builds, default 15), --check (exit 1
// when the crawler misses a bug it is expected to find or reports a false positive on the clean build),
// --no-history (do not write history.jsonl), --out <dir> (results directory; the default is
// $BUGBENCH_RESULTS_DIR/<date> or ~/.cache/breakmyapp/bugbench/results/<date>, shared by every
// checkout, see results.mjs), --reason <text> (accept a gate failure and save why).
//
// Rescoring scores saved runs again, for example after review labels changed; nothing runs and
// nothing is spent. Each rescored line replaces its old line in history.jsonl, in place:
//   --rescore <dir or date>   one run: a results directory, or a run's date as in history.jsonl
//   --rescore-all             every history line whose saved findings can be found; lists the rest
//
// --baseline prints, per pass, the runs a run at the current commit would be gated against, and
// runs nothing.
//
// Every new entry is compared with the runs of the same pass at the nearest ancestor commit, where a
// run on a squash-merged branch commit stands for its squash commit (see gate() in score.mjs, and
// githubLanding() below, which needs gh). With --check, a gate failure without --reason makes the exit status 1.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { manifest } from "./flags.mjs";
import { writeHistoryChart, readHistory } from "./chart.mjs";
import { findingsPath, findLine, findSavedRun, readSummary, resolveRun, resultsRoot, runName, updateHistory } from "./results.mjs";
import { agentFailures, baselineRuns, gate, passMetrics, updateReview } from "./score.mjs";
import { DEMO_USER } from "./store.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const REVIEW_FILE = path.join(here, "review.json");
const HISTORY_FILE = path.join(here, "history.jsonl");
const CHART_FILE = path.join(here, "history.svg");
// A change to the manifest changes what the numbers mean, so the gate compares only runs with the same manifest.
const MANIFEST_HASH = createHash("sha256").update(readFileSync(path.join(here, "bugs.json"))).digest("hex").slice(0, 12);
const BUILDS = [
  { name: "all", bugs: "all" },
  { name: "clean", bugs: "" },
];
// Fixed limits, so runs stay comparable across releases.
const CRAWL_LIMITS = ["--max-pages", "40", "--max-actions", "150", "--timeout", "600", "--viewport", "both"];

function parseArgs(argv) {
  const args = { passes: undefined, budget: 15, check: false, history: true, out: undefined, rescore: undefined, rescoreAll: false, reason: undefined, baseline: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--crawler-only") args.passes = ["crawler"];
    else if (arg === "--passes") args.passes = argv[++i].split(",").map((pass) => pass.trim());
    else if (arg === "--budget") args.budget = Number(argv[++i]);
    else if (arg === "--check") args.check = true;
    else if (arg === "--no-history") args.history = false;
    else if (arg === "--out") args.out = argv[++i];
    else if (arg === "--rescore") args.rescore = argv[++i];
    else if (arg === "--rescore-all") args.rescoreAll = true;
    else if (arg === "--reason") args.reason = argv[++i];
    else if (arg === "--baseline") args.baseline = true;
    else throw new Error(`Unknown option ${arg}. See the comment at the top of bench.mjs.`);
  }
  for (const pass of args.passes ?? []) {
    if (!["crawler", "anthropic", "openai"].includes(pass)) throw new Error(`Unknown pass ${pass}. Use crawler, anthropic, or openai.`);
  }
  if (!(args.budget > 0)) throw new Error("--budget must be a positive number of US dollars.");
  if (args.rescore && args.rescoreAll) throw new Error("Use --rescore or --rescore-all, not both.");
  return args;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function startServer(bugs) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(here, "server.mjs")], { env: { ...process.env, BUGS: bugs, PORT: String(port) }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("bugbench did not start")), 10_000);
    child.stdout.on("data", (chunk) => {
      if (chunk.toString().includes("listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", (code) => reject(new Error(`bugbench exited with ${code}`)));
  });
  return { url: `http://127.0.0.1:${port}/`, stop: () => new Promise((resolve) => (child.once("exit", resolve), child.kill())) };
}

/** Log in as the demo user through the app's own API and write a Playwright storage state for --auth. */
async function writeStorageState(url, file) {
  const response = await fetch(new URL("/api/login", url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: DEMO_USER.email, password: DEMO_USER.password }),
  });
  const token = /bb_session=([^;]+)/.exec(response.headers.get("set-cookie") ?? "")?.[1];
  if (!response.ok || !token) throw new Error(`Demo login failed with ${response.status}`);
  const cookie = { name: "bb_session", value: token, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" };
  writeFileSync(file, JSON.stringify({ cookies: [cookie], origins: [] }, null, 2));
}

function runCli(url, auth, out, pass, costCap) {
  // The AI pass may delete, but only records the run created (the policy proves ownership through
  // writes.json), so delete-removes-wrong-task is reachable. The crawler pass stays as CI runs it.
  // Every pass may delete what it created, so the crawler's delete check runs too.
  const ai = pass === "crawler" ? ["--ai", "none", "--allow-deletes"] : ["--ai", pass, "--ai-max-cost", String(costCap), "--allow-deletes"];
  const args = [path.join(root, "bin", "breakmyapp.js"), "test", url, "--auth", auth, "--allow-writes", "--yes", "--out", out, ...CRAWL_LIMITS, ...ai];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, BREAKMYAPP_TELEMETRY: "0" }, stdio: ["ignore", "ignore", "pipe"] });
    let log = "";
    child.stderr.on("data", (chunk) => (log += chunk.toString()));
    child.on("exit", (code) => {
      const file = path.join(out, "latest", "findings.json");
      if (!existsSync(file)) reject(new Error(`breakmyapp exited with ${code} and wrote no findings.json:\n${log.slice(-2000)}`));
      else resolve({ findings: JSON.parse(readFileSync(file, "utf8")), log });
    });
  });
}

async function runBuild(build, pass, dir, costCap) {
  const server = await startServer(build.bugs);
  try {
    const out = path.join(dir, `${pass}-${build.name}`);
    mkdirSync(out, { recursive: true });
    const auth = path.join(out, "auth.json");
    await writeStorageState(server.url, auth);
    process.stderr.write(`  ${pass} on the ${build.name} build (${server.url}) …\n`);
    const { findings, log } = await runCli(server.url, auth, out, pass, costCap);
    writeFileSync(path.join(out, "cli.log"), log);
    return findings;
  } finally {
    await server.stop();
  }
}

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

/**
 * isAncestor(ancestor, descendant) for the gate: true or false from git, or null when git does not
 * know one of the commits (a shallow clone, or a branch that was deleted). Undefined without git.
 */
function gitAncestry() {
  try {
    execFileSync("git", ["rev-parse", "--git-dir"], { cwd: root, stdio: "ignore" });
  } catch {
    return undefined;
  }
  const answers = new Map();
  return (ancestor, descendant) => {
    const key = `${ancestor} ${descendant}`;
    if (!answers.has(key)) {
      const { status } = spawnSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], { cwd: root, stdio: "ignore" });
      answers.set(key, status === 0 ? true : status === 1 ? false : null);
    }
    return answers.get(key);
  };
}

/** The branch a run is on, so a later gate can find its pull request after a rebase. Null when detached. */
function gitBranch() {
  if (process.env.GITHUB_HEAD_REF) return process.env.GITHUB_HEAD_REF;
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return branch && branch !== "HEAD" ? branch : null;
  } catch {
    return null;
  }
}

/**
 * landedAs(run) for the gate: { commit, pr } for the squash commit of the merged pull request that
 * holds the run's commit, or null. main squash-merges pull requests, so this is how a run on a
 * branch commit becomes a baseline for the work built on top of it. Asks GitHub through gh which
 * pull requests hold the commit; when GitHub does not know the commit (the branch was rebased or
 * never pushed), asks for the first pull request from the run's recorded branch merged after the
 * run. Without gh, or offline, every answer is null and the gate uses git ancestry alone.
 */
function githubLanding() {
  let offline = false;
  const answers = new Map();
  const gh = (args) => {
    if (offline) return null;
    const result = spawnSync("gh", args, { cwd: root, encoding: "utf8", timeout: 15_000 });
    // No gh, a timeout, or no login (exit status 4): stop asking.
    if (result.error || result.status === 4) offline = true;
    if (result.status !== 0) return null;
    try {
      return JSON.parse(result.stdout);
    } catch {
      return null;
    }
  };
  const lookUp = ({ commit, branch, date }) => {
    const pulls = gh(["api", `repos/{owner}/{repo}/commits/${commit}/pulls`]);
    const merged = (pulls ?? []).find((pull) => pull.merged_at && pull.merge_commit_sha);
    if (merged) return { sha: merged.merge_commit_sha, pr: merged.number };
    if (!branch) return null;
    const fromBranch = gh(["pr", "list", "--head", branch, "--state", "merged", "--json", "number,mergeCommit,mergedAt"]) ?? [];
    const first = fromBranch.filter((pull) => pull.mergeCommit?.oid && pull.mergedAt >= date).sort((a, b) => a.mergedAt.localeCompare(b.mergedAt))[0];
    return first ? { sha: first.mergeCommit.oid, pr: first.number } : null;
  };
  return (run) => {
    const key = `${run.commit} ${run.branch ?? ""}`;
    if (!answers.has(key)) answers.set(key, lookUp(run));
    const found = answers.get(key);
    // History commits are short; keep the squash commit the same length so the gate can compare them.
    return found ? { commit: found.sha.slice(0, run.commit.length), pr: found.pr } : null;
  };
}

/** True when tracked or new files differ from the commit, not counting the files the benchmark writes. */
function gitDirty() {
  try {
    const status = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
    const own = /benchmark\/bugbench\/(history\.jsonl|history\.svg|review\.json|results\/)/;
    return status.split("\n").some((line) => line.trim() && !own.test(line));
  } catch {
    return false;
  }
}

const pct = (found, total) => `${found}/${total}`;

function printPass(pass, metrics) {
  const lines = [
    `\n${pass}: recall ${pct(metrics.recall.found, metrics.recall.total)} (${Math.round(metrics.recall.rate * 100)}%)` +
      ` · precision ${metrics.precision === null ? "n/a" : `${Math.round(metrics.precision * 100)}%`} (${metrics.confirmedFindings - metrics.falsePositives}/${metrics.confirmedFindings})` +
      ` · false positives on clean ${metrics.falsePositivesClean}` +
      ` · $/confirmed ${metrics.dollarsPerConfirmed === null ? "n/a" : `$${metrics.dollarsPerConfirmed.toFixed(4)}`}` +
      ` · first confirmed ${metrics.minutesToFirstConfirmed === null ? "n/a" : `${metrics.minutesToFirstConfirmed} min`}`,
    `  by category:    ${Object.entries(metrics.recall.byCategory).map(([key, value]) => `${key} ${pct(value.found, value.total)}`).join(", ")}`,
    `  by interaction: ${Object.entries(metrics.recall.byInteraction).map(([key, value]) => `${key} ${pct(value.found, value.total)}`).join(", ")}`,
    `  found: ${metrics.found.join(", ") || "none"}`,
  ];
  if (metrics.suspectedOnly.length) lines.push(`  suspected only: ${metrics.suspectedOnly.join(", ")}`);
  const { toReview, unproven, ambiguous, symptoms } = metrics.detail;
  if (symptoms.length) {
    lines.push('  symptoms (labeled "symptomOf" in review.json; they count for recall):');
    for (const { finding, id } of symptoms) lines.push(`    ${finding.status.padEnd(9)} ${finding.route}  ${finding.title}  [${id}]`);
  }
  if (toReview.all.length || toReview.clean.length) {
    lines.push(`  findings to review (${metrics.pendingReview} pending in review.json):`);
    for (const finding of toReview.all) lines.push(`    all   ${finding.status.padEnd(9)} ${finding.route}  ${finding.title}`);
    for (const finding of toReview.clean) lines.push(`    clean ${finding.status.padEnd(9)} ${finding.route}  ${finding.title}`);
  }
  if (unproven.length) {
    lines.push("  unproven (the claim matches a planted bug, but the proof is about something else):");
    for (const { finding, claimed } of unproven) lines.push(`    ${finding.status.padEnd(9)} ${finding.route}  ${finding.title}  [${claimed.join(", ")}; proof: ${finding.evidence.summary}]`);
  }
  if (ambiguous.length) {
    lines.push("  ambiguous (one finding matches several bugs; tighten their evidence patterns):");
    for (const { finding, ids } of ambiguous) lines.push(`    ${finding.route}  ${finding.title}  [${ids.join(", ")}]`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

/** The crawler gate for CI: no regression on the bugs it finds today, no false positive on the clean build. */
function checkCrawler(metrics) {
  const expected = manifest.bugs.filter((bug) => bug.expect === "crawler").map((bug) => bug.id);
  const missed = expected.filter((id) => !metrics.found.includes(id));
  const extra = metrics.found.filter((id) => !expected.includes(id));
  const problems = [];
  if (missed.length) problems.push(`the crawler missed bugs it is expected to find: ${missed.join(", ")}`);
  if (metrics.falsePositivesClean > 0) problems.push(`the crawler reported ${metrics.falsePositivesClean} false positive(s) on the clean build; label real bugs in review.json or fix the detector`);
  if (extra.length) process.stdout.write(`\nThe crawler now also finds ${extra.join(", ")}. Set "expect": "crawler" for them in bugs.json.\n`);
  return problems;
}

/** Print the gate result. Returns the failures that count, which is none when a reason was given. */
function checkGate(result, pass, reason) {
  if (!result.baseline) {
    process.stdout.write(`  gate: no earlier commit to compare with\n`);
    return [];
  }
  const { runs, commit, landed, pr } = result.baseline;
  const against = `${runs} run${runs === 1 ? "" : "s"} at ${commit}${landed ? `, squash-merged as ${landed}${pr ? ` in #${pr}` : ""}` : ""}`;
  if (result.problems.length === 0) {
    process.stdout.write(`  gate: pass against ${against}\n`);
    return [];
  }
  for (const problem of result.problems) process.stdout.write(`  gate: ${problem}${reason ? " (accepted)" : ""}\n`);
  if (reason) {
    process.stdout.write(`  gate: accepted with the reason "${reason}"\n`);
    return [];
  }
  return result.problems.map((problem) => `${pass} gate: ${problem}. Pass --reason "<why>" to accept it.`);
}

/** The GitHub Actions run this process is part of, whose artifacts keep the run's results; null outside Actions. */
function actionsRun(env = process.env) {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: id } = env;
  return server && repository && id ? `${server}/${repository}/actions/runs/${id}` : null;
}

/** A history line from a pass's metrics. A rescore keeps the original line's run details. */
function historyEntry({ pass, metrics, allRun, date, original, rescored, args, version, commit, branch, dirty }) {
  const { detail, ...numbers } = metrics;
  const reason = args.reason ?? original?.reason;
  const onBranch = rescored ? original?.branch : branch;
  const run = rescored ? original?.run : actionsRun();
  return {
    date,
    version: original?.version ?? version,
    commit: rescored ? (original?.commit ?? null) : commit,
    ...(onBranch ? { branch: onBranch } : {}),
    ...(run ? { run } : {}),
    ...(rescored ? { rescored: new Date().toISOString(), dirty: original?.dirty ?? false } : { dirty }),
    manifest: MANIFEST_HASH,
    ...(reason ? { reason } : {}),
    pass,
    agent: allRun.summary.agent ?? null,
    budgetUsd: pass === "crawler" ? 0 : (original?.budgetUsd ?? args.budget),
    ...numbers,
  };
}

function readRuns(dir, pass) {
  return BUILDS.map((build) => JSON.parse(readFileSync(findingsPath(dir, pass, build.name), "utf8")));
}

const shownPath = (dir) => (path.relative(root, dir).startsWith("..") ? dir : path.relative(root, dir));

function saveHistory(args, changes) {
  if (!args.history || (changes.replace.size === 0 && changes.append.length === 0)) return;
  updateHistory(HISTORY_FILE, changes);
  writeHistoryChart(HISTORY_FILE, CHART_FILE);
}

/** Rescore every history line whose saved findings can be found, each in place. */
function rescoreAll(args, review) {
  const history = existsSync(HISTORY_FILE) ? readHistory(HISTORY_FILE) : [];
  const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
  const missing = [];
  const replace = new Map();
  const fmt = (line) => `recall ${line.recall.found}/${line.recall.total}, precision ${line.precision ?? "n/a"}, false positives on clean ${line.falsePositivesClean}`;
  history.forEach((line, index) => {
    const label = `line ${index + 1}: ${line.pass} at ${line.commit ?? "no commit"}, ${line.date}`;
    const dir = findSavedRun(line);
    if (!dir) {
      missing.push(label);
      return;
    }
    const [allRun, cleanRun] = readRuns(dir, line.pass);
    const failures = agentFailures(line.pass, [{ build: BUILDS[0].name, run: allRun }, { build: BUILDS[1].name, run: cleanRun }]);
    if (failures.length) {
      process.stdout.write(`  ${label}: not rescored, since its agent did not run (${failures.join("; ")})\n`);
      return;
    }
    const metrics = passMetrics(manifest, allRun, cleanRun, review);
    updateReview(review, metrics.detail.toReview.all, { build: "all", pass: line.pass, date: line.date });
    updateReview(review, metrics.detail.toReview.clean, { build: "clean", pass: line.pass, date: line.date });
    const entry = historyEntry({ pass: line.pass, metrics, allRun, date: line.date, original: line, rescored: true, args: { ...args, reason: undefined }, version });
    const before = fmt(line);
    const after = fmt(entry);
    process.stdout.write(`  ${label}: ${before === after ? `unchanged (${after})` : `${before} -> ${after}`}\n`);
    replace.set(index, entry);
  });
  saveHistory(args, { replace, append: [] });
  writeFileSync(REVIEW_FILE, `${JSON.stringify(review, null, 2)}\n`);
  process.stdout.write(`\nRescored ${replace.size} of ${history.length} history lines${args.history ? " in benchmark/bugbench/history.jsonl" : " (history not written: --no-history)"}.\n`);
  if (missing.length) {
    process.stdout.write(`No saved findings for ${missing.length} line${missing.length === 1 ? "" : "s"}, left as they were:\n`);
    for (const label of missing) process.stdout.write(`  ${label}\n`);
  }
}

/** Print the runs each pass at the current commit would be gated against. */
function printBaselines(passes) {
  const history = existsSync(HISTORY_FILE) ? readHistory(HISTORY_FILE) : [];
  const commit = gitCommit();
  const options = { isAncestor: gitAncestry(), landedAs: githubLanding() };
  process.stdout.write(`Baselines for a run at ${commit ?? "no commit"}:\n`);
  for (const pass of passes) {
    const baseline = baselineRuns(history, { pass, manifest: MANIFEST_HASH, commit }, options);
    if (!baseline) {
      process.stdout.write(`  ${pass}: no earlier commit to compare with\n`);
      continue;
    }
    const { window, commit: at, landed, pr } = baseline;
    const recalls = window.map((run) => run.recall.found).join(", ");
    process.stdout.write(`  ${pass}: ${window.length} run${window.length === 1 ? "" : "s"} at ${at}${landed ? `, squash-merged as ${landed}${pr ? ` in #${pr}` : ""}` : ""} (recall ${recalls} of ${window[0].recall.total})\n`);
  }
}

// The crawler pass, plus an AI pass per provider with a credential: an API key, or workload identity
// federation (see "CI" in benchmark/README.md). The CLI resolves credentials the same way.
async function defaultPasses() {
  const { hasAnthropicCredentials, hasOpenAICredentials } = await import("../../dist/agent/credentials.js");
  const passes = ["crawler"];
  if (hasAnthropicCredentials()) passes.push("anthropic");
  if (hasOpenAICredentials()) passes.push("openai");
  return passes;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const review = existsSync(REVIEW_FILE) ? JSON.parse(readFileSync(REVIEW_FILE, "utf8")) : {};
  if (args.baseline) return printBaselines(args.passes ?? ["crawler", "anthropic", "openai"]);
  if (args.rescoreAll) return rescoreAll(args, review);
  const rescoreDir = args.rescore ? resolveRun(args.rescore) : undefined;
  if (rescoreDir) {
    // Score every pass saved in the directory again, with the date of the original run.
    args.passes = ["crawler", "anthropic", "openai"];
  } else if (!existsSync(path.join(root, "dist", "cli", "index.js"))) throw new Error("Build first: npm run build");
  if (!args.passes) args.passes = await defaultPasses();
  const saved = rescoreDir ? readSummary(rescoreDir) : [];
  const date = saved[0]?.date ?? new Date().toISOString();
  const dir = path.resolve(rescoreDir ?? args.out ?? path.join(resultsRoot(), runName(date)));
  mkdirSync(dir, { recursive: true });
  const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
  const commit = gitCommit();
  const dirty = gitDirty();
  const branch = gitBranch();
  const isAncestor = gitAncestry();
  const landedAs = githubLanding();
  const history = existsSync(HISTORY_FILE) ? readHistory(HISTORY_FILE) : [];
  const summary = [];
  const replace = new Map();
  const append = [];
  let problems = [];
  // AI passes whose agent never ran: always an error, with or without --check.
  const broken = [];

  for (const pass of args.passes) {
    const costCap = args.budget / BUILDS.length;
    let allRun;
    let cleanRun;
    let original;
    let line = -1;
    if (rescoreDir) {
      if (!existsSync(findingsPath(dir, pass, "all")) || !existsSync(findingsPath(dir, pass, "clean"))) continue;
      [allRun, cleanRun] = readRuns(dir, pass);
      // The history line of this run is the one to replace, and its details are kept.
      const fromSummary = saved.find((item) => item.pass === pass);
      line = findLine(history, { date: fromSummary?.date ?? date, pass, commit: fromSummary?.commit });
      original = line >= 0 ? history[line] : fromSummary;
    } else {
      allRun = await runBuild(BUILDS[0], pass, dir, costCap);
      cleanRun = await runBuild(BUILDS[1], pass, dir, costCap);
    }
    // A saved run is checked too, since runs saved before this check have summary entries for passes
    // whose agent never ran. Its failure was reported when it ran, so a rescore only skips it.
    const failures = agentFailures(pass, [{ build: BUILDS[0].name, run: allRun }, { build: BUILDS[1].name, run: cleanRun }]);
    if (failures.length) {
      process.stdout.write(`\n${failures.join("\n")}\n  ${pass}: not scored and not added to the history, since its numbers would be the crawler's alone.\n`);
      if (!rescoreDir) broken.push(...failures);
      continue;
    }
    const metrics = passMetrics(manifest, allRun, cleanRun, review);
    updateReview(review, metrics.detail.toReview.all, { build: "all", pass, date });
    updateReview(review, metrics.detail.toReview.clean, { build: "clean", pass, date });
    printPass(pass, metrics);
    const entry = historyEntry({ pass, metrics, allRun, date, original, rescored: Boolean(rescoreDir), args, version, commit, branch, dirty });
    summary.push(entry);
    if (args.check && pass === "crawler") problems.push(...checkCrawler(metrics));
    if (!rescoreDir) problems.push(...checkGate(gate(history, entry, { isAncestor, landedAs }), pass, args.reason));
    if (line >= 0) {
      replace.set(line, entry);
      history[line] = entry;
    } else {
      append.push(entry);
      history.push(entry);
    }
  }
  saveHistory(args, { replace, append });

  writeFileSync(REVIEW_FILE, `${JSON.stringify(review, null, 2)}\n`);
  writeFileSync(path.join(dir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  const replaced = [...replace.keys()].map((index) => index + 1);
  const where = replaced.length ? `; replaced history line${replaced.length === 1 ? "" : "s"} ${replaced.join(", ")} in place` : "";
  process.stdout.write(`\nResults in ${shownPath(dir)}${args.history ? `; history in benchmark/bugbench/history.jsonl${where}` : ""}\n`);
  if (problems.length) {
    for (const problem of problems) process.stderr.write(`bench check failed: ${problem}\n`);
    if (args.check) process.exitCode = 1;
  }
  if (broken.length) {
    for (const failure of broken) process.stderr.write(`bench failed: ${failure}\n`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});
