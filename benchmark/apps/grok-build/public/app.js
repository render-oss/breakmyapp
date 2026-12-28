const app = document.getElementById("app");

const state = {
  user: null,
  menuOpen: false,
  flash: "",
  error: "",
};

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "Something went wrong.");
    error.status = response.status;
    throw error;
  }
  return data;
}

function navigate(path) {
  history.pushState({}, "", path);
  state.menuOpen = false;
  render();
}

function currentPath() {
  return location.pathname.replace(/\/+$/, "") || "/";
}

function todayInTimezone(timezone) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone || "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function formatDue(dueDate, timezone) {
  if (!dueDate) return "";
  const [year, month, day] = dueDate.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day, 12));
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone || "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(utc);
}

function timezoneOptions(selected) {
  const zones =
    typeof Intl.supportedValuesOf === "function"
      ? Intl.supportedValuesOf("timeZone")
      : ["UTC", "America/New_York", "America/Los_Angeles", "Europe/London"];
  return zones
    .map(
      (zone) =>
        `<option value="${esc(zone)}" ${zone === selected ? "selected" : ""}>${esc(zone)}</option>`
    )
    .join("");
}

function header() {
  const path = currentPath();
  const loggedIn = Boolean(state.user);
  const links = loggedIn
    ? `
        <a href="/dashboard" class="${path === "/dashboard" ? "active" : ""}">Dashboard</a>
        <a href="/settings" class="${path === "/settings" ? "active" : ""}">Settings</a>
        <button class="linkish" data-action="logout">Log out</button>
      `
    : `
        <a href="/pricing" class="${path === "/pricing" ? "active" : ""}">Pricing</a>
        <a href="/login" class="${path === "/login" ? "active" : ""}">Log in</a>
        <a href="/signup" class="btn btn-primary">Sign up</a>
      `;

  return `
    <header class="topbar">
      <a class="brand" href="${loggedIn ? "/dashboard" : "/"}">
        <span class="brand-mark">K</span>
        Keel
      </a>
      <button class="menu-toggle" data-action="toggle-menu" aria-expanded="${state.menuOpen}">
        Menu
      </button>
      <nav class="nav ${state.menuOpen ? "open" : ""}">${links}</nav>
    </header>
  `;
}

function layout(content) {
  return `<div class="shell">${header()}<main class="page">${content}</main></div>`;
}

function homePage() {
  return layout(`
    <section class="hero">
      <h1>Keep the work on course.</h1>
      <p>Keel is a small task tracker for teams that want projects, due dates, and priorities in one quiet place.</p>
      <div class="hero-actions">
        <a class="btn btn-primary" href="/signup">Create an account</a>
        <a class="btn btn-secondary" href="/pricing">See pricing</a>
      </div>
    </section>
  `);
}

function pricingPage() {
  const cta = "/signup";
  const ctaLabel = "Get started";
  return layout(`
    <div class="page-head">
      <div>
        <h1>Pricing</h1>
        <p class="muted">Three plans. Start free, then grow when the work does.</p>
      </div>
    </div>
    <div class="plans">
      <article class="plan">
        <h2>Harbor</h2>
        <p class="price">$0</p>
        <p class="muted">For trying Keel on a few personal projects.</p>
        <ul>
          <li>Projects and tasks</li>
          <li>Due dates and priorities</li>
          <li>Active and archived views</li>
        </ul>
        <a class="btn btn-secondary" href="${cta}">${ctaLabel}</a>
      </article>
      <article class="plan featured">
        <h2>Crew</h2>
        <p class="price">$12</p>
        <p class="muted">Per person, per month. The plan most teams pick.</p>
        <ul>
          <li>Everything in Harbor</li>
          <li>Rename and archive projects</li>
          <li>Timezone-aware due dates</li>
        </ul>
        <a class="btn btn-primary" href="${cta}">${ctaLabel}</a>
      </article>
      <article class="plan">
        <h2>Fleet</h2>
        <p class="price">$29</p>
        <p class="muted">Per person, per month. For larger working groups.</p>
        <ul>
          <li>Everything in Crew</li>
          <li>Same project and task tools</li>
          <li>A higher-touch plan for bigger teams</li>
        </ul>
        <a class="btn btn-secondary" href="${cta}">${ctaLabel}</a>
      </article>
    </div>
  `);
}

