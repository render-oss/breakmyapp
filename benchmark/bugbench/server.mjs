// Bugbench Tasks: the task tracker from benchmark/prompt.md, with planted bugs behind flags.
//   BUGS=all node benchmark/bugbench/server.mjs     every bug on
//   BUGS= node benchmark/bugbench/server.mjs        clean build
//   BUGS=a,b node benchmark/bugbench/server.mjs     only bugs a and b
// The bugs are listed in bugs.json. PORT sets the port (default 4600).
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { parseBugs } from "./flags.mjs";
import { createStore, PLANS } from "./store.mjs";
import * as views from "./views.mjs";

const SESSION_COOKIE = "bb_session";
const DUPLICATE_CHECK_MS = 2_500;
// Avatars are capped at 5 MB (below BreakMyApp's 12 MB too_large probe file).
// 8 MB covers a base64-encoded 5 MB image (~6.7 MB) plus JSON framing.
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

export function createApp(enabled) {
  const on = (id) => enabled.has(id);
  const store = createStore();
  // The server checks emails with the same function as the signup page, planted bugs included.
  const validEmail = new Function(`${views.emailCheckSource(on)}; return validEmail;`)();

  const cookies = (request) => Object.fromEntries((request.headers.cookie ?? "").split(/;\s*/).filter(Boolean).map((part) => part.split("=")));
  const currentUser = (request) => store.userBySession(cookies(request)[SESSION_COOKIE]);

  async function readJson(request) {
    let raw = "";
    let bytes = 0;
    for await (const chunk of request) {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_BODY_BYTES) return { __tooLarge: true };
      raw += chunk;
    }
    try {
      return request.headers["content-type"]?.includes("json") ? JSON.parse(raw || "{}") : Object.fromEntries(new URLSearchParams(raw));
    } catch {
      return {};
    }
  }

  /** A due date that is a real calendar day, or an error. The planted bug lets the date roll over. */
  function parseDue(value) {
    const text = String(value ?? "").trim();
    if (text === "") return { due: null };
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return { error: "Enter the due date as YYYY-MM-DD." };
    const [, y, m, d] = match.map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    const normalized = date.toISOString().slice(0, 10);
    if (normalized !== text && !on("task-date-rollover")) return { error: `${text} is not a real date.` };
    return { due: normalized };
  }

  return async function handle(request, response) {
    const url = new URL(request.url, "http://localhost");
    const path = url.pathname;
    const user = currentUser(request);
    const ctx = { on, user };
    const html = (status, body) => {
      response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
      response.end(body);
    };
    const sendJson = (status, body, headers = {}) => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(JSON.stringify(body));
    };
    const redirect = (location) => {
      response.writeHead(302, { location });
      response.end();
    };
    const sessionCookie = (token) => `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax`;

    if (request.method === "GET") {
      if (path === "/favicon.ico") return html(204, "");
      if (path === "/") return html(200, views.homePage(ctx));
      if (path === "/pricing") return html(200, views.pricingPage(ctx));
      if (path === "/signup") return html(200, views.signupPage(ctx, url.searchParams.get("plan")));
      if (path === "/login") return html(200, views.loginPage(ctx));
      if (path === "/terms") return html(200, views.staticPage(ctx, "Terms", "Use Bugbench Tasks for lawful work. We may update these terms."));
      if (path === "/privacy") return html(200, views.staticPage(ctx, "Privacy", "We store your account and your projects. We do not sell data."));
      if (path === "/account") return redirect(on("account-redirect-loop") ? "/profile" : "/settings");
      if (path === "/profile" && on("account-redirect-loop")) return redirect("/account");

      if (path.startsWith("/api/")) {
        if (!user) return sendJson(401, { error: "Log in first." });
        const projects = store.projectsOf(user);
        if (path === "/api/projects") return sendJson(200, projects.map(({ id, name, archived, tasks }) => ({ id, name, archived, taskCount: tasks.length })));
        if (path === "/api/stats") {
          if (on("stats-api-500")) return sendJson(500, { error: "stats worker timed out" });
          const tasks = projects.filter((p) => !p.archived).flatMap((p) => p.tasks);
          return sendJson(200, { openWithDue: tasks.filter((t) => t.due && !t.done).length, done: tasks.filter((t) => t.done).length });
        }
        if (path === "/api/export.csv") {
          if (on("export-csv-500")) return sendJson(500, { error: "export template missing" });
          response.writeHead(200, { "content-type": "text/csv" });
          return response.end(["name,archived,tasks", ...projects.map((p) => `"${p.name.replace(/"/g, '""')}",${p.archived},${p.tasks.length}`)].join("\n"));
        }
        return sendJson(404, { error: "Not found." });
      }

      const needsLogin = path === "/dashboard" || path === "/settings" || path.startsWith("/projects/");
      if (needsLogin && !user) return redirect(`/login?next=${encodeURIComponent(path)}`);
      if (path === "/dashboard") return html(200, views.dashboardPage(ctx, store.projectsOf(user)));
      if (path === "/settings") return html(200, views.settingsPage(ctx));
      const projectMatch = path.match(/^\/projects\/(\d+)$/);
      if (projectMatch) {
        const project = store.project(user, Number(projectMatch[1]));
        if (project) return html(200, views.projectPage(ctx, project));
      }
      return html(404, views.notFoundPage(ctx));
    }

    if (request.method === "PUT" && path === "/api/plan") {
      if (!user) return sendJson(401, { error: "Log in first." });
      const body = await readJson(request);
      if (body.__tooLarge) return sendJson(413, { error: "Images must be 5 MB or smaller." });
      const nextPlan = PLANS.get(String(body.plan ?? "").toLowerCase());
      if (!nextPlan) return sendJson(400, { error: "Choose Free, Pro, or Team." });
      user.plan = nextPlan;
      return sendJson(200, { plan: user.plan });
    }

    if (request.method === "POST") {
      const body = await readJson(request);
      if (body.__tooLarge) return sendJson(413, { error: "Images must be 5 MB or smaller." });
      if (path === "/api/signup") {
        const name = String(body.name ?? "").trim();
        const email = String(body.email ?? "").trim();
        const password = String(body.password ?? "");
        if (!name) return sendJson(400, { error: "Enter your name." });
        if (!validEmail(email)) return sendJson(400, { error: "Please enter a valid email address." });
        if (password.length < 8) return sendJson(400, { error: "Password must be at least 8 characters." });
        // The planted guard that skips the format check for a value without @ skips this check too.
        if (store.findUser(email) && !(on("signup-invalid-email-accepted") && !email.includes("@"))) {
          await new Promise((resolve) => setTimeout(resolve, DUPLICATE_CHECK_MS));
          return sendJson(409, { error: "That email is already registered." });
        }
        const created = store.addUser({ name, email, password, plan: body.plan });
        return sendJson(201, { id: created.id, name, plan: created.plan }, { "set-cookie": sessionCookie(store.login(created)) });
      }
      if (path === "/api/login") {
        const found = store.findUser(String(body.email ?? "").trim());
        if (!found || found.password !== body.password) return sendJson(401, { error: "Invalid email or password." });
        return sendJson(200, { id: found.id, name: found.name }, { "set-cookie": sessionCookie(store.login(found)) });
      }
      if (path === "/api/logout") return sendJson(200, { ok: true }, { "set-cookie": `${SESSION_COOKIE}=; Path=/; Max-Age=0` });

      if (!user) return sendJson(401, { error: "Log in first." });
      if (path === "/api/projects") {
        const name = String(body.name ?? "").trim();
        if (!name) return sendJson(400, { error: "Enter a project name." });
        if (on("project-name-apostrophe-500") && name.includes("'")) return sendJson(500, { error: `syntax error at or near "${name.split("'")[1] ?? ""}"` });
        const project = store.addProject(user, name);
        return sendJson(201, { id: project.id, name: project.name, taskCount: 0 });
      }
      if (path === "/api/settings") {
        const name = String(body.name ?? "").trim();
        if (!name) return sendJson(400, { error: "Enter a display name." });
        if (!views.TIMEZONES.includes(body.timezone)) return sendJson(400, { error: "Choose a timezone from the list." });
        user.name = name;
        user.timezone = body.timezone;
        return sendJson(200, { name: user.name, timezone: user.timezone });
      }
      if (path === "/api/avatar") {
        const allowed = on("avatar-png-rejected") ? ["image/jpg", "image/jpeg"] : ["image/jpeg", "image/png"];
        const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
        if (!allowed.includes(body.type) || !dataUrl.startsWith(`data:${body.type};base64,`)) {
          return sendJson(400, { error: "Only JPG and PNG images are allowed." });
        }
        if (typeof body.size !== "number" || body.size <= 0 || body.size > MAX_AVATAR_BYTES) {
          return sendJson(400, { error: "Images must be 5 MB or smaller." });
        }
        user.avatar = dataUrl;
        return sendJson(200, { ok: true, avatar: user.avatar });
      }

      const projectMatch = path.match(/^\/api\/projects\/(\d+)(?:\/(tasks|archive|reorder))?$/);
      if (projectMatch) {
        const project = store.project(user, Number(projectMatch[1]));
        if (!project) return sendJson(404, { error: "Project not found." });
        const action = projectMatch[2];
        if (!action) {
          // The planted bug reads a field the client does not send, so the rename never saves.
          const name = String((on("rename-not-persisted") ? body.title : body.name) ?? "").trim();
          if (!name && !on("rename-not-persisted")) return sendJson(400, { error: "Enter a project name." });
          if (name) project.name = name;
          return sendJson(200, { id: project.id, name: project.name });
        }
        if (action === "archive") {
          project.archived = true;
          return sendJson(200, { ok: true });
        }
        if (action === "reorder") {
          if (on("task-reorder-drag-500")) return sendJson(500, { error: "cannot reorder: position column is null" });
          const order = Array.isArray(body.order) ? body.order : [];
          project.tasks.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
          return sendJson(200, { ok: true });
        }
        if (action === "tasks") {
          const title = String(body.title ?? "").trim();
          if (!title) return sendJson(400, { error: "Enter a task title." });
          const due = parseDue(body.due);
          if (due.error) return sendJson(400, { error: due.error });
          const priority = ["Low", "Medium", "High"].includes(body.priority) ? body.priority : "Medium";
          return sendJson(201, store.addTask(project, { title, due: due.due, priority }));
        }
      }
      const taskMatch = path.match(/^\/api\/tasks\/(\d+)(\/delete)?$/);
      if (taskMatch) {
        const found = store.taskOf(user, Number(taskMatch[1]));
        if (!found) return sendJson(404, { error: "Task not found." });
        if (taskMatch[2]) {
          found.project.tasks = found.project.tasks.filter((task) => task !== found.task);
          return sendJson(200, { ok: true });
        }
        found.task.done = Boolean(body.done);
        return sendJson(200, found.task);
      }
      return sendJson(404, { error: "Not found." });
    }

    response.writeHead(405);
    response.end("Method not allowed");
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const enabled = parseBugs(process.env.BUGS);
  const port = Number(process.env.PORT ?? 4600);
  const handle = createApp(enabled);
  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      console.error(error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`bugbench listening on http://127.0.0.1:${port} with ${enabled.size} bugs on`);
  });
}
