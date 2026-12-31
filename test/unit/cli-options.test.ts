import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// Records what the report command would open, so no browser window starts.
const opened: string[] = [];
vi.mock("../../src/fix/launch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/fix/launch.js")>()),
  openUrl: (target: string) => opened.push(target),
}));

const { buildProgram } = await import("../../src/cli/index.js");

/** Runs the CLI with these arguments, and returns what it wrote to stderr and stdout and the code it exited with. */
async function run(args: string[]): Promise<{ stderr: string; stdout: string; exit: number | undefined }> {
  let stderr = "";
  let stdout = "";
  const errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => ((stderr += String(chunk)), true));
  const outSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => ((stdout += String(chunk)), true));
  const exitSpy = vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
  let exit: number | undefined;
  try {
    await buildProgram().parseAsync(["node", "breakmyapp", ...args]);
    exit = typeof process.exitCode === "number" ? process.exitCode : undefined;
  } catch (error) {
    const match = /^exit (\d+)$/.exec(error instanceof Error ? error.message : "");
    if (!match) throw error;
    exit = Number(match[1]);
  } finally {
    errSpy.mockRestore();
    outSpy.mockRestore();
    exitSpy.mockRestore();
  }
  return { stderr, stdout, exit };
}

afterEach(() => {
  process.exitCode = undefined;
  opened.length = 0;
});

const REMOVED: Array<[string[], string]> = [
  [["test", "http://127.0.0.1:9", "--model", "claude-haiku-5-5"], "--model was removed. Use --ai-model."],
  [["test", "http://127.0.0.1:9", "--max-depth", "2"], "--max-depth was removed. Links are followed 4 deep"],
  [["test", "http://127.0.0.1:9", "--ai-max-steps=30"], "--ai-max-steps was removed. The AI step limit is 100 by default; --unlimited lifts it, and --ai-max-cost caps spend."],
  [["test", "http://127.0.0.1:9", "--ai-max-tokens", "1000"], "--ai-max-tokens was removed. The AI token limit is fixed by default; --unlimited lifts it for priced models, and --ai-max-cost caps spend."],
  [["test", "http://127.0.0.1:9", "--ai-max-actions", "10"], "--ai-max-actions was removed. The AI action limit is 100 by default; --unlimited lifts it, and --ai-max-cost caps spend."],
  [["report", "--no-open"], "--no-open was removed. The report opens only when the output is a terminal"],
  [["replay", "BMA-0001", "--headless"], "--headless was removed. Use breakmyapp verify"],
  [["fix", "--all", "--headless", "--agent-timeout", "5"], "--agent-timeout was removed. Each agent run gets 15 minutes."],
  [["fix", "--all", "--headless", "--remote", "upstream"], "--remote was removed. Fix branches are pushed to origin."],
  [["badge", "--repo", "a/b"], "--repo was removed. The repository comes from the origin remote."],
  [["badge", "--branch", "dev"], "--branch was removed. The branch is the origin remote's default branch, else main."],
  [["mcp", "--max-actions", "50"], "--max-actions was removed. The agent tools allow 200 browser actions per server session"],
];

describe("removed options", () => {
  it.each(REMOVED)("%j fails with one line that says what to do instead", async (args, message) => {
    const result = await run(args);
    expect(result.exit).toBe(2);
    expect(result.stderr).toBe(`${result.stderr.split("\n")[0]}\n`);
    expect(result.stderr).toContain(`error: ${message}`);
    expect(result.stdout).toBe("");
  });

  it("are left out of every command's help", () => {
    const program = buildProgram();
    const help = (name: string) => program.commands.find((command) => command.name() === name)!.helpInformation();
    for (const flag of ["--model ", "--max-depth", "--ai-max-steps", "--ai-max-tokens", "--ai-max-actions"]) expect(help("test")).not.toContain(flag);
    expect(help("test")).toContain("--ai-model");
    expect(help("test")).toContain("--ai-max-cost");
    expect(help("report")).not.toContain("--no-open");
    expect(help("replay")).not.toContain("--headless");
    expect(help("fix")).not.toContain("--agent-timeout");
    expect(help("fix")).not.toContain("--remote");
    expect(help("fix")).toContain("--headless");
    expect(help("fix")).toContain("agy");
    expect(help("badge")).not.toContain("--repo");
    expect(help("badge")).not.toContain("--branch");
    expect(help("mcp")).not.toContain("--max-actions");
    expect(help("test")).toContain("--max-actions");
  });

  it("leave fix --headless, which shares a name with the one removed from replay, working", async () => {
    // The option is accepted, and the command goes on to look for the run.
    await expect(run(["fix", "--all", "--headless", "--out", mkdtempSync(path.join(os.tmpdir(), "bma-none-"))])).rejects.toThrow(/No run found/);
  });

  it("rejects non-CLI agents in fix --headless and names claude, codex, and agy", async () => {
    const out = mkdtempSync(path.join(os.tmpdir(), "bma-fix-headless-"));
    mkdirSync(path.join(out, "latest"));
    writeFileSync(path.join(out, "latest", "findings.json"), JSON.stringify(EMPTY_RUN));
    const result = await run(["fix", "--all", "--headless", "--agent", "vscode", "--out", out]);
    expect(result.exit).toBe(2);
    expect(result.stderr).toContain("--headless runs claude, codex, or agy");
  });
});

