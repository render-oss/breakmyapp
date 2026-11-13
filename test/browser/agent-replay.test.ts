import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import { ScriptedProvider } from "../helpers/scriptedprovider.js";

// Part 2 of the scripted-agent tests (see agent.test.ts).
describe("AI exploration with a scripted provider", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startFixture("broken", 4423);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("runs AI exploration after the crawl hits its time cap", async () => {
    const provider = new ScriptedProvider([{ calls: [{ name: "navigate_internal", input: { path: "/reports" } }] }]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      timeoutMs: 1,
      agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 },
    });
    expect(result.summary.agent).toContain("scripted script-v1");
    expect(result.findings.find((item) => item.title.startsWith("Loading /reports fails"))?.status).toBe("confirmed");
  });

  it("clicks a link for real and catches the missing page behind it", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const { links } = JSON.parse(previous[0]!.content) as { links: Array<{ ref: string; text: string }> };
          const docs = links.find((link) => link.text === "Docs");
          return [{ name: "click_element", input: { ref: docs?.ref ?? "l0" } }];
        },
      },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 },
    });
    expect(provider.resultData(2, 0).navigated).toBe(true);
    const finding = result.findings.find((item) => /Link "Docs" on \/ points to a missing page \(\/docs → 404\)/.test(item.title));
    expect(finding?.status, result.findings.map((item) => item.title).join(" | ")).toBe("confirmed");
    expect(finding?.steps.map((step) => step.description)).toEqual(["/", 'click "Docs"']);
  });

  it("refuses to click a hidden link and says how to reach it", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const { links } = JSON.parse(previous[0]!.content) as { links: Array<{ ref: string; hidden?: boolean }> };
          const hidden = links.find((link) => link.hidden);
          return [{ name: "click_element", input: { ref: hidden?.ref ?? "l0" } }];
        },
      },
    ]);
    await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 },
    });
    const links = (JSON.parse(provider.results[1]![0]!.content) as { links: Array<{ text: string; hidden?: boolean }> }).links;
    expect(links.find((link) => link.text === "Plans (hidden menu)")?.hidden).toBe(true);
    expect(links.find((link) => link.text === "Docs")?.hidden).toBeUndefined();
    expect(provider.resultData(2, 0).error).toMatch(/not visible.*navigate_internal/);
  });

  it("verifies visible text inside an iframe", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "The home page embeds a widget marked for testing purposes only",
              impact: "cosmetic", why_expected: "The page should do what it says it does.", basis: "convention",
              expected: "No test-mode notice on a production page.",
              actual: 'An embedded widget says "This widget is for testing purposes only."',
              visible_text: "for testing purposes only",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 },
    });
    expect(provider.resultData(2, 0).status).toBe("confirmed");
    expect(result.findings.find((item) => item.title.startsWith("The home page embeds"))?.status).toBe("confirmed");
  });

  it("reproduces a bug that needs stored state with the session's storage when a fresh context cannot", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
      { calls: [{ name: "navigate_internal", input: { path: "/notice" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "The notice page greets a visitor who never signed in",
              impact: "cosmetic", why_expected: "The page should do what it says it does.", basis: "convention",
              expected: "No greeting for an anonymous visitor.",
              actual: 'The page says "Welcome back".',
              visible_text: "Welcome back",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 6, maxTokens: 1_000_000, maxActions: 5 },
    });
    expect(provider.resultData(3, 0).status).toBe("confirmed");
    const finding = result.findings.find((item) => item.title.startsWith("The notice page"));
    expect(finding?.steps.map((step) => step.description)).toEqual(["/notice"]);
    expect(finding?.reproduction.note).toMatch(/cookies and local storage/);
  });

  it("refuses visible text that the steps typed into a field", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/settings" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      { calls: [{ name: "fill_input", input: { ref: "f1.display", value: "Zoë Tester" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "The display name field keeps the typed value",
              impact: "cosmetic", why_expected: "The page should do what it says it does.", basis: "convention",
              expected: "Something else.",
              actual: "The field shows the typed name.",
              visible_text: "Zoë Tester",
            },
          },
        ],
      },
    ]);
    await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 6, maxTokens: 1_000_000, maxActions: 5 },
    });
    expect(provider.resultData(3, 0).error).toMatch(/text the steps type into a field/);
  });

  it("confirms a hypothesis by the address a click ends on", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const { links } = JSON.parse(previous[0]!.content) as { links: Array<{ ref: string; text: string }> };
          return [{ name: "click_element", input: { ref: links.find((link) => link.text === "Docs")?.ref ?? "l0" } }];
        },
      },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "The Docs link in the header opens the docs path",
              impact: "cosmetic", why_expected: "The page should do what it says it does.", basis: "convention",
              expected: "Another page.",
              actual: "The docs path opens.",
              url_contains: "/docs",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 6, maxTokens: 1_000_000, maxActions: 5 },
    });
    expect(provider.resultData(4, 0).status).toBe("confirmed");
    const finding = result.findings.find((item) => item.title.startsWith("The Docs link in the header"));
    expect(finding?.evidence.summary).toBe("The steps end on /docs");
  });

  it("refuses an address check that the steps' own navigation would satisfy", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/signup" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "Opening the signup link lands on the signup page",
              impact: "cosmetic", why_expected: "The page should do what it says it does.", basis: "convention",
              expected: "Another page.",
              actual: "The signup page opens.",
              url_contains: "/signup",
            },
          },
        ],
      },
    ]);
    await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 },
    });
    expect(provider.resultData(1, 0).error).toMatch(/proves nothing/);
  });

  it("catches a page error that a select's change handler throws, in every engine", async () => {
    // Firefox reports the handler's exception a moment after selectOption returns, so the step must wait for it.
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/dashboard" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      { calls: [{ name: "select_option", input: { ref: "s1", option: "Archived" } }] },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 },
    });
    const selected = provider.resultData(2, 0);
    expect(selected.console_errors as string[]).toEqual([expect.stringMatching(/TypeError/)]);
    const recorded = selected.findings_recorded as string[];
    expect(recorded).toHaveLength(1);
    const finding = result.findings.find((item) => item.id === recorded[0]);
    expect(finding?.evidence.summary).toMatch(/TypeError/);
  });

  it("confirms an exception thrown after the page has settled", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/late" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "Loading /late throws Late boom shortly after the page shows",
              impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention",
              category: "javascript-error",
              expected: "No exception.",
              actual: "An uncaught exception is thrown after about a second.",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 },
    });
    expect(provider.resultData(2, 0).status).toBe("confirmed");
    const finding = result.findings.find((item) => item.title.startsWith("Loading /late throws"));
    expect(finding?.evidence.summary).toContain("Late boom");
  });
});
