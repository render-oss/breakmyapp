import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { AlertCircle, LoaderCircle, Trash2, X } from 'lucide-react'

export function Brand({ to = '/' }) {
  return <Link to={to} className="brand"><img width="37" height="29" src="/mark.svg" alt="" />Waymark</Link>
}

export function Avatar({ user, size = 36 }) {
  const style = { width: size, height: size, fontSize: size * 0.37 }
  const initials = user.name.split(/\s+/).slice(0, 2).map(word => [...word][0]).join('')
  return user.avatarVersion
    ? <img className="avatar" style={style} alt="Profile" src={`/api/avatar/${user.id}?v=${user.avatarVersion}`} />
    : <span style={style} aria-hidden="true" className="avatar">{initials.toUpperCase()}</span>
}

export function Alert({ children }) {
  return children ? <div role="alert" className="alert"><AlertCircle size={17} />{children}</div> : null
}

export function Loading() {
  return <div className="loading" role="status"><LoaderCircle />Loading…</div>
}

export function IconButton({ label, className = '', children, ...props }) {
  return <button type="button" aria-label={label} title={label} className={'icon-button ' + className} {...props}>
    {children}
  </button>
}

export function Menu({ label, trigger, className = 'icon-button', children }) {
  const [open, setOpen] = useState(false)
  const ref = useRef()
  const button = useRef()
  useEffect(() => {
    if (!open) return
    function outside(event) {
      if (!ref.current.contains(event.target)) setOpen(false)
    }
    function escape(event) {
      if (event.key === 'Escape') {
        setOpen(false)
        button.current.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return <div className="menu" ref={ref}>
    <button ref={button} type="button" className={className} aria-label={label} aria-expanded={open}
      onClick={() => setOpen(!open)}>{trigger}</button>
    {open && <div className="menu-content" onClick={() => setOpen(false)}>{children}</div>}
  </div>
}

export function Modal({ title, onClose, children, className = '' }) {
  const dialog = useRef()
  useLayoutEffect(() => {
    const element = dialog.current
    element.showModal()
    element.querySelector('[data-focus]')?.focus()
    return () => element.close()
  }, [])
  return <dialog ref={dialog} className={className} aria-labelledby="dialog-title"
    onCancel={e => { e.preventDefault(); onClose() }}
    onClick={e => { if (e.target === e.currentTarget) onClose() }}>
    <div className="dialog-body">
      <div className="dialog-heading">
        <h2 id="dialog-title">{title}</h2>
        <IconButton label="Close" onClick={onClose}><X size={20} /></IconButton>
      </div>
      {children}
    </div>
  </dialog>
}

export function ConfirmDelete({ kind, name, action, onClose, onDelete }) {
  return <Modal title={`Delete ${kind}?`} onClose={onClose} className="confirm">
    <p className="delete-message">
      <strong>{name}</strong> and {kind === 'project' ? 'all its tasks and comments' : 'its comments'} will be permanently deleted. This action can’t be undone.
    </p>
    <Alert>{action.error}</Alert>
    <div className="dialog-actions">
      <button data-focus className="button" onClick={onClose}>Cancel</button>
      <button className="button danger-button" onClick={onDelete} disabled={action.busy}><Trash2 size={16} />Delete {kind}</button>
    </div>
  </Modal>
}
