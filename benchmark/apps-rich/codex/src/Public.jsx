import React, { useState } from 'react'
import { Link } from 'react-router'
import { ArrowRight, ArrowUpRight, Check, Eye, EyeOff, Flag, LockKeyhole, Mail, Mountain, Tent, UserRound } from 'lucide-react'
import { Brand, Alert, IconButton } from './ui'
import { api, useAction } from './api'

export function Auth({ signup = false, onSuccess }) {
  const [visible, setVisible] = useState(false)
  const action = useAction()
  function submit(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    if (signup) fields.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    action.run(async () => onSuccess(await api(signup ? '/signup' : '/login', 'POST', fields)))
  }

  return <main className="auth">
    <header className="auth-header">
      <Brand />
      <Link to="/pricing" className="pricing-link">Pricing <ArrowUpRight size={16} /></Link>
    </header>
    <section className="auth-main">
      <div className="auth-form">
        <h1>{signup ? 'Create your account' : 'Welcome back'}</h1>
        <p>{signup ? 'Sign up to plan your projects and tasks.' : 'Log in to your Waymark workspace.'}</p>
        <form onSubmit={submit}>
          {signup && <div className="field">
            <label htmlFor="name">Full name</label>
            <div className="input-icon">
              <UserRound />
              <input id="name" name="name" placeholder="Your full name" autoComplete="name" required />
            </div>
          </div>}
          <div className="field">
            <label htmlFor="email">Email address</label>
            <div className="input-icon">
              <Mail />
              <input id="email" type="email" name="email" autoComplete="email" placeholder="you@company.com" required />
            </div>
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <div className="input-icon">
              <LockKeyhole />
              <input id="password" name="password" type={visible ? 'text' : 'password'} required
                autoComplete={signup ? 'new-password' : 'current-password'}
                placeholder={signup ? 'Create a password' : 'Enter your password'} />
              <IconButton label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>
                {visible ? <EyeOff size={19} /> : <Eye size={19} />}
              </IconButton>
            </div>
          </div>
          <Alert>{action.error}</Alert>
          <button className="button primary" disabled={action.busy}>
            {signup ? 'Create account' : 'Log in'}<ArrowRight size={19} />
          </button>
        </form>
        <div className="auth-alternate">
          {signup ? 'Already have an account? ' : 'Don’t have an account? '}
          <Link className="text-link" to={signup ? '/login' : '/signup'}>{signup ? 'Log in' : 'Sign up'}</Link>
        </div>
      </div>
    </section>
    <div className="art"><img src="/ascent.webp" alt="" fetchPriority="high" /></div>
  </main>
}

const plans = [
  { name: 'Starter', icon: Tent, monthly: 5, annual: 48, description: 'For personal projects.',
    items: ['Project dashboard', 'List and board views', 'Task priorities and due dates'] },
  { name: 'Team', icon: Mountain, monthly: 10, annual: 96, description: 'For teams planning sprints.',
    items: ['Everything in Starter', 'Task comments and tags', 'Search, filters and sorting'] },
  { name: 'Enterprise', icon: Flag, monthly: 20, annual: 192, description: 'For larger project portfolios.',
    items: ['Everything in Team', 'Project archiving', 'CSV task exports'] }
]

export function Pricing({ user }) {
  const [annual, setAnnual] = useState(false)
  return <div className="pricing">
    <header className="public-header shell">
      <Brand />
      {user ? <Link className="button" to="/dashboard">Dashboard</Link> : <div className="auth-links">
        <Link to="/login">Log in</Link>
        <Link className="button primary" to="/signup">Sign up <ArrowRight size={16} /></Link>
      </div>}
    </header>
    <main className="shell">
      <h1>Choose your plan</h1>
      <p>Find the right fit for your workspace.</p>
      <div className="segmented" aria-label="Billing cycle" role="group">
        <button aria-pressed={!annual} onClick={() => setAnnual(false)}>Monthly</button>
        <button aria-pressed={annual} onClick={() => setAnnual(true)}>Annual <span>−20%</span></button>
      </div>
      <div className="plans">
        {plans.map(({ name, icon: Icon, monthly, annual: yearly, description, items }) =>
          <article key={name} className={name === 'Team' ? 'plan featured' : 'plan'}>
            <div className="plan-heading"><Icon size={27} /><h2>{name}</h2></div>
            <p>{description}</p>
            <div className="price" aria-live="polite"><strong>${annual ? yearly : monthly}</strong> / {annual ? 'year' : 'month'}</div>
            <Link to="/signup" className={'button ' + (name === 'Team' ? 'primary' : '')}>
              Get started <ArrowRight size={17} />
            </Link>
            <ul>{items.map(item => <li key={item}><Check size={16} />{item}</li>)}</ul>
          </article>
        )}
      </div>
    </main>
  </div>
}
