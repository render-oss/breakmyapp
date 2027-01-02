import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunResult } from "../../src/core/run.js";
import { verifyFinding } from "../../src/findings/verify.js";
import { runAgainst } from "../helpers/run.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * The bugs that look like what /workspace of the healthy fixture does right: an export whose file is
 * an error answer, a link that is refused however fresh it is, a text input for an email address that
 * takes anything, one that saves it and shows the form again, and a card whose cover swallows the tap. `fixed` makes the cover open its link and the export work.
 */
let fixed = false;
/** Each load signs its link anew, and the server refuses them all. */
let loads = 0;
/** Requests to sign out or delete. Nothing may ever send one, whatever lies over a link. */
const harm: string[] = [];

/** The address /sender keeps. It saves any text, and answers with the form, not with a redirect. */
let sender = "tasks@example.com";
const senderPage = () =>
  `<h1>Sender</h1><form method="post" action="/sender"><label for="sender">Sender email</label><input id="sender" name="sender" type="text" value="${sender.replaceAll('"', "&quot;")}"><button type="submit">Save</button></form>`;

const counter = `<script>fetch("/views", { method: "POST" })</script>`;
/** A card whose link lies under a cover that opens it when tapped, or does `tap` instead. */
const card = (href: string, name: string, tap = `location.href='${href}'`, style = "position:relative", icon = "") =>
  `<div style="${style};padding:20px"><a href="${href}">${name}</a><div class="absolute inset-0" style="position:absolute;inset:0" onclick="${tap}">${icon}</div></div>`;
/** A menu that works once its script has loaded, which is after the page has. */
const menu = `<header><nav style="display:none"><a href="/pricing">Pricing page</a></nav><button id="menu" aria-label="Open menu">=</button><nav id="drawer" hidden><a href="/pricing">Pricing page</a></nav></header><script async src="/menu.js"></script>`;
/**
 * A link shown on the first visit only, so the others move up by one on the next load. Two links of
 * one name, the second under a cover that swallows the tap. Then a card that works and
 * lies under a bar at the bottom of the screen until it is scrolled: the bar signs out in the page, as
 * does the icon over the last card.
 */
const feed = () =>
  `<h1>Feed</h1><p id="tour"></p><script>if (!localStorage.getItem("seen")) { localStorage.setItem("seen", "1"); document.getElementById("tour").innerHTML = '<a href="/first">Take the tour</a>'; }</script>${card("/first", "View")}${card("/pricing", "View", fixed ? undefined : "")}<p><a href="/pricing">Help</a></p>
${card("/first", "Board", undefined, "position:absolute;top:780px")}${card("/profile", "Account", "localStorage.setItem('out','1')", "position:absolute;top:400px", '<img alt="Log out" width="60" height="30">')}<div style="height:2000px"></div>
<div style="position:fixed;left:0;right:0;bottom:0;height:90px;background:#eee"><button style="width:100%;height:90px" onclick="localStorage.setItem('out','1')">Log out</button></div>
<script>if (localStorage.getItem("out")) fetch("/signed-out");</script>`;
/**
 * Three cards under covers of one class: the first opens its link, the second swallows the tap, and
 * the third, with no words, deletes and signs out. The form sends each address and keeps it typed.
 */
const cards = (guest = "") =>
  `${menu}<h1>Cards</h1><p><a href="/tracked">Tracked</a> <a href="/feed">Feed</a></p>
${card("/first", "First card")}${card("/pricing", "Pricing", "")}${card("/profile", "Profile", "fetch('/profile',{method:'DELETE'});fetch('/auth/log-out');location.href='/logout'")}
<form method="post" action="/cards"><label for="guest">Guest email</label><input id="guest" name="guest" type="text" value="${guest.replaceAll('"', "&quot;")}"><button type="submit">Send</button></form>`;

