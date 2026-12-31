import type { Finding, PageRecord } from "../core/types.js";

const SECRET_PARAMS = /([?&](?:token|access_token|refresh_token|id_token|api_key|apikey|key|secret|password|passwd|pwd|auth|session|sessionid|sig|signature|code|client_secret)=)[^&#\s]*/gi;
const HEADER_LIKE = /\b(authorization|cookie|set-cookie|x-api-key|x-auth-token)\s*[:=]\s*[^;,\n]+/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/g;
const URL_CREDENTIALS = /(\/\/)[^/\s:@]+:[^/\s@]+@/g;
const TOKEN_SHAPES = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g;

const SID_VALUE_STOPS = new Set(["&", "#", " ", "\t", "\n", "\r", '"', "'", ")"]);
const QUERY_END_STOPS = new Set(["#", " ", "\t", "\n", "\r", '"', "'", ")"]);
const BRIEF_VALUE_STOPS = new Set([" ", "\t", "\n", "\r", ",", ";", ")", "]", "}", "<", ">", "`"]);
const BRIEF_URL_VALUE_STOPS = new Set([" ", "\t", "\n", "\r", ",", ";", "&", "#", ")", "]", "}", "<", ">", "`"]);
const COOKIE_ATTRS = new Set(["path", "domain", "expires", "max-age", "samesite", "secure", "httponly", "partitioned", "priority", "version"]);
const AUTH_SCHEMES = new Set(["basic", "bearer", "digest", "token", "apikey", "ntlm", "negotiate", "aws4-hmac-sha256"]);
const BRIEF_SINGLE_WORD_STATUS = new Set(["required", "optional", "none", "null", "true", "false", "enabled", "disabled", "hidden", "masked"]);
const COOKIE_NAME_EXTRA = new Set(["!", "#", "$", "%", "&", "'", "*", "+", "-", ".", "^", "_", "`", "|", "~"]);
const BRIEF_SECRET_SUFFIXES = [
  "clientsecret",
  "refreshtoken",
  "accesstoken",
  "privatekey",
  "secretkey",
  "accesskey",
  "authtoken",
  "idtoken",
  "passphrase",
  "password",
  "apikey",
  "passwd",
  "secret",
  "token",
];
const BRIEF_SECRET_COMPOUNDS = ["secretkey", "privatekey", "accesskey", "apikey"];

function isAsciiIdentChar(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 45;
}

function isHorizontalSpace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t";
}

function isKeyWrapperChar(ch: string | undefined): boolean {
  return ch === '"' || ch === "'" || ch === "`" || ch === "*" || ch === "_";
}

function asciiLower(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : text[index];
  }
  return out;
}

function normalizeBriefKey(rawKey: string): string {
  let out = "";
  for (let index = 0; index < rawKey.length; index += 1) {
    const code = rawKey.charCodeAt(index);
    if (code >= 65 && code <= 90) out += String.fromCharCode(code + 32);
    else if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) out += rawKey[index];
  }
  return out;
}

function stripTrailingPunct(token: string): string {
  let end = token.length;
  while (end > 0 && (token[end - 1] === "." || token[end - 1] === "!" || token[end - 1] === "?" || token[end - 1] === ":")) {
    end -= 1;
  }
  return token.slice(0, end);
}

function isPlainWord(token: string): boolean {
  if (token.length < 2) return false;
  const first = token.charCodeAt(0);
  if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122))) return false;
  for (let index = 1; index < token.length; index += 1) {
    const code = token.charCodeAt(index);
    if (code < 97 || code > 122) return false;
  }
  return true;
}

