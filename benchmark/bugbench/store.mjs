// In-memory data for the task tracker. Every new account gets the same sample projects,
// so each benchmark run and each probe starts from the same data. Project numbers count per
// account, so /projects/1 is the first project of whoever is logged in, as in many SaaS apps.
import { randomBytes } from "node:crypto";

export const DEMO_USER = { name: "Demo User", email: "demo@bugbench.test", password: "bugbench-demo" };

const SAMPLE_PROJECTS = [
  {
    name: "Website redesign",
    archived: false,
    tasks: [
      { title: "Draft homepage copy", due: "2026-11-20", priority: "High" },
      { title: "Pick a color palette", due: null, priority: "Medium" },
      { title: "Review analytics setup", due: "2026-12-01", priority: "Low" },
    ],
  },
  {
    name: "Mobile app",
    archived: false,
    tasks: [{ title: "Set up push notifications", due: "2026-11-15", priority: "Medium" }],
  },
  {
    name: "Old campaign",
    archived: true,
    tasks: [
      { title: "Archive assets", due: "2026-06-01", priority: "Low", done: true },
      { title: "Write retrospective", due: null, priority: "Medium" },
    ],
  },
];

export const PLANS = new Map([
  ["free", "Free"],
  ["pro", "Pro"],
  ["team", "Team"],
]);

export function createStore() {
  let nextUser = 1;
  let nextTask = 1;
  const users = new Map();
  const usersById = new Map();
  const sessions = new Map();
  const projects = [];

  const nextNumber = (user) => projects.filter((project) => project.ownerId === user.id).length + 1;
  const newTask = (task) => ({ id: nextTask++, title: task.title, due: task.due ?? null, priority: task.priority ?? "Medium", done: task.done ?? false });

  function addUser({ name, email, password, plan }) {
    const normalizedPlan = PLANS.get(String(plan ?? "").toLowerCase()) ?? "Free";
    const user = { id: nextUser++, name, email, password, plan: normalizedPlan, avatar: null, timezone: "America/New_York" };
    users.set(email, user);
    usersById.set(user.id, user);
    for (const sample of SAMPLE_PROJECTS) {
      projects.push({ id: nextNumber(user), ownerId: user.id, name: sample.name, archived: sample.archived, tasks: sample.tasks.map(newTask) });
    }
    return user;
  }

  addUser(DEMO_USER);

  return {
    findUser: (email) => users.get(email),
    addUser,
    login(user) {
      const token = randomBytes(16).toString("hex");
      sessions.set(token, user.id);
      return token;
    },
    userBySession(token) {
      const id = sessions.get(token);
      return id === undefined ? undefined : usersById.get(id);
    },
    projectsOf: (user) => projects.filter((project) => project.ownerId === user.id),
    project: (user, id) => projects.find((project) => project.ownerId === user.id && project.id === id),
    addProject(user, name) {
      const project = { id: nextNumber(user), ownerId: user.id, name, archived: false, tasks: [] };
      projects.push(project);
      return project;
    },
    addTask: (project, task) => {
      const created = newTask(task);
      project.tasks.push(created);
      return created;
    },
    taskOf(user, id) {
      for (const project of this.projectsOf(user)) {
        const task = project.tasks.find((item) => item.id === id);
        if (task) return { project, task };
      }
      return undefined;
    },
  };
}
