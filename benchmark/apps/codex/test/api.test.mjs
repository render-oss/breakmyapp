import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('account, private projects, task lifecycle, settings and persistence', async () => {
 const dir=mkdtempSync(path.join(tmpdir(),'taskly-test-'));
 const port=34000+Math.floor(Math.random()*2000);
 let server;
 const start=async()=>{server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),DATA_DIR:dir},stdio:['ignore','pipe','pipe']});await new Promise((resolve,reject)=>{server.stdout.once('data',resolve);server.once('error',reject);server.once('exit',code=>reject(Error('Server exited: '+code)));});};
 const stop=()=>new Promise(resolve=>{server.once('exit',resolve);server.kill();});
 const request=async(route,method='GET',body,cookie='')=>{const r=await fetch(`http://localhost:${port}/api${route}`,{method,headers:{'Content-Type':'application/json',cookie},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};};
 try{
 await start();
 assert.equal((await request('/projects')).status,401);
 assert.equal((await request('/signup','POST',{name:'A',email:'invalid',password:'password'})).status,400);
 const first=await request('/signup','POST',{name:'Alex',email:'alex@example.com',password:'password123',timezone:'Europe/London'});assert.equal(first.status,201);const a=first.cookie;
 assert.equal(first.body.user.timezone,'Europe/London');assert.equal(first.body.user.password,undefined);
 assert.equal((await request('/signup','POST',{name:'Alex',email:'alex@example.com',password:'password123'})).status,409);
 assert.equal((await request('/login','POST',{email:'alex@example.com',password:'incorrect'})).status,401);
 const project=await request('/projects','POST',{name:'Launch'},a);assert.equal(project.status,201);const p=project.body.project.id;
 const task=await request(`/projects/${p}/tasks`,'POST',{title:'Ship it',priority:'high',dueDate:'2027-01-12'},a);assert.equal(task.status,201);const t=task.body.task.id;
 assert.equal((await request(`/projects/${p}/tasks`,'POST',{title:'Bad date',priority:'low',dueDate:'2027-02-30'},a)).status,400);
 const undated=await request(`/projects/${p}/tasks`,'POST',{title:'Plan',priority:'low'},a);assert.equal(undated.body.task.dueDate,null);
 assert.equal((await request(`/projects/${p}/tasks/${t}`,'PATCH',{done:true},a)).body.task.done,true);
 let projects=(await request('/projects','GET',null,a)).body.projects;assert.equal(projects[0].tasks.length,2);assert.equal(projects[0].tasks.filter(t=>t.done).length,1);
 const second=await request('/signup','POST',{name:'Blair',email:'blair@example.com',password:'password123'});const b=second.cookie;
 assert.equal((await request('/projects','GET',null,b)).body.projects.length,0);
 assert.equal((await request(`/projects/${p}`,'PATCH',{name:'Stolen'},b)).status,404);
 assert.equal((await request(`/projects/${p}/tasks/${t}`,'DELETE',null,b)).status,404);
 assert.equal((await request(`/projects/${p}`,'PATCH',{name:'New launch',archived:true},a)).body.project.archived,true);
 assert.equal((await request(`/projects/${p}/tasks`,'POST',{title:'Blocked',priority:'low'},a)).status,400);
 await request(`/projects/${p}`,'PATCH',{archived:false},a);
 assert.equal((await request('/me','PATCH',{name:'Alex M',timezone:'Asia/Tokyo'},a)).body.user.name,'Alex M');
 assert.equal((await request('/me','PATCH',{name:'Alex',timezone:'Invalid/Zone'},a)).status,400);
 await stop();await start();
 projects=(await request('/projects','GET',null,a)).body.projects;assert.equal(projects[0].name,'New launch');assert.equal(projects[0].tasks.length,2);
 assert.equal((await request('/me','GET',null,a)).body.user.timezone,'Asia/Tokyo');
 assert.equal((await request(`/projects/${p}/tasks/${t}`,'DELETE',null,a)).status,200);
 assert.equal((await request('/projects','GET',null,a)).body.projects[0].tasks.length,1);
 await request('/logout','POST',null,a);assert.equal((await request('/projects','GET',null,a)).status,401);
 const login=await request('/login','POST',{email:'ALEX@example.com',password:'password123'});assert.equal(login.status,200);
 assert.equal((await request('/me','GET',null,login.cookie)).body.user.name,'Alex M');
 }finally{if(server?.exitCode===null)await stop();rmSync(dir,{recursive:true,force:true});}
});
