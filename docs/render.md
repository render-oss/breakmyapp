# BreakMyApp on Render

BreakMyApp runs locally on your machine by default, with no account and no API key. When you want isolated cloud browsers, parallel Firecracker bug-fixing, or durable multi-browser QA for Render Preview Environments, BreakMyApp integrates natively with [Render Sandboxes](https://render.com/docs/sandboxes) and [Render Workflows](https://render.com/docs/workflows).

## 1. Run `breakmyapp test` in a Render Sandbox

```bash
npx breakmyapp test https://my-app-pr-42.onrender.com --sandbox render --yes
```

What happens:

1. **Zero local browser download:** On the first run for a BreakMyApp version and browser engine (`chromium`, `firefox`, or `webkit`), BreakMyApp prepares a reusable, secret-free filesystem snapshot (for example `bma-env-0-6-10-chromium`, with dots replaced by hyphens) in your workspace's default Render Sandbox group (or a group named `breakmyapp` when no default group exists). Subsequent runs restore from that snapshot and download the completed report into `--out`.
2. **Same flags and local artifacts:** `--browser`, `--auth`, `--baseline`, `--diff`, `--brief`, `--allow-writes`, `--setup`, `--teardown`, `--a11y`, and `--ai` work in Render Sandboxes. `--diff`, `breakmyapp.config.json`, `.breakmyapp/ignore.json`, and `--setup`/`--teardown` run on your machine; `--baseline` uploads the baseline run folder to the sandbox for replay comparison; live progress streams from the sandbox; and the completed report (`index.html`, `findings.json`, screenshots, traces, Playwright tests, and fix briefs with host source hints) is downloaded into `--out`.
3. **Cleanup and timeout backstops:** Pressing `Ctrl-C` stops the in-sandbox run, terminates tracked sandboxes, and runs `--teardown` (a second `Ctrl-C` runs synchronous teardown and terminates active sandboxes immediately). Every sandbox also carries a finite Render runtime timeout (`timeout + 600s` for deterministic runs, `timeout + 3600s` when AI exploration runs, or a 24-hour backstop for `--unlimited`) so an abrupt host crash cannot leave a sandbox running indefinitely.

### Authentication

`--sandbox render` checks credentials in this order:

1. `RENDER_API_KEY` and `RENDER_WORKSPACE_ID` environment variables (recommended for CI and Render Workflows).
2. Your existing Render CLI login (`$RENDER_CLI_CONFIG_DIR/cli.yaml` or `~/.render/cli.yaml`, created by `render login` and `render workspace set`). Expiring CLI OAuth tokens are refreshed before provisioning when `render` is on `PATH`.

### Limitations for `test --sandbox render`

- **Remote URLs only:** Remote Render Sandboxes cannot reach `localhost` on your laptop, so local targets are rejected immediately with exit code `2`. Deploy a preview URL or omit `--sandbox`.
- **Headless only:** `--headed` opens a local browser window and cannot be combined with `--sandbox render`.
- **Sandbox lifetime cap for AI runs:** Local AI exploration has no wall-clock timeout; in Render Sandboxes, AI-enabled runs have a `timeout + 3600s` lifetime cap (or 24 hours with `--unlimited`).
- **Render private networking:** Render Sandboxes (public beta) do not yet support private networking to internal Render services; test publicly reachable preview or staging URLs.

## 2. Parallel Firecracker bug-fixing with `fix --headless --sandbox render`

```bash
# After a local run (where the recorded target is already http://127.0.0.1:3000):
npx breakmyapp fix --all --headless --sandbox render --start "PORT=3000 npm start"

# After testing a remote preview URL (pass a sandbox-local --url that matches --start):
npx breakmyapp fix --all --headless --sandbox render \
  --start "PORT=3000 npm start" \
  --url http://127.0.0.1:3000
```

Instead of switching branches on your laptop one finding at a time, `--sandbox render` runs every confirmed finding in parallel inside isolated Render Sandboxes:

1. **Leaves your working tree untouched:** BreakMyApp exports a single-commit shallow `HEAD` bundle (preserving the exact `HEAD` commit SHA without older commit history) into a temporary secret-free project snapshot (installing dependencies once when a lockfile is present), then fans out one Firecracker sandbox per confirmed finding. Your local uncommitted edits and checked-out branch are never modified.
2. **Per-sandbox app startup (`--start` + local `--url`):** `--sandbox render` requires `--start "<command>"` and a sandbox-local target URL (defaulting to the run's target when local, or pass `--url http://127.0.0.1:<port>` after a remote preview run). BreakMyApp starts the app inside each sandbox before the coding agent runs, excludes pre-existing runtime files created by startup, and restarts the app (or runs `--restart`) before running the authoritative `breakmyapp verify` gate.
3. **Zero git or GitHub credentials inside sandboxes:** Each worker sandbox exports its commit as an incremental `git bundle`. BreakMyApp downloads the bundle, imports `refs/heads/breakmyapp/fix-<id>` on your machine with `git fetch`, and pushes / opens pull requests with `gh pr create` from your host.
4. **Automatic cleanup:** Every worker sandbox and the temporary project snapshot are deleted when the run finishes or on `Ctrl-C` (the temporary project snapshot also carries a 24-hour TTL backstop).

### Agent credentials for remote fix sandboxes

Remote sandboxes cannot access interactive desktop logins on your laptop:

- `--agent claude`: set `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, or `CLAUDE_CODE_OAUTH_TOKEN`.
- `--agent codex`: set `OPENAI_API_KEY` or `CODEX_API_KEY`.
- `--agent agy`: Antigravity CLI is a local desktop wrapper and runs without `--sandbox`.

## 3. Durable multi-browser QA on Render Workflows

See [`workflows/render/README.md`](../workflows/render/README.md) for the deployable Render Workflows Blueprint (`workflows/render/render.yaml`).

`qaPreviewFlow` waits durably for a Render Preview Environment to finish deploying (calling `ctx.sleep` between readiness probes), fans out parallel `runBrowserPass` tasks across `chromium`, `firefox`, and `webkit` on Render Sandboxes, merges cross-browser findings to highlight engine-specific regressions, and optionally updates a single GitHub PR comment.

## 4. Official BreakMyApp Render Sandbox image

Every BreakMyApp release publishes a `linux/amd64` Docker image to GitHub Container Registry:

```text
ghcr.io/render-oss/breakmyapp-sandbox:latest
ghcr.io/render-oss/breakmyapp-sandbox:<version>
```

The image is built from [`docker/sandbox/Dockerfile`](../docker/sandbox/Dockerfile) on `node:22-bookworm` with every Render Sandbox required utility (`/bin/sh`, `cat`, `mkdir`, `mount`, `pivot_root`, `umount`, GNU `stat`, `find`, `mv`, `rm`, `tar`, `git`, `curl`), global `breakmyapp`, and preinstalled Playwright `chromium`, `firefox`, and `webkit` under `PLAYWRIGHT_BROWSERS_PATH=/ms-playwright`.

### Import into your default Render Sandbox group

Importing the image as `breakmyapp` into your workspace's **default** sandbox group (or a group named `breakmyapp`, which `--sandbox render` resolves automatically) lets `breakmyapp test --sandbox render` skip downloading Playwright browsers when the Playwright revision matches, and lets cloud coding agents run `breakmyapp` directly inside a Render Sandbox:

```bash
# Find your default sandbox group ID (sbg-...)
render sandbox-groups list --output json

# Import the official BreakMyApp image into that group
render sandbox-groups images import ghcr.io/render-oss/breakmyapp-sandbox:latest \
  --name breakmyapp \
  --group <default-sandbox-group-id> \
  --wait

# Create a sandbox from it and run BreakMyApp directly
render sandboxes create --image breakmyapp --group <default-sandbox-group-id> --timeout 600 --wait
render sandboxes exec <sandbox-id> -- breakmyapp test https://staging.example.com --yes
```

## Security and credential isolation

- **Network policy:** Sandboxes run with `allow-all` outbound egress so the target application's own third-party CDNs, fonts, and APIs load as a real browser sees them; BreakMyApp's own `SessionContext` enforces origin scope and write-blocking inside Playwright.
- **No Render or GitHub credentials in sandboxes:** `RENDER_API_KEY`, `RENDER_WORKSPACE_ID`, SSH keys, and `GITHUB_TOKEN` are never passed into any sandbox.
- **Secret-free snapshots:** Reusable environment snapshots (`bma-env-*`) and temporary fix project snapshots are built with zero API keys, zero `--auth` storage state files, and zero run artifacts (`findings.json` and per-finding `storageState` files are copied only to ephemeral worker sandboxes after snapshot restore).
- **Per-run worker inputs:** Worker sandboxes receive run configuration, `--brief` text, `.breakmyapp/ignore.json` entries, optional `--auth` or `--setup` storage state, the `--baseline` run folder when `--baseline` is passed, the selected AI provider's creation-time `env` variables (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_BASE_URL` for Anthropic/Claude; `OPENAI_API_KEY`, `CODEX_API_KEY`, `OPENAI_BASE_URL` for OpenAI/Codex), and for `fix --headless --sandbox render`, a single-commit `HEAD` bundle plus `findings.json`, the finding's brief, and any per-finding `storageState` file.
- **Brokered credentials:** For custom agent harnesses in Render Sandboxes, use [Render Sandbox Brokered Credentials](https://render.com/docs/sandboxes-brokered-credentials) to inject outbound API headers at the egress gateway without placing keys in sandbox `env`.
- **Confined archive extraction:** Downloaded sandbox tar archives are validated before extraction to reject symlinks, hardlinks, absolute paths, and `..` path traversal.
