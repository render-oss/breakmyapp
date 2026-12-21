import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { vscodeLink } from "./prompt.js";
import { lastAgent } from "./remember.js";

export const AGENTS = ["claude", "codex", "vscode", "copy", "none"] as const;
export type AgentTarget = (typeof AGENTS)[number];
export type CliAgentTarget = "claude" | "codex";

/** True when `command` is an executable on the PATH. */
export function onPath(command: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const extensions = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  return (env.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .some((dir) => extensions.some((extension) => existsSync(path.join(dir, `${command}${extension}`))));
}

/** Whether this target can take a prompt now: an agent CLI must be on the PATH. */
export function available(agent: AgentTarget, env: NodeJS.ProcessEnv = process.env): boolean {
  return agent === "claude" || agent === "codex" ? onPath(agent, env) : true;
}

function defaultCliAgent(env: NodeJS.ProcessEnv): CliAgentTarget | undefined {
  if (onPath("claude", env)) return "claude";
  if (onPath("codex", env)) return "codex";
  return undefined;
}

/**
 * The agent `fix` uses without --agent: the one this project used last, when it is still available;
 * otherwise Claude Code when `claude` is on the PATH, otherwise Codex when `codex` is on the PATH,
 * otherwise the clipboard.
 */
export function defaultAgent(env: NodeJS.ProcessEnv = process.env, projectDir?: string): AgentTarget {
  const last = projectDir ? lastAgent(projectDir, env) : undefined;
  if (last && (AGENTS as readonly string[]).includes(last) && last !== "none" && available(last as AgentTarget, env)) return last as AgentTarget;
  return defaultCliAgent(env) ?? "copy";
}

/**
 * The CLI agent `fix --headless` uses without --agent: the project's last agent when it is `claude`
 * or `codex` and still on the PATH, otherwise `claude` on the PATH, otherwise `codex` on the PATH.
 */
export function defaultHeadlessAgent(env: NodeJS.ProcessEnv = process.env, projectDir?: string): CliAgentTarget | undefined {
  const last = projectDir ? lastAgent(projectDir, env) : undefined;
  if ((last === "claude" || last === "codex") && onPath(last, env)) return last;
  return defaultCliAgent(env);
}

/** Opens a URL with the operating system's handler, such as a browser or a registered app. */
export function openUrl(target: string): void {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", target] : [target];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
}

/** Copies text to the system clipboard. False when no clipboard tool is available. */
export function copyToClipboard(text: string): boolean {
  const tools: Array<[string, string[]]> =
    process.platform === "darwin"
      ? [["pbcopy", []]]
      : process.platform === "win32"
        ? [["clip", []]]
        : [
            ["wl-copy", []],
            ["xclip", ["-selection", "clipboard"]],
            ["xsel", ["--clipboard", "--input"]],
          ];
  for (const [command, args] of tools) {
    const result = spawnSync(command, args, { input: text, stdio: ["pipe", "ignore", "ignore"] });
    if (!result.error && result.status === 0) return true;
  }
  return false;
}

/** Runs an agent CLI in this terminal with the prompt and waits for it to exit. */
function runInTerminal(command: string, prompt: string, cwd: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command, [prompt], { cwd, stdio: "inherit" });
    child.on("error", () => resolve(127));
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

export interface LaunchResult {
  /** What happened, for the user. */
  message: string;
  exitCode: number;
}

/** Hands the prompt to the agent. The prompt names the brief, so every target gets the same instructions. */
export async function launchAgent(agent: AgentTarget, prompt: string, projectDir: string): Promise<LaunchResult> {
  switch (agent) {
    case "claude":
    case "codex": {
      if (!onPath(agent)) return { message: `"${agent}" is not on the PATH. Install it, or pass --agent copy.`, exitCode: 2 };
      const code = await runInTerminal(agent, prompt, projectDir);
      return { message: `${agent} exited with ${code}.`, exitCode: code === 0 ? 0 : 1 };
    }
    case "vscode":
      openUrl(vscodeLink(prompt));
      return { message: "Opened a Claude Code tab in VS Code with the prompt. Press Enter to send it.", exitCode: 0 };
    case "copy":
      return copyToClipboard(prompt)
        ? { message: "Copied the prompt to the clipboard. Paste it into your coding agent.", exitCode: 0 }
        : { message: "No clipboard tool found. Copy the prompt above.", exitCode: 0 };
    case "none":
      return { message: "", exitCode: 0 };
  }
}


