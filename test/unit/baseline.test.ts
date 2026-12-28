import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkKey, compareWithBaseline, countChanges, labelFindings, matchFindings, occurrenceSignatures, resolveBaseline, stableSignature } from "../../src/findings/baseline.js";
import { addIgnore, applyIgnores, IGNORE_FILE, loadIgnores, removeIgnore } from "../../src/findings/ignore.js";
import { computeScore, countFindings } from "../../src/findings/score.js";
import type { LoadedRun } from "../../src/core/runs.js";
import type { Finding, RunSummary } from "../../src/core/types.js";
import type { VerifyResult } from "../../src/findings/verify.js";
import { commentBody } from "../../action/body.mjs";
import { pickArtifact } from "../../action/baseline.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** A finding whose check is its own unless the test gives one, so only the signature pairs two of them. */
function finding(overrides: Partial<Finding> = {}, origin = "http://127.0.0.1:4100"): Finding {
  const signature = overrides.signature ?? "net:POST:/api/export:500";
  return {
    id: "BMA-0001",
    title: "Export CSV fails: POST /api/export → 500",
    category: "http-failure",
    severity: "high",
    confidence: "high",
    status: "confirmed",
    url: `${origin}/projects`,
    route: "/projects",
    browser: "chromium",
    viewport: "desktop",
    description: "",
    expected: "",
    actual: "",
    steps: [{ kind: "navigate", url: `${origin}/projects`, description: "/projects" }],
    evidence: { console: [], network: [], summary: "" },
    timestamp: "2026-11-11T00:00:00.000Z",
    reproduction: { attempted: true, succeeded: true, note: "ok" },
    assertion: { kind: "console_error", value: signature.split(origin).join("") },
    signature,
    ...overrides,
  };
}

function summary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    schemaVersion: 1,
    version: "0.3.0",
    runId: "2026-11-10_08-00-00",
    target: "http://127.0.0.1:4100/",
    startedAt: "2026-11-10T08:00:00.000Z",
    finishedAt: "2026-11-10T08:01:00.000Z",
    durationMs: 60_000,
    pages: 12,
    interactions: 60,
    viewports: ["desktop"],
    limits: { maxPages: 25, maxActions: 100, maxDepth: 4, timeoutMs: 300_000 },
    accessibilityChecked: false,
    counts: { critical: 0, high: 1, medium: 0, low: 0, informational: 0, confirmed: 1, suspected: 0, accessibility: 0 },
    score: { value: 88, pages: 12, interactions: 60 },
    timeToFirstFindingMs: 1000,
    ...overrides,
  };
}

function run(findings: Finding[], dir = "/tmp/baseline"): LoadedRun {
  return { dir, data: { schemaVersion: 1, summary: summary(), findings, pages: [], accessibility: [] } };
}

const verifyAs =
  (outcomes: Record<string, VerifyResult["status"]>) =>
  async (item: Finding): Promise<VerifyResult> => {
    const status = outcomes[item.id] ?? "fixed";
    return { status, exitCode: status === "fixed" ? 0 : status === "broken" ? 1 : 2, message: `${item.id} ${status}` };
  };

