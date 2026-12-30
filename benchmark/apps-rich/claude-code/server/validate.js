import { STATUSES, PRIORITIES, PASSWORD_MIN, dueDateError, parseTags } from '../public/js/shared.js';

export class HttpError extends Error {
  constructor(status, message, fields) {
    super(message);
    this.status = status;
    this.fields = fields;
  }
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** Runs one check per field and throws a 422 listing every problem at once. */
function check(input, rules) {
  const out = {};
  const fields = {};
  for (const [key, rule] of Object.entries(rules)) {
    try {
      out[key] = rule(input[key]);
    } catch (err) {
      if (!(err instanceof FieldError)) throw err;
      fields[key] = err.message;
    }
  }
  if (Object.keys(fields).length) throw new HttpError(422, Object.values(fields)[0], fields);
  return out;
}

class FieldError extends Error {}
const fail = (message) => {
  throw new FieldError(message);
};

const required = (label, max) => (value) => {
  const v = text(value);
  if (!v) fail(`${label} is required.`);
  if (v.length > max) fail(`${label} must be ${max} characters or fewer.`);
  return v;
};
const optional = (label, max) => (value) => {
  const v = text(value);
  if (v.length > max) fail(`${label} must be ${max} characters or fewer.`);
  return v;
};
const oneOf = (label, list) => (value) => {
  if (!list.includes(value)) fail(`${label} must be one of: ${list.join(', ')}.`);
  return value;
};

const email = (value) => {
  const v = text(value).toLowerCase();
  if (!v) fail('Email is required.');
  if (v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) fail('Enter a valid email address.');
  return v;
};

const newPassword = (value) => {
  if (typeof value !== 'string' || !value) fail('Password is required.');
  if (value.length < PASSWORD_MIN) fail(`Password must be at least ${PASSWORD_MIN} characters.`);
  if (value.length > 200) fail('Password must be 200 characters or fewer.');
  return value;
};

export function isTimezone(value) {
  // Intl also accepts raw offsets such as "+05:30", which are not IANA names.
  if (typeof value !== 'string' || !/^[A-Za-z]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const timezone = (value) => {
  if (!isTimezone(value)) fail('Choose a valid IANA timezone, for example Europe/Berlin.');
  return value;
};

const dueDate = (value) => {
  const v = text(value);
  const error = dueDateError(v);
  if (error) fail(error);
  return v || null;
};

const tags = (value) => {
  const list = parseTags(Array.isArray(value) ? value.join(',') : value);
  if (list.length > 20) fail('Use 20 tags or fewer.');
  if (list.some((t) => t.length > 40)) fail('Each tag must be 40 characters or fewer.');
  return list;
};

const projectRules = {
  name: required('Project name', 120),
  description: optional('Description', 2000),
};
const taskRules = {
  title: required('Title', 200),
  description: optional('Description', 5000),
  status: oneOf('Status', STATUSES),
  priority: oneOf('Priority', PRIORITIES),
  tags,
  due_date: dueDate,
};

/** Keeps only the rules for fields that are present, for partial updates. */
const present = (input, rules) =>
  Object.fromEntries(Object.entries(rules).filter(([key]) => input[key] !== undefined));

export const signupInput = (input) =>
  check(input, { name: required('Full name', 100), email, password: newPassword });
export const settingsInput = (input) =>
  check(input, present(input, { name: required('Display name', 100), timezone }));
export const projectInput = (input) => check(input, projectRules);
export const projectPatch = (input) => check(input, present(input, projectRules));
export const taskInput = (input) =>
  check({ status: 'todo', priority: 'medium', ...input }, taskRules);
export const taskPatch = (input) => check(input, present(input, taskRules));
export const commentInput = (input) => check(input, { body: required('Comment', 5000) });

/** Identifies the image from its leading bytes, because names and headers can lie. */
export function imageType(buffer) {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length > 8 && buffer.subarray(0, 8).equals(png)) return 'image/png';
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  return null;
}
