import { execFileSync } from "node:child_process";
import { TraceMap, originalPositionFor, type SourceMapInput } from "@jridgewell/trace-mapping";
import type { Finding } from "../core/types.js";
import { checksOf } from "../findings/assertion.js";

/** A place in the project that is likely to hold the bug. */
export interface SourceHint {
  file: string;
  line: number;
  reason: string;
}

const MAX_TEXT_MATCHES = 5;
const MAX_FRAMES = 5;
const FETCH_TIMEOUT_MS = 3_000;

function git(projectDir: string, args: string[]): string | undefined {
  try {
    return execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 * 1024 * 1024 });
  } catch (error) {
    // git grep exits 1 when nothing matches.
    const stdout = (error as { stdout?: string }).stdout;
    return typeof stdout === "string" ? stdout : undefined;
  }
}

/** Every file git tracks in the project, relative to the project folder. Empty outside a repository. */
export function trackedFiles(projectDir: string): string[] {
  return (git(projectDir, ["ls-files", "-z"]) ?? "").split("\0").filter(Boolean);
}

/** Files that hold no source: lockfiles and BreakMyApp's own output. */
function isNoise(file: string): boolean {
  return /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|breakmyapp-results\/)/.test(file) || /\.(min\.js|map|snap)$/.test(file);
}

/**
 * The tracked file that a source-map source or a script path names. Bundlers prefix sources with
 * their own schemes, such as webpack://app/./src/page.tsx, so the match is on the longest path suffix.
 */
