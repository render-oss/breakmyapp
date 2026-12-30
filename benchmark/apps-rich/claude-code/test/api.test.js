import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { todayIn } from '../server/api.js';
import { dueDateError, parseTags } from '../public/js/shared.js';

const dir = mkdtempSync(join(tmpdir(), 'baton-test-'));
let server;
let base;

before(async () => {
  server = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: '0', DATA_DIR: dir } });
  base = await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => { const m = /http:\S+/.exec(d); if (m) resolve(m[0]); });
    server.on('exit', () => reject(new Error('The server stopped early.')));
  });
});
after(() => {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
});

function client() {
  let cookie = '';
  return async (method, path, body, headers = {}) => {
    const raw = body instanceof Uint8Array;
    const res = await fetch(base + path, {
      method,
      headers: { cookie, ...(body && !raw && { 'Content-Type': 'application/json' }), ...headers },
      body: raw ? body : body && JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const buffer = Buffer.from(await res.arrayBuffer());
    const json = res.headers.get('content-type')?.includes('json') ? JSON.parse(buffer) : null;
    return { status: res.status, headers: res.headers, buffer, ...json };
  };
}

let n = 0;
async function member(extra = {}) {
  const call = client();
  const email = `user${++n}@example.com`;
  const { status } = await call('POST', '/api/signup', { name: 'Test User', email, password: 'password1', ...extra });
  assert.equal(status, 201);
  return { call, email };
}

test('due dates must exist on the calendar', () => {
  for (const ok of ['', '2026-01-31', '2024-02-29', '2000-02-29']) assert.equal(dueDateError(ok), null, ok);
  for (const bad of ['2026-02-30', '2026-02-29', '1900-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-1-1', '01/02/2026']) {
    assert.ok(dueDateError(bad), bad);
  }
});

test('tags are trimmed and deduplicated', () => {
  assert.deepEqual(parseTags(' api, ,UI,Api ,front   end'), ['api', 'UI', 'front end']);
});

test('today depends on the timezone', () => {
  const at = new Date('2026-03-10T11:30:00Z');
  assert.equal(todayIn('Pacific/Kiritimati', at), '2026-03-11');
  assert.equal(todayIn('Pacific/Pago_Pago', at), '2026-03-10');
  assert.equal(todayIn('Pacific/Pago_Pago', new Date('2026-03-10T10:59:00Z')), '2026-03-09');
});

test('sign up, log out and log in', async () => {
  const { call, email } = await member();
  assert.equal((await client()('POST', '/api/signup', { name: 'X', email: email.toUpperCase(), password: 'password1' })).status, 409);
  const bad = await client()('POST', '/api/signup', { name: ' ', email: 'nope', password: 'short' });
  assert.equal(bad.status, 422);
  assert.deepEqual(Object.keys(bad.fields), ['name', 'email', 'password']);
  await call('POST', '/api/logout');
  assert.equal((await call('GET', '/api/dashboard')).status, 401);
  assert.equal((await call('POST', '/api/login', { email, password: 'wrong-one' })).status, 401);
  assert.equal((await call('POST', '/api/login', { email, password: 'password1' })).status, 200);
  assert.equal((await call('GET', '/api/dashboard')).status, 200);
});

test('members cannot reach each other’s records', async () => {
  const { call: a } = await member();
  const { call: b } = await member();
  const { project } = await a('POST', '/api/projects', { name: 'Private' });
  const { task } = await a('POST', `/api/projects/${project.id}/tasks`, { title: 'Secret' });
  const { comment } = await a('POST', `/api/tasks/${task.id}/comments`, { body: 'Hush' });
  const attempts = [
    ['GET', `/api/projects/${project.id}`], ['PATCH', `/api/projects/${project.id}`, { name: 'x' }],
    ['DELETE', `/api/projects/${project.id}`], ['GET', `/api/projects/${project.id}/export.csv`],
    ['POST', `/api/projects/${project.id}/tasks`, { title: 'x' }], ['PATCH', `/api/tasks/${task.id}`, { title: 'x' }],
    ['DELETE', `/api/tasks/${task.id}`], ['GET', `/api/tasks/${task.id}/comments`],
    ['POST', `/api/tasks/${task.id}/comments`, { body: 'x' }], ['DELETE', `/api/comments/${comment.id}`],
  ];
  for (const [method, path, body] of attempts) {
    assert.equal((await b(method, path, body)).status, 404, `${method} ${path}`);
    assert.equal((await client()(method, path, body)).status, 401, `${method} ${path}`);
  }
  assert.equal((await b('GET', '/api/dashboard')).projects.length, 0);
  assert.equal((await a('GET', `/api/projects/${project.id}`)).tasks[0].comment_count, 1);
});

test('archived projects are read-only until restored', async () => {
  const { call } = await member();
  const { project } = await call('POST', '/api/projects', { name: 'P' });
  const url = `/api/projects/${project.id}`;
  const { task } = await call('POST', `${url}/tasks`, { title: 'T' });
  const { comment } = await call('POST', `/api/tasks/${task.id}/comments`, { body: 'C' });
  await call('PATCH', url, { archived: true });
  assert.equal((await call('PATCH', url, { name: 'Q' })).status, 409);
  assert.equal((await call('POST', `${url}/tasks`, { title: 'U' })).status, 409);
  assert.equal((await call('PATCH', `/api/tasks/${task.id}`, { status: 'done' })).status, 409);
  assert.equal((await call('DELETE', `/api/tasks/${task.id}`)).status, 409);
  assert.equal((await call('POST', `/api/tasks/${task.id}/comments`, { body: 'D' })).status, 409);
  assert.equal((await call('DELETE', `/api/comments/${comment.id}`)).status, 409);
  assert.equal((await call('GET', '/api/dashboard')).summary.active_projects, 0);
  await call('PATCH', url, { archived: false });
  assert.equal((await call('PATCH', url, { name: 'Q' })).project.name, 'Q');
});

test('task validation and overdue counts follow the saved timezone', async () => {
  const { call } = await member({ timezone: 'Pacific/Pago_Pago' });
  const { project } = await call('POST', '/api/projects', { name: 'P' });
  const url = `/api/projects/${project.id}/tasks`;
  const bad = await call('POST', url, { title: '', due_date: '2026-02-30', status: 'nope' });
  assert.equal(bad.status, 422);
  assert.deepEqual(Object.keys(bad.fields).sort(), ['due_date', 'status', 'title']);

  // Kiritimati is always a calendar day ahead of Pago Pago.
  await call('POST', url, { title: 'Due today in Pago Pago', due_date: todayIn('Pacific/Pago_Pago') });
  await call('POST', url, { title: 'Old but done', due_date: '2020-01-01', status: 'done' });
  assert.equal((await call('GET', '/api/dashboard')).summary.overdue_tasks, 0);
  assert.equal((await call('PATCH', '/api/me', { timezone: 'Pacific/Kiritimati' })).status, 200);
  assert.deepEqual((await call('GET', '/api/dashboard')).summary, {
    active_projects: 1, open_tasks: 1, completed_tasks: 1, overdue_tasks: 1,
  });
  for (const timezone of ['Mars/Base', '+05:30', '']) {
    assert.equal((await call('PATCH', '/api/me', { timezone })).status, 422, timezone);
  }
});

test('CSV export quotes text and defuses formulas', async () => {
  const { call } = await member();
  const { project } = await call('POST', '/api/projects', { name: 'Été / Plan' });
  await call('POST', `/api/projects/${project.id}/tasks`, { title: 'Say "hi", ok', description: 'a\nb', tags: 'x, y' });
  await call('POST', `/api/projects/${project.id}/tasks`, { title: '=1+1' });
  const res = await call('GET', `/api/projects/${project.id}/export.csv`);
  const csv = res.buffer.toString('utf8');
  assert.match(res.headers.get('content-disposition'), /attachment; filename="ete-plan-tasks\.csv"/);
  assert.ok(csv.includes('"Say ""hi"", ok","a\nb",todo,medium,"x, y"'));
  assert.ok(csv.includes("\r\n'=1+1,"));
});

test('avatars must be PNG or JPEG and at most 2 MB', async () => {
  const { call } = await member();
  const limit = 2 * 1024 * 1024;
  const png = (size) => {
    const b = Buffer.alloc(size);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return b;
  };
  const type = { 'Content-Type': 'image/png' };
  assert.equal((await call('PUT', '/api/me/avatar', Buffer.from('GIF89a not a png'), type)).status, 415);
  assert.equal((await call('PUT', '/api/me/avatar', png(limit + 1), type)).status, 413);
  const ok = await call('PUT', '/api/me/avatar', png(limit), type);
  assert.equal(ok.status, 200);
  const image = await call('GET', ok.user.avatar_url);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.buffer.length, limit);
});

test('requests from other sites are refused', async () => {
  const { call } = await member();
  assert.equal((await call('POST', '/api/projects', { name: 'x' }, { origin: 'https://evil.example' })).status, 403);
});
