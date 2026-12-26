import { describe, expect, it } from "vitest";
import type { BrowserAction, Capture, Finding } from "../../src/core/types.js";
import { freshValue, isRunAddress, ownAddressCode, replayValues, Signups, submitAccepted, uniqueValues } from "../../src/findings/identity.js";
import { findingSchema } from "../../src/findings/schema.js";
import { renderTest } from "../../src/report/tests.js";

const TAG = "bma-7f3a1c";
const EMAIL = `qa.tester+${TAG}@example.com`;

const signup = (email = EMAIL): BrowserAction[] => [
  { kind: "navigate", url: "http://app.test/signup", description: "/signup" },
  { kind: "fill", locator: { label: "Name" }, value: `Test User ${TAG}`, description: `fill Name "Test User ${TAG}"` },
  { kind: "fill", locator: { label: "Email" }, value: email, description: `fill Email "${email}"` },
  { kind: "fill", locator: { label: "Password" }, value: "Passw0rd!Test", description: 'fill Password "Passw0rd!Test"' },
  { kind: "submit", locator: { role: "button", name: "Sign up" }, description: 'click "Sign up"' },
];

const capture = (network: Capture["network"]): Capture => ({ pageErrors: [], consoleErrors: [], network, navigations: [] });
const ORIGIN = "http://app.test";

describe("addresses a run registers", () => {
  it("knows an address the run made up from any other value", () => {
    expect(isRunAddress(EMAIL, TAG)).toBe(true);
    expect(isRunAddress(`o'brien+${TAG}@example.com`, TAG)).toBe(true);
    expect(isRunAddress("admin@example.com", TAG)).toBe(false);
    expect(isRunAddress(`Test User ${TAG}`, TAG)).toBe(false);
    expect(isRunAddress(`qa.tester.${TAG}.example.com`, TAG)).toBe(false);
    expect(isRunAddress(EMAIL, undefined)).toBe(false);
  });

  it("takes a submit as accepted only when it wrote to the application or its API and nothing was refused", () => {
    expect(submitAccepted(capture([{ method: "POST", url: "http://app.test/signup", status: 303, resourceType: "document" }]), ORIGIN)).toBe(true);
    expect(submitAccepted(capture([{ method: "POST", url: "http://api.app.test/signup", status: 201, resourceType: "fetch" }]), ORIGIN)).toBe(true);
    expect(submitAccepted(capture([{ method: "POST", url: "http://app.test/api/signup", status: 409, resourceType: "fetch" }]), ORIGIN)).toBe(false);
    expect(submitAccepted(capture([{ method: "POST", url: "http://api.app.test/signup", status: 400, resourceType: "fetch" }]), ORIGIN)).toBe(false);
    expect(submitAccepted(capture([{ method: "POST", url: "http://app.test/api/signup", failure: "net::ERR_FAILED", resourceType: "fetch" }]), ORIGIN)).toBe(false);
    expect(submitAccepted(capture([{ method: "POST", url: "http://api.app.test/signup", failure: "net::ERR_FAILED", resourceType: "fetch" }]), ORIGIN)).toBe(false);
    // A search form, a GraphQL query POST, a cross-origin document POST, or a third-party vendor registers nothing.
    expect(submitAccepted(capture([{ method: "GET", url: "http://app.test/search?q=a", status: 200, resourceType: "document" }]), ORIGIN)).toBe(false);
    expect(submitAccepted(capture([{ method: "POST", url: "http://api.app.test/graphql", status: 200, resourceType: "fetch", graphqlRead: true }]), ORIGIN)).toBe(false);
    expect(submitAccepted(capture([{ method: "POST", url: "http://other.test/form", status: 200, resourceType: "document" }]), ORIGIN)).toBe(false);
    expect(submitAccepted(capture([{ method: "POST", url: "https://api.segment.io/v1/t", status: 200, resourceType: "fetch" }]), ORIGIN)).toBe(false);
    expect(submitAccepted(capture([{ method: "POST", url: "http://app.test/ingest/e", status: 200, resourceType: "fetch" }]), ORIGIN)).toBe(false);
  });

  it("marks the address of an accepted signup, and gives the signup as the steps that made the account", () => {
    const signups = new Signups(TAG);
    const steps = signup();
    const account = signups.submitted(steps, { accepted: true, signedIn: true });
    expect(steps.map((step) => step.unique)).toEqual([undefined, undefined, true, undefined, undefined]);
    expect(account?.map((step) => step.description)).toEqual(steps.map((step) => step.description));
    expect(uniqueValues(account!)).toEqual([EMAIL]);
    expect(signups.has(EMAIL)).toBe(true);
  });

  it("leaves a refused signup as recorded, so its replay is refused the same way", () => {
    const signups = new Signups(TAG);
    const steps = signup();
    expect(signups.submitted(steps, { accepted: false, signedIn: false })).toBeUndefined();
    expect(steps.some((step) => step.unique)).toBe(false);
    expect(signups.has(EMAIL)).toBe(false);
  });

  it("takes a login with a registered address as the account of the signup that registered it", () => {
    const signups = new Signups(TAG);
    const first = signups.submitted(signup(), { accepted: true, signedIn: true });
    const login: BrowserAction[] = [
      { kind: "navigate", url: "http://app.test/login", description: "/login" },
      { kind: "fill", locator: { label: "Email" }, value: EMAIL, description: `fill Email "${EMAIL}"` },
      { kind: "submit", description: "press Enter" },
    ];
    // A login must type the address that is registered, so it stays as recorded.
    expect(signups.submitted(login, { accepted: true, signedIn: true })).toEqual(first);
    expect(login.some((step) => step.unique)).toBe(false);
  });

  it("marks an address a form registered without signing in, and gives no account for it", () => {
    const signups = new Signups(TAG);
    const invite: BrowserAction[] = [
      { kind: "fill", locator: { label: "Teammate email" }, value: `mate.${TAG}@example.com`, description: "fill Teammate email" },
      { kind: "submit", description: "press Enter" },
    ];
    expect(signups.submitted(invite, { accepted: true, signedIn: false })).toBeUndefined();
    expect(invite[0]!.unique).toBe(true);
  });

  it("leaves an address the run did not make up alone", () => {
    const signups = new Signups(TAG);
    const steps = signup("admin@example.com");
    expect(signups.submitted(steps, { accepted: true, signedIn: true })).toBeUndefined();
    expect(steps.some((step) => step.unique)).toBe(false);
  });

  it("lists every accepted run address in registration order without duplicates", () => {
    const signups = new Signups(TAG);
    const second = `o'brien+${TAG}@example.com`;
    signups.submitted(signup(EMAIL), { accepted: true, signedIn: true });
    signups.submitted(signup(EMAIL), { accepted: true, signedIn: true });
    signups.submitted(signup(second), { accepted: true, signedIn: false });
    expect(signups.addresses()).toEqual([EMAIL, second]);
  });

  it("records accepted non-email tagged fills in values() without duplicates or refused values", () => {
    const signups = new Signups(TAG);
    const rename: BrowserAction[] = [
      { kind: "fill", locator: { label: "Name" }, value: `O'Brien ${TAG}`, description: `fill Name "O'Brien ${TAG}"` },
      { kind: "fill", locator: { label: "Email" }, value: EMAIL, description: `fill Email "${EMAIL}"` },
      { kind: "fill", locator: { label: "Note" }, value: "plain text without tag", description: 'fill Note "plain text without tag"' },
      { kind: "submit", description: "click Save" },
    ];
    signups.submitted(rename, { accepted: false, signedIn: false });
    expect(signups.values()).toEqual([]);

    signups.submitted(rename, { accepted: true, signedIn: false });
    signups.submitted(rename, { accepted: true, signedIn: false });
    expect(signups.values()).toEqual([`O'Brien ${TAG}`]);
  });
});

