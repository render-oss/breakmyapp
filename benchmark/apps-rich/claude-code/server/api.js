import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { AVATAR_MAX_BYTES } from '../public/js/shared.js';
import {
  HttpError, commentInput, imageType, isTimezone, projectInput, projectPatch,
  settingsInput, signupInput, taskInput, taskPatch,
} from './validate.js';

const scryptAsync = promisify(scrypt);
const SESSION_DAYS = 30;
const COOKIE = 'baton_session';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  return timingSafeEqual(await scryptAsync(password, salt, 64), key);
}

/** Today's date as YYYY-MM-DD in the given timezone. */
export function todayIn(timeZone, at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(at);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year').padStart(4, '0')}-${get('month')}-${get('day')}`;
}

function csvCell(value) {
  let text = String(value ?? '');
  // Stop spreadsheets from running user text as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function createApi(db) {
  const cache = new Map();
  const sql = (text) => {
    if (!cache.has(text)) cache.set(text, db.prepare(text));
    return cache.get(text);
  };

  // Compared against when the email is unknown, so both cases take the same time.
  const decoyHash = hashPassword(randomBytes(16).toString('hex'));

  const publicUser = (u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    timezone: u.timezone,
    avatar_url: u.avatar_version ? `/api/me/avatar?v=${u.avatar_version}` : null,
  });

  const USER_COLUMNS = 'id, name, email, password_hash, timezone, avatar_type, avatar_version';
  const userById = (id) => sql(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(id);

  const readToken = (req) =>
    (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

  const sessionCookie = (req, token, maxAge) =>
    `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${
      req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;

  function startSession(req, res, userId) {
    const token = randomBytes(32).toString('base64url');
    const seconds = SESSION_DAYS * 86400;
    sql('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    sql('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(sha256(token), userId, Date.now() + seconds * 1000);
    res.setHeader('Set-Cookie', sessionCookie(req, token, seconds));
  }

  function currentUser(req) {
    const token = readToken(req);
    if (!token) return null;
    const session = sql('SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?')
      .get(sha256(token), Date.now());
    return session ? userById(session.user_id) : null;
  }

  // ---- Ownership checks. Someone else's record looks the same as a missing one.

  function ownProject(user, id) {
    const project = sql('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(id, user.id);
    if (!project) throw new HttpError(404, 'Project not found.');
    return { ...project, archived: Boolean(project.archived) };
  }

  function writable(project) {
    if (project.archived) {
      throw new HttpError(409, 'This project is archived. Restore it to make changes.');
    }
    return project;
  }

  function ownTask(user, id) {
    const task = sql(`
      SELECT t.*, (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count
      FROM tasks t JOIN projects p ON p.id = t.project_id
      WHERE t.id = ? AND p.user_id = ?`).get(id, user.id);
    if (!task) throw new HttpError(404, 'Task not found.');
    return task;
  }

  const taskView = (today) => (t) => ({
    ...t,
    tags: JSON.parse(t.tags),
    overdue: Boolean(t.due_date && t.status !== 'done' && t.due_date < today),
  });

  const oneTask = (user, id) => taskView(todayIn(user.timezone))(ownTask(user, id));

  const projectTasks = (user, projectId) => sql(`
    SELECT t.*, (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count
    FROM tasks t WHERE t.project_id = ? ORDER BY t.id DESC`)
    .all(projectId).map(taskView(todayIn(user.timezone)));

  function updateRow(table, id, values) {
    const keys = Object.keys(values);
    if (!keys.length) return;
    // Table and column names come from the code and validation rules, never from the request.
    sql(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...Object.values(values), id);
  }

  // ---- Routes: [method, pattern, handler, { open }]

  const routes = [
    ['POST', '/api/signup', async ({ req, res, body }) => {
      const input = signupInput(body);
      const taken = new HttpError(409, 'An account with this email already exists.', {
        email: 'An account with this email already exists.',
      });
      if (sql('SELECT 1 FROM users WHERE email = ?').get(input.email)) throw taken;
      const hash = await hashPassword(input.password);
      let id;
      try {
        id = sql('INSERT INTO users (name, email, password_hash, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(input.name, input.email, hash, isTimezone(body.timezone) ? body.timezone : 'UTC', now())
          .lastInsertRowid;
      } catch (err) {
        if (/UNIQUE/.test(err.message)) throw taken;
        throw err;
      }
      startSession(req, res, id);
      return { status: 201, json: { user: publicUser(userById(id)) } };
    }, { open: true }],

    ['POST', '/api/login', async ({ req, res, body }) => {
      const email = String(body.email ?? '').trim().toLowerCase();
      const password = String(body.password ?? '').slice(0, 200);
      const user = sql(`SELECT ${USER_COLUMNS} FROM users WHERE email = ?`).get(email);
      const ok = await verifyPassword(password, user?.password_hash ?? (await decoyHash));
      if (!user || !ok) throw new HttpError(401, 'That email and password don’t match an account.');
      startSession(req, res, user.id);
      return { json: { user: publicUser(user) } };
    }, { open: true }],

    ['POST', '/api/logout', ({ req, res }) => {
      const token = readToken(req);
      if (token) sql('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
      res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
      return { json: { ok: true } };
    }, { open: true }],

    ['GET', '/api/me', ({ user }) => ({ json: { user: user && publicUser(user) } }), { open: true }],

    ['PATCH', '/api/me', ({ user, body }) => {
      updateRow('users', user.id, settingsInput(body));
      return { json: { user: publicUser(userById(user.id)) } };
    }],

    ['PUT', '/api/me/avatar', ({ user, raw }) => {
      const type = imageType(raw);
      if (!type) throw new HttpError(415, 'That file isn’t a PNG or JPEG image. Choose a PNG or JPEG.');
      sql('UPDATE users SET avatar = ?, avatar_type = ?, avatar_version = avatar_version + 1 WHERE id = ?')
        .run(raw, type, user.id);
      return { json: { user: publicUser(userById(user.id)) } };
    }, { raw: true, limit: AVATAR_MAX_BYTES, tooLarge: 'That image is larger than 2 MB. Choose a smaller one.' }],

    ['GET', '/api/me/avatar', ({ user }) => {
      const row = sql('SELECT avatar, avatar_type FROM users WHERE id = ?').get(user.id);
      if (!row.avatar) throw new HttpError(404, 'No profile image.');
      return {
        body: Buffer.from(row.avatar),
        headers: { 'Content-Type': row.avatar_type, 'Cache-Control': 'private, no-cache' },
      };
    }],

    ['GET', '/api/dashboard', ({ user }) => {
      const projects = sql(`
        SELECT p.id, p.name, p.description, p.archived,
          COUNT(t.id) FILTER (WHERE t.status <> 'done') AS open_count,
          COUNT(t.id) FILTER (WHERE t.status = 'done') AS done_count,
          COUNT(t.id) FILTER (WHERE t.status <> 'done' AND t.due_date < ?) AS overdue_count
        FROM projects p LEFT JOIN tasks t ON t.project_id = p.id
        WHERE p.user_id = ? GROUP BY p.id ORDER BY p.id DESC`)
        .all(todayIn(user.timezone), user.id)
        .map((p) => ({ ...p, archived: Boolean(p.archived) }));
      // Archived work is set aside, so the summary covers active projects only.
      const active = projects.filter((p) => !p.archived);
      const sum = (key) => active.reduce((total, p) => total + p[key], 0);
      return {
        json: {
          summary: {
            active_projects: active.length,
            open_tasks: sum('open_count'),
            completed_tasks: sum('done_count'),
            overdue_tasks: sum('overdue_count'),
          },
          projects,
        },
      };
    }],

    ['POST', '/api/projects', ({ user, body }) => {
      const input = projectInput(body);
      const { lastInsertRowid } = sql('INSERT INTO projects (user_id, name, description, created_at) VALUES (?, ?, ?, ?)')
        .run(user.id, input.name, input.description, now());
      return { status: 201, json: { project: ownProject(user, lastInsertRowid) } };
    }],

    ['GET', '/api/projects/:id', ({ user, id }) => {
      const project = ownProject(user, id);
      return { json: { project, tasks: projectTasks(user, id) } };
    }],

    ['PATCH', '/api/projects/:id', ({ user, id, body }) => {
      const project = ownProject(user, id);
      const values = projectPatch(body);
      if (body.archived !== undefined && typeof body.archived !== 'boolean') {
        throw new HttpError(422, 'Archived must be true or false.');
      }
      const archived = body.archived ?? project.archived;
      if (Object.keys(values).length && archived) writable(project);
      updateRow('projects', id, { ...values, archived: Number(archived) });
      return { json: { project: ownProject(user, id) } };
    }],

    ['DELETE', '/api/projects/:id', ({ user, id }) => {
      ownProject(user, id);
      sql('DELETE FROM projects WHERE id = ?').run(id);
      return { json: { ok: true } };
    }],

    ['GET', '/api/projects/:id/export.csv', ({ user, id }) => {
      const project = ownProject(user, id);
      const header = ['Title', 'Description', 'Status', 'Priority', 'Tags', 'Due date', 'Comments', 'Created'];
      const rows = projectTasks(user, id).map((t) => [
        t.title, t.description, t.status, t.priority, t.tags.join(', '), t.due_date, t.comment_count, t.created_at,
      ]);
      const csv = [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
      const slug = project.name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
      return {
        // The byte order mark makes Excel read accented characters correctly.
        body: Buffer.from(`\uFEFF${csv}\r\n`),
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${slug || 'project'}-tasks.csv"`,
          'Cache-Control': 'no-store',
        },
      };
    }],

    ['POST', '/api/projects/:id/tasks', ({ user, id, body }) => {
      writable(ownProject(user, id));
      const t = taskInput(body);
      const { lastInsertRowid } = sql(`
        INSERT INTO tasks (project_id, title, description, status, priority, tags, due_date, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, t.title, t.description, t.status, t.priority, JSON.stringify(t.tags), t.due_date, now());
      return { status: 201, json: { task: oneTask(user, lastInsertRowid) } };
    }],

    ['PATCH', '/api/tasks/:id', ({ user, id, body }) => {
      writable(ownProject(user, ownTask(user, id).project_id));
      const values = taskPatch(body);
      if (values.tags) values.tags = JSON.stringify(values.tags);
      updateRow('tasks', id, values);
      return { json: { task: oneTask(user, id) } };
    }],

    ['DELETE', '/api/tasks/:id', ({ user, id }) => {
      writable(ownProject(user, ownTask(user, id).project_id));
      sql('DELETE FROM tasks WHERE id = ?').run(id);
      return { json: { ok: true } };
    }],

    ['GET', '/api/tasks/:id/comments', ({ user, id }) => {
      ownTask(user, id);
      return { json: { comments: sql('SELECT * FROM comments WHERE task_id = ? ORDER BY id').all(id) } };
    }],

    ['POST', '/api/tasks/:id/comments', ({ user, id, body }) => {
      writable(ownProject(user, ownTask(user, id).project_id));
      const input = commentInput(body);
      const { lastInsertRowid } = sql('INSERT INTO comments (task_id, body, created_at) VALUES (?, ?, ?)')
        .run(id, input.body, now());
      return { status: 201, json: { comment: sql('SELECT * FROM comments WHERE id = ?').get(lastInsertRowid) } };
    }],

    ['DELETE', '/api/comments/:id', ({ user, id }) => {
      const comment = sql('SELECT * FROM comments WHERE id = ?').get(id);
      if (!comment) throw new HttpError(404, 'Comment not found.');
      writable(ownProject(user, ownTask(user, comment.task_id).project_id));
      sql('DELETE FROM comments WHERE id = ?').run(id);
      return { json: { ok: true } };
    }],
  ].map(([method, pattern, handler, options = {}]) => ({
    method,
    regex: new RegExp(`^${pattern.replaceAll('.', '\\.').replace(':id', '(\\d{1,15})')}$`),
    handler,
    options,
  }));

  /** Finds the route and signed-in user before the body is read. */
  function match(req, pathname) {
    const hits = routes.filter((r) => r.regex.test(pathname));
    if (!hits.length) throw new HttpError(404, 'Not found.');
    const route = hits.find((r) => r.method === req.method);
    if (!route) throw new HttpError(405, 'Method not allowed.');
    const user = currentUser(req);
    if (!user && !route.options.open) throw new HttpError(401, 'Log in to continue.');
    const id = route.regex.exec(pathname)[1];
    return { route, user, id: id && Number(id) };
  }

  return { match };
}
