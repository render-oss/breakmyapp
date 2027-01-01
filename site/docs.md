# BreakMyApp Docs and Quickstart

HTML version: [https://breakmyapp.ai/docs/](https://breakmyapp.ai/docs/) | Agent guide: [https://breakmyapp.ai/AGENTS.md](https://breakmyapp.ai/AGENTS.md)

Start from a coding agent prompt, the local CLI, GitHub Actions, or Render Sandboxes and Workflows.

## Coding agents

Paste either prompt into Claude Code, Codex, Antigravity, Grok Build, or any coding agent with zero plugin setup, or point your agent at [https://breakmyapp.ai/AGENTS.md](https://breakmyapp.ai/AGENTS.md) for the full operational guide.

### Autonomous fix loop (find, fix, verify)

Use against local or disposable dev servers only:

```text
Start my local dev server if it is not running, then run npx -y breakmyapp test <local-url> --allow-writes (local or disposable dev server only) to find bugs in a real browser. For each confirmed finding in ./breakmyapp-results/latest/findings.json (highest severity first), read ./breakmyapp-results/latest/fixes/<id>.md, fix the root cause, and run npx -y breakmyapp verify <id> (exit 0 means fixed; if it exits 2 or still fails after 3 attempts, note why and move on). Rerun the test at the end and report the before and after score.
```

### Report only (ask before editing code)

Reviews findings before touching source files:

```text
Start my local dev server if it is not running, then run npx -y breakmyapp test <local-url> --allow-writes (local or disposable dev server only). Summarize the confirmed bugs in ./breakmyapp-results/latest/findings.json with their reproduction steps and ask which ones to fix.
```

### Plugins and MCP server

Install the plugin for persistent fix-loop skills, or register the MCP server (`io.github.render-oss/breakmyapp`) in any MCP client.

Claude Code:

```bash
claude plugin marketplace add render-oss/breakmyapp
claude plugin install breakmyapp@breakmyapp
```

Codex:

```bash
codex mcp add breakmyapp -- npx -y breakmyapp mcp --allow-writes
```

Or register the plugin marketplace with `codex plugin marketplace add render-oss/breakmyapp`, then run `/plugins` in Codex to install BreakMyApp and start a new session.

Antigravity:

```bash
agy mcp add breakmyapp -- npx -y breakmyapp mcp --allow-writes
```

Grok Build:

```bash
grok mcp add breakmyapp -- npx -y breakmyapp mcp --allow-writes
```

Generic MCP client JSON:

```json
{
  "mcpServers": {
    "breakmyapp": {
      "command": "npx",
      "args": ["-y", "breakmyapp", "mcp", "--allow-writes"]
    }
  }
}
```

## CLI and key flags

Run directly from your terminal with Node 22+. Missing Playwright browsers download automatically on first use.

```bash
npx breakmyapp test http://localhost:3000
```

```bash
npx breakmyapp fix BMA-0001 && npx breakmyapp verify BMA-0001
```

Also available: `npx breakmyapp card BMA-0001` (shareable finding card), `npx breakmyapp badge` (score badge), and `npx breakmyapp ignore BMA-0001 --reason "..."` (suppress a known finding in `.breakmyapp/ignore.json`). `verify` exits `0` when fixed, `1` when still broken, and `2` when steps cannot replay.

| Flag | Default | What it does |
| :--- | :--- | :--- |
| `--allow-writes` | off | Submit signup, create, and edit forms with synthetic data (remote origins require `writeOrigins` in `breakmyapp.config.json`). |
| `--allow-deletes` | off | With `--allow-writes`, click delete controls on records proven created by this run. |
| `--auth <file>` | unset | Start from saved Playwright storage state (captured via `breakmyapp login`). |
| `--diff [base]` | off | Prioritize discovered routes affected by uncommitted or branch git changes. |
| `--ai <provider>` | `auto` | `auto`, `anthropic`, `openai`, or `none`. Runs AI exploration when an API key is configured. |
| `--brief <file>` | off | Pass a UTF-8 spec or product brief (up to 32,000 chars, redacted) to AI exploration and review; ignored with a warning when no AI provider runs. |
| `--ai-max-cost <usd>` | `5` | Dollar cap for AI exploration and review spend. |
| `--a11y` | off | Run axe-core accessibility checks and report violations separately. |
| `--browser <name>` | `chromium` | `chromium`, `firefox`, or `webkit`. |
| `--viewport <name>` | `both` | `both` (1440×900 + 390×844), `desktop`, or `mobile`. |
| `--sandbox render` | local | Execute `test` or parallel headless `fix` inside isolated Render Sandboxes. |
| `--baseline <run>` | unset | Compare against an earlier run (`latest`, run ID, folder, or `findings.json`) to label new, open, flaky, and fixed bugs. |
| `--max-pages` / `--max-actions` / `--timeout` | `25` / `100` / `300`s | Crawl bounds; pass `--unlimited` to lift page, action, depth, and AI step caps. |

## Auth and safe writes

Behind Google OAuth, Clerk, Auth0, or SSO? Capture a local browser session once; BreakMyApp writes `0600` storage state to `.breakmyapp/auth.json` and gitignores it automatically.

```bash
npx breakmyapp login http://localhost:3000
```

```bash
npx breakmyapp test http://localhost:3000 --auth .breakmyapp/auth.json
```

To allow writes against a disposable staging origin, list it in `breakmyapp.config.json` (`"writeOrigins": ["https://staging.example.com"]`) and optionally wire `--setup` and `--teardown` scripts to create and clean up a test account.

## GitHub Action

Run BreakMyApp on pull requests and base-branch pushes against a [Render preview environment](https://render.com/docs/preview-environments) or staging URL. With base-branch runs enabled, `fail-on: new-high` fails only on new high or critical regressions.

```yaml
on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read
  actions: read
  pull-requests: write

jobs:
  breakmyapp:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: render-oss/breakmyapp/action@v0.6.10
        with:
          url: ${{ github.event_name == 'pull_request' && format('https://my-app-pr-{0}.onrender.com', github.event.pull_request.number) || 'https://my-app-staging.onrender.com' }}
          diff: auto
          fail-on: new-high
```

## Render Sandboxes and Workflows

Run browser tests or parallel headless fixes inside ephemeral Firecracker microVMs in your Render workspace using `RENDER_API_KEY` and `RENDER_WORKSPACE_ID` (or your Render CLI login).

```bash
npx breakmyapp test https://my-app-pr-42.onrender.com --sandbox render --yes
```

```bash
npx breakmyapp fix --all --headless --sandbox render \
  --start "PORT=3000 npm start" --url http://127.0.0.1:3000
```

Headless sandbox fixes require agent API credentials in your environment (such as `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` / `CODEX_API_KEY`) and import each branch via `git bundle` without modifying dirty local files, pushing and opening pull requests only for verified fixes (unverified fixes stay on local branches). You can also import the official sandbox image `ghcr.io/render-oss/breakmyapp-sandbox:latest` or deploy the durable Chromium, Firefox, and WebKit [Render Workflows Blueprint](https://github.com/render-oss/breakmyapp/blob/main/workflows/render/README.md). See [docs/render.md](https://github.com/render-oss/breakmyapp/blob/main/docs/render.md) for full details.

## Full repo docs

- [AGENTS.md (agent guide)](https://breakmyapp.ai/AGENTS.md)
- [Benchmark (Markdown)](https://breakmyapp.ai/benchmark.md)
- [Security (Markdown)](https://breakmyapp.ai/security.md)
- [llms.txt](https://breakmyapp.ai/llms.txt)
- [README and all flags](https://github.com/render-oss/breakmyapp#readme)
- [Render Sandboxes and Workflows](https://github.com/render-oss/breakmyapp/blob/main/docs/render.md)
- [GitHub Action reference](https://github.com/render-oss/breakmyapp/blob/main/action/README.md)
- [Fix loop skill](https://github.com/render-oss/breakmyapp/blob/main/plugins/claude-code/skills/breakmyapp-fix-loop/SKILL.md)
- [Architecture](https://github.com/render-oss/breakmyapp/blob/main/docs/architecture.md)
- [Product spec](https://github.com/render-oss/breakmyapp/blob/main/SPEC.md)
- [Security policy](https://github.com/render-oss/breakmyapp/blob/main/SECURITY.md)
- [Contributing](https://github.com/render-oss/breakmyapp/blob/main/CONTRIBUTING.md)
- [Changelog](https://github.com/render-oss/breakmyapp/blob/main/CHANGELOG.md)
- [npm package](https://www.npmjs.com/package/breakmyapp)
- [MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.render-oss%2Fbreakmyapp/versions/latest)
