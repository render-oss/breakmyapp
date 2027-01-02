import { HELD_AFTER_DISMISS, type Assertion, type BrowserAction, type Candidate, type Capture, type Category, type NetworkEvent, type Severity } from "../core/types.js";
import { canonicalUrl, inScope, isRecordId, isWriteMethod, requestName, routeParts, routePath, routePattern } from "../core/scope.js";
import { isConnectionError } from "../core/outage.js";
import { parseStackFrames } from "../core/stack.js";
import type { NavigationResult } from "../browser/actions.js";
import { submitWrites } from "../findings/identity.js";
import { isAppTraffic, isIgnored, thirdPartyVendor, vendorFailureSignature } from "./thirdparty.js";

export type DetectContext =
  | { kind: "load"; linkText?: string; sourceUrl?: string; typedProbe?: boolean; typedProbes?: readonly string[] }
  | { kind: "click"; elementName: string; hadInput?: boolean }
  | { kind: "select"; label: string; option: string }
  /** A hover, key, scroll, drag, upload, or dialog answer. `submitted` marks a synthetic field submission (such as Enter in a standalone input). */
  | { kind: "input"; action: string; submitted?: boolean }
  /** `refused` marks values the application refused with HTTP 200 and the form again. */
  | { kind: "submit"; formLabel: string; variant: string; variantName: string; formIndex: number; refused?: boolean };

export interface DetectInput {
  capture: Capture;
  pageUrl: string;
  origin: string;
  steps: BrowserAction[];
  context: DetectContext;
  navigation?: NavigationResult;
  isLanding: boolean;
  /** User patterns for requests to leave out entirely. */
  ignore?: readonly string[];
}

