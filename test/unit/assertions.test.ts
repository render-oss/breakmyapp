import { describe, expect, it } from "vitest";
import {
  allOf,
  assertionBeforeLastCode,
  assertionCheckCode,
  assertionSetupCode,
  checksOf,
  describeAssertion,
  lastActionIndex,
  movedRequest,
  namesRequest,
  requestShows,
  retargetAssertion,
} from "../../src/findings/assertion.js";
import { assertionSchema } from "../../src/findings/schema.js";
import { elementCheckError, needsEarlierSteps } from "../../src/agent/session.js";
import { renderTest } from "../../src/report/tests.js";
import { HELD_AFTER_DISMISS, type Assertion, type BrowserAction, type Finding } from "../../src/core/types.js";

const step = (kind: BrowserAction["kind"], extra: Partial<BrowserAction> = {}): BrowserAction => ({ kind, description: kind, ...extra });

describe("assertion kinds", () => {
  it("combines checks, flattens nested ones, and keeps a single check as it is", () => {
    const text: Assertion = { kind: "visible_text", value: "Saved" };
    const count: Assertion = { kind: "element_count", value: "2", element: { text: "Buy milk" } };
    expect(allOf([])).toBeUndefined();
    expect(allOf([text])).toBe(text);
    const both = allOf([text, allOf([count, { kind: "console_error", value: "boom" }])!])!;
    expect(both.kind).toBe("all");
    expect(checksOf(both).map((check) => check.kind)).toEqual(["visible_text", "element_count", "console_error"]);
  });

  it("isolates the last step, with the dialog it opens, and skips steps with one action", () => {
    expect(lastActionIndex([step("navigate")])).toBe(-1);
    expect(lastActionIndex([step("navigate"), step("dialog")])).toBe(-1);
    expect(lastActionIndex([step("navigate"), step("fill"), step("press")])).toBe(2);
    expect(lastActionIndex([step("navigate"), step("click"), step("dialog", { value: "dismiss" })])).toBe(1);
  });

  it("describes each kind in one sentence", () => {
    expect(describeAssertion({ kind: "element_state", value: "enabled", element: { role: "button", name: "Save" } })).toBe('The button "Save" is enabled.');
    expect(describeAssertion({ kind: "element_state", value: "hidden", element: { text: "Launch plan" } })).toBe('No visible element shows "Launch plan".');
    expect(describeAssertion({ kind: "element_count", value: "2", element: { text: "Buy milk" } })).toBe('The last step adds 2 visible elements that match "Buy milk".');
    expect(describeAssertion({ kind: "field_value", value: "2026-03-02", element: { label: "Due date" } })).toBe('The field "Due date" holds "2026-03-02".');
    expect(describeAssertion({ kind: "console_error", value: "Cannot read properties" })).toBe('The page throws or logs an error that contains "Cannot read properties".');
    expect(describeAssertion({ kind: "http_status", method: "POST", url: "http://a.test/api/archive", value: "200" })).toBe(
      "POST /api/archive succeeds with 200, but it should be rejected or not sent.",
    );
    expect(describeAssertion({ kind: "all", value: "", all: [{ kind: "visible_text", value: "Oops" }, { kind: "console_error", value: "boom" }] })).toBe(
      'The page shows "Oops". The page throws or logs an error that contains "boom".',
    );
  });

  it("parses every kind, nested checks included, in the findings schema", () => {
    const nested = {
      kind: "all",
      value: "",
      all: [
        { kind: "element_state", value: "checked", element: { label: "Email me" } },
        { kind: "field_value", value: "x", element: { css: "#due" } },
      ],
    };
    expect(assertionSchema.parse(nested)).toEqual(nested);
    expect(() => assertionSchema.parse({ kind: "element_size", value: "1" })).toThrow();
  });

  it("moves request addresses of combined checks to another origin", () => {
    const moved = retargetAssertion(
      { kind: "all", value: "", all: [{ kind: "http_status", method: "POST", url: "http://a.test/api/x", value: "500" }] },
      "http://a.test",
      "http://localhost:3000",
    );
    expect(moved.all?.[0]?.url).toBe("http://localhost:3000/api/x");
  });
});

