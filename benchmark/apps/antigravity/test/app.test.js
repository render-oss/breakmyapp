const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createDatabase } = require('../src/db');
const { createApp } = require('../src/app');

function startTestServer() {
  const db = createDatabase(':memory:');
  const server = http.createServer(createApp(db));
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            server.close(() => {
              db.close();
              done();
            });
          })
      });
    });
  });
}

async function request(baseUrl, path, { method = 'GET', cookie = '', form = null } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  let body;
  if (form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(form).toString();
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body,
    redirect: 'manual'
  });
  const text = await res.text();
  const setCookie = res.headers.get('set-cookie') || '';
  const cookiePair = setCookie ? setCookie.split(';')[0] : '';
  return {
    status: res.status,
    location: res.headers.get('location') || '',
    contentType: res.headers.get('content-type') || '',
    cookie: cookiePair,
    text
  };
}

test('End-to-end SaaS team task tracker flows', async () => {
  const srv = await startTestServer();
  try {
    // 1. Public home, pricing, and static assets
    const home = await request(srv.baseUrl, '/');
    assert.equal(home.status, 200);
    assert.match(home.text, /name="viewport"/);
    assert.match(home.text, /href="\/signup"/);

    const pricing = await request(srv.baseUrl, '/pricing');
    assert.equal(pricing.status, 200);
    assert.match(pricing.text, /Starter/);
    assert.match(pricing.text, /Team/);
    assert.match(pricing.text, /Business/);
    const signupLinks = pricing.text.match(/href="\/signup"/g) || [];
    assert.ok(signupLinks.length >= 3, 'Expected signup CTAs for all three plans');

    const css = await request(srv.baseUrl, '/styles.css');
    assert.equal(css.status, 200);
    assert.match(css.contentType, /text\/css/);
    assert.match(css.text, /@media \(max-width: 640px\)/);

    const js = await request(srv.baseUrl, '/app.js');
    assert.equal(js.status, 200);
    assert.match(js.contentType, /application\/javascript/);

    // Protected routes redirect when logged out
    for (const protectedPath of ['/dashboard', '/settings', '/projects/1']) {
      const r = await request(srv.baseUrl, protectedPath);
      assert.equal(r.status, 303);
      assert.equal(r.location, '/login');
    }

    // 2. Sign up validation & creation
    const weakSignup = await request(srv.baseUrl, '/signup', {
      method: 'POST',
      form: { name: 'Alice', email: 'alice@example.com', password: '123' }
    });
    assert.equal(weakSignup.status, 400);

    const signup = await request(srv.baseUrl, '/signup', {
      method: 'POST',
      form: { name: 'Alice Smith', email: 'alice@example.com', password: 'password123' }
    });
    assert.equal(signup.status, 303);
    assert.equal(signup.location, '/dashboard');
    assert.ok(signup.cookie.startsWith('taskline_session='));

    // Duplicate email rejected
    const dupSignup = await request(srv.baseUrl, '/signup', {
      method: 'POST',
      form: { name: 'Alice Two', email: 'ALICE@example.com', password: 'password123' }
    });
    assert.equal(dupSignup.status, 409);

    // 3. Log out and log in afterwards
    const logout = await request(srv.baseUrl, '/logout', {
      method: 'POST',
      cookie: signup.cookie
    });
    assert.equal(logout.status, 303);
    assert.equal(logout.location, '/login');

    // Old session no longer works
    const afterLogout = await request(srv.baseUrl, '/dashboard', {
      cookie: signup.cookie
    });
    assert.equal(afterLogout.status, 303);
    assert.equal(afterLogout.location, '/login');

    // Bad password fails
    const badLogin = await request(srv.baseUrl, '/login', {
      method: 'POST',
      form: { email: 'alice@example.com', password: 'wrongpassword' }
    });
    assert.equal(badLogin.status, 401);

    // Good login succeeds
    const login = await request(srv.baseUrl, '/login', {
      method: 'POST',
      form: { email: 'alice@example.com', password: 'password123' }
    });
    assert.equal(login.status, 303);
    assert.equal(login.location, '/dashboard');
    const aliceCookie = login.cookie;

    // 4. Create projects, rename, archive, filter
    const createProj1 = await request(srv.baseUrl, '/projects', {
      method: 'POST',
      cookie: aliceCookie,
      form: { name: 'Q1 Launch' }
    });
    assert.equal(createProj1.status, 303);

    const createProj2 = await request(srv.baseUrl, '/projects', {
      method: 'POST',
      cookie: aliceCookie,
      form: { name: 'Legacy Cleanup' }
    });
    assert.equal(createProj2.status, 303);

    const dashActive = await request(srv.baseUrl, '/dashboard?status=active', {
      cookie: aliceCookie
    });
    assert.equal(dashActive.status, 200);
    assert.match(dashActive.text, /Q1 Launch/);
    assert.match(dashActive.text, /Legacy Cleanup/);
    assert.match(dashActive.text, /0 tasks/);

    // Rename project 1
    const renameProj1 = await request(srv.baseUrl, '/projects/1/rename', {
      method: 'POST',
      cookie: aliceCookie,
      form: { name: 'Q1 Product Launch', returnTo: '/dashboard?status=active' }
    });
    assert.equal(renameProj1.status, 303);

    // Archive project 2
    const archiveProj2 = await request(srv.baseUrl, '/projects/2/archive', {
      method: 'POST',
      cookie: aliceCookie,
      form: { returnTo: '/dashboard?status=active' }
    });
    assert.equal(archiveProj2.status, 303);

    // Verify Active filter shows only project 1 (renamed)
    const activeFiltered = await request(srv.baseUrl, '/dashboard?status=active', {
      cookie: aliceCookie
    });
    assert.match(activeFiltered.text, /Q1 Product Launch/);
    assert.doesNotMatch(activeFiltered.text, /Legacy Cleanup/);

    // Verify Archived filter shows only project 2
    const archivedFiltered = await request(srv.baseUrl, '/dashboard?status=archived', {
      cookie: aliceCookie
    });
    assert.match(archivedFiltered.text, /Legacy Cleanup/);
    assert.doesNotMatch(archivedFiltered.text, /Q1 Product Launch/);

    // 5. Tasks inside project: add with/without due date & priorities, mark done, delete
    const addTask1 = await request(srv.baseUrl, '/projects/1/tasks', {
      method: 'POST',
      cookie: aliceCookie,
      form: { title: 'Finalize landing copy', due_date: '2027-01-15', priority: 'high' }
    });
    assert.equal(addTask1.status, 303);

    const addTask2 = await request(srv.baseUrl, '/projects/1/tasks', {
      method: 'POST',
      cookie: aliceCookie,
      form: { title: 'Audit mobile header', due_date: '', priority: 'low' }
    });
    assert.equal(addTask2.status, 303);

    // Mark task 1 done
    const toggleTask1 = await request(srv.baseUrl, '/projects/1/tasks/1/toggle', {
      method: 'POST',
      cookie: aliceCookie
    });
    assert.equal(toggleTask1.status, 303);

    const projectPage = await request(srv.baseUrl, '/projects/1', {
      cookie: aliceCookie
    });
    assert.equal(projectPage.status, 200);
    assert.match(projectPage.text, /Finalize landing copy/);
    assert.match(projectPage.text, /Jan 15, 2027/);
    assert.match(projectPage.text, /badge-priority-high/);
    assert.match(projectPage.text, /Audit mobile header/);
    assert.match(projectPage.text, /badge-priority-low/);
    assert.match(projectPage.text, /2 tasks · 1 done/);

    // Dashboard shows updated task count
    const dashWithCounts = await request(srv.baseUrl, '/dashboard', {
      cookie: aliceCookie
    });
    assert.match(dashWithCounts.text, /2 tasks · 1 done/);

    // Delete task 2
    const delTask2 = await request(srv.baseUrl, '/projects/1/tasks/2/delete', {
      method: 'POST',
      cookie: aliceCookie
    });
    assert.equal(delTask2.status, 303);

    const projectAfterDel = await request(srv.baseUrl, '/projects/1', {
      cookie: aliceCookie
    });
    assert.doesNotMatch(projectAfterDel.text, /Audit mobile header/);
    assert.match(projectAfterDel.text, /1 task · 1 done/);

    // 6. Settings: update display name and timezone
    const badTz = await request(srv.baseUrl, '/settings', {
      method: 'POST',
      cookie: aliceCookie,
      form: { name: 'Alice S.', timezone: 'Mars/Olympus_Mons' }
    });
    assert.equal(badTz.status, 400);

    const saveSettings = await request(srv.baseUrl, '/settings', {
      method: 'POST',
      cookie: aliceCookie,
      form: { name: 'Alice Nguyen', timezone: 'America/Los_Angeles' }
    });
    assert.equal(saveSettings.status, 303);
    assert.equal(saveSettings.location, '/settings?saved=1');

    const settingsPage = await request(srv.baseUrl, '/settings?saved=1', {
      cookie: aliceCookie
    });
    assert.equal(settingsPage.status, 200);
    assert.match(settingsPage.text, /Alice Nguyen/);
    assert.match(settingsPage.text, /value="America\/Los_Angeles" selected/);
    assert.match(settingsPage.text, /Your settings have been saved\./);

    // 7. User isolation: Bob cannot access or modify Alice's project/tasks
    const bobSignup = await request(srv.baseUrl, '/signup', {
      method: 'POST',
      form: { name: 'Bob', email: 'bob@example.com', password: 'password123' }
    });
    const bobCookie = bobSignup.cookie;

    const bobViewAliceProj = await request(srv.baseUrl, '/projects/1', {
      cookie: bobCookie
    });
    assert.equal(bobViewAliceProj.status, 404);

    const bobRenameAliceProj = await request(srv.baseUrl, '/projects/1/rename', {
      method: 'POST',
      cookie: bobCookie,
      form: { name: 'Hacked' }
    });
    assert.equal(bobRenameAliceProj.status, 404);

    const bobDeleteAliceTask = await request(srv.baseUrl, '/projects/1/tasks/1/delete', {
      method: 'POST',
      cookie: bobCookie
    });
    assert.equal(bobDeleteAliceTask.status, 404);
  } finally {
    await srv.close();
  }
});
