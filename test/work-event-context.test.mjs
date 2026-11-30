import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectAgent } from './helpers/runtime-fixture.mjs';
import { projectStateDirectory } from '../src/state-paths.mjs';
import { Store } from '../src/store.mjs';
import { CoordinationInbox } from '../src/runtime/coordination.mjs';
import { createWorkEventDependencies, workEventAnchor } from '../src/runtime/work-event-context.mjs';

const noActions = { summary: 'Observed the original result', actions: [] };
function fixture(t, handle, { capable = true } = {}) {
  const root=mkdtempSync(join(tmpdir(),'work-event-context-')),calls=[];
  const runtime=createProjectAgent({projectRoot:root,
    driver:{async run(){return {version:2,state:'waiting',summary:'An authorized question',attention:{question:'Continue?'}};}},
    assessor:{...(capable?{workEventContextVersion:1}:{}),async assess(){return {kind:'ignore',reason:'fixture',rules:[]};},
      async handleEvent(input){calls.push(input);return handle?.(input)??noActions;}}}).init();
  runtime.configureCoordinator({assessor:{driver:'fixture-assessor'},workflowMode:'continuous'},{expectedRevision:0});
  const store=new Store(join(projectStateDirectory(root),'state.sqlite')),inbox=new CoordinationInbox(store);
  t.after(async()=>{store.close();await runtime.stop();runtime.close();rmSync(root,{recursive:true,force:true});rmSync(projectStateDirectory(root),{recursive:true,force:true});});
  const enqueue=(id,ticketId,extra={})=>inbox.enqueue({id,kind:'report',text:'The host recorded a result',requiresCoordination:true,...(ticketId?{ticketId}:{}),...extra});
  return {root,runtime,store,inbox,calls,enqueue};
}

test('work results ignore unrelated new tickets, progress and material-free observations',async t=>{
  let f,target,other;
  f=fixture(t,input=>{
    assert.deepEqual(input.contextContract,{kind:'work-event',version:1});
    assert.deepEqual(input.context.tickets.map(row=>row.id),[target.id]);
    assert.deepEqual(input.context.recentEvents,[]);
    assert.ok(!Object.hasOwn(input.event,'attempts'));
    other=f.runtime.submit({text:'Independent new task'});
    f.inbox.enqueue({id:'other-progress',kind:'progress',ticketId:other.id,text:'Independent progress'});
    const meta=f.store.getMeta(`ticket:${target.id}`);
    f.store.setMeta(`ticket:${target.id}`,{...meta,updatedAt:new Date().toISOString(),executionObservation:{runId:meta.runId,state:'idle',at:new Date().toISOString()}});
    return noActions;
  });
  target=f.runtime.submit({text:'Original authorized task'});await f.runtime.runNext();
  f.enqueue('target-result',target.id);await f.runtime.runNext();
  const event=f.inbox.get('target-result');assert.equal(event.status,'completed',event.error);assert.equal(event.attempts,1);
  assert.deepEqual(event.contextContract,{kind:'work-event',version:1});
  assert.ok(event.dependencies.some(row=>row.resource==='ticket'&&row.id===target.id));
  assert.ok(event.dependencies.every(row=>row.id!==other.id));
});

test('target-less work events remain target-less and do not sweep other work',async t=>{
  let f;
  f=fixture(t,input=>{assert.deepEqual(input.context.tickets,[]);f.inbox.enqueue({id:'other',kind:'progress',text:'Unrelated'});return noActions;});
  f.enqueue('no-target');await f.runtime.runNext();
  assert.equal(f.inbox.get('no-target').status,'completed');assert.equal(f.calls.length,1);
});

test('a declared missing target is not silently replaced by the target-less path',async t=>{
  const f=fixture(t);f.enqueue('missing','missing-target');await f.runtime.runNext();
  assert.equal(f.inbox.get('missing').status,'failed');assert.equal(f.calls.length,0);
});

test('work-event sessions isolate events and retry generations without renewing deadlines',async t=>{
  let f,target,mutate=true;
  f=fixture(t,input=>{
    assert.equal(input.session,undefined);
    input.checkpoint({driver:'fixture-assessor',id:`session-${input.runId}`});
    if(mutate){mutate=false;const domain=f.runtime.getDomainTicket(target.id);f.store.tickets.save({...domain,mandate:{...domain.mandate,scope:'Changed supplied scope'}});}
    return noActions;
  });
  target=f.runtime.submit({text:'Original task'});await f.runtime.runNext();f.enqueue('first',target.id);
  await f.runtime.runNext();const first=f.inbox.get('first');assert.equal(first.failureKind,'stale');assert.equal(first.status,'pending');
  await f.runtime.runNext();const done=f.inbox.get('first');assert.equal(done.status,'completed',done.error);assert.equal(done.deadlineAt,first.deadlineAt);
  assert.equal(done.error,undefined);assert.equal(done.failureKind,undefined);assert.equal(done.history[0].failureKind,'stale');
  f.enqueue('second',target.id);await f.runtime.runNext();assert.equal(f.inbox.get('second').status,'completed');
  assert.equal(f.calls.length,3);
  assert.equal(f.store.listMeta('coordinator:session:work-event-v1:').length,3);
});

