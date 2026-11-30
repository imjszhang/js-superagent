import {runExplicitRoute} from '../src/runtime/explicit-routing.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProjectAgent,createHarnessRegistry} from './helpers/runtime-fixture.mjs';
import {Store} from '../src/store.mjs';
import {projectStateDirectory} from '../src/state-paths.mjs';
const route=(input,kind='accept',extra={})=>({kind,triggerId:['defer','read'].includes(kind)?null:input.intent.triggerIds[0],ticketId:null,title:kind==='accept'?'Requested work':null,reason:'Original user intent',read:null,...extra});
function fixture(t, callback, {capability=true,handleEvent,assess}={}){
 const root=mkdtempSync(join(tmpdir(),'explicit-routing-')),calls=[],opened=[];
 const registry=createHarnessRegistry({adapters:[{id:'route-fixture',version:'1',roles:['coordinator','worker'],validate:value=>value,
  createDriver:()=>({reportVersion:2,async run(){return {version:2,state:'waiting',summary:'Pending approval',attention:{question:'Continue?'}};}}),
  createAssessor:()=>({...(capability?{explicitRoutingVersion:1,async routeExplicit(input){calls.push({kind:'route',input});return callback?callback(input):route(input);}}:{}),
   async assess(input){calls.push({kind:'assess',input});if(assess)return assess(input);return {kind:'ignore',reason:'Legacy assessment',rules:[]};},
   async handleEvent(input){calls.push({kind:'event',input});if(handleEvent)return handleEvent(input);return {summary:'Legacy reply',actions:[{kind:'reply',ticketId:null,text:'A factual answer'}]};}})}]});
 const open=()=>{const runtime=createProjectAgent({projectRoot:root,harnessRegistry:registry}).init();opened.push(runtime);return runtime;};
 const runtime=open();runtime.configureExecutor({driver:'route-fixture'},{expectedRevision:0});
 t.after(async()=>{for(const r of opened.reverse()){await r.stop();r.close();}rmSync(root,{recursive:true,force:true});});
 const configure=()=>runtime.configureCoordinator({assessor:{driver:'route-fixture'},workflowMode:'continuous',routingMode:'explicit'},{expectedRevision:0});
 const store=()=>new Store(join(projectStateDirectory(root),'state.sqlite'));
 return {runtime,root,calls,configure,open,store};
}
test('explicit operator request creates one original-linked ticket without candidate assessment',async t=>{
 const f=fixture(t);f.configure();f.runtime.coordinate({id:'one',text:'Implement the requested feature'});await f.runtime.runNext();
 assert.equal(f.runtime.list().length,1);assert.equal(f.calls.filter(c=>c.kind==='route').length,1);assert.equal(f.calls.filter(c=>c.kind==='assess').length,0);
 const event=f.runtime.coordinationStatus().events.find(e=>e.id==='one');assert.equal(event.status,'completed');assert.equal(event.receipts[0].kind,'route');
 assert.equal(f.runtime.getDomainTicket(f.runtime.list()[0].id).mandate.scope,'Implement the requested feature');
 f.runtime.coordinate({id:'one',text:'Implement the requested feature'});await f.runtime.runNext();assert.equal(f.runtime.list().length,1);
 const s=f.store();assert.equal(s.db.prepare('PRAGMA user_version').get().user_version,18);assert.equal(s.getMeta(`assessment-origin:${event.routing.triggerId}`).eventId,'one');s.close();
});
test('unrelated ticket observation changes do not stale an independent operator route',async t=>{
 let f,target;f=fixture(t,input=>{if(target){const s=f.store();const meta=s.getMeta(`ticket:${target}`);s.setMeta(`ticket:${target}`,{...meta,updatedAt:new Date().toISOString(),executionObservation:{state:'active',at:new Date().toISOString()}});s.close();}return route(input);});
 f.configure();f.runtime.coordinate({id:'a',text:'First independent task'});await f.runtime.runNext();target=f.runtime.list()[0].id;
 f.runtime.coordinate({id:'b',text:'Second independent task'});await f.runtime.runNext();assert.equal(f.runtime.list().length,2);assert.equal(f.runtime.coordinationStatus().events.find(e=>e.id==='b').status,'completed');
});
test('defer enters the strict coordinator once and never creates work',async t=>{
 const f=fixture(t,input=>route(input,'defer'));f.configure();f.runtime.coordinate({id:'question',text:'What is the current status?'});await f.runtime.runNext();
 assert.deepEqual(f.calls.map(c=>c.kind),['route','event']);assert.equal(f.runtime.list().length,0);assert.equal(f.runtime.coordinationStatus().events[0].routing.phase,'legacy');
 assert.equal(f.calls[1].input.session,undefined);
});
test('capability is required at configuration and legacy remains usable',async t=>{
 const f=fixture(t,null,{capability:false});assert.throws(f.configure,/does not support explicit routing/);
 f.runtime.configureCoordinator({assessor:{driver:'route-fixture'},workflowMode:'continuous'},{expectedRevision:0});f.runtime.coordinate({text:'A question'});await f.runtime.runNext();assert.deepEqual(f.calls.map(c=>c.kind),['event']);
});
test('source explicit candidate uses routing and accepts the existing candidate batch',async t=>{
 const f=fixture(t);f.configure();f.runtime.request({text:'First original request',threadId:'shared'});f.runtime.request({text:'Second original request',threadId:'shared'});await f.runtime.runNext();
 assert.equal(f.runtime.list().length,1);assert.deepEqual(f.calls.map(c=>c.kind),['route']);assert.equal(f.calls[0].input.intent.kind,'candidate');assert.equal(f.runtime.get(f.runtime.list()[0].id).messages.length,2);
});
test('a read dependency that changes rejects the route and leaves no partial ticket',async t=>{
 let f,target;f=fixture(t,input=>{if(target){input.readContext({resource:'tickets',recordId:target});f.runtime.note(target,'Changed fact after read');}return route(input);});f.configure();
 f.runtime.coordinate({id:'first',text:'Existing task'});await f.runtime.runNext();target=f.runtime.list()[0].id;
 f.runtime.coordinate({id:'second',text:'New task depends on old task'});await f.runtime.runNext();assert.equal(f.runtime.list().length,1);assert.equal(f.runtime.coordinationStatus().events.find(e=>e.id==='second').failureKind,'stale');
});
test('operator attach requires a read and reuses target instead of creating a second ticket',async t=>{
 let f,target;f=fixture(t,input=>{if(!target)return route(input);input.readContext({resource:'tickets',recordId:target});return route(input,'attach',{ticketId:target});});f.configure();
 f.runtime.coordinate({id:'initial',text:'Existing scoped task'});await f.runtime.runNext();target=f.runtime.list()[0].id;
 f.runtime.coordinate({id:'follow',text:`For ticket ${target}, also include this explicit clarification`});await f.runtime.runNext();assert.equal(f.runtime.list().length,1);assert.equal(f.runtime.coordinationStatus().events.find(e=>e.id==='follow').status,'completed');
});

