import type { Finding, PageRecord } from "../core/types.js";

const SECRET_PARAMS = /([?&](?:token|access_token|refresh_token|id_token|api_key|apikey|key|secret|password|passwd|pwd|auth|session|sessionid|sig|signature|code|client_secret)=)[^&#\s]*/gi;
const HEADER_LIKE = /\b(authorization|cookie|set-cookie|x-api-key|x-auth-token)\s*[:=]\s*[^;,\n]+/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/g;
const URL_CREDENTIALS = /(\/\/)[^/\s:@]+:[^/\s@]+@/g;
const TOKEN_SHAPES = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g;

const SID_VALUE_STOPS = new Set(["&", "#", " ", "\t", "\n", "\r", '"', "'", ")"]);
const QUERY_END_STOPS = new Set(["#", " ", "\t", "\n", "\r", '"', "'", ")"]);

function asciiLowerCode(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code;
}

function asciiEqualsAt(text: string, start: number, lowerNeedle: string): boolean {
  if (start < 0 || start + lowerNeedle.length > text.length) return false;
  for (let index = 0; index < lowerNeedle.length; index += 1) {
    if (asciiLowerCode(text.charCodeAt(start + index)) !== lowerNeedle.charCodeAt(index)) return false;
  }
  return true;
}

function queryHasAsciiParam(text: string, qStart: number, qEnd: number, lowerKeyWithEq: string): boolean {
  for (let index = qStart; index + 1 + lowerKeyWithEq.length <= qEnd; index += 1) {
    const ch = text[index];
    if ((ch === "?" || ch === "&") && asciiEqualsAt(text, index + 1, lowerKeyWithEq)) return true;
  }
  return false;
}

/** Redacts Engine.IO `sid=` query values (scoped to queries that also carry `transport=` or `eio=`) directly on `text` offsets without a regular expression. */
function redactSidQueryParam(text: string): string {
  let out = "";
  let pos = 0;
  let index = 0;
  while (index < text.length) {
    const prev = index > 0 ? text[index - 1] : "";
    if ((prev === "?" || prev === "&") && asciiEqualsAt(text, index, "sid=")) {
      let qStart = index - 1;
      while (qStart > 0 && text[qStart] !== "?" && !QUERY_END_STOPS.has(text[qStart]!)) qStart -= 1;
      let qEnd = index + 4;
      while (qEnd < text.length && !QUERY_END_STOPS.has(text[qEnd]!)) qEnd += 1;
      const isEngineIoQuery =
        text[qStart] === "?" &&
        (queryHasAsciiParam(text, qStart, qEnd, "transport=") || queryHasAsciiParam(text, qStart, qEnd, "eio="));
      if (isEngineIoQuery) {
        out += text.slice(pos, index + 4) + "[redacted]";
        let end = index + 4;
        while (end < text.length && !SID_VALUE_STOPS.has(text[end]!)) end += 1;
        pos = end;
        index = end;
        continue;
      }
    }
    index += 1;
  }
  return pos === 0 ? text : out + text.slice(pos);
}

export function redactString(text: string): string {
  return redactSidQueryParam(text)
    .replace(URL_CREDENTIALS, "$1[redacted]@")
    .replace(SECRET_PARAMS, "$1[redacted]")
    .replace(HEADER_LIKE, (_match, header: string) => `${header}: [redacted]`)
    .replace(BEARER, "Bearer [redacted]")
    .replace(TOKEN_SHAPES, "[redacted]");
}

function redactUnknown<T>(value: T): T {
  if (typeof value === "string") return redactString(value) as T;
  if (Array.isArray(value)) return value.map((item) => redactUnknown(item)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = redactUnknown(item);
    return out as T;
  }
  return value;
}

export function redactFinding(finding: Finding): Finding {
  return redactUnknown(finding);
}

export function redactPage(page: PageRecord): PageRecord {
  return redactUnknown(page);
}
