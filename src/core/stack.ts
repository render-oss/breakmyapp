/** One script location parsed from a browser stack trace or console message. */
export interface StackFrame {
  url: string;
  line: number;
  column: number;
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isDigits(value: string): boolean {
  if (value.length === 0) return false;
  for (let index = 0; index < value.length; index += 1) {
    if (!isDigit(value.charCodeAt(index))) return false;
  }
  return true;
}

function isTrailingPunctuation(ch: string): boolean {
  return ch === "." || ch === "," || ch === ";" || ch === ":" || ch === "]" || ch === "}" || ch === ">";
}

function isFrameDelimiter(ch: string): boolean {
  return ch <= " " || ch === ")" || ch === "(" || ch === "'" || ch === '"';
}

/**
 * Extract located `<http(s)://...>:<line>:<col>` script frames from Chromium, Firefox, or WebKit
 * stack traces and console error messages, in appearance order.
 */
export function parseStackFrames(text: string | undefined): StackFrame[] {
  if (!text) return [];
  const frames: StackFrame[] = [];
  let from = 0;
  let httpPos = text.indexOf("http://", 0);
  let httpsPos = text.indexOf("https://", 0);
  for (;;) {
    while (httpPos >= 0 && httpPos < from) httpPos = text.indexOf("http://", from);
    while (httpsPos >= 0 && httpsPos < from) httpsPos = text.indexOf("https://", from);
    if (httpPos < 0 && httpsPos < 0) break;
    const start = httpPos < 0 ? httpsPos : httpsPos < 0 ? httpPos : Math.min(httpPos, httpsPos);
    let end = start;
    while (end < text.length && !isFrameDelimiter(text[end]!)) end += 1;
    let rawEnd = end;
    while (rawEnd > start && isTrailingPunctuation(text[rawEnd - 1]!)) rawEnd -= 1;
    const raw = text.slice(start, rawEnd);
    const lastColon = raw.lastIndexOf(":");
    const prevColon = lastColon > 0 ? raw.lastIndexOf(":", lastColon - 1) : -1;
    if (prevColon > 0) {
      const col = raw.slice(lastColon + 1);
      const lineNum = raw.slice(prevColon + 1, lastColon);
      const url = raw.slice(0, prevColon);
      const schemeEnd = url.indexOf("://") + 3;
      if (schemeEnd > 3 && url.length > schemeEnd && isDigits(lineNum) && isDigits(col)) {
        frames.push({ url, line: Number(lineNum), column: Number(col) });
      }
    }
    from = end;
  }
  return frames;
}
