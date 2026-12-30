import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { A11yViolation, Candidate, PageRecord, TestConfig } from "../../src/core/types.js";
import type { Output } from "../../src/core/output.js";
import type { BrowserSession } from "../../src/browser/session.js";
import { writeHtml } from "../../src/report/html.js";

// Each test sets which replays reproduce. A replay writes its screenshot and trace like the real one.
// `withState` marks a replay with the cookies of the context that saw the failure.
const replays: { steps: string; artifact: string; withState?: true }[] = [];
let reproducesWhen: (steps: string, withState: boolean) => boolean = () => false;
let failedStepWhen: ((steps: string, withState: boolean) => number | undefined) | undefined;

vi.mock("../../src/findings/reproduce.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/findings/reproduce.js")>();
  return {
    ...original,
    reproduce: async (
      _session: unknown,
      candidate: Candidate,
      _verify: unknown,
      dir: string,
      id: string,
      options: { storageState?: unknown; tried?: unknown; stateOnly?: boolean } = {},
    ) => {
      const steps = candidate.steps.map((step) => step.description).join(" > ");
      const withState = options.storageState !== undefined;
      // The real one replays without the state first, unless the caller already did or requested stateOnly.
      if (withState && !options.tried && !options.stateOnly) replays.push({ steps, artifact: id });
      replays.push({ steps, artifact: id, ...(withState ? { withState } : {}) });
      const failedStepIndex = failedStepWhen?.(steps, withState);
      if (failedStepIndex !== undefined) {
        const how = `${candidate.steps.length} steps${withState ? " with the session's cookies and local storage" : " in a fresh browser context"}`;
        return {
          succeeded: false,
          note: `${original.CANNOT_REPLAY} in a fresh browser context: missing element`,
          failedStepIndex,
          attempts: [{ how, shown: false, error: "missing element" }],
        };
      }
      const screenshot = path.join(dir, "screenshots", `${id}.png`);
      const trace = path.join(dir, "traces", `${id}.zip`);
      writeFileSync(screenshot, "");
      writeFileSync(trace, "");
      const succeeded = reproducesWhen(steps, withState);
      const how = `${candidate.steps.length} steps${withState ? " with the session's cookies and local storage" : " in a fresh browser context"}`;
      return {
        succeeded,
        note: succeeded ? "Reproduced in a fresh browser context." : "Did not occur again.",
        screenshot,
        trace,
        attempts: [{ how, shown: succeeded, observed: [succeeded ? "the page logged \"boom\"" : "the page logged no error"] }],
      };
    },
  };
});

vi.mock("../../src/fix/prompt.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/fix/prompt.js")>()),
  findProjectDir: () => tmpdir(),
}));

const { Recorder, MAX_REVERIFY_ATTEMPTS, MAX_FALLBACK_SUFFIXES } = await import("../../src/core/recorder.js");

const silent: Output = {
  header() {},
  page() {},
  finding() {},
  info() {},
  warn() {},
  done() {},
  summary() {},
  elapsed: () => "0:00",
};

let outDir: string;

function recorder(originAnswers?: (origin: string) => Promise<boolean>, extra: Partial<TestConfig> = {}) {
  const config = {
    targetUrl: "http://app.test/",
    origin: "http://app.test",
    maxPages: 10,
    maxActions: 10,
    maxDepth: 3,
    timeoutMs: 60_000,
    viewport: "desktop",
    outDir,
    headed: false,
    allowWrites: true,
    verbose: false,
    json: false,
    footer: false,
    ignore: [],
    runId: "run",
    ...extra,
  } satisfies TestConfig;
  return new Recorder({ session: {} as BrowserSession, config, output: silent, originAnswers });
}

const REFUSED = "net::ERR_CONNECTION_REFUSED";

function loadFailure(page: string): Candidate {
  const url = `http://app.test${page}`;
  return {
    title: `${page} fails to load (${REFUSED})`,
    category: "navigation",
    severity: "high",
    url,
    description: "d",
    expected: "e",
    actual: "a",
    steps: [{ kind: "navigate", url, description: page }],
    evidence: { console: [], network: [], summary: REFUSED },
    signature: `nav:${page}:${REFUSED}`,
    assertion: { kind: "http_status", method: "GET", url, value: REFUSED },
  };
}

function loadedPage(route: string): PageRecord {
  return { url: `http://app.test${route}`, route, title: "Tasks", status: 200, depth: 0, viewport: "desktop", links: [], buttons: [], forms: [], selects: [], interactions: 0, findingIds: [], loadMs: 12 };
}

function statsCandidate(page: string, steps: string[]): Candidate {
  return {
    title: `GET /api/stats returns 500 on ${page}`,
    category: "http-failure",
    severity: "high",
    url: `http://app.test${page}`,
    description: "d",
    expected: "e",
    actual: "a",
    steps: steps.map((description) => ({ kind: "click", description })),
    evidence: { console: [], network: [], summary: "GET /api/stats -> 500" },
    signature: "net:GET:/api/stats:500",
  };
}

const verify = async () => true;

beforeEach(() => {
  outDir = mkdtempSync(path.join(tmpdir(), "bma-recorder-"));
  replays.length = 0;
  reproducesWhen = () => false;
  failedStepWhen = undefined;
});

afterEach(() => rmSync(outDir, { recursive: true, force: true }));

