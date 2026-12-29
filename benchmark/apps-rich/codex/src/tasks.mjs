const ranking = { high: 0, medium: 1, low: 2 }

export function filterTasks(tasks, { search, status, priority, sort }) {
  const query = search.trim().toLowerCase()
  const selected = tasks.filter(t =>
    (!status || t.status === status) &&
    (!priority || t.priority === priority) &&
    (!query || [t.title, t.description, t.tags].some(text => text.toLowerCase().includes(query)))
  )
  return selected.sort((a, b) => {
    if (sort === 'priority') return ranking[a.priority] - ranking[b.priority] || b.id - a.id
    if (sort === 'due_date') return (a.dueDate || 'z').localeCompare(b.dueDate || 'z') || b.id - a.id
    return b.id - a.id
  })
}

function csvField(value) {
  let text = String(value)
  if (/^\s*[=+@-]/.test(text)) text = "'" + text
  return '"' + text.replaceAll('"', '""') + '"'
}

export function taskCSV(tasks) {
  const rows = tasks.map(t => [t.title, t.description, t.status, t.priority, t.tags, t.dueDate, t.comments.length])
  return ['Title,Description,Status,Priority,Tags,Due date,Comments',
    ...rows.map(row => row.map(csvField).join(','))
  ].join('\r\n') + '\r\n'
}

export function downloadCSV(project) {
  const blob = new Blob([taskCSV(project.tasks)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = (project.name.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 80) || 'project') + '-tasks.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
