# BreakMyApp for Antigravity

This plugin is the Antigravity counterpart of the Claude Code plugin in
`plugins/claude-code` and the Codex plugin in `plugins/codex`. It bundles the
same MCP server (`mcp_config.json`), the same `breakmyapp-fix-loop` skill, and
the `breakmyapp-fix` skill, which is the Antigravity form of the Claude Code
`/breakmyapp:fix` command.

## Install the plugin

From a local checkout of this repository, install the plugin with the
Antigravity CLI:

```bash
agy plugin install ./plugins/antigravity
```

Inside an interactive Antigravity CLI session, you can run
`/plugin install ./plugins/antigravity` instead. You can also copy
`plugins/antigravity` into `.agents/plugins/breakmyapp` (workspace scope) or
`~/.gemini/config/plugins/breakmyapp` (global scope).

## Or add the MCP server by hand

```bash
agy mcp add breakmyapp -- npx -y breakmyapp mcp --allow-writes
```

The same server in `~/.gemini/config/mcp_config.json` (global) or
`.agents/mcp_config.json` (workspace):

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

## Run the fix loop

> Test http://localhost:3000 with BreakMyApp and fix every finding.

The skill starts the app if needed, calls `run_test`, fixes every confirmed
finding in `breakmyapp-results/latest/findings.json` from the highest severity
down, proves each fix with `breakmyapp verify`, and reruns the test to report
the before and after scores.

## Fix one finding

> Fix BreakMyApp finding BMA-0003.

You can also invoke `/breakmyapp-fix` in chat. The `breakmyapp-fix` skill reads
the finding's brief, makes the smallest fix, and runs
`npx breakmyapp verify BMA-0003` until it exits 0.

From a terminal, `npx breakmyapp fix BMA-0003 --agent agy` writes the brief and
starts Antigravity CLI interactively on `gemini-4-neon-high` with a two-line
prompt that names it. For unattended fixes on separate branches, run
`npx breakmyapp fix BMA-0003 --headless --agent agy` (runs `agy -p` on
`gemini-4-neon-high` in `accept-edits` mode with `breakmyapp verify` allowed in
the shell, then verifies and opens a pull request).

If `npx` fails inside the project because of its own `package.json` (for
example `EOVERRIDE`), use `bunx breakmyapp`, or run `npm install -g breakmyapp`
and set the MCP `command` to `breakmyapp` instead of `npx`.
