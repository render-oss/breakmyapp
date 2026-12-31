import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { redactBriefText, redactString } from "../findings/redact.js";

/**
 * Maximum raw file size for `--brief`, checked before reading into memory so a large binary or
 * bundle fails upfront without large allocations.
 */
export const MAX_BRIEF_BYTES = 256 * 1024;

/**
 * Maximum UTF-8 character count for `--brief` (~8,000 tokens), so the full brief fits without
 * silent truncation alongside page evidence in `initialMessage`, `reviewMessage`, and
 * `surveyMessage` within `DEFAULT_MAX_TOKENS`.
 */
export const MAX_BRIEF_CHARS = 32_000;

export interface LoadedBrief {
  /** Redacted project-relative POSIX path (when inside `projectDir`) or basename, safe for logs and `summary.brief`. */
  displayPath: string;
  /** Redacted, line-normalized UTF-8 text of the product brief. */
  content: string;
  /** True when redaction replaced one or more secret-like values in the brief text. */
  redacted: boolean;
}

export interface LoadBriefOptions {
  cwd?: string;
  /** When true (such as MCP `run_test` tool input), the resolved file must stay inside `projectDir`. */
  confineToProject?: boolean;
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === code;
}

function isWithinDir(dir: string, target: string): boolean {
  const rel = path.relative(dir, target);
  return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Wraps untrusted text in a backtick code fence longer than any contiguous run of backticks inside
 * `text`, so Markdown code fences in a brief cannot close the untrusted block.
 */
export function fenceUntrusted(text: string, language = "text"): string {
  let longest = 2;
  let current = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 96) {
      current += 1;
      if (current > longest) longest = current;
    } else {
      current = 0;
    }
  }
  const ticks = "`".repeat(longest + 1);
  return `${ticks}${language}\n${text}\n${ticks}`;
}

function safeErrorLabel(rawPath: string, projectDir: string, fullPath: string): string {
  const resolvedProject = path.resolve(projectDir);
  if (isWithinDir(resolvedProject, fullPath)) {
    return redactString(path.relative(resolvedProject, fullPath).split(path.sep).join("/"));
  }
  if (path.isAbsolute(rawPath)) {
    return redactString(path.basename(rawPath));
  }
  return redactString(rawPath);
}

/**
 * Reads, validates, and redacts a `--brief` product context file upfront. Throws a concise error on
 * missing, non-regular, escaping-symlink, binary, invalid-UTF-8, empty, or oversized files.
 */
export function loadProductBrief(rawPath: string, projectDir: string, options: LoadBriefOptions = {}): LoadedBrief {
  const cwd = options.cwd ?? process.cwd();
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    throw new Error("--brief requires a path to a UTF-8 text or Markdown file.");
  }
  const fullPath = path.resolve(cwd, trimmed);
  const label = safeErrorLabel(trimmed, projectDir, fullPath);
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(fullPath);
  } catch (error) {
    if (isErrno(error, "ENOENT")) {
      throw new Error(`Product brief not found: ${label}`, { cause: error });
    }
    const detail = redactString(error instanceof Error ? error.message.split("\n")[0] ?? "" : String(error));
    throw new Error(`Could not read product brief ${label}: ${detail}`, { cause: error });
  }
  if (!stats.isFile()) {
    throw new Error(`Product brief ${label} is not a regular file.`);
  }
  let realTarget: string;
  try {
    realTarget = realpathSync(fullPath);
  } catch (error) {
    const detail = redactString(error instanceof Error ? error.message.split("\n")[0] ?? "" : String(error));
    throw new Error(`Could not resolve product brief ${label}: ${detail}`, { cause: error });
  }
  const resolvedProject = path.resolve(projectDir);
  const realProject = existsSync(resolvedProject) ? realpathSync(resolvedProject) : resolvedProject;
  const lexicalInsideProject = isWithinDir(resolvedProject, fullPath) || isWithinDir(realProject, fullPath);
  const realInsideProject = isWithinDir(realProject, realTarget);
  if (lexicalInsideProject && !realInsideProject) {
    throw new Error(`Product brief ${label} resolves outside the project directory.`);
  }
  if (options.confineToProject && !realInsideProject) {
    throw new Error(`Product brief ${label} must be inside the project directory.`);
  }
  if (stats.size > MAX_BRIEF_BYTES) {
    throw new Error(
      `Product brief ${label} is ${stats.size.toLocaleString("en-US")} bytes (max ${MAX_BRIEF_BYTES.toLocaleString("en-US")} bytes). Pass a concise UTF-8 text or Markdown brief.`,
    );
  }
  let raw: Buffer;
  try {
    raw = readFileSync(realTarget);
  } catch (error) {
    const detail = redactString(error instanceof Error ? error.message.split("\n")[0] ?? "" : String(error));
    throw new Error(`Could not read product brief ${label}: ${detail}`, { cause: error });
  }
  if (raw.includes(0)) {
    throw new Error(`Product brief ${label} is not valid UTF-8 text.`);
  }
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch (error) {
    throw new Error(`Product brief ${label} is not valid UTF-8 text.`, { cause: error });
  }
  const normalized = decoded.split("\r\n").join("\n").split("\r").join("\n").trim();
  if (normalized.length === 0) {
    throw new Error(`Product brief ${label} is empty. Pass a file describing expected product behavior, or leave out --brief.`);
  }
  const charCount = [...normalized].length;
  if (charCount > MAX_BRIEF_CHARS) {
    throw new Error(
      `Product brief ${label} is ${charCount.toLocaleString("en-US")} characters (max ${MAX_BRIEF_CHARS.toLocaleString("en-US")}). Pass a focused product or feature brief.`,
    );
  }
  const content = redactBriefText(normalized);
  const displayRaw = realInsideProject
    ? path.relative(realProject, realTarget).split(path.sep).join("/")
    : path.basename(fullPath);
  return { displayPath: redactString(displayRaw), content, redacted: content !== normalized };
}
