import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { changedFiles, jobsFor } from "../../.github/scripts/changes.mjs";

describe("CI change detection", () => {
  it("skips every job for docs, builder snapshots, the site, and GitHub templates", () => {
    expect(jobsFor(["README.md", "CHANGELOG.md", "docs/architecture.md", "docs/render.md", "workflows/render/README.md", "site/index.html", "benchmark/README.md", "benchmark/prompt-rich.md", "benchmark/apps/codex/app.json", "benchmark/apps-rich/codex/app.json", ".github/pull_request_template.md", ".github/workflows/bench-ai.yml", ".github/workflows/release.yml", ".github/workflows/sandbox-image.yml"])).toEqual({
      test: false,
      browser: false,
      bench: false,
    });
    expect(jobsFor([])).toEqual({ test: false, browser: false, bench: false });
  });

  it("runs every job for engine-dependent source, dependencies, the benchmark app, and CI itself", () => {
    for (const file of ["src/browser/session.ts", "src/detectors/index.ts", "src/agent/loop.ts", "src/fix/headless.ts", "src/fix/sources.ts", "src/findings/proof.ts", "package-lock.json", "tsconfig.json", "benchmark/bugbench/views.mjs", ".github/workflows/ci.yml", ".github/scripts/changes.mjs", "bin/breakmyapp.js"]) {
      expect(jobsFor([file]), file).toEqual({ test: true, browser: true, bench: true });
    }
  });

  it("runs a job when any file is one it depends on", () => {
    expect(jobsFor(["README.md", "src/cli/index.ts"])).toEqual({ test: true, browser: true, bench: true });
  });

  it("skips Firefox and WebKit for engine-independent source and tooling while keeping Chromium and unit tests", () => {
    for (const file of ["src/agent/pricing.ts", "src/fix/prompt.ts", "src/findings/redact.ts", "src/core/brief.ts", "src/explorer/diff.ts", "src/report/html.ts"]) {
      expect(jobsFor([file]), file).toEqual({ test: true, browser: false, bench: true });
    }
    expect(jobsFor(["telemetry/server.mjs", "action/body.mjs", "plugins/codex/plugin.json", ".claude-plugin/marketplace.json", "server.json", "workflows/render/src/index.ts", "docker/sandbox/Dockerfile"])).toEqual({
      test: true,
      browser: false,
      bench: false,
    });
    expect(jobsFor(["src/sandbox/render.ts"])).toEqual({
      test: true,
      browser: false,
      bench: true,
    });
  });

  it("runs only the jobs a test or fixture change can affect", () => {
    expect(jobsFor(["test/unit/registry.test.ts"])).toEqual({ test: true, browser: false, bench: false });
    expect(jobsFor(["test/browser/agent.test.ts"])).toEqual({ test: true, browser: true, bench: false });
    expect(jobsFor(["fixtures/broken/server.mjs"])).toEqual({ test: true, browser: true, bench: false });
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

  it("diffs from the merge base without collapsing renames into ignored paths", () => {
    const calls: string[][] = [];
    const files = changedFiles("base", "head", (args) => {
      calls.push(args);
      return "src/a.ts\0README.md\0";
    });
    expect(calls).toEqual([["diff", "--no-renames", "--name-only", "-z", "base...head"]]);
    expect(files).toEqual(["src/a.ts", "README.md"]);
    // A real git call. HEAD against itself works in CI's single-commit checkout, where HEAD~1 is missing.
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    expect(changedFiles(head, head)).toEqual([]);

    // Moving a source file into an ignored directory must still trigger every CI job.
    const repo = mkdtempSync(path.join(os.tmpdir(), "bma-ci-changes-"));
    try {
      const runGit = (args: string[]) =>
        execFileSync("git", args, {
          cwd: repo,
          encoding: "utf8",
          env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
        });
      runGit(["init", "-q"]);
      mkdirSync(path.join(repo, "src"), { recursive: true });
      writeFileSync(path.join(repo, "src", "api.ts"), "export const ok = true;\n");
      runGit(["add", "src/api.ts"]);
      runGit(["commit", "--no-gpg-sign", "-q", "-m", "initial"]);
      const base = runGit(["rev-parse", "HEAD"]).trim();
      mkdirSync(path.join(repo, "benchmark", "apps-rich", "codex", "src"), { recursive: true });
      runGit(["mv", "src/api.ts", "benchmark/apps-rich/codex/src/api.ts"]);
      runGit(["commit", "--no-gpg-sign", "-q", "-m", "move into ignored dir"]);
      const movedHead = runGit(["rev-parse", "HEAD"]).trim();
      const changed = changedFiles(base, movedHead, (args) => runGit(args));
      expect(changed).toEqual(["benchmark/apps-rich/codex/src/api.ts", "src/api.ts"]);
      expect(jobsFor(changed)).toEqual({ test: true, browser: true, bench: true });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
