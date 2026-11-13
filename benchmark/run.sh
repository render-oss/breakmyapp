#!/usr/bin/env bash
# Run BreakMyApp against every benchmark app and write a dated results directory.
set -euo pipefail

cd "$(dirname "$0")/.."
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

ai_flag="--ai none"
if [ -n "${ANTHROPIC_API_KEY:-}" ]; then
  ai_flag="--ai anthropic"
elif [ -n "${OPENAI_API_KEY:-}" ]; then
  ai_flag="--ai openai"
fi

# summary.json holds one line per app. A run replaces the lines of the apps it ran and keeps the
# rest, so running one app at a time, or one again, does not drop the others.
summary="$date_dir/summary.json"
for app in "${apps[@]}"; do
  meta="benchmark/apps/$app/app.json"
  url=$(node -e "console.log(require('./$meta').url || '')")
  start=$(node -e "console.log(require('./$meta').start || '')")
  pid=""
  if [ -z "$url" ]; then
    url="http://127.0.0.1:4500"
    (cd "benchmark/apps/$app" && bash -c "$start") &
    pid=$!
    for _ in $(seq 1 60); do
      curl -fsS -o /dev/null "$url" && break
      sleep 1
    done
  fi
  echo "== $app ($url)"
  out="$date_dir/$app"
  npx breakmyapp test "$url" --allow-writes --yes $ai_flag --out "$out" --max-pages 40 --max-actions 150 --timeout 600 || true
  if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; fi
  node - "$summary" "$app" "$out/latest/findings.json" <<'NODE'
const fs = require("node:fs");
const [file, app, findings] = process.argv.slice(2);
let rows = [];
try {
  rows = JSON.parse(fs.readFileSync(file, "utf8"));
} catch {
  // no summary yet, or one from an interrupted run
}
let row;
try {
  const { summary } = JSON.parse(fs.readFileSync(findings, "utf8"));
  row = { app, score: summary.score, counts: summary.counts, pages: summary.pages, interactions: summary.interactions, ttff: summary.timeToFirstFindingMs, agent: summary.agent || null };
} catch {
  row = { app, error: "the run wrote no findings.json" };
}
rows = [...rows.filter((existing) => existing.app !== app), row].sort((a, b) => a.app.localeCompare(b.app));
fs.writeFileSync(file, `[\n${rows.map((line) => JSON.stringify(line)).join(",\n")}\n]\n`);
NODE
done
echo "Results in $date_dir"
