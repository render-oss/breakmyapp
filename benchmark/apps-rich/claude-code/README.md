# Sprintwise

A team task and sprint workspace: projects, tasks with List and Board views, comments, CSV export, per-user settings, and a public pricing page.

## Run

Requires Node.js 22.13 or newer. There are no dependencies to install.

```sh
npm start
```

Then open <http://localhost:3000>.

| Variable   | Default  | Purpose                                  |
| ---------- | -------- | ---------------------------------------- |
| `PORT`     | `3000`   | Port for the app (pages, API, assets)    |
| `DATA_DIR` | `./data` | Directory holding the SQLite database    |

Example: `PORT=8080 npm start`.

## Layout

- `server.js` – HTTP server, JSON API, sessions, and SQLite storage (Node built-ins only).
- `public/app.js` – client application (routing, views, drag-and-drop, keyboard shortcuts).
- `public/styles.css` – styles for desktop and mobile.

## Behavior notes

- Dashboard task counts (open, completed, overdue) cover active projects only; archived projects keep their own per-project counts.
- A task is overdue when it is not done and its due date is before today in the timezone saved in Settings. New accounts start with the browser's timezone.
- The selected view, status and priority filters, and sort order are remembered per project in the browser. The search box starts empty on each visit.
- Archived projects are read-only on the server as well as in the UI until restored.
