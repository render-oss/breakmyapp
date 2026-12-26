const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'UTC',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      due_date TEXT,
      priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
      done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_projects_user_archived ON projects(user_id, archived);
    CREATE INDEX IF NOT EXISTS idx_tasks_project_id ON tasks(project_id);
  `);

  const stmts = {
    createUser: db.prepare(
      'INSERT INTO users (name, email, password_hash, timezone) VALUES (?, ?, ?, ?)'
    ),
    findUserByEmail: db.prepare(
      'SELECT id, name, email, password_hash, timezone, created_at FROM users WHERE email = ?'
    ),
    findUserById: db.prepare(
      'SELECT id, name, email, timezone, created_at FROM users WHERE id = ?'
    ),
    updateUserSettings: db.prepare(
      'UPDATE users SET name = ?, timezone = ? WHERE id = ?'
    ),

    createSession: db.prepare(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
    ),
    findSessionWithUser: db.prepare(`
      SELECT
        s.token_hash,
        s.expires_at,
        u.id,
        u.name,
        u.email,
        u.timezone
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),

    listProjectsByArchived: db.prepare(`
      SELECT
        p.id,
        p.name,
        p.archived,
        p.created_at,
        COUNT(t.id) AS total_tasks,
        COALESCE(SUM(CASE WHEN t.done = 1 THEN 1 ELSE 0 END), 0) AS done_tasks,
        COALESCE(SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END), 0) AS open_tasks
      FROM projects p
      LEFT JOIN tasks t ON t.project_id = p.id
      WHERE p.user_id = ? AND p.archived = ?
      GROUP BY p.id
      ORDER BY p.created_at DESC, p.id DESC
    `),
    countProjectsByStatus: db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN archived = 0 THEN 1 ELSE 0 END), 0) AS active_count,
        COALESCE(SUM(CASE WHEN archived = 1 THEN 1 ELSE 0 END), 0) AS archived_count
      FROM projects
      WHERE user_id = ?
    `),
    findProjectByIdAndUser: db.prepare(`
      SELECT
        p.id,
        p.user_id,
        p.name,
        p.archived,
        p.created_at,
        COUNT(t.id) AS total_tasks,
        COALESCE(SUM(CASE WHEN t.done = 1 THEN 1 ELSE 0 END), 0) AS done_tasks,
        COALESCE(SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END), 0) AS open_tasks
      FROM projects p
      LEFT JOIN tasks t ON t.project_id = p.id
      WHERE p.id = ? AND p.user_id = ?
      GROUP BY p.id
    `),
    createProject: db.prepare(
      'INSERT INTO projects (user_id, name) VALUES (?, ?)'
    ),
    renameProject: db.prepare(
      'UPDATE projects SET name = ? WHERE id = ? AND user_id = ?'
    ),
    setProjectArchived: db.prepare(
      'UPDATE projects SET archived = ? WHERE id = ? AND user_id = ?'
    ),

    listTasksByProject: db.prepare(`
      SELECT id, project_id, title, due_date, priority, done, created_at
      FROM tasks
      WHERE project_id = ?
      ORDER BY done ASC, created_at DESC, id DESC
    `),
    createTask: db.prepare(
      'INSERT INTO tasks (project_id, title, due_date, priority) VALUES (?, ?, ?, ?)'
    ),
    findTaskOwnedByUser: db.prepare(`
      SELECT t.id, t.project_id, t.done
      FROM tasks t
      JOIN projects p ON p.id = t.project_id
      WHERE t.id = ? AND t.project_id = ? AND p.user_id = ?
    `),
    setTaskDone: db.prepare('UPDATE tasks SET done = ? WHERE id = ?'),
    deleteTask: db.prepare('DELETE FROM tasks WHERE id = ?')
  };

  return {
    raw: db,
    close() {
      db.close();
    },

    createUser({ name, email, passwordHash, timezone = 'UTC' }) {
      const result = stmts.createUser.run(name, email, passwordHash, timezone);
      return Number(result.lastInsertRowid);
    },
    findUserByEmail(email) {
      return stmts.findUserByEmail.get(email) || null;
    },
    findUserById(id) {
      return stmts.findUserById.get(id) || null;
    },
    updateUserSettings(userId, { name, timezone }) {
      stmts.updateUserSettings.run(name, timezone, userId);
    },

    createSession({ tokenHash, userId, expiresAt }) {
      stmts.deleteExpiredSessions.run(Date.now());
      stmts.createSession.run(tokenHash, userId, expiresAt);
    },
    findSessionUser(tokenHash) {
      const row = stmts.findSessionWithUser.get(tokenHash);
      if (!row) return null;
      if (row.expires_at <= Date.now()) {
        stmts.deleteSession.run(tokenHash);
        return null;
      }
      return {
        id: row.id,
        name: row.name,
        email: row.email,
        timezone: row.timezone
      };
    },
    deleteSession(tokenHash) {
      stmts.deleteSession.run(tokenHash);
    },

    listProjects(userId, archived) {
      return stmts.listProjectsByArchived.all(userId, archived ? 1 : 0);
    },
    countProjectsByStatus(userId) {
      return stmts.countProjectsByStatus.get(userId) || { active_count: 0, archived_count: 0 };
    },
    findProject(projectId, userId) {
      return stmts.findProjectByIdAndUser.get(projectId, userId) || null;
    },
    createProject(userId, name) {
      const result = stmts.createProject.run(userId, name);
      return Number(result.lastInsertRowid);
    },
    renameProject(projectId, userId, name) {
      const result = stmts.renameProject.run(name, projectId, userId);
      return result.changes > 0;
    },
    setProjectArchived(projectId, userId, archived) {
      const result = stmts.setProjectArchived.run(archived ? 1 : 0, projectId, userId);
      return result.changes > 0;
    },

    listTasks(projectId) {
      return stmts.listTasksByProject.all(projectId);
    },
    createTask(projectId, { title, dueDate, priority }) {
      const result = stmts.createTask.run(projectId, title, dueDate, priority);
      return Number(result.lastInsertRowid);
    },
    toggleTaskDone(projectId, taskId, userId) {
      const task = stmts.findTaskOwnedByUser.get(taskId, projectId, userId);
      if (!task) return null;
      const nextDone = task.done ? 0 : 1;
      stmts.setTaskDone.run(nextDone, task.id);
      return nextDone === 1;
    },
    deleteTask(projectId, taskId, userId) {
      const task = stmts.findTaskOwnedByUser.get(taskId, projectId, userId);
      if (!task) return false;
      stmts.deleteTask.run(task.id);
      return true;
    }
  };
}

module.exports = { createDatabase };
