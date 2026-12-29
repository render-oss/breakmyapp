import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findingsFileSchema } from "../../src/findings/schema.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import { buildBadge } from "../../src/report/badge.js";
import { commentBody } from "../../action/body.mjs";
import type { RunResult } from "../../src/core/run.js";

describe("healthy fixture", () => {
  let fixture: Fixture;
  let result: RunResult & { log: string };

  beforeAll(async () => {
    fixture = await startFixture("healthy", 4411);
    result = await runAgainst(fixture.url);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("produces zero findings", () => {
    expect(result.findings.map((finding) => finding.title)).toEqual([]);
  });

  // Calls to the API that CORS stops are not findings, in any engine; the run says it did not check them.
  it("lists the API calls CORS kept from the page as not checked", () => {
    const api = `127.0.0.1:${Number(new URL(fixture.url).port) + 1000}`;
    expect([...(result.summary.unreadRequests ?? [])].sort()).toEqual(
      [
        `DELETE ${api}/drafts/1`,
        `GET ${api}/shared/latest`,
        `GET ${api}/tips`,
        `GET 127.0.0.1:${Number(new URL(fixture.url).port) + 2000}/feed-data`,
        `POST ${api}/drafts`,
      ].sort(),
    );
    // The terminal, the HTML report, the Action comment, and the badge all say so.
    const said = "Not checked: 5 calls to another origin got no answer the page could read, as when CORS blocks them, so their status is unknown (";
    expect(result.log).toContain(said);
    expect(readFileSync(result.paths.report, "utf8")).toContain(said);
    const file = findingsFileSchema.parse(JSON.parse(readFileSync(result.paths.findings, "utf8")));
    expect(commentBody(file)).toContain(said);
    expect(buildBadge(file.summary).message).toContain("0 bugs · 5 not tested");
  });

  it("explores every page and prints the clean headline", () => {
    expect(result.summary.pages).toBeGreaterThanOrEqual(7);
    expect(result.summary.interactions).toBeGreaterThanOrEqual(20);
    expect(result.log).toContain(`No confirmed bugs in ${result.summary.pages} pages and ${result.summary.interactions} interactions`);
    expect(result.summary.score.value).toBe(100);
    expect(result.summary.accessibilityChecked).toBe(false);
    expect(result.summary.counts.accessibility).toBe(0);
  });

  // A clean run says what it covered: a check that never ran found nothing because it tested nothing.
  it("says which crawler checks ran, and that the delete checks need --allow-deletes", () => {
    const file = findingsFileSchema.parse(JSON.parse(readFileSync(result.paths.findings, "utf8")));
    const checks = new Map((file.summary.checks ?? []).map((check) => [check.id, check]));
    expect(checks.get("delete-row")).toMatchObject({ name: "delete check", ran: [], skipped: [{ reason: "needs --allow-deletes" }] });
    expect(checks.get("delete-records")).toMatchObject({ ran: [], skipped: [{ reason: "needs --allow-deletes" }] });
    expect(checks.get("upload-type")).toMatchObject({ ran: [], skipped: [{ reason: "tried no form with a file field" }] });

    const ran = [...checks.values()].filter((check) => check.ran.length > 0).length;
    expect(result.log).toContain(`Checks    ${ran} of the crawler's ${checks.size} page checks ran`);
    expect(result.log).toMatch(/Not run   .*delete check \(needs --allow-deletes\)/);
    const html = readFileSync(result.paths.report, "utf8");
    expect(html).toContain(`${ran} of the crawler's ${checks.size} page checks ran.`);
    expect(html).toContain('<h2 id="checks">Checks</h2>');
  });

  it("treats immediate single-click deletion of a created note without a confirm prompt as healthy", async () => {
    // Also verify a note title with </script> and HTML syntax escapes cleanly on /notes and /notes/:id.
    const special = await fetch(new URL("/api/notes", fixture.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: 'Safe </script><script>throw new Error("xss")</script>' }),
    });
    expect(special.status).toBe(201);
    const withDeletes = await runAgainst(fixture.url, { allowWrites: true, allowDeletes: true });
    expect(withDeletes.findings.map((finding) => finding.title)).toEqual([]);
    const checks = new Map((withDeletes.summary.checks ?? []).map((check) => [check.id, check]));
    expect(checks.get("delete-row")?.ran).toContain("/notes");
    expect(checks.get("delete-records")?.ran).toContain("/notes");
  });
});

// Without --allow-writes, /team's GraphQL query goes through, so the page is tested. /roster's persisted
// query, sent by its hash alone, is blocked, and its button then throws. That is the run's doing: the
// page's controls are not tried, so nothing is reported, and the load is counted as not tested, in both passes.
describe("healthy fixture without --allow-writes", () => {
  let fixture: Fixture;
  let result: RunResult & { log: string };

  beforeAll(async () => {
    fixture = await startFixture("healthy", 4421);
    result = await runAgainst(fixture.url, { allowWrites: false, viewport: "both", verbose: true });
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("reports nothing from a page whose load sent a blocked write, and counts it as not tested", () => {
    expect(result.findings.map((finding) => `${finding.status} ${finding.title}`)).toEqual([]);
    expect(result.summary.notTested?.routes).toEqual(expect.arrayContaining(["/roster", "/chat"]));
    expect(result.summary.notTested?.routes).not.toContain("/team");
    expect(result.pages.map((page) => new URL(page.url).pathname)).toContain("/team");
    // /chat sends no write, but its SharedWorker cannot start without --allow-writes: that is counted as blocked too.
    expect(result.log).toContain("not tested: loading the page on /chat sent a write that was blocked (needs --allow-writes, and writeOrigins for a remote API): SharedWorker /chat-worker.js");
    expect(result.log).toContain("not tested: the controls of /roster: loading the page sent a write that was blocked (needs --allow-writes, and writeOrigins for a remote API)");
    const checks = new Map((result.summary.checks ?? []).map((check) => [check.id, check]));
    expect(checks.get("reload")?.skipped).toContainEqual({ route: "/roster", reason: "its controls were not tried: loading the page sent a write that was blocked (needs --allow-writes, and writeOrigins for a remote API)" });
  });
});
