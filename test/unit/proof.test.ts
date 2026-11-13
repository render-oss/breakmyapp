import { describe, expect, it } from "vitest";
import { cropAround } from "../../src/browser/mark.js";
import type { Finding } from "../../src/core/types.js";
import { buildProof, defaultRationale, IMPACT_OF, keyEvidence, SEVERITY_OF, whySuspected } from "../../src/findings/proof.js";
import { findingSchema } from "../../src/findings/schema.js";
import type { ReplayAttempt } from "../../src/findings/reproduce.js";
import { renderBrief } from "../../src/fix/brief.js";
import { renderHtml } from "../../src/report/html.js";
import { commentBody } from "../../action/body.mjs";

const fresh = (count: number) => `${count} steps in a fresh browser context`;

function finding(overrides: Partial<Finding> = {}): Finding {
  return findingSchema.parse({
    id: "BMA-0007",
    title: "Saving settings leaves Save enabled",
    category: "interaction",
    severity: "medium",
    confidence: "high",
    status: "confirmed",
    url: "http://localhost:3000/settings",
    route: "/settings",
    browser: "chromium",
    viewport: "desktop",
    description: "",
    expected: "The Save button is disabled until a field changes again",
    actual: "Save stays enabled",
    steps: [
      { kind: "navigate", url: "http://localhost:3000/settings", description: "/settings" },
      { kind: "click", locator: { role: "button", name: "Save" }, description: 'click "Save"' },
    ],
    evidence: { console: [], network: [], summary: "s" },
    timestamp: "2026-11-12T00:00:00.000Z",
    reproduction: { attempted: true, succeeded: true, note: "ok" },
    assertion: { kind: "element_state", value: "enabled", element: { role: "button", name: "Save" } },
    signature: "agent:/settings:save",
    ...overrides,
  });
}

describe("the proof of a confirmed finding", () => {
  it("puts what the replay saw beside what was expected, with what the last step changed", () => {
    const attempts: ReplayAttempt[] = [
      { how: fresh(2), shown: true, observed: ['the button "Save" was enabled'], before: ['the button "Save" was disabled'], heldBefore: false },
    ];
    const proof = buildProof(attempts, { status: "confirmed", expected: "The Save button is disabled until a field changes again", actual: "x" })!;
    expect(proof.line).toBe(
      'Expected: The Save button is disabled until a field changes again. After the steps, the button "Save" was enabled, and right before the last step, the button "Save" was disabled.',
    );
    expect(proof).toMatchObject({ replays: 1, shown: 1, observed: ['the button "Save" was enabled'] });
    expect(proof.suspected).toBeUndefined();
  });

  it("leaves out a check that read the same before the last step, and counts every replay", () => {
    const attempts: ReplayAttempt[] = [
      { how: fresh(1), shown: false, observed: ["the page sent no POST /api/save"] },
      { how: fresh(3), shown: true, observed: ["POST /api/save got 500"], before: ["POST /api/save got 500"], heldBefore: true },
    ];
    const proof = buildProof(attempts, { status: "confirmed", expected: "The save succeeds.", actual: "x" })!;
    expect(proof.line).toBe("Expected: The save succeeds. After the steps, POST /api/save got 500.");
    expect(proof).toMatchObject({ replays: 2, shown: 1 });
  });

  it("falls back to the actual text when the check has no observation, and is absent without a replay", () => {
    expect(buildProof([{ how: fresh(1), shown: true }], { status: "confirmed", expected: "It loads", actual: "Connection refused" })!.line).toBe(
      "Expected: It loads. Seen: Connection refused.",
    );
    expect(buildProof([], { status: "suspected", expected: "x", actual: "y" })).toBeUndefined();
  });
});

