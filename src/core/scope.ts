import { isIP } from "node:net";

/** The methods of a request that changes state: a form sends the first three, a delete control may also send DELETE. */
export const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

/** Whether a request with this method changes state. Without `withDelete`, only the methods a form submit sends count. */
export function isWriteMethod(method: string, options: { withDelete?: boolean } = {}): boolean {
  const upper = method.toUpperCase();
  return WRITE_METHODS.includes(upper) && (options.withDelete === true || upper !== "DELETE");
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost") || (isIP(host) === 4 && host.startsWith("127."));
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  const [a, b] = parts;
  if (a === undefined || b === undefined) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  return false;
}

export function isPrivateNetworkHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "metadata.google.internal" || host.endsWith(".internal") || host.endsWith(".local")) {
    return true;
  }
  const version = isIP(host);
  if (version === 4) return isPrivateIPv4(host);
  if (version === 6) {
    return host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80");
  }
  return false;
}

export interface TargetCheck {
  ok: boolean;
  origin: string;
  local: boolean;
  reason?: string;
}

export function checkTarget(rawUrl: string): TargetCheck {
  let url: URL;
  try {
    url = new URL(rawUrl.includes("://") ? rawUrl : `http://${rawUrl}`);
  } catch {
    return { ok: false, origin: "", local: false, reason: `"${rawUrl}" is not a valid URL.` };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, origin: url.origin, local: false, reason: "Only http and https targets are supported." };
  }
  const local = isLocalHost(url.hostname);
  if (!local && isPrivateNetworkHost(url.hostname)) {
    return {
      ok: false,
      origin: url.origin,
      local: false,
      reason: `${url.hostname} is a private-network address. Only localhost and public origins are supported.`,
    };
  }
  return { ok: true, origin: url.origin, local };
}

/**
 * The part of a hash that names a view of a single-page app, such as "#/projects/3" or "#!/inbox".
 * Any other hash, such as "#pricing", points inside a page and is "".
 */
export function routeHash(hash: string): string {
  return /^#!?\//.test(hash) ? hash : "";
}

/**
 * True when an anchor's raw `href` attribute points to a navigation destination rather than an
 * in-page fragment, download, or non-navigation scheme (matching `discover.ts`).
 */
export function isNavigationHref(rawHref: string, hasDownload = false): boolean {
  if (hasDownload) return false;
  const trimmed = rawHref.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("mailto:") || lower.startsWith("tel:") || lower.startsWith("javascript:")) return false;
  if (trimmed.startsWith("#") && !trimmed.startsWith("#/") && !trimmed.startsWith("#!/")) return false;
  return true;
}

export function normalizeTargetUrl(rawUrl: string): string {
  const url = new URL(rawUrl.includes("://") ? rawUrl : `http://${rawUrl}`);
  url.hash = routeHash(url.hash);
  return url.toString();
}

export function inScope(candidate: string, origin: string): boolean {
  try {
    const url = new URL(candidate);
    return url.origin === origin;
  } catch {
    return false;
  }
}

/** One address per page: no in-page hash, no trailing slash, sorted query. A hash route stays, because it names another view. */
export function canonicalUrl(candidate: string): string {
  const url = new URL(candidate);
  url.hash = routeHash(url.hash);
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.slice(0, -1);
  }
  const params = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  url.search = "";
  for (const [key, value] of params) url.searchParams.append(key, value);
  return url.toString();
}

/** True for a path segment that is the number or id of a record, not a name. */
export function isRecordId(segment: string): boolean {
  return /^\d+$/.test(segment) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment) || /^[0-9a-f]{16,}$/i.test(segment);
}

function withoutIds(path: string): string {
  return path
    .split("/")
    .map((segment) => (isRecordId(segment) ? ":id" : segment))
    .join("/");
}

/** The path, and the hash route when there is one, without a query. */
function hashRoutePath(hash: string): string {
  return routeHash(hash).split("?")[0] ?? "";
}

export function routePattern(candidate: string): string {
  const url = new URL(candidate);
  return (withoutIds(url.pathname) || "/") + withoutIds(hashRoutePath(url.hash));
}

/**
 * What says which page an address is: the origin, then the segments of the path and of the hash
 * route. "http://app.test/#/projects/4" is ["http://app.test", "#", "projects", "4"].
 */
export function routeParts(candidate: string): string[] {
  const url = new URL(candidate);
  const path = (url.pathname + hashRoutePath(url.hash)).replace(/\/$/, "");
  return [url.origin, ...path.split("/").slice(1)];
}

/** True when two addresses are the same page, whatever the numbers of its records: /projects/4 and /projects/9. */
export function sameRoute(a: string, b: string): boolean {
  try {
    const first = routeParts(a);
    const second = routeParts(b);
    return first.length === second.length && first.every((part, index) => part === second[index] || (index > 0 && isRecordId(part) && isRecordId(second[index]!)));
  } catch {
    return false;
  }
}

/** True when the address names a record by its number or id, as /projects/4 does. */
export function namesRecord(candidate: string): boolean {
  try {
    return routeParts(candidate).slice(1).some(isRecordId);
  } catch {
    return false;
  }
}

/** True when two addresses are the same document: they differ at most in the hash. */
export function sameDocument(a: string, b: string): boolean {
  try {
    const first = new URL(a);
    const second = new URL(b);
    return first.origin === second.origin && first.pathname === second.pathname && first.search === second.search;
  } catch {
    return false;
  }
}

/** The limits that --unlimited replaces. Large enough that no run reaches them; JSON-safe. */
export const NO_LIMIT = Number.MAX_SAFE_INTEGER;

/** How many links deep a crawl follows from the start URL, in the CLI and the MCP server alike. --unlimited lifts it. */
export const MAX_DEPTH = 4;

/** The origin of an address, or undefined when it is not one or has none of its own (about:blank, data:, "null"). */
export function originOf(url: string): string | undefined {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

/**
 * A request as a finding names it: its path, with the host in front when it went to another origin
 * than `origin`, such as the application's API. With no origin, or for a bare path, only the path.
 * Titles, keys, checks, and their descriptions all name a request this way.
 */
export function requestName(url: string, origin: string | undefined, path: (url: string) => string = routePath): string {
  try {
    const parsed = new URL(url);
    return origin === undefined || parsed.origin === origin ? path(url) : `${parsed.host}${path(url)}`;
  } catch {
    return url;
  }
}

export function routePath(candidate: string): string {
  try {
    const url = new URL(candidate);
    return url.pathname + url.search + routeHash(url.hash);
  } catch {
    return candidate;
  }
}
