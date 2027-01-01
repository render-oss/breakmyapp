import { describe, expect, it } from "vitest";
import type { FlowContext } from "@renderinc/sdk/workflows";
import {
  buildQaPreviewResult,
  checkUrlReady,
  formatWorkflowPrComment,
  hasUrlSecrets,
  isValidGitHubRepo,
  mergeBrowserPasses,
  MIN_POLL_INTERVAL_SECONDS,
  normalizeQaInput,
  parseNextLinkHeader,
  readinessSleepSchedule,
  redactUrl,
  upsertGitHubPrComment,
  WORKFLOW_COMMENT_MARKER,
  type BrowserPassResult,
} from "../../workflows/render/src/logic.js";
import { qaPreviewFlow } from "../../workflows/render/src/index.js";

function makePass(
  browser: "chromium" | "firefox" | "webkit",
  findings: BrowserPassResult["findings"],
  score: number | null,
  extra: Partial<BrowserPassResult> = {},
): BrowserPassResult {
  return {
    browser,
    runId: `run-${browser}`,
    target: "https://pr-42.onrender.com/",
    score,
    pages: 8,
    interactions: 24,
    durationMs: 12_000,
    confirmedCount: findings.filter((item) => item.status === "confirmed").length,
    suspectedCount: findings.filter((item) => item.status === "suspected").length,
    findings,
    ...extra,
  };
}

