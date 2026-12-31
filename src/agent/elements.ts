import { routePath } from "../core/scope.js";
import type { Locator } from "../core/types.js";
import { linkSelector, type Discovery } from "../explorer/discover.js";
import { isSafeToClick, priorityOf, unsafeFormMessage } from "../explorer/priority.js";
import { KEEP_RECENT_TURNS } from "./provider.js";
import { fieldKind, formVariants, type FieldKind } from "./edgecases.js";

export { linkSelector, unsafeFormMessage };

export interface ElementRef {
  kind: "button" | "link" | "field" | "submit" | "select" | "target";
  name: string;
  locator: Locator;
  href?: string;
  type?: string;
  /** For a field: what it holds, which picks the edge-case values fill_input offers. */
  fieldKind?: FieldKind;
  options?: string[];
  submitsStateChangingForm?: boolean;
  /** True when a button in discovery.buttons submits a form that has input fields (such as a secondary submit button). */
  submitsFormWithFields?: boolean;
  /** False when every anchor for this link is hidden, for example inside a closed menu. */
  visible?: boolean;
  /** Text can be typed into it: a text field, or an element with contenteditable. */
  editable?: boolean;
  /** A file input. */
  file?: boolean;
  /** An element explicitly marked draggable="true". */
  draggable?: boolean;
  /** The element's own label for drop-target policy, excluding nested controls and draggable items. */
  dropLabel?: string;
  /** Set on fields and submit buttons of a form that is unsafe to submit (for example logout, delete, or password change). */
  unsafeFormReason?: string;
}

/** Field types that take typed text. */
const TEXT_TYPES = new Set(["text", "email", "password", "search", "tel", "url", "number", "textarea", "date", "datetime-local", "time", "month", "week"]);

export interface ListRequest {
  /** Every button and link up to the old caps, in page order, including the ones sent before. */
  full?: boolean;
  /** Only the elements whose text, label, or path contains this text, whatever was sent before. */
  match?: string;
}

/** Caps of a default list: the agent asks for the rest with `match` or `full`. */
export const LIST_BUTTONS = 25;
export const LIST_LINKS = 30;
export const LIST_TARGETS = 20;
/** Caps of a full list, the same as before ranked lists existed. */
const FULL_BUTTONS = 40;
const FULL_LINKS = 60;
const MATCH_CAP = 40;

/** A button or link of the page, with the stable ref it has on this page. */
interface Candidate {
  key: string;
  ref: string;
  kind: "button" | "link" | "target";
  order: number;
  rank: number;
  entry: Record<string, unknown>;
  text: string;
  element: ElementRef;
}

interface PageMemory {
  ids: Map<string, string>;
  next: { b: number; l: number; t: number };
  /** The turn in which each element was last sent in a list of this page. */
  sentAt: Map<string, number>;
}

/**
 * Builds the element lists the agent sees. Refs stay the same on a page for the whole run, so an
 * element sent a few turns ago keeps its ref and is not sent again. Links sent on another page,
 * such as the site navigation, are not sent again either. What is left is ranked so the controls
 * most likely to matter come first, and the agent can ask for the rest by text or for everything.
 */
export class ElementLists {
  private readonly pages = new Map<string, PageMemory>();
  /** Links sent in a list, and the page they were sent on. */
  private readonly linksSent = new Map<string, string>();

