import { execFileSync } from "node:child_process";
import { routeHash } from "../core/scope.js";

/** A normalized URL route pattern inferred from a changed file in git. */
export interface ChangedRoute {
  /** Human-readable route pattern, such as "/settings/billing", "/projects/:id", or "/settings/*". */
  pattern: string;
  /**
   * Lowercase URL path segments: literal segments, ":id" (any 1 segment),
   * ":rest" (1 or more segments), or ":opt_rest" (0 or more segments).
   */
  segments: readonly string[];
  /** True for non-root layout files, matching the route and any descendant path under it. */
  prefix: boolean;
}

/** Result of resolving git changes into prioritized routes. */
export interface DiffResolution {
  /** Concise description of the git comparison that ran (for example "origin/main...HEAD + working tree"). */
  source: string;
  /** Repo-relative changed file paths (POSIX slashes). */
  files: string[];
  /** Deduplicated changed routes in discovery order. */
  routes: ChangedRoute[];
  /** True when three-dot merge-base diff fell back to two-dot diff in a shallow clone. */
  shallowFallback?: boolean;
}

const NOISE_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".output",
  "coverage",
  "breakmyapp-results",
  ".breakmyapp",
  "__tests__",
  "__mocks__",
  "test",
  "tests",
  "e2e",
  "cypress",
  "playwright",
  "migrations",
  "prisma",
  "drizzle",
  ".github",
]);

const NOISE_SUBSTRINGS = [".test.", ".spec.", ".stories."];

const NOISE_EXTENSIONS = new Set([
  ".d.ts",
  ".map",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".woff",
  ".woff2",
  ".lock",
  ".json",
  ".yml",
  ".yaml",
  ".toml",
  ".sql",
]);

const NEXT_APP_EXTS = new Set([".tsx", ".ts", ".jsx", ".js", ".mdx"]);
const NEXT_APP_STEMS = new Set(["page", "layout", "loading", "error", "default", "template"]);
const PAGE_EXTS = new Set([".tsx", ".ts", ".jsx", ".js", ".vue", ".astro", ".svelte", ".mdx", ".html"]);
const CODE_EXTS = new Set([".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".vue", ".astro", ".svelte", ".mdx"]);
const VIEW_EXTS = new Set([".tsx", ".ts", ".jsx", ".js", ".vue", ".svelte", ".ejs", ".hbs", ".pug", ".njk", ".html", ".erb", ".twig", ".blade.php", ".jinja", ".j2"]);
const SPECIAL_PAGE_STEMS = new Set(["_app", "_document", "_error", "_layout", "404", "500"]);
const VIEW_IGNORE_DIRS = new Set(["partials", "layouts", "shared", "components"]);
const WORKSPACE_CONTAINERS = new Set(["apps", "packages", "services"]);
const WORKSPACE_SINGLES = new Set(["client", "web", "frontend", "ui", "server", "backend"]);
const ROUTE_ROOTS = new Set(["app", "pages", "routes", "views", "templates", "public"]);

function hasControlOrSpace(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code <= 32 || code === 127) return true;
  }
  return false;
}

function isSafeSegmentChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) || // a-z
    (code >= 48 && code <= 57) || // 0-9
    code === 45 || // -
    code === 95 || // _
    code === 46 || // .
    code === 58 // :
  );
}

function isSafeSegment(segment: string): boolean {
  if (!segment) return false;
  for (let index = 0; index < segment.length; index += 1) {
    if (!isSafeSegmentChar(segment.charCodeAt(index))) return false;
  }
  return true;
}

function splitFileExtension(fileName: string, allowedExts: ReadonlySet<string>): { stem: string; ext: string } | undefined {
  const lower = fileName.toLowerCase();
  for (const ext of allowedExts) {
    if (lower.endsWith(ext) && fileName.length > ext.length) {
      return { stem: fileName.slice(0, fileName.length - ext.length), ext };
    }
  }
  return undefined;
}

