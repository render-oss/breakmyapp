import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import { ScriptedProvider } from "../helpers/scriptedprovider.js";

// /tasks of the shapes fixture lists open tasks above done ones, each row with a one-button form.
// The app is correct. What changes is which row a selector by position finds: a ref from a list
// taken before the rows moved names another button after it.
describe("refs after the page changed", () => {
  let fixture: Fixture;

  beforeEach(async () => {
    fixture = await startFixture("shapes", 4427);
  });

  afterEach(async () => {
    await fixture.stop();
  });

  const requests = async () => (await (await fetch(new URL("/__log", fixture.url))).json()) as string[];
  const toggles = async () => (await requests()).filter((request) => /^POST \/tasks\/\d+\/toggle$/.test(request));

  it("refuses a ref whose selector finds another control, after a reload and after the page renders again", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/tasks" } }] },
      // f1 adds a task, f2 is "Mark as done" of Write report, f3 is "Mark as not done" of Book flights, the second row.
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      // The form answers with a redirect to the same address, so the page loads again and the refs stay.
      { calls: [{ name: "fill_input", input: { ref: "f1.title", value: "Buy milk" } }] },
      { calls: [{ name: "press_key", input: { key: "Enter", ref: "f1.title" } }] },
      // The second row is now Buy milk, whose button is "Mark as done".
      { calls: [{ name: "click_element", input: { ref: "f3.submit" } }] },
      { calls: [{ name: "hover_element", input: { ref: "f3.submit" } }] },
      // A ref whose row did not move still works without a new list.
      { calls: [{ name: "inspect_element", input: { ref: "f2.submit" } }] },
      // f3 is "Mark as done" of Buy milk, f4 is "Mark as not done" of Book flights, now the third row.
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      // Reverses the rows in the page, with no request: Book flights is first.
      { calls: [{ name: "click_element", input: { ref: "b1" } }] },
      { calls: [{ name: "click_element", input: { ref: "f2.submit" } }] },
      { calls: [{ name: "click_element", input: { ref: "f4.submit" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      // After a new list the ref names what it says: f2 is "Mark as not done" of Book flights.
      { calls: [{ name: "click_element", input: { ref: "f2.submit" } }] },
    ]);

    await runAgainst(fixture.url, { maxPages: 1, agent: { provider, maxSteps: 20, maxTokens: 1_000_000, maxActions: 30 } });

    const firstList = JSON.stringify(provider.resultData(1, 0).forms);
    expect(firstList).toContain('{"ref":"f3.submit","text":"Mark as not done"}');
    expect(provider.resultData(3, 0).appeared).toContain("1 of 3 done");

    const refused = provider.resultData(4, 0);
    expect(refused.error).toBe(
      'Ref "f3.submit" was listed as the submit button "Mark as not done", and the element there is now the submit button "Mark as done". Nothing was done. Call list_interactive_elements again and use the ref it gives.',
    );
    expect(provider.results[4]![0]!.isError).toBe(true);
    // Every tool that takes a ref refuses it, not only a click.
    expect(provider.resultData(5, 0).error).toContain('the element there is now the submit button "Mark as done"');
    expect(provider.resultData(6, 0)).toMatchObject({ tag: "button", text: "Mark as done" });

    expect(JSON.stringify(provider.resultData(7, 0).forms)).toContain('{"ref":"f4.submit","text":"Mark as not done"}');
    expect(provider.resultData(8, 0).error).toBeUndefined();
    expect(provider.resultData(9, 0).error).toContain('Ref "f2.submit" was listed as the submit button "Mark as done", and the element there is now the submit button "Mark as not done"');
    expect(provider.resultData(10, 0).error).toContain('Ref "f4.submit" was listed as the submit button "Mark as not done", and the element there is now the submit button "Mark as done"');

    expect(provider.resultData(12, 0).error).toBeUndefined();
    expect(provider.resultData(12, 0).appeared).toContain("0 of 3 done");
    // The refused refs clicked nothing: the one task that changed is the one the last click names.
    expect(await toggles()).toEqual(["POST /tasks/2/toggle"]);
  });

  it("does not replay a click on a button that now has another name", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/tasks" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      // Marks Book flights, the second row, as not done. Its button there now says "Mark as done".
      { calls: [{ name: "click_element", input: { ref: "f3.submit" } }] },
      // Not what the page shows, which is 0 of 2 done. A replay that clicked the second row again would make it true.
      {
        calls: [
          {
            name: "propose_bug",
            input: { title: "Mark as not done leaves the task done", impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention", expected: "0 of 2 done", actual: "1 of 2 done", visible_text: "1 of 2 done" },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);

    const result = await runAgainst(fixture.url, { maxPages: 1, agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 30 } });

    expect(provider.resultData(2, 0).appeared).toContain("0 of 2 done");
    expect(provider.resultData(3, 0).steps).toEqual(["/tasks", 'click "Mark as not done"']);
    expect(provider.resultData(4, 0).status).toBe("suspected");
    expect(result.findings.filter((finding) => finding.status === "confirmed")).toEqual([]);
    // The replay clicked nothing: the only change is the agent's own click.
    expect(await toggles()).toEqual(["POST /tasks/2/toggle"]);
  });
});
