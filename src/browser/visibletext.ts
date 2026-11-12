import type { Frame, Page } from "playwright";

/**
 * The text a user can see in the document, like `innerText` but without visually hidden elements.
 * `innerText` keeps screen-reader-only labels (a 1-pixel box with clipped overflow), so a check for
 * text "on the page" matched words that no one sees. With `withFields`, the title comes first and
 * the values of the fields last, as the visible-text check reads them; passwords stay out.
 *
 * This is JavaScript source, not a compiled function: the live verifier, `breakmyapp verify`, the
 * agent, and the exported Playwright test all run this same text. A function's `toString()` would
 * depend on the build tool, and esbuild adds `__name(...)` calls that do not exist in the page.
 */
export const VISIBLE_TEXT_SOURCE = String.raw`function visibleText(withFields) {
  const boxHidden = new Map();
  // An element hides its text when it has no box, or when it clips everything to a box of one pixel or less.
  function hiddenBox(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    const known = boxHidden.get(el);
    if (known !== undefined) return known;
    // The options of a closed select have no box of their own, yet their labels show: the select decides.
    if (el.tagName === "OPTION" || el.tagName === "OPTGROUP") return hiddenBox(el.parentElement);
    const style = getComputedStyle(el);
    // Text in these elements never renders, and the content of a closed <details> has no box to show.
    let hidden = style.display === "none" || ["NOSCRIPT", "SCRIPT", "STYLE", "TEMPLATE"].includes(el.tagName);
    // SVG content in <defs> and similar elements is never drawn where it is; it shows only through a <use> copy or a reference.
    if (el.namespaceURI === "http://www.w3.org/2000/svg" && ["defs", "symbol", "clipPath", "mask", "pattern", "marker"].includes(el.tagName)) hidden = true;
    if (!hidden && style.display !== "contents" && typeof el.checkVisibility === "function") hidden = !el.checkVisibility();
    if (!hidden && style.display !== "contents") {
      const rect = el.getBoundingClientRect();
      const clips = style.overflow !== "visible" || style.clip !== "auto";
      hidden = style.clip === "rect(0px, 0px, 0px, 0px)" || style.clipPath === "inset(50%)" || (clips && (rect.width <= 1 || rect.height <= 1));
    }
    hidden = hidden || hiddenBox(el.parentElement);
    boxHidden.set(el, hidden);
    return hidden;
  }
  // The block a text node belongs to starts a new line. Cells of one table row share the row's line.
  function blockOf(el) {
    let current = el;
    let cell;
    while (current && current !== document.body) {
      const display = getComputedStyle(current).display;
      if (display === "table-cell") cell = cell || current;
      else if (!display.startsWith("inline") && display !== "contents") return { block: current, cell: cell };
      current = current.parentElement;
    }
    return { block: document.body, cell: cell };
  }
  function transform(text, how) {
    if (how === "uppercase") return text.toUpperCase();
    if (how === "lowercase") return text.toLowerCase();
    if (how === "capitalize") return text.replace(/(^|\s)(\S)/g, function (_match, space, first) { return space + first.toUpperCase(); });
    return text;
  }

  const lines = [];
  let line = "";
  let block;
  let cell;
  if (document.body) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      const raw = node.textContent || "";
      if (!parent || !raw) continue;
      // visibility is inherited, so the parent's computed value already says whether this text shows.
      const style = getComputedStyle(parent);
      if (style.visibility === "hidden" || style.visibility === "collapse" || hiddenBox(parent)) continue;
      const pre = style.whiteSpace.startsWith("pre");
      const where = blockOf(parent);
      // White space alone between two blocks shows nothing.
      if (!raw.trim() && where.block !== block && !pre) continue;
      if (block && where.block !== block) {
        lines.push(line);
        line = "";
      } else if (cell && where.cell && where.cell !== cell) {
        line = line.replace(/ +$/, "") + "\t";
      }
      block = where.block;
      cell = where.cell;
      const shown = transform(raw, style.textTransform);
      // Outside preformatted text, a run of white space shows as one space, also across two text nodes.
      if (pre) line += shown;
      else line += shown.replace(/\s+/g, " ").replace(/^ /, line === "" || /[ \t]$/.test(line) ? "" : " ");
    }
  }
  lines.push(line);
  const text = lines.map(function (each) { return each.replace(/^ +| +$/g, ""); }).filter(Boolean).join("\n");
  if (!withFields) return text;
  const values = Array.from(document.querySelectorAll("input, textarea, select"))
    .filter(function (el) { return ["password", "hidden"].indexOf(el.getAttribute("type") || "") === -1; })
    .map(function (el) { return el.value; });
  return [document.title, text].concat(values).join("\n");
}`;

/** The visible text of one page or frame. See VISIBLE_TEXT_SOURCE. */
export function readVisibleText(target: Page | Frame, withFields: boolean): Promise<string> {
  return target.evaluate(`(${VISIBLE_TEXT_SOURCE})(${withFields})`) as Promise<string>;
}
