import { isRecordId, routePath } from "../core/scope.js";
import type { FormRecord } from "../core/types.js";
import { classifyChangedRoute, type ChangedRoute } from "./diff.js";

const AUTH_SINGLE_TOKENS = new Set([
  "signup",
  "register",
  "join",
  "login",
  "signin",
  "auth",
  "authenticate",
  "authentication",
  "authorize",
  "oauth",
  "sso",
]);

/**
 * True when a URL path (pathname or SPA hash route) contains an auth word on segment/word boundaries,
 * such as "/login.html", "/user-login", "/register-now", or "/?tenant=1#/login", without matching
 * unrelated substrings such as "/authors".
 */
export function isAuthRoute(urlOrPath: string): boolean {
  let pathname = urlOrPath;
  let hashPath = "";
  try {
    const parsed = new URL(urlOrPath, "http://x");
    pathname = parsed.pathname;
    const hash = parsed.hash;
    if (hash.startsWith("#!/")) hashPath = (hash.slice(2).split("?")[0] ?? "");
    else if (hash.startsWith("#/")) hashPath = (hash.slice(1).split("?")[0] ?? "");
  } catch {
    pathname = urlOrPath.split("?")[0] ?? urlOrPath;
  }
  for (const part of [pathname, hashPath]) {
    if (!part) continue;
    for (const rawSegment of part.split("/")) {
      if (!rawSegment) continue;
      const tokens = wordTokens(rawSegment);
      for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index]!;
        if (AUTH_SINGLE_TOKENS.has(token)) return true;
        const next = tokens[index + 1];
        if (!next) continue;
        if ((token === "sign" && (next === "up" || next === "in")) || (token === "log" && next === "in") || (token === "create" && next === "account")) {
          return true;
        }
      }
    }
  }
  return false;
}

const RULES: Array<[RegExp, number]> = [
  [/(dashboard|app|home|overview|projects|workspace)/i, 3],
  [/(new|create|edit|contact|form|submit|checkout|search)/i, 4],
  [/(settings|account|profile|preferences)/i, 5],
];

export interface PriorityOptions {
  changedRoutes?: readonly ChangedRoute[];
  hasAuth?: boolean;
}

export function priorityOf(url: string, depth: number, fromNav: boolean, options?: PriorityOptions): number {
  if (depth === 0) return 0;
  const path = routePath(url);
  let base = fromNav ? 2 : 6;
  if (isAuthRoute(url)) {
    base = 1;
  } else {
    for (const [pattern, score] of RULES) {
      if (pattern.test(path)) {
        base = score;
        break;
      }
    }
  }
  if (options?.changedRoutes?.length) {
    const match = classifyChangedRoute(url, options.changedRoutes);
    if (match === "exact") {
      return options.hasAuth || base === 1 ? 0.5 : 1.5;
    }
    if (match === "ancestor") {
      return Math.min(base, options.hasAuth ? 0.75 : 1.75);
    }
  }
  return base;
}

/** Controls that end the session. They stay blocked whatever the flags. */
export const ENDS_SESSION = /\b(log ?out|sign ?out|log ?off|sign ?off)\b/i;

/** Controls that move money. They stay blocked whatever the flags. */
export const PAYMENT_ACTIONS = /\b(pay|payment|purchase|buy|checkout|transfer|refund|charge)\b/i;

/** Payment controls and billing records ("Remove card", "Delete invoice") that --allow-deletes must never touch. */
export const FINANCIAL = new RegExp(`${PAYMENT_ACTIONS.source}|\\b(billing|invoice|card)\\b`, "i");

/** The words of a control that deletes. */
export const DELETE_WORDS = /\b(delete|remove|destroy|trash)\b/i;

/** Drop targets that delete, end the session, move money, or wipe data. Drop prompts ("Drop here") stay allowed. */
const BLOCKED_DROP = new RegExp(`${DELETE_WORDS.source}|${ENDS_SESSION.source}|${PAYMENT_ACTIONS.source}|\\bwipe\\b`, "i");

/** Controls never clicked unless ownedRecord proves single-record ownership under --allow-deletes. */
const ALWAYS_BLOCKED = new RegExp(`${BLOCKED_DROP.source}|\\bdrop\\b`, "i");

export const DESTRUCTIVE = new RegExp(
  `${ALWAYS_BLOCKED.source}|\\b(unsubscribe|cancel|deactivate|archive|reset|clear|send|publish)\\b`,
  "i",
);

/** Whether an element label may be used as a drag-and-drop destination. */
export function isSafeToDrop(name: string): boolean {
  return !BLOCKED_DROP.test(name);
}

/**
 * Whether a discovered element may be used as a drag-and-drop destination. Draggable items are
 * sibling records (such as task rows with nested Delete buttons), not destructive drop zones; other
 * elements are judged by their own dropLabel so nested child buttons do not trigger false refusals.
 */
