import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import sharp from 'sharp'
import { createApp } from '../server/app.mjs'
import { todayIn, validDueDate, avatarMaxBytes } from '../src/shared.mjs'
import { filterTasks, taskCSV } from '../src/tasks.mjs'

async function fixture(t) {
  const app = createApp(':memory:')
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    await once(server, 'close')
    app.locals.db.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port + '/api'
  function client() {
    let cookie = ''
    return async (path, method = 'GET', body = {}, expected = 200, type = 'application/json') => {
      const response = await fetch(base + path, {
        method,
        headers: { cookie, 'content-type': type },
        body: method === 'GET' ? undefined : type === 'application/json' ? JSON.stringify(body) : body
      })
      assert.equal(response.status, expected, method + ' ' + path + ' returned ' + response.status)
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
      if (expected === 204) return
      if (response.headers.get('content-type').startsWith('image/')) return Buffer.from(await response.arrayBuffer())
      return response.json()
    }
  }
  const alice = client()
  const credentials = { name: 'Alice A', email: 'alice@example.test', password: 'a-long-secret' }
  const profile = await alice('/signup', 'POST', credentials)
  return { alice, client, profile, credentials }
}

test('sign up, logout, and login keep accounts separate', async t => {
  const { alice, client, profile, credentials } = await fixture(t)
  const guest = client()
  assert.deepEqual(await alice('/me'), profile)
  assert.equal(profile.name, credentials.name)
  assert.equal(profile.passwordHash, undefined)
  assert.equal(await guest('/me'), null)
  await guest('/projects', 'GET', {}, 401)
  await guest('/signup', 'POST', { ...credentials, email: credentials.email.toUpperCase() }, 409)
  await alice('/logout', 'POST', {}, 204)
  await alice('/projects', 'GET', {}, 401)
  await alice('/login', 'POST', { ...credentials, password: 'incorrect' }, 401)
  assert.deepEqual(await alice('/login', 'POST', credentials), profile)
})

test('ownership applies to projects, nested tasks and comments', async t => {
  const { alice, client } = await fixture(t)
  const bob = client()
  await bob('/signup', 'POST', { name: 'Bob', email: 'bob@example.test', password: 'bob-password' })
  const first = await alice('/projects', 'POST', { name: 'Private' }, 201)
  const project = '/projects/' + first.id
  const { id } = await alice(project + '/tasks', 'POST', { title: 'Personal', tags: 'UX , , web' }, 201)
  const task = project + '/tasks/' + id
  const comment = await alice(task + '/comments', 'POST', { body: 'Notes' }, 201)
  assert.deepEqual(await bob('/projects'), [])
  await bob(project, 'GET', {}, 404)
  await bob(project, 'DELETE', {}, 404)
  await bob(task, 'PATCH', { title: 'Changed' }, 404)
  await bob(task + '/comments', 'POST', { body: 'Another note' }, 404)
  const other = await bob('/projects', 'POST', { name: 'Unrelated' }, 201)
  const ownTasks = '/projects/' + other.id + '/tasks'
  await bob(ownTasks + '/' + id, 'DELETE', {}, 404)
  const own = await bob(ownTasks, 'POST', { title: 'Other' }, 201)
  await bob(ownTasks + '/' + own.id + '/comments/' + comment.id, 'DELETE', {}, 404)
  const result = await alice(project)
  assert.equal(result.tasks[0].tags, 'UX, web')
  assert.equal(result.tasks[0].title, 'Personal')
  assert.deepEqual(result.tasks[0].comments, [comment])
})

test('archive prevents mutations, then restore enables edits and deletions', async t => {
  const { alice } = await fixture(t)
  await alice('/projects', 'POST', { name: '   ' }, 400)
  const project = '/projects/' + (await alice('/projects', 'POST', { name: 'First' }, 201)).id
  await alice(project, 'PATCH', { name: 'New name', description: 'Test' }, 204)
  for (const fields of [{ title: '  ' }, { priority: 'urgent' }, { status: 'started' }, { dueDate: '2026-02-30' }]) {
    await alice(project + '/tasks', 'POST', { title: 'Task', ...fields }, 400)
  }
  const task = project + '/tasks/' + (await alice(project + '/tasks', 'POST', { title: 'First task' }, 201)).id
  const comment = await alice(task + '/comments', 'POST', { body: 'My note' }, 201)
  await alice(project, 'PATCH', { archived: true }, 204)
  const frozen = await alice(project)
  assert.equal(frozen.archived, 1)
  assert.equal(frozen.name, 'New name')
  await alice(project, 'PATCH', { name: 'Invalid' }, 409)
  await alice(project, 'DELETE', {}, 409)
  await alice(project + '/tasks', 'POST', { title: 'New task' }, 409)
  await alice(task, 'PATCH', { status: 'done' }, 409)
  await alice(task, 'DELETE', {}, 409)
  await alice(task + '/comments', 'POST', { body: 'Message' }, 409)
  await alice(task + '/comments/' + comment.id, 'DELETE', {}, 409)
  assert.deepEqual(await alice(project), frozen)
  await alice(project, 'PATCH', { archived: false }, 204)
  await alice(task, 'PATCH', { title: 'Edited', status: 'in_progress', priority: 'high' }, 204)
  await alice(task + '/comments/' + comment.id, 'DELETE', {}, 204)
  const updated = (await alice(project)).tasks[0]
  assert.equal(updated.title, 'Edited')
  assert.equal(updated.status, 'in_progress')
  assert.equal(updated.comments.length, 0)
  await alice(task, 'DELETE', {}, 204)
  assert.equal((await alice(project)).tasks.length, 0)
  await alice(project, 'DELETE', {}, 204)
  assert.deepEqual(await alice('/projects'), [])
})