  list(pageUrl: string, discovery: Discovery, turn: number, visited: ReadonlySet<string>, request: ListRequest, allowWrites: boolean) {
    const memory = this.memory(pageUrl);
    const refs = new Map<string, ElementRef>();
    const candidates: Candidate[] = [];

    discovery.buttons.forEach((button, order) => {
      const key = `button:${button.name}:${button.locator.css ?? ""}:${button.locator.role ?? ""}`;
      const ref = this.refFor(memory, key, "b");
      const submitUnsafeReason = button.submitForm
        ? unsafeFormMessage(
            {
              action: button.submitForm.action,
              stateChanging: button.submitForm.stateChanging,
              fields: button.submitForm.fields.map((field) => ({ ...field, required: false, locator: {} })),
              submitLocator: { name: button.name },
            },
            allowWrites,
          )
        : undefined;
      const element: ElementRef = {
        kind: "button",
        name: button.name,
        locator: button.locator,
        ...(button.draggable ? { draggable: true } : {}),
        ...(button.dropLabel !== undefined ? { dropLabel: button.dropLabel } : {}),
        ...(button.submitForm?.stateChanging ? { submitsStateChangingForm: true } : {}),
        ...(button.submitForm && button.submitForm.fields.length > 0 ? { submitsFormWithFields: true } : {}),
        ...(submitUnsafeReason ? { unsafeFormReason: submitUnsafeReason } : {}),
      };
      refs.set(ref, element);
      const marks = { ...(button.popup ? { opens_popup: true } : {}), ...(button.hover ? { hover: true } : {}) };
      // Destructive and financial controls go last: the policy refuses them anyway.
      candidates.push({
        key,
        ref,
        kind: "button",
        order,
        rank: isSafeToClick(button.name, allowWrites) && !submitUnsafeReason ? 0 : 1,
        entry: { ref, text: button.name, ...marks },
        text: button.name,
        element,
      });
    });
    const anchors =
      discovery.anchors ??
      discovery.links.map((href) => {
        const name = discovery.linkText.get(href) ?? "";
        const visible = discovery.linkVisible.get(href) !== false;
        const locator: Locator = name ? { css: linkSelector(href), role: "link", name } : { css: linkSelector(href) };
        return { href, name, locator, visible };
      });
    anchors.forEach((anchor, order) => {
      const href = anchor.href;
      const text = anchor.name;
      const key = `link:${href}:${text}`;
      const ref = this.refFor(memory, key, "l");
      const hidden = !anchor.visible;
      const path = routePath(href);
      const element: ElementRef = { kind: "link", name: text || path, locator: anchor.locator, href, visible: !hidden };
      refs.set(ref, element);
      // Pages not visited yet come first, then the paths the crawler also ranks high, hidden links last.
      const rank = (hidden ? 100 : 0) + (visited.has(href) ? 10 : 0) + priorityOf(href, 1, false);
      candidates.push({ key, ref, kind: "link", order, rank, entry: { ref, text, path, ...(hidden ? { hidden: true } : {}) }, text: `${text} ${path}`, element });
    });

    discovery.targets.forEach((target, order) => {
      const key = `target:${target.locator.css ?? ""}`;
      const ref = this.refFor(memory, key, "t");
      const element: ElementRef = {
        kind: "target",
        name: target.name,
        locator: target.locator,
        ...(target.inputType ? { type: target.inputType } : {}),
        editable: target.editable,
        file: target.file,
        ...(target.draggable ? { draggable: true } : {}),
        ...(target.dropLabel !== undefined ? { dropLabel: target.dropLabel } : {}),
      };
      refs.set(ref, element);
      const entry = {
        ref,
        text: target.name,
        ...(target.hover ? { hover: true } : {}),
        ...(target.draggable ? { draggable: true } : {}),
        ...(target.acceptsDrop ? { accepts_drop: true } : {}),
        ...(target.editable ? { editable: true } : {}),
        ...(target.file ? { takes_file: true } : {}),
      };
      candidates.push({ key, ref, kind: "target", order, rank: 0, entry, text: target.name, element });
    });

    const forms = discovery.forms.slice(0, 10).map((form) => {
      const prefix = `f${form.index + 1}`;
      const kinds = form.fields.map((field) => fieldKind(field));
      const variants = formVariants(kinds);
      const unsafeFormReason = unsafeFormMessage(form, allowWrites);
      const fields = form.fields.map((field, index) => {
        const id = `${prefix}.${field.name.replace(/[^A-Za-z0-9_-]/g, "_") || "field"}`;
        const kind = kinds[index];
        const file = field.type === "file";
        refs.set(id, {
          kind: "field",
          name: field.label,
          locator: field.locator,
          type: field.type,
          editable: TEXT_TYPES.has(field.type),
          file,
          fieldKind: kind,
          ...(unsafeFormReason ? { unsafeFormReason } : {}),
        });
        const edge = variants[index] ?? [];
        return { ref: id, label: field.label, type: field.type, required: field.required, ...(file ? { takes_file: true } : {}), ...(edge.length ? { edge_cases: edge } : {}) };
      });
      let submit: { ref: string; text: string } | undefined;
      if (form.submitLocator) {
        const id = `${prefix}.submit`;
        refs.set(id, {
          kind: "submit",
          name: form.submitLocator.name ?? "Submit",
          locator: form.submitLocator,
          submitsStateChangingForm: form.stateChanging,
          ...(unsafeFormReason ? { unsafeFormReason } : {}),
        });
        submit = { ref: id, text: form.submitLocator.name ?? "Submit" };
      }
      return { ref: prefix, method: form.method, state_changing: form.stateChanging, fields, submit };
    });
    const selects = discovery.selects.slice(0, 20).map((select, index) => {
      const id = `s${index + 1}`;
      refs.set(id, { kind: "select", name: select.label, locator: select.locator, options: select.options });
      return { ref: id, label: select.label, options: select.options };
    });

    const byKind = (kind: Candidate["kind"]) => candidates.filter((candidate) => candidate.kind === kind);
    let buttons: Candidate[];
    let links: Candidate[];
    let targets: Candidate[];
    const leftOut: Record<string, number> = {};
    if (request.match) {
      const needle = request.match.toLowerCase();
      const hit = (candidate: Candidate) => candidate.text.toLowerCase().includes(needle);
      buttons = byKind("button").filter(hit).slice(0, MATCH_CAP);
      links = byKind("link").filter(hit).slice(0, MATCH_CAP);
      targets = byKind("target").filter(hit).slice(0, MATCH_CAP);
    } else if (request.full) {
      buttons = byKind("button").slice(0, FULL_BUTTONS);
      links = byKind("link").slice(0, FULL_LINKS);
      targets = byKind("target");
    } else {
      // An element sent within the last KEEP_RECENT_TURNS turns is still in the transcript: compaction never elides those turns.
      const recent = (candidate: Candidate) => (memory.sentAt.get(candidate.key) ?? -Infinity) > turn - KEEP_RECENT_TURNS;
      const elsewhere = (candidate: Candidate) => candidate.kind === "link" && this.linksSent.has(candidate.key) && this.linksSent.get(candidate.key) !== pageUrl;
      const ranked = (list: Candidate[]) => [...list].sort((a, b) => a.rank - b.rank || a.order - b.order);
      const pick = (list: Candidate[], cap: number, name: string) => {
        const fresh = list.filter((candidate) => !recent(candidate) && !elsewhere(candidate));
        const unchanged = list.filter(recent).length;
        const navigation = list.filter((candidate) => !recent(candidate) && elsewhere(candidate)).length;
        if (unchanged) leftOut[`${name}_unchanged`] = unchanged;
        if (navigation) leftOut[`${name}_listed_on_other_pages`] = navigation;
        if (fresh.length > cap) leftOut[`more_${name}`] = fresh.length - cap;
        return ranked(fresh).slice(0, cap);
      };
      buttons = pick(byKind("button"), LIST_BUTTONS, "buttons");
      links = pick(byKind("link"), LIST_LINKS, "links");
      targets = pick(byKind("target"), LIST_TARGETS, "targets");
    }

    for (const candidate of [...buttons, ...links, ...targets]) {
      memory.sentAt.set(candidate.key, turn);
      if (candidate.kind === "link" && !this.linksSent.has(candidate.key)) this.linksSent.set(candidate.key, pageUrl);
    }
    const data: Record<string, unknown> = {
      buttons: buttons.map((candidate) => candidate.entry),
      links: links.map((candidate) => candidate.entry),
      forms,
      selects,
    };
    // Elements that are not buttons, links, or fields but react to a hover, a drag, a drop, typing, or a file.
    if (targets.length > 0) data.targets = targets.map((candidate) => candidate.entry);
    if (discovery.keys) data.keyboard_shortcuts = "The page listens for keys. Try press_key without a ref, for example / or ?.";
    if (Object.keys(leftOut).length > 0) {
      data.left_out = leftOut;
      data.note =
        "Refs from earlier lists of this page still work. Pass match to find elements by text or path, or full: true for every button, link, and target.";
    }
    return { data, refs };
  }

  private memory(pageUrl: string): PageMemory {
    let memory = this.pages.get(pageUrl);
    if (!memory) {
      memory = { ids: new Map(), next: { b: 1, l: 1, t: 1 }, sentAt: new Map() };
      this.pages.set(pageUrl, memory);
    }
    return memory;
  }

  private refFor(memory: PageMemory, key: string, prefix: "b" | "l" | "t"): string {
    let ref = memory.ids.get(key);
    if (!ref) {
      ref = `${prefix}${memory.next[prefix]++}`;
      memory.ids.set(key, ref);
    }
    return ref;
  }
}
