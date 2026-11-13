# Tasktide

A small team task tracker: sign up, organize projects, and track tasks with due dates and priorities.

## Run

Requires Node.js 22.13 or newer. There are no dependencies to install.

```sh
npm start
```

Then open http://localhost:3000. Set `PORT` to use a different port.

Data is stored in SQLite at `data/app.db` (override the directory with `DATA_DIR`).

## Stack

- Node.js built-in `http` server and `node:sqlite`
- Server-rendered HTML, plain CSS (responsive down to phone widths)
- Passwords hashed with scrypt; cookie sessions stored in SQLite; CSRF tokens on all authenticated forms