function authPage(mode) {
  const signup = mode === "signup";
  return layout(`
    <div class="auth-wrap">
      <section class="auth-card">
        <h1>${signup ? "Create your account" : "Welcome back"}</h1>
        <p class="lede">${
          signup
            ? "Sign up with your name, email, and a password."
            : "Log in to open your dashboard."
        }</p>
        ${state.error ? `<p class="error">${esc(state.error)}</p>` : ""}
        <form class="stack" data-form="${signup ? "signup" : "login"}">
          ${
            signup
              ? `<label>Name<input name="name" autocomplete="name" required /></label>`
              : ""
          }
          <label>Email<input name="email" type="email" autocomplete="email" required /></label>
          <label>Password<input name="password" type="password" autocomplete="${
            signup ? "new-password" : "current-password"
          }" required minlength="8" /></label>
          <button class="btn btn-primary" type="submit">${signup ? "Sign up" : "Log in"}</button>
        </form>
        <p class="footer-note">
          ${
            signup
              ? `Already have an account? <a href="/login">Log in</a>`
              : `Need an account? <a href="/signup">Sign up</a>`
          }
        </p>
      </section>
    </div>
  `);
}

function dashboardPage(projects, filter) {
  const cards = projects
    .map(
      (project) => `
        <a class="project-card" href="/projects/${project.id}">
          <h2>${esc(project.name)}</h2>
          <p class="count">${project.taskCount} ${
            project.taskCount === 1 ? "task" : "tasks"
          } · ${project.doneCount} done</p>
        </a>
      `
    )
    .join("");

  return layout(`
    <div class="page-head">
      <div>
        <h1>Projects</h1>
        <p class="muted">Hello, ${esc(state.user.name)}. Here is what you are tracking.</p>
      </div>
    </div>
    ${state.error ? `<p class="error">${esc(state.error)}</p>` : ""}
    <form class="panel create-form" data-form="create-project">
      <label>New project
        <input name="name" placeholder="Website refresh" required />
      </label>
      <div class="form-actions">
        <button class="btn btn-primary" type="submit">Create project</button>
      </div>
    </form>
    <div class="filters" style="margin-top:18px">
      <button class="chip ${filter === "active" ? "active" : ""}" data-filter="active">Active</button>
      <button class="chip ${filter === "archived" ? "active" : ""}" data-filter="archived">Archived</button>
    </div>
    ${
      projects.length
        ? `<div class="project-grid">${cards}</div>`
        : `<div class="empty"><p>${
            filter === "archived"
              ? "No archived projects yet."
              : "No active projects yet. Create one to get started."
          }</p></div>`
    }
  `);
}

