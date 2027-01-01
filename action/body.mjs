// Build the body of the BreakMyApp pull-request comment. Kept apart from comment.mjs so it can be tested.

export const MARKER = "<!-- breakmyapp-report -->";
const ORDER = { critical: 0, high: 1, medium: 2, low: 3, informational: 4 };
const MAX_ROWS = 8;

function oneLine(text) {
  return text.replace(/\s+/g, " ").trim().replace(/\.$/, "");
}

/**
 * The two-line prompt for one finding, for a coding agent on the developer's machine. GitHub strips
 * custom link schemes such as claude-cli://, so the comment shows the prompt in a code block to copy.
 */
export function ciFixPrompt(finding, summary, env) {
  const download = env.RUN_ID
    ? `run \`gh run download ${env.RUN_ID}${env.REPO ? ` -R ${env.REPO}` : ""} -n breakmyapp-report -D breakmyapp-results/${summary.runId}\`, `
    : `download the breakmyapp-report artifact into breakmyapp-results/${summary.runId}, `;
  return [
    `Fix BreakMyApp finding ${finding.id}: ${oneLine(finding.title)}.`,
    `Start the app locally, ${download}read breakmyapp-results/${summary.runId}/fixes/${finding.id}.md, make the smallest fix, then run \`npx breakmyapp verify ${finding.id} --run ${summary.runId} --url <local app URL>\` until it exits 0.`,
  ].join("\n");
}

/** A code fence longer than any run of backticks in the text, so page text cannot close it. */
function fence(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const ticks = "`".repeat(longest + 1);
  return `${ticks}text\n${text}\n${ticks}`;
}

/** Text for a table cell: no pipe ends the cell, and no angle bracket opens a tag. */
function cell(text) {
  return oneLine(text).replace(/\|/g, "\\|").replace(/[<>]/g, "");
}

