import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunResult } from "../../src/core/run.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";

// The signup checks decide from what the application and the page do, not from English wording:
// a second signup is a finding when the page answers it as it answers a request that failed, and an
// address with an apostrophe when the form refuses it with only the address changed from values it
// accepted. Each fixture has signup forms in other languages that no page links to, so no other
// test's crawl reaches them. Each run starts on one: a run uses one address for every signup form.
describe("signup checks in other languages", () => {
  let broken: Fixture;
  let fixed: Fixture;
  let healthy: Fixture;
  type Run = RunResult & { log: string };
  let found: { registro: Run; inscription: Run };
  let afterFix: { registro: Run; inscription: Run };
  let correct: { konto: Run; registro: Run };
  const run = (fixture: Fixture, page: string) => runAgainst(new URL(page, fixture.url).href, { verbose: true });

  beforeAll(async () => {
    [broken, fixed, healthy] = await Promise.all([startFixture("broken", 4430), startFixture("broken", 4431, { FIXED: "1" }), startFixture("healthy", 4432)]);
    const runs = await Promise.all([run(broken, "/registro"), run(broken, "/inscription"), run(fixed, "/registro"), run(fixed, "/inscription"), run(healthy, "/konto"), run(healthy, "/registro")]);
    found = { registro: runs[0], inscription: runs[1] };
    afterFix = { registro: runs[2], inscription: runs[3] };
    correct = { konto: runs[4], registro: runs[5] };
  });

  afterAll(async () => {
    await Promise.all([broken?.stop(), fixed?.stop(), healthy?.stop()]);
  });

  it("confirms a second signup answered with the page's message for any failure, in Spanish", () => {
    const finding = found.registro.findings.find((item) => item.route === "/registro");
    expect(finding, found.registro.log).toMatchObject({
      status: "confirmed",
      title: expect.stringContaining("Algo salió mal."),
      assertion: { kind: "visible_text", value: "Algo salió mal." },
    });
    expect(found.registro.log).toContain('shows "Algo salió mal.", as for a request that fails');
  });

  it("confirms an address with an apostrophe refused in French, with only the address changed from the values the form accepted", () => {
    const finding = found.inscription.findings.find((item) => item.route === "/inscription");
    expect(finding, found.inscription.log).toMatchObject({ status: "confirmed", assertion: { kind: "visible_text", value: "Adresse courriel invalide." } });
    // The steps type the valid name and password, and the apostrophe only in the address.
    const typed = finding?.steps.filter((step) => step.kind === "fill").map((step) => step.value) ?? [];
    expect(typed.some((value) => value?.startsWith("o'brien+"))).toBe(true);
    expect(typed.filter((value) => value?.includes("'"))).toHaveLength(1);
  });

  it("finds those two and nothing else, and nothing once they are fixed", () => {
    expect(found.registro.findings.map((item) => item.route)).toEqual(["/registro"]);
    expect(found.inscription.findings.map((item) => item.route)).toEqual(["/inscription"]);
    expect([...afterFix.registro.findings, ...afterFix.inscription.findings].map((item) => item.title)).toEqual([]);
    // The fixed page says the address is registered, which it does not say for a failed request.
    expect(afterFix.registro.log).toContain('shows "Este correo ya está registrado.", which the page does not show when the request fails; not a finding');
    // The French page always did, and its second signup was never a finding.
    expect(found.inscription.log).toContain('shows "Cette adresse est déjà utilisée.", which the page does not show when the request fails; not a finding');
  });

  it("reports nothing on correct forms in other languages, and says why each check decided nothing", () => {
    expect([...correct.konto.findings, ...correct.registro.findings].map((item) => item.title)).toEqual([]);
    // A slow check for a registered address, answered in Spanish while the page shows "Comprobando".
    expect(correct.registro.log).toContain('shows "Este correo ya está registrado.", which the page does not show when the request fails; not a finding');
    // A second signup turned away with a 429 and the page's generic message.
    expect(correct.konto.log).toMatch(/a second signup with \S+ on \/konto was rate limited; not a finding/);
    // A German sign-in that refuses an address it does not know.
    expect(correct.konto.log).toMatch(/on \/anmelden refused o'brien\S+, but its valid values registered no new address, as a sign-in form's do; not checked/);
    // A signup that refused the apostrophe values for the user name, and accepted the address alone.
    expect(correct.konto.log).toMatch(/on \/konto accepted o'brien\S+ with the valid values: its refusal of the apostrophe values was about another field/);
  });
});