// Each engine words the same JavaScript error differently. These rules rewrite the Firefox and
// WebKit wording, and the Chromium variants, to one form, so a bug has one signature in every engine.
const ENGINE_MESSAGES: Array<[RegExp, string]> = [
  // WebKit adds the failing expression: "x.map is not a function. (In 'x.map(f)', 'x.map' is undefined)".
  [/\. \(In '.*', '.*' is (?:undefined|null)\)$/, ""],
  [/ \((?:near|evaluating) '.*'\)$/, ""],
  // Reading or writing a property of undefined or null.
  [/Cannot (?:read|set) properties of (undefined|null)(?: \(.*\))?/, "cannot access properties of $1"],
  [/can't access property ".*?", .+ is (undefined|null)$/, "cannot access properties of $1"],
  [/can't access property ".*?" of (undefined|null)$/, "cannot access properties of $1"],
  [/(undefined|null) is not an object$/, "cannot access properties of $1"],
  [/^(TypeError: )\S+ is (undefined|null)$/, "$1cannot access properties of $2"],
  [/\S+ has no properties$/, "cannot access properties of undefined"],
  // An undeclared variable.
  [/Can't find variable: (\S+)/, "$1 is not defined"],
  // Assignment to a const.
  [/invalid assignment to const .*|Attempted to assign to readonly property\.?|Assignment to constant variable\.?/, "assignment to constant variable"],
  // JSON.parse on text that is not JSON, such as an HTML error page.
  [/(?:Unexpected token .* is not valid JSON|Unexpected end of JSON input|JSON\.parse: .*|JSON Parse error: .*)$/, "invalid json"],
];

/** The same error message in the wording all engines share. Exported for tests. */
export function engineNeutral(text: string): string {
  return ENGINE_MESSAGES.reduce((message, [pattern, replacement]) => message.replace(pattern, replacement), text);
}

/** Short double-, backtick-, or non-contraction single-quoted string literals, normalized to `<str>`. */
export const QUOTED_STRING_PATTERN = /(?:"[^"\n]{0,60}"|`[^`\n]{0,60}`|(?<!\w)'[^'\n]{0,60}'(?!\w))/g;

export function normalizeMessage(text: string): string {
  return engineNeutral(text)
    .replace(/https?:\/\/[^\s)]+/g, "<url>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(QUOTED_STRING_PATTERN, "<str>")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 160);
}

function firstLine(text: string): string {
  return text.split("\n")[0]?.trim() ?? text;
}

function subject(context: DetectContext, pageUrl: string): string {
  const route = routePath(pageUrl);
  switch (context.kind) {
    case "load":
      return `Loading ${route}`;
    case "click":
      return `Clicking "${context.elementName}" on ${route}`;
    case "select":
      return `Selecting "${context.option}" for ${context.label} on ${route}`;
    case "input":
      return `${context.action} on ${route}`;
    case "submit":
      return `Submitting the ${context.formLabel} on ${route}${context.variantName === "valid" ? "" : ` with ${context.variant}`}`;
  }
}

/** The first script URL in a stack trace, if any. */
function firstStackUrl(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  // A frame location ends in :line:column. The message line can hold a URL too, such as the link to
  // React's error decoder in "Minified React error #418; visit https://react.dev/...": that is not the source.
  const located = parseStackFrames(stack)[0]?.url;
  if (located) return located;
  return stack.split("\n").slice(1).join("\n").match(/https?:\/\/[^\s)]+?(?=\)|\s|$)/)?.[0];
}

/**
 * Normalized in-scope call stack locations (`<script-path>:<line>:<col>` joined by `|`), or
 * undefined when the error carries no located in-scope stack frames. Shared handlers across routes
 * produce the same call stack, while inline route scripts and route-specific callers stay distinct.
 */
function stackSignature(stack: string | undefined, origin: string): string | undefined {
  const frames = parseStackFrames(stack)
    .filter((frame) => ownSource(frame.url, origin))
    .map((frame) => `${requestName(frame.url, origin, routePattern)}:${frame.line}:${frame.column}`);
  return frames.length > 0 ? frames.join("|") : undefined;
}

/**
 * True when a console message or exception comes from the application's own code:
 * not from another origin (a third-party iframe or script) and not from a known vendor script.
 */
function ownSource(url: string | undefined, origin: string): boolean {
  if (!url) return true;
  return inScope(url, origin) && !thirdPartyVendor(url);
}

/** True when a console message is about a third party: a CSP block or a load error that names a vendor or foreign URL. */
function aboutThirdParty(text: string, origin: string): boolean {
  const urls = text.match(/https?:\/\/[^\s'"`)\]]+/g) ?? [];
  return urls.length > 0 && urls.every((url) => !inScope(url, origin) || thirdPartyVendor(url));
}

function networkLabel(event: NetworkEvent, origin: string): string {
  const target = requestName(event.url, origin);
  return event.status ? `${event.method} ${target} → ${event.status}` : `${event.method} ${target} → ${event.failure}`;
}

/** One key per failure: the same request failing the same way is one bug, whichever page sent it. */
function requestKey(event: NetworkEvent, origin: string): string {
  return `${event.method}:${requestName(event.url, origin, routePattern)}:${event.status ?? event.failure}`;
}

/**
 * A failed call the page made to its own API on another origin, such as api.example.com or a hosted
 * backend: a fetch or XHR to a host that is not a known vendor's, answered with a 5xx or never
 * reaching the server (connection refused or reset, a name that does not resolve). Another service's
 * 4xx is its own answer. A response the browser kept from the page under CORS is not counted,
 * whatever its status: Chromium does not show the status, so every engine records it as
 * net::ERR_FAILED (see the session). What a frame of another origin sends, such as an embedded
 * widget, is not captured at all.
 */
export function failedApiCall(event: NetworkEvent, origin: string): boolean {
  if (inScope(event.url, origin) || !isAppTraffic(event.url, event.resourceType, origin)) return false;
  // isServerFailure, except that a call another origin did not answer counts only when it never connected.
  return isServerFailure(event) && (event.status !== undefined || isConnectionError(event.failure));
}

function requestAssertion(event: NetworkEvent): Assertion {
  return { kind: "http_status", method: event.method, url: event.url, value: String(event.status ?? event.failure ?? "failed") };
}

/** A request the page's own code or a page load sent: a fetch, an XHR, or a document, not a script, style, or image. */
export function isAppRequest(event: { resourceType: string }): boolean {
  return ["fetch", "xhr", "document"].includes(event.resourceType);
}

const DATA_SUFFIXES = [".json", ".data", ".txt"];

function stripDataSuffix(segment: string): string {
  const lower = segment.toLowerCase();
  for (const suffix of DATA_SUFFIXES) {
    if (lower.endsWith(suffix) && segment.length > suffix.length) return segment.slice(0, -suffix.length);
  }
  return segment;
}

function hasAsciiLetter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) return true;
  }
  return false;
}

