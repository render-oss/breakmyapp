import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { changedFiles, jobsFor } from "../../.github/scripts/changes.mjs";

describe("CI change detection", () => {
  it("skips every job for docs, the site, and GitHub templates", () => {
    expect(jobsFor(["README.md", "CHANGELOG.md", "docs/architecture.md", "site/index.html", "benchmark/README.md", ".github/pull_request_template.md", ".github/workflows/bench-ai.yml", ".github/workflows/mcp-registry.yml"])).toEqual({
      test: false,
      browser: false,
      bench: false,
    });
    expect(jobsFor([])).toEqual({ test: false, browser: false, bench: false });
  });

  it("runs every job for source, dependencies, the benchmark app, and CI itself", () => {
    for (const file of ["src/agent/loop.ts", "package-lock.json", "tsconfig.json", "benchmark/bugbench/views.mjs", ".github/workflows/ci.yml", ".github/scripts/changes.mjs", "bin/breakmyapp.js"]) {
      expect(jobsFor([file]), file).toEqual({ test: true, browser: true, bench: true });
    }
  });

  it("runs a job when any file is one it depends on", () => {
    expect(jobsFor(["README.md", "src/cli/index.ts"])).toEqual({ test: true, browser: true, bench: true });
  });

  it("runs only the jobs a test or tooling change can affect", () => {
    expect(jobsFor(["test/unit/registry.test.ts"])).toEqual({ test: true, browser: false, bench: false });
    expect(jobsFor(["test/browser/agent.test.ts"])).toEqual({ test: true, browser: true, bench: false });
    expect(jobsFor(["fixtures/broken/server.mjs"])).toEqual({ test: true, browser: true, bench: false });
    expect(jobsFor(["telemetry/server.mjs", "action/body.mjs", "plugins/codex/plugin.json", ".claude-plugin/marketplace.json", "server.json"])).toEqual({ test: true, browser: true, bench: false });
  });

  it("runs only the bench job for a change to the benchmark's records", () => {
    // What the nightly record job's pull request changes (bench-ai.yml).
    expect(jobsFor(["benchmark/bugbench/history.jsonl", "benchmark/bugbench/history.svg", "benchmark/bugbench/review.json"])).toEqual({ test: false, browser: false, bench: true });
    expect(jobsFor(["benchmark/bugbench/bugs.json"])).toEqual({ test: true, browser: true, bench: true });
  });

  it("keeps the files that tests read out of the docs list", () => {
    // test/unit/telemetry-endpoint.test.ts and test/unit/plugins.test.ts read these.
    expect(jobsFor(["docs/telemetry.md"]).test).toBe(true);
    expect(jobsFor(["docs/EMPIRICAL_HYGIENE.md"]).test).toBe(true);
    expect(jobsFor(["AGENTS.md"]).test).toBe(true);
    expect(jobsFor(["plugins/codex/skills/breakmyapp-fix/SKILL.md"]).test).toBe(true);
  });

  it("runs every job when the changed files are unknown", () => {
    expect(jobsFor(undefined)).toEqual({ test: true, browser: true, bench: true });
    expect(changedFiles(undefined, "abc")).toBeUndefined();
    expect(changedFiles("0000000000000000000000000000000000000000", "abc")).toBeUndefined();
    expect(
      changedFiles("abc", "def", () => {
        throw new Error("bad revision");
      }),
    ).toBeUndefined();
  });

  it("diffs from the merge base", () => {
    const calls: string[][] = [];
    const files = changedFiles("base", "head", (args) => {
      calls.push(args);
      return "src/a.ts\nREADME.md\n";
    });
    expect(calls).toEqual([["diff", "--name-only", "base...head"]]);
    expect(files).toEqual(["src/a.ts", "README.md"]);
    // A real git call. HEAD against itself works in CI's single-commit checkout, where HEAD~1 is missing.
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    expect(changedFiles(head, head)).toEqual([]);
  });
});
