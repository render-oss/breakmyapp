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
    expect(result.findings.map((finding) => `${finding.status} ${finding.route}`)).toEqual(["confirmed /spa#/reports"]);
    // The message differs by engine: "Cannot read properties of undefined", "can't access property", "undefined is not an object".
    expect(result.findings[0]?.evidence.summary).toContain("TypeError");
    expect(result.findings[0]?.steps[0]).toMatchObject({ kind: "navigate", url: expect.stringContaining("/spa#/reports") });
  });

  it("fills the form that a button opens in a dialog", () => {
    expect(requests).toContain("POST /spa/notes");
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

  it("fills placeholder-only, broken-for, aria-label, duplicate-aria, and unlabeled-select controls without getByLabel timeouts", async () => {
    const labelRun = await runAgainst(`${fixture.url}labels`, { maxPages: 1, viewport: "desktop" });
    const submitted = (await (await fetch(new URL("/__labels", fixture.url))).json()) as Array<{ path: string; fields?: Record<string, string>; sort?: string }>;
    expect(submitted.some((entry) => entry.path === "/labels/placeholder" && Boolean(entry.fields?.email))).toBe(true);
    expect(submitted.some((entry) => entry.path === "/labels/broken-for" && entry.fields?.["user[name]"] !== "TJ")).toBe(true);
    const ariaForm = submitted.find((entry) => entry.path === "/labels/aria-and-wrapped");
    expect(ariaForm?.fields?.q).toBeTruthy();
    expect(ariaForm?.fields?.dup1).toBeTruthy();
    expect(ariaForm?.fields?.dup2).toBeTruthy();
    expect(ariaForm?.fields?.multi_email).toBeTruthy();
    expect(ariaForm?.fields?.shared_a).toBeTruthy();
    expect(ariaForm?.fields?.shared_b).toBeTruthy();
    expect(submitted.some((entry) => entry.path === "/labels/sort" && entry.sort === "oldest")).toBe(true);
    const labelPage = labelRun.pages.find((page) => page.route === "/labels");
    const formFields = labelPage?.forms[2]?.fields ?? [];
    expect(formFields.find((field) => field.name === "cat")?.label).toBe("Category");
    expect(formFields.find((field) => field.name === "cat")?.locator).toEqual({ css: expect.any(String) });
    expect(formFields.find((field) => field.name === "notes")?.locator).toEqual({ css: expect.any(String) });
    expect(formFields.find((field) => field.name === "multi_email")?.locator).toEqual({ css: "#multi-em" });
    expect(formFields.find((field) => field.name === "shared_a")?.locator).toEqual({ css: "#blank-a" });
    expect(formFields.find((field) => field.name === "shared_b")?.locator).toEqual({ css: "#blank-b" });
  });

  it("submits standalone non-form text inputs with Enter, discovers added row checkboxes, and respects action policy", async () => {
    const readOnly = await runAgainst(`${fixture.url}standalone`, { allowWrites: false, maxPages: 1, viewport: "desktop" });
    const beforeWrites = (await (await fetch(new URL("/__standalone", fixture.url))).json()) as {
      items: Array<{ id: number; title: string; done: boolean }>;
      notified: boolean;
      formNotified: boolean;
      digest: boolean;
      deletedAccount: boolean;
      afterDismiss: boolean;
    };
    expect(beforeWrites).toEqual({
      items: [],
      notified: false,
      formNotified: false,
      digest: false,
      deletedAccount: false,
      afterDismiss: false,
    });
    expect(readOnly.summary.notTested?.count).toBeGreaterThanOrEqual(2);

    const writeRun = await runAgainst(`${fixture.url}standalone`, { allowWrites: true, maxPages: 1, viewport: "desktop" });
    const afterWrites = (await (await fetch(new URL("/__standalone", fixture.url))).json()) as typeof beforeWrites;
    expect(afterWrites.deletedAccount).toBe(false);
    expect(afterWrites.notified).toBe(true);
    expect(afterWrites.formNotified).toBe(false);
    expect(afterWrites.digest).toBe(true);
    expect(afterWrites.items).toHaveLength(1);
    expect(afterWrites.items[0]?.title).toContain("bma-");
    expect(afterWrites.items[0]?.done).toBe(true);
    // Synthetic search query 404 after replaceState must not report a false positive.
    expect(writeRun.findings).toEqual([]);
    const page = writeRun.pages.find((entry) => entry.route === "/standalone");
    expect(page?.buttons.find((button) => button.name === "Notify team")?.locator).toEqual({
      css: "#notify-team",
      role: "checkbox",
      name: "Notify team",
    });
    expect(page?.buttons.find((button) => button.name === "Email digest")?.locator).toEqual({
      role: "checkbox",
      name: "Email digest",
    });

    const guardRun = await runAgainst(`${fixture.url}standalone-guard`, { allowWrites: true, maxPages: 1, viewport: "desktop" });
    const afterGuard = (await (await fetch(new URL("/__standalone", fixture.url))).json()) as typeof beforeWrites;
    expect(afterGuard.deletedAccount).toBe(false);
    expect(afterGuard.afterDismiss).toBe(false);
    expect(guardRun.findings.filter((finding) => finding.status === "confirmed").map((finding) => finding.title)).toEqual([
      'Dismissing "Archive note?" still sends POST /standalone/after-dismiss',
    ]);
  });
});
