import { describe, expect, it } from "vitest";
import { normalizeMessage } from "../../src/detectors/index.js";
import { clipboardPermissions, corsBlockedAddress, isBrowserName, isCorsReport, launchOptions, netErrorCode, stripRejectionPrefix } from "../../src/browser/engines.js";
import { findingSchema } from "../../src/findings/schema.js";
import { renderTest } from "../../src/report/tests.js";
import type { Finding } from "../../src/core/types.js";

// Each row is one bug as Chromium, Firefox, and WebKit word it. The texts are what Playwright 1.65 reports.
const SAME_ERROR: Array<[string, string, string]> = [
  [
    "TypeError: Cannot read properties of undefined (reading 'length')",
    'TypeError: can\'t access property "length", rows is undefined',
    "TypeError: undefined is not an object (evaluating 'rows.length')",
  ],
  [
    "TypeError: Cannot read properties of null (reading 'z')",
    'TypeError: can\'t access property "z" of null',
    "TypeError: null is not an object (evaluating 'null.z')",
  ],
  [
    "TypeError: Cannot set properties of undefined (setting 'k')",
    'TypeError: can\'t access property "k", u is undefined',
    "TypeError: undefined is not an object (evaluating 'u.k = 1')",
  ],
  [
    "TypeError: reports.map is not a function",
    "TypeError: reports.map is not a function",
    "TypeError: reports.map is not a function. (In 'reports.map((report) => '<li>' + report.name + '</li>')', 'reports.map' is undefined)",
  ],
  ["ReferenceError: undefinedFn is not defined", "ReferenceError: undefinedFn is not defined", "ReferenceError: Can't find variable: undefinedFn"],
  ["TypeError: Assignment to constant variable.", "TypeError: invalid assignment to const 'a'", "TypeError: Attempted to assign to readonly property."],
  [
    `SyntaxError: Unexpected token '<', "<!doctype "... is not valid JSON`,
    "SyntaxError: JSON.parse: unexpected character at line 1 column 1 of the JSON data",
    "SyntaxError: JSON Parse error: Unrecognized token '<'",
  ],
];

describe("engine-neutral error messages", () => {
  it.each(SAME_ERROR)("gives %s one key in every engine", (chromium, firefox, webkit) => {
    expect(normalizeMessage(firefox)).toBe(normalizeMessage(chromium));
    expect(normalizeMessage(webkit)).toBe(normalizeMessage(chromium));
  });

  it("keeps different errors apart", () => {
    expect(normalizeMessage("TypeError: Cannot read properties of undefined (reading 'x')")).not.toBe(
      normalizeMessage("TypeError: Cannot read properties of null (reading 'x')"),
    );
    expect(normalizeMessage("TypeError: a.map is not a function")).not.toBe(normalizeMessage("ReferenceError: a is not defined"));
  });

  it("removes the WebKit prefix on a rejected promise", () => {
    expect(stripRejectionPrefix("Unhandled Promise Rejection: TypeError: x is not a function")).toBe("TypeError: x is not a function");
    expect(stripRejectionPrefix("TypeError: x is not a function")).toBe("TypeError: x is not a function");
  });
});

describe("netErrorCode", () => {
  it.each([
    ["page.goto: net::ERR_TOO_MANY_REDIRECTS at http://a.test/x", "net::ERR_TOO_MANY_REDIRECTS"],
    ["page.goto: NS_ERROR_REDIRECT_LOOP", "net::ERR_TOO_MANY_REDIRECTS"],
    ["page.goto: too many HTTP redirects", "net::ERR_TOO_MANY_REDIRECTS"],
    // WebKit on Linux (libsoup), as seen on the GitHub Actions runner.
    ["page.goto: Load cannot follow more than 20 redirections", "net::ERR_TOO_MANY_REDIRECTS"],
    ["Socket I/O timed out", "net::ERR_TIMED_OUT"],
    ["NS_ERROR_CONNECTION_REFUSED", "net::ERR_CONNECTION_REFUSED"],
    ["Could not connect to the server.", "net::ERR_CONNECTION_REFUSED"],
    ["Could not connect: Connection refused", "net::ERR_CONNECTION_REFUSED"],
    // A response CORS keeps from the page: WebKit's sentence, Chromium's code. Firefox reports no failure (see the session).
    ["Origin http://127.0.0.1:4731 is not allowed by Access-Control-Allow-Origin. Status code: 404", "net::ERR_FAILED"],
    ["Cannot use wildcard in Access-Control-Allow-Origin when credentials flag is true.", "net::ERR_FAILED"],
    ['Credentials flag is true, but Access-Control-Allow-Credentials is not "true".', "net::ERR_FAILED"],
    ["NS_BINDING_ABORTED", "net::ERR_ABORTED"],
    ["cancelled", "net::ERR_ABORTED"],
    ["Load request cancelled", "net::ERR_ABORTED"],
  ])("maps %s to %s", (text, code) => {
    expect(netErrorCode(text)).toBe(code);
  });

  it("leaves other errors alone", () => {
    expect(netErrorCode("page.goto: Timeout 15000ms exceeded.")).toBeUndefined();
    expect(netErrorCode("failed")).toBeUndefined();
  });
});