test('a malformed router result never falls back or creates a partial proxy',async t=>{
 const f=fixture(t,input=>({...route(input),actor:{id:'other'}}));f.configure();f.runtime.coordinate({id:'malformed',text:'Original work'});await f.runtime.runNext();
 assert.deepEqual(f.calls.map(c=>c.kind),['route']);assert.equal(f.runtime.list().length,0);
 const s=f.store();assert.equal(s.listMeta('assessment-origin:').length,0);s.close();assert.equal(f.runtime.coordinationStatus().events[0].status,'failed');
});
test('pre-existing operator events retain legacy handling when explicit mode is enabled',async t=>{
 const f=fixture(t);f.runtime.coordinate({id:'old',text:'Existing message before opt-in'});f.configure();await f.runtime.runNext();
 assert.deepEqual(f.calls.map(c=>c.kind),['event']);assert.equal(f.runtime.list().length,0);
});
test('deferred phase persists through reopen and manual retry without routing again',async t=>{
 let fail=true;const f=fixture(t,input=>route(input,'defer'),{handleEvent:()=>{if(fail)throw new Error('Needs inspection');return {summary:'answered',actions:[]};}});
 f.configure();f.runtime.coordinate({id:'durable-defer',text:'Explain the existing state'});await f.runtime.runNext();
 const before=f.runtime.coordinationStatus().events[0];assert.equal(before.status,'failed');assert.equal(before.routing.phase,'legacy');
 f.runtime.close();const reopened=f.open();fail=false;reopened.retryCoordination('durable-defer');await reopened.runNext();
 assert.equal(reopened.coordinationStatus().events[0].status,'completed');assert.deepEqual(f.calls.map(c=>c.kind),['route','event','event']);assert.equal(reopened.list().length,0);
});
test('source defer persists its effective deadline and enters legacy assessment only once',async t=>{
 const f=fixture(t,input=>route(input,'defer'));f.configure();f.runtime.request({text:'Source request needing full context'});await f.runtime.runNext();
 assert.deepEqual(f.calls.map(c=>c.kind),['route','assess']);assert.equal(f.calls[1].input.deadlineAt,f.calls[0].input.deadlineAt);assert.equal(f.calls[1].input.session,undefined);
 const s=f.store();assert.equal(s.listMeta('routing-eval:')[0].value.phase,'legacy');s.close();
});
test('late callbacks and swallowed invalid reads cannot authorize routing',async t=>{
 let stale;const f=fixture(t,input=>{stale=input.checkpoint;try{input.readContext({resource:'credentials'});}catch{}return route(input);});f.configure();
 f.runtime.coordinate({id:'invalid-read',text:'Original work'});await f.runtime.runNext();assert.equal(f.runtime.list().length,0);assert.throws(()=>stale({id:'late'}),error=>error.code==='COORDINATION_OWNER_CHANGED'&&error.obsoleteCallback===true&&error.retryable===false);
});
test('missing-record and search membership dependencies remain stale guards',async t=>{
 let f;f=fixture(t,input=>{input.readContext({resource:'tickets',query:'new-member'});f.runtime.submit({id:'appeared',text:'new-member created while routing'});return route(input);});f.configure();
 f.runtime.coordinate({id:'membership',text:'Create another work item only if appropriate'});await f.runtime.runNext();
 const event=f.runtime.coordinationStatus().events.find(e=>e.id==='membership');assert.equal(event.failureKind,'stale');assert.equal(event.lastConflict.resource,'tickets');assert.equal(event.lastConflict.changeKind,'read-set');assert.equal(f.runtime.list().length,1);
});
test('operator stop requires an observed target and preserves its existing identity',async t=>{
 let target;const f=fixture(t,input=>{if(!target)return route(input);input.readContext({resource:'tickets',recordId:target});return route(input,'stop',{ticketId:target});});f.configure();
 f.runtime.coordinate({id:'start',text:'Start one task'});await f.runtime.runNext();target=f.runtime.list()[0].id;
 f.runtime.coordinate({id:'stop',text:`Stop ticket ${target}`});await f.runtime.runNext();assert.equal(f.runtime.list().length,1);assert.equal(f.runtime.getDomainTicket(target).ended.by,'human');assert.equal(f.runtime.coordinationStatus().events.find(e=>e.id==='stop').status,'completed');
});
test('source input truncation cannot silently widen or accept an incomplete request',async t=>{
 const f=fixture(t);f.configure();f.runtime.request({text:'x'.repeat(4001)});await f.runtime.runNext();
 assert.equal(f.calls[0].input.intent.triggers[0].text.length,4000);assert.equal(f.calls[0].input.intent.incomplete,true);assert.equal(f.runtime.list().length,0);
});

