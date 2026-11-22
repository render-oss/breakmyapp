import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ToolResultMessage } from "../../src/agent/provider.js";
import { verifyFinding } from "../../src/findings/verify.js";
import type { Finding } from "../../src/core/types.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import { ScriptedProvider, type ScriptStep } from "../helpers/scriptedprovider.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 4428;
const TAG = "bma-acct01";
const AGENT_EMAIL = `agent.${TAG}@example.com`;

interface Listed {
  forms: Array<{ ref: string; fields: Array<{ ref: string; label: string }>; submit?: { ref: string; text?: string } }>;
  links?: Array<{ ref: string; text: string; path: string }>;
  buttons?: Array<{ ref: string; text: string }>;
}

/** The link with this text in a list_interactive_elements result. */
function linkWith(results: ToolResultMessage[], text: string) {
  const list = JSON.parse(results.at(-1)!.content) as Listed;
  const link = list.links?.find((item) => item.text === text);
  if (!link) throw new Error(`no link "${text}" in ${JSON.stringify(list)}`);
  return link;
}

/** The button with this text in a list_interactive_elements result. */
function buttonWith(results: ToolResultMessage[], text: string) {
  const list = JSON.parse(results.at(-1)!.content) as Listed;
  const button = list.buttons?.find((item) => item.text === text);
  if (!button) throw new Error(`no button "${text}" in ${JSON.stringify(list)}`);
  return button;
}

/** The turns of a scripted agent that signs up with this address and creates a project. The last result lists the Projects page. */
function signUpAndCreateProject(email: string): ScriptStep[] {
  return [
    { calls: [{ name: "navigate_internal", input: { path: "/signup" } }, { name: "list_interactive_elements", input: {} }] },
    {
      calls: (previous) => {
        const form = formWith(previous, "Email address");
        return [
          { name: "fill_input", input: { ref: form.field("Full name") } },
          { name: "fill_input", input: { ref: form.field("Email address"), value: email } },
          { name: "fill_input", input: { ref: form.field("Password") } },
          { name: "click_element", input: { ref: form.submit } },
          { name: "list_interactive_elements", input: {} },
        ];
      },
    },
    {
      calls: (previous) => {
        const form = formWith(previous, "Project name");
        return [
          { name: "fill_input", input: { ref: form.field("Project name") } },
          { name: "click_element", input: { ref: form.submit } },
          { name: "list_interactive_elements", input: {} },
        ];
      },
    },
  ];
}

const NO_ACTIVITY = {
  title: "The Activity page of a new project says there is no activity",
  steps_from: "all",
  impact: "wrong_information", why_expected: "The page should do what it says it does.", basis: "convention",
  expected: "The Activity page lists that the project was created.",
  actual: 'The page says "No activity yet."',
  visible_text: "No activity yet.",
};

/** The form of a list_interactive_elements result that has a field with this label. */
function formWith(results: ToolResultMessage[], label: string) {
  const list = JSON.parse(results.at(-1)!.content) as Listed;
  const form = list.forms.find((item) => item.fields.some((field) => field.label === label));
  if (!form?.submit) throw new Error(`no form with "${label}" in ${JSON.stringify(list)}`);
  return { field: (name: string) => form.fields.find((field) => field.label === name)!.ref, submit: form.submit.ref };
}

