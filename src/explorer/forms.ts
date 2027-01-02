import type { BrowserAction, FormField, FormRecord } from "../core/types.js";
import { routePath } from "../core/scope.js";

/** A date that does not exist. The crawler's impossible-date variant and the agent's feb_30 edge case both type it. */
export const IMPOSSIBLE_DATE = "2026-02-30";

/** Input types whose control holds a calendar day. A month or week field holds no day, so no date probe fits it. */
const DAY_TYPES = new Set(["date", "datetime-local"]);
/** Words that name a date in a field typed as plain text, as "Due date (YYYY-MM-DD)" asks for. An English list. */
const DATE_WORDS = /\b(date|due|birthday|deadline|dob)\b/i;

/**
 * Whether a field takes a calendar day, and how: "picker" for a date input, whose browser control
 * refuses a day that does not exist, and "text" for a plain text field whose name or label names a
 * date. The one rule for the crawler and the agent.
 */
export function dateField(field: { name?: string; label?: string; type?: string }): "picker" | "text" | undefined {
  const type = (field.type || "text").toLowerCase();
  if (DAY_TYPES.has(type)) return "picker";
  if (type === "text" && DATE_WORDS.test(`${field.name ?? ""} ${field.label ?? ""}`)) return "text";
  return undefined;
}

/** A date field that takes typed text, so it can hold a day that does not exist. */
export const isDateTextField = (field: FormField): boolean => dateField(field) === "text";

/**
 * Whether a field holds an email address: an email input, or a plain text input whose name or label
 * names one. A text area, a checkbox, or a list that mentions email holds something else. The one rule
 * for the crawler and the agent.
 */
export function isEmailField(field: { name?: string; label?: string; type?: string }): boolean {
  const type = (field.type || "text").toLowerCase();
  return type === "email" || (type === "text" && /mail/i.test(`${field.name ?? ""} ${field.label ?? ""}`));
}

/** A plain text input that asks for a username handle, which most applications require without spaces. */
export function isUsernameField(field: Pick<FormField, "name" | "label" | "type">): boolean {
  const type = (field.type || "text").toLowerCase();
  return type === "text" && /user[\s_-]*name/i.test(`${field.name} ${field.label}`);
}

export interface FormVariant {
  name: string;
  label: string;
  /** The value to type, or undefined to leave the field alone. `tag` marks the run, for example "bma-7f3a1c". */
  value(field: FormField, tag?: string): string | undefined;
}

/** Add the run tag to a value that the application may store, so leftovers are easy to find. */
const tagged = (value: string, tag: string | undefined, separator = " ") => (tag ? `${value}${separator}${tag}` : value);
const taggedEmail = (local: string, tag: string | undefined) => `${tagged(local, tag, "+")}@example.com`;
/** The local part of the email address with an apostrophe: the crawler's apostrophe variant and its control, and the agent's apostrophe edge case. */
export const APOSTROPHE_LOCAL = "o'brien";

/**
 * The one source of synthetic test data, for the crawler's form variants and the agent's
 * fill_input tool. Names, emails, titles, and free text carry the run tag; passwords,
 * numbers, dates, and search terms do not, because the application does not show them as data.
 */
export function syntheticValue(field: Pick<FormField, "name" | "label" | "type" | "required">, tag?: string): string | undefined {
  switch (field.type) {
    case "email":
      return taggedEmail("qa.tester", tag);
    case "password":
      return "Passw0rd!Test";
    case "number":
    case "range":
      return "42";
    case "tel":
      return "+1 555 010 0100";
    case "url":
      return "https://example.com";
    case "date":
      return "2026-01-15";
    case "time":
      return "10:30";
    case "datetime-local":
      return "2026-01-15T10:30";
    case "month":
      return "2026-01";
    case "week":
      return "2026-W03";
    case "color":
      return "#3366ff";
    case "checkbox":
      return field.required ? "true" : undefined;
    case "radio":
      return "true";
    case "select":
      return "";
    case "textarea":
      return tag ? `Test message written by BreakMyApp (${tag}).` : "Test message written by BreakMyApp.";
    case "search":
      return "test";
    default: {
      const name = `${field.name} ${field.label}`.toLowerCase();
      if (isEmailField(field)) return taggedEmail("qa.tester", tag);
      if (/pass/.test(name)) return "Passw0rd!Test";
      if (/phone|tel/.test(name)) return "+1 555 010 0100";
      if (dateField(field) === "text") return "2026-01-15";
      if (/title|subject|heading/.test(name)) return tagged("Test title", tag);
      if (isUsernameField(field)) return tagged("tester", tag, "-");
      if (/name/.test(name)) return tagged("Test User", tag);
      if (/zip|postal/.test(name)) return "94105";
      if (/url|site/.test(name)) return "https://example.com";
      return tagged("Test value", tag);
    }
  }
}

