// Draw history.jsonl as history.svg: four small line charts, one per benchmark number, with one
// line per pass. The README shows the image; history.jsonl is the table view of the same data.
//   node benchmark/bugbench/chart.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Fixed color per pass, so a pass keeps its color when another pass is missing. The first three
// slots of the validated reference palette, light and dark.
const PASSES = [
  { pass: "crawler", label: "crawler", light: "#2a78d6", dark: "#3987e5" },
  { pass: "anthropic", label: "anthropic", light: "#eb6834", dark: "#d95926" },
  { pass: "openai", label: "openai", light: "#1baf7a", dark: "#199e70" },
];

const PANELS = [
  { title: "Recall: planted bugs confirmed", integer: true, value: (e) => e.recall.found, max: (entries) => Math.max(...entries.map((e) => e.recall.total)), format: (v) => `${v}` },
  { title: "Precision: confirmed findings that are real", value: (e) => (e.precision === undefined ? null : e.precision), max: () => 1, format: (v) => `${Math.round(v * 100)}%` },
  { title: "False positives on the clean build", integer: true, value: (e) => e.falsePositivesClean, max: () => 2, format: (v) => `${v}` },
  { title: "Dollars per confirmed finding (AI passes)", value: (e) => (e.pass === "crawler" ? null : e.dollarsPerConfirmed), max: () => 0.01, format: (v) => `$${v === 0 ? "0" : v < 0.1 ? v.toFixed(4) : v.toFixed(2)}` },
  { title: "Minutes to the first confirmed finding", value: (e) => e.minutesToFirstConfirmed, max: () => 1, format: (v) => `${v}` },
];

const WIDTH = 960;
const PANEL_W = 450;
const PANEL_H = 210;
const GAP = 20;
const TOP = 64;
const PLOT = { left: 44, right: 16, top: 34, bottom: 30 };

const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** A rounded axis maximum and three or four gridline values. */
function ticks(max, integer) {
  const raw = max / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const nice = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw);
  // A count has no fractional gridlines.
  const step = integer ? Math.max(1, Math.round(nice)) : nice;
  const top = Math.ceil(max / step) * step;
  const values = [];
  for (let v = 0; v <= top + step / 2; v += step) values.push(Number(v.toFixed(6)));
  return { top, values };
}