describe("matching findings between runs", () => {
  it("matches a signature across preview addresses and run tags", () => {
    const before = finding({ signature: "js:click:Cannot read bma-1a2b3c at http://127.0.0.1:4100/app.js" });
    const after = finding({ signature: "js:click:Cannot read bma-9f8e7d.2 at https://pr-12.example.com/app.js" }, "https://pr-12.example.com");
    const withNonce = finding({ signature: "js:click:Cannot read bma-9f8e7d.2-k3x9aa at https://pr-12.example.com/app.js" }, "https://pr-12.example.com");
    expect(stableSignature(before)).toBe(stableSignature(after));
    expect(stableSignature(before)).toBe(stableSignature(withNonce));
    expect(matchFindings([after], [before]).get(after)).toBe(before);
  });

  it("matches a failed call to the API on another origin when a preview moves that API too", () => {
    const api = (origin: string, apiOrigin: string) =>
      finding({ signature: `net:GET:${new URL(apiOrigin).host}/stats:500`, assertion: { kind: "http_status", method: "GET", url: `${apiOrigin}/stats`, value: "500" } }, origin);
    const before = api("http://127.0.0.1:4100", "http://127.0.0.1:5100");
    const after = api("https://pr-12.example.com", "https://api-pr-12.example.com");
    expect(stableSignature(before)).toBe(stableSignature(after));
    expect(checkKey(before)).toBe(checkKey(after));
    expect(matchFindings([after], [before]).get(after)).toBe(before);
    // The same path on the application's own origin is another request.
    const own = finding({ signature: "net:GET:/stats:500", assertion: { kind: "http_status", method: "GET", url: "https://pr-12.example.com/stats", value: "500" } }, "https://pr-12.example.com");
    expect(matchFindings([own], [before]).size).toBe(0);
  });

  it("matches an agent's finding by page and check when its title changed", () => {
    const before = finding({ id: "BMA-0007", signature: "agent:/projects/3:filter shows active", url: "http://127.0.0.1:4100/projects/3", assertion: { kind: "visible_text", value: "Website redesign" } });
    const after = finding(
      { id: "BMA-0002", signature: "agent:/projects/9:archived filter lists active projects", url: "https://pr.example.com/projects/9", assertion: { kind: "visible_text", value: "Website redesign" } },
      "https://pr.example.com",
    );
    expect(checkKey(before)).toBe(checkKey(after));
    expect(matchFindings([after], [before]).get(after)).toBe(before);
  });

  it("does not match the same check on another viewport or page", () => {
    const check = { kind: "visible_text" as const, value: "NaN tasks" };
    const before = finding({ viewport: "mobile", signature: "a", assertion: check });
    const after = finding({ signature: "b", assertion: check });
    const elsewhere = finding({ signature: "c", assertion: check, url: "http://127.0.0.1:4100/settings" });
    expect(matchFindings([after, elsewhere], [before]).size).toBe(0);
    expect(matchFindings([finding({ signature: "d", viewport: "mobile", assertion: check })], [before]).size).toBe(1);
  });

  it("pairs one to one, preferring the same viewport", () => {
    const desktop = finding({ id: "BMA-0001" });
    const mobile = finding({ id: "BMA-0002", viewport: "mobile" });
    const now = finding({ id: "BMA-0005", viewport: "mobile" });
    const other = finding({ id: "BMA-0006" });
    const pairs = matchFindings([now, other], [desktop, mobile]);
    expect(pairs.get(now)).toBe(mobile);
    expect(pairs.get(other)).toBe(desktop);
  });

  it("matches a folded shared-handler finding when crawl order visits another route first, without rewriting route-less net signatures", () => {
    const before = finding({
      id: "BMA-0001",
      url: "http://127.0.0.1:4100/",
      route: "/",
      signature: "js:/:click:typeerror: cannot access properties of undefined",
      occurrences: ["/projects/12?tab=open"],
      assertion: { kind: "no_page_error", value: "TypeError: x is undefined" },
    });
    const swapped = finding(
      {
        id: "BMA-0004",
        url: "https://pr.example.com/projects/99",
        route: "/projects/99",
        signature: "js:/projects/:id:click:typeerror: cannot access properties of undefined",
        occurrences: ["/"],
        assertion: { kind: "no_page_error", value: "TypeError: x is undefined" },
      },
      "https://pr.example.com",
    );
    const singleRoute = finding(
      {
        id: "BMA-0005",
        url: "https://pr.example.com/projects/99",
        route: "/projects/99",
        signature: "js:/projects/:id:click:typeerror: cannot access properties of undefined",
        assertion: { kind: "no_page_error", value: "TypeError: x is undefined" },
      },
      "https://pr.example.com",
    );
    expect(occurrenceSignatures(before)).toEqual(["js:/projects/:id:click:typeerror: cannot access properties of undefined"]);
    expect(matchFindings([swapped], [before]).get(swapped)).toBe(before);
    expect(matchFindings([singleRoute], [before]).get(singleRoute)).toBe(before);

    const rootNet = finding({ url: "http://127.0.0.1:4100/", route: "/", signature: "net:GET:/:500", occurrences: ["/about"] });
    expect(occurrenceSignatures(rootNet)).toEqual([]);
  });
});

