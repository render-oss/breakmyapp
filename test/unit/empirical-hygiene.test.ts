import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lenses, MARKERS, problems } from "../../.github/scripts/empirical-hygiene.mjs";

const guide = `# Empirical hygiene

## Noise (always reviewed, 2 examples)

Text.

## Engine drift (1 example)

Text.
`;

const head = "abc123";
const report = (...rows: string[]) =>
  ["## Empirical hygiene review", "", `Reviewed commit: \`${head}\``, "", "| Lens | Reviewer | Verdict | Score | Assessment |", "| --- | --- | --- | --- | --- |", ...rows, "", "## Next section", "| Engine drift | x | Reject | 1/100 | outside the report |"].join("\n");

const noise = "| Noise | Opus reviewer | Accept | 90/100 | The healthy fixture still has no findings. |";
const drift = "| Engine drift | Haiku triage | Not relevant | — | No browser code changed. |";

describe("Empirical hygiene review check", () => {
  it("AGENTS.md summarizes exactly the lenses in the guide, including which are always reviewed", () => {
    const inGuide = lenses(readFileSync("docs/EMPIRICAL_HYGIENE.md", "utf8"));
    const inAgents = [...readFileSync("AGENTS.md", "utf8").matchAll(/^ {2}- \*\*(.+?):\*\*/gm)].map(([, label]) => ({
      name: label.split(" (")[0].trim(),
      always: label.includes("(always reviewed)"),
    }));
    expect(inAgents).toEqual(inGuide);
    expect(inGuide.filter((lens: { always: boolean }) => lens.always).map((lens: { name: string }) => lens.name)).toEqual([
      "Fabricated findings",
      "Noise",
      "Discarded error evidence",
      "Scope and safety",
      "Overclaiming",
    ]);
  });

  it("passes a report with an accepted or not relevant row per lens at the head", () => {
    expect(problems(guide, report(noise, drift), head)).toEqual([]);
  });

  it("fails a description with no report, a stale commit, or a missing lens", () => {
    expect(problems(guide, "## What changed", head)).toEqual(["The description has no `## Empirical hygiene review` section."]);
    expect(problems(guide, report(noise, drift), "def456")).toEqual([`The reviewed commit is ${head}, but the head is def456.`]);
    expect(problems(guide, report(noise), head)).toEqual(["Engine drift: no row."]);
  });

  it("fails an always-reviewed lens marked not relevant, and a verdict that requests changes", () => {
    expect(problems(guide, report("| Noise | Haiku triage | Not relevant | — | Docs only. |", drift), head)).toEqual(["Noise: always reviewed, so it cannot be Not relevant."]);
    expect(problems(guide, report("| Noise | Opus reviewer | Request changes | 40/100 | Fires on the healthy fixture. |", drift), head)).toEqual([
      "Noise: the verdict is Request changes, not Accept, Waived, or Not relevant.",
    ]);
  });

  it("reads verdicts in backticks, and ignores rows a reader cannot see", () => {
    expect(problems(guide, report("| Noise | Opus reviewer | `Accept` | 90/100 | Fine. |", drift), head)).toEqual([]);
    const table = ["| Lens | Reviewer | Verdict | Score | Assessment |", "| --- | --- | --- | --- | --- |", noise].join("\n");
    expect(problems(guide, `<!--\n${table}\n-->\n\n${report(drift)}`, head)).toEqual(["Noise: no row."]);
    expect(problems(guide, report(drift).replace("## Next section", `\`\`\`\n${table}\n\`\`\`\n\n## Next section`), head)).toEqual(["Noise: no row."]);
  });

  it("ignores an example quoted in an indented or tilde fence, or hidden by an unclosed comment", () => {
    const example = ["4. Record the results:", "", "   ```markdown", "   ## Empirical hygiene review", "", "   | Noise | x | Accept | 1/100 | example |", "   ```", ""].join("\n");
    expect(problems(guide, `${example}\n${report(noise, drift)}`, head)).toEqual([]);
    expect(problems(guide, `~~~\n## Empirical hygiene review\n~~~\n${report(noise, drift)}`, head)).toEqual([]);
    expect(problems(guide, report(noise, "<!-- unfinished", drift), head)).toEqual(["Engine drift: no row."]);
  });

  it("reads a row that mentions a comment or a fence inline, as GitHub shows it", () => {
    const mentions = "| Noise | Opus reviewer | Accept | 90/100 | `shown()` strips `<!--` comments; ```npm test``` passes. |";
    expect(problems(guide, report(mentions, drift), head)).toEqual([]);
  });

  it("reads a comment inside a code block, and a fence with a language, as GitHub does", () => {
    const quoted = ["```html", "<!-- BUG: the save button", "```", "", "```js", "visit('/')", "```", ""].join("\n");
    expect(problems(guide, `${quoted}\n${report(noise, drift)}`, head)).toEqual([]);
    expect(problems(guide, report("| Noise | Opus reviewer | _Accept_ | 90/100 | Fine. |", drift), head)).toEqual([]);
  });

  it("reads rows without outer pipes and a bold commit line", () => {
    const body = ["## Empirical hygiene review", "", `**Reviewed commit:** \`${head}\``, "", "Lens | Reviewer | Verdict | Score | Assessment", "--- | --- | --- | --- | ---", "Noise | Opus reviewer | Accept | 90/100 | Fine \\| still one cell.", drift].join("\n");
    expect(problems(guide, body, head)).toEqual([]);
  });

  it("passes the example in AGENTS.md step 4, and fails it when a marker, badge, or column disagrees", () => {
    const agents = readFileSync("AGENTS.md", "utf8");
    const step = agents.slice(agents.indexOf("4. **Record the results**"));
    const example = /```markdown\n([\s\S]*?)\n\s*```/.exec(step)![1].replace(/^ {3}/gm, "").replace("<full head sha>", head);
    expect(problems(guide, example, head)).toEqual([]);
    expect(problems(guide, example.replace("✅ Accept", "⏳ Accept"), head)).toEqual(["Noise: the marker ⏳ does not match the verdict Accept."]);
    expect(problems(guide, example.replace("badge/90-", "badge/40-"), head)).toEqual(["Noise: the score badge shows 40, but its alt text says 90/100."]);
    const linked = example.replace(/!\[90\/100\]\(([^)]*)\)/, (badge) => `[${badge.replace("badge/90-", "badge/40-")}](https://example.com/report)`);
    expect(problems(guide, linked, head)).toEqual(["Noise: the score badge shows 40, but its alt text says 90/100."]);
    expect(problems(guide, example.replace("badge/90-", "badge/score-90-"), head)).toEqual([]);
    expect(problems(guide, example.replace("badge/90-", "badge/90%2F100-"), head)).toEqual([]);
    expect(problems(guide, example.replace("img.shields.io", "example.com"), head)).toEqual(["Noise: the score image is not a shields.io badge, so the number it shows can't be read."]);
    expect(problems(guide, example.replace("| Assessment |", "| Verdict |"), head)).toContain("A table repeats the column verdict; keep one of each.");
    expect(problems(guide, example.replace("\n\nReviewed commit:", "\nReviewed commit:"), head)).toEqual([]);
    const bold = example.replace("Reviewed commit:", "**Reviewed commit**:");
    expect(problems(guide, bold, head)).toEqual([]);
    expect(problems(guide, example.replace("Reviewed commit:", "**Reviewed** commit:"), head)).toEqual([]);
    expect(problems(guide, example.replace("Reviewed commit:", "Reviewed *commit*:"), head)).toEqual([]);
    expect(problems(guide, example.replace(`Reviewed commit: \`${head}\``, `**Reviewed commit: \`${head}\`**`), head)).toEqual([]);
    expect(problems(guide, example.replace(`\`${head}\``, `[\`${head}\`](https://example.com/commit)`), head)).toEqual([]);
    expect(problems(guide, example.replace("Reviewed commit:", "Reviewed\ncommit:"), head)).toEqual([]);
    expect(problems(guide, example.replace("Reviewed commit:", "Reviewed\u00a0commit:"), head)).toEqual([]);
    const stale = bold.replace(`\`${head}\``, "`old`").replace("[Read the lenses]", `\`${head}\` [Read the lenses]`).replace("\n\n**Reviewed commit**", "\n**Reviewed commit**");
    expect(problems(guide, stale, head)).toEqual([`The reviewed commit is old, but the head is ${head}.`]);
  });

  it("uses the verdict markers AGENTS.md lists", () => {
    const agents = readFileSync("AGENTS.md", "utf8");
    const line = agents.split("\n").find((text) => text.trim().startsWith("- Verdicts:"))!;
    const listed = Object.fromEntries([...line.matchAll(/`(\S+) ([^`]+)`/g)].map(([, marker, word]) => [word.toLowerCase(), marker]));
    expect(listed).toEqual(MARKERS);
  });

  it("fails when the guide has no lenses", () => {
    expect(problems("# Empirical hygiene", report(noise, drift), head)).toEqual(["docs/EMPIRICAL_HYGIENE.md has no lenses (no `## ` headings), so there is nothing to check against."]);
  });

  it("accepts a waiver only when it names the maintainer and what was waived", () => {
    expect(problems(guide, report("| Noise | Opus reviewer | Waived | 40/100 | Waived by Anurag: the one healthy-fixture hit is a known Chromium bug. |", drift), head)).toEqual([]);
    expect(problems(guide, report("| Noise | Opus reviewer | Waived | 40/100 | Fine. |", drift), head)).toEqual([
      'Noise: a Waived assessment reads "Waived by <name>: <what was waived>".',
    ]);
  });
});
