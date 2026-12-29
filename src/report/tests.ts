import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { originOf, WRITE_METHODS } from "../core/scope.js";
import type { Assertion, BrowserAction, Finding, Locator } from "../core/types.js";
import { assertionBeforeLastCode, assertionCheckCode, assertionSetupCode, lastActionIndex } from "../findings/assertion.js";
import { ownAddressCode } from "../findings/identity.js";
import { recordAddressCode } from "../findings/records.js";
import { DRAG_STEPS } from "../browser/actions.js";
import { isUploadKind, syntheticFileCode } from "../browser/files.js";
import { FIREFOX_PREFS } from "../browser/engines.js";
import { APP_TRAFFIC_SOURCE } from "../detectors/thirdparty.js";

function js(value: string): string {
  return JSON.stringify(value);
}

function locatorCode(locator: Locator | undefined): string {
  if (!locator) return "page.locator('body')";
  // Only a visible match, as in the run: a link in an open menu, not the same link in a closed one.
  if (locator.css) return `page.locator(${js(locator.css)}).filter({ visible: true }).first()`;
  if (locator.label) return `page.getByLabel(${js(locator.label)}, { exact: true }).first()`;
  if (locator.role && locator.name !== undefined) return `page.getByRole(${js(locator.role)}, { name: ${js(locator.name)}, exact: true }).first()`;
  return `page.getByRole(${js(locator.role ?? "button")}).first()`;
}

/** The same scroll as BreakMyApp's step player: most of a screen, or to one end, of the page or the element's own scroll area. */
function scrollCode(step: BrowserAction): string {
  const direction = step.value ?? "down";
  const move =
    direction === "top"
      ? "area.scrollTo({ top: 0 })"
      : direction === "bottom"
        ? "area.scrollTo({ top: area.scrollHeight })"
        : `area.scrollBy({ top: ${direction === "up" ? "-" : ""}(Math.round(height * 0.9) || 600) })`;
  if (step.locator) return `  await ${locatorCode(step.locator)}.evaluate((area) => { const height = area.clientHeight; ${move}; });`;
  return `  await page.evaluate(() => { const area = document.scrollingElement ?? document.documentElement; const height = window.innerHeight; ${move}; });`;
}

/** `go` is what a navigation calls: `page.goto`, or `visit` (see VISIT) after an earlier step. */
function stepCode(step: BrowserAction, go = "page.goto"): string {
  switch (step.kind) {
    case "hover":
      return `  await ${locatorCode(step.locator)}.hover();`;
    case "press":
      return step.locator ? `  await ${locatorCode(step.locator)}.press(${js(step.value ?? "")});` : `  await page.keyboard.press(${js(step.value ?? "")});`;
    case "scroll":
      return scrollCode(step);
    case "drag":
      return `  await ${locatorCode(step.locator)}.dragTo(${locatorCode(step.target)}, { steps: ${DRAG_STEPS} });`;
    case "upload": {
      // A file input is often hidden behind a styled label, so it is found whether or not it is visible.
      const input = step.locator?.css ? `page.locator(${js(step.locator.css)}).first()` : locatorCode(step.locator);
      const file = isUploadKind(step.value) ? syntheticFileCode(step.value) : "[]";
      return `  await ${input}.setInputFiles(${file});`;
    }
    case "dialog":
      return `  // The dialog that opened was ${step.value === "accept" ? "accepted" : "dismissed"} by the handler set before the step that opened it.`;
    case "navigate": {
      // The address of a record: where the link that led to it points in this run of the test, when the page has no link with the recorded address.
      if (!step.via?.role || !step.via.name) return `  await ${go}(${js(step.url ?? "/")});`;
      const through = `through(page, ${js(step.url ?? "/")}, ${js(step.via.role)}, ${js(step.via.name)})`;
      // `visit` reads the links once the page has stopped loading, not on the page the last step was leaving.
      return go === "visit" ? `  await visit(() => ${through});` : `  await ${go}(await ${through});`;
    }
    case "click": {
      const locator = step.locator;
      // A link is found by its address, or by its text when a fix changed the address, as in BreakMyApp's own replay.
      if (locator?.css && locator.role && locator.name) {
        const byAddress = `page.locator(${js(locator.css)}).filter({ visible: true })`;
        return `  await ((await ${byAddress}.count()) > 0 ? ${byAddress}.first() : page.getByRole(${js(locator.role)}, { name: ${js(locator.name)}, exact: true }).first()).click();`;
      }
      return `  await ${locatorCode(locator)}.click();`;
    }
    case "fill":
      if (step.value === "true") return `  await ${locatorCode(step.locator)}.check();`;
      // The run typed the date of its day, so the test types the date of the day it runs.
      if (step.today) return `  await ${locatorCode(step.locator)}.fill(await page.evaluate(() => { const now = new Date(); return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-"); }));`;
      return `  await ${locatorCode(step.locator)}.fill(${js(step.value ?? "")});`;
    case "select":
      return `  await ${locatorCode(step.locator)}.selectOption({ label: ${js(step.value ?? "")} });`;
    case "submit":
      return step.locator ? `  await ${locatorCode(step.locator)}.click();` : `  await page.keyboard.press("Enter");`;
  }
}

