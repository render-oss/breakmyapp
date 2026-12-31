import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syntheticFile } from "../../src/browser/files.js";
// @ts-expect-error The benchmark is plain JavaScript without type declarations.
import { manifest, parseBugs } from "../../benchmark/bugbench/flags.mjs";
// @ts-expect-error The benchmark is plain JavaScript without type declarations.
import { runProbe } from "../../benchmark/bugbench/probe.mjs";

interface Bug {
  id: string;
  category: string;
  interaction: string;
  expect: string;
  probe: unknown[];
  assertion: { kind: string };
  match: { evidence: string[]; routes?: string[] };
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const bugs = manifest.bugs as Bug[];

async function startBugbench(bugsValue: string, port: number): Promise<{ url: string; stop(): Promise<void> }> {
  const child: ChildProcess = spawn(process.execPath, [path.join(root, "benchmark", "bugbench", "server.mjs")], {
    env: { ...process.env, BUGS: bugsValue, PORT: String(port) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("bugbench did not start")), 10_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", (code) => reject(new Error(`bugbench exited with ${code}`)));
  });
  return {
    url: `http://127.0.0.1:${port}/`,
    stop: () =>
      new Promise((resolve) => {
        child.once("exit", () => resolve());
        child.kill();
      }),
  };
}

describe("bugbench manifest", () => {
  it("lists about 30 bugs with unique IDs and known categories and interactions", () => {
    expect(bugs.length).toBeGreaterThanOrEqual(28);
    expect(new Set(bugs.map((bug) => bug.id)).size).toBe(bugs.length);
    for (const bug of bugs) {
      expect(manifest.categories, bug.id).toContain(bug.category);
      expect(manifest.interactions, bug.id).toContain(bug.interaction);
      expect(["crawler", "agent", "phase3"], bug.id).toContain(bug.expect);
      expect(bug.match.evidence.length, bug.id).toBeGreaterThan(0);
      for (const pattern of bug.match.evidence) expect(() => new RegExp(pattern, "i"), bug.id).not.toThrow();
    }
  });

  it("parses BUGS: all, none, a list, and rejects unknown IDs", () => {
    expect(parseBugs("all").size).toBe(bugs.length);
    expect(parseBugs("").size).toBe(0);
    expect([...parseBugs("terms-link-404, export-csv-500")]).toEqual(["terms-link-404", "export-csv-500"]);
    expect(() => parseBugs("terms-link-404,no-such-bug")).toThrow(/no-such-bug/);
  });
});

// Each probe must prove its bug on the all-bugs build and must not on the clean build.
describe("bugbench probes", () => {
  let browser: Browser;
  let allBugs: Awaited<ReturnType<typeof startBugbench>>;
  let clean: Awaited<ReturnType<typeof startBugbench>>;

  beforeAll(async () => {
    [allBugs, clean] = await Promise.all([startBugbench("all", 4621), startBugbench("", 4622)]);
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
    await Promise.all([allBugs?.stop(), clean?.stop()]);
  });

  for (const bug of bugs) {
    it(`${bug.id}: the assertion holds with the bug on and fails with it off`, async () => {
      const [on, off] = await Promise.all([runProbe(browser, allBugs.url, bug), runProbe(browser, clean.url, bug)]);
      expect(on.holds, `all bugs: ${on.detail}`).toBe(true);
      expect(off.holds, `clean: ${off.detail}`).toBe(false);
    });
  }

  it("keeps signup plan selection, signed-in plan switching, entity escaping, rename title, and avatar persistence working on clean", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      const email = `clean-${Date.now()}@example.com`;
      await page.goto(new URL("/pricing", clean.url).toString());
      expect(await page.locator(".plans").innerText()).not.toContain("3 projects");

      await page.locator("#cta-team").click();
      expect(page.url()).toContain("/signup?plan=team");
      await page.locator("#name").fill("Clean Check");
      await page.locator("#email").fill(email);
      await page.locator("#password").fill("Passw0rd!Clean");
      await Promise.all([page.waitForURL("**/dashboard"), page.locator("#signup-submit").click()]);

      await page.locator("#avatar").hover();
      await expect.poll(() => page.locator("#user-menu").innerText()).toContain("Team plan");

      await page.locator("#new-project-name").fill("R&amp;D");
      await page.locator("#create-project").click();
      await expect.poll(() => page.locator("#projects").innerText()).toContain("R&amp;D");

      await page.locator("#projects a", { hasText: "R&amp;D" }).click();
      await page.locator("#rename-input").fill("Platform &amp; Ops");
      await page.locator("#rename-submit").click();
      await expect.poll(() => page.locator("#rename-result").innerText()).toBe("Saved.");
      expect(await page.locator("#project-name").innerText()).toBe("Platform &amp; Ops");
      expect(await page.title()).toBe("Platform &amp; Ops · Bugbench Tasks");

      await page.goto(new URL("/settings", clean.url).toString());
      await page.locator("#avatar-file").setInputFiles(syntheticFile("image"));
      await page.locator("#upload-avatar").click();
      await expect.poll(() => page.locator("#avatar-result").innerText()).toBe("Avatar updated.");
      expect(await page.locator("#avatar img").getAttribute("src")).toMatch(/^data:image\/png;base64,/);

      await page.goto(clean.url);
      expect(await page.locator("#avatar img").getAttribute("src")).toMatch(/^data:image\/png;base64,/);
      await page.locator("#avatar").hover();
      await expect.poll(() => page.locator("#user-menu").innerText()).toContain("Team plan");

      // Signed-in plan switching updates the active account in place instead of opening /signup.
      expect(await page.locator("#trial-bar").innerText()).toContain("Current plan: Team.");
      await Promise.all([page.waitForURL("**/pricing"), page.locator("#trial-bar a").click()]);
      expect(await page.locator("#cta-team").isDisabled()).toBe(true);
      expect(await page.locator("#cta-team").innerText()).toBe("Current plan");

      await page.locator("#cta-free").click();
      await expect.poll(() => page.locator("#plan-result").innerText()).toBe("Switched to the Free plan.");
      expect(await page.locator("#trial-bar").innerText()).toContain("Your free trial ends in 12 days.");

      await page.locator("#cta-pro").click();
      await expect.poll(() => page.locator("#plan-result").innerText()).toBe("Switched to the Pro plan.");
      expect(new URL(page.url()).pathname).toBe("/pricing");
      expect(await page.locator("#trial-bar").innerText()).toContain("Current plan: Pro.");
      await page.locator("#avatar").hover();
      await expect.poll(() => page.locator("#user-menu").innerText()).toContain(`${email} · Pro plan`);

      await page.goto(new URL("/dashboard", clean.url).toString());
      expect(await page.locator("#projects").innerText()).toContain("Platform &amp; Ops");
      await page.locator("#avatar").hover();
      await expect.poll(() => page.locator("#user-menu").innerText()).toContain(`${email} · Pro plan`);

      await page.goto(new URL("/pricing", clean.url).toString());
      await Promise.all([page.waitForURL("**/signup"), page.locator("#new-account-link").click()]);
      expect(await page.locator("h1").innerText()).toBe("Create another account");
      expect(await page.locator("main").innerText()).toContain(`You are signed in as ${email}.`);

      // Plan API validation rejects invalid or prototype-inherited names and does not accept POST.
      const invalidPlan = await page.request.put(new URL("/api/plan", clean.url).toString(), { data: { plan: "constructor" } });
      expect(invalidPlan.status()).toBe(400);
      const unknownPlan = await page.request.put(new URL("/api/plan", clean.url).toString(), { data: { plan: "enterprise" } });
      expect(unknownPlan.status()).toBe(400);
      const postPlan = await page.request.post(new URL("/api/plan", clean.url).toString(), { data: { plan: "pro" } });
      expect(postPlan.status()).toBe(404);
      const guestPlan = await fetch(new URL("/api/plan", clean.url), {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plan: "pro" }),
      });
      expect(guestPlan.status).toBe(401);
    } finally {
      await context.close();
    }
  });

  it("keeps an earlier session valid when duplicate invalid-email signups run on all-bugs", async () => {
    const first = await fetch(new URL("/api/signup", allBugs.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "First User", email: "not-an-email", password: "Passw0rd!First" }),
    });
    expect(first.status).toBe(201);
    const cookie = first.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toContain("bb_session=");

    const second = await fetch(new URL("/api/signup", allBugs.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Second User", email: "not-an-email", password: "Passw0rd!Second" }),
    });
    expect(second.status).toBe(201);

    const dashboard = await fetch(new URL("/dashboard", allBugs.url), {
      headers: { cookie: cookie ?? "" },
      redirect: "manual",
    });
    expect(dashboard.status).toBe(200);
    expect(await dashboard.text()).toContain("First User");
  });
});
