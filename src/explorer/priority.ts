import { routePath } from "../core/scope.js";

const RULES: Array<[RegExp, number]> = [
  [/(sign-?up|register|join|create-?account)/i, 1],
  [/(log-?in|sign-?in|auth)/i, 1],
  [/(dashboard|app|home|overview|projects|workspace)/i, 3],
  [/(new|create|edit|contact|form|submit|checkout|search)/i, 4],
  [/(settings|account|profile|preferences)/i, 5],
];

export function priorityOf(url: string, depth: number, fromNav: boolean): number {
  if (depth === 0) return 0;
  const path = routePath(url);
  for (const [pattern, score] of RULES) {
    if (pattern.test(path)) return score;
  }
  return fromNav ? 2 : 6;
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

/**
 * Whether a control may be clicked. `ownedRecord` is true only for a delete control that the
 * caller proved belongs to a record this run created, with --allow-deletes on.
 */
export function isSafeToClick(name: string, allowWrites: boolean, ownedRecord = false): boolean {
  if (ownedRecord && allowWrites && isDeleteControl(name)) return true;
  return allowWrites ? !ALWAYS_BLOCKED.test(name) : !DESTRUCTIVE.test(name);
}

/**
 * Whether to follow a link. A plain link can delete or sign out as well as a button can, for
 * example <a href="/items/17/delete">, so the link text and the words in its path get the same
 * rule as a button label. Deletes through a link are never followed, even with --allow-deletes,
 * because a GET request carries no proof of which record it deletes.
 */
export function isSafeToFollow(href: string, text: string, allowWrites: boolean): boolean {
  let path = href;
  try {
    path = new URL(href, "http://x").pathname;
  } catch {
    // keep the href as written
  }
  // Short path segments are actions: "/items/17/delete", "/sign_out", "/logout". A long slug
  // such as "/how-to-delete-your-data" is a page title, not an action.
  const words = path
    .split("/")
    .map((segment) => segment.split(/[_.-]+/).filter(Boolean))
    .filter((parts) => parts.length > 0 && parts.length <= 2)
    .map((parts) => parts.join(" ").replace(/\b(log|sign)(out)\b/gi, "$1 $2"))
    .join(" ");
  return isSafeToClick(`${text} ${words}`, allowWrites);
}
