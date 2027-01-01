import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { onPath } from "../fix/launch.js";

/**
 * Refresh Render CLI OAuth tokens that expire within five minutes so sandbox provisioning and
 * streaming commands do not fail mid-run with HTTP 401.
 */
export const CLI_TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;

export interface RenderAuth {
  token: string;
  ownerId: string;
  source: "env" | "cli";
}

export interface ParsedCliYaml {
  workspace?: string;
  apiKey?: string;
  expiresAt?: string;
}

export interface ResolveRenderAuthOptions {
  env?: NodeJS.ProcessEnv;
  nowMs?: () => number;
  runCliRefresh?: () => void;
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const first = trimmed[0];
  if (first === "'" || first === '"') {
    const end = trimmed.lastIndexOf(first);
    if (end > 0) return trimmed.slice(1, end);
  }
  const commentIndex = trimmed.indexOf(" #");
  const withoutComment = commentIndex >= 0 ? trimmed.slice(0, commentIndex).trim() : trimmed;
  return withoutComment;
}

function leadingSpaces(line: string): number {
  let count = 0;
  while (count < line.length && line[count] === " ") count += 1;
  return count;
}

/**
 * Parses the documented Render CLI config file (`cli.yaml`) for workspace ID, API key, and
 * optional token expiration without relying on regular expressions.
 */
export function parseRenderCliYaml(content: string): ParsedCliYaml {
  const result: ParsedCliYaml = {};
  let section = "";
  for (const rawLine of content.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = leadingSpaces(line);
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    const value = unquoteYamlValue(trimmed.slice(colon + 1));
    if (indent === 0) {
      if (value === "") {
        section = key;
      } else {
        section = "";
        if (key === "workspace") result.workspace = value;
      }
      continue;
    }
    if (section === "api") {
      if (key === "key" && value) result.apiKey = value;
      else if (key === "expires_at" && value) result.expiresAt = value;
    }
  }
  return result;
}

function isNumericText(value: string): boolean {
  if (!value) return false;
  let seenDot = false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 48 && code <= 57) continue;
    if (code === 46 && !seenDot) {
      seenDot = true;
      continue;
    }
    return false;
  }
  return true;
}

/** Parses a Render CLI `api.expires_at` timestamp (Unix seconds, milliseconds, or ISO string). */
export function parseExpiresAtMs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (isNumericText(trimmed)) {
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
    // Unix epoch seconds are around 1e9-1e10; epoch milliseconds are >= 1e12.
    return numeric < 1e12 ? Math.round(numeric * 1000) : Math.round(numeric);
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function renderCliConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicitDir = env.RENDER_CLI_CONFIG_DIR?.trim();
  if (explicitDir) return path.join(explicitDir, "cli.yaml");
  const home = process.platform === "win32" ? env.USERPROFILE || env.HOME || os.homedir() : env.HOME || env.USERPROFILE || os.homedir();
  return path.join(home, ".render", "cli.yaml");
}

function defaultCliRefresh(env: NodeJS.ProcessEnv): void {
  if (!onPath("render", env)) return;
  try {
    // Running a lightweight authenticated CLI read refreshes an expiring OAuth token in cli.yaml.
    execFileSync("render", ["workspace", "current", "-o", "text"], {
      env,
      stdio: "ignore",
      timeout: 15_000,
    });
  } catch {
    // If refresh fails, resolveRenderAuth reports a clear auth error without leaking secrets.
  }
}

/**
 * Resolves Render API credentials and workspace ID.
 * Checks `RENDER_API_KEY` + `RENDER_WORKSPACE_ID` first, then falls back to the Render CLI
 * configuration (`$RENDER_CLI_CONFIG_DIR/cli.yaml` or `$HOME/.render/cli.yaml`).
 */
export function resolveRenderAuth(options: ResolveRenderAuthOptions = {}): RenderAuth {
  const env = options.env ?? process.env;
  const nowMs = options.nowMs ?? Date.now;
  const envKey = env.RENDER_API_KEY?.trim();
  const envWorkspace = env.RENDER_WORKSPACE_ID?.trim();

  if (envKey) {
    if (!envWorkspace) {
      throw new Error("RENDER_API_KEY is set, but RENDER_WORKSPACE_ID is missing. Set RENDER_WORKSPACE_ID (for example tea-...).");
    }
    return { token: envKey, ownerId: envWorkspace, source: "env" };
  }

  const configFile = renderCliConfigPath(env);
  if (!existsSync(configFile)) {
    throw new Error("Render credentials not found. Run 'render login' and 'render workspace set', or set RENDER_API_KEY and RENDER_WORKSPACE_ID.");
  }

  const readConfig = (): ParsedCliYaml => parseRenderCliYaml(readFileSync(configFile, "utf8"));
  let parsed = readConfig();

  const expiresAtMs = parseExpiresAtMs(parsed.expiresAt);
  const needsRefresh = expiresAtMs !== undefined && expiresAtMs - nowMs() <= CLI_TOKEN_REFRESH_MARGIN_MS;
  if (needsRefresh) {
    const refresh = options.runCliRefresh ?? (() => defaultCliRefresh(env));
    refresh();
    if (existsSync(configFile)) parsed = readConfig();
  }

  const token = parsed.apiKey?.trim();
  const ownerId = envWorkspace || parsed.workspace?.trim();
  if (!token) {
    throw new Error("Render credentials not found in CLI config. Run 'render login' or set RENDER_API_KEY and RENDER_WORKSPACE_ID.");
  }
  if (!ownerId) {
    throw new Error("No Render workspace is selected. Run 'render workspace set' or set RENDER_WORKSPACE_ID.");
  }
  const refreshedExpiry = parseExpiresAtMs(parsed.expiresAt);
  if (refreshedExpiry !== undefined && refreshedExpiry <= nowMs()) {
    throw new Error("Render CLI login token has expired. Run 'render login' or set RENDER_API_KEY and RENDER_WORKSPACE_ID.");
  }
  return { token, ownerId, source: "cli" };
}