function isProseWord(token: string): boolean {
  if (isPlainWord(token)) return true;
  // Short uppercase acronyms (RBAC, SSO, JWT, ACL, MFA).
  if (token.length >= 2 && token.length <= 6) {
    let allUpper = true;
    for (let index = 0; index < token.length; index += 1) {
      const code = token.charCodeAt(index);
      if (code < 65 || code > 90) {
        allUpper = false;
        break;
      }
    }
    if (allUpper) return true;
  }
  // Hyphenated lowercase English words (role-based, read-only, single-use).
  if (token.includes("-")) {
    const parts = token.split("-");
    if (parts.length >= 2 && parts.every((part) => part.length >= 2 && isPlainWord(part) && part.charCodeAt(0) >= 97)) {
      return true;
    }
  }
  return false;
}

function isDigits(text: string, maxLen: number): boolean {
  if (text.length === 0 || text.length > maxLen) return false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

/** Matches short numeric policy limits (`8`, `8+`, `8-64`, `30-day`, `8-character`), never 4+ digit secrets like `12345678`. */
function isShortNumericLimit(token: string): boolean {
  if (isDigits(token, 3)) return true;
  if (token.endsWith("+") && isDigits(token.slice(0, -1), 3)) return true;
  const dash = token.indexOf("-") !== -1 ? token.indexOf("-") : token.indexOf("\u2013");
  if (dash > 0 && dash < token.length - 1) {
    const left = token.slice(0, dash);
    const right = token.slice(dash + 1);
    if (isDigits(left, 3) && (isDigits(right, 3) || (isPlainWord(right) && right.charCodeAt(0) >= 97))) return true;
  }
  return false;
}

function hasMoreWordsOnLine(line: string, afterVal: number): boolean {
  let cursor = afterVal;
  while (cursor < line.length && (line[cursor] === "," || line[cursor] === ";" || line[cursor] === ":")) cursor += 1;
  const spaceStart = cursor;
  while (cursor < line.length && isHorizontalSpace(line[cursor])) cursor += 1;
  return cursor > spaceStart && cursor < line.length && isAsciiIdentChar(line.charCodeAt(cursor));
}

function looksLikeOpaqueToken(token: string): boolean {
  const clean = stripTrailingPunct(token);
  if (clean.length === 0 || isProseWord(clean) || isShortNumericLimit(clean)) return false;
  let hasLetter = false;
  let hasDigit = false;
  let hasSymbol = false;
  for (let index = 0; index < clean.length; index += 1) {
    const code = clean.charCodeAt(index);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) hasLetter = true;
    else if (code >= 48 && code <= 57) hasDigit = true;
    else hasSymbol = true;
  }
  if (clean.length >= 16) return true;
  if (hasDigit && (hasLetter || clean.length >= 4)) return true;
  if (hasLetter && hasSymbol && !clean.includes("-")) return true;
  return false;
}

function isSecretKeyName(rawKey: string, normalized: string, sep: string): boolean {
  if (normalized === "pwd") return true;
  const lowerRaw = asciiLower(rawKey);
  if (lowerRaw.endsWith("_pwd") || lowerRaw.endsWith("-pwd") || lowerRaw.endsWith(" pwd") || rawKey.endsWith("Pwd")) {
    return true;
  }
  for (const suffix of BRIEF_SECRET_SUFFIXES) {
    if (normalized.endsWith(suffix)) return true;
  }
  for (const compound of BRIEF_SECRET_COMPOUNDS) {
    if (normalized.includes(compound)) return true;
  }
  if (sep === "=" && normalized.endsWith("key")) return true;
  return false;
}

/** RFC 6265 / RFC 7230 cookie-name token characters (allows `connect.sid`, rejects whitespace and prose punctuation). */
function isValidCookieName(name: string): boolean {
  if (name.length === 0) return false;
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    const isAlnum = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    if (!isAlnum && !COOKIE_NAME_EXTRA.has(name[index]!)) return false;
  }
  return true;
}

