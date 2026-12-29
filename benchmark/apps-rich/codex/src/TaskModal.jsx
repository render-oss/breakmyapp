import React, { useRef, useState } from 'react'
import { CalendarDays, ChevronDown, Pencil, Trash2 } from 'lucide-react'
import { api, useAction } from './api'
import { Alert, Avatar, ConfirmDelete, IconButton, Modal } from './ui'
import { priorities, statuses, todayIn, validDueDate } from './shared.mjs'
import { Due, Priority, Status, Tags } from './TaskViews'

function Choice({ name, label, options, value }) {
  return <div className="field">
    <label htmlFor={'task-' + name}>{label}</label>
    <div className="select-box">
      <select id={'task-' + name} name={name} defaultValue={value}>
        {Object.entries(options).map(([key, option]) => <option key={key} value={key}>{option}</option>)}
      </select>
      <ChevronDown />
    </div>
  </div>
}

function TaskEditor({ task, initialStatus, initialPriority, onClose, path, onSaved }) {
  const action = useAction()
  const [dateError, setDateError] = useState(false)
  const title = useRef()
  function save(event) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = Object.fromEntries(new FormData(form))
    if (!fields.title.trim()) {
      action.setError('Title is required.')
      title.current.focus()
      return
    }
    if (fields.dueDate && !validDueDate(fields.dueDate)) {
      setDateError(true)
      form.elements.dueDate.focus()
      return
    }
    action.run(async () => {
      await api(path, task ? 'PATCH' : 'POST', fields)
      onSaved()
    })
  }

  return <Modal title={task ? 'Edit task' : 'New task'} onClose={onClose} className="task-editor">
    <form className="dialog-form" onSubmit={save}>
      <div className="field">
        <label htmlFor="task-title">Title</label>
        <input ref={title} data-focus id="task-title" name="title" placeholder="Task title" required
          defaultValue={task?.title} onChange={() => action.setError('')} />
      </div>
      <div className="field">
        <label htmlFor="task-description">Description <span>(optional)</span></label>
        <textarea id="task-description" name="description" placeholder="Add a description" defaultValue={task?.description} />
      </div>
      <div className="task-choices">
        <Choice label="Status" name="status" options={statuses} value={task?.status ?? initialStatus} />
        <Choice label="Priority" name="priority" options={priorities} value={task?.priority ?? initialPriority} />
      </div>
      <div className="field">
        <label htmlFor="task-tags">Tags <span>(comma-separated)</span></label>
        <input id="task-tags" name="tags" placeholder="Design, mobile, launch" defaultValue={task?.tags} />
      </div>
      <div className="field">
        <label htmlFor="due-date">Due date <span>(optional)</span></label>
        <div className="input-icon">
          <CalendarDays />
          <input id="due-date" name="dueDate" type="text" inputMode="text" autoComplete="off" placeholder="YYYY-MM-DD"
            defaultValue={task?.dueDate} aria-invalid={dateError} aria-describedby={dateError ? 'date-error' : undefined}
            onChange={() => setDateError(false)} />
        </div>
        {dateError && <span id="date-error" role="alert" className="date-error">Enter a valid calendar date in YYYY-MM-DD format.</span>}
      </div>
      <Alert>{action.error}</Alert>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button className="button primary" disabled={action.busy}>{task ? 'Save changes' : 'Create task'}</button>
      </div>
    </form>
  </Modal>
}

function Comments({ task, user, path, reload, archived }) {
  const action = useAction()
  const [text, setText] = useState('')
  const dateFormat = new Intl.DateTimeFormat('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: user.timezone
  })

  function submit(event) {
    event.preventDefault()
    if (!text.trim()) return
    action.run(async () => {
      await api(path + '/comments', 'POST', { body: text })
      setText('')
      await reload()
    })
  }

  function remove(id) {
    action.run(async () => {
      await api(path + '/comments/' + id, 'DELETE')
      await reload()
    })
  }

  return <section className="comments">
    <h3>Comments <span>{task.comments.length}</span></h3>
    {task.comments.map(comment => <div className="comment" key={comment.id}>
      <Avatar size={31} user={user} />
      <div>
        <div className="comment-heading">
          <strong>{user.name}</strong>
          <time dateTime={new Date(comment.createdAt).toISOString()}>{dateFormat.format(comment.createdAt)}</time>
        </div>
        <p>{comment.body}</p>
      </div>
      {!archived && <IconButton label="Delete comment" onClick={() => remove(comment.id)} disabled={action.busy}><Trash2 size={15} /></IconButton>}
    </div>)}
    <Alert>{action.error}</Alert>
    {!archived && <form onSubmit={submit}>
      <textarea value={text} placeholder="Write a comment…" aria-label="Comment"
        onChange={e => setText(e.target.value)} required />
      <button className="button" disabled={!text.trim() || action.busy}>Add comment</button>
    </form>}
  </section>
}

export function TaskModal({ mode, task, project, user, reload, onClose, setModal, ...initial }) {
  const action = useAction()
  const path = '/projects/' + project.id + '/tasks' + (task ? '/' + task.id : '')
  const archived = Boolean(project.archived)
  const finish = () => { onClose(); reload() }
  if (mode !== 'new' && !task) return null
  if (!archived && mode === 'delete') {
    return <ConfirmDelete kind="task" name={task.title} action={action}
      onClose={onClose} onDelete={() => action.run(async () => {
        await api(path, 'DELETE')
        finish()
      })} />
  }
  if (!archived && (mode === 'new' || mode === 'edit')) {
    return <TaskEditor task={task} path={path} onClose={onClose} onSaved={finish} {...initial} />
  }
  if (!task) return null
  return <Modal title="Task details" onClose={onClose} className="task-detail">
    <h3 className="detail-title">{task.title}</h3>
    <div className="detail-meta">
      <Status status={task.status} />
      <Priority priority={task.priority} />
      <Due task={task} today={todayIn(user.timezone)} />
    </div>
    {task.description && <p className="detail-description">{task.description}</p>}
    <Tags tags={task.tags} />
    {!archived && <div className="detail-actions">
      <button className="button" onClick={() => setModal({ mode: 'edit', id: task.id })}>
        <Pencil size={15} />Edit task
      </button>
      <button className="button" onClick={() => setModal({ mode: 'delete', id: task.id })}>
        <Trash2 size={15} />Delete task
      </button>
    </div>}
    <Comments task={task} user={user} reload={reload} path={path} archived={archived} />
  </Modal>
}
