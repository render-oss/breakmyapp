import express from "express";
import session from "express-session";
import { DatabaseSync } from "node:sqlite";
import {
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const dataDir = join(root, "data");
const dbPath = join(dataDir, "keel.db");
const secretPath = join(dataDir, ".session-secret");
const PORT = Number(process.env.PORT) || 3000;

mkdirSync(dataDir, { recursive: true });

if (!existsSync(secretPath)) {
  writeFileSync(secretPath, randomBytes(32).toString("hex"), { mode: 0o600 });
}

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    due_date TEXT,
    priority TEXT NOT NULL DEFAULT 'medium',
    done INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  );
`);

const statements = {
  userByEmail: db.prepare("SELECT * FROM users WHERE email = ?"),
  userById: db.prepare(
    "SELECT id, name, email, timezone FROM users WHERE id = ?"
  ),
  insertUser: db.prepare(
    "INSERT INTO users (name, email, password_hash, timezone) VALUES (?, ?, ?, ?)"
  ),
  updateUser: db.prepare(
    "UPDATE users SET name = ?, timezone = ? WHERE id = ?"
  ),
  projectsForUser: db.prepare(`
    SELECT
      p.id,
      p.name,
      p.archived,
      p.created_at,
      COUNT(t.id) AS task_count,
      COALESCE(SUM(CASE WHEN t.done = 1 THEN 1 ELSE 0 END), 0) AS done_count
    FROM projects p
    LEFT JOIN tasks t ON t.project_id = p.id
    WHERE p.user_id = ? AND p.archived = ?
    GROUP BY p.id
    ORDER BY p.created_at DESC
  `),
  projectById: db.prepare(`
    SELECT
      p.id,
      p.user_id,
      p.name,
      p.archived,
      p.created_at,
      COUNT(t.id) AS task_count,
      COALESCE(SUM(CASE WHEN t.done = 1 THEN 1 ELSE 0 END), 0) AS done_count
    FROM projects p
    LEFT JOIN tasks t ON t.project_id = p.id
    WHERE p.id = ?
    GROUP BY p.id
  `),
  insertProject: db.prepare(
    "INSERT INTO projects (user_id, name) VALUES (?, ?)"
  ),
  updateProject: db.prepare(
    "UPDATE projects SET name = ?, archived = ? WHERE id = ?"
  ),
  tasksForProject: db.prepare(`
    SELECT id, project_id, title, due_date, priority, done, created_at
    FROM tasks
    WHERE project_id = ?
    ORDER BY done ASC, created_at DESC
  `),
  taskById: db.prepare("SELECT * FROM tasks WHERE id = ?"),
  insertTask: db.prepare(
    "INSERT INTO tasks (project_id, title, due_date, priority) VALUES (?, ?, ?, ?)"
  ),
  updateTaskDone: db.prepare("UPDATE tasks SET done = ? WHERE id = ?"),
  deleteTask: db.prepare("DELETE FROM tasks WHERE id = ?"),
};

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const check = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  if (check.length !== expected.length) return false;
  return timingSafeEqual(check, expected);
}

function publicUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    timezone: row.timezone,
  };
}

function serializeProject(row) {
  return {
    id: row.id,
    name: row.name,
    archived: Boolean(row.archived),
    createdAt: row.created_at,
    taskCount: Number(row.task_count),
    doneCount: Number(row.done_count),
  };
}

function serializeTask(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    dueDate: row.due_date,
    priority: row.priority,
    done: Boolean(row.done),
    createdAt: row.created_at,
  };
}

function requireAuth(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ error: "Please log in to continue." });
  }
  next();
}

function ownedProject(req, res) {
  const project = statements.projectById.get(Number(req.params.id));
  if (!project || project.user_id !== req.session.userId) {
    res.status(404).json({ error: "Project not found." });
    return null;
  }
  return project;
}

function ownedTask(req, res) {
  const task = statements.taskById.get(Number(req.params.id));
  if (!task) {
    res.status(404).json({ error: "Task not found." });
    return null;
  }
  const project = statements.projectById.get(task.project_id);
  if (!project || project.user_id !== req.session.userId) {
    res.status(404).json({ error: "Task not found." });
    return null;
  }
  return task;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isValidTimezone(timezone) {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

const PRIORITIES = new Set(["low", "medium", "high"]);

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
app.use(
  session({
    name: "keel.sid",
    secret: readFileSync(secretPath, "utf8"),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      maxAge: 1000 * 60 * 60 * 24 * 14,
    },
  })
);

app.post("/api/auth/signup", (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  const timezone = isValidTimezone(req.body?.timezone)
    ? req.body.timezone
    : "UTC";

  if (!name) return res.status(400).json({ error: "Name is required." });
  if (!isValidEmail(email)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }
  if (password.length < 8) {
    return res
      .status(400)
      .json({ error: "Password must be at least 8 characters." });
  }
  if (statements.userByEmail.get(email)) {
    return res.status(409).json({ error: "An account with that email already exists." });
  }

  const result = statements.insertUser.run(
    name,
    email,
    hashPassword(password),
    timezone
  );
  req.session.userId = Number(result.lastInsertRowid);
  const user = statements.userById.get(req.session.userId);
  res.status(201).json({ user: publicUser(user) });
});

app.post("/api/auth/login", (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  const user = statements.userByEmail.get(email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: "Email or password is incorrect." });
  }
  req.session.userId = user.id;
  res.json({ user: publicUser(user) });
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("keel.sid");
    res.json({ ok: true });
  });
});

app.get("/api/me", requireAuth, (req, res) => {
  const user = statements.userById.get(req.session.userId);
  if (!user) {
    req.session.destroy(() => {});
    return res.status(401).json({ error: "Please log in to continue." });
  }
  res.json({ user: publicUser(user) });
});

app.patch("/api/me", requireAuth, (req, res) => {
  const user = statements.userById.get(req.session.userId);
  if (!user) {
    return res.status(401).json({ error: "Please log in to continue." });
  }

  const name =
    req.body?.name === undefined ? user.name : String(req.body.name).trim();
  const timezone =
    req.body?.timezone === undefined
      ? user.timezone
      : String(req.body.timezone);

  if (!name) return res.status(400).json({ error: "Display name is required." });
  if (!isValidTimezone(timezone)) {
    return res.status(400).json({ error: "Choose a valid timezone." });
  }

  statements.updateUser.run(name, timezone, user.id);
  res.json({ user: publicUser(statements.userById.get(user.id)) });
});

app.get("/api/projects", requireAuth, (req, res) => {
  const filter = req.query.filter === "archived" ? 1 : 0;
  const rows = statements.projectsForUser.all(req.session.userId, filter);
  res.json({ projects: rows.map(serializeProject) });
});

app.post("/api/projects", requireAuth, (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  if (!name) return res.status(400).json({ error: "Project name is required." });
  const result = statements.insertProject.run(req.session.userId, name);
  const project = statements.projectById.get(Number(result.lastInsertRowid));
  res.status(201).json({ project: serializeProject(project) });
});

app.get("/api/projects/:id", requireAuth, (req, res) => {
  const project = ownedProject(req, res);
  if (!project) return;
  res.json({ project: serializeProject(project) });
});

app.patch("/api/projects/:id", requireAuth, (req, res) => {
  const project = ownedProject(req, res);
  if (!project) return;

  const name =
    req.body?.name === undefined ? project.name : String(req.body.name).trim();
  const archived =
    req.body?.archived === undefined
      ? project.archived
      : req.body.archived
        ? 1
        : 0;

  if (!name) return res.status(400).json({ error: "Project name is required." });
  statements.updateProject.run(name, archived, project.id);
  res.json({ project: serializeProject(statements.projectById.get(project.id)) });
});

app.get("/api/projects/:id/tasks", requireAuth, (req, res) => {
  const project = ownedProject(req, res);
  if (!project) return;
  const tasks = statements.tasksForProject.all(project.id).map(serializeTask);
  res.json({ tasks });
});

app.post("/api/projects/:id/tasks", requireAuth, (req, res) => {
  const project = ownedProject(req, res);
  if (!project) return;

  const title = String(req.body?.title ?? "").trim();
  const dueDateRaw = req.body?.dueDate;
  const dueDate =
    dueDateRaw === undefined || dueDateRaw === null || dueDateRaw === ""
      ? null
      : String(dueDateRaw);
  const priority = String(req.body?.priority ?? "medium");

  if (!title) return res.status(400).json({ error: "Task title is required." });
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return res.status(400).json({ error: "Due date must be YYYY-MM-DD." });
  }
  if (!PRIORITIES.has(priority)) {
    return res.status(400).json({ error: "Priority must be low, medium, or high." });
  }

  const result = statements.insertTask.run(
    project.id,
    title,
    dueDate,
    priority
  );
  const task = statements.taskById.get(Number(result.lastInsertRowid));
  res.status(201).json({ task: serializeTask(task) });
});

app.patch("/api/tasks/:id", requireAuth, (req, res) => {
  const task = ownedTask(req, res);
  if (!task) return;
  if (typeof req.body?.done !== "boolean") {
    return res.status(400).json({ error: "Provide a done value." });
  }
  statements.updateTaskDone.run(req.body.done ? 1 : 0, task.id);
  res.json({ task: serializeTask(statements.taskById.get(task.id)) });
});

app.delete("/api/tasks/:id", requireAuth, (req, res) => {
  const task = ownedTask(req, res);
  if (!task) return;
  statements.deleteTask.run(task.id);
  res.json({ ok: true });
});

app.use(express.static(join(root, "public")));

app.get(/.*/, (req, res) => {
  res.sendFile(join(root, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`Keel is running at http://localhost:${PORT}`);
});
