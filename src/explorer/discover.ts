import type { Locator as PwLocator, Page } from "playwright";
import type { FormField, FormRecord, InputTarget, Interactive, Locator, SelectControl } from "../core/types.js";
import { canonicalUrl, inScope } from "../core/scope.js";

interface RawElement {
  role: string;
  name: string;
  css: string;
  href?: string;
  popup?: boolean;
  hover?: boolean;
  draggable?: boolean;
  dropLabel?: string;
  /** No ARIA role finds the element, as for a <summary>: its selector does. */
  byCss?: boolean;
}

interface RawTarget {
  name: string;
  dropLabel?: string;
  css: string;
  hover?: boolean;
  ownHover?: boolean;
  draggable?: boolean;
  acceptsDrop?: boolean;
  editable?: boolean;
  inputType?: string;
  file?: boolean;
}

interface RawField {
  name: string;
  type: string;
  label: string;
  required: boolean;
  css: string;
  labelStable: boolean;
}

interface RawForm {
  method: string;
  action: string;
  fields: RawField[];
  submit?: RawElement;
  /** The <summary> of the closed <details> the form sits in. */
  opener?: RawElement;
  search: boolean;
}

interface RawSelect {
  label: string;
  css: string;
  options: string[];
  labelStable: boolean;
}

interface RawAnchor {
  href: string;
  rawHref: string;
  name: string;
  /** Exact Playwright attribute or :text-is qualifier matching how `name` was read from the anchor. */
  nameQualifier?: string;
  css: string;
  visible: boolean;
}

interface RawPage {
  selects: RawSelect[];
  linkText: Record<string, string>;
  /** True when at least one anchor for the address is visible, false when all of them sit in closed menus or hidden blocks. */
  linkVisible: Record<string, boolean>;
  title: string;
  links: string[];
  anchors: RawAnchor[];
  buttons: RawElement[];
  forms: RawForm[];
  targets: RawTarget[];
  keys: boolean;
  /** What the page lists the probed element as. Empty without a probe. */
  listed: Listed[];
}

/** One way a list of the page shows an element: as a button, submit, field, select, target, or link, under a name. */
export interface Listed {
  kind: "button" | "submit" | "field" | "select" | "target" | "link";
  name: string;
  /** For a link: the anchor's resolved href URL. */
  href?: string;
  /** The name is the text typed into the element, as for a rich text editor, so it changes as the run types. */
  typed?: boolean;
  draggable?: boolean;
  dropLabel?: string;
}

/** One distinct (href, name) link on a page, keeping separate links that share an address under different labels. */
export interface AnchorItem {
  href: string;
  name: string;
  locator: Locator;
  visible: boolean;
}

export interface Discovery {
  selects: SelectControl[];
  linkText: Map<string, string>;
  linkVisible: Map<string, boolean>;
  title: string;
  links: string[];
  /** Distinct (href, name) links in page order, so body CTAs that share a header link's address stay visible to the agent. */
  anchors?: AnchorItem[];
  buttons: Interactive[];
  forms: FormRecord[];
  /** Elements to hover, drag, drop on, type into, or upload to, beyond buttons, links, and fields. */
  targets: InputTarget[];
  /** The page listens for keys on the document, as keyboard shortcuts do. */
  keys: boolean;
}

/** The most input targets one page lists. */
export const MAX_TARGETS = 30;

/**
 * Reads the page. With `probe`, an element of the page, it also says what it lists that element
 * as, so that a name read later is read the same way as the name in the list.
 */