function isNoiseFile(parts: readonly string[]): boolean {
  for (let index = 0; index < parts.length - 1; index += 1) {
    if (NOISE_DIRS.has(parts[index]!.toLowerCase())) return true;
  }
  const fileName = (parts.at(-1) ?? "").toLowerCase();
  if (!fileName) return true;
  for (const marker of NOISE_SUBSTRINGS) {
    if (fileName.includes(marker)) return true;
  }
  for (const ext of NOISE_EXTENSIONS) {
    if (fileName.endsWith(ext)) return true;
  }
  return false;
}

function stripInterceptPrefix(segment: string): string {
  const prefixes = ["(..)(..)", "(...)", "(..)", "(.)"];
  for (const prefix of prefixes) {
    if (segment.startsWith(prefix) && segment.length > prefix.length) {
      return segment.slice(prefix.length);
    }
  }
  return segment;
}

function normalizeDynamicSegment(raw: string): string | undefined {
  const stripped = stripInterceptPrefix(raw);
  if (!stripped) return undefined;
  // Route group "(marketing)" or parallel slot "@modal" adds no URL segment.
  if (stripped.startsWith("(") && stripped.endsWith(")")) return undefined;
  if (stripped.startsWith("@")) return undefined;
  if (stripped.startsWith("[[...") && stripped.endsWith("]]") && stripped.length > 7) return ":opt_rest";
  if (stripped.startsWith("[[") && stripped.endsWith("]]") && stripped.length > 4) return ":id";
  if (stripped.startsWith("[...") && stripped.endsWith("]") && stripped.length > 5) return ":rest";
  if (stripped.startsWith("[") && stripped.endsWith("]") && stripped.length > 2) return ":id";
  if (stripped === "$") return ":opt_rest";
  if (stripped.startsWith("$") && stripped.length > 1) return ":id";
  if (stripped.startsWith(":") && stripped.length > 1) return ":id";
  const lower = stripped.toLowerCase();
  return isSafeSegment(lower) ? lower : undefined;
}

function normalizeSegments(rawSegments: readonly string[]): string[] | undefined {
  const out: string[] = [];
  for (const raw of rawSegments) {
    if (!raw) continue;
    const stripped = stripInterceptPrefix(raw);
    if ((stripped.startsWith("(") && stripped.endsWith(")")) || stripped.startsWith("@")) continue;
    const normalized = normalizeDynamicSegment(stripped);
    if (!normalized) return undefined;
    out.push(normalized);
  }
  return out;
}

function findRouteRoot(parts: readonly string[]): { root: string; rest: string[] } | undefined {
  let index = 0;
  if (parts.length - index >= 3 && WORKSPACE_CONTAINERS.has(parts[index]!.toLowerCase())) {
    index += 2;
  } else if (parts.length - index >= 2 && WORKSPACE_SINGLES.has(parts[index]!.toLowerCase())) {
    index += 1;
  }
  if (parts.length - index >= 2 && parts[index]!.toLowerCase() === "src") {
    index += 1;
  }
  if (index >= parts.length - 1) return undefined;
  const root = parts[index]!.toLowerCase();
  if (!ROUTE_ROOTS.has(root)) return undefined;
  return { root, rest: parts.slice(index + 1) };
}

function parseRemixParts(dirParts: readonly string[], stem: string): string[] | undefined {
  const rawSegments: string[] = [];
  const pushDotTokens = (value: string, dropTrailingIndex: boolean) => {
    const dotParts = value.split(".");
    for (let index = 0; index < dotParts.length; index += 1) {
      const part = dotParts[index]!;
      if (!part) continue;
      const lower = part.toLowerCase();
      const isLast = index === dotParts.length - 1;
      if (dropTrailingIndex && isLast && (lower === "index" || lower === "_index" || lower === "route")) continue;
      if (part.startsWith("_")) continue;
      // Remix pathless-parent escape uses a trailing underscore (such as teams_.$id -> /teams/:id).
      const cleaned = part.length > 1 && part.endsWith("_") ? part.slice(0, -1) : part;
      rawSegments.push(cleaned);
    }
  };
  for (const dir of dirParts) {
    pushDotTokens(dir, true);
  }
  pushDotTokens(stem, true);
  return normalizeSegments(rawSegments);
}

