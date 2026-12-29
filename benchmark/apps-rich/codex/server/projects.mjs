import { statuses, priorities, validDueDate, todayIn } from '../src/shared.mjs'
import { check, field } from './http.mjs'

function projectValues(data) {
  return [field(data.name, 'Project name', true), field(data.description ?? '', 'Description')]
}

function taskValues(data) {
  const title = field(data.title, 'Title', true)
  const description = field(data.description ?? '', 'Description')
  const tags = field(data.tags ?? '', 'Tags').split(',').map(t => t.trim()).filter(Boolean).join(', ')
  const { status = 'todo', priority = 'medium', dueDate = '' } = data
  check(typeof status === 'string' && Object.hasOwn(statuses, status), 'Choose a valid status.')
  check(typeof priority === 'string' && Object.hasOwn(priorities, priority), 'Choose a valid priority.')
  check(typeof dueDate === 'string' && (!dueDate || validDueDate(dueDate)),
    'Enter a real calendar date in YYYY-MM-DD format.')
  return [title, description, status, priority, tags, dueDate]
}

export function projectRoutes(api, db) {
  api.get('/projects', (req, res) => {
    const projects = db.prepare(`
      SELECT p.id, p.name, p.description, p.archived,
        count(t.id) FILTER (WHERE t.status != 'done') AS open,
        count(t.id) FILTER (WHERE t.status = 'done') AS completed,
        count(t.id) FILTER (WHERE t.status != 'done' AND t.dueDate != '' AND t.dueDate < ?) AS overdue
      FROM projects p LEFT JOIN tasks t ON t.projectId = p.id
      WHERE p.userId = ? GROUP BY p.id ORDER BY p.id DESC
    `).all(todayIn(req.user.timezone), req.user.id)
    res.json(projects)
  })

  api.post('/projects', (req, res) => {
    const values = projectValues(req.body)
    const info = db.prepare('INSERT INTO projects(userId, name, description) VALUES (?, ?, ?)')
      .run(req.user.id, ...values)
    res.status(201).json({ id: info.lastInsertRowid })
  })

  // Authorize the parent project before resolving any task or comment in it.
  const projectPath = '/projects/:projectId'
  api.use(projectPath, (req, res, next) => {
    req.project = db.prepare('SELECT id, name, description, archived FROM projects WHERE id = ? AND userId = ?')
      .get(req.params.projectId, req.user.id)
    check(req.project, 'Project not found.', 404)
    next()
  })

  api.get(projectPath, (req, res) => {
    const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ? ORDER BY id DESC').all(req.project.id)
    const comments = db.prepare(`
      SELECT c.* FROM comments c JOIN tasks t ON c.taskId = t.id
      WHERE t.projectId = ? ORDER BY c.id
    `).all(req.project.id)
    const byTask = Map.groupBy(comments, c => c.taskId)
    for (const task of tasks) task.comments = byTask.get(task.id) ?? []
    res.json({ ...req.project, tasks })
  })

  api.patch(projectPath, (req, res) => {
    if (Object.hasOwn(req.body, 'archived')) {
      check(typeof req.body.archived === 'boolean' && Object.keys(req.body).length === 1,
        'Change archive status separately from project details.')
      db.prepare('UPDATE projects SET archived = ? WHERE id = ?').run(Number(req.body.archived), req.project.id)
    } else {
      check(!req.project.archived, 'Restore this project to edit it.', 409)
      db.prepare('UPDATE projects SET name = ?, description = ? WHERE id = ?')
        .run(...projectValues({ ...req.project, ...req.body }), req.project.id)
    }
    res.status(204).end()
  })

  api.use(projectPath, (req, res, next) => {
    check(!req.project.archived, 'This project is archived. Restore it to make changes.', 409)
    next()
  })

  api.delete(projectPath, (req, res) => {
    db.prepare('DELETE FROM projects WHERE id = ?').run(req.project.id)
    res.status(204).end()
  })

  const tasksPath = projectPath + '/tasks'
  api.post(tasksPath, (req, res) => {
    const info = db.prepare(`INSERT INTO tasks
      (projectId, title, description, status, priority, tags, dueDate) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(req.project.id, ...taskValues(req.body))
    res.status(201).json({ id: info.lastInsertRowid })
  })

  const taskPath = tasksPath + '/:taskId'
  api.use(taskPath, (req, res, next) => {
    req.task = db.prepare('SELECT * FROM tasks WHERE id = ? AND projectId = ?')
      .get(req.params.taskId, req.project.id)
    check(req.task, 'Task not found.', 404)
    next()
  })

  api.patch(taskPath, (req, res) => {
    db.prepare('UPDATE tasks SET title = ?, description = ?, status = ?, priority = ?, tags = ?, dueDate = ? WHERE id = ?')
      .run(...taskValues({ ...req.task, ...req.body }), req.task.id)
    res.status(204).end()
  })

  api.delete(taskPath, (req, res) => {
    db.prepare('DELETE FROM tasks WHERE id = ?').run(req.task.id)
    res.status(204).end()
  })

  api.post(taskPath + '/comments', (req, res) => {
    const body = field(req.body.body, 'Comment', true)
    const createdAt = Date.now()
    const result = db.prepare('INSERT INTO comments(taskId, body, createdAt) VALUES (?, ?, ?)')
      .run(req.task.id, body, createdAt)
    res.status(201).json({ id: result.lastInsertRowid, taskId: req.task.id, body, createdAt })
  })

  api.delete(taskPath + '/comments/:commentId', (req, res) => {
    const info = db.prepare('DELETE FROM comments WHERE id = ? AND taskId = ?').run(req.params.commentId, req.task.id)
    check(info.changes, 'Comment not found.', 404)
    res.status(204).end()
  })
}
