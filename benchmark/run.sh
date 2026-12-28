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

# summary.json holds one entry per app. A run replaces the entries of the apps it ran and keeps the
# rest, so running one app at a time, or one again, does not drop the others.
summary="$date_dir/summary.json"
failed=0
for app in "${apps[@]}"; do
  out="$date_dir/$app"
  node - "$app" "$out" "$summary" <<'NODE' || failed=1
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const [app, out, summaryFile] = process.argv.slice(2);
const appDir = path.resolve("benchmark/apps", app);
const outDir = path.resolve(out);
const cliBin = path.resolve("bin/breakmyapp.js");
const meta = JSON.parse(fs.readFileSync(path.join(appDir, "app.json"), "utf8"));
const url = meta.url || "http://127.0.0.1:4500";
const latestDir = path.join(outDir, "latest");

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
      [cliBin, "test", url, "--allow-writes", "--allow-deletes", "--yes", "--out", outDir, "--max-pages", "40", "--max-actions", "150", "--timeout", "600"],
      { cwd: appDir, stdio: "inherit", env: { ...process.env, BREAKMYAPP_TELEMETRY: "0" } },
    );
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

(async () => {
  // Remove any earlier latest/ output so a failed run never reads stale findings.json.
  fs.rmSync(latestDir, { recursive: true, force: true });

  let server;
  let cliCode = 1;
  let runError = null;
  try {
    if (!meta.url) {
      server = spawn("bash", ["-c", meta.start], { cwd: appDir, stdio: "inherit", detached: true });
      await waitReady(url, server);
    }
    console.log(`== ${app} (${url})`);
    cliCode = await runCli();
  } catch (err) {
    runError = err instanceof Error ? err.message : String(err);
    console.error(runError);
  } finally {
    if (server?.pid) {
      const exited =
        server.exitCode !== null || server.signalCode !== null
          ? Promise.resolve()
          : new Promise((resolve) => server.once("exit", resolve));
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {}
      // Force-kill the process group after 5 s if the app server ignores SIGTERM.
      let killTimer;
      try {
        await Promise.race([
          exited,
          new Promise((resolve) => {
            killTimer = setTimeout(() => {
              try {
                process.kill(-server.pid, "SIGKILL");
              } catch {}
              resolve();
            }, 5000);
          }),
        ]);
      } finally {
        clearTimeout(killTimer);
      }
    }
  }

  let rows = [];
  try {
    rows = JSON.parse(fs.readFileSync(summaryFile, "utf8"));
  } catch {
    // no summary yet, or one from an interrupted run
  }
  let row;
  let wroteFindings = false;
  try {
    const { summary } = JSON.parse(fs.readFileSync(path.join(latestDir, "findings.json"), "utf8"));
    wroteFindings = true;
    row = {
      app,
      exitCode: cliCode,
      score: summary.score,
      counts: summary.counts,
      pages: summary.pages,
      interactions: summary.interactions,
      ttff: summary.timeToFirstFindingMs,
      stoppedEarly: summary.stoppedEarly ?? null,
      notTested: summary.notTested ?? null,
      unreadRequests: summary.unreadRequests ?? null,
      unattributedWrites: summary.unattributedWrites ?? null,
      checks: summary.checks
        ? {
            ran: summary.checks.filter((check) => check.ran.length > 0).map((check) => check.id),
            total: summary.checks.length,
          }
        : null,
      agent: summary.agent || null,
      agentError: summary.agentError || null,
      ...(runError ? { error: runError } : cliCode !== 0 ? { error: `breakmyapp exited with status ${cliCode}` } : {}),
    };
  } catch {
    row = {
      app,
      exitCode: cliCode,
      error: runError || (cliCode !== 0 ? `breakmyapp exited with status ${cliCode}` : "the run wrote no findings.json"),
    };
  }
  rows = [...rows.filter((existing) => existing.app !== app), row].sort((a, b) => a.app.localeCompare(b.app));
  fs.writeFileSync(summaryFile, `[\n${rows.map((line) => JSON.stringify(line)).join(",\n")}\n]\n`);
  if (runError || cliCode !== 0 || !wroteFindings || row.agentError) {
    process.exitCode = 1;
  }
})().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
NODE
done
echo "Results in $date_dir"
exit "$failed"
