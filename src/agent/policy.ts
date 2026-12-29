import { inScope } from "../core/scope.js";
import { ENDS_SESSION, isDeleteControl, isSafeToClick, isSafeToDrop } from "../explorer/priority.js";

export interface PolicyDecision {
  allowed: boolean;
  reason?: string;
}

const ALLOW = { allowed: true } as const;

export function checkNavigation(target: string, origin: string): PolicyDecision {
  let resolved: URL;
  try {
    resolved = new URL(target, origin);
  } catch {
    return { allowed: false, reason: `"${target}" is not a valid path or URL.` };
  }
  if (!inScope(resolved.toString(), origin)) {
    return { allowed: false, reason: `${resolved.origin} is outside the target origin ${origin}. Only the target origin can be tested.` };
  }
  return ALLOW;
}

export function checkClick(
  name: string,
  opts: { allowWrites: boolean; submitsStateChangingForm: boolean; allowDeletes?: boolean; ownedRecord?: boolean },
): PolicyDecision {
  if (!isSafeToClick(name, opts.allowWrites, opts.allowDeletes === true && opts.ownedRecord === true)) {
    if (opts.allowDeletes && isDeleteControl(name)) {
      return {
        allowed: false,
        reason: `"${name}" is not on a record this run created. --allow-deletes permits deletes only on records listed in writes.json: a link or form address next to the control, or the page address, must name the record, for example /items/17.`,
      };
    }
    return { allowed: false, reason: `"${name}" looks destructive or financial. BreakMyApp never clicks it.` };
  }
  if (opts.submitsStateChangingForm && !opts.allowWrites) {
    return { allowed: false, reason: `"${name}" submits a state-changing form. Rerun with --allow-writes to test it.` };
  }
  return ALLOW;
}

export function checkFill(value: string): PolicyDecision {
  if (value.length > 2000) return { allowed: false, reason: "Values longer than 2000 characters are not allowed." };
  if (/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/.test(value)) {
    return { allowed: false, reason: "The value looks like a real secret. Use synthetic test data." };
  }
  return ALLOW;
}

export function checkBudget(used: number, max: number): PolicyDecision {
  if (used >= max) return { allowed: false, reason: `The action budget of ${max} is used up. Call get_findings and finish.` };
  return ALLOW;
}

const NAMED_KEYS =
  "Enter|Escape|Tab|Space|Backspace|Delete|Insert|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|F(?:[1-9]|1[0-2])";
const KEY_PATTERN = new RegExp(`^(?:(?:Shift|Control|Alt|Meta|ControlOrMeta)\\+)*(?:${NAMED_KEYS}|[\\x21-\\x7E])$`);

/**
 * A key press, with or without a target. One key at a time, with modifiers: typing text is what
 * fill_input is for. Backspace and Delete outside a text field can delete a selected record, so they
 * need a text field as the target.
 */
export function checkKey(key: string, target?: { editable: boolean }): PolicyDecision {
  if (!KEY_PATTERN.test(key)) {
    return { allowed: false, reason: `"${key}" is not a key. Give one key, such as Enter, Escape, Tab, ArrowDown, /, or a combination such as Shift+Tab or Control+k.` };
  }
  const base = key.split("+").at(-1) ?? key;
  if ((base === "Delete" || base === "Backspace") && !target?.editable) {
    return { allowed: false, reason: `${base} outside a text field can delete what is selected. Give a text field as the ref to press it there.` };
  }
  return ALLOW;
}

/**
 * Drag-and-drop destination check. Draggable sibling records (such as task rows with nested Delete
 * buttons) are allowed; other targets are judged by their own dropLabel, refusing delete,
 * session-ending, financial, and wipe drop zones while allowing drop prompts ("Drop here").
 */
export function checkDrop(target: string | { name: string; draggable?: boolean; dropLabel?: string }): PolicyDecision {
  const name = typeof target === "string" ? target : target.name;
  if (typeof target !== "string" && target.draggable === true) return ALLOW;
  const label = typeof target === "string" ? target : (target.dropLabel ?? target.name);
  if (ENDS_SESSION.test(label)) {
    return { allowed: false, reason: `"${name}" ends the session the run tests with. BreakMyApp never drops onto it.` };
  }
  if (!isSafeToDrop(label)) {
    return { allowed: false, reason: `"${name}" looks destructive or financial. BreakMyApp never drops onto it.` };
  }
  return ALLOW;
}

/**
 * Answering a native dialog. Dismissing is always allowed: it is what a careful user does and what
 * BreakMyApp does by default. Accepting a confirm or a prompt carries out what it asks, so it needs
 * --allow-writes, and never a delete or a payment, whatever the flags. An alert has only OK.
 */
export function checkDialog(accept: boolean, dialog: { type: string; message: string }, allowWrites: boolean): PolicyDecision {
  if (!accept || dialog.type === "alert") return ALLOW;
  if (!allowWrites) return { allowed: false, reason: "Accepting a dialog carries out what it asks. Rerun with --allow-writes to accept one; dismissing is allowed." };
  // Logging out ends the session that the rest of the run and every replay use.
  if (ENDS_SESSION.test(dialog.message)) {
    return { allowed: false, reason: `"${dialog.message}" ends the session the run tests with. BreakMyApp never accepts it; dismiss it instead.` };
  }
  if (!isSafeToClick(dialog.message, true)) return { allowed: false, reason: `"${dialog.message}" looks destructive or financial. BreakMyApp never accepts it; dismiss it instead.` };
  return ALLOW;
}
