import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pendingRuns, unrecorded } from "../../.github/scripts/bench-history.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const RUN = (id: string) => `https://github.com/render-oss/breakmyapp/actions/runs/${id}`;

let dir: string;
beforeEach(() => {
  // The real path, as node gives the script's own URL: on macOS the temporary directory is a symlink.
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "bench-history-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const line = (date: string, pass: string, extra: Record<string, unknown> = {}) => ({ date, pass, commit: "7caa841", ...extra });

/**
 * Save a run the way the nightly job does: findings per build, and the summary bench.mjs wrote. An AI
 * pass's agent ran unless `agent` says otherwise.
 */
function saveRun(root: string, name: string, pass: string, summary: object[], agent = pass === "crawler" ? undefined : `${pass} model · 60 steps`) {
  const run = path.join(root, name);
  for (const build of ["all", "clean"]) {
    mkdirSync(path.join(run, `${pass}-${build}`, "latest"), { recursive: true });
    const findings = { summary: { startedAt: "2026-11-22T06:15:39.303Z", durationMs: 60_000, ...(agent ? { agent } : {}) }, findings: [] };
    writeFileSync(path.join(run, `${pass}-${build}`, "latest", "findings.json"), JSON.stringify(findings));
  }
  writeFileSync(path.join(run, "summary.json"), JSON.stringify(summary));
  return run;
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * A checkout of the bench tooling with its own history, review file, and origin, so the script runs
 * as in the record job without touching this repository's records.
 */
function checkout(history: object[]) {
  const root = path.join(dir, "checkout");
  const bench = path.join(root, "benchmark", "bugbench");
  mkdirSync(bench, { recursive: true });
  for (const file of readdirSync(path.join(repo, "benchmark", "bugbench"))) {
    if (file.endsWith(".mjs") || file === "bugs.json") cpSync(path.join(repo, "benchmark", "bugbench", file), path.join(bench, file));
  }
  cpSync(path.join(repo, ".github", "scripts", "bench-history.mjs"), path.join(root, ".github", "scripts", "bench-history.mjs"));
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.5.0" }));
  writeFileSync(path.join(bench, "review.json"), "{}\n");
  writeFileSync(path.join(bench, "history.jsonl"), history.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  const origin = path.join(dir, "origin.git");
  git(dir, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(dir, "init", "--quiet", "--initial-branch=main", root);
  git(root, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "add", ".");
  git(root, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "main");
  git(root, "remote", "add", "origin", origin);
  git(root, "push", "--quiet", "origin", "main");
  return root;
}

const readHistory = (root: string) =>
  readFileSync(path.join(root, "benchmark", "bugbench", "history.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((text) => JSON.parse(text));

function record(root: string, runs: string) {
  const output = path.join(dir, "github-output");
  writeFileSync(output, "");
  const log = execFileSync(process.execPath, [path.join(root, ".github", "scripts", "bench-history.mjs"), runs], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_RUN_ID: "", GITHUB_REPOSITORY: "", GITHUB_SERVER_URL: "" },
  });
  return { log, output: readFileSync(output, "utf8") };
}

describe("bench history on main", () => {
  it("lists the workflow runs whose lines the branch holds and main lacks", () => {
    const main = [line("d1", "crawler")];
    const branch = [line("d1", "crawler"), line("d2", "crawler", { run: RUN("11") }), line("d2", "openai", { run: RUN("11") }), line("d3", "crawler", { run: RUN("12") })];
    expect(pendingRuns(branch, main)).toEqual(["11", "12"]);
    expect(pendingRuns([line("d1", "crawler")], main)).toEqual([]);
    expect(() => pendingRuns([line("d4", "crawler")], main)).toThrow(/names no workflow run/);
  });

  it("scores only runs without history lines, oldest first, and refuses a half-recorded one", () => {
    const summaries: Record<string, object[]> = {
      "/r/2026-11-22T06-15-39-303Z": [line("2026-11-22T06:15:39.303Z", "crawler")],
      "/r/2026-11-21T06-15-23-709Z": [line("2026-11-21T06:15:23.709Z", "crawler")],
      "/r/2026-11-20T06-17-18-710Z": [line("2026-11-20T06:17:18.710Z", "crawler")],
      "/r/2026-11-19T06-23-07-283Z": [],
    };
    const history = [line("2026-11-20T06:17:18.710Z", "crawler")];
    const summary = (run: string) => summaries[run];
    expect(unrecorded(Object.keys(summaries), history, summary)).toEqual(["/r/2026-11-21T06-15-23-709Z", "/r/2026-11-22T06-15-39-303Z"]);
    summaries["/r/2026-11-20T06-17-18-710Z"].push(line("2026-11-20T06:17:18.710Z", "openai"));
    expect(() => unrecorded(Object.keys(summaries), history, summary)).toThrow(/with and without history lines/);
  });

  it("appends a line per new pass through bench.mjs --rescore, keeps the run, and leaves recorded lines alone", () => {
    const kept = { ...line("2026-11-20T06:17:18.710Z", "crawler"), recall: { found: 26, total: 30 } };
    const root = checkout([kept]);
    const runs = path.join(dir, "runs");
    // Tonight's run, the run before it (already on main), and an openai pass whose agent failed.
    saveRun(path.join(runs, "44992861929"), "2026-11-22T06-15-39-592Z", "crawler", [line("2026-11-22T06:15:39.592Z", "crawler", { branch: "main", dirty: false, run: RUN("44992861929") })]);
    saveRun(path.join(runs, "44992861929"), "2026-11-22T06-15-47-142Z", "openai", []);
    saveRun(path.join(runs, "44686651194"), "2026-11-20T06-17-18-710Z", "crawler", [line("2026-11-20T06:17:18.710Z", "crawler")]);
    const before = readFileSync(path.join(root, "benchmark", "bugbench", "history.jsonl"), "utf8").split("\n")[0];

    const { log, output } = record(root, runs);

    const history = readHistory(root);
    expect(history).toHaveLength(2);
    expect(readFileSync(path.join(root, "benchmark", "bugbench", "history.jsonl"), "utf8").split("\n")[0]).toBe(before);
    expect(history[1]).toMatchObject({ date: "2026-11-22T06:15:39.592Z", pass: "crawler", commit: "7caa841", branch: "main", run: RUN("44992861929"), recall: { found: 0 } });
    expect(history[1].rescored).toEqual(expect.any(String));
    expect(log).toContain("Added 1 history line from 1 results directory.");
    expect(output).toBe("runs=44992861929\n");
    // Recording again finds nothing new and changes nothing.
    expect(record(root, runs).log).toContain("Added 0 history lines from 0 results directories.");
    expect(readHistory(root)).toEqual(history);
  });

  it("does not score a saved AI pass whose agent failed, even one the old bench.mjs gave a summary entry", () => {
    const root = checkout([]);
    const runs = path.join(dir, "runs");
    // As in run 43337326771: the crawler ran, and the openai agent was refused its credentials.
    const date = "2026-11-13T00:28:53.174Z";
    saveRun(runs, "2026-11-13T00-28-53-174Z", "crawler", [line(date, "crawler"), line(date, "openai")]);
    saveRun(runs, "2026-11-13T00-28-53-174Z", "openai", [line(date, "crawler"), line(date, "openai")], "openai model · failed: 401 invalid_grant");
    // As in run 43816558553: no summary entry, since the nightly job had already refused to score it.
    saveRun(runs, "2026-11-16T06-25-19-480Z", "openai", [], "openai model · failed: 429 You have no credits remaining.");

    const { log } = record(root, runs);

    expect(log).toContain("openai: the agent stopped on the all build: 401 invalid_grant");
    expect(log).toContain("openai: not scored and not added to the history");
    expect(readHistory(root).map((entry) => `${entry.date} ${entry.pass}`)).toEqual([`${date} crawler`]);
  });

  it("leaves a history line alone in --rescore-all when its saved agent failed", () => {
    const date = "2026-11-13T00:28:53.174Z";
    const root = checkout([line(date, "openai", { recall: { found: 18, total: 30 } })]);
    const runs = path.join(dir, "runs");
    saveRun(runs, "2026-11-13T00-28-53-174Z", "openai", [line(date, "openai")], "openai model · failed: 401 invalid_grant");
    const before = readFileSync(path.join(root, "benchmark", "bugbench", "history.jsonl"), "utf8");

    const log = execFileSync(process.execPath, [path.join(root, "benchmark", "bugbench", "bench.mjs"), "--rescore-all"], { cwd: root, encoding: "utf8", env: { ...process.env, BUGBENCH_RESULTS_DIR: runs } });

    expect(log).toContain(`line 1: openai at 7caa841, ${date}: not rescored, since its agent did not run (openai: the agent stopped on the all build: 401 invalid_grant`);
    expect(log).toContain("Rescored 0 of 1 history lines");
    expect(readFileSync(path.join(root, "benchmark", "bugbench", "history.jsonl"), "utf8")).toBe(before);
  });

  it("scores again the runs still waiting on the bench-history branch", () => {
    const root = checkout([]);
    const runs = path.join(dir, "runs");
    saveRun(path.join(runs, "44874610566"), "2026-11-21T06-15-23-709Z", "crawler", [line("2026-11-21T06:15:23.709Z", "crawler", { run: RUN("44874610566") })]);
    saveRun(path.join(runs, "44992861929"), "2026-11-22T06-15-39-592Z", "crawler", [line("2026-11-22T06:15:39.592Z", "crawler", { run: RUN("44992861929") })]);
    // Last night's line is on the branch and not on main. Its run's results are already downloaded,
    // so the script does not ask gh for them.
    const commit = (...args: string[]) => git(root, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args);
    git(root, "checkout", "--quiet", "-b", "bench-history");
    writeFileSync(path.join(root, "benchmark", "bugbench", "history.jsonl"), `${JSON.stringify(line("2026-11-21T06:15:23.709Z", "crawler", { run: RUN("44874610566") }))}\n`);
    commit("commit", "--quiet", "-am", "branch");
    git(root, "push", "--quiet", "origin", "bench-history");
    git(root, "checkout", "--quiet", "main");

    const { output } = record(root, runs);

    expect(readHistory(root).map((entry) => entry.date)).toEqual(["2026-11-21T06:15:23.709Z", "2026-11-22T06:15:39.592Z"]);
    expect(output).toBe("runs=44874610566 44992861929\n");
  });
});
