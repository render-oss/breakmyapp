'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');

const scrypt = promisify(crypto.scrypt);

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');

const SESSION_COOKIE = 'sid';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const JSON_LIMIT = 100 * 1024;
const AVATAR_LIMIT = 2 * 1024 * 1024;
const UPLOAD_HARD_LIMIT = 25 * 1024 * 1024;

const STATUSES = ['todo', 'in_progress', 'done'];
const PRIORITIES = ['low', 'medium', 'high'];
const ARCHIVED_MESSAGE = 'This project is archived. Restore it to make changes.';
const AVATAR_TYPE_MESSAGE = 'Avatar must be a PNG or JPEG image.';
const AVATAR_SIZE_MESSAGE = 'Avatar must be 2 MB or smaller.';

/* ------------------------------------------------------------------ */
/* Database                                                            */
/* ------------------------------------------------------------------ */

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    avatar BLOB,
    avatar_type TEXT,
    avatar_version INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS projects_user ON projects(user_id);

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo',
    priority TEXT NOT NULL DEFAULT 'medium',
    tags TEXT NOT NULL DEFAULT '[]',
    due_date TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project_id);

  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS comments_task ON comments(task_id);
`);

const TASK_COLUMNS = `t.id, t.project_id, t.title, t.description, t.status, t.priority, t.tags, t.due_date, t.created_at,
  (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count`;

const q = {
  userByEmail: db.prepare('SELECT id, password_hash FROM users WHERE email = ?'),
  userById: db.prepare('SELECT id, name, email, timezone, avatar_version FROM users WHERE id = ?'),
  insertUser: db.prepare('INSERT INTO users (name, email, password_hash, timezone, created_at) VALUES (?, ?, ?, ?, ?)'),
  updateSettings: db.prepare('UPDATE users SET name = ?, timezone = ? WHERE id = ?'),
  updateAvatar: db.prepare('UPDATE users SET avatar = ?, avatar_type = ?, avatar_version = avatar_version + 1 WHERE id = ?'),
  avatar: db.prepare('SELECT avatar, avatar_type FROM users WHERE id = ?'),

  insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  sessionUser: db.prepare(`SELECT u.id, u.name, u.email, u.timezone, u.avatar_version
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),

  projectsWithCounts: db.prepare(`SELECT p.id, p.name, p.description, p.archived, p.created_at,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status != 'done') AS open_count,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'done') AS done_count
    FROM projects p WHERE p.user_id = ? ORDER BY p.id DESC`),
  stats: db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN t.status != 'done' THEN 1 ELSE 0 END), 0) AS open_tasks,
      COALESCE(SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END), 0) AS completed_tasks,
      COALESCE(SUM(CASE WHEN t.status != 'done' AND t.due_date IS NOT NULL AND t.due_date < ? THEN 1 ELSE 0 END), 0) AS overdue_tasks
    FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE p.user_id = ? AND p.archived = 0`),
  project: db.prepare('SELECT id, name, description, archived, created_at FROM projects WHERE id = ? AND user_id = ?'),
  insertProject: db.prepare('INSERT INTO projects (user_id, name, description, created_at) VALUES (?, ?, ?, ?)'),
  updateProject: db.prepare('UPDATE projects SET name = ?, description = ?, archived = ? WHERE id = ?'),
  deleteProject: db.prepare('DELETE FROM projects WHERE id = ?'),

  projectTasks: db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks t WHERE t.project_id = ? ORDER BY t.id DESC`),
  task: db.prepare(`SELECT ${TASK_COLUMNS}, p.archived AS project_archived
    FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ? AND p.user_id = ?`),
  insertTask: db.prepare(`INSERT INTO tasks (project_id, title, description, status, priority, tags, due_date, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  updateTask: db.prepare('UPDATE tasks SET title = ?, description = ?, status = ?, priority = ?, tags = ?, due_date = ? WHERE id = ?'),
  deleteTask: db.prepare('DELETE FROM tasks WHERE id = ?'),

  taskComments: db.prepare('SELECT id, task_id, body, created_at FROM comments WHERE task_id = ? ORDER BY id ASC'),
  comment: db.prepare(`SELECT c.id, c.task_id, p.archived AS project_archived
    FROM comments c JOIN tasks t ON t.id = c.task_id JOIN projects p ON p.id = t.project_id
    WHERE c.id = ? AND p.user_id = ?`),
  commentById: db.prepare('SELECT id, task_id, body, created_at FROM comments WHERE id = ?'),
  insertComment: db.prepare('INSERT INTO comments (task_id, body, created_at) VALUES (?, ?, ?)'),
  deleteComment: db.prepare('DELETE FROM comments WHERE id = ?'),
};

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

class HttpError extends Error {
  constructor(status, message, fields) {
    super(message);
    this.status = status;
    this.fields = fields;
  }
}

const invalid = (fields) => new HttpError(422, Object.values(fields)[0], fields);
const notFound = (what = 'Not found') => new HttpError(404, what);
const nowIso = () => new Date().toISOString();
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

async function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = await scrypt(password, salt, 64);
  return `${salt}:${derived.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [salt, expected] = stored.split(':');
  const actual = (await hashPassword(password, salt)).split(':')[1];
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

// Used to keep login timing similar whether or not the email exists.
const DUMMY_HASH = `${'0'.repeat(32)}:${'0'.repeat(128)}`;

function isValidTimezone(tz) {
  if (typeof tz !== 'string' || tz.length > 64) return false;
  if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Today's calendar date (YYYY-MM-DD) in the given IANA timezone. */
function todayIn(timezone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function isRealDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= daysInMonth;
}

function parseCookies(req) {
  const cookies = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    cookies[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return cookies;
}

function currentUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  return q.sessionUser.get(sha256(token), Date.now()) || null;
}

function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  q.insertSession.run(sha256(token), userId, Date.now() + SESSION_TTL_MS);
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`,
  );
}

function endSession(req, res) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) q.deleteSession.run(sha256(token));
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

function readBody(req, limit, tooLargeMessage) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      fn(value);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= limit) {
        chunks.push(chunk);
      } else {
        // Keep draining (without buffering) so the client can read our error response.
        chunks.length = 0;
        if (size > UPLOAD_HARD_LIMIT) req.destroy();
      }
    });
    req.on('end', () => {
      if (size > limit) finish(reject, new HttpError(413, tooLargeMessage));
      else finish(resolve, Buffer.concat(chunks));
    });
    req.on('error', (err) => finish(reject, err));
    req.on('close', () => finish(reject, new HttpError(400, 'Request was interrupted.')));
  });
}

async function readJson(req) {
  const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new HttpError(415, 'Requests must be sent as JSON.');
  const raw = await readBody(req, JSON_LIMIT, 'Request is too large.');
  let data;
  try {
    data = JSON.parse(raw.toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }
  return data;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

/* ------------------------------------------------------------------ */
/* Serialization and validation                                        */
/* ------------------------------------------------------------------ */

const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  timezone: u.timezone,
  avatarUrl: u.avatar_version ? `/api/avatar?v=${u.avatar_version}` : null,
});

const publicProject = (p) => ({
  id: p.id,
  name: p.name,
  description: p.description,
  archived: Boolean(p.archived),
  createdAt: p.created_at,
  ...(p.open_count === undefined ? {} : { openCount: p.open_count, completedCount: p.done_count }),
});

const publicTask = (t) => ({
  id: t.id,
  projectId: t.project_id,
  title: t.title,
  description: t.description,
  status: t.status,
  priority: t.priority,
  tags: JSON.parse(t.tags),
  dueDate: t.due_date,
  createdAt: t.created_at,
  commentCount: t.comment_count,
});

const publicComment = (c) => ({ id: c.id, taskId: c.task_id, body: c.body, createdAt: c.created_at });

function cleanText(value, { field, label, max, required = false, errors }) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') {
    errors[field] = `${label} must be text.`;
    return '';
  }
  const text = value.trim();
  if (required && !text) errors[field] = `${label} is required.`;
  else if (text.length > max) errors[field] = `${label} must be ${max} characters or fewer.`;
  return text;
}

function parseTags(value, errors) {
  if (value === undefined || value === null) return [];
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : null;
  if (!raw || raw.some((tag) => typeof tag !== 'string')) {
    errors.tags = 'Tags must be a comma-separated list.';
    return [];
  }
  const seen = new Set();
  const tags = [];
  for (const item of raw) {
    const tag = item.trim();
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  if (tags.length > 20) errors.tags = 'Use 20 tags or fewer.';
  else if (tags.some((tag) => tag.length > 40)) errors.tags = 'Each tag must be 40 characters or fewer.';
  return tags;
}

function parseDueDate(value, errors) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    errors.dueDate = 'Due date must be in YYYY-MM-DD format.';
    return null;
  }
  const text = value.trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    errors.dueDate = 'Due date must be in YYYY-MM-DD format.';
  } else if (!isRealDate(text)) {
    errors.dueDate = `${text} is not a real calendar date.`;
  }
  return text;
}

/** Merges the provided fields over `base` and validates the result. */
function validateTask(body, base) {
  const errors = {};
  const pick = (key) => (key in body ? body[key] : base[key]);
  const task = {
    title: cleanText(pick('title'), { field: 'title', label: 'Title', max: 200, required: true, errors }),
    description: cleanText(pick('description'), { field: 'description', label: 'Description', max: 5000, errors }),
    status: pick('status'),
    priority: pick('priority'),
    tags: parseTags(pick('tags'), errors),
    dueDate: parseDueDate(pick('dueDate'), errors),
  };
  if (!STATUSES.includes(task.status)) errors.status = 'Status must be todo, in_progress, or done.';
  if (!PRIORITIES.includes(task.priority)) errors.priority = 'Priority must be low, medium, or high.';
  if (Object.keys(errors).length) throw invalid(errors);
  return task;
}

function validateProject(body, base) {
  const errors = {};
  const pick = (key) => (key in body ? body[key] : base[key]);
  const project = {
    name: cleanText(pick('name'), { field: 'name', label: 'Project name', max: 100, required: true, errors }),
    description: cleanText(pick('description'), { field: 'description', label: 'Description', max: 2000, errors }),
  };
  if (Object.keys(errors).length) throw invalid(errors);
  return project;
}

function ownedProject(user, id) {
  const project = q.project.get(id, user.id);
  if (!project) throw notFound('Project not found.');
  return project;
}

function ownedTask(user, id) {
  const task = q.task.get(id, user.id);
  if (!task) throw notFound('Task not found.');
  return task;
}

function assertWritable(archived) {
  if (archived) throw new HttpError(409, ARCHIVED_MESSAGE);
}

function sniffImageType(buffer) {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buffer.length > png.length && png.every((byte, i) => buffer[i] === byte)) return 'image/png';
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  return null;
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  // Neutralize spreadsheet formulas in exported user content.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/* ------------------------------------------------------------------ */
/* API routes                                                          */
/* ------------------------------------------------------------------ */

const routes = [];
function route(method, pattern, handler, { auth = true } = {}) {
  const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>\\d{1,15})')}$`);
  routes.push({ method, regex, handler, auth });
}

route('POST', '/api/signup', async ({ req, res }) => {
  const body = await readJson(req);
  const errors = {};
  const name = cleanText(body.name, { field: 'name', label: 'Full name', max: 100, required: true, errors });
  const email = cleanText(body.email, { field: 'email', label: 'Email', max: 254, required: true, errors }).toLowerCase();
  if (!errors.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email address.';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!password) errors.password = 'Password is required.';
  else if (password.length < 8) errors.password = 'Password must be at least 8 characters.';
  else if (password.length > 200) errors.password = 'Password must be 200 characters or fewer.';
  if (Object.keys(errors).length) throw invalid(errors);
  if (q.userByEmail.get(email)) throw invalid({ email: 'An account with this email already exists.' });

  const timezone = isValidTimezone(body.timezone) ? body.timezone : 'UTC';
  const passwordHash = await hashPassword(password);
  let userId;
  try {
    userId = Number(q.insertUser.run(name, email, passwordHash, timezone, nowIso()).lastInsertRowid);
  } catch (err) {
    // Lost a race with a concurrent signup for the same email.
    if (/UNIQUE/i.test(String(err.message))) throw invalid({ email: 'An account with this email already exists.' });
    throw err;
  }
  startSession(res, userId);
  sendJson(res, 201, { user: publicUser(q.userById.get(userId)) });
}, { auth: false });

route('POST', '/api/login', async ({ req, res }) => {
  const body = await readJson(req);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const errors = {};
  if (!email) errors.email = 'Email is required.';
  if (!password) errors.password = 'Password is required.';
  if (Object.keys(errors).length) throw invalid(errors);

  const row = q.userByEmail.get(email);
  const ok = await verifyPassword(password.slice(0, 200), row ? row.password_hash : DUMMY_HASH);
  if (!row || !ok) throw new HttpError(401, 'Incorrect email or password.');
  startSession(res, row.id);
  sendJson(res, 200, { user: publicUser(q.userById.get(row.id)) });
}, { auth: false });

route('POST', '/api/logout', async ({ req, res }) => {
  endSession(req, res);
  sendJson(res, 200, { ok: true });
}, { auth: false });

route('GET', '/api/me', async ({ res, user }) => {
  sendJson(res, 200, { user: publicUser(user) });
});

route('GET', '/api/dashboard', async ({ res, user }) => {
  const today = todayIn(user.timezone);
  const projects = q.projectsWithCounts.all(user.id).map(publicProject);
  const stats = q.stats.get(today, user.id);
  sendJson(res, 200, {
    today,
    timezone: user.timezone,
    stats: {
      activeProjects: projects.filter((p) => !p.archived).length,
      openTasks: stats.open_tasks,
      completedTasks: stats.completed_tasks,
      overdueTasks: stats.overdue_tasks,
    },
    projects,
  });
});

route('POST', '/api/projects', async ({ req, res, user }) => {
  const input = validateProject(await readJson(req), {});
  const id = Number(q.insertProject.run(user.id, input.name, input.description, nowIso()).lastInsertRowid);
  sendJson(res, 201, { project: publicProject(q.project.get(id, user.id)) });
});

route('GET', '/api/projects/:id', async ({ res, user, params }) => {
  const project = ownedProject(user, params.id);
  sendJson(res, 200, {
    today: todayIn(user.timezone),
    project: publicProject(project),
    tasks: q.projectTasks.all(project.id).map(publicTask),
  });
});

route('PATCH', '/api/projects/:id', async ({ req, res, user, params }) => {
  const project = ownedProject(user, params.id);
  const body = await readJson(req);
  if ('archived' in body && typeof body.archived !== 'boolean') {
    throw invalid({ archived: 'Archived must be true or false.' });
  }
  const editing = 'name' in body || 'description' in body;
  if (editing) assertWritable(project.archived);
  const input = editing ? validateProject(body, project) : project;
  const archived = 'archived' in body ? Number(body.archived) : project.archived;
  q.updateProject.run(input.name, input.description, archived, project.id);
  sendJson(res, 200, { project: publicProject(q.project.get(project.id, user.id)) });
});

route('DELETE', '/api/projects/:id', async ({ res, user, params }) => {
  const project = ownedProject(user, params.id);
  q.deleteProject.run(project.id);
  sendJson(res, 200, { ok: true });
});

route('GET', '/api/projects/:id/export.csv', async ({ res, user, params }) => {
  const project = ownedProject(user, params.id);
  const rows = [['Title', 'Description', 'Status', 'Priority', 'Tags', 'Due Date', 'Comments', 'Created']];
  for (const row of q.projectTasks.all(project.id)) {
    const task = publicTask(row);
    rows.push([
      task.title,
      task.description,
      task.status,
      task.priority,
      task.tags.join(', '),
      task.dueDate || '',
      task.commentCount,
      task.createdAt,
    ]);
  }
  const csv = rows.map((cells) => cells.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const slug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${slug}-tasks.csv"`,
    'Content-Length': Buffer.byteLength(csv),
    'Cache-Control': 'no-store',
  });
  res.end(csv);
});

route('POST', '/api/projects/:id/tasks', async ({ req, res, user, params }) => {
  const project = ownedProject(user, params.id);
  assertWritable(project.archived);
  const input = validateTask(await readJson(req), { status: 'todo', priority: 'medium' });
  const id = Number(
    q.insertTask.run(
      project.id,
      input.title,
      input.description,
      input.status,
      input.priority,
      JSON.stringify(input.tags),
      input.dueDate,
      nowIso(),
    ).lastInsertRowid,
  );
  sendJson(res, 201, { task: publicTask(q.task.get(id, user.id)) });
});

route('PATCH', '/api/tasks/:id', async ({ req, res, user, params }) => {
  const row = ownedTask(user, params.id);
  assertWritable(row.project_archived);
  const input = validateTask(await readJson(req), publicTask(row));
  q.updateTask.run(
    input.title,
    input.description,
    input.status,
    input.priority,
    JSON.stringify(input.tags),
    input.dueDate,
    row.id,
  );
  sendJson(res, 200, { task: publicTask(q.task.get(row.id, user.id)) });
});

route('DELETE', '/api/tasks/:id', async ({ res, user, params }) => {
  const row = ownedTask(user, params.id);
  assertWritable(row.project_archived);
  q.deleteTask.run(row.id);
  sendJson(res, 200, { ok: true });
});

route('GET', '/api/tasks/:id/comments', async ({ res, user, params }) => {
  const row = ownedTask(user, params.id);
  sendJson(res, 200, { comments: q.taskComments.all(row.id).map(publicComment) });
});

route('POST', '/api/tasks/:id/comments', async ({ req, res, user, params }) => {
  const row = ownedTask(user, params.id);
  assertWritable(row.project_archived);
  const body = await readJson(req);
  const errors = {};
  const text = cleanText(body.body, { field: 'body', label: 'Comment', max: 5000, required: true, errors });
  if (Object.keys(errors).length) throw invalid(errors);
  const id = Number(q.insertComment.run(row.id, text, nowIso()).lastInsertRowid);
  sendJson(res, 201, { comment: publicComment(q.commentById.get(id)) });
});

route('DELETE', '/api/comments/:id', async ({ res, user, params }) => {
  const comment = q.comment.get(params.id, user.id);
  if (!comment) throw notFound('Comment not found.');
  assertWritable(comment.project_archived);
  q.deleteComment.run(comment.id);
  sendJson(res, 200, { ok: true });
});

route('PATCH', '/api/settings', async ({ req, res, user }) => {
  const body = await readJson(req);
  const errors = {};
  const name = cleanText('name' in body ? body.name : user.name, {
    field: 'name',
    label: 'Display name',
    max: 100,
    required: true,
    errors,
  });
  const timezone = 'timezone' in body ? body.timezone : user.timezone;
  if (!isValidTimezone(timezone)) errors.timezone = 'Choose a valid IANA timezone, such as America/New_York.';
  if (Object.keys(errors).length) throw invalid(errors);
  q.updateSettings.run(name, timezone, user.id);
  sendJson(res, 200, { user: publicUser(q.userById.get(user.id)) });
});

route('POST', '/api/settings/avatar', async ({ req, res, user }) => {
  const image = await readBody(req, AVATAR_LIMIT, AVATAR_SIZE_MESSAGE).catch((err) => {
    if (err.status === 413) throw new HttpError(413, AVATAR_SIZE_MESSAGE, { avatar: AVATAR_SIZE_MESSAGE });
    throw err;
  });
  const type = sniffImageType(image);
  if (!type) throw new HttpError(415, AVATAR_TYPE_MESSAGE, { avatar: AVATAR_TYPE_MESSAGE });
  q.updateAvatar.run(image, type, user.id);
  sendJson(res, 200, { user: publicUser(q.userById.get(user.id)) });
});

route('GET', '/api/avatar', async ({ res, user }) => {
  const row = q.avatar.get(user.id);
  if (!row || !row.avatar) throw notFound('No avatar uploaded.');
  const image = Buffer.from(row.avatar);
  res.writeHead(200, {
    'Content-Type': row.avatar_type,
    'Content-Length': image.length,
    'Cache-Control': 'private, no-cache',
  });
  res.end(image);
});

async function handleApi(req, res, pathname) {
  const matches = routes
    .map((entry) => ({ entry, match: entry.regex.exec(pathname) }))
    .filter((candidate) => candidate.match);
  if (!matches.length) throw notFound();
  const found = matches.find((candidate) => candidate.entry.method === req.method);
  if (!found) throw new HttpError(405, 'Method not allowed.');

  // Reject cross-site writes: browsers always send Origin on non-GET fetches and forms.
  if (req.method !== 'GET') {
    const origin = req.headers.origin;
    if (origin) {
      let originHost = null;
      try {
        originHost = new URL(origin).host;
      } catch {
        /* malformed origin is rejected below */
      }
      if (originHost !== req.headers.host) throw new HttpError(403, 'Cross-site requests are not allowed.');
    }
  }

  const user = currentUser(req);
  if (found.entry.auth && !user) throw new HttpError(401, 'Please log in to continue.');
  const params = {};
  for (const [key, value] of Object.entries(found.match.groups || {})) params[key] = Number(value);
  await found.entry.handler({ req, res, user, params });
}

/* ------------------------------------------------------------------ */
/* Pages and static assets                                             */
/* ------------------------------------------------------------------ */

const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function serveAsset(res, pathname) {
  const relative = pathname.slice('/assets/'.length);
  const file = path.join(PUBLIC_DIR, relative);
  const type = MIME[path.extname(file)];
  if (!type || !file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const body = fs.readFileSync(file);
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'no-cache' });
  res.end(body);
}

