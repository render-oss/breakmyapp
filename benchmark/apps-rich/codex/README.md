# Waymark

Waymark is a local project and task workspace. It uses React, Express, and Node’s built-in SQLite driver.

## Run locally

Use Node.js 22.13 or newer with npm. From the project directory, run

```sh
npm start
```

The first run installs the locked dependencies. The command builds the client and starts both the application and its API at [localhost:3000](http://localhost:3000). Set `PORT` to change the port. Restart the command after editing the source.

Choose **Sign up** to create the first account. Accounts start with an empty dashboard. Data, including profile images and sessions, persists in `data/waymark.db`. The view, search, filters, and sort order are stored in the browser separately for each account and project.

## Workspace behavior

- Dashboard totals cover active projects. Archived projects keep their task counts and allow viewing and export. Restore a project to edit or delete it.
- Overdue tasks are unfinished tasks due before today in the saved timezone. Signup starts with the browser’s timezone.
- In a project, press `/` to focus search, `n` to open a new task, or `Escape` to close a dialog. On touchscreens, drag a board card by its grip.
- CSV downloads include all project tasks, regardless of the current filters.
- The public [pricing page](http://localhost:3000/pricing) uses example prices. All plans link to signup.

## Tests

After the first start, run `npm test` to check the API, calendar logic, task filters, sorting, and CSV format. Tests use temporary in-memory databases.