describe("labels", () => {
  it("treats pre-0.6.3 duplicate per-route baseline findings as seen when folded into occurrences, but replays them if absent from occurrences", async () => {
    const baseRoot = finding({
      id: "BMA-0001",
      url: "http://127.0.0.1:4100/",
      route: "/",
      signature: "js:/:click:typeerror: boom",
      assertion: { kind: "no_page_error", value: "TypeError: boom" },
    });
    const baseDash = finding({
      id: "BMA-0002",
      url: "http://127.0.0.1:4100/dashboard",
      route: "/dashboard",
      signature: "js:/dashboard:click:typeerror: boom",
      assertion: { kind: "no_page_error", value: "TypeError: boom" },
    });

    const folded = [
      finding({
        id: "BMA-0001",
        url: "http://127.0.0.1:4100/",
        route: "/",
        signature: "js:/:click:typeerror: boom",
        occurrences: ["/dashboard"],
        assertion: { kind: "no_page_error", value: "TypeError: boom" },
      }),
    ];
    expect(labelFindings(folded, [baseRoot, baseDash])).toEqual([]);
    expect(folded[0]?.change).toBe("open");

    const fixedOnDash = [
      finding({
        id: "BMA-0001",
        url: "http://127.0.0.1:4100/",
        route: "/",
        signature: "js:/:click:typeerror: boom",
        assertion: { kind: "no_page_error", value: "TypeError: boom" },
      }),
    ];
    const comparison = await compareWithBaseline(fixedOnDash, run([baseRoot, baseDash]), {
      target: "http://127.0.0.1:4100/",
      writes: { allowWrites: false, writeOrigins: [] },
      verify: verifyAs({ "BMA-0002": "fixed" }),
    });
    expect(comparison.fixed.map((entry) => entry.id)).toEqual(["BMA-0002"]);

    // A suspected folded finding paired with a suspected baseline entry must not suppress a confirmed occurrence route from replay.
    const suspectedBaseRoot = finding({ ...baseRoot, status: "suspected" });
    const suspectedFolded = [finding({ ...folded[0]!, status: "suspected" })];
    expect(labelFindings(suspectedFolded, [suspectedBaseRoot, baseDash])).toEqual([baseDash]);

    // A confirmed ignored folded finding covers its folded occurrence routes consistently with its primary paired baseline entry.
    const ignoredFolded = [finding({ ...folded[0]!, ignored: "known" })];
    expect(labelFindings(ignoredFolded, [baseRoot, baseDash])).toEqual([]);
  });
  it("labels new, still open, and flaky, and returns the baseline's confirmed findings this run did not see", () => {
    const kept = finding({ id: "BMA-0001", signature: "kept" });
    const shaky = finding({ id: "BMA-0002", signature: "shaky" });
    const gone = finding({ id: "BMA-0003", signature: "gone" });
    const unsure = finding({ id: "BMA-0004", signature: "unsure", status: "suspected" });
    const accepted = finding({ id: "BMA-0005", signature: "accepted", ignored: "known" });
    const current = [
      finding({ id: "BMA-0001", signature: "kept" }),
      finding({ id: "BMA-0002", signature: "shaky", status: "suspected" }),
      finding({ id: "BMA-0003", signature: "brand-new", assertion: undefined }),
    ];
    const missing = labelFindings(current, [kept, shaky, gone, unsure, accepted]);
    expect(current.map((item) => [item.change, item.baselineId])).toEqual([
      ["open", "BMA-0001"],
      ["flaky", "BMA-0002"],
      ["new", undefined],
    ]);
    expect(missing).toEqual([gone]);
  });
});

