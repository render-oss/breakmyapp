import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { rowDeleteSelector } from "../../src/explorer/deletes.js";

const DELETES = "\\b(delete|remove|destroy|trash)\\b";
const ROWS = (control: (title: string) => string) =>
  `<ul id="tasks">${["Delete check first bma-1", "Delete check second bma-1"].map((title) => `<li><span class="title">${title}</span> ${control(title)}</li>`).join("")}</ul>`;

// The delete check clicks the delete control of a row the run added. It must never follow a link:
// a GET to a delete address carries no proof of which record it deletes (isSafeToFollow).
describe("the delete control of a row", () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage();
  });

  afterAll(async () => {
    await browser.close();
  });

  const selectorFor = (html: string) =>
    page.setContent(html).then(() => page.locator("body").evaluate(rowDeleteSelector, { text: "Delete check first bma-1", other: "Delete check second bma-1", deletes: DELETES }));

  it("is the button in that row, and only that row", async () => {
    const selector = await selectorFor(ROWS(() => '<button type="button">Delete</button>'));
    expect(selector).toBeDefined();
    expect(await page.locator(selector!).count()).toBe(1);
    expect(await page.locator(selector!).evaluate((el) => el.closest("li")?.querySelector(".title")?.textContent)).toBe("Delete check first bma-1");
  });

  it("is never a link to a delete address", async () => {
    expect(await selectorFor(ROWS((title) => `<a href="/tasks/${title.includes("first") ? 1 : 2}/delete">Delete</a>`))).toBeUndefined();
  });

  it("is never a link dressed as a button", async () => {
    expect(await selectorFor(ROWS(() => '<a href="/tasks/1/delete" role="button">Delete</a>'))).toBeUndefined();
  });
});
