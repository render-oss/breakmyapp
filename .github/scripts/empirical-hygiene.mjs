// Checks a pull request description's Empirical hygiene review against docs/EMPIRICAL_HYGIENE.md.
// The `Empirical hygiene review` job in empirical-hygiene.yml runs it. AGENTS.md describes the review.
//
// The description needs a `## Empirical hygiene review` section that names the reviewed commit and has
// one table row per lens, with the columns Lens, Reviewer, Verdict, Score, and Assessment in any order.
// A cell can be a link (a lens name), an image (a score badge, read by its alt text), or a verdict
// with a marker in front of it, such as "✅ Accept". The commit must be
// the pull request's head. A lens passes when its verdict is Accept, Waived (with a name), or Not
// relevant. A lens marked "always reviewed" cannot be Not relevant. The check reads that report; it
// cannot tell whether the reviews behind it ran.
//
// marked's lexer reads the description the way GitHub renders it, so a report quoted in a code block,
// a list item, or an HTML comment is not taken for the real one.
//
//   PR_BODY=<description> HEAD_SHA=<sha> node .github/scripts/empirical-hygiene.mjs
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { lexer } from "marked";

const HEADING = "Empirical hygiene review";

/** The text a reader sees in inline tokens, without emphasis or code marks. */
const plain = (tokens = []) => tokens.map((token) => (token.tokens ? plain(token.tokens) : (token.text ?? ""))).join("").trim();

/** Each lens in the guide: its name, and whether every pull request must have it reviewed. */
export function lenses(guide) {
  return lexer(guide)
    .filter((token) => token.type === "heading" && token.depth === 2)
    .map((token) => ({ name: token.text.split(" (")[0].trim(), always: token.text.includes("(always reviewed") }));
}

/** The top-level blocks under the review heading, up to the next heading of the same or a higher level. */
function report(body) {
  const tokens = lexer(body);
  const start = tokens.findIndex((token) => token.type === "heading" && token.depth === 2 && plain(token.tokens) === HEADING);
  if (start < 0) return undefined;
  const end = tokens.findIndex((token, i) => i > start && token.type === "heading" && token.depth <= 2);
  return tokens.slice(start + 1, end < 0 ? undefined : end);
}

/** Everything wrong with a description's review, or an empty list when every lens passed. */
export function problems(guide, body, headSha) {
  if (lenses(guide).length === 0) return ["docs/EMPIRICAL_HYGIENE.md has no lenses (no `## ` headings), so there is nothing to check against."];
  const blocks = report(body);
  if (!blocks) return [`The description has no \`## ${HEADING}\` section.`];
  const found = [];
  const line = blocks.find((block) => block.type === "paragraph" && plain(block.tokens).startsWith("Reviewed commit:"));
  const reviewed = line?.tokens.find((token) => token.type === "codespan")?.text;
  if (reviewed !== headSha) found.push(`The reviewed commit is ${reviewed ?? "missing"}, but the head is ${headSha}.`);
  const rows = blocks
    .filter((block) => block.type === "table")
    .flatMap((table) => {
      const columns = table.header.map((cell) => plain(cell.tokens).toLowerCase());
      return table.rows.map((row) => Object.fromEntries(row.map((cell, i) => [columns[i], plain(cell.tokens)])));
    });
  for (const lens of lenses(guide)) {
    const matches = rows.filter((row) => row.lens === lens.name);
    if (matches.length === 0) {
      found.push(`${lens.name}: no row.`);
      continue;
    }
    if (matches.length > 1) found.push(`${lens.name}: ${matches.length} rows; keep one.`);
    const { reviewer, score, assessment } = matches[0];
    const verdict = (matches[0].verdict ?? "").replace(/^[^\p{L}]+/u, "");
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