function formatPattern(segments: readonly string[], prefix: boolean): string {
  if (segments.length === 0) return "/";
  const rendered = segments.map((segment) => (segment === ":rest" || segment === ":opt_rest" ? "*" : segment));
  const base = `/${rendered.join("/")}`;
  return prefix && rendered.at(-1) !== "*" ? `${base}/*` : base;
}

function inferRouteFromFile(filePath: string): ChangedRoute | undefined {
  let cleaned = filePath.split("\\").join("/");
  while (cleaned.startsWith("./")) cleaned = cleaned.slice(2);
  while (cleaned.startsWith("/")) cleaned = cleaned.slice(1);
  if (!cleaned) return undefined;
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length < 2 || isNoiseFile(parts)) return undefined;

  const located = findRouteRoot(parts);
  if (!located || located.rest.length === 0) return undefined;
  const { root, rest } = located;
  const fileName = rest.at(-1)!;
  const dirs = rest.slice(0, -1);

  if (root === "public") {
    const parsed = splitFileExtension(fileName, new Set([".html"]));
    if (!parsed) return undefined;
    const raw = parsed.stem.toLowerCase() === "index" ? dirs : [...dirs, parsed.stem];
    const segments = normalizeSegments(raw);
    if (!segments) return undefined;
    return { pattern: formatPattern(segments, false), segments, prefix: false };
  }

  if (root === "views" || root === "templates") {
    const parsed = splitFileExtension(fileName, VIEW_EXTS);
    if (!parsed || parsed.stem.startsWith("_")) return undefined;
    if (dirs.some((dir) => VIEW_IGNORE_DIRS.has(dir.toLowerCase()) || dir.startsWith("_"))) return undefined;
    const raw = parsed.stem.toLowerCase() === "index" ? dirs : [...dirs, parsed.stem];
    const segments = normalizeSegments(raw);
    if (!segments) return undefined;
    return { pattern: formatPattern(segments, false), segments, prefix: false };
  }

  if (root === "app") {
    // Remix / React Router under app/routes/...
    if (dirs[0]?.toLowerCase() === "routes") {
      const parsed = splitFileExtension(fileName, PAGE_EXTS);
      if (!parsed) return undefined;
      const routeDirs = dirs.slice(1);
      if (routeDirs[0]?.toLowerCase() === "api") {
        const apiDirs = routeDirs.slice(1);
        const raw = parsed.stem.toLowerCase() === "index" || parsed.stem.toLowerCase() === "route" ? apiDirs : [...apiDirs, parsed.stem];
        const segments = normalizeSegments(raw);
        if (!segments || segments.length === 0) return undefined;
        return { pattern: formatPattern(segments, false), segments, prefix: false };
      }
      const segments = parseRemixParts(routeDirs, parsed.stem);
      if (!segments) return undefined;
      return { pattern: formatPattern(segments, false), segments, prefix: false };
    }

    // Next.js App Router API handlers under app/api/... -> map to corresponding UI route prefix.
    if (dirs[0]?.toLowerCase() === "api") {
      const parsed = splitFileExtension(fileName, CODE_EXTS);
      if (!parsed) return undefined;
      const apiDirs = dirs.slice(1);
      const lowerStem = parsed.stem.toLowerCase();
      const raw = lowerStem === "route" || lowerStem === "index" ? apiDirs : [...apiDirs, parsed.stem];
      const segments = normalizeSegments(raw);
      if (!segments || segments.length === 0) return undefined;
      return { pattern: formatPattern(segments, false), segments, prefix: false };
    }

    // Next.js App Router page/layout files under app/...
    const parsed = splitFileExtension(fileName, NEXT_APP_EXTS);
    if (!parsed) return undefined;
    const lowerStem = parsed.stem.toLowerCase();
    if (!NEXT_APP_STEMS.has(lowerStem)) return undefined;
    const segments = normalizeSegments(dirs);
    if (!segments) return undefined;
    const prefix = lowerStem === "layout" && segments.length > 0;
    return { pattern: formatPattern(segments, prefix), segments, prefix };
  }

  if (root === "pages") {
    const parsed = splitFileExtension(fileName, PAGE_EXTS);
    if (!parsed) return undefined;
    const lowerStem = parsed.stem.toLowerCase();
    if (dirs[0]?.toLowerCase() === "api") {
      const apiDirs = dirs.slice(1);
      const raw = lowerStem === "index" ? apiDirs : [...apiDirs, parsed.stem];
      const segments = normalizeSegments(raw);
      if (!segments || segments.length === 0) return undefined;
      return { pattern: formatPattern(segments, false), segments, prefix: false };
    }
    if (SPECIAL_PAGE_STEMS.has(lowerStem) || parsed.stem.startsWith("_")) return undefined;
    const raw = lowerStem === "index" ? dirs : [...dirs, parsed.stem];
    const segments = normalizeSegments(raw);
    if (!segments) return undefined;
    return { pattern: formatPattern(segments, false), segments, prefix: false };
  }

  if (root === "routes") {
    const parsed = splitFileExtension(fileName, PAGE_EXTS);
    if (!parsed) return undefined;
    // SvelteKit files start with "+" (+page, +layout, +error, +server, plus optional @reset and .server).
    if (parsed.stem.startsWith("+")) {
      const beforeAt = parsed.stem.split("@")[0] ?? "";
      const base = (beforeAt.endsWith(".server") ? beforeAt.slice(0, -7) : beforeAt).toLowerCase();
      if (base === "+server") {
        if (dirs[0]?.toLowerCase() !== "api") return undefined;
        const segments = normalizeSegments(dirs.slice(1));
        if (!segments || segments.length === 0) return undefined;
        return { pattern: formatPattern(segments, false), segments, prefix: false };
      }
      if (base !== "+page" && base !== "+layout" && base !== "+error") return undefined;
      const segments = normalizeSegments(dirs);
      if (!segments) return undefined;
      const prefix = base === "+layout" && segments.length > 0;
      return { pattern: formatPattern(segments, prefix), segments, prefix };
    }

    // Express / Hono / Remix routes under routes/...
    const routeDirs = dirs[0]?.toLowerCase() === "api" ? dirs.slice(1) : dirs;
    const segments = parseRemixParts(routeDirs, parsed.stem);
    if (!segments) return undefined;
    if (dirs[0]?.toLowerCase() === "api" && segments.length === 0) return undefined;
    return { pattern: formatPattern(segments, false), segments, prefix: false };
  }

  return undefined;
}

