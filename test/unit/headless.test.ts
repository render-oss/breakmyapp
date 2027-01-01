import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Finding } from "../../src/core/types.js";
import { findingSchema } from "../../src/findings/schema.js";
import type { VerifyResult } from "../../src/findings/verify.js";
import { agySettingsJson, branchName, compareLink, headlessArgs, headlessPrompt, pullRequestBody, runHeadlessFixes, summaryLine, treeProblem, type HeadlessOptions } from "../../src/fix/headless.js";
import { defaultAgent, defaultHeadlessAgent } from "../../src/fix/launch.js";
import type { FixContext } from "../../src/fix/prompt.js";
import { lastAgent, rememberAgent } from "../../src/fix/remember.js";

function finding(overrides: Partial<Finding> = {}): Finding {
  return findingSchema.parse({
    id: "BMA-0001",
    title: "The pricing page shows NaN",
    category: "form",
    severity: "high",
    confidence: "high",
    status: "confirmed",
    url: "http://localhost:3000/pricing",
    route: "/pricing",
    browser: "chromium",
    viewport: "desktop",
    description: "d",
    expected: "A price.",
    actual: 'The page shows "NaN".',
    steps: [{ kind: "navigate", url: "http://localhost:3000/pricing", description: "/pricing" }],
    evidence: { console: [], network: [], summary: "s" },
    timestamp: new Date().toISOString(),
    reproduction: { attempted: true, succeeded: true, note: "ok" },
    assertion: { kind: "visible_text", value: "NaN" },
    signature: "content:/pricing:broken:NaN",
    ...overrides,
  });
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A project with one commit, a run folder that git ignores, and a bare repository as its remote. */
function project(): { dir: string; remote: string; ctx: FixContext } {
  const base = mkdtempSync(path.join(os.tmpdir(), "bma-headless-"));
  const remote = path.join(base, "remote.git");
  const dir = path.join(base, "app");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(path.join(dir, "price.txt"), "NaN\n");
  writeFileSync(path.join(dir, ".gitignore"), "breakmyapp-results/\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "remote", "add", "origin", remote);
  const runDir = path.join(dir, "breakmyapp-results", "2026-11-14_12-00-00");
  return { dir, remote, ctx: { projectDir: dir, runDir, runId: "2026-11-14_12-00-00" } };
}

/** An agent that runs `script` with node in the project folder, and a verify that reads price.txt. */
function options(script: string, overrides: Partial<HeadlessOptions> = {}): HeadlessOptions & { logs: string[] } {
  const logs: string[] = [];
  return {
    agent: "claude",
    timeoutMinutes: 1,
    verify: {},
    remote: "origin",
    command: { file: process.execPath, args: () => ["-e", script] },
    verifyFinding: async (_finding, runDir): Promise<VerifyResult> => {
      const price = readFileSync(path.join(path.dirname(path.dirname(runDir)), "price.txt"), "utf8");
      return price.includes("NaN") ? { status: "still_failing", exitCode: 1, message: "The bug still shows." } as VerifyResult : ({ status: "fixed", exitCode: 0, message: "Fixed: the check no longer holds." } as VerifyResult);
    },
    log: (message) => logs.push(message),
    logs,
    ...overrides,
  };
}

describe("headless pieces", () => {
  it("names one branch per finding", () => {
    expect(branchName("BMA-0012")).toBe("breakmyapp/fix-bma-0012");
  });

  it("runs claude with edits accepted and only verify in the shell, codex in full auto, and agy on gemini-4-neon-high", () => {
    expect(headlessArgs("claude", "p")).toEqual({
      file: "claude",
      args: [
        "-p",
        "p",
        "--permission-mode",
        "acceptEdits",
        "--allowedTools",
        "Bash(npx breakmyapp verify:*),Bash(breakmyapp verify:*),Bash(bunx breakmyapp verify:*),Bash(pnpm dlx breakmyapp verify:*)",
      ],
    });
    expect(headlessArgs("codex", "p")).toEqual({ file: "codex", args: ["exec", "--full-auto", "p"] });
    const emptyHome = mkdtempSync(path.join(os.tmpdir(), "bma-agy-home-"));
    expect(headlessArgs("agy", "p", { HOME: emptyHome })).toEqual({
      file: "agy",
      args: [
        "-p",
        "p",
        "--model",
        "gemini-4-neon-high",
        "--mode",
        "accept-edits",
        "--settings",
        '{"permissions":{"allow":["command(npx breakmyapp verify)","command(breakmyapp verify)","command(bunx breakmyapp verify)","command(pnpm dlx breakmyapp verify)"]}}',
      ],
    });
  });

  it("preserves existing agy Global permission rules and rejects invalid settings JSON", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "bma-agy-settings-"));
    const settingsDir = path.join(home, ".gemini", "antigravity-cli");
    mkdirSync(settingsDir, { recursive: true });
    const file = path.join(settingsDir, "settings.json");
    writeFileSync(
      file,
      JSON.stringify({
        permissions: {
          deny: ["command(rm -rf)", "write_file(.env)"],
          ask: ["command(git push)"],
          allow: ["command(npm test)", "command(npx breakmyapp verify)"],
        },
      }),
    );
    expect(JSON.parse(agySettingsJson({ HOME: home }))).toEqual({
      permissions: {
        deny: ["command(rm -rf)", "write_file(.env)"],
        ask: ["command(git push)"],
        allow: [
          "command(npm test)",
          "command(npx breakmyapp verify)",
          "command(breakmyapp verify)",
          "command(bunx breakmyapp verify)",
          "command(pnpm dlx breakmyapp verify)",
        ],
      },
    });
    writeFileSync(file, JSON.stringify({ permissions: "bad" }));
    expect(JSON.parse(agySettingsJson({ USERPROFILE: home }))).toEqual({
      permissions: {
        allow: [
          "command(npx breakmyapp verify)",
          "command(breakmyapp verify)",
          "command(bunx breakmyapp verify)",
          "command(pnpm dlx breakmyapp verify)",
        ],
      },
    });
    writeFileSync(file, JSON.stringify({ permissions: { allow: "bad", deny: ["command(sudo)"] } }));
    expect(JSON.parse(agySettingsJson({ HOME: home }))).toEqual({
      permissions: {
        deny: ["command(sudo)"],
        allow: [
          "command(npx breakmyapp verify)",
          "command(breakmyapp verify)",
          "command(bunx breakmyapp verify)",
          "command(pnpm dlx breakmyapp verify)",
        ],
      },
    });
    writeFileSync(file, "{invalid json");
    expect(() => agySettingsJson({ HOME: home })).toThrow(/Invalid JSON/);
  });

  it("tells the agent not to commit or switch branches", () => {
    const ctx: FixContext = { projectDir: "/w", runDir: "/w/breakmyapp-results/r1", runId: "r1" };
    const prompt = headlessPrompt(finding(), ctx, "/w/breakmyapp-results/r1/fixes/BMA-0001.md");
    expect(prompt.split("\n")).toEqual([
      "Fix BreakMyApp finding BMA-0001: The pricing page shows NaN.",
      "Read breakmyapp-results/r1/fixes/BMA-0001.md, make the smallest fix, then run `npx breakmyapp verify BMA-0001 --run r1` until it exits 0.",
      "No one will answer questions. Do not commit, push, or switch branches: BreakMyApp does that after it verifies the fix.",
    ]);
  });

  it("links to a new pull request on GitHub, and to nothing elsewhere", () => {
    expect(compareLink("git@github.com:render-oss/breakmyapp.git", "main", "breakmyapp/fix-bma-0001")).toBe(
      "https://github.com/render-oss/breakmyapp/compare/main...breakmyapp%2Ffix-bma-0001?expand=1",
    );
    expect(compareLink("https://github.com/acme/app", "main", "b")).toBe("https://github.com/acme/app/compare/main...b?expand=1");
    expect(compareLink("/tmp/remote.git", "main", "b")).toBeUndefined();
  });

  it("writes one line per finding", () => {
    const f = { id: "BMA-0001", title: "t", severity: "high" as const };
    expect(summaryLine({ finding: f, outcome: { kind: "pull_request", url: "https://github.com/a/b/pull/3" } })).toBe("BMA-0001 (high)  fixed: https://github.com/a/b/pull/3");
    expect(summaryLine({ finding: f, outcome: { kind: "not_fixed", branch: "breakmyapp/fix-bma-0001", reason: "verify still fails" } })).toBe(
      "BMA-0001 (high)  not fixed (kept on breakmyapp/fix-bma-0001): verify still fails",
    );
  });

  it("includes BreakMyApp by Render attribution in the pull request body", () => {
    const ctx: FixContext = { projectDir: "/w", runDir: "/w/breakmyapp-results/r1", runId: "r1" };
    const body = pullRequestBody(
      finding(),
      ctx,
      { status: "fixed", exitCode: 0, message: "The bug did not reproduce." } as VerifyResult,
      "/w/breakmyapp-results/r1/fixes/BMA-0001.md",
    );
    expect(body).toContain("[BreakMyApp](https://breakmyapp.ai) by [Render](https://render.com)");
  });
});

