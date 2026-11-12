import { execFileSync } from "node:child_process";
import path from "node:path";
import type { Finding } from "../core/types.js";

/** Where a run lives and where the project it tested lives. Every path in a prompt is relative to the project. */
export interface FixContext {
  projectDir: string;
  runDir: string;
  runId: string;
}

/** Deep-link limits, in characters of the prompt. */
export const CLAUDE_LINK_LIMIT = 5_000;

const DEFAULT_OUT = "breakmyapp-results";

/** The root of the git repository that holds `dir`, or `dir` itself outside a repository. */
export function findProjectDir(dir = process.cwd()): string {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || dir;
  } catch {
    return dir;
  }
}

export function fixContext(runDir: string, runId: string, projectDir?: string): FixContext {
  return { projectDir: projectDir ?? findProjectDir(), runDir: path.resolve(runDir), runId };
}

/** A path as a person in the project folder types it: relative when inside the project, absolute otherwise. */
export function projectPath(ctx: FixContext, target: string): string {
  const relative = path.relative(ctx.projectDir, target);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative.split(path.sep).join("/") : target;
}

export function briefFile(ctx: FixContext, id: string): string {
  return path.join(ctx.runDir, "fixes", `${id}.md`);
}

/** The verify command for a finding, run from the project folder. It names the run, so a later run cannot change what it checks. */
export function verifyCommand(ctx: FixContext, id: string, extra = ""): string {
  const outDir = projectPath(ctx, path.dirname(ctx.runDir));
  const out = outDir === DEFAULT_OUT ? "" : ` --out ${quote(outDir)}`;
  return `npx breakmyapp verify ${id} --run ${ctx.runId}${out}${extra}`;
}

function quote(value: string): string {
  return /^[\w./:@-]+$/.test(value) ? value : `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/\.$/, "");
}

/** The two-line prompt that hands one finding to a coding agent. It names the brief, so it fits every deep-link limit. */
export function fixPrompt(finding: Pick<Finding, "id" | "title">, ctx: FixContext): string {
  return [
    `Fix BreakMyApp finding ${finding.id}: ${oneLine(finding.title)}.`,
    `Read ${projectPath(ctx, briefFile(ctx, finding.id))}, make the smallest fix, then run \`${verifyCommand(ctx, finding.id)}\` until it exits 0.`,
  ].join("\n");
}

/** One prompt for every confirmed finding, highest severity first. Paths appear once, so long lists still fit a deep link. */
export function fixAllPrompt(findings: Array<Pick<Finding, "id" | "title" | "severity">>, ctx: FixContext): string {
  return [
    `Fix these ${findings.length} BreakMyApp findings one at a time, in this order:`,
    ...findings.map((finding) => `- ${finding.id} (${finding.severity}): ${oneLine(finding.title)}`),
    `For each one, read ${projectPath(ctx, briefFile(ctx, "<id>"))}, make the smallest fix, then run \`${verifyCommand(ctx, "<id>")}\` until it exits 0.`,
  ].join("\n");
}

/** Opens Claude Code in a new terminal in the project folder with the prompt filled in. Undefined when the prompt is too long. */
export function claudeLink(prompt: string, projectDir: string): string | undefined {
  if (prompt.length > CLAUDE_LINK_LIMIT) return undefined;
  return `claude-cli://open?cwd=${encodeURIComponent(projectDir)}&q=${encodeURIComponent(prompt)}`;
}

/** Opens a new Codex thread with the project folder as its workspace and the prompt filled in. */
export function codexLink(prompt: string, projectDir: string): string {
  return `codex://new?path=${encodeURIComponent(projectDir)}&prompt=${encodeURIComponent(prompt)}`;
}

/** Opens a Claude Code tab in VS Code with the prompt filled in. */
export function vscodeLink(prompt: string): string {
  return `vscode://anthropic.claude-code/open?prompt=${encodeURIComponent(prompt)}`;
}
