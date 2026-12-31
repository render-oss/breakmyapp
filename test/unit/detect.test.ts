import { describe, expect, it } from "vitest";
import { detect, isTypedProbeMissing, normalizeMessage, typedProbeStatus, withoutTypedProbeMissing, type DetectInput } from "../../src/detectors/index.js";
import { isNavigationHref } from "../../src/core/scope.js";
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

  it("skips HTTP 429 rate limits on same-origin reads, writes, navigations, and vendor beacons while keeping 5xx failures", () => {
    const capture = empty();
    capture.network.push(
      { method: "GET", url: `${origin}/api/apps/6b32d49a771a6d2a60e85c53/entities/Task/v2/list`, status: 429, resourceType: "xhr" },
      { method: "POST", url: `${origin}/api/app-logs/6b32d49a771a6d2a60e85c53/log-user-in-app/settings`, status: 429, resourceType: "fetch" },
      { method: "POST", url: `${origin}/api/tasks`, status: 429, resourceType: "fetch" },
    );
    expect(
      detect(
        base({
          capture,
          navigation: { status: 429, finalUrl: `${origin}/dashboard`, loadMs: 5 },
        }),
      ),
    ).toEqual([]);
    expect(detect(base({ capture, context: { kind: "click", elementName: "Refresh" } }))).toEqual([]);

    capture.network.push({ method: "GET", url: `${origin}/api/apps/6b32d49a771a6d2a60e85c53/entities/Task/v2/list`, status: 500, resourceType: "xhr" });
    expect(detect(base({ capture })).map((finding) => finding.signature)).toEqual(["net:GET:/api/apps/:id/entities/Task/v2/list:500"]);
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

  it("skips attributable 404 and 410 data reads during a typed probe while keeping unrelated, 5xx, write, and linked failures", () => {
    const capture = empty();
    capture.network.push(
      { method: "GET", url: `${origin}/api/projects/2`, status: 404, resourceType: "fetch" },
      { method: "GET", url: `${origin}/api/projects/2/tasks`, status: 410, resourceType: "xhr" },
      { method: "GET", url: `${origin}/api/tasks?projectId=2`, status: 404, resourceType: "fetch" },
      { method: "GET", url: `${origin}/api/notifications`, status: 404, resourceType: "fetch" },
      { method: "GET", url: `${origin}/api/users/2`, status: 404, resourceType: "fetch" },
      { method: "GET", url: `${origin}/embed/projects/2`, status: 404, resourceType: "document" },
      { method: "GET", url: `${origin}/api/projects/2/crash`, status: 500, resourceType: "fetch" },
      { method: "POST", url: `${origin}/api/projects/2/touch`, status: 404, resourceType: "fetch" },
    );
    const probe = detect(base({ pageUrl: `${origin}/projects/2`, context: { kind: "load", typedProbe: true }, capture }));
    expect(probe.map((finding) => finding.signature)).toEqual([
      "net:GET:/api/notifications:404",
      "net:GET:/api/users/:id:404",
      "net:GET:/api/projects/:id/crash:500",
      "net:POST:/api/projects/:id/touch:404",
    ]);

    const linked = detect(base({ pageUrl: `${origin}/projects/2`, context: { kind: "load" }, capture }));
    expect(linked.map((finding) => finding.signature)).toEqual([
      "net:GET:/api/projects/:id:404",
      "net:GET:/api/projects/:id/tasks:410",
      "net:GET:/api/tasks:404",
      "net:GET:/api/notifications:404",
      "net:GET:/api/users/:id:404",
      "net:GET:/api/projects/:id/crash:500",
      "net:POST:/api/projects/:id/touch:404",
    ]);
  });

  it("keeps sub-resource 404s when the primary typed record returns 200, while suppressing nested missing records and respecting ignore rules", () => {
    const existingRecord = empty();
    existingRecord.network.push(
      { method: "GET", url: `${origin}/api/projects/2`, status: 200, resourceType: "fetch" },
      { method: "GET", url: `${origin}/api/projects/2/tasks`, status: 404, resourceType: "fetch" },
      { method: "GET", url: `${origin}/api/notifications`, status: 404, resourceType: "fetch" },
    );
    expect(typedProbeStatus({ capture: existingRecord, pageUrl: `${origin}/projects/2`, origin })).toBeUndefined();
    expect(
      detect(base({ pageUrl: `${origin}/projects/2`, context: { kind: "load", typedProbe: true }, capture: existingRecord })).map((f) => f.signature),
    ).toEqual(["net:GET:/api/projects/:id/tasks:404", "net:GET:/api/notifications:404"]);

    const nestedMissing = empty();
    nestedMissing.network.push(
      { method: "GET", url: `${origin}/api/projects/1`, status: 200, resourceType: "fetch" },
      { method: "GET", url: `${origin}/api/projects/1/tasks/99`, status: 404, resourceType: "fetch" },
    );
    expect(typedProbeStatus({ capture: nestedMissing, pageUrl: `${origin}/projects/1/tasks/99`, origin })).toBe(404);
    expect(detect(base({ pageUrl: `${origin}/projects/1/tasks/99`, context: { kind: "load", typedProbe: true }, capture: nestedMissing }))).toEqual([]);

    const ignored = empty();
    ignored.network.push({ method: "GET", url: `${origin}/api/projects/2`, status: 404, resourceType: "fetch" });
    expect(typedProbeStatus({ capture: ignored, pageUrl: `${origin}/projects/2`, origin, ignore: ["/api/projects/*"] })).toBeUndefined();
    expect(isTypedProbeMissing(ignored.network[0]!, `${origin}/projects/2`, ignored, origin, ["/api/projects/*"])).toBe(false);

    const staticSlug = empty();
    staticSlug.network.push(
      { method: "GET", url: `${origin}/api/pages/no-such-page`, status: 404, resourceType: "fetch" },
      { method: "GET", url: `${origin}/api/no-such-page/stats`, status: 404, resourceType: "fetch" },
      { method: "GET", url: `${origin}/api/notifications`, status: 404, resourceType: "fetch" },
    );
    const cleaned = withoutTypedProbeMissing(
      staticSlug,
      { status: 404, finalUrl: `${origin}/no-such-page`, loadMs: 5 },
      [`${origin}/no-such-page`],
      true,
      origin,
    );
    expect(cleaned.navigation).toBeUndefined();
    expect(cleaned.capture.network.map((event) => event.url)).toEqual([`${origin}/api/no-such-page/stats`, `${origin}/api/notifications`]);
    expect(
      detect(
        base({
          pageUrl: `${origin}/no-such-page`,
          context: { kind: "load", typedProbe: true },
          capture: staticSlug,
          navigation: { status: 404, finalUrl: `${origin}/no-such-page`, loadMs: 5 },
        }),
      ).map((f) => f.signature),
    ).toEqual(["net:GET:/api/no-such-page/stats:404", "net:GET:/api/notifications:404"]);

    const queryPrimary = empty();
    queryPrimary.network.push(
      { method: "GET", url: `${origin}/api/project?id=2`, status: 200, resourceType: "fetch" },
      { method: "GET", url: `${origin}/api/projects/2/tasks`, status: 404, resourceType: "fetch" },
    );
    expect(typedProbeStatus({ capture: queryPrimary, pageUrl: `${origin}/projects/2`, origin })).toBeUndefined();
    expect(
      detect(base({ pageUrl: `${origin}/projects/2`, context: { kind: "load", typedProbe: true }, capture: queryPrimary })).map((f) => f.signature),
    ).toEqual(["net:GET:/api/projects/:id/tasks:404"]);

    const hashProbe = empty();
    hashProbe.network.push({ method: "GET", url: `${origin}/api/projects/550e8400-e29b-41d4-a716-446655440000`, status: 404, resourceType: "fetch" });
    expect(typedProbeStatus({ capture: hashProbe, pageUrl: `${origin}/#/projects/550e8400-e29b-41d4-a716-446655440000`, origin })).toBe(404);
    expect(
      detect(base({ pageUrl: `${origin}/#/projects/550e8400-e29b-41d4-a716-446655440000`, context: { kind: "load", typedProbe: true }, capture: hashProbe })),
    ).toEqual([]);
  });

  it("classifies navigation hrefs using the same exclusions as link discovery", () => {
    expect(isNavigationHref("#top")).toBe(false);
    expect(isNavigationHref("#")).toBe(false);
    expect(isNavigationHref("mailto:qa@example.com")).toBe(false);
    expect(isNavigationHref("tel:+15551234")).toBe(false);
    expect(isNavigationHref("javascript:void(0)")).toBe(false);
    expect(isNavigationHref("/report.csv", true)).toBe(false);
    expect(isNavigationHref("#/projects/2")).toBe(true);
    expect(isNavigationHref("#!/inbox")).toBe(true);
    expect(isNavigationHref("/projects/2")).toBe(true);
    expect(isNavigationHref("https://example.com/about")).toBe(true);
  });

  it("reports console errors as low severity only when nothing else failed", () => {
    const capture = empty();
    capture.consoleErrors.push({ type: "console", text: "Warning: each child should have a key" });
    const [finding] = detect(base({ capture }));
    expect(finding).toMatchObject({ severity: "low", category: "javascript-error" });
  });

  it("ignores 400/409/413/422 write refusals on a click after page input while keeping 404, 405, 500, and standalone click 400", () => {
    const nav = { kind: "navigate" as const, url: `${origin}/memos`, description: "/memos" };
    const fill = { kind: "fill" as const, locator: { css: "#body" }, value: "x", description: 'fill Body "x"' };
    const click = { kind: "click" as const, locator: { css: "#save" }, description: 'click "Save"' };
    const context = { kind: "click" as const, elementName: "Save" };

    for (const status of [400, 409, 413, 422]) {
      const capture = empty();
      capture.network.push({ method: "POST", url: `${origin}/api/memos`, status, resourceType: "fetch" });
      expect(detect(base({ capture, pageUrl: `${origin}/memos`, steps: [nav, fill, click], context }))).toEqual([]);
    }

    for (const status of [404, 405, 500]) {
      const capture = empty();
      capture.network.push({ method: "POST", url: `${origin}/api/memos`, status, resourceType: "fetch" });
      expect(detect(base({ capture, pageUrl: `${origin}/memos`, steps: [nav, fill, click], context }))).toHaveLength(1);
    }

    // Without prior input on the page, a 400 write refusal on a button click is still reported.
    const standalone = empty();
    standalone.network.push({ method: "POST", url: `${origin}/api/sync`, status: 400, resourceType: "fetch" });
    expect(detect(base({ capture: standalone, pageUrl: `${origin}/memos`, steps: [nav, click], context }))).toHaveLength(1);

    // An earlier <form> submit, Enter press, navigation landing, or explicit hadInput: false resets the input boundary.
    const submitStep: BrowserAction = { kind: "submit", description: 'click "Create"' };
    expect(detect(base({ capture: standalone, pageUrl: `${origin}/memos`, steps: [nav, fill, submitStep, click], context }))).toHaveLength(1);
    const enterStep: BrowserAction = { kind: "press", value: "Enter", description: "press Enter" };
    expect(detect(base({ capture: standalone, pageUrl: `${origin}/memos`, steps: [nav, fill, enterStep, click], context }))).toHaveLength(1);
    const linkStep: BrowserAction = { kind: "click", lands: `${origin}/other`, description: 'click "Other"' };
    expect(detect(base({ capture: standalone, pageUrl: `${origin}/other`, steps: [nav, fill, linkStep, click], context }))).toHaveLength(1);
    expect(
      detect(base({ capture: standalone, pageUrl: `${origin}/memos`, steps: [nav, fill, click], context: { kind: "click", elementName: "Save", hadInput: false } })),
    ).toHaveLength(1);

    // Fill-triggered POST 404/405 broken endpoints remain reported while 422 validation is ignored.
    const inputContext = { kind: "input" as const, action: 'Filling "Memo text"' };
    for (const status of [404, 405]) {
      const brokenFill = empty();
      brokenFill.network.push({ method: "POST", url: `${origin}/api/autosave`, status, resourceType: "fetch" });
      expect(detect(base({ capture: brokenFill, pageUrl: `${origin}/memos`, steps: [nav, fill], context: inputContext }))).toHaveLength(1);
    }
    const validationFill = empty();
    validationFill.network.push({ method: "POST", url: `${origin}/api/autosave`, status: 422, resourceType: "fetch" });
    expect(detect(base({ capture: validationFill, pageUrl: `${origin}/memos`, steps: [nav, fill], context: inputContext }))).toEqual([]);

    // Read-only GraphQL and Connect POSTs returning 400 are read failures, never write input refusals.
    const rpcRead400 = empty();
    rpcRead400.network.push({ method: "POST", url: `${origin}/memos.api.MemoService/ListMemos`, status: 400, resourceType: "fetch", rpcRead: true });
    expect(detect(base({ capture: rpcRead400, pageUrl: `${origin}/memos`, steps: [nav, fill, click], context }))).toHaveLength(1);
    const gqlRead400 = empty();
    gqlRead400.network.push({ method: "POST", url: `${origin}/graphql`, status: 400, resourceType: "fetch", graphqlRead: true });
    expect(detect(base({ capture: gqlRead400, pageUrl: `${origin}/memos`, steps: [nav, fill, click], context }))).toHaveLength(1);

    // Expired Engine.IO control frames returning 400 are ignored on load and click, while 404/500 stay reported.
    const eio400 = empty();
    eio400.network.push({ method: "POST", url: `${origin}/socket.io/?EIO=4&transport=polling&sid=abc`, status: 400, resourceType: "fetch", rpcRead: true, engineIoControl: true });
    expect(detect(base({ capture: eio400, pageUrl: `${origin}/`, steps: [nav], context: { kind: "load" } }))).toEqual([]);
    expect(detect(base({ capture: eio400, pageUrl: `${origin}/memos`, steps: [nav, click], context }))).toEqual([]);
    for (const status of [404, 500]) {
      const eioFail = empty();
      eioFail.network.push({ method: "POST", url: `${origin}/socket.io/?EIO=4&transport=polling&sid=abc`, status, resourceType: "fetch", rpcRead: true, engineIoControl: true });
      expect(detect(base({ capture: eioFail, pageUrl: `${origin}/`, steps: [nav], context: { kind: "load" } }))).toHaveLength(1);
    }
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
