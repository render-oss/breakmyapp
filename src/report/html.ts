import { writeFileSync } from "node:fs";
import path from "node:path";
import type { FindingsFile } from "../findings/schema.js";
import { claudeLink, codexLink, fixAllPrompt, fixContext, fixPrompt, type FixContext } from "../fix/prompt.js";
import { describeNotRun, describeNotTested, describeRateLimited, describeUnattributed, describeUnread, untestedCount } from "../core/coverage.js";
import { plural } from "../core/output.js";
import { BASIS_LABEL, IMPACT_LABEL, IMPACT_OF, keyEvidence } from "../findings/proof.js";

export interface HtmlOptions {
  footer: boolean;
  /** The run folder. With the project folder in the summary, it gives the fix prompts their paths. */
  runDir?: string;
}

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const CSS = `
:root{--bg:#ffffff;--bg-secondary:#f5f5f5;--border:#e3e3e3;--text:#0d0d0d;--text-secondary:#4d4d4d;--text-faint:#6b6b6b;--link:#581ccb;--link-hover:#2e1964;--accent:#6c35f5;--focus:#6c35f5;--badge-bg:#eeeffd;--badge-text:#581ccb;--ok:#006d4c;--err:#e23642;--warn:#8f6d00;--code-bg:#141414;--code-text:#f0f0f0;--hover:rgba(0,0,0,.02);
--font:"PP Neue Montreal",Manrope,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--mono:"PP Neue Montreal Mono","Roboto Mono",ui-monospace,SFMono-Regular,Menlo,monospace;--radius-button:2px;--radius-control:4px;--radius-card:8px}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#0d0d0d;--bg-secondary:#141414;--border:#272727;--text:#ffffff;--text-secondary:#c7c7c7;--text-faint:#b3b3b3;--link:#b3b1fa;--link-hover:#e1e3fc;--accent:#968dfa;--focus:#b3b1fa;--badge-bg:#2a2560;--badge-text:#cdcefb;--ok:#5cffb8;--err:#f0989e;--warn:#ecd60e;--hover:rgba(255,255,255,.03)}}
:root[data-theme=dark]{--bg:#0d0d0d;--bg-secondary:#141414;--border:#272727;--text:#ffffff;--text-secondary:#c7c7c7;--text-faint:#b3b3b3;--link:#b3b1fa;--link-hover:#e1e3fc;--accent:#968dfa;--focus:#b3b1fa;--badge-bg:#2a2560;--badge-text:#cdcefb;--ok:#5cffb8;--err:#f0989e;--warn:#ecd60e;--hover:rgba(255,255,255,.03)}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:16px/24px var(--font);letter-spacing:.01em}
a{color:var(--link);text-decoration:none;background-image:linear-gradient(currentColor,currentColor);background-size:0 1px;background-repeat:no-repeat;background-position:0 100%;transition:background-size 200ms cubic-bezier(.9,.1,.1,.9)}a:hover{color:var(--link-hover);background-size:100% 1px}
.wrap{max-width:1242px;margin:0 auto;padding:32px 32px 80px}
header{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;justify-content:space-between;padding-bottom:24px;border-bottom:1px solid var(--border)}
.eyebrow{font-weight:500;font-size:12px;line-height:16px;letter-spacing:.07em;text-transform:uppercase;color:var(--text-faint);margin:0 0 12px}
h1{font-size:32px;line-height:36px;letter-spacing:-.02em;font-weight:500;margin:0 0 8px;text-wrap:balance}
h2{font-size:24px;line-height:28px;letter-spacing:-.02em;font-weight:500;margin:40px 0 16px;padding-top:40px;border-top:1px solid var(--border)}
.target{color:var(--text-faint);font-family:var(--mono);font-size:14px;line-height:20px;word-break:break-all}
.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));border:1px solid var(--border);border-radius:var(--radius-card);margin:24px 0 16px;overflow:hidden}
.stat{padding:16px 20px;border-right:1px solid var(--border);border-bottom:1px solid var(--border);margin-bottom:-1px}.stat:nth-child(7n+1):not(.score),.stat:last-child{border-right:0}
.stat b{display:block;font-size:32px;line-height:36px;letter-spacing:-.02em;font-weight:500}.stat span{display:block;margin-top:4px;color:var(--text-faint);font-size:11px;line-height:14px;letter-spacing:.04em;text-transform:uppercase;font-weight:500}
.stat.score{grid-column:span 2}.score b{color:var(--accent)}.score.ok b{color:var(--ok)}
.sev-critical,.sev-high{color:var(--err)}.sev-medium{color:var(--warn)}.sev-low,.sev-informational{color:var(--text-faint)}
.filters{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}.filters select,button{font:inherit;font-weight:500;padding:6px 10px;border-radius:var(--radius-control);border:1px solid var(--border);background:var(--bg);color:var(--text);cursor:pointer}
button{border-radius:var(--radius-button);border-color:var(--text)}button:hover{background:var(--text);color:var(--bg)}
.filters select:focus-visible,button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.finding{background:var(--bg);border:1px solid var(--border);border-radius:var(--radius-card);padding:24px;margin-bottom:12px;display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:24px}
.finding:hover{border-color:var(--text-faint)}.finding.hidden{display:none}
.finding h3{margin:0 0 6px;font-size:20px;line-height:24px;letter-spacing:-.015em;font-weight:500;text-wrap:balance}
.finding .meta{color:var(--text-faint);font-size:14px;line-height:20px;margin-bottom:12px;font-family:var(--mono)}
.finding p{margin:0 0 12px;color:var(--text-secondary);text-wrap:pretty}
.finding img{width:100%;border:1px solid var(--border);border-radius:var(--radius-control);background:#fff;display:block}
.block{margin:12px 0 0}.block h4{margin:0 0 4px;font-size:11px;line-height:14px;letter-spacing:.04em;text-transform:uppercase;font-weight:500;color:var(--text-faint)}
ol.steps{margin:0;padding-left:20px;color:var(--text-secondary)}
pre{margin:0;padding:12px 14px;background:var(--code-bg);color:var(--code-text);border-radius:var(--radius-control);font:13px/20px var(--mono);white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto}
code{font-family:var(--mono);font-size:14px;background:var(--bg-secondary);padding:1px 5px;border-radius:var(--radius-button)}
table{width:100%;border-collapse:collapse;font-size:14px;line-height:20px}th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--border);vertical-align:top}
th{color:var(--text-faint);font-weight:500;font-size:11px;line-height:14px;letter-spacing:.04em;text-transform:uppercase}tbody tr:hover{background:var(--hover)}
td.num{font-variant-numeric:tabular-nums}
.empty{border:1px solid var(--border);border-radius:var(--radius-card);padding:32px;text-align:center;color:var(--text-secondary)}
footer{margin-top:64px;padding-top:24px;border-top:1px solid var(--border);color:var(--text-faint);font-size:14px;line-height:20px}
.note{color:var(--text-faint);font-size:14px;line-height:20px}
.chip{display:inline-block;padding:1px 6px;border-radius:var(--radius-button);border:1px solid var(--border);font-family:var(--font);font-size:11px;line-height:16px;letter-spacing:.04em;text-transform:uppercase;font-weight:500;color:var(--text-faint);vertical-align:middle}
.impact-critical,.impact-serious{color:var(--err);font-weight:500}.impact-moderate{color:var(--warn)}.impact-minor{color:var(--text-faint)}
.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
a.action{font-weight:500;padding:6px 10px;border-radius:var(--radius-button);border:1px solid var(--text);color:var(--text);text-decoration:none;font-size:14px;line-height:20px}
a.action:hover{background:var(--text);color:var(--bg)}a.action:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.chip.change-new{color:var(--err);border-color:currentColor}.chip.change-flaky{color:var(--warn);border-color:currentColor}.chip.change-fixed{color:var(--ok);border-color:currentColor}
.summary.changes{grid-template-columns:repeat(auto-fit,minmax(110px,1fr))}details.ignored{margin:16px 0}details.ignored>summary{cursor:pointer;color:var(--text-secondary);font-weight:500;margin-bottom:12px}
.proof{border-left:3px solid var(--accent);padding:2px 0 2px 12px;margin:0 0 12px;color:var(--text)}.proof.suspected{border-left-color:var(--warn)}
details.more{margin-top:6px}details.more>summary{cursor:pointer;color:var(--text-faint);font-size:13px;line-height:20px}details.more pre{margin-top:6px}
figure{margin:0 0 12px}figcaption{color:var(--text-faint);font-size:12px;line-height:16px;margin-top:4px}
.actions button{font-size:14px;line-height:20px}.fixall{border:1px solid var(--border);border-radius:var(--radius-card);padding:16px 20px;margin:0 0 16px}
@media(max-width:1000px){.summary{grid-template-columns:repeat(4,1fr)}.stat.score{grid-column:span 2}}
@media(max-width:560px){.summary{grid-template-columns:repeat(2,1fr)}}
@media(max-width:800px){.wrap{padding:16px 16px 48px}.finding{grid-template-columns:1fr;padding:16px}h2{margin-top:24px;padding-top:24px}}
`;