describe("isCorsReport", () => {
  // Each engine's own sentences, as Playwright 1.65 reports them (engine-probe-cors-texts.txt in the PR's evidence).
  it.each([
    "Access to fetch at 'http://127.0.0.1:4762/none' from origin 'http://127.0.0.1:4761' has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present on the requested resource.",
    '[JavaScript Error: "Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at http://127.0.0.1:4762/none. (Reason: CORS header \u2018Access-Control-Allow-Origin\u2019 missing). Status code: 500."]',
    "Origin http://127.0.0.1:4761 is not allowed by Access-Control-Allow-Origin. Status code: 500",
    "Cannot use wildcard in Access-Control-Allow-Origin when credentials flag is true.",
    'Credentials flag is true, but Access-Control-Allow-Credentials is not "true".',
    "Fetch API cannot load http: /127.0.0.1:4762/none due to access control checks.",
  ])("knows the browser's report %s", (text) => {
    expect(isCorsReport(text)).toBe(true);
  });

  it("keeps an application's own error that names a CORS header", () => {
    expect(isCorsReport("Error: Access-Control-Allow-Origin is not set for the price feed")).toBe(false);
    expect(isCorsReport("Access-Control-Allow-Origin is missing on the session API")).toBe(false);
    expect(isCorsReport("Request blocked by CORS policy on our proxy")).toBe(false);
  });
});

describe("corsBlockedAddress", () => {
  // Firefox's console lines, as Playwright 1.65 reports them. The address is quoted for some reasons and not for others.
  it("reads the address a Firefox CORS report names", () => {
    expect(
      corsBlockedAddress(
        '[JavaScript Error: "Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at http://127.0.0.1:4762/none. (Reason: CORS header ‘Access-Control-Allow-Origin’ missing). Status code: 500."]',
      ),
    ).toBe("http://127.0.0.1:4762/none");
    expect(
      corsBlockedAddress(
        "[JavaScript Error: \"Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at ‘http://127.0.0.1:4762/star-cred’. (Reason: Credential is not supported if the CORS header ‘Access-Control-Allow-Origin’ is ‘*’).\"]",
      ),
    ).toBe("http://127.0.0.1:4762/star-cred");
    expect(corsBlockedAddress("Access to fetch at 'http://a.test/x' from origin 'http://b.test' has been blocked by CORS policy")).toBeUndefined();
  });
});

describe("clipboardPermissions", () => {
  it("asks each engine only for the permissions it accepts", () => {
    expect(clipboardPermissions("chromium")).toEqual(["clipboard-read", "clipboard-write"]);
    expect(clipboardPermissions("webkit")).toEqual(["clipboard-read"]);
    expect(clipboardPermissions("firefox")).toEqual([]);
  });
});

describe("a finding's engine", () => {
  const finding = (overrides: Partial<Finding>): Finding =>
    findingSchema.parse({
      id: "BMA-0001",
      title: "Clicking \"Search\" on / throws TypeError",
      category: "javascript-error",
      severity: "high",
      confidence: "high",
      status: "confirmed",
      url: "http://app.test/",
      route: "/",
      browser: "chromium",
      viewport: "desktop",
      description: "d",
      expected: "e",
      actual: "a",
      steps: [{ kind: "navigate", url: "http://app.test/", description: "/" }],
      evidence: { console: [], network: [], summary: "s" },
      timestamp: new Date().toISOString(),
      reproduction: { attempted: true, succeeded: true, note: "ok" },
      signature: "js:/:click:x",
      ...overrides,
    });

  it("is one of the three engines in the findings schema", () => {
    expect(finding({ browser: "webkit" }).browser).toBe("webkit");
    expect(() => finding({ browser: "edge" as Finding["browser"] })).toThrow();
    expect(isBrowserName("firefox")).toBe(true);
    expect(isBrowserName("edge")).toBe(false);
  });

  it("runs the exported test in that engine and viewport", () => {
    expect(renderTest(finding({ browser: "firefox" }))).toContain('test.use({ browserName: "firefox" });');
    expect(renderTest(finding({ browser: "webkit", viewport: "mobile" }))).toContain(
      'test.use({ browserName: "webkit", viewport: { width: 390, height: 844 }, hasTouch: true });',
    );
    const checked = renderTest(finding({ browser: "webkit", assertion: { kind: "no_page_error", value: "TypeError: x" } }));
    expect(checked).toContain('test.use({ browserName: "webkit" });');
  });

  it("runs Firefox without the list of what earlier forms sent, in the run and in the exported test", () => {
    expect(launchOptions("firefox")).toEqual({ firefoxUserPrefs: { "browser.formfill.enable": false } });
    expect(launchOptions("chromium")).toEqual({});
    expect(launchOptions("webkit")).toEqual({});
    // The exported test adds the setting to the launch options of the Playwright config, whatever they are.
    const setting =
      'test.use({ launchOptions: async ({ launchOptions }, use) => use({ ...launchOptions, firefoxUserPrefs: { ...launchOptions.firefoxUserPrefs, "browser.formfill.enable": false } }) });';
    for (const assertion of [undefined, { kind: "no_page_error", value: "TypeError: x" } as const]) {
      const lines = renderTest(finding({ browser: "firefox", assertion })).split("\n");
      expect(lines[lines.indexOf('test.use({ browserName: "firefox" });') + 3]).toBe(setting);
      expect(renderTest(finding({ browser: "chromium", assertion }))).not.toContain("launchOptions");
      expect(renderTest(finding({ browser: "webkit", assertion }))).not.toContain("launchOptions");
    }
  });
});
