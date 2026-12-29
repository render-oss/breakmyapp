import type { Finding, PageRecord } from "../core/types.js";

const SECRET_PARAMS = /([?&](?:token|access_token|refresh_token|id_token|api_key|apikey|key|secret|password|passwd|pwd|auth|session|sessionid|sig|signature|code|client_secret)=)[^&#\s]*/gi;
const HEADER_LIKE = /\b(authorization|cookie|set-cookie|x-api-key|x-auth-token)\s*[:=]\s*[^;,\n]+/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/g;
const URL_CREDENTIALS = /(\/\/)[^/\s:@]+:[^/\s@]+@/g;
const TOKEN_SHAPES = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g;

export function redactString(text: string): string {
  return text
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