describe("Recorder.recordWith", () => {
  it("confirms a suspected finding when a later context reproduces, and keeps its ID", async () => {
    const run = recorder();
    // The signup submit does not replay: the email is already taken.
    reproducesWhen = (steps) => steps === "open dashboard";
    const [first] = await run.recordWith(statsCandidate("/signup", ["submit signup"]), verify);
    expect(run.findings[0]).toMatchObject({ id: first, status: "suspected" });
    const oldScreenshot = path.join(run.dir, run.findings[0]!.evidence.screenshot!);

    const [second] = await run.recordWith(statsCandidate("/dashboard", ["open dashboard"]), verify);
    expect(second).toBe(first);
    expect(run.findings).toHaveLength(1);
    const finding = run.findings[0]!;
    expect(finding).toMatchObject({ id: first, status: "confirmed", confidence: "high", url: "http://app.test/dashboard", occurrences: ["/signup"] });
    expect(finding.steps.map((step) => step.description)).toEqual(["open dashboard"]);
    expect(finding.evidence.screenshot).toBe(path.join("screenshots", `${first}-retry1.png`));
    expect(existsSync(path.join(run.dir, finding.evidence.screenshot!))).toBe(true);
    expect(existsSync(oldScreenshot)).toBe(false);
    expect(run.summary().timeToFirstFindingMs).not.toBeNull();
  });

  it("does not replay a confirmed finding again", async () => {
    const run = recorder();
    reproducesWhen = () => true;
    await run.recordWith(statsCandidate("/signup", ["submit signup"]), verify);
    await run.recordWith(statsCandidate("/dashboard", ["open dashboard"]), verify);
    expect(replays).toHaveLength(1);
    expect(run.findings[0]).toMatchObject({ status: "confirmed", url: "http://app.test/signup", occurrences: ["/dashboard"] });
  });

  it("keeps the first evidence when a retry does not reproduce", async () => {
    const run = recorder();
    await run.recordWith(statsCandidate("/signup", ["submit signup"]), verify);
    const before = { ...run.findings[0]! };
    await run.recordWith(statsCandidate("/dashboard", ["open dashboard"]), verify);
    const finding = run.findings[0]!;
    expect(finding).toMatchObject({ status: "suspected", url: before.url, evidence: before.evidence, occurrences: ["/dashboard"] });
    expect(existsSync(path.join(run.dir, finding.evidence.screenshot!))).toBe(true);
    expect(existsSync(path.join(run.dir, "screenshots", `${finding.id}-retry1.png`))).toBe(false);
  });

  it("bounds the retries when the failure shows on every page", async () => {
    const run = recorder();
    await run.recordWith(statsCandidate("/signup", ["submit signup"]), verify);
    for (let page = 0; page < 10; page += 1) await run.recordWith(statsCandidate(`/page-${page}`, [`open page ${page}`]), verify);
    expect(replays).toHaveLength(1 + MAX_REVERIFY_ATTEMPTS);
    expect(run.findings[0]!.occurrences).toHaveLength(10);
  });

  it("does not replay the same steps again", async () => {
    const run = recorder();
    await run.recordWith(statsCandidate("/signup", ["submit signup"]), verify);
    await run.recordWith(statsCandidate("/signup", ["submit signup"]), verify);
    expect(replays).toHaveLength(1);
  });
});

/** An AI agent's hypothesis about the stats failure, replayed with the agent's steps. */
function proposal(page: string, steps: string[]): Candidate {
  return { ...statsCandidate(page, steps), title: "The stats panel stays empty", signature: `agent:${page}:the stats panel stays empty` };
}

describe("Recorder.record with the cookies of the context that saw the failure", () => {
  const state = { cookies: [], origins: [] };
  const context = { kind: "click", elementName: "Mark all done" } as const;
  // The agent signed up, created a project, opened it by its address, and clicked.
  const onProject = (): Candidate => ({
    ...statsCandidate("/projects/4", []),
    steps: [
      { kind: "navigate", url: "http://app.test/signup", description: "/signup" },
      { kind: "submit", description: "create account" },
      { kind: "submit", description: "create project" },
      { kind: "navigate", url: "http://app.test/projects/4", description: "/projects/4" },
      { kind: "click", description: "mark all done" },
    ],
  });
  const short = "/projects/4 > mark all done";
  const whole = `/signup > create account > create project > ${short}`;

  it("replays every step without the cookies before the steps since the last navigation with them", async () => {
    const run = recorder();
    // The steps since the last navigation open the project only with the run's cookies. Every step needs none.
    reproducesWhen = (steps, withState) => steps === whole || withState;
    const [id] = await run.record(onProject(), context, { storageState: state });
    expect(replays).toEqual([
      { steps: short, artifact: id },
      { steps: whole, artifact: id },
    ]);
    expect(run.findings[0]).toMatchObject({ status: "confirmed" });
    expect(run.findings[0]!.steps.map((step) => step.description).join(" > ")).toBe(whole);
    expect(run.findings[0]!.reproduction.storageState).toBeUndefined();
  });

  it("keeps the short steps when they show the failure without the cookies, and replays nothing longer", async () => {
    const run = recorder();
    reproducesWhen = () => true;
    const [id] = await run.record(onProject(), context, { storageState: state });
    expect(replays).toEqual([{ steps: short, artifact: id }]);
    expect(run.findings[0]!.steps.map((step) => step.description).join(" > ")).toBe(short);
  });

  it("uses the cookies when no sequence shows the failure without them, the short steps first", async () => {
    const run = recorder();
    reproducesWhen = (_steps, withState) => withState;
    const [id] = await run.record(onProject(), context, { storageState: state });
    // Neither sequence is replayed without the cookies a second time.
    expect(replays).toEqual([
      { steps: short, artifact: id },
      { steps: whole, artifact: id },
      { steps: short, artifact: id, withState: true },
    ]);
    expect(run.findings[0]).toMatchObject({ status: "confirmed" });
    expect(run.findings[0]!.steps.map((step) => step.description).join(" > ")).toBe(short);
  });

  it("stays suspected with every step when nothing shows the failure", async () => {
    const run = recorder();
    const [id] = await run.record(onProject(), context, { storageState: state });
    expect(replays).toEqual([
      { steps: short, artifact: id },
      { steps: whole, artifact: id },
      { steps: short, artifact: id, withState: true },
      { steps: whole, artifact: id, withState: true },
    ]);
    expect(run.findings[0]).toMatchObject({ status: "suspected" });
    expect(run.findings[0]!.steps.map((step) => step.description).join(" > ")).toBe(whole);
  });
});