function findingRows(findings) {
  return findings
    .map((finding) => {
      const repro = finding.steps.map((step) => step.description).join(" → ").replace(/`/g, "'");
      // What the replay saw, under the title: the line a reviewer checks the finding against.
      const seen = finding.proof?.observed?.length ? `<br><sub>Seen: ${cell(finding.proof.observed.join("; ")).slice(0, 200)}</sub>` : "";
      return `| ${finding.severity} | ${finding.id} | ${cell(finding.title)}${seen} | \`${repro.slice(0, 120)}\` |`;
    })
    .join("\n");
}

function table(rows) {
  return rows ? `| Severity | ID | Finding | Repro |\n| --- | --- | --- | --- |\n${rows}` : "";
}

function promptBlock(findings, summary, env) {
  const prompts = findings
    .map((finding) => `**${finding.id}** · ${finding.severity} · ${oneLine(finding.title).replace(/[<>]/g, "")}\n\n${fence(ciFixPrompt(finding, summary, env))}`)
    .join("\n\n");
  return prompts
    ? `<details><summary>Fix with a coding agent</summary>\n\nPaste a prompt into Claude Code, Codex, or Antigravity in your checkout of this branch. The agent fixes the finding and runs \`breakmyapp verify\` until the check that confirmed the bug passes.\n\n${prompts}\n\n</details>\n`
    : "";
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * How many of the crawler's page checks ran, as the terminal summary says, and which ran nowhere.
 * The report says why for each. Then the actions and page loads that tested nothing because a write
 * was blocked, when there were any.
 */
function checksLine(summary) {
  const checks = summary.checks;
  const notRun = (checks ?? []).filter((check) => check.ran.length === 0);
  const ran = checks ? `${checks.length - notRun.length} of the crawler's ${checks.length} page checks ran.${notRun.length ? ` Not run: ${notRun.map((check) => check.name).join(", ")}. The report says why for each.` : ""}` : "";
  const count = summary.notTested?.count ?? 0;
  // As describeNotTested in src/core/coverage.ts says it.
  const origins = summary.notTested?.origins ?? [];
  const where = count ? `${summary.notTested.routes.slice(0, 5).join(", ")}${summary.notTested.routes.length > 5 ? `, and ${summary.notTested.routes.length - 5} more` : ""}` : "";
  const many = count === 1 ? "1 action or page load" : `${count} actions or page loads`;
  const blocked = !count
    ? ""
    : origins.length
      ? `Not tested: ${many} sent a write to ${origins.join(", ")}, which writeOrigins in breakmyapp.config.json does not list, so the run blocked it (${where}). Listing ${origins.length === 1 ? "that origin" : "those origins"} would test ${count === 1 ? "it" : "them"}.`
      : `Not tested: ${many} sent a write that was blocked (${where}). \`allow-writes\` would test ${count === 1 ? "it" : "them"}.`;
  // As describeUnread in src/core/coverage.ts says it.
  const requests = summary.unreadRequests ?? [];
  const unread = requests.length
    ? `Not checked: ${requests.length === 1 ? "1 call to another origin" : `${requests.length} calls to another origin`} got no answer the page could read, as when CORS blocks ${requests.length === 1 ? "it" : "them"}, so ${requests.length === 1 ? "its" : "their"} status is unknown (${requests.slice(0, 5).join(", ")}${requests.length > 5 ? `, and ${requests.length - 5} more` : ""}).`
    : "";
  // As describeRateLimited in src/core/coverage.ts says it.
  const throttled = summary.rateLimitedRequests ?? [];
  const rateLimited = throttled.length
    ? `Rate limited: ${throttled.length === 1 ? "1 endpoint" : `${throttled.length} endpoints`} answered HTTP 429 during the run, so responses there were not checked (${throttled.slice(0, 5).join(", ")}${throttled.length > 5 ? `, and ${throttled.length - 5} more` : ""}).`
    : "";
  return [ran, blocked, unread, rateLimited].filter(Boolean).join(" ");
}

export function commentBody(file, env = {}) {
  const { summary, findings } = file;
  // An ignored finding is in .breakmyapp/ignore.json: the team accepted it, so the comment leaves it out.
  const confirmed = findings.filter((finding) => finding.status === "confirmed" && finding.ignored === undefined);
  confirmed.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  const changes = summary.changes;

  const scoreCoverage = `${plural(summary.score.pages, "page")}, ${plural(summary.score.interactions, "interaction")}`;
  const score =
    summary.score.value === null
      ? `Not enough coverage for a score (${scoreCoverage})`
      : `**${summary.score.value} / 100** (coverage: ${scoreCoverage})`;
  const counts = `${summary.counts.critical} critical · ${summary.counts.high} high · ${summary.counts.medium} medium · ${summary.counts.low} low · ${summary.counts.suspected} suspected · ${summary.counts.accessibility} accessibility${summary.counts.ignored ? ` · ${summary.counts.ignored} ignored` : ""}`;
  const footer = [
    env.ARTIFACT_URL ? `[Full report, screenshots, and Playwright tests](${env.ARTIFACT_URL}) · ` : "",
    `Target \`${summary.target}\` · run \`${summary.runId}\` · [BreakMyApp](https://breakmyapp.ai) by [Render](https://render.com)`,
  ];

  if (changes) {
    // Against a baseline, the comment is about what this pull request changed: new and fixed first.
    const fresh = confirmed.filter((finding) => finding.change === "new");
    const open = confirmed.filter((finding) => finding.change !== "new");
    const fixed = file.baseline?.fixed ?? [];
    const carried = file.baseline?.open ?? [];
    const headline =
      fresh.length === 0
        ? `No new bugs${changes.fixed ? `, ${changes.fixed} fixed` : ""}`
        : `${plural(fresh.length, "new bug")}${changes.fixed ? `, ${changes.fixed} fixed` : ""}`;
    const shown = fresh.slice(0, MAX_ROWS);
    const openRows = [
      findingRows(open),
      // Each run numbers its own findings: the baseline's ID can be another finding's here.
      ...carried.map((entry) => `| ${entry.severity} | ${entry.id} in the baseline | ${cell(entry.title)} (not reached in this run) | |`),
    ]
      .filter(Boolean)
      .join("\n");
    return [
      MARKER,
      `### BreakMyApp · ${headline}`,
      "",
      `Compared with run \`${changes.baseline}\`: ${changes.new} new · ${changes.fixed} fixed · ${changes.open} still open · ${changes.flaky} flaky${changes.unchecked ? ` · ${changes.unchecked} not checked` : ""}`,
      `Score ${score}`,
      counts,
      checksLine(summary),
      "",
      shown.length ? `**New in this run**\n\n${table(findingRows(shown))}` : "",
      fresh.length > MAX_ROWS ? `\n…and ${fresh.length - MAX_ROWS} more in the report.` : "",
      fixed.length ? `\n**Fixed**\n\n${fixed.map((entry) => `- ${entry.severity} · ${entry.title.replace(/[<>]/g, "")} (${entry.id} in the baseline)`).join("\n")}` : "",
      "",
      promptBlock(shown, summary, env),
      openRows ? `<details><summary>${plural(changes.open, "finding")} still open from the baseline</summary>\n\n${table(openRows)}\n\n</details>\n` : "",
      ...footer,
    ].join("\n");
  }

  const coverage = `${plural(summary.pages, "page")} and ${plural(summary.interactions, "interaction")}`;
  const headline =
    confirmed.length === 0
      ? `No confirmed bugs in ${coverage}`
      : `${plural(confirmed.length, "confirmed bug")} in ${coverage}`;
  const shown = confirmed.slice(0, MAX_ROWS);

  return [
    MARKER,
    `### BreakMyApp · ${headline}`,
    "",
    `Score ${score}`,
    counts,
    checksLine(summary),
    "",
    table(findingRows(shown)),
    confirmed.length > MAX_ROWS ? `\n…and ${confirmed.length - MAX_ROWS} more in the report.` : "",
    "",
    promptBlock(shown, summary, env),
    ...footer,
  ].join("\n");
}
