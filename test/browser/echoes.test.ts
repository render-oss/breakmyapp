import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { collectSightings, matchEchoes } from "../../src/agent/echoes.js";

const TAG = "bma-7f3a1c";

const PAGE = `<!doctype html><html><body>
<header><a href="/">Home</a> <span id="greeting">Hi, O&amp;#39;Brien ${TAG}</span></header>
<main>
<h1>Settings</h1>
<label for="name">Display name</label><input id="name" value="O'Brien ${TAG}">
<ul><li><b>Bold ${TAG}</b> created today</li><li>Test value ${TAG}</li></ul>
<div style="display:none">O'Brien ${TAG} hidden</div>
<script>var unused = "O'Brien ${TAG}";</script>
</main></body></html>`;

describe("edge-case values shown again on a page", () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.setContent(PAGE);
  });

  afterAll(async () => {
    await browser.close();
  });

  it("finds visible tagged text with where it sits, and tagged field values, but not hidden text or scripts", async () => {
    const sightings = await collectSightings(page, TAG);
    expect(sightings).toEqual([
      { where: "#greeting in header", text: `Hi, O&#39;Brien ${TAG}` },
      { where: "li in ul", text: `Bold ${TAG} created today` },
      { where: "li in ul", text: `Test value ${TAG}` },
      { where: 'field "Display name"', text: `O'Brien ${TAG}`, field: true },
    ]);
  });

  it("flags the escaped greeting and the rendered markup, and nothing else", async () => {
    const echoes = matchEchoes(
      await collectSightings(page, TAG),
      [
        { value: `O'Brien ${TAG}`, variant: "apostrophe", field: "Display name" },
        { value: `<b>Bold ${TAG}</b>`, variant: "html", field: "Title" },
      ],
      TAG,
    );
    expect(echoes).toEqual([
      { typed: `O'Brien ${TAG}`, where: "#greeting in header", shown: `Hi, O&#39;Brien ${TAG}`, differs: true },
      { typed: `<b>Bold ${TAG}</b>`, where: "li in ul", shown: `Bold ${TAG} created today`, differs: true },
    ]);
  });
});