describe("the values of a replay", () => {
  const marked = (): BrowserAction[] => {
    const steps = signup();
    steps[2]!.unique = true;
    return [...steps, { kind: "click", locator: { role: "button", name: `Account of ${EMAIL}` }, description: `click "Account of ${EMAIL}"` }];
  };

  it("keeps the run tag and the domain in the address it makes", () => {
    expect(freshValue(EMAIL, "k3x9aa")).toBe(`qa.tester+${TAG}-k3x9aa@example.com`);
    expect(freshValue(`o'brien+${TAG}@example.com`, "k3x9aa")).toBe(`o'brien+${TAG}-k3x9aa@example.com`);
  });

  it("replays steps that registered no address as recorded", () => {
    const steps = signup();
    const values = replayValues(steps);
    expect(values.changed).toBe(false);
    expect(values.steps(steps)).toBe(steps);
    expect(values.fresh({ kind: "visible_text", value: EMAIL })).toEqual({ kind: "visible_text", value: EMAIL });
  });

  it("types its own address wherever the steps use the registered one, and leaves the descriptions", () => {
    const steps = marked();
    const values = replayValues(steps, "k3x9aa");
    const own = `qa.tester+${TAG}-k3x9aa@example.com`;
    const replayed = values.steps(steps);
    expect(values.changed).toBe(true);
    expect(replayed[2]).toMatchObject({ value: own, description: `fill Email "${EMAIL}"`, unique: true });
    expect(replayed[5]!.locator).toEqual({ role: "button", name: `Account of ${own}` });
    // Nothing else changes: the name carries the tag too, and is typed as recorded.
    expect(replayed[1]!.value).toBe(`Test User ${TAG}`);
    expect(replayed[3]!.value).toBe("Passw0rd!Test");
    // The recorded steps are not touched.
    expect(steps[2]!.value).toBe(EMAIL);
  });

  it("puts a check in the replay's values and what the replay saw back in the recorded ones", () => {
    const values = replayValues(marked(), "k3x9aa");
    const own = `qa.tester+${TAG}-k3x9aa@example.com`;
    expect(values.fresh({ kind: "element_state", value: "hidden", element: { text: EMAIL } })).toEqual({ kind: "element_state", value: "hidden", element: { text: own } });
    const seen = capture([{ method: "GET", url: `http://app.test/api/users?email=${encodeURIComponent(own)}`, status: 500, resourceType: "fetch" }]);
    seen.pageErrors.push({ type: "pageerror", text: `Error: no profile for ${own}` });
    const recorded = values.recorded(seen);
    expect(recorded.network[0]!.url).toBe(`http://app.test/api/users?email=${encodeURIComponent(EMAIL)}`);
    expect(recorded.pageErrors[0]!.text).toBe(`Error: no profile for ${EMAIL}`);
    expect(values.recorded(undefined)).toBeUndefined();
  });

  it("gives two replays two addresses", () => {
    const steps = marked();
    const typed = new Set([1, 2, 3, 4, 5].map(() => replayValues(steps).steps(steps)[2]!.value));
    expect(typed.size).toBe(5);
  });
});

