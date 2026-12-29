import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { initDatabase } from './db.js';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  createSession,
  deleteSession,
  getAuthenticatedUser,
  hashPassword,
  serializeUser,
  verifyPassword,
} from './auth.js';
import {
  escapeCsvCell,
  getTodayInTimezone,
  isValidEmail,
  normalizeEmail,
  normalizeTags,
  parseMultipartFormData,
  slugifyFilename,
  VALID_PRIORITIES,
  VALID_STATUSES,
  validateAvatarUpload,
  validateDueDate,
  validateTimezone,
} from './validation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DEFAULT_DB_PATH = path.join(ROOT_DIR, 'data', 'workspace.db');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readBodyBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let exceeded = false;

    req.on('data', (chunk) => {
      if (exceeded) return;
      total += chunk.length;
      if (total > maxBytes) {
        exceeded = true;
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (exceeded) {
        const err = new Error('Payload too large');
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        return;
      }
      resolve(Buffer.concat(chunks));
    });

    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBodyBuffer(req, 512 * 1024);
  if (buf.length === 0) return {};
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    const err = new Error('Invalid JSON payload.');
    err.code = 'BAD_JSON';
    throw err;
  }
}

function formatTask(row, today) {
  const tagsList = row.tags
    ? row.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
    : [];
  const isOverdue = Boolean(
    row.status !== 'done' && row.due_date && row.due_date < today
  );
  return {
    id: row.id,
    project_id: row.project_id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    tags: row.tags,
    tags_list: tagsList,
    due_date: row.due_date || null,
    is_overdue: isOverdue,
    comment_count: Number(row.comment_count || 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function formatProject(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    archived: Boolean(row.archived),
    open_tasks_count: Number(row.open_tasks_count || 0),
    completed_tasks_count: Number(row.completed_tasks_count || 0),
    overdue_tasks_count: Number(row.overdue_tasks_count || 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function createAppServer({ dbPath = DEFAULT_DB_PATH } = {}) {
  const db = initDatabase(dbPath);

  function fetchProjectWithCounts(userId, projectId, today) {
    return db
      .prepare(
        `SELECT p.*,
          COALESCE(SUM(CASE WHEN t.id IS NOT NULL AND t.status != 'done' THEN 1 ELSE 0 END), 0) AS open_tasks_count,
          COALESCE(SUM(CASE WHEN t.id IS NOT NULL AND t.status = 'done' THEN 1 ELSE 0 END), 0) AS completed_tasks_count,
          COALESCE(SUM(CASE WHEN t.id IS NOT NULL AND t.status != 'done' AND t.due_date IS NOT NULL AND t.due_date < ? THEN 1 ELSE 0 END), 0) AS overdue_tasks_count
         FROM projects p
         LEFT JOIN tasks t ON t.project_id = p.id
         WHERE p.id = ? AND p.user_id = ?
         GROUP BY p.id`
      )
      .get(today, projectId, userId);
  }

  function fetchTaskWithCount(userId, taskId) {
    return db
      .prepare(
        `SELECT t.*,
          (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count
         FROM tasks t
         WHERE t.id = ? AND t.user_id = ?`
      )
      .get(taskId, userId);
  }

  async function handleApi(req, res, url) {
    const method = req.method || 'GET';
    const pathname = url.pathname;

    // --- Auth Routes ---
    if (pathname === '/api/auth/signup' && method === 'POST') {
      const body = await readJsonBody(req);
      const fullName = String(body.full_name ?? '').trim();
      const email = normalizeEmail(body.email);
      const password = String(body.password ?? '');
      const requestedTz = typeof body.timezone === 'string' && validateTimezone(body.timezone)
        ? body.timezone.trim()
        : 'UTC';

      if (!fullName) {
        return sendJson(res, 400, { error: 'Full name is required.' });
      }
      if (fullName.length > 120) {
        return sendJson(res, 400, { error: 'Full name must be 120 characters or fewer.' });
      }
      if (!isValidEmail(email)) {
        return sendJson(res, 400, { error: 'Please enter a valid email address.' });
      }
      if (password.length < 6) {
        return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });
      }

      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) {
        return sendJson(res, 409, { error: 'An account with this email already exists.' });
      }

      const now = new Date().toISOString();
      const passwordHash = hashPassword(password);
      const result = db
        .prepare(
          'INSERT INTO users (full_name, email, password_hash, timezone, created_at) VALUES (?, ?, ?, ?, ?)'
        )
        .run(fullName, email, passwordHash, requestedTz, now);

      const userId = Number(result.lastInsertRowid);
      const session = createSession(db, userId);
      const userRow = db
        .prepare('SELECT id, full_name, email, timezone, avatar_mime, avatar_version, created_at FROM users WHERE id = ?')
        .get(userId);

      return sendJson(
        res,
        201,
        { user: serializeUser(userRow) },
        { 'Set-Cookie': buildSessionCookie(session.token, session.maxAgeSeconds) }
      );
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = await readJsonBody(req);
      const email = normalizeEmail(body.email);
      const password = String(body.password ?? '');

      if (!email || !password) {
        return sendJson(res, 400, { error: 'Email and password are required.' });
      }

      const userRow = db
        .prepare(
          'SELECT id, full_name, email, password_hash, timezone, avatar_mime, avatar_version, created_at FROM users WHERE email = ?'
        )
        .get(email);

      if (!userRow || !verifyPassword(password, userRow.password_hash)) {
        return sendJson(res, 401, { error: 'Invalid email or password.' });
      }

      const session = createSession(db, userRow.id);
      return sendJson(
        res,
        200,
        { user: serializeUser(userRow) },
        { 'Set-Cookie': buildSessionCookie(session.token, session.maxAgeSeconds) }
      );
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      deleteSession(db, req);
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': buildClearSessionCookie() }
      );
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      const user = getAuthenticatedUser(db, req);
      return sendJson(res, 200, { user: user || null });
    }

    // --- All routes below require authentication ---
    const user = getAuthenticatedUser(db, req);
    if (!user) {
      return sendJson(res, 401, { error: 'Authentication required.' });
    }

    const today = getTodayInTimezone(user.timezone);

    // --- Dashboard ---
    if (pathname === '/api/dashboard' && method === 'GET') {
      const projectCounts = db
        .prepare(
          `SELECT
            COALESCE(SUM(CASE WHEN archived = 0 THEN 1 ELSE 0 END), 0) AS active_projects,
            COALESCE(SUM(CASE WHEN archived = 1 THEN 1 ELSE 0 END), 0) AS archived_projects
           FROM projects
           WHERE user_id = ?`
        )
        .get(user.id);

      const taskCounts = db
        .prepare(
          `SELECT
            COALESCE(SUM(CASE WHEN status != 'done' THEN 1 ELSE 0 END), 0) AS open_tasks,
            COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0) AS completed_tasks,
            COALESCE(SUM(CASE WHEN status != 'done' AND due_date IS NOT NULL AND due_date < ? THEN 1 ELSE 0 END), 0) AS overdue_tasks
           FROM tasks
           WHERE user_id = ?`
        )
        .get(today, user.id);

      const projectRows = db
        .prepare(
          `SELECT p.*,
            COALESCE(SUM(CASE WHEN t.id IS NOT NULL AND t.status != 'done' THEN 1 ELSE 0 END), 0) AS open_tasks_count,
            COALESCE(SUM(CASE WHEN t.id IS NOT NULL AND t.status = 'done' THEN 1 ELSE 0 END), 0) AS completed_tasks_count,
            COALESCE(SUM(CASE WHEN t.id IS NOT NULL AND t.status != 'done' AND t.due_date IS NOT NULL AND t.due_date < ? THEN 1 ELSE 0 END), 0) AS overdue_tasks_count
           FROM projects p
           LEFT JOIN tasks t ON t.project_id = p.id
           WHERE p.user_id = ?
           GROUP BY p.id
           ORDER BY p.created_at DESC, p.id DESC`
        )
        .all(today, user.id);

      return sendJson(res, 200, {
        summary: {
          active_projects: Number(projectCounts.active_projects || 0),
          archived_projects: Number(projectCounts.archived_projects || 0),
          open_tasks: Number(taskCounts.open_tasks || 0),
          completed_tasks: Number(taskCounts.completed_tasks || 0),
          overdue_tasks: Number(taskCounts.overdue_tasks || 0),
          today,
          timezone: user.timezone,
        },
        projects: projectRows.map(formatProject),
      });
    }

    // --- Projects Collection ---
    if (pathname === '/api/projects' && method === 'GET') {
      const statusParam = url.searchParams.get('status') || 'all';
      let whereClause = 'p.user_id = ?';
      const params = [today, user.id];
      if (statusParam === 'active') {
        whereClause += ' AND p.archived = 0';
      } else if (statusParam === 'archived') {
        whereClause += ' AND p.archived = 1';
      }

      const rows = db
        .prepare(
          `SELECT p.*,
            COALESCE(SUM(CASE WHEN t.id IS NOT NULL AND t.status != 'done' THEN 1 ELSE 0 END), 0) AS open_tasks_count,
            COALESCE(SUM(CASE WHEN t.id IS NOT NULL AND t.status = 'done' THEN 1 ELSE 0 END), 0) AS completed_tasks_count,
            COALESCE(SUM(CASE WHEN t.id IS NOT NULL AND t.status != 'done' AND t.due_date IS NOT NULL AND t.due_date < ? THEN 1 ELSE 0 END), 0) AS overdue_tasks_count
           FROM projects p
           LEFT JOIN tasks t ON t.project_id = p.id
           WHERE ${whereClause}
           GROUP BY p.id
           ORDER BY p.created_at DESC, p.id DESC`
        )
        .all(...params);

      return sendJson(res, 200, { projects: rows.map(formatProject) });
    }

    if (pathname === '/api/projects' && method === 'POST') {
      const body = await readJsonBody(req);
      const name = String(body.name ?? '').trim();
      const description = String(body.description ?? '').trim();

      if (!name) {
        return sendJson(res, 400, { error: 'Project name is required.' });
      }
      if (name.length > 120) {
        return sendJson(res, 400, { error: 'Project name must be 120 characters or fewer.' });
      }

      const now = new Date().toISOString();
      const resInsert = db
        .prepare(
          'INSERT INTO projects (user_id, name, description, archived, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)'
        )
        .run(user.id, name, description, now, now);

      const created = fetchProjectWithCounts(user.id, Number(resInsert.lastInsertRowid), today);
      return sendJson(res, 201, { project: formatProject(created) });
    }

    // --- Export Project CSV ---
    const exportMatch = /^\/api\/projects\/(\d+)\/export\.csv$/.exec(pathname);
    if (exportMatch && method === 'GET') {
      const projectId = Number(exportMatch[1]);
      const project = db
        .prepare('SELECT id, name FROM projects WHERE id = ? AND user_id = ?')
        .get(projectId, user.id);

      if (!project) {
        return sendJson(res, 404, { error: 'Project not found.' });
      }

      const taskRows = db
        .prepare(
          `SELECT t.*,
            (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count
           FROM tasks t
           WHERE t.project_id = ? AND t.user_id = ?
           ORDER BY t.created_at DESC, t.id DESC`
        )
        .all(projectId, user.id);

      const header = [
        'id',
        'title',
        'description',
        'status',
        'priority',
        'tags',
        'due_date',
        'comments_count',
        'created_at',
      ].join(',');

      const lines = [header];
      for (const row of taskRows) {
        lines.push(
          [
            escapeCsvCell(row.id),
            escapeCsvCell(row.title),
            escapeCsvCell(row.description),
            escapeCsvCell(row.status),
            escapeCsvCell(row.priority),
            escapeCsvCell(row.tags),
            escapeCsvCell(row.due_date ?? ''),
            escapeCsvCell(row.comment_count ?? 0),
            escapeCsvCell(row.created_at),
          ].join(',')
        );
      }

      const csv = lines.join('\r\n') + '\r\n';
      const filename = `${slugifyFilename(project.name)}-tasks.csv`;
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      });
      res.end(csv);
      return;
    }

    // --- Project Tasks Collection ---
    const projTasksMatch = /^\/api\/projects\/(\d+)\/tasks$/.exec(pathname);
    if (projTasksMatch && method === 'POST') {
      const projectId = Number(projTasksMatch[1]);
      const project = db
        .prepare('SELECT id, archived FROM projects WHERE id = ? AND user_id = ?')
        .get(projectId, user.id);

      if (!project) {
        return sendJson(res, 404, { error: 'Project not found.' });
      }
      if (project.archived) {
        return sendJson(res, 403, { error: 'Archived projects are read-only. Restore the project to add tasks.' });
      }

      const body = await readJsonBody(req);
      const title = String(body.title ?? '').trim();
      const description = String(body.description ?? '').trim();
      const status = body.status !== undefined ? String(body.status) : 'todo';
      const priority = body.priority !== undefined ? String(body.priority) : 'medium';
      const tags = normalizeTags(body.tags);
      const dueCheck = validateDueDate(body.due_date);

      if (!title) {
        return sendJson(res, 400, { error: 'Task title is required.' });
      }
      if (title.length > 200) {
        return sendJson(res, 400, { error: 'Task title must be 200 characters or fewer.' });
      }
      if (!VALID_STATUSES.has(status)) {
        return sendJson(res, 400, { error: 'Invalid status. Use todo, in_progress, or done.' });
      }
      if (!VALID_PRIORITIES.has(priority)) {
        return sendJson(res, 400, { error: 'Invalid priority. Use low, medium, or high.' });
      }
      if (!dueCheck.ok) {
        return sendJson(res, 400, { error: dueCheck.error });
      }

      const now = new Date().toISOString();
      const insertRes = db
        .prepare(
          `INSERT INTO tasks (project_id, user_id, title, description, status, priority, tags, due_date, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(projectId, user.id, title, description, status, priority, tags, dueCheck.value, now, now);

      const created = fetchTaskWithCount(user.id, Number(insertRes.lastInsertRowid));
      return sendJson(res, 201, { task: formatTask(created, today) });
    }

    // --- Single Project ---
    const projMatch = /^\/api\/projects\/(\d+)$/.exec(pathname);
    if (projMatch) {
      const projectId = Number(projMatch[1]);

      if (method === 'GET') {
        const projectRow = fetchProjectWithCounts(user.id, projectId, today);
        if (!projectRow) {
          return sendJson(res, 404, { error: 'Project not found.' });
        }
        const taskRows = db
          .prepare(
            `SELECT t.*,
              (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count
             FROM tasks t
             WHERE t.project_id = ? AND t.user_id = ?
             ORDER BY t.created_at DESC, t.id DESC`
          )
          .all(projectId, user.id);

        return sendJson(res, 200, {
          project: formatProject(projectRow),
          tasks: taskRows.map((row) => formatTask(row, today)),
          today,
          timezone: user.timezone,
        });
      }

      if (method === 'PATCH') {
        const existing = db
          .prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?')
          .get(projectId, user.id);
        if (!existing) {
          return sendJson(res, 404, { error: 'Project not found.' });
        }

        const body = await readJsonBody(req);
        const name = body.name !== undefined ? String(body.name).trim() : existing.name;
        const description =
          body.description !== undefined ? String(body.description).trim() : existing.description;
        const archived =
          body.archived !== undefined ? (body.archived ? 1 : 0) : existing.archived;

        if (!name) {
          return sendJson(res, 400, { error: 'Project name is required.' });
        }
        if (name.length > 120) {
          return sendJson(res, 400, { error: 'Project name must be 120 characters or fewer.' });
        }

        const now = new Date().toISOString();
        db.prepare(
          'UPDATE projects SET name = ?, description = ?, archived = ?, updated_at = ? WHERE id = ? AND user_id = ?'
        ).run(name, description, archived, now, projectId, user.id);

        const updated = fetchProjectWithCounts(user.id, projectId, today);
        return sendJson(res, 200, { project: formatProject(updated) });
      }

      if (method === 'DELETE') {
        const existing = db
          .prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?')
          .get(projectId, user.id);
        if (!existing) {
          return sendJson(res, 404, { error: 'Project not found.' });
        }
        db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(projectId, user.id);
        return sendJson(res, 200, { ok: true, id: projectId });
      }
    }

    // --- Task Comments ---
    const taskCommentsMatch = /^\/api\/tasks\/(\d+)\/comments$/.exec(pathname);
    if (taskCommentsMatch) {
      const taskId = Number(taskCommentsMatch[1]);
      const taskRow = db
        .prepare(
          `SELECT t.id, t.project_id, p.archived
           FROM tasks t
           JOIN projects p ON p.id = t.project_id
           WHERE t.id = ? AND t.user_id = ?`
        )
        .get(taskId, user.id);

      if (!taskRow) {
        return sendJson(res, 404, { error: 'Task not found.' });
      }

      if (method === 'GET') {
        const comments = db
          .prepare(
            'SELECT id, task_id, body, created_at FROM comments WHERE task_id = ? AND user_id = ? ORDER BY created_at ASC, id ASC'
          )
          .all(taskId, user.id);
        return sendJson(res, 200, { comments });
      }

      if (method === 'POST') {
        if (taskRow.archived) {
          return sendJson(res, 403, { error: 'Archived projects are read-only. Restore the project to add comments.' });
        }
        const body = await readJsonBody(req);
        const text = String(body.body ?? '').trim();
        if (!text) {
          return sendJson(res, 400, { error: 'Comment cannot be empty.' });
        }
        if (text.length > 2000) {
          return sendJson(res, 400, { error: 'Comment must be 2000 characters or fewer.' });
        }
        const now = new Date().toISOString();
        const insertRes = db
          .prepare('INSERT INTO comments (task_id, user_id, body, created_at) VALUES (?, ?, ?, ?)')
          .run(taskId, user.id, text, now);

        const comment = db
          .prepare('SELECT id, task_id, body, created_at FROM comments WHERE id = ?')
          .get(Number(insertRes.lastInsertRowid));
        const countRow = db
          .prepare('SELECT COUNT(*) AS count FROM comments WHERE task_id = ?')
          .get(taskId);

        return sendJson(res, 201, {
          comment,
          comment_count: Number(countRow.count || 0),
        });
      }
    }

    // --- Single Comment ---
    const commentMatch = /^\/api\/comments\/(\d+)$/.exec(pathname);
    if (commentMatch && method === 'DELETE') {
      const commentId = Number(commentMatch[1]);
      const commentRow = db
        .prepare(
          `SELECT c.id, c.task_id, p.archived
           FROM comments c
           JOIN tasks t ON t.id = c.task_id
           JOIN projects p ON p.id = t.project_id
           WHERE c.id = ? AND c.user_id = ?`
        )
        .get(commentId, user.id);

      if (!commentRow) {
        return sendJson(res, 404, { error: 'Comment not found.' });
      }
      if (commentRow.archived) {
        return sendJson(res, 403, { error: 'Archived projects are read-only. Restore the project to delete comments.' });
      }

      db.prepare('DELETE FROM comments WHERE id = ? AND user_id = ?').run(commentId, user.id);
      const countRow = db
        .prepare('SELECT COUNT(*) AS count FROM comments WHERE task_id = ?')
        .get(commentRow.task_id);

      return sendJson(res, 200, {
        ok: true,
        id: commentId,
        task_id: commentRow.task_id,
        comment_count: Number(countRow.count || 0),
      });
    }

    // --- Single Task ---
    const taskMatch = /^\/api\/tasks\/(\d+)$/.exec(pathname);
    if (taskMatch) {
      const taskId = Number(taskMatch[1]);
      const existing = db
        .prepare(
          `SELECT t.*, p.archived
           FROM tasks t
           JOIN projects p ON p.id = t.project_id
           WHERE t.id = ? AND t.user_id = ?`
        )
        .get(taskId, user.id);

      if (!existing) {
        return sendJson(res, 404, { error: 'Task not found.' });
      }

      if (method === 'PATCH') {
        if (existing.archived) {
          return sendJson(res, 403, { error: 'Archived projects are read-only. Restore the project to edit tasks.' });
        }

        const body = await readJsonBody(req);
        const title = body.title !== undefined ? String(body.title).trim() : existing.title;
        const description =
          body.description !== undefined ? String(body.description).trim() : existing.description;
        const status = body.status !== undefined ? String(body.status) : existing.status;
        const priority = body.priority !== undefined ? String(body.priority) : existing.priority;
        const tags = body.tags !== undefined ? normalizeTags(body.tags) : existing.tags;

        let dueDate = existing.due_date;
        if (body.due_date !== undefined) {
          const dueCheck = validateDueDate(body.due_date);
          if (!dueCheck.ok) {
            return sendJson(res, 400, { error: dueCheck.error });
          }
          dueDate = dueCheck.value;
        }

        if (!title) {
          return sendJson(res, 400, { error: 'Task title is required.' });
        }
        if (title.length > 200) {
          return sendJson(res, 400, { error: 'Task title must be 200 characters or fewer.' });
        }
        if (!VALID_STATUSES.has(status)) {
          return sendJson(res, 400, { error: 'Invalid status. Use todo, in_progress, or done.' });
        }
        if (!VALID_PRIORITIES.has(priority)) {
          return sendJson(res, 400, { error: 'Invalid priority. Use low, medium, or high.' });
        }

        const now = new Date().toISOString();
        db.prepare(
          `UPDATE tasks
           SET title = ?, description = ?, status = ?, priority = ?, tags = ?, due_date = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`
        ).run(title, description, status, priority, tags, dueDate, now, taskId, user.id);

        const updated = fetchTaskWithCount(user.id, taskId);
        return sendJson(res, 200, { task: formatTask(updated, today) });
      }

      if (method === 'DELETE') {
        if (existing.archived) {
          return sendJson(res, 403, { error: 'Archived projects are read-only. Restore the project to delete tasks.' });
        }
        db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?').run(taskId, user.id);
        return sendJson(res, 200, { ok: true, id: taskId });
      }
    }

    // --- Settings ---
    if (pathname === '/api/settings' && method === 'PATCH') {
      const body = await readJsonBody(req);
      const fullName =
        body.full_name !== undefined ? String(body.full_name).trim() : user.full_name;
      const timezone =
        body.timezone !== undefined ? String(body.timezone).trim() : user.timezone;

      if (!fullName) {
        return sendJson(res, 400, { error: 'Display name is required.' });
      }
      if (fullName.length > 120) {
        return sendJson(res, 400, { error: 'Display name must be 120 characters or fewer.' });
      }
      if (!validateTimezone(timezone)) {
        return sendJson(res, 400, { error: 'Please select a valid IANA timezone.' });
      }

      db.prepare('UPDATE users SET full_name = ?, timezone = ? WHERE id = ?').run(
        fullName,
        timezone,
        user.id
      );

      const updatedRow = db
        .prepare('SELECT id, full_name, email, timezone, avatar_mime, avatar_version, created_at FROM users WHERE id = ?')
        .get(user.id);

      return sendJson(res, 200, {
        user: serializeUser(updatedRow),
        today: getTodayInTimezone(timezone),
      });
    }

    if (pathname === '/api/settings/avatar' && method === 'GET') {
      const row = db
        .prepare('SELECT avatar_data, avatar_mime FROM users WHERE id = ?')
        .get(user.id);

      if (!row || !row.avatar_data || !row.avatar_mime) {
        return sendJson(res, 404, { error: 'No avatar uploaded.' });
      }

      const buf = Buffer.from(row.avatar_data);
      res.writeHead(200, {
        'Content-Type': row.avatar_mime,
        'Content-Length': buf.length,
        'Cache-Control': 'private, max-age=3600',
      });
      res.end(buf);
      return;
    }

    if (pathname === '/api/settings/avatar' && method === 'POST') {
      const contentType = req.headers['content-type'] || '';
      if (!contentType.toLowerCase().includes('multipart/form-data')) {
        return sendJson(res, 400, { error: 'Expected multipart/form-data upload.' });
      }

      // Allow reading slightly above 2MB so we can return a clean 400 error if the file exceeds 2MB
      const rawBuf = await readBodyBuffer(req, 6 * 1024 * 1024);
      const parts = parseMultipartFormData(rawBuf, contentType);
      const filePart = parts?.find((p) => p.name === 'avatar' || p.filename !== null);

      if (!filePart) {
        return sendJson(res, 400, { error: 'Please select a PNG or JPEG image file.' });
      }

      const check = validateAvatarUpload(filePart.data, filePart.contentType);
      if (!check.ok) {
        return sendJson(res, 400, { error: check.error });
      }

      db.prepare(
        'UPDATE users SET avatar_data = ?, avatar_mime = ?, avatar_version = avatar_version + 1 WHERE id = ?'
      ).run(filePart.data, check.mime, user.id);

      const updatedRow = db
        .prepare('SELECT id, full_name, email, timezone, avatar_mime, avatar_version, created_at FROM users WHERE id = ?')
        .get(user.id);

      return sendJson(res, 200, { user: serializeUser(updatedRow) });
    }

    return sendJson(res, 404, { error: 'API endpoint not found.' });
  }

  function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const decoded = decodeURIComponent(pathname);
    const hasExtension = path.extname(decoded) !== '';

    let filePath;
    if (hasExtension) {
      const candidate = path.resolve(PUBLIC_DIR, `.${decoded}`);
      if (!candidate.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      filePath = candidate;
    } else {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    }

    fs.readFile(filePath, (err, content) => {
      if (err) {
        if (hasExtension) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Failed to load application');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
      } else {
        serveStatic(req, res, url.pathname);
      }
    } catch (err) {
      if (err && err.code === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, { error: 'Avatar image must be 2 MB or smaller.' });
      }
      if (err && err.code === 'BAD_JSON') {
        return sendJson(res, 400, { error: 'Invalid JSON request body.' });
      }
      console.error('Unhandled request error:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal server error.' });
      }
    }
  });

  server.on('close', () => {
    try {
      db.close();
    } catch {
      // ignore
    }
  });

  return { server, db };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  const dbPath = process.env.DB_PATH || DEFAULT_DB_PATH;
  const { server } = createAppServer({ dbPath });
  server.listen(port, host, () => {
    console.log(`SprintDesk workspace running at http://${host}:${port}`);
  });
}