/** Runs the exported tests of a run folder with Playwright Test. Returns each test's status and error by finding ID. */
function runExportedTests(testsDir: string): Map<string, string> {
  const config = path.join(testsDir, "playwright.config.mjs");
  writeFileSync(config, `export default { testDir: ".", timeout: 30000, workers: 2 };\n`);
  const result = spawnSync(process.execPath, [path.join(root, "node_modules", "@playwright", "test", "cli.js"), "test", "--config", config, "--reporter=json"], {
    cwd: testsDir,
    encoding: "utf8",
    env: { ...process.env, CI: "1", NODE_PATH: path.join(root, "node_modules") },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 180_000,
  });
  if (!result.stdout.trim()) throw new Error(`Playwright gave no report:\n${result.stderr.slice(0, 4000)}`);
  const report = JSON.parse(result.stdout) as { suites: Array<{ specs: Array<{ title: string; tests: Array<{ results: Array<{ status: string; error?: { message?: string }; errors?: Array<{ message?: string }> }> }> }> }> };
  const statuses = new Map<string, string>();
  for (const suite of report.suites) {
    for (const spec of suite.specs) {
      const outcome = spec.tests[0]!.results[0]!;
      // Every error, not only the first: a test that timed out says in its second one which call it was waiting for.
      const messages = (outcome.errors ?? (outcome.error ? [outcome.error] : [])).map((error) => error.message ?? "").filter(Boolean);
      statuses.set(spec.title.split(" ")[0]!, `${outcome.status}${messages.length ? `: ${messages.join("\n").slice(0, 2000)}` : ""}`);
    }
  }
  return statuses;
}

