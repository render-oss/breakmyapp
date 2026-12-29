const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const SESSION_DAYS = 30;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec('PRAGMA foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    display_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    avatar_path TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo',
    priority TEXT NOT NULL DEFAULT 'medium',
    tags TEXT NOT NULL DEFAULT '',
    due_date TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

const STATUSES = new Set(['todo', 'in_progress', 'done']);
const PRIORITIES = new Set(['low', 'medium', 'high']);

function nowIso() {
  return new Date().toISOString();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const check = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (expected.length !== check.length) return false;
  return crypto.timingSafeEqual(expected, check);
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function todayInTimeZone(timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function normalizeTags(tags) {
  if (tags == null || tags === '') return '';
  if (Array.isArray(tags)) {
    return tags
      .map((tag) => String(tag).trim())
      .filter(Boolean)
      .join(', ');
  }
  return String(tags)
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
    .join(', ');
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    cookies[key] = decodeURIComponent(value);
  }
  return cookies;
}

function publicUser(user) {
  return {
    id: user.id,
    displayName: user.display_name,
    email: user.email,
    timezone: user.timezone,
    avatarUrl: user.avatar_path ? `/uploads/${path.basename(user.avatar_path)}` : null,
  };
}

function getUserBySession(req) {
  const sid = parseCookies(req).sid;
  if (!sid) return null;
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sid);
  if (!session) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
    return null;
  }
  return db.prepare('SELECT * FROM users WHERE id = ?').get(session.user_id) || null;
}

function setSessionCookie(res, sessionId) {
  const maxAge = SESSION_DAYS * 24 * 60 * 60;
  res.setHeader(
    'Set-Cookie',
    `sid=${encodeURIComponent(sessionId)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}`
  );
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
}

function createSession(userId) {
  const id = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run(id, userId, expires);
  return id;
}

function requireAuth(req, res, next) {
  const user = getUserBySession(req);
  if (!user) {
    res.status(401).json({ error: 'Please log in to continue.' });
    return;
  }
  req.user = user;
  next();
}

function getOwnedProject(userId, projectId) {
  return db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(projectId, userId);
}

function getOwnedTask(userId, taskId) {
  return db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(taskId, userId);
}

function taskWithCount(task) {
  const row = db.prepare('SELECT COUNT(*) AS count FROM comments WHERE task_id = ?').get(task.id);
  return {
    id: task.id,
    projectId: task.project_id,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    tags: task.tags,
    dueDate: task.due_date,
    commentCount: row.count,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
  };
}