describe("assertion test code", () => {
  it("sets up one shared listener per kind, and one per request", () => {
    const setup = assertionSetupCode({
      kind: "all",
      value: "",
      all: [
        { kind: "console_error", value: "a" },
        { kind: "no_page_error", value: "b" },
        { kind: "http_status", method: "GET", url: "http://a.test/x", value: "500" },
        { kind: "http_status", method: "POST", url: "http://a.test/y", value: "200" },
      ],
    }).join("\n");
    expect(setup.match(/const errors: string\[\] = \[\];/g)).toHaveLength(1);
    expect(setup).toContain("const outcomes2: string[] = [];");
    expect(setup).toContain("const outcomes3: string[] = [];");
  });

  it("names a request by method, host, and path, in the run and in the exported test alike", () => {
    const addresses = ["http://api.test:8080/stats", "http://app.test/stats", "http://api.test:8080/other", "http://api.test:8080/stats?week=2"];
    for (const url of ["http://api.test:8080/stats", "/stats"]) {
      const check: Assertion = { kind: "http_status", method: "GET", url, value: "500" };
      const expression = assertionSetupCode(check).join("\n").match(/=>\n\s*(.*);\n/)?.[1];
      const exported = new Function("request", `return ${expression};`) as (request: { method(): string; url(): string }) => boolean;
      for (const address of addresses) {
        const live = namesRequest(check, { method: "GET", url: address });
        expect(exported({ method: () => "GET", url: () => address }), `${url} and ${address}`).toBe(live);
      }
      expect(namesRequest(check, { method: "POST", url: "http://api.test:8080/stats" })).toBe(false);
    }
    expect(namesRequest({ kind: "http_status", method: "GET", url: "http://api.test:8080/stats", value: "500" }, { method: "GET", url: "http://app.test/stats" })).toBe(false);
    expect(namesRequest({ kind: "http_status", method: "GET", url: "/stats", value: "500" }, { method: "GET", url: "http://app.test/stats" })).toBe(true);
  });

  it("tells when a build sent the request a check names to another origin, so verify runs the check there", () => {
    const check: Assertion = { kind: "http_status", method: "GET", url: "http://127.0.0.1:5610/prices", value: "500" };
    const at = "http://127.0.0.1:4620";
    const fetched = (url: string) => ({ method: "GET", url, resourceType: "fetch" });
    expect(movedRequest(check, [fetched("http://127.0.0.1:5620/prices")], at)).toEqual({ from: "http://127.0.0.1:5610", to: "http://127.0.0.1:5620" });
    // The same path on a vendor's host, or a request that is not a fetch or XHR, is another service's.
    expect(movedRequest(check, [fetched("https://api.segment.io/prices")], at)).toBeUndefined();
    expect(movedRequest(check, [{ ...fetched("http://127.0.0.1:5620/prices"), resourceType: "image" }], at)).toBeUndefined();
    // Sent to the named origin as well, or not sent at all: the check decides as it is.
    expect(movedRequest(check, [fetched("http://127.0.0.1:5620/prices"), fetched("http://127.0.0.1:5610/prices")], at)).toBeUndefined();
    expect(movedRequest(check, [fetched("http://127.0.0.1:5620/other")], at)).toBeUndefined();
    expect(movedRequest({ ...check, url: "/prices" }, [fetched("http://127.0.0.1:5620/prices")], at)).toBeUndefined();
  });

  it("counts a request on another origin as the bug only for a 5xx or no connection, as the run does", () => {
    const check: Assertion = { kind: "http_status", method: "GET", url: "http://api.test/prices", value: "500" };
    const at = "http://app.test";
    const call = (outcome: { status?: number; failure?: string }) => ({ method: "GET", url: "http://api.test/prices", resourceType: "fetch", ...outcome });
    expect(requestShows(check, call({ status: 502 }), at)).toBe(true);
    expect(requestShows(check, call({ failure: "net::ERR_CONNECTION_REFUSED" }), at)).toBe(true);
    // An answer CORS kept from the page, or that service's own 4xx, does not show the bug.
    expect(requestShows(check, call({ failure: "net::ERR_FAILED" }), at)).toBe(false);
    expect(requestShows(check, call({ status: 429 }), at)).toBe(false);
    // On the page's own origin, any failure still shows a failing check.
    expect(requestShows({ ...check, url: "http://app.test/prices" }, { ...call({ status: 429 }), url: "http://app.test/prices" }, at)).toBe(true);
    // A write held back after a dismissed confirm on another origin shows its own HELD_AFTER_DISMISS check, and not a CORS block.
    const dismissed: Assertion = { kind: "http_status", method: "POST", url: "http://api.test/archive", value: HELD_AFTER_DISMISS };
    expect(requestShows(dismissed, { method: "POST", url: "http://api.test/archive", resourceType: "fetch", failure: HELD_AFTER_DISMISS }, at)).toBe(true);
    expect(requestShows(dismissed, { method: "POST", url: "http://api.test/archive", resourceType: "fetch", failure: "net::ERR_FAILED" }, at)).toBe(false);
    expect(requestShows(dismissed, { method: "POST", url: "http://api.test/archive", resourceType: "fetch", status: 500 }, at)).toBe(false);
  });

  it("names a request on another origin with its host, as the finding's title does", () => {
    const check: Assertion = { kind: "http_status", method: "GET", url: "http://api.test:8080/items", value: "500" };
    expect(describeAssertion(check, "http://app.test")).toBe("GET api.test:8080/items fails with 500.");
    expect(describeAssertion({ ...check, url: "http://app.test/items" }, "http://app.test")).toBe("GET /items fails with 500.");
    expect(assertionCheckCode(check, "http://app.test").join("\n")).toContain("// Bug: GET api.test:8080/items fails with 500.");
  });

  it("counts right before the last step and fails only while every check holds", () => {
    const assertion: Assertion = { kind: "all", value: "", all: [{ kind: "visible_text", value: "Added" }, { kind: "element_count", value: "2", element: { text: "Buy milk" } }] };
    expect(assertionBeforeLastCode(assertion)).toEqual(['  const before1 = await page.getByText("Buy milk", { exact: true }).filter({ visible: true }).count();']);
    const check = assertionCheckCode(assertion).join("\n");
    expect(check).toContain(".includes(\"Added\")) &&");
    expect(check).toContain("- before1 === 2)");
    expect(check).toContain('expect(shows, "this should no longer happen").toBe(false);');
  });

  it("writes each element state as the matching Playwright call", () => {
    const code = (value: string) => assertionCheckCode({ kind: "element_state", value, element: { role: "button", name: "Save" } }).join("\n");
    expect(code("enabled")).toContain('page.getByRole("button", { name: "Save", exact: true }).filter({ visible: true }).first().isEnabled()');
    expect(code("hidden")).toContain('(await page.getByRole("button", { name: "Save", exact: true }).filter({ visible: true }).count()) === 0');
    expect(code("unchecked")).toContain("!(await page.getByRole");
    expect(assertionCheckCode({ kind: "field_value", value: "2026-03-02", element: { label: "Due date" } }).join("\n")).toContain(
      'page.getByLabel("Due date", { exact: true }).filter({ visible: true }).first().inputValue({ timeout: 2000 }).catch(() => null)) === "2026-03-02"',
    );
  });

  it("puts the count before the last step and its dialog handler in the exported test", () => {
    const finding = {
      id: "BMA-0002",
      title: "Archive counts twice",
      browser: "chromium",
      viewport: "desktop",
      reproduction: { attempted: true, succeeded: true, note: "" },
      steps: [
        step("navigate", { url: "http://a.test/" }),
        step("click", { locator: { role: "button", name: "Archive" } }),
        step("dialog", { value: "dismiss" }),
      ],
      assertion: { kind: "element_count", value: "1", element: { text: "Archived" } },
    } as unknown as Finding;
    const lines = renderTest(finding).split("\n");
    const before = lines.findIndex((line) => line.includes("const before = "));
    expect(lines[before + 1]).toContain('page.once("dialog"');
    expect(lines[before + 2]).toContain('getByRole("button", { name: "Archive", exact: true })');
  });

  it("shares quoted-string normalization with normalizeMessage in exported no_page_error tests", () => {
    const code = assertionCheckCode({ kind: "no_page_error", value: "TypeError: can't read user's profile" }).join("\n");
    const fnBody = code
      .split("\n")
      .slice(code.split("\n").findIndex((line) => line.includes("const normalize =")))
      .filter((line) => !line.includes("expect("))
      .join("\n")
      .replace("(text: string)", "(text)");
    const normalize = new Function(`${fnBody}\n  return normalize;`)() as (text: string) => string;
    expect(normalize("TypeError: can't read user's profile")).not.toBe(normalize("TypeError: can't delete team's profile"));
    expect(normalize("TypeError: 'alpha' is not a function")).toBe(normalize("TypeError: 'beta' is not a function"));
  });

  it("shares scroll-aware coveredControls source between live checks and exported layout tests", () => {
    const code = assertionCheckCode({ kind: "layout", value: "covered:Save" }).join("\n");
    expect(code).toContain("function coveredControls");
    expect(code).toContain("scrollIntoView");
    expect(code).toContain('expect(covered, "the control should not be covered").toEqual([])');
  });
});

