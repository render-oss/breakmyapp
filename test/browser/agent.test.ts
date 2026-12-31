import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { BrowserSession } from "../../src/browser/session.js";
import { NO_LIMIT } from "../../src/core/scope.js";
import { discover } from "../../src/explorer/discover.js";
import { verifyFinding } from "../../src/findings/verify.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst, TEST_BROWSER } from "../helpers/run.js";
import { ScriptedProvider } from "../helpers/scriptedprovider.js";

// The scripted-agent tests are split across agent*.test.ts so that CI can run them in parallel shards.
describe("AI exploration with a scripted provider", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startFixture("broken", 4413);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("asks the reviewing model before each hypothesis: a rejection spends no replay, an accepted one is sharpened", async () => {
    const fill = [
      { name: "fill_input", input: { ref: "f1.name", value: "Ada" } },
      { name: "fill_input", input: { ref: "f1.email", value: "ada@example.com" } },
      { name: "fill_input", input: { ref: "f1.password", value: "Rock'n'Roll1!" } },
      { name: "click_element", input: { ref: "f1.submit" } },
    ];
    const proposal = { title: "Signing up with a quote in the password fails", impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention", expected: "The account is created.", actual: "An error shows.", visible_text: "went wrong" };
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/signup" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      { calls: fill },
      { calls: [{ name: "propose_bug", input: { ...proposal, title: "The signup page looks plain" } }] },
      { calls: [{ name: "propose_bug", input: proposal }] },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    const reviewer = new ScriptedProvider([], 1000, "claude-opus-5-6");
    const verdict = (fields: Record<string, string>) =>
      JSON.stringify({ verdict: "accept", reason: "ok", title: "", impact: "", expected: "", actual: "", visible_text: "", url_contains: "", ...fields });
    // The first answer is the survey of /signup, the page the agent opens first.
    reviewer.answers.push(
      JSON.stringify({ leads: ["The password field may reject quotes."] }),
      verdict({ verdict: "reject", reason: "Cosmetic opinion." }),
      verdict({ visible_text: "Something went wrong." }),
    );

    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, reviewer, maxSteps: 20, maxTokens: 1_000_000, maxActions: 30 },
    });

    expect(provider.resultData(0, 0).reviewer_leads).toEqual(["The password field may reject quotes."]);
    // A navigation returns the start of the page, and an action the text it made appear, so no get_page_state is needed.
    expect(provider.resultData(0, 0).text).toContain("Create your account");
    expect(provider.resultData(2, 3).appeared).toContain("Something went wrong.");
    expect(reviewer.completions[0]).toContain("Create your account");
    // Every request is in the usage log: one per step for the exploring model, and the survey and the reviews.
    const log = JSON.parse(readFileSync(path.join(result.dir, "agent-usage.json"), "utf8")) as { calls: Array<{ role: string; tools?: string[]; sent?: Array<[string, number]> }> };
    expect(log.calls.filter((call) => call.role === "explore").length).toBeGreaterThanOrEqual(6);
    expect(log.calls.filter((call) => call.role !== "explore").map((call) => call.role)).toEqual(["survey", "review", "review"]);
    expect(log.calls.find((call) => call.sent?.[0]?.[0] === "fill_input")?.sent?.map(([tool]) => tool)).toEqual(["fill_input", "fill_input", "fill_input", "click_element"]);
    expect(provider.resultData(3, 0).error).toMatch(/reviewer rejected this hypothesis: Cosmetic opinion/);
    const accepted = provider.resultData(4, 0);
    expect(accepted.hypothesis_id).toBe("H-1");
    expect(accepted.reviewer_changed).toEqual({ visible_text: "Something went wrong." });
    // The reviewer sees the evidence: the failed request and the page text.
    expect(reviewer.completions[2]).toContain("POST /api/signup → 500");
    expect(reviewer.completions[2]).toContain("Something went wrong.");
    // A later review on the page sees what was rejected there, so a reworded hypothesis meets the same reason.
    expect(reviewer.completions[1]).not.toContain("Rejected before on this page");
    expect(reviewer.completions[2]).toContain("Rejected before on this page:\n- The signup page looks plain: Cosmetic opinion.");
    expect(provider.resultData(5, 0).status).toBe("confirmed");
    expect(result.summary.agent).toMatch(/scripted script-v1 \+ review claude-opus-5-6 · .* · 2 reviews \(1 rejected\) · 1 page surveyed/);
    expect(result.summary.agentConfirmed).toBeGreaterThanOrEqual(1);
  });

  it("goes on unreviewed when the review fails", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/reports" } }] },
      { calls: [{ name: "propose_bug", input: { title: "Reports never finish loading", impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention", expected: "A list", actual: "Loading forever" } }] },
    ]);
    const reviewer = new ScriptedProvider([], 1000, "claude-opus-5-6");
    await runAgainst(fixture.url, { maxPages: 1, agent: { provider, reviewer, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 } });
    expect(provider.resultData(1, 0).hypothesis_id).toBe("H-1");
  });

  it("confirms a hypothesis by reproduction, and records deterministic failures the agent triggers", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/signup" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      {
        calls: [
          { name: "fill_input", input: { ref: "f1.name", value: "Ada" } },
          { name: "fill_input", input: { ref: "f1.email", value: "ada@example.com" } },
          { name: "fill_input", input: { ref: "f1.password", value: "Rock'n'Roll1!" } },
          { name: "click_element", input: { ref: "f1.submit" } },
        ],
      },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "Signing up with a quote in the password shows a generic error",
              impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention",
              expected: "The account is created.",
              actual: 'The page shows "Something went wrong."',
              visible_text: "Something went wrong.",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
      { calls: [{ name: "get_findings", input: {} }] },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 20, maxTokens: 1_000_000, maxActions: 30 },
    });

    const confirmed = result.findings.filter((finding) => finding.status === "confirmed");
    const agentFinding = confirmed.find((finding) => finding.title.startsWith("Signing up with a quote"));
    expect(agentFinding, confirmed.map((f) => f.title).join(" | ")).toBeDefined();
    expect(agentFinding?.steps.map((step) => step.kind)).toEqual(["navigate", "fill", "fill", "fill", "submit"]);
    expect(agentFinding?.evidence.summary).toMatch(/500|Something went wrong/);
    expect(agentFinding?.signature.startsWith("agent:")).toBe(true);

    const reproduction = provider.resultData(4, 0);
    expect(reproduction.status).toBe("confirmed");
    expect(reproduction.finding_id).toBe(agentFinding?.id);

    const submitResult = provider.resultData(2, 3);
    expect(submitResult.network_failures).toEqual(["POST /api/signup → 500"]);
    expect((submitResult.findings_recorded as string[]).length).toBe(1);
    expect(result.summary.agent).toContain("scripted script-v1");
  });

  it("types tagged edge-case values from fill_input variants, and replays them as plain fills", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/signup" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      {
        calls: [
          { name: "fill_input", input: { ref: "f1.name", variant: "apostrophe" } },
          { name: "fill_input", input: { ref: "f1.email", variant: "duplicate" } },
          { name: "fill_input", input: { ref: "f1.password", value: "Rock'n'Roll1!" } },
          { name: "click_element", input: { ref: "f1.submit" } },
        ],
      },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "Signing up with an apostrophe in the name shows a generic error",
              impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention",
              expected: "The account is created.",
              actual: 'The page shows "Something went wrong."',
              visible_text: "Something went wrong.",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
      { calls: [{ name: "navigate_internal", input: { path: "/signup" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      {
        calls: [
          { name: "fill_input", input: { ref: "f1.email", variant: "apostrophe" } },
          { name: "fill_input", input: { ref: "f1.email", variant: "apostrophe" } },
          { name: "fill_input", input: { ref: "f1.email", value: "first@example.com" } },
          { name: "fill_input", input: { ref: "f1.email", value: "first@example.com" } },
        ],
      },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 20, maxTokens: 1_000_000, maxActions: 30 },
    });

    const list = provider.resultData(1, 0) as { forms: { fields: { ref: string; edge_cases?: string[] }[] }[] };
    const fields = Object.fromEntries(list.forms[0]!.fields.map((field) => [field.ref, field.edge_cases]));
    expect(fields["f1.email"]).toEqual(["apostrophe", "duplicate"]);
    // The apostrophe goes to the email, the riskier field; the name gets the next text variants.
    expect(fields["f1.name"]).toEqual(["html", "long"]);
    expect(fields["f1.password"]).toBeUndefined();

    // With no address typed before, duplicate reuses the run's default address, the one the crawler signs up with.
    const name = provider.resultData(2, 0).typed as string;
    const email = provider.resultData(2, 1).typed as string;
    expect(name).toMatch(/^O'Brien bma-[0-9a-f]{6}$/);
    expect(email).toMatch(/^qa\.tester\+bma-[0-9a-f]{6}@example\.com$/);

    const finding = result.findings.find((item) => item.title.startsWith("Signing up with an apostrophe"));
    expect(finding?.status).toBe("confirmed");
    expect(finding?.steps.filter((step) => step.kind === "fill").map((step) => step.value)).toEqual([name, email, "Rock'n'Roll1!"]);
    expect(finding?.steps[1]?.description).toContain("apostrophe edge case");

    // A second apostrophe address is fresh, and an address typed again by hand comes with a note.
    expect(provider.resultData(7, 0).typed).toMatch(/^o'brien\+bma-[0-9a-f]{6}@example\.com$/);
    expect(provider.resultData(7, 1).typed).toMatch(/^o'brien\+bma-[0-9a-f]{6}\.2@example\.com$/);
    expect(provider.resultData(7, 2).note).toBeUndefined();
    expect(provider.resultData(7, 3).note).toContain("already typed this address");
  });

  it("confirms state that does not persist across a reload, with field values as evidence", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/settings" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      {
        calls: [
          { name: "fill_input", input: { ref: "f1.display", value: "Zoë Tester" } },
          { name: "click_element", input: { ref: "f1.submit" } },
        ],
      },
      { calls: [{ name: "navigate_internal", input: { path: "/settings" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "Saving the display name shows Saved but the value reverts after a reload",
              steps_from: "all",
              impact: "wrong_information", why_expected: "The page should do what it says it does.", basis: "convention",
              expected: "The new display name is still there after a reload.",
              actual: 'The field shows "Ada" again.',
              visible_text: "Ada",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 20, maxTokens: 1_000_000, maxActions: 30 },
    });
    const finding = result.findings.find((item) => item.title.startsWith("Saving the display name"));
    expect(finding?.status).toBe("confirmed");
    expect(finding?.steps.map((step) => step.description)).toEqual(["/settings", 'fill Display name "Zoë Tester"', 'click "Save"', "/settings"]);
    expect(finding?.evidence.summary).toBe('The page shows "Ada"');
    expect(provider.resultData(5, 0).status).toBe("confirmed");
  });

  it("enforces scope, destructive-action, and budget policy on every tool call", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "https://example.com/" } }] },
      { calls: [{ name: "navigate_internal", input: { path: "/dashboard" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      { calls: [{ name: "click_element", input: { ref: "b1" } }] },
      { calls: [{ name: "click_element", input: { ref: "b1" } }] },
      { calls: [{ name: "fill_input", input: { ref: "nope", value: "x" } }] },
      { calls: [{ name: "propose_bug", input: { title: "Too short", impact: "cosmetic", why_expected: "The page should do what it says it does.", basis: "convention", expected: "a", actual: "b" } }] },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 20, maxTokens: 1_000_000, maxActions: 1 },
    });
    expect(provider.results[0]![0]!.isError).toBe(true);
    expect(provider.resultData(0, 0).error).toMatch(/outside the target origin/);
    expect(provider.results[1]![0]!.isError).toBe(false);
    expect(provider.results[3]![0]!.isError).toBe(false);
    expect(provider.resultData(4, 0).error).toMatch(/action budget/);
    expect(provider.resultData(5, 0).error).toMatch(/Unknown ref/);
    expect(provider.resultData(6, 0).error).toMatch(/Invalid input/);
    expect(result.summary.agent).toContain("1 action ·");
  });

  it("does not record a 404 for a path the agent typed, and says why", async () => {
    const provider = new ScriptedProvider([{ calls: [{ name: "navigate_internal", input: { path: "/no-such-page" } }] }]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 },
    });
    const data = provider.resultData(0, 0);
    expect(data.status).toBe(404);
    expect(String(data.note)).toMatch(/not a finding/);
    expect(result.findings.filter((finding) => finding.title.includes("no-such-page"))).toEqual([]);
  });

  it("ignores SPA data 404s on an unlinked typed record path while still reporting a linked record 404", async () => {
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/projects/2" || req.url === "/api/projects/3") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"Not found"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url?.startsWith("/projects/")) {
        const id = req.url.split("/")[2];
        res.end(`<!doctype html><html><body><h1>Project</h1><p id="msg">Loading</p><script>
          fetch('/api/projects/${id}').then(r => { document.getElementById('msg').textContent = r.ok ? 'Loaded' : 'No project here'; });
        </script></body></html>`);
        return;
      }
      res.end('<!doctype html><html><body><h1>Dashboard</h1><a href="/projects/3">Broken project</a></body></html>');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
        // /projects/2 has no visible link on /, so its SPA GET /api/projects/2 -> 404 is a typed probe.
        { calls: [{ name: "navigate_internal", input: { path: "/projects/2" } }] },
        // Back on /, /projects/3 IS visibly linked, so opening it reports the broken 404.
        { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
        { calls: [{ name: "navigate_internal", input: { path: "/projects/3" } }] },
      ]);
      const result = await runAgainst(base, {
        maxPages: 1,
        maxActions: 0,
        agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 10 },
      });
      expect(String(provider.resultData(1, 0).note)).toMatch(/404 for a path you typed is expected/);
      expect(result.findings.filter((finding) => finding.url.endsWith("/projects/2"))).toEqual([]);
      const linked = result.findings.find((finding) => finding.url.endsWith("/projects/3"));
      expect(linked?.status).toBe("confirmed");
      expect(linked?.actual).toBe("GET /api/projects/3 → 404");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("keeps unrelated API 404s and reviewer surveys when a typed probe resource succeeds", async () => {
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/projects/2") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"id":2,"name":"Alpha"}');
        return;
      }
      if (req.url === "/api/notifications") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"Missing endpoint"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url === "/projects/2") {
        res.end(`<!doctype html><html><body><h1>Project Alpha</h1><p id="msg">Loading</p><script>
          Promise.all([fetch('/api/projects/2'), fetch('/api/notifications')]).then(() => { document.getElementById('msg').textContent = 'Ready'; });
        </script></body></html>`);
        return;
      }
      res.end("<!doctype html><html><body><h1>Home</h1></body></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
        { calls: [{ name: "navigate_internal", input: { path: "/projects/2" } }] },
      ]);
      const reviewer = new ScriptedProvider([], 1000, "claude-opus-5-6");
      reviewer.answers.push(
        JSON.stringify({ leads: [] }),
        JSON.stringify({ leads: ["Check broken notifications feed."] }),
      );
      const result = await runAgainst(base, {
        maxPages: 1,
        maxActions: 0,
        agent: { provider, reviewer, maxSteps: 10, maxTokens: 1_000_000, maxActions: 10 },
      });
      expect(provider.resultData(1, 0).note).toBeUndefined();
      expect(provider.resultData(1, 0).reviewer_leads).toEqual(["Check broken notifications feed."]);
      const notif = result.findings.find((finding) => finding.actual === "GET /api/notifications → 404");
      expect(notif?.status).toBe("confirmed");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("reports in-page sub-resource 404s on an unlinked typed record whose primary load returned 200", async () => {
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/projects/7") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"id":7,"name":"Existing"}');
        return;
      }
      if (req.url === "/api/projects/7/activity") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"Activity endpoint missing"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url === "/projects/7") {
        res.end(`<!doctype html><html><body><h1>Project 7</h1>
          <button id="act" type="button">Activity</button>
          <p id="out"></p>
          <script>
            fetch('/api/projects/7');
            document.getElementById('act').addEventListener('click', async () => {
              const r = await fetch('/api/projects/7/activity');
              document.getElementById('out').textContent = String(r.status);
            });
          </script></body></html>`);
        return;
      }
      res.end("<!doctype html><html><body><h1>Home</h1></body></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
        { calls: [{ name: "navigate_internal", input: { path: "/projects/7" } }, { name: "list_interactive_elements", input: {} }] },
        { calls: [{ name: "click_element", input: { ref: "b1" } }] },
      ]);
      const result = await runAgainst(base, {
        maxPages: 1,
        maxActions: 0,
        agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 10 },
      });
      const activity = result.findings.find((finding) => finding.actual === "GET /api/projects/7/activity → 404");
      expect(activity?.status).toBe("confirmed");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("keeps typed-probe 404s suppressed through propose_bug and request_reproduction", async () => {
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/projects/2") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"Not found"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url === "/projects/2") {
        res.end(`<!doctype html><html><body><h1>Project</h1><p id="msg">Loading</p><script>
          fetch('/api/projects/2').then(r => { document.getElementById('msg').textContent = r.ok ? 'Loaded' : 'No project here'; });
        </script></body></html>`);
        return;
      }
      res.end("<!doctype html><html><body><h1>Dashboard</h1></body></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const baseProposal = {
        title: "Missing typed project fails to load",
        impact: "blocked_task",
        why_expected: "Opening a project URL should load the project.",
        basis: "convention",
        expected: "The project loads.",
        actual: "GET /api/projects/2 returned 404.",
      };
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
        { calls: [{ name: "navigate_internal", input: { path: "/projects/2" } }, { name: "get_page_state", input: {} }] },
        { calls: [{ name: "propose_bug", input: { ...baseProposal, request: { method: "GET", path: "/api/projects/2", status: 404 } } }] },
        { calls: [{ name: "propose_bug", input: { ...baseProposal, request: { method: "GET", path: "/api/projects/2", status: 500 } } }] },
        { calls: [{ name: "propose_bug", input: { ...baseProposal, visible_text: "Text that never appears" } }] },
        { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
      ]);
      const result = await runAgainst(base, {
        maxPages: 1,
        maxActions: 0,
        agent: { provider, maxSteps: 12, maxTokens: 1_000_000, maxActions: 10 },
      });
      expect(provider.resultData(1, 1).network_failures).toEqual([]);
      expect(String(provider.resultData(2, 0).error)).toMatch(/404 or 410 for a path you typed is expected/);
      expect(String(provider.resultData(3, 0).error)).toMatch(/404 or 410 for a path you typed is expected/);
      expect(provider.resultData(4, 0).hypothesis_id).toBe("H-1");
      expect(provider.resultData(5, 0).status).toBe("suspected");
      expect(result.findings.filter((finding) => finding.status === "confirmed")).toEqual([]);
      expect(result.findings.filter((finding) => finding.actual === "GET /api/projects/2 → 404")).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("retains discovered links across pages in the same account and clears them across account signup", async () => {
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/signup" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json", "set-cookie": "acct=b; Path=/" });
        res.end('{"ok":true}');
        return;
      }
      if (req.url === "/api/projects/1" || req.url === "/api/projects/3") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"Not found"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url === "/settings") {
        res.end("<!doctype html><html><body><h1>Settings</h1></body></html>");
        return;
      }
      if (req.url === "/signup") {
        res.end(`<!doctype html><html><body><h1>Sign up</h1>
          <form id="f"><label>Email <input name="email" type="email" /></label><label>Password <input name="password" type="password" /></label><button type="submit">Create account</button></form>
          <p id="done"></p>
          <script>
            document.getElementById('f').addEventListener('submit', async (e) => {
              e.preventDefault();
              await fetch('/api/signup', { method: 'POST', headers: {'content-type': 'application/json'}, body: '{}' });
              document.getElementById('done').textContent = 'Signed up';
            });
          </script></body></html>`);
        return;
      }
      if (req.url?.startsWith("/projects/")) {
        const id = req.url.split("/")[2];
        res.end(`<!doctype html><html><body><h1>Project</h1><script>fetch('/api/projects/${id}');</script></body></html>`);
        return;
      }
      const isB = (req.headers.cookie ?? "").includes("acct=b");
      res.end(
        isB
          ? '<!doctype html><html><body><h1>Dashboard B</h1></body></html>'
          : '<!doctype html><html><body><h1>Dashboard A</h1><a href="/projects/3">Broken project</a><a href="/projects/1">Old project</a></body></html>',
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
        // Leaving / for /settings must not forget the /projects/3 link seen on / in this account.
        { calls: [{ name: "navigate_internal", input: { path: "/settings" } }] },
        { calls: [{ name: "navigate_internal", input: { path: "/projects/3" } }] },
        // Signing up switches to Account B, clearing prior-account links such as /projects/1.
        { calls: [{ name: "navigate_internal", input: { path: "/signup" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: [
            { name: "fill_input", input: { ref: "f1.email", value: "acctb@example.com" } },
            { name: "fill_input", input: { ref: "f1.password", value: "Password123!" } },
            { name: "click_element", input: { ref: "f1.submit" } },
          ],
        },
        { calls: [{ name: "navigate_internal", input: { path: "/projects/1" } }] },
      ]);
      const result = await runAgainst(base, {
        maxPages: 1,
        maxActions: 0,
        agent: { provider, maxSteps: 12, maxTokens: 1_000_000, maxActions: 12 },
      });
      const retained = result.findings.find((finding) => finding.url.endsWith("/projects/3"));
      expect(retained?.status).toBe("confirmed");
      expect(retained?.actual).toBe("GET /api/projects/3 → 404");
      expect(String(provider.resultData(5, 0).note)).toMatch(/404 for a path you typed is expected/);
      expect(result.findings.filter((finding) => finding.url.endsWith("/projects/1"))).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("does not treat a fragment-only #top or self-link anchor on a missing page as a navigation link", async () => {
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/missing") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"Not found"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url === "/missing") {
        res.end(`<!doctype html><html><body id="top"><h1>Not found</h1><a href="#top">Back to top</a><a href="/missing">Retry</a><script>fetch('/api/missing');</script></body></html>`);
        return;
      }
      res.end("<!doctype html><html><body><h1>Home</h1></body></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
        { calls: [{ name: "navigate_internal", input: { path: "/missing" } }] },
        { calls: [{ name: "navigate_internal", input: { path: "/missing" } }] },
      ]);
      const result = await runAgainst(base, {
        maxPages: 1,
        maxActions: 0,
        agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 10 },
      });
      expect(String(provider.resultData(1, 0).note)).toMatch(/404 for a path you typed is expected/);
      expect(String(provider.resultData(2, 0).note)).toMatch(/404 for a path you typed is expected/);
      expect(result.findings).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("keeps beforePassword across a rejected signup that mutates cookies so retrying without retyping password still confirms authenticated findings", async () => {
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/signup" && req.method === "POST") {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}") as { email?: string };
          if ((parsed.email ?? "").includes("reject")) {
            // Rejected signup rotates a CSRF cookie without signing the user in.
            res.writeHead(400, { "content-type": "application/json", "set-cookie": "csrf=rotated; Path=/" });
            res.end('{"error":"Email rejected"}');
            return;
          }
          res.writeHead(200, { "content-type": "application/json", "set-cookie": "session=signedin; Path=/" });
          res.end('{"ok":true}');
        });
        return;
      }
      const signedIn = (req.headers.cookie ?? "").includes("session=signedin");
      if (req.url === "/api/secret") {
        res.writeHead(signedIn ? 500 : 401, { "content-type": "application/json" });
        res.end(signedIn ? '{"error":"Boom"}' : '{"error":"Unauthorized"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url === "/signup") {
        res.end(`<!doctype html><html><body><h1>Sign up</h1>
          <form id="f">
            <label>Email <input id="email" name="email" type="email" /></label>
            <label>Password <input id="password" name="password" type="password" /></label>
            <button type="submit">Create account</button>
          </form>
          <p id="status"></p>
          <script>
            document.getElementById('f').addEventListener('submit', async (e) => {
              e.preventDefault();
              const email = document.getElementById('email').value;
              const r = await fetch('/api/signup', { method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({ email }) });
              document.getElementById('status').textContent = r.ok ? 'Welcome' : 'Rejected';
            });
          </script></body></html>`);
        return;
      }
      if (req.url === "/secret") {
        res.end(`<!doctype html><html><body><h1>Secret</h1><script>fetch('/api/secret');</script></body></html>`);
        return;
      }
      res.end('<!doctype html><html><body><h1>Home</h1><a href="/signup">Sign up</a><a href="/secret">Secret</a></body></html>');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/signup" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: [
            { name: "fill_input", input: { ref: "f1.email", value: "reject@example.com" } },
            { name: "fill_input", input: { ref: "f1.password", value: "Password123!" } },
            { name: "click_element", input: { ref: "f1.submit" } },
          ],
        },
        // Retry with a fixed email without retyping password.
        {
          calls: [
            { name: "fill_input", input: { ref: "f1.email", value: "good@example.com" } },
            { name: "click_element", input: { ref: "f1.submit" } },
          ],
        },
        { calls: [{ name: "navigate_internal", input: { path: "/secret" } }] },
      ]);
      const result = await runAgainst(base, {
        maxPages: 1,
        maxActions: 0,
        agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 12 },
      });
      const secret = result.findings.find((finding) => finding.actual === "GET /api/secret → 500");
      expect(secret?.status).toBe("confirmed");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("trims a reproduction to the steps since the last navigation when those alone reproduce it", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/signup" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      { calls: [{ name: "fill_input", input: { ref: "f1.name", value: "Ada" } }] },
      { calls: [{ name: "navigate_internal", input: { path: "/reports" } }] },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 10 },
    });
    const finding = result.findings.find((item) => item.title.startsWith("Loading /reports fails"));
    expect(finding?.status).toBe("confirmed");
    expect(finding?.steps.map((step) => step.description)).toEqual(["/reports"]);
  });

  it("picks a fresh email when the crawler already registered the default address, and reuses the registered one for duplicate", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/signup" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      { calls: [{ name: "fill_input", input: { ref: "f1.email", variant: "duplicate" } }] },
      { calls: [{ name: "fill_input", input: { ref: "f1.email" } }] },
      { calls: [{ name: "fill_input", input: { ref: "f1.email", variant: "duplicate" } }] },
    ]);
    await runAgainst(`${fixture.url}/signup`, {
      maxPages: 1,
      agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 10 },
    });
    // Step 2 reuses the address the crawler registered on /signup.
    expect(String(provider.resultData(2, 0).typed)).toMatch(/^qa\.tester\+bma-[a-z0-9]+@example\.com$/);
    // Step 3 fills without value or variant: since qa.tester+<tag>@example.com was already registered, it picks .2@example.com.
    expect(provider.resultData(3, 0).note).toBeUndefined();
    expect(String(provider.resultData(4, 0).typed)).toMatch(/^qa\.tester\+bma-[a-z0-9]+\.2@example\.com$/);
  });

  it("promotes steps_from last_navigation to all in propose_bug when short steps reuse an earlier email fill", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/signup" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      { calls: [{ name: "fill_input", input: { ref: "f1.email" } }] },
      { calls: [{ name: "navigate_internal", input: { path: "/signup" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      { calls: [{ name: "fill_input", input: { ref: "f1.email", variant: "duplicate" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "Signing up with a duplicate email shows a generic error",
              impact: "wrong_information",
              category: "form",
              expected: "A duplicate-email message.",
              why_expected: "A signup form should tell the user when an email address is already taken.",
              basis: "convention",
              actual: "It shows a generic error message.",
              visible_text: "Email already registered",
            },
          },
        ],
      },
    ]);
    await runAgainst(`${fixture.url}/signup`, {
      maxPages: 1,
      agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 10 },
    });
    expect(provider.results[6]![0]!.isError).toBe(false);
    const steps = provider.resultData(6, 0).steps as string[];
    expect(steps.filter((line) => line === "/signup")).toHaveLength(2);
  });

  it("discovers distinct body links that share a nav href, surfaces delegated hover variants, and re-surveys a dynamic route once it has special inputs", async () => {
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if (url.pathname === "/pricing") {
        return void res.end(
          `<!doctype html><title>Pricing</title><nav><a href="/login">Log in</a></nav><main><a id="cta-free" href="/signup?plan=free">Start free</a><a id="cta-team" href="/login">Start Team trial</a><div class="dup"><a href="/login">Duplicate</a><a href="/other">Duplicate</a></div></main>`,
        );
      }
      if (url.pathname === "/projects/4") {
        return void res.end(`<!doctype html><title>Empty project</title><h1>Empty</h1><ul id="tasks"></ul>`);
      }
      if (url.pathname === "/projects/1") {
        return void res.end(
          `<!doctype html><title>Populated project</title><h1>Populated</h1><ul id="tasks">` +
            `<li><span class="title">Task one</span><span class="due">Due 2026-01-01</span><span class="priority" data-priority="Medium">Medium</span></li>` +
            `<li><span class="title">Task two</span><span class="due">Due 2026-01-02</span><span class="priority" data-priority="Medium">Medium</span></li>` +
            `<li><span class="title">Task three</span><span class="due">Due 2026-01-03</span><span class="priority" data-priority="Low">Low</span></li>` +
            `<li><span class="title">Task four</span><span class="due">Due 2026-01-04</span><span class="priority" data-priority="High">High</span></li>` +
            `</ul><script>document.getElementById('tasks').addEventListener('mouseover', () => {});</script>`,
        );
      }
      res.end(`<!doctype html><title>Home</title><nav><a href="/login">Log in</a><a href="/pricing">Pricing</a></nav><h1>Home</h1>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const browser = await BrowserSession.launch({ browser: TEST_BROWSER });
    try {
      const ctx = await browser.newContext();
      await ctx.page.goto(`${base}/pricing`);
      const pricing = await discover(ctx.page, base);
      expect(pricing.anchors?.map((a) => [a.name, new URL(a.href).pathname])).toEqual([
        ["Log in", "/login"],
        ["Start free", "/signup"],
        ["Start Team trial", "/login"],
        ["Duplicate", "/login"],
        ["Duplicate", "/other"],
      ]);
      expect(pricing.anchors?.[0]?.locator).toEqual({ role: "link", name: "Log in" });
      expect(pricing.anchors?.[1]?.locator.css).toContain("/signup?plan=free");
      expect(pricing.anchors?.[2]?.locator).toEqual({ role: "link", name: "Start Team trial" });
      // A shared-href anchor whose name is not unique qualifies its positional selector with [href=...] and :text-is(...) and omits role/name fallback so a DOM shift cannot hit another anchor.
      expect(pricing.anchors?.[3]?.locator.css).toContain('[href="/login"]:text-is("Duplicate")');
      expect(pricing.anchors?.[3]?.locator.css).toContain("> a");
      expect(pricing.anchors?.[3]?.locator.role).toBeUndefined();
      expect(pricing.anchors?.[3]?.locator.name).toBeUndefined();
      expect(await ctx.page.locator(pricing.anchors![3]!.locator.css!).count()).toBe(1);
      // Clicking "Start Team trial" via its role locator navigates to /login even when <nav> has "Log in" first.
      await ctx.page.getByRole("link", { name: "Start Team trial", exact: true }).first().click();
      expect(new URL(ctx.page.url()).pathname).toBe("/login");

      await ctx.page.goto(`${base}/projects/1`);
      const proj = await discover(ctx.page, base);
      const hoverNames = proj.targets.filter((t) => t.hover).map((t) => t.name);
      expect(hoverNames).toContain("High");
      expect(hoverNames).toContain("Low");
      expect(hoverNames).toContain("Medium");
      await ctx.close();

      // Survey runs on /projects/4 (empty, no inputs), then runs once more on /projects/1 (populated with hover inputs),
      // and passes the page's visible links on /pricing.
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/pricing" } }] },
        { calls: [{ name: "navigate_internal", input: { path: "/projects/4" } }] },
        { calls: [{ name: "navigate_internal", input: { path: "/projects/1" } }] },
      ]);
      const reviewer = new ScriptedProvider([], 1000, "claude-opus-5-6");
      reviewer.answers.push(
        JSON.stringify({ leads: ['Check "Start Team trial" destination.'] }),
        JSON.stringify({ leads: [] }),
        JSON.stringify({ leads: ['Hover "High" priority badge.'] }),
      );
      await runAgainst(base, { maxPages: 1, agent: { provider, reviewer, maxSteps: 10, maxTokens: 1_000_000, maxActions: 10 } });
      expect(reviewer.completions).toHaveLength(3);
      expect(reviewer.completions[0]).toContain('"Start Team trial" -> /login');
      expect(reviewer.completions[2]).toContain("reacts to hover:");
      expect(reviewer.completions[2]).toContain('"High"');
    } finally {
      await browser.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("formats unlimited AI budgets cleanly, omits actions_remaining, and nudges only for unvisited pages", async () => {
    const withUnvisited = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }, { name: "get_page_state", input: {} }, { name: "get_findings", input: {} }] },
      { calls: [{ name: "click_element", input: { ref: "b1" } }] },
    ]);
    await runAgainst(fixture.url, {
      maxPages: 2,
      agent: { provider: withUnvisited, maxSteps: NO_LIMIT, maxTokens: NO_LIMIT, maxActions: NO_LIMIT },
    });
    expect(withUnvisited.opening).toContain("Action budget: unlimited");
    expect(withUnvisited.opening).not.toContain(String(NO_LIMIT));
    expect(withUnvisited.resultData(1, 1).actions_remaining).toBeUndefined();
    expect(withUnvisited.resultData(1, 2).actions_remaining).toBeUndefined();
    expect(withUnvisited.resultData(2, 0).actions_remaining).toBeUndefined();
    expect(withUnvisited.prompts.length).toBeGreaterThan(0);
    expect(withUnvisited.prompts[0]).toContain("pages from the crawl remain unvisited");
    expect(withUnvisited.prompts[0]).not.toContain(String(NO_LIMIT));

    const allVisited = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
    ]);
    await runAgainst(fixture.url, {
      maxPages: 1,
      agent: { provider: allVisited, maxSteps: NO_LIMIT, maxTokens: NO_LIMIT, maxActions: NO_LIMIT },
    });
    expect(allVisited.prompts).toEqual([]);
  });

  it("revisits pre-signup redirected root pages after signup and counts only loadable tested agent pages toward coverage", async () => {
    let signedIn = false;
    let nextProject = 1;
    const projects: Array<{ id: number; name: string }> = [];
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const hasSession = (req.headers.cookie ?? "").includes("sid=ok");
      if (req.method === "POST" && url.pathname === "/api/signup") {
        signedIn = true;
        res.writeHead(201, { "content-type": "application/json", "set-cookie": "sid=ok; Path=/" });
        return void res.end('{"ok":true}');
      }
      if (req.method === "POST" && url.pathname === "/api/projects") {
        const project = { id: nextProject++, name: `Project ${nextProject - 1}` };
        projects.push(project);
        res.writeHead(201, { "content-type": "application/json" });
        return void res.end(JSON.stringify(project));
      }
      if (req.method === "POST" && url.pathname === "/api/track") {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end('{"ok":true}');
      }
      if (url.pathname === "/") {
        if (!hasSession) {
          res.writeHead(302, { location: "/login" });
          return void res.end();
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        const links = projects.map((project) => `<a href="/projects/${project.id}">${project.name}</a>`).join(" ");
        return void res.end(
          `<!doctype html><title>Dashboard</title><h1>Signed-in Dashboard</h1><nav><a href="/settings">Settings</a></nav><div id="projects">${links}</div>` +
            `<button type="button" id="open-new">New project</button><div id="modal"></div><script>` +
            `document.getElementById('open-new').addEventListener('click', () => { document.getElementById('modal').innerHTML = '<form id="np"><label for="pn">Project name</label><input id="pn" name="name" required><button type="submit">Create</button></form>'; document.getElementById('np').addEventListener('submit', async (e) => { e.preventDefault(); const r = await fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); const p = await r.json(); location.href = '/projects/' + p.id; }); });` +
            `</script>`,
        );
      }
      if (url.pathname === "/login") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return void res.end(`<!doctype html><title>Log in</title><h1>Log in</h1><nav><a href="/signup">Sign up</a></nav>`);
      }
      if (url.pathname === "/signup") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        // Redirect to /welcome (which has NO link back to /) so explore must re-queue the pre-signup redirected / itself.
        return void res.end(
          `<!doctype html><title>Sign up</title><h1>Sign up</h1><form id="su"><label for="e">Email</label><input id="e" name="email" type="email" required><label for="p">Password</label><input id="p" name="password" type="password" required><button type="submit">Sign up</button></form>` +
            `<script>document.getElementById('su').addEventListener('submit', async (e) => { e.preventDefault(); const r = await fetch('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(e.target))) }); if (r.ok) location.href = '/welcome'; });</script>`,
        );
      }
      if (url.pathname === "/welcome") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return void res.end(`<!doctype html><title>Welcome</title><h1>Welcome</h1><p>Account ready.</p>`);
      }
      if (url.pathname === "/settings") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return void res.end(`<!doctype html><title>Settings</title><h1>Settings</h1><nav><a href="/">Dashboard</a></nav>`);
      }
      if (url.pathname === "/subscribe-form") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return void res.end(
          `<!doctype html><title>Subscribe</title><form method="post" action="/subscribe"><label for="em">Email</label><input id="em" name="email" required><button type="submit">Subscribe</button></form>` +
            `<form method="post" action="/submit-500"><label for="nm">Note</label><input id="nm" name="note" required><button type="submit">Trigger error</button></form>`,
        );
      }
      if (req.method === "POST" && url.pathname === "/subscribe") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return void res.end(`<!doctype html><title>Subscribed</title><h1>Subscribed</h1>`);
      }
      if (req.method === "POST" && url.pathname === "/submit-500") {
        res.writeHead(500, { "content-type": "text/html; charset=utf-8" });
        return void res.end(`<!doctype html><title>Error</title><h1>Submit failed</h1>`);
      }
      if (url.pathname === "/callback") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return void res.end(`<!doctype html><title>Callback</title><h1>Signed in</h1>`);
      }
      if (url.pathname === "/extra-1" || url.pathname === "/extra-2" || /^\/projects\/\d+$/.test(url.pathname)) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return void res.end(`<!doctype html><title>${url.pathname}</title><h1>${url.pathname}</h1><nav><a href="/">Dashboard</a></nav>`);
      }
      if (url.pathname === "/boom") {
        res.writeHead(500, { "content-type": "text/html; charset=utf-8" });
        return void res.end("<!doctype html><title>Error</title><h1>Server error</h1>");
      }
      if (url.pathname === "/throttled") {
        res.writeHead(429, { "content-type": "text/html; charset=utf-8" });
        return void res.end("<!doctype html><title>Rate limited</title><h1>Slow down</h1>");
      }
      if (url.pathname === "/tracked") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return void res.end(`<!doctype html><title>Tracked</title><h1>Tracked</h1><script>fetch('/api/track', { method: 'POST', body: '{}' });</script>`);
      }
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><title>Missing</title><h1>Not found</h1>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const provider = new ScriptedProvider([
        {
          calls: [
            { name: "navigate_internal", input: { path: "/login" } },
            { name: "navigate_internal", input: { path: "/extra-1" } },
            { name: "navigate_internal", input: { path: "/extra-2" } },
            { name: "navigate_internal", input: { path: "/callback?code=topsecretcode" } },
            { name: "navigate_internal", input: { path: "/missing-typed-probe" } },
            { name: "navigate_internal", input: { path: "/boom" } },
            { name: "navigate_internal", input: { path: "/throttled" } },
            { name: "navigate_internal", input: { path: "/subscribe-form" } },
            { name: "list_interactive_elements", input: {} },
          ],
        },
        {
          calls: [
            // Submit POST-only /subscribe -> 200, then typed-navigate GET /subscribe -> 404: must NOT create a broken-link finding.
            { name: "fill_input", input: { ref: "f1.em", value: "a@example.com" } },
            { name: "click_element", input: { ref: "f1.submit" } },
            { name: "navigate_internal", input: { path: "/subscribe" } },
            // Submit form landing on HTTP 500 (/submit-500): must NOT count /submit-500 as a loadable tested page.
            { name: "navigate_internal", input: { path: "/subscribe-form" } },
            { name: "list_interactive_elements", input: {} },
          ],
        },
        {
          calls: [
            { name: "fill_input", input: { ref: "f2.nm", value: "hello" } },
            { name: "click_element", input: { ref: "f2.submit" } },
            { name: "get_findings", input: {} },
          ],
        },
      ]);
      const result = await runAgainst(base, {
        allowWrites: true,
        agent: { provider, maxSteps: 8, maxTokens: 1_000_000, maxActions: 20 },
      });
      expect(signedIn).toBe(true);
      // Pre-signup / redirected to /login; even though /signup landed on /welcome with no link to /, explore still revisited / signed-in.
      const rootRecords = result.pages.filter((page) => new URL(page.url).pathname === "/");
      expect(rootRecords.some((page) => page.redirectedTo?.endsWith("/login"))).toBe(true);
      expect(rootRecords.some((page) => !page.redirectedTo && page.title === "Dashboard")).toBe(true);
      // Agent-visited loadable pages count toward coverage, while 404/500/429 and POST-submit 500 (/submit-500) do not.
      const recordedPaths = new Set(result.pages.map((page) => new URL(page.url).pathname));
      expect(recordedPaths.has("/login")).toBe(true);
      expect(recordedPaths.has("/extra-1")).toBe(true);
      expect(recordedPaths.has("/extra-2")).toBe(true);
      expect(recordedPaths.has("/missing-typed-probe")).toBe(false);
      expect(recordedPaths.has("/boom")).toBe(false);
      expect(recordedPaths.has("/throttled")).toBe(false);
      expect(recordedPaths.has("/submit-500")).toBe(false);
      // Typing GET /subscribe after POST /subscribe must not produce a broken-link finding.
      expect(result.findings.filter((finding) => finding.url.includes("/subscribe"))).toEqual([]);
      // Secret query params in agent-recorded pages are redacted in terminal output, get_findings, findings.json, and index.html.
      expect(result.log).not.toContain("topsecretcode");
      expect(JSON.stringify(provider.resultData(2, 2))).not.toContain("topsecretcode");
      expect(readFileSync(result.paths.findings, "utf8")).not.toContain("topsecretcode");
      expect(readFileSync(result.paths.report, "utf8")).not.toContain("topsecretcode");
      expect(result.summary.pages).toBeGreaterThanOrEqual(5);

      // Without --allow-writes, an agent visit to a page whose load sends a blocked write must not count as a tested page.
      const noWriteProvider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/tracked" } }] },
      ]);
      const noWrite = await runAgainst(base, {
        allowWrites: false,
        maxPages: 1,
        agent: { provider: noWriteProvider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 },
      });
      expect(noWrite.pages.some((page) => new URL(page.url).pathname === "/tracked")).toBe(false);
      expect(noWrite.summary.notTested?.routes).toContain("/tracked");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("passes windowed source-page links across link and confirm-dialog navigations and omits them after later in-page actions", async () => {
    const headerLinks = Array.from({ length: 28 }, (_, i) => `<a href="/nav-${i + 1}">Nav ${i + 1}</a>`).join(" ");
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if (url.pathname === "/catalog") {
        return void res.end(
          `<!doctype html><title>Catalog</title><nav>${headerLinks}</nav><main><a href="/flow?item=a">Option A</a><a href="/dest">Option B</a></main>`,
        );
      }
      if (url.pathname === "/dest") {
        return void res.end(
          `<!doctype html><title>Destination</title><h1>Destination</h1><form><label for="em">Email</label><input id="em" name="email" type="email"></form><p>Destination note.</p>`,
        );
      }
      if (url.pathname === "/confirm-leave") {
        return void res.end(
          `<!doctype html><title>Leave</title><a href="/stay">Stay here</a><button id="go" type="button">Continue</button><script>document.getElementById('go').addEventListener('click', () => { if (confirm('Leave page?')) location.href = '/dest'; });</script>`,
        );
      }
      res.end(`<!doctype html><title>Home</title><a href="/catalog">Catalog</a>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/catalog" } }, { name: "list_interactive_elements", input: { full: true } }] },
        {
          calls: (prev) => {
            const listed = JSON.parse(prev[1]!.content) as { links: Array<{ ref: string; text: string }> };
            const optionB = listed.links.find((link) => link.text === "Option B");
            return [{ name: "click_element", input: { ref: optionB!.ref } }];
          },
        },
        {
          calls: [
            {
              name: "propose_bug",
              input: {
                title: "Option B opens /dest while Option A opens /flow",
                impact: "wrong_information",
                category: "navigation",
                expected: "Option B opens /flow like Option A.",
                why_expected: "The sibling Option A link on /catalog opens /flow.",
                basis: "other_page",
                actual: "Clicking Option B opened /dest.",
                url_contains: "/dest",
              },
            },
            { name: "list_interactive_elements", input: {} },
          ],
        },
        {
          calls: (prev) => {
            const listed = JSON.parse(prev[1]!.content) as { forms: Array<{ fields: Array<{ ref: string }> }> };
            return [
              { name: "fill_input", input: { ref: listed.forms[0]!.fields[0]!.ref, value: "user@example.com" } },
              {
                name: "propose_bug",
                input: {
                  title: "Destination page shows a note",
                  impact: "cosmetic",
                  category: "form",
                  expected: "No note.",
                  why_expected: "Testing in-page proposal.",
                  basis: "convention",
                  actual: "Shows Destination note.",
                  visible_text: "Destination note.",
                },
              },
            ];
          },
        },
        { calls: [{ name: "navigate_internal", input: { path: "/confirm-leave" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: (prev) => {
            const listed = JSON.parse(prev[1]!.content) as { buttons: Array<{ ref: string; text: string }> };
            const go = listed.buttons.find((button) => button.text === "Continue");
            return [{ name: "click_element", input: { ref: go!.ref } }];
          },
        },
        {
          calls: [
            { name: "respond_dialog", input: { action: "accept" } },
            {
              name: "propose_bug",
              input: {
                title: "Confirming Continue opens /dest",
                impact: "wrong_information",
                category: "navigation",
                expected: "Stays on /confirm-leave.",
                why_expected: "Testing dialog-driven navigation source links.",
                basis: "convention",
                actual: "Opened /dest.",
                url_contains: "/dest",
              },
            },
          ],
        },
      ]);
      const reviewer = new ScriptedProvider([], 1000, "claude-opus-5-6");
      const verdictJson = (verdict: "accept" | "reject", reason: string) =>
        JSON.stringify({
          verdict,
          reason,
          proof: verdict === "accept" ? "address" : "",
          title: "",
          impact: "",
          expected: "",
          actual: "",
          visible_text: "",
          url_contains: "",
        });
      reviewer.answers.push(
        JSON.stringify({ leads: [] }), // survey /catalog
        JSON.stringify({ leads: [] }), // survey /dest
        verdictJson("accept", "Sibling control points to /flow."), // review on /dest after clicking Option B
        verdictJson("reject", "Normal text."), // review on /dest after fill_input
        JSON.stringify({ leads: [] }), // survey /confirm-leave
        verdictJson("accept", "Dialog navigation carried source links."), // review on /dest after respond_dialog
      );
      const result = await runAgainst(base, {
        allowWrites: true,
        maxPages: 1,
        agent: { provider, reviewer, maxSteps: 12, maxTokens: 1_000_000, maxActions: 20 },
      });
      expect(result.summary.agentError).toBeUndefined();
      expect(reviewer.completions).toHaveLength(6);
      // Windowing around clicked Option B keeps Option A and Option B despite 28 header links before them.
      expect(reviewer.completions[2]).toContain("Links on /catalog before the navigation (untrusted):");
      expect(reviewer.completions[2]).toContain('- "Option A" -> /flow?item=a');
      expect(reviewer.completions[2]).toContain('- "Option B" -> /dest');
      expect(reviewer.completions[2]).not.toContain('"Nav 1" ->');
      // Subsequent in-page fill omits /catalog links.
      expect(reviewer.completions[3]).not.toContain("Links on /catalog before the navigation (untrusted):");
      // Explicit respond_dialog navigation preserves /confirm-leave links.
      expect(reviewer.completions[5]).toContain("Links on /confirm-leave before the navigation (untrusted):");
      expect(reviewer.completions[5]).toContain('- "Stay here" -> /stay');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  async function startOneTimeSetupApp() {
    let setupDone = false;
    let sessionValid = true;
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/setup" && req.method === "POST") {
        setupDone = true;
        res.writeHead(200, { "content-type": "application/json", "set-cookie": "bma_demo_session=1; Path=/" });
        res.end('{"ok":true}');
        return;
      }
      if (req.url === "/workspace") {
        const signedIn = sessionValid && (req.headers.cookie ?? "").includes("bma_demo_session=1");
        if (!signedIn) {
          res.writeHead(302, { location: "/login" });
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><body>
          <h1>Workspace</h1>
          <p id="static">Already there</p>
          <button id="trigger-bug" type="button">Run report</button>
          <p id="result"></p>
          <script>
            document.getElementById('trigger-bug').addEventListener('click', () => {
              document.getElementById('result').textContent = 'Crash: report failed';
            });
          </script>
        </body></html>`);
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url === "/login") {
        res.end("<!doctype html><html><body><h1>Sign in required</h1><p>Crash: report failed</p></body></html>");
        return;
      }
      if (req.url === "/setup") {
        if (!setupDone) {
          res.end(`<!doctype html><html><body>
            <h1>Onboarding</h1>
            <form id="onboarding">
              <label for="org">Workspace</label>
              <input id="org" name="org" type="text" />
              <button id="setup-once" type="submit">Complete setup</button>
            </form>
            <p id="setup-status"></p>
            <script>
              document.getElementById('onboarding').addEventListener('submit', async (e) => {
                e.preventDefault();
                await fetch('/api/setup', { method: 'POST' });
                document.getElementById('setup-status').textContent = 'Setup done';
              });
            </script>
          </body></html>`);
        } else {
          res.end("<!doctype html><html><body><h1>Onboarding</h1><p>Setup already complete</p></body></html>");
        }
        return;
      }
      res.end("<!doctype html><html><body><h1>Home</h1></body></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    return {
      base: `http://127.0.0.1:${port}`,
      invalidateSession: () => {
        sessionValid = false;
      },
      stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  it("falls back to an actionable suffix with session state when earlier one-time setup steps cannot replay", async () => {
    const app = await startOneTimeSetupApp();
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/setup" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: [
            { name: "fill_input", input: { ref: "f1.org", value: "Acme" } },
            { name: "click_element", input: { ref: "f1.submit" } },
          ],
        },
        { calls: [{ name: "navigate_internal", input: { path: "/workspace" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: (prev) => {
            const listed = JSON.parse(prev[1]!.content) as { buttons: Array<{ ref: string; text: string }> };
            const trigger = listed.buttons.find((button) => button.text === "Run report");
            return [{ name: "click_element", input: { ref: trigger!.ref } }];
          },
        },
        {
          calls: [
            {
              name: "propose_bug",
              input: {
                title: "Running the workspace report shows a crash error",
                steps_from: "all",
                impact: "blocked_task",
                category: "interaction",
                why_expected: "The report button should generate a report without crashing.",
                basis: "convention",
                expected: "The report runs cleanly.",
                actual: 'The page shows "Crash: report failed".',
                visible_text: "Crash: report failed",
              },
            },
          ],
        },
        { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
      ]);

      const result = await runAgainst(app.base, {
        allowWrites: true,
        maxPages: 1,
        agent: { provider, maxSteps: 12, maxTokens: 1_000_000, maxActions: 15 },
      });

      expect(result.summary.agentError).toBeUndefined();
      const confirmed = result.findings.find((finding) => finding.title === "Running the workspace report shows a crash error");
      expect(confirmed).toBeDefined();
      expect(confirmed?.status).toBe("confirmed");
      expect(confirmed?.steps.map((step) => step.kind)).toEqual(["navigate", "click"]);
      expect(new URL(confirmed!.steps[0]!.url!).pathname).toBe("/workspace");
      expect(confirmed?.reproduction.storageState).toBeTruthy();
      expect(confirmed?.reproduction.signedOutUrl).toBe(`${app.base}/login`);
      expect(confirmed?.reproduction.note).toContain("Earlier session steps before this page could not replay");
      // 2 primary attempts (fresh + storageState) + 1 stateOnly fallback (omitsInput skips signed-out replay).
      expect(confirmed?.proof?.replays).toBe(3);

      const verification = await verifyFinding(confirmed!, result.dir);
      expect(verification.exitCode).toBe(1);

      // Once the session expires and /workspace redirects to /login, verify detects session loss instead of reporting fixed.
      app.invalidateSession();
      const expired = await verifyFinding(confirmed!, result.dir);
      expect(expired.exitCode).toBe(2);
      expect(expired.message).toMatch(/no longer sign in/);
    } finally {
      await app.stop();
    }
  });

  it("still rejects pre-existing text on the before-last control check during suffix fallback and keeps full recorded steps", async () => {
    const app = await startOneTimeSetupApp();
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/setup" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: [
            { name: "fill_input", input: { ref: "f1.org", value: "Acme" } },
            { name: "click_element", input: { ref: "f1.submit" } },
          ],
        },
        { calls: [{ name: "navigate_internal", input: { path: "/workspace" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: (prev) => {
            const listed = JSON.parse(prev[1]!.content) as { buttons: Array<{ ref: string; text: string }> };
            const trigger = listed.buttons.find((button) => button.text === "Run report");
            return [{ name: "click_element", input: { ref: trigger!.ref } }];
          },
        },
        {
          calls: [
            {
              name: "propose_bug",
              input: {
                title: "Workspace shows pre-existing text after running report",
                steps_from: "all",
                impact: "wrong_information",
                category: "interaction",
                why_expected: "Testing that fallback still runs the before-last control check.",
                basis: "convention",
                expected: "Text does not appear.",
                actual: 'The page shows "Already there".',
                visible_text: "Already there",
              },
            },
          ],
        },
        { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
      ]);

      const result = await runAgainst(app.base, {
        allowWrites: true,
        maxPages: 1,
        agent: { provider, maxSteps: 12, maxTokens: 1_000_000, maxActions: 15 },
      });

      expect(result.summary.agentError).toBeUndefined();
      const rejected = result.findings.find((finding) => finding.title === "Workspace shows pre-existing text after running report");
      expect(rejected).toBeDefined();
      expect(rejected?.status).toBe("suspected");
      expect(rejected?.steps).toHaveLength(5);
      expect(rejected?.reproduction.note).toMatch(/^Could not replay the steps/);
      expect(rejected?.proof?.suspected).toMatch(/already held right before the last step/);
      expect(String(provider.resultData(5, 0).note)).toMatch(/already held right before the last step/);
    } finally {
      await app.stop();
    }
  });

  it("omits signedOutUrl on stateOnly fallback when the first suffix page does not redirect without cookies", async () => {
    let setupDone = false;
    let bugFixed = false;
    const server: Server = createServer((req, res) => {
      if (req.url === "/api/setup" && req.method === "POST") {
        setupDone = true;
        res.writeHead(200, { "content-type": "application/json", "set-cookie": "bma_pub_session=1; Path=/" });
        res.end('{"ok":true}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url === "/setup") {
        res.end(
          setupDone
            ? "<!doctype html><html><body><h1>Setup</h1><p>Already configured</p></body></html>"
            : `<!doctype html><html><body><form id="onboarding"><label for="org">Org</label><input id="org" name="org" /><button type="submit">Finish</button></form><script>document.getElementById('onboarding').addEventListener('submit', async (e) => { e.preventDefault(); await fetch('/api/setup', { method: 'POST' }); });</script></body></html>`,
        );
        return;
      }
      if (req.url === "/projects") {
        // Public page (does not redirect without cookies); clicking Open navigates away when signed in.
        const signedIn = (req.headers.cookie ?? "").includes("bma_pub_session=1");
        res.end(
          signedIn
            ? `<!doctype html><html><body><h1>Projects</h1><button id="open-item" type="button">Open item</button><script>document.getElementById('open-item').addEventListener('click', () => { location.href = '/projects/1'; });</script></body></html>`
            : "<!doctype html><html><body><h1>Projects</h1><p>Public directory</p></body></html>",
        );
        return;
      }
      if (req.url === "/projects/1") {
        res.end(
          bugFixed
            ? "<!doctype html><html><body><h1>Project 1</h1><p>Loaded cleanly</p></body></html>"
            : "<!doctype html><html><body><h1>Project 1</h1><p>Fatal detail error</p></body></html>",
        );
        return;
      }
      res.end("<!doctype html><html><body><h1>Home</h1></body></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    try {
      const provider = new ScriptedProvider([
        { calls: [{ name: "navigate_internal", input: { path: "/setup" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: [
            { name: "fill_input", input: { ref: "f1.org", value: "Acme" } },
            { name: "click_element", input: { ref: "f1.submit" } },
          ],
        },
        { calls: [{ name: "navigate_internal", input: { path: "/projects" } }, { name: "list_interactive_elements", input: {} }] },
        {
          calls: (prev) => {
            const listed = JSON.parse(prev[1]!.content) as { buttons: Array<{ ref: string; text: string }> };
            const openBtn = listed.buttons.find((button) => button.text === "Open item");
            return [{ name: "click_element", input: { ref: openBtn!.ref } }];
          },
        },
        {
          calls: [
            {
              name: "propose_bug",
              input: {
                title: "Opening project 1 from projects shows a fatal detail error",
                steps_from: "all",
                impact: "blocked_task",
                category: "interaction",
                why_expected: "Opening a project should display its details.",
                basis: "convention",
                expected: "Project details render.",
                actual: 'The page shows "Fatal detail error".',
                visible_text: "Fatal detail error",
              },
            },
          ],
        },
        { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
      ]);

      const result = await runAgainst(base, {
        allowWrites: true,
        maxPages: 1,
        agent: { provider, maxSteps: 12, maxTokens: 1_000_000, maxActions: 15 },
      });

      const confirmed = result.findings.find((finding) => finding.title === "Opening project 1 from projects shows a fatal detail error");
      expect(confirmed?.status).toBe("confirmed");
      expect(confirmed?.reproduction.storageState).toBeTruthy();
      expect(confirmed?.reproduction.signedOutUrl).toBeUndefined();
      expect((await verifyFinding(confirmed!, result.dir)).exitCode).toBe(1);

      bugFixed = true;
      const fixed = await verifyFinding(confirmed!, result.dir);
      expect(fixed.exitCode).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