function redactCookiePairs(raw: string): { changed: boolean; value: string } {
  const segments = raw.split(";");
  let changed = false;
  const rebuilt: string[] = [];
  for (const seg of segments) {
    const eq = seg.indexOf("=");
    if (eq === -1) {
      rebuilt.push(seg);
      continue;
    }
    const name = seg.slice(0, eq).trim();
    const val = seg.slice(eq + 1).trim();
    if (isValidCookieName(name) && val.length > 0 && val !== "[redacted]" && !COOKIE_ATTRS.has(asciiLower(name))) {
      changed = true;
      const leadLen = seg.length - seg.trimStart().length;
      rebuilt.push(`${seg.slice(0, leadLen)}[redacted]`);
    } else {
      rebuilt.push(seg);
    }
  }
  return { changed, value: rebuilt.join(";") };
}

function skipPostSeparator(line: string, afterSep: number): number {
  let cursor = afterSep;
  while (cursor < line.length && isHorizontalSpace(line[cursor])) cursor += 1;
  // Skip closing Markdown emphasis markers (`*`, `**`, `_`, `__`) immediately after `:` when followed by space or EOL.
  while (cursor < line.length && (line[cursor] === "*" || line[cursor] === "_")) {
    const marker = line[cursor]!;
    let runEnd = cursor;
    while (runEnd < line.length && line[runEnd] === marker) runEnd += 1;
    if (runEnd === line.length || isHorizontalSpace(line[runEnd])) {
      cursor = runEnd;
      while (cursor < line.length && isHorizontalSpace(line[cursor])) cursor += 1;
      continue;
    }
    break;
  }
  return cursor;
}

function findSeparatorAfter(line: string, wordEnd: number): { sepIndex: number; sepEnd: number; sep: ":" | "=" } | undefined {
  let cursor = wordEnd;
  while (cursor < line.length && isKeyWrapperChar(line[cursor])) cursor += 1;
  while (cursor < line.length && isHorizontalSpace(line[cursor])) cursor += 1;
  if (line[cursor] === ":") return { sepIndex: cursor, sepEnd: cursor + 1, sep: ":" };
  if (line[cursor] === "=") {
    const sepEnd = line[cursor + 1] === ">" ? cursor + 2 : cursor + 1;
    return { sepIndex: cursor, sepEnd, sep: "=" };
  }
  return undefined;
}

function scanTokenEnd(line: string, start: number, stops: Set<string>): number {
  let end = start;
  while (end < line.length && !stops.has(line[end]!)) end += 1;
  while (end > start && line[end - 1] === "." && (end === line.length || isHorizontalSpace(line[end]))) end -= 1;
  return end;
}

function isQuotedAuthCredential(innerRaw: string): boolean {
  const inner = innerRaw.trim();
  if (!inner || inner === "[redacted]" || inner.endsWith(" [redacted]")) return false;
  let sp = 0;
  while (sp < inner.length && !isHorizontalSpace(inner[sp])) sp += 1;
  const firstWord = inner.slice(0, sp);
  const rest = inner.slice(sp).trim();
  if (rest.length === 0) return looksLikeOpaqueToken(firstWord);
  if (!AUTH_SCHEMES.has(asciiLower(firstWord)) || rest === "[redacted]") return false;
  let sp2 = 0;
  while (sp2 < rest.length && !isHorizontalSpace(rest[sp2])) sp2 += 1;
  const secondWord = rest.slice(0, sp2);
  const afterSecond = rest.slice(sp2).trim();
  if (afterSecond.length > 0 && isProseWord(secondWord) && !rest.includes("=")) return false;
  return true;
}