function projectSummary(project) {
  const counts = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status != 'done' THEN 1 ELSE 0 END) AS open_tasks,
         SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS completed_tasks
       FROM tasks WHERE project_id = ?`
    )
    .get(project.id);
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    archived: Boolean(project.archived),
    openTasks: counts.open_tasks || 0,
    completedTasks: counts.completed_tasks || 0,
    createdAt: project.created_at,
    updatedAt: project.updated_at,
  };
}

function csvEscape(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function detectImageType(buffer) {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }
  return null;
}

function validateTaskPayload(body, { partial = false } = {}) {
  const errors = [];
  const data = {};

  if (!partial || body.title !== undefined) {
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) errors.push('Title is required.');
    else data.title = title;
  }

  if (!partial || body.description !== undefined) {
    data.description = typeof body.description === 'string' ? body.description.trim() : '';
  }

  if (!partial || body.status !== undefined) {
    const status = body.status == null || body.status === '' ? 'todo' : String(body.status);
    if (!STATUSES.has(status)) errors.push('Status must be todo, in_progress, or done.');
    else data.status = status;
  }

  if (!partial || body.priority !== undefined) {
    const priority = body.priority == null || body.priority === '' ? 'medium' : String(body.priority);
    if (!PRIORITIES.has(priority)) errors.push('Priority must be low, medium, or high.');
    else data.priority = priority;
  }

  if (!partial || body.tags !== undefined) {
    data.tags = normalizeTags(body.tags);
  }

  if (!partial || body.dueDate !== undefined) {
    if (body.dueDate == null || body.dueDate === '') {
      data.dueDate = null;
    } else if (!isValidDateString(String(body.dueDate))) {
      errors.push('Due date must be a real calendar date in YYYY-MM-DD format.');
    } else {
      data.dueDate = String(body.dueDate);
    }
  }

  return { errors, data };
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AVATAR_BYTES },
});

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(path.join(ROOT, 'public')));

app.post('/api/signup', (req, res) => {
  const displayName = typeof req.body.fullName === 'string' ? req.body.fullName.trim() : '';
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const timezone = isValidTimeZone(req.body.timezone) ? req.body.timezone : 'UTC';

  if (!displayName) return res.status(400).json({ error: 'Full name is required.' });
  if (!isValidEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) return res.status(409).json({ error: 'An account with that email already exists.' });

  const result = db
    .prepare(
      'INSERT INTO users (display_name, email, password_hash, timezone, created_at) VALUES (?, ?, ?, ?, ?)'
    )
    .run(displayName, email, hashPassword(password), timezone, nowIso());

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(result.lastInsertRowid);
  setSessionCookie(res, createSession(user.id));
  res.status(201).json({ user: publicUser(user) });
});

app.post('/api/login', (req, res) => {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  setSessionCookie(res, createSession(user.id));
  res.json({ user: publicUser(user) });
});

app.post('/api/logout', (req, res) => {
  const sid = parseCookies(req).sid;
  if (sid) db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const user = getUserBySession(req);
  if (!user) return res.status(401).json({ error: 'Please log in to continue.' });
  res.json({ user: publicUser(user) });
});

app.get('/api/dashboard', requireAuth, (req, res) => {
  const status = req.query.status === 'archived' ? 'archived' : 'active';
  const archivedFlag = status === 'archived' ? 1 : 0;
  const today = todayInTimeZone(req.user.timezone);

  const activeProjects = db
    .prepare('SELECT COUNT(*) AS count FROM projects WHERE user_id = ? AND archived = 0')
    .get(req.user.id).count;

  const taskStats = db
    .prepare(
      `SELECT
         SUM(CASE WHEN t.status != 'done' THEN 1 ELSE 0 END) AS open_tasks,
         SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) AS completed_tasks,
         SUM(CASE WHEN t.status != 'done' AND t.due_date IS NOT NULL AND t.due_date < ? THEN 1 ELSE 0 END) AS overdue_tasks
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
       WHERE t.user_id = ? AND p.archived = 0`
    )
    .get(today, req.user.id);

  const projects = db
    .prepare('SELECT * FROM projects WHERE user_id = ? AND archived = ? ORDER BY updated_at DESC')
    .all(req.user.id, archivedFlag)
    .map(projectSummary);

  res.json({
    stats: {
      activeProjects,
      openTasks: taskStats.open_tasks || 0,
      completedTasks: taskStats.completed_tasks || 0,
      overdueTasks: taskStats.overdue_tasks || 0,
    },
    projects,
    today,
    timezone: req.user.timezone,
  });
});

app.get('/api/projects', requireAuth, (req, res) => {
  const archivedFlag = req.query.status === 'archived' ? 1 : 0;
  const projects = db
    .prepare('SELECT * FROM projects WHERE user_id = ? AND archived = ? ORDER BY updated_at DESC')
    .all(req.user.id, archivedFlag)
    .map(projectSummary);
  res.json({ projects });
});

app.post('/api/projects', requireAuth, (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  const description = typeof req.body.description === 'string' ? req.body.description.trim() : '';
  if (!name) return res.status(400).json({ error: 'Project name is required.' });

  const stamp = nowIso();
  const result = db
    .prepare(
      'INSERT INTO projects (user_id, name, description, archived, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)'
    )
    .run(req.user.id, name, description, stamp, stamp);
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ project: projectSummary(project) });
});

app.get('/api/projects/:id', requireAuth, (req, res) => {
  const project = getOwnedProject(req.user.id, Number(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  res.json({ project: projectSummary(project) });
});

app.patch('/api/projects/:id', requireAuth, (req, res) => {
  const project = getOwnedProject(req.user.id, Number(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found.' });

  const name = req.body.name !== undefined ? String(req.body.name).trim() : project.name;
  const description =
    req.body.description !== undefined ? String(req.body.description).trim() : project.description;
  if (!name) return res.status(400).json({ error: 'Project name is required.' });

  db.prepare('UPDATE projects SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(
    name,
    description,
    nowIso(),
    project.id
  );
  const updated = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
  res.json({ project: projectSummary(updated) });
});

app.post('/api/projects/:id/archive', requireAuth, (req, res) => {
  const project = getOwnedProject(req.user.id, Number(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  db.prepare('UPDATE projects SET archived = 1, updated_at = ? WHERE id = ?').run(nowIso(), project.id);
  const updated = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
  res.json({ project: projectSummary(updated) });
});

app.post('/api/projects/:id/restore', requireAuth, (req, res) => {
  const project = getOwnedProject(req.user.id, Number(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  db.prepare('UPDATE projects SET archived = 0, updated_at = ? WHERE id = ?').run(nowIso(), project.id);
  const updated = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
  res.json({ project: projectSummary(updated) });
});

app.delete('/api/projects/:id', requireAuth, (req, res) => {
  const project = getOwnedProject(req.user.id, Number(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  db.prepare('DELETE FROM comments WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)').run(project.id);
  db.prepare('DELETE FROM tasks WHERE project_id = ?').run(project.id);
  db.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
  res.json({ ok: true });
});

app.get('/api/projects/:id/tasks', requireAuth, (req, res) => {
  const project = getOwnedProject(req.user.id, Number(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  const tasks = db
    .prepare('SELECT * FROM tasks WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC')
    .all(project.id, req.user.id)
    .map(taskWithCount);
  res.json({ tasks, project: projectSummary(project) });
});

app.post('/api/projects/:id/tasks', requireAuth, (req, res) => {
  const project = getOwnedProject(req.user.id, Number(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  if (project.archived) return res.status(403).json({ error: 'Archived projects are read-only until restored.' });

  const { errors, data } = validateTaskPayload(req.body);
  if (errors.length) return res.status(400).json({ error: errors[0] });

  const stamp = nowIso();
  const result = db
    .prepare(
      `INSERT INTO tasks (project_id, user_id, title, description, status, priority, tags, due_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      project.id,
      req.user.id,
      data.title,
      data.description,
      data.status,
      data.priority,
      data.tags,
      data.dueDate,
      stamp,
      stamp
    );
  db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(stamp, project.id);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ task: taskWithCount(task) });
});

