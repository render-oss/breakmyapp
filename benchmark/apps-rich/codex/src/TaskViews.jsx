import React, { useEffect, useRef, useState } from 'react'
import { CalendarDays, CheckCircle2, CircleDashed, CircleDot, GripVertical, MessageSquare, Plus } from 'lucide-react'
import { statuses, priorities } from './shared.mjs'
import { IconButton } from './ui'

export function Status({ status }) {
  const Icon = { todo: CircleDashed, in_progress: CircleDot, done: CheckCircle2 }[status]
  return <span className={'status ' + status}><Icon size={15} />{statuses[status]}</span>
}

export function Priority({ priority }) {
  const value = { low: 1, medium: 2, high: 3 }[priority]
  return <span className={'priority ' + priority}>
    <svg width="15" height="16" viewBox="0 0 15 16" fill="currentColor" aria-hidden="true">
      {[1, 2, 3].map(i => <rect key={i} x={5 * i - 4} y={13 - 4 * i} width="3.3" rx="1" height={1 + 4 * i}
        opacity={i <= value ? 1 : 0.22} />)}
    </svg>
    {priorities[priority]}
  </span>
}

export function Tags({ tags }) {
  if (!tags) return null
  return <div className="tags">{tags.split(', ').map((tag, i) => <span key={i}>{tag}</span>)}</div>
}

export function Due({ task, today }) {
  if (!task.dueDate) return null
  const overdue = task.status !== 'done' && task.dueDate < today
  const date = new Date(task.dueDate + 'T00:00:00Z')
  const label = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  return <time className={'due' + (overdue ? ' overdue' : '')} dateTime={task.dueDate}
    title={(overdue ? 'Overdue · ' : '') + task.dueDate}><CalendarDays size={14} />{label}</time>
}

function CommentCount({ task }) {
  const count = task.comments.length
  return <span className="comment-count" aria-label={`${count} comment${count === 1 ? '' : 's'}`}>
    <MessageSquare size={14} />{count}
  </span>
}

export function TaskList({ tasks, today, openTask }) {
  return <section className="task-list" aria-label="Tasks">
    <div className="task-row list-heading">
      <span>Task</span><span>Status</span><span>Priority</span><span>Due date</span><span>Comments</span>
    </div>
    {tasks.map(task => <article key={task.id} className="task-row">
      <div className="task-title">
        <h3><button onClick={() => openTask(task.id)}>{task.title}</button></h3>
        <Tags tags={task.tags} />
      </div>
      <div><Status status={task.status} /></div>
      <Priority priority={task.priority} />
      {task.dueDate ? <Due task={task} today={today} /> : <span className="no-date">—</span>}
      <CommentCount task={task} />
    </article>)}
  </section>
}

function columnAt(x, y) {
  return document.elementFromPoint(x, y)?.closest('[data-column]')?.dataset.column
}

export function Board({ tasks, today, openTask, archived, newTask, moveTask }) {
  const drag = useRef(null)
  const [over, setOver] = useState(null)
  const [touch, setTouch] = useState(null)

  function end(status) {
    if (drag.current && status) moveTask(drag.current.id, status)
    drag.current = null
    setTouch(null)
    setOver(null)
  }

  // The touch handle leaves the rest of each card available for scrolling.
  useEffect(() => {
    if (!touch) return
    let frame
    function scroll() {
      const direction = touch.y < 70 ? -1 : touch.y > innerHeight - 70 ? 1 : 0
      if (direction) {
        window.scrollBy(0, direction * 8)
        setOver(columnAt(touch.x, touch.y))
        frame = requestAnimationFrame(scroll)
      }
    }
    scroll()
    return () => cancelAnimationFrame(frame)
  }, [touch])

  function touchHandlers(task) {
    return {
      onPointerDown(e) {
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = task
        setTouch({ x: e.clientX, y: e.clientY })
      },
      onPointerMove(e) {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        setOver(columnAt(e.clientX, e.clientY))
        setTouch({ x: e.clientX, y: e.clientY })
      },
      onPointerUp(e) { end(columnAt(e.clientX, e.clientY)) },
      onPointerCancel() { end() }
    }
  }

  return <div className="board">
    {Object.entries(statuses).map(([status, label]) => {
      const group = tasks.filter(task => task.status === status)
      return <section className={'column' + (over === status ? ' drag-over' : '')} key={status}
        data-column={status} aria-label={label}
        onDragOver={event => {
          if (!drag.current || archived) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          setOver(status)
        }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOver(null) }}
        onDrop={event => { event.preventDefault(); end(status) }}>
        <div className="column-heading">
          <h3><Status status={status} /><span className="column-count">{group.length}</span></h3>
          {!archived && <IconButton label={'New task in ' + label} onClick={() => newTask(status)}><Plus size={17} /></IconButton>}
        </div>
        {group.map(task => <article className="task-card" key={task.id} draggable={!archived}
          onDragStart={event => {
            if (archived || touch) return event.preventDefault()
            drag.current = task
            event.dataTransfer.setData('text/plain', String(task.id))
            event.dataTransfer.effectAllowed = 'move'
          }}
          onDragEnd={() => end()}>
          <div className="card-title">
            <h3><button onClick={() => openTask(task.id)}>{task.title}</button></h3>
            {!archived && <span aria-hidden="true" className="drag-handle" {...touchHandlers(task)}><GripVertical size={18} /></span>}
          </div>
          {task.description && <p>{task.description}</p>}
          <Tags tags={task.tags} />
          <div className="card-metadata">
            <Priority priority={task.priority} />
            <Due task={task} today={today} />
            <CommentCount task={task} />
          </div>
        </article>)}
        {!group.length && <div className="empty-column">No tasks</div>}
      </section>
    })}
    {touch && drag.current && <div className="drag-preview" style={{ top: touch.y - 55, left: touch.x }}>{drag.current.title}</div>}
  </div>
}