// Everything of interest in the accounts fixture is behind a login, and the run has no --auth: it signs
// up by itself. A replay in a fresh context is not signed in, and it cannot sign up with the run's
// address again, because the fixture refuses a registered address with 409 as a real application does.
describe("findings seen while signed in to an account the run created", () => {
  let fixture: Fixture;
  let provider: ScriptedProvider;
  let agentRun: Awaited<ReturnType<typeof runAgainst>>;
  let crawl: Awaited<ReturnType<typeof runAgainst>>;
  let count: Finding;
  let exported: Finding;
  let done: Finding;
  // Two more agents, each with a project of its own that it opens by its address.
  let byLink: { provider: ScriptedProvider; run: Awaited<ReturnType<typeof runAgainst>>; finding: Finding; project: string };
  let byLanding: { provider: ScriptedProvider; run: Awaited<ReturnType<typeof runAgainst>>; finding: Finding; project: string };
  // One that proposes nothing: the detectors see the request that fails after its own steps.
  let byClick: { provider: ScriptedProvider; run: Awaited<ReturnType<typeof runAgainst>>; finding: Finding; project: string };

  /** A restart empties the fixture's memory: the same application with a reset database. */
  const restart = async (env: Record<string, string> = {}) => {
    await fixture.stop();
    fixture = await startFixture("accounts", PORT, env);
  };

  beforeAll(async () => {
    fixture = await startFixture("accounts", PORT);

    // The crawler signs up with the signup form, then explores what the account can reach.
    // The time cap is lifted: a slow machine must still reach the project pages, which come last.
    crawl = await runAgainst(fixture.url, { timeoutMs: 600_000 });

    // The agent signs up, creates a project, and loads Settings, where the sidebar counts no projects.
    // It proposes the bug with every step of its session, as the agent of the first AI pass did.
    provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/signup" } }, { name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const form = formWith(previous, "Email address");
          return [
            { name: "fill_input", input: { ref: form.field("Full name") } },
            { name: "fill_input", input: { ref: form.field("Email address"), value: AGENT_EMAIL } },
            { name: "fill_input", input: { ref: form.field("Password") } },
            { name: "click_element", input: { ref: form.submit } },
            { name: "list_interactive_elements", input: {} },
          ];
        },
      },
      {
        calls: (previous) => {
          const form = formWith(previous, "Project name");
          return [
            { name: "fill_input", input: { ref: form.field("Project name") } },
            { name: "click_element", input: { ref: form.submit } },
            { name: "navigate_internal", input: { path: "/app/settings" } },
          ];
        },
      },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "The sidebar counts 0 projects on Settings although the account has one",
              steps_from: "all",
              impact: "wrong_information", why_expected: "The page should do what it says it does.", basis: "convention",
              expected: "The sidebar shows Projects 1, as on the Projects page.",
              actual: 'The sidebar shows "Projects 0".',
              visible_text: "Projects 0",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    agentRun = await runAgainst(fixture.url, { maxPages: 1, runTag: TAG, agent: { provider, maxSteps: 8, maxTokens: 1_000_000, maxActions: 20 } });

    // This agent reads the address of its project from the link on the Projects page and goes there
    // with navigate_internal, as the agent of the first AI pass did, then opens the Activity page.
    {
      const tag = "bma-acct02";
      let project = "";
      const provider = new ScriptedProvider([
        ...signUpAndCreateProject(`agent.${tag}@example.com`),
        {
          calls: (previous) => {
            project = linkWith(previous, `Test User ${tag}`).path;
            return [{ name: "navigate_internal", input: { path: project } }, { name: "list_interactive_elements", input: {} }];
          },
        },
        { calls: (previous) => [{ name: "click_element", input: { ref: linkWith(previous, "Activity").ref } }] },
        { calls: [{ name: "propose_bug", input: NO_ACTIVITY }] },
        { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
      ]);
      const run = await runAgainst(fixture.url, { maxPages: 1, runTag: tag, agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 20 } });
      byLink = { provider, run, project, finding: run.findings.find((finding) => finding.title === NO_ACTIVITY.title)! };
    }

    // This one clicks the link to its project, leaves for Settings, and comes back to the project's
    // Activity page by its address. Settings has no link to it: only where the click ended says where the project is.
    {
      const tag = "bma-acct03";
      let project = "";
      const provider = new ScriptedProvider([
        ...signUpAndCreateProject(`agent.${tag}@example.com`),
        {
          calls: (previous) => {
            const link = linkWith(previous, `Test User ${tag}`);
            project = link.path;
            return [{ name: "click_element", input: { ref: link.ref } }, { name: "navigate_internal", input: { path: "/app/settings" } }];
          },
        },
        { calls: () => [{ name: "navigate_internal", input: { path: `${project}/activity` } }] },
        { calls: [{ name: "propose_bug", input: NO_ACTIVITY }] },
        { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
      ]);
      const run = await runAgainst(fixture.url, { maxPages: 1, runTag: tag, agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 20 } });
      byLanding = { provider, run, project, finding: run.findings.find((finding) => finding.title === NO_ACTIVITY.title)! };
    }

    // This one opens its project by its address and clicks "Mark all done". It proposes nothing: the
    // detectors see the request fail. The steps since the last navigation start at the project's
    // address, which only the run's own account can open.
    {
      const tag = "bma-acct04";
      let project = "";
      const provider = new ScriptedProvider([
        ...signUpAndCreateProject(`agent.${tag}@example.com`),
        {
          calls: (previous) => {
            project = linkWith(previous, `Test User ${tag}`).path;
            return [{ name: "navigate_internal", input: { path: project } }, { name: "list_interactive_elements", input: {} }];
          },
        },
        { calls: (previous) => [{ name: "click_element", input: { ref: buttonWith(previous, "Mark all done").ref } }] },
      ]);
      const run = await runAgainst(fixture.url, { maxPages: 1, runTag: tag, agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 20 } });
      byClick = { provider, run, project, finding: run.findings.find((finding) => finding.title.includes("/done"))! };
    }

    count = agentRun.findings.find((finding) => finding.title.startsWith("The sidebar counts 0 projects"))!;
    exported = crawl.findings.find((finding) => finding.title.includes("/api/export"))!;
    done = crawl.findings.find((finding) => finding.title.includes('"Mark all done"'))!;
  }, 900_000);

  afterAll(async () => {
    await fixture.stop();
  });

  it("confirms an agent's finding whose steps begin with the run's own signup", () => {
    // The agent did sign up and reach the page behind the login.
    expect(provider.resultData(1, 3).url).toBe(`${fixture.url}app`);
    expect(provider.resultData(4, 0).status, JSON.stringify(provider.resultData(4, 0))).toBe("confirmed");
    expect(count.status).toBe("confirmed");
    expect(count.steps.map((step) => step.description)).toEqual([
      "/signup",
      `fill Full name "Test User ${TAG}"`,
      `fill Email address "${AGENT_EMAIL}"`,
      'fill Password "Passw0rd!Test"',
      'click "Create account"',
      `fill Project name "Test User ${TAG}"`,
      'click "Create project"',
      "/app/settings",
    ]);
    // Only the address the signup registered is marked: a replay types one of its own there.
    expect(count.steps.filter((step) => step.unique).map((step) => step.value)).toEqual([AGENT_EMAIL]);
    expect(count.reproduction.note).toMatch(/fresh browser context\. The replay signed up with an email address of its own/);
    // A fresh context alone showed it: no cookies of the run were needed.
    expect(count.reproduction.storageState).toBeUndefined();
    expect(count.assertion).toEqual({ kind: "visible_text", value: "Projects 0" });
    expect(agentRun.summary.counts.suspected).toBe(0);
  });

  it("confirms a crawler finding behind the login by signing up for a new account first", () => {
    expect(exported?.status, crawl.findings.map((finding) => `${finding.status} ${finding.title}`).join(" | ")).toBe("confirmed");
    const descriptions = exported.steps.map((step) => step.description);
    expect(descriptions.slice(0, 5)).toEqual(["/signup", expect.stringMatching(/^fill Full name /), expect.stringMatching(/^fill Email address "qa\.tester\+bma-/), 'fill Password "Passw0rd!Test"', 'click "Create account"']);
    expect(descriptions.at(-1)).toBe('click "Export projects"');
    expect(exported.steps.filter((step) => step.unique).map((step) => step.description)).toEqual([descriptions[2]]);
    expect(exported.reproduction.note).toMatch(/after signing up for a new account/);
    expect(exported.reproduction.storageState).toBeUndefined();
    expect(exported.assertion).toMatchObject({ kind: "http_status", method: "GET", value: "500" });
  });

  // The signup page sends a signed-in visitor on to /app, so the second signup has no form to submit.
  it("lists the second-signup check as not run on a signup page that sends a signed-in visitor away", () => {
    const check = crawl.summary.checks?.find((entry) => entry.id === "second-signup");
    expect(check).toMatchObject({ ran: [], skipped: [{ route: "/signup", reason: "after the first signup, /signup now sends the run on to /app" }] });
    expect(crawl.log).toContain("second-signup check (/signup: after the first signup, /signup now sends the run on to /app)");
  });

  it("confirms a crawler finding on the page of a record the crawl created, with a record of the replay's own", () => {
    // A new account cannot open /app/projects/1, so the steps create a project first, as the crawl did.
    expect(done?.status, crawl.findings.map((finding) => `${finding.status} ${finding.title}`).join(" | ")).toBe("confirmed");
    const project = done.steps.at(-2)!.description;
    expect(project).toMatch(/^\/app\/projects\/\d+$/);
    const name = expect.stringMatching(/^Test User bma-[0-9a-f]{6}$/);
    expect(done.steps.map((step) => step.description)).toEqual([
      "/signup",
      expect.stringMatching(/^fill Full name /),
      expect.stringMatching(/^fill Email address "qa\.tester\+bma-/),
      'fill Password "Passw0rd!Test"',
      'click "Create account"',
      "/app",
      expect.stringMatching(/^fill Project name "Test User bma-[0-9a-f]{6}"$/),
      'click "Create project"',
      "/app",
      project,
      'click "Mark all done"',
    ]);
    // The page's own load keeps the link the crawl found it through.
    expect(done.steps.at(-2)).toEqual({ kind: "navigate", url: `${fixture.url}${project.slice(1)}`, description: project, via: { role: "link", name } });
    expect(done.reproduction.note).toMatch(/after signing up for a new account.* A record the steps created has another number there/);
    // No cookies of the run were needed.
    expect(done.reproduction.storageState).toBeUndefined();
    expect(done.reproduction.signedOutUrl).toBeUndefined();
    expect(done.assertion).toMatchObject({ kind: "http_status", method: "POST", value: "500" });
    expect(crawl.summary.counts.suspected).toBe(0);
  });

  it("confirms a failure the detectors see after the agent's own steps on its project, with every step in a fresh context", () => {
    const { provider, run, finding, project } = byClick;
    const tag = "bma-acct04";
    expect(project).toMatch(/^\/app\/projects\/\d+$/);
    // The agent did open its project, and the click did send the request that fails.
    expect(provider.resultData(3, 0)).toMatchObject({ url: `${fixture.url}${project.slice(1)}`, status: 200 });
    expect(provider.resultData(4, 0).findings_recorded).toEqual([finding.id]);
    expect(finding.status).toBe("confirmed");
    // The steps since the last navigation start at the project's address. They show the failure
    // only with the run's cookies, so the finding keeps every step, which need none.
    expect(finding.steps.map((step) => step.description)).toEqual([
      "/signup",
      `fill Full name "Test User ${tag}"`,
      `fill Email address "agent.${tag}@example.com"`,
      'fill Password "Passw0rd!Test"',
      'click "Create account"',
      `fill Project name "Test User ${tag}"`,
      'click "Create project"',
      project,
      'click "Mark all done"',
    ]);
    expect(finding.steps.at(-2)).toMatchObject({ kind: "navigate", via: { role: "link", name: `Test User ${tag}` } });
    expect(finding.reproduction.note).toMatch(/fresh browser context\. The replay signed up with an email address of its own.* A record the steps created has another number there/);
    expect(finding.reproduction.storageState).toBeUndefined();
    expect(finding.assertion).toMatchObject({ kind: "http_status", method: "POST", url: `${fixture.url}api${project.slice(4)}/done`, value: "500" });
    expect(run.summary.counts.suspected).toBe(0);
  });

  it("confirms an agent's finding whose steps open the project they created by its address", () => {
    const { provider, run, finding, project } = byLink;
    const tag = "bma-acct02";
    expect(project).toMatch(/^\/app\/projects\/\d+$/);
    // The agent did open its project, and the Activity page behind it.
    expect(provider.resultData(3, 0)).toMatchObject({ url: `${fixture.url}${project.slice(1)}`, status: 200 });
    expect(provider.resultData(4, 0).url).toBe(`${fixture.url}${project.slice(1)}/activity`);
    expect(provider.resultData(6, 0).status, JSON.stringify(provider.resultData(6, 0))).toBe("confirmed");
    expect(finding.status).toBe("confirmed");
    expect(finding.steps.map((step) => step.description).slice(5)).toEqual([`fill Project name "Test User ${tag}"`, 'click "Create project"', project, 'click "Activity"']);
    // The step keeps the address the run opened, with the link that pointed to it. The click keeps where it ended.
    expect(finding.steps.at(-2)).toEqual({ kind: "navigate", url: `${fixture.url}${project.slice(1)}`, description: project, via: { role: "link", name: `Test User ${tag}` } });
    expect(finding.steps.at(-1)).toMatchObject({ kind: "click", lands: `${fixture.url}${project.slice(1)}/activity` });
    // A new account's project has another number, and no cookies of the run were needed to get to it.
    expect(finding.reproduction.note).toMatch(/fresh browser context\. The replay signed up with an email address of its own.* A record the steps created has another number there/);
    expect(finding.reproduction.storageState).toBeUndefined();
    expect(finding.assertion).toEqual({ kind: "visible_text", value: "No activity yet." });
    expect(run.summary.counts.suspected).toBe(0);
  });

  it("confirms one whose steps come back to the project from a page without a link to it", () => {
    const { provider, run, finding, project } = byLanding;
    expect(provider.resultData(4, 0)).toMatchObject({ url: `${fixture.url}${project.slice(1)}/activity`, status: 200 });
    expect(provider.resultData(6, 0).status, JSON.stringify(provider.resultData(6, 0))).toBe("confirmed");
    expect(finding.status).toBe("confirmed");
    expect(finding.steps.map((step) => step.description).slice(6)).toEqual(['click "Create project"', 'click "Test User bma-acct03"', "/app/settings", `${project}/activity`]);
    expect(finding.steps.at(-3)).toMatchObject({ kind: "click", lands: `${fixture.url}${project.slice(1)}` });
    // Settings has no link to the project, so the last step has none to follow.
    expect(finding.steps.at(-1)).toEqual({ kind: "navigate", url: `${fixture.url}${project.slice(1)}/activity`, description: `${project}/activity` });
    expect(finding.reproduction.note).toMatch(/A record the steps created has another number there/);
    expect(finding.reproduction.storageState).toBeUndefined();
    expect(run.summary.counts.suspected).toBe(0);
  });

  it("exports tests that sign up with an address of their own", () => {
    const spec = readFileSync(path.join(agentRun.dir, count.testFile!), "utf8");
    expect(spec).toContain(`const fresh = (text: string) => text.split(${JSON.stringify(AGENT_EMAIL)}).join(${JSON.stringify(`agent.${TAG}-`)} + nonce + "@example.com")`);
    expect(spec).toContain(`.fill(fresh(${JSON.stringify(AGENT_EMAIL)}));`);
    // Nothing else goes through it: the name and the password are typed as recorded.
    expect(spec.match(/fresh\(/g)).toHaveLength(1);
  });

  it("verify says each finding still shows, as often as it is asked", async () => {
    for (const round of [1, 2]) {
      expect(await verifyFinding(count, agentRun.dir), `round ${round}`).toMatchObject({ status: "broken", exitCode: 1 });
      expect(await verifyFinding(exported, crawl.dir), `round ${round}`).toMatchObject({ status: "broken", exitCode: 1 });
    }
    expect(await verifyFinding(done, crawl.dir)).toMatchObject({ status: "broken", exitCode: 1 });
    // Each of these replays creates one more project, with one more number.
    for (const { finding, run } of [byLink, byLanding, byClick]) {
      const result = await verifyFinding(finding, run.dir);
      expect(result, result.message).toMatchObject({ status: "broken", exitCode: 1 });
    }
    // So does each run of the exported tests, in a database that still holds the run's project.
    expect(runExportedTests(path.join(byLink.run.dir, "tests")).get(byLink.finding.id)).toMatch(/^failed: .*the page should not show this text/s);
    expect(runExportedTests(path.join(byLanding.run.dir, "tests")).get(byLanding.finding.id)).toMatch(/^failed: .*the page should not show this text/s);
  });

  it("after a restart, every replay still shows the bug: each signs up and creates what it needs", async () => {
    await restart();
    expect(await verifyFinding(count, agentRun.dir)).toMatchObject({ status: "broken", exitCode: 1 });
    expect(await verifyFinding(exported, crawl.dir)).toMatchObject({ status: "broken", exitCode: 1 });
    // The reset database has no session of the run and none of its projects. The replay needs neither.
    const again = await verifyFinding(done, crawl.dir);
    expect(again, again.message).toMatchObject({ status: "broken", exitCode: 1 });

    // The reset database numbers its projects from 1 again, whatever number the run's project had.
    for (const { finding, run } of [byLink, byLanding, byClick]) {
      const result = await verifyFinding(finding, run.dir);
      expect(result, result.message).toMatchObject({ status: "broken", exitCode: 1 });
    }

    const agentTests = runExportedTests(path.join(agentRun.dir, "tests"));
    expect(agentTests.get(count.id)).toMatch(/^failed: .*the page should not show this text/s);
    const crawlTests = runExportedTests(path.join(crawl.dir, "tests"));
    expect(crawlTests.get(exported.id)).toMatch(/^failed: .*the request should not fail/s);
    expect(crawlTests.get(done.id)).toMatch(/^failed: .*the request should not fail/s);
    expect(runExportedTests(path.join(byClick.run.dir, "tests")).get(byClick.finding.id)).toMatch(/^failed: .*the request should not fail/s);
  });

  it("against the fixed application, verify and the exported tests pass", async () => {
    await restart({ FIXED: "1" });
    const fixedCount = await verifyFinding(count, agentRun.dir);
    expect(fixedCount, fixedCount.message).toMatchObject({ status: "fixed", exitCode: 0 });
    const fixedExport = await verifyFinding(exported, crawl.dir);
    expect(fixedExport, fixedExport.message).toMatchObject({ status: "fixed", exitCode: 0 });
    const fixedDone = await verifyFinding(done, crawl.dir);
    expect(fixedDone, fixedDone.message).toMatchObject({ status: "fixed", exitCode: 0 });

    for (const { finding, run } of [byLink, byLanding, byClick]) {
      const result = await verifyFinding(finding, run.dir);
      expect(result, result.message).toMatchObject({ status: "fixed", exitCode: 0 });
      expect(runExportedTests(path.join(run.dir, "tests")).get(finding.id)).toBe("passed");
    }

    expect(runExportedTests(path.join(agentRun.dir, "tests")).get(count.id)).toBe("passed");
    const crawlTests = runExportedTests(path.join(crawl.dir, "tests"));
    expect(crawlTests.get(exported.id)).toBe("passed");
    expect(crawlTests.get(done.id)).toBe("passed");
  });
});

// The same journey where each project on the list is a card: one link around a heading and a
// paragraph. The link's text ("Test User bma-acct040 tasks") is not its accessible name
// ("Test User bma-acct04 0 tasks"), so a lookup by role and name finds no such link.
describe("a project that the list shows as a card", () => {
  const CARDS_PORT = PORT + 1;
  const tag = "bma-acct04";
  let fixture: Fixture;
  let provider: ScriptedProvider;
  let run: Awaited<ReturnType<typeof runAgainst>>;
  let finding: Finding;
  let project = "";

  const restart = async (env: Record<string, string> = {}) => {
    await fixture.stop();
    fixture = await startFixture("accounts", CARDS_PORT, { CARDS: "1", ...env });
  };

  beforeAll(async () => {
    fixture = await startFixture("accounts", CARDS_PORT, { CARDS: "1" });
    // The agent reads the address of its project from the card and goes there with navigate_internal.
    provider = new ScriptedProvider([
      ...signUpAndCreateProject(`agent.${tag}@example.com`),
      {
        calls: (previous) => {
          const list = JSON.parse(previous.at(-1)!.content) as Listed;
          project = list.links!.find((link) => /^\/app\/projects\/\d+$/.test(link.path))!.path;
          return [{ name: "navigate_internal", input: { path: project } }, { name: "list_interactive_elements", input: {} }];
        },
      },
      { calls: (previous) => [{ name: "click_element", input: { ref: linkWith(previous, "Activity").ref } }] },
      { calls: [{ name: "propose_bug", input: NO_ACTIVITY }] },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    run = await runAgainst(fixture.url, { maxPages: 1, runTag: tag, agent: { provider, maxSteps: 10, maxTokens: 1_000_000, maxActions: 20 } });
    finding = run.findings.find((item) => item.title === NO_ACTIVITY.title)!;
  }, 300_000);

  afterAll(async () => {
    await fixture.stop();
  });

  it("keeps the card as the link to the project, by its text, and confirms the finding in a new account", () => {
    expect(provider.resultData(6, 0).status, JSON.stringify(provider.resultData(6, 0))).toBe("confirmed");
    expect(finding.status).toBe("confirmed");
    expect(finding.steps.at(-2)).toEqual({ kind: "navigate", url: `${fixture.url}${project.slice(1)}`, description: project, via: { role: "link", name: `Test User ${tag}0 tasks` } });
    expect(finding.reproduction.note).toMatch(/A record the steps created has another number there/);
    expect(finding.reproduction.storageState).toBeUndefined();
    expect(run.summary.counts.suspected).toBe(0);
  });

  it("verify and the exported test find the card again after a restart, and pass against the fix", async () => {
    await restart();
    const broken = await verifyFinding(finding, run.dir);
    expect(broken, broken.message).toMatchObject({ status: "broken", exitCode: 1 });
    expect(runExportedTests(path.join(run.dir, "tests")).get(finding.id)).toMatch(/^failed: .*the page should not show this text/s);

    await restart({ FIXED: "1" });
    const fixedNow = await verifyFinding(finding, run.dir);
    expect(fixedNow, fixedNow.message).toMatchObject({ status: "fixed", exitCode: 0 });
    expect(runExportedTests(path.join(run.dir, "tests")).get(finding.id)).toBe("passed");
  });
});

/** A reviewing model that finds no leads on any page and accepts every hypothesis. It keeps the review requests. */
class AcceptingReviewer extends ScriptedProvider {
  override async complete(_system: string, message: string) {
    const review = message.startsWith("Hypothesis:");
    if (review) this.completions.push(message);
    const text = review
      ? JSON.stringify({ verdict: "accept", reason: "The project was created, so its activity cannot be empty.", proof: "text", title: "", impact: "", expected: "", actual: "", visible_text: "", url_contains: "" })
      : JSON.stringify({ leads: [] });
    return { text, usage: { input: 1000, cachedInput: 0, cacheWrite: 0, output: 50 } };
  }
}

// The agent goes to its project by a typed address from Settings, which has no link to it, so the
// replay of the whole session cannot open the project in its new account. The agent then does what
// request_reproduction recommends: it proposes the bug again with the steps since the last navigation.
describe("a hypothesis that comes back with the steps since the last navigation", () => {
  const tag = "bma-acct05";
  let fixture: Fixture;
  let provider: ScriptedProvider;
  let reviewer: AcceptingReviewer;
  let run: Awaited<ReturnType<typeof runAgainst>>;
  let project = "";

  beforeAll(async () => {
    fixture = await startFixture("accounts", PORT + 2);
    provider = new ScriptedProvider([
      ...signUpAndCreateProject(`agent.${tag}@example.com`),
      {
        calls: (previous) => {
          project = linkWith(previous, `Test User ${tag}`).path;
          return [
            { name: "navigate_internal", input: { path: "/app/settings" } },
            { name: "navigate_internal", input: { path: project } },
            { name: "list_interactive_elements", input: {} },
          ];
        },
      },
      { calls: (previous) => [{ name: "click_element", input: { ref: linkWith(previous, "Activity").ref } }] },
      { calls: [{ name: "propose_bug", input: NO_ACTIVITY }] },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
      { calls: [{ name: "propose_bug", input: { ...NO_ACTIVITY, steps_from: "last_navigation" } }] },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-2" } }] },
    ]);
    reviewer = new AcceptingReviewer([], 1000, "claude-opus-5-5");
    run = await runAgainst(fixture.url, { maxPages: 1, runTag: tag, agent: { provider, reviewer, maxSteps: 12, maxTokens: 1_000_000, maxActions: 20 } });
  }, 300_000);

  afterAll(async () => {
    await fixture.stop();
  });

  it("tells the reviewer which finding it restates and which steps of the session are left out", () => {
    // The replay of the whole session could not open the project, and says what to do next.
    const first = provider.resultData(6, 0);
    expect(first.status, JSON.stringify(first)).toBe("suspected");
    expect(first.note).toMatch(/Could not replay the steps.*propose it again with steps_from: "last_navigation"/s);

    expect(reviewer.completions).toHaveLength(2);
    expect(reviewer.completions[0]).not.toContain("Accepted before on this page");
    const again = reviewer.completions[1]!;
    expect(again).toContain(`Steps the replay runs:\n- ${project}\n- click "Activity"\n`);
    expect(again).toContain(`Accepted before on this page, with the steps of the whole session. That replay could not perform one of its steps again:\n- ${NO_ACTIVITY.title}\n`);
    expect(again).toContain("Earlier steps of the session, not replayed now.");
    expect(again).toContain(`- fill Project name "Test User ${tag}"\n- click "Create project"\n- /app/settings\n`);
  });

  it("confirms the finding with the session's cookies", () => {
    const second = provider.resultData(8, 0);
    expect(second.status, JSON.stringify(second)).toBe("confirmed");
    const finding = run.findings.find((item) => item.title === NO_ACTIVITY.title)!;
    expect(finding.status).toBe("confirmed");
    expect(finding.steps.map((step) => step.description)).toEqual([project, 'click "Activity"']);
    // The second replay of the same finding keeps its own copy of the cookies.
    expect(finding.reproduction.storageState).toMatch(new RegExp(`^state/${finding.id}(-retry\\d+)?\\.json$`));
    expect(run.summary.counts.suspected).toBe(0);
  });
});