export function renderHistorySvg(entries) {
  const runs = [...new Set(entries.map((e) => e.date))].sort();
  const present = PASSES.filter((p) => entries.some((e) => e.pass === p.pass));
  const rows = Math.ceil(PANELS.length / 2);
  const height = TOP + rows * (PANEL_H + GAP) + 16;
  const parts = [];

  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-labelledby="t">
<title id="t">Bugbench history: recall, false positives, dollars per confirmed finding, and minutes to the first confirmed finding, per pass and run</title>
<style>
.surface{fill:#fcfcfb}.ink{fill:#0b0b0b}.ink2{fill:#52514e}.grid{stroke:#e4e3df;stroke-width:1}
${present.map((p, i) => `.s${i}{stroke:${p.light}}.f${i}{fill:${p.light}}`).join("")}
.dot{stroke:#fcfcfb;stroke-width:2}
@media (prefers-color-scheme: dark){.surface{fill:#1a1a19}.ink{fill:#f0efec}.ink2{fill:#c3c2b7}.grid{stroke:#33332f}.dot{stroke:#1a1a19}
${present.map((p, i) => `.s${i}{stroke:${p.dark}}.f${i}{fill:${p.dark}}`).join("")}}
text{font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
</style>
<rect class="surface" width="${WIDTH}" height="${height}" rx="8"/>`);

  // Legend with each pass's latest values, so identity and numbers never rest on color alone.
  let x = 20;
  for (const [i, p] of present.entries()) {
    const last = entries.filter((e) => e.pass === p.pass).at(-1);
    const precision = typeof last.precision === "number" ? ` · precision ${Math.round(last.precision * 100)}%` : "";
    const text = `${p.label}  recall ${last.recall.found}/${last.recall.total}${precision}`;
    parts.push(`<line class="s${i}" x1="${x}" y1="30" x2="${x + 18}" y2="30" stroke-width="2" stroke-linecap="round"/><text class="ink" x="${x + 24}" y="34" font-size="13">${esc(text)}</text>`);
    x += 34 + text.length * 7.2;
  }
  const span = runs.length === 1 ? `1 run, ${runs[0].slice(0, 10)}` : `${runs.length} runs, ${runs[0].slice(0, 10)} to ${runs.at(-1).slice(0, 10)}`;
  parts.push(`<text class="ink2" x="20" y="${height - 14}" font-size="12">${esc(span)}, latest run in the legend. Lines on top of each other have the same value. history.jsonl has every number.</text>`);

  for (const [index, panel] of PANELS.entries()) {
    const ox = 20 + (index % 2) * (PANEL_W + GAP);
    const oy = TOP + Math.floor(index / 2) * (PANEL_H + GAP);
    const w = PANEL_W - PLOT.left - PLOT.right;
    const h = PANEL_H - PLOT.top - PLOT.bottom;
    const values = entries.map(panel.value).filter((v) => v !== null && v !== undefined);
    const { top, values: grid } = ticks(Math.max(panel.max(entries), ...values), panel.integer);
    const px = (date) => ox + PLOT.left + (runs.length === 1 ? w / 2 : (runs.indexOf(date) / (runs.length - 1)) * w);
    const py = (v) => oy + PLOT.top + h - (v / top) * h;
    parts.push(`<text class="ink" x="${ox}" y="${oy + 16}" font-size="13" font-weight="600">${esc(panel.title)}</text>`);
    for (const g of grid) {
      parts.push(`<line class="grid" x1="${ox + PLOT.left}" y1="${py(g)}" x2="${ox + PLOT.left + w}" y2="${py(g)}"/><text class="ink2" x="${ox + PLOT.left - 6}" y="${py(g) + 4}" font-size="11" text-anchor="end">${esc(panel.format(g))}</text>`);
    }
    if (runs.length > 1) {
      // Runs on one day are told apart by their UTC time.
      const sameDay = runs[0].slice(0, 10) === runs.at(-1).slice(0, 10);
      const label = (date) => (sameDay ? `${date.slice(11, 16)} UTC` : date.slice(5, 10));
      parts.push(`<text class="ink2" x="${ox + PLOT.left}" y="${oy + PANEL_H - 8}" font-size="11">${esc(label(runs[0]))}</text>`);
      parts.push(`<text class="ink2" x="${ox + PLOT.left + w}" y="${oy + PANEL_H - 8}" font-size="11" text-anchor="end">${esc(label(runs.at(-1)))}</text>`);
    }
    for (const [i, p] of present.entries()) {
      const points = entries.filter((e) => e.pass === p.pass).map((e) => [e.date, panel.value(e)]).filter(([, v]) => v !== null && v !== undefined);
      if (points.length === 0) continue;
      if (points.length > 1) {
        const d = points.map(([date, v], k) => `${k === 0 ? "M" : "L"}${px(date).toFixed(1)},${py(v).toFixed(1)}`).join(" ");
        parts.push(`<path class="s${i}" d="${d}" fill="none" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
      }
      for (const [date, v] of points) parts.push(`<circle class="f${i} dot" cx="${px(date).toFixed(1)}" cy="${py(v).toFixed(1)}" r="4"><title>${esc(`${p.label} ${date.slice(0, 16)}: ${panel.format(v)}`)}</title></circle>`);
    }
  }
  parts.push("</svg>");
  return `${parts.join("\n")}\n`;
}

export function readHistory(file) {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

export function writeHistoryChart(historyFile, svgFile) {
  writeFileSync(svgFile, renderHistorySvg(readHistory(historyFile)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const here = new URL(".", import.meta.url);
  writeHistoryChart(fileURLToPath(new URL("history.jsonl", here)), fileURLToPath(new URL("history.svg", here)));
}
