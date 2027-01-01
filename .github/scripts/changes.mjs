// Decides which CI jobs a change needs, from the files it touches. ci.yml runs it in the `changes` job.
//
// Each job lists the files it skips. A job runs when any changed file is outside its list, so a
// file nobody thought about (a new config, a new folder) runs everything. For `browser` (Firefox
// and WebKit), the list also includes non-browser source and tooling files covered by unit tests
// and Chromium. When the changed files cannot be worked out, every job runs.
//
//   CHANGES_BASE=<sha> CHANGES_HEAD=<sha> node .github/scripts/changes.mjs
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Files no job reads: prose, the website, GitHub templates, and workflows outside CI. */
const DOCS = [
  /^(?!AGENTS\.md$)[^/]+\.md$/, // README, CHANGELOG, CONTRIBUTING, SECURITY, SPEC; test/unit reads AGENTS.md
  /^LICENSE$/,
  /^docs\/(?!telemetry\.md$|EMPIRICAL_HYGIENE\.md$)/, // test/unit reads docs/telemetry.md and docs/EMPIRICAL_HYGIENE.md
  /^site\//,
  /^render\.yaml$/,
  /^action\/README\.md$/,
  { test: (file) => file === "workflows/render/README.md" || file === ".github/workflows/sandbox-image.yml" },
  /^benchmark\/(README|prompt)\.md$/,
  /^\.github\/(ISSUE_TEMPLATE\/|pull_request_template\.md$)/,
  /^\.github\/workflows\/(bench-ai|release)\.yml$/,
];

/**
 * The benchmark's records. No test reads them, but the bench job does: review.json labels change its
 * score, and history.jsonl holds the runs its gate compares with.
 */
const BENCH_RECORDS = /^benchmark\/bugbench\/(history\.jsonl|history\.svg|review\.json)$/;

/** Generated builder benchmark snapshots and prompts that no CI test or bugbench job reads. */
const BENCHMARK_APPS = {
  test: (file) => file === "benchmark/prompt-rich.md" || file.startsWith("benchmark/apps/") || file.startsWith("benchmark/apps-rich/"),
};

/** Files that do not drive the browser or parse engine-specific stacks/errors: unit tests and Chromium cover them, while Firefox and WebKit skip. */
const NON_ENGINE_EXACT = new Set([
  "server.json",
  "src/agent/anthropic.ts",
  "src/agent/credentials.ts",
  "src/agent/openai.ts",
  "src/agent/pricing.ts",
  "src/agent/provider.ts",
  "src/agent/registry.ts",
  "src/agent/review.ts",
  "src/agent/tools.ts",
  "src/core/brief.ts",
  "src/core/telemetry.ts",
  "src/explorer/diff.ts",
  "src/findings/dedup.ts",
  "src/findings/ignore.ts",
  "src/findings/redact.ts",
  "src/findings/schema.ts",
  "src/findings/score.ts",
  "src/fix/brief.ts",
  "src/fix/launch.ts",
  "src/fix/prompt.ts",
  "src/fix/remember.ts",
  "src/report/badge.ts",
  "src/report/html.ts",
]);

const NON_ENGINE_PREFIXES = [
  "src/sandbox/",
  "workflows/",
  "docker/",
  "test/unit/",
  "telemetry/",
  "action/",
  "plugins/",
  ".agents/",
  ".claude-plugin/",
];

const NON_ENGINE = {
  test: (file) => NON_ENGINE_EXACT.has(file) || NON_ENGINE_PREFIXES.some((prefix) => file.startsWith(prefix)),
};

/** For each job, the files whose changes do not trigger it. */
export const IGNORED = {
  // typecheck and every test.
  test: [...DOCS, BENCHMARK_APPS, BENCH_RECORDS],
  // The browser tests in Firefox and WebKit.
  browser: [...DOCS, BENCHMARK_APPS, BENCH_RECORDS, NON_ENGINE],
  // The crawler pass of bugbench: the CLI against benchmark/bugbench.
  bench: [
    ...DOCS,
    BENCHMARK_APPS,
    /^test\//,
    /^fixtures\//,
    /^plugins\//,
    /^\.agents\//,
    /^\.claude-plugin\//,
    /^server\.json$/,
    /^telemetry\//,
    /^action\//,
    { test: (file) => file.startsWith("workflows/") || file.startsWith("docker/") },
  ],
};

/** Which jobs the changed files need. Undefined files (unknown change) need every job. */
export function jobsFor(files) {
  return Object.fromEntries(
    Object.entries(IGNORED).map(([job, ignored]) => [job, files === undefined || files.some((file) => !ignored.some((pattern) => pattern.test(file)))]),
  );
}

/** The files changed between the merge base of base and head, and head; undefined when unknown. */
export function changedFiles(base, head, git = (args) => execFileSync("git", args, { encoding: "utf8" })) {
  if (!base || !head || /^0+$/.test(base)) return undefined;
  try {
    return git(["diff", "--no-renames", "--name-only", "-z", `${base}...${head}`]).split("\0").filter(Boolean);
  } catch {
    return undefined;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const files = changedFiles(process.env.CHANGES_BASE, process.env.CHANGES_HEAD);
  const jobs = jobsFor(files);
  console.log(files === undefined ? "Changed files unknown: running every job." : `Changed files (${files.length}):\n${files.map((file) => `  ${file}`).join("\n")}`);
  for (const [job, run] of Object.entries(jobs)) console.log(`${job}: ${run ? "run" : "skip"}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(jobs).map(([job, run]) => `${job}=${run}\n`).join(""));
}