describe("the remembered agent", () => {
  it("is kept per project in the user's cache", () => {
    const env = { XDG_CACHE_HOME: mkdtempSync(path.join(os.tmpdir(), "bma-cache-")), PATH: "" };
    expect(lastAgent("/work/a", env)).toBeUndefined();
    rememberAgent("/work/a", "codex", env);
    rememberAgent("/work/b", "vscode", env);
    expect(lastAgent("/work/a", env)).toBe("codex");
    expect(lastAgent("/work/b", env)).toBe("vscode");
  });

  it("is the default while it is still there, and the usual default otherwise", () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), "bma-headless-bin-"));
    writeFileSync(path.join(bin, "agy"), "#!/bin/sh\n", { mode: 0o755 });
    const env = { XDG_CACHE_HOME: mkdtempSync(path.join(os.tmpdir(), "bma-cache-")), PATH: "" };
    rememberAgent("/work/a", "vscode", env);
    rememberAgent("/work/b", "codex", env);
    rememberAgent("/work/d", "agy", env);
    expect(defaultAgent(env, "/work/a")).toBe("vscode");
    // codex and agy are not on this PATH, and neither is claude.
    expect(defaultAgent(env, "/work/b")).toBe("copy");
    expect(defaultAgent(env, "/work/c")).toBe("copy");
    // In headless mode, a remembered vscode/copy target does not block picking agy or codex on the PATH.
    if (process.platform !== "win32") {
      expect(defaultHeadlessAgent({ ...env, PATH: bin }, "/work/a")).toBe("agy");
      expect(defaultHeadlessAgent({ ...env, PATH: bin }, "/work/d")).toBe("agy");
      writeFileSync(path.join(bin, "codex"), "#!/bin/sh\n", { mode: 0o755 });
      expect(defaultHeadlessAgent({ ...env, PATH: bin }, "/work/a")).toBe("codex");
      expect(defaultHeadlessAgent({ ...env, PATH: bin }, "/work/d")).toBe("agy");
      expect(defaultHeadlessAgent(env, "/work/a")).toBeUndefined();
    }
  });
});

