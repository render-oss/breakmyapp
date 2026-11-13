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

  it("matches a hypothesis that names the failed request", () => {
    expect(describes("The reports list never loads: GET /api/reports returns 500", reports)).toBe(1);
    expect(describes("Uncaught TypeError: cannot read properties of undefined when choosing Archived", typeError)).toBeGreaterThan(0.5);
  });

  it("does not match a hypothesis about something else on the same page", () => {
    expect(describes("The reports page title is misspelled", reports)).toBe(0);
    expect(describes("Saving the settings returns 500", reports)).toBe(0);
    expect(describes("Choosing Archived does nothing", typeError)).toBe(0);
  });
});
