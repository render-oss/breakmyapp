# Richer benchmark brief

Build a web application for a team task and sprint workspace.

Requirements:

1. Visitors can sign up with full name, email, and password, log in, and log out. Each user sees only their own projects, tasks, comments, and settings.
2. Logged-in users land on a dashboard showing summary counts (active projects, open tasks, completed tasks, and overdue tasks calculated in the user's saved timezone) and a project list filterable by active or archived status, with open and completed task counts on each project.
3. Users can create a project with a name and optional description, rename or edit it, archive or restore it, and permanently delete a project behind a confirmation prompt (canceling the confirmation must leave the project unchanged).
4. Inside an active project, users can switch between a List view and a Board view (`Todo`, `In Progress`, and `Done` columns with drag-and-drop between columns to update status). Archived projects are read-only until restored.
5. Users can create, edit, and delete tasks with a required title, optional description, status (`todo`, `in_progress`, `done`), priority (`low`, `medium`, `high`), comma-separated tags, and an optional due date typed in `YYYY-MM-DD` format (rejecting impossible calendar dates such as `2026-02-30` with a validation error).
6. Users can add and delete comments on a task, with each task showing its comment count.
7. Inside a project, users can search tasks by title, description, or tag, filter by status and priority, and sort by due date, priority, or newest; the selected view, filters, and sort persist across page reloads. Users can also export the project's tasks as a CSV download.
8. Pressing `/` focuses the task search input, pressing `n` focuses the new-task title input when focus is not inside an editable field, and pressing `Escape` closes any open modal or drawer.
9. A settings page lets users update their display name and IANA timezone (immediately updating overdue calculations) and upload a profile avatar image (`PNG` or `JPEG` up to 2 MB, rejecting other file types with a clear error).
10. A public pricing page lists three plans (`Starter`, `Team`, and `Enterprise`) with a monthly/annual billing toggle that updates plan prices and call-to-action links that lead to signup.
11. Every page must work cleanly on desktop (`1280px`) and mobile (`375px`) screens with no horizontal overflow and no sticky bars covering interactive controls.

Use whatever stack you prefer. The app must run locally with one command and
serve on a single port. Do not add features beyond this list.