for(const choice of ['accept','attach','stop-other','stop-original','defer'])test(`parsed stop target cannot be reinterpreted: ${choice}`,async t=>{
 let target,other;const f=fixture(t,input=>{
  assert.equal(input.intent.stopTicketId,target);
  const selected=choice==='stop-original'?target:other;
  if(['attach','stop-other','stop-original'].includes(choice))input.readContext({resource:'tickets',recordId:selected});
  return route(input,choice.startsWith('stop')?'stop':choice,['attach','stop-other','stop-original'].includes(choice)?{ticketId:selected}:{});
 },{handleEvent:input=>({summary:'Honored original stop',actions:[{kind:'stop',ticketId:input.event.ticketId,text:input.event.text}]})});
 f.configure();target=f.runtime.submit({text:'First existing task'}).id;other=f.runtime.submit({text:'Second existing task'}).id;
 f.runtime.coordinate({id:'stop-command',text:`/stop ${target} Explicitly cancel only this original task`});await f.runtime.runNext();
 const event=f.runtime.coordinationStatus().events.find(item=>item.id==='stop-command');
 assert.equal(f.runtime.list().length,2);assert.equal(f.runtime.getDomainTicket(other).ended,undefined);
 if(['stop-original','defer'].includes(choice)){assert.equal(event.status,'completed');assert.equal(f.runtime.getDomainTicket(target).ended.by,'human');}else{assert.equal(event.status,'failed');assert.equal(f.runtime.getDomainTicket(target).ended,undefined);}
});

test('operator defer continues directly into assessment and only explicit manual recovery starts a new cap',async t=>{
 let succeed=false;const f=fixture(t,input=>route(input,'defer'),{
  handleEvent:input=>({summary:'Needs full evaluation',actions:[{kind:'request',ticketId:null,text:input.event.text}]}),
  assess:()=>{if(!succeed)throw new Error('Inspection required');return {kind:'accept',title:'Recovered original work',scope:'Original request requiring assessment',reason:'Original authorized request',rules:[]};},
 });f.configure();f.runtime.coordinate({id:'deferred-request',text:'Original request requiring assessment'});await f.runtime.runNext();await f.runtime.runNext();
 assert.deepEqual(f.calls.map(item=>item.kind),['route','event','assess']);
 const event=f.runtime.coordinationStatus().events.find(item=>item.id==='deferred-request'),triggerId=event.receipts.find(item=>item.kind==='request').result.triggerId;
 let s=f.store();const origin=s.getMeta(`assessment-origin:${triggerId}`);assert.equal(origin.deadlineAt,event.deadlineAt);
 const expired='2000-01-01T00:00:00.000Z';s.setMeta(`assessment-origin:${triggerId}`,{...origin,deadlineAt:expired});s.close();
 succeed=true;assert.equal(f.runtime.reevaluate(triggerId),true);s=f.store();const renewed=s.getMeta(`assessment-origin:${triggerId}`);s.close();
 assert.equal(renewed.budgetCycle.previousDeadlineAt,expired);assert.equal(renewed.budgetCycle.kind,'manual-reevaluation');assert.ok(Date.parse(renewed.deadlineAt)>Date.now());
 await f.runtime.runNext();assert.equal(f.runtime.list().length,1);assert.deepEqual(f.calls.map(item=>item.kind),['route','event','assess','assess']);assert.equal(f.calls.at(-1).input.deadlineAt,renewed.deadlineAt);
});

