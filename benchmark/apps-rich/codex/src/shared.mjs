export const statuses = { todo: 'Todo', in_progress: 'In Progress', done: 'Done' }
export const priorities = { low: 'Low', medium: 'Medium', high: 'High' }
export const avatarMaxBytes = 2 * 1024 * 1024

export function validDueDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function isTimeZone(value) {
  if (typeof value !== 'string' || !/^[a-z]/i.test(value)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

// A deadline is a calendar date. Only the current instant needs conversion.
export function todayIn(timeZone, instant = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(instant)
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return [values.year, values.month, values.day].join('-')
}
