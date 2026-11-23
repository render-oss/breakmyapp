import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunResult } from "../../src/core/run.js";
import { BrowserSession } from "../../src/browser/session.js";
import { navigate } from "../../src/browser/actions.js";
import { runAgainst, TEST_BROWSER } from "../helpers/run.js";
import { ScriptedProvider } from "../helpers/scriptedprovider.js";

// A run without --allow-writes must send no write at all. Every way a page writes that main let
// through is here: a button that POSTs on click, a form with no method that a script submits, a
// debounced save after a choice, a POST to another origin, and a page that POSTs as it loads.
const OFFSET = Number(process.env.BMA_PORT_OFFSET ?? 0);
const APP_PORT = 4486 + OFFSET;
const API_PORT = 4487 + OFFSET;
const API = `http://127.0.0.1:${API_PORT}`;

/** The same sign-in form on every page, sent by a script: a write the run may try only once. */
const signIn = `<form id="signin"><label>Email <input type="email" name="email"></label><button>Sign in</button></form>
<p id="status"></p>
<script>
document.getElementById("signin").addEventListener("submit", (event) => {
  event.preventDefault();
  fetch("/api/login", { method: "POST", body: new FormData(event.target) })
    .then(() => { document.getElementById("status").textContent = "Signed in"; })
    .catch(() => { document.getElementById("status").textContent = "Sign in failed"; console.error("Sign in failed"); });
});
</script>`;

const home = `<!doctype html><title>Home</title><nav><a href="/other">Other</a> <a href="/tracked">Tracked</a></nav>
${signIn}
<button type="button" id="star">Star</button>
<button type="button" id="sync">Sync</button>
<p id="message"></p>
<label for="sort">Sort</label> <select id="sort"><option>Newest</option><option>Oldest</option></select>
<script>
const fail = (what) => () => console.error(what + " failed");
document.getElementById("star").addEventListener("click", () =>
  fetch("/api/star", { method: "POST" }).catch(() => { document.getElementById("message").textContent = "Could not star"; }));
document.getElementById("sync").addEventListener("click", () => fetch("${API}/api/sync", { method: "POST", body: "now" }).catch(fail("Sync")));
let timer;
document.getElementById("sort").addEventListener("change", (event) => {
  clearTimeout(timer);
  timer = setTimeout(() => fetch("/api/prefs", { method: "PATCH", body: event.target.value }).catch(fail("Saving the sort")), 400);
});
</script>`;

const other = `<!doctype html><title>Other</title><nav><a href="/">Home</a></nav>${signIn}`;
const tracked = `<!doctype html><title>Tracked</title><nav><a href="/">Home</a></nav><p id="count">Counted</p>
<button type="button" onclick="document.getElementById('count').textContent = 'Shown'">Show count</button>
<script>fetch("/api/visit", { method: "POST" }).catch(() => console.error("Counting the visit failed"));</script>`;
// Loads its data with a POST when a button asks, as a GraphQL client does; the other button needs that data.
const team = `<!doctype html><title>Team</title><p id="lead">Nothing loaded</p>
<button type="button" id="load">Load team</button> <button type="button" id="show">Show the lead</button>
<script>
let data;
document.getElementById("load").addEventListener("click", () =>
  fetch("/api/graphql", { method: "POST", body: "{ team { lead } }" }).then((response) => response.json()).then((answer) => { data = answer; }).catch(() => undefined));
document.getElementById("show").addEventListener("click", () => { document.getElementById("lead").textContent = data.team.lead; });
</script>`;
// Starts a SharedWorker, as a page that shares one connection across its tabs does, and the worker POSTs.
// A SharedWorker's requests skip context routing in every engine, so the run must not let one start.
const shared = `<!doctype html><title>Shared</title><p id="status"></p>
<script>
try {
  const worker = new SharedWorker("/shared-worker.js");
  worker.port.onmessage = (event) => { document.getElementById("status").textContent = event.data; };
  worker.port.start();
} catch {
  document.getElementById("status").textContent = "could not start";
}
</script>`;
const sharedWorker = `onconnect = (event) => {
  const port = event.ports[0];
  fetch("/api/from-shared", { method: "POST", body: "hi" }).then(() => port.postMessage("sent"), () => port.postMessage("failed"));
};`;
// Saves the plan to the server once per tab session, as it loads, when local storage has one. The
// button shows an error with a stored plan. So the failure needs the stored state, and a replay with
// that state, in a new tab, sends the save.
const setPlan = `<!doctype html><title>Plan</title><p>Plan chosen</p>
<script>localStorage.setItem("plan", "pro"); sessionStorage.setItem("synced", "1");</script>`;
const member = `<!doctype html><title>Member</title><p id="out">Ready</p><button type="button" id="plan">Show plan</button>
<script>
if (localStorage.getItem("plan") && !sessionStorage.getItem("synced")) {
  sessionStorage.setItem("synced", "1");
  fetch("/api/sync-plan", { method: "POST", body: localStorage.getItem("plan") }).catch(() => undefined);
}
document.getElementById("plan").addEventListener("click", () => {
  document.getElementById("out").textContent = localStorage.getItem("plan") ? "Could not load the plan" : "No plan";
});
</script>`;
// Sends a beacon and a keepalive fetch as the page is left.
const leave = `<!doctype html><title>Leave</title><a href="/">Home</a>
<script>addEventListener("pagehide", () => {
  navigator.sendBeacon("/api/beacon", "bye");
  fetch("/api/keepalive", { method: "POST", body: "bye", keepalive: true });
});</script>`;