test('actual expanded ticket changes remain conflicts with resource diagnostics',async t=>{
  let f,target,other,mutate=true;
  f=fixture(t,input=>{
    input.readContext({resource:'tickets',recordId:other.id});
    if(mutate){mutate=false;f.runtime.note(other.id,'A new actual dependency');}
    return {summary:'Coordinate the supplied task',actions:[{kind:'requestStatus',ticketId:other.id,text:null}]};
  });
  target=f.runtime.submit({text:'Primary task'});await f.runtime.runNext();other=f.runtime.submit({text:'Related task'});await f.runtime.runNext();
  f.enqueue('expanded',target.id);await f.runtime.runNext();
  const first=f.inbox.get('expanded');assert.equal(first.status,'pending');assert.equal(first.failureKind,'stale');assert.equal(first.lastConflict.resource,'tickets');
  assert.equal(first.receipts.length,0);
  await f.runtime.runNext();const done=f.inbox.get('expanded');assert.equal(done.status,'completed',done.error);assert.equal(done.receipts.length,1);
});

test('a searched missing member becoming present invalidates the actual search',async t=>{
  let f,mutate=true;
  f=fixture(t,input=>{
    const record=input.readContext({resource:'tickets',query:'new-search-member'});assert.equal(record.total,0);
    if(mutate){mutate=false;f.runtime.submit({text:'new-search-member'});}
    return noActions;
  });
  f.enqueue('search');await f.runtime.runNext();assert.equal(f.inbox.get('search').failureKind,'stale');assert.equal(f.inbox.get('search').receipts.length,0);
});

test('same-task host facts are scoped to the original domain and assignment',async t=>{
  let f,target;
  f=fixture(t,input=>{
    const card=input.context.tickets[0];assert.equal(card.hostFacts.length,1);assert.equal(card.hostFacts[0].facts.state,'saved');
    // Merely observing identical source facts again must not manufacture a conflict.
    f.runtime.publishHostFacts({...facts,observedAt:new Date(Date.now()+1000).toISOString()});
    return noActions;
  });
  target=f.runtime.submit({text:'Host-associated task'});await f.runtime.runNext();
  const domain=f.runtime.getDomainTicket(target.id),facts={scope:'ticket',producer:'fixture',key:'result',ticketId:target.id,domainId:domain.id,assignmentId:domain.assignments.at(-1).id,sourceVersion:'one',observedAt:new Date().toISOString(),facts:{state:'saved'}};
  f.runtime.publishHostFacts(facts);f.enqueue('host-facts',target.id);await f.runtime.runNext();assert.equal(f.inbox.get('host-facts').status,'completed');
});

test('changed target host facts are retried without changing the report or deadline',async t=>{
  let f,target,facts,mutate=true;
  f=fixture(t,()=>{if(mutate){mutate=false;f.runtime.publishHostFacts({...facts,sourceVersion:'two',observedAt:new Date(Date.parse(facts.observedAt)+1000).toISOString(),facts:{state:'settled'}});}return noActions;});
  target=f.runtime.submit({text:'Host-associated task'});await f.runtime.runNext();
  const domain=f.runtime.getDomainTicket(target.id);facts={scope:'ticket',producer:'fixture',key:'result',ticketId:target.id,domainId:domain.id,assignmentId:domain.assignments.at(-1).id,sourceVersion:'one',observedAt:new Date().toISOString(),facts:{state:'saved'}};
  f.runtime.publishHostFacts(facts);f.enqueue('changed-facts',target.id);await f.runtime.runNext();
  const first=f.inbox.get('changed-facts');assert.equal(first.failureKind,'stale');assert.equal(first.lastConflict.resource,'ticket');assert.equal(first.receipts.length,0);
  await f.runtime.runNext();const done=f.inbox.get('changed-facts');assert.equal(done.status,'completed');assert.equal(done.deadlineAt,first.deadlineAt);
});

