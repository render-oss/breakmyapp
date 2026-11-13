// Download the report of the latest run on the base branch, to compare the pull request's run with.
// Prints the folder to stdout, or nothing when there is no baseline to use. It never fails the job:
// without a baseline the run still works, and every finding counts as new.
//
// Env: GH_TOKEN, REPO (owner/name), BASE_REF (the pull request's base branch), DEST (a folder).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

export const ARTIFACT = "breakmyapp-report";

/** The newest unexpired report artifact uploaded by a run on the branch, or undefined. */
export function pickArtifact(artifacts, branch) {
  return artifacts
    .filter((artifact) => !artifact.expired && artifact.name === ARTIFACT && artifact.workflow_run?.head_branch === branch)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
}

/** The folder in the download that holds findings.json: the download itself, or the one folder in it. */
export function runFolder(dir) {
  if (existsSync(path.join(dir, "findings.json"))) return dir;
  const inner = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));
  return inner.find((folder) => existsSync(path.join(folder, "findings.json")));
}

function main() {
  const { REPO: repo, BASE_REF: branch, DEST: dest } = process.env;
  const note = (message) => process.stderr.write(`BreakMyApp baseline: ${message}\n`);
  if (!repo || !branch || !dest) {
    note("not a pull request, so there is no base branch to compare with.");
    return;
  }
  const gh = (args) => execFileSync("gh", args, { encoding: "utf8", env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let artifact;
  try {
    const listed = JSON.parse(gh(["api", `repos/${repo}/actions/artifacts?name=${ARTIFACT}&per_page=100`]));
    artifact = pickArtifact(listed.artifacts ?? [], branch);
  } catch (error) {
    note(`could not list the artifacts (${String(error.stderr || error.message).trim().split("\n")[0]}). The job needs "actions: read".`);
    return;
  }
  if (!artifact) {
    note(`no ${ARTIFACT} artifact from a run on ${branch}. Run this workflow on pushes to ${branch} too, so pull requests have a baseline.`);
    return;
  }
  mkdirSync(dest, { recursive: true });
  try {
    gh(["run", "download", String(artifact.workflow_run.id), "-R", repo, "-n", ARTIFACT, "-D", dest]);
  } catch (error) {
    note(`could not download the report of run ${artifact.workflow_run.id} (${String(error.stderr || error.message).trim().split("\n")[0]}).`);
    return;
  }
  const folder = runFolder(dest);
  if (!folder) {
    note(`the report of run ${artifact.workflow_run.id} has no findings.json.`);
    return;
  }
  note(`comparing with the report of run ${artifact.workflow_run.id} on ${branch} (${artifact.created_at}).`);
  process.stdout.write(`${folder}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) main();
