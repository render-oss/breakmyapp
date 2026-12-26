import { APOSTROPHE_LOCAL } from "../explorer/forms.js";

/**
 * Edge-case values for the agent's fill_input tool. Each variant makes a concrete synthetic value
 * that carries the run tag where the application may store it, so the step that types it replays
 * and exports like any other fill.
 */

import { dateField, IMPOSSIBLE_DATE } from "../explorer/forms.js";

export const EDGE_VARIANTS = [
  "apostrophe",
  "plus",
  "duplicate",
  "missing_at",
  "html",
  "long",
  "whitespace",
  "non_latin",
  "feb_30",
  "today",
  "leap_day",
  "past_date",
  "zero",
  "negative",
  "huge",
  "non_numeric",
] as const;

export type EdgeVariant = (typeof EDGE_VARIANTS)[number];

/** What a field holds, as far as edge cases go. "other" fields (passwords, files, phones) get no suggestions. */
export type FieldKind = "email" | "text" | "date" | "number" | "other";

/** The variants that fit each kind of field, most telling first. */
export const KIND_VARIANTS: Record<FieldKind, readonly EdgeVariant[]> = {
  email: ["apostrophe", "duplicate", "plus", "missing_at"],
  text: ["apostrophe", "html", "long", "whitespace", "non_latin"],
  // Today comes second: an application that keeps its own idea of the day, such as UTC for every
  // account, calls a task due today overdue for part of every day, and no other value shows it.
  date: ["feb_30", "today", "leap_day", "past_date"],
  number: ["negative", "non_numeric", "zero", "huge"],
  other: [],
};

/** How many variants list_interactive_elements suggests per field, to keep the agent to one or two per form. */
const SUGGESTED = 2;

export function fieldKind(field: { name?: string; label?: string; type?: string }): FieldKind {
  const type = (field.type ?? "text").toLowerCase();
  const words = `${field.name ?? ""} ${field.label ?? ""}`.toLowerCase();
  if (type === "email" || /mail/.test(words)) return "email";
  if (["password", "file", "checkbox", "radio", "select", "hidden", "color", "range", "tel", "url", "time", "month", "week", "search"].includes(type)) return "other";
  if (dateField(field)) return "date";
  if (type === "number" || /\b(amount|qty|quantity|count|price|age|total|budget|limit)\b/.test(words)) return "number";
  if (/pass|phone|\btel\b|\burl\b|website|search/.test(words)) return "other";
  return "text";
}

export function suggestedVariants(kind: FieldKind): EdgeVariant[] {
  return KIND_VARIANTS[kind].slice(0, SUGGESTED);
}

/** Which kind of field gets first pick of a shared variant: an apostrophe is riskier in an email than in a name. */
const KIND_RISK: Record<FieldKind, number> = { email: 0, date: 1, number: 2, text: 3, other: 4 };

/**
 * The variants to suggest for each field of one form, in field order. A variant goes only to the
 * riskiest field that takes it, so a signup form suggests the apostrophe for the email rather than
 * the name, and the agent's one or two edge cases per form land where they are most telling.
 */
export function formVariants(kinds: FieldKind[]): EdgeVariant[][] {
  const taken = new Set<EdgeVariant>();
  const out: EdgeVariant[][] = kinds.map(() => []);
  const order = kinds.map((kind, index) => ({ kind, index })).sort((a, b) => KIND_RISK[a.kind] - KIND_RISK[b.kind] || a.index - b.index);
  for (const { kind, index } of order) {
    const own = KIND_VARIANTS[kind];
    const free = own.filter((variant) => !taken.has(variant));
    const picked = (free.length ? free : own).slice(0, SUGGESTED);
    for (const variant of picked) taken.add(variant);
    out[index] = picked;
  }
  return out;
}

