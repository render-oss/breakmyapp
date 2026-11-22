import { describe, expect, it } from "vitest";
import { describes } from "../../src/agent/session.js";
import type { Candidate } from "../../src/core/types.js";

function failure(summary: string, url?: string, status?: number): Candidate {
  return {
    title: "t",
    category: "http-failure",
    severity: "high",
    url: "http://app.test/reports",
    description: "d",
    expected: "e",
    actual: summary,
    steps: [],
    evidence: {
      console: [],
      network: url ? [{ url, method: "GET", status, resourceType: "fetch" } as Candidate["evidence"]["network"][number]] : [],
      summary,
    },
    signature: "net:x",
  };
}

describe("describes", () => {
  const reports = failure("GET /api/reports → 500", "http://app.test/api/reports", 500);
  const typeError = failure("TypeError: Cannot read properties of undefined (reading 'length')");
  const words = (text: string) => ({ text });

  it("matches a hypothesis that states the failed request or the error as its check, whatever its words", () => {
    const request = { kind: "http_status" as const, method: "GET", url: "http://app.test/api/reports", value: "500" };
    expect(describes({ text: "The list never loads", assertion: request }, reports)).toBe(1);
    typeError.evidence.console = [{ type: "pageerror", text: "TypeError: Cannot read properties of undefined (reading 'length')" }];
    expect(describes({ text: "Nothing happens", assertion: { kind: "console_error", value: "reading 'length'" } }, typeError)).toBe(1);
  });

  it("matches only when every request or error the hypothesis checks is the failure's own", () => {
    // A request check that names the held failure does not carry an error check beside it that the
    // failure never logged.
    const request = { kind: "http_status" as const, method: "GET", url: "http://app.test/api/reports", value: "500" };
    const both = { kind: "all" as const, value: "", all: [request, { kind: "console_error" as const, value: "chart failed" }] };
    expect(describes({ text: "Nothing explains the empty list", assertion: both }, reports)).toBe(0);
    const logged = failure("GET /api/reports → 500", "http://app.test/api/reports", 500);
    logged.evidence.console = [{ type: "pageerror", text: "TypeError: chart failed" }];
    expect(describes({ text: "x", assertion: both }, logged)).toBe(1);
  });

  it("does not match a check that expects the request to succeed against the request failing", () => {
    // "A visitor can read the admin list": the bug is a 200 that should have been refused. A 500 on
    // the same request is another bug, and does not show this one.
    const admin = failure("GET /api/admin → 500", "http://app.test/api/admin", 500);
    const succeeds = { kind: "http_status" as const, method: "GET", url: "http://app.test/api/admin", value: "200" };
    expect(describes({ text: "A visitor can read the admin list at GET /api/admin", assertion: succeeds }, admin)).toBe(0);
    expect(describes({ text: "x", assertion: { ...succeeds, value: "500" } }, admin)).toBe(1);
  });

  it("lets the words decide for a hypothesis that also checks the page", () => {
    // Its request check names the held failure, but its text check may not hold in the replay, so the
    // failure's request alone does not make it that finding.
    const request = { kind: "http_status" as const, method: "GET", url: "http://app.test/api/reports", value: "500" };
    const both = { kind: "all" as const, value: "", all: [request, { kind: "visible_text" as const, value: "No error message" }] };
    expect(describes({ text: "Nothing explains the empty list", assertion: both }, reports)).toBe(0);
    expect(describes({ text: "The reports list never loads: GET /api/reports returns 500", assertion: both }, reports)).toBe(1);
    expect(describes({ text: "Nothing explains the empty list", assertion: request }, reports)).toBe(1);
  });

  it("does not match a hypothesis whose check names another request, though its words name this one", () => {
    const settings = { kind: "http_status" as const, method: "POST", url: "http://app.test/api/settings", value: "500" };
    expect(describes({ text: "The reports list never loads: GET /api/reports returns 500", assertion: settings }, reports)).toBe(0);
    // The same path with another method is another request.
    expect(describes({ text: "x", assertion: { ...settings, url: "http://app.test/api/reports" } }, reports)).toBe(0);
  });

  it("does not tie a hypothesis to a failure by a line that is only context there, without shared words", () => {
    // A failed request carries the console errors of its step, and an exception carries the failed
    // requests of its step. Neither is the failure itself.
    const avatar = failure("GET /api/avatar → 404", "http://app.test/api/avatar", 404);
    avatar.assertion = { kind: "http_status", method: "GET", url: "http://app.test/api/avatar", value: "404" };
    avatar.evidence.console = [{ type: "error", text: "chart failed to render" }];
    expect(describes({ text: "x", assertion: { kind: "console_error", value: "chart failed" } }, avatar)).toBe(0);
    expect(describes({ text: "x", assertion: { kind: "http_status", method: "GET", url: "http://app.test/api/avatar", value: "404" } }, avatar)).toBe(1);

    const thrown = failure("TypeError: x is undefined", "http://app.test/api/reports", 500);
    thrown.assertion = { kind: "no_page_error", value: "TypeError: x is undefined" };
    thrown.evidence.console = [{ type: "pageerror", text: "TypeError: x is undefined" }];
    expect(describes({ text: "x", assertion: { kind: "http_status", method: "GET", url: "http://app.test/api/reports", value: "500" } }, thrown)).toBe(0);
    expect(describes({ text: "x", assertion: { kind: "console_error", value: "x is undefined" } }, thrown)).toBe(1);
  });

  it("matches the exception a failed request's finding says it throws, though its check is the request alone", () => {
    const thenThrows = failure("GET /api/reports → 500", "http://app.test/api/reports", 500);
    thenThrows.assertion = { kind: "http_status", method: "GET", url: "http://app.test/api/reports", value: "500" };
    thenThrows.evidence.console = [
      { type: "pageerror", text: "TypeError: Cannot read properties of undefined (reading 'length')" },
      { type: "error", text: "chart failed to render" },
    ];
    expect(describes({ text: "x", assertion: { kind: "console_error", value: "reading 'length'" } }, thenThrows)).toBe(1);
    expect(describes({ text: "x", assertion: { kind: "console_error", value: "chart failed" } }, thenThrows)).toBe(0);
  });

  it("lets the words decide for a line that is only context in the failure's evidence", () => {
    const logged = failure("GET /api/reports → 500", "http://app.test/api/reports", 500);
    logged.assertion = { kind: "http_status", method: "GET", url: "http://app.test/api/reports", value: "500" };
    logged.evidence.console = [{ type: "error", text: "Failed to load reports" }];
    const check = { kind: "console_error" as const, value: "Failed to load reports" };
    expect(describes({ text: "The reports never load: GET /api/reports returns 500", assertion: check }, logged)).toBeGreaterThan(0);
    expect(describes({ text: "A message about loading appears", assertion: check }, logged)).toBe(0);
    // The failure whose own line it is wins: 1 against a context match's share of words.
    expect(describes({ text: "The reports never load: GET /api/reports returns 500", assertion: check }, logged)).toBeLessThan(1);
  });

  it("goes by shared words only when the hypothesis names no request or error", () => {
    expect(describes(words("The reports list never loads: GET /api/reports returns 500"), reports)).toBe(1);
    expect(describes(words("Uncaught TypeError: cannot read properties of undefined when choosing Archived"), typeError)).toBeGreaterThan(0.5);
    expect(describes({ text: "The reports list never loads: GET /api/reports returns 500", assertion: { kind: "visible_text", value: "Loading" } }, reports)).toBe(1);
  });

  it("does not match a hypothesis about something else on the same page", () => {
    expect(describes(words("The reports page title is misspelled"), reports)).toBe(0);
    expect(describes(words("Saving the settings returns 500"), reports)).toBe(0);
    expect(describes(words("Choosing Archived does nothing"), typeError)).toBe(0);
  });
});
