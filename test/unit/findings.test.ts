import { describe, expect, it } from "vitest";
import { computeScore, countFindings, COVERAGE_FLOOR } from "../../src/findings/score.js";
import { Deduper, nextId } from "../../src/findings/dedup.js";
import { redactFinding, redactString } from "../../src/findings/redact.js";
import { findingSchema } from "../../src/findings/schema.js";
import { renderTest } from "../../src/report/tests.js";
import type { Candidate, Finding } from "../../src/core/types.js";

function finding(overrides: Partial<Finding> = {}): Finding {
  return findingSchema.parse({
    id: "BMA-0001",
    title: "Loading /x throws TypeError: boom",
    category: "javascript-error",
    severity: "high",
    confidence: "high",
    status: "confirmed",
    url: "http://app.test/x",
    route: "/x",
    browser: "chromium",
    viewport: "desktop",
    description: "d",
    expected: "e",
    actual: "a",
    steps: [{ kind: "navigate", url: "http://app.test/x", description: "/x" }],
    evidence: { console: [], network: [], summary: "TypeError: boom" },
    timestamp: new Date().toISOString(),
    reproduction: { attempted: true, succeeded: true, note: "ok" },
    signature: "js:/x:load:boom",
    ...overrides,
  });
}

describe("computeScore", () => {
  it("hides the score below the coverage floor", () => {
    const score = computeScore([], COVERAGE_FLOOR.pages - 1, 100);
    expect(score.value).toBeNull();
    expect(score.reason).toContain("Not enough coverage");
  });

  it("deducts per confirmed severity and clamps at zero", () => {
    const findings = [
      finding({ severity: "critical" }),
      finding({ id: "BMA-0002", severity: "high" }),
      finding({ id: "BMA-0003", severity: "medium" }),
      finding({ id: "BMA-0004", severity: "low" }),
      finding({ id: "BMA-0005", severity: "high", status: "suspected", confidence: "low" }),
    ];
    expect(computeScore(findings, 10, 50).value).toBe(100 - 25 - 12 - 5 - 1);
    const many = Array.from({ length: 6 }, (_, i) => finding({ id: `BMA-000${i}`, severity: "critical" }));
    expect(computeScore(many, 10, 50).value).toBe(0);
  });

  it("counts confirmed by severity and suspected separately", () => {
    const counts = countFindings([finding(), finding({ id: "BMA-0002", status: "suspected" })]);
    expect(counts).toMatchObject({ high: 1, confirmed: 1, suspected: 1 });
  });
});

describe("Deduper", () => {
  it("accepts each signature once", () => {
    const deduper = new Deduper();
    const candidate = { signature: "x" } as Candidate;
    expect(deduper.isNew(candidate)).toBe(true);
    expect(deduper.isNew(candidate)).toBe(false);
  });

  it("formats sequential ids", () => {
    expect(nextId(0)).toBe("BMA-0001");
    expect(nextId(41)).toBe("BMA-0042");
  });
});

describe("redaction", () => {
  it("redacts secrets in urls, headers, and tokens", () => {
    expect(redactString("https://user:pass@app.test/?token=abc123&x=1")).toBe("https://[redacted]@app.test/?token=[redacted]&x=1");
    expect(redactString("authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig_part_123456")).toBe("authorization: [redacted]");
    expect(redactString("cookie=session=abc; path=/")).toBe("cookie: [redacted]; path=/");
    expect(redactString("key sk-abcdefghijklmnop was leaked")).toBe("key [redacted] was leaked");
  });

  it("leaves ordinary text, validation checks, sibling URL params, and single-line page text intact", () => {
    expect(redactString('fill Password "O\'Brien1!"')).toBe('fill Password "O\'Brien1!"');
    expect(redactString("Password: must contain a digit")).toBe("Password: must contain a digit");
    expect(redactString("/callback?access_token=abc&tab=billing#x")).toBe("/callback?access_token=[redacted]&tab=billing#x");
    expect(redactString("Settings Cookie: enabled, theme dark")).toBe("Settings Cookie: [redacted], theme dark");
    const redactedAssertion = redactFinding(
      finding({
        assertion: { kind: "visible_text", value: "Password: must contain a digit" },
      }),
    );
    expect(redactedAssertion.assertion?.value).toBe("Password: must contain a digit");
    // Double redaction stays idempotent.
    const once = redactString("https://user:pass@app.test/?token=abc123&x=1");
    expect(redactString(once)).toBe(once);
  });

  it("redacts nested finding fields", () => {
    const redacted = redactFinding(
      finding({ evidence: { console: [{ type: "console", text: "Authorization: Bearer abc.def.ghi" }], network: [{ method: "GET", url: "http://app.test/?api_key=secret", resourceType: "fetch", status: 500 }], summary: "x" } }),
    );
    expect(redacted.evidence.console[0]?.text).toBe("Authorization: [redacted]");
    expect(redacted.evidence.network[0]?.url).toBe("http://app.test/?api_key=[redacted]");
  });
});

describe("renderTest", () => {
  it("emits a runnable Playwright test with the recorded steps", () => {
    const source = renderTest(
      finding({
        steps: [
          { kind: "navigate", url: "http://app.test/signup", description: "/signup" },
          { kind: "fill", locator: { label: "Password" }, value: "O'Brien1!", description: "fill Password" },
          { kind: "submit", locator: { role: "button", name: "Sign up" }, description: 'click "Sign up"' },
        ],
      }),
    );
    expect(source).toContain('import { test, expect } from "@playwright/test";');
    expect(source).toContain('await page.goto("http://app.test/signup");');
    expect(source).toContain('getByLabel("Password", { exact: true }).first().fill("O\'Brien1!")');
    expect(source).toContain('getByRole("button", { name: "Sign up", exact: true }).first().click()');
    expect(source).toContain('expect(pageErrors, "no unhandled exceptions").toEqual([]);');
  });
});