export function resourceStem(segment: string | undefined): string | undefined {
  if (!segment || !hasAsciiLetter(segment)) return undefined;
  const lower = segment.toLowerCase();
  if (lower.length > 4 && lower.endsWith("ies")) return lower.slice(0, -3);
  if (lower.length > 3 && lower.endsWith("s")) return lower.slice(0, -1);
  return lower;
}

interface RequestParts {
  segsLower: string[];
  queryValuesLower: string[];
  queryKeysLower: string[];
}

function parseRequestParts(rawUrl: string): RequestParts | undefined {
  try {
    const parsed = new URL(rawUrl);
    const rawSegs = parsed.pathname.split("/").filter((part) => part.length > 0);
    const segsLower = rawSegs.map((part, index) => (index === rawSegs.length - 1 ? stripDataSuffix(part) : part).toLowerCase());
    const queryValuesLower = [...parsed.searchParams.values()].map((value) => value.toLowerCase());
    const queryKeysLower = [...parsed.searchParams.keys()].map((key) => key.toLowerCase());
    return { segsLower, queryValuesLower, queryKeysLower };
  } catch {
    return undefined;
  }
}

function isSpaRead(event: NetworkEvent, origin: string, ignore: readonly string[]): boolean {
  if (event.resourceType !== "fetch" && event.resourceType !== "xhr") return false;
  if (!inScope(event.url, origin) || isIgnored(event.url, ignore) || thirdPartyVendor(event.url)) return false;
  return !isWriteMethod(event.method, { withDelete: true }) || event.graphqlRead === true || event.rpcRead === true;
}

function matchesTypedRecord(parts: RequestParts, record: { id: string; stem?: string }): boolean {
  const idLower = record.id.toLowerCase();
  if (!parts.segsLower.includes(idLower) && !parts.queryValuesLower.includes(idLower)) return false;
  if (record.id.length >= 16 || !record.stem) return true;
  return parts.segsLower.some((seg) => seg.includes(record.stem!)) || parts.queryKeysLower.some((key) => key.includes(record.stem!));
}

/**
 * True when `event` is an in-scope SPA data read (`fetch`/`xhr`) answered with 404 or 410 that is
 * directly attributable to the unlinked path `pageUrl` the agent typed, and no 2xx read for that
 * primary resource succeeded in the same capture.
 */