function projectPage(project, tasks) {
  const today = todayInTimezone(state.user.timezone);
  const items = tasks
    .map((task) => {
      const overdue = task.dueDate && !task.done && task.dueDate < today;
      return `
        <article class="task ${task.done ? "done" : ""}">
          <input type="checkbox" data-action="toggle-task" data-id="${task.id}" ${
            task.done ? "checked" : ""
          } aria-label="Mark ${esc(task.title)} done" />
          <div>
            <div class="task-title">${esc(task.title)}</div>
            <div class="task-meta">
              <span class="badge ${esc(task.priority)}">${esc(task.priority)}</span>
              ${
                task.dueDate
                  ? `<span class="${overdue ? "badge overdue" : ""}">Due ${esc(
                      formatDue(task.dueDate, state.user.timezone)
                    )}</span>`
                  : `<span>No due date</span>`
              }
            </div>
          </div>
          <button class="btn btn-danger" data-action="delete-task" data-id="${task.id}">Delete</button>
        </article>
      `;
    })
    .join("");

  return layout(`
    <div class="page-head">
      <div>
        <p class="muted"><a href="/dashboard">Projects</a></p>
        <h1>${esc(project.name)}</h1>
        <p class="muted">${project.taskCount} ${
          project.taskCount === 1 ? "task" : "tasks"
        } · ${project.archived ? "Archived" : "Active"}</p>
      </div>
    </div>
    ${state.error ? `<p class="error">${esc(state.error)}</p>` : ""}
    ${state.flash ? `<p class="success">${esc(state.flash)}</p>` : ""}
    <section class="panel">
      <form class="inline-edit" data-form="rename-project" data-id="${project.id}">
        <label style="flex:1">Project name
          <input name="name" value="${esc(project.name)}" required />
        </label>
        <button class="btn btn-secondary" type="submit">Rename</button>
        <button class="btn btn-ghost" type="button" data-action="archive-project" data-id="${
          project.id
        }" data-archived="${project.archived ? "0" : "1"}">
          ${project.archived ? "Restore" : "Archive"}
        </button>
      </form>
    </section>
    <section class="panel">
      <h2>Add a task</h2>
      <form class="task-form" data-form="create-task" data-id="${project.id}" style="margin-top:14px">
        <label>Title<input name="title" required /></label>
        <label>Due date<input name="dueDate" type="date" /></label>
        <label>Priority
          <select name="priority">
            <option value="low">Low</option>
            <option value="medium" selected>Medium</option>
            <option value="high">High</option>
          </select>
        </label>
        <button class="btn btn-primary" type="submit">Add task</button>
      </form>
    </section>
    <section class="panel">
      <h2>Tasks</h2>
      ${
        tasks.length
          ? `<div class="task-list">${items}</div>`
          : `<p class="muted" style="margin-top:12px">No tasks yet.</p>`
      }
    </section>
  `);
}

function settingsPage() {
  return layout(`
    <div class="page-head">
      <div>
        <h1>Settings</h1>
        <p class="muted">Update how your name and due dates appear.</p>
      </div>
    </div>
    ${state.error ? `<p class="error">${esc(state.error)}</p>` : ""}
    ${state.flash ? `<p class="success">${esc(state.flash)}</p>` : ""}
    <section class="panel">
      <form class="settings-form" data-form="settings">
        <label>Display name
          <input name="name" value="${esc(state.user.name)}" required />
        </label>
        <label>Timezone
          <select name="timezone">${timezoneOptions(state.user.timezone)}</select>
        </label>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit">Save settings</button>
        </div>
      </form>
    </section>
  `);
}

async function loadUser() {
  try {
    const data = await api("/api/me");
    state.user = data.user;
  } catch {
    state.user = null;
  }
}

async function render() {
  const path = currentPath();
  const protectedRoute =
    path === "/dashboard" || path === "/settings" || path.startsWith("/projects/");

  if (protectedRoute && !state.user) {
    history.replaceState({}, "", "/login");
    app.innerHTML = authPage("login");
    bind();
    return;
  }

  if ((path === "/login" || path === "/signup") && state.user) {
    history.replaceState({}, "", "/dashboard");
    return render();
  }

  try {
    if (path === "/") {
      app.innerHTML = state.user
        ? ((history.replaceState({}, "", "/dashboard"), await dashboardHtml()))
        : homePage();
    } else if (path === "/pricing") {
      app.innerHTML = pricingPage();
    } else if (path === "/signup") {
      app.innerHTML = authPage("signup");
    } else if (path === "/login") {
      app.innerHTML = authPage("login");
    } else if (path === "/dashboard") {
      app.innerHTML = await dashboardHtml();
    } else if (path === "/settings") {
      app.innerHTML = settingsPage();
    } else if (path.startsWith("/projects/")) {
      app.innerHTML = await projectHtml(path.split("/")[2]);
    } else {
      app.innerHTML = layout(`<div class="empty"><h1>Page not found</h1></div>`);
    }
  } catch (error) {
    if (error.status === 401) {
      state.user = null;
      history.replaceState({}, "", "/login");
      app.innerHTML = authPage("login");
    } else {
      app.innerHTML = layout(`<p class="error">${esc(error.message)}</p>`);
    }
  }

  bind();
}

