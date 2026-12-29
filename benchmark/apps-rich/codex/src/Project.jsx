import React, { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import {
  Archive, ArrowDownWideNarrow, ArrowLeft, ChevronDown, Columns3, Download,
  List, ListChecks, Plus, Search, SearchX, X
} from 'lucide-react'
import { api, useAction, useResource } from './api'
import { Alert, IconButton, Loading } from './ui'
import { ProjectActions } from './ProjectActions'
import { statuses, priorities, todayIn } from './shared.mjs'
import { filterTasks, downloadCSV } from './tasks.mjs'
import { Board, TaskList } from './TaskViews'
import { TaskModal } from './TaskModal'

const resetFilters = { search: '', status: '', priority: '' }
const defaults = { ...resetFilters, view: 'list', sort: 'newest' }

function usePreferences(key) {
  const [options, setOptions] = useState(() => {
    try { return { ...defaults, ...JSON.parse(localStorage.getItem(key)) } }
    catch { return defaults }
  })
  function update(changes) {
    const next = { ...options, ...changes }
    setOptions(next)
    try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* Storage disabled */ }
  }
  return [options, update]
}

function Selector({ label, value, options, onChange, sort }) {
  return <div className={'select-box' + (sort ? ' sort' : '')}>
    {sort && <ArrowDownWideNarrow size={16} />}
    <select value={value} onChange={e => onChange(e.target.value)} aria-label={label} title={label}>
      {Object.entries(options).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select>
    <ChevronDown />
  </div>
}

function TaskControls({ options, update, searchRef }) {
  return <div className="task-controls">
    <div className="segmented" aria-label="Task view" role="group">
      <button onClick={() => update({ view: 'list' })} aria-pressed={options.view === 'list'}><List size={17} />List</button>
      <button onClick={() => update({ view: 'board' })} aria-pressed={options.view === 'board'}><Columns3 size={17} />Board</button>
    </div>
    <div className="input-icon search">
      <Search />
      <input ref={searchRef} aria-label="Search tasks" placeholder="Search tasks" value={options.search}
        onChange={e => update({ search: e.target.value })} />
      {options.search
        ? <IconButton label="Clear search" onClick={() => { update({ search: '' }); searchRef.current.focus() }}><X size={16} /></IconButton>
        : <kbd>/</kbd>}
    </div>
    <div className="filters">
      <Selector label="Filter by status" value={options.status} options={{ '': 'All statuses', ...statuses }}
        onChange={status => update({ status })} />
      <Selector label="Filter by priority" value={options.priority} options={{ '': 'All priorities', ...priorities }}
        onChange={priority => update({ priority })} />
      <Selector sort label="Sort by" value={options.sort} options={{ newest: 'Newest', due_date: 'Due date', priority: 'Priority' }}
        onChange={sort => update({ sort })} />
    </div>
  </div>
}

function TaskWorkspace({ project, user, reload }) {
  const navigate = useNavigate()
  const [options, update] = usePreferences(`waymark:${user.id}:project:${project.id}`)
  const [modal, setModal] = useState(null)
  const searchRef = useRef()
  const move = useAction()
  const archived = Boolean(project.archived)
  const newTask = status => setModal({ mode: 'new', status: status || options.status || 'todo' })
  const openTask = id => setModal({ mode: 'detail', id })
  const chosen = project.tasks.find(task => task.id === modal?.id)
  useEffect(() => {
    function keydown(event) {
      if (modal || event.metaKey || event.ctrlKey || event.altKey || event.isComposing ||
          event.target.matches('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return
      if (event.key === '/') {
        event.preventDefault()
        searchRef.current.focus()
      }
      if (event.key === 'n' && !archived) {
        event.preventDefault()
        setModal({ mode: 'new', status: options.status || 'todo' })
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [modal, archived, options.status])

  function moveTask(id, status) {
    const task = project.tasks.find(t => t.id === id)
    if (!task || archived || status === task.status) return
    move.run(async () => {
      await api(`/projects/${project.id}/tasks/${task.id}`, 'PATCH', { status })
      await reload()
    })
  }

  const tasks = filterTasks(project.tasks, options)
  const display = { tasks, openTask, today: todayIn(user.timezone) }
  return <>
    <div className="project-heading">
      <div className="project-intro">
        <h1>{project.name}</h1>
        {project.description && <p>{project.description}</p>}
      </div>
      <div className="project-actions">
        <button className="button" onClick={() => downloadCSV(project)}><Download size={16} />Export CSV</button>
        {!archived && <button className="button primary" onClick={() => newTask()} title="New task (n)"><Plus size={18} />New task</button>}
        <ProjectActions project={project} detail onChanged={reload} onDeleted={() => navigate('/dashboard', { replace: true })} />
      </div>
    </div>
    {archived && <div className="archived-notice"><Archive size={17} />This project is archived and read-only. Restore it to make changes.</div>}
    <TaskControls options={options} update={update} searchRef={searchRef} />
    <Alert>{move.error}</Alert>
    {!tasks.length && project.tasks.length > 0
      ? <div className="empty-panel">
          <SearchX size={32} /><h3>No matching tasks</h3>
          <button className="text-link" onClick={() => update(resetFilters)}>Clear search and filters</button>
        </div>
      : options.view === 'board'
        ? <Board {...display} newTask={newTask} archived={archived} moveTask={moveTask} />
        : tasks.length ? <TaskList {...display} />
          : <div className="empty-panel">
              <ListChecks size={34} /><h3>No tasks yet</h3>
              {!archived && <p>Add a new task to start planning this project.</p>}
            </div>}
    {modal && <TaskModal key={modal.mode} mode={modal.mode} task={chosen} project={project} user={user}
      onClose={() => setModal(null)} reload={reload} setModal={setModal} initialStatus={modal.status}
      initialPriority={options.priority || 'medium'} />}
  </>
}

export default function Project({ id, user }) {
  const { data, reload, error } = useResource('/projects/' + id)
  return <main className="shell page project">
    <Link to="/dashboard" className="back-link"><ArrowLeft size={16} />All projects</Link>
    {error ? <Alert>{error}</Alert> : data ? <TaskWorkspace project={data} user={user} reload={reload} /> : <Loading />}
  </main>
}
