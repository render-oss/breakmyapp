import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunResult } from "../../src/core/run.js";
import { verifyFinding } from "../../src/findings/verify.js";
import { runAgainst } from "../helpers/run.js";

const readBody = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => resolve(body));
  });

const esc = (text: string) =>
  text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);

describe("form and dialog checks against the application's API on another origin", () => {
  const servers: Server[] = [];
  const sseResponses = new Set<ServerResponse>();
  let appOrigin = "";
  let apiOrigin = "";
  let apiHost = "";
  let fixed = false;
  let result: RunResult & { log: string };

  beforeAll(async () => {
    const accounts = new Set<string>();
    let settingsName = "Ada";
    let nextTaskId = 1;
    let tasksVersion = 0;
    let inFlightTaskPosts = 0;
    let releaseFirstTaskPost: (() => void) | undefined;
    let tasks: Array<{ id: number; title: string; due: string }> = [];
    let lockedItems: Array<{ id: number; label: string }> = [];

    const layout = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>
<nav><a href="/">Home</a> <a href="/signup">Sign up</a> <a href="/tasks">Tasks</a> <a href="/settings">Settings</a> <a href="/gql">GraphQL</a> <a href="/cors-blocked">Locked</a> <a href="/spa-auth">Workspace</a></nav>
<main>${body}</main></body></html>`;

    const appServer = createServer((req, res) => {
      const path = new URL(req.url ?? "/", appOrigin).pathname;
      if (path === "/spa-events") {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
        res.write(": connected\n\n");
        sseResponses.add(res);
        req.on("close", () => sseResponses.delete(res));
        return;
      }
      if (path === "/spa-chunk.js") {
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
          res.end(`document.querySelector("main").innerHTML = '<h1>Workspace</h1><a href="/spa-report">Workspace report</a>';`);
        }, 350);
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if (path === "/") {
        return res.end(
          layout(
            "Home",
            `<h1>Home</h1><button type="button" id="clear-cache">Clear cache</button>
<script>
document.getElementById("clear-cache").addEventListener("click", () => {
  const ok = confirm("Clear the cache?");
  if (${fixed ? "ok" : "ok || true"}) {
    fetch("${apiOrigin}/cache/clear", { method: "POST", headers: { "content-type": "text/plain" }, body: "1" }).catch(() => {});
  }
});
</script>`,
          ),
        );
      }
      if (path === "/signup") {
        return res.end(
          layout(
            "Sign up",
            `<h1>Join</h1>
<form id="signup-form" aria-label="Create account">
  <label for="name">Name</label><input id="name" name="name" type="text" required>
  <label for="email">Email</label><input id="email" name="email" type="email" required>
  <label for="password">Password</label><input id="password" name="password" type="password" required>
  <button type="submit">Create account</button>
</form>
<p id="signup-error" role="alert"></p>
<form id="newsletter-form" aria-label="Newsletter" novalidate>
  <label for="sub-email">Subscriber email</label><input id="sub-email" name="email" type="text">
  <button type="submit">Subscribe</button>
</form>
<p id="sub-msg"></p>
<script>
document.querySelector('#signup-form button[type="submit"]').addEventListener("click", () => {
  if (!document.getElementById("signup-form").checkValidity()) {
    fetch("${apiOrigin}/heartbeat", { method: "POST", headers: { "content-type": "application/json" }, body: '{"ping":1}' }).catch(() => {});
  }
});
document.getElementById("signup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = document.getElementById("signup-error");
  err.textContent = "";
  const body = {
    name: document.getElementById("name").value,
    email: document.getElementById("email").value,
    password: document.getElementById("password").value,
  };
  const r = await fetch("${apiOrigin}/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) err.textContent = data.error || "Failed";
});
document.getElementById("newsletter-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = document.getElementById("sub-email").value;
  const r = await fetch("${apiOrigin}/newsletter", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  document.getElementById("sub-msg").textContent = r.ok ? "Subscribed" : "Invalid email";
});
</script>`,
          ),
        );
      }
      if (path === "/tasks") {
        return res.end(
          layout(
            "Tasks",
            `<h1>Tasks</h1>
<form id="task-form" aria-label="Add task">
  <label for="title">Title</label><input id="title" name="title" type="text" required>
  <label for="due">Due date</label><input id="due" name="due_date" type="text">
  <button type="submit">Add task</button>
</form>
<ul id="task-list">${tasks.map((t) => `<li class="task-row"><span>${esc(t.title)}</span> <span>${esc(t.due)}</span> <button type="button" data-id="${t.id}">Delete</button></li>`).join("")}</ul>
<script>
let renderedTaskVersion = ${tasksVersion};
async function renderTasks(list, version) {
  if (typeof version === "number") {
    if (version < renderedTaskVersion) return;
    renderedTaskVersion = version;
  }
  const ul = document.getElementById("task-list");
  ul.innerHTML = list.map((t) => '<li class="task-row"><span>' + t.title.replace(/&/g, "&amp;").replace(/</g, "&lt;") + '</span> <span>' + t.due + '</span> <button type="button" data-id="' + t.id + '">Delete</button></li>').join("");
}
async function addTask() {
  const title = document.getElementById("title").value;
  const due = document.getElementById("due").value;
  if (!title) return;
  const r = await fetch("${apiOrigin}/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, due }) });
  if (r.ok) {
    const data = await r.json();
    await renderTasks(data.tasks, data.version);
  }
}
document.getElementById("title").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addTask();
});
document.getElementById("task-form").addEventListener("submit", (e) => {
  e.preventDefault();
  addTask();
});
document.getElementById("task-list").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-id]");
  if (!btn) return;
  if (!confirm("Delete task?")) return;
  const r = await fetch("${apiOrigin}/tasks/" + btn.getAttribute("data-id"), { method: "DELETE" });
  if (r.ok) {
    const data = await r.json();
    await renderTasks(data.tasks, data.version);
  }
});
</script>`,
          ),
        );
      }
      if (path === "/settings") {
        return res.end(
          layout(
            "Settings",
            `<h1>Settings</h1>