function servePage(res, status, user) {
  const boot = JSON.stringify({ user: user ? publicUser(user) : null }).replace(/</g, '\\u003c');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sprintwise</title>
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/assets/styles.css">
</head>
<body>
<div id="app"></div>
<noscript><p class="noscript">Sprintwise needs JavaScript enabled to run.</p></noscript>
<script id="boot" type="application/json">${boot}</script>
<script src="/assets/app.js"></script>
</body>
</html>
`;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'Cache-Control': 'no-store',
  });
  res.end(html);
}

const GUEST_PAGES = /^\/(login|signup)\/?$/;
const USER_PAGES = /^\/(dashboard|settings|projects\/\d+)\/?$/;
const PUBLIC_PAGES = /^\/pricing\/?$/;

function handlePage(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }
  const user = currentUser(req);
  if (pathname === '/') return redirect(res, user ? '/dashboard' : '/login');
  if (GUEST_PAGES.test(pathname)) return user ? redirect(res, '/dashboard') : servePage(res, 200, null);
  if (USER_PAGES.test(pathname)) return user ? servePage(res, 200, user) : redirect(res, '/login');
  if (PUBLIC_PAGES.test(pathname)) return servePage(res, 200, user);
  return servePage(res, 404, user);
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  try {
    if (pathname.startsWith('/api/')) await handleApi(req, res, pathname);
    else if (pathname.startsWith('/assets/')) serveAsset(res, pathname);
    else if (pathname === '/favicon.ico') redirect(res, '/assets/favicon.svg');
    else handlePage(req, res, pathname);
  } catch (err) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (err instanceof HttpError) {
      sendJson(res, err.status, { error: err.message, ...(err.fields ? { fields: err.fields } : {}) });
    } else {
      console.error(err);
      sendJson(res, 500, { error: 'Something went wrong. Please try again.' });
    }
  }
});

q.purgeSessions.run(Date.now());
setInterval(() => q.purgeSessions.run(Date.now()), 60 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`Sprintwise is running at http://localhost:${PORT}`);
});