describe("comparing with a baseline", () => {
  it("replays what this run did not see, blocking writes without --allow-writes: fixed, still open, or not checked", async () => {
    const baseline = run([
      finding({ id: "BMA-0001", signature: "fixed-one" }),
      finding({ id: "BMA-0002", signature: "still-there" }),
      finding({ id: "BMA-0003", signature: "steps-broke" }),
      finding({ id: "BMA-0004", signature: "no-check", assertion: undefined }),
      finding({ id: "BMA-0005", signature: "submits", steps: [{ kind: "submit", description: "submit" }] }),
    ]);
    const seen: string[] = [];
    const comparison = await compareWithBaseline([], baseline, {
      target: "https://pr.example.com/",
      writes: { allowWrites: false, writeOrigins: [] },
      storageStatePath: "auth.json",
      verify: async (item, dir, options) => {
        seen.push(`${item.id} ${dir} ${options.url} ${options.storageStatePath} block=${options.writes?.allowWrites === false}`);
        // The submit's write is blocked, so verify says the steps checked nothing.
        return verifyAs({ "BMA-0002": "broken", "BMA-0003": "steps_failed", "BMA-0005": "steps_failed" })(item);
      },
    });
    expect(seen).toEqual([
      "BMA-0001 /tmp/baseline https://pr.example.com/ auth.json block=true",
      "BMA-0002 /tmp/baseline https://pr.example.com/ auth.json block=true",
      "BMA-0003 /tmp/baseline https://pr.example.com/ auth.json block=true",
      "BMA-0005 /tmp/baseline https://pr.example.com/ auth.json block=true",
    ]);
    expect(comparison.fixed.map((entry) => entry.id)).toEqual(["BMA-0001"]);
    expect(comparison.open.map((entry) => entry.id)).toEqual(["BMA-0002"]);
    expect(comparison.unchecked.map((entry) => [entry.id, entry.note])).toEqual([
      ["BMA-0003", "BMA-0003 steps_failed"],
      ["BMA-0004", "Not replayed: it has no saved check."],
      ["BMA-0005", "BMA-0005 steps_failed"],
    ]);
  });

  it("stops replaying at the cap", async () => {
    const baseline = run([finding({ id: "BMA-0001", signature: "a" }), finding({ id: "BMA-0002", signature: "b" })]);
    const comparison = await compareWithBaseline([], baseline, { target: "http://x.test/", writes: { allowWrites: true, writeOrigins: [] }, maxReplays: 1, verify: verifyAs({}) });
    expect(comparison.fixed.map((entry) => entry.id)).toEqual(["BMA-0001"]);
    expect(comparison.unchecked[0]?.note).toContain("cap of 1");
  });

  it("counts confirmed new and open findings, leaving out ignored ones", async () => {
    const baseline = run([finding({ id: "BMA-0001", signature: "a" }), finding({ id: "BMA-0002", signature: "b" })]);
    const current = [
      finding({ id: "BMA-0001", signature: "a" }),
      finding({ id: "BMA-0002", signature: "new-confirmed" }),
      finding({ id: "BMA-0003", signature: "new-suspected", status: "suspected" }),
      finding({ id: "BMA-0004", signature: "new-ignored", ignored: "accepted" }),
    ];
    const comparison = await compareWithBaseline(current, baseline, { target: "http://x.test/", writes: { allowWrites: true, writeOrigins: [] }, verify: verifyAs({}) });
    expect(countChanges(current, comparison)).toEqual({ baseline: "2026-11-10_08-00-00", new: 1, open: 1, fixed: 1, flaky: 0, unchecked: 0 });
  });
});

describe("resolving --baseline", () => {
  const out = mkdtempSync(path.join(os.tmpdir(), "bma-baseline-"));
  const write = (dir: string, runId: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "findings.json"), JSON.stringify({ schemaVersion: 1, summary: summary({ runId }), findings: [], pages: [], accessibility: [] }));
  };
  write(path.join(out, "run-a"), "run-a");
  write(path.join(out, "latest"), "run-a");
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), "bma-download-"));
  write(elsewhere, "run-ci");

  it("takes latest, a run ID, a run folder, an output folder, or a findings.json", () => {
    expect(resolveBaseline("latest", out).data.summary.runId).toBe("run-a");
    expect(resolveBaseline("run-a", out).data.summary.runId).toBe("run-a");
    expect(resolveBaseline(elsewhere, out).data.summary.runId).toBe("run-ci");
    expect(resolveBaseline(path.join(elsewhere, "findings.json"), out).data.summary.runId).toBe("run-ci");
    expect(resolveBaseline(out, "/nowhere").data.summary.runId).toBe("run-a");
  });

  it("says what it takes when nothing is there", () => {
    expect(() => resolveBaseline("run-z", out)).toThrow(/No baseline run at run-z/);
  });
});

