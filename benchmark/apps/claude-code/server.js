'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const db = require('./src/db');
const auth = require('./src/auth');
const views = require('./src/views');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const SECURE_COOKIES = process.env.NODE_ENV === 'production';
const MAX_BODY_BYTES = 64 * 1024;
const TIMEZONES = ['UTC', ...Intl.supportedValuesOf('timeZone').filter((tz) => tz !== 'UTC')];
function isValidTimezone(tz) {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------- HTTP helpers ----------

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      // Ignore malformed cookie values.
    }
  }
  return out;
}

function readForm(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      resolve(Object.fromEntries(params));
    });
    req.on('error', reject);
  });
}

function send(res, status, html, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    ...headers,
  });
  res.end(html);
}

function redirect(res, location, headers = {}) {
  res.writeHead(303, { Location: location, ...headers });
  res.end();
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function todayIn(timezone) {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function clean(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

// ---------- Static files ----------

const STATIC_DIR = path.join(__dirname, 'public');
const MIME = { '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function serveStatic(res, urlPath) {
  const rel = urlPath.replace(/^\/static\//, '');
  const file = path.normalize(path.join(STATIC_DIR, rel));
  if (!file.startsWith(STATIC_DIR + path.sep)) return false;
  let data;
  try {
    data = fs.readFileSync(file);
  } catch {
    return false;
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
  return true;
}

// ---------- Data access ----------

const q = {
  userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
  insertUser: db.prepare('INSERT INTO users (name, email, password_hash, timezone) VALUES (?, ?, ?, ?)'),
  updateUser: db.prepare('UPDATE users SET name = ?, timezone = ? WHERE id = ?'),
  projectsWithCounts: db.prepare(`
    SELECT p.id, p.name, p.archived,
           COUNT(t.id) AS task_count,
           COALESCE(SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END), 0) AS open_count,
           COALESCE(SUM(CASE WHEN t.done = 1 THEN 1 ELSE 0 END), 0) AS done_count
    FROM projects p
    LEFT JOIN tasks t ON t.project_id = p.id
    WHERE p.user_id = ? AND p.archived = ?
    GROUP BY p.id
    ORDER BY p.created_at DESC, p.id DESC`),
  project: db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?'),
  insertProject: db.prepare('INSERT INTO projects (user_id, name) VALUES (?, ?)'),
  renameProject: db.prepare('UPDATE projects SET name = ? WHERE id = ? AND user_id = ?'),
  setArchived: db.prepare('UPDATE projects SET archived = ? WHERE id = ? AND user_id = ?'),
  tasksForProject: db.prepare('SELECT * FROM tasks WHERE project_id = ?'),
  insertTask: db.prepare('INSERT INTO tasks (project_id, title, due_date, priority) VALUES (?, ?, ?, ?)'),
  taskForUser: db.prepare(`
    SELECT t.* FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE t.id = ? AND p.user_id = ?`),
  toggleTask: db.prepare('UPDATE tasks SET done = 1 - done WHERE id = ?'),
  deleteTask: db.prepare('DELETE FROM tasks WHERE id = ?'),
};

function loadProject(id, user) {
  const project = q.project.get(Number(id), user.id);
  if (!project) throw httpError(404, 'Project not found.');
  return project;
}

function renderProject(res, session, project, extra = {}, status = 200) {
  const tasks = q.tasksForProject.all(project.id);
  send(res, status, views.projectPage({
    session, project, tasks, today: todayIn(session.user.timezone), ...extra,
  }));
}

// ---------- Route handlers ----------

const routes = [];
function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '(\\d+)'; }) + '/?$');
  routes.push({ method, re, keys, handler, ...opts });
}

// Public
route('GET', '/', (ctx) => (ctx.session ? redirect(ctx.res, '/dashboard') : redirect(ctx.res, '/pricing')));

route('GET', '/pricing', ({ res, session }) => send(res, 200, views.pricingPage({ session })));

route('GET', '/signup', ({ res, session }) => {
  if (session) return redirect(res, '/dashboard');
  send(res, 200, views.signupPage({}));
});

route('POST', '/signup', ({ res, form }) => {
  const values = {
    name: clean(form.name, 100),
    email: clean(form.email, 254).toLowerCase(),
  };
  const password = String(form.password || '');
  const errors = [];
  if (!values.name) errors.push('Please enter your name.');
  if (!EMAIL_RE.test(values.email)) errors.push('Please enter a valid email address.');
  if (password.length < 8) errors.push('Password must be at least 8 characters.');
  if (password.length > 200) errors.push('Password must be at most 200 characters.');
  if (errors.length === 0 && q.userByEmail.get(values.email)) {
    errors.push('An account with that email already exists.');
  }
  if (errors.length) return send(res, 422, views.signupPage({ values, errors }));

  const { lastInsertRowid } = q.insertUser.run(values.name, values.email, auth.hashPassword(password), 'UTC');
  const token = auth.createSession(Number(lastInsertRowid));
  redirect(res, '/dashboard', { 'Set-Cookie': auth.sessionCookie(token, SECURE_COOKIES) });
}, { anonymousPost: true });

route('GET', '/login', ({ res, session }) => {
  if (session) return redirect(res, '/dashboard');
  send(res, 200, views.loginPage({}));
});

route('POST', '/login', ({ res, form }) => {
  const email = clean(form.email, 254).toLowerCase();
  const password = String(form.password || '');
  const user = q.userByEmail.get(email);
  const ok = auth.verifyPassword(password, user ? user.password_hash : auth.DUMMY_HASH) && !!user;
  if (!ok) {
    return send(res, 401, views.loginPage({ values: { email }, errors: ['Invalid email or password.'] }));
  }
  const token = auth.createSession(user.id);
  redirect(res, '/dashboard', { 'Set-Cookie': auth.sessionCookie(token, SECURE_COOKIES) });
}, { anonymousPost: true });

route('POST', '/logout', ({ res, session }) => {
  auth.destroySession(session.token);
  redirect(res, '/login', { 'Set-Cookie': auth.clearSessionCookie() });
}, { auth: true });

// Dashboard & projects
route('GET', '/dashboard', ({ res, session, url }) => {
  const filter = url.searchParams.get('filter') === 'archived' ? 'archived' : 'active';
  const projects = q.projectsWithCounts.all(session.user.id, filter === 'archived' ? 1 : 0);
  send(res, 200, views.dashboardPage({ session, projects, filter }));
}, { auth: true });

route('POST', '/projects', ({ res, session, form }) => {
  const name = clean(form.name, 100);
  if (!name) {
    const projects = q.projectsWithCounts.all(session.user.id, 0);
    return send(res, 422, views.dashboardPage({
      session, projects, filter: 'active', errors: ['Project name is required.'],
    }));
  }
  const { lastInsertRowid } = q.insertProject.run(session.user.id, name);
  redirect(res, `/projects/${lastInsertRowid}`);
}, { auth: true });

route('GET', '/projects/:id', ({ res, session, params }) => {
  renderProject(res, session, loadProject(params.id, session.user));
}, { auth: true });

route('POST', '/projects/:id/rename', ({ res, session, params, form }) => {
  const project = loadProject(params.id, session.user);
  const name = clean(form.name, 100);
  if (!name) {
    return renderProject(res, session, project, { errors: ['Project name is required.'], values: { rename: '' } }, 422);
  }
  q.renameProject.run(name, project.id, session.user.id);
  redirect(res, `/projects/${project.id}`);
}, { auth: true });

route('POST', '/projects/:id/archive', ({ res, session, params }) => {
  const project = loadProject(params.id, session.user);
  q.setArchived.run(1, project.id, session.user.id);
  redirect(res, '/dashboard?filter=archived');
}, { auth: true });

route('POST', '/projects/:id/unarchive', ({ res, session, params }) => {
  const project = loadProject(params.id, session.user);
  q.setArchived.run(0, project.id, session.user.id);
  redirect(res, '/dashboard');
}, { auth: true });

// Tasks
route('POST', '/projects/:id/tasks', ({ res, session, params, form }) => {
  const project = loadProject(params.id, session.user);
  const values = {
    title: clean(form.title, 200),
    due_date: clean(form.due_date, 10),
    priority: String(form.priority || 'medium'),
  };
  const errors = [];
  if (!values.title) errors.push('Task title is required.');
  if (values.due_date && !isValidDate(values.due_date)) errors.push('Due date must be a valid date.');
  if (!['low', 'medium', 'high'].includes(values.priority)) errors.push('Priority must be low, medium, or high.');
  if (errors.length) return renderProject(res, session, project, { errors, values }, 422);

  q.insertTask.run(project.id, values.title, values.due_date || null, values.priority);
  redirect(res, `/projects/${project.id}`);
}, { auth: true });

route('POST', '/tasks/:id/toggle', ({ res, session, params }) => {
  const task = q.taskForUser.get(Number(params.id), session.user.id);
  if (!task) throw httpError(404, 'Task not found.');
  q.toggleTask.run(task.id);
  redirect(res, `/projects/${task.project_id}`);
}, { auth: true });

route('POST', '/tasks/:id/delete', ({ res, session, params }) => {
  const task = q.taskForUser.get(Number(params.id), session.user.id);
  if (!task) throw httpError(404, 'Task not found.');
  q.deleteTask.run(task.id);
  redirect(res, `/projects/${task.project_id}`);
}, { auth: true });

// Settings
route('GET', '/settings', ({ res, session, url }) => {
  send(res, 200, views.settingsPage({
    session,
    timezones: TIMEZONES,
    values: { name: session.user.name, timezone: session.user.timezone },
    message: url.searchParams.get('saved') ? 'Settings saved.' : '',
  }));
}, { auth: true });

route('POST', '/settings', ({ res, session, form }) => {
  const values = { name: clean(form.name, 100), timezone: String(form.timezone || '') };
  const errors = [];
  if (!values.name) errors.push('Display name is required.');
  if (!isValidTimezone(values.timezone)) errors.push('Please choose a valid timezone.');
  if (errors.length) {
    return send(res, 422, views.settingsPage({ session, timezones: TIMEZONES, values, errors }));
  }
  q.updateUser.run(values.name, values.timezone, session.user.id);
  redirect(res, '/settings?saved=1');
}, { auth: true });

// ---------- Server ----------

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const cookies = parseCookies(req.headers.cookie);
  const session = auth.getSession(cookies[auth.SESSION_COOKIE]);

  try {
    if (req.method === 'GET' && url.pathname.startsWith('/static/')) {
      if (serveStatic(res, url.pathname)) return;
      throw httpError(404, 'Not found.');
    }

    const method = req.method === 'HEAD' ? 'GET' : req.method;
    let match = null;
    let methodMismatch = false;
    for (const r of routes) {
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      if (r.method !== method) { methodMismatch = true; continue; }
      match = { r, params: Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]])) };
      break;
    }
    if (!match) throw httpError(methodMismatch ? 405 : 404, methodMismatch ? 'Method not allowed.' : 'Page not found.');

    const { r, params } = match;
    if (r.auth && !session) {
      if (method === 'GET') return redirect(res, '/login');
      throw httpError(401, 'Please log in to continue.');
    }

    let form = {};
    if (method === 'POST') {
      form = await readForm(req);
      if (session && !r.anonymousPost && !auth.safeEqual(form._csrf, session.csrf)) {
        throw httpError(403, 'Your session form token was invalid. Please go back, refresh, and try again.');
      }
    }

    await r.handler({ req, res, url, session, params, form });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    if (res.headersSent) return res.end();
    send(res, status, views.errorPage({
      session,
      status,
      message: status >= 500 ? 'Something went wrong. Please try again.' : err.message,
    }));
  }
}

auth.purgeExpiredSessions();
setInterval(auth.purgeExpiredSessions, 60 * 60 * 1000).unref();

http.createServer(handle).listen(PORT, HOST, () => {
  console.log(`Tasktide running at http://localhost:${PORT}`);
});
