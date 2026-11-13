# Taskly

A small project and task tracker. Requires Node.js 22 or newer.

```sh
npm start
```

Open http://localhost:3000. No dependency installation is required. Set `PORT` to change the port. The server serves the interface and API on the same port.

Visitors see a clearly labeled sample workspace and can sign up or log in. New accounts start with an empty workspace. Create projects, rename or archive them, and switch between active and archived projects. Open a project to add tasks with priorities and optional due dates, complete tasks, or delete them. Profile settings save a display name and timezone. Pricing calls to action open signup; billing is not implemented.

Accounts, projects, tasks, and sessions persist in `.data/db.json` (excluded from Git). Passwords are salted and hashed with scrypt, and sessions use HTTP-only cookies. Each account has a private workspace. This is a local, single-process application; the JSON file is not intended for multi-process hosting.

Run the end-to-end API checks with `npm test`.