/** Infer deduplicated URL route patterns from a list of repository-relative changed file paths. */
export function routesFromChangedFiles(files: readonly string[]): ChangedRoute[] {
  const bySegments = new Map<string, ChangedRoute>();
  for (const file of files) {
    const inferred = inferRouteFromFile(file);
    if (!inferred) continue;
    const key = inferred.segments.join("/");
    const existing = bySegments.get(key);
    if (!existing || (inferred.prefix && !existing.prefix)) {
      bySegments.set(key, inferred);
    }
  }
  return [...bySegments.values()];
}

function urlSegmentCandidates(rawUrl: string): string[][] | undefined {
  try {
    const parsed = new URL(rawUrl);
    const pathSegs = parsed.pathname
      .split("/")
      .filter((segment) => segment.length > 0)
      .map((segment) => segment.toLowerCase());
    const rawHash = routeHash(parsed.hash).split("?")[0] ?? "";
    const trimmedHash = rawHash.startsWith("#!") ? rawHash.slice(2) : rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
    const hashSegs = trimmedHash
      .split("/")
      .filter((segment) => segment.length > 0)
      .map((segment) => segment.toLowerCase());
    if (hashSegs.length === 0) return [pathSegs];
    if (pathSegs.length === 0) return [hashSegs];
    // Hash-routed SPAs may be mounted under a base path (such as /app#/settings): match either full or hash-relative path.
    return [[...pathSegs, ...hashSegs], hashSegs];
  } catch {
    return undefined;
  }
}

