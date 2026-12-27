# BreakMyApp for Codex

This plugin is the Codex counterpart of the Claude Code plugin in
`plugins/claude-code` and the Antigravity plugin in `plugins/antigravity`. It
bundles the same MCP server, the same
`breakmyapp-fix-loop` skill, and the `breakmyapp-fix` skill, which is the
Codex form of the Claude Code `/breakmyapp:fix` command.

## Install the plugin

Add this repository as a plugin marketplace, then install BreakMyApp from it:

```bash
codex plugin marketplace add render-oss/breakmyapp
```

In a Codex session, run `/plugins`, open the BreakMyApp marketplace, and
install the plugin. Start a new session to load its skill and MCP server.

## Or add the MCP server by hand

```bash
codex mcp add breakmyapp -- npx -y breakmyapp mcp --allow-writes
```

The same server in `~/.codex/config.toml`:

```toml
[mcp_servers.breakmyapp]
command = "npx"
args = ["-y", "breakmyapp", "mcp", "--allow-writes"]
```

## Run the fix loop

> Test http://localhost:3000 with BreakMyApp and fix every finding.

The skill starts the app if needed, calls `run_test`, fixes every confirmed
finding in `breakmyapp-results/latest/findings.json` from the highest severity
down, proves each fix with `breakmyapp verify`, and reruns the test to report
the before and after scores.

## Fix one finding

> Fix BreakMyApp finding BMA-0003.

The `breakmyapp-fix` skill reads the finding's brief, makes the smallest fix,
and runs `npx breakmyapp verify BMA-0003` until it exits 0. From a terminal,
`npx breakmyapp fix BMA-0003 --agent codex` writes the brief and starts Codex
with a two-line prompt that names it.

If `npx` fails inside the project because of its own `package.json` (for
example `EOVERRIDE`), use `bunx breakmyapp`, or run `npm install -g breakmyapp`
and set the MCP `command` to `breakmyapp` instead of `npx`.

## Standalone mode with an OpenAI key

Without a coding agent, BreakMyApp runs its own agent on an OpenAI model:

```bash
OPENAI_API_KEY=... npx breakmyapp test http://localhost:3000 --ai openai
```