export function isTypedProbeMissing(
  event: NetworkEvent,
  pageUrl: string,
  capture: Capture,
  origin: string,
  ignore: readonly string[] = [],
): boolean {
  if (!isSpaRead(event, origin, ignore)) return false;
  if (event.status !== 404 && event.status !== 410) return false;
  let pageSegments: string[];
  try {
    pageSegments = routeParts(pageUrl).slice(1).filter((part) => part.length > 0 && part !== "#" && part !== "#!");
  } catch {
    return false;
  }
  if (pageSegments.length === 0) return false;
  const reqParts = parseRequestParts(event.url);
  if (!reqParts) return false;

  const records = pageSegments.flatMap((part, index) => (isRecordId(part) ? [{ id: part, stem: resourceStem(pageSegments[index - 1]) }] : []));
  if (records.length > 0) {
    const target = records.at(-1)!;
    if (!matchesTypedRecord(reqParts, target)) return false;
    const idLower = target.id.toLowerCase();
    const primarySucceeded = capture.network.some((other) => {
      if (!isSpaRead(other, origin, ignore)) return false;
      if (other.status === undefined || other.status < 200 || other.status >= 300) return false;
      const otherParts = parseRequestParts(other.url);
      if (!otherParts || !matchesTypedRecord(otherParts, target)) return false;
      if (otherParts.segsLower.at(-1) === idLower) return true;
      return otherParts.queryValuesLower.includes(idLower) && (!target.stem || (otherParts.segsLower.at(-1)?.includes(target.stem) ?? false));
    });
    return !primarySucceeded;
  }

  const leaf = stripDataSuffix(pageSegments.at(-1)!).toLowerCase();
  if (!leaf) return false;
  if (reqParts.segsLower.at(-1) !== leaf && !reqParts.queryValuesLower.includes(leaf)) return false;
  const primarySucceeded = capture.network.some((other) => {
    if (!isSpaRead(other, origin, ignore)) return false;
    if (other.status === undefined || other.status < 200 || other.status >= 300) return false;
    return parseRequestParts(other.url)?.segsLower.at(-1) === leaf;
  });
  return !primarySucceeded;
}

/** The expected 404 or 410 status for an unlinked typed probe, using the same classification as `detect()`. */
export function typedProbeStatus(input: {
  capture: Capture;
  pageUrl: string;
  origin: string;
  navigation?: NavigationResult;
  ignore?: readonly string[];
}): number | undefined {
  const ignore = input.ignore ?? [];
  if (!isIgnored(input.pageUrl, ignore) && (input.navigation?.status === 404 || input.navigation?.status === 410)) {
    return input.navigation.status;
  }
  return input.capture.network.find((event) => isTypedProbeMissing(event, input.pageUrl, input.capture, input.origin, ignore))?.status;
}

/**
 * Returns `capture` and `navigation` with expected 404/410 responses for unlinked typed-probe URLs
 * removed, so hypothesis assertions and failure summaries do not confirm or surface them as bugs.
 */
export function withoutTypedProbeMissing(
  capture: Capture,
  navigation: NavigationResult | undefined,
  probeUrls: readonly string[],
  suppressDocument: boolean,
  origin: string,
  ignore: readonly string[] = [],
  contextCapture: Capture = capture,
): { capture: Capture; navigation: NavigationResult | undefined } {
  if (probeUrls.length === 0 && !suppressDocument) return { capture, navigation };
  const probeSet = new Set<string>();
  for (const url of probeUrls) {
    try {
      probeSet.add(canonicalUrl(url));
    } catch {
      // Ignore malformed probe URLs.
    }
  }
  const network = capture.network.filter((event) => {
    if (probeUrls.some((probeUrl) => isTypedProbeMissing(event, probeUrl, contextCapture, origin, ignore))) return false;
    if (
      event.resourceType === "document" &&
      (event.status === 404 || event.status === 410) &&
      !isIgnored(event.url, ignore) &&
      inScope(event.url, origin)
    ) {
      try {
        if (probeSet.has(canonicalUrl(event.url))) return false;
      } catch {
        // Keep malformed document URLs.
      }
    }
    return true;
  });
  const lastProbe = probeUrls.at(-1);
  const clearNav =
    suppressDocument &&
    !navigation?.error &&
    (navigation?.status === 404 || navigation?.status === 410) &&
    (!lastProbe || !isIgnored(lastProbe, ignore));
  return {
    capture: { ...capture, network },
    navigation: clearNav ? undefined : navigation,
  };
}

/**
 * A state-changing request the application refused as input: a 4xx answer to a POST, PUT, PATCH, or
 * DELETE, such as a form with a blank name. A 429 is not one: the application turned the request
 * away for coming too fast, whatever its input. See rateLimited.
 */
export function refusesInput(event: NetworkEvent): boolean {
  const status = event.status ?? 0;
  return (
    isWriteMethod(event.method, { withDelete: true }) &&
    !event.graphqlRead &&
    !event.rpcRead &&
    status >= 400 &&
    status < 500 &&
    status !== 429
  );
}

