const icons = {
 grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
 settings:'<path d="m9 3-1 3-3 1v4l-2 1 2 3v3l3 1 1 2h5l1-2 3-1v-3l2-3-2-1V7l-3-1-1-3Z"/><circle cx="11.5" cy="12" r="3"/>',
 layers:'<path d="m12 3 10 6-10 6L2 9Z"/><path d="m2 14 10 6 10-6M2 19l10 6 10-6" transform="translate(0 -2)"/>',
 plus:'<path d="M12 5v14M5 12h14"/>', arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>', chevron:'<path d="m9 5 7 7-7 7"/>', down:'<path d="m6 9 6 6 6-6"/>',
 check:'<path d="m5 12 4 4L19 6"/>', circle:'<circle cx="12" cy="12" r="8"/>', archive:'<path d="M4 8v12h16V8M3 3h18v5H3zM9 12h6"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', folder:'<path d="M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/>',
 dots:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>', close:'<path d="m6 6 12 12M6 18 18 6"/>',
 flag:'<path d="M5 21V4m0 0c5-4 9 4 15 0v10c-6 4-10-4-15 0"/>', trash:'<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
 leaf:'<path d="M20 3C7 2 2 9 6 16s15 2 14-13ZM5 21 16 10"/>', spark:'<path d="m12 3 2.3 6.7L21 12l-6.7 2.3L12 21l-2.3-6.7L3 12l6.7-2.3Z"/>',
 globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>', code:'<path d="m8 6-6 6 6 6m8-12 6 6-6 6M14 3l-4 18"/>',
 pen:'<path d="m16 3 5 5-12 12-6 1 1-6Z M13 6l5 5"/>', calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 11h18"/>', menu:'<path d="M4 6h16M4 12h16M4 18h16"/>', logout:'<path d="M9 3H4v18h5m5-14 5 5-5 5M8 12h12"/>'
};
const icon = (name, cls='') => `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.folder}</svg>`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let user = null, projects = [], filter = 'active', page = location.pathname, busy = false;
const preview = [
 {id:'p1',name:'Website redesign',color:0,createdAt:'2026-11-02',tasks:Array.from({length:12},(_,i)=>({done:i<8}))},
 {id:'p2',name:'Mobile app',color:1,createdAt:'2026-11-04',tasks:Array.from({length:18},(_,i)=>({done:i<6}))},
 {id:'p3',name:'Brand identity',color:2,createdAt:'2026-11-06',tasks:Array.from({length:8},(_,i)=>({done:i<5}))},
 {id:'p4',name:'Q4 marketing',color:3,createdAt:'2026-11-01',tasks:Array.from({length:10},(_,i)=>({done:i<3}))},
 {id:'p5',name:'Product launch',color:4,createdAt:'2026-11-05',tasks:Array.from({length:14},(_,i)=>({done:i<10}))}
];
const colors = ['purple','blue','peach','green','pink','yellow'];
const symbols = ['globe','code','pen','flag','spark','folder'];
async function api(url, method='GET', body) {
 const r = await fetch('/api'+url,{method,headers:{'Content-Type':'application/json'},...(body ? {body:JSON.stringify(body)} : {})});
 const data = await r.json(); if (!r.ok) throw Error(data.error || 'Please try again.'); return data;
}
function toast(message) { const el = document.querySelector('#toast'); el.textContent=message; el.classList.add('visible'); clearTimeout(window.toastTimer); window.toastTimer=setTimeout(()=>el.classList.remove('visible'),3500); }
function go(to) { page=to; history.pushState({},'',to); render(); window.scrollTo(0,0); }
window.addEventListener('popstate',()=>{page=location.pathname;render();});
const initials = name => name.trim().split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase();
function render() {
 const route = page === '/pricing' ? 'pricing' : page === '/settings' ? 'settings' : 'projects';
 const list = user ? projects : preview;
 document.title = `${route === 'pricing' ? 'Pricing' : route === 'settings' ? 'Settings' : 'Projects'} · Taskly`;
 document.querySelector('#app').innerHTML = `
 <aside class="sidebar"><a href="/" class="logo" data-nav="/" aria-label="Taskly home"><span class="logo-mark"><i></i><i></i><i></i><i></i></span>taskly<span class="logo-dot">.</span></a>
 <div class="workspace"><span class="workspace-icon">W</span><div>My workspace<span>Let’s make things happen</span></div>${icon('down')}</div>
 <div class="nav-label">WORKSPACE</div><nav><a href="/" data-nav="/" class="nav-item ${route==='projects'?'selected':''}">${icon('grid')}<span>Projects</span><span class="nav-count">${list.filter(p=>!p.archived).length}</span></a><a href="/settings" data-nav="/settings" class="nav-item ${route==='settings'?'selected':''}">${icon('settings')}<span>Settings</span></a></nav>
 <div class="sidebar-bottom"><div class="upgrade-card"><span class="upgrade-icon">${icon('spark')}</span><strong>A little more room to grow.</strong><p>Find the right plan for your next big idea.</p><a href="/pricing" data-nav="/pricing">Explore plans ${icon('arrow')}</a></div><a href="/pricing" data-nav="/pricing" class="nav-item ${route==='pricing'?'selected':''}">${icon('layers')}<span>Plans & pricing</span></a><div class="profile"><span class="avatar">${user?esc(initials(user.name)):'Y'}</span><div><strong>${user?esc(user.name):'Your workspace'}</strong><span>${user?'Personal workspace':'A fresh start awaits'}</span></div><button class="icon-button" data-action="${user?'logout':'login'}" aria-label="${user?'Log out':'Log in'}">${icon(user?'logout':'arrow')}</button></div></div></aside>
 <div class="main-shell"><header class="topbar"><button class="icon-button mobile-menu" aria-label="Toggle navigation" data-action="menu">${icon('menu')}</button><div class="breadcrumbs">Workspace ${icon('chevron')} <strong>${route==='pricing'?'Plans & pricing':route==='settings'?'Settings':'Projects'}</strong>${page.startsWith('/projects/')?`${icon('chevron')} <strong class="crumb-project">${esc(projects.find(p=>page.endsWith(p.id))?.name||'Project')}</strong>`:''}</div><div class="header-right"><span class="small-motto">A little more organized.</span>${user?`<span class="avatar top-avatar" title="${esc(user.name)}">${esc(initials(user.name))}</span>`:`<button class="text-button" data-action="login">Log in</button><button class="button small" data-action="signup">Get started ${icon('arrow')}</button>`}</div></header>
 <main>${route==='pricing'?pricing():route==='settings'?settings():page.startsWith('/projects/')?projectView():dashboard(list)}</main><footer><span>Made for a calmer kind of productive.</span><span class="footer-brand">${icon('leaf')} A little progress, every day.</span></footer></div>`;
 bind();
}
function dashboard(list) {
 const active = list.filter(p=>!p.archived); const tasks=active.flatMap(p=>p.tasks); const done=tasks.filter(t=>t.done).length;
 const filtered=list.filter(p=>filter==='archived'?p.archived:!p.archived);
 return `<div class="page-heading"><div><div class="eyebrow"><span class="live-dot"></span> YOUR SPACE TO MAKE PROGRESS</div><h1>Big ideas. Clear next steps<span>.</span></h1><p>A home for your projects, and a little more headspace for you.</p></div><button class="button" data-action="create">${icon('plus')} New project</button></div>
 ${!user?`<div class="preview-banner"><span>${icon('spark')} You’re viewing a sample workspace. Your next great project starts here.</span><button data-action="signup">Make it yours ${icon('arrow')}</button></div>`:''}
 <section class="stats" aria-label="Workspace overview"><div class="stat"><span class="stat-icon purple">${icon('folder')}</span><div><span>Active projects</span><strong>${active.length}<small>ideas in motion</small></strong></div></div><div class="stat"><span class="stat-icon peach">${icon('clock')}</span><div><span>Open tasks</span><strong>${tasks.length-done}<small>one step at a time</small></strong></div></div><div class="stat"><span class="stat-icon green">${icon('check')}</span><div><span>Completed tasks</span><strong>${done}<small>little wins, adding up</small></strong></div></div></section>
 <section class="projects-section"><div class="section-top"><div class="section-title"><h2>Your projects</h2><span class="count-badge">${filtered.length}</span></div><div class="tabs" role="group" aria-label="Project status"><button class="${filter==='active'?'active':''}" data-filter="active">${icon('folder')} Active</button><button class="${filter==='archived'?'active':''}" data-filter="archived">${icon('archive')} Archived</button></div></div><div class="project-grid">${filtered.map(card).join('')}<button class="new-project-card" data-action="create"><span>${icon('plus')}</span><strong>Create a new project</strong><small>Give your next idea a place to grow.</small></button></div>${filtered.length===0?`<p class="empty-caption">${filter==='archived'?'No archived projects. Projects you archive will appear here.':'A clean slate. Create your first project to get started.'}</p>`:''}</section>
 <div class="bottom-note">${icon('leaf')}<span>You don’t have to do it all today. Just take the next step.</span></div>`;
}
function card(p) {
 const completed=p.tasks.filter(t=>t.done).length, total=p.tasks.length, percent=total?Math.round(completed/total*100):0, c=colors[p.color%6];
 return `<article class="project-card"><div class="card-top"><span class="project-symbol ${c}">${icon(symbols[p.color%6])}</span><div class="project-menu"><button class="icon-button" data-action="project-menu" data-id="${p.id}" aria-label="Actions for ${esc(p.name)}" aria-expanded="false">${icon('dots')}</button><div class="dropdown" hidden><button data-action="rename" data-id="${p.id}">${icon('pen')} Rename project</button><button data-action="archive" data-id="${p.id}">${icon('archive')} ${p.archived?'Restore':'Archive'} project</button></div></div></div><a href="/projects/${p.id}" data-project="${p.id}" class="project-title">${esc(p.name)}</a><p class="task-summary">${total} tasks <span>·</span> ${completed} completed</p><div class="progress-label"><span>Progress</span><strong>${percent}%</strong></div><div class="progress-track"><span class="${c}" style="width:${percent}%"></span></div><div class="card-bottom"><span class="status-tag ${p.archived?'archived':''}"><i></i>${p.archived?'Archived':'In progress'}</span><a href="/projects/${p.id}" data-project="${p.id}" class="card-open" aria-label="Open ${esc(p.name)}">${icon('arrow')}</a></div></article>`;
}
function projectView() {
 const p=projects.find(p=>page===`/projects/${p.id}`);
 if(!user) return `<div class="center-empty">${icon('folder')}<h1>Your projects live here.</h1><p>Log in to see your workspace and pick up where you left off.</p><button class="button" data-action="login">Log in ${icon('arrow')}</button></div>`;
 if(!p) return `<div class="center-empty"><h1>Project not found</h1><a href="/" data-nav="/" class="button">Back to projects</a></div>`;
 const done=p.tasks.filter(t=>t.done).length;
 return `<a href="/" data-nav="/" class="back-link">← All projects</a><div class="page-heading project-heading"><div><span class="project-symbol ${colors[p.color%6]}">${icon(symbols[p.color%6])}</span><h1>${esc(p.name)}</h1><p>${done} of ${p.tasks.length} tasks complete. ${p.archived?'This project is archived.':'A little progress, every day.'}</p></div><div class="heading-actions"><button class="button secondary" data-action="rename" data-id="${p.id}">${icon('pen')} Rename</button><button class="button secondary" data-action="archive" data-id="${p.id}">${icon('archive')} ${p.archived?'Restore':'Archive'}</button></div></div><section class="task-panel"><div class="task-panel-heading"><h2>Project tasks <span class="count-badge">${p.tasks.length}</span></h2>${!p.archived?`<button class="button small" data-action="add-task" data-id="${p.id}">${icon('plus')} Add task</button>`:''}</div>${p.tasks.length?`<div class="task-list">${[...p.tasks].sort((a,b)=>Number(a.done)-Number(b.done)).map(t=>`<div class="task-row ${t.done?'done':''}"><button class="task-checkbox ${t.done?'checked':''}" data-action="toggle-task" data-id="${t.id}" data-project-id="${p.id}" aria-label="Mark ${esc(t.title)} ${t.done?'incomplete':'complete'}" aria-pressed="${t.done}">${t.done?icon('check'):''}</button><span class="task-title">${esc(t.title)}</span><div class="task-meta">${t.dueDate?`<span class="due-date">${icon('calendar')} ${new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(t.dueDate+'T12:00:00Z'))}</span>`:''}<span class="priority ${t.priority}">${icon('flag')}${t.priority}</span><button class="icon-button delete-task" data-action="delete-task" data-id="${t.id}" data-project-id="${p.id}" aria-label="Delete ${esc(t.title)}">${icon('trash')}</button></div></div>`).join('')}</div>`:`<div class="task-empty"><span class="empty-icon">${icon('check')}</span><h3>A little space for your next steps.</h3><p>${p.archived?'Restore this project to add tasks.':'Add your first task and turn this idea into progress.'}</p></div>`}</section>`;
}
function settings() {
 if(!user) return `<div class="center-empty"><span class="empty-icon">${icon('settings')}</span><h1>Make yourself at home.</h1><p>Log in to update your display name and timezone.</p><button class="button" data-action="login">Log in ${icon('arrow')}</button></div>`;
 const zones=[...new Set([user.timezone,'UTC',...Intl.supportedValuesOf('timeZone')])];
 return `<div class="page-heading"><div><div class="eyebrow">YOUR WORKSPACE, YOUR WAY</div><h1>A few personal touches<span>.</span></h1><p>Keep your profile and timezone up to date.</p></div></div><section class="settings-panel"><div class="panel-intro"><span class="avatar large">${esc(initials(user.name))}</span><div><h2>Your profile</h2><p>${esc(user.email)}</p></div></div><form id="settings-form"><label>Display name<input name="name" value="${esc(user.name)}" maxlength="80" required autocomplete="name"></label><label>Timezone<select name="timezone">${zones.map(z=>`<option value="${esc(z)}" ${z===user.timezone?'selected':''}>${esc(z.replaceAll('_',' '))}</option>`).join('')}</select><span class="field-hint">Choose the timezone you work in.</span></label><div class="form-error" role="alert"></div><div class="form-footer"><button class="button" type="submit">Save changes ${icon('check')}</button></div></form></section>`;
}
function pricing() {
 return `<div class="pricing-heading"><div class="eyebrow">ROOM FOR WHAT’S NEXT</div><h1>Small steps. Big possibilities<span>.</span></h1><p>Simple plans for wherever your work takes you.</p></div><div class="pricing-grid">${[
 {name:'Free',desc:'A little structure to get you started.',price:'0',features:['Personal project workspace','Projects and task lists','Task priorities and due dates','Your own pace, always'],cta:'Start for free'},
 {name:'Pro',desc:'More room for your ideas to grow.',price:'12',features:['Everything in Free','An organized home for your projects','Keep priorities in focus','Archive projects as you go'],cta:'Get started with Pro',popular:true},
 {name:'Business',desc:'A clear path for your next chapter.',price:'24',features:['Everything in Pro','Projects for your daily work','A clear view of task progress','Your workspace, your timezone'],cta:'Get started with Business'}
 ].map(p=>`<section class="pricing-card ${p.popular?'featured':''}">${p.popular?'<div class="popular-label">A LITTLE MORE POSSIBILITY</div>':''}<span class="plan-icon ${p.popular?'peach':'purple'}">${icon(p.name==='Free'?'leaf':p.name==='Pro'?'spark':'layers')}</span><h2>${p.name}</h2><p>${p.desc}</p><div class="plan-price">$${p.price}<span>/ month</span></div><span class="billing-note">${p.price==='0'?'Free to get started':'Per person, billed monthly'}</span><button class="button ${p.popular?'':'secondary'}" data-action="signup">${p.cta} ${icon('arrow')}</button><div class="plan-divider"></div><ul>${p.features.map(f=>`<li>${icon('check')}${f}</li>`).join('')}</ul></section>`).join('')}</div><p class="pricing-note">Every great project starts with a first step.</p>`;
}
function openModal(content) {
 window.previousFocus=document.activeElement;
 document.querySelector('#modal-root').innerHTML=`<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><button class="icon-button modal-close" data-action="close-modal" aria-label="Close dialog">${icon('close')}</button>${content}</section></div>`;
 bindModal(); setTimeout(()=>document.querySelector('.modal input')?.focus(),20);
}
function closeModal() { document.querySelector('#modal-root').innerHTML=''; window.previousFocus?.focus(); }
function auth(mode='signup') {
 const signup=mode==='signup';
 openModal(`<span class="modal-symbol peach">${icon('spark')}</span><div class="eyebrow">A LITTLE MORE ORGANIZED</div><h2 id="modal-title">${signup?'Good things start here.':'Welcome back.'}</h2><p class="modal-description">${signup?'Create your account. Give your ideas a home.':'Your projects are right where you left them.'}</p><form id="auth-form" data-mode="${mode}">${signup?'<label>Your name<input name="name" autocomplete="name" placeholder="Alex Morgan" maxlength="80" required></label>':''}<label>Email address<input name="email" type="email" autocomplete="email" placeholder="you@example.com" required maxlength="254"></label><label>Password<input name="password" type="password" autocomplete="${signup?'new-password':'current-password'}" placeholder="${signup?'At least 8 characters':'Your password'}" minlength="${signup?'8':'1'}" maxlength="200" required></label><div class="form-error" role="alert"></div><button type="submit" class="button full">${signup?'Create your account':'Log in'} ${icon('arrow')}</button></form><p class="auth-switch">${signup?'Already have an account?':'New around here?'} <button data-action="${signup?'login':'signup'}">${signup?'Log in':'Create an account'}</button></p>`);
}
function projectModal(id) {
 if(!user) return auth();
 const p=projects.find(p=>p.id===id);
 openModal(`<span class="modal-symbol purple">${icon(p?'pen':'folder')}</span><h2 id="modal-title">${p?'A new name. Same big idea.':'Give your idea a home.'}</h2><p class="modal-description">${p?'Choose a name that feels right for your project.':'Every great project starts with a first step.'}</p><form id="project-form" data-id="${p?.id||''}"><label>Project name<input name="name" placeholder="e.g. Website redesign" value="${esc(p?.name||'')}" maxlength="120" required></label><div class="form-error" role="alert"></div><div class="modal-actions"><button type="button" class="button secondary" data-action="close-modal">Cancel</button><button type="submit" class="button">${p?'Save changes':'Create project'} ${icon(p?'check':'plus')}</button></div></form>`);
}
function taskModal(id) {
 openModal(`<span class="modal-symbol green">${icon('check')}</span><h2 id="modal-title">One step closer.</h2><p class="modal-description">Make a little room for your next to-do.</p><form id="task-form" data-id="${id}"><label>Task title<input name="title" placeholder="What needs to happen?" maxlength="240" required></label><div class="form-columns"><label>Due date <span class="optional">(optional)</span><input name="dueDate" type="date"></label><label>Priority<select name="priority"><option value="low">Low</option><option value="medium" selected>Medium</option><option value="high">High</option></select></label></div><div class="form-error" role="alert"></div><div class="modal-actions"><button type="button" class="button secondary" data-action="close-modal">Cancel</button><button type="submit" class="button">Add task ${icon('plus')}</button></div></form>`);
}
async function action(e) {
 const el=e.target.closest('[data-action]'); if(!el) return;
 const a=el.dataset.action, id=el.dataset.id;
 try {
 if(a==='menu') document.querySelector('.sidebar').classList.toggle('mobile-open');
 if(a==='signup'||a==='login') auth(a);
 if(a==='close-modal') closeModal();
 if(a==='create') projectModal();
 if(a==='rename') projectModal(id);
 if(a==='add-task') taskModal(id);
 if(a==='project-menu') { const menu=el.nextElementSibling; const open=menu.hidden; document.querySelectorAll('.dropdown').forEach(m=>m.hidden=true); menu.hidden=!open; el.setAttribute('aria-expanded',String(open)); }
 if(a==='archive') {
   if(!user) return auth();
   const p=projects.find(p=>p.id===id); const archived=!p.archived;
   await api('/projects/'+id,'PATCH',{archived}); p.archived=archived; render(); toast(archived?'Project archived. You can restore it anytime.':'Project restored.');
 }
 if(a==='toggle-task') { const p=projects.find(p=>p.id===el.dataset.projectId),t=p.tasks.find(t=>t.id===id); const result=await api(`/projects/${p.id}/tasks/${t.id}`,'PATCH',{done:!t.done}); Object.assign(t,result.task); render(); }
 if(a==='delete-task') { const p=projects.find(p=>p.id===el.dataset.projectId); await api(`/projects/${p.id}/tasks/${id}`,'DELETE');p.tasks=p.tasks.filter(t=>t.id!==id);render();toast('Task deleted.'); }
 if(a==='logout') {await api('/logout','POST');user=null;projects=[];filter='active';go('/');toast('You’ve logged out. See you soon.');}
 } catch(err) {toast(err.message);}
}
function bind() {
 document.querySelector('#app').onclick=e=>{
  const nav=e.target.closest('[data-nav]'); if(nav){e.preventDefault();go(nav.dataset.nav);return;}
  const project=e.target.closest('[data-project]');if(project){e.preventDefault();if(!user)auth();else go('/projects/'+project.dataset.project);return;}
  const tab=e.target.closest('[data-filter]');if(tab){filter=tab.dataset.filter;render();return;}
  action(e);
 };
 const form=document.querySelector('#settings-form'); if(form)form.onsubmit=async e=>{e.preventDefault();await submit(form,async data=>{const r=await api('/me','PATCH',data);user=r.user;render();toast('Your changes are saved.');});};
}
async function submit(form, callback) {
 if(busy)return;busy=true; const btn=form.querySelector('[type="submit"]');btn.disabled=true;const err=form.querySelector('.form-error');err.textContent='';
 try{await callback(Object.fromEntries(new FormData(form)));}catch(error){err.textContent=error.message;}finally{busy=false;btn.disabled=false;}
}
function bindModal() {
 document.querySelector('#modal-root').onclick=e=>{if(e.target.classList.contains('modal-backdrop'))closeModal();else action(e);};
 const authForm=document.querySelector('#auth-form');if(authForm)authForm.onsubmit=async e=>{e.preventDefault();await submit(authForm,async data=>{data.timezone=Intl.DateTimeFormat().resolvedOptions().timeZone;const r=await api('/'+authForm.dataset.mode,'POST',data);user=r.user;projects=(await api('/projects')).projects;filter='active';closeModal();go('/');toast(authForm.dataset.mode==='signup'?'Welcome to your new workspace.':'Welcome back.');});};
 const pf=document.querySelector('#project-form');if(pf)pf.onsubmit=async e=>{e.preventDefault();await submit(pf,async data=>{const id=pf.dataset.id;const r=await api('/projects'+(id?'/'+id:''),id?'PATCH':'POST',data);if(id)Object.assign(projects.find(p=>p.id===id),r.project);else{projects.push(r.project);filter='active';}closeModal();render();toast(id?'Project renamed.':'Your new project is ready.');});};
 const tf=document.querySelector('#task-form');if(tf)tf.onsubmit=async e=>{e.preventDefault();await submit(tf,async data=>{const r=await api('/projects/'+tf.dataset.id+'/tasks','POST',data);projects.find(p=>p.id===tf.dataset.id).tasks.push(r.task);closeModal();render();toast('Task added. One step at a time.');});};
}
document.addEventListener('keydown',e=>{
 const modal=document.querySelector('.modal');if(!modal)return;
 if(e.key==='Escape')closeModal();
 if(e.key==='Tab'){const items=[...modal.querySelectorAll('button,input,select,a[href]')].filter(e=>!e.disabled);const first=items[0],last=items[items.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}
});
document.addEventListener('click',e=>{if(!e.target.closest('.project-menu'))document.querySelectorAll('.dropdown').forEach(m=>m.hidden=true);});
try { user=(await api('/me')).user;if(user)projects=(await api('/projects')).projects; } catch(e){toast('Couldn’t connect. Please refresh to try again.');}
render();