describe("headless fixes in a git repository", () => {
  it("commits a verified fix on its own branch, pushes it, and ends on the starting branch", async () => {
    const { dir, remote, ctx } = project();
    writeFileSync(path.join(dir, "notes.txt"), "mine, untracked\n");
    const opts = options('require("fs").writeFileSync("price.txt", "$12\\n")');
    const [result] = await runHeadlessFixes([finding()], ctx, opts);
    expect(result?.outcome).toEqual({ kind: "pushed", branch: "breakmyapp/fix-bma-0001", compare: undefined });
    expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(readFileSync(path.join(dir, "price.txt"), "utf8")).toBe("NaN\n");
    expect(git(remote, "show", "breakmyapp/fix-bma-0001:price.txt")).toBe("$12");
    expect(git(dir, "log", "-1", "--format=%s", "breakmyapp/fix-bma-0001")).toBe("Fix BMA-0001: The pricing page shows NaN");
    // A file the person had before is neither committed nor removed.
    expect(git(dir, "show", "--name-only", "--format=", "breakmyapp/fix-bma-0001")).toBe("price.txt");
    expect(readFileSync(path.join(dir, "notes.txt"), "utf8")).toBe("mine, untracked\n");
    expect(existsSync(path.join(ctx.runDir, "fixes", "BMA-0001.md"))).toBe(true);
  });

  it("keeps a fix that verify rejects on a local branch, and pushes nothing", async () => {
    const { dir, remote, ctx } = project();
    const [result] = await runHeadlessFixes([finding()], ctx, options('require("fs").writeFileSync("price.txt", "NaN dollars\\n")'));
    expect(result?.outcome).toEqual({ kind: "not_fixed", branch: "breakmyapp/fix-bma-0001", reason: "verify still fails: The bug still shows." });
    expect(git(dir, "log", "-1", "--format=%s", "breakmyapp/fix-bma-0001")).toBe("Unverified fix for BMA-0001: The pricing page shows NaN");
    expect(git(remote, "branch", "--list")).toBe("");
    expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("main");
  });

  it("drops the branch of an agent that changed nothing", async () => {
    const { dir, ctx } = project();
    const [result] = await runHeadlessFixes([finding()], ctx, options("process.exit(0)"));
    expect(result?.outcome.kind).toBe("not_fixed");
    expect(git(dir, "branch", "--list", "breakmyapp/*")).toBe("");
  });

  it("skips a suspected finding and one without a saved check", async () => {
    const { ctx } = project();
    const results = await runHeadlessFixes([finding({ status: "suspected" }), finding({ id: "BMA-0002", assertion: undefined })], ctx, options("process.exit(0)"));
    expect(results.map((entry) => entry.outcome.kind)).toEqual(["skipped", "skipped"]);
  });

  it("runs no agent on a third party's failed request, and says why", async () => {
    const { dir, remote, ctx } = project();
    const segment = finding({
      title: "Segment request fails: GET /seg/cdn/v1/projects/abc/settings → 502",
      category: "resource-failure",
      severity: "low",
      assertion: { kind: "http_status", value: "502", method: "GET", url: "http://localhost:3000/seg/cdn/v1/projects/abc/settings" },
      signature: "net:thirdparty:Segment:502",
    });
    // An agent that would make verify pass.
    const [result] = await runHeadlessFixes([segment], ctx, options("require('node:fs').writeFileSync('price.txt', '$12\\n')"));
    expect(result?.outcome).toEqual({
      kind: "skipped",
      reason:
        "a request to Segment, a third-party service, failed. That usually comes from outside this code, and verify can't tell a fix here from a change in how the request is answered where verify runs. If the team accepts it, leave it out with breakmyapp ignore BMA-0001 --reason \"…\"",
    });
    expect(git(dir, "branch", "--list", "breakmyapp/*")).toBe("");
    expect(git(remote, "branch", "--list")).toBe("");
    expect(readFileSync(path.join(dir, "price.txt"), "utf8")).toBe("NaN\n");
  });

  it("fails before creating any branch when agy settings.json has invalid JSON", async () => {
    const { dir, ctx } = project();
    const bin = mkdtempSync(path.join(os.tmpdir(), "bma-agy-bin-"));
    writeFileSync(path.join(bin, "agy"), "#!/bin/sh\n", { mode: 0o755 });
    const home = mkdtempSync(path.join(os.tmpdir(), "bma-agy-bad-"));
    const settingsDir = path.join(home, ".gemini", "antigravity-cli");
    mkdirSync(settingsDir, { recursive: true });
    writeFileSync(path.join(settingsDir, "settings.json"), "{invalid");
    if (process.platform !== "win32") {
      await expect(
        runHeadlessFixes([finding()], ctx, {
          agent: "agy",
          timeoutMinutes: 1,
          verify: {},
          remote: "origin",
          env: { PATH: bin, HOME: home },
          verifyFinding: async () => ({ status: "fixed", exitCode: 0, message: "ok" }) as VerifyResult,
          log: () => undefined,
        }),
      ).rejects.toThrow(/Invalid JSON/);
      expect(git(dir, "branch", "--list", "breakmyapp/*")).toBe("");
      expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("main");
    }
  });

  it("refuses a working tree with uncommitted changes", async () => {
    const { dir, ctx } = project();
    writeFileSync(path.join(dir, "price.txt"), "changed\n");
    expect(treeProblem(dir)).toMatch(/uncommitted changes/);
    await expect(runHeadlessFixes([finding()], ctx, options("process.exit(0)"))).rejects.toThrow(/uncommitted changes/);
  });

  it("fixes each finding on a branch of its own", async () => {
    const { dir, ctx } = project();
    const second = finding({ id: "BMA-0002", title: "Another" });
    await runHeadlessFixes([finding(), second], ctx, options('require("fs").writeFileSync("price.txt", "$12\\n")'));
    expect(git(dir, "branch", "--list", "breakmyapp/*", "--format=%(refname:short)").split("\n")).toEqual(["breakmyapp/fix-bma-0001", "breakmyapp/fix-bma-0002"]);
    // Each branch starts from main, so one fix does not carry another.
    expect(git(dir, "rev-list", "--count", "main..breakmyapp/fix-bma-0002")).toBe("1");
  });
});
