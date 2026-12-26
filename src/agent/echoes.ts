/**
 * Where an edge-case value the agent typed shows up again: a greeting, a list row, a heading, the
 * saved field. The agent's tools report each new sighting with the action that caused it, so
 * checking a value costs no extra steps, and a sighting that differs from what was typed (an
 * apostrophe shown as &#39;) is plain to see.
 */
import type { Page } from "playwright";

/** A value fill_input typed from an edge-case variant, watched for where it shows up again. */
export interface WatchedValue {
  value: string;
  variant: string;
  field: string;
}

/** Text on the page that holds the run tag. */
export interface Sighting {
  /** Where on the page: an id, a landmark, or a field label. */
  where: string;
  text: string;
  /** True for a form field's value rather than displayed text. */
  field?: boolean;
}

export interface Echo {
  typed: string;
  where: string;
  shown: string;
  /** Set when the page shows something other than what was typed. */
  differs?: true;
}

const MAX_WATCHED = 4;
const MAX_SHOWN = 140;

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();
const letters = (text: string) => Array.from(text.normalize("NFKC").toLowerCase().matchAll(/\p{L}/gu), (match) => match[0]).join("");

/**
 * The letters just before the tag in a typed value, which survive escaping, rendering, and
 * re-encoding: "O'Brien bma-7f3a1c" gives "obrien", "<b>Bold bma-7f3a1c</b>" gives "bold".
 */
export function anchorOf(value: string, tag: string): string {
  const at = value.indexOf(tag);
  if (at < 0) return "";
  const before = value.slice(0, at).replace(/<[^>]*>/g, " ");
  const words = before.split(/\s+/).filter((word) => letters(word));
  return letters(words.at(-1) ?? "");
}

/** The tag token in `value`, including any `.N` repeat suffix (for example `"bma-7f3a1c.2"`). */
export function tagTokenOf(value: string, tag: string): string {
  const at = value.indexOf(tag);
  if (at < 0) return "";
  let end = at + tag.length;
  if (value[end] === ".") {
    let digits = end + 1;
    while (digits < value.length && value[digits]! >= "0" && value[digits]! <= "9") digits += 1;
    if (digits > end + 1) end = digits;
  }
  return value.slice(at, end);
}

function hasNumberSuffixAfter(text: string, index: number): boolean {
  return text[index] === "." && index + 1 < text.length && text[index + 1]! >= "0" && text[index + 1]! <= "9";
}

/** Whether a sighting shows this watched value, as typed or changed. */
function showsValue(text: string, watched: WatchedValue, tag: string): boolean {
  const anchor = anchorOf(watched.value, tag);
  const token = tagTokenOf(watched.value, tag);
  if (!anchor || !token) return false;
  let from = 0;
  for (let at = text.indexOf(token, from); at >= 0; at = text.indexOf(token, from)) {
    const after = at + token.length;
    if (!hasNumberSuffixAfter(text, after) && letters(text.slice(Math.max(0, at - 80), at)).endsWith(anchor)) return true;
    from = after;
  }
  return false;
}

function shorten(text: string, tag: string): string {
  if (text.length <= MAX_SHOWN) return text;
  const at = Math.max(0, text.indexOf(tag) - 60);
  return `${at > 0 ? "…" : ""}${text.slice(at, at + MAX_SHOWN)}…`;
}

/** Pairs sightings with the watched values they show. A field still holding exactly what was typed is not news. */
export function matchEchoes(sightings: Sighting[], watched: WatchedValue[], tag: string): Echo[] {
  const echoes: Echo[] = [];
  for (const sighting of sightings) {
    const text = collapse(sighting.text);
    for (const item of watched) {
      if (!showsValue(text, item, tag)) continue;
      const same = text.includes(collapse(item.value));
      if (same && sighting.field) continue;
      echoes.push({ typed: shorten(item.value, tag), where: sighting.where, shown: shorten(text, tag), ...(same ? {} : { differs: true as const }) });
      break;
    }
  }
  return echoes;
}

/** Keeps the most recent few edge-case values, and only ones that carry the tag to find them by. */
export function watchValue(list: WatchedValue[], next: WatchedValue, tag: string | undefined): WatchedValue[] {
  if (!tag || !anchorOf(next.value, tag)) return list;
  return [...list.filter((item) => item.value !== next.value), next].slice(-MAX_WATCHED);
}

/** Reads the visible text and field values on the page that hold the tag. */
export async function collectSightings(page: Page, tag: string): Promise<Sighting[]> {
  return page
    .evaluate((tag) => {
      const out: { where: string; text: string; field?: boolean }[] = [];
      const seen = new Set<Element>();
      const visible = (el: Element) => {
        const box = (el as HTMLElement).getBoundingClientRect?.();
        const style = getComputedStyle(el);
        return !!box && box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
      };
      const describe = (el: Element) => {
        const own = el.id ? `#${el.id}` : el.tagName.toLowerCase();
        const landmark = el.parentElement?.closest("header, nav, footer, aside, table, ul, ol, dl, [role=banner], [role=alert], [role=status], [role=dialog]");
        if (!landmark) return own;
        const name = landmark.id ? `#${landmark.id}` : (landmark.getAttribute("role") ?? landmark.tagName.toLowerCase());
        return `${own} in ${name}`;
      };
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode() && out.length < 12) {
        const node = walker.currentNode;
        if (!node.nodeValue?.includes(tag)) continue;
        let el = node.parentElement;
        if (!el || ["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA"].includes(el.tagName)) continue;
        // Climb out of anonymous inline wrappers such as <b> so the text includes what surrounds the value.
        const inline = new Set(["B", "I", "EM", "STRONG", "SPAN", "A", "CODE", "SMALL", "MARK", "U", "S", "SUP", "SUB"]);
        for (let up = 0; up < 2 && inline.has(el.tagName) && !el.id && el.parentElement && el.parentElement !== document.body; up++) el = el.parentElement;
        if (seen.has(el) || !visible(el)) continue;
        seen.add(el);
        out.push({ where: describe(el), text: (el as HTMLElement).innerText.slice(0, 600) });
      }
      for (const input of Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"))) {
        if (out.length >= 16) break;
        if (!input.value.includes(tag) || !visible(input)) continue;
        const label = (input.labels?.[0]?.innerText ?? input.getAttribute("aria-label") ?? input.name ?? "").trim();
        out.push({ where: `field "${label || input.id || input.name}"`, text: input.value.slice(0, 600), field: true });
      }
      return out;
    }, tag)
    .catch(() => []);
}
