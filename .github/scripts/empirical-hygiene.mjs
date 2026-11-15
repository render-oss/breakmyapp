// Checks a pull request description's Empirical hygiene review against docs/EMPIRICAL_HYGIENE.md.
// The `Empirical hygiene review` job in empirical-hygiene.yml runs it. AGENTS.md describes the review.
//
// The description needs a `## Empirical hygiene review` section that names the reviewed commit and has
// one table row per lens, with the columns Lens, Reviewer, Verdict, Score, and Assessment in any order.
// A cell can be a link (a lens name), a shields.io score badge (the first image in the cell, at any
// depth; the number it shows must match its alt text), or a verdict with the marker AGENTS.md gives it in front, such as
// "✅ Accept". The commit must be the pull request's head. A badge's color is not checked. A lens
// passes when its verdict is Accept, Waived (with a name), or Not relevant. A lens marked "always reviewed" cannot be Not relevant. The check reads that report; it
// cannot tell whether the reviews behind it ran.
//
// marked's lexer reads the description the way GitHub renders it, so a report quoted in a code block,
// a list item, or an HTML comment is not taken for the real one.
//
//   PR_BODY=<description> HEAD_SHA=<sha> node .github/scripts/empirical-hygiene.mjs
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { lexer, walkTokens } from "marked";

const HEADING = "Empirical hygiene review";

/** The marker each verdict may carry in front of it, as AGENTS.md lists them. */
export const MARKERS = { accept: "✅", waived: "🟡", "not relevant": "➖", "request changes": "❌", pending: "⏳" };

/** The text a reader sees in inline tokens, without emphasis or code marks. */
const plain = (tokens = []) => tokens.map((token) => (token.tokens ? plain(token.tokens) : (token.text ?? ""))).join("").trim();

/** The message a shields.io badge shows, from its path: /badge/MESSAGE-COLOR or /badge/LABEL-MESSAGE-COLOR. */
function badgeMessage(href) {
  let path;
  try {
    path = decodeURIComponent(new URL(href).pathname);
  } catch {
    return undefined;
  }
  if (new URL(href).hostname !== "img.shields.io" || !path.startsWith("/badge/")) return undefined;
  const parts = path.slice("/badge/".length).split(/(?<!-)-(?!-)/);
  return parts.length === 3 ? parts[1] : parts.length === 2 ? parts[0] : undefined;
}

/**
 * The commit the report names: the first code span after "Reviewed commit:" in the paragraph that has
 * the label. It walks the paragraph's inline tokens in document order, so bold, italics, links, and line
 * breaks around the label or the commit do not matter.
 */
function reviewedCommit(blocks) {
  const LABEL = "Reviewed commit:";
  for (const block of blocks.filter((block) => block.type === "paragraph")) {
    let read = "";
    let commit;
    walkTokens(block.tokens, (token) => {
      if (commit !== undefined || token.tokens) return;
      if (token.type === "codespan" && read.replace(/\s+/g, " ").includes(LABEL)) commit = token.text;
      else read += token.type === "br" ? " " : (token.text ?? "");
    });
    if (read.replace(/\s+/g, " ").includes(LABEL)) return commit;
  }
}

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
  const reviewed = reviewedCommit(blocks);
  if (reviewed !== headSha) found.push(`The reviewed commit is ${reviewed ?? "missing"}, but the head is ${headSha}.`);
  const rows = blocks
    .filter((block) => block.type === "table")
    .flatMap((table) => {
      const columns = table.header.map((cell) => plain(cell.tokens).toLowerCase());
      const repeated = columns.filter((column, i) => columns.indexOf(column) !== i);
      if (repeated.length) found.push(`A table repeats the column ${repeated.join(", ")}; keep one of each.`);
      return table.rows.map((row) => Object.fromEntries(row.map((cell, i) => [columns[i], { text: plain(cell.tokens), tokens: cell.tokens }])));
    });
  for (const lens of lenses(guide)) {
    const matches = rows.filter((row) => row.lens?.text === lens.name);
    if (matches.length === 0) {
      found.push(`${lens.name}: no row.`);
      continue;
    }
    if (matches.length > 1) found.push(`${lens.name}: ${matches.length} rows; keep one.`);
    const [reviewer, score, assessment] = ["reviewer", "score", "assessment"].map((column) => matches[0][column]?.text);
    const [, marker = "", verdict = ""] = /^([^\p{L}]*)(.*)$/u.exec(matches[0].verdict?.text ?? "") ?? [];
    const kind = verdict.toLowerCase();
    const shown = marker.replace(/[\s\uFE0E\uFE0F]/gu, "");
    if (shown && shown !== MARKERS[kind]) found.push(`${lens.name}: the marker ${shown} does not match the verdict ${verdict || "(none)"}.`);
    let badge;
    walkTokens(matches[0].score?.tokens ?? [], (token) => {
      if (token.type === "image") badge ??= token;
    });
    if (badge) {
      const message = badgeMessage(badge.href);
      if (message === undefined) found.push(`${lens.name}: the score image is not a shields.io badge, so the number it shows can't be read.`);
      else if (message.split("/")[0] !== badge.text.split("/")[0]) found.push(`${lens.name}: the score badge shows ${message}, but its alt text says ${badge.text}.`);
    }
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
