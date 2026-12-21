#!/usr/bin/env bash
# Run BreakMyApp against every benchmark app and write a dated results directory.
set -euo pipefail

cd "$(dirname "$0")/.."
npm run build

date_dir="benchmark/results/$(date -u +%Y-%m-%d)"
mkdir -p "$date_dir"

apps=("$@")
if [ ${#apps[@]} -eq 0 ]; then
  for dir in benchmark/apps/*/; do
    [ -f "$dir/app.json" ] && apps+=("$(basename "$dir")")
  done
fi
if [ ${#apps[@]} -eq 0 ]; then
  echo "No apps in benchmark/apps. See benchmark/README.md." >&2
  exit 1
fi

ai_args=("--ai" "none")
if [ -n "${ANTHROPIC_API_KEY:-}" ]; then
  ai_args=("--ai" "anthropic")
elif [ -n "${OPENAI_API_KEY:-}" ]; then
  ai_args=("--ai" "openai")
fi

# summary.json holds one entry per app. A run replaces the entries of the apps it ran and keeps the
# rest, so running one app at a time, or one again, does not drop the others.
summary="$date_dir/summary.json"
for app in "${apps[@]}"; do
  out="$date_dir/$app"
  node - "$app" "$out" "$summary" "${ai_args[@]}" <<'NODE'
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const [app, out, summaryFile, ...aiArgs] = process.argv.slice(2);
const appDir = path.resolve("benchmark/apps", app);
const meta = JSON.parse(fs.readFileSync(path.join(appDir, "app.json"), "utf8"));
const url = meta.url || "http://127.0.0.1:4500";

async function waitReady(target, child) {
  let exitCode = null;
  child.once("exit", (code, signal) => {
    exitCode = signal || code || 1;
  });
  for (let i = 0; i < 60; i += 1) {
    if (exitCode !== null) {
      throw new Error(`${app} exited (${exitCode}) before becoming reachable at ${target}.`);
    }
    try {
      const res = await fetch(target);
      if (res.status > 0) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`${app} did not become reachable at ${target} within 60 seconds.`);
}

function runCli() {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["bin/breakmyapp.js", "test", url, "--allow-writes", "--yes", ...aiArgs, "--out", out, "--max-pages", "40", "--max-actions", "150", "--timeout", "600"],
      { stdio: "inherit", env: { ...process.env, BREAKMYAPP_TELEMETRY: "0" } },
    );
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

(async () => {
  let server;
  try {
    if (!meta.url) {
      server = spawn("bash", ["-c", meta.start], { cwd: appDir, stdio: "inherit", detached: true });
      await waitReady(url, server);
    }
    console.log(`== ${app} (${url})`);
    await runCli();
  } finally {
    if (server?.pid) {
      const exited =
        server.exitCode !== null || server.signalCode !== null
          ? Promise.resolve()
          : new Promise((resolve) => server.once("exit", resolve));
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {}
      await Promise.race([
        exited,
        new Promise((resolve) =>
          setTimeout(() => {
            try {
              process.kill(-server.pid, "SIGKILL");
            } catch {}
            resolve();
          }, 5000),
        ),
      ]);
    }
  }

  let rows = [];
  try {
    rows = JSON.parse(fs.readFileSync(summaryFile, "utf8"));
  } catch {
    // no summary yet, or one from an interrupted run
  }
  let row;
  try {
    const { summary } = JSON.parse(fs.readFileSync(path.join(out, "latest", "findings.json"), "utf8"));
    row = {
      app,
      score: summary.score,
      counts: summary.counts,
      pages: summary.pages,
      interactions: summary.interactions,
      ttff: summary.timeToFirstFindingMs,
      agent: summary.agent || null,
    };
  } catch {
    row = { app, error: "the run wrote no findings.json" };
  }
  rows = [...rows.filter((existing) => existing.app !== app), row].sort((a, b) => a.app.localeCompare(b.app));
  fs.writeFileSync(summaryFile, `[\n${rows.map((line) => JSON.stringify(line)).join(",\n")}\n]\n`);
})().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
NODE
done
echo "Results in $date_dir"