test('replacement domains and assignments cannot masquerade as the original report',async t=>{
  let f,target,original,mutate=true;
  f=fixture(t,input=>{
    const card=input.context.tickets[0];
    if(mutate){
      mutate=false;assert.equal(card.eventSource.historical,false);
      const replacement={...original,id:'replacement-domain',assignments:[{...original.assignments.at(-1),id:'replacement-assignment'}]};
      f.store.tickets.save(replacement);f.store.setMeta('public:replacement-domain',target.id);
      const meta=f.store.getMeta(`ticket:${target.id}`);f.store.setMeta(`ticket:${target.id}`,{...meta,domainId:replacement.id});
    }else{
      assert.equal(card.eventSource.historical,true);assert.equal(card.eventSource.domainId,original.id);
      assert.equal(card.domainId,'replacement-domain');assert.equal(card.execution.assignmentId,'replacement-assignment');assert.equal(card.summary,null);
    }
    return noActions;
  });
  target=f.runtime.submit({text:'Original task'});await f.runtime.runNext();original=f.runtime.getDomainTicket(target.id);
  f.enqueue('original-report',target.id,{references:{domainId:original.id}});await f.runtime.runNext();
  const first=f.inbox.get('original-report');assert.equal(first.failureKind,'stale');assert.equal(first.receipts.length,0);
  await f.runtime.runNext();assert.equal(f.inbox.get('original-report').status,'completed');assert.equal(f.calls.length,2);
});

test('swallowed dependency rejection cannot commit an apparently valid work-event result',async t=>{
  let f,target;
  f=fixture(t,input=>{
    const domain=f.runtime.getDomainTicket(target.id);f.store.tickets.save({...domain,mandate:{...domain.mandate,scope:'Changed after model input'}});
    assert.throws(()=>input.checkpoint({driver:'fixture-assessor',id:'stale-checkpoint'}));
    // Restore the source to show why the original callback failure is retained.
    f.store.tickets.save(domain);return noActions;
  });
  target=f.runtime.submit({text:'Original task'});await f.runtime.runNext();f.enqueue('swallowed',target.id);await f.runtime.runNext();
  assert.equal(f.inbox.get('swallowed').status,'pending');assert.equal(f.inbox.get('swallowed').failureKind,'stale');assert.equal(f.inbox.get('swallowed').receipts.length,0);
});

for(const transportFailure of ['opaque','authority','exhausted'])test(`host callback conflicts survive adapter copying, respecting later ${transportFailure} failures`,async t=>{
  let f,target;
  f=fixture(t,input=>{
    input.readContext({resource:'tickets',recordId:target.id});f.runtime.note(target.id,'Updated actual read dependency');
    try{input.readContext({resource:'tickets',recordId:target.id});}catch{
      if(transportFailure==='authority')throw Object.assign(new Error('Transport authorization changed'),{code:'AUTH'});
      if(transportFailure==='exhausted')throw Object.assign(new Error('Execution ended'),{code:'EXECUTION_BUDGET_EXHAUSTED'});
      throw new Error('Adapter erased callback metadata');
    }
    assert.fail('the second read must verify the prior read dependency');
  });
  target=f.runtime.submit({text:'Original task'});await f.runtime.runNext();f.enqueue(`copied-${transportFailure}`);await f.runtime.runNext();
  const event=f.inbox.get(`copied-${transportFailure}`);
  assert.equal(event.failureKind,transportFailure==='opaque'?'stale':transportFailure);
  assert.equal(event.status,transportFailure==='opaque'?'pending':'failed');assert.equal(event.receipts.length,0);
  if(transportFailure==='opaque')assert.equal(event.lastConflict.resource,'tickets');
});

test('policy changes are terminal authority failures even if a handler swallows the guard',async t=>{
  let f;
  f=fixture(t,input=>{
    const settings=f.store.getMeta('coordinator:settings');f.store.setMeta('coordinator:settings',{...settings,version:'changed-policy-version'});
    assert.throws(()=>input.checkpoint({driver:'fixture-assessor',id:'invalidated'}));return noActions;
  });
  f.enqueue('authority');await f.runtime.runNext();const event=f.inbox.get('authority');
  assert.equal(event.status,'failed');assert.equal(event.failureKind,'authority');assert.equal(event.receipts.length,0);
  assert.deepEqual(event.contextContract,{kind:'work-event',version:1});
});

test('a replaced owner cannot record the old attempt failure or clear the new owner',async t=>{
  let f;
  f=fixture(t,input=>{
    const owner=f.store.getMeta('coordinator:owner');f.store.setMeta('coordinator:owner',{...owner,token:'replacement-owner'});
    assert.throws(()=>input.checkpoint({driver:'fixture-assessor',id:'obsolete'}));return noActions;
  });
  f.enqueue('owner-race');await f.runtime.runNext();const event=f.inbox.get('owner-race');
  assert.equal(event.history.length,0);assert.equal(event.receipts.length,0);assert.equal(f.store.getMeta('coordinator:owner').token,'replacement-owner');
  // Test-only teardown of the deliberately injected same-process owner.
  f.store.deleteMeta('coordinator:owner');
});

