import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { bugShows } from "../../src/findings/assertion.js";
import { namedBy } from "../../src/findings/proof.js";
import type { Assertion, Capture, ConsoleEvent, NetworkEvent } from "../../src/core/types.js";

// The replay's check and namedBy() must pick out the same lines: the line a finding is confirmed by
// is the line the report shows and the line an agent proposal is matched to a known failure by.
const errors: ConsoleEvent[] = [
  { type: "pageerror", text: "TypeError: Cannot read properties of undefined (reading 'length')\n    at render (app.js:3)" },
  { type: "console", text: "Failed   to load\nreports" },
  { type: "console", text: "Something else" },
];
const requests: NetworkEvent[] = [
  { method: "GET", url: "http://app.test/api/reports?page=2", status: 500, resourceType: "fetch" },
  { method: "post", url: "http://app.test/api/reports", status: 500, resourceType: "fetch" },
  { method: "GET", url: "http://app.test/api/other", status: 500, resourceType: "fetch" },
];
const checks: Assertion[] = [
  { kind: "console_error", value: "reading 'length'" },
  { kind: "console_error", value: "Failed to load reports" },
  { kind: "console_error", value: "" },
  { kind: "no_page_error", value: "TypeError: Cannot read properties of undefined (reading 'length')" },
  { kind: "http_status", method: "GET", url: "http://app.test/api/reports", value: "500" },
  { kind: "http_status", method: "POST", url: "http://app.test/api/reports", value: "500" },
  { kind: "http_status", url: "http://app.test/api/other", value: "500" },
];
// The page the steps ended on: the checks above read only its address.
const page = { url: () => "http://app.test/reports" } as unknown as Page;
const capture = (events: { console?: ConsoleEvent[]; network?: NetworkEvent[] }): Capture => ({
  pageErrors: (events.console ?? []).filter((event) => event.type === "pageerror"),
  consoleErrors: (events.console ?? []).filter((event) => event.type !== "pageerror"),
  network: events.network ?? [],
  navigations: [],
});

describe("namedBy and the replay's check", () => {
  for (const check of checks) {
    it(`agree on each line for ${check.kind} "${check.value}"`, async () => {
      const named = namedBy(check);
      for (const event of errors) {
        expect(named.console(event), event.text).toBe(await bugShows(check, { capture: capture({ console: [event] }), page, steps: [] }));
      }
      for (const event of requests) {
        expect(named.network(event), event.url).toBe(await bugShows(check, { capture: capture({ network: [event] }), page, steps: [] }));
      }
    });
  }
});