describe("why a finding stayed suspected", () => {
  it("says the check did not hold, with what the page held instead and how each replay ran", () => {
    const why = whySuspected([
      { how: fresh(2), shown: false, observed: ['the page did not show "Overdue"'] },
      { how: "2 steps with the session's cookies and local storage", shown: false, observed: ['the page did not show "Overdue"'] },
    ]);
    expect(why).toBe(
      `The bug did not show in any of 2 replays (2 steps in a fresh browser context; 2 steps with the session's cookies and local storage): the page did not show "Overdue". It may depend on timing or on state the steps do not create; rerun before you dismiss it.`,
    );
  });

  it("says the page was like that before the last step", () => {
    const why = whySuspected([{ how: fresh(3), shown: false, observed: ['the page showed "1 of 2 done"'], before: ['the page showed "1 of 2 done"'], heldBefore: true }]);
    expect(why).toMatch(/already held right before the last step in 1 of 1 replay \(the page showed "1 of 2 done"\), so the last step did not cause it/);
  });

  it("says when the steps could not run again", () => {
    expect(whySuspected([{ how: fresh(4), shown: false, error: "locator.click: Timeout 5000ms exceeded" }])).toBe(
      "The steps could not run again in the replay: locator.click: Timeout 5000ms exceeded. Record the steps again rather than dismiss it.",
    );
  });

  it("says no error showed when the hypothesis had no check of its own", () => {
    expect(whySuspected([{ how: fresh(2), shown: false }])).toMatch(/^No new console error or failed request showed in the replay/);
  });

  it("goes into the proof of a suspected finding", () => {
    const proof = buildProof([{ how: fresh(2), shown: false, observed: ['the button "Save" was disabled'] }], { status: "suspected", expected: "Save is enabled.", actual: "x" })!;
    expect(proof.suspected).toMatch(/^The bug did not show in the replay/);
    expect(proof.line).toMatch(/^Expected: Save is enabled\. The bug did not show/);
  });
});

describe("the key evidence", () => {
  it("puts the request the check names first and keeps the rest", () => {
    const key = keyEvidence({
      assertion: { kind: "http_status", method: "POST", url: "http://a.test/api/save", value: "500" },
      evidence: {
        summary: "",
        console: [{ type: "error", text: "Failed to load resource" }],
        network: [
          { method: "GET", url: "http://a.test/api/me", status: 401, resourceType: "fetch" },
          { method: "POST", url: "http://a.test/api/save?x=1", status: 500, resourceType: "fetch" },
        ],
      },
    });
    expect(key.network.key.map((event) => event.url)).toEqual(["http://a.test/api/save?x=1"]);
    expect(key.network.rest).toHaveLength(1);
    // The check is about a request, so no console line is the key one.
    expect(key.console.key).toEqual([]);
    expect(key.console.rest).toHaveLength(1);
  });

  it("matches an exception by its message, and without a check leads with the first failure", () => {
    const thrown = keyEvidence({
      assertion: { kind: "no_page_error", value: "TypeError: Cannot read properties of undefined (reading 'id')" },
      evidence: { summary: "", network: [], console: [{ type: "error", text: "noise" }, { type: "pageerror", text: "TypeError: Cannot read properties of undefined (reading 'name')\n    at x" }] },
    });
    expect(thrown.console.key.map((event) => event.type)).toEqual(["pageerror"]);
    const bare = keyEvidence({
      evidence: { summary: "", console: [], network: [{ method: "GET", url: "http://a.test/", status: 200, resourceType: "document" }, { method: "GET", url: "http://a.test/x.js", status: 404, resourceType: "script" }] },
    });
    expect(bare.network.key.map((event) => event.url)).toEqual(["http://a.test/x.js"]);
  });
});

describe("the severity rubric and the rationale", () => {
  it("gives each impact one severity and back", () => {
    for (const [impact, severity] of Object.entries(SEVERITY_OF)) expect(IMPACT_OF[severity]).toBe(impact);
  });

  it("gives a detected failure the rule of its check", () => {
    expect(defaultRationale({ category: "http-failure", expected: "", assertion: { kind: "http_status", value: "502", method: "GET", url: "/x" } }).text).toMatch(/server error/);
    expect(defaultRationale({ category: "http-failure", expected: "", assertion: { kind: "http_status", value: "404", method: "GET", url: "/x" } }).text).toMatch(/should accept/);
    expect(defaultRationale({ category: "interaction", expected: "The menu opens." })).toEqual({ basis: "convention", text: "The menu opens." });
  });
});