test('only unfinished tasks strictly before the saved local date are overdue', async t => {
  const { alice } = await fixture(t)
  const late = 'Etc/GMT+12'
  const early = 'Pacific/Kiritimati'
  const date = todayIn(late)
  assert.ok(todayIn(early) > date)
  const project = '/projects/' + (await alice('/projects', 'POST', { name: 'Dates' }, 201)).id
  for (const fields of [
    { status: 'in_progress', dueDate: date },
    { status: 'done', dueDate: '2000-01-01' },
    { dueDate: '2000-01-01' },
    { dueDate: '' }
  ]) {
    await alice(project + '/tasks', 'POST', { title: 'Date check', ...fields }, 201)
  }
  const changeZone = (timezone, status) => alice('/settings', 'PATCH', { name: 'Alice B', timezone }, status)
  await changeZone(late)
  const [summary] = await alice('/projects')
  assert.equal(summary.open, 3)
  assert.equal(summary.completed, 1)
  assert.equal(summary.overdue, 1)
  await changeZone(early)
  assert.equal((await alice('/projects'))[0].overdue, 2)
  await changeZone('Not/AZone', 400)
  assert.equal((await alice('/me')).timezone, early)
  assert.equal((await alice('/me')).name, 'Alice B')
})

test('avatar requires a real, correctly typed PNG or JPEG of up to 2 MB and is private', async t => {
  const { alice, profile, client } = await fixture(t)
  const image = sharp({ create: { width: 9, height: 9, channels: 3, background: '#336699' } })
  const jpg = await image.jpeg().toBuffer()
  const png = await image.png().toBuffer()
  const maxPng = Buffer.concat([png, Buffer.alloc(avatarMaxBytes - png.length)])
  await alice('/avatar', 'POST', maxPng, 200, 'image/png')
  await alice('/avatar', 'POST', jpg, 200, 'image/jpeg')
  await alice('/avatar', 'POST', Buffer.alloc(avatarMaxBytes + 1), 413, 'image/jpeg')
  await alice('/avatar', 'POST', Buffer.from('not a PNG'), 400, 'image/png')
  await alice('/avatar', 'POST', Buffer.from('fake'), 400, 'image/gif')
  await alice('/avatar', 'POST', jpg, 400, 'image/png')
  const url = '/avatar/' + profile.id
  assert.equal((await sharp(await alice(url)).metadata()).format, 'webp')
  assert.equal((await alice('/me')).avatarVersion, 2)
  const bob = client()
  await bob('/signup', 'POST', { name: 'Bob', email: 'bob@example.test', password: 'another-pass' })
  await bob(url, 'GET', {}, 404)
})

test('calendar dates are strict and handle leap years and local midnight', () => {
  for (const bad of ['2026-02-30', '2026-02-29', '2027-04-31', '2026-2-3', '2026-13-01', '2026-00-00']) {
    assert.equal(validDueDate(bad), false)
  }
  assert.equal(validDueDate('2024-02-29'), true)
  const instant = new Date('2026-11-01T06:30:00Z')
  assert.equal(todayIn('America/Los_Angeles', instant), '2026-10-31')
  assert.equal(todayIn('Asia/Tokyo', instant), '2026-11-01')
})

test('task search, combined filters, sorting and CSV escaping', () => {
  const tasks = [
    { id: 1, title: 'Wireframes', tags: 'UX, App', description: '', priority: 'low', status: 'done', dueDate: '2026-03-01', comments: [] },
    { id: 2, title: 'Release', tags: '', description: 'Review "app", then ship', priority: 'high', status: 'todo', dueDate: '', comments: [{}] },
    { id: 3, title: 'App', tags: '', description: '', priority: 'medium', status: 'todo', dueDate: '2026-02-15', comments: [] }
  ]
  const order = options => filterTasks(tasks, { search: '', ...options }).map(t => t.id)
  assert.deepEqual(order({ search: 'APP', sort: 'newest' }), [3, 2, 1])
  assert.deepEqual(order({ search: 'app', status: 'todo', priority: 'high' }), [2])
  assert.deepEqual(order({ sort: 'priority' }), [2, 3, 1])
  assert.deepEqual(order({ sort: 'due_date' }), [3, 1, 2])
  assert.ok(taskCSV(tasks).includes('"Review ""app"", then ship","todo","high","","","1"'))
  assert.ok(taskCSV(tasks).includes('"UX, App"'))
})
