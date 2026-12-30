// Used by both the browser and the server, so the two can never disagree.

export const STATUSES = ['todo', 'in_progress', 'done'];
export const STATUS_LABELS = { todo: 'Todo', in_progress: 'In Progress', done: 'Done' };

export const PRIORITIES = ['low', 'medium', 'high'];
export const PRIORITY_LABELS = { low: 'Low', medium: 'Medium', high: 'High' };

export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const PASSWORD_MIN = 8;

/** Returns an error message for a due date, or null when it is empty or valid. */
export function dueDateError(value) {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return 'Use the format YYYY-MM-DD, for example 2026-03-14.';
  const [year, month, day] = match.slice(1).map(Number);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1]) {
    return `${value} is not a real calendar date.`;
  }
  return null;
}

/** "a, b,, A" -> ["a", "b"] */
export function parseTags(value) {
  const seen = new Set();
  const tags = [];
  for (const raw of String(value ?? '').split(',')) {
    const tag = raw.trim().replace(/\s+/g, ' ');
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
  }
  return tags;
}
