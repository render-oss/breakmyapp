import type { APIRequestContext, Request } from "playwright";

/**
 * While a route is registered, Playwright answers Chromium's CORS preflights itself, with headers
 * that allow anything, so the request they guard goes out even when the server would refuse it.
 * (Firefox and WebKit still send the real preflight; the CORS check on a response is kept in every
 * engine.) A run routes every request, to hold writes, so in Chromium it sends the preflight the
 * browser would have sent and refuses the request as the browser would. This follows the Fetch
 * standard, https://fetch.spec.whatwg.org/: "CORS-preflight fetch" (4.8) and "CORS check" (4.9).
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "POST"]);
const SAFE_CONTENT_TYPES = new Set(["application/x-www-form-urlencoded", "multipart/form-data", "text/plain"]);
/** Headers the browser sets itself, not the page: the forbidden request headers, and user-agent. */
const BROWSER_HEADERS = /^(accept-charset|accept-encoding|access-control-request-.*|connection|content-length|cookie|cookie2|date|dnt|expect|host|keep-alive|origin|referer|set-cookie|te|trailer|transfer-encoding|upgrade|via|user-agent|proxy-.*|sec-.*)$/;

/** The page's own headers that are not CORS-safelisted (Fetch 2.2.2), lower case and sorted, as Access-Control-Request-Headers lists them. */
function unsafeHeaders(headers: Record<string, string>): string[] {
  return Object.entries(headers)
    .filter(([name, value]) => {
      if (BROWSER_HEADERS.test(name)) return false;
      if (name === "accept" || name === "accept-language" || name === "content-language") return false;
      if (name === "content-type") return !SAFE_CONTENT_TYPES.has(value.split(";")[0]!.trim().toLowerCase());
      return true;
    })
    .map(([name]) => name)
    .sort();
}

const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * Whether the browser would refuse this request at its preflight: it is a cross-origin fetch or XHR
 * that needs one (a method other than GET, HEAD, or POST, or a header that is not safelisted), and
 * the server's answer to the preflight does not allow it. Undefined when the preflight could not be
 * sent at all, which the browser reports as a network error.
 */
export async function preflightRefused(request: Request, http: APIRequestContext): Promise<boolean | undefined> {
  const type = request.resourceType();
  if (type !== "fetch" && type !== "xhr") return false;
  const headers = request.headers();
  const origin = headers.origin;
  let target: URL;
  try {
    target = new URL(request.url());
  } catch {
    return false;
  }
  if (!origin || origin === "null" || origin === target.origin) return false;
  const method = request.method().toUpperCase();
  const names = unsafeHeaders(headers);
  if (SAFE_METHODS.has(method) && names.length === 0) return false;
  // A credentialed request carries the context's cookies; without cookies, which mode the page asked
  // for cannot be told, and the more permissive rule (no credentials) is used.
  const credentials = headers.cookie !== undefined;
  let answer;
  try {
    // A preflight is sent without credentials (4.8 step 1) and does not follow redirects (step 7).
    answer = await http.fetch(request.url(), {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": method, ...(names.length ? { "access-control-request-headers": names.join(",") } : {}) },
      maxRedirects: 0,
      failOnStatusCode: false,
    });
  } catch {
    return undefined;
  }
  const got = answer.headers();
  // CORS check (4.9): the origin is allowed, by "*" only without credentials, and with credentials Allow-Credentials is "true".
  const allowOrigin = got["access-control-allow-origin"];
  const corsOk = credentials ? allowOrigin === origin && got["access-control-allow-credentials"] === "true" : allowOrigin === "*" || allowOrigin === origin;
  if (!answer.ok() || !corsOk) return true;
  // 4.8 steps 7.3 to 7.7: the method and every header are allowed, "*" only without credentials, and Authorization never by "*".
  const methods = list(got["access-control-allow-methods"]).map((item) => item.toUpperCase());
  if (!SAFE_METHODS.has(method) && !methods.includes(method) && !(methods.includes("*") && !credentials)) return true;
  const allowed = list(got["access-control-allow-headers"]).map((item) => item.toLowerCase());
  return names.some((name) => !allowed.includes(name) && !(allowed.includes("*") && !credentials && name !== "authorization"));
}