export const VARIANTS: FormVariant[] = [
  { name: "valid", label: "valid input", value: syntheticValue },
  {
    name: "apostrophe",
    label: "an apostrophe",
    value(field, tag) {
      if (field.type === "password") return "O'Brien1!";
      if (isEmailField(field)) return taggedEmail(APOSTROPHE_LOCAL, tag);
      if (field.type === "text" || field.type === "textarea" || field.type === "search") return tagged("O'Brien", tag);
      return syntheticValue(field, tag);
    },
  },
  {
    name: "invalid-email",
    label: "an invalid email address",
    value(field, tag) {
      // The other fields of the form carry the tag, so a record saved with this address is still easy to find.
      if (isEmailField(field)) return "not-an-email";
      return syntheticValue(field, tag);
    },
  },
  {
    name: "impossible-date",
    label: `the date ${IMPOSSIBLE_DATE}, which does not exist`,
    value(field, tag) {
      // Only a date typed as text: a date picker cannot hold a day that does not exist.
      if (isDateTextField(field)) return IMPOSSIBLE_DATE;
      return syntheticValue(field, tag);
    },
  },
];

/**
 * The control for a form that refused the apostrophe variant: the valid values with only the email
 * address changed to the apostrophe one. That variant also puts an apostrophe in the name and the
 * password, so its refusal alone does not say which value was refused.
 */
export const APOSTROPHE_ADDRESS_ONLY: FormVariant = {
  name: "apostrophe-address",
  label: "an apostrophe in the email address only",
  value(field, tag) {
    if (isEmailField(field)) return taggedEmail(APOSTROPHE_LOCAL, tag);
    return syntheticValue(field, tag);
  },
};

export function applicableVariants(form: FormRecord): FormVariant[] {
  const hasEmail = form.fields.some(isEmailField);
  const hasText = form.fields.some((field) => ["text", "password", "email", "textarea", "search"].includes(field.type));
  return VARIANTS.filter((variant) => {
    if (variant.name === "apostrophe") return hasText;
    if (variant.name === "invalid-email") return hasEmail;
    if (variant.name === "impossible-date") return form.fields.some(isDateTextField);
    return true;
  });
}

export function formLabel(form: FormRecord, pageUrl: string): string {
  const submit = form.submitLocator?.name;
  if (submit && submit.toLowerCase() !== "submit") return `"${submit}" form`;
  return `form on ${routePath(pageUrl)}`;
}

export function fillActions(form: FormRecord, variant: FormVariant, tag?: string): BrowserAction[] {
  const actions: BrowserAction[] = [];
  for (const field of form.fields) {
    // A file field takes an upload, not typed text.
    if (field.type === "file") continue;
    const value = variant.value(field, tag);
    if (value === undefined) continue;
    if (field.type === "select" && value === "") continue;
    actions.push({
      kind: "fill",
      locator: field.locator,
      value,
      description: field.type === "checkbox" || field.type === "radio" ? `check ${field.label}` : `fill ${field.label} "${value}"`,
    });
  }
  return actions;
}

export function submitAction(form: FormRecord): BrowserAction {
  return {
    kind: "submit",
    locator: form.submitLocator,
    description: form.submitLocator?.name ? `click "${form.submitLocator.name}"` : "press Enter",
  };
}