async function dashboardHtml() {
  const filter = new URLSearchParams(location.search).get("filter") === "archived"
    ? "archived"
    : "active";
  const data = await api(`/api/projects?filter=${filter}`);
  return dashboardPage(data.projects, filter);
}

async function projectHtml(id) {
  const [{ project }, { tasks }] = await Promise.all([
    api(`/api/projects/${id}`),
    api(`/api/projects/${id}/tasks`),
  ]);
  return projectPage(project, tasks);
}

function bind() {
  app.querySelectorAll("a[href^='/']").forEach((link) => {
    link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(link.getAttribute("href"));
    });
  });

  app.querySelector("[data-action='toggle-menu']")?.addEventListener("click", () => {
    state.menuOpen = !state.menuOpen;
    render();
  });

  app.querySelector("[data-action='logout']")?.addEventListener("click", async () => {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    state.user = null;
    navigate("/");
  });

  app.querySelectorAll("[data-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      const filter = button.getAttribute("data-filter");
      navigate(filter === "archived" ? "/dashboard?filter=archived" : "/dashboard");
    });
  });

  app.querySelector("[data-form='signup']")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    state.error = "";
    try {
      const data = await api("/api/auth/signup", {
        method: "POST",
        body: JSON.stringify({
          name: form.get("name"),
          email: form.get("email"),
          password: form.get("password"),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      state.user = data.user;
      navigate("/dashboard");
    } catch (error) {
      state.error = error.message;
      render();
    }
  });

  app.querySelector("[data-form='login']")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    state.error = "";
    try {
      const data = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: form.get("email"),
          password: form.get("password"),
        }),
      });
      state.user = data.user;
      navigate("/dashboard");
    } catch (error) {
      state.error = error.message;
      render();
    }
  });

  app.querySelector("[data-form='create-project']")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    state.error = "";
    try {
      const data = await api("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name: form.get("name") }),
      });
      navigate(`/projects/${data.project.id}`);
    } catch (error) {
      state.error = error.message;
      render();
    }
  });

  app.querySelector("[data-form='rename-project']")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    state.error = "";
    state.flash = "";
    try {
      await api(`/api/projects/${form.dataset.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: new FormData(form).get("name") }),
      });
      state.flash = "Project renamed.";
      render();
    } catch (error) {
      state.error = error.message;
      render();
    }
  });

  app.querySelector("[data-action='archive-project']")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    state.error = "";
    try {
      await api(`/api/projects/${button.dataset.id}`, {
        method: "PATCH",
        body: JSON.stringify({ archived: button.dataset.archived === "1" }),
      });
      navigate("/dashboard");
    } catch (error) {
      state.error = error.message;
      render();
    }
  });

  app.querySelector("[data-form='create-task']")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    state.error = "";
    try {
      await api(`/api/projects/${form.dataset.id}/tasks`, {
        method: "POST",
        body: JSON.stringify({
          title: data.get("title"),
          dueDate: data.get("dueDate"),
          priority: data.get("priority"),
        }),
      });
      render();
    } catch (error) {
      state.error = error.message;
      render();
    }
  });

  app.querySelectorAll("[data-action='toggle-task']").forEach((checkbox) => {
    checkbox.addEventListener("change", async () => {
      await api(`/api/tasks/${checkbox.dataset.id}`, {
        method: "PATCH",
        body: JSON.stringify({ done: checkbox.checked }),
      });
      render();
    });
  });

  app.querySelectorAll("[data-action='delete-task']").forEach((button) => {
    button.addEventListener("click", async () => {
      await api(`/api/tasks/${button.dataset.id}`, { method: "DELETE" });
      render();
    });
  });

  app.querySelector("[data-form='settings']")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    state.error = "";
    state.flash = "";
    try {
      const data = await api("/api/me", {
        method: "PATCH",
        body: JSON.stringify({
          name: form.get("name"),
          timezone: form.get("timezone"),
        }),
      });
      state.user = data.user;
      state.flash = "Settings saved.";
      render();
    } catch (error) {
      state.error = error.message;
      render();
    }
  });
}

window.addEventListener("popstate", () => {
  state.menuOpen = false;
  render();
});

await loadUser();
await render();