/** A finished run with no findings, as findings.json stores it. */
const EMPTY_RUN = {
  schemaVersion: 1,
  summary: {
    schemaVersion: 1,
    version: "0.5.0",
    runId: "2026-11-22_00-00-00",
    target: "http://127.0.0.1:4100/",
    startedAt: "2026-11-22T00:00:00.000Z",
    finishedAt: "2026-11-22T00:01:00.000Z",
    durationMs: 60_000,
    pages: 1,
    interactions: 1,
    viewports: ["desktop"],
    limits: { maxPages: 25, maxActions: 100, maxDepth: 4, timeoutMs: 300_000 },
    accessibilityChecked: false,
    counts: { critical: 0, high: 0, medium: 0, low: 0, informational: 0, confirmed: 0, suspected: 0, accessibility: 0 },
    score: { value: 100, pages: 1, interactions: 1 },
    timeToFirstFindingMs: null,
  },
  findings: [],
  pages: [],
  accessibility: [],
};

describe("report", () => {
  it("prints the report's path, and opens it only when the output is a terminal", async () => {
    const out = mkdtempSync(path.join(os.tmpdir(), "bma-report-"));
    mkdirSync(path.join(out, "latest"));
    writeFileSync(path.join(out, "latest", "findings.json"), JSON.stringify(EMPTY_RUN));
    const result = await run(["report", "--out", out]);
    expect(result.stdout).toBe(`${path.join(out, "latest", "index.html")}\n`);
    expect(process.stdout.isTTY).toBeFalsy();
    expect(opened).toEqual([]);
  });
});

