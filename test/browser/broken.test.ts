import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findingsFileSchema } from "../../src/findings/schema.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst, TEST_BROWSER } from "../helpers/run.js";
import type { RunResult } from "../../src/core/run.js";

// Every known defect in fixtures/broken, matched by the finding it must produce.
const EXPECTED: Array<{ name: string; severity: string; category: string; match: RegExp }> = [
  { name: "broken internal link", severity: "medium", category: "navigation", match: /Link "Docs" on \/ points to a missing page \(\/docs → 404\)/ },
  { name: "redirect loop", severity: "high", category: "navigation", match: /\/old-dashboard redirects in a loop/ },
  { name: "route that throws", severity: "high", category: "http-failure", match: /\/crash returns 500/ },
  { name: "apostrophe in signup password", severity: "high", category: "http-failure", match: /Submitting the "Sign up" form on \/signup with an apostrophe fails: POST \/api\/signup → 500/ },
  { name: "signup accepts invalid email", severity: "medium", category: "form", match: /"Sign up" form on \/signup accepts an invalid email address/ },
  { name: "filter throws on empty data", severity: "high", category: "javascript-error", match: /Selecting "Archived" for Show on \/dashboard throws TypeError/ },
  { name: "unhandled failed API request", severity: "high", category: "http-failure", match: /Loading \/reports fails: GET \/api\/reports → 500, then throws TypeError/ },
  { name: "site-wide failing script", severity: "low", category: "resource-failure", match: /^Loading \/ fails: GET \/vendor\/flags\.js → 500$/ },
  // Data loss by the severity rubric.
  { name: "settings that are not kept", severity: "critical", category: "form", match: /^The "Save" form does not save Display name and Timezone: the old value is back after a reload$/ },
  { name: "proxied third-party vendor", severity: "low", category: "resource-failure", match: /^Segment request fails: GET \/seg\/cdn\/v1\/projects\/abc123def456\/settings → 500$/ },
  // The application's own calls to other origins: its API (PORT + 1000) and a status service that is not running (PORT + 2000).
  { name: "API on another origin answers 500", severity: "high", category: "http-failure", match: /^Loading \/pricing fails: GET 127\.0\.0\.1:\d+\/prices → 500$/ },
  { name: "service on another origin refuses the connection", severity: "high", category: "resource-failure", match: /^Loading \/pricing fails: GET 127\.0\.0\.1:\d+\/status → net::ERR_CONNECTION_REFUSED$/ },
  // A no-cors request is never blocked, so its 500 is reported in every engine. The credentialed GET /badge,
  // which CORS blocks, is in no engine: "reports nothing beyond the known defects" checks that.
  // The application's own errors that name a CORS header are kept: only each engine's own CORS sentence is dropped.
  { name: "own error naming a CORS header", severity: "high", category: "javascript-error", match: /^Loading \/pricing throws Error: Access-Control-Allow-Origin is not set for the price feed$/ },
  { name: "no-cors ping to the API answers 500", severity: "high", category: "http-failure", match: /^Loading \/pricing fails: GET 127\.0\.0\.1:\d+\/ping → 500$/ },
];

