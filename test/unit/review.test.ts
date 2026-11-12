import { describe, expect, it } from "vitest";
import { parseLeads, parseVerdict, reviewMessage, REVIEW_SCHEMA, REVIEW_SYSTEM } from "../../src/agent/review.js";
import { assertionError, sharpen } from "../../src/agent/session.js";
import type { BrowserAction } from "../../src/core/types.js";

const steps: BrowserAction[] = [
  { kind: "navigate", url: "http://app.test/signup", description: "/signup" },
  { kind: "fill", locator: { css: "#email" }, value: "o'brien@example.com", description: "fill Email" },
  { kind: "submit", locator: { css: "button" }, description: 'click "Sign up"' },
];

const proposal = {
  title: "Signing up with an apostrophe fails",
  impact: "blocked_task" as const,
  why_expected: "A save that the server accepted should not show an error.",
  basis: "convention" as const,
  category: "form" as const,
  expected: "The account is created",
  actual: "An error shows",
  description: "",
  visible_text: "Something went wrong",
};

const verdict = (fields: Record<string, string>) =>
  parseVerdict(JSON.stringify({ verdict: "accept", reason: "ok", title: "", impact: "", expected: "", actual: "", visible_text: "", url_contains: "", ...fields }))!;

describe("review", () => {
  it("parses a verdict and refuses anything that is not one", () => {
    expect(verdict({ impact: "wrong_information" }).impact).toBe("wrong_information");
    expect(parseVerdict("not json")).toBeUndefined();
    expect(parseVerdict(JSON.stringify({ verdict: "maybe" }))).toBeUndefined();
    expect(verdict({ impact: "urgent" }).impact).toBe("");
  });

  it("requires every property, as strict structured output needs", () => {
    expect((REVIEW_SCHEMA.required as string[]).sort()).toEqual(Object.keys(REVIEW_SCHEMA.properties as object).sort());
  });

  it("keeps the agent's values where the reviewer gives empty strings", () => {
    expect(sharpen(proposal, verdict({}), steps)).toEqual(proposal);
    expect(sharpen(proposal, verdict({ visible_text: "Something went wrong." , impact: "wrong_information" }), steps)).toMatchObject({ visible_text: "Something went wrong.", impact: "wrong_information" });
  });

  it("drops a sharpened assertion that proves nothing", () => {
    // The steps type this text, so its showing on the page proves nothing.
    expect(assertionError(steps, "o'brien", undefined)).toMatch(/type into a field/);
    expect(sharpen(proposal, verdict({ visible_text: "o'brien@example.com" }), steps).visible_text).toBe("Something went wrong");
    expect(sharpen(proposal, verdict({ url_contains: "/signup" }), steps).url_contains).toBeUndefined();
  });

  it("removes text and address checks when the reviewer says an error proves the bug", () => {
    // A heading that a working page also shows would confirm a hydration error forever.
    const hydration = { ...proposal, title: "Loading Workflows throws a hydration error", visible_text: "Long-running jobs", url_contains: "/workflows" };
    const sharpened = sharpen(hydration, verdict({ proof: "error", visible_text: "Long-running jobs" }), steps);
    expect(sharpened.visible_text).toBeUndefined();
    expect(sharpened.url_contains).toBeUndefined();
    expect(sharpen(proposal, verdict({ proof: "text" }), steps).visible_text).toBe("Something went wrong");
    expect(verdict({ proof: "maybe" }).proof).toBe("");
  });

  it("tells the reviewer whether the proposed text is on the page", () => {
    const base = { ...proposal, visibleText: proposal.visible_text, steps: ["/signup"], url: "http://app.test/signup", pageTitle: "Sign up", fieldValues: [], consoleErrors: [], networkFailures: ["POST /api/signup → 500"] };
    expect(reviewMessage({ ...base, pageText: "Create your account Something went wrong." })).toContain("contain the proposed visible_text");
    expect(reviewMessage({ ...base, pageText: "Create your account" })).toContain("do NOT contain the proposed visible_text");
    // Two options of one select are on two lines; the check counts any white space as one space.
    const range = { ...base, visibleText: "$5,001-$10,000 $10,000+" };
    expect(reviewMessage({ ...range, pageText: "", fieldValues: ["$5,001-$10,000\n$10,000+"] })).toContain("contain the proposed visible_text");
  });

  it("shows the earlier steps of the session with a hypothesis that comes back with fewer steps", () => {
    const base = { ...proposal, visibleText: proposal.visible_text, steps: ["/pricing"], url: "http://app.test/pricing", pageTitle: "Pricing", pageText: "Projects 0", fieldValues: [], consoleErrors: [], networkFailures: [] };
    expect(reviewMessage(base)).not.toContain("Accepted before on this page");
    const message = reviewMessage({ ...base, retryOf: { title: "The sidebar counts 0 projects", earlierSteps: ['click "Create project"', "/settings"] } });
    expect(message).toContain("Accepted before on this page, with the steps of the whole session. That replay could not perform one of its steps again:\n- The sidebar counts 0 projects\n");
    expect(message).toContain('What they created still exists when the replay uses the session\'s cookies:\n- click "Create project"\n- /settings\n');
    // The steps of the replay itself stay as they are.
    expect(message).toContain("Steps the replay runs:\n- /pricing\n");
    expect(REVIEW_SYSTEM).toContain('listed under "Accepted before on this page"');
  });

  it("asks for a check without the date when a step types today's date", () => {
    const base = { ...proposal, visibleText: "Overdue", steps: ["/tasks", 'fill Due date "2026-11-09" (today edge case)'], url: "http://app.test/tasks", pageTitle: "Tasks", pageText: "Overdue", fieldValues: [], consoleErrors: [], networkFailures: [] };
    expect(reviewMessage(base)).not.toContain("types today's date");
    expect(reviewMessage({ ...base, typesToday: true })).toContain('(today edge case)\nOne of these steps types today\'s date. A replay on another day types the date of that day, so keep the date out of visible_text');
  });

  it("reads at most three leads from a survey and ignores an answer that does not match", () => {
    expect(parseLeads(JSON.stringify({ leads: ["a", " b ", "", "c", "d"] }))).toEqual(["a", "b", "c"]);
    expect(parseLeads("nope")).toEqual([]);
  });
});
