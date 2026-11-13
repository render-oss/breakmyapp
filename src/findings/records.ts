import type { ReplayMemory } from "../browser/actions.js";
import type { BrowserAction } from "../core/types.js";
import { isRecordId, routeParts, sameRoute } from "../core/scope.js";

/**
 * The application numbers the records it creates, and a new account or a reset database gives the
 * record that the steps create another number than it had in the run. A step that opens the record
 * by its address, such as /projects/4, would open nothing in a replay.
 *
 * So the run records how it came to such an address: `via` on a navigate step is the link on the
 * page before it that pointed there, and `lands` on any other step is the address the step ended
 * on. A replay performs the same steps. When it ends on the same route with another number, it
 * knows where the record is this time, and uses that address in the steps and the checks that
 * follow. Every replay does this: the confirmation, `breakmyapp verify`, `breakmyapp replay`, and
 * the exported test.
 */

/**
 * What a replay learns from one step that ended on `actual` where the run had `recorded`: each
 * record's name and number in the run, with the same in the replay, as ["/projects/4", "/projects/9"].
 * Empty unless the two are the same route and differ only in numbers, so an address that changed
 * for another reason, such as a redirect to the login page, teaches nothing.
 */
export function recordPairs(recorded: string, actual: string): Array<[string, string]> {
  if (!sameRoute(recorded, actual)) return [];
  const from = routeParts(recorded);
  const to = routeParts(actual);
  // The number with the name before it: "4" alone could be any record's number.
  return from.flatMap((part, index): Array<[string, string]> => {
    const name = from[index - 1] ?? "";
    return part !== to[index] && index >= 2 && /[A-Za-z]/.test(name) ? [[`/${name}/${part}`, `/${name}/${to[index]}`]] : [];
  });
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces every key of `pairs` that is not the start of a longer number or name, in one pass. */
function swap(text: string, pairs: ReadonlyMap<string, string>): string {
  if (pairs.size === 0) return text;
  const keys = [...pairs.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp);
  return text.replace(new RegExp(`(?:${keys.join("|")})(?![\\w-])`, "g"), (found) => pairs.get(found) ?? found);
}

/** Replaces text in every string of a value. */
export function mapStrings<T>(value: T, replace: (text: string) => string): T {
  if (typeof value === "string") return replace(value) as T;
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, replace)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, replace)])) as T;
  return value;
}

/** Where the records of the run are in one replay. Empty until a step of the replay shows it. */
export class RecordAddresses implements ReplayMemory {
  private readonly there = new Map<string, string>();
  private readonly back = new Map<string, string>();

  /** True once the replay has opened a record at another address than the run did. */
  get changed(): boolean {
    return this.there.size > 0;
  }

  opened(recorded: string, actual: string): void {
    for (const [from, to] of recordPairs(recorded, actual)) {
      this.there.set(from, to);
      this.back.set(to, from);
    }
  }

  /** A text of the run with the addresses this replay has. */
  inReplay = (text: string): string => swap(text, this.there);

  /** A text of this replay with the addresses the run had. */
  inRun = (text: string): string => swap(text, this.back);

  /** The step with the addresses this replay has. What it types and how it is described stay. */
  step(step: BrowserAction): BrowserAction {
    if (!this.changed) return step;
    return {
      ...step,
      ...(step.url !== undefined ? { url: this.inReplay(step.url) } : {}),
      ...(step.lands !== undefined ? { lands: this.inReplay(step.lands) } : {}),
      ...(step.locator ? { locator: mapStrings(step.locator, this.inReplay) } : {}),
      ...(step.target ? { target: mapStrings(step.target, this.inReplay) } : {}),
    };
  }
}

/** The names with numbers that an address holds: what a replay may find at another number. */
function recordKeys(address: string): string[] {
  try {
    const parts = routeParts(address);
    return parts.flatMap((part, index) => (index >= 2 && isRecordId(part) && /[A-Za-z]/.test(parts[index - 1]!) ? [`/${parts[index - 1]}/${part}`] : []));
  } catch {
    return [];
  }
}

/**
 * The same for the exported Playwright test, as code. `header` declares `opened`, which learns from
 * where a step ended, `through`, which gives the address a navigate step opens, and `here`, which
 * puts what they learned in a text. `wrap` passes every string of a line of test code that holds a
 * record's address through `here`. Undefined when no step recorded how it came to a record.
 *
 * Keep the code in step with `recordPairs`, `swap`, and `addressToOpen` in browser/actions.ts.
 */