function startApp(): Promise<Server> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://lookalikes.test");
    const html = (status: number, body: string) => {
      // A policy like this one stops a script in the page from reading the form again.
      response.writeHead(status, { "content-type": "text/html; charset=utf-8", "content-security-policy": "connect-src 'self'; form-action 'self'".replace("'self'", url.pathname === "/sender" ? "'none'" : "'self'") });
      response.end(`<!doctype html><html lang="en"><title>Tasks</title><meta name="viewport" content="width=device-width">${body}</html>`);
    };
    if (["/logout", "/auth/log-out", "/signed-out"].includes(url.pathname) || request.method === "DELETE") harm.push(`${request.method} ${url.pathname}`);
    if (request.method === "POST") {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      return void request.on("end", () => {
        if (url.pathname === "/cards") return html(200, cards(new URLSearchParams(body).get("guest") ?? ""));
        if (url.pathname !== "/sender") return html(200, "<h1>Invited</h1>");
        sender = new URLSearchParams(body).get("sender") ?? "";
        html(200, senderPage());
      });
    }
    if (url.pathname === "/sender") return html(200, senderPage());
    if (url.pathname === "/export.csv") {
      response.writeHead(fixed ? 200 : 500, { "content-type": "text/csv", "content-disposition": "attachment; filename=tasks.csv" });
      return void response.end("error");
    }
    if (url.pathname === "/audit") return html(403, "<h1>Forbidden</h1>");
    if (url.pathname === "/cards") return html(200, cards());
    if (url.pathname === "/feed") return html(200, feed());
    if (url.pathname === "/menu.js") {
      const script = `document.getElementById("menu").addEventListener("click", () => { document.getElementById("drawer").hidden = false; })`;
      return void setTimeout(() => response.writeHead(200, { "content-type": "text/javascript" }).end(script), 400);
    }
    // Both write as they load, as a page-view counter does.
    if (url.pathname === "/first") return html(200, `<h1>First</h1>${counter}`);
    if (url.pathname === "/tracked") return html(200, `<h1>Tracked</h1><a href="/gone">Old page</a>${counter}`);
    if (url.pathname === "/pricing" || url.pathname === "/profile") return html(200, "<h1>Details</h1>");
    if (url.pathname === "/launch") return html(200, "<h1>Plan the launch</h1>");
    if (url.pathname !== "/") return html(404, "<h1>Not found</h1>");
    loads += 1;
    html(
      200,
      `<h1>Tasks</h1><p><a href="/export.csv">Export tasks</a></p><p><a href="/audit?key=${loads}">Audit log</a></p><p><a href="/sender">Sender</a> <a href="/cards">Cards</a></p>
<form method="post" action="/invite"><label for="who">Email</label><input id="who" name="email" type="text"><button type="submit">Invite</button></form>
<div style="position:relative;padding:20px"><a href="/logout">Log out</a><span class="veil" style="position:absolute;inset:0" onclick="location.href='/logout'"></span></div>
<div id="card" style="position:relative;padding:20px"><a href="/launch">Plan the launch</a><span class="shade" style="position:absolute;inset:0"></span></div>
${fixed ? `<script>document.querySelector(".shade").addEventListener("click", () => { location.href = "/launch"; });</script>` : ""}`,
    );
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** Runs the exported test of a finding. The application is served by this process, so the run must not block it. */
function exportedTestPasses(result: RunResult, id: string): Promise<boolean> {
  const args = [path.join(root, "node_modules", "@playwright", "test", "cli.js"), "test", `${id}.spec.ts`];
  const options = { cwd: path.join(result.dir, "tests"), env: { ...process.env, CI: "1", NODE_PATH: path.join(root, "node_modules") }, timeout: 60_000 };
  return new Promise((resolve, reject) =>
    execFile(process.execPath, args, options, (error, stdout, stderr) => {
      if (/1 (passed|failed)/.test(stdout)) resolve(!error);
      else reject(new Error(`Playwright ran no test:\n${stdout}\n${stderr}`));
    }),
  );
}

describe("bugs that look like something that works", () => {
  let server: Server;
  let base: string;
  let result: RunResult & { log: string };

  beforeAll(async () => {
    server = await startApp();
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    result = await runAgainst(base, { viewport: "both", maxPages: 12, maxActions: 200 });
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const confirmed = (title: RegExp) => {
    const found = result.findings.filter((finding) => finding.status === "confirmed" && title.test(finding.title));
    expect(found.map((finding) => finding.title), result.findings.map((finding) => `${finding.status}: ${finding.title}`).join(" | ")).toHaveLength(1);
    return found[0]!;
  };

  it("confirms an export whose file is an error, a link that is always refused, and email inputs that take anything", () => {
    confirmed(/^\/export\.csv /);
    confirmed(/^\/audit\?key=.* returns 403/);
    confirmed(/ on \/ accepts an invalid email address/);
    confirmed(/ on \/sender accepts an invalid email address/);
    confirmed(/ on \/cards accepts an invalid email address/);
  });

  it("confirms a link whose cover swallows the tap, and sees the fix in verify and in the exported test", async () => {
    const covered = confirmed(/^"Plan the launch" on \/ cannot be tapped on mobile because span\.shade covers it/);
    expect((await verifyFinding(covered, result.dir)).status).toBe("broken");
    expect(await exportedTestPasses(result, covered.id)).toBe(false);
    fixed = true;
    expect((await verifyFinding(covered, result.dir)).status).toBe("fixed");
    expect(await exportedTestPasses(result, covered.id)).toBe(true);
  });

  it("judges each cover by its own tap, and lets no tap sign out or delete", async () => {
    confirmed(/^"Pricing" on \/cards cannot be tapped/);
    const ids = [confirmed(/^"Log out" on \/ cannot be tapped/).id, confirmed(/^"Profile" on \/cards cannot be tapped/).id, confirmed(/^"Account" on \/feed cannot be tapped/).id];
    for (const id of ids) expect(await exportedTestPasses(result, id)).toBe(false);
    expect(result.findings.filter((finding) => finding.title.startsWith('"First card"'))).toEqual([]);
    expect(harm).toEqual([]);
  });

  it("says nothing of a menu or a card that works, on a page with covered links", () => {
    const mobile = result.pages.filter((page) => page.viewport === "mobile").map((page) => page.route);
    expect(mobile).toEqual(expect.arrayContaining(["/cards", "/feed"]));
    expect(result.findings.filter((finding) => /menu|"Board"/.test(finding.title)).map((finding) => finding.title)).toEqual([]);
  });

  it("sees in the exported test that one of two links with the same name is covered", async () => {
    fixed = false;
    const view = confirmed(/^"View" on \/feed cannot be tapped/);
    expect(await exportedTestPasses(result, view.id)).toBe(false);
    fixed = true;
    expect(await exportedTestPasses(result, view.id)).toBe(true);
  });

  it("sees in verify that an export that failed now downloads", async () => {
    fixed = false;
    const failed = confirmed(/^\/export\.csv /);
    expect((await verifyFinding(failed, result.dir)).status).toBe("broken");
    fixed = true;
    expect((await verifyFinding(failed, result.dir)).status).toBe("fixed");
  });

  it("does not charge a page for what another page had blocked as it loaded", async () => {
    const readOnly = await runAgainst(`${base}cards`, { viewport: "both", maxPages: 12, allowWrites: false, verbose: true });
    expect(readOnly.findings.map((finding) => finding.title).join(" | ")).toContain("missing page");
    expect(readOnly.log).not.toContain("on a phone on /cards sent a write");
  });
});
