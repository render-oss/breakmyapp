import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const port = Number(process.env.PORT || 3000);
const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.DATA_DIR || path.join(root, '.data');
mkdirSync(dataDir, { recursive: true });
const file = path.join(dataDir, 'db.json');
const db = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { users: [], projects: [], tasks: [], sessions: [] };
const save = () => writeFileSync(file, JSON.stringify(db));
const id = () => randomBytes(16).toString('hex');
const cleanUser = u => ({ id: u.id, name: u.name, email: u.email, timezone: u.timezone });
const text = (v, max = 120) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max;
function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
async function api(req, res, url) {
  let body = {};
  if (['POST', 'PATCH'].includes(req.method)) {
    let raw = '';
    for await (const part of req) { raw += part; if (raw.length > 20000) fail('Request too large.', 413); }
    try { body = JSON.parse(raw || '{}'); } catch { fail('Invalid request.'); }
  }
  const token = /(?:^|;\s*)session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
  const session = db.sessions.find(s => s.token === token && s.expires > Date.now());
  const user = db.users.find(u => u.id === session?.userId);
  const send = (value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
  const route = url.pathname;
  if (route === '/api/signup' && req.method === 'POST') {
    if (!text(body.name, 80)) fail('Please enter your name (up to 80 characters).');
    if (!text(body.email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) fail('Please enter a valid email address.');
    if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 200) fail('Use a password between 8 and 200 characters.');
    const email = body.email.trim().toLowerCase();
    if (db.users.some(u => u.email === email)) fail('This email already has an account. Please log in.', 409);
    const salt = id();
    const u = { id: id(), name: body.name.trim(), email, salt, password: scryptSync(body.password, salt, 64).toString('hex'), timezone: 'America/Los_Angeles' };
    try { if (body.timezone) { new Intl.DateTimeFormat('en', { timeZone: body.timezone }); u.timezone = body.timezone; } } catch {}
    db.users.push(u);
    const token = id(); db.sessions.push({ token, userId: u.id, expires: Date.now() + 7 * 86400000 }); save();
    res.setHeader('Set-Cookie', `session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`);
    return send({ user: cleanUser(u) }, 201);
  }
  if (route === '/api/login' && req.method === 'POST') {
    const u = db.users.find(u => u.email === String(body.email).trim().toLowerCase());
    const valid = u && typeof body.password === 'string' && body.password.length <= 200 && timingSafeEqual(Buffer.from(u.password, 'hex'), scryptSync(body.password, u.salt, 64));
    if (!valid) fail('Email or password is incorrect.', 401);
    const token = id(); db.sessions.push({ token, userId: u.id, expires: Date.now() + 7 * 86400000 }); save();
    res.setHeader('Set-Cookie', `session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`);
    return send({ user: cleanUser(u) });
  }
  if (route === '/api/logout' && req.method === 'POST') { db.sessions = db.sessions.filter(s => s.token !== token); save(); res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'); return send({ ok: true }); }
  if (route === '/api/me' && req.method === 'GET') return send({ user: user ? cleanUser(user) : null });
  if (!user) fail('Please log in to continue.', 401);
  if (route === '/api/me' && req.method === 'PATCH') {
    if (!text(body.name, 80)) fail('Please enter your display name (up to 80 characters).');
    try { new Intl.DateTimeFormat('en', { timeZone: body.timezone }); if (!body.timezone) throw Error(); } catch { fail('Please choose a valid timezone.'); }
    user.name = body.name.trim(); user.timezone = body.timezone; save(); return send({ user: cleanUser(user) });
  }
  if (route === '/api/projects' && req.method === 'GET') return send({ projects: db.projects.filter(p => p.userId === user.id).map(p => ({ ...p, tasks: db.tasks.filter(t => t.projectId === p.id) })) });
  if (route === '/api/projects' && req.method === 'POST') {
    if (!text(body.name)) fail('Enter a project name (up to 120 characters).');
    const p = { id: id(), userId: user.id, name: body.name.trim(), archived: false, color: db.projects.filter(p => p.userId === user.id).length % 6, createdAt: new Date().toISOString() };
    db.projects.push(p); save(); return send({ project: { ...p, tasks: [] } }, 201);
  }
  const match = /^\/api\/projects\/([^/]+)(?:\/tasks(?:\/([^/]+))?)?$/.exec(route);
  if (match) {
    const p = db.projects.find(p => p.id === match[1] && p.userId === user.id);
    if (!p) fail('Project not found.', 404);
    if (route.endsWith(p.id) && req.method === 'PATCH') {
      if (body.name !== undefined) { if (!text(body.name)) fail('Enter a project name (up to 120 characters).'); p.name = body.name.trim(); }
      if (typeof body.archived === 'boolean') p.archived = body.archived;
      save(); return send({ project: p });
    }
    if (route.endsWith('/tasks') && req.method === 'POST') {
      if (p.archived) fail('Restore this project to add tasks.');
      if (!text(body.title, 240)) fail('Enter a task title (up to 240 characters).');
      if (!['low', 'medium', 'high'].includes(body.priority)) fail('Choose a priority.');
      if (body.dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) || isNaN(Date.parse(body.dueDate)) || new Date(body.dueDate).toISOString().slice(0, 10) !== body.dueDate)) fail('Enter a valid due date.');
      const t = { id: id(), projectId: p.id, title: body.title.trim(), dueDate: body.dueDate || null, priority: body.priority, done: false };
      db.tasks.push(t); save(); return send({ task: t }, 201);
    }
    const t = db.tasks.find(t => t.id === match[2] && t.projectId === p.id);
    if (t && req.method === 'PATCH') { if (typeof body.done !== 'boolean') fail('Invalid task status.'); t.done = body.done; save(); return send({ task: t }); }
    if (t && req.method === 'DELETE') { db.tasks = db.tasks.filter(task => task !== t); save(); return send({ ok: true }); }
  }
  fail('Not found.', 404);
}
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const assets = { '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
    const [name, mime] = assets[url.pathname] || ['index.html', 'text/html'];
    res.writeHead(200, { 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff' }); res.end(readFileSync(path.join(root, 'public', name)));
  } catch (error) { res.writeHead(error.status || 500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: error.status ? error.message : 'Something went wrong. Please try again.' })); }
}).listen(port, '0.0.0.0', () => console.log(`Taskly is running at http://localhost:${port}`));