/** A request the server turned away for coming too fast (429). Neither a refusal of its input nor an application failure. */
export function rateLimited(event: { status?: number }): boolean {
  return event.status === 429;
}

/** A request of the page's own that the server failed on: answered with a 5xx, or not answered at all. */
export function isServerFailure(event: NetworkEvent): boolean {
  return isAppRequest(event) && ((event.status ?? 0) >= 500 || event.failure !== undefined);
}

/** A Next.js router prefetch or client-side navigation request, marked by the _rsc parameter. */
function isPrefetch(url: string): boolean {
  try {
    return new URL(url).searchParams.has("_rsc");
  } catch {
    return false;
  }
}

/** Last main-frame document request in `capture` whose canonical URL matches `pageUrl`. */
export function landingDocument(capture: Capture, pageUrl: string): NetworkEvent | undefined {
  const target = canonicalUrl(pageUrl);
  for (let index = capture.network.length - 1; index >= 0; index -= 1) {
    const event = capture.network[index]!;
    if (event.resourceType !== "document" || event.mainFrame === false) continue;
    try {
      if (canonicalUrl(event.url) === target) return event;
    } catch {
      // Ignore malformed document URLs.
    }
  }
  return undefined;
}

function navigationCandidates(input: DetectInput): Candidate[] {
  const { pageUrl, origin, steps, context, navigation, isLanding, capture } = input;
  const route = routePattern(pageUrl);
  // A link to a file works when the browser saves the file. The address of the application itself must be a page.
  if (navigation?.download && !isLanding) return [];
  if (navigation?.error && navigation.status === undefined) {
    const loop = navigation.error.includes("TOO_MANY_REDIRECTS");
    return [
      {
        title: loop ? `${routePath(pageUrl)} redirects in a loop` : `${routePath(pageUrl)} fails to load (${navigation.error})`,
        category: "navigation",
        severity: "high",
        url: pageUrl,
        description: loop
          ? `The browser gave up after following redirects from ${routePath(pageUrl)} that never reached a page.`
          : `The browser could not load ${routePath(pageUrl)}: ${navigation.error}.`,
        expected: "The page loads.",
        actual: `The browser reported ${navigation.error}.`,
        steps,
        evidence: { console: [], network: [], summary: navigation.error },
        signature: `nav:${route}:${navigation.error}`,
        assertion: { kind: "http_status", method: "GET", url: pageUrl, value: navigation.error },
      },
    ];
  }
  if (!navigation?.status || navigation.status < 400 || rateLimited(navigation) || context.kind !== "load") return [];
  const status = navigation.status;
  const broken = status === 404 || status === 410;
  if (broken && context.typedProbe) return [];
  const fromLink = context.linkText && context.sourceUrl;
  const title = broken
    ? fromLink
      ? `Link "${context.linkText}" on ${routePath(context.sourceUrl ?? "")} points to a missing page (${routePath(pageUrl)} → ${status})`
      : `${routePath(pageUrl)} returns ${status}`
    : `${routePath(pageUrl)} returns ${status}`;
  const doc = landingDocument(capture, pageUrl);
  const method = doc?.method ?? "GET";
  const docs = capture.network.filter((event) => event.resourceType === "document");
  const evidenceNetwork = doc ? [doc, ...docs.filter((event) => event !== doc)] : docs;
  const signature =
    method === "GET"
      ? `http:${route}:${status}`
      : `net:${requestKey({ method, url: doc?.url ?? pageUrl, status, resourceType: "document" }, origin)}`;
  return [
    {
      title,
      category: broken ? "navigation" : "http-failure",
      severity: status >= 500 ? (isLanding ? "critical" : "high") : "medium",
      url: pageUrl,
      description: broken
        ? `The application links to ${routePath(pageUrl)}, but the server answers ${status}.`
        : `The server answered ${status} for ${routePath(pageUrl)}.`,
      expected: "The page loads with a 2xx status.",
      actual: `HTTP ${status}`,
      steps,
      evidence: {
        console: capture.consoleErrors,
        network: evidenceNetwork,
        summary: `${method} ${routePath(pageUrl)} → ${status}`,
      },
      signature,
      assertion: { kind: "http_status", method, url: pageUrl, value: String(status) },
    },
  ];
}

