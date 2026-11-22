import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunResult } from "../../src/core/run.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";

// The apostrophe check decides from what the application and the page do, not from English wording:
// an address with an apostrophe is a finding when the form refuses it, and accepts the same values
// with a plain address. Each fixture has signup forms that no page links to, so no other test's crawl
// reaches them. Each run starts on one: a run uses one address for every signup form.
describe("signup checks", () => {
  let broken: Fixture;
  let fixed: Fixture;
  let healthy: Fixture;
  type Run = RunResult & { log: string };
  let found: Run;
  let afterFix: Run;
  let correct: { konto: Run; join: Run; members: Run };
  const run = (fixture: Fixture, page: string) => runAgainst(new URL(page, fixture.url).href, { verbose: true });

  beforeAll(async () => {
    [broken, fixed, healthy] = await Promise.all([startFixture("broken", 4430), startFixture("broken", 4431, { FIXED: "1" }), startFixture("healthy", 4432)]);
    const runs = await Promise.all([
      run(broken, "/inscription"),
      run(fixed, "/inscription"),
      run(healthy, "/konto"),
      run(healthy, "/join"),
      run(healthy, "/members"),
    ]);
    [found, afterFix] = runs;
    correct = { konto: runs[2], join: runs[3], members: runs[4] };
  });

  afterAll(async () => {
    await Promise.all([broken?.stop(), fixed?.stop(), healthy?.stop()]);
  });

  it("confirms an address with an apostrophe refused in French, when the same values with a plain address are accepted", () => {
    const finding = found.findings.find((item) => item.route === "/inscription");
    expect(finding, found.log).toMatchObject({ status: "confirmed", assertion: { kind: "visible_text", value: "Adresse courriel invalide." } });
    // The steps type the valid name and password, and the apostrophe only in the address.
    const typed = finding?.steps.filter((step) => step.kind === "fill").map((step) => step.value) ?? [];
    expect(typed.some((value) => value?.startsWith("o'brien+"))).toBe(true);
    expect(typed.filter((value) => value?.includes("'"))).toHaveLength(1);
    expect(found.log).toMatch(/refused o'brien\S+ and accepted the same values with qa\.tester\S+/);
    expect(found.findings.map((item) => item.route)).toEqual(["/inscription"]);
  });

  it("finds nothing once it is fixed", () => {
    expect(afterFix.findings.map((item) => item.title)).toEqual([]);
  });

  it("reports nothing on correct German forms, and says why the check decided nothing", () => {
    expect(correct.konto.findings.map((item) => item.title)).toEqual([]);
    // A German sign-in that refuses an address it does not know.
    expect(correct.konto.log).toMatch(/skipped the apostrophe-email check on \/anmelden: it refused o'brien\S+, but its valid values registered no new address, as a sign-in form's do/);
    // A signup that refused the apostrophe values for the user name, and accepted the address alone.
    expect(correct.konto.log).toMatch(/on \/konto accepted o'brien\S+ with the valid values: its refusal of the apostrophe values was about another field/);
  });

  it("reports nothing on a page that answers every failed signup with \"already registered\"", () => {
    expect(correct.join.findings.map((item) => item.title), correct.join.log).toEqual([]);
  });

  it("does not take a refusal of the run's own phone number, typed again, as a refusal of the address", () => {
    expect(correct.members.findings.map((item) => item.title), correct.members.log).toEqual([]);
    // The check could not decide there, and its coverage says so: /members is a page it skipped, not one it ran on.
    const apostrophe = correct.members.summary.checks?.find((check) => check.id === "apostrophe-email");
    expect(apostrophe?.ran).toEqual([]);
    expect(apostrophe?.skipped).toContainEqual({
      route: "/members",
      reason: expect.stringMatching(/^it refused o'brien\S+, and the same values with qa\.tester\S+ as well \(POST \/api\/members → 409\): the refusal is not about the apostrophe$/),
    });
  });
});
