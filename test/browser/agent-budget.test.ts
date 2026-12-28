import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import { ScriptedProvider } from "../helpers/scriptedprovider.js";

// Part 3 of the scripted-agent tests (see agent.test.ts).
describe("AI exploration with a scripted provider", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startFixture("broken", 4424);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("adds a proposal about a failed request the run already holds to that finding, not a new one", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/reports" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "The reports list never loads because GET /api/reports returns 500",
              impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention",
              category: "http-failure",
              expected: "The reports load.",
              actual: "GET /api/reports answers 500 and the list stays on Loading.",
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
    const reports = result.findings.find((item) => item.signature === "net:GET:/api/reports:500");
    expect(reports?.status).toBe("confirmed");
    expect(provider.resultData(0, 0).findings_recorded).toContain(reports?.id);
    const reproduction = provider.resultData(2, 0);
    expect(reproduction.finding_id).toBe(reports?.id);
    expect(reproduction.status).toBe("confirmed");
    expect(String(reproduction.note)).toMatch(/already records this failure/);
    expect(result.findings.filter((item) => item.signature.startsWith("agent:"))).toEqual([]);
  });

  it("adds a proposal whose check names a failed request the run already holds to that finding, whatever its words", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/reports" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "The list on this page stays empty",
              impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention",
              category: "http-failure",
              expected: "Entries appear.",
              actual: "Nothing appears.",
              request: { method: "GET", path: "/api/reports", status: 500 },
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
    const reports = result.findings.find((item) => item.signature === "net:GET:/api/reports:500");
    const reproduction = provider.resultData(2, 0);
    expect(reproduction.finding_id).toBe(reports?.id);
    expect(String(reproduction.note)).toMatch(/already records this failure/);
    expect(result.findings.filter((item) => item.signature.startsWith("agent:"))).toEqual([]);
  });

  it("adds a proposal whose check names the exception a failed request's finding throws to that finding", async () => {
    // The run holds /reports as "GET /api/reports → 500, then throws TypeError …", whose check is the
    // request alone. The exception is that finding's own error, not a new bug.
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/reports" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "The page crashes",
              impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention",
              category: "javascript-error",
              expected: "No exception.",
              actual: "An exception is thrown.",
              console_error: "map is not a function",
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
    const reports = result.findings.find((item) => item.signature === "net:GET:/api/reports:500");
    expect(reports?.title).toMatch(/then throws/);
    const reproduction = provider.resultData(2, 0);
    expect(reproduction.finding_id).toBe(reports?.id);
    expect(String(reproduction.note)).toMatch(/already records this failure/);
    expect(result.findings.filter((item) => item.signature.startsWith("agent:"))).toEqual([]);
  });

  it("keeps a proposal whose check names another request off a failure its words name", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/reports" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "The reports list never loads because GET /api/reports returns 500",
              impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention",
              category: "http-failure",
              expected: "The reports load.",
              actual: "GET /api/reports answers 500 and the list stays on Loading.",
              // The page sends no POST /api/reports, so this check cannot hold.
              request: { method: "POST", path: "/api/reports", status: 500 },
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
    const reports = result.findings.find((item) => item.signature === "net:GET:/api/reports:500");
    expect(reports?.status).toBe("confirmed");
    const reproduction = provider.resultData(2, 0);
    expect(reproduction.finding_id).not.toBe(reports?.id);
    expect(reproduction.status).not.toBe("confirmed");
    expect(String(reproduction.note)).not.toMatch(/already records this failure/);
  });

  it("adds a proposal about an exception a click already logged to that finding, though the replay sees it at load", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/dashboard" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      { calls: [{ name: "select_option", input: { ref: "s1", option: "Archived" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "Selecting Archived on the dashboard throws a TypeError",
              impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention",
              category: "javascript-error",
              expected: "An empty list.",
              actual: "Uncaught TypeError: Cannot read properties of undefined (reading 'length'), and the table does not change.",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    // The crawl starts on /dashboard, so the crawler records the exception on the select first, as
    // js:/dashboard:select:…. The replay of the hypothesis sees it in load context, as js:load:….
    const result = await runAgainst(`${fixture.url}dashboard`, {
      maxPages: 1,
      agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 10 },
    });
    const select = result.findings.find((item) => item.signature.startsWith("js:/dashboard:select:"));
    expect(select, result.findings.map((item) => item.signature).join(" | ")).toBeDefined();
    const reproduction = provider.resultData(4, 0);
    expect(reproduction.finding_id).toBe(select?.id);
    expect(reproduction.status).toBe("confirmed");
    expect(result.findings.filter((item) => item.signature.startsWith("agent:"))).toEqual([]);
  });

  it("asks the agent to go on when it stops with most of the budget left", async () => {
    const provider = new ScriptedProvider([{ calls: [{ name: "navigate_internal", input: { path: "/" } }] }]);
    await runAgainst(fixture.url, {
      maxPages: 3,
      agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 30 },
    });
    expect(provider.prompts).toHaveLength(2);
    expect(provider.prompts[0]).toMatch(/You used 0 of 30 actions/);
    expect(provider.prompts[0]).toMatch(/Pages from the crawl you have not visited:\n- \//);
    expect(provider.prompts[0]).not.toMatch(/\n- \/\n/);
  });

  it("lets the agent stop when the budget is nearly spent", async () => {
    const provider = new ScriptedProvider([{ calls: [{ name: "navigate_internal", input: { path: "/" } }] }]);
    await runAgainst(fixture.url, {
      maxPages: 3,
      agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 2 },
    });
    expect(provider.prompts).toHaveLength(0);
  });

  it("stops at the cost cap when the model price is known", async () => {
    const provider = new ScriptedProvider(
      Array.from({ length: 10 }, () => ({ calls: [{ name: "get_page_state", input: {} }] })),
      100_000,
      "claude-opus-5-6",
    );
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 20, maxTokens: 10_000_000, maxActions: 30, maxCostUsd: 1 },
    });
    expect(result.summary.agent).toMatch(/cost limit of \$1\.00/);
    expect(result.summary.agentCostUsd).toBeGreaterThanOrEqual(1);
    expect(result.summary.agent).toMatch(/est\. \$1\.\d\d/);
    expect(provider.results.length).toBe(2);
  });

  it("records the error when the model refuses the credentials, and keeps the crawl's results", async () => {
    class RefusingProvider extends ScriptedProvider {
      override async start(): Promise<never> {
        throw new Error("Anthropic rejected the credentials. Set ANTHROPIC_API_KEY, run `ant auth login`, or check the workload identity settings.\nmore detail");
      }
    }
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider: new RefusingProvider([]), maxSteps: 5, maxTokens: 1_000_000, maxActions: 30 },
    });
    expect(result.summary.agentError).toBe("Anthropic rejected the credentials. Set ANTHROPIC_API_KEY, run `ant auth login`, or check the workload identity settings.");
    expect(result.summary.agent).toMatch(/^scripted script-v1 .*· failed: Anthropic rejected the credentials/);
    expect(result.summary.agentCostUsd).toBeUndefined();
    expect(result.pages.length).toBeGreaterThan(0);
  });

  it("stops at the token budget", async () => {
    const provider = new ScriptedProvider(
      Array.from({ length: 10 }, () => ({ calls: [{ name: "get_page_state", input: {} }] })),
      50_000,
    );
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 20, maxTokens: 120_000, maxActions: 30 },
    });
    expect(result.summary.agent).toMatch(/token limit/);
    expect(provider.results.length).toBeLessThan(10);
  });

  it("does not send nudges past the step or cost limit", async () => {
    const atStepLimit = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
    ]);
    const stepRun = await runAgainst(fixture.url, {
      maxPages: 3,
      agent: { provider: atStepLimit, maxSteps: 2, maxTokens: 1_000_000, maxActions: 30 },
    });
    expect(atStepLimit.prompts).toHaveLength(0);
    expect(stepRun.summary.agent).toMatch(/2 steps .*reached the limit of 2 model steps/);

    const atCostLimit = new ScriptedProvider(
      [{ calls: [{ name: "navigate_internal", input: { path: "/" } }] }],
      100_000,
      "claude-opus-5-6",
    );
    const costRun = await runAgainst(fixture.url, {
      maxPages: 3,
      agent: { provider: atCostLimit, maxSteps: 10, maxTokens: 10_000_000, maxActions: 30, maxCostUsd: 0.5 },
    });
    expect(atCostLimit.prompts).toHaveLength(0);
    expect(costRun.summary.agent).toMatch(/cost limit of \$0\.50/);
  });

  it("enforces the action budget on respond_dialog and dismisses the open dialog cleanly", async () => {
    let accepted = 0;
    const server = createServer((req, res) => {
      if (req.url === "/confirm" && req.method === "POST") {
        accepted += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><body>
        <button id="go" type="button">Archive board</button>
        <script>
          document.getElementById("go").addEventListener("click", () => {
            if (confirm("Archive the board?")) fetch("/confirm", { method: "POST" });
          });
        </script>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
        { calls: [{ name: "list_interactive_elements", input: {} }] },
        // Action 1 of 1 opens the confirm dialog; the dialog answer must not exceed maxActions = 1.
        { calls: [{ name: "click_element", input: { ref: "b1" } }] },
        { calls: [{ name: "respond_dialog", input: { action: "accept" } }] },
      ]);
      const result = await runAgainst(base, {
        maxPages: 1,
        maxActions: 0,
        allowWrites: true,
        agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 1 },
      });
      expect(String(provider.resultData(3, 0).error)).toMatch(/budget|limit/i);
      expect(String(provider.resultData(3, 0).error)).toContain("dismissed");
      expect(accepted).toBe(0);
      expect(result.summary.agent).toMatch(/1 action\b/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("AI verification against the fixed application", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startFixture("broken", 4419, { FIXED: "1" });
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("does not accept a form's 4xx answer to invalid input as proof of a different claim", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/signup" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      {
        calls: [
          { name: "fill_input", input: { ref: "f1.name", value: "Ada" } },
          { name: "fill_input", input: { ref: "f1.email", value: "not-an-email" } },
          { name: "fill_input", input: { ref: "f1.password", value: "Secret123!" } },
          { name: "click_element", input: { ref: "f1.submit" } },
        ],
      },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "The signup form forgets the typed name after a failed submit",
              impact: "wrong_information", why_expected: "The page should do what it says it does.", basis: "convention",
              category: "form",
              expected: "The name field keeps its value.",
              actual: "The name field is empty.",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 30 },
    });
    // The replay gets POST /api/signup → 400 for the invalid email. That is correct validation, not the claimed bug.
    expect(provider.resultData(2, 3).network_failures).toEqual(["POST /api/signup → 400"]);
    expect(provider.resultData(4, 0).status).toBe("suspected");
    const finding = result.findings.find((item) => item.title.startsWith("The signup form forgets"));
    expect(finding?.status).toBe("suspected");
    expect(finding?.evidence.summary).not.toMatch(/400/);
  });
});