/** True when a state-changing request failed with a validation/conflict 4xx rather than a broken 404/405 endpoint or 429 rate limit. */
export function refusesValidationInput(event: NetworkEvent): boolean {
  return refusesInput(event) && event.status !== 404 && event.status !== 405;
}

function failedRequests(
  capture: Capture,
  origin: string,
  pageUrl: string,
  context: DetectContext,
  ignore: readonly string[],
  steps: readonly BrowserAction[] = [],
): NetworkEvent[] {
  const seen = new Set<string>();
  const result: NetworkEvent[] = [];
  const probeUrls =
    context.kind === "load" ? [...(context.typedProbe ? [pageUrl] : []), ...(context.typedProbes ?? [])] : [];
  let hadInputBeforeClick = false;
  if (context.kind === "click") {
    if (context.hadInput !== undefined) {
      hadInputBeforeClick = context.hadInput;
    } else {
      let lastBoundary = -1;
      for (let index = 0; index < steps.length - 1; index += 1) {
        const step = steps[index]!;
        const enterPress = step.kind === "press" && (step.value ?? "").split("+").at(-1) === "Enter";
        if (step.kind === "navigate" || step.kind === "submit" || step.lands !== undefined || enterPress) {
          lastBoundary = index;
        }
      }
      hadInputBeforeClick = steps
        .slice(lastBoundary + 1, -1)
        .some(
          (step) =>
            step.kind === "fill" ||
            step.kind === "upload" ||
            (step.kind === "dialog" && step.value === "accept" && step.text !== undefined),
        );
    }
  }
  for (const event of capture.network) {
    if (!inScope(event.url, origin) && !failedApiCall(event, origin)) continue;
    if (isIgnored(event.url, ignore)) continue;
    // BreakMyApp held this request back itself. The check on dismissed dialogs reports it.
    if (event.failure === HELD_AFTER_DISMISS) continue;
    if (event.resourceType === "document" && context.kind === "load") continue;
    const status = event.status;
    if (status !== undefined) {
      if (status < 400) continue;
      if (status < 500) {
        // Expired Engine.IO polling control frames return 400 on reconnect; keep 404/500 transport errors reported.
        if (event.engineIoControl && status === 400) continue;
        // A 4xx answer to a submit, or to a write that an input sends (Enter in a field, an upload, a
        // drop), is the application rejecting the input, not a failure; keep 404/405 broken endpoints reported on fill/click.
        if (context.kind === "submit" || (context.kind === "input" && context.submitted)) continue;
        if (context.kind === "input" && refusesValidationInput(event)) continue;
        if (hadInputBeforeClick && refusesValidationInput(event)) continue;
        if (status === 401 || status === 403 || rateLimited(event)) continue;
        if (!isAppRequest(event)) continue;
        if (probeUrls.some((probeUrl) => isTypedProbeMissing(event, probeUrl, capture, origin, ignore))) continue;
      }
    }
    const key = requestKey(event, origin);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(event);
  }
  return result;
}