/**
 * A navigation that follows another step. That step may still be taking the page somewhere: a form
 * that redirects once it is saved, a page that sends the visitor on. The two navigations then overlap.
 * Either the test's own fails: "interrupted by another navigation" when the other one loaded first,
 * ERR_ABORTED in Chromium and NS_BINDING_ABORTED in Firefox when the browser dropped it at once. Or,
 * worse, the test's own wins and the page's is stopped without an error: WebKit sends a form a moment
 * after the click, and Playwright's click can return before WebKit has said it is navigating. A sign-up
 * stopped that way creates no session, and every later step fails on the login page.
 *
 * BreakMyApp's replay waits after every step; a test has no such wait. So `visit` waits for events,
 * not for time:
 * - The page runs what it has already queued (one task of its own, `setTimeout(0)` in the page). A
 *   form WebKit sends a moment after the click is sent by then, so its request has been seen.
 * - Every navigation the page has started is done: it failed, the main frame committed the document
 *   at the address that answered, or that answer was a file to save (Firefox reports only the
 *   download for it). Then the document's `load`. Firefox reports a request finished before it
 *   commits the document, so `requestfinished` is too early; a same-document navigation commits no
 *   new document, so a commit counts only at the address that answered. This repeats until a round
 *   starts no new navigation, so a page that sends the visitor on once it loads is followed too.
 * - When the page started a navigation of its own after the test's began (a timer, or an answer to
 *   the test's own request) and the test's failed for it, no wait before could have known. After
 *   one task of the page's own, by when that navigation has been reported, the test checks for it.
 *   Any other failure fails the test there, with the browser's error. Otherwise it waits for that
 *   navigation as above, says so in an annotation of the test, and goes once more; a second
 *   failure fails the test.
 * Nothing here has a time limit of its own: the test's timeout in the Playwright config bounds it.
 * The page's navigations are counted from the test's first step, so the helper comes before it.
 */