describe("badge", () => {
  /** Runs badge in a new git repository whose origin is a GitHub remote, with refs/remotes/origin/HEAD pointing at this branch, or unset. */
  async function badgeIn(originHead: string | undefined) {
    const repo = mkdtempSync(path.join(os.tmpdir(), "bma-badge-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    git("init", "-q");
    git("remote", "add", "origin", "https://github.com/example/app.git");
    if (originHead) git("symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${originHead}`);
    const out = path.join(repo, "results");
    mkdirSync(path.join(out, "latest"), { recursive: true });
    writeFileSync(path.join(out, "latest", "findings.json"), JSON.stringify(EMPTY_RUN));
    const cwd = process.cwd();
    process.chdir(repo);
    try {
      return await run(["badge", "--out", out]);
    } finally {
      process.chdir(cwd);
    }
  }

  it("names the origin remote's default branch", async () => {
    const result = await badgeIn("trunk");
    expect(result.stdout).toContain(encodeURIComponent("/example/app/trunk/.breakmyapp/badge.json"));
    expect(result.stderr).not.toContain("default branch is unknown");
  });

  it("names main and says so when git has no default branch for origin", async () => {
    const result = await badgeIn(undefined);
    expect(result.stdout).toContain(encodeURIComponent("/example/app/main/.breakmyapp/badge.json"));
    expect(result.stderr).toContain("The origin remote's default branch is unknown, so the markdown names main.");
  });
});

describe("login and --auth CLI validation", () => {
  it("exposes login help with --out and --browser, and mcp help with --auth", () => {
    const program = buildProgram();
    const help = (name: string) => program.commands.find((command) => command.name() === name)!.helpInformation();
    expect(help("login")).toContain("--out");
    expect(help("login")).toContain("--browser");
    expect(help("mcp")).toContain("--auth");
  });

  it("rejects invalid URLs, unknown browsers, and malformed --auth JSON with exit 2", async () => {
    const badUrl = await run(["login", "ftp://example.com"]);
    expect(badUrl.exit).toBe(2);

    const badBrowser = await run(["login", "http://127.0.0.1:9", "--browser", "opera"]);
    expect(badBrowser.exit).toBe(2);
    expect(badBrowser.stderr).toContain("--browser must be chromium, firefox, or webkit");

    const dir = mkdtempSync(path.join(os.tmpdir(), "bma-bad-auth-"));
    const malformed = path.join(dir, "auth.json");
    writeFileSync(malformed, "{bad json");
    const badTestAuth = await run(["test", "http://127.0.0.1:9", "--auth", malformed]);
    expect(badTestAuth.exit).toBe(2);
    expect(badTestAuth.stderr).toContain("not valid JSON");

    const badMcpAuth = await run(["mcp", "--auth", malformed]);
    expect(badMcpAuth.exit).toBe(2);
    expect(badMcpAuth.stderr).toContain("not valid JSON");
  });
});

describe("--diff CLI validation", () => {
  it("exposes --diff on test and mcp, parses --diff before <url>, and rejects invalid or flag-like revisions", async () => {
    const program = buildProgram();
    const help = (name: string) => program.commands.find((command) => command.name() === name)!.helpInformation();
    expect(help("test")).toContain("--diff");
    expect(help("mcp")).toContain("--diff");

    // Passing --diff before positional <url> (including schemeless IPv6 and .localhost hosts) must not swallow <url>.
    const beforeUrl = await run(["test", "--diff", "http://127.0.0.1:9"]);
    expect(beforeUrl.exit).toBe(2);
    expect(beforeUrl.stderr).toContain("Cannot reach http://127.0.0.1:9/");

    const beforeIpv6 = await run(["test", "--diff", "[::1]:9"]);
    expect(beforeIpv6.exit).toBe(2);
    expect(beforeIpv6.stderr).toContain("Cannot reach http://[::1]:9/");

    const beforeLocalSubdomain = await run(["test", "--diff", "demo.localhost:9"]);
    expect(beforeLocalSubdomain.exit).toBe(2);
    expect(beforeLocalSubdomain.stderr).toContain("Cannot reach http://demo.localhost:9/");

    // Missing <url> with a git ref must still report missing required argument 'url'.
    const missingUrl = await run(["test", "--diff", "origin/main"]);
    expect(missingUrl.exit).toBe(1);
    expect(missingUrl.stderr).toContain("missing required argument 'url'");

    const badRef = await run(["test", "http://127.0.0.1:9", "--diff", "nonexistent-ref-xyz"]);
    expect(badRef.exit).toBe(2);
    expect(badRef.stderr).toContain("could not resolve git revision");

    const flagInjection = await run(["test", "http://127.0.0.1:9", "--diff=--json"]);
    expect(flagInjection.exit).toBe(2);
    expect(flagInjection.stderr).toContain("Invalid --diff git revision");

    const badMcpRef = await run(["mcp", "--out", "test", "--diff", "nonexistent-ref-xyz"]);
    expect(badMcpRef.exit).toBe(2);
    expect(badMcpRef.stderr).toContain("could not resolve git revision");
  });
});

describe("--brief CLI validation", () => {
  it("exposes --brief on test and mcp, preserves positional <url> with --diff, and rejects invalid brief files with exit 2", async () => {
    const program = buildProgram();
    const help = (name: string) => program.commands.find((command) => command.name() === name)!.helpInformation();
    expect(help("test")).toContain("--brief");
    expect(help("mcp")).toContain("--brief");

    const dir = mkdtempSync(path.join(os.tmpdir(), "bma-cli-brief-"));
    const validBrief = path.join(dir, "spec.md");
    writeFileSync(validBrief, "Pricing CTAs lead to signup.\n", "utf8");

    // Passing --brief before --diff <url> must still preserve <url> as the positional argument.
    const withDiffBeforeUrl = await run(["test", "--brief", validBrief, "--diff", "http://127.0.0.1:9"]);
    expect(withDiffBeforeUrl.exit).toBe(2);
    expect(withDiffBeforeUrl.stderr).toContain("Cannot reach http://127.0.0.1:9/");

    const missing = await run(["test", "http://127.0.0.1:9", "--brief", path.join(dir, "nope.md")]);
    expect(missing.exit).toBe(2);
    expect(missing.stderr).toContain("Product brief not found");

    const empty = path.join(dir, "empty.md");
    writeFileSync(empty, "   \n", "utf8");
    const emptyRes = await run(["test", "http://127.0.0.1:9", "--brief", empty]);
    expect(emptyRes.exit).toBe(2);
    expect(emptyRes.stderr).toContain("is empty");

    const binary = path.join(dir, "bin.md");
    writeFileSync(binary, Buffer.from([0x41, 0x00, 0x42]));
    const binaryRes = await run(["test", "http://127.0.0.1:9", "--brief", binary]);
    expect(binaryRes.exit).toBe(2);
    expect(binaryRes.stderr).toContain("not valid UTF-8 text");

    const huge = path.join(dir, "huge.md");
    writeFileSync(huge, "x".repeat(32_001), "utf8");
    const hugeRes = await run(["test", "http://127.0.0.1:9", "--brief", huge]);
    expect(hugeRes.exit).toBe(2);
    expect(hugeRes.stderr).toContain("max 32,000");

    const badMcp = await run(["mcp", "--brief", path.join(dir, "nope.md")]);
    expect(badMcp.exit).toBe(2);
    expect(badMcp.stderr).toContain("Product brief not found");
  });
});