describe("the marked screenshot's crop", () => {
  it("keeps margin around the element, a minimum size, and stays inside the viewport", () => {
    expect(cropAround({ x: 600, y: 400, width: 80, height: 30 }, { width: 1440, height: 900 })).toEqual({ x: 400, y: 295, width: 480, height: 240 });
    // At the corner the crop slides back inside.
    expect(cropAround({ x: 1400, y: 880, width: 30, height: 15 }, { width: 1440, height: 900 })).toEqual({ x: 960, y: 660, width: 480, height: 240 });
    // An element wider than the viewport is cut to the viewport.
    expect(cropAround({ x: -10, y: 10, width: 500, height: 20 }, { width: 390, height: 844 })).toEqual({ x: 0, y: 0, width: 390, height: 240 });
  });
});

describe("where the proof shows", () => {
  const withProof = finding({
    impact: "wrong_information",
    rationale: { basis: "other_page", text: "The profile form disables Save after a save." },
    proof: { line: 'Expected: Save is disabled. After the steps, the button "Save" was enabled.', observed: ['the button "Save" was enabled'], replays: 1, shown: 1 },
    evidence: { console: [], network: [], summary: "s", screenshot: "screenshots/BMA-0007.png", marked: "screenshots/BMA-0007-marked.png" },
  });
  const summary = {
    schemaVersion: 1 as const,
    version: "0.3.0",
    runId: "r1",
    target: "http://localhost:3000",
    startedAt: "2026-11-12T00:00:00.000Z",
    finishedAt: "2026-11-12T00:01:00.000Z",
    durationMs: 60_000,
    pages: 3,
    interactions: 9,
    viewports: ["desktop" as const],
    limits: { maxPages: 10, maxActions: 50, maxDepth: 3, timeoutMs: 60_000 },
    accessibilityChecked: false,
    counts: { critical: 0, high: 0, medium: 1, low: 0, informational: 0, confirmed: 1, suspected: 0, accessibility: 0 },
    score: { value: 95, pages: 3, interactions: 9 },
    timeToFirstFindingMs: 1000,
  };

  it("leads the report card, with the rationale, the impact, and the marked screenshot first", () => {
    const html = renderHtml({ summary, findings: [withProof], pages: [], accessibility: [] }, { footer: false });
    const card = html.slice(html.indexOf('id="BMA-0007"'));
    expect(card).toContain('<span class="note">wrong information</span>');
    expect(card.indexOf("<h4>Proof</h4>")).toBeLessThan(card.indexOf("<h4>Expected</h4>"));
    expect(card).toContain("The profile form disables Save after a save. <span class=\"note\">(another page of the app)</span>");
    expect(card.indexOf("BMA-0007-marked.png")).toBeLessThan(card.indexOf("BMA-0007.png"));
  });

  it("goes into the fix brief and the pull-request comment", () => {
    const brief = renderBrief(withProof, { projectDir: "/work/app", runDir: "/work/app/breakmyapp-results/r1", runId: "r1" }, []);
    expect(brief).toContain("medium (wrong information)");
    expect(brief).toContain('After the steps, the button "Save" was enabled.');
    expect(brief).toContain("Why this is a bug (another page of the app):");
    expect(brief).toContain("Marked screenshot, cropped to the element");
    const body = commentBody({ summary, findings: [withProof], pages: [], accessibility: [] }, {});
    expect(body).toContain('Saving settings leaves Save enabled<br><sub>Seen: the button "Save" was enabled</sub>');
  });

  it("shows why a suspected finding stayed one", () => {
    const suspected = finding({
      status: "suspected",
      proof: { line: "Expected: x. The bug did not show.", observed: [], replays: 2, shown: 0, suspected: "The bug did not show in any of 2 replays." },
    });
    const html = renderHtml({ summary, findings: [suspected], pages: [], accessibility: [] }, { footer: false });
    expect(html).toContain('<h4>Why it is suspected</h4><div class="proof suspected">The bug did not show in any of 2 replays.</div>');
  });
});