function matchExactSegments(urlSegs: readonly string[], routeSegs: readonly string[], prefix: boolean): boolean {
  const matchFrom = (uIndex: number, rIndex: number): boolean => {
    if (rIndex === routeSegs.length) {
      return prefix ? uIndex <= urlSegs.length : uIndex === urlSegs.length;
    }
    const token = routeSegs[rIndex]!;
    if (token === ":opt_rest") {
      for (let next = uIndex; next <= urlSegs.length; next += 1) {
        if (matchFrom(next, rIndex + 1)) return true;
      }
      return false;
    }
    if (token === ":rest") {
      for (let next = uIndex + 1; next <= urlSegs.length; next += 1) {
        if (matchFrom(next, rIndex + 1)) return true;
      }
      return false;
    }
    if (uIndex >= urlSegs.length) return false;
    if (token !== ":id" && token !== urlSegs[uIndex]) return false;
    return matchFrom(uIndex + 1, rIndex + 1);
  };
  return matchFrom(0, 0);
}

function matchStrictAncestor(urlSegs: readonly string[], routeSegs: readonly string[]): boolean {
  if (urlSegs.length === 0 || urlSegs.length >= routeSegs.length) return false;
  let matchedLiteral = false;
  for (let index = 0; index < urlSegs.length; index += 1) {
    const token = routeSegs[index]!;
    if (token === ":rest" || token === ":opt_rest") return false;
    if (token === ":id") continue;
    if (token !== urlSegs[index]) return false;
    matchedLiteral = true;
  }
  return matchedLiteral;
}

/**
 * Classifies a discovered URL against changed routes from git diff:
 * - "exact": matches a changed route (or a descendant of a changed non-root layout).
 * - "ancestor": a strict non-root path ancestor (such as "/settings" when "/settings/billing" changed).
 */
export function classifyChangedRoute(url: string, routes: readonly ChangedRoute[] | undefined): "exact" | "ancestor" | undefined {
  if (!routes || routes.length === 0) return undefined;
  const candidates = urlSegmentCandidates(url);
  if (!candidates) return undefined;
  let ancestor = false;
  for (const segs of candidates) {
    for (const route of routes) {
      if (matchExactSegments(segs, route.segments, route.prefix)) return "exact";
      if (!ancestor && matchStrictAncestor(segs, route.segments)) ancestor = true;
    }
  }
  return ancestor ? "ancestor" : undefined;
}

function runGit(cwd: string, args: string[]): { ok: true; stdout: string } | { ok: false; stderr: string } {
  try {
    const stdout = execFileSync("git", ["-c", "core.quotepath=false", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    });
    return { ok: true, stdout };
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr;
    const message = typeof stderr === "string" && stderr.trim() ? stderr.trim() : error instanceof Error ? error.message.split("\n")[0] ?? "" : String(error);
    return { ok: false, stderr: message };
  }
}

