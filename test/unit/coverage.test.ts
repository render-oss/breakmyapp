import { describe, expect, it } from "vitest";
import { Coverage, describeNotTested, describeRateLimited, describeUnattributed } from "../../src/core/coverage.js";
import { renderHtml } from "../../src/report/html.js";
import { commentBody } from "../../action/body.mjs";
import { buildBadge } from "../../src/report/badge.js";

const writes = { allowWrites: true, allowDeletes: false };

function covered(record: (coverage: Coverage) => void, config = writes, stoppedEarly?: string) {
  const coverage = new Coverage();
  coverage.start();
  record(coverage);
  return new Map((coverage.summarize(config, stoppedEarly) ?? []).map((check) => [check.id, check]));
}

describe("check coverage", () => {
  it("reports nothing when no crawl ran", () => {
    expect(new Coverage().summarize(writes)).toBeUndefined();
  });

  it("lists a check its flag keeps off as not run, with the flag, even where it would have skipped", () => {
    const checks = covered((coverage) => coverage.record("delete-records", undefined, "no page the crawl reached showed a delete button"));
    expect(checks.get("delete-row")).toMatchObject({ ran: [], skipped: [{ reason: "needs --allow-deletes" }] });
    expect(checks.get("delete-records")?.skipped[0]).toEqual({ reason: "needs --allow-deletes" });
    expect(covered(() => undefined, { allowWrites: false, allowDeletes: false }).get("enter")?.skipped).toEqual([{ reason: "needs --allow-writes" }]);
  });

  it("records the route pattern a check ran on once, and each reason it skipped a page once", () => {
    const checks = covered((coverage) => {
      coverage.record("enter", "http://localhost:3000/projects/1");
      coverage.record("enter", "http://localhost:3000/projects/2");
      coverage.record("apostrophe-email", "http://localhost:3000/signup", "the form is not there again: /signup now sends the run on to /app");
      coverage.record("apostrophe-email", "http://localhost:3000/signup", "the form is not there again: /signup now sends the run on to /app");
    });
    expect(checks.get("enter")).toMatchObject({ ran: ["/projects/:id"], skipped: [] });
    expect(checks.get("apostrophe-email")).toMatchObject({ ran: [], skipped: [{ route: "/signup", reason: "the form is not there again: /signup now sends the run on to /app" }] });
  });

  it("does not say no page had what a check needs when the run stopped before it could look", () => {
    expect(covered(() => undefined).get("upload-type")?.skipped).toEqual([{ reason: "tried no form with a file field" }]);
    expect(covered(() => undefined, writes, "reached the limit of 60 actions").get("upload-type")?.skipped).toEqual([
      { reason: "tried no form with a file field before the run stopped: reached the limit of 60 actions" },
    ]);
  });

  it("does not read a check that ran on some pages as complete when the run stopped before it finished", () => {
    const record = (coverage: Coverage) => coverage.record("upload-type", "http://localhost:3000/settings");
    expect(covered(record).get("upload-type")).toMatchObject({ ran: ["/settings"], skipped: [] });
    expect(covered(record, writes, "reached the limit of 150 actions").get("upload-type")).toMatchObject({
      ran: ["/settings"],
      skipped: [{ reason: "the run stopped before it finished: reached the limit of 150 actions" }],
    });
  });

  it("names the checks that did not run in the report and the pull request comment", () => {
    const checks = [...covered((coverage) => coverage.record("lost-save", "http://localhost:3000/settings")).values()];
    const summary = {
      schemaVersion: 1 as const,
      version: "0.6.0",
      runId: "r1",
      target: "http://localhost:3000",
      startedAt: "2026-11-12T00:00:00.000Z",
      finishedAt: "2026-11-12T00:01:00.000Z",
      durationMs: 60_000,
      pages: 3,
      interactions: 9,
      viewports: ["desktop" as const],
      limits: { maxPages: 10, maxActions: 50, maxDepth: 3, timeoutMs: 60_000 },
      accessibilityChecked: false,
      counts: { critical: 0, high: 0, medium: 0, low: 0, informational: 0, confirmed: 0, suspected: 0, accessibility: 0 },
      score: { value: 100, pages: 3, interactions: 9 },
      timeToFirstFindingMs: null,
      checks,
    };
    const file = { summary, findings: [], pages: [], accessibility: [] };
    const html = renderHtml(file, { footer: false });
    expect(html).toContain("1 of the crawler's 12 page checks ran. Not run: Enter check (tried no form that adds a row, shown as the page loads), ");
    expect(html).toContain("delete check (needs --allow-deletes)");
    expect(html).toContain("11 of the crawler's page checks did not run");
    const body = commentBody(file, {});
    expect(body).toContain("1 of the crawler's 12 page checks ran. Not run: Enter check, delete check, delete pass,");
    // A findings.json from before the field says nothing about checks, rather than that none ran.
    expect(commentBody({ ...file, summary: { ...summary, checks: undefined } }, {})).not.toContain("page checks");
  });

  it("counts the actions and page loads that sent a blocked write, by route, and says so in the report and the comment", () => {
    const coverage = new Coverage();
    expect(coverage.blocked("http://localhost:3000/projects/1", 'click "Star"', [])).toBe(false);
    expect(coverage.notTested()).toBeUndefined();
    expect(coverage.blocked("http://localhost:3000/projects/1", 'click "Star"', ["POST /api/star"])).toBe(true);
    expect(coverage.blocked("http://localhost:3000/projects/2", "loading the page", ["POST /api/visit"])).toBe(true);
    const notTested = coverage.notTested();
    expect(notTested).toEqual({ count: 2, routes: ["/projects/:id"] });
    expect(describeNotTested(notTested!)).toBe("Not tested: 2 actions or page loads sent a write that was blocked (/projects/:id). --allow-writes would test them.");
    const summary = {
      schemaVersion: 1 as const,
      version: "0.6.0",
      runId: "r1",
      target: "http://localhost:3000",
      startedAt: "2026-11-12T00:00:00.000Z",
      finishedAt: "2026-11-12T00:01:00.000Z",
      durationMs: 60_000,
      pages: 3,
      interactions: 9,
      viewports: ["desktop" as const],
      limits: { maxPages: 10, maxActions: 50, maxDepth: 3, timeoutMs: 60_000 },
      accessibilityChecked: false,
      counts: { critical: 0, high: 0, medium: 0, low: 0, informational: 0, confirmed: 0, suspected: 0, accessibility: 0 },
      score: { value: 100, pages: 3, interactions: 9 },
      timeToFirstFindingMs: null,
      notTested,
    };
    const file = { summary, findings: [], pages: [], accessibility: [] };
    const html = renderHtml(file, { footer: false });
    expect(html).toContain("Not tested: 2 actions or page loads sent a write that was blocked (/projects/:id). --allow-writes would test them.");
    expect(html).toContain("2 more actions or page loads were not tested, because a write they sent was blocked.");
    expect(commentBody(file, {})).toContain("Not tested: 2 actions or page loads sent a write that was blocked (/projects/:id). `allow-writes` would test them.");
    // A run with nothing confirmed but something untested is not a clean run on the badge either.
    expect(buildBadge(summary)).toMatchObject({ message: "0 bugs · 2 not tested · 3 pages", color: "yellowgreen" });
    expect(buildBadge({ ...summary, notTested: undefined })).toMatchObject({ message: "0 bugs · 3 pages", color: "brightgreen" });
    expect(commentBody({ ...file, summary: { ...summary, notTested: undefined } }, {})).not.toContain("Not tested");

    // With --allow-writes, the writes blocked were to an API origin writeOrigins does not list: the remedy is to list it.
    const unlisted = { ...summary, notTested: { ...notTested!, origins: ["https://api.example.com"] } };
    const listIt =
      "Not tested: 2 actions or page loads sent a write to https://api.example.com, which writeOrigins in breakmyapp.config.json does not list, so the run blocked it (/projects/:id). Listing that origin would test them.";
    expect(describeNotTested(unlisted.notTested)).toBe(listIt);
    expect(renderHtml({ ...file, summary: unlisted }, { footer: false })).toContain(listIt);
    expect(commentBody({ ...file, summary: unlisted }, {})).toContain(listIt);
  });

  it("names the successful POSTs whose new record the ledger could not tell", () => {
    const line = describeUnattributed(["POST api.example.com/graphql"]);
    expect(line).toBe(
      'Not attributed: successful POSTs to 1 address named no record the run could tell was new (POST api.example.com/graphql). Any record they created was left by --allow-deletes, and writes.json marks those writes "unattributed" instead of listing a created record.',
    );
  });

  it("reports HTTP 429 rate-limited endpoints in the report, Action comment, and badge", () => {
    const requests = ["GET /api/apps/:id/entities/Task/count", "GET /api/apps/:id/entities/Task/v2/list"];
    const line = describeRateLimited(requests);
    expect(line).toBe(
      "Rate limited: 2 endpoints answered HTTP 429 during the run, so responses there were not checked (GET /api/apps/:id/entities/Task/count, GET /api/apps/:id/entities/Task/v2/list).",
    );
    const summary = {
      schemaVersion: 1 as const,
      version: "0.6.4",
      runId: "r-429",
      target: "http://localhost:3000",
      startedAt: "2026-12-28T00:00:00.000Z",
      finishedAt: "2026-12-28T00:01:00.000Z",
      durationMs: 60_000,
      pages: 3,
      interactions: 9,
      viewports: ["desktop" as const],
      limits: { maxPages: 10, maxActions: 50, maxDepth: 3, timeoutMs: 60_000 },
      accessibilityChecked: false,
      counts: { critical: 0, high: 0, medium: 0, low: 0, informational: 0, confirmed: 0, suspected: 0, accessibility: 0 },
      score: { value: 100, pages: 3, interactions: 9 },
      timeToFirstFindingMs: null,
      rateLimitedRequests: requests,
    };
    const file = { summary, findings: [], pages: [], accessibility: [] };
    expect(renderHtml(file, { footer: false })).toContain(line);
    expect(commentBody(file, {})).toContain(line);
    expect(buildBadge(summary)).toMatchObject({ message: "0 bugs · 2 not tested · 3 pages", color: "yellowgreen" });
  });
});