const VISIT = [
  `  // A step before a navigation may still be taking the page somewhere, as a form does that redirects once it is saved.`,
  `  // A navigation of the test's own would stop that one, or be dropped for it. So \`visit\` waits until the page's own have loaded.`,
  `  // Each navigation the page started, by the address it was last sent to, and whether that address answered. A navigation is done once it`,
  `  // fails, once the page commits the document its answer was for, or once that answer turns out to be a file to save.`,
  `  const loading = new Map<unknown, { url: string; answered: boolean }>();`,
  `  let started = 0;`,
  `  let loaded = Promise.resolve();`,
  `  let done = () => {};`,
  `  const withoutHash = (url: string) => url.split("#")[0];`,
  `  page.on("request", (request) => {`,
  `    if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;`,
  `    if (loading.size === 0) loaded = new Promise((resolve) => (done = resolve));`,
  `    // A redirect goes on as a request of its own: it takes the place of the one it came from.`,
  `    if (!request.redirectedFrom()) started += 1;`,
  `    else loading.delete(request.redirectedFrom());`,
  `    loading.set(request, { url: withoutHash(request.url()), answered: false });`,
  `  });`,
  `  page.on("response", (response) => {`,
  `    const navigation = loading.get(response.request());`,
  `    if (navigation) navigation.answered = true;`,
  `  });`,
  `  const end = (finished: (request: unknown, navigation: { url: string; answered: boolean }) => boolean) => {`,
  `    for (const [request, navigation] of loading) if (finished(request, navigation)) loading.delete(request);`,
  `    if (loading.size === 0) done();`,
  `  };`,
  `  page.on("requestfailed", (failed) => end((request) => request === failed));`,
  `  page.on("framenavigated", (frame) => frame === page.mainFrame() && end((_request, { url, answered }) => answered && url === withoutHash(frame.url())));`,
  `  // Firefox reports neither a failure nor a document for an answer that is a file to save.`,
  `  page.on("download", (download) => end((_request, { url, answered }) => answered && url === withoutHash(download.url())));`,
  `  // One task of the page's own: what the last step queued runs first. A navigation that ends the page's scripts here is counted above.`,
  `  const turn = () => page.evaluate(() => new Promise((resolve) => setTimeout(resolve))).catch(() => undefined);`,
  `  const settled = async () => {`,
  `    for (let seen = -1; seen !== started; ) {`,
  `      seen = started;`,
  `      await turn();`,
  `      // In multi-process engines such as WebKit, the first turn lets a queued form submit finish its`,
  `      // policy check and dispatch the load; a second turn lets the network process report that request`,
  `      // to Playwright before settled concludes that nothing started.`,
  `      if (seen === started && loading.size === 0) await turn();`,
  `      await loaded;`,
  `      await page.waitForLoadState("load");`,
  `    }`,
  `  };`,
  `  const visit = async (to: string | (() => Promise<string>)) => {`,
  `    await settled();`,
  `    const address = typeof to === "string" ? to : await to();`,
  `    const before = started;`,
  `    try {`,
  `      return await page.goto(address);`,
  `    } catch (error) {`,
  `      // The navigation that took this one's place is reported a moment after the failure. A task of the page's own comes after it.`,
  `      await turn();`,
  `      // Only the test's own navigation started since: nothing of the page's took its place.`,
  `      if (started <= before + 1) throw error;`,
  `      await settled();`,
  `      const went = \`The page went to \${page.url()} itself while the test was going to \${address}. The test went again once that page had loaded. \${String(error).split("\\n")[0]}\`;`,
  `      test.info().annotations.push({ type: "navigation", description: went });`,
  `      return page.goto(address);`,
  `    }`,
  `  };`,
];

/**
 * The code of every step. Playwright dismisses a dialog nobody handles, so a step followed by a
 * dialog step first sets a handler that answers the dialog the same way. The first step goes to its
 * address with `page.goto`: nothing is loading yet. Every later navigation goes through `visit`.
 */
export function stepsCode(steps: BrowserAction[], before?: { index: number; lines: string[] }, afterNavigate: string[] = []): string[] {
  const lines: string[] = [];
  if (steps.some((step, index) => index > 0 && step.kind === "navigate")) lines.push(...VISIT);
  steps.forEach((step, index) => {
    if (before && index === before.index) lines.push(...before.lines);
    const next = steps[index + 1];
    if (next?.kind === "dialog" && next.value !== "accept" && next.guard) {
      // The route is set before the step: a browser answers no routing command while a dialog is open.
      lines.push(
        `  // The dialog is dismissed. What the page still sends to its own origin or its API after that is held back: it is the bug, and it must not go through.`,
        `  let dismissed${index} = false;`,
        `  const origin${index} = new URL(page.url()).origin;`,
        `  // The application's own traffic, as BreakMyApp tells it.`,
        `  const appTraffic${index} = ${APP_TRAFFIC_SOURCE.split("\n").join("\n  ")};`,
        `  await page.route("**/*", (route) => {`,
        `    const request = route.request();`,
        `    const held = dismissed${index} && ${JSON.stringify(WRITE_METHODS)}.includes(request.method()) && appTraffic${index}(request.url(), request.resourceType(), origin${index});`,
        `    return held ? route.abort("blockedbyclient") : route.fallback();`,
        `  });`,
        `  page.once("dialog", (dialog) => {`,
        `    dismissed${index} = true;`,
        `    return dialog.dismiss();`,
        `  });`,
      );
    } else if (next?.kind === "dialog") {
      const answer = next.value === "accept" ? `dialog.accept(${next.text !== undefined ? js(next.text) : ""})` : "dialog.dismiss()";
      lines.push(`  page.once("dialog", (dialog) => ${answer});`);
    }
    lines.push(stepCode(step, index > 0 ? "visit" : "page.goto"));
    // The step ended on the page of a record. Wait for that page, and keep the number the record has in this run of the test.
    if (step.kind !== "navigate" && step.lands) lines.push(`  await page.waitForURL((url) => opened(${js(step.lands)}, url.href), { timeout: 5000 }).catch(() => undefined);`);
    if (step.kind === "navigate") lines.push(...afterNavigate);
  });
  return lines;
}

