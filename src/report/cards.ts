import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser } from "../browser/engines.js";
import { routePath } from "../core/scope.js";
import { describeSteps, plural } from "../core/output.js";
import type { Finding, RunSummary } from "../core/types.js";

export interface CardOptions {
  showUrl: boolean;
  version: string;
}

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const SEVERITY_COLOR: Record<string, string> = {
  critical: "#f0989e",
  high: "#f0989e",
  medium: "#ecd60e",
  low: "#b3b3b3",
  informational: "#b3b3b3",
};

export function renderCardHtml(finding: Finding, summary: RunSummary, screenshotDataUri: string | undefined, options: CardOptions): string {
  const coverage = `${plural(summary.score.pages, "page")}, ${plural(summary.score.interactions, "interaction")}`;
  const scoreText =
    summary.score.value === null
      ? `No score yet · ${coverage}`
      : `Score ${summary.score.value} / 100 · ${coverage}`;
  const where = options.showUrl ? finding.url : routePath(finding.url);
  const repro = describeSteps(finding).replace(new RegExp(finding.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), routePath(finding.url));
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:1200px;height:675px;overflow:hidden;background:#0d0d0d;color:#ffffff;font:24px/1.3 "PP Neue Montreal",Manrope,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;letter-spacing:.01em}
.card{position:relative;width:1200px;height:675px;padding:60px 64px;box-sizing:border-box;display:grid;grid-template-columns:1fr 400px;gap:48px}
.grid{position:absolute;inset:0;pointer-events:none;background:linear-gradient(to right,rgba(205,206,251,.08) 1px,transparent 1px) 0 0/64px 64px,linear-gradient(rgba(205,206,251,.08) 1px,transparent 1px) 0 0/64px 64px,linear-gradient(to right,rgba(205,206,251,.035) 1px,transparent 1px) 0 0/8px 8px,linear-gradient(rgba(205,206,251,.035) 1px,transparent 1px) 0 0/8px 8px;-webkit-mask-image:radial-gradient(42% 60% at 86% 22%,#000,rgba(0,0,0,.35) 55%,transparent 100%);mask-image:radial-gradient(42% 60% at 86% 22%,#000,rgba(0,0,0,.35) 55%,transparent 100%)}
.top{display:flex;align-items:center;gap:14px}
.sev{display:inline-block;padding:6px 12px;border-radius:2px;font-size:16px;line-height:20px;font-weight:500;letter-spacing:.07em;text-transform:uppercase;color:#0d0d0d;background:${SEVERITY_COLOR[finding.severity] ?? "#b3b3b3"}}
.id{color:#b3b3b3;font-size:18px;font-family:"PP Neue Montreal Mono","Roboto Mono",ui-monospace,SFMono-Regular,Menlo,monospace}
h1{font-size:44px;line-height:48px;margin:28px 0 20px;font-weight:500;letter-spacing:-.025em;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;text-wrap:balance}
.where{color:#b3b3b3;font-family:"PP Neue Montreal Mono","Roboto Mono",ui-monospace,SFMono-Regular,Menlo,monospace;font-size:20px;margin-bottom:16px}
.repro{color:#c7c7c7;font-size:20px;line-height:28px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.repro b{color:#b3b3b3;font-weight:500;font-size:12px;letter-spacing:.07em;text-transform:uppercase;margin-right:8px;vertical-align:middle}
.shot{position:relative;align-self:center;justify-self:center;max-width:400px;max-height:520px;border:1px solid #4d4d4d;border-radius:8px;overflow:hidden;background:#fff}
.shot img{display:block;max-width:400px;max-height:520px;width:auto;height:auto}
.shot.empty{width:400px;height:260px;background:#141414;display:flex;align-items:center;justify-content:center;color:#b3b3b3;font-size:18px}
.foot{position:absolute;left:64px;right:64px;bottom:44px;display:flex;justify-content:space-between;align-items:center;color:#b3b3b3;font-size:18px;border-top:1px solid #272727;padding-top:20px}
.foot .brand{color:#ffffff;font-weight:500}.foot code{font-family:"PP Neue Montreal Mono","Roboto Mono",ui-monospace,SFMono-Regular,Menlo,monospace;color:#c7c7c7}
</style></head><body><div class="card"><div class="grid"></div>
<div>
  <div class="top"><span class="sev">${finding.severity}</span><span class="id">${finding.id}${finding.viewport === "mobile" ? " · mobile" : ""}</span></div>
  <h1>${esc(finding.title)}</h1>
  <div class="where">${esc(where)}</div>
  <div class="repro"><b>repro</b> ${esc(repro)}</div>
</div>
${screenshotDataUri ? `<div class="shot"><img src="${screenshotDataUri}" alt=""></div>` : `<div class="shot empty">no screenshot</div>`}
<div class="foot"><span>${esc(scoreText)}</span><span><span class="brand">BreakMyApp by Render</span> · <code>npx breakmyapp test</code></span></div>
</div></body></html>`;
}

/** Render one 1200×675 PNG card per finding with Playwright. Returns the written paths. */
export async function renderCards(runDir: string, findings: Finding[], summary: RunSummary, options: CardOptions): Promise<string[]> {
  const cardsDir = path.join(runDir, "cards");
  mkdirSync(cardsDir, { recursive: true });
  const browser = await launchBrowser("chromium");
  const written: string[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 675 }, deviceScaleFactor: 2 });
    for (const finding of findings) {
      let dataUri: string | undefined;
      const shot = finding.evidence.screenshot ? path.join(runDir, finding.evidence.screenshot) : undefined;
      if (shot && existsSync(shot)) dataUri = `data:image/png;base64,${readFileSync(shot).toString("base64")}`;
      await page.setContent(renderCardHtml(finding, summary, dataUri, options), { waitUntil: "load" });
      const file = path.join(cardsDir, `${finding.id}.png`);
      await page.screenshot({ path: file, type: "png" });
      written.push(file);
    }
  } finally {
    await browser.close();
  }
  return written;
}
