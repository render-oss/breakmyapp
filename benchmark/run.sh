#!/usr/bin/env bash
# Run BreakMyApp against every benchmark app and write a dated results directory.
set -euo pipefail

cd "$(dirname "$0")/.."
npm run build

suite="${BMA_SUITE:-apps}"
case "$suite" in
  apps|apps-rich) ;;
  *) echo "BMA_SUITE must be apps or apps-rich, not '$suite'." >&2; exit 2 ;;
esac

case "${BMA_UNLIMITED:-}" in
  ""|true|false) ;;
  *) echo "BMA_UNLIMITED must be true or false, not '${BMA_UNLIMITED}'." >&2; exit 2 ;;
esac

case "${BMA_REQUIRE_AI:-}" in
  ""|true|false) ;;
  *) echo "BMA_REQUIRE_AI must be true or false, not '${BMA_REQUIRE_AI}'." >&2; exit 2 ;;
esac

available_apps=()
for dir in "benchmark/$suite"/*/; do
  [ -f "$dir/app.json" ] && available_apps+=("$(basename "$dir")")
done
if [ ${#available_apps[@]} -eq 0 ]; then
  echo "No apps in benchmark/$suite. See benchmark/README.md." >&2
  exit 1
fi

apps=("$@")
if [ ${#apps[@]} -eq 0 ]; then
  apps=("${available_apps[@]}")
else
  for app in "${apps[@]}"; do
    found=0
    for known in "${available_apps[@]}"; do
      if [ "$app" = "$known" ]; then found=1; break; fi
    done
    if [ "$found" -ne 1 ]; then
      echo "Unknown app '$app' in benchmark/$suite (available: ${available_apps[*]})." >&2
      exit 2
    fi
  done
fi

if [ -n "${BMA_AI_MODEL:-}" ] && { [ "${BMA_UNLIMITED:-}" = "true" ] || [ -n "${BMA_AI_MAX_COST:-}" ]; }; then
  node --input-type=module -e '
    import { priceFor } from "./dist/agent/pricing.js";
    const model = process.env.BMA_AI_MODEL.trim();
    if (!priceFor(model)) {
      console.error(`Model "${model}" has no entry in src/agent/pricing.ts, so --ai-max-cost cannot enforce a dollar cap.`);
      process.exit(2);
    }
  '
fi

date_utc="$(date -u +%Y-%m-%d)"
if [ "$suite" = "apps" ]; then
  date_dir="benchmark/results/$date_utc"
else
  date_dir="benchmark/results/$suite/$date_utc"
fi
mkdir -p "$date_dir"

# summary.json holds one entry per app. A run replaces the entries of the apps it ran and keeps the
# rest, so running one app at a time, or one again, does not drop the others.
summary="$date_dir/summary.json"
failed=0
for app in "${apps[@]}"; do
  out="$date_dir/$app"
  node - "$app" "$out" "$summary" "$suite" <<'NODE' || failed=1
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const [app, out, summaryFile, suite] = process.argv.slice(2);
const appDir = path.resolve("benchmark", suite, app);
const outDir = path.resolve(out);
const cliBin = path.resolve("bin/breakmyapp.js");
const meta = JSON.parse(fs.readFileSync(path.join(appDir, "app.json"), "utf8"));
const url = meta.url || "http://127.0.0.1:4500";
const latestDir = path.join(outDir, "latest");
const aiModel = process.env.BMA_AI_MODEL?.trim() || "";
const unlimited = process.env.BMA_UNLIMITED === "true";
const aiMaxCost = process.env.BMA_AI_MAX_COST?.trim() || "";
const requireAi = process.env.BMA_REQUIRE_AI === "true" || Boolean(aiModel);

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

function isLoopback(hostname) {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host.startsWith("127.");
}

function buildCliEnv() {
  const env = { ...process.env, BREAKMYAPP_TELEMETRY: "0" };
  for (const key of Object.keys(env)) {
    if (/_BENCH_(EMAIL|PASSWORD)$/.test(key)) delete env[key];
  }
  for (const key of ["BMA_SUITE", "BMA_AI_MODEL", "BMA_UNLIMITED", "BMA_AI_MAX_COST", "BMA_REQUIRE_AI"]) {
    delete env[key];
  }
  if (meta.auth?.emailEnv) delete env[meta.auth.emailEnv];
  if (meta.auth?.passwordEnv) delete env[meta.auth.passwordEnv];
  return env;
}

function buildAppServerEnv() {
  const env = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "USER", "NODE_ENV"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

function loadWriteOrigins() {
  const file = path.join(appDir, "breakmyapp.config.json");
  if (!fs.existsSync(file)) return [];
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  return Array.isArray(cfg.writeOrigins) ? cfg.writeOrigins.map((entry) => new URL(entry).origin) : [];
}

async function mintAuthStorageState(authDir, authConfig, targetUrl) {
  const targetParsed = new URL(targetUrl);
  const loginParsed = new URL(authConfig.loginUrl);
  const safeLoginLabel = `${loginParsed.origin}${loginParsed.pathname}`;
  const local = isLoopback(loginParsed.hostname);
  if (!local && loginParsed.protocol !== "https:") {
    throw new Error(`${app}: auth loginUrl must use https (${safeLoginLabel}).`);
  }
  const writeOrigins = loadWriteOrigins();
  if (loginParsed.origin !== targetParsed.origin || (!local && !writeOrigins.includes(loginParsed.origin))) {
    throw new Error(`${app}: auth loginUrl origin ${loginParsed.origin} is not authorized in breakmyapp.config.json.`);
  }
  const email = process.env[authConfig.emailEnv]?.trim();
  const password = process.env[authConfig.passwordEnv];
  if (!email || !password) {
    throw new Error(`${app}: ${authConfig.emailEnv} and ${authConfig.passwordEnv} must be set to authenticate this benchmark app.`);
  }
  const { request } = require("playwright");
  const api = await request.newContext();
  try {
    const res = await api.post(loginParsed.toString(), {
      data: { email, password },
      headers: { "content-type": "application/json" },
      maxRedirects: 0,
    });
    if (res.status() < 200 || res.status() >= 300) {
      throw new Error(`${app}: auth login at ${safeLoginLabel} failed with HTTP ${res.status()}.`);
    }
    const data = await res.json().catch(() => null);
    const token = data && typeof data === "object" ? (data.access_token ?? data.token) : undefined;
    if (authConfig.localStorageTokenKey && (typeof token !== "string" || token.trim().length === 0)) {
      throw new Error(`${app}: auth login response did not include a string access token.`);
    }
    const state = await api.storageState();
    const cookies = Array.isArray(state.cookies) ? state.cookies : [];
    const origins = Array.isArray(state.origins) ? [...state.origins] : [];
    if (authConfig.localStorageTokenKey) {
      const existing = origins.find((entry) => entry.origin === targetParsed.origin);
      const item = { name: authConfig.localStorageTokenKey, value: token };
      if (existing) {
        existing.localStorage = [...(existing.localStorage ?? []).filter((entry) => entry.name !== item.name), item];
      } else {
        origins.push({ origin: targetParsed.origin, localStorage: [item] });
      }
    }
    const hasSession = cookies.length > 0 || origins.some((entry) => (entry.localStorage?.length ?? 0) > 0);
    if (!hasSession) {
      throw new Error(`${app}: auth login at ${safeLoginLabel} produced no session cookies or storage token.`);
    }
    const authFile = path.join(authDir, "auth.json");
    fs.writeFileSync(authFile, JSON.stringify({ cookies, origins }, null, 2), { mode: 0o600 });
    return authFile;
  } finally {
    await api.dispose();
  }
}

function scrubAuthArtifacts(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "traces" || entry.name === "state") fs.rmSync(full, { recursive: true, force: true });
      else scrubAuthArtifacts(full);
    } else if (entry.name.endsWith("-state.json")) {
      fs.rmSync(full, { force: true });
    }
  }
}

function runCli(authFile, childEnv) {
  return new Promise((resolve, reject) => {
    const args = [
      cliBin,
      "test",
      url,
      ...(authFile ? ["--auth", authFile] : []),
      ...(aiModel ? ["--ai-model", aiModel] : []),
      ...(unlimited ? ["--unlimited"] : []),
      ...(aiMaxCost ? ["--ai-max-cost", aiMaxCost] : []),
      "--allow-writes",
      "--allow-deletes",
      "--yes",
      "--out",
      outDir,
      "--max-pages",
      "40",
      "--max-actions",
      "150",
      "--timeout",
      "600",
    ];
    const child = spawn(process.execPath, args, { cwd: appDir, stdio: "inherit", env: childEnv });
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

(async () => {
  // Remove any earlier latest/ output so a failed run never reads stale findings.json.
  fs.rmSync(latestDir, { recursive: true, force: true });

  const cliEnv = buildCliEnv();
  const appServerEnv = buildAppServerEnv();
  let server;
  let authDir;
  let cliCode = 1;
  let runError = null;
  try {
    if (!meta.url) {
      server = spawn("bash", ["-c", meta.start], { cwd: appDir, stdio: "inherit", detached: true, env: appServerEnv });
      await waitReady(url, server);
    }
    let authFile;
    if (meta.auth) {
      authDir = fs.mkdtempSync(path.join(os.tmpdir(), "bma-bench-auth-"));
      fs.chmodSync(authDir, 0o700);
      authFile = await mintAuthStorageState(authDir, meta.auth, url);
    }
    console.log(`== ${app} (${url})`);
    cliCode = await runCli(authFile, cliEnv);
  } catch (err) {
    runError = err instanceof Error ? err.message : String(err);
    console.error(runError);
  } finally {
    if (authDir) {
      try {
        fs.rmSync(authDir, { recursive: true, force: true });
      } catch (err) {
        console.error(`Failed to remove temporary auth directory: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (meta.auth) {
      try {
        scrubAuthArtifacts(outDir);
      } catch (err) {
        console.error(`Failed to scrub authenticated artifacts: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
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
      rateLimitedRequests: summary.rateLimitedRequests ?? null,
      unattributedWrites: summary.unattributedWrites ?? null,
      checks: summary.checks
        ? {
            ran: summary.checks.filter((check) => check.ran.length > 0).map((check) => check.id),
            total: summary.checks.length,
          }
        : null,
      agent: summary.agent || null,
      agentError: summary.agentError || null,
      ...(runError
        ? { error: runError }
        : cliCode !== 0
          ? { error: `breakmyapp exited with status ${cliCode}` }
          : requireAi && !summary.agent
            ? { error: "AI exploration was requested, but no AI provider ran" }
            : {}),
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
  if (runError || cliCode !== 0 || !wroteFindings || row.agentError || (requireAi && !row.agent)) {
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
