// Where benchmark runs save their findings, and how a history line finds them again.
//
// Runs are saved outside the checkout by default, in $BUGBENCH_RESULTS_DIR or
// ~/.cache/breakmyapp/bugbench/results (under $XDG_CACHE_HOME when it is set), one directory per
// run named after its date. Every checkout and worktree of the repository shares that directory,
// so the findings behind a history line outlive the worktree that ran it and can be rescored after
// review labels change. Older runs were saved in benchmark/bugbench/results/ in each checkout, so
// that directory is searched too.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The shared directory new runs are saved in. */
export function resultsRoot(env = process.env) {
  if (env.BUGBENCH_RESULTS_DIR) return path.resolve(env.BUGBENCH_RESULTS_DIR);
  const cache = env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(cache, "breakmyapp", "bugbench", "results");
}

/** The directories searched for saved runs: the shared one first, then this checkout's old one. */
export function searchRoots(env = process.env) {
  return [...new Set([resultsRoot(env), path.join(here, "results")])];
}

/** A run's directory name: its ISO date with ":" and "." replaced, so it is a valid file name. */
export function runName(date) {
  return date.replace(/[:.]/g, "-");
}

/** The saved findings of one pass and build in a run directory. */
export function findingsPath(dir, pass, build) {
  return path.join(dir, `${pass}-${build}`, "latest", "findings.json");
}

function hasFindings(dir, pass) {
  return existsSync(findingsPath(dir, pass, "all")) && existsSync(findingsPath(dir, pass, "clean"));
}

/** The entries of a run directory's summary.json, or [] when it has none. */
export function readSummary(dir) {
  const file = path.join(dir, "summary.json");
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}

const isDir = (file) => {
  try {
    return statSync(file).isDirectory();
  } catch {
    return false;
  }
};

/**
 * The run directory for --rescore: an existing directory as given, or a run's date in either form
 * (2026-11-09T00:48:37.393Z or 2026-11-09T00-48-37-393Z) looked up in the search roots.
 */
export function resolveRun(target, roots = searchRoots()) {
  if (isDir(target)) return path.resolve(target);
  const tried = roots.map((root) => path.join(root, runName(target)));
  const found = tried.find(isDir);
  if (found) return found;
  throw new Error(`No results directory ${target}. Looked in:\n${tried.map((dir) => `  ${dir}`).join("\n")}`);
}

/** True when two history lines are the same run of the same pass. */
export function sameRun(a, b) {
  return a.date === b.date && a.pass === b.pass && (a.commit ?? null) === (b.commit ?? null);
}

/**
 * The index of the history line for a run's pass, or -1. Without a commit, the date and pass must
 * name exactly one line.
 */
export function findLine(history, { date, pass, commit }) {
  if (commit !== undefined) return history.findIndex((line) => sameRun(line, { date, pass, commit }));
  const matches = history.flatMap((line, index) => (line.date === date && line.pass === pass ? [index] : []));
  return matches.length === 1 ? matches[0] : -1;
}

/**
 * The run directory that holds the findings behind a history line, or null. A directory named after
 * the line's date is tried first; a directory saved with --out under a search root is found by its
 * summary.json. A directory whose summary.json gives that pass another commit holds another run.
 */
export function findSavedRun(line, roots = searchRoots()) {
  const fits = (dir) => {
    if (!hasFindings(dir, line.pass)) return false;
    const saved = readSummary(dir).find((item) => item.pass === line.pass);
    if (!saved) return true;
    return saved.date === line.date && (saved.commit ?? null) === (line.commit ?? null);
  };
  for (const root of roots) {
    const named = path.join(root, runName(line.date));
    if (isDir(named) && fits(named)) return named;
  }
  for (const root of roots) {
    if (!isDir(root)) continue;
    for (const name of readdirSync(root)) {
      const dir = path.join(root, name);
      if (!isDir(dir) || !readSummary(dir).some((item) => sameRun(item, line))) continue;
      if (fits(dir)) return dir;
    }
  }
  return null;
}

/**
 * Write history lines: replace maps an index (as readHistory counts lines) to its new entry, and
 * append adds entries at the end. Every other line keeps its exact text, so a rescore changes only
 * the lines it rescored and merges with other branches' edits to the file.
 */
export function updateHistory(file, { replace = new Map(), append = [] }) {
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line.trim()) : [];
  for (const [index, entry] of replace) lines[index] = JSON.stringify(entry);
  lines.push(...append.map((entry) => JSON.stringify(entry)));
  writeFileSync(file, lines.map((line) => `${line}\n`).join(""));
}
