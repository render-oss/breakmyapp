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

  it("reports a failed request the page sends to its API on another origin, under that host", () => {
    const capture = empty();
    capture.network.push({ method: "GET", url: "https://api.example.com/stats", status: 500, resourceType: "fetch" });
    const [finding, ...rest] = detect(base({ capture, context: { kind: "click", elementName: "Load stats" } }));
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({ category: "http-failure", severity: "high" });
    expect(finding?.title).toBe('Clicking "Load stats" on /dashboard fails: GET api.example.com/stats → 500');
    expect(finding?.description).toContain("api.example.com");
    // The same path on the target is another request, and another finding.
    capture.network.push({ method: "GET", url: `${origin}/stats`, status: 500, resourceType: "fetch" });
    const signatures = detect(base({ capture, context: { kind: "click", elementName: "Load stats" } })).map((item) => item.signature);
    expect(new Set(signatures).size).toBe(2);
  });

  it("leaves out another origin's 4xx answers, a 429 among them, and keeps its 5xx and network failures", () => {
    const capture = empty();
    capture.network.push({ method: "GET", url: "https://api.example.com/repos/x", status: 404, resourceType: "fetch" });
    capture.network.push({ method: "GET", url: "https://api.example.com/geo", status: 429, resourceType: "xhr" });
    expect(detect(base({ capture, context: { kind: "click", elementName: "Go" } }))).toEqual([]);
    capture.network.push({ method: "GET", url: "https://api.example.com/feed", failure: "net::ERR_FAILED", resourceType: "fetch" });
    expect(detect(base({ capture, context: { kind: "click", elementName: "Go" } })).map((item) => item.title)).toEqual(['Clicking "Go" on /dashboard fails: GET api.example.com/feed → net::ERR_FAILED']);
  });

  it("does not take an error tracker's 200 after a refused submit as an accepted invalid email", () => {
    const capture = empty();
    const context = { kind: "submit", formLabel: '"Sign up" form', variant: "invalid email", variantName: "invalid-email", formIndex: 0 } as const;
    capture.network.push({ method: "POST", url: `${origin}/api/signup`, status: 400, resourceType: "fetch" });
    capture.network.push({ method: "POST", url: "https://notify.tracker.example/report", status: 200, resourceType: "fetch" });
    expect(detect(base({ capture, context })).filter((item) => item.category === "form")).toEqual([]);
    // When every write of the application's was accepted, the form accepted the address.
    capture.network[0]!.status = 201;
    expect(detect(base({ capture, context })).map((item) => item.title)).toEqual(['The "Sign up" form on /dashboard accepts an invalid email address']);
    // An accepted write to another host alone, such as an analytics event, proves nothing about the address.
    const analyticsOnly = empty();
    analyticsOnly.network.push({ method: "POST", url: "https://stats.example.org/api/send", status: 200, resourceType: "fetch" });
    expect(detect(base({ capture: analyticsOnly, context }))).toEqual([]);
  });

  it("drops the page's errors after an action whose write to a known vendor the run blocked", () => {
    const capture = empty();
    capture.blockedVendorWrites = ["POST api.hsforms.com/submissions"];
    capture.consoleErrors.push({ type: "console", text: "Subscribe failed: Failed to fetch" });
    capture.pageErrors.push({ type: "pageerror", text: "TypeError: Failed to fetch" });
    expect(detect(base({ capture, context: { kind: "click", elementName: "Subscribe" } }))).toEqual([]);
    // The application's own failed request in the same action is still a finding.
    capture.network.push({ method: "GET", url: `${origin}/api/feed`, status: 500, resourceType: "fetch" });
    expect(detect(base({ capture, context: { kind: "click", elementName: "Subscribe" } })).map((item) => item.title)).toEqual(['Clicking "Subscribe" on /dashboard fails: GET /api/feed → 500']);
  });

  it("leaves out a known vendor's request to another origin", () => {
    const capture = empty();
    capture.network.push({ method: "POST", url: "https://api.segment.io/v1/t", status: 500, resourceType: "fetch" });
    expect(detect(base({ capture, context: { kind: "click", elementName: "Go" } }))).toEqual([]);
  });

  it("reports nothing after an action whose write the run blocked", () => {
    const capture = empty();
    capture.blockedWrites = ["POST api.example.com/favorites"];
    capture.pageErrors.push({ type: "pageerror", text: "TypeError: Failed to fetch" });
    capture.network.push({ method: "GET", url: `${origin}/api/favorites`, status: 500, resourceType: "fetch" });
    expect(detect(base({ capture, context: { kind: "click", elementName: "Add to favorites" } }))).toEqual([]);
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

  it("flags a form that accepts an invalid email", () => {
    const capture = empty();
    capture.network.push({ method: "POST", url: `${origin}/api/signup`, status: 201, resourceType: "fetch" });
    const context = { kind: "submit", formLabel: '"Sign up" form', variant: "an invalid email address", variantName: "invalid-email", formIndex: 0 } as const;
    const [finding] = detect(base({ capture, context }));
    expect(finding).toMatchObject({ category: "form", severity: "medium" });
    expect(finding?.signature).toBe("form:/dashboard:invalid-email:0");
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
  it("strips numbers, urls, and quoted strings so similar errors share a key", () => {
    expect(normalizeMessage('Cannot read "foo" at http://a.test/x line 12')).toBe(normalizeMessage('Cannot read "bar" at http://b.test/y line 99'));
  });
});