export function recordAddressCode(steps: BrowserAction[]): { header: string[]; wrap(line: string): string } | undefined {
  const addresses = steps.flatMap((step) => (step.kind === "navigate" ? (step.via && step.url ? [step.url] : []) : step.lands ? [step.lands] : []));
  if (addresses.length === 0) return undefined;
  const keys = [...new Set(addresses.flatMap(recordKeys))].map((key) => JSON.stringify(key).slice(1, -1));
  const header = [
    `// The application numbers the records it creates, and a new account or a reset database gives the record`,
    `// of these steps another number. Where a step ends on the same page with another number, the steps and`,
    `// checks after it use that number: \`here\` puts it in a text.`,
    `const moved = new Map<string, string>();`,
    `const here = (text: string) => {`,
    `  if (moved.size === 0) return text;`,
    `  const keys = [...moved.keys()].sort((a, b) => b.length - a.length).map((key) => key.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&"));`,
    `  return text.replace(new RegExp(\`(?:\${keys.join("|")})(?![\\\\w-])\`, "g"), (found) => moved.get(found) ?? found);`,
    `};`,
    `const isRecordId = (part: string) => /^\\d+$/.test(part) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part) || /^[0-9a-f]{16,}$/i.test(part);`,
    `const routeParts = (address: string) => {`,
    `  const url = new URL(address);`,
    `  const route = /^#!?\\//.test(url.hash) ? (url.hash.split("?")[0] ?? "") : "";`,
    `  return [url.origin, ...(url.pathname + route).replace(/\\/$/, "").split("/").slice(1)];`,
    `};`,
    `/** True when the step ended on the page the run ended on, whatever the numbers. Remembers the numbers that differ. */`,
    `function opened(recorded: string, actual: string): boolean {`,
    `  const from = routeParts(recorded);`,
    `  const to = routeParts(actual);`,
    `  if (from.length !== to.length || !from.every((part, index) => part === to[index] || (index > 0 && isRecordId(part) && isRecordId(to[index]!)))) return false;`,
    `  from.forEach((part, index) => {`,
    `    if (part !== to[index] && index >= 2 && /[A-Za-z]/.test(from[index - 1]!)) moved.set(\`/\${from[index - 1]}/\${part}\`, \`/\${from[index - 1]}/\${to[index]}\`);`,
    `  });`,
    `  return true;`,
    `}`,
    `/** The address to go to: the recorded one, or where the link that led to it points now, when no link on the page has the recorded address. */`,
    `async function through(page: Page, url: string, role: string, name: string): Promise<string> {`,
    `  const plain = (address: string) => routeParts(address).join("/") + new URL(address).search;`,
    `  const links = await page`,
    `    .locator("a[href]")`,
    `    .filter({ visible: true })`,
    `    .evaluateAll((anchors) => anchors.map((anchor) => ({ href: (anchor as HTMLAnchorElement).href, text: (anchor.getAttribute("aria-label") ?? anchor.textContent ?? "").replace(/\\s+/g, " ").trim() })));`,
    `  if (links.some((link) => plain(link.href) === plain(url))) return url;`,
    `  // By the link's text first, as the name was read in the run. A card's accessible name has spaces that its text has not.`,
    `  const byRole = page.getByRole(role as "link", { name, exact: true }).filter({ visible: true }).first();`,
    `  const href = links.find((link) => link.text === name)?.href ?? ((await byRole.count()) > 0 ? await byRole.evaluate((el) => (el as HTMLAnchorElement).href ?? "") : "");`,
    `  return href && plain(href) !== plain(url) && opened(url, href) ? href : url;`,
    `}`,
    ``,
  ];
  return {
    header,
    wrap(line) {
      if (line.trimStart().startsWith("//")) return line;
      // What a step types or answers a dialog with stays as recorded, as in BreakMyApp's own replay.
      const typed = line.search(/\.(?:fill|selectOption|press|accept)\(/);
      const code = typed < 0 ? line : line.slice(0, typed);
      return code.replace(/"(?:[^"\\]|\\.)*"/g, (literal) => (keys.some((key) => literal.includes(key)) ? `here(${literal})` : literal)) + line.slice(code.length);
    },
  };
}
