import { describe, expect, it } from "vitest";
import { detect, normalizeMessage, type DetectInput } from "../../src/detectors/index.js";
import type { Capture } from "../../src/core/types.js";

const origin = "http://app.test";
const empty = (): Capture => ({ pageErrors: [], consoleErrors: [], network: [], navigations: [] });
const base = (overrides: Partial<DetectInput> = {}): DetectInput => ({
  capture: empty(),
  pageUrl: `${origin}/dashboard`,
  origin,
  steps: [{ kind: "navigate", url: `${origin}/dashboard`, description: "/dashboard" }],
  context: { kind: "load" },
  isLanding: false,
  ...overrides,
});

describe("detect", () => {
  it("reports nothing for a clean capture", () => {
    expect(detect(base({ navigation: { status: 200, finalUrl: `${origin}/dashboard`, loadMs: 10 } }))).toEqual([]);
  });

  it("reports an unhandled exception on load as a high javascript error", () => {
    const capture = empty();
    capture.pageErrors.push({ type: "pageerror", text: "TypeError: Cannot read properties of undefined (reading 'length')" });
    const [finding] = detect(base({ capture }));
    expect(finding).toMatchObject({ category: "javascript-error", severity: "high" });
    expect(finding?.title).toContain("Loading /dashboard throws TypeError");
  });

  it("marks a landing page exception as critical", () => {
    const capture = empty();
    capture.pageErrors.push({ type: "pageerror", text: "ReferenceError: init is not defined" });
    expect(detect(base({ capture, isLanding: true }))[0]?.severity).toBe("critical");
  });

  it("merges a 5xx request and the exception it causes into one finding", () => {
    const capture = empty();
    capture.network.push({ method: "GET", url: `${origin}/api/reports`, status: 500, resourceType: "fetch" });
    capture.pageErrors.push({ type: "pageerror", text: "TypeError: reports.map is not a function" });
    const findings = detect(base({ capture }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ category: "http-failure", severity: "high" });
    expect(findings[0]?.title).toContain("GET /api/reports → 500, then throws TypeError");
  });

  it("ignores successful requests, 401s, and requests to other origins", () => {
    const capture = empty();
    capture.network.push({ method: "GET", url: `${origin}/signup`, status: 200, resourceType: "document" });
    capture.network.push({ method: "POST", url: `${origin}/api/login`, status: 401, resourceType: "fetch" });
    capture.network.push({ method: "GET", url: "https://cdn.example.com/x.js", status: 500, resourceType: "script" });
    expect(detect(base({ capture, context: { kind: "click", elementName: "Go" } }))).toEqual([]);
  });

  describe("the application's API on another origin", () => {
    const api = "https://api.example.com";

    it("reports a fetch the page sends there that answers 5xx, named and keyed by its host", () => {
      const capture = empty();
      capture.network.push({ method: "GET", url: `${api}/stats/42`, status: 500, resourceType: "fetch" });
      const [finding, ...rest] = detect(base({ capture }));
      expect(rest).toEqual([]);
      expect(finding).toMatchObject({ category: "http-failure", severity: "high", title: "Loading /dashboard fails: GET api.example.com/stats/42 → 500" });
      expect(finding?.signature).toBe("net:GET:api.example.com/stats/:id:500");
      expect(finding?.description).toBe("A request the application made to api.example.com failed.");
      expect(finding?.assertion).toEqual({ kind: "http_status", method: "GET", url: `${api}/stats/42`, value: "500" });
    });

    it("reports a request that never reached the server", () => {
      for (const failure of ["net::ERR_CONNECTION_REFUSED", "net::ERR_NAME_NOT_RESOLVED", "net::ERR_CONNECTION_CLOSED"]) {
        const capture = empty();
        capture.network.push({ method: "GET", url: `${api}/stats`, failure, resourceType: "xhr" });
        expect(detect(base({ capture })).map((finding) => finding.title)).toEqual([`Loading /dashboard fails: GET api.example.com/stats → ${failure}`]);
      }
    });

    it("leaves out its 4xx answers, a response CORS kept from the page, and what is not a fetch or XHR", () => {
      const capture = empty();
      capture.network.push({ method: "GET", url: `${api}/shared/7`, status: 404, resourceType: "fetch" });
      capture.network.push({ method: "GET", url: `${api}/feed`, status: 429, resourceType: "fetch" });
      capture.network.push({ method: "GET", url: `${api}/me`, failure: "net::ERR_FAILED", resourceType: "fetch" });
      capture.network.push({ method: "GET", url: `${api}/logo.png`, status: 500, resourceType: "image" });
      capture.network.push({ method: "GET", url: `${api}/app.js`, failure: "net::ERR_CONNECTION_REFUSED", resourceType: "script" });
      expect(detect(base({ capture }))).toEqual([]);
    });

    it("tells a vendor by its host alone, so the application's /ingest/ path is its own", () => {
      const capture = empty();
      capture.network.push({ method: "POST", url: "https://api.segment.io/v1/batch", status: 500, resourceType: "fetch" });
      capture.network.push({ method: "POST", url: `${api}/ingest/batch`, status: 503, resourceType: "fetch" });
      expect(detect(base({ capture, context: { kind: "click", elementName: "Save" } })).map((finding) => finding.title)).toEqual([
        'Clicking "Save" on /dashboard fails: POST api.example.com/ingest/batch → 503',
      ]);
    });
  });

  it("skips 4xx responses to a form submission but keeps 5xx", () => {
    const capture = empty();
    capture.network.push({ method: "POST", url: `${origin}/api/signup`, status: 400, resourceType: "fetch" });
    const context = { kind: "submit", formLabel: '"Sign up" form', variant: "valid input", variantName: "valid", formIndex: 0 } as const;
    expect(detect(base({ capture, context }))).toEqual([]);
    capture.network[0]!.status = 500;
    const [finding] = detect(base({ capture, context }));
    expect(finding?.title).toBe('Submitting the "Sign up" form on /dashboard fails: POST /api/signup → 500');
  });

  it("flags a form that accepts an invalid email on the target origin or its API, and ignores GraphQL 200s and vendors", () => {
    const context = { kind: "submit", formLabel: '"Sign up" form', variant: "an invalid email address", variantName: "invalid-email", formIndex: 0 } as const;
    const capture = empty();
    capture.network.push({ method: "POST", url: `${origin}/api/signup`, status: 201, resourceType: "fetch" });
    const [finding] = detect(base({ capture, context }));
    expect(finding).toMatchObject({ category: "form", severity: "medium", actual: "POST /api/signup → 201" });
    expect(finding?.signature).toBe("form:/dashboard:invalid-email:0");

    const apiCapture = empty();
    apiCapture.network.push({ method: "POST", url: "https://api.example.com/signup", status: 200, resourceType: "fetch" });
    const [apiFinding] = detect(base({ capture: apiCapture, context }));
    expect(apiFinding).toMatchObject({
      category: "form",
      severity: "medium",
      actual: "POST api.example.com/signup → 200",
      assertion: { kind: "http_status", method: "POST", url: "https://api.example.com/signup", value: "200" },
    });

    const ignoredCapture = empty();
    ignoredCapture.network.push({ method: "POST", url: "https://api.example.com/graphql", status: 200, resourceType: "fetch", graphql: true });
    ignoredCapture.network.push({ method: "POST", url: "https://api.segment.io/v1/t", status: 200, resourceType: "fetch" });
    ignoredCapture.network.push({ method: "POST", url: "https://api.example.com/signup", failure: "net::ERR_FAILED", resourceType: "fetch" });
    ignoredCapture.network.push({ method: "POST", url: `${origin}/api/heartbeat`, status: 202, resourceType: "fetch", sentInvalidEmail: false });
    expect(detect(base({ capture: ignoredCapture, context }))).toEqual([]);
  });

  it("reports a redirect loop and a 404 linked page", () => {
    const loop = detect(base({ navigation: { finalUrl: "", error: "net::ERR_TOO_MANY_REDIRECTS", loadMs: 5 } }));
    expect(loop[0]).toMatchObject({ category: "navigation", severity: "high" });
    const missing = detect(
      base({
        pageUrl: `${origin}/docs`,
        context: { kind: "load", linkText: "Docs", sourceUrl: `${origin}/` },
        navigation: { status: 404, finalUrl: `${origin}/docs`, loadMs: 5 },
      }),
    );
    expect(missing[0]?.title).toBe('Link "Docs" on / points to a missing page (/docs → 404)');
    expect(missing[0]?.severity).toBe("medium");
  });

  it("reports console errors as low severity only when nothing else failed", () => {
    const capture = empty();
    capture.consoleErrors.push({ type: "console", text: "Warning: each child should have a key" });
    const [finding] = detect(base({ capture }));
    expect(finding).toMatchObject({ severity: "low", category: "javascript-error" });
  });
});

describe("normalizeMessage", () => {
  it("strips numbers, urls, and matching quoted strings while keeping contractions distinct", () => {
    expect(normalizeMessage('Cannot read "foo" at http://a.test/x line 12')).toBe(normalizeMessage('Cannot read "bar" at http://b.test/y line 99'));
    expect(normalizeMessage("TypeError: 'alpha' is not a function")).toBe("typeerror: <str> is not a function");
    expect(normalizeMessage("Error: `gamma` failed")).toBe("error: <str> failed");
    expect(normalizeMessage("TypeError: can't read user's profile")).toBe("typeerror: can't read user's profile");
    expect(normalizeMessage("TypeError: can't read user's profile")).not.toBe(normalizeMessage("TypeError: can't delete team's profile"));
    expect(normalizeMessage(`Unmatched 'quote and "other`)).toBe(`unmatched 'quote and "other`);
  });
});