export function isSafeDropTarget(target: { name: string; draggable?: boolean; dropLabel?: string }): boolean {
  return target.draggable === true || isSafeToDrop(target.dropLabel ?? target.name);
}

/** Controls that delete one record. "Delete all" and "Delete account" are not one record. */
export function isDeleteControl(name: string): boolean {
  return DELETE_WORDS.test(name) && !/\b(all|everything|account|wipe|drop)\b/i.test(name) && !FINANCIAL.test(name) && !ENDS_SESSION.test(name);
}

/** Lowercase ASCII alphanumeric word tokens, parsed without regular expressions. */
function wordTokens(text: string): string[] {
  const tokens: string[] = [];
  let current = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const isUpper = code >= 65 && code <= 90;
    const isLower = code >= 97 && code <= 122;
    const isDigit = code >= 48 && code <= 57;
    if (isUpper || isLower || isDigit) {
      current += isUpper ? String.fromCharCode(code + 32) : text[index]!;
    } else if (current.length > 0) {
      tokens.push(current);
      current = "";
    }
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

const SESSION_LOCK_SINGLE = new Set(["2fa", "totp", "mfa", "passkey", "passkeys"]);
const PASSWORD_WORDS = new Set(["password", "passwort", "passcode"]);
const PASSWORD_MUTATE_VERBS = new Set(["change", "update"]);

/**
 * True when a control label or action path names two-factor/MFA enrollment or password mutation
 * that would invalidate the test account's credentials and lock out subsequent replays.
 */
export function locksSessionControl(name: string): boolean {
  const tokens = wordTokens(name);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (SESSION_LOCK_SINGLE.has(token)) return true;
    const next = tokens[index + 1];
    if (!next) continue;
    if (token === "two" && next === "factor") return true;
    if (PASSWORD_MUTATE_VERBS.has(token) && PASSWORD_WORDS.has(next)) return true;
    if (PASSWORD_WORDS.has(token) && PASSWORD_MUTATE_VERBS.has(next)) return true;
  }
  return false;
}

/**
 * Short path segments that name an action, such as "/items/17/delete", "/sign_out", or "/logout".
 * Longer multi-word slugs such as "/how-to-delete-your-data" are page titles, not actions.
 */
export function pathActionWords(href: string): string {
  let path = href;
  try {
    path = new URL(href, "http://x").pathname;
  } catch {
    // keep the href as written
  }
  const out: string[] = [];
  for (const segment of path.split("/")) {
    const parts = wordTokens(segment);
    if (parts.length === 0 || parts.length > 2) continue;
    for (const part of parts) {
      if (part === "logout") out.push("log", "out");
      else if (part === "signout") out.push("sign", "out");
      else if (part === "logoff") out.push("log", "off");
      else if (part === "signoff") out.push("sign", "off");
      else out.push(part);
    }
  }
  return out.join(" ");
}

/**
 * True when a form structurally mutates account credentials or MFA settings (password-only multi-field
 * forms in any language, forms with current/old password fields, or 2FA/password-change actions/labels).
 */
export function formLocksSession(form: Pick<FormRecord, "action" | "fields" | "submitLocator">): boolean {
  const submitName = form.submitLocator?.name ?? "";
  if (locksSessionControl(`${submitName} ${pathActionWords(form.action)}`)) return true;
  const pwFields = form.fields.filter((field) => field.type === "password");
  if (pwFields.length < 2) return false;
  if (form.fields.every((field) => field.type === "password")) return true;
  return pwFields.some((field) => {
    const tokens = wordTokens(`${field.name} ${field.label}`);
    return tokens.includes("current") || tokens.includes("old");
  });
}

/** True when a page displays an ordinary single-password sign-in form rather than a password-change/MFA form. */
export function hasSignInForm(forms: ReadonlyArray<Pick<FormRecord, "action" | "fields" | "submitLocator">>): boolean {
  return forms.some((form) => form.fields.filter((field) => field.type === "password").length === 1 && !formLocksSession(form));
}

/**
 * Whether a control may be clicked. `ownedRecord` is true only for a delete control that the
 * caller proved belongs to a record this run created, with --allow-deletes on.
 */
export function isSafeToClick(name: string, allowWrites: boolean, ownedRecord = false): boolean {
  if (locksSessionControl(name)) return false;
  if (ownedRecord && allowWrites && isDeleteControl(name)) return true;
  return allowWrites ? !ALWAYS_BLOCKED.test(name) : !DESTRUCTIVE.test(name);
}

/** Query-free pathname for a form action URL so refusal messages never echo secret query parameters. */
export function formActionPathname(action: string): string {
  try {
    return new URL(action, "http://x").pathname || "/";
  } catch {
    const base = action.split("?")[0]?.split("#")[0] ?? "";
    return base || "/";
  }
}

const BULK_DELETE_TOKENS = new Set(["all", "everything", "wipe", "drop"]);
const DELETE_ACTION_TOKENS = new Set(["delete", "remove", "destroy", "trash"]);
const ACCOUNT_CLOSE_TOKENS = new Set(["delete", "remove", "destroy", "trash", "close", "deactivate"]);
const FINANCIAL_PATH_TOKENS = new Set(["billing", "invoice", "invoices", "card", "cards", "payment", "payments"]);