<form id="settings-form" aria-label="Profile settings">
  <label for="display">Display name</label><input id="display" name="display" type="text" value="${esc(settingsName)}" required>
  <button type="submit">Save</button>
</form>
<p id="settings-status"></p>
<script>
document.getElementById("settings-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const display = document.getElementById("display").value;
  const r = await fetch("${apiOrigin}/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ display }) });
  if (r.ok) document.getElementById("settings-status").textContent = "Saved.";
});
</script>`,
          ),
        );
      }
      if (path === "/gql") {
        return res.end(
          layout(
            "GraphQL",
            `<h1>Invite</h1>
<form id="gql-form" aria-label="Invite teammate" novalidate>
  <label for="invite-email">Email</label><input id="invite-email" name="email" type="text">
  <button type="submit">Send invite</button>
</form>
<p id="gql-alert" role="alert"></p>
<script>
document.getElementById("gql-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = document.getElementById("invite-email").value;
  await fetch("${apiOrigin}/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "query Team { team { id } }" }),
  });
  const r = await fetch("${apiOrigin}/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "mutation Invite($email: String!) { invite(email: $email) { ok } }", variables: { email } }),
  });
  const payload = await r.json();
  document.getElementById("gql-alert").textContent = payload.errors ? payload.errors[0].message : "";
});
</script>`,
          ),
        );
      }
      if (path === "/cors-blocked") {
        return res.end(
          layout(
            "Locked",
            `<h1>Locked settings</h1>
<form id="locked-form" aria-label="Locked settings">
  <label for="locked-name">Nickname</label><input id="locked-name" name="nickname" type="text" value="Grace">
  <label for="locked-date">Reminder date</label><input id="locked-date" name="due_date" type="text" value="2026-04-01">
  <button type="submit">Save</button>
</form>
<form id="locked-item-form" aria-label="Add note">
  <label for="locked-item">Note</label><input id="locked-item" name="note" type="text" required>
  <button type="submit">Add note</button>