describe("Render Workflows BreakMyApp logic", () => {
  it("normalizes inputs, rejects secret-bearing URLs, and bounds readiness sleep schedule", () => {
    const normalized = normalizeQaInput({
      url: "https://pr-42.onrender.com",
      pollIntervalSeconds: 2,
      browsers: ["chromium", "webkit", "chromium"],
    });
    expect(normalized.pollIntervalSeconds).toBe(MIN_POLL_INTERVAL_SECONDS);
    expect(normalized.browsers).toEqual(["chromium", "webkit"]);
    expect(normalized.sandbox).toBe("render");
    expect(isValidGitHubRepo("render-oss/breakmyapp")).toBe(true);
    expect(isValidGitHubRepo("../evil")).toBe(false);
    expect(() => normalizeQaInput({ url: "ftp://example.com" })).toThrow("http or https");
    expect(() => normalizeQaInput({ url: "https://user:pass@pr.onrender.com" })).toThrow("credentials");
    expect(() => normalizeQaInput({ url: "https://pr.onrender.com/?token=secret123" })).toThrow("credentials");
    expect(() => normalizeQaInput({ url: "https://example.com", githubRepo: "bad" })).toThrow("githubRepo");
    expect(() => normalizeQaInput({ url: "http://169.254.169.254/latest/meta-data/" })).toThrow("private-network");
    expect(() => normalizeQaInput({ url: "http://10.0.0.5:8080/", sandbox: "local" })).toThrow("private-network");
    expect(() => normalizeQaInput({ url: "http://[::ffff:169.254.169.254]/" })).toThrow("private-network");
    expect(() => normalizeQaInput({ url: "http://metadata.google.internal/" })).toThrow("private-network");
    expect(() => normalizeQaInput({ url: "http://localhost:3000", sandbox: "render" })).toThrow("localhost");
    expect(normalizeQaInput({ url: "http://localhost:3000", sandbox: "local" }).url).toBe("http://localhost:3000/");

    expect(hasUrlSecrets("https://pr.onrender.com/?api_key=abc")).toBe(true);
    expect(redactUrl("https://u:p@pr.onrender.com/path?token=xyz&tab=1")).toBe("https://pr.onrender.com/path?token=REDACTED&tab=1");

    // 1-second timeout never sleeps 10s; 12-second timeout with 5s interval sleeps [5, 5].
    expect(readinessSleepSchedule(1, 10)).toEqual([]);
    expect(readinessSleepSchedule(12, 5)).toEqual([5, 5]);
  });

  it("checks preview readiness and optional expectedHeader", async () => {
    const okFetch = (async () => new Response("ok", { status: 200, headers: { "x-deploy-sha": "abc123" } })) as typeof fetch;
    expect(await checkUrlReady("https://pr.onrender.com", { name: "x-deploy-sha", value: "abc123" }, okFetch)).toEqual({
      ready: true,
      status: 200,
    });
    const wrongHeader = await checkUrlReady("https://pr.onrender.com", { name: "x-deploy-sha", value: "def456" }, okFetch);
    expect(wrongHeader.ready).toBe(false);
    expect(wrongHeader.reason).toContain("x-deploy-sha");

    const errFetch = (async () => new Response("building", { status: 503 })) as typeof fetch;
    expect(await checkUrlReady("https://pr.onrender.com", undefined, errFetch)).toEqual({
      ready: false,
      status: 503,
      reason: "HTTP 503",
    });

    const crossOriginRedirectFetch = (async () =>
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } })) as typeof fetch;
    const blockedRedirect = await checkUrlReady("https://pr.onrender.com", undefined, crossOriginRedirectFetch);
    expect(blockedRedirect.ready).toBe(false);
    expect(blockedRedirect.reason).toContain("cross-origin redirect");

    let hops = 0;
    const sameOriginRedirectFetch = (async () => {
      hops += 1;
      if (hops === 1) return new Response(null, { status: 302, headers: { location: "/app" } });
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    expect(await checkUrlReady("https://pr.onrender.com", undefined, sameOriginRedirectFetch)).toEqual({
      ready: true,
      status: 200,
    });
  });

  it("treats null score (low coverage) as incomplete coverage even with zero confirmed bugs", () => {
    const lowCoveragePasses = [
      makePass("chromium", [], null, { pages: 1, interactions: 0, checksRan: 0, checksTotal: 11 }),
      makePass("firefox", [], null, { pages: 1, interactions: 0, checksRan: 0, checksTotal: 11 }),
      makePass("webkit", [], null, { pages: 1, interactions: 0, checksRan: 0, checksTotal: 11 }),
    ];
    const result = buildQaPreviewResult(normalizeQaInput({ url: "https://pr-42.onrender.com" }), lowCoveragePasses);
    expect(result.incompleteCoverage).toBe(true);
    expect(result.lowestScore).toBeNull();
    const comment = formatWorkflowPrComment(result);
    expect(comment).toContain("No confirmed bugs across 3 browsers (incomplete coverage)");
    expect(comment).toContain("insufficient coverage for score");
  });

  it("promotes confirming browser evidence over earlier suspected evidence and exposes incomplete coverage", () => {
    const suspectedChromium = {
      id: "BMA-0001",
      title: "Suspected Chromium title",
      severity: "low" as const,
      category: "network",
      status: "suspected" as const,
      route: "/settings",
      signature: "net:POST:/api/save:500",
      repro: "/settings -> suspected step",
      observed: "unconfirmed chromium observation",
    };
    const confirmedFirefox = {
      id: "BMA-0001",
      title: "Confirmed Firefox title",
      severity: "high" as const,
      category: "network",
      status: "confirmed" as const,
      route: "/settings",
      signature: "net:POST:/api/save:500",
      repro: "/settings -> click Save",
      observed: "POST /api/save got 500",
    };
    const webkitOnlyBug = {
      id: "BMA-0002",
      title: "Date input fails in WebKit",
      severity: "medium" as const,
      category: "form",
      status: "confirmed" as const,
      route: "/tasks",
      signature: "form:/tasks:date",
      repro: "/tasks -> fill Due date",
    };

    const passes = [
      makePass("chromium", [suspectedChromium], 100, { notTestedCount: 3 }),
      makePass("firefox", [confirmedFirefox], 88, { agentError: "rate limited" }),
      makePass("webkit", [webkitOnlyBug], 95),
    ];

    const merged = mergeBrowserPasses(passes);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.title).toBe("Confirmed Firefox title");
    expect(merged[0]?.observed).toBe("POST /api/save got 500");
    expect(merged[0]?.confirmedBrowsers).toEqual(["firefox"]);
    expect(merged[0]?.suspectedBrowsers).toEqual(["chromium"]);
    expect(merged[1]?.confirmedBrowsers).toEqual(["webkit"]);

    const aggregated = buildQaPreviewResult(normalizeQaInput({ url: "https://pr-42.onrender.com" }), passes);
    expect(aggregated.confirmedTotal).toBe(2);
    expect(aggregated.incompleteCoverage).toBe(true);

    const comment = formatWorkflowPrComment(aggregated);
    expect(comment.startsWith(WORKFLOW_COMMENT_MARKER)).toBe(true);
    expect(comment).toContain("incomplete coverage");
    expect(comment).toContain("3 blocked writes");
    expect(comment).toContain("AI failed: rate limited");
    expect(comment).toContain("firefox (suspected: chromium)");
  });

  it("follows GitHub Link pagination when finding existing PR comments", async () => {
    expect(
      parseNextLinkHeader('<https://api.github.com/repos/a/b/issues/1/comments?page=2>; rel="next", <https://api.github.com/repos/a/b/issues/1/comments?page=3>; rel="last"'),
    ).toBe("https://api.github.com/repos/a/b/issues/1/comments?page=2");

    const calls: Array<{ url: string; method: string }> = [];
    const paginatedFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (method === "GET" && !url.includes("page=2")) {
        return new Response(JSON.stringify([{ id: 1, body: "unrelated" }]), {
          status: 200,
          headers: { link: '<https://api.github.com/repos/render-oss/breakmyapp/issues/42/comments?per_page=100&page=2>; rel="next"' },
        });
      }
      if (method === "GET" && url.includes("page=2")) {
        return new Response(JSON.stringify([{ id: 77, body: `${WORKFLOW_COMMENT_MARKER}\nold` }]), { status: 200 });
      }
      return new Response(JSON.stringify({ id: 77 }), { status: 200 });
    }) as typeof fetch;

    expect(
      await upsertGitHubPrComment("render-oss/breakmyapp", 42, `${WORKFLOW_COMMENT_MARKER}\nnew`, "tok", paginatedFetch),
    ).toBe("updated");
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET", "PATCH"]);
    expect(calls[2]?.url).toContain("/issues/comments/77");
  });

  it("executes qaPreviewFlow deterministically: sleeps while waiting, fans out browsers in parallel, aggregates", async () => {
    const events: string[] = [];
    let probeCount = 0;

    const fakeCtx: FlowContext = {
      metadata: { flowRunId: "flw-1", rootFlowRunId: "flw-1" },
      step: async (name: string, fn: (...args: unknown[]) => unknown, args?: unknown[]) => {
        events.push(`step:${name}`);
        if (name.startsWith("probePreview-")) {
          probeCount += 1;
          return probeCount === 1 ? { ready: false, status: 503, reason: "HTTP 503" } : { ready: true, status: 200 };
        }
        return await fn(...(args ?? []));
      },
      sleep: async (duration) => {
        events.push(`sleep:${String(duration)}`);
      },
      invoke: async (target, args) => {
        const arg = (args as Array<{ browser: "chromium" | "firefox" | "webkit" }>)[0]!;
        events.push(`invoke:${target.name}:${arg.browser}`);
        return makePass(arg.browser, [], 100);
      },
      waitForSignal: async () => undefined,
    } as FlowContext;

    const result = await qaPreviewFlow.func(fakeCtx, {
      url: "https://pr-42.onrender.com",
      browsers: ["chromium", "webkit"],
      pollIntervalSeconds: 5,
      readyTimeoutSeconds: 20,
    });

    expect(events).toEqual([
      "step:probePreview-1",
      "sleep:5000",
      "step:probePreview-2",
      "invoke:runBrowserPass:chromium",
      "invoke:runBrowserPass:webkit",
      "step:aggregateResults",
    ]);
    expect(result.confirmedTotal).toBe(0);
    expect(result.incompleteCoverage).toBe(false);
    expect(result.lowestScore).toBe(100);
    expect(result.passes.map((p) => p.browser)).toEqual(["chromium", "webkit"]);
  });
});
