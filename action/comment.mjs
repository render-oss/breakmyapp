// Post or update the single BreakMyApp comment on a pull request.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { MARKER, commentBody } from "./body.mjs";

const file = JSON.parse(readFileSync(process.argv[2], "utf8"));
const repo = process.env.REPO;
const pr = process.env.PR_NUMBER;
const body = commentBody(file, { ARTIFACT_URL: process.env.ARTIFACT_URL, RUN_ID: process.env.RUN_ID, REPO: repo });

const gh = (args, input) =>
  execFileSync("gh", args, { encoding: "utf8", input, env: process.env, stdio: ["pipe", "pipe", "inherit"] });

const existing = JSON.parse(gh(["api", `repos/${repo}/issues/${pr}/comments?per_page=100`]));
const mine = existing.find((comment) => typeof comment.body === "string" && comment.body.startsWith(MARKER));
const payload = JSON.stringify({ body });
if (mine) {
  gh(["api", "-X", "PATCH", `repos/${repo}/issues/comments/${mine.id}`, "--input", "-"], payload);
  console.log(`Updated comment ${mine.id}`);
} else {
  gh(["api", "-X", "POST", `repos/${repo}/issues/${pr}/comments`, "--input", "-"], payload);
  console.log("Created comment");
}
