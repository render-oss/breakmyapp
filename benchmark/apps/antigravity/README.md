# Taskline

A small SaaS web application for a team task tracker, built with Node.js (zero external dependencies) and SQLite (`node:sqlite`).

## Requirements

- Node.js 22.5+ (tested on Node.js 26)

## Run locally

```bash
npm start
```

The app starts on a single port at `http://localhost:3000` (override with `PORT=8080 npm start`). SQLite data is persisted in `data/taskline.db`.

## Run tests

```bash
npm test
```
