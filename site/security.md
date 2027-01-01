# Privacy, Safety, and Telemetry

HTML version: [https://breakmyapp.ai/security/](https://breakmyapp.ai/security/)

BreakMyApp runs locally by default with no account or upload. It is a functional QA tool, not a security scanner, and enforces strict origin, action, and redaction boundaries.

## Scope and action policy

- **Exact origin for browser navigation:** External links, embedded content, and cross-origin redirects are not followed. Private-network addresses other than localhost are refused.
- **Authorization prompt:** Remote origins require interactive confirmation, or `--yes` in CI.
- **Hard-blocked controls:** Controls matching `pay`, `payment`, `purchase`, `buy`, `checkout`, `transfer`, `refund`, or `charge`, session-ending sign-out/sign-off controls, and `wipe`/`drop` controls are never clicked.
- **Safe read-only default:** Without `--allow-writes`, broader destructive or state-changing controls are skipped and `POST`, `PUT`, `PATCH`, and `DELETE` requests (other than GraphQL read queries) are blocked before leaving the browser (except Chromium `sendBeacon` and `keepalive` page-exit requests).
- **Scoped writes and deletes:** With `--allow-writes`, remote origins require an entry in `writeOrigins` in `breakmyapp.config.json`. With `--allow-deletes`, delete controls stay blocked unless proven to belong to a single non-financial record created by this run (tracked in `writes.json`).

## Data, models, and sandboxes

- **Local by default:** Reports, screenshots, traces, and findings stay on your machine. Authorization headers, cookies, bearer tokens, URL credentials, and secret query parameters are redacted before writing to disk or sending to an AI model. Screenshots and traces can still capture personal data rendered by your application, so review artifacts before sharing them.
- **Sandboxed AI models:** In AI modes, the model sees redacted page summaries and acts only through BreakMyApp's browser tools inside your origin and action budget. It cannot run arbitrary JavaScript or shell commands, and `--brief` files are redacted and fenced as untrusted data.
- **External network traffic:** Outside requests your target app makes, BreakMyApp may fetch scripts named in a finding's stack trace and their source maps when writing fix briefs in a git repo, download a missing Playwright browser binary on first run, contact a configured AI provider (or GitHub OIDC when configured), post opt-in anonymous telemetry when enabled, run `git push` / `gh pr create` on verified `fix --headless` branches, or connect to your Render workspace when you opt into `--sandbox render`.
- **Opt-in `--sandbox render`:** Uploads run config, `--brief` text, ignore entries, optional `--auth` / `--setup` storage state, `--baseline` folder when passed, optional per-run AI credentials, and for headless fixes, a single-commit `HEAD` bundle plus `findings.json`, briefs, and per-finding storage state. See [docs/render.md](https://github.com/render-oss/breakmyapp/blob/main/docs/render.md).

## Telemetry

Off by default. Never includes URLs or findings.

After the first interactive run, the CLI asks once whether to send anonymous run stats. In CI (`CI=true`) or with `BREAKMYAPP_TELEMETRY=0`, nothing is asked or sent. In non-interactive shells outside CI, nothing is asked, and nothing is sent unless you previously opted in.

### Example payload sent on opt-in

```json
{
  "schemaVersion": 1,
  "version": "0.6.10",
  "os": "darwin 25.2.0",
  "nodeVersion": "v22.23.3",
  "durationMs": 47210,
  "pages": 10,
  "interactions": 30,
  "findings": [
    { "category": "http-failure", "severity": "high", "status": "confirmed" },
    { "category": "form", "severity": "medium", "status": "confirmed" }
  ],
  "accessibility": 2,
  "timeToFirstFindingMs": 4120,
  "ai": { "ran": false }
}
```

When AI exploration runs, `ai` includes `"mode": "standalone"`.

### What the collector stores

- One POST per completed run to `https://s2p.breakmyapp.ai/v1/runs` with a 3-second timeout (failures are silent).
- Refuses any payload with extra fields, wrong types, or body over 64 KB.
- Stores only the payload above plus the calendar day; no IP address, request headers, cookies, or user/machine IDs are stored in Postgres (Render's HTTP request logs for the web service can record client IP addresses, which the endpoint does not copy).
- Full specification: [docs/telemetry.md](https://github.com/render-oss/breakmyapp/blob/main/docs/telemetry.md) and [SECURITY.md](https://github.com/render-oss/breakmyapp/blob/main/SECURITY.md).

## Reporting a vulnerability

If you find a way to leave the target origin, bypass the action policy, or leak redacted data, email `security@breakmyapp.ai` instead of opening a public issue. Replies within 3 working days; confirmed fixes or mitigation plans within 14 days.
