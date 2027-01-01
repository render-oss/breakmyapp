# Security policy

## Scope

BreakMyApp runs on your machine by default against an application you name. It
opens a browser, interacts with the application, and writes reports to a local
directory. It is not a security scanner and does not test for vulnerabilities.

What it protects:

- **Scope.** Only the exact origin you pass is tested. External links, embedded
  content, and redirects to other origins are not followed. Private-network
  addresses other than localhost are refused.
- **Authorization.** Remote origins require a confirmation, or `--yes` in CI.
- **Actions.** Controls matching `pay`, `payment`, `purchase`, `buy`,
  `checkout`, `transfer`, `refund`, or `charge`, session-ending sign-out and
  sign-off controls, and `wipe` or `drop` controls are never clicked; without
  `--allow-writes`, broader destructive or state-changing labels (such as
  `delete`, `remove`, `destroy`, `trash`, `archive`, `cancel`, `reset`, `clear`,
  `unsubscribe`, `deactivate`, `send`, and `publish`) are not clicked either,
  and POST, PUT, PATCH, and DELETE requests (other than GraphQL read queries)
  are blocked before leaving the browser (except Chromium `sendBeacon` and
  `keepalive` page-exit requests; see `README.md`). With `--allow-writes`,
  `delete`, `remove`, `destroy`, and `trash` controls stay blocked unless
  `--allow-deletes` is also set and the control is proven to belong to a single
  non-financial record this run created (either listed in `writes.json` or in a
  row the run just added with its run tag), and writes to a remote origin or a
  remote API require an entry in `writeOrigins` in `breakmyapp.config.json`.
- **Data.** By default, reports stay local. Authorization headers, cookies,
  bearer tokens, URL credentials, and secret-bearing query parameters are
  redacted before anything is written or sent to a model. Telemetry is opt-in
  and never includes the target URL or finding content. Outside requests the
  target page itself makes, the only other network connections are configured AI
  provider calls (and GitHub Actions OIDC token exchange when configured) when
  AI exploration runs, a first-run Playwright browser download when the required
  browser binary is missing, and Render API / Render Sandboxes connections in
  your own workspace when you opt into `--sandbox render` (which uploads run
  config, `--brief` text, ignore entries, optional `--auth` or `--setup` storage
  state, the `--baseline` run folder when passed, optional per-run AI
  credentials, and for `fix --headless --sandbox render`, a single-commit `HEAD`
  bundle plus `findings.json`, finding briefs, and per-finding `storageState`
  files; see `docs/render.md`).
- **Models.** In AI modes the model receives redacted, structured page summaries
  and can act only through the toolbox. It cannot run JavaScript or shell
  commands, leave the origin, or exceed the action budget.

## Reporting a vulnerability

If you find a way to make BreakMyApp leave its origin, bypass the action policy,
leak data it should redact, or execute code it should not, email
**security@breakmyapp.ai**. Do not open a public issue.

Include the version, the command, and steps to reproduce. You will get a reply
within three working days and a fix or a mitigation plan within fourteen days
for confirmed reports. Credit is given in the release notes unless you prefer
otherwise.

## Supported versions

The latest minor release receives fixes.