app.get('/api/projects/:id/export', requireAuth, (req, res) => {
  const project = getOwnedProject(req.user.id, Number(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  const tasks = db
    .prepare('SELECT * FROM tasks WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC')
    .all(project.id, req.user.id)
    .map(taskWithCount);

  const header = ['title', 'description', 'status', 'priority', 'tags', 'due_date', 'comment_count'];
  const lines = [header.join(',')];
  for (const task of tasks) {
    lines.push(
      [
        csvEscape(task.title),
        csvEscape(task.description),
        csvEscape(task.status),
        csvEscape(task.priority),
        csvEscape(task.tags),
        csvEscape(task.dueDate || ''),
        csvEscape(task.commentCount),
      ].join(',')
    );
  }

  const filename = `${project.name.replace(/[^\w.-]+/g, '_') || 'project'}-tasks.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(lines.join('\n'));
});

app.get('/api/tasks/:id', requireAuth, (req, res) => {
  const task = getOwnedTask(req.user.id, Number(req.params.id));
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  const comments = db
    .prepare('SELECT id, body, created_at FROM comments WHERE task_id = ? AND user_id = ? ORDER BY created_at ASC')
    .all(task.id, req.user.id)
    .map((comment) => ({
      id: comment.id,
      body: comment.body,
      createdAt: comment.created_at,
    }));
  res.json({ task: taskWithCount(task), comments });
});

app.patch('/api/tasks/:id', requireAuth, (req, res) => {
  const task = getOwnedTask(req.user.id, Number(req.params.id));
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  const project = getOwnedProject(req.user.id, task.project_id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  if (project.archived) return res.status(403).json({ error: 'Archived projects are read-only until restored.' });

  const { errors, data } = validateTaskPayload(req.body, { partial: true });
  if (errors.length) return res.status(400).json({ error: errors[0] });

  const next = {
    title: data.title !== undefined ? data.title : task.title,
    description: data.description !== undefined ? data.description : task.description,
    status: data.status !== undefined ? data.status : task.status,
    priority: data.priority !== undefined ? data.priority : task.priority,
    tags: data.tags !== undefined ? data.tags : task.tags,
    dueDate: data.dueDate !== undefined ? data.dueDate : task.due_date,
  };

  const stamp = nowIso();
  db.prepare(
    `UPDATE tasks
     SET title = ?, description = ?, status = ?, priority = ?, tags = ?, due_date = ?, updated_at = ?
     WHERE id = ?`
  ).run(next.title, next.description, next.status, next.priority, next.tags, next.dueDate, stamp, task.id);
  db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(stamp, project.id);
  const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
  res.json({ task: taskWithCount(updated) });
});

app.delete('/api/tasks/:id', requireAuth, (req, res) => {
  const task = getOwnedTask(req.user.id, Number(req.params.id));
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  const project = getOwnedProject(req.user.id, task.project_id);
  if (project && project.archived) {
    return res.status(403).json({ error: 'Archived projects are read-only until restored.' });
  }
  db.prepare('DELETE FROM comments WHERE task_id = ?').run(task.id);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);
  res.json({ ok: true });
});

app.post('/api/tasks/:id/comments', requireAuth, (req, res) => {
  const task = getOwnedTask(req.user.id, Number(req.params.id));
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  const project = getOwnedProject(req.user.id, task.project_id);
  if (project && project.archived) {
    return res.status(403).json({ error: 'Archived projects are read-only until restored.' });
  }
  const body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  if (!body) return res.status(400).json({ error: 'Comment cannot be empty.' });

  const result = db
    .prepare('INSERT INTO comments (task_id, user_id, body, created_at) VALUES (?, ?, ?, ?)')
    .run(task.id, req.user.id, body, nowIso());
  const comment = db.prepare('SELECT id, body, created_at FROM comments WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({
    comment: { id: comment.id, body: comment.body, createdAt: comment.created_at },
    task: taskWithCount(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id)),
  });
});

app.delete('/api/comments/:id', requireAuth, (req, res) => {
  const comment = db
    .prepare('SELECT * FROM comments WHERE id = ? AND user_id = ?')
    .get(Number(req.params.id), req.user.id);
  if (!comment) return res.status(404).json({ error: 'Comment not found.' });
  const task = getOwnedTask(req.user.id, comment.task_id);
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  const project = getOwnedProject(req.user.id, task.project_id);
  if (project && project.archived) {
    return res.status(403).json({ error: 'Archived projects are read-only until restored.' });
  }
  db.prepare('DELETE FROM comments WHERE id = ?').run(comment.id);
  res.json({ ok: true, task: taskWithCount(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id)) });
});

app.patch('/api/settings', requireAuth, (req, res) => {
  const displayName =
    req.body.displayName !== undefined ? String(req.body.displayName).trim() : req.user.display_name;
  const timezone = req.body.timezone !== undefined ? String(req.body.timezone).trim() : req.user.timezone;
  if (!displayName) return res.status(400).json({ error: 'Display name is required.' });
  if (!isValidTimeZone(timezone)) return res.status(400).json({ error: 'Enter a valid IANA timezone.' });

  db.prepare('UPDATE users SET display_name = ?, timezone = ? WHERE id = ?').run(
    displayName,
    timezone,
    req.user.id
  );
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ user: publicUser(user), today: todayInTimeZone(user.timezone) });
});

app.post('/api/settings/avatar', requireAuth, (req, res) => {
  upload.single('avatar')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'Avatar must be 2 MB or smaller.' });
      }
      return res.status(400).json({ error: 'Could not upload that file.' });
    }
    if (!req.file) return res.status(400).json({ error: 'Choose a PNG or JPEG image to upload.' });
    if (req.file.size > MAX_AVATAR_BYTES) {
      return res.status(400).json({ error: 'Avatar must be 2 MB or smaller.' });
    }

    const kind = detectImageType(req.file.buffer);
    const mime = req.file.mimetype;
    if (!kind || (mime !== 'image/png' && mime !== 'image/jpeg')) {
      return res.status(400).json({ error: 'Avatar must be a PNG or JPEG image.' });
    }

    const ext = kind === 'png' ? 'png' : 'jpg';
    const filename = `${req.user.id}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
    const dest = path.join(UPLOAD_DIR, filename);
    fs.writeFileSync(dest, req.file.buffer);

    if (req.user.avatar_path) {
      const previous = path.join(UPLOAD_DIR, path.basename(req.user.avatar_path));
      if (fs.existsSync(previous)) fs.unlinkSync(previous);
    }

    db.prepare('UPDATE users SET avatar_path = ? WHERE id = ?').run(filename, req.user.id);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    res.json({ user: publicUser(user) });
  });
});

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found.' });
  }
  res.sendFile(path.join(ROOT, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Sprintboard running at http://localhost:${PORT}`);
});