const JS = `
const data = JSON.parse(document.getElementById('bma-data').textContent);
const root = document.documentElement;
document.getElementById('theme').addEventListener('click', () => {
  const current = root.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  root.setAttribute('data-theme', current === 'dark' ? 'light' : 'dark');
});
const filters = ['severity','category','status','change'].map(id => document.getElementById('f-' + id));
function apply(){
  const [sev, cat, status, change] = filters.map(f => f ? f.value : 'all');
  for (const el of document.querySelectorAll('.finding')) {
    const show = (sev === 'all' || el.dataset.severity === sev) && (cat === 'all' || el.dataset.category === cat) && (status === 'all' || el.dataset.status === status) && (change === 'all' || el.dataset.change === change);
    el.classList.toggle('hidden', !show);
  }
}
filters.forEach(f => f && f.addEventListener('change', apply));
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const area = document.createElement('textarea');
  area.value = text; document.body.appendChild(area); area.select();
  const ok = document.execCommand('copy'); area.remove(); return ok;
}
for (const button of document.querySelectorAll('button[data-copy]')) {
  button.addEventListener('click', async () => {
    const label = button.textContent;
    button.textContent = (await copyText(button.dataset.copy)) ? 'Copied' : 'Copy failed';
    setTimeout(() => { button.textContent = label; }, 1500);
  });
}
`;

