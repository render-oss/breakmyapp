import React, { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router'
import { ChevronDown, Grid2X2, LogOut, Settings as Gear } from 'lucide-react'
import { useResource, setAccount, api, useAction } from './api'
import { Brand, Avatar, Menu, Alert, Loading } from './ui'
import { Auth, Pricing } from './Public'
import Dashboard from './Dashboard'
import Project from './Project'
import Settings from './Settings'
import './base.css'
import './public.css'
import './workspace.css'
import './tasks.css'

function Header({ user, signOut }) {
  const action = useAction()
  return <>
    <header className="app-header">
      <div className="shell">
        <Brand to="/dashboard" />
        <nav aria-label="Workspace">
          <NavLink to="/dashboard" className="nav-link"><Grid2X2 size={17} />Dashboard</NavLink>
          <NavLink to="/settings" className="nav-link"><Gear size={17} />Settings</NavLink>
        </nav>
        <Menu label="Account menu" className="account-button" trigger={<>
          <Avatar user={user} /><span>{user.name}</span><ChevronDown size={15} />
        </>}>
          <div className="account-info"><strong>{user.name}</strong>{user.email}</div>
          <Link to="/dashboard"><Grid2X2 />Dashboard</Link>
          <Link to="/settings"><Gear />Settings</Link>
          <button onClick={() => action.run(signOut)}><LogOut />Log out</button>
        </Menu>
      </div>
    </header>
    <Alert>{action.error}</Alert>
  </>
}

function ProjectPage({ user }) {
  const { id } = useParams()
  return <Project key={id} id={id} user={user} />
}

function App() {
  const { data: user, setData, error } = useResource('/me')
  const navigate = useNavigate()
  const { pathname } = useLocation()
  useEffect(() => {
    window.scrollTo(0, 0)
    const names = { '/': 'Log in', '/login': 'Log in', '/signup': 'Sign up', '/pricing': 'Pricing',
      '/dashboard': 'Dashboard', '/settings': 'Settings' }
    document.title = (names[pathname] || 'Project') + ' · Waymark'
  }, [pathname])
  useEffect(() => {
    function checkSession(event) {
      if (event.key === 'waymark-session') window.location.reload()
    }
    window.addEventListener('storage', checkSession)
    return () => window.removeEventListener('storage', checkSession)
  }, [])

  if (error) return <main className="shell"><Alert>{error}</Alert></main>
  if (user === undefined) return <Loading />
  setAccount(user)
  function authChange(next) {
    setData(next)
    navigate(next ? '/dashboard' : '/login', { replace: true })
    try { localStorage.setItem('waymark-session', String(Date.now())) } catch { /* Storage disabled */ }
  }
  async function signOut() {
    await api('/logout', 'POST')
    authChange(null)
  }

  return <Routes>
    <Route path="/pricing" element={<Pricing user={user} />} />
    <Route path="/signup" element={<Auth key="signup" signup onSuccess={authChange} />} />
    <Route path="/login" element={user ? <Navigate to="/dashboard" replace /> : <Auth onSuccess={authChange} />} />
    <Route path="/" element={user ? <Navigate to="/dashboard" replace /> : <Auth onSuccess={authChange} />} />
    <Route path="*" element={!user ? <Navigate to="/login" replace /> :
      <div className="workspace">
        <Header user={user} signOut={signOut} />
        <Routes>
          <Route path="/dashboard" element={<Dashboard user={user} />} />
          <Route path="/projects/:id" element={<ProjectPage user={user} />} />
          <Route path="/settings" element={<Settings user={user} onUpdate={setData} />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </div>}
    />
  </Routes>
}

createRoot(document.getElementById('root')).render(<BrowserRouter><App /></BrowserRouter>)