const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

describe("without --allow-writes, the browser sends no write", () => {
  const received: string[] = [];
  let app: Server;
  let api: Server;

  beforeAll(async () => {
    app = createServer((req, res) => {
      if (req.method && WRITES.has(req.method)) received.push(`${req.method} ${req.url}`);
      if (req.url === "/shared-worker.js") {
        res.writeHead(200, { "content-type": "text/javascript" });
        return res.end(sharedWorker);
      }
      const page = ({ "/": home, "/other": other, "/tracked": tracked, "/leave": leave, "/team": team, "/shared": shared, "/set-plan": setPlan, "/member": member } as Record<string, string>)[req.url ?? ""];
      if (page) {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(page);
      }
      res.writeHead(req.url?.startsWith("/api/") ? 200 : 404, { "content-type": "application/json" });
      res.end(req.url === "/api/graphql" ? JSON.stringify({ team: { lead: "Ada" } }) : "{}");
    });
    api = createServer((req, res) => {
      if (req.method && WRITES.has(req.method)) received.push(`${req.method} ${API}${req.url}`);
      res.writeHead(200, { "access-control-allow-origin": "*", "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((resolve) => app.listen(APP_PORT, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => api.listen(API_PORT, "127.0.0.1", resolve));
  });

  afterAll(async () => {
    await new Promise((resolve) => app.close(resolve));
    await new Promise((resolve) => api.close(resolve));
  });

  describe("a crawl", () => {
    let result: RunResult & { log: string };

    beforeAll(async () => {
      received.length = 0;
      result = await runAgainst(`http://127.0.0.1:${APP_PORT}/`, { allowWrites: false, verbose: true, maxPages: 3 });
    });

    it("sends no write to the target or to another origin", () => {
      expect(received).toEqual([]);
      // Each kind of write was there, was blocked, and left its action or page load untested. The
      // debounced save can go out after its select's capture closed: it then counts against the next one.
      const untested = result.log.split("\n").filter((line) => line.includes("not tested:"));
      for (const write of ["POST /api/star", `POST 127.0.0.1:${API_PORT}/api/sync`, "PATCH /api/prefs", "POST /api/visit", "POST /api/login"]) {
        expect(untested.some((line) => line.includes(write))).toBe(true);
      }
    });

    it("reports nothing from what a blocked write left on the page", () => {
      // Every handler logs an error when its request fails, and the block is what failed it.
      expect(result.findings).toEqual([]);
    });

    it("counts the actions and page loads that tested nothing, and says --allow-writes would test them", () => {
      // Star, Sync, the sign-in form, and the load of /tracked; the sort's save may be its own or the next one's.
      expect(result.summary.notTested?.count).toBeGreaterThanOrEqual(4);
      expect(result.summary.notTested?.routes).toEqual(expect.arrayContaining(["/", "/tracked"]));
      expect(result.log).toMatch(/Not tested: \d+ actions or page loads sent a write that was blocked \(.*\/tracked.*\)\. --allow-writes would test them\./);
    });

    it("tries the sign-in form on every page once in the run", () => {
      expect(result.log.match(/not tested: submitting the "Sign in" form/g)).toHaveLength(1);
      expect(result.log).toMatch(/skipped the "Sign in" form on \/other: its submit sent a write that was blocked \(needs --allow-writes, and writeOrigins for a remote API\) earlier in the run/);
    });
  });

  it("sends the same writes as before with --allow-writes", async () => {
    received.length = 0;
    await runAgainst(`http://127.0.0.1:${APP_PORT}/`, { allowWrites: true, maxPages: 3 });
    expect(received).toEqual(expect.arrayContaining(["POST /api/star", `POST ${API}/api/sync`, "PATCH /api/prefs", "POST /api/visit", "POST /api/login"]));
  });

  it("tells the agent which writes an action sent and that the action tested nothing", async () => {
    received.length = 0;
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/" } }, { name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const buttons = (JSON.parse(previous[1]!.content) as { buttons: Array<{ ref: string; text: string }> }).buttons;
          return [{ name: "click_element", input: { ref: buttons.find((button) => button.text === "Star")!.ref } }];
        },
      },
    ]);
    const result = await runAgainst(`http://127.0.0.1:${APP_PORT}/`, { allowWrites: false, maxPages: 1, maxActions: 1, agent: { provider, maxSteps: 3, maxTokens: 1_000_000, maxActions: 5 } });
    const click = provider.resultData(1, 0);
    expect(click.blocked_writes).toEqual(["POST /api/star"]);
    expect(click.note).toMatch(/tested nothing/);
    expect(click.findings_recorded).toEqual([]);
    expect(received).toEqual([]);
    expect(result.summary.notTested?.count).toBeGreaterThanOrEqual(1);
  });

  it("confirms nothing from what a blocked write left on the page, even with a check the page then shows", async () => {
    received.length = 0;
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/" } }, { name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const buttons = (JSON.parse(previous[1]!.content) as { buttons: Array<{ ref: string; text: string }> }).buttons;
          return [{ name: "click_element", input: { ref: buttons.find((button) => button.text === "Star")!.ref } }];
        },
      },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "Starring says it could not star",
              impact: "wrong_information", why_expected: "A star should be saved.", basis: "convention",
              expected: "The star is saved.",
              actual: 'The page says "Could not star".',
              visible_text: "Could not star",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    const result = await runAgainst(`http://127.0.0.1:${APP_PORT}/`, { allowWrites: false, maxPages: 1, maxActions: 1, agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 } });
    // The page does say it, but only because the run blocked the save: the replay blocks it again and confirms nothing.
    expect(provider.resultData(1, 0).blocked_writes).toEqual(["POST /api/star"]);
    expect(provider.resultData(3, 0).status).toBe("not_tested");
    expect(result.findings.filter((finding) => finding.status === "confirmed")).toEqual([]);
    expect(received).toEqual([]);
  });

  it("tells the agent that an action on a page whose load sent a blocked write tested nothing", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/tracked" } }, { name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const buttons = (JSON.parse(previous[1]!.content) as { buttons: Array<{ ref: string; text: string }> }).buttons;
          return [{ name: "click_element", input: { ref: buttons.find((button) => button.text === "Show count")!.ref } }];
        },
      },
    ]);
    await runAgainst(`http://127.0.0.1:${APP_PORT}/`, { allowWrites: false, maxPages: 1, maxActions: 1, agent: { provider, maxSteps: 3, maxTokens: 1_000_000, maxActions: 5 } });
    expect(provider.resultData(0, 0).blocked_writes).toEqual(["POST /api/visit"]);
    // The click sent nothing itself; the page it acted on is what the block broke.
    const click = provider.resultData(1, 0);
    expect(click.blocked_writes).toEqual(["POST /api/visit"]);
    expect(click.note).toMatch(/load of the page it acted on/);
  });

  it("reports nothing that an action shows only because an earlier action's write was blocked", async () => {
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/team" } }, { name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const buttons = (JSON.parse(previous[1]!.content) as { buttons: Array<{ ref: string; text: string }> }).buttons;
          const ref = (text: string) => buttons.find((button) => button.text === text)!.ref;
          return [
            { name: "click_element", input: { ref: ref("Load team") } },
            { name: "click_element", input: { ref: ref("Show the lead") } },
          ];
        },
      },
    ]);
    const result = await runAgainst(`http://127.0.0.1:${APP_PORT}/`, { allowWrites: false, maxPages: 1, maxActions: 1, agent: { provider, maxSteps: 3, maxTokens: 1_000_000, maxActions: 5 } });
    expect(provider.resultData(1, 0).blocked_writes).toEqual(["POST /api/graphql"]);
    // "Show the lead" throws because the run blocked the load: its replay hits the same block, so it is not a finding, suspected or not.
    expect(result.findings.map((finding) => `${finding.status} ${finding.title}`)).toEqual([]);
    expect(result.log).toMatch(/Not tested: \d+ actions? or page loads? sent a write that was blocked \(.*\/team/);
  });

  it("lets no SharedWorker start, so none can send a write past the route", async () => {
    received.length = 0;
    const session = await BrowserSession.launch({ headed: false, viewport: "desktop", browser: TEST_BROWSER, writes: { origin: `http://127.0.0.1:${APP_PORT}`, allowWrites: false, writeOrigins: [] } });
    try {
      const ctx = await session.newContext();
      await navigate(ctx, `http://127.0.0.1:${APP_PORT}/shared`);
      // The page says what happened: the worker could not start, or its POST went out (or failed).
      await ctx.page.waitForFunction(() => document.getElementById("status")?.textContent !== "");
      expect(await ctx.page.textContent("#status")).toBe("could not start");
      // The attempt is a blocked write, so the load that made it tests nothing.
      expect(ctx.flushCapture().blockedWrites).toEqual(["SharedWorker /shared-worker.js"]);
      await ctx.close();
    } finally {
      await session.close();
    }
    expect(received).toEqual([]);
  });

  it("drops a hypothesis whose replay with the stored state sends a blocked write", async () => {
    received.length = 0;
    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/set-plan" } }, { name: "navigate_internal", input: { path: "/member" } }, { name: "list_interactive_elements", input: {} }] },
      {
        calls: (previous) => {
          const buttons = (JSON.parse(previous[2]!.content) as { buttons: Array<{ ref: string; text: string }> }).buttons;
          return [{ name: "click_element", input: { ref: buttons.find((button) => button.text === "Show plan")!.ref } }];
        },
      },
      {
        calls: [
          {
            name: "propose_bug",
            input: {
              title: "Show plan says it could not load the plan",
              impact: "wrong_information", why_expected: "A chosen plan should show.", basis: "convention",
              expected: "The plan shows.",
              actual: 'The page says "Could not load the plan".',
              visible_text: "Could not load the plan",
            },
          },
        ],
      },
      { calls: [{ name: "request_reproduction", input: { hypothesis_id: "H-1" } }] },
    ]);
    const result = await runAgainst(`http://127.0.0.1:${APP_PORT}/`, { allowWrites: false, maxPages: 1, maxActions: 1, agent: { provider, maxSteps: 5, maxTokens: 1_000_000, maxActions: 5 } });
    // The run's own tab had saved the plan already, so its actions sent nothing.
    expect(provider.resultData(0, 1).blocked_writes).toBeUndefined();
    expect(provider.resultData(1, 0).blocked_writes).toBeUndefined();
    // A fresh context has no plan, so it shows nothing; one with the run's stored state saves the plan as it loads, and that is blocked.
    expect(provider.resultData(3, 0).status).toBe("not_tested");
    expect(result.findings.map((finding) => `${finding.status} ${finding.title}`)).toEqual([]);
    expect(result.summary.notTested?.routes).toContain("/member");
    expect(received).toEqual([]);
  });

  // Chromium sends a beacon and a keepalive fetch from a page being left without routing them, so
  // the context route never sees them. README's Limitations says so. This pins it per engine.
  it("blocks the writes of a page being left, except Chromium's beacon and keepalive", async () => {
    received.length = 0;
    const session = await BrowserSession.launch({ headed: false, viewport: "desktop", browser: TEST_BROWSER, writes: { origin: `http://127.0.0.1:${APP_PORT}`, allowWrites: false, writeOrigins: [] } });
    try {
      const ctx = await session.newContext();
      await navigate(ctx, `http://127.0.0.1:${APP_PORT}/leave`);
      await navigate(ctx, `http://127.0.0.1:${APP_PORT}/`);
      // The page that was left has no load event to wait for; its writes go out as it unloads.
      // Elsewhere, navigate() has waited for the new page to load and its network to go idle, which
      // is after the old page's unload: a write that got through would be in by now.
      if (TEST_BROWSER === "chromium") await expect.poll(() => received.length, { timeout: 3_000 }).toBe(2);
      // Elsewhere the route saw both and blocked them.
      else expect((ctx.flushCapture().blockedWrites ?? []).sort()).toEqual(expect.arrayContaining(["POST /api/beacon", "POST /api/keepalive"]));
      await ctx.close();
    } finally {
      await session.close();
    }
    expect(received.sort()).toEqual(TEST_BROWSER === "chromium" ? ["POST /api/beacon", "POST /api/keepalive"] : []);
  });
});
