import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The coding agent each project used last, so `fix` without --agent hands the next finding to the
 * same one. It lives in the user's cache, not in the project: which agent a person uses is theirs,
 * not the team's, and does not belong in a commit.
 */

export function agentsFile(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(base, "breakmyapp", "agents.json");
}

function read(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** The agent this project used last, if any. */
export function lastAgent(projectDir: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return read(agentsFile(env))[path.resolve(projectDir)];
}

/** Remember the agent a fix of this project was handed to. A cache that cannot be written is not an error. */
export function rememberAgent(projectDir: string, agent: string, env: NodeJS.ProcessEnv = process.env): void {
  const file = agentsFile(env);
  try {
    const data = read(file);
    data[path.resolve(projectDir)] = agent;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  } catch {
    // The next fix falls back to the usual default.
  }
}
