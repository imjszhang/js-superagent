import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectAgent } from './helpers/runtime-fixture.mjs';
import { projectStateDirectory } from '../src/state-paths.mjs';
import { Store } from '../src/store.mjs';
import { CoordinationInbox } from '../src/runtime/coordination.mjs';

const secret='SYNTHETIC_WORK_EVENT_MATERIAL';
async function fixture(t, callback) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'work-event-material-')));writeFileSync(join(root,'notes.md'),secret);
  let eventInput;
  const runtime=createProjectAgent({projectRoot:root,execution:{driver:'fixture',enableAgentTools:true},
    driver:{capabilities:{agentTools:true,boundedMaterialReadsVersion:1,sessionResume:true},async run(input){
      const sessionId=`worker-${input.runId}`;input.checkpoint({driver:'fixture',id:sessionId});
      const refs=()=>input.agentTools.contextResources().filter(ref=>ref.resource==='materials');let n=0;
      const read=ref=>input.agentTools.call({name:'js_superagent_read',arguments:{resource:'materials',id:ref.id},callId:`read-${++n}`,sessionId,turnId:'material-turn'});
      await read(refs().find(ref=>ref.value.kind==='directory'));await read(refs().find(ref=>ref.value.kind==='file'));
      return {version:2,state:'waiting',summary:secret,attention:null};
    }},assessor:{workEventContextVersion:1,async assess(){return {kind:'ignore',reason:'fixture',rules:[]};},async handleEvent(input){eventInput=input;return callback(input);}}}).init();
  const principal={source:'local',id:'operator'};
  runtime.configureMaterials({entries:[{id:'project',project:'self',include:['notes.md'],views:['current'],readers:[principal],destinations:[principal]}]},{expectedRevision:0});
  runtime.configureCoordinator({assessor:{driver:'fixture-assessor'},workflowMode:'continuous'},{expectedRevision:0});
  const store=new Store(join(projectStateDirectory(root),'state.sqlite')),inbox=new CoordinationInbox(store);
  t.after(async()=>{store.close();await runtime.stop();runtime.close();rmSync(root,{recursive:true,force:true});rmSync(projectStateDirectory(root),{recursive:true,force:true});});
  const target=runtime.submit({text:'Inspect authorized material',materials:{sources:[{id:'project',view:{kind:'current'}}]}});await runtime.runNext();
  // A host report with no Worker completion claim; its supplied target material
  // is still subject to the same projection and disclosure contract.
  inbox.enqueue({id:'material-report',kind:'report',ticketId:target.id,text:secret,requiresCoordination:true});
  const runId=store.getMeta(`ticket:${target.id}`).runId;
  store.setMeta('material-event:material-report',store.getMeta(`material-event:report:${runId}`));
  return {root,runtime,store,inbox,target,get input(){return eventInput;}};
}

test('changed material actually disclosed to a work event rejects its generated output',async t=>{
  let f;
  f=await fixture(t,input=>{assert.match(JSON.stringify(input.context),new RegExp(secret));writeFileSync(join(f.root,'notes.md'),'New material version');return {summary:secret,actions:[]};});
  await f.runtime.runNext();const event=f.inbox.get('material-report');
  assert.equal(event.status,'pending');assert.equal(event.failureKind,'stale');assert.equal(event.receipts.length,0);
  assert.equal(event.lastConflict.resource,'material-input');
});

for(const paused of [false,true])test(`material authorization withdrawal wins over a simultaneous source change${paused?' and runtime pause':''}`,async t=>{
  let f;
  f=await fixture(t,input=>{
    assert.match(JSON.stringify(input.context),new RegExp(secret));writeFileSync(join(f.root,'notes.md'),'Changed and revoked');
    if(paused)f.runtime.pause();
    const settings=f.store.getMeta('materials:settings');f.store.setMeta('materials:settings',{...settings,revision:settings.revision+1,entries:[]});
    return {summary:secret,actions:[]};
  });
  await f.runtime.runNext();const event=f.inbox.get('material-report');
  assert.equal(event.status,'failed');assert.equal(event.failureKind,'authority');assert.equal(event.receipts.length,0);
});

test('work-event cross-ticket notes require an actual read and retain disclosed material provenance',async t=>{
  let f,other;
  f=await fixture(t,input=>{
    input.readContext({resource:'tickets',recordId:other.id});
    return {summary:'Transfer existing authorized context',actions:[{kind:'note',ticketId:other.id,text:secret}]};
  });
  other=f.runtime.submit({text:'Existing related task',operatorNotifications:false});
  await f.runtime.runNext();
  const event=f.inbox.get('material-report');assert.equal(event.status,'completed',event.error);
  assert.ok(f.store.getMeta(`ticket:${other.id}`).materialContextSources.includes(f.target.id));
  const proof=f.store.getMeta('material-event:material-report');assert.ok(proof.freshTicketIds.includes(f.target.id));
});
