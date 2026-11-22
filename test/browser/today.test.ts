import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { browserToday, performAction } from "../../src/browser/actions.js";
import type { SessionContext } from "../../src/browser/session.js";

// A step that typed the date of its day is replayed on another day: by verify, or by the exported test.
describe("a fill step that typed today's date", () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch();
    // A browser 14 hours ahead of UTC: its day is not the UTC day for 14 hours of every day.
    const context = await browser.newContext({ timezoneId: "Pacific/Kiritimati" });
    page = await context.newPage();
    await page.setContent(`<label for="due">Due date</label><input id="due" type="date"><label for="note">Note</label><input id="note" type="text">`);
  });

  afterAll(async () => {
    await browser.close();
  });

  it("reads today in the browser's timezone", async () => {
    const there = new Intl.DateTimeFormat("en-CA", { timeZone: "Pacific/Kiritimati", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    expect(await browserToday(page)).toBe(there);
  });

  it("types the date of the day of the replay, not the recorded one", async () => {
    // Every action but a load goes through the gate on what it sends; this page sends nothing.
    const ctx = { page, gating: <T>(run: () => Promise<T>) => run() } as unknown as SessionContext;
    await performAction(ctx, { kind: "fill", locator: { label: "Due date" }, value: "2020-01-15", today: true, description: 'fill Due date "2020-01-15" (today edge case)' });
    expect(await page.locator("#due").inputValue()).toBe(await browserToday(page));
    // Without the mark the recorded value is typed.
    await performAction(ctx, { kind: "fill", locator: { label: "Note" }, value: "2020-01-15", description: 'fill Note "2020-01-15"' });
    expect(await page.locator("#note").inputValue()).toBe("2020-01-15");
  });
});
