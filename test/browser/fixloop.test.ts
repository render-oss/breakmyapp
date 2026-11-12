import { execFile } from "node:child_process";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import { ScriptedProvider } from "../helpers/scriptedprovider.js";
import { verifyFinding } from "../../src/findings/verify.js";
import type { RunResult } from "../../src/core/run.js";
import type { Finding } from "../../src/core/types.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const exec = promisify(execFile);
const PORT = 4417;

/** Runs every exported test of the run with Playwright Test and returns each test's status by finding ID. */
async function runExportedTests(dir: string): Promise<Map<string, string>> {
  const config = path.join(dir, "playwright.config.mjs");
  if (!existsSync(config)) writeFileSync(config, 'export default { testDir: "tests", workers: 4, timeout: 30000 };\n');
  const cli = path.join(root, "node_modules", "@playwright", "test", "cli.js");
  const { stdout, stderr } = await exec(process.execPath, [cli, "test", "--config", config, "--reporter=json"], { cwd: dir, maxBuffer: 64 * 1024 * 1024 }).catch(
    // Playwright exits 1 when a test fails. The JSON report is what counts.
    (error: { stdout: string; stderr: string }) => ({ stdout: error.stdout, stderr: error.stderr }),
  );
  if (!stdout.trim()) throw new Error(`Playwright gave no report:\n${stderr.slice(0, 4000)}`);
  const report = JSON.parse(stdout) as { suites: Array<{ specs: Array<{ title: string; tests: Array<{ results: Array<{ status: string; error?: { message?: string } }> }> }> }> };
  const statuses = new Map<string, string>();
  for (const suite of report.suites) {
    for (const spec of suite.specs) {
      const result = spec.tests[0]!.results[0]!;
      const id = spec.title.split(" ")[0]!;
      statuses.set(id, result.status);
      if (result.error?.message) testErrors.set(id, result.error.message.slice(0, 1500));
    }
  }
  return statuses;
}

/** The error of each failed exported test from the last run, for the assertion messages. */
const testErrors = new Map<string, string>();

async function cliVerify(dir: string, id: string): Promise<number> {
  const args = [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), path.join(root, "src", "cli", "index.ts"), "verify", id, "--out", path.dirname(dir), "--run", path.basename(dir)];
  try {
    await exec(process.execPath, args, { cwd: root });
    return 0;
  } catch (error) {
    return (error as { code: number }).code;
  }
}

