import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { readVisibleText, VISIBLE_TEXT_SOURCE } from "../../src/browser/visibletext.js";
import { assertionCheckCode, bugShows } from "../../src/findings/assertion.js";

const PAGE = `<!doctype html><html><head><title>Plans</title><style>
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border-width:0}
.clip-path{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
.collapsed{height:0;overflow:hidden}
</style></head><body>
<section><span class="sr-only">Body</span><h1>Pick a plan</h1></section>
<h2>A <svg width="1" height="1" style="overflow:visible"><defs><text id="echo">ghost</text></defs><use href="#echo"></use></svg>computer for every agent</h2>
<p>Price: <b>$10</b> per month</p>
<span class="clip-path">Skip to content</span>
<div style="display:none">Hidden by display</div>
<div style="visibility:hidden">Hidden by visibility <span style="visibility:visible">but this shows</span></div>
<div class="collapsed">Inside a closed accordion</div>
<div style="display:contents"><p>Inside display contents</p></div>
<label>Budget <select name="budget"><option>$5,001-$10,000</option><option>$10,000+</option></select></label>
<pre>line one
  line two</pre>
<p style="text-transform:uppercase">beta</p>
<pre><span>const</span> <span>app</span> = <span>express</span>()</pre>
<p><span>Don't see it?</span> <a href="#">Browse more.</a></p>
<table><tr><td>Field</td><td>Description</td></tr></table>
<details><summary>More options</summary><p>Inside a closed details</p></details>
<noscript>&lt;iframe src="https://tags.example/ns.html"&gt;</noscript>
<input name="email" value="ada@example.com"><input type="password" value="secret">
</body></html>`;

describe("visibleText", () => {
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

  it("leaves out text that no one sees and keeps what a user sees", async () => {
    const text = await readVisibleText(page, false);
    expect(text).not.toMatch(/\bBody\b/);
    expect(text).not.toContain("Skip to content");
    expect(text).not.toContain("Hidden by display");
    expect(text).not.toContain("Hidden by visibility");
    expect(text).not.toContain("closed accordion");
    expect(text).not.toContain("Inside a closed details");
    expect(text).not.toContain("tags.example");
    expect(text).toContain("More options");
    expect(text).toContain("Pick a plan");
    // An echo effect draws SVG text from <defs> through <use> copies; the word shows once.
    expect(text).not.toContain("ghost");
    expect(text).toContain("computer for every agent");
    expect(text).toContain("Price: $10 per month");
    expect(text).toContain("but this shows");
    expect(text).toContain("Inside display contents");
    expect(text).toContain("$5,001-$10,000");
    expect(text).toContain("$10,000+");
    expect(text).toContain("line one\n  line two");
    expect(text).toContain("BETA");
    expect(text).toContain("const app = express()");
    expect(text).toContain("Don't see it? Browse more.");
    expect(text).toContain("Field\tDescription");
  });

  it("adds the title and field values, but not passwords, for the visible-text check", async () => {
    const text = await readVisibleText(page, true);
    expect(text.split("\n")[0]).toBe("Plans");
    expect(text).toContain("ada@example.com");
    expect(text).not.toContain("secret");
  });

  it("runs as a function, as the exported test passes it to evaluate", async () => {
    const asFunction = await page.evaluate(`(() => { const visibleText = ${VISIBLE_TEXT_SOURCE}; return visibleText(false); })()`);
    expect(asFunction).toBe(await readVisibleText(page, false));
  });

  it("matches text across a line break, as a user reads two options of one select", async () => {
    const observation = { page, steps: [], capture: { pageErrors: [], consoleErrors: [], network: [], navigations: [] } };
    expect(await bugShows({ kind: "visible_text", value: "$5,001-$10,000 $10,000+" }, observation)).toBe(true);
    expect(await bugShows({ kind: "visible_text", value: "$5,001-$10,000\n$10,000+" }, observation)).toBe(true);
    // The exported test counts white space the same way.
    const code = assertionCheckCode({ kind: "visible_text", value: "$5,001-$10,000\n $10,000+" }).join("\n");
    expect(code).toContain('.replace(/\\s+/g, " ")');
    expect(code).toContain('"$5,001-$10,000 $10,000+"');
  });
});
