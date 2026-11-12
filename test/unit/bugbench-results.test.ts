import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error The benchmark is plain JavaScript without type declarations.
import { findLine, findSavedRun, resolveRun, resultsRoot, runName, updateHistory } from "../../benchmark/bugbench/results.mjs";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bugbench-results-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Save a run the way bench.mjs does: findings per pass and build, and a summary. */
function saveRun(root: string, name: string, passes: string[], summary?: { date: string; pass: string; commit: string }[]) {
  const run = path.join(root, name);
  for (const pass of passes) {
    for (const build of ["all", "clean"]) {
      mkdirSync(path.join(run, `${pass}-${build}`, "latest"), { recursive: true });
      writeFileSync(path.join(run, `${pass}-${build}`, "latest", "findings.json"), "{}");
    }
  }
  if (summary) writeFileSync(path.join(run, "summary.json"), JSON.stringify(summary));
  return run;
}

describe("bugbench results", () => {
  it("saves runs outside the checkout by default", () => {
    expect(resultsRoot({ BUGBENCH_RESULTS_DIR: "/tmp/bb" })).toBe(path.resolve("/tmp/bb"));
    expect(resultsRoot({ XDG_CACHE_HOME: "/cache" })).toBe(path.join("/cache", "breakmyapp", "bugbench", "results"));
    expect(resultsRoot({})).toBe(path.join(os.homedir(), ".cache", "breakmyapp", "bugbench", "results"));
    expect(runName("2026-11-09T00:48:37.393Z")).toBe("2026-11-09T00-48-37-393Z");
  });

  it("resolves --rescore from a directory or a run date", () => {
    const run = saveRun(dir, "2026-11-09T00-48-37-393Z", ["openai"]);
    expect(resolveRun(run, [dir])).toBe(run);
    expect(resolveRun("2026-11-09T00:48:37.393Z", [path.join(dir, "missing"), dir])).toBe(run);
    expect(resolveRun("2026-11-09T00-48-37-393Z", [dir])).toBe(run);
    expect(() => resolveRun("2026-01-01T00:00:00.000Z", [dir])).toThrow(/No results directory/);
  });

  it("finds the saved findings behind a history line", () => {
    const date = "2026-11-09T00:48:37.393Z";
    const line = { date, pass: "openai", commit: "aaa" };
    const named = saveRun(dir, runName(date), ["openai"], [line]);
    expect(findSavedRun(line, [dir])).toBe(named);
    // A pass the run did not save, or a line of another commit at the same date, has no findings here.
    expect(findSavedRun({ ...line, pass: "anthropic" }, [dir])).toBeNull();
    expect(findSavedRun({ ...line, commit: "bbb" }, [dir])).toBeNull();
    // A run saved with --out under a search root is found by its summary.
    const other = saveRun(dir, "s40-run1", ["openai"], [{ ...line, commit: "bbb" }]);
    expect(findSavedRun({ ...line, commit: "bbb" }, [dir])).toBe(other);
  });

  it("finds a run's history line, and needs a commit when the date and pass are not unique", () => {
    const history = [
      { date: "d1", pass: "openai", commit: "aaa" },
      { date: "d1", pass: "openai", commit: "bbb" },
      { date: "d2", pass: "openai", commit: "aaa" },
    ];
    expect(findLine(history, { date: "d1", pass: "openai", commit: "bbb" })).toBe(1);
    expect(findLine(history, { date: "d1", pass: "openai" })).toBe(-1);
    expect(findLine(history, { date: "d2", pass: "openai" })).toBe(2);
    expect(findLine(history, { date: "d3", pass: "openai", commit: "aaa" })).toBe(-1);
  });

  it("replaces history lines in place and keeps the text of the others", () => {
    const file = path.join(dir, "history.jsonl");
    writeFileSync(file, '{"n": 1}\n{"n":2}\n\n{"n": 3}\n');
    updateHistory(file, { replace: new Map([[1, { n: 20 }]]), append: [{ n: 4 }] });
    expect(readFileSync(file, "utf8")).toBe('{"n": 1}\n{"n":20}\n{"n": 3}\n{"n":4}\n');
  });
});