function formCandidates(input: DetectInput): Candidate[] {
  const { context, capture, origin, pageUrl, steps } = input;
  if (context.kind !== "submit" || context.variantName !== "invalid-email" || context.refused) return [];
  // GraphQL answers validation errors with HTTP 200, so HTTP status alone proves acceptance only for non-GraphQL writes.
  const accepted = submitWrites(capture, origin, { withDelete: true }).find(
    (event) => event.status !== undefined && event.status < 400 && !event.graphql && event.sentInvalidEmail !== false,
  );
  if (!accepted) return [];
  const target = requestName(accepted.url, origin);
  return [
    {
      title: `The ${context.formLabel} on ${routePath(pageUrl)} accepts an invalid email address`,
      category: "form",
      severity: "medium",
      url: pageUrl,
      description: `The form submitted "not-an-email" as the email address and the server accepted it with HTTP ${accepted.status}. Neither the browser nor the application rejected the value.`,
      expected: "The form rejects an invalid email address before or after submission.",
      actual: `${accepted.method} ${target} → ${accepted.status}`,
      steps,
      evidence: {
        console: capture.consoleErrors,
        network: [accepted],
        summary: `${accepted.method} ${target} → ${accepted.status} with email "not-an-email"`,
      },
      signature: `form:${routePattern(pageUrl)}:invalid-email:${context.formIndex}`,
      assertion: { kind: "http_status", method: accepted.method, url: accepted.url, value: String(accepted.status) },
    },
  ];
}

