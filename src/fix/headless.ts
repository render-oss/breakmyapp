import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Finding } from "../core/types.js";
import { failedVendor } from "../detectors/thirdparty.js";
import type { VerifyOptions, VerifyResult } from "../findings/verify.js";
import { writeBrief } from "./brief.js";
import { ANTIGRAVITY_MODEL, onPath, type CliAgentTarget } from "./launch.js";
import { projectPath, verifyCommand, type FixContext } from "./prompt.js";

/**
 * `fix --headless`: each confirmed finding gets its own branch, a coding agent that fixes it with no
 * one at the keyboard, BreakMyApp's own `verify` as the gate, and a pull request of its own when
 * verify passes. The working tree starts clean and ends on the branch it started on.
 */

export type HeadlessAgent = CliAgentTarget;

export interface HeadlessOptions {
  agent: HeadlessAgent;
  /** Minutes one agent run may take before it is stopped. */
  timeoutMinutes: number;
  /** Replayed by verify after each fix; the run's target by default. */
  verify: VerifyOptions;
  /** A command run before each verify, for an app that does not reload on its own. */
  restart?: string;
  /** The git remote branches go to. */
  remote: string;
  /** Environment for PATH and agent settings lookup; defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** For tests: the agent process to run instead of the agent's own CLI. */
  command?: { file: string; args: (prompt: string) => string[] };
  /** Replays a finding; verifyFinding in the CLI, a stub in tests. */
  verifyFinding(finding: Finding, runDir: string, options: VerifyOptions): Promise<VerifyResult>;
  log(message: string): void;
}

export type Outcome =
  | { kind: "pull_request"; url: string }
  | { kind: "pushed"; branch: string; compare?: string }
  | { kind: "not_fixed"; branch?: string; reason: string }
  | { kind: "skipped"; reason: string };

