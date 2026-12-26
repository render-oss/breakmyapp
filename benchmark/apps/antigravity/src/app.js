const fs = require('node:fs');
const path = require('node:path');
const {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  hashPassword,
  verifyPassword,
  hashToken,
  createSessionToken,
  parseCookies,
  buildSessionCookie,
  buildClearSessionCookie
} = require('./auth');
const {
  VALID_TIMEZONES,
  renderHome,
  renderPricing,
  renderSignup,
  renderLogin,
  renderDashboard,
  renderProject,
  renderSettings,
  renderError
} = require('./views');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MAX_BODY_BYTES = 64 * 1024;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const VALID_PRIORITIES = new Set(['low', 'medium', 'high']);

function sendHtml(res, statusCode, html, extraHeaders = {}) {
  const body = Buffer.from(html, 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function redirect(res, location, extraHeaders = {}) {
  res.writeHead(303, {
    Location: location,
    ...extraHeaders
  });
  res.end();
}

function readFormBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const params = new URLSearchParams(raw);
      const result = Object.create(null);
      for (const [k, v] of params.entries()) {
        result[k] = v;
      }
      resolve(result);
    });

    req.on('error', reject);
  });
}

function safeReturnPath(input, fallback) {
  if (typeof input !== 'string') return fallback;
  if (!input.startsWith('/') || input.startsWith('//')) return fallback;
  return input;
}

