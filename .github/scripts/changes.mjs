// Decides which CI jobs a change needs, from the files it touches. ci.yml runs it in the `changes` job.
//
// Each job lists the files that cannot affect it. A job runs when any changed file is outside its
// list, so a file nobody thought about (a new config, a new folder) runs everything. When the
// changed files cannot be worked out, every job runs.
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
  /^benchmark\/(README|prompt)\.md$/,
  /^\.github\/(ISSUE_TEMPLATE\/|pull_request_template\.md$)/,
  /^\.github\/workflows\/(bench-ai|mcp-registry)\.yml$/,
];

/**
 * The benchmark's records. No test reads them, but the bench job does: review.json labels change its
 * score, and history.jsonl holds the runs its gate compares with.
 */
const BENCH_RECORDS = /^benchmark\/bugbench\/(history\.jsonl|history\.svg|review\.json)$/;

/** For each job, the files it does not depend on. */
export const IGNORED = {
  // typecheck and every test.
  test: [...DOCS, BENCH_RECORDS],
  // The browser tests in Firefox and WebKit.
  browser: [...DOCS, BENCH_RECORDS, /^test\/unit\//],
  // The crawler pass of bugbench: the CLI against benchmark/bugbench.
  bench: [...DOCS, /^test\//, /^fixtures\//, /^plugins\//, /^\.agents\//, /^\.claude-plugin\//, /^server\.json$/, /^telemetry\//, /^action\//],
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
    return git(["diff", "--name-only", `${base}...${head}`]).split("\n").filter(Boolean);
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
