# Baton

A task and sprint workspace: projects, tasks in List or Board view, comments, CSV export and per-user settings.

## Run

```sh
npm start
```

Open http://localhost:3000. There is nothing to install or build. The only requirement is Node 22.13 or newer.

| Variable   | Default  | Purpose                                   |
| ---------- | -------- | ----------------------------------------- |
| `PORT`     | `3000`   | Port for the site and its API             |
| `DATA_DIR` | `./data` | Folder that holds the SQLite database     |

To start over with an empty database, stop the server and delete the `data` folder.

## Test

```sh
npm test
```

The tests start the server on a random port with a temporary database.

## Layout

- `server/index.js`: HTTP server, static files, request parsing
- `server/api.js`: API routes and access rules
- `server/db.js`: SQLite schema and connection
- `server/validate.js`: input validation
- `public/js/shared.js`: constants and date checks used by both server and browser
- `public/js/pages/`: one module per page