/**
 * For a finding in Firefox: the test runs Firefox as the run did, without the list of what earlier
 * forms sent (see FIREFOX_PREFS). The launch options of the Playwright config stay as they are.
 */
function engineCode(browser: Finding["browser"]): string[] {
  if (browser !== "firefox") return [];
  const prefs = Object.entries(FIREFOX_PREFS).map(([name, value]) => `${js(name)}: ${JSON.stringify(value)}`).join(", ");
  return [
    `// Firefox lists what earlier forms sent under a field with the same name. The list can cover the button`,
    `// below the field and take the click meant for it. BreakMyApp runs Firefox without the list, and so does this test.`,
    `test.use({ launchOptions: async ({ launchOptions }, use) => use({ ...launchOptions, firefoxUserPrefs: { ...launchOptions.firefoxUserPrefs, ${prefs} } }) });`,
  ];
}

export function renderTest(finding: Finding): string {
  if (finding.assertion) return renderAssertionTest(finding, finding.assertion);
  return renderLegacyTest(finding);
}

/** A test that runs the check the verifier ran. It fails while the bug shows and passes once it is fixed. */
function renderAssertionTest(finding: Finding, assertion: Assertion): string {
  const state = finding.reproduction.storageState;
  // Steps that registered an address: the test types an address of its own, as the replay that confirmed the finding did.
  const own = ownAddressCode(finding.steps);
  // Steps that open a record they created: the test finds the number the record has in its own run.
  const records = recordAddressCode(finding.steps);
  const code = (generated: string[]) => generated.map((line) => (records ? records.wrap(line) : line)).map((line) => (own ? own.wrap(line) : line));
  const lines: string[] = [
    `// ${finding.id}: ${finding.title}`,
    `// Generated by BreakMyApp. This test fails until the bug is fixed.`,
    `// It runs the same check that confirmed the bug. \`npx breakmyapp verify ${finding.id}\` runs it without a Playwright install.`,
    ...(state ? [`import path from "node:path";`] : []),
    `import { test, expect${records ? ", type Page" : ""} } from "@playwright/test";`,
    ``,
  ];
  const use: string[] = [`browserName: ${js(finding.browser)}`];
  if (finding.viewport === "mobile") use.push(`viewport: { width: 390, height: 844 }`, `hasTouch: true`, `deviceScaleFactor: 2`);
  // The bug needs the cookies and local storage that BreakMyApp saved with the run.
  if (state) use.push(`storageState: path.join(__dirname, "..", ${js(state)})`);
  lines.push(`test.use({ ${use.join(", ")} });`, ...engineCode(finding.browser), ``);
  if (own) lines.push(...own.header);
  if (records) lines.push(...records.header);
  const signedIn = state ? signedInCode(finding.reproduction.signedOutUrl) : [];
  const stillSignedIn = signedIn.length ? [`  stillSignedIn();`] : [];
  lines.push(
    `test(${js(`${finding.id} ${finding.title}`)}, async ({ page }) => {`,
    ...signedIn,
    `  const throttledDocs: string[] = [];`,
    `  page.on("response", (response) => {`,
    `    if (response.status() === 429 && response.request().resourceType() === "document" && response.request().frame() === page.mainFrame()) throttledDocs.push(response.url());`,
    `  });`,
    ...code(assertionSetupCode(assertion)),
    ...code(stepsCode(finding.steps, { index: Math.max(0, lastActionIndex(finding.steps)), lines: assertionBeforeLastCode(assertion) }, stillSignedIn)),
    `  await page.waitForLoadState("networkidle").catch(() => undefined);`,
    ...stillSignedIn,
    `  expect(throttledDocs, "main document answered 429 (rate limited); could not check").toEqual([]);`,
    ``,
    ...code(assertionCheckCode(assertion, originOf(finding.url))),
    `});`,
    ``,
  );
  return lines.join("\n");
}

