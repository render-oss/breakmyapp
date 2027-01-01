import { isIP } from "node:net";

export const BROWSER_NAMES = ["chromium", "firefox", "webkit"] as const;
export type WorkflowBrowserName = (typeof BROWSER_NAMES)[number];
export type WorkflowSeverity = "critical" | "high" | "medium" | "low" | "informational";

export const WORKFLOW_COMMENT_MARKER = "<!-- breakmyapp-workflow-report -->";

/** Render Workflows `ctx.sleep` requires a duration of at least 5 seconds. */
export const MIN_POLL_INTERVAL_SECONDS = 5;
const DEFAULT_POLL_INTERVAL_SECONDS = 10;
const DEFAULT_READY_TIMEOUT_SECONDS = 600;
const DEFAULT_MAX_PAGES = 25;
const DEFAULT_MAX_ACTIONS = 100;
const MAX_COMMENT_ROWS = 12;

const SECRET_QUERY_KEYS = new Set([
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "auth",
  "authorization",
  "key",
  "api_key",
  "apikey",
  "secret",
  "client_secret",
  "password",
  "passwd",
  "pass",
  "pwd",
  "session",
  "session_id",
  "sid",
  "sig",
  "signature",
  "jwt",
  "code",
  "credential",
  "credentials",
]);

const SEVERITY_ORDER: Record<WorkflowSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  informational: 4,
};

export interface ExpectedHeader {
  name: string;
  value: string;
}

export interface QaPreviewInput {
  /** Target preview or staging URL to test. Must not contain embedded credentials or secret query parameters. */
  url: string;
  /** Browsers to fan out in parallel. Defaults to chromium, firefox, and webkit. */
  browsers?: WorkflowBrowserName[];
  /** Where BreakMyApp executes the browser: "render" (default, Render Sandboxes) or "local" (local dev only). */
  sandbox?: "render" | "local";
  /** Maximum time to wait for `url` to answer before failing, in seconds. Defaults to 600. */
  readyTimeoutSeconds?: number;
  /** Delay between readiness probes, in seconds (minimum 5 per Render Workflows ctx.sleep). Defaults to 10. */
  pollIntervalSeconds?: number;
  /** Optional header that must match before readiness succeeds (for example a deploy SHA header). */
  expectedHeader?: ExpectedHeader;
  /** Maximum pages per browser pass. Defaults to 25. */
  maxPages?: number;
  /** Maximum interactions per browser pass. Defaults to 100. */
  maxActions?: number;
  /** AI provider passed to BreakMyApp: auto, anthropic, openai, or none. Defaults to auto. */
  ai?: "auto" | "anthropic" | "openai" | "none";
  /** Whether to pass --allow-writes to BreakMyApp. Defaults to false. */
  allowWrites?: boolean;
  /** Optional GitHub repository in owner/name form for posting a PR summary comment. */
  githubRepo?: string;
  /** Optional pull request number in githubRepo. */
  prNumber?: number;
}

export interface NormalizedQaPreviewInput {
  url: string;
  browsers: WorkflowBrowserName[];
  sandbox: "render" | "local";
  readyTimeoutSeconds: number;
  pollIntervalSeconds: number;
  expectedHeader?: ExpectedHeader;
  maxPages: number;
  maxActions: number;
  ai: "auto" | "anthropic" | "openai" | "none";
  allowWrites: boolean;
  githubRepo?: string;
  prNumber?: number;
}

export interface BrowserPassInput {
  url: string;
  browser: WorkflowBrowserName;
  sandbox: "render" | "local";
  maxPages: number;
  maxActions: number;
  ai: "auto" | "anthropic" | "openai" | "none";
  allowWrites: boolean;
}

export interface PassFinding {
  id: string;
  title: string;
  severity: WorkflowSeverity;
  category: string;
  status: "confirmed" | "suspected";
  route: string;
  signature: string;
  repro: string;
  observed?: string;
}

export interface BrowserPassResult {
  browser: WorkflowBrowserName;
  runId: string;
  target: string;
  score: number | null;
  pages: number;
  interactions: number;
  durationMs: number;
  confirmedCount: number;
  suspectedCount: number;
  checksRan?: number;
  checksTotal?: number;
  notTestedCount?: number;
  unreadCount?: number;
  rateLimitedCount?: number;
  stoppedEarly?: string;
  agentError?: string;
  findings: PassFinding[];
}