test('a human-stopped operator attachment is an authority refusal before read-set refresh',async t=>{
 let f,target;f=fixture(t,input=>{input.readContext({resource:'tickets',recordId:target});f.runtime.cancel(target);return route(input,'attach',{ticketId:target});});f.configure();target=f.runtime.submit({text:'Existing work'}).id;
 f.runtime.coordinate({id:'revoked-target',text:`Add this requested input to ${target}`});await f.runtime.runNext();
 const event=f.runtime.coordinationStatus().events.find(item=>item.id==='revoked-target');assert.equal(event.status,'failed');assert.equal(event.failureKind,'authority');assert.equal(event.lastConflict.resource,'target');assert.equal(event.lastConflict.retryable,false);assert.equal(f.runtime.list().length,1);
});

test('repaired defer transitions once while exhausted repair preserves failure diagnostics',async t=>{
 for(const repair of [true,false])await t.test(String(repair),async t=>{
  let calls=0;
  const f=fixture(t,input=>runExplicitRoute(input,{call:async()=>{calls++;return route(input,'defer',repair&&calls>1?{}:{triggerId:input.intent.triggerIds[0]});}}));
  f.configure();f.runtime.coordinate({id:'repair',text:'A request requiring full coordination'});await f.runtime.runNext();
  const event=f.runtime.coordinationStatus().events.find(e=>e.id==='repair');
  assert.equal(f.runtime.list().length,0);assert.equal(event.attempts,1);
  if(repair){assert.equal(calls,2);assert.deepEqual(f.calls.map(c=>c.kind),['route','event']);assert.equal(event.routing.phase,'legacy');}
  else{assert.equal(calls,3);assert.deepEqual(f.calls.map(c=>c.kind),['route']);assert.equal(event.status,'failed');assert.deepEqual(event.history.find(item=>item.kind==='failure').routingAttempts,{turnCalls:3,formatCorrections:2});}
  const reopened=f.open();await reopened.runNext();assert.equal(calls,repair?2:3);assert.equal(reopened.coordinationStatus().events.find(e=>e.id==='repair').routing.phase,repair?'legacy':'route');
 });
});

test('operator failure keeps routing counts when execution-control conflict replaces the route error',async t=>{
 let calls=0,f;
 f=fixture(t,input=>runExplicitRoute(input,{call:async()=>{
  calls++;if(calls===3)f.runtime.pause();
  return route(input,'defer',{triggerId:input.intent.triggerIds[0]});
 }}));
 f.configure();f.runtime.coordinate({id:'paused-repair',text:'A request requiring full coordination'});await f.runtime.runNext();
 const event=f.runtime.coordinationStatus().events.find(e=>e.id==='paused-repair');
 const failure=event.history.find(item=>item.kind==='failure');
 assert.equal(calls,3);assert.equal(event.attempts,1);assert.equal(event.failureKind,'stale');
 assert.equal(failure.failureKind,'stale');assert.equal(failure.conflict.resource,'execution-control');
 assert.deepEqual(failure.routingAttempts,{turnCalls:3,formatCorrections:2});
 assert.deepEqual(f.calls.map(c=>c.kind),['route']);assert.equal(f.runtime.list().length,0);
 const reopened=f.open();assert.deepEqual(reopened.coordinationStatus().events.find(e=>e.id==='paused-repair').history.find(item=>item.kind==='failure').routingAttempts,{turnCalls:3,formatCorrections:2});
});

test('custom router cannot inject routing call counts through error properties',async t=>{
 const f=fixture(t,()=>{throw Object.assign(new Error('Router failed'),{routingAttempts:{turnCalls:3,formatCorrections:2}});});
 f.configure();f.runtime.coordinate({id:'untrusted-counts',text:'One original request'});await f.runtime.runNext();
 const event=f.runtime.coordinationStatus().events.find(e=>e.id==='untrusted-counts');
 assert.equal(event.history.find(item=>item.kind==='failure').routingAttempts,undefined);
 assert.equal(f.runtime.list().length,0);
});