/** Line-scoped Bearer scrubber for briefs: never crosses newlines and preserves prose such as "without a Bearer token". */
function redactBearerInLine(line: string): string {
  let out = "";
  let pos = 0;
  let index = 0;
  while (index < line.length) {
    const atStart = index === 0 || !isAsciiIdentChar(line.charCodeAt(index - 1));
    if (atStart && line.startsWith("Bearer", index) && isHorizontalSpace(line[index + 6])) {
      let tokStart = index + 6;
      while (tokStart < line.length && isHorizontalSpace(line[tokStart])) tokStart += 1;
      if (tokStart < line.length && !line.startsWith("[redacted]", tokStart) && !BRIEF_VALUE_STOPS.has(line[tokStart]!)) {
        const tokEnd = scanTokenEnd(line, tokStart, BRIEF_VALUE_STOPS);
        const tok = line.slice(tokStart, tokEnd);
        if (tok.length > 0 && !isProseWord(stripTrailingPunct(tok))) {
          out += line.slice(pos, tokStart) + "[redacted]";
          pos = tokEnd;
          index = tokEnd;
          continue;
        }
      }
      index += 6;
      continue;
    }
    index += 1;
  }
  return pos === 0 ? line : out + line.slice(pos);
}

function shouldRedactUnquotedSecret(rawVal: string, sep: ":" | "=", moreWords: boolean, isAuth: boolean): boolean {
  if (rawVal.length === 0) return false;
  if (sep === "=") return true;
  if (isAuth) return looksLikeOpaqueToken(rawVal);
  const clean = stripTrailingPunct(rawVal);
  if (moreWords && (isProseWord(clean) || isShortNumericLimit(clean))) return false;
  if (!moreWords && BRIEF_SINGLE_WORD_STATUS.has(asciiLower(clean))) return false;
  return true;
}

