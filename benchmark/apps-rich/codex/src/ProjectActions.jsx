import React, { useState } from 'react'
import { Archive, ArchiveRestore, Ellipsis, Pencil, Trash2 } from 'lucide-react'
import { Alert, ConfirmDelete, Menu, Modal } from './ui'
import { api, useAction } from './api'

export function ProjectEditor({ project, onClose, onSaved }) {
  const action = useAction()
  async function submit(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    action.run(async () => {
      if (project) await api('/projects/' + project.id, 'PATCH', fields)
      else await api('/projects', 'POST', fields)
      onSaved()
      onClose()
    })
  }
  return <Modal title={project ? 'Edit project' : 'New project'} onClose={onClose}>
    <form className="dialog-form" onSubmit={submit}>
      <div className="field">
        <label htmlFor="project-name">Project name</label>
        <input id="project-name" data-focus name="name" defaultValue={project?.name}
          placeholder="e.g. Website redesign" required />
      </div>
      <div className="field">
        <label htmlFor="project-description">Description <span>(optional)</span></label>
        <textarea id="project-description" name="description" defaultValue={project?.description}
          placeholder="What’s this project about?" />
      </div>
      <Alert>{action.error}</Alert>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button className="button primary" disabled={action.busy}>{project ? 'Save changes' : 'Create project'}</button>
      </div>
    </form>
  </Modal>
}

export function ProjectActions({ project, onChanged, onDeleted, detail = false }) {
  const [modal, setModal] = useState(null)
  const action = useAction()
  const path = '/projects/' + project.id
  const close = () => { setModal(null); action.setError('') }

  function toggleArchive() {
    action.run(async () => {
      await api(path, 'PATCH', { archived: !project.archived })
      onChanged()
    })
  }

  function remove() {
    action.run(async () => {
      await api(path, 'DELETE')
      close()
      onDeleted()
    })
  }

  return <>
    {project.archived ?
      <button className="button restore" onClick={toggleArchive} disabled={action.busy}>
        <ArchiveRestore size={16} />{detail ? 'Restore project' : 'Restore'}
      </button> :
      <Menu label={`Project options for ${project.name}`} className={detail ? 'button more' : 'icon-button'}
        trigger={<Ellipsis size={20} />}>
        <button onClick={() => setModal('edit')}><Pencil />Edit project</button>
        <button onClick={toggleArchive} disabled={action.busy}><Archive />Archive project</button>
        <button className="danger" onClick={() => setModal('delete')}><Trash2 />Delete project</button>
      </Menu>}
    {modal === 'edit' && <ProjectEditor project={project} onClose={close} onSaved={onChanged} />}
    {modal === 'delete' && <ConfirmDelete kind="project" name={project.name} onClose={close} action={action} onDelete={remove} />}
    {!modal && action.error && <Alert>{action.error}</Alert>}
  </>
}
