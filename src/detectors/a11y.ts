import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "playwright";
import { routePath, routePattern } from "../core/scope.js";
import type { A11yViolation, Viewport } from "../core/types.js";

const require = createRequire(import.meta.url);
let axeSource: string | undefined;

/** Sampled elements kept per rule entry in `accessibility`. */
export const MAX_A11Y_NODES = 5;

function source(): string {
  if (!axeSource) axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
  return axeSource;
}

interface AxeNode {
  target: string[];
  html: string;
  failureSummary?: string;
}

interface AxeViolation {
  id: string;
  impact?: string;
  description: string;
  help: string;
  helpUrl: string;
  nodes: AxeNode[];
}

/**
 * Run axe-core in the page and return its violations, or undefined when axe-core fails to run.
 * Loads axe-core with page.evaluate rather than an inline script tag so strict Content Security
 * Policy headers do not block it or log CSP console errors.
 */
export async function detectA11y(
  page: Page,
  pageUrl: string,
  viewport: Viewport,
  onError?: (message: string) => void,
): Promise<A11yViolation[] | undefined> {
  try {
    const present = await page.evaluate(() => typeof (window as unknown as { axe?: unknown }).axe !== "undefined");
    if (!present) await page.evaluate(source());
    const results = (await page.evaluate(async () => {
      const axe = (window as unknown as { axe: { run: (ctx: Document, opts: unknown) => Promise<{ violations: unknown[] }> } }).axe;
      const run = await axe.run(document, { resultTypes: ["violations"], runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
      return run.violations;
    })) as AxeViolation[];
    return results.map((violation) => ({
      id: "",
      rule: violation.id,
      impact: (violation.impact ?? "minor") as A11yViolation["impact"],
      description: violation.description,
      help: violation.help,
      helpUrl: violation.helpUrl,
      url: pageUrl,
      route: routePattern(pageUrl),
      viewport,
      nodes: violation.nodes.slice(0, MAX_A11Y_NODES).map((node) => ({
        target: node.target.join(" "),
        html: node.html.slice(0, 300),
        failure: (node.failureSummary ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
      })),
    }));
  } catch (error) {
    if (!page.isClosed()) {
      const detail = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
      onError?.(`accessibility check failed on ${routePath(pageUrl)} (${viewport}): ${detail}`);
    }
    return undefined;
  }
}
