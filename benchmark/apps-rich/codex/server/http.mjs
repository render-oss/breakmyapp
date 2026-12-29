export function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status, display: true })
}

export function field(value, label, required = false) {
  check(typeof value === 'string', `Enter a valid ${label.toLowerCase()}.`)
  const result = value.trim()
  check(!required || result.length > 0, `${label} is required.`)
  return result
}
