import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_PAGES_PER_ROUTE } from "../../src/explorer/explore.js";
import type { RunResult } from "../../src/core/run.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";

// The shapes fixture has what the first AI-built benchmark apps had and the crawler could not get
// through: hash routes, forms in <details> and dialogs, disabled fields, and one-button forms.
describe("shapes fixture", () => {
  let fixture: Fixture;
  let result: RunResult & { log: string };
  let requests: string[];

  beforeAll(async () => {
    fixture = await startFixture("shapes", 4426);
    result = await runAgainst(fixture.url);
    requests = (await (await fetch(new URL("/__log", fixture.url))).json()) as string[];
  });

  afterAll(async () => {
    await fixture.stop();
  });

  const routes = () => result.pages.filter((page) => page.viewport === "desktop").map((page) => page.route);

  it("explores each hash route as a page of its own", () => {
    expect(routes()).toEqual(expect.arrayContaining(["/spa", "/spa#/archive", "/spa#/reports"]));
    // "#top" points inside the page: it is not a page.
    expect(result.pages.some((page) => page.url.includes("#top"))).toBe(false);
  });

  it("confirms the bug on a hash route, and nothing else", () => {
    // Nothing else: not the notes the page loads from its API, and not the request of the widget it embeds.
    expect(result.findings.map((finding) => `${finding.status} ${finding.route}`)).toEqual(["confirmed /spa#/reports"]);
    // The request to the API, on another origin, is part of the bug, under the API's host.
    expect(result.findings[0]?.title).toMatch(/fails: GET 127\.0\.0\.1:\d+\/spa\/summary → 500, then throws /);
    // The message differs by engine: "Cannot read properties of undefined", "can't access property", "undefined is not an object".
    expect(result.findings[0]?.evidence.console.map((event) => event.text).join(" ")).toContain("TypeError");
    expect(result.findings[0]?.steps[0]).toMatchObject({ kind: "navigate", url: expect.stringContaining("/spa#/reports") });
  });

  it("fills the form that a button opens in a dialog", () => {
    expect(requests).toContain("POST /spa/notes");
  });

  it("lets the writes through that come after an action, when the run may write", () => {
    expect(requests).toContain("PUT /spa/prefs");
    expect(requests).toContain("POST /spa/drafts");
  });

  it("lists the writes to the API on another origin in the write ledger", () => {
    expect(result.ledger.writes.some((write) => write.method === "POST" && new URL(write.url).pathname === "/spa/notes" && new URL(write.url).origin !== new URL(fixture.url).origin)).toBe(true);
  });

  it("opens a closed <details> to fill the form in it", () => {
    expect(requests).toContain("POST /board/rename");
  });

  it("fills a form around its disabled field", () => {
    expect(requests).toContain("POST /board/profile");
  });

  it("reaches the fifth form of a page when two before it have no fields", () => {
    expect(requests).toContain("POST /board/cards");
  });

  it("clicks the one-button form and the checkbox of a row that a form added", () => {
    expect(requests.some((request) => /^POST \/board\/cards\/\d+\/toggle$/.test(request))).toBe(true);
    expect(requests.some((request) => /^POST \/board\/cards\/\d+\/pin$/.test(request))).toBe(true);
  });

  it("submits a one-button form, and never the one that logs out", () => {
    expect(requests).toContain("POST /board/archive");
    expect(requests).not.toContain("POST /logout");
  });

  it("explores two pages of one template, not all five", () => {
    expect(routes().filter((route) => route === "/items/:id")).toHaveLength(MAX_PAGES_PER_ROUTE);
    expect(result.log).not.toContain("reached the limit");
  });
});

// What the run may not do without --allow-writes, on an app whose forms have no method and whose API
// is on another origin: send a write, to either origin, from any action.
describe("shapes fixture without --allow-writes", () => {
  let fixture: Fixture;
  let result: RunResult & { log: string };
  let requests: string[];

  beforeAll(async () => {
    fixture = await startFixture("shapes", 4450);
    result = await runAgainst(fixture.url, { allowWrites: false, verbose: true });
    requests = (await (await fetch(new URL("/__log", fixture.url))).json()) as string[];
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("sends no write to the app or to its API", () => {
    // Not even the ones that leave after the action returns: the sort a change handler saves, the draft
    // saved after typing stops, and the save the page sends on pagehide as the run loads the next page.
    expect(requests.filter((request) => /^(POST|PUT|PATCH|DELETE) /.test(request))).toEqual([]);
    expect(result.ledger.writes).toEqual([]);
  });

  it("says in the summary how many actions sent a blocked write", () => {
    expect(result.summary.blockedActions).toBeGreaterThan(0);
    expect(result.log).toMatch(/Not tested: \d+ actions? sent a write that was blocked/);
  });

  it("still reads what the pages load, and says what it blocked", () => {
    expect(requests).toContain("GET /spa/notes");
    // The draft the title's autosave sends is blocked too, and may be listed with the submit.
    expect(result.log).toMatch(/submitting the [^\n]* sends [^\n]*POST 127\.0\.0\.1:\d+\/spa\/notes[^\n]*, blocked without --allow-writes/);
  });

  it("reports the API failure, and nothing the blocked writes caused", () => {
    expect(result.findings.map((finding) => `${finding.status} ${finding.route}`)).toEqual(["confirmed /spa#/reports"]);
  });
});
