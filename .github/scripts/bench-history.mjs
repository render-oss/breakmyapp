// Adds the history lines of benchmark runs saved in a directory to benchmark/bugbench/history.jsonl,
// through the bench tooling. bench-ai.yml runs it in the `record` job after every nightly run.
//
//   node .github/scripts/bench-history.mjs <dir>
//
// <dir> holds downloaded `bugbench-ai-results-*` artifacts. Every results directory under it (one
// with a summary.json) is scored with `bench.mjs --rescore`, oldest first, which appends a line per
// pass and adds new findings to review.json as pending. A directory whose runs already have history
// lines is skipped, so a line on main is never rewritten.
//
// The record job keeps one pull request open, from the bench-history branch, and rebuilds that
// branch from main every night. The lines it holds that main lacks name the workflow runs they came
// from (`run`), so this script downloads those runs' artifacts again and scores them on top of main
// with tonight's. A run whose artifacts GitHub has deleted (after 90 days) fails the job.
//
// Prints `runs=<ids>` (the workflow runs recorded, space-separated) to $GITHUB_OUTPUT.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readSummary, sameRun } from "../../benchmark/bugbench/results.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const HISTORY = "benchmark/bugbench/history.jsonl";
export const BRANCH = "bench-history";

const parse = (text) => text.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));

/** The workflow run ID in a history line's `run` URL, or null. */
export function runId(line) {
  return /\/actions\/runs\/(\d+)$/.exec(line.run ?? "")?.[1] ?? null;
}

/**
 * The workflow runs whose lines the branch holds and main does not, in the branch's order. Throws
 * for such a line without a `run`, since its saved findings could not be found again.
 */
export function pendingRuns(branchHistory, mainHistory) {
  const ids = [];
  for (const line of branchHistory) {
    if (mainHistory.some((other) => sameRun(other, line))) continue;
    const id = runId(line);
    if (!id) throw new Error(`The ${BRANCH} branch has a ${line.pass} line from ${line.date} that main lacks and that names no workflow run.`);
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Every directory under dir that holds a summary.json: one benchmark run each. */
export function runDirs(dir) {
  const found = [];
  for (const name of readdirSync(dir)) {
    const child = path.join(dir, name);
    if (!statSync(child).isDirectory()) continue;
    if (existsSync(path.join(child, "summary.json"))) found.push(child);
    else found.push(...runDirs(child));
  }
  return found;
}

/**
 * The run directories none of whose passes has a history line yet, oldest first. Their names are
 * run dates (results.mjs runName), so they sort by time. A directory with some passes recorded and
 * some not throws: rescoring it would rewrite the recorded lines.
 */
export function unrecorded(dirs, history, summary = readSummary) {
  return dirs
    .filter((dir) => {
      const recorded = summary(dir).map((entry) => history.some((line) => sameRun(line, entry)));
      if (recorded.includes(true) && recorded.includes(false)) throw new Error(`${dir} has passes with and without history lines, and rescoring it would rewrite the recorded ones. Record the others by hand.`);
      return recorded.includes(false);
    })
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
}

function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

/** The history on the bench-history branch, or [] when the branch does not exist. */
function branchHistory() {
  const { status } = spawnSync("git", ["ls-remote", "--exit-code", "--heads", "origin", BRANCH], { cwd: root, stdio: "ignore" });
  if (status === 2) return [];
  if (status !== 0) throw new Error(`git ls-remote origin ${BRANCH} failed with status ${status}.`);
  git(["fetch", "--no-tags", "--depth=1", "origin", `+refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}`]);
  return parse(git(["show", `refs/remotes/origin/${BRANCH}:${HISTORY}`]));
}

function main() {
  const dir = process.argv[2];
  if (!dir) throw new Error("Usage: node .github/scripts/bench-history.mjs <dir>");
  const history = parse(readFileSync(path.join(root, HISTORY), "utf8"));
  for (const id of pendingRuns(branchHistory(), history)) {
    const into = path.join(dir, id);
    if (existsSync(into)) continue;
    process.stdout.write(`Downloading the results of run ${id}, still waiting on the ${BRANCH} branch.\n`);
    execFileSync("gh", ["run", "download", id, "--pattern", "bugbench-ai-results*", "--dir", into], { cwd: root, stdio: "inherit" });
  }
  const dirs = unrecorded(runDirs(dir), history);
  for (const run of dirs) {
    process.stdout.write(`\nScoring ${path.relative(dir, run)}\n`);
    execFileSync(process.execPath, [path.join(root, "benchmark/bugbench/bench.mjs"), "--rescore", run], { cwd: root, stdio: "inherit" });
  }
  const after = parse(readFileSync(path.join(root, HISTORY), "utf8"));
  const runs = [...new Set(after.slice(history.length).map(runId).filter(Boolean))];
  process.stdout.write(`\nAdded ${after.length - history.length} history line${after.length - history.length === 1 ? "" : "s"} from ${dirs.length} results director${dirs.length === 1 ? "y" : "ies"}.\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `runs=${runs.join(" ")}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