describe("the ignore file", () => {
  it("ignores a finding by signature in a later run on another address, and stops on --remove", () => {
    const project = mkdtempSync(path.join(os.tmpdir(), "bma-ignore-"));
    const before = finding({ signature: "js:load:Hydration failed at http://127.0.0.1:4100/" });
    addIgnore(project, before, "Known hydration warning from the CMS embed", new Date("2026-11-11T10:00:00Z"));
    const saved = JSON.parse(readFileSync(path.join(project, IGNORE_FILE), "utf8"));
    expect(saved.ignored[0]).toMatchObject({ signature: "js:load:Hydration failed at /", reason: "Known hydration warning from the CMS embed", added: "2026-11-11" });

    const later = [finding({ signature: "js:load:Hydration failed at https://pr.example.com/" }, "https://pr.example.com"), finding({ id: "BMA-0002", signature: "other" })];
    expect(applyIgnores(later, loadIgnores(project))).toBe(1);
    expect(later[0]!.ignored).toBe("Known hydration warning from the CMS embed");
    expect(later[1]!.ignored).toBeUndefined();

    expect(removeIgnore(project, later[0]!)).toBeDefined();
    expect(applyIgnores(later, loadIgnores(project))).toBe(0);
    expect(later[0]!.ignored).toBeUndefined();
  });

  it("ignores a folded finding when any occurrence route matches pre-0.6.3 per-route entries, collapses them on update, and removes all of them on --remove", () => {
    const project = mkdtempSync(path.join(os.tmpdir(), "bma-ignore-folded-"));
    const atRoot = finding({
      url: "http://127.0.0.1:4100/",
      route: "/",
      signature: "js:/:click:typeerror: boom",
      assertion: { kind: "no_page_error", value: "TypeError: boom" },
    });
    const onProject = finding({
      url: "http://127.0.0.1:4100/projects/12",
      route: "/projects/12",
      signature: "js:/projects/:id:click:typeerror: boom",
      assertion: { kind: "no_page_error", value: "TypeError: boom" },
    });
    addIgnore(project, atRoot, "Old root ignore", new Date("2026-12-26T10:00:00Z"));
    addIgnore(project, onProject, "Old project ignore", new Date("2026-12-26T10:00:00Z"));
    expect(loadIgnores(project)).toHaveLength(2);

    const foldedAtRoot = finding(
      {
        url: "https://pr.example.com/",
        route: "/",
        signature: "js:/:click:typeerror: boom",
        occurrences: ["/projects/99?sort=name"],
        assertion: { kind: "no_page_error", value: "TypeError: boom" },
      },
      "https://pr.example.com",
    );
    expect(applyIgnores([foldedAtRoot], loadIgnores(project))).toBe(1);
    expect(foldedAtRoot.ignored).toBe("Old root ignore");

    // Removing the folded finding must drop both pre-0.6.3 entries so re-applying leaves it unignored.
    expect(removeIgnore(project, foldedAtRoot)).toBeDefined();
    expect(loadIgnores(project)).toEqual([]);
    expect(applyIgnores([foldedAtRoot], loadIgnores(project))).toBe(0);
    expect(foldedAtRoot.ignored).toBeUndefined();

    // Updating the reason collapses both pre-0.6.3 duplicate entries into one.
    addIgnore(project, atRoot, "Old root ignore", new Date("2026-12-26T10:00:00Z"));
    addIgnore(project, onProject, "Old project ignore", new Date("2026-12-26T10:00:00Z"));
    addIgnore(project, foldedAtRoot, "Known shared header crash", new Date("2026-12-27T10:00:00Z"));
    expect(loadIgnores(project)).toHaveLength(1);
    expect(loadIgnores(project)[0]?.reason).toBe("Known shared header crash");
  });

  it("leaves ignored findings out of the counts and the score", () => {
    const findings = [finding(), finding({ id: "BMA-0002", ignored: "accepted" })];
    expect(countFindings(findings)).toMatchObject({ high: 1, confirmed: 1, ignored: 1 });
    expect(computeScore(findings, 12, 60).value).toBe(88);
  });

  it("refuses a file it cannot read", () => {
    const project = mkdtempSync(path.join(os.tmpdir(), "bma-ignore-"));
    mkdirSync(path.join(project, ".breakmyapp"));
    writeFileSync(path.join(project, IGNORE_FILE), JSON.stringify({ version: 1, ignored: [{ signature: "x" }] }));
    expect(() => loadIgnores(project)).toThrow(/is not valid/);
  });
});