</form>
<ul id="locked-list">${lockedItems.map((item) => `<li class="note-row"><span>${esc(item.label)}</span> <button type="button" data-id="${item.id}">Delete</button></li>`).join("")}</ul>
<script>
document.getElementById("locked-form").addEventListener("submit", (e) => {
  e.preventDefault();
  fetch("${apiOrigin}/locked-settings", { method: "POST", headers: { "content-type": "text/plain" }, body: "x" }).catch(() => {});
});
function renderLocked(list) {
  document.getElementById("locked-list").innerHTML = list.map((item) => '<li class="note-row"><span>' + item.label.replace(/&/g, "&amp;").replace(/</g, "&lt;") + '</span> <button type="button" data-id="' + item.id + '">Delete</button></li>').join("");
}
document.getElementById("locked-item-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const label = document.getElementById("locked-item").value;
  if (!label) return;
  const r = await fetch("${apiOrigin}/locked-items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label }) });
  if (r.ok) renderLocked((await r.json()).items);
});
document.getElementById("locked-list").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-id]");
  if (!btn) return;
  fetch("${apiOrigin}/locked-items-delete", { method: "POST", headers: { "content-type": "text/plain" }, body: btn.getAttribute("data-id") }).catch(() => {});
});
</script>`,
          ),
        );
      }
      if (path === "/spa-auth") {
        return res.end(
          layout(
            "Workspace",
            `<h1>Create workspace</h1>
<form id="spa-form" aria-label="Create workspace">
  <label for="ws-name">Workspace</label><input id="ws-name" name="workspace" type="text" required>
  <button type="submit">Create workspace</button>
</form>
<script>
new EventSource("/spa-events");
document.getElementById("spa-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("ws-name").value;
  if (!name) return;
  const r = await fetch("${apiOrigin}/spa-workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
  if (r.ok) {
    history.pushState({}, "", "/spa-workspace");
    const s = document.createElement("script");
    s.src = "/spa-chunk.js";
    document.body.appendChild(s);
  }
});
</script>`,
          ),
        );
      }
      if (path === "/spa-workspace") {
        return res.end(
          layout(
            "Workspace",
            `<h1>Loading workspace</h1>
<script>
fetch("${apiOrigin}/spa-bootstrap").then(() => {
  const s = document.createElement("script");
  s.src = "/spa-chunk.js";
  document.body.appendChild(s);
}).catch(() => {});
</script>`,
          ),
        );
      }
      if (path === "/spa-report") {
        return res.end(
          layout(
            "Workspace report",
            `<h1>Workspace report</h1>