export function detect(input: DetectInput): Candidate[] {
  const { capture, pageUrl, origin, steps, context, isLanding } = input;
  // After a write the run blocked, the page shows what the run did to it, not what the application does.
  if (capture.blockedWrites?.length) return [];
  const ignore = input.ignore ?? [];
  const route = routePattern(pageUrl);
  const who = subject(context, pageUrl);
  // Exceptions and console errors are keyed by the page and the kind of interaction. A failed
  // request is keyed by the request alone (below): the same endpoint failing with the same status
  // is one bug, whichever page or click triggered it. The other pages become occurrences.
  // A hover and a key press are different interactions, so each input is its own kind: "Hovering", "Pressing", and so on.
  const kind = context.kind === "input" ? `input:${context.action.split(" ")[0]!.toLowerCase()}` : context.kind;
  const scope = context.kind === "load" ? "load" : `${route}:${kind}`;
  const candidates: Candidate[] = navigationCandidates(input);
  if (input.navigation?.error) return candidates;

  const consoleErrors = capture.consoleErrors.filter((event) => ownSource(event.url, origin) && !aboutThirdParty(event.text, origin));
  const pageErrors = capture.pageErrors.filter((error) => ownSource(firstStackUrl(error.stack), origin));
  const allFailures = failedRequests(capture, origin, pageUrl, context, ignore, steps);
  // A vendor proxied through the target's origin. A vendor on its own host never reaches the failures (isAppTraffic).
  const vendorOf = (event: NetworkEvent) => (inScope(event.url, origin) ? thirdPartyVendor(event.url) : undefined);
  const failures = allFailures.filter((event) => !vendorOf(event));
  const serverFailures = failures.filter(isServerFailure);
  const serverFailure = serverFailures.length === 1 ? serverFailures[0] : undefined;

  const seenVendors = new Set<string>();
  for (const event of allFailures) {
    const vendor = vendorOf(event);
    if (!vendor || seenVendors.has(vendor)) continue;
    seenVendors.add(vendor);
    const label = networkLabel(event, origin);
    let ignorePrefix = routePath(event.url).split("/").slice(0, 3).join("/");
    try {
      const parts = new URL(event.url).pathname.split("/");
      ignorePrefix = parts.slice(0, parts.length > 4 && isRecordId(parts[3]!) ? 5 : 3).join("/");
    } catch {
      // Keep the routePath fallback for non-URL strings.
    }
    candidates.push({
      title: `${vendor} request fails: ${label}`,
      category: "resource-failure",
      severity: "low",
      url: pageUrl,
      description: `A request to ${vendor} failed. ${vendor} is a third-party analytics, consent, or monitoring service, so this is rated low: it usually means an ad blocker, a network policy, or a development proxy, not a bug in the application. Pass --ignore "${ignorePrefix}*" to leave it out.`,
      expected: "Third-party scripts load, or the application works without them.",
      actual: label,
      steps,
      evidence: { console: [], network: [event], summary: label },
      signature: vendorFailureSignature(vendor, event.status ?? event.failure),
      assertion: requestAssertion(event),
    });
  }
  const exception = pageErrors[0];
  const exceptionMessage = exception ? firstLine(exception.text) : undefined;

  for (const event of failures) {
    const label = networkLabel(event, origin);
    const status = event.status ?? 0;
    const prefetch = isPrefetch(event.url);
    let severity: Severity = status >= 500 ? "high" : "medium";
    let category: Category = "http-failure";
    if (event.failure || !isAppRequest(event)) {
      category = "resource-failure";
      severity = event.failure && isAppRequest(event) ? "high" : "low";
    }
    if (prefetch && status < 500) {
      // The user does not see a failed prefetch. The page it prefetches may still not open on client-side navigation.
      category = "resource-failure";
      severity = "low";
    }
    const withException = event === serverFailure && exceptionMessage;
    const key = requestKey(event, origin);
    const target = inScope(event.url, origin) ? "its own origin" : new URL(event.url).host;
    candidates.push({
      title: withException ? `${who} fails: ${label}, then throws ${exceptionMessage}` : `${who} fails: ${label}`,
      category,
      severity,
      url: pageUrl,
      description: withException
        ? `A request the application made to ${target} failed, and the page threw an unhandled exception instead of handling the failure.`
        : prefetch
          ? `A Next.js prefetch (a request with the _rsc parameter) failed. Users do not see this directly, but the page it prefetches may not open on client-side navigation.`
          : `A request the application made to ${target} failed.`,
      expected: "The request succeeds, or the application handles the failure and tells the user.",
      actual: withException ? `${label}; ${exceptionMessage}` : label,
      steps,
      evidence: {
        console: withException && exception ? [exception, ...consoleErrors] : consoleErrors,
        network: [event],
        summary: label,
      },
      signature: `net:${key}`,
      assertion: requestAssertion(event),
    });
  }

  if (!(serverFailure && exceptionMessage)) {
    const seenErrors = new Set<string>();
    for (const error of pageErrors) {
      const message = firstLine(error.text);
      const key = normalizeMessage(message);
      if (seenErrors.has(key)) continue;
      seenErrors.add(key);
      const frames = context.kind === "load" ? undefined : stackSignature(error.stack, origin);
      candidates.push({
        title: `${who} throws ${message}`,
        category: "javascript-error",
        severity: context.kind === "load" && isLanding ? "critical" : "high",
        url: pageUrl,
        description: `An unhandled JavaScript exception occurred. ${who} left the page in an error state.`,
        expected: "No unhandled exceptions.",
        actual: message,
        steps,
        evidence: {
          console: [error, ...consoleErrors],
          network: capture.network.filter((event) => isAppRequest(event) && (event.status ?? 0) >= 400),
          summary: message,
        },
        signature: `js:${scope}:${key}`,
        assertion: { kind: "no_page_error", value: message },
        ...(context.kind === "load" ? {} : { loadSignature: `js:load:${key}` }),
        ...(frames ? { sharedSignature: `js:shared:${kind}:${frames}:${key}` } : {}),
      });
    }
  }

  if (pageErrors.length === 0 && failures.length === 0) {
    const seenConsole = new Set<string>();
    for (const error of consoleErrors) {
      const message = firstLine(error.text);
      const key = normalizeMessage(message);
      if (seenConsole.has(key)) continue;
      seenConsole.add(key);
      const frames = context.kind === "load" ? undefined : stackSignature(error.stack ?? error.text, origin);
      candidates.push({
        title: `${who} logs a console error: ${message.slice(0, 100)}`,
        category: "javascript-error",
        severity: "low",
        url: pageUrl,
        description: "The application wrote an error to the browser console.",
        expected: "No console errors.",
        actual: message,
        steps,
        evidence: { console: [error], network: [], summary: message },
        signature: `console:${scope}:${key}`,
        assertion: { kind: "no_page_error", value: message },
        ...(context.kind === "load" ? {} : { loadSignature: `console:load:${key}` }),
        ...(frames ? { sharedSignature: `console:shared:${kind}:${frames}:${key}` } : {}),
      });
    }
  }

  candidates.push(...formCandidates(input));
  return candidates;
}