function isValidCalendarDate(str) {
  if (!DATE_REGEX.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function createApp(db) {
  const staticAssets = {
    '/styles.css': {
      file: path.join(PUBLIC_DIR, 'styles.css'),
      contentType: 'text/css; charset=utf-8'
    },
    '/app.js': {
      file: path.join(PUBLIC_DIR, 'app.js'),
      contentType: 'application/javascript; charset=utf-8'
    }
  };

  function getSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) return { user: null, tokenHash: null };
    const tokenHash = hashToken(token);
    const user = db.findSessionUser(tokenHash);
    if (!user) return { user: null, tokenHash: null };
    return { user, tokenHash };
  }

  function startSession(userId) {
    const token = createSessionToken();
    const tokenHash = hashToken(token);
    db.createSession({
      tokenHash,
      userId,
      expiresAt: Date.now() + SESSION_TTL_MS
    });
    return buildSessionCookie(token);
  }

  return async function handleRequest(req, res) {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      const method = req.method.toUpperCase();

      // Static files
      if (method === 'GET' && Object.prototype.hasOwnProperty.call(staticAssets, pathname)) {
        const asset = staticAssets[pathname];
        const content = fs.readFileSync(asset.file);
        res.writeHead(200, {
          'Content-Type': asset.contentType,
          'Content-Length': content.length,
          'Cache-Control': 'public, max-age=300'
        });
        res.end(content);
        return;
      }

      const { user, tokenHash } = getSession(req);

      // Home
      if (pathname === '/' && method === 'GET') {
        if (user) {
          redirect(res, '/dashboard');
          return;
        }
        sendHtml(res, 200, renderHome({ user: null }));
        return;
      }

      // Pricing
      if (pathname === '/pricing' && method === 'GET') {
        sendHtml(res, 200, renderPricing({ user }));
        return;
      }

      // Signup
      if (pathname === '/signup' && method === 'GET') {
        sendHtml(res, 200, renderSignup({ user }));
        return;
      }

      if (pathname === '/signup' && method === 'POST') {
        const form = await readFormBody(req);
        const name = (form.name || '').trim();
        const email = (form.email || '').trim().toLowerCase();
        const password = form.password || '';

        if (!name || name.length > 100) {
          sendHtml(
            res,
            400,
            renderSignup({
              user,
              error: 'Please enter your name (up to 100 characters).',
              values: { name, email }
            })
          );
          return;
        }

        if (!EMAIL_REGEX.test(email) || email.length > 255) {
          sendHtml(
            res,
            400,
            renderSignup({
              user,
              error: 'Please enter a valid email address.',
              values: { name, email }
            })
          );
          return;
        }

        if (password.length < 6) {
          sendHtml(
            res,
            400,
            renderSignup({
              user,
              error: 'Password must be at least 6 characters long.',
              values: { name, email }
            })
          );
          return;
        }

        if (db.findUserByEmail(email)) {
          sendHtml(
            res,
            409,
            renderSignup({
              user,
              error: 'An account with this email already exists.',
              values: { name, email }
            })
          );
          return;
        }

        const passwordHash = hashPassword(password);
        const userId = db.createUser({ name, email, passwordHash, timezone: 'UTC' });
        if (tokenHash) db.deleteSession(tokenHash);
        const cookie = startSession(userId);
        redirect(res, '/dashboard', { 'Set-Cookie': cookie });
        return;
      }

      // Login
      if (pathname === '/login' && method === 'GET') {
        sendHtml(res, 200, renderLogin({ user }));
        return;
      }

      if (pathname === '/login' && method === 'POST') {
        const form = await readFormBody(req);
        const email = (form.email || '').trim().toLowerCase();
        const password = form.password || '';

        const found = db.findUserByEmail(email);
        if (!found || !verifyPassword(password, found.password_hash)) {
          sendHtml(
            res,
            401,
            renderLogin({
              user,
              error: 'Invalid email or password.',
              values: { email }
            })
          );
          return;
        }

        if (tokenHash) db.deleteSession(tokenHash);
        const cookie = startSession(found.id);
        redirect(res, '/dashboard', { 'Set-Cookie': cookie });
        return;
      }

      // Logout
      if (pathname === '/logout' && method === 'POST') {
        if (tokenHash) {
          db.deleteSession(tokenHash);
        }
        redirect(res, '/login', { 'Set-Cookie': buildClearSessionCookie() });
        return;
      }

      // Protected routes require authentication
      const isProtected =
        pathname === '/dashboard' ||
        pathname === '/settings' ||
        pathname === '/projects' ||
        pathname.startsWith('/projects/');

      if (isProtected && !user) {
        redirect(res, '/login');
        return;
      }

      // Dashboard
      if (pathname === '/dashboard' && method === 'GET') {
        const statusParam = url.searchParams.get('status') === 'archived' ? 'archived' : 'active';
        const projects = db.listProjects(user.id, statusParam === 'archived');
        const counts = db.countProjectsByStatus(user.id);
        const error = url.searchParams.get('error') || '';
        sendHtml(
          res,
          200,
          renderDashboard({ user, projects, counts, status: statusParam, error })
        );
        return;
      }

      // Create project
      if (pathname === '/projects' && method === 'POST') {
        const form = await readFormBody(req);
        const name = (form.name || '').trim();
        if (!name || name.length > 120) {
          redirect(
            res,
            `/dashboard?error=${encodeURIComponent('Please enter a project name (up to 120 characters).')}`
          );
          return;
        }
        db.createProject(user.id, name);
        redirect(res, '/dashboard?status=active');
        return;
      }

      // Project detail: GET /projects/:id
      let match = /^\/projects\/(\d+)$/.exec(pathname);
      if (match && method === 'GET') {
        const projectId = Number(match[1]);
        const project = db.findProject(projectId, user.id);
        if (!project) {
          sendHtml(
            res,
            404,
            renderError({
              user,
              statusCode: 404,
              heading: 'Project not found',
              message: 'This project does not exist or you do not have access to it.'
            })
          );
          return;
        }
        const tasks = db.listTasks(project.id);
        const error = url.searchParams.get('error') || '';
        sendHtml(res, 200, renderProject({ user, project, tasks, error }));
        return;
      }

      // Rename project: POST /projects/:id/rename
      match = /^\/projects\/(\d+)\/rename$/.exec(pathname);
      if (match && method === 'POST') {
        const projectId = Number(match[1]);
        const form = await readFormBody(req);
        const name = (form.name || '').trim();
        const returnTo = safeReturnPath(form.returnTo, '/dashboard');
        if (!name || name.length > 120) {
          const sep = returnTo.includes('?') ? '&' : '?';
          redirect(
            res,
            `${returnTo}${sep}error=${encodeURIComponent('Project name cannot be empty.')}`
          );
          return;
        }
        const updated = db.renameProject(projectId, user.id, name);
        if (!updated) {
          sendHtml(
            res,
            404,
            renderError({
              user,
              statusCode: 404,
              heading: 'Project not found',
              message: 'Unable to rename this project.'
            })
          );
          return;
        }
        redirect(res, returnTo);
        return;
      }

      // Archive project: POST /projects/:id/archive
      match = /^\/projects\/(\d+)\/archive$/.exec(pathname);
      if (match && method === 'POST') {
        const projectId = Number(match[1]);
        const form = await readFormBody(req);
        const returnTo = safeReturnPath(form.returnTo, '/dashboard');
        const updated = db.setProjectArchived(projectId, user.id, true);
        if (!updated) {
          sendHtml(
            res,
            404,
            renderError({
              user,
              statusCode: 404,
              heading: 'Project not found',
              message: 'Unable to archive this project.'
            })
          );
          return;
        }
        redirect(res, returnTo);
        return;
      }

      // Add task: POST /projects/:id/tasks
      match = /^\/projects\/(\d+)\/tasks$/.exec(pathname);
      if (match && method === 'POST') {
        const projectId = Number(match[1]);
        const project = db.findProject(projectId, user.id);
        if (!project) {
          sendHtml(
            res,
            404,
            renderError({
              user,
              statusCode: 404,
              heading: 'Project not found',
              message: 'This project does not exist or you do not have access to it.'
            })
          );
          return;
        }

        const form = await readFormBody(req);
        const title = (form.title || '').trim();
        const dueDateRaw = (form.due_date || '').trim();
        const priority = (form.priority || 'medium').trim().toLowerCase();

        if (!title || title.length > 200) {
          redirect(
            res,
            `/projects/${projectId}?error=${encodeURIComponent('Please enter a task title (up to 200 characters).')}`
          );
          return;
        }

        if (dueDateRaw && !isValidCalendarDate(dueDateRaw)) {
          redirect(
            res,
            `/projects/${projectId}?error=${encodeURIComponent('Please enter a valid due date.')}`
          );
          return;
        }

        if (!VALID_PRIORITIES.has(priority)) {
          redirect(
            res,
            `/projects/${projectId}?error=${encodeURIComponent('Please select a valid priority.')}`
          );
          return;
        }

        db.createTask(projectId, {
          title,
          dueDate: dueDateRaw || null,
          priority
        });
        redirect(res, `/projects/${projectId}`);
        return;
      }

      // Toggle task done: POST /projects/:id/tasks/:taskId/toggle
      match = /^\/projects\/(\d+)\/tasks\/(\d+)\/toggle$/.exec(pathname);
      if (match && method === 'POST') {
        const projectId = Number(match[1]);
        const taskId = Number(match[2]);
        const toggled = db.toggleTaskDone(projectId, taskId, user.id);
        if (toggled === null) {
          sendHtml(
            res,
            404,
            renderError({
              user,
              statusCode: 404,
              heading: 'Task not found',
              message: 'This task does not exist or you do not have access to it.'
            })
          );
          return;
        }
        redirect(res, `/projects/${projectId}`);
        return;
      }

      // Delete task: POST /projects/:id/tasks/:taskId/delete
      match = /^\/projects\/(\d+)\/tasks\/(\d+)\/delete$/.exec(pathname);
      if (match && method === 'POST') {
        const projectId = Number(match[1]);
        const taskId = Number(match[2]);
        const deleted = db.deleteTask(projectId, taskId, user.id);
        if (!deleted) {
          sendHtml(
            res,
            404,
            renderError({
              user,
              statusCode: 404,
              heading: 'Task not found',
              message: 'This task does not exist or you do not have access to it.'
            })
          );
          return;
        }
        redirect(res, `/projects/${projectId}`);
        return;
      }

      // Settings: GET /settings
      if (pathname === '/settings' && method === 'GET') {
        const saved = url.searchParams.get('saved') === '1';
        sendHtml(res, 200, renderSettings({ user, saved }));
        return;
      }

      // Settings: POST /settings
      if (pathname === '/settings' && method === 'POST') {
        const form = await readFormBody(req);
        const name = (form.name || '').trim();
        const timezone = (form.timezone || '').trim();

        if (!name || name.length > 100) {
          sendHtml(
            res,
            400,
            renderSettings({
              user,
              error: 'Please enter a display name (up to 100 characters).',
              values: { name, timezone: VALID_TIMEZONES.has(timezone) ? timezone : user.timezone }
            })
          );
          return;
        }

        if (!VALID_TIMEZONES.has(timezone)) {
          sendHtml(
            res,
            400,
            renderSettings({
              user,
              error: 'Please select a valid timezone.',
              values: { name, timezone: user.timezone }
            })
          );
          return;
        }

        db.updateUserSettings(user.id, { name, timezone });
        redirect(res, '/settings?saved=1');
        return;
      }

      // Fallback 404
      sendHtml(
        res,
        404,
        renderError({
          user,
          statusCode: 404,
          heading: 'Page not found',
          message: 'The page you are looking for could not be found.'
        })
      );
    } catch (err) {
      const statusCode = err && err.statusCode ? err.statusCode : 500;
      console.error(err);
      sendHtml(
        res,
        statusCode,
        renderError({
          user: null,
          statusCode,
          heading: statusCode === 413 ? 'Payload too large' : 'Something went wrong',
          message:
            statusCode === 413
              ? 'Your submission was too large.'
              : 'An unexpected error occurred. Please try again.'
        })
      );
    }
  };
}

module.exports = { createApp };