function redactBriefLine(rawLine: string): string {
  const line = redactBearerInLine(rawLine);
  let out = "";
  let pos = 0;
  let index = 0;
  while (index < line.length) {
    const atIdentStart = index === 0 || !isAsciiIdentChar(line.charCodeAt(index - 1));
    if (atIdentStart && isAsciiIdentChar(line.charCodeAt(index))) {
      let word1End = index;
      while (word1End < line.length && isAsciiIdentChar(line.charCodeAt(word1End))) word1End += 1;

      const keyStart = index;
      let rawKey = line.slice(index, word1End);
      let sepMatch = findSeparatorAfter(line, word1End);

      // Also match two-word spaced labels such as "API key:", "Secret key:", "Session cookie:".
      if (!sepMatch) {
        let nextStart = word1End;
        while (nextStart < line.length && isHorizontalSpace(line[nextStart])) nextStart += 1;
        if (nextStart > word1End && nextStart < line.length && isAsciiIdentChar(line.charCodeAt(nextStart))) {
          let word2End = nextStart;
          while (word2End < line.length && isAsciiIdentChar(line.charCodeAt(word2End))) word2End += 1;
          const twoWordSep = findSeparatorAfter(line, word2End);
          if (twoWordSep) {
            rawKey = line.slice(index, word2End);
            sepMatch = twoWordSep;
          }
        }
      }

      if (!sepMatch) {
        index = word1End;
        continue;
      }

      const normalized = normalizeBriefKey(rawKey);
      const { sep, sepEnd } = sepMatch;
      const valStart = skipPostSeparator(line, sepEnd);
      const isUrlQueryParam = sep === "=" && keyStart > 0 && (line[keyStart - 1] === "?" || line[keyStart - 1] === "&");

      // 1. Cookie / Set-Cookie lines: redact only when RFC cookie name=value pairs are present.
      if (normalized.endsWith("cookie")) {
        const quote = line[valStart];
        if (quote === '"' || quote === "'" || quote === "`") {
          let valEnd = valStart + 1;
          while (valEnd < line.length && line[valEnd] !== quote) valEnd += 1;
          if (valEnd < line.length && line[valEnd] === quote) {
            const redacted = redactCookiePairs(line.slice(valStart + 1, valEnd));
            if (redacted.changed) {
              out += line.slice(pos, valStart + 1) + redacted.value + quote;
              pos = valEnd + 1;
            }
            index = valEnd + 1;
            continue;
          }
        } else if (valStart < line.length) {
          const redacted = redactCookiePairs(line.slice(valStart));
          if (redacted.changed) {
            out += line.slice(pos, valStart) + redacted.value;
            return out;
          }
        }
        index = sepEnd;
        continue;
      }

      const isAuth = normalized.endsWith("authorization");
      if (!isAuth && !isSecretKeyName(rawKey, normalized, sep)) {
        index = word1End;
        continue;
      }

      // 2. Shared quoted and unquoted secret redaction for Authorization and secret labels.
      const quote = line[valStart];
      if (quote === '"' || quote === "'" || quote === "`") {
        let valEnd = valStart + 1;
        while (valEnd < line.length && line[valEnd] !== quote) valEnd += 1;
        if (valEnd < line.length && line[valEnd] === quote && valEnd > valStart + 1) {
          const inner = line.slice(valStart + 1, valEnd);
          const redactQuote = isAuth ? isQuotedAuthCredential(inner) : inner !== "[redacted]";
          if (redactQuote) {
            out += line.slice(pos, valStart + 1) + "[redacted]" + quote;
            pos = valEnd + 1;
          }
          index = valEnd + 1;
          continue;
        }
      } else if (line.startsWith("[redacted]", valStart)) {
        index = valStart + "[redacted]".length;
        continue;
      } else if (valStart < line.length) {
        const stops = isUrlQueryParam ? BRIEF_URL_VALUE_STOPS : BRIEF_VALUE_STOPS;
        if (!stops.has(line[valStart]!)) {
          const tok1End = scanTokenEnd(line, valStart, stops);
          const tok1 = line.slice(valStart, tok1End);
          const lowerTok1 = asciiLower(tok1);
          if (isAuth && AUTH_SCHEMES.has(lowerTok1)) {
            let tok2Start = tok1End;
            while (tok2Start < line.length && isHorizontalSpace(line[tok2Start])) tok2Start += 1;
            if (tok2Start > tok1End && tok2Start < line.length) {
              if (line.startsWith("[redacted]", tok2Start)) {
                index = tok2Start + "[redacted]".length;
                continue;
              }
              if ((lowerTok1 === "digest" || lowerTok1 === "aws4-hmac-sha256") && line.slice(tok2Start).includes("=")) {
                out += line.slice(pos, valStart) + "[redacted]";
                return out;
              }
              if (!stops.has(line[tok2Start]!)) {
                const tok2End = scanTokenEnd(line, tok2Start, stops);
                const tok2 = line.slice(tok2Start, tok2End);
                const proseAfterScheme = isProseWord(stripTrailingPunct(tok2)) && hasMoreWordsOnLine(line, tok2End);
                if (tok2.length > 0 && !proseAfterScheme) {
                  out += line.slice(pos, valStart) + "[redacted]";
                  pos = tok2End;
                  index = tok2End;
                  continue;
                }
              }
            }
          } else if (shouldRedactUnquotedSecret(tok1, sep, hasMoreWordsOnLine(line, tok1End), isAuth)) {
            out += line.slice(pos, valStart) + "[redacted]";
            pos = tok1End;
            index = tok1End;
            continue;
          }
        }
      }
      index = sepEnd;
      continue;
    }
    index += 1;
  }
  return pos === 0 ? line : out + line.slice(pos);
}

/**
 * Redacts secrets inside multi-line product briefs (`--brief`) before sending them to a model or
 * returning them over MCP. Applies token, URL, and line-scoped credential rules without `HEADER_LIKE`
 * or multiline `BEARER` so requirement prose survives intact while saved finding assertions, URLs,
 * and single-line page text stay untouched.
 */
export function redactBriefText(text: string): string {
  const scrubbed = redactSidQueryParam(text)
    .replace(URL_CREDENTIALS, "$1[redacted]@")
    .replace(SECRET_PARAMS, "$1[redacted]")
    .replace(TOKEN_SHAPES, "[redacted]");
  return scrubbed
    .split("\n")
    .map((line) => redactBriefLine(line))
    .join("\n");
}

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