describe("the Action with a baseline", () => {
  const changed = {
    summary: summary({ changes: { baseline: "2026-11-10_08-00-00", new: 1, open: 1, fixed: 1, flaky: 0, unchecked: 0 } }),
    findings: [
      finding({ id: "BMA-0001", change: "open", baselineId: "BMA-0001", title: "Old bug" }),
      finding({ id: "BMA-0002", change: "new", title: "Fresh bug" }),
      finding({ id: "BMA-0003", change: "new", title: "Accepted bug", ignored: "accepted" }),
    ],
    baseline: { runId: "2026-11-10_08-00-00", target: "x", startedAt: "y", fixed: [{ id: "BMA-0009", title: "Gone bug", severity: "medium", route: "/", viewport: "desktop", signature: "s", note: "n" }], open: [], unchecked: [] },
  };

  it("fails new-high only on new findings, and on every finding without a baseline", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bma-action-"));
    const failOn = (file: object, threshold: string) => {
      const target = path.join(dir, `${threshold}.json`);
      writeFileSync(target, JSON.stringify(file));
      try {
        execFileSync(process.execPath, [path.join(root, "action", "failon.mjs"), target, threshold], { encoding: "utf8", stdio: "pipe" });
        return 0;
      } catch (error) {
        return (error as { status: number }).status;
      }
    };
    expect(failOn(changed, "new-high")).toBe(1);
    expect(failOn({ ...changed, findings: changed.findings.filter((item) => item.change !== "new" || item.ignored) }, "new-high")).toBe(0);
    expect(failOn({ ...changed, findings: changed.findings.filter((item) => item.change !== "new" || item.ignored) }, "high")).toBe(1);
    expect(failOn({ summary: summary(), findings: [finding()] }, "new-high")).toBe(1);
    expect(failOn({ summary: summary(), findings: [finding({ ignored: "ok" })] }, "high")).toBe(0);
    expect(failOn(changed, "new-bogus")).toBe(2);
  });

  it("puts new and fixed findings first in the comment and leaves out ignored ones", () => {
    const body = commentBody(changed, {});
    expect(body).toContain("### BreakMyApp · 1 new bug, 1 fixed");
    expect(body).toContain("1 new · 1 fixed · 1 still open · 0 flaky");
    expect(body.indexOf("Fresh bug")).toBeLessThan(body.indexOf("Gone bug"));
    expect(body.indexOf("Gone bug")).toBeLessThan(body.indexOf("Old bug"));
    expect(body).toContain("- medium · Gone bug (BMA-0009 in the baseline)");
    expect(body).toContain("Fix BreakMyApp finding BMA-0002");
    expect(body).not.toContain("Fix BreakMyApp finding BMA-0001");
    expect(body).not.toContain("Accepted bug");
  });

  it("names a baseline finding this run did not reach by its baseline ID, apart from this run's IDs", () => {
    // Each run numbers its own findings, so the baseline's BMA-0002 is not this run's BMA-0002.
    const carried = { id: "BMA-0002", title: "Search throws", severity: "high", route: "/", viewport: "mobile", signature: "t", note: "n" };
    const body = commentBody({ ...changed, baseline: { ...changed.baseline, open: [carried] } }, {});
    expect(body).toContain("| high | BMA-0002 in the baseline | Search throws (not reached in this run) | |");
    expect(body).toContain("| high | BMA-0002 | Fresh bug |");
  });

  it("downloads the newest unexpired report of the base branch", () => {
    const artifact = (id: number, branch: string, created: string, expired = false) => ({ id, name: "breakmyapp-report", expired, created_at: created, workflow_run: { id: id * 10, head_branch: branch } });
    const picked = pickArtifact(
      [artifact(1, "main", "2026-11-09T00:00:00Z"), artifact(2, "main", "2026-11-10T00:00:00Z"), artifact(3, "feature", "2026-11-11T00:00:00Z"), artifact(4, "main", "2026-11-11T00:00:00Z", true)],
      "main",
    );
    expect(picked?.id).toBe(2);
    expect(pickArtifact([artifact(3, "feature", "2026-11-11T00:00:00Z")], "main")).toBeUndefined();
  });
});