export function matchTrackedFile(source: string, files: readonly string[]): string | undefined {
  const cleaned = source
    .replace(/^[a-z][\w+.-]*:\/\/+[^/]*\//i, "")
    .replace(/[?#].*$/, "")
    .replace(/^(\.\.?\/)+/, "")
    .replace(/^\/+/, "");
  const segments = cleaned.split("/").filter((segment) => segment && segment !== ".");
  for (let start = 0; start < segments.length; start += 1) {
    const suffix = segments.slice(start).join("/");
    const matches = files.filter((file) => file === suffix || file.endsWith(`/${suffix}`));
    // A bare file name such as index.js matches too much to point at anything.
    if (matches.length === 1 && (segments.length - start > 1 || files.length < 50)) return matches[0];
    if (matches.length > 1) return undefined;
  }
  return undefined;
}

interface Frame {
  url: string;
  line: number;
  column: number;
}

/** Script frames from the stack traces and messages of the finding's console evidence. */
export function stackFrames(finding: Pick<Finding, "evidence">): Frame[] {
  const frames: Frame[] = [];
  const seen = new Set<string>();
  for (const event of finding.evidence.console) {
    for (const match of `${event.stack ?? ""}\n${event.text}`.matchAll(/(https?:\/\/[^\s()'"]+?):(\d+):(\d+)/g)) {
      const key = match[0];
      if (seen.has(key)) continue;
      seen.add(key);
      frames.push({ url: match[1]!, line: Number(match[2]), column: Number(match[3]) });
    }
  }
  return frames.slice(0, MAX_FRAMES);
}

async function fetchText(url: string): Promise<{ text: string; headers: Headers } | undefined> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) return undefined;
    return { text: await response.text(), headers: response.headers };
  } catch {
    return undefined;
  }
}

async function loadSourceMap(scriptUrl: string, cache: Map<string, TraceMap | null>): Promise<TraceMap | undefined> {
  if (cache.has(scriptUrl)) return cache.get(scriptUrl) ?? undefined;
  let map: TraceMap | null = null;
  const script = await fetchText(scriptUrl);
  const reference =
    script?.headers.get("sourcemap") ?? script?.headers.get("x-sourcemap") ?? script?.text.match(/\/[/*][#@]\s*sourceMappingURL=([^\s*]+)/)?.[1];
  if (reference) {
    try {
      const mapUrl = new URL(reference, scriptUrl);
      const raw =
        mapUrl.protocol === "data:"
          ? Buffer.from(decodeURIComponent(mapUrl.pathname.split(",")[1] ?? ""), mapUrl.pathname.includes(";base64,") ? "base64" : "utf8").toString("utf8")
          : (await fetchText(mapUrl.toString()))?.text;
      if (raw) map = new TraceMap(JSON.parse(raw) as SourceMapInput, mapUrl.toString());
    } catch {
      map = null;
    }
  }
  cache.set(scriptUrl, map);
  return map ?? undefined;
}

/** Stack frames mapped to project files, through the app's source maps when it serves them. */
export async function frameHints(finding: Pick<Finding, "evidence">, files: readonly string[]): Promise<SourceHint[]> {
  const hints: SourceHint[] = [];
  const maps = new Map<string, TraceMap | null>();
  for (const frame of stackFrames(finding)) {
    const map = await loadSourceMap(frame.url, maps);
    if (map) {
      const position = originalPositionFor(map, { line: frame.line, column: Math.max(0, frame.column - 1) });
      const file = position.source ? matchTrackedFile(position.source, files) : undefined;
      if (file && position.line) {
        hints.push({ file, line: position.line, reason: `stack frame ${frame.url}:${frame.line}:${frame.column}, mapped through its source map` });
        continue;
      }
    }
    // A script served as it is in the repository, without a build step.
    let pathname = "";
    try {
      pathname = new URL(frame.url).pathname;
    } catch {
      continue;
    }
    const file = matchTrackedFile(pathname, files);
    if (file && /\.(m?js|cjs|jsx?|tsx?)$/.test(file)) hints.push({ file, line: frame.line, reason: `stack frame ${frame.url}:${frame.line}:${frame.column}` });
  }
  return hints;
}

/** The exact strings worth a search: the wrong text, the wrong address, and the address a clicked link points to. */
export function searchStrings(finding: Pick<Finding, "assertion" | "steps" | "category">): string[] {
  const strings: string[] = [];
  const assertion = finding.assertion;
  const checks = assertion ? checksOf(assertion) : [];
  for (const check of checks) {
    if (check.kind === "visible_text" || check.kind === "url_contains" || check.kind === "console_error" || check.kind === "field_value") strings.push(check.value);
    if (check.element?.text) strings.push(check.element.text);
    if (check.element?.label) strings.push(check.element.label);
    if (check.kind === "http_status" && check.url) {
      try {
        strings.push(new URL(check.url).pathname);
      } catch {
        // Not an address.
      }
    }
  }
  if (checks.some((check) => check.kind === "url_contains") || finding.category === "navigation") {
    for (const step of finding.steps) {
      const href = step.kind === "click" ? step.locator?.css?.match(/a\[href="([^"]+)"\]/g)?.at(-1)?.slice(8, -2) : undefined;
      if (href) strings.push(href.replace(/\\"/g, '"'));
    }
  }
  return [...new Set(strings.map((value) => value.trim()).filter((value) => value.length >= 3 && value !== "/"))];
}

/** Prose files mention a string more often than they produce it, so they rank after code. */
function isProse(file: string): boolean {
  return /\.(md|mdx|txt|rst)$/i.test(file) || /(^|\/)(docs?|CHANGELOG)/i.test(file);
}

/** Lines in git-tracked files that contain the strings, the first five in all, code before prose. */
export function textHints(finding: Pick<Finding, "assertion" | "steps" | "category">, projectDir: string): SourceHint[] {
  const hints: SourceHint[] = [];
  for (const value of searchStrings(finding)) {
    const output = git(projectDir, ["grep", "-n", "-I", "-F", "--full-name", "-e", value]) ?? "";
    for (const line of output.split("\n")) {
      const match = line.match(/^(.+?):(\d+):/);
      if (!match || isNoise(match[1]!)) continue;
      hints.push({ file: match[1]!, line: Number(match[2]), reason: `contains "${value}"` });
    }
  }
  return hints.sort((a, b) => Number(isProse(a.file)) - Number(isProse(b.file))).slice(0, MAX_TEXT_MATCHES);
}

/** Likely source locations for a finding: mapped stack frames first, then text matches. */
export async function sourceHints(finding: Finding, projectDir: string): Promise<SourceHint[]> {
  const files = trackedFiles(projectDir);
  if (files.length === 0) return [];
  const hints = [...(await frameHints(finding, files)), ...textHints(finding, projectDir)];
  const seen = new Set<string>();
  return hints.filter((hint) => {
    const key = `${hint.file}:${hint.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