/**
 * A test that needs the saved cookies passes for the wrong reason once they no longer sign in:
 * the steps end on the login page, where the bug cannot show. So it checks where it is after
 * every navigation and after the last step. Declares `stillSignedIn`.
 */
function signedInCode(signedOutUrl: string | undefined): string[] {
  if (!signedOutUrl) return [];
  let address: string;
  try {
    const url = new URL(signedOutUrl);
    address = url.pathname + url.hash;
  } catch {
    return [];
  }
  return [
    `  // Without the saved cookies the steps end on ${address}. Being there means the cookies no longer sign in:`,
    `  // the session expired or the database was reset. Run BreakMyApp again to record the finding with a live session.`,
    `  const stillSignedIn = () => {`,
    `    const at = new URL(page.url());`,
    `    expect(at.pathname + at.hash, "the saved cookies should still sign in").not.toBe(${js(address)});`,
    `  };`,
  ];
}

/** For findings files written before findings saved their assertion. */
function renderLegacyTest(finding: Finding): string {
  const failingRequests = finding.evidence.network.filter((event) => (event.status ?? 0) >= 400 || event.failure);
  const lines: string[] = [
    `// ${finding.id}: ${finding.title}`,
    `// Generated by BreakMyApp. This test fails until the bug is fixed.`,
    `import { test, expect } from "@playwright/test";`,
    ``,
    `test.use({ browserName: ${js(finding.browser)}${finding.viewport === "mobile" ? ", viewport: { width: 390, height: 844 }, hasTouch: true" : ""} });`,
    ...engineCode(finding.browser),
    ``,
    `test(${js(`${finding.id} ${finding.title}`)}, async ({ page }) => {`,
    `  const pageErrors: string[] = [];`,
    `  const failedRequests: string[] = [];`,
    `  page.on("pageerror", (error) => pageErrors.push(error.message));`,
    `  page.on("response", (response) => {`,
    `    if (response.status() >= 500) failedRequests.push(\`\${response.request().method()} \${response.url()} -> \${response.status()}\`);`,
    `  });`,
    `  page.on("requestfailed", (request) => failedRequests.push(\`\${request.method()} \${request.url()} -> \${request.failure()?.errorText}\`));`,
    ``,
    ...stepsCode(finding.steps),
    `  await page.waitForLoadState("networkidle").catch(() => undefined);`,
    ``,
  ];
  if (finding.category === "navigation" || (finding.category === "http-failure" && finding.steps.length === 1)) {
    lines.push(`  const response = await page.goto(${js(finding.url)});`);
    lines.push(`  expect(response?.status(), "page should load").toBeLessThan(400);`);
  } else if (finding.category === "form") {
    lines.push(`  // The server accepted an invalid email address. Expect a rejection instead.`);
    lines.push(`  expect(failedRequests, "the invalid submission should be rejected").not.toHaveLength(0);`);
  } else {
    lines.push(`  expect(pageErrors, "no unhandled exceptions").toEqual([]);`);
    if (failingRequests.length) lines.push(`  expect(failedRequests, "no failed requests").toEqual([]);`);
  }
  lines.push(`});`, ``);
  return lines.join("\n");
}

export function writeTests(dir: string, findings: Finding[]): Map<string, string> {
  const testsDir = path.join(dir, "tests");
  mkdirSync(testsDir, { recursive: true });
  const written = new Map<string, string>();
  for (const finding of findings) {
    if (finding.status !== "confirmed") continue;
    const file = path.join(testsDir, `${finding.id}.spec.ts`);
    writeFileSync(file, renderTest(finding));
    written.set(finding.id, path.relative(dir, file));
  }
  return written;
}
