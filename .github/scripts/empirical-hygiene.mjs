// Checks a pull request description's Empirical hygiene review against docs/EMPIRICAL_HYGIENE.md.
// The `Empirical hygiene review` job in empirical-hygiene.yml runs it. AGENTS.md describes the review.
//
// The description needs a `## Empirical hygiene review` section that names the reviewed commit and has
// one table row per lens: `| Lens | Reviewer | Verdict | Score | Assessment |`. The commit must be
// the pull request's head. A lens passes when its verdict is Accept, Waived (with a name), or Not
// relevant. The check reads that report; it cannot tell whether the reviews behind it ran. A lens marked "always reviewed" cannot be Not relevant.
//
//   PR_BODY=<description> HEAD_SHA=<sha> node .github/scripts/empirical-hygiene.mjs
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const lines = (text) => text.replaceAll("\r\n", "\n").split("\n");

/**
 * The lines a reader sees on GitHub: no HTML comment blocks, which start a line (an unclosed one hides
 * the rest), and no fenced
 * code blocks at any indentation (an unclosed one also hides the rest), so a quoted example is not
 * read as the report.
 */
function shown(text) {
  const out = [];
  let fence;
  for (const line of lines(text.replace(/^ {0,3}<!--[\s\S]*?(?:-->|(?![\s\S]))/gm, ""))) {
    const [, marker, info = ""] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (marker?.[0] === "`" && info.includes("`")) {
      out.push(line);
      continue;
    }
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
    } else if (marker) fence = marker;
    else out.push(line);
  }
  return out;
}

/** The lines under a heading, up to the next heading of the same level. */
function section(all, heading) {
  const start = all.findIndex((line) => line.trimEnd() === heading);
  if (start < 0) return undefined;
  const level = `${heading.split(" ")[0]} `;
  const end = all.findIndex((line, i) => i > start && line.startsWith(level));
  return all.slice(start + 1, end < 0 ? undefined : end);
}

/** The cells of a table row, with or without its outer pipes; an escaped pipe stays in its cell. */
const cells = (line) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/[*`]/g, "").trim());

/** Each lens in the guide: its name, and whether every pull request must have it reviewed. */
export function lenses(guide) {
  return lines(guide)
    .filter((line) => line.startsWith("## "))
    .map((line) => ({ name: line.slice(3).split(" (")[0].trim(), always: line.includes("(always reviewed") }));
}

/** Everything wrong with a description's review, or an empty list when every lens passed. */
export function problems(guide, body, headSha) {
  if (lenses(guide).length === 0) return ["docs/EMPIRICAL_HYGIENE.md has no lenses (no `## ` headings), so there is nothing to check against."];
  const report = section(shown(body), "## Empirical hygiene review");
  if (!report) return ["The description has no `## Empirical hygiene review` section."];
  const found = [];
  const reviewed = report.find((line) => line.replace(/[*_]/g, "").trim().startsWith("Reviewed commit:"))?.split("`")[1];
  if (reviewed !== headSha) found.push(`The reviewed commit is ${reviewed ?? "missing"}, but the head is ${headSha}.`);
  const rows = report.filter((line) => line.includes("|")).map(cells);
  for (const lens of lenses(guide)) {
    const matches = rows.filter((cells) => cells[0] === lens.name);
    if (matches.length === 0) {
      found.push(`${lens.name}: no row.`);
      continue;
    }
    if (matches.length > 1) found.push(`${lens.name}: ${matches.length} rows; keep one.`);
    const [, reviewer, verdict = "", score, assessment] = matches[0];
    const kind = verdict.toLowerCase();
    if (!reviewer) found.push(`${lens.name}: no reviewer.`);
    if (!assessment) found.push(`${lens.name}: no assessment.`);
    if (kind === "not relevant") {
      if (lens.always) found.push(`${lens.name}: always reviewed, so it cannot be Not relevant.`);
      continue;
    }
    if (kind === "waived") {
      const [who, what] = assessment?.startsWith("Waived by ") ? assessment.slice(10).split(":") : [];
      if (!who?.trim() || !what?.trim()) found.push(`${lens.name}: a Waived assessment reads "Waived by <name>: <what was waived>".`);
    } else if (kind !== "accept") {
      found.push(`${lens.name}: the verdict is ${verdict || "missing"}, not Accept, Waived, or Not relevant.`);
    }
    if (!/^(100|\d{1,2})\/100$/.test(score ?? "")) found.push(`${lens.name}: no score (N/100).`);
  }
  return found;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const found = problems(readFileSync("docs/EMPIRICAL_HYGIENE.md", "utf8"), process.env.PR_BODY ?? "", process.env.HEAD_SHA ?? "");
  if (found.length) {
    console.error("The Empirical hygiene review is incomplete (see AGENTS.md):");
    for (const problem of found) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log("The description reports every lens as accepted, waived, or not relevant for the head commit. This check reads that report, not the reviews.");
}