function scrapePage(probe?: Element | null): RawPage {
  const listed: Listed[] = [];
  const cssPath = (el: Element): string => {
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) return `#${el.id}`;
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node !== document.body && parts.length < 6) {
      const parent: Element | null = node.parentElement;
      let part = node.tagName.toLowerCase();
      if (parent) {
        const siblings = Array.from(parent.children).filter((child) => child.tagName === node!.tagName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(" > ");
  };
  const text = (el: Element): string =>
    (
      el.getAttribute("aria-label") ||
      (el as HTMLInputElement).value ||
      el.textContent ||
      el.getAttribute("title") ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
  const visible = (el: Element): boolean => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };

  // Event types each element listens for, from the listener script BreakMyApp adds to every page, and on* handlers.
  const tracked = (globalThis as unknown as { __breakmyappListeners?: (target: EventTarget) => string[] }).__breakmyappListeners;
  const listens = (target: EventTarget, types: string[]): boolean => {
    const known = tracked ? tracked(target) : [];
    return types.some((type) => known.includes(type) || typeof (target as unknown as Record<string, unknown>)[`on${type}`] === "function");
  };
  const HOVER = ["mouseenter", "mouseover", "pointerenter", "pointerover"];
  const DROP = ["drop", "dragover", "dragenter"];
  const KEYS = ["keydown", "keyup", "keypress"];
  const INTERACTIVE = "a[href], button, input, select, textarea, [role=button], summary, label, option";
  const simpleId = (id: string) => /^[A-Za-z][\w-]*$/.test(id);
  /** The tag, up to two classes, and one short data attribute of an element, as a selector. */
  const selectorPart = (el: Element): string => {
    const classes = Array.from(el.classList)
      .filter((name) => simpleId(name))
      .slice(0, 2)
      .map((name) => `.${name}`)
      .join("");
    const data = Array.from(el.attributes)
      .filter((attribute) => attribute.name.startsWith("data-") && /^[\w .:-]{1,40}$/.test(attribute.value))
      .slice(0, 1)
      .map((attribute) => `[${attribute.name}="${attribute.value}"]`)
      .join("");
    return `${el.tagName.toLowerCase()}${classes}${data}`;
  };
  /**
   * A selector that a person can read, whose first visible match is this element: its own part, then
   * qualified by an ancestor with a data attribute, such as the list item it sits in. The structural path otherwise.
   */
  const targetSelector = (el: Element): string => {
    if (el.id && simpleId(el.id)) return `#${el.id}`;
    const anchor = el.parentElement?.closest("[id]");
    const prefix = anchor && simpleId(anchor.id) ? `#${anchor.id} ` : "";
    const own = selectorPart(el);
    const candidates = [`${prefix}${own}`];
    for (let node = el.parentElement, depth = 0; node && node !== anchor && depth < 3; node = node.parentElement, depth += 1) {
      if (Array.from(node.attributes).some((attribute) => attribute.name.startsWith("data-"))) candidates.push(`${prefix}${selectorPart(node)} ${own}`);
    }
    for (const selector of candidates) {
      try {
        if (Array.from(document.querySelectorAll(selector)).find(visible) === el) return selector;
      } catch {
        // try the next one
      }
    }
    return cssPath(el);
  };
  /** The words of an element, with a space between the texts of its children, as a user reads them. */
  const words = (el: Element): string => {
    const label = el.getAttribute("aria-label");
    if (label) return label.replace(/\s+/g, " ").trim().slice(0, 60);
    const parts: string[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node && parts.join(" ").length < 60; node = walker.nextNode()) {
      const part = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (part) parts.push(part);
    }
    return parts.join(" ").slice(0, 60);
  };
  const NESTED_DROP_CHILD =
    "button, a, input, select, textarea, summary, [role=button], [role=link], [role=menuitem], [role=tab], [draggable=true]";
  const isDraggableEl = (el: Element): boolean => el.getAttribute("draggable") === "true";
  /** The element's own label for drop-target policy, combining own text and attributes while leaving out nested controls and draggable items. */
  const ownDropLabel = (el: Element): string => {
    const parts: string[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        let cur: Element | null = node.parentElement;
        while (cur && cur !== el) {
          if (cur.matches(NESTED_DROP_CHILD)) return NodeFilter.FILTER_REJECT;
          cur = cur.parentElement;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let node = walker.nextNode(); node && parts.join(" ").length < 80; node = walker.nextNode()) {
      const part = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (part) parts.push(part);
    }
    const labels = [
      el.getAttribute("aria-label") ?? "",
      el.tagName === "INPUT" ? (el as HTMLInputElement).value : "",
      parts.join(" "),
      el.getAttribute("title") ?? "",
    ]
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    return labels.join(" ").slice(0, 160);
  };
  const targets = new Map<Element, RawTarget>();
  const addTarget = (el: Element, mark: Partial<RawTarget>) => {
    const existing = targets.get(el);
    if (existing) return Object.assign(existing, mark);
    if (targets.size >= 30) return;
    targets.set(el, { name: words(el) || el.tagName.toLowerCase(), dropLabel: ownDropLabel(el), css: targetSelector(el), ...mark });
  };
  const all = Array.from(document.querySelectorAll("body *"));
  // Hover: an element with its own handler, or the items of a list whose handler serves them all, one of each kind.
  for (const el of all) {
    if (!listens(el, HOVER) || !visible(el) || el.matches(INTERACTIVE)) continue;
    const small = el.querySelectorAll("*").length <= 3 && text(el).length <= 60;
    if (small) {
      addTarget(el, { hover: true, ownHover: true });
      continue;
    }
    const items: Array<{ el: Element; part: string; label: string }> = [];
    for (const item of Array.from(el.querySelectorAll("*"))) {
      if (item.childElementCount > 0 || item.matches(INTERACTIVE) || item.closest(INTERACTIVE) || !visible(item)) continue;
      const label = text(item);
      if (!label || label.length > 40) continue;
      const part = selectorPart(item);
      items.push({ el: item, part, label });
    }
    const pickedParts = new Set<string>();
    const pickedKeys = new Set<string>();
    let added = 0;
    // Pass 1: one representative per selectorPart (tag, classes, and data-* variant) so distinct
    // badge variants are not crowded out by row titles and dates.
    for (const item of items) {
      if (added >= 6) break;
      if (pickedParts.has(item.part)) continue;
      pickedParts.add(item.part);
      pickedKeys.add(`${item.part}|${item.label}`);
      addTarget(item.el, { hover: true });
      added += 1;
    }
    // Pass 2: if slots remain, round-robin extra distinct labels per selectorPart (at most
    // two extra per part) so badges sharing a class or constant data-* attribute still get sampled without one column taking all slots.
    if (added < 6) {
      const extras = new Map<string, Array<{ el: Element; key: string }>>();
      for (const item of items) {
        const key = `${item.part}|${item.label}`;
        if (pickedKeys.has(key)) continue;
        pickedKeys.add(key);
        const list = extras.get(item.part) ?? [];
        if (list.length < 2) {
          list.push({ el: item.el, key });
          extras.set(item.part, list);
        }
      }
      const groups = Array.from(extras.values());
      for (let round = 0; added < 6 && groups.some((group) => round < group.length); round += 1) {
        for (const group of groups) {
          if (added >= 6) break;
          const next = group[round];
          if (!next) continue;
          addTarget(next.el, { hover: true });
          added += 1;
        }
      }
    }
  }
  // Drag and drop: draggable items, and the elements that take a drop, with their items.
  const dropZone = (el: Element): boolean => {
    for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) if (listens(node, DROP)) return true;
    return false;
  };
  for (const el of Array.from(document.querySelectorAll("[draggable=true]")).slice(0, 10)) {
    if (visible(el)) addTarget(el, { draggable: true, acceptsDrop: dropZone(el) });
  }
  for (const el of all) {
    if (listens(el, DROP) && visible(el) && !el.matches("input[type=file]")) addTarget(el, { acceptsDrop: true });
  }
  const normLabel = (raw: string | null | undefined): string => (raw ?? "").replace(/\s+/g, " ").trim();
  /** Text of a <label> without the text of `control` itself or any nested <select> or <textarea>. */
  const ownLabelText = (labelEl: Element, control: Element): string => {
    const parts: string[] = [];
    const walker = document.createTreeWalker(labelEl, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        control.contains(node) || node.parentElement?.closest("select, textarea") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const part = normLabel(node.textContent);
      if (part) parts.push(part);
    }
    return parts.join(" ").slice(0, 80);
  };
  const labelledByElements = (control: Element): HTMLElement[] =>
    (control.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => (id ? document.getElementById(id) : null))
      .filter((el): el is HTMLElement => el !== null);
  /** False when filling or changing `control` mutates the text of its own label (<select> or <textarea> inside its label). */
  const isLabelStable = (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): boolean => {
    if (control.tagName === "INPUT") return true;
    const refs = labelledByElements(control);
    if (refs.length > 0) return !refs.some((ref) => ref.contains(control));
    if (normLabel(control.getAttribute("aria-label"))) return true;
    return !Array.from(control.labels ?? []).some((labelEl) => labelEl.contains(control));
  };
  const displayLabel = (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, fallback: string): string => {
    for (const ref of labelledByElements(control)) {
      const textValue = ownLabelText(ref, control);
      if (textValue) return textValue;
    }
    const aria = normLabel(control.getAttribute("aria-label")).slice(0, 80);
    if (aria) return aria;
    const associated = control.labels?.[0];
    if (associated) {
      const textValue = ownLabelText(associated, control);
      if (textValue) return textValue;
    }
    const wrapping = control.closest("label");
    if (wrapping) {
      const textValue = ownLabelText(wrapping, control);
      if (textValue) return textValue;
    }
    const placeholder = normLabel(control.getAttribute("placeholder")).slice(0, 80);
    if (placeholder) return placeholder;
    return control.getAttribute("name") || control.id || fallback;
  };

  // Text fields outside a form, such as a search box in the header, and rich text editors.
  const textInputs = "input:not([type]), input[type=text], input[type=search], input[type=email], input[type=number], input[type=url], input[type=tel], textarea";
  for (const el of Array.from(document.querySelectorAll(textInputs)).slice(0, 10)) {
    if (!el.closest("form") && visible(el) && !(el as HTMLInputElement).disabled && !(el as HTMLInputElement).readOnly) {
      const inputType = el.tagName === "INPUT" ? ((el as HTMLInputElement).getAttribute("type") || "text").toLowerCase() : undefined;
      addTarget(el, {
        editable: true,
        name: displayLabel(el as HTMLInputElement | HTMLTextAreaElement, "text field"),
        ...(inputType ? { inputType } : {}),
      });
    }
  }
  for (const el of Array.from(document.querySelectorAll("[contenteditable]:not([contenteditable=false])")).slice(0, 5)) {
    if (visible(el) && !el.parentElement?.closest("[contenteditable]:not([contenteditable=false])")) addTarget(el, { editable: true });
  }
  // A file input outside a form; one in a form is a field of that form. Often hidden behind a styled label.
  for (const el of Array.from(document.querySelectorAll("input[type=file]"))) {
    if (!el.closest("form") && !(el as HTMLInputElement).disabled) addTarget(el, { file: true });
  }
  const keys = [window, document, document.body].some((target) => target && listens(target, KEYS));

  const links = new Set<string>();
  const linkText: Record<string, string> = {};
  const linkVisible: Record<string, boolean> = {};
  const anchors = new Map<string, RawAnchor>();
  for (const anchor of Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    const href = anchor.getAttribute("href") ?? "";
    // "#top" points inside the page. "#/projects" is a view of a single-page app, and a link like any other.
    if (/^(mailto:|tel:|javascript:)/i.test(href) || (href.startsWith("#") && !/^#!?\//.test(href))) continue;
    if (anchor.getAttribute("download") !== null) continue;
    const label = text(anchor);
    const shown = visible(anchor);
    const aria = anchor.getAttribute("aria-label");
    const ownText = (anchor.textContent ?? "").replace(/\s+/g, " ").trim();
    const titleAttr = anchor.getAttribute("title");
    const nameQualifier = aria
      ? `[aria-label=${JSON.stringify(aria)}]`
      : ownText
        ? `:text-is(${JSON.stringify(ownText)})`
        : titleAttr
          ? `[title=${JSON.stringify(titleAttr)}]`
          : undefined;
    if (anchor === probe) listed.push({ kind: "link", name: label, href: anchor.href });
    links.add(anchor.href);
    if (!linkText[anchor.href]) linkText[anchor.href] = label;
    linkVisible[anchor.href] = linkVisible[anchor.href] || shown;
    const key = `${anchor.href}\0${label}`;
    const existing = anchors.get(key);
    if (!existing) {
      anchors.set(key, { href: anchor.href, rawHref: href, name: label, ...(nameQualifier ? { nameQualifier } : {}), css: cssPath(anchor), visible: shown });
    } else if (!existing.visible && shown) {
      existing.visible = true;
      existing.rawHref = href;
      existing.nameQualifier = nameQualifier;
      existing.css = cssPath(anchor);
    }
  }

  const buttons: RawElement[] = [];
  const buttonSelector =
    "button, [role=button], input[type=button], input[type=reset], a:not([href]), a[href^='#'], a[href^='javascript:'], summary, [role=tab], [role=menuitem]";
  for (const el of Array.from(document.querySelectorAll(buttonSelector))) {
    if (!visible(el)) continue;
    if ((el as HTMLButtonElement).disabled) continue;
    if (el.tagName === "A" && /^#!?\//.test(el.getAttribute("href") ?? "")) continue;
    if (el.closest("form") && (el.getAttribute("type") ?? (el.tagName === "BUTTON" ? "submit" : "")) === "submit") continue;
    const name = text(el);
    if (!name) continue;
    const role = el.getAttribute("role") || (el.tagName === "BUTTON" || el.tagName === "INPUT" ? "button" : el.tagName === "A" ? "link" : el.tagName === "SUMMARY" ? "button" : "button");
    const haspopup = (el.getAttribute("aria-haspopup") ?? "false").toLowerCase();
    const controlled = el.getAttribute("aria-controls");
    const controlsHidden = controlled ? document.getElementById(controlled.split(/\s+/)[0] ?? "") : null;
    const popup =
      (haspopup !== "false" && haspopup !== "") ||
      (el.hasAttribute("aria-expanded") && el.hasAttribute("aria-controls")) ||
      (controlsHidden !== null && !visible(controlsHidden));
    const dropLabel = ownDropLabel(el);
    const draggable = isDraggableEl(el);
    if (el === probe) listed.push({ kind: "button", name, dropLabel, ...(draggable ? { draggable: true } : {}) });
    buttons.push({
      role,
      name,
      dropLabel,
      css: cssPath(el),
      ...(popup ? { popup } : {}),
      ...(listens(el, HOVER) ? { hover: true } : {}),
      ...(draggable ? { draggable: true } : {}),
      ...(el.tagName === "SUMMARY" ? { byCss: true } : {}),
    });
  }

  // A checkbox or a switch outside a form acts when it is clicked, as the done box of a task does.
  // A list has one per row: the first few show whether it works.
  let toggles = 0;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("input[type=checkbox], [role=checkbox], [role=switch]"))) {
    if (toggles >= 3) break;
    if (el.closest("form") || !visible(el) || (el as HTMLInputElement).disabled || el.getAttribute("aria-disabled") === "true") continue;
    const labelled = labelledByElements(el).map((ref) => ownLabelText(ref, el)).filter(Boolean).join(" ").slice(0, 80);
    const aria = normLabel(el.getAttribute("aria-label")).slice(0, 80);
    const htmlLabels =
      el instanceof HTMLInputElement && el.labels?.length
        ? Array.from(el.labels).map((labelEl) => ownLabelText(labelEl, el)).filter(Boolean).join(" ").slice(0, 80)
        : (() => {
            const labelEl = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : el.closest("label");
            return labelEl ? ownLabelText(labelEl, el) : "";
          })();
    const wrapping = !htmlLabels && el.closest("label") ? ownLabelText(el.closest("label")!, el) : "";
    const name = normLabel(labelled || aria || htmlLabels || wrapping || (el.tagName === "INPUT" ? "" : el.textContent)).slice(0, 80);
    if (!name) continue;
    toggles += 1;
    if (el === probe) listed.push({ kind: "button", name });
    buttons.push({ role: el.getAttribute("role") || "checkbox", name, css: cssPath(el) });
  }

  const forms: RawForm[] = [];
  for (const form of Array.from(document.querySelectorAll("form"))) {
    // A form in a closed <details> shows once its summary is clicked. Engines differ on whether its
    // boxes have a size while it is closed, so the summary decides whether it counts.
    const closed = form.closest("details:not([open])");
    const summary = closed ? Array.from(closed.children).find((child) => child.tagName === "SUMMARY") : undefined;
    if (closed ? !(summary && visible(summary)) : !visible(form)) continue;
    const fields: RawField[] = [];
    const controls = Array.from(form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select"));
    for (const control of controls) {
      const type = control.tagName === "INPUT" ? (control.getAttribute("type") || "text").toLowerCase() : control.tagName.toLowerCase();
      if (["hidden", "submit", "button", "reset", "image"].includes(type)) continue;
      // A file input is often hidden behind a styled label. It is a field all the same.
      if (type !== "file" && !closed && !visible(control)) continue;
      // A disabled or read-only field takes no input: the rest of the form is still worth filling.
      if (control.disabled || (control as HTMLInputElement).readOnly === true) continue;
      const label = displayLabel(control, type);
      if (control === probe) listed.push({ kind: "field", name: label });
      fields.push({
        name: control.getAttribute("name") || control.id || label || type,
        type,
        label,
        required: control.hasAttribute("required"),
        css: cssPath(control),
        labelStable: isLabelStable(control),
      });
    }
    const submitEl =
      form.querySelector("button[type=submit], input[type=submit]") ||
      Array.from(form.querySelectorAll("button")).find((b) => !b.getAttribute("type") || b.getAttribute("type") === "submit") ||
      null;
    const search =
      (form.getAttribute("role") || "").toLowerCase() === "search" ||
      controls.some((c) => (c.getAttribute("type") || "").toLowerCase() === "search" || /^(q|query|search|s)$/i.test(c.getAttribute("name") || ""));
    if (submitEl && submitEl === probe) listed.push({ kind: "submit", name: text(submitEl) || "Submit" });
    forms.push({
      method: (form.getAttribute("method") || "get").toLowerCase(),
      action: (form as HTMLFormElement).action || location.href,
      fields,
      submit: submitEl ? { role: "button", name: text(submitEl) || "Submit", css: cssPath(submitEl) } : undefined,
      ...(summary ? { opener: { role: "button", name: text(summary) || "Details", css: cssPath(summary) } } : {}),
      search,
    });
  }

  const selects: RawSelect[] = [];
  for (const select of Array.from(document.querySelectorAll<HTMLSelectElement>("select"))) {
    if (select.closest("form") || !visible(select) || select.disabled) continue;
    const label = displayLabel(select, "select");
    const options = Array.from(select.options).filter((o) => !o.disabled && o.value !== "").map((o) => (o.textContent ?? "").replace(/\s+/g, " ").trim() || o.value);
    if (options.length < 2) continue;
    if (select === probe) listed.push({ kind: "select", name: label });
    selects.push({ label, css: cssPath(select), options: options.slice(0, 5), labelStable: isLabelStable(select) });
  }

  const target = probe ? targets.get(probe) : undefined;
  if (target) {
    listed.push({
      kind: "target",
      name: target.name,
      ...(target.dropLabel !== undefined ? { dropLabel: target.dropLabel } : {}),
      ...(target.draggable ? { draggable: true } : {}),
      ...(probe?.hasAttribute("contenteditable") ? { typed: true } : {}),
    });
  }

  return { title: document.title, links: Array.from(links), anchors: Array.from(anchors.values()), buttons, forms, selects, linkText, linkVisible, targets: Array.from(targets.values()), keys, listed };
}

/**
 * What a list of the page, read now, shows this element as: one entry for each kind it is listed
 * as, and none when the list leaves it out, as it does a disabled button. Undefined when the
 * element is not on the page or the page cannot be read.
 */
export async function listedAs(element: PwLocator): Promise<Listed[] | undefined> {
  try {
    if ((await element.count()) === 0) return undefined;
    return (await element.evaluate(scrapePage, undefined, { timeout: 2_000 })).listed;
  } catch {
    return undefined;
  }
}

/** A selector for the anchors that point at this address, written relative or absolute. */
export function linkSelector(href: string): string {
  return scopedLinkSelector("a", href);
}

/** Qualifies an anchor CSS selector with its href attribute (and optional name qualifier) so DOM shifts cannot retarget it to another link. */
function scopedLinkSelector(base: string, href: string, rawHref?: string, nameQualifier = ""): string {
  const escape = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const values = new Set<string>();
  try {
    const url = new URL(href);
    values.add(url.href);
    values.add(url.pathname + url.search + url.hash);
  } catch {
    values.add(href);
  }
  if (rawHref) values.add(rawHref);
  return Array.from(values, (value) => `${base}[href="${escape(value)}"]${nameQualifier}`).join(", ");
}

export async function discover(page: Page, origin: string): Promise<Discovery> {
  const raw = await page
    .evaluate(scrapePage, null)
    .catch((): RawPage => ({ title: "", links: [], anchors: [], buttons: [], forms: [], selects: [], linkText: {}, linkVisible: {}, targets: [], keys: false, listed: [] }));
  const seenNames = new Map<string, number>();
  for (const button of raw.buttons) {
    const key = `${button.role}:${button.name}`;
    seenNames.set(key, (seenNames.get(key) ?? 0) + 1);
  }
  const duplicates = new Set([...seenNames.entries()].filter(([, count]) => count > 1).map(([key]) => key));
  const resolveRoleLocator = async (el: RawElement): Promise<Locator> => {
    if (el.name && !el.byCss && !duplicates.has(`${el.role}:${el.name}`)) {
      const matches = await page
        .getByRole(el.role as Parameters<Page["getByRole"]>[0], { name: el.name, exact: true })
        .evaluateAll((els, selector) => els.length === 1 && els[0] === document.querySelector(selector), el.css)
        .catch(() => false);
      if (matches) return { role: el.role, name: el.name };
    }
    return { css: el.css, role: el.role, name: el.name };
  };

  const links = [...new Set(raw.links.filter((href) => inScope(href, origin)).map((href) => canonicalUrl(href)))];
  const buttons: Interactive[] = await Promise.all(
    raw.buttons.map(async (button) => ({
      role: button.role,
      name: button.name,
      locator: await resolveRoleLocator(button),
      ...(button.popup ? { popup: true } : {}),
      ...(button.hover ? { hover: true } : {}),
      ...(button.draggable ? { draggable: true } : {}),
      ...(button.dropLabel !== undefined ? { dropLabel: button.dropLabel } : {}),
    })),
  );
  const targets: InputTarget[] = raw.targets.slice(0, MAX_TARGETS).map(({ css, ...marks }) => ({ ...marks, locator: { css } }));
  const resolveFieldLocator = async (css: string, label: string, stable: boolean): Promise<Locator> => {
    if (!label || !stable) return { css };
    const matches = await page
      .getByLabel(label, { exact: true })
      .evaluateAll((els, selector) => els.length === 1 && els[0] === document.querySelector(selector), css)
      .catch(() => false);
    return matches ? { label } : { css };
  };
  const forms: FormRecord[] = await Promise.all(
    raw.forms.map(async (form, index): Promise<FormRecord> => ({
      index,
      method: form.method,
      action: form.action,
      fields: await Promise.all(
        form.fields.map(
          async (field): Promise<FormField> => ({
            name: field.name,
            type: field.type,
            label: field.label,
            required: field.required,
            locator: await resolveFieldLocator(field.css, field.type !== "checkbox" && field.type !== "radio" ? field.label : "", field.labelStable),
          }),
        ),
      ),
      submitLocator: form.submit ? { css: form.submit.css, role: "button", name: form.submit.name } : undefined,
      ...(form.opener ? { opener: { css: form.opener.css, role: "button", name: form.opener.name } } : {}),
      stateChanging: form.method === "post" && !form.search,
    })),
  );

  const selects: SelectControl[] = await Promise.all(
    raw.selects.map(async (select): Promise<SelectControl> => ({
      label: select.label,
      locator: await resolveFieldLocator(select.css, select.label, select.labelStable),
      options: select.options,
    })),
  );

  const linkText = new Map<string, string>();
  for (const [href, label] of Object.entries(raw.linkText)) {
    try {
      linkText.set(canonicalUrl(href), label);
    } catch {
      // ignore unparsable hrefs
    }
  }
  const linkVisible = new Map<string, boolean>();
  for (const [href, shown] of Object.entries(raw.linkVisible)) {
    try {
      const key = canonicalUrl(href);
      linkVisible.set(key, (linkVisible.get(key) ?? false) || shown);
    } catch {
      // ignore unparsable hrefs
    }
  }

  const dedupedAnchors = new Map<string, RawAnchor>();
  for (const anchor of raw.anchors) {
    if (!inScope(anchor.href, origin)) continue;
    const href = canonicalUrl(anchor.href);
    const key = `${href}\0${anchor.name}`;
    const existing = dedupedAnchors.get(key);
    if (!existing) dedupedAnchors.set(key, { ...anchor, href });
    else if (!existing.visible && anchor.visible) {
      existing.visible = true;
      existing.rawHref = anchor.rawHref;
      existing.nameQualifier = anchor.nameQualifier;
      existing.css = anchor.css;
    }
  }
  const anchorList = Array.from(dedupedAnchors.values());
  const hrefCounts = new Map<string, number>();
  const linkNameCounts = new Map<string, number>();
  for (const anchor of anchorList) {
    hrefCounts.set(anchor.href, (hrefCounts.get(anchor.href) ?? 0) + 1);
    if (anchor.name) linkNameCounts.set(anchor.name, (linkNameCounts.get(anchor.name) ?? 0) + 1);
  }
  const anchors: AnchorItem[] = await Promise.all(
    anchorList.map(async (anchor): Promise<AnchorItem> => {
      const sharedHref = (hrefCounts.get(anchor.href) ?? 0) > 1;
      if (!sharedHref) {
        const css = linkSelector(anchor.href);
        const locator: Locator = anchor.name ? { css, role: "link", name: anchor.name } : { css };
        return { href: anchor.href, name: anchor.name, locator, visible: anchor.visible };
      }
      if (anchor.name && anchor.visible && (linkNameCounts.get(anchor.name) ?? 0) === 1) {
        const matches = await page
          .getByRole("link", { name: anchor.name, exact: true })
          .evaluateAll((els, selector) => els.length === 1 && els[0] === document.querySelector(selector), anchor.css)
          .catch(() => false);
        if (matches) return { href: anchor.href, name: anchor.name, locator: { role: "link", name: anchor.name }, visible: anchor.visible };
      }
      const css = scopedLinkSelector(anchor.css, anchor.href, anchor.rawHref, anchor.nameQualifier ?? "");
      // Omit role and name here because the link name is not unique; a shifted positional selector
      // must fail rather than fall back to getByRole("link", { name }).first() on another anchor.
      return { href: anchor.href, name: anchor.name, locator: { css }, visible: anchor.visible };
    }),
  );

  return { title: raw.title, links, anchors, buttons, forms, selects, linkText, linkVisible, targets, keys: raw.keys };
}
