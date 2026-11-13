// Exit non-zero when a confirmed finding meets the fail-on threshold.
// "high" counts every confirmed finding at high or above. "new-high" counts only those the baseline
// does not have, so a bug already on the base branch does not block an unrelated pull request.
// Without a baseline every finding is new. Ignored findings never count.
import { readFileSync } from "node:fs";

const file = JSON.parse(readFileSync(process.argv[2], "utf8"));
const threshold = (process.argv[3] || "none").toLowerCase();
const order = ["critical", "high", "medium", "low"];
if (threshold === "none") process.exit(0);
const onlyNew = threshold.startsWith("new-");
const level = onlyNew ? threshold.slice(4) : threshold;
const index = order.indexOf(level);
if (index === -1) {
  console.error(`fail-on must be one of ${order.join(", ")}, new-${order.join(", new-")}, or none`);
  process.exit(2);
}
const compared = Boolean(file.summary?.changes);
if (onlyNew && !compared) console.log("No baseline to compare with, so every finding counts as new.");
const failing = file.findings.filter(
  (finding) =>
    finding.status === "confirmed" &&
    finding.ignored === undefined &&
    order.includes(finding.severity) &&
    order.indexOf(finding.severity) <= index &&
    (!onlyNew || !compared || finding.change === "new"),
);
const what = onlyNew ? `new confirmed finding(s) at ${level} or higher` : `confirmed finding(s) at ${level} or higher`;
if (failing.length > 0) {
  console.error(`${failing.length} ${what}:`);
  for (const finding of failing) console.error(`  ${finding.id} [${finding.severity}] ${finding.title}`);
  process.exit(1);
}
console.log(`No ${what}.`);