test('work-event capability refusal does not disable ordinary operator coordination',async t=>{
  const f=fixture(t,input=>input.event.kind==='operator'?{summary:'A reply',actions:[{kind:'reply',ticketId:null,text:'Only the operator query was handled'}]}:noActions,{capable:false});
  f.enqueue('unsupported');await f.runtime.runNext();assert.equal(f.inbox.get('unsupported').status,'unsupported');assert.equal(f.calls.length,0);
  assert.deepEqual(f.inbox.get('unsupported').contextContract,{kind:'work-event',version:1});
  f.runtime.coordinate({id:'query',text:'Status?'});await f.runtime.runNext();assert.equal(f.inbox.get('query').status,'completed');assert.equal(f.calls.length,1);
});

test('recorded results and ended events do not acquire a new model obligation',async t=>{
  const f=fixture(t);f.enqueue('recorded-result',undefined,{kind:'result',requiresCoordination:false});
  f.enqueue('recorded-ended',undefined,{kind:'ended',requiresCoordination:false});await f.runtime.runNext();
  assert.equal(f.calls.length,0);assert.equal(f.inbox.get('recorded-ended').status,'recorded');
});

test('host dependency ledger clones exposed values and separates authority from freshness',()=>{
  let value={state:'ready'},authority='one';const view=createWorkEventDependencies();
  const exposed=view.read('ticket','one',()=>value);view.read('route','one',()=>authority,{authority:true});exposed.state='altered';
  assert.equal(view.verify(),true);value={state:'waiting'};assert.throws(()=>view.verify(),error=>error.failureKind==='stale'&&error.contextChange.resource==='ticket');
  authority='two';assert.throws(()=>view.verifyAuthority(),error=>error.failureKind==='authority');
  assert.throws(()=>view.verify(),error=>error.failureKind==='authority','authority wins even when an earlier-registered fact also changed');
});

test('producer anchors distinguish Worker, PR review, termination and general host reports',()=>{
  const store=new Store(':memory:');try{
    const domain={id:'domain',assignments:[{id:'assignment'}],ended:{by:'agent',at:'now'}};
    store.tickets.save(domain);store.setMeta('public:domain','ticket');store.setMeta('ticket:ticket',{id:'ticket',domainId:'domain',reportsV2:[{runId:'run',state:'ready',summary:'Saved result',at:'now'}]});
    assert.equal(workEventAnchor(store,{id:'worker',kind:'result',ticketId:'ticket',text:'Saved result',references:{runId:'run',assignmentId:'assignment',reportState:'ready'}}).kind,'worker');
    store.setMeta('review-request:review',{id:'review',ticketId:'ticket',status:'failed',actionId:'action'});
    assert.equal(workEventAnchor(store,{id:'review-attention:review:0',kind:'report',ticketId:'ticket',references:{reviewRequestId:'review',reviewActionId:'action'}}).kind,'review');
    store.setMeta('review-request:review',{id:'review',ticketId:'ticket',status:'completed',actionId:'action',retryCycle:1});
    assert.throws(()=>workEventAnchor(store,{id:'review-attention:review:0',kind:'report',ticketId:'ticket',references:{reviewRequestId:'review',reviewActionId:'action'}}),error=>error.code==='WORK_EVENT_IDENTITY_UNAVAILABLE');
    assert.equal(workEventAnchor(store,{id:'ended',kind:'ended',ticketId:'ticket',references:{domainId:'domain'}}).kind,'ended');
    assert.equal(workEventAnchor(store,{id:'general',kind:'report',ticketId:'ticket'}).kind,'host');
    assert.throws(()=>workEventAnchor(store,{id:'wrong',kind:'result',ticketId:'ticket',text:'Saved result',references:{runId:'run',assignmentId:'wrong'}}),error=>error.code==='WORK_EVENT_IDENTITY_UNAVAILABLE');
    const meta=store.getMeta('ticket:ticket');meta.reportsV2.push({...meta.reportsV2[0]});store.setMeta('ticket:ticket',meta);
    assert.throws(()=>workEventAnchor(store,{id:'duplicate',kind:'result',ticketId:'ticket',text:'Saved result',references:{runId:'run',assignmentId:'assignment',reportState:'ready'}}),error=>error.code==='WORK_EVENT_IDENTITY_UNAVAILABLE');
  }finally{store.close();}
});