describe("Recorder.recordWith with belongsTo", () => {
  const replayed = { console: [], network: [], summary: "GET /api/stats → 500 in the agent's replay" };

  it("confirms the suspected finding a reproduced hypothesis belongs to, and keeps its ID, title, and signature", async () => {
    const run = recorder();
    reproducesWhen = (steps) => steps === "open dashboard";
    const [id] = await run.recordWith(statsCandidate("/signup", ["submit signup"]), verify);
    const oldScreenshot = path.join(run.dir, run.findings[0]!.evidence.screenshot!);

    const ids = await run.recordWith(proposal("/dashboard", ["open dashboard"]), verify, { belongsTo: () => ({ id: id!, evidence: replayed }) });
    expect(ids).toEqual([id]);
    expect(run.findings).toHaveLength(1);
    const finding = run.findings[0]!;
    expect(finding).toMatchObject({
      id,
      status: "confirmed",
      title: "GET /api/stats returns 500 on /signup",
      signature: "net:GET:/api/stats:500",
      // The finding stays on its page. The page the hypothesis came from is an occurrence.
      url: "http://app.test/signup",
      route: "/signup",
      occurrences: ["/dashboard"],
    });
    expect(finding.steps.map((step) => step.description)).toEqual(["open dashboard"]);
    expect(finding.evidence.summary).toBe(replayed.summary);
    expect(finding.reproduction.note).toMatch(/AI agent's hypothesis/);
    // The replay wrote its files under a provisional name. They now carry the finding's own name.
    expect(finding.evidence.screenshot).toBe(path.join("screenshots", `${id}-retry1.png`));
    expect(existsSync(path.join(run.dir, finding.evidence.screenshot!))).toBe(true);
    expect(existsSync(path.join(run.dir, "screenshots", "BMA-0002.png"))).toBe(false);
    expect(existsSync(oldScreenshot)).toBe(false);
  });

  it("adds a hypothesis that did not reproduce to the suspected finding as an occurrence", async () => {
    const run = recorder();
    const [id] = await run.recordWith(statsCandidate("/signup", ["submit signup"]), verify);
    const before = { ...run.findings[0]! };

    expect(await run.recordWith(proposal("/dashboard", ["open dashboard"]), verify, { belongsTo: () => ({ id: id! }) })).toEqual([id]);
    expect(run.findings).toHaveLength(1);
    expect(run.findings[0]).toMatchObject({ id, status: "suspected", signature: before.signature, evidence: before.evidence, occurrences: ["/dashboard"] });
    expect(existsSync(path.join(run.dir, "screenshots", "BMA-0002.png"))).toBe(false);

    // The hypothesis left no trace of its own signature: proposing it again replays it again.
    replays.length = 0;
    await run.recordWith(proposal("/dashboard", ["open dashboard"]), verify, { belongsTo: () => ({ id: id! }) });
    expect(replays).toHaveLength(1);
  });

  it("adds a hypothesis about a confirmed finding as an occurrence and keeps the finding's evidence", async () => {
    const run = recorder();
    reproducesWhen = () => true;
    const [id] = await run.recordWith(statsCandidate("/signup", ["submit signup"]), verify);
    const before = structuredClone(run.findings[0]!);
    expect(await run.recordWith(proposal("/dashboard", ["open dashboard"]), verify, { belongsTo: () => ({ id: id!, evidence: replayed }) })).toEqual([id]);
    expect(run.findings).toHaveLength(1);
    expect(run.findings[0]).toMatchObject({ ...before, occurrences: ["/dashboard"] });
  });

  it("records the hypothesis as a new finding when it belongs to none", async () => {
    const run = recorder();
    await run.recordWith(statsCandidate("/signup", ["submit signup"]), verify);
    const [id] = await run.recordWith(proposal("/dashboard", ["open dashboard"]), verify, { belongsTo: () => undefined });
    expect(id).toBe("BMA-0002");
    expect(run.findings.map((finding) => finding.signature)).toEqual(["net:GET:/api/stats:500", "agent:/dashboard:the stats panel stays empty"]);
  });

  it("gives the hypothesis the next free id when belongsTo records a finding of its own first", async () => {
    const run = recorder();
    reproducesWhen = () => true;
    // As an agent's replay that saw another failure: that failure is recorded before the hypothesis is.
    const ids = await run.recordWith(proposal("/dashboard", ["open dashboard"]), verify, {
      belongsTo: async () => {
        await run.recordWith(statsCandidate("/dashboard", ["open dashboard", "click Refresh"]), verify);
        return undefined;
      },
    });
    expect(run.findings.map((finding) => finding.id)).toEqual(["BMA-0001", "BMA-0002"]);
    expect(ids).toEqual(["BMA-0002"]);
    expect(run.findings[1]!.signature).toBe("agent:/dashboard:the stats panel stays empty");
    // Each finding has files of its own: the other one's did not replace the hypothesis's, or the other way round.
    expect(run.findings.map((finding) => finding.evidence.screenshot)).toEqual([path.join("screenshots", "BMA-0001.png"), path.join("screenshots", "BMA-0002.png")]);
    for (const finding of run.findings) expect(existsSync(path.join(run.dir, finding.evidence.screenshot!)), finding.id).toBe(true);
    expect(readdirSync(path.join(run.dir, "screenshots")).sort()).toEqual(["BMA-0001.png", "BMA-0002.png"]);
  });
});

describe("Recorder.holder", () => {
  function exception(page: string, scope: string): Candidate {
    return {
      ...statsCandidate(page, ["select archived"]),
      title: `Selecting on ${page} throws TypeError`,
      signature: `js:${page}:${scope}:typeerror: x is undefined`,
      loadSignature: "js:load:typeerror: x is undefined",
    };
  }

  it("finds the finding of an error first seen on an interaction by the error's load signature, on the same route first", async () => {
    const run = recorder();
    const [settings] = await run.recordWith(exception("/settings", "select"), verify);
    const [dashboard] = await run.recordWith(exception("/dashboard", "select"), verify);
    const atLoad = (page: string) => ({ signature: "js:load:typeerror: x is undefined", url: `http://app.test${page}` });
    expect(run.holder(atLoad("/dashboard"))?.id).toBe(dashboard);
    expect(run.holder(atLoad("/settings"))?.id).toBe(settings);
    expect(run.holder(atLoad("/reports"))?.id).toBe(settings);
    expect(run.holder({ signature: "js:load:typeerror: y is undefined", url: "http://app.test/dashboard" })).toBeUndefined();
  });

  it("finds a finding by its signature", async () => {
    const run = recorder();
    const [id] = await run.recordWith({ ...statsCandidate("/dashboard", ["open dashboard"]), signature: "agent:/dashboard:stats fail" }, verify);
    expect(run.holder({ signature: "agent:/dashboard:stats fail", url: "http://app.test/" })?.id).toBe(id);
    expect(run.holder({ signature: "net:GET:/api/stats:500", url: "http://app.test/" })).toBeUndefined();
  });
});

describe("Recorder.record when the application stops answering", () => {
  const load = { kind: "load" } as const;

  it("records one finding for the outage, whatever addresses fail next, and stops the run", async () => {
    const run = recorder(async () => false);
    run.addPage(loadedPage("/dashboard"));
    reproducesWhen = () => true;

    const [first] = await run.record(loadFailure("/login"), load);
    const [second] = await run.record(loadFailure("/settings"), load);
    // A request a loaded page sends fails the same way: it is the same outage.
    const request: Candidate = { ...statsCandidate("/dashboard", ["click Refresh"]), signature: `net:GET:/api/stats:${REFUSED}`, assertion: { kind: "http_status", method: "GET", url: "http://app.test/api/stats", value: REFUSED } };
    const [third] = await run.record(request, { kind: "interaction" } as never);

    expect([second, third]).toEqual([first, first]);
    expect(run.findings).toHaveLength(1);
    expect(run.findings[0]).toMatchObject({ id: first, status: "confirmed", severity: "high", title: `The application stopped answering during the run (${REFUSED})`, url: "http://app.test/" });
    expect(run.findings[0]!.steps.map((step) => step.description)).toEqual(["/"]);
    expect(run.findings[0]!.actual).toContain("first seen on /login");
    // One replay: the later failures are not replayed against a server that is down.
    expect(replays).toHaveLength(1);
    expect(run.shouldStop()).toBe(`the application stopped answering (${REFUSED})`);
    expect(run.summary().stoppedEarly).toBe(`the application stopped answering (${REFUSED})`);
  });

  it("keeps a failed load as its own finding when the origin still answers", async () => {
    let asked = 0;
    const run = recorder(async () => {
      asked += 1;
      return true;
    });
    run.addPage(loadedPage("/dashboard"));
    reproducesWhen = () => true;

    await run.record(loadFailure("/login"), load);
    await run.record(loadFailure("/settings"), load);

    expect(asked).toBe(2);
    expect(run.findings.map((finding) => finding.signature)).toEqual([`nav:/login:${REFUSED}`, `nav:/settings:${REFUSED}`]);
    expect(run.shouldStop()).toBeUndefined();
    expect(run.summary().stoppedEarly).toBeUndefined();
  });

  it("does not ask about the origin for a failure that is not a connection error", async () => {
    let asked = 0;
    const run = recorder(async () => {
      asked += 1;
      return false;
    });
    await run.record(statsCandidate("/dashboard", ["open dashboard"]), load);
    expect(asked).toBe(0);
    expect(run.shouldStop()).toBeUndefined();
  });

  it("goes on when the application is back by the time the outage is replayed", async () => {
    const run = recorder(async () => false);
    run.addPage(loadedPage("/dashboard"));
    reproducesWhen = () => false;
    await run.record(loadFailure("/login"), load);
    expect(run.findings[0]).toMatchObject({ status: "suspected" });
    expect(run.shouldStop()).toBeUndefined();
  });

  it("writes the Playwright test and fix brief as soon as a finding confirms, and avoids run-ID collisions in the same second", async () => {
    reproducesWhen = () => true;
    const sameMoment = new Date(Date.now() - 1_000);
    const expectedBase = sameMoment.toISOString().slice(0, 19).replace("T", "_").replaceAll(":", "-");
    const cfg: TestConfig = {
      targetUrl: "http://app.test/",
      origin: "http://app.test",
      maxPages: 10,
      maxActions: 10,
      maxDepth: 3,
      timeoutMs: 60_000,
      viewport: "desktop",
      outDir,
      headed: false,
      allowWrites: true,
      verbose: false,
      json: false,
      footer: false,
      ignore: [],
      a11y: false,
    };
    const first = new Recorder({ session: {} as BrowserSession, config: cfg, output: silent, startedAt: sameMoment });
    const second = new Recorder({ session: {} as BrowserSession, config: cfg, output: silent, startedAt: sameMoment });
    expect(first.runId).toBe(expectedBase);
    expect(second.runId).toBe(`${expectedBase}-2`);

    const [id] = await first.record(statsCandidate("/dashboard", ["open dashboard"]), load);
    expect(first.findings[0]!.testFile).toBe(`tests/${id}.spec.ts`);
    expect(existsSync(path.join(first.dir, "tests", `${id}.spec.ts`))).toBe(true);
    expect(existsSync(path.join(first.dir, "fixes", `${id}.md`))).toBe(true);
  });
});

describe("Recorder.addAccessibility", () => {
  function violation(
    rule: string,
    route: string,
    targets: string[],
    viewport: "desktop" | "mobile" = "desktop",
  ): A11yViolation {
    return {
      id: "",
      rule,
      impact: "serious",
      description: `${rule} description`,
      help: `${rule} help`,
      helpUrl: `https://dequeuniversity.com/rules/axe/4.10/${rule}`,
      url: `http://app.test${route}`,
      route,
      viewport,
      nodes: targets.map((target) => ({ target, html: `<div id="${target}"></div>`, failure: "Fix contrast" })),
    };
  }

  it("skips already-seen (rule, target) pairs across routes while keeping new elements on later routes", () => {
    const run = recorder();
    run.addAccessibility([violation("button-name", "/", ["header button.menu", "main button.icon"])]);
    // Same shared header button plus one route-specific icon button on /settings.
    run.addAccessibility([violation("button-name", "/settings", ["header button.menu", "form button.clear"])]);
    // Nothing new on /pricing.
    run.addAccessibility([violation("button-name", "/pricing", ["header button.menu"])]);

    expect(run.accessibility).toHaveLength(2);
    expect(run.accessibility[0]).toMatchObject({
      id: "A11Y-0001",
      route: "/",
      nodes: [{ target: "header button.menu" }, { target: "main button.icon" }],
    });
    expect(run.accessibility[1]).toMatchObject({
      id: "A11Y-0002",
      route: "/settings",
      nodes: [{ target: "form button.clear" }],
    });
  });

  it("merges newly discovered elements on the same route and viewport up to 5 nodes, and separates viewports", () => {
    const run = recorder();
    run.addAccessibility([violation("color-contrast", "/users/:id", ["h1", "p.msg"])]);
    run.addAccessibility([
      violation("color-contrast", "/users/:id", ["h1", "p.msg", "li:nth-child(1) a", "li:nth-child(2) a", "li:nth-child(3) a", "li:nth-child(4) a"]),
    ]);
    run.addAccessibility([violation("color-contrast", "/users/:id", ["h1", "button.mobile-cta"], "mobile")]);

    expect(run.accessibility).toHaveLength(2);
    expect(run.accessibility[0]!.id).toBe("A11Y-0001");
    expect(run.accessibility[0]!.viewport).toBe("desktop");
    expect(run.accessibility[0]!.nodes.map((node) => node.target)).toEqual([
      "h1",
      "p.msg",
      "li:nth-child(1) a",
      "li:nth-child(2) a",
      "li:nth-child(3) a",
    ]);
    expect(run.accessibility[1]).toMatchObject({
      id: "A11Y-0002",
      route: "/users/:id",
      viewport: "mobile",
      nodes: [{ target: "button.mobile-cta" }],
    });
  });

  it("marks accessibilityChecked false until axe-core succeeds on at least one page, including zero-page runs", () => {
    const empty = recorder(undefined, { a11y: true });
    expect(empty.summary().accessibilityChecked).toBe(false);

    const run = recorder(undefined, { a11y: true });
    run.addPage({
      url: "http://app.test/",
      route: "/",
      title: "Home",
      depth: 0,
      viewport: "desktop",
      links: [],
      buttons: [],
      forms: [],
      selects: [],
      interactions: 0,
      findingIds: [],
      loadMs: 10,
    });
    run.addAccessibility(undefined);
    expect(run.summary().accessibilityChecked).toBe(false);
    const persisted = run.persist();
    const failedHtml = readFileSync(path.join(run.dir, "index.html"), "utf8");
    expect(failedHtml).toContain("Accessibility checks did not run on any tested page");
    // Rewriting the HTML from findings.json produces the same message.
    writeHtml(run.dir, persisted, { footer: false, runDir: run.dir });
    expect(readFileSync(path.join(run.dir, "index.html"), "utf8")).toContain("Accessibility checks did not run on any tested page");

    run.addAccessibility([]);
    expect(run.summary().accessibilityChecked).toBe(true);
    run.persist();
    const okHtml = readFileSync(path.join(run.dir, "index.html"), "utf8");
    expect(okHtml).toContain("No axe-core violations on the pages tested.");
  });
});

describe("Recorder sharedSignature folding", () => {
  it("folds candidates with the same sharedSignature across routes, repeats, sibling URLs, and suspected upgrades", async () => {
    reproducesWhen = () => true;
    const run = recorder();
    const sharedSignature = "js:shared:input:pressing:/assets/app.js:20:5:typeerror: cannot access properties of null";
    const make = (url: string, routeSig: string) => ({
      title: `Pressing Enter in "Jump" on ${new URL(url).pathname} throws TypeError`,
      category: "javascript-error" as const,
      severity: "high" as const,
      url,
      description: "Unhandled exception.",
      expected: "No errors.",
      actual: "TypeError",
      steps: [{ kind: "navigate" as const, url, description: new URL(url).pathname }],
      evidence: { console: [], network: [], summary: "TypeError" },
      signature: routeSig,
      sharedSignature,
    });
    const first = make("http://app.test/", "js:/:input:pressing:typeerror: cannot access properties of null");
    const second = make("http://app.test/user/show/1", "js:/user/show/:id:input:pressing:typeerror: cannot access properties of null");
    const sibling = make("http://app.test/user/show/2", "js:/user/show/:id:input:pressing:typeerror: cannot access properties of null");
    expect(await run.recordWith(first, async () => true)).toEqual(["BMA-0001"]);
    expect(await run.recordWith(second, async () => true)).toEqual(["BMA-0001"]);
    // Repeat on the folded route and a sibling record URL sharing second's per-route signature both resolve to BMA-0001.
    expect(await run.recordWith(second, async () => true)).toEqual(["BMA-0001"]);
    expect(await run.recordWith(sibling, async () => true)).toEqual(["BMA-0001"]);
    expect(run.findings).toHaveLength(1);
    expect(run.findings[0]?.signature).toBe("js:/:input:pressing:typeerror: cannot access properties of null");
    expect(run.findings[0]?.occurrences).toEqual(["/user/show/1", "/user/show/2"]);

    // A suspected owner upgraded from another route keeps resolving repeats on both the original and upgraded routes.
    reproducesWhen = (steps) => steps.includes("/user/show/1");
    const upgradeRun = recorder(undefined, { runId: "run-upgrade" });
    expect(await upgradeRun.recordWith(first, async () => true)).toEqual(["BMA-0001"]);
    expect(upgradeRun.findings[0]?.status).toBe("suspected");
    expect(await upgradeRun.recordWith(second, async () => true)).toEqual(["BMA-0001"]);
    expect(upgradeRun.findings[0]?.status).toBe("confirmed");
    expect(upgradeRun.findings[0]?.signature).toBe(second.signature);
    expect(upgradeRun.findings[0]?.occurrences).toEqual(["/"]);
    expect(await upgradeRun.recordWith(first, async () => true)).toEqual(["BMA-0001"]);
    expect(await upgradeRun.recordWith({ ...second, sharedSignature: undefined }, async () => true)).toEqual(["BMA-0001"]);
    expect(upgradeRun.findings).toHaveLength(1);
  });

  it("redacts token-bearing rateLimitedRequests and excludes 429 document loads from the coverage floor", () => {
    const fakeSession = {
      rateLimitedRequests: new Set(["GET /api/keys/sk-abcdefgh12345678/usage", "GET /api/tasks"]),
    } as unknown as BrowserSession;
    const cfg: TestConfig = {
      targetUrl: "http://app.test/",
      origin: "http://app.test",
      maxPages: 10,
      maxActions: 10,
      maxDepth: 3,
      timeoutMs: 60_000,
      viewport: "desktop",
      outDir,
      headed: false,
      allowWrites: true,
      verbose: false,
      json: false,
      runId: "run-429-floor",
    };
    const run = new Recorder({ session: fakeSession, config: cfg, output: silent });
    run.interactions = 20;
    for (const p of ["/", "/dashboard", "/projects", "/settings"]) run.addPage(loadedPage(p));
    run.addPage({ ...loadedPage("/billing"), status: 429, interactions: 0 });
    const summary = run.summary();
    expect(summary.rateLimitedRequests).toEqual(["GET /api/keys/[redacted]/usage", "GET /api/tasks"]);
    expect(summary.pages).toBe(4);
    expect(summary.score.value).toBeNull();
  });

  it("returns the canonical merged page record, separates crawled link evidence from agent pages, clears stale 429s, and redacts persisted page URLs", () => {
    const run = recorder(undefined, { runId: "run-merge-page" });
    const first = run.addPage(
      {
        ...loadedPage("/dashboard"),
        title: "",
        status: 429,
        interactions: 2,
        findingIds: ["BMA-0001"],
      },
      { crawled: false },
    );
    expect(run.hasCrawledPage("http://app.test/dashboard")).toBe(false);

    const merged = run.addPage({
      ...loadedPage("/dashboard/"),
      title: "Dashboard",
      status: 200,
      links: ["http://app.test/settings"],
      interactions: 3,
      findingIds: ["BMA-0001", "BMA-0002"],
    });
    expect(merged).toBe(first);
    expect(run.hasCrawledPage("http://app.test/dashboard")).toBe(true);
    // Mutations on the returned canonical record (as explore.ts performs after onPage) persist in recorder.pages.
    merged.interactions += 4;
    // A subsequent loadable visit with empty links/controls replaces stale arrays rather than retaining old links.
    const cleared = run.addPage({
      ...loadedPage("/dashboard"),
      title: "Dashboard",
      status: 200,
      links: [],
      buttons: [],
      forms: [],
      selects: [],
      interactions: 0,
    });
    expect(cleared).toBe(first);
    expect(cleared.links).toEqual([]);
    // Restore expected link assertion via a fresh visit with /settings.
    run.addPage({
      ...loadedPage("/dashboard"),
      title: "Dashboard",
      status: 200,
      links: ["http://app.test/settings"],
      interactions: 0,
    });

    // Redirected records and other viewports are excluded from pageFor(url, "desktop").
    run.addPage({ ...loadedPage("/"), redirectedTo: "http://app.test/login" });
    expect(run.pageFor("http://app.test/")).toBeUndefined();
    run.addPage({ ...loadedPage("/"), viewport: "mobile" });
    expect(run.pageFor("http://app.test/", "desktop")).toBeUndefined();
    const rootDesktop = run.addPage(loadedPage("/"));
    expect(run.pageFor("http://app.test/", "desktop")).toBe(rootDesktop);

    // Secret query parameters on page records are redacted at persistence boundaries while canonical URLs stay intact internally.
    run.addPage({ ...loadedPage("/callback?code=topsecret123&token=tok999"), source: "http://app.test/login?secret=s1" }, { crawled: false });
    const file = run.persist();
    const persistedCallback = file.pages.find((page) => page.url.includes("/callback"));
    expect(persistedCallback?.url).toBe("http://app.test/callback?code=[redacted]&token=[redacted]");
    expect(persistedCallback?.source).toBe("http://app.test/login?secret=[redacted]");
    expect(readFileSync(path.join(run.dir, "findings.json"), "utf8")).not.toContain("topsecret123");
    expect(readFileSync(path.join(run.dir, "index.html"), "utf8")).not.toContain("topsecret123");

    expect(run.pages.filter((page) => page.route === "/dashboard")).toHaveLength(1);
    expect(run.pages[0]).toMatchObject({
      title: "Dashboard",
      status: 200,
      links: ["http://app.test/settings"],
      interactions: 9,
      findingIds: ["BMA-0001", "BMA-0002"],
    });
    expect(run.pages.filter((page) => page.route === "/")).toHaveLength(3);
    expect(run.summary().pages).toBe(3);
  });

  it("does not upgrade a suspected finding during reverify when belongsTo resolves to a different owner", async () => {
    const run = recorder();
    reproducesWhen = () => true;
    const [knownId] = await run.recordWith(statsCandidate("/dashboard", ["open dashboard"]), verify);

    reproducesWhen = () => false;
    const hypothesis: Candidate = {
      ...statsCandidate("/workspace", ["step 1"]),
      title: "Pre-existing text claim",
      signature: "agent:/workspace:pre-existing text claim",
    };
    const [suspectedId] = await run.recordWith(hypothesis, verify);
    expect(run.findings.find((finding) => finding.id === suspectedId)?.status).toBe("suspected");

    // Retry with different steps where replay matches the known detector finding via belongsTo.
    reproducesWhen = () => true;
    const retryIds = await run.recordWith(
      { ...hypothesis, steps: [{ kind: "click", description: "step 2" }] },
      verify,
      { belongsTo: () => ({ id: knownId }) },
    );

    expect(retryIds).toEqual([knownId]);
    expect(run.findings.find((finding) => finding.id === suspectedId)?.status).toBe("suspected");
    expect(run.findings.find((finding) => finding.id === knownId)?.occurrences).toContain("/workspace");
  });

  it("stops fallback suffix attempts when the run aborts mid-replay", async () => {
    const controller = new AbortController();
    const run = new Recorder({
      session: {} as BrowserSession,
      config: {
        targetUrl: "http://app.test/",
        origin: "http://app.test",
        maxPages: 10,
        maxActions: 10,
        maxDepth: 3,
        timeoutMs: 60_000,
        viewport: "desktop",
        outDir,
        headed: false,
        allowWrites: false,
        verbose: false,
        json: false,
        footer: true,
        ignore: [],
      },
      output: silent,
      signal: controller.signal,
    });
    let calls = 0;
    failedStepWhen = () => {
      calls += 1;
      if (calls === 2) controller.abort();
      return 1;
    };
    const steps: Candidate["steps"] = [
      { kind: "navigate", url: "http://app.test/a", description: "/a" },
      { kind: "click", locator: { css: "#setup" }, description: 'click "Setup"' },
      { kind: "navigate", url: "http://app.test/b", description: "/b" },
      { kind: "click", locator: { css: "#go1" }, description: 'click "Go 1"' },
      { kind: "navigate", url: "http://app.test/c", description: "/c" },
      { kind: "click", locator: { css: "#go2" }, description: 'click "Go 2"' },
    ];
    await run.recordWith(
      { ...statsCandidate("/c", []), steps, signature: "agent:/c:aborted-fallback" },
      verify,
      { storageState: { cookies: [], origins: [] }, fallbackOnCannotReplay: true },
    );
    // Only the two primary attempts ran; abort stopped all fallback suffix attempts.
    expect(replays).toHaveLength(2);
    expect(run.findings[0]?.steps).toHaveLength(6);
    expect(run.findings[0]?.reproduction.note).toMatch(/^Could not replay the steps/);
  });

  it("caps fallback suffix replays at MAX_FALLBACK_SUFFIXES", async () => {
    const run = recorder();
    failedStepWhen = (steps) => (steps.startsWith("/a >") ? 1 : undefined);
    reproducesWhen = () => false;
    const steps: Candidate["steps"] = [
      { kind: "navigate", url: "http://app.test/a", description: "/a" },
      { kind: "fill", locator: { css: "#org" }, value: "Acme", description: "fill Org" },
      { kind: "navigate", url: "http://app.test/b", description: "/b" },
      { kind: "click", locator: { css: "#b" }, description: 'click "B"' },
      { kind: "navigate", url: "http://app.test/c", description: "/c" },
      { kind: "click", locator: { css: "#c" }, description: 'click "C"' },
      { kind: "navigate", url: "http://app.test/d", description: "/d" },
      { kind: "click", locator: { css: "#d" }, description: 'click "D"' },
      { kind: "navigate", url: "http://app.test/e", description: "/e" },
      { kind: "click", locator: { css: "#e" }, description: 'click "E"' },
      { kind: "navigate", url: "http://app.test/f", description: "/f" },
      { kind: "click", locator: { css: "#f" }, description: 'click "F"' },
    ];
    await run.recordWith(
      { ...statsCandidate("/f", []), steps, signature: "agent:/f:capped-fallbacks" },
      verify,
      { storageState: { cookies: [], origins: [] }, fallbackOnCannotReplay: true },
    );
    // 2 primary attempts + MAX_FALLBACK_SUFFIXES stateOnly attempts (shortest-first: /f, /e, /d).
    expect(replays).toHaveLength(2 + MAX_FALLBACK_SUFFIXES);
    expect(replays.slice(2).map((entry) => entry.steps.split(" > ")[0])).toEqual(["/f", "/e", "/d"]);
    expect(run.findings[0]?.status).toBe("suspected");
    expect(run.findings[0]?.steps).toHaveLength(steps.length);
    expect(run.findings[0]?.reproduction.note).toMatch(/^Could not replay the steps/);
  });

  it("tries non-input prefixes without state first, falls back to stored state, and continues from shortest suffix to longer suffix", async () => {
    // 1) Click-only prefix succeeds in a fresh context without storageState.
    const freshRun = recorder();
    failedStepWhen = (steps) => (steps.startsWith("/a >") ? 1 : undefined);
    reproducesWhen = (steps, withState) => steps === '/b > click "B"' && !withState;
    const twoPageSteps: Candidate["steps"] = [
      { kind: "navigate", url: "http://app.test/a", description: "/a" },
      { kind: "click", locator: { css: "#banner" }, description: 'click "Dismiss"' },
      { kind: "navigate", url: "http://app.test/b", description: "/b" },
      { kind: "click", locator: { css: "#b" }, description: 'click "B"' },
    ];
    await freshRun.recordWith(
      { ...statsCandidate("/b", []), steps: twoPageSteps, signature: "agent:/b:fresh-non-input" },
      verify,
      { storageState: { cookies: [], origins: [] }, fallbackOnCannotReplay: true },
    );
    expect(freshRun.findings[0]?.status).toBe("confirmed");
    expect(freshRun.findings[0]?.steps.map((step) => step.description)).toEqual(["/b", 'click "B"']);
    expect(replays).toHaveLength(3);
    expect(replays[2]?.withState).toBeUndefined();

    // 2) Click-only prefix where shortest suffix fails both contexts and longer suffix confirms with storageState.
    replays.length = 0;
    const multiRun = recorder();
    const threePageSteps: Candidate["steps"] = [
      { kind: "navigate", url: "http://app.test/a", description: "/a" },
      { kind: "click", locator: { css: "#banner" }, description: 'click "Dismiss"' },
      { kind: "navigate", url: "http://app.test/b", description: "/b" },
      { kind: "click", locator: { css: "#b" }, description: 'click "B"' },
      { kind: "navigate", url: "http://app.test/c", description: "/c" },
      { kind: "click", locator: { css: "#c" }, description: 'click "C"' },
    ];
    failedStepWhen = (steps) => (steps.startsWith("/a >") ? 1 : undefined);
    reproducesWhen = (steps, withState) => steps.startsWith("/b >") && withState;
    await multiRun.recordWith(
      { ...statsCandidate("/c", []), steps: threePageSteps, signature: "agent:/c:longer-suffix-with-state" },
      verify,
      { storageState: { cookies: [], origins: [] }, fallbackOnCannotReplay: true },
    );
    expect(multiRun.findings[0]?.status).toBe("confirmed");
    expect(multiRun.findings[0]?.steps.map((step) => step.description)).toEqual(["/b", 'click "B"', "/c", 'click "C"']);
    expect(multiRun.findings[0]?.reproduction.note).toContain("Earlier session steps before this page could not replay");
    // 2 primary + 2 on shortest (/c fresh + state) + 2 on longer (/b fresh + state).
    expect(replays).toHaveLength(6);
    expect(replays[5]?.withState).toBe(true);
  });

  it("skips automatic fallback when the fresh context replayed past setup and failed on the final step", async () => {
    const run = recorder();
    failedStepWhen = (_steps, withState) => (withState ? 1 : 3);
    reproducesWhen = () => false;
    const steps: Candidate["steps"] = [
      { kind: "navigate", url: "http://app.test/signup", description: "/signup" },
      { kind: "fill", locator: { css: "#email" }, value: "ada@example.com", description: "fill Email" },
      { kind: "navigate", url: "http://app.test/projects/2", description: "/projects/2" },
      { kind: "click", locator: { css: "#activity" }, description: 'click "Activity"' },
    ];
    await run.recordWith(
      { ...statsCandidate("/projects/2", []), steps, signature: "agent:/projects/2:mixed-failure-indices" },
      verify,
      { storageState: { cookies: [], origins: [] }, fallbackOnCannotReplay: true },
    );
    // Math.max(3, 1) = 3 leaves no navigable suffix after the latest failure, so only the 2 primary attempts run.
    expect(replays).toHaveLength(2);
    expect(run.findings[0]?.status).toBe("suspected");
    expect(run.findings[0]?.steps).toHaveLength(4);
    expect(run.findings[0]?.reproduction.note).toMatch(/^Could not replay the steps/);
  });
});