export interface EdgeContext {
  /** The run tag, for example "bma-7f3a1c". */
  tag?: string;
  /** The value this run last typed into an email field, for "duplicate". */
  lastEmail?: string;
  /** The value this run last typed into the same field, for "duplicate" on other fields. */
  lastValue?: string;
  /** The value fill_input types when the agent gives none, the fallback for "duplicate". */
  fallback?: string;
  /** Email addresses this run already typed. A new edge-case address avoids them, so only "duplicate" repeats one. */
  usedEmails?: ReadonlySet<string>;
  /** Run-tagged text values already used in this run, so only "duplicate" repeats one. */
  usedValues?: ReadonlySet<string>;
  /** Today's date in the browser's timezone, for "today". Without it, the date of this process. */
  today?: string;
}

/** The date of this process's day, as a date field takes it. */
function localDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

const LONG_LENGTH = 300;

const withTag = (value: string, tag: string | undefined) => (tag ? `${value} ${tag}` : value);

/** An unused run-tagged address for `local`, skipping addresses already used in this run. */
export function freshEmail(local: string, tag: string | undefined, usedEmails?: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `.${n}`;
    const address = `${tag ? `${local}+${tag}${suffix}` : `${local}${suffix}`}@example.com`;
    if (!usedEmails?.has(address) || n >= 50) return address;
  }
}

/** An unused run-tagged text value for `base`, skipping values already used in this run. */
export function freshText(
  base: string,
  tag: string | undefined,
  usedValues?: ReadonlySet<string>,
  wrap: (tagged: string) => string = (s) => s,
): string {
  if (!tag) return wrap(base);
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `.${n}`;
    const candidate = wrap(`${base} ${tag}${suffix}`);
    if (!usedValues?.has(candidate)) return candidate;
  }
}

/** Replaces `tag` in a synthetic value with the first unused `${tag}` or `${tag}.${n}` in `usedValues`. */
export function freshTagged(value: string | undefined, tag: string | undefined, usedValues?: ReadonlySet<string>): string | undefined {
  if (!value || !tag || !value.includes(tag) || !usedValues) return value;
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `.${n}`;
    const candidate = suffix ? value.replace(tag, `${tag}${suffix}`) : value;
    if (!usedValues.has(candidate)) return candidate;
  }
}

/** The concrete value a variant types into a field of this kind. */
export function edgeValue(variant: EdgeVariant, kind: FieldKind, ctx: EdgeContext): string {
  const tag = ctx.tag;
  const email = (local: string) => freshEmail(local, tag, ctx.usedEmails);
  switch (variant) {
    case "apostrophe":
      return kind === "email" ? email(APOSTROPHE_LOCAL) : freshText("O'Brien", tag, ctx.usedValues);
    case "plus":
      return kind === "email" ? email("qa.tester+edge") : freshText("A+B", tag, ctx.usedValues);
    case "duplicate":
      // An address or value this run already used, so the application has probably stored it once.
      return (kind === "email" ? ctx.lastEmail : ctx.lastValue) ?? ctx.fallback ?? (kind === "email" ? email("qa.tester") : withTag("Test value", tag));
    case "missing_at":
      return tag ? `qa.tester.${tag}.example.com` : "qa.tester.example.com";
    case "html":
      return freshText("Bold", tag, ctx.usedValues, (s) => `<b>${s}</b>`);
    case "long":
      return freshText("Long value", tag, ctx.usedValues, (s) => `${s} ${"x".repeat(Math.max(0, LONG_LENGTH - s.length - 1))}`);
    case "whitespace":
      return "   ";
    case "non_latin":
      return freshText("Ελένη 测试 مريم", tag, ctx.usedValues);
    case "feb_30":
      return IMPOSSIBLE_DATE;
    case "today":
      return ctx.today ?? localDate();
    case "leap_day":
      return "2028-02-29";
    case "past_date":
      return "2020-01-15";
    case "zero":
      return "0";
    case "negative":
      return "-5";
    case "huge":
      return "99999999999999999999";
    case "non_numeric":
      return "abc";
  }
}