describe("the exported test of steps that registered an address", () => {
  const finding = (): Finding => {
    const steps = signup();
    steps[2]!.unique = true;
    return {
      id: "BMA-0001",
      title: "The dashboard greets a new account by its email address",
      category: "interaction",
      severity: "low",
      confidence: "high",
      status: "confirmed",
      url: "http://app.test/app",
      route: "/app",
      browser: "chromium",
      viewport: "desktop",
      description: "",
      expected: "A greeting by name.",
      actual: "A greeting by email address.",
      steps,
      evidence: { console: [], network: [], summary: "" },
      timestamp: "2026-11-09T00:00:00.000Z",
      reproduction: { attempted: true, succeeded: true, note: "Reproduced in a fresh browser context." },
      assertion: { kind: "element_state", value: "visible", element: { text: `Welcome, ${EMAIL}` } },
      signature: "agent:/app:greeting",
    };
  };

  it("passes every string that holds the address through fresh(), in the steps and in the check", () => {
    const code = renderTest(finding());
    expect(code).toContain(`const nonce = Math.random().toString(36).slice(2, 8).padEnd(6, "0");`);
    expect(code).toContain(`const fresh = (text: string) => text.split(${JSON.stringify(EMAIL)}).join(${JSON.stringify(`qa.tester+${TAG}-`)} + nonce + "@example.com")`);
    expect(code).toContain(`.fill(fresh(${JSON.stringify(EMAIL)}));`);
    expect(code).toContain(`page.getByText(fresh(${JSON.stringify(`Welcome, ${EMAIL}`)}), { exact: true })`);
    expect(code).toContain(`.fill("Test User ${TAG}");`);
    // The title and the comments name the recorded address.
    expect(code).toContain(`test("BMA-0001 The dashboard greets a new account by its email address"`);
    expect(code).toContain(`// Bug: "Welcome, ${EMAIL}" is visible.`);
  });

  it("writes the test of other steps as before", () => {
    const plain = finding();
    plain.steps[2]!.unique = undefined;
    const code = renderTest(plain);
    expect(code).not.toContain("fresh(");
    expect(code).not.toContain("nonce");
  });

  it("leaves a comment line and a string without the address alone", () => {
    const own = ownAddressCode(finding().steps)!;
    expect(own.wrap(`  // fill "${EMAIL}"`)).toBe(`  // fill "${EMAIL}"`);
    expect(own.wrap(`  await page.getByLabel("Email", { exact: true }).fill("a \\"quoted\\" name");`)).toBe(`  await page.getByLabel("Email", { exact: true }).fill("a \\"quoted\\" name");`);
    expect(ownAddressCode(signup())).toBeUndefined();
  });

  it("checks after every navigation that saved cookies still sign in", () => {
    const stateful = finding();
    stateful.steps = [{ kind: "navigate", url: "http://app.test/app/projects/1", description: "/app/projects/1" }, { kind: "click", locator: { role: "button", name: "Mark all done" }, description: 'click "Mark all done"' }];
    stateful.assertion = { kind: "http_status", method: "POST", url: "http://app.test/api/projects/1/done", value: "500" };
    stateful.reproduction = { attempted: true, succeeded: true, note: "", storageState: "state/BMA-0001.json", signedOutUrl: "http://app.test/login" };
    const lines = renderTest(stateful).split("\n");
    const goto = lines.findIndex((line) => line.includes(`page.goto("http://app.test/app/projects/1")`));
    expect(lines[goto + 1]).toBe("  stillSignedIn();");
    expect(lines.join("\n")).toContain(`expect(at.pathname + at.hash, "the saved cookies should still sign in").not.toBe("/login");`);
    // Without a known signed-out address there is nothing to compare with.
    stateful.reproduction.signedOutUrl = undefined;
    expect(renderTest(stateful)).not.toContain("stillSignedIn");
  });

  it("keeps the marker and the signed-out address in findings.json", () => {
    const saved = finding();
    saved.reproduction = { ...saved.reproduction, storageState: "state/BMA-0001.json", signedOutUrl: "http://app.test/login" };
    const parsed = findingSchema.parse(saved);
    expect(parsed.steps[2]!.unique).toBe(true);
    expect(parsed.reproduction.signedOutUrl).toBe("http://app.test/login");
  });
});