function resolveCommit(cwd: string, ref: string): string | undefined {
  const result = runGit(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.ok ? result.stdout.trim() || undefined : undefined;
}

function parseNullDelimited(stdout: string): string[] {
  return stdout.split("\0").filter(Boolean);
}

/**
 * Resolves changed files and inferred URL routes from git diff.
 * Fails with a clear error outside a git repository or when an explicit revision cannot be resolved.
 */
export function resolveGitDiff(diffArg: string | boolean, cwd = process.cwd()): DiffResolution {
  const auto = diffArg === true || diffArg === "" || diffArg === "auto";
  const explicitBase = auto ? undefined : String(diffArg).trim();
  if (!auto) {
    if (!explicitBase || explicitBase.startsWith("-") || explicitBase.includes("..") || hasControlOrSpace(explicitBase)) {
      throw new Error(`Invalid --diff git revision "${explicitBase ?? ""}".`);
    }
  }

  const rootResult = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!rootResult.ok || !rootResult.stdout.trim()) {
    throw new Error(`--diff requires a git repository (none found from ${cwd}).`);
  }
  const repoRoot = rootResult.stdout.trim();
  const headSha = resolveCommit(repoRoot, "HEAD");

  let baseRef: string | undefined;
  let baseSha: string | undefined;
  if (explicitBase) {
    baseSha = resolveCommit(repoRoot, explicitBase);
    if (!baseSha) {
      throw new Error(`--diff could not resolve git revision "${explicitBase}".`);
    }
    baseRef = explicitBase;
  }

  // Uncommitted tracked modifications (including deletions and rename sources) + untracked files.
  const workingTreeFiles: string[] = [];
  if (headSha) {
    const wt = runGit(repoRoot, ["diff", "-z", "--no-renames", "--name-only", "--diff-filter=ACDMR", "HEAD", "--"]);
    if (!wt.ok) {
      throw new Error(`--diff failed to inspect working tree changes${wt.stderr ? `: ${wt.stderr}` : "."}`);
    }
    workingTreeFiles.push(...parseNullDelimited(wt.stdout));
  } else {
    const staged = runGit(repoRoot, ["diff", "-z", "--no-renames", "--name-only", "--diff-filter=ACDMR", "--cached", "--"]);
    if (!staged.ok) {
      throw new Error(`--diff failed to inspect staged changes${staged.stderr ? `: ${staged.stderr}` : "."}`);
    }
    workingTreeFiles.push(...parseNullDelimited(staged.stdout));
  }
  const untracked = runGit(repoRoot, ["ls-files", "-z", "--others", "--exclude-standard"]);
  if (!untracked.ok) {
    throw new Error(`--diff failed to list untracked files${untracked.stderr ? `: ${untracked.stderr}` : "."}`);
  }
  workingTreeFiles.push(...parseNullDelimited(untracked.stdout));

  if (auto && headSha) {
    const candidates: string[] = [];
    const originHead = runGit(repoRoot, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
    if (originHead.ok && originHead.stdout.trim()) candidates.push(originHead.stdout.trim());
    candidates.push("origin/main", "origin/master", "main", "master");
    for (const candidate of candidates) {
      const sha = resolveCommit(repoRoot, candidate);
      if (sha) {
        baseRef = candidate;
        baseSha = sha;
        break;
      }
    }
    if (!baseRef && workingTreeFiles.length === 0) {
      const prevSha = resolveCommit(repoRoot, "HEAD~1");
      if (prevSha) {
        baseRef = "HEAD~1";
        baseSha = prevSha;
      }
    }
  }

  const branchFiles: string[] = [];
  let shallowFallback = false;
  let branchSource: string | undefined;
  if (baseRef && baseSha && headSha && baseSha !== headSha) {
    const threeDot = runGit(repoRoot, ["diff", "-z", "--no-renames", "--name-only", "--diff-filter=ACDMR", `${baseRef}...HEAD`, "--"]);
    if (threeDot.ok) {
      branchFiles.push(...parseNullDelimited(threeDot.stdout));
      branchSource = `${baseRef}...HEAD`;
    } else {
      const mergeBase = runGit(repoRoot, ["merge-base", baseRef, "HEAD"]);
      if (mergeBase.ok) {
        throw new Error(`--diff failed to compare ${baseRef}...HEAD${threeDot.stderr ? `: ${threeDot.stderr}` : "."}`);
      }
      const twoDot = runGit(repoRoot, ["diff", "-z", "--no-renames", "--name-only", "--diff-filter=ACDMR", baseRef, "HEAD", "--"]);
      if (!twoDot.ok) {
        throw new Error(`--diff failed to compare ${baseRef} with HEAD${twoDot.stderr ? `: ${twoDot.stderr}` : "."}`);
      }
      branchFiles.push(...parseNullDelimited(twoDot.stdout));
      shallowFallback = true;
      branchSource = `${baseRef}..HEAD (shallow)`;
    }
  } else if (baseRef && workingTreeFiles.length === 0) {
    branchSource = baseRef;
  }

  const files = [...new Set([...branchFiles, ...workingTreeFiles])];
  const routes = routesFromChangedFiles(files);
  const source =
    branchSource && workingTreeFiles.length > 0
      ? `${branchSource} + working tree`
      : workingTreeFiles.length > 0
        ? "working tree"
        : (branchSource ?? "HEAD");

  return {
    source,
    files,
    routes,
    ...(shallowFallback ? { shallowFallback: true } : {}),
  };
}
