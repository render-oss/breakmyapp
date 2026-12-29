import React, { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { CalendarDays, CheckCircle2, CircleDashed, Clock3, Folder, Folders, Plus } from 'lucide-react'
import { useResource } from './api'
import { Alert, Loading } from './ui'
import { ProjectActions, ProjectEditor } from './ProjectActions'
import { todayIn } from './shared.mjs'

function Summary({ projects }) {
  const count = key => projects.reduce((sum, project) => sum + project[key], 0)
  const stats = [
    ['Active projects', projects.length, Folders, 'orange'],
    ['Open tasks', count('open'), CircleDashed, 'blue'],
    ['Completed tasks', count('completed'), CheckCircle2, 'green'],
    ['Overdue tasks', count('overdue'), Clock3, 'red']
  ]
  return <div className="summary" aria-label="Summary for active projects">
    {stats.map(([label, value, Icon, color]) => <div key={label} className="stat">
      <div><span>{label}</span><strong>{value}</strong></div>
      <span className={'stat-icon ' + color}><Icon size={21} /></span>
    </div>)}
  </div>
}

function ProjectCard({ project, reload }) {
  const { name, id, description, completed, open, archived } = project
  const color = archived ? 'gray' : ['blue', 'orange', 'green', 'purple'][(id - 1) % 4]
  return <article className="project-card">
    <div className="card-heading">
      <span className={'project-icon ' + color}><Folder size={22} /></span>
      <ProjectActions project={project} onChanged={reload} onDeleted={reload} />
    </div>
    <h3><Link to={'/projects/' + id}>{name}</Link></h3>
    {description && <p>{description}</p>}
    <div className="task-counts">
      <div className="progress-line">
        <div style={{ width: (completed / (open + completed || 1)) * 100 + '%' }} />
      </div>
      <span><CircleDashed size={15} />{open} open</span>
      <span><CheckCircle2 size={15} />{completed} completed</span>
    </div>
  </article>
}

function EmptyProjects({ archived, any }) {
  return <div className="empty-panel">
    <svg className="folder-art" viewBox="0 0 160 108" aria-hidden="true">
      <path fill="#fdf1e4" d="M22 92a59 59 0 1 1 116 0Z"/>
      <g fill="none" stroke="#eccdae" strokeWidth="1.4" strokeLinecap="round">
        <path d="M10 94h140M23 101h23m7 0h20m32 0h34M10 44h11m-5.5-5.5v11m115-30h8m-4-4v8"/>
      </g>
      <g stroke="#203954" strokeWidth="1.8" strokeLinejoin="round">
        <path fill="#ff9354" d="M29 39a6 6 0 0 1 6-6h23l10 9h49q6 0 6 6v40H35a6 6 0 0 1-6-6Z"/>
        <g transform="rotate(-8 83 46)">
          <rect x="49" y="23" width="69" height="51" rx="4" fill="white"/>
          <circle cx="94" cy="38" r="8" fill="#ff6428" stroke="none"/>
          <path d="m53 53 20-17 17 16 10-6 14 13v9H53Z" fill="#a4c6de"/>
        </g>
        <path d="M31 89 43 57a6 6 0 0 1 6-4h82a4 4 0 0 1 4 6l-11 30a7 7 0 0 1-7 5H36q-5 0-5-5Z" fill="#ffba7c"/>
        <path d="M83 66 72 82h21Z" fill="#fff7ed"/>
      </g>
    </svg>
    <h3>{archived ? 'No archived projects' : any ? 'No active projects' : 'No projects yet'}</h3>
    <p>{archived ? 'Projects you archive will appear here.' : 'Create a project to start organizing your tasks.'}</p>
  </div>
}

export default function Dashboard({ user }) {
  const { data: projects, reload, error } = useResource('/projects')
  const [archived, setArchived] = useState(false)
  const [creating, setCreating] = useState(false)
  const [day, setDay] = useState(() => todayIn(user.timezone))
  useEffect(() => {
    function refreshDate() {
      const today = todayIn(user.timezone)
      if (today !== day) {
        setDay(today)
        reload()
      }
    }
    const timer = setInterval(refreshDate, 30000)
    window.addEventListener('focus', refreshDate)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refreshDate)
    }
  }, [day, reload, user.timezone])
  if (error) return <main className="shell"><Alert>{error}</Alert></main>
  if (!projects) return <Loading />
  const active = projects.filter(p => !p.archived)
  const filtered = archived ? projects.filter(p => p.archived) : active
  return <main className="shell page dashboard">
    <div className="page-heading">
      <h1>Dashboard</h1>
      <div className="today"><CalendarDays size={16} />{new Date(day).toLocaleDateString('en-US', {
        weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC'
      })}</div>
    </div>
    <Summary projects={active} />
    <section>
      <div className="projects-heading">
        <h2>Projects</h2>
        <button className="button primary" onClick={() => setCreating(true)}><Plus size={18} />New project</button>
      </div>
      <div className="tabs" role="group" aria-label="Project status">
        <button aria-pressed={!archived} onClick={() => setArchived(false)}>Active <span>{active.length}</span></button>
        <button aria-pressed={archived} onClick={() => setArchived(true)}>Archived <span>{projects.length - active.length}</span></button>
      </div>
      {filtered.length ? <div className="project-grid">
        {filtered.map(project => <ProjectCard key={project.id} project={project} reload={reload} />)}
      </div> : <EmptyProjects archived={archived} any={projects.length > 0} />}
    </section>
    {creating && <ProjectEditor onClose={() => setCreating(false)} onSaved={() => {setArchived(false); reload()}} />}
  </main>
}