export interface MergedFinding {
  signature: string;
  title: string;
  severity: WorkflowSeverity;
  category: string;
  status: "confirmed" | "suspected";
  route: string;
  repro: string;
  observed?: string;
  browsers: WorkflowBrowserName[];
  confirmedBrowsers: WorkflowBrowserName[];
  suspectedBrowsers: WorkflowBrowserName[];
  idsByBrowser: Record<string, string>;
}

export interface QaPreviewResult {
  url: string;
  browsers: WorkflowBrowserName[];
  sandbox: "render" | "local";
  confirmedTotal: number;
  suspectedTotal: number;
  lowestScore: number | null;
  incompleteCoverage: boolean;
  passes: BrowserPassResult[];
  mergedFindings: MergedFinding[];
  commentAction?: "created" | "updated" | "skipped";
}

export interface UrlReadinessResult {
  ready: boolean;
  status?: number;
  reason?: string;
}

function isSecretQueryKey(name: string): boolean {
  const lower = name.toLowerCase();
  if (SECRET_QUERY_KEYS.has(lower)) return true;
  return lower.endsWith("_token") || lower.endsWith("_secret") || lower.endsWith("_key") || lower.endsWith("apikey");
}

/** Returns true when a URL carries embedded userinfo or secret-like query parameters. */
export function hasUrlSecrets(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return true;
    for (const [key] of parsed.searchParams) {
      if (isSecretQueryKey(key)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Strips userinfo and redacts secret-bearing query values before logging or posting a URL. */
export function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = "";
    parsed.password = "";
    for (const key of [...parsed.searchParams.keys()]) {
      if (isSecretQueryKey(key)) parsed.searchParams.set(key, "REDACTED");
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

function isSafeRepoSegment(segment: string): boolean {
  if (!segment || segment === "." || segment === "..") return false;
  for (let index = 0; index < segment.length; index += 1) {
    const code = segment.charCodeAt(index);
    const ok =
      (code >= 97 && code <= 122) ||
      (code >= 65 && code <= 90) ||
      (code >= 48 && code <= 57) ||
      code === 45 ||
      code === 95 ||
      code === 46;
    if (!ok) return false;
  }
  return true;
}

export function isValidGitHubRepo(repo: string): boolean {
  const parts = repo.split("/");
  return parts.length === 2 && isSafeRepoSegment(parts[0]!) && isSafeRepoSegment(parts[1]!);
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0", "::", "[::]"]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_READINESS_REDIRECTS = 5;

function stripIpv6Brackets(hostname: string): string {
  const lower = hostname.toLowerCase();
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
}

export function isLocalHost(hostname: string): boolean {
  const host = stripIpv6Brackets(hostname);
  return LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost") || (isIP(host) === 4 && host.startsWith("127."));
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  const [a, b] = parts;
  if (a === undefined || b === undefined) return false;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

export function isPrivateNetworkHost(hostname: string): boolean {
  const host = stripIpv6Brackets(hostname);
  if (host === "metadata.google.internal" || host.endsWith(".internal") || host.endsWith(".local")) {
    return true;
  }
  const version = isIP(host);
  if (version === 4) return isPrivateIPv4(host);
  if (version === 6) {
    if (host === "::1" || host === "::" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80")) {
      return true;
    }
    if (host.startsWith("::ffff:")) {
      const mapped = host.slice("::ffff:".length);
      if (isIP(mapped) === 4) return isPrivateIPv4(mapped);
      const hexParts = mapped.split(":");
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0]!, 16);
        const lo = Number.parseInt(hexParts[1]!, 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isPrivateIPv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
        }
      }
    }
  }
  return false;
}

export function normalizeQaInput(raw: QaPreviewInput): NormalizedQaPreviewInput {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(raw.url);
  } catch {
    throw new Error(`Invalid preview URL: "${redactUrl(raw.url)}".`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Preview URL must use http or https, not "${parsedUrl.protocol}".`);
  }
  if (hasUrlSecrets(parsedUrl.toString())) {
    throw new Error("Preview URL must not include credentials or secret query parameters; Render Workflows retains flow inputs.");
  }

  const sandbox = raw.sandbox ?? "render";
  if (sandbox !== "render" && sandbox !== "local") {
    throw new Error(`sandbox must be "render" or "local", not "${String(sandbox)}".`);
  }

  const local = isLocalHost(parsedUrl.hostname);
  if (local && sandbox === "render") {
    throw new Error(
      `Preview URL "${redactUrl(parsedUrl.toString())}" targets localhost, which a Render Sandbox cannot reach. Pass a public preview URL or set sandbox: "local".`,
    );
  }
  if (!local && isPrivateNetworkHost(parsedUrl.hostname)) {
    throw new Error(
      `${parsedUrl.hostname} is a private-network address. Only public origins (or localhost with sandbox: "local") are supported.`,
    );
  }

  const requestedBrowsers = raw.browsers?.length ? raw.browsers : [...BROWSER_NAMES];
  const browsers: WorkflowBrowserName[] = [];
  for (const browser of requestedBrowsers) {
    if (!(BROWSER_NAMES as readonly string[]).includes(browser)) {
      throw new Error(`Unsupported browser "${String(browser)}". Expected chromium, firefox, or webkit.`);
    }
    if (!browsers.includes(browser)) browsers.push(browser);
  }

  const ai = raw.ai ?? "auto";
  if (!["auto", "anthropic", "openai", "none"].includes(ai)) {
    throw new Error(`ai must be auto, anthropic, openai, or none, not "${String(ai)}".`);
  }

  const pollIntervalSeconds = Math.max(
    MIN_POLL_INTERVAL_SECONDS,
    Math.floor(raw.pollIntervalSeconds ?? DEFAULT_POLL_INTERVAL_SECONDS),
  );
  const readyTimeoutSeconds = Math.max(0, Math.floor(raw.readyTimeoutSeconds ?? DEFAULT_READY_TIMEOUT_SECONDS));
  const maxPages = Math.max(1, Math.floor(raw.maxPages ?? DEFAULT_MAX_PAGES));
  const maxActions = Math.max(1, Math.floor(raw.maxActions ?? DEFAULT_MAX_ACTIONS));

  if (raw.githubRepo !== undefined && !isValidGitHubRepo(raw.githubRepo)) {
    throw new Error(`Invalid githubRepo "${raw.githubRepo}". Expected "owner/name".`);
  }
  if (raw.prNumber !== undefined && (!Number.isInteger(raw.prNumber) || raw.prNumber <= 0)) {
    throw new Error(`Invalid prNumber "${String(raw.prNumber)}". Expected a positive integer.`);
  }

  return {
    url: parsedUrl.toString(),
    browsers,
    sandbox,
    readyTimeoutSeconds,
    pollIntervalSeconds,
    ...(raw.expectedHeader ? { expectedHeader: raw.expectedHeader } : {}),
    maxPages,
    maxActions,
    ai,
    allowWrites: Boolean(raw.allowWrites),
    ...(raw.githubRepo ? { githubRepo: raw.githubRepo } : {}),
    ...(raw.prNumber ? { prNumber: raw.prNumber } : {}),
  };
}

/**
 * Computes the deterministic sequence of sleep durations (in seconds, each >= 5s) before giving up
 * on preview readiness without exceeding `readyTimeoutSeconds`.
 */
export function readinessSleepSchedule(readyTimeoutSeconds: number, pollIntervalSeconds: number): number[] {
  const interval = Math.max(MIN_POLL_INTERVAL_SECONDS, Math.floor(pollIntervalSeconds));
  const sleeps: number[] = [];
  let remaining = Math.max(0, Math.floor(readyTimeoutSeconds));
  while (remaining >= MIN_POLL_INTERVAL_SECONDS) {
    const next = Math.min(interval, remaining);
    sleeps.push(next);
    remaining -= next;
  }
  return sleeps;
}

/** Probes whether a Render Preview Environment URL is responding and optionally serving an expected header. */
export async function checkUrlReady(
  url: string,
  expectedHeader?: ExpectedHeader,
  fetchImpl: typeof fetch = fetch,
): Promise<UrlReadinessResult> {
  let initialUrl: URL;
  try {
    initialUrl = new URL(url);
  } catch {
    return { ready: false, reason: `Invalid URL "${redactUrl(url)}"` };
  }
  if (initialUrl.protocol !== "http:" && initialUrl.protocol !== "https:") {
    return { ready: false, reason: `Unsupported protocol "${initialUrl.protocol}"` };
  }
  const initialLocal = isLocalHost(initialUrl.hostname);
  if (!initialLocal && isPrivateNetworkHost(initialUrl.hostname)) {
    return { ready: false, reason: `Refused private-network host "${initialUrl.hostname}"` };
  }

  try {
    let currentUrl = initialUrl.toString();
    for (let redirects = 0; redirects <= MAX_READINESS_REDIRECTS; redirects += 1) {
      const response = await fetchImpl(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get("location");
        if (!location) {
          return { ready: false, status: response.status, reason: `HTTP ${response.status} redirect missing Location header` };
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          return { ready: false, status: response.status, reason: "Invalid redirect Location URL" };
        }
        if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
          return { ready: false, status: response.status, reason: `Refused redirect to protocol "${nextUrl.protocol}"` };
        }
        if (nextUrl.origin !== initialUrl.origin) {
          return { ready: false, status: response.status, reason: `Refused cross-origin redirect to "${nextUrl.origin}"` };
        }
        if (!initialLocal && isPrivateNetworkHost(nextUrl.hostname)) {
          return { ready: false, status: response.status, reason: `Refused private-network redirect to "${nextUrl.hostname}"` };
        }
        if (hasUrlSecrets(nextUrl.toString())) {
          return { ready: false, status: response.status, reason: "Refused redirect carrying URL credentials or secret parameters" };
        }
        if (redirects === MAX_READINESS_REDIRECTS) {
          return { ready: false, status: response.status, reason: `Exceeded ${MAX_READINESS_REDIRECTS} same-origin redirects` };
        }
        currentUrl = nextUrl.toString();
        continue;
      }

      if (response.status < 200 || response.status >= 400) {
        return { ready: false, status: response.status, reason: `HTTP ${response.status}` };
      }
      if (expectedHeader) {
        const actual = response.headers.get(expectedHeader.name);
        if (actual !== expectedHeader.value) {
          return {
            ready: false,
            status: response.status,
            reason: `Header ${expectedHeader.name} was "${actual ?? ""}", expected "${expectedHeader.value}"`,
          };
        }
      }
      return { ready: true, status: response.status };
    }
    return { ready: false, reason: `Exceeded ${MAX_READINESS_REDIRECTS} same-origin redirects` };
  } catch (error) {
    return {
      ready: false,
      reason: error instanceof Error ? error.message.split("\n")[0] : String(error),
    };
  }
}

/**
 * Merges findings from parallel browser passes by signature while keeping per-browser attribution.
 * Representative title, steps, and observed evidence always come from a confirming pass when one exists.
 */
export function mergeBrowserPasses(passes: readonly BrowserPassResult[]): MergedFinding[] {
  const bySignature = new Map<string, MergedFinding>();

  for (const pass of passes) {
    for (const finding of pass.findings) {
      const existing = bySignature.get(finding.signature);
      if (!existing) {
        bySignature.set(finding.signature, {
          signature: finding.signature,
          title: finding.title,
          severity: finding.severity,
          category: finding.category,
          status: finding.status,
          route: finding.route,
          repro: finding.repro,
          ...(finding.observed ? { observed: finding.observed } : {}),
          browsers: [pass.browser],
          confirmedBrowsers: finding.status === "confirmed" ? [pass.browser] : [],
          suspectedBrowsers: finding.status === "suspected" ? [pass.browser] : [],
          idsByBrowser: { [pass.browser]: finding.id },
        });
        continue;
      }

      if (!existing.browsers.includes(pass.browser)) existing.browsers.push(pass.browser);
      existing.idsByBrowser[pass.browser] = finding.id;

      if (finding.status === "confirmed") {
        const wasSuspectedOnly = existing.status !== "confirmed";
        existing.status = "confirmed";
        if (!existing.confirmedBrowsers.includes(pass.browser)) existing.confirmedBrowsers.push(pass.browser);
        // Never publish a suspected pass's evidence as confirmed: promote the confirming pass's proof.
        if (wasSuspectedOnly) {
          existing.title = finding.title;
          existing.severity = finding.severity;
          existing.category = finding.category;
          existing.route = finding.route;
          existing.repro = finding.repro;
          existing.observed = finding.observed;
        } else {
          if (SEVERITY_ORDER[finding.severity] < SEVERITY_ORDER[existing.severity]) {
            existing.severity = finding.severity;
          }
          if (!existing.observed && finding.observed) existing.observed = finding.observed;
        }
      } else {
        if (!existing.suspectedBrowsers.includes(pass.browser)) existing.suspectedBrowsers.push(pass.browser);
        if (existing.status !== "confirmed") {
          if (SEVERITY_ORDER[finding.severity] < SEVERITY_ORDER[existing.severity]) {
            existing.severity = finding.severity;
          }
          if (!existing.observed && finding.observed) existing.observed = finding.observed;
        }
      }
    }
  }

  return [...bySignature.values()].sort((a, b) => {
    if (a.status !== b.status) return a.status === "confirmed" ? -1 : 1;
    const sev = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sev !== 0) return sev;
    return a.title.localeCompare(b.title);
  });
}

function passHasIncompleteCoverage(pass: BrowserPassResult): boolean {
  return Boolean(
    pass.score === null ||
      pass.agentError ||
      pass.stoppedEarly ||
      (pass.notTestedCount ?? 0) > 0 ||
      (pass.unreadCount ?? 0) > 0 ||
      (pass.rateLimitedCount ?? 0) > 0 ||
      pass.pages === 0,
  );
}

export function buildQaPreviewResult(
  input: NormalizedQaPreviewInput,
  passes: readonly BrowserPassResult[],
): QaPreviewResult {
  const mergedFindings = mergeBrowserPasses(passes);
  const confirmedTotal = mergedFindings.filter((item) => item.status === "confirmed").length;
  const suspectedTotal = mergedFindings.filter((item) => item.status === "suspected").length;
  const scored = passes.map((pass) => pass.score).filter((value): value is number => value !== null);
  const lowestScore = scored.length > 0 ? Math.min(...scored) : null;
  const incompleteCoverage = passes.some(passHasIncompleteCoverage);
  return {
    url: redactUrl(input.url),
    browsers: [...input.browsers],
    sandbox: input.sandbox,
    confirmedTotal,
    suspectedTotal,
    lowestScore,
    incompleteCoverage,
    passes: passes.map((pass) => ({ ...pass, target: redactUrl(pass.target) })),
    mergedFindings,
  };
}

function escapeCell(text: string): string {
  return text
    .split("\r")
    .join(" ")
    .split("\n")
    .join(" ")
    .split("|")
    .join("\\|")
    .split("<")
    .join("")
    .split(">")
    .join("")
    .trim();
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function passNotes(pass: BrowserPassResult): string {
  const notes: string[] = [];
  if (pass.checksTotal !== undefined && pass.checksRan !== undefined) {
    notes.push(`${pass.checksRan}/${pass.checksTotal} checks`);
  }
  if (pass.notTestedCount) notes.push(`${pass.notTestedCount} blocked writes`);
  if (pass.unreadCount) notes.push(`${pass.unreadCount} unread cross-origin`);
  if (pass.rateLimitedCount) notes.push(`${pass.rateLimitedCount} rate-limited`);
  if (pass.stoppedEarly) notes.push(`stopped early: ${pass.stoppedEarly}`);
  if (pass.agentError) notes.push(`AI failed: ${pass.agentError}`);
  if (pass.pages === 0) notes.push("0 pages tested");
  else if (pass.score === null) notes.push("insufficient coverage for score");
  return notes.length > 0 ? escapeCell(notes.join("; ")) : "complete";
}

/** Formats an idempotent multi-browser GitHub PR comment summarizing all parallel browser passes. */
export function formatWorkflowPrComment(result: QaPreviewResult): string {
  const confirmed = result.mergedFindings.filter((item) => item.status === "confirmed");
  const suspectedCount = result.suspectedTotal;
  const suffixParts: string[] = [];
  if (suspectedCount > 0) suffixParts.push(`${suspectedCount} suspected`);
  if (result.incompleteCoverage) suffixParts.push("incomplete coverage");
  const caveat = suffixParts.length > 0 ? ` (${suffixParts.join(", ")})` : "";

  const headline =
    confirmed.length === 0
      ? `No confirmed bugs across ${plural(result.passes.length, "browser")}${caveat}`
      : `${plural(confirmed.length, "confirmed bug")} across ${plural(result.passes.length, "browser")}${caveat}`;

  const browserSummaryRows = result.passes
    .map((pass) => {
      const score = pass.score === null ? "n/a" : `${pass.score} / 100`;
      return `| ${pass.browser} | ${score} | ${pass.confirmedCount} confirmed · ${pass.suspectedCount} suspected | ${plural(pass.pages, "page")}, ${plural(pass.interactions, "interaction")} | ${passNotes(pass)} | \`${pass.runId}\` |`;
    })
    .join("\n");

  const lines: string[] = [
    WORKFLOW_COMMENT_MARKER,
    `### BreakMyApp Multi-Browser QA · ${headline}`,
    "",
    "| Browser | Score | Findings | Coverage | Notes | Run |",
    "| --- | --- | --- | --- | --- | --- |",
    browserSummaryRows,
    "",
  ];

  if (confirmed.length > 0) {
    const shown = confirmed.slice(0, MAX_COMMENT_ROWS);
    const findingRows = shown
      .map((finding) => {
        const seen = finding.observed ? `<br><sub>Seen: ${escapeCell(finding.observed).slice(0, 180)}</sub>` : "";
        const repro = escapeCell(finding.repro).split("`").join("'").slice(0, 120);
        const browsers =
          finding.suspectedBrowsers.length > 0
            ? `${finding.confirmedBrowsers.join(", ")} (suspected: ${finding.suspectedBrowsers.join(", ")})`
            : finding.confirmedBrowsers.join(", ");
        return `| ${finding.severity} | ${browsers} | ${escapeCell(finding.title)}${seen} | \`${repro}\` |`;
      })
      .join("\n");
    lines.push(
      "| Severity | Browsers | Finding | Repro |",
      "| --- | --- | --- | --- |",
      findingRows,
      "",
    );
    if (confirmed.length > MAX_COMMENT_ROWS) {
      lines.push(`...and ${confirmed.length - MAX_COMMENT_ROWS} more confirmed findings.`, "");
    }
  }

  lines.push(
    `Target \`${redactUrl(result.url)}\` · [BreakMyApp](https://breakmyapp.ai) on [Render Workflows](https://render.com/docs/workflows)`,
  );
  return lines.join("\n");
}

/** Extracts the `rel="next"` URL from a GitHub REST API `Link` header without regular expressions. */
export function parseNextLinkHeader(linkHeader: string | null): string | undefined {
  if (!linkHeader) return undefined;
  for (const part of linkHeader.split(",")) {
    const segments = part.split(";").map((item) => item.trim());
    const rawUrl = segments[0];
    if (!rawUrl || !rawUrl.startsWith("<") || !rawUrl.endsWith(">")) continue;
    const isNext = segments.slice(1).some((seg) => seg === 'rel="next"' || seg === "rel=next");
    if (isNext) return rawUrl.slice(1, -1);
  }
  return undefined;
}

/** Creates or updates the single BreakMyApp workflow comment on a GitHub pull request, following pagination. */
export async function upsertGitHubPrComment(
  repo: string,
  prNumber: number,
  body: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<"created" | "updated"> {
  if (!isValidGitHubRepo(repo)) throw new Error(`Invalid GitHub repository "${repo}".`);
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  let existingId: number | undefined;
  let nextUrl: string | undefined = `https://api.github.com/repos/${repo}/issues/${prNumber}/comments?per_page=100`;
  while (nextUrl && existingId === undefined) {
    const listResponse = await fetchImpl(nextUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!listResponse.ok) {
      throw new Error(`Failed to list GitHub PR comments (${listResponse.status} ${listResponse.statusText}).`);
    }
    const comments = (await listResponse.json()) as Array<{ id?: number; body?: unknown }>;
    const mine = comments.find((item) => typeof item.body === "string" && item.body.startsWith(WORKFLOW_COMMENT_MARKER));
    if (mine && typeof mine.id === "number") {
      existingId = mine.id;
      break;
    }
    nextUrl = parseNextLinkHeader(listResponse.headers.get("link"));
  }

  if (existingId !== undefined) {
    const patch = await fetchImpl(`https://api.github.com/repos/${repo}/issues/comments/${existingId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ body }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!patch.ok) {
      throw new Error(`Failed to update GitHub PR comment (${patch.status} ${patch.statusText}).`);
    }
    return "updated";
  }

  const create = await fetchImpl(`https://api.github.com/repos/${repo}/issues/${prNumber}/comments`, {
    method: "POST",
    headers,
    body: JSON.stringify({ body }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!create.ok) {
    throw new Error(`Failed to create GitHub PR comment (${create.status} ${create.statusText}).`);
  }
  return "created";
}