const SEVERITY_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, informational: 4 };

/** Confirmed before suspected, then by severity, then in the order they were found. */
export function sortFindings<T extends { severity: string; status: string }>(findings: T[]): T[] {
  return [...findings].sort(
    (a, b) => Number(a.status === "suspected") - Number(b.status === "suspected") || (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9),
  );
}

/**
 * The buttons that hand a prompt to a coding agent. A link only fills the agent's prompt box;
 * nothing runs until the user sends it. Claude Code and Codex need the project folder to open in.
 */
function fixActions(prompt: string, projectDir: string | undefined): string {
  const claude = projectDir ? claudeLink(prompt, projectDir) : undefined;
  return [
    claude ? `<a class="action" href="${esc(claude)}">Fix in Claude Code</a>` : "",
    projectDir ? `<a class="action" href="${esc(codexLink(prompt, projectDir))}">Fix in Codex</a>` : "",
    `<button type="button" data-copy="${esc(prompt)}">Copy prompt</button>`,
  ]
    .filter(Boolean)
    .join(" ");
}

const CHANGE_LABEL: Record<string, string> = { new: "new", open: "still open", flaky: "flaky" };

export function renderHtml(file: FindingsFile, options: HtmlOptions): string {
  const { summary, pages } = file;
  // With a baseline, what this run changed comes first: new findings before the ones still open.
  const all = sortFindings(file.findings).sort((a, b) => Number(a.status === "suspected") - Number(b.status === "suspected") || Number(a.change !== "new") - Number(b.change !== "new"));
  const findings = all.filter((finding) => finding.ignored === undefined);
  const ignored = all.filter((finding) => finding.ignored !== undefined);
  const confirmed = findings.filter((finding) => finding.status === "confirmed");
  const ctx: FixContext | undefined = options.runDir ? fixContext(options.runDir, summary.runId, summary.projectDir ?? process.cwd()) : undefined;
  const fixAll =
    ctx && confirmed.length > 1
      ? `<div class="fixall"><div class="block" style="margin:0"><h4>Fix all ${confirmed.length} confirmed findings, highest severity first</h4><div class="actions">${fixActions(fixAllPrompt(confirmed, ctx), summary.projectDir)}</div></div></div>`
      : "";
  const untested = untestedCount(summary);
  const cleanScore = confirmed.length === 0 && summary.counts.suspected === 0 && untested === 0;
  const score =
    summary.score.value === null
      ? `<div class="stat score"><b>—</b><span>Not enough coverage for a score</span></div>`
      : `<div class="stat score${cleanScore ? " ok" : ""}"><b>${summary.score.value} / 100</b><span>score · ${plural(summary.score.pages, "page")}, ${plural(summary.score.interactions, "interaction")}${summary.counts.suspected ? ` · ${summary.counts.suspected} suspected not counted` : ""}${untested ? ` · ${untested} not tested` : ""}</span></div>`;
  const counts = summary.counts;
  const headline =
    confirmed.length === 0
      ? `No confirmed bugs in ${plural(summary.pages, "page")} and ${plural(summary.interactions, "interaction")}${counts.suspected ? `, and ${plural(counts.suspected, "suspected finding")} to check by hand` : ""}`
      : `${plural(confirmed.length, "confirmed bug")} in ${plural(summary.pages, "page")} and ${plural(summary.interactions, "interaction")}`;

  const card = (finding: FindingsFile["findings"][number]) => {
      const steps = finding.steps.map((step) => `<li>${esc(step.description)}</li>`).join("");
      // The lines the check is about come first; the rest fold away.
      const key = keyEvidence(finding);
      const consoleLine = (event: { text: string }) => esc(event.text);
      const networkLine = (event: { method: string; url: string; status?: number; failure?: string }) => esc(`${event.method} ${event.url} → ${event.status ?? event.failure}`);
      const evidenceBlock = (title: string, shown: string[], folded: string[]) =>
        shown.length + folded.length === 0
          ? ""
          : `<div class="block"><h4>${title}</h4>${shown.length ? `<pre>${shown.join("\n")}</pre>` : ""}${folded.length ? `<details class="more"${shown.length ? "" : " open"}><summary>${shown.length ? plural(folded.length, "more line") : `${plural(folded.length, "line")}, none about the check`}</summary><pre>${folded.join("\n")}</pre></details>` : ""}</div>`;
      const consoleBlock = evidenceBlock("Console", key.console.key.map(consoleLine), key.console.rest.map(consoleLine));
      const networkBlock = evidenceBlock("Network", key.network.key.map(networkLine), key.network.rest.map(networkLine));
      const marked = finding.evidence.marked ? `<figure><img src="${esc(finding.evidence.marked)}" alt="The element of ${esc(finding.id)}, marked"><figcaption>The element the check is about, marked</figcaption></figure>` : "";
      const screenshot = finding.evidence.screenshot
        ? `<figure><img src="${esc(finding.evidence.screenshot)}" alt="Screenshot for ${esc(finding.id)}">${marked ? "<figcaption>The whole screen after the steps</figcaption>" : ""}</figure>`
        : "";
      const impact = finding.impact ?? IMPACT_OF[finding.severity];
      const proof = finding.proof
        ? finding.status === "suspected" && finding.proof.suspected
          ? `<div class="block"><h4>Why it is suspected</h4><div class="proof suspected">${esc(finding.proof.suspected)}</div></div>`
          : `<div class="block"><h4>Proof</h4><div class="proof">${esc(finding.proof.line)}</div></div>`
        : "";
      const rationale = finding.rationale ? `<div class="block"><h4>Why this is a bug</h4><div>${esc(finding.rationale.text)} <span class="note">(${BASIS_LABEL[finding.rationale.basis]})</span></div></div>` : "";
      const change = finding.change
        ? ` · <span class="chip change-${finding.change}">${CHANGE_LABEL[finding.change]}</span>${finding.baselineId ? ` <span class="note">${esc(finding.baselineId)} in the baseline</span>` : ""}`
        : "";
      return `<article class="finding" data-severity="${finding.severity}" data-category="${finding.category}" data-status="${finding.status}" data-change="${finding.change ?? ""}" id="${finding.id}">
  <div>
    <h3><span class="sev-${finding.severity}">${finding.severity.toUpperCase()}</span>${impact ? ` <span class="note">${IMPACT_LABEL[impact]}</span>` : ""} · ${esc(finding.title)}</h3>
    <div class="meta">${finding.id} · ${esc(finding.category)} · confidence ${finding.confidence} · ${finding.status} · ${esc(finding.route)} · <span class="chip">${finding.viewport === "mobile" ? "mobile 390×844" : "desktop 1440×900"}</span>${change}</div>
    ${finding.ignored !== undefined ? `<div class="block"><h4>Ignored</h4><div class="note">${esc(finding.ignored)} · <code>npx breakmyapp ignore ${finding.id} --remove</code></div></div>` : ""}
    ${proof}
    ${rationale}
    ${finding.description ? `<div class="block"><h4>What happened</h4><p>${esc(finding.description)}</p></div>` : ""}
    <div class="block"><h4>Expected</h4><div>${esc(finding.expected)}</div></div>
    <div class="block"><h4>Actual</h4><div><code>${esc(finding.actual)}</code></div></div>
    <div class="block"><h4>Reproduction</h4><ol class="steps">${steps}</ol></div>
    ${finding.occurrences?.length ? `<div class="block"><h4>Also seen on</h4><div class="note">${finding.occurrences.slice(0, 12).map((route) => `<code>${esc(route)}</code>`).join(" ")}${finding.occurrences.length > 12 ? ` and ${finding.occurrences.length - 12} more` : ""}</div></div>` : ""}
    ${consoleBlock}
    ${networkBlock}
    <div class="block"><h4>Reproduction result</h4><div class="note">${esc(finding.reproduction.note)}</div></div>
    ${ctx && finding.status === "confirmed" && finding.ignored === undefined ? `<div class="block"><h4>Fix with a coding agent</h4><div class="actions">${fixActions(fixPrompt(finding, ctx), summary.projectDir)}</div></div>` : ""}
    <div class="block"><h4>Verify, replay, and share</h4><code>npx breakmyapp verify ${finding.id}</code> · <code>npx breakmyapp replay ${finding.id}</code> · <code>npx breakmyapp card ${finding.id}</code>${finding.testFile ? ` · <code>${esc(finding.testFile)}</code>` : ""}</div>
  </div>
  <div>${marked}${screenshot}</div>
</article>`;
  };
  const findingCards = findings.map(card).join("\n");
  const ignoredCards = ignored.length
    ? `<details class="ignored"><summary>${plural(ignored.length, "ignored finding")}, in .breakmyapp/ignore.json. Not counted or scored.</summary>${ignored.map(card).join("\n")}</details>`
    : "";
  const changes = summary.changes;
  const baseline = file.baseline;
  const entryRows = (entries: NonNullable<FindingsFile["baseline"]>["fixed"], label: string, chip: string) =>
    entries
      .map(
        (entry) =>
          `<tr><td><span class="chip ${chip}">${label}</span></td><td><span class="sev-${entry.severity}">${entry.severity}</span></td><td>${esc(entry.title)}<div class="note">${esc(entry.note)}</div></td><td><code>${esc(entry.route)}</code> <span class="chip">${entry.viewport}</span></td><td style="white-space:nowrap">${esc(entry.id)}</td></tr>`,
      )
      .join("\n");
  const baselineRows = baseline ? [entryRows(baseline.fixed, "fixed", "change-fixed"), entryRows(baseline.open, "still open", ""), entryRows(baseline.unchecked, "not checked", "")].join("\n") : "";
  const baselineSection =
    changes && baseline
      ? `<h2>Compared with the baseline</h2>
<p class="note">Baseline run <code>${esc(baseline.runId)}</code> of ${esc(baseline.target)} at ${esc(baseline.startedAt)}. A finding is new when the baseline does not have it, still open when both have it, and flaky when the baseline confirmed it and this run only suspects it. A confirmed finding of the baseline that this run did not see is replayed here: fixed when its check no longer holds.</p>
<div class="summary changes">
  <div class="stat"><b class="sev-high">${changes.new}</b><span>new</span></div>
  <div class="stat"><b>${changes.open}</b><span>still open</span></div>
  <div class="stat"><b style="color:var(--ok)">${changes.fixed}</b><span>fixed</span></div>
  <div class="stat"><b class="sev-medium">${changes.flaky}</b><span>flaky</span></div>
  ${changes.unchecked ? `<div class="stat"><b>${changes.unchecked}</b><span>not checked</span></div>` : ""}
</div>
${baselineRows.trim() ? `<table><thead><tr><th>Change</th><th>Severity</th><th>Baseline finding this run did not see</th><th>Route</th><th>Baseline ID</th></tr></thead><tbody>${baselineRows}</tbody></table>` : ""}`
      : "";

  const pageRows = pages
    .map((page) => {
      const status = page.redirectedTo ? `→ ${esc(page.redirectedTo)}` : page.status ?? "";
      return `<tr><td><code>${esc(page.url.replace(summary.target.replace(/\/$/, ""), "") || "/")}</code> ${page.viewport === "mobile" ? '<span class="chip">mobile</span>' : ""}</td><td>${esc(page.title)}</td><td>${status}</td><td>${page.depth}</td><td>${page.links.length}</td><td>${page.interactions}</td><td>${page.findingIds.map((id) => `<a href="#${id}">${id}</a>`).join(", ")}</td></tr>`;
    })
    .join("\n");

  // The crawler's page checks: where each ran, and where it did not and why. Absent in files from before 0.6.
  const checks = summary.checks;
  const notRun = (checks ?? []).filter((check) => check.ran.length === 0);
  const checksNote = checks
    ? `<p class="note">${checks.length - notRun.length} of the crawler's ${checks.length} page checks ran.${notRun.length ? ` Not run: ${notRun.map((check) => esc(describeNotRun(check))).join(", ")}. A check that did not run found nothing because it tested nothing. See <a href="#checks">Checks</a>.` : ""}</p>`
    : "";
  // Actions and page loads that tested nothing, because the run blocked a write they sent.
  const notTestedNote = summary.notTested ? `<p class="note">${esc(describeNotTested(summary.notTested))}</p>` : "";
  // Calls to another origin whose answer the browser kept from the page: their status is unknown.
  const unreadNote = summary.unreadRequests?.length ? `<p class="note">${esc(describeUnread(summary.unreadRequests))}</p>` : "";
  // Endpoints of the application's own traffic that answered HTTP 429 during the run.
  const rateLimitedNote = summary.rateLimitedRequests?.length ? `<p class="note">${esc(describeRateLimited(summary.rateLimitedRequests))}</p>` : "";
  // With --allow-deletes: creates the ledger could not attribute, which the delete pass therefore left.
  const unattributedNote = summary.unattributedWrites?.length ? `<p class="note">${esc(describeUnattributed(summary.unattributedWrites))}</p>` : "";
  const skipList = (skipped: NonNullable<typeof checks>[number]["skipped"]) =>
    skipped.map((skip) => `${skip.route ? `<code>${esc(skip.route)}</code> ` : ""}${esc(skip.reason)}`).join("<br>");
  const checksSection = checks
    ? `<h2 id="checks">Checks</h2>
<p class="note">The crawler's checks that need something on a page to test, such as a form that adds a row or a date field. A route pattern under Ran is one where the check got to its comparison.</p>
<table><thead><tr><th>Check</th><th>Ran on</th><th>Did not run</th></tr></thead><tbody>${checks
        .map(
          (check) =>
            `<tr><td>${esc(check.name)}</td><td>${check.ran.length ? check.ran.map((route) => `<code>${esc(route)}</code>`).join(" ") : '<span class="sev-medium">nowhere</span>'}</td><td class="note">${skipList(check.skipped)}</td></tr>`,
        )
        .join("\n")}</tbody></table>`
    : "";

  const impactOrder: Record<string, number> = { critical: 0, serious: 1, moderate: 2, minor: 3 };
  const a11yRows = [...file.accessibility]
    .sort((a, b) => impactOrder[a.impact]! - impactOrder[b.impact]!)
    .map(
      (violation) =>
        `<tr><td class="impact-${violation.impact}">${violation.impact}</td><td><a href="${esc(violation.helpUrl)}">${esc(violation.rule)}</a><div class="note">${esc(violation.help)}</div></td><td><code>${esc(violation.route)}</code> <span class="chip">${violation.viewport}</span></td><td>${violation.nodes.map((node) => `<code>${esc(node.target)}</code>`).join("<br>")}</td><td class="note">${esc(violation.nodes[0]?.failure ?? violation.description)}</td></tr>`,
    )
    .join("\n");
  // The project folder stays out of the embedded data: it is a local path, and the links above already carry it where needed.
  const json = JSON.stringify({ summary: { ...summary, projectDir: undefined }, findings: findings.map((finding) => ({ id: finding.id, severity: finding.severity })) }).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>BreakMyApp report · ${esc(summary.target)}</title>
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
<header>
  <div>
    <p class="eyebrow">BreakMyApp report</p>
    <h1>${esc(headline)}</h1>
    <div class="target">${esc(summary.target)} · ${esc(summary.startedAt)} · ${Math.round(summary.durationMs / 1000)}s · ${summary.viewports.join(", ")}</div>
  </div>
  <button id="theme" type="button">Theme</button>
</header>
<div class="summary">
  ${score}
  <div class="stat"><b>${summary.pages}</b><span>page${summary.pages === 1 ? "" : "s"} explored</span></div>
  <div class="stat"><b>${summary.interactions}</b><span>interaction${summary.interactions === 1 ? "" : "s"}</span></div>
  <div class="stat"><b class="sev-high">${counts.critical + counts.high}</b><span>critical + high</span></div>
  <div class="stat"><b class="sev-medium">${counts.medium}</b><span>medium</span></div>
  <div class="stat"><b class="sev-low">${counts.low}</b><span>low</span></div>
  <div class="stat"><b>${counts.suspected}</b><span>suspected</span></div>
  ${counts.ignored ? `<div class="stat"><b>${counts.ignored}</b><span>ignored</span></div>` : ""}
  ${summary.accessibilityChecked ? `<div class="stat"><b>${counts.accessibility}</b><span>accessibility</span></div>` : ""}
</div>
<p class="note">The score starts at 100 and deducts 25 per critical, 12 per high, 5 per medium, and 1 per low confirmed finding. A suspected finding, one the replay did not confirm, is not deducted. It reflects the areas this run tested, not the whole application. ${summary.unlimited ? `No limits on pages, actions, or depth${summary.limits.timeoutMs >= Number.MAX_SAFE_INTEGER / 2 ? " or time" : `; ${Math.round(summary.limits.timeoutMs / 1000)}s timeout`}.` : `Limits: ${plural(summary.limits.maxPages, "page")}, ${plural(summary.limits.maxActions, "action")}, depth ${summary.limits.maxDepth}, ${Math.round(summary.limits.timeoutMs / 1000)}s.`}${summary.stoppedEarly ? ` The run stopped early: ${esc(summary.stoppedEarly)}.` : ""}</p>
${checksNote}
${notTestedNote}
${unreadNote}
${rateLimitedNote}
${unattributedNote}
${summary.agent ? `<p class="note">AI exploration: ${esc(summary.agent)}</p>` : ""}
${baselineSection}

<h2>Findings</h2>
<div class="filters">
  <select id="f-severity"><option value="all">All severities</option><option value="critical">Critical</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select>
  <select id="f-category"><option value="all">All categories</option><option value="javascript-error">JavaScript error</option><option value="navigation">Navigation</option><option value="http-failure">HTTP failure</option><option value="resource-failure">Resource failure</option><option value="form">Form</option><option value="interaction">Interaction</option><option value="responsive">Responsive</option></select>
  <select id="f-status"><option value="all">Confirmed and suspected</option><option value="confirmed">Confirmed</option><option value="suspected">Suspected</option></select>
  ${changes ? `<select id="f-change"><option value="all">New, still open, and flaky</option><option value="new">New</option><option value="open">Still open</option><option value="flaky">Flaky</option></select>` : ""}
</div>
${fixAll}
${findings.length ? findingCards : `<div class="empty">No findings. ${plural(summary.pages, "page")} and ${plural(summary.interactions, "interaction")} were tested.${notRun.length ? ` ${notRun.length} of the crawler's page checks did not run; see <a href="#checks">Checks</a>.` : ""}${summary.notTested ? ` ${summary.notTested.count} more action${summary.notTested.count === 1 ? " or page load was" : "s or page loads were"} not tested, because a write they sent was blocked.` : ""}${summary.unreadRequests?.length ? ` ${esc(describeUnread(summary.unreadRequests))}` : ""}${summary.rateLimitedRequests?.length ? ` ${esc(describeRateLimited(summary.rateLimitedRequests))}` : ""}</div>`}
${ignoredCards}

<h2>Accessibility</h2>
<p class="note">${!summary.accessibilityChecked ? "Accessibility checks did not run on any tested page (pass <code>--a11y</code> to enable axe-core)." : file.accessibility.length ? `${plural(file.accessibility.length, "axe-core rule violation")} across the pages tested. These do not affect the score.` : "No axe-core violations on the pages tested."}</p>
${file.accessibility.length ? `<table><thead><tr><th>Impact</th><th>Rule</th><th>Route</th><th>Elements</th><th>Fix</th></tr></thead><tbody>${a11yRows}</tbody></table>` : ""}

${checksSection}

<h2>Exploration map</h2>
<table>
<thead><tr><th>Route</th><th>Title</th><th>Status</th><th>Depth</th><th>Links</th><th>Interactions</th><th>Findings</th></tr></thead>
<tbody>${pageRows}</tbody>
</table>
${options.footer ? `<footer>Generated by <a href="https://breakmyapp.ai">BreakMyApp</a> ${esc(summary.version)} by <a href="https://render.com">Render</a> · <code>npx breakmyapp test</code> · Reports stay on your machine.</footer>` : ""}
</div>
<script id="bma-data" type="application/json">${json}</script>
<script>${JS}</script>
</body>
</html>
`;
}

export function writeHtml(dir: string, file: FindingsFile, options: HtmlOptions): string {
  const target = path.join(dir, "index.html");
  writeFileSync(target, renderHtml(file, options));
  return target;
}