<script>
fetch("${apiOrigin}/spa-report").catch(() => {});
</script>`,
          ),
        );
      }
      res.end(layout("Home", "<h1>Home</h1>"));
    });

    const apiServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? "/", apiOrigin);
      const cors = {
        "access-control-allow-origin": appOrigin,
        "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "access-control-allow-headers": "content-type",
      };
      // /locked-settings and /locked-items-delete omit CORS headers on purpose, so the browser keeps their answers from the page.
      if (url.pathname === "/locked-settings" || url.pathname === "/locked-items-delete") {
        await readBody(req);
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true }));
      }
      if (req.method === "OPTIONS") {
        res.writeHead(204, cors);
        return res.end();
      }
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { ...cors, "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === "/mode") return json(200, { fixed });
      const raw = await readBody(req);
      if (url.pathname === "/cache/clear" && req.method === "POST") return json(200, { cleared: true });
      if (url.pathname === "/heartbeat" && req.method === "POST") return json(202, { ok: true });
      if (url.pathname === "/signup" && req.method === "POST") {
        const body = JSON.parse(raw || "{}") as { name?: string; email?: string; password?: string };
        const email = String(body.email ?? "");
        const validPattern = fixed ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/ : /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
        if (!body.name || !body.password || !validPattern.test(email)) return json(400, { error: "Please enter a valid email address." });
        if (accounts.has(email)) return json(409, { error: "That email is already registered." });
        accounts.add(email);
        return json(201, { id: accounts.size });
      }
      if (url.pathname === "/newsletter" && req.method === "POST") {
        const body = JSON.parse(raw || "{}") as { email?: string };
        if (fixed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email ?? ""))) return json(400, { error: "Invalid email" });
        return json(200, { ok: true });
      }
      if (url.pathname === "/tasks" && req.method === "POST") {
        const body = JSON.parse(raw || "{}") as { title?: string; due?: string };
        const rawDue = String(body.due ?? "").trim();
        let due = rawDue;
        if (rawDue && /^\d{4}-\d{2}-\d{2}$/.test(rawDue)) {
          const parsed = new Date(`${rawDue}T12:00:00Z`);
          const rolled = Number.isNaN(parsed.getTime()) ? rawDue : parsed.toISOString().slice(0, 10);
          if (fixed && rolled !== rawDue) return json(400, { error: "Invalid date" });
          due = rolled;
        }
        const task = { id: nextTaskId++, title: String(body.title ?? ""), due };
        tasks.push(task);
        const version = ++tasksVersion;
        const snapshot = [...tasks];
        const order = ++inFlightTaskPosts;
        try {
          if (order === 1) {
            // Hold the first of concurrent POST /tasks responses until the second flushes (with a
            // short 60 ms fallback bound for single non-concurrent button submits) so out-of-order
            // response delivery is exercised when Enter double-POSTs overlap.
            await new Promise<void>((resolve) => {
              const done = () => {
                clearTimeout(timer);
                if (releaseFirstTaskPost === done) releaseFirstTaskPost = undefined;
                resolve();
              };
              const timer = setTimeout(done, 60);
              releaseFirstTaskPost = done;
            });
            return json(201, { id: task.id, version, tasks: snapshot });
          }
          res.once("finish", () => releaseFirstTaskPost?.());
          return json(201, { id: task.id, version, tasks: snapshot });
        } finally {
          inFlightTaskPosts--;
        }
      }
      if (url.pathname.startsWith("/tasks/") && req.method === "DELETE") {
        const targetId = Number(url.pathname.slice("/tasks/".length));
        if (fixed) tasks = tasks.filter((t) => t.id !== targetId);
        else if (tasks.length > 0) tasks = tasks.slice(0, -1);
        return json(200, { version: ++tasksVersion, tasks: [...tasks] });
      }
      if (url.pathname === "/locked-items" && req.method === "POST") {
        const body = JSON.parse(raw || "{}") as { label?: string };
        const item = { id: nextTaskId++, label: String(body.label ?? "") };
        lockedItems.push(item);
        return json(201, { id: item.id, items: lockedItems });
      }
      if (url.pathname === "/settings" && req.method === "POST") {
        const body = JSON.parse(raw || "{}") as { display?: string };
        if (fixed && body.display) settingsName = String(body.display);
        return json(200, { ok: true });
      }
      if (url.pathname === "/graphql" && req.method === "POST") {
        const body = JSON.parse(raw || "{}") as { query?: string; variables?: { email?: string } };
        if (String(body.query ?? "").startsWith("query")) return json(200, { data: { team: [] } });
        const email = String(body.variables?.email ?? "");
        if (!email.includes("@")) return json(200, { data: null, errors: [{ message: "Enter a valid email address." }] });
        return json(200, { data: { invite: { ok: true } } });
      }
      if (url.pathname === "/spa-workspaces" && req.method === "POST") {
        await new Promise((resolve) => setTimeout(resolve, 450));
        return json(201, { ok: true });
      }
      if (url.pathname === "/spa-bootstrap" && req.method === "GET") {
        await new Promise((resolve) => setTimeout(resolve, 350));
        return json(200, { ok: true });
      }
      if (url.pathname === "/spa-report" && req.method === "GET") {
        return fixed ? json(200, { ok: true }) : json(500, { error: "boom" });
      }
      json(404, { error: "not found" });
    });

    servers.push(appServer, apiServer);
    await new Promise<void>((resolve) => appServer.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => apiServer.listen(0, "127.0.0.1", resolve));
    const appPort = (appServer.address() as AddressInfo).port;
    const apiPort = (apiServer.address() as AddressInfo).port;
    appOrigin = `http://127.0.0.1:${appPort}`;
    apiHost = `127.0.0.1:${apiPort}`;
    apiOrigin = `http://${apiHost}`;

    result = await runAgainst(`${appOrigin}/`, { allowWrites: true, allowDeletes: true, viewport: "desktop", maxPages: 12, maxActions: 100 });
  }, 180_000);

  afterAll(async () => {
    for (const res of sseResponses) res.end();
    sseResponses.clear();
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  });

  it("confirms cross-origin form, state, delete, and dismissed-confirm bugs, naming the API host", () => {
    const confirmed = result.findings.filter((finding) => finding.status === "confirmed");
    const titles = confirmed.map((finding) => finding.title);

    const invalidEmails = confirmed.filter((finding) => finding.signature.includes("invalid-email"));
    expect(invalidEmails).toHaveLength(1);
    const invalidEmail = invalidEmails[0];
    expect(invalidEmail?.title).toContain("on /signup accepts an invalid email address");
    expect(invalidEmail?.actual).toBe(`POST ${apiHost}/newsletter → 200`);

    expect(titles.some((title) => title.includes("refuses the valid email address") && title.includes("'"))).toBe(true);
    expect(titles.some((title) => title.includes("2026-02-30") && title.includes("2026-03-02"))).toBe(true);

    const notSaved = confirmed.find((finding) => finding.signature.includes("not-saved"));
    expect(notSaved?.description).toContain(`POST ${apiHost}/settings → 200`);

    const enterDup = confirmed.find((finding) => finding.signature.includes(":enter:"));
    expect(enterDup?.description).toContain(`POST ${apiHost}/tasks`);

    expect(confirmed.some((finding) => finding.signature.includes("delete-wrong-row"))).toBe(true);

    const dismissed = confirmed.find((finding) => finding.signature.includes(":dismissed:"));
    expect(dismissed?.title).toBe(`Dismissing "Clear the cache?" still sends POST ${apiHost}/cache/clear`);
  });

  it("discovers and confirms SPA bugs behind delayed cross-origin fetches and lazy script chunks", () => {
    const confirmed = result.findings.filter((finding) => finding.status === "confirmed");
    const spaReport = confirmed.find((finding) => finding.route === "/spa-report");
    expect(spaReport?.actual).toContain(`GET ${apiHost}/spa-report → 500`);
  });

  it("reports zero false positives on GraphQL 200 validation errors and CORS-blocked saves, and records CORS skip reasons", () => {
    expect(result.findings.filter((finding) => finding.route === "/gql")).toEqual([]);
    expect(result.findings.filter((finding) => finding.route === "/cors-blocked")).toEqual([]);
    expect(result.summary.unreadRequests).toContain(`POST ${apiHost}/locked-settings`);

    const lostSave = result.summary.checks?.find((check) => check.id === "lost-save");
    expect(lostSave?.skipped).toContainEqual({
      route: "/cors-blocked",
      reason: "CORS kept the API's answer from the page, so whether it accepted the save is unknown",
    });
    const impossibleDate = result.summary.checks?.find((check) => check.id === "impossible-date");
    expect(impossibleDate?.skipped).toContainEqual({
      route: "/cors-blocked",
      reason: "CORS kept the API's answer from the page, so whether it accepted the save is unknown",
    });
    const deleteRow = result.summary.checks?.find((check) => check.id === "delete-row");
    expect(deleteRow?.skipped).toContainEqual({
      route: "/cors-blocked",
      reason: "CORS kept the API's answer from the page, so whether it accepted the delete is unknown",
    });
    const apostropheEmail = result.summary.checks?.find((check) => check.id === "apostrophe-email");
    expect(apostropheEmail?.ran).not.toContain("/gql");
    expect(apostropheEmail?.skipped).toContainEqual({
      route: "/gql",
      reason: "the form submits through GraphQL, where HTTP 200 does not say whether the server accepted the address",
    });
  });

  it("verifies cross-origin dismissed-confirm and invalid-email findings as broken before a fix and fixed after", async () => {
    const dismissed = result.findings.find((finding) => finding.status === "confirmed" && finding.signature.includes(":dismissed:"))!;
    const invalidEmail = result.findings.find((finding) => finding.status === "confirmed" && finding.signature.includes("invalid-email"))!;
    const spaReport = result.findings.find((finding) => finding.status === "confirmed" && finding.route === "/spa-report")!;
    expect(dismissed).toBeDefined();
    expect(invalidEmail).toBeDefined();
    expect(spaReport).toBeDefined();

    const stillBroken = await verifyFinding(dismissed, result.dir);
    expect(stillBroken.status).toBe("broken");
    const spaBroken = await verifyFinding(spaReport, result.dir);
    expect(spaBroken.status).toBe("broken");

    fixed = true;
    try {
      const fixedDismissed = await verifyFinding(dismissed, result.dir);
      expect(fixedDismissed.status).toBe("fixed");
      expect(fixedDismissed.exitCode).toBe(0);

      const fixedEmail = await verifyFinding(invalidEmail, result.dir);
      expect(fixedEmail.status).toBe("fixed");
      expect(fixedEmail.exitCode).toBe(0);

      const fixedSpa = await verifyFinding(spaReport, result.dir);
      expect(fixedSpa.status).toBe("fixed");
      expect(fixedSpa.exitCode).toBe(0);
    } finally {
      fixed = false;
    }
  });
});
