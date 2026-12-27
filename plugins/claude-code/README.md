# BreakMyApp for Claude Code

This plugin bundles the BreakMyApp MCP server, the `breakmyapp-fix-loop` skill,
and the `/breakmyapp:fix` command. It is the Claude Code counterpart of the
Codex plugin in `plugins/codex` and the Antigravity plugin in
`plugins/antigravity`.

## Install the plugin

Add this repository as a plugin marketplace, then install BreakMyApp from it:

```bash
claude plugin marketplace add render-oss/breakmyapp
claude plugin install breakmyapp@breakmyapp
```

Start a new session to load the skill, the command, and the MCP server.

## Or add the MCP server by hand

```bash
claude mcp add breakmyapp -- npx -y breakmyapp mcp --allow-writes
```

## Run the fix loop

> Test http://localhost:3000 with BreakMyApp and fix every finding.

The skill starts the app if needed, calls `run_test`, fixes every confirmed
finding in `breakmyapp-results/latest/findings.json` from the highest severity
down, proves each fix with `breakmyapp verify`, and reruns `run_test` to report
the before and after scores.

## Fix one finding

```text
/breakmyapp:fix BMA-0003
```

The command reads the finding's brief, makes the smallest fix, and runs
`npx breakmyapp verify BMA-0003` until it exits 0. From a terminal,
`npx breakmyapp fix BMA-0003` writes the brief and starts Claude Code with a
two-line prompt that names it.

If `npx` fails inside the project because of its own `package.json` (for
example `EOVERRIDE`), use `bunx breakmyapp`, or run `npm install -g breakmyapp`
and set the MCP `command` to `breakmyapp` instead of `npx`.

## Standalone mode with an Anthropic key

Without a coding agent, BreakMyApp runs its own agent on Anthropic models:

```bash
ANTHROPIC_API_KEY=... npx breakmyapp test http://localhost:3000 --ai anthropic
```