describe("broken fixture", () => {
  let fixture: Fixture;
  let result: RunResult & { log: string };

  beforeAll(async () => {
    fixture = await startFixture("broken", 4410);
    result = await runAgainst(fixture.url);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("confirms every known defect with the right severity and category", () => {
    const confirmed = result.findings.filter((finding) => finding.status === "confirmed");
    for (const expected of EXPECTED) {
      const found = confirmed.find((finding) => expected.match.test(finding.title));
      expect(found, `${expected.name}: ${confirmed.map((f) => f.title).join(" | ")}`).toBeDefined();
      expect(found?.severity, expected.name).toBe(expected.severity);
      expect(found?.category, expected.name).toBe(expected.category);
    }
  });

  it("gives each defect the same signature in every engine", () => {
    // Chromium, Firefox, and WebKit word errors differently. The signatures must not differ.
    const signatures = result.findings.filter((finding) => finding.status === "confirmed").map((finding) => finding.signature).sort();
    const port = Number(new URL(fixture.url).port);
    expect(signatures).toEqual([
      "form:/signup:invalid-email:0",
      "http:/crash:500",
      "http:/docs:404",
      "js:/dashboard:select:typeerror: cannot access properties of undefined",
      "js:load:error: access-control-allow-origin is not set for the price feed",
      "nav:/old-dashboard:net::ERR_TOO_MANY_REDIRECTS",
      "net:GET:/api/reports:500",
      "net:GET:/vendor/flags.js:500",
      `net:GET:127.0.0.1:${port + 1000}/ping:500`,
      `net:GET:127.0.0.1:${port + 1000}/prices:500`,
      `net:GET:127.0.0.1:${port + 2000}/status:net::ERR_CONNECTION_REFUSED`,
      "net:POST:/api/signup:500",
      "net:thirdparty:Segment:500",
      "state:/settings:not-saved:0:display,tz",
    ]);
    expect(result.findings.every((finding) => finding.browser === TEST_BROWSER)).toBe(true);
  });

  it("reports nothing beyond the known defects", () => {
    const unexpected = result.findings.filter((finding) => !EXPECTED.some((expected) => expected.match.test(finding.title)));
    expect(unexpected.map((finding) => finding.title)).toEqual([]);
  });

  it("records a failure that repeats on every page once, with the other pages as occurrences", () => {
    const script = result.findings.find((finding) => /\/vendor\/flags\.js/.test(finding.title));
    const vendor = result.findings.find((finding) => /^Segment request fails/.test(finding.title));
    for (const finding of [script, vendor]) {
      expect(finding?.occurrences?.length ?? 0).toBeGreaterThanOrEqual(3);
      expect(finding?.occurrences).toContain("/signup");
    }
    expect(result.findings.filter((finding) => /flags\.js|Segment/.test(finding.title))).toHaveLength(2);
    // Printed once: its title, its summary, and what the replay saw.
    expect(result.log.match(/flags\.js/g)?.length).toBe(3);
  });

  it("saves the API's host in the check of a failure on another origin, and the exported test waits for that host", () => {
    const api = `127.0.0.1:${Number(new URL(fixture.url).port) + 1000}`;
    const finding = result.findings.find((item) => /\/prices → 500$/.test(item.title));
    expect(finding?.assertion).toEqual({ kind: "http_status", method: "GET", url: `http://${api}/prices`, value: "500" });
    expect(finding?.description).toBe(`A request the application made to ${api} failed.`);
    expect(result.log).toContain(`seen: GET ${api}/prices got 500`);
    const spec = readFileSync(path.join(result.dir, finding!.testFile!), "utf8");
    expect(spec).toContain(`new URL(request.url()).pathname === "/prices" && new URL(request.url()).host === "${api}"`);
  });

  it("prints the first confirmed finding within the time-to-first-finding target", () => {
    expect(result.summary.timeToFirstFindingMs).not.toBeNull();
    expect(result.summary.timeToFirstFindingMs!).toBeLessThan(60_000);
  });

  it("streams findings live between page lines", () => {
    const lines = result.log.split("\n");
    const firstFinding = lines.findIndex((line) => /HIGH|MED/.test(line));
    const lastPage = lines.map((line, index) => (/^\s+\d+:\d\d\s+\/\S*\s/.test(line) ? index : -1)).filter((index) => index >= 0).at(-1)!;
    expect(firstFinding).toBeGreaterThan(0);
    expect(firstFinding).toBeLessThan(lastPage);
  });

  it("writes a valid findings file, a report, screenshots, traces, and a test per confirmed finding", () => {
    const file = findingsFileSchema.parse(JSON.parse(readFileSync(path.join(result.dir, "findings.json"), "utf8")));
    expect(file.findings.length).toBe(result.findings.length);
    expect(existsSync(path.join(result.dir, "index.html"))).toBe(true);
    for (const finding of file.findings.filter((item) => item.status === "confirmed")) {
      if (!finding.evidence.summary.startsWith("net::")) {
        expect(finding.evidence.screenshot && existsSync(path.join(result.dir, finding.evidence.screenshot)), `${finding.id} screenshot`).toBe(true);
      }
      expect(finding.evidence.trace && existsSync(path.join(result.dir, finding.evidence.trace)), `${finding.id} trace`).toBe(true);
      expect(finding.testFile && existsSync(path.join(result.dir, finding.testFile)), `${finding.id} test`).toBe(true);
    }
    expect(existsSync(path.join(result.paths.report))).toBe(true);
  });

  it("shows the score with its coverage", () => {
    expect(result.summary.score.value).not.toBeNull();
    expect(result.summary.score.pages).toBe(result.summary.pages);
    expect(result.log).toMatch(/Score\s+\d+ \/ 100\s+\(coverage: \d+ pages, \d+ interactions\)/);
  });
});