describe("element check guards", () => {
  const steps = [step("navigate"), step("fill", { locator: { label: "Due date" }, value: "2026-02-30" }), step("click")];

  it("refuses typed text as a visible element and a field holding what was typed", () => {
    expect(elementCheckError(steps, { kind: "element_state", value: "visible", element: { text: "2026-02-30" } })).toMatch(/text the steps type/);
    expect(elementCheckError(steps, { kind: "field_value", value: "2026-02-30", element: { label: "Due date" } })).toMatch(/what the steps type into that field/);
  });

  it("accepts typed text that is gone or shows twice, and a field that changed what was typed", () => {
    expect(elementCheckError(steps, { kind: "element_state", value: "hidden", element: { text: "2026-02-30" } })).toBeUndefined();
    expect(elementCheckError(steps, { kind: "element_count", value: "2", element: { text: "2026-02-30" } })).toBeUndefined();
    expect(elementCheckError(steps, { kind: "field_value", value: "2026-03-02", element: { label: "Due date" } })).toBeUndefined();
  });

  it("promotes steps to the full sequence when short steps or non-visible checks depend on earlier tagged or email fills", () => {
    const email = "new-pro-bma-6445b8@example.test";
    const project = "Journey alpha bma-6445b8";
    const allSteps: BrowserAction[] = [
      step("navigate", { url: "http://app.test/dashboard" }),
      step("fill", { locator: { label: "Project name" }, value: project }),
      step("submit"),
      step("navigate", { url: "http://app.test/signup" }),
      step("fill", { locator: { label: "Email" }, value: email }),
      step("submit"),
      step("navigate", { url: "http://app.test/signup" }),
      step("fill", { locator: { label: "Email" }, value: email }),
      step("submit"),
    ];
    const shortDup = allSteps.slice(6);
    expect(needsEarlierSteps(allSteps, shortDup, {}, "bma-6445b8")).toBe(true);

    const shortDashboard = [step("navigate", { url: "http://app.test/dashboard" }), step("select", { value: "Archived" })];
    const withProject = [...allSteps.slice(0, 3), ...shortDashboard];
    expect(needsEarlierSteps(withProject, shortDashboard, { element: { text: project }, element_state: "hidden" }, "bma-6445b8")).toBe(true);
    expect(needsEarlierSteps(withProject, shortDashboard, { element: { text: project }, element_state: "visible" }, "bma-6445b8")).toBe(false);
    expect(needsEarlierSteps(withProject, shortDashboard, { element: { text: "Old campaign" }, element_state: "hidden" }, "bma-6445b8")).toBe(false);
  });
});
