import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import { browserType } from "../../src/browser/engines.js";
import { ownedDeleteLocator, rowDeleteSelector } from "../../src/explorer/deletes.js";
import { DELETE_WORDS } from "../../src/explorer/priority.js";
import { TEST_BROWSER } from "../helpers/run.js";

const ROWS = (control: (title: string) => string) =>
  `<ul id="tasks">${["Delete check first bma-1", "Delete check second bma-1"].map((title) => `<li><span class="title">${title}</span> ${control(title)}</li>`).join("")}</ul>`;

// A delete is clicked only on a button. A link is never followed, even with --allow-deletes: a GET to a
// delete address carries no proof of which record it deletes (isSafeToFollow). A link dressed as a
// button, or a button inside a link, is a link.
describe("the delete controls BreakMyApp clicks", () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await browserType(TEST_BROWSER).launch();
    page = await browser.newPage();
  });

  afterAll(async () => {
    await browser.close();
  });

  describe("in the delete check's own rows", () => {
    const selectorFor = (html: string) =>
      page.setContent(html).then(() => page.locator("body").evaluate(rowDeleteSelector, { text: "Delete check first bma-1", other: "Delete check second bma-1", deletes: DELETE_WORDS.source }));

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

    it("is never a button inside a link", async () => {
      expect(await selectorFor(ROWS(() => '<a href="/tasks/1/delete"><button type="button">Delete</button></a>'))).toBeUndefined();
    });
  });

  // The delete pass after the crawl and the agent's delete both go through ownedDeleteLocator.
  describe("on a record the run created", () => {
    const owned = (control: string) =>
      page.setContent(`<ul><li><a href="/tasks/17">Task 17</a> ${control}</li></ul>`).then(() => ownedDeleteLocator(page, { role: "button", name: "Delete" }, ["tasks/17"]));

    it("is the record's delete button", async () => {
      expect(await owned('<button type="button">Delete</button>')).toBeDefined();
    });

    it("is never a link dressed as a button, though its address names the record", async () => {
      expect(await owned('<a href="/tasks/17/delete" role="button">Delete</a>')).toBeUndefined();
    });

    it("is never a button inside a link", async () => {
      expect(await owned('<a href="/tasks/17/delete"><button type="button">Delete</button></a>')).toBeUndefined();
    });

    it("on the record's own page, is found by its name as well as its place", async () => {
      await page.route("http://bma.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<main><h1>Task 17</h1><button type="button">Edit</button><button type="button">Delete</button></main>' }));
      await page.goto("http://bma.test/tasks/17");
      const locator = await ownedDeleteLocator(page, { role: "button", name: "Delete" }, ["tasks/17"]);
      expect(locator?.css).toBeDefined();
      expect(await page.locator(locator!.css!).count()).toBe(1);
      // A replay whose page now has another control in that place clicks nothing.
      await page.evaluate(() => {
        document.querySelectorAll("button")[1]!.textContent = "Log out";
      });
      expect(await page.locator(locator!.css!).count()).toBe(0);
      await page.unroute("http://bma.test/**");
    });
  });
});