export interface FixOutcome {
  finding: Pick<Finding, "id" | "title" | "severity">;
  outcome: Outcome;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function tryGit(cwd: string, args: string[]): string | undefined {
  try {
    return git(cwd, args);
  } catch {
    return undefined;
  }
}

/** The branch a finding's fix goes on. */
export function branchName(id: string): string {
  return `breakmyapp/fix-${id.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`;
}

const ALLOWED_VERIFY_TOOLS = [
  "Bash(npx breakmyapp verify:*)",
  "Bash(breakmyapp verify:*)",
  "Bash(bunx breakmyapp verify:*)",
  "Bash(pnpm dlx breakmyapp verify:*)",
].join(",");

const ALLOWED_AGY_VERIFY = [
  "command(npx breakmyapp verify)",
  "command(breakmyapp verify)",
  "command(bunx breakmyapp verify)",
  "command(pnpm dlx breakmyapp verify)",
];

/** Session settings for `agy -p`: keeps existing Global permission rules and allows `breakmyapp verify`. */
export function agySettingsJson(env: NodeJS.ProcessEnv = process.env): string {
  const home = process.platform === "win32" ? env.USERPROFILE || env.HOME || os.homedir() : env.HOME || env.USERPROFILE || os.homedir();
  const file = path.join(home, ".gemini", "antigravity-cli", "settings.json");
  let permissions: Record<string, unknown> = {};
  if (existsSync(file)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      throw new Error(`Invalid JSON in ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const raw = (parsed as Record<string, unknown>).permissions;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) permissions = { ...(raw as Record<string, unknown>) };
    }
  }
  const existingAllow = Array.isArray(permissions.allow) ? permissions.allow.filter((rule): rule is string => typeof rule === "string") : [];
  const allow = [...new Set([...existingAllow, ...ALLOWED_AGY_VERIFY])];
  return JSON.stringify({ permissions: { ...permissions, allow } });
}

function agyHeadlessArgs(prompt: string, settings: string): { file: string; args: string[] } {
  return { file: "agy", args: ["-p", prompt, "--model", ANTIGRAVITY_MODEL, "--mode", "accept-edits", "--settings", settings] };
}

/** The command line that runs an agent with no one at the keyboard, in the project folder. */
export function headlessArgs(agent: HeadlessAgent, prompt: string, env: NodeJS.ProcessEnv = process.env): { file: string; args: string[] } {
  if (agent === "claude") return { file: "claude", args: ["-p", prompt, "--permission-mode", "acceptEdits", "--allowedTools", ALLOWED_VERIFY_TOOLS] };
  if (agent === "agy") return agyHeadlessArgs(prompt, agySettingsJson(env));
  return { file: "codex", args: ["exec", "--full-auto", prompt] };
}

/** The prompt for a headless agent: the brief, the smallest fix, and verify, with no one to ask. */
export function headlessPrompt(finding: Pick<Finding, "id" | "title">, ctx: FixContext, brief: string): string {
  return [
    `Fix BreakMyApp finding ${finding.id}: ${finding.title.replace(/\s+/g, " ").trim().replace(/\.$/, "")}.`,
    `Read ${projectPath(ctx, brief)}, make the smallest fix, then run \`${verifyCommand(ctx, finding.id)}\` until it exits 0.`,
    "No one will answer questions. Do not commit, push, or switch branches: BreakMyApp does that after it verifies the fix.",
  ].join("\n");
}

/** Why the working tree cannot be used, or undefined when it can. */
export function treeProblem(projectDir: string): string | undefined {
  if (tryGit(projectDir, ["rev-parse", "--is-inside-work-tree"]) !== "true") return "The project folder is not a git repository.";
  const branch = tryGit(projectDir, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (!branch) return "HEAD is detached. Check out the branch the fixes should start from.";
  if (git(projectDir, ["status", "--porcelain", "--untracked-files=no"]) !== "") return "The working tree has uncommitted changes. Commit or set them aside first: each fix starts from a clean tree.";
  return undefined;
}

/** Runs one agent with a time limit, with its output in a log file. Resolves to the exit code, or undefined when stopped. */
function runAgent(file: string, args: string[], cwd: string, logFile: string, timeoutMinutes: number): Promise<number | undefined> {
  return new Promise((resolve) => {
    const out = openSync(logFile, "w");
    const child = spawn(file, args, { cwd, stdio: ["ignore", out, out] });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMinutes * 60_000);
    const done = (code: number | undefined) => {
      clearTimeout(timer);
      closeSync(out);
      resolve(code);
    };
    child.on("error", () => done(127));
    child.on("exit", (code, signal) => done(signal ? undefined : (code ?? 1)));
  });
}

function runShell(command: string, cwd: string): number {
  try {
    execFileSync(process.platform === "win32" ? "cmd" : "sh", process.platform === "win32" ? ["/c", command] : ["-c", command], { cwd, stdio: "ignore" });
    return 0;
  } catch (error) {
    return (error as { status?: number }).status ?? 1;
  }
}

/** The pull request's body: the finding, its proof, and what verify said after the fix. */
export function pullRequestBody(finding: Finding, ctx: FixContext, verify: VerifyResult, brief: string): string {
  const lines = [
    `Fixes BreakMyApp finding **${finding.id}** (${finding.severity}, ${finding.category}) on \`${finding.route}\`.`,
    "",
    `**Expected:** ${finding.expected}`,
    "",
    `**Actual before this change:** ${finding.actual}`,
    "",
  ];
  if (finding.proof?.line) lines.push(`**Proof:** ${finding.proof.line}`, "");
  lines.push(
    `**Verify after this change:** ${verify.message}`,
    "",
    `Check it yourself with \`${verifyCommand(ctx, finding.id)}\`. The brief the agent worked from is \`${projectPath(ctx, brief)}\`.`,
    "",
    "Opened by `breakmyapp fix --headless` ([BreakMyApp](https://breakmyapp.ai) by [Render](https://render.com)): a coding agent made the change and BreakMyApp verified it. Review it as you would any other change.",
  );
  return lines.join("\n");
}

/** The address to open a pull request for a pushed branch, for a GitHub remote. */
export function compareLink(remoteUrl: string, base: string, branch: string): string | undefined {
  const match = remoteUrl.match(/github\.com[:/]([^/]+)\/(.+?)(\.git)?$/);
  return match ? `https://github.com/${match[1]}/${match[2]}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}?expand=1` : undefined;
}

/** Fix each finding on its own branch, highest severity first as given. */
export async function runHeadlessFixes(findings: Finding[], ctx: FixContext, options: HeadlessOptions): Promise<FixOutcome[]> {
  const cwd = ctx.projectDir;
  const problem = treeProblem(cwd);
  if (problem) throw new Error(problem);
  const env = options.env ?? process.env;
  if (!options.command && !onPath(options.agent, env)) throw new Error(`"${options.agent}" is not on the PATH. Install it, or pass --agent with an agent that is.`);
  const agySettings = !options.command && options.agent === "agy" ? agySettingsJson(env) : undefined;
  const start = git(cwd, ["symbolic-ref", "--short", "HEAD"]);
  const remoteUrl = tryGit(cwd, ["remote", "get-url", options.remote]);
  // gh opens pull requests on GitHub only; another remote gets the branch pushed.
  const gh = Boolean(remoteUrl && compareLink(remoteUrl, start, start)) && onPath("gh");
  // The run folder holds the briefs and the proof. It never goes into a fix.
  const runRelative = path.relative(cwd, path.dirname(ctx.runDir));
  const exclude = runRelative && !runRelative.startsWith("..") ? [`:(exclude)${runRelative.split(path.sep).join("/")}`] : [];
  const outcomes: FixOutcome[] = [];
  // Untracked files the person had before: never committed, never removed.
  const untracked = (): string[] => git(cwd, ["ls-files", "--others", "--exclude-standard", "-z", "--", ".", ...exclude]).split("\0").filter(Boolean);
  const before = new Set(untracked());
  const created = () => untracked().filter((file) => !before.has(file));
  const edited = () => git(cwd, ["diff", "--name-only", "HEAD", "--", ".", ...exclude]) !== "";

  for (const finding of findings) {
    const summary = { id: finding.id, title: finding.title, severity: finding.severity };
    if (finding.status !== "confirmed") {
      outcomes.push({ finding: summary, outcome: { kind: "skipped", reason: "suspected: it did not reproduce, so verify cannot tell a fix" } });
      continue;
    }
    if (!finding.assertion) {
      outcomes.push({ finding: summary, outcome: { kind: "skipped", reason: "no saved check to verify a fix with" } });
      continue;
    }
    // The finding itself says a vendor's failed request is rarely the application's bug. An agent
    // can still make verify pass, by answering the request some other way where verify runs.
    const vendor = failedVendor(finding);
    if (vendor) {
      outcomes.push({ finding: summary, outcome: { kind: "skipped", reason: `a request to ${vendor}, a third-party service, failed. That usually comes from outside this code, and verify can't tell a fix here from a change in how the request is answered where verify runs. If the team accepts it, leave it out with breakmyapp ignore ${finding.id} --reason "…"` } });
      continue;
    }
    const branch = branchName(finding.id);
    if (tryGit(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])) {
      outcomes.push({ finding: summary, outcome: { kind: "skipped", reason: `the branch ${branch} exists already` } });
      continue;
    }
    const brief = (await writeBrief(finding, ctx)).file;
    const prompt = headlessPrompt(finding, ctx, brief);
    git(cwd, ["switch", "-q", "-c", branch]);
    try {
      options.log(`${finding.id}: ${options.agent} is fixing "${finding.title}" on ${branch}`);
      const logFile = path.join(ctx.runDir, "fixes", `${finding.id}.agent.log`);
      mkdirSync(path.dirname(logFile), { recursive: true });
      const run = options.command
        ? { file: options.command.file, args: options.command.args(prompt) }
        : agySettings !== undefined
          ? agyHeadlessArgs(prompt, agySettings)
          : headlessArgs(options.agent, prompt, env);
      const code = await runAgent(run.file, run.args, cwd, logFile, options.timeoutMinutes);
      const changed = edited() || created().length > 0;
      if (!changed) {
        const why = code === undefined ? `the agent ran past ${options.timeoutMinutes} minutes and changed nothing` : `the agent changed nothing (exit ${code})`;
        outcomes.push({ finding: summary, outcome: { kind: "not_fixed", reason: `${why}; log in ${projectPath(ctx, logFile)}` } });
        continue;
      }
      if (options.restart && runShell(options.restart, cwd) !== 0) options.log(`${finding.id}: the restart command failed; verifying anyway`);
      const verify = await options.verifyFinding(finding, ctx.runDir, { ...options.verify, headed: false });
      git(cwd, ["add", "-u", "--", ".", ...exclude]);
      const added = created();
      if (added.length > 0) git(cwd, ["add", "--", ...added]);
      const fixed = verify.exitCode === 0;
      git(cwd, ["commit", "-q", "-m", fixed ? `Fix ${finding.id}: ${finding.title}` : `Unverified fix for ${finding.id}: ${finding.title}`, "-m", `${verify.message}\n\nMade by a coding agent through breakmyapp fix --headless.`]);
      if (!fixed) {
        outcomes.push({ finding: summary, outcome: { kind: "not_fixed", branch, reason: `verify still fails: ${verify.message}` } });
        continue;
      }
      if (!remoteUrl) {
        outcomes.push({ finding: summary, outcome: { kind: "pushed", branch } });
        options.log(`${finding.id}: verified; no remote "${options.remote}", so the branch stays local`);
        continue;
      }
      git(cwd, ["push", "-q", "-u", options.remote, branch]);
      if (!gh) {
        outcomes.push({ finding: summary, outcome: { kind: "pushed", branch, compare: compareLink(remoteUrl, start, branch) } });
        continue;
      }
      const bodyFile = path.join(ctx.runDir, "fixes", `${finding.id}.pr.md`);
      writeFileSync(bodyFile, pullRequestBody(finding, ctx, verify, brief));
      const url = execFileSync("gh", ["pr", "create", "--base", start, "--head", branch, "--title", `Fix ${finding.id}: ${finding.title}`, "--body-file", bodyFile], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
      outcomes.push({ finding: summary, outcome: { kind: "pull_request", url: url.split("\n").at(-1) ?? url } });
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      outcomes.push({ finding: summary, outcome: { kind: "not_fixed", branch, reason: message ?? "failed" } });
    } finally {
      // Leave nothing behind for the next finding: what is left on the branch was committed or is thrown away.
      tryGit(cwd, ["reset", "-q", "--hard"]);
      for (const file of created()) tryGit(cwd, ["clean", "-q", "-f", "--", file]);
      git(cwd, ["switch", "-q", start]);
      // A branch with nothing on it beyond the start is no use to anyone.
      if (tryGit(cwd, ["rev-list", "--count", `${start}..${branch}`]) === "0") tryGit(cwd, ["branch", "-q", "-D", branch]);
    }
  }
  return outcomes;
}

/** One line per finding for the terminal. */
export function summaryLine(entry: FixOutcome): string {
  const { finding, outcome } = entry;
  const head = `${finding.id} (${finding.severity})`;
  switch (outcome.kind) {
    case "pull_request":
      return `${head}  fixed: ${outcome.url}`;
    case "pushed":
      return `${head}  fixed on ${outcome.branch}${outcome.compare ? `, open a pull request: ${outcome.compare}` : ""}`;
    case "not_fixed":
      return `${head}  not fixed${outcome.branch ? ` (kept on ${outcome.branch})` : ""}: ${outcome.reason}`;
    case "skipped":
      return `${head}  skipped: ${outcome.reason}`;
  }
}
