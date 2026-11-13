import { describe, expect, it } from "vitest";
// @ts-expect-error The benchmark is plain JavaScript without type declarations.
import { manifest } from "../../benchmark/bugbench/flags.mjs";
// @ts-expect-error The benchmark is plain JavaScript without type declarations.
import { agentFailures, gate, matchFinding, passMetrics, updateReview } from "../../benchmark/bugbench/score.mjs";
// @ts-expect-error The benchmark is plain JavaScript without type declarations.
import { renderHistorySvg } from "../../benchmark/bugbench/chart.mjs";

const startedAt = "2026-11-07T10:00:00.000Z";

function finding(overrides: Record<string, unknown>) {
  return {
    id: "BMA-0001",
    title: "",
    status: "confirmed",
    route: "/",
    actual: "",
    signature: "sig",
    timestamp: "2026-11-07T10:01:00.000Z",
    steps: [{ kind: "navigate", url: "http://127.0.0.1:4600/", description: "/" }],
    evidence: { console: [], network: [], summary: "" },
    ...overrides,
  };
}

function run(findings: unknown[], agentCostUsd?: number) {
  return { summary: { startedAt, durationMs: 120_000, agentCostUsd }, findings };
}

describe("bugbench scoring", () => {
  it("matches a crawler finding by route and evidence", () => {
    const missingPage = finding({
      title: 'Link "Terms" on / points to a missing page (/terms-of-service → 404)',
      route: "/terms-of-service",
      signature: "http:/terms-of-service:404",
    });
    expect(matchFinding(manifest, missingPage)).toEqual(["terms-link-404"]);
  });

  it("matches an agent finding only when every evidence pattern matches", () => {
    const wrongPage = finding({
      title: 'Clicking "Start Team trial" on /pricing opens the login page',
      route: "/login",
      evidence: { console: [], network: [], summary: "The steps end on /login" },
    });
    expect(matchFinding(manifest, wrongPage)).toEqual(["pricing-cta-wrong-page"]);
    const vague = finding({ title: "The login page loads", route: "/login" });
    expect(matchFinding(manifest, vague)).toEqual([]);
  });

  it("does not match a finding on another route", () => {
    const elsewhere = finding({ title: "Clicking \"Sort by due date\" throws TypeError: Cannot read properties of null (reading 'localeCompare')", route: "/settings" });
    expect(matchFinding(manifest, elsewhere)).toEqual([]);
    expect(matchFinding(manifest, { ...elsewhere, route: "/projects/:id" })).toEqual(["sort-by-due-crash"]);
  });

  it("uses the saved assertion of a finding as evidence", () => {
    const withAssertion = finding({ title: "Adding a task saves a different due date", route: "/projects/:id", assertion: { kind: "visible_text", value: "Due 2026-03-02" } });
    expect(matchFinding(manifest, withAssertion)).toEqual(["task-date-rollover"]);
  });

  it("computes recall, false positives, dollars per confirmed finding, and time to the first one", () => {
    const allRun = run(
      [
        finding({ id: "BMA-0001", title: "Loading /dashboard fails: GET /api/stats → 500", route: "/dashboard", timestamp: "2026-11-07T10:03:00.000Z" }),
        finding({ id: "BMA-0002", title: "Clicking \"Export CSV\" on /dashboard fails: GET /api/export.csv → 500", route: "/dashboard", timestamp: "2026-11-07T10:01:30.000Z" }),
        finding({ id: "BMA-0003", title: "Clicking \"Sort by due date\" on /projects/1 throws TypeError: reading 'localeCompare'", route: "/projects/:id", status: "suspected" }),
        finding({ id: "BMA-0004", title: "Something unrelated", route: "/pricing", signature: "agent:/pricing:unrelated" }),
      ],
      3,
    );
    const cleanRun = run([
      finding({ id: "BMA-0001", title: "A false alarm", route: "/settings", signature: "agent:/settings:false alarm" }),
      finding({ id: "BMA-0002", title: "A real bug nobody planted", route: "/settings", signature: "agent:/settings:real" }),
    ]);
    const review = { "agent:/settings:real": { label: "real" } };
    const metrics = passMetrics(manifest, allRun, cleanRun, review);
    expect(metrics.recall.found).toBe(2);
    expect(metrics.recall.total).toBe(manifest.bugs.length);
    expect(metrics.recall.byCategory.server).toEqual({ found: 2, total: 4 });
    expect(metrics.found).toEqual(["export-csv-500", "stats-api-500"]);
    expect(metrics.suspectedOnly).toEqual(["sort-by-due-crash"]);
    expect(metrics.falsePositivesClean).toBe(1);
    expect(metrics.dollarsPerConfirmed).toBe(1.5);
    expect(metrics.minutesToFirstConfirmed).toBe(1.5);
    expect(metrics.unmatchedAll).toBe(1);
    // Every clean finding goes to review; the one labeled real is not pending.
    expect(metrics.pendingReview).toBe(2);
    // 5 confirmed findings: 2 planted matches and 1 labeled real are true positives.
    expect(metrics.confirmedFindings).toBe(5);
    expect(metrics.falsePositives).toBe(2);
    expect(metrics.precision).toBe(0.6);
  });

  it("does not take typed values in the steps as evidence", () => {
    const typed = finding({
      title: "Saving settings shows Saved",
      route: "/dashboard",
      steps: [{ kind: "fill", value: "O'Brien launch", description: 'fill Project name "O\'Brien launch"' }],
    });
    expect(matchFinding(manifest, typed)).toEqual([]);
  });

  it("does not credit an agent finding whose proof is about something else", () => {
    const agent = (summary: string) =>
      finding({
        id: "BMA-0001",
        title: "Renaming a project shows Saved, but the new name is lost after reload",
        route: "/projects/:id",
        signature: "agent:/projects/:id:renaming",
        evidence: { console: [], network: [], summary },
      });
    const proved = passMetrics(manifest, run([agent('The page shows "Website redesign"')]), run([]), {});
    expect(proved.found).toEqual(["rename-not-persisted"]);
    expect(proved.precision).toBe(1);
    // An unrelated failure seen during the replay proves nothing about the rename.
    const unproven = passMetrics(manifest, run([agent("POST /api/settings → 400")]), run([]), {});
    expect(unproven.found).toEqual([]);
    expect(unproven.unprovenAll).toBe(1);
    expect(unproven.precision).toBe(0);
    expect(unproven.detail.unproven[0].claimed).toEqual(["rename-not-persisted"]);
  });

  it("credits an agent finding proved by a stated check about the page, alone or combined", () => {
    const duplicate = (assertion: unknown) =>
      finding({
        title: "Pressing Enter in the task title field adds the task twice",
        route: "/projects/:id",
        signature: "agent:/projects/:id:enter",
        evidence: { console: [], network: [], summary: 'The last step adds 2 visible elements that match "Buy milk"' },
        assertion,
      });
    const count = { kind: "element_count", value: "2", element: { text: "Buy milk" } };
    expect(passMetrics(manifest, run([duplicate(count)]), run([]), {}).found).toEqual(["task-enter-duplicates"]);
    const combined = { kind: "all", value: "", all: [{ kind: "console_error", value: "boom" }, count] };
    expect(passMetrics(manifest, run([duplicate(combined)]), run([]), {}).found).toEqual(["task-enter-duplicates"]);
    // A stated console error alone is a failure, so it must name the bug in the bug's own terms.
    const unrelated = passMetrics(manifest, run([duplicate({ kind: "console_error", value: "boom" })]), run([]), {});
    expect(unrelated.found).toEqual([]);
    expect(unrelated.unprovenAll).toBe(1);
  });

  it("gates a new entry against every run of the same pass at the previous clean commit", () => {
    const entry = (commit: string, found: number, cost: number | null, extra: Record<string, unknown> = {}) => ({
      pass: "openai",
      manifest: "m1",
      commit,
      dirty: false,
      recall: { found, total: 30 },
      falsePositivesClean: 0,
      dollarsPerConfirmed: cost,
      ...extra,
    });
    const history = [
      entry("aaa", 9, 0.02),
      entry("bbb", 12, 0.01),
      entry("bbb", 14, 0.012),
      entry("ccc", 2, 0.5, { dirty: true }),
      entry("ddd", 1, 0.9, { manifest: "m0" }),
      entry("eee", 1, 0.9, { pass: "crawler" }),
    ];
    expect(gate([], entry("ccc", 10, 0.01))).toEqual({ baseline: null, problems: [] });
    const within = gate(history, entry("ccc", 12, 0.0144));
    expect(within).toEqual({ baseline: { commit: "bbb", runs: 2 }, current: 1, problems: [] });
    const worse = gate(history, entry("ccc", 11, 0.0145, { falsePositivesClean: 1 }));
    expect(worse.problems).toHaveLength(3);
    expect(worse.problems.join(" ")).toMatch(/recall fell to 11\/30; the lowest at bbb was 12/);
    // Runs at the same commit are not their own baseline.
    expect(gate(history, entry("bbb", 1, 0.5)).baseline?.commit).toBe("aaa");
    // The runs at the new commit are judged by their median: one unlucky run does not fail the gate.
    const repeated = [...history, entry("fff", 13, 0.011), entry("fff", 12, 0.012)];
    const unlucky = entry("fff", 9, 0.03);
    expect(gate(repeated, unlucky)).toEqual({ baseline: { commit: "bbb", runs: 2 }, current: 3, problems: [] });
    const twoBad = [...history, entry("fff", 10, 0.011), entry("fff", 11, 0.012)];
    expect(gate(twoBad, unlucky).problems[0]).toMatch(/recall fell to 10\/30 \(median of 3 runs\)/);
    // Precision is gated like recall: the median must not fall below the lowest baseline run.
    const precise = (commit: string, precision: number) => entry(commit, 12, 0.01, { precision });
    const precisionHistory = [precise("bbb", 0.9), precise("bbb", 1)];
    expect(gate(precisionHistory, precise("ccc", 0.9)).problems).toEqual([]);
    expect(gate(precisionHistory, precise("ccc", 0.8)).problems[0]).toMatch(/precision fell to 0.8; the lowest at bbb was 0.9/);
  });

  describe("baseline by git ancestry", () => {
    const entry = (commit: string, found: number) => ({
      pass: "openai",
      manifest: "m1",
      commit,
      dirty: false,
      recall: { found, total: 30 },
      falsePositivesClean: 0,
      dollarsPerConfirmed: 0.01,
    });
    // main: base -> merged-a -> merged-b; feature branches off base; "side" is an unmerged branch.
    const parents: Record<string, string[]> = { base: [], branch: ["base"], "merged-a": ["base"], "merged-b": ["merged-a", "branch"], side: ["base"], tip: ["merged-b"] };
    const isAncestor = (ancestor: string, descendant: string): boolean | null => {
      if (!(ancestor in parents) || !(descendant in parents)) return null;
      const seen = new Set<string>();
      const walk = (commit: string): boolean => parents[commit].some((parent) => parent === ancestor || (!seen.has(parent) && (seen.add(parent), walk(parent))));
      return walk(descendant);
    };

    it("compares with the nearest ancestor, not the last other commit in the file", () => {
      // The branch's runs were recorded after the side branch's, which merged later and has better numbers.
      const history = [entry("base", 12), entry("branch", 13), entry("side", 16), entry("side", 16)];
      expect(gate(history, entry("branch", 13)).baseline?.commit).toBe("side");
      expect(gate(history, entry("branch", 13)).problems[0]).toMatch(/recall fell to 13\/30 \(median of 2 runs\); the lowest at side was 16/);
      expect(gate(history, entry("branch", 13), { isAncestor })).toEqual({ baseline: { commit: "base", runs: 1 }, current: 2, problems: [] });
    });

    it("picks the latest ancestor when a later line is an older commit", () => {
      const history = [entry("merged-b", 14), entry("base", 9), entry("merged-a", 11)];
      expect(gate(history, entry("tip", 14), { isAncestor }).baseline?.commit).toBe("merged-b");
      // Two nearest ancestors after a merge: the later one in the file wins.
      expect(gate([entry("branch", 12), entry("merged-a", 10)], entry("merged-b", 12), { isAncestor }).baseline?.commit).toBe("merged-a");
    });

    it("has no baseline when no earlier commit is an ancestor", () => {
      expect(gate([entry("side", 20), entry("branch", 20)], entry("merged-a", 1), { isAncestor })).toEqual({ baseline: null, problems: [] });
    });

    describe("squash merges", () => {
      // main: base -> squash-1 -> squash-2 -> tip. The pull request branches pr-1a -> pr-1b and pr-2
      // were squash-merged, so none of their commits is an ancestor of anything on main.
      const squashParents: Record<string, string[]> = { base: [], "pr-1a": ["base"], "pr-1b": ["pr-1a"], "squash-1": ["base"], "pr-2": ["squash-1"], "squash-2": ["squash-1"], tip: ["squash-2"], open: ["squash-2"] };
      const ancestry = (ancestor: string, descendant: string): boolean | null => {
        if (!(ancestor in squashParents) || !(descendant in squashParents)) return null;
        const walk = (commit: string): boolean => squashParents[commit].some((parent) => parent === ancestor || walk(parent));
        return walk(descendant);
      };
      const landings: Record<string, { commit: string; pr: number }> = {
        "pr-1a": { commit: "squash-1", pr: 1 },
        "pr-1b": { commit: "squash-1", pr: 1 },
        "pr-2": { commit: "squash-2", pr: 2 },
      };
      const landedAs = (run: { commit: string }) => landings[run.commit] ?? null;

      it("finds a run on a squashed branch commit as the baseline for work built on the squash commit", () => {
        const history = [entry("base", 10), entry("pr-2", 15), entry("pr-2", 14)];
        // By ancestry alone, the branch's runs are invisible and the gate falls back to an older commit.
        expect(gate(history, entry("tip", 13), { isAncestor: ancestry }).baseline?.commit).toBe("base");
        const result = gate(history, entry("tip", 13), { isAncestor: ancestry, landedAs });
        expect(result.baseline).toEqual({ commit: "pr-2", landed: "squash-2", pr: 2, runs: 2 });
        expect(result.problems[0]).toMatch(/recall fell to 13\/30; the lowest at pr-2 was 14/);
        // A branch built on the squash commit, not yet merged itself, finds it too.
        expect(gate(history, entry("open", 14), { isAncestor: ancestry, landedAs }).baseline?.commit).toBe("pr-2");
      });

      it("prefers the squash commit's own runs, then the later branch commit, and the nearest squash", () => {
        expect(gate([entry("pr-1b", 12), entry("pr-1a", 11)], entry("tip", 12), { isAncestor: ancestry, landedAs }).baseline?.commit).toBe("pr-1a");
        expect(gate([entry("squash-1", 12), entry("pr-1a", 11)], entry("tip", 12), { isAncestor: ancestry, landedAs }).baseline).toEqual({ commit: "squash-1", runs: 1 });
        // pr-1 landed before pr-2, so pr-2's runs are the nearer baseline even though pr-1's come later in the file.
        expect(gate([entry("pr-2", 12), entry("pr-1b", 11)], entry("tip", 12), { isAncestor: ancestry, landedAs }).baseline?.commit).toBe("pr-2");
      });

      it("does not count a branch that is not merged or whose squash commit is not an ancestor", () => {
        // pr-2 landed as squash-2, which squash-1's descendants before it do not contain.
        expect(gate([entry("pr-2", 12)], entry("squash-1", 12), { isAncestor: ancestry, landedAs })).toEqual({ baseline: null, problems: [] });
        expect(gate([entry("open", 12)], entry("tip", 12), { isAncestor: ancestry, landedAs })).toEqual({ baseline: null, problems: [] });
        // Runs on the branch that squash-merged as the entry's own commit are, like runs at that commit, not its baseline.
        expect(gate([entry("pr-1b", 9), entry("pr-2", 12)], entry("squash-2", 12), { isAncestor: ancestry, landedAs }).baseline?.commit).toBe("pr-1b");
      });
    });

    it("falls back to file order when git knows none of the commits", () => {
      const history = [entry("old-1", 9), entry("old-2", 12)];
      expect(gate(history, entry("tip", 12), { isAncestor }).baseline?.commit).toBe("old-2");
      expect(gate(history, entry("unknown", 12), { isAncestor }).baseline?.commit).toBe("old-2");
      // A commit git does not know is left out when others are known.
      expect(gate([entry("base", 10), entry("old-2", 30)], entry("tip", 10), { isAncestor }).baseline?.commit).toBe("base");
    });
  });

  it("draws the history as an SVG with one line per pass", () => {
    const entry = (date: string, pass: string, found: number) => ({
      date,
      pass,
      recall: { found, total: 30 },
      falsePositivesClean: 0,
      dollarsPerConfirmed: pass === "crawler" ? 0 : 0.01,
      minutesToFirstConfirmed: 0.2,
    });
    const svg = renderHistorySvg([entry("2026-11-07T10:00:00Z", "crawler", 10), entry("2026-11-07T10:00:00Z", "openai", 13), entry("2026-11-08T10:00:00Z", "openai", 15)]);
    expect(svg).toMatch(/^<svg /);
    expect(svg).toContain("openai  recall 15/30");
    expect(svg).toContain("2 runs, 2026-11-07 to 2026-11-08");
    // The openai line has two runs in each of the four panels; the crawler has one point and no line.
    expect(svg.match(/<path class="s1"/g)).toHaveLength(4);
    expect(svg.match(/<path class="s0"/g)).toBeNull();
  });

  describe("symptoms labeled in review", () => {
    const symptom = (overrides: Record<string, unknown> = {}) =>
      finding({
        id: "BMA-0002",
        title: 'Renaming a project shows "Saved." but the new name is not persisted',
        route: "/api/projects",
        signature: "agent:/api/projects:renaming",
        timestamp: "2026-11-07T10:02:00.000Z",
        evidence: { console: [], network: [], summary: 'The page shows "Saved."' },
        ...overrides,
      });
    const labeled = { "agent:/api/projects:renaming": { label: "real", symptomOf: "rename-not-persisted" } };

    it("credits the planted bug a person named, though route and evidence do not match", () => {
      expect(matchFinding(manifest, symptom())).toEqual([]);
      const metrics = passMetrics(manifest, run([symptom()], 1), run([]), labeled);
      expect(metrics.found).toEqual(["rename-not-persisted"]);
      expect(metrics.recall.byCategory.data.found).toBe(1);
      expect(metrics.symptomsAll).toBe(1);
      expect(metrics.detail.symptoms).toEqual([{ finding: expect.objectContaining({ id: "BMA-0002" }), id: "rename-not-persisted" }]);
      expect(metrics.dollarsPerConfirmed).toBe(1);
      expect(metrics.minutesToFirstConfirmed).toBe(2);
      expect(metrics.precision).toBe(1);
      // It matched no rule, so it stays in the review list, already labeled.
      expect(metrics.unmatchedAll).toBe(1);
      expect(metrics.pendingReview).toBe(0);
    });

    it("does not credit a finding labeled only real, or one that is only suspected", () => {
      const realOnly = passMetrics(manifest, run([symptom()]), run([]), { "agent:/api/projects:renaming": { label: "real" } });
      expect(realOnly.found).toEqual([]);
      expect(realOnly.precision).toBe(1);
      const suspected = passMetrics(manifest, run([symptom({ status: "suspected" })]), run([]), labeled);
      expect(suspected.found).toEqual([]);
      expect(suspected.suspectedOnly).toEqual(["rename-not-persisted"]);
    });

    it("does not credit an unlabeled finding with the same wording", () => {
      const other = symptom({ signature: "agent:/api/projects:renaming, reworded" });
      const metrics = passMetrics(manifest, run([other]), run([]), labeled);
      expect(metrics.found).toEqual([]);
      expect(metrics.precision).toBe(0);
    });

    it("counts a symptom on the clean build as a false positive", () => {
      const metrics = passMetrics(manifest, run([]), run([symptom()]), labeled);
      expect(metrics.found).toEqual([]);
      expect(metrics.falsePositivesClean).toBe(1);
      expect(metrics.precision).toBe(0);
    });

    it("rejects a label that names an unknown bug or is not real", () => {
      expect(() => passMetrics(manifest, run([]), run([]), { sig: { label: "real", symptomOf: "no-such-bug" } })).toThrow(/names no bug/);
      expect(() => passMetrics(manifest, run([]), run([]), { sig: { label: "false-positive", symptomOf: "rename-not-persisted" } })).toThrow(/must be "real"/);
    });
  });


  describe("agentFailures", () => {
    const ran = { summary: { agent: "openai gpt-6-luna + review gpt-6.1-sol · 60 steps · est. $0.05 · stopped: reached the limit of 60 model steps" } };

    it("passes the crawler and an AI pass whose agent ran on both builds", () => {
      expect(agentFailures("crawler", [{ build: "all", run: { summary: {} } }])).toEqual([]);
      expect(agentFailures("openai", [{ build: "all", run: ran }, { build: "clean", run: ran }])).toEqual([]);
    });

    it("names each build whose agent stopped on an error or never ran", () => {
      const refused = { summary: { agent: "anthropic claude-haiku-5-5 · failed: Token exchange failed with status 401", agentError: "Token exchange failed with status 401" } };
      expect(agentFailures("anthropic", [{ build: "all", run: refused }, { build: "clean", run: { summary: {} } }])).toEqual([
        "anthropic: the agent stopped on the all build: Token exchange failed with status 401",
        "anthropic: the agent did not run on the clean build",
      ]);
    });

    it("reads the error from the agent summary of a run saved before agentError", () => {
      const old = { summary: { agent: "openai gpt-6-luna + review gpt-6.1-sol · failed: 401 mapping does not match" } };
      expect(agentFailures("openai", [{ build: "all", run: old }])).toEqual(["openai: the agent stopped on the all build: 401 mapping does not match"]);
    });
  });

  it("adds unmatched findings to the review file and keeps existing labels", () => {
    const review: Record<string, { label: string; builds: string[] }> = { known: { label: "false-positive", builds: ["clean"] } as never };
    updateReview(review, [finding({ signature: "known" }), finding({ signature: "new", title: "New thing" })], { build: "all", pass: "crawler", date: startedAt });
    expect(review.known?.label).toBe("false-positive");
    expect(review.known?.builds).toEqual(["clean", "all"]);
    expect(review.new?.label).toBe("pending");
  });
});