/** True when an action path targets financial records, a bulk wipe/drop, or direct account deletion rather than a child record under /account/... */
function isBulkOrAccountDeleteAction(action: string, pathWords: string): boolean {
  const pathTokens = wordTokens(pathWords);
  if (pathTokens.some((token) => BULK_DELETE_TOKENS.has(token) || FINANCIAL_PATH_TOKENS.has(token))) return true;
  const segments = formActionPathname(action).split("/").filter(Boolean);
  let lastAccountIdx = -1;
  for (let index = 0; index < segments.length; index += 1) {
    const tokens = wordTokens(segments[index]!);
    if (tokens.some((token) => token === "wipe" || token === "drop")) return true;
    const hasDelete = tokens.some((token) => DELETE_ACTION_TOKENS.has(token));
    if (hasDelete && tokens.some((token) => BULK_DELETE_TOKENS.has(token) || FINANCIAL_PATH_TOKENS.has(token))) return true;
    const namesAccount = tokens.includes("account") || tokens.includes("accounts");
    if (!namesAccount) continue;
    if (tokens.some((token) => ACCOUNT_CLOSE_TOKENS.has(token))) return true;
    lastAccountIdx = index;
  }
  if (lastAccountIdx < 0) return false;
  const nonIdTail = segments.slice(lastAccountIdx + 1).filter((seg) => !isRecordId(seg));
  const firstNonId = nonIdTail[0];
  if (!firstNonId) return true;
  if (wordTokens(firstNonId).some((token) => ACCOUNT_CLOSE_TOKENS.has(token))) return true;
  if (
    nonIdTail.length >= 2 &&
    firstNonId.toLowerCase() === "settings" &&
    wordTokens(nonIdTail[1]!).some((token) => ACCOUNT_CLOSE_TOKENS.has(token))
  ) {
    return true;
  }
  return false;
}

/**
 * Whether a form is safe to submit. Checks credential/MFA lockouts, submit button text, and short
 * action words in `form.action` so `<form action="/logout"><button>Continue</button></form>` is blocked.
 */
export function isSafeForm(
  form: Pick<FormRecord, "action" | "fields" | "submitLocator">,
  allowWrites: boolean,
  ownedRecord = false,
): boolean {
  if (formLocksSession(form)) return false;
  const submitName = form.submitLocator?.name ?? "";
  const pathWords = pathActionWords(form.action);
  if (ownedRecord && allowWrites && isDeleteControl(submitName)) {
    return (
      !ENDS_SESSION.test(pathWords) &&
      !FINANCIAL.test(pathWords) &&
      !isBulkOrAccountDeleteAction(form.action, pathWords)
    );
  }
  const combined = `${submitName} ${pathWords}`.trim();
  return combined === "" || isSafeToClick(combined, allowWrites, false);
}

/**
 * Accurate action-policy refusal message when a form submission is disallowed, or undefined when allowed.
 * Uses query-free path labels and distinguishes policies that `--allow-writes` permits from those never allowed.
 */
export function unsafeFormMessage(
  form: Pick<FormRecord, "action" | "fields" | "submitLocator"> & { stateChanging?: boolean },
  allowWrites: boolean,
  ownedRecord = false,
): string | undefined {
  const label = form.submitLocator?.name || formActionPathname(form.action);
  if (!isSafeForm(form, allowWrites, ownedRecord)) {
    if (formLocksSession(form)) {
      return `Submitting "${label}" changes credentials or two-factor settings and locks out the test session. BreakMyApp never submits it.`;
    }
    if (!allowWrites && isSafeForm(form, true, false)) {
      return `"${label}" submits a state-changing action. Rerun with --allow-writes to test it.`;
    }
    return `"${label}" looks destructive, session-ending, or financial. BreakMyApp never submits it.`;
  }
  if (!allowWrites && form.stateChanging) {
    return `"${label}" submits a state-changing form. Rerun with --allow-writes to test it.`;
  }
  return undefined;
}

/**
 * Whether to follow a link. A plain link can delete or sign out as well as a button can, for
 * example <a href="/items/17/delete">, so the link text and the words in its path get the same
 * rule as a button label. Deletes through a link are never followed, even with --allow-deletes,
 * because a GET request carries no proof of which record it deletes.
 */
export function isSafeToFollow(href: string, text: string, allowWrites: boolean): boolean {
  const combined = `${text} ${pathActionWords(href)}`;
  // Plain GET navigation to settings pages (such as /settings/2fa or /change-password) does not mutate
  // credentials or enroll MFA; clicks and form submissions on those pages remain guarded by isSafeToClick/isSafeForm.
  return allowWrites ? !ALWAYS_BLOCKED.test(combined) : !DESTRUCTIVE.test(combined);
}
