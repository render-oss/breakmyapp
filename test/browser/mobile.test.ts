import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import { renderCards } from "../../src/report/cards.js";
import { VERSION } from "../../src/core/recorder.js";
import type { RunResult } from "../../src/core/run.js";

describe("mobile subset, accessibility, and cards on the broken fixture", () => {
  let fixture: Fixture;
  let result: RunResult & { log: string };

  beforeAll(async () => {
    fixture = await startFixture("broken", 4415);
    result = await runAgainst(fixture.url, { viewport: "both", a11y: true });
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("confirms the responsive defects once each", () => {
    const responsive = result.findings.filter((finding) => finding.category === "responsive" && finding.status === "confirmed");
    const titles = responsive.map((finding) => finding.title);
    expect(titles.filter((title) => /does not open the menu/.test(title))).toHaveLength(1);
    expect(titles.find((title) => /\/pricing overflows horizontally on mobile/.test(title))).toBeDefined();
    expect(titles.find((title) => /"Start free trial" on \/pricing cannot be tapped on mobile/.test(title))).toBeDefined();
    expect(responsive.every((finding) => finding.viewport === "mobile")).toBe(true);
    expect(result.log).toMatch(/mobile 390×844: \//);
  });

  it("taps the controls only a phone shows, and confirms the bug behind one", () => {
    const search = result.findings.filter((finding) => /^Clicking "Search" on \/ throws TypeError/.test(finding.title));
    expect(search.map((finding) => finding.title), result.findings.map((finding) => finding.title).join(" | ")).toHaveLength(1);
    expect(search[0]).toMatchObject({ status: "confirmed", viewport: "mobile", category: "javascript-error", severity: "high" });
    expect(search[0]?.steps.map((step) => step.kind)).toEqual(["navigate", "click"]);
    const mobilePages = result.pages.filter((page) => page.viewport === "mobile");
    expect(mobilePages.reduce((sum, page) => sum + page.interactions, 0)).toBeGreaterThan(0);
    expect(mobilePages.find((page) => page.route === "/")?.buttons.map((button) => button.name)).toContain("Search");
  });

  it("finds nothing on a phone that the desktop pass already found", () => {
    const mobileOnly = result.findings.filter((finding) => finding.viewport === "mobile" && finding.category !== "responsive");
    expect(mobileOnly.map((finding) => finding.title)).toEqual([expect.stringMatching(/^Clicking "Search" on \/ throws/)]);
  });

  it("keeps the desktop findings and counts unique pages", () => {
    const desktop = result.findings.filter((finding) => finding.viewport === "desktop" && finding.status === "confirmed");
    expect(desktop.length).toBe(13);
    const uniquePages = new Set(result.pages.map((page) => page.url)).size;
    expect(result.summary.pages).toBe(uniquePages);
    expect(result.pages.some((page) => page.viewport === "mobile")).toBe(true);
  });

  it("reports accessibility violations separately and outside the score", () => {
    const rules = result.summary.counts.accessibility;
    expect(rules).toBeGreaterThanOrEqual(2);
    expect(result.log).toMatch(/\d+ accessibility/);
    const confirmed = result.findings.filter((finding) => finding.status === "confirmed");
    const expectedScore = Math.max(0, 100 - confirmed.reduce((sum, finding) => sum + ({ critical: 25, high: 12, medium: 5, low: 1, informational: 0 }[finding.severity] ?? 0), 0));
    expect(result.summary.score.value).toBe(expectedScore);
  });

  it("renders a card per confirmed finding", async () => {
    const confirmed = result.findings.filter((finding) => finding.status === "confirmed").slice(0, 2);
    const written = await renderCards(result.dir, confirmed, result.summary, { showUrl: false, version: VERSION });
    expect(written).toHaveLength(2);
    for (const file of written) expect(existsSync(file)).toBe(true);
    expect(path.basename(written[0]!)).toBe(`${confirmed[0]!.id}.png`);
  });
});

describe("mobile subset on the healthy fixture", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startFixture("healthy", 4416);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("produces no findings and no accessibility violations", async () => {
    const result = await runAgainst(fixture.url, { viewport: "both", a11y: true });
    expect(result.findings.map((finding) => finding.title)).toEqual([]);
    expect(result.summary.counts.accessibility).toBe(0);
    expect(result.summary.accessibilityChecked).toBe(true);
    expect(result.pages.filter((page) => page.viewport === "mobile").length).toBeGreaterThan(0);
  });
});