// The fix handoff end to end: every confirmed finding on the broken fixture fails its check before
// a scripted fix and passes after it, through both `breakmyapp verify` and the exported test.
describe("fix and verify on the broken fixture", () => {
  let fixture: Fixture;
  let result: RunResult & { log: string };
  let confirmed: Finding[];

  beforeAll(async () => {
    fixture = await startFixture("broken", PORT);
    const provider = new ScriptedProvider([
      // A wrong text: a quote in the password ends in a generic error.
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
            input: { title: "Signing up with a quote in the password shows a generic error", impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention", expected: "The account is created.", actual: "Something went wrong.", visible_text: "Something went wrong." },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
      // A wrong link: "See plans" opens the settings page.
      { calls: [{ name: "navigate_internal", input: { path: "/" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const { links } = JSON.parse(previous[0]!.content) as { links: Array<{ ref: string; text: string }> };
          return [{ name: "click_element", input: { ref: links.find((link) => link.text === "See plans")?.ref ?? "l0" } }];
        },
      },
      {
        calls: [
          {
            name: "propose_bug",
            input: { title: "The See plans link opens the settings page", impact: "wrong_information", why_expected: "The page should do what it says it does.", basis: "convention", category: "navigation", expected: "The pricing page opens.", actual: "Settings opens.", url_contains: "/settings" },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-2" } }] },
      // An error thrown after the page settles.
      { calls: [{ name: "navigate_internal", input: { path: "/late" } }] },
      {
        calls: [
          {
            name: "propose_bug",
            input: { title: "Loading /late throws Late boom after the page shows", impact: "blocked_task", why_expected: "The page should do what it says it does.", basis: "convention", category: "javascript-error", expected: "No exception.", actual: "An uncaught exception." },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-3" } }] },
    ]);
    result = await runAgainst(fixture.url, { viewport: "both", agent: { provider, maxSteps: 30, maxTokens: 1_000_000, maxActions: 30 } });
    confirmed = result.findings.filter((finding) => finding.status === "confirmed");
    // The exported tests import @playwright/test, which resolves from this repository.
    symlinkSync(path.join(root, "node_modules"), path.join(path.dirname(result.dir), "node_modules"), "dir");
  }, 400_000);

  afterAll(async () => {
    await fixture.stop();
  });

  it("saves the check on every confirmed finding, of every kind", () => {
    expect(confirmed.length, result.findings.map((finding) => finding.title).join(" | ")).toBeGreaterThanOrEqual(15);
    for (const finding of confirmed) expect(finding.assertion, finding.title).toBeDefined();
    const kinds = new Set(confirmed.map((finding) => finding.assertion?.kind));
    // "all" is the two fields of the settings form that are not kept.
    expect([...kinds].sort()).toEqual(["all", "http_status", "layout", "no_page_error", "url_contains", "visible_text"]);
    const byTitle = (prefix: string) => confirmed.find((finding) => finding.title.startsWith(prefix))?.assertion;
    expect(byTitle("Signing up with a quote")).toEqual({ kind: "visible_text", value: "Something went wrong." });
    expect(byTitle("The See plans link")).toEqual({ kind: "url_contains", value: "/settings" });
    expect(byTitle("Loading /late throws")).toEqual({ kind: "no_page_error", value: "Error: Late boom" });
  });

  it("writes a fix brief per confirmed finding and fix links in the report", () => {
    for (const finding of confirmed) expect(existsSync(path.join(result.dir, "fixes", `${finding.id}.md`)), finding.id).toBe(true);
    const html = readFileSync(path.join(result.dir, "index.html"), "utf8");
    expect(html).toContain('href="claude-cli://open?cwd=');
    expect(html).toContain('href="codex://new?path=');
    expect(html).not.toContain("cursor://");
    expect(html).toContain("Copy prompt");
    expect(html).toContain(`Fix all ${confirmed.length} confirmed findings`);
  });

  it("fails every check before the fix and passes every one after it", async () => {
    const before = new Map<string, number>();
    for (const finding of confirmed) before.set(finding.id, (await verifyFinding(finding, result.dir)).exitCode);
    const testsBefore = await runExportedTests(result.dir);
    expect(await cliVerify(result.dir, confirmed[0]!.id)).toBe(1);

    // The scripted fix: the same app with every defect fixed.
    await fixture.stop();
    fixture = await startFixture("broken", PORT, { FIXED: "1" });

    const after = new Map<string, number>();
    for (const finding of confirmed) after.set(finding.id, (await verifyFinding(finding, result.dir)).exitCode);
    const testsAfter = await runExportedTests(result.dir);
    expect(await cliVerify(result.dir, confirmed[0]!.id)).toBe(0);

    for (const finding of confirmed) {
      const label = `${finding.id} ${finding.title}`;
      expect(before.get(finding.id), `verify before: ${label}`).toBe(1);
      expect(testsBefore.get(finding.id), `test before: ${label}`).toBe("failed");
      expect(after.get(finding.id), `verify after: ${label}`).toBe(0);
      expect(testsAfter.get(finding.id), `test after: ${label}\n${testErrors.get(finding.id) ?? ""}`).toBe("passed");
    }

    // With the app down, the steps no longer run.
    await fixture.stop();
    expect((await verifyFinding(confirmed[0]!, result.dir)).exitCode).toBe(2);
    fixture = await startFixture("broken", PORT);
  }, 600_000);
});
