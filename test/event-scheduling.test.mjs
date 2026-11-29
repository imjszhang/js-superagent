import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PassScheduler } from '../src/runtime/pass-scheduler.mjs';
import { Store } from '../src/store.mjs';
import { runtimeOwner } from '../src/runtime-owner.mjs';
import { projectStateDirectory } from '../src/state-paths.mjs';
import { createProjectAgent } from './helpers/runtime-fixture.mjs';
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function until(predicate) { for(let i=0;i<300;i++) { if(predicate()) return; await delay(10); } assert.fail('event did not progress before the 60-second fallback'); }
function setup(t, driver, options={}) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'js-superagent-events-')));
  const runtime=createProjectAgent({projectRoot:root,driver,...options}).init();
  t.after(async()=>{await runtime.stop();runtime.close();rmSync(root,{recursive:true,force:true});});
  return runtime;
}
test('pass requests coalesce and a stopped generation cannot execute its queued microtask', async () => {
  let passes=0;
  const loop=new PassScheduler(()=>{passes++;},{intervalMs:60000});
  try {
    for(let i=0;i<1000;i++)loop.request();
    await Promise.resolve();assert.equal(passes,1);
    loop.request();loop.stop();
    const replacement=new PassScheduler(()=>{passes+=10;},{intervalMs:60000});
    try {replacement.request();await Promise.resolve();assert.equal(passes,11);}
    finally {replacement.stop();}
  } finally {loop.stop();}
});
test('committed intake and released worker capacity run without the polling timer', async t => {
  const started=[],release=deferred();
  const runtime=setup(t,{async run({ticket,signal}){started.push(ticket.id);if(started.length===1)await Promise.race([release.promise,new Promise(r=>signal.addEventListener('abort',r,{once:true}))]);return {status:'completed',summary:'Done'};}});
  runtime.start({intervalMs:60000});await until(()=>runtime.machineStatus().ready);
  const first=runtime.submit({text:'First'}),second=runtime.submit({text:'Second'});
  await until(()=>started.length===1);assert.equal(started[0],first.id);
  release.resolve();await until(()=>runtime.get(second.id).status==='completed');
  assert.deepEqual(started,[first.id,second.id]);
});
test('a child lane completion wakes the parent and admits waiting work', async t => {
  const started=[],releases=new Map();
  const runtime=setup(t,{async run({ticket,signal}){started.push(ticket.id);const gate=deferred();releases.set(ticket.id,gate);if(started.length<=2)await Promise.race([gate.promise,new Promise(r=>signal.addEventListener('abort',r,{once:true}))]);return {status:'completed',summary:'Done'};}},{workspace:'copy'});
  runtime.configureScheduler({maxWorkers:2},{expectedRevision:0});
  runtime.start({intervalMs:60000});await until(()=>runtime.machineStatus().ready);
  const tasks=[1,2,3].map(i=>runtime.submit({text:`Task ${i}`}));
  await until(()=>started.length===2);
  // The first ticket remains active in lane zero; the other lane must notify it.
  releases.get(tasks[1].id).resolve();await until(()=>runtime.get(tasks[2].id).status==='completed');
  assert.equal(runtime.get(tasks[0].id).status,'running');releases.get(tasks[0].id).resolve();
});
test('empty background passes never reserve an execution slot', async t => {
  const runtime=setup(t,{async run(){assert.fail('empty runtime must not execute');}});
  const writes=[];const original=Store.prototype.setMeta;
  t.mock.method(Store.prototype,'setMeta',function(key,value){if(key==='execution'||key.startsWith('execution:'))writes.push(key);return original.call(this,key,value);});
  runtime.start({intervalMs:10});await until(()=>runtime.machineStatus().ready);await delay(100);
  assert.deepEqual(writes,[]);
});
test('pause, resume and stop/restart retain durable intake without stale passes', async t => {
  let runs=0;const runtime=setup(t,{async run(){runs++;return {status:'completed',summary:'Done'};}});
  runtime.pause();runtime.start({intervalMs:60000});await until(()=>runtime.machineStatus().ready);
  const first=runtime.submit({text:'Paused task'});await delay(30);assert.equal(runs,0);
  runtime.resume();await until(()=>runtime.get(first.id).status==='completed');
  const second=runtime.submit({text:'Stop before the queued wake'});await runtime.stop();assert.equal(runs,1);
  await delay(30);assert.equal(runs,1);
  runtime.start({intervalMs:60000});await until(()=>runtime.get(second.id).status==='completed');assert.equal(runs,2);
});
test('pending coordination held by a live owner stays idle and does not starve source polls', async t => {
  let pollStarts=0,pollCompletions=0,wakes=0;
  const runtime=setup(t,{async run(){assert.fail('No worker expected');}},{
    assessor:{async assess(){assert.fail('No candidate expected');},async handleEvent(){assert.fail('A live coordinator owns this event');}},
    sources:[{id:'timer-source',source:'fixture',normalize:()=>null,async poll(){pollStarts++;await delay(20);pollCompletions++;return{events:[]};}}],
  });
  runtime.configureCoordinator({assessor:{driver:'fixture-assessor'},workflowMode:'continuous'},{expectedRevision:0});
  runtime.start({intervalMs:60000});await until(()=>pollCompletions===1);
  const store=new Store(join(projectStateDirectory(runtime.projectRoot),'state.sqlite'));
  const request=PassScheduler.prototype.request;
  // Bound the regression's failure mode: a microtask wake loop would otherwise
  // starve both source timers and the test runner's own timeout indefinitely.
  t.mock.method(PassScheduler.prototype,'request',function(){if(++wakes<=20)return request.call(this);});
  try {
    store.setMeta('coordinator:owner',{token:'another-live-claim',...runtimeOwner(),eventId:'held',generation:1});
    store.setMeta('source:timer-source:state',{...store.getMeta('source:timer-source:state'),lastAttempt:'2000-01-01T00:00:00.000Z'});
    runtime.coordinate({id:'held',text:'Inspect current status'});
    await until(()=>pollCompletions===2);
    assert.equal(pollStarts,2);
    assert.ok(wakes<5,`Blocked coordination scheduled ${wakes} passes`);
    assert.equal(runtime.coordinationStatus().events.find(event=>event.id==='held').status,'pending');
    assert.equal(store.getMeta('coordinator:owner').token,'another-live-claim');
  } finally {store.deleteMeta('coordinator:owner');store.close();}
});
test('due recovery blocked by an existing execution does not spin through empty reservations', async t => {
  let runs=0,wakes=0,reservations=0;
  const runtime=setup(t,{async run(){runs++;return{status:'waiting',summary:'Awaiting operator'};}});
  const ticket=runtime.submit({text:'Existing authorized work'});await runtime.runNext();
  runtime.start({intervalMs:60000});await until(()=>runtime.machineStatus().ready);await delay(20);
  const store=new Store(join(projectStateDirectory(runtime.projectRoot),'state.sqlite'));
  const key=`ticket:${ticket.id}`,meta=store.getMeta(key);
  const request=PassScheduler.prototype.request,setMeta=Store.prototype.setMeta;
  t.mock.method(PassScheduler.prototype,'request',function(){if(++wakes<=20)return request.call(this);});
  t.mock.method(Store.prototype,'setMeta',function(key,value){if(key==='execution')reservations++;return setMeta.call(this,key,value);});
  try {
    // A yielded execution keeps ownership of its ticket while leaving capacity
    // available. A recovery candidate for that ticket is due but not runnable.
    store.setMeta('execution:99',{token:'live-yielded',...runtimeOwner(),publicId:ticket.id,yielded:true});
    store.setMeta(key,{...meta,recovery:{manual:true,status:'pending',runId:'held-run',nextAt:'2000-01-01T00:00:00.000Z'}});
    runtime.resume();await delay(40);
    assert.equal(runs,1);
    assert.equal(store.getMeta(key).recovery.status,'pending');
    assert.ok(reservations>0&&reservations<3,`Blocked recovery reserved ${reservations} slots`);
    assert.ok(wakes<5,`Blocked recovery scheduled ${wakes} passes`);
  } finally {store.deleteMeta('execution:99');store.setMeta(key,meta);store.close();}
});
test('a control committed while the previous drain settles gets a fresh dispatch pass', async t => {
  const runtime=setup(t,{async run(){assert.fail('Settings controls must not execute a model');}});
  runtime.start({intervalMs:60000});await until(()=>runtime.machineStatus().ready);
  const setMeta=Store.prototype.setMeta;let second;
  t.mock.method(Store.prototype,'setMeta',function(key,value){
    const result=setMeta.call(this,key,value);
    if(key.startsWith('owner-control:')&&value.requestId==='first-control'&&value.status==='completed'&&!second){
      second=runtime.requestControl({requestId:'second-control',method:'configureScheduler',args:[{maxWorkers:1,humanReserve:0},{expectedRevision:1}]});
    }
    return result;
  });
  const first=runtime.requestControl({requestId:'first-control',method:'configureScheduler',args:[{maxWorkers:1,humanReserve:0},{expectedRevision:0}]});
  await until(()=>second&&runtime.controlStatus(second.operationId).status==='completed').catch(error=>{
    throw new Error(`${error.message}. Controls: ${JSON.stringify(runtime.listControls())}`,{cause:error});
  });
  assert.equal(runtime.controlStatus(first.operationId).status,'completed');
  assert.equal(runtime.schedulerStatus().revision,2);
});
