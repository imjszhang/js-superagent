import test from 'node:test';
import assert from 'node:assert/strict';
import {createTurnAssessor} from '../src/runtime/turn-assessor.mjs';
import {createHarnessRegistry} from '../src/harness/registry.mjs';
import {createCodexAssessor} from '../src/harness/adapters/codex-app-server.mjs';
import {createDshAssessor} from '../src/harness/adapters/dsh-sdk.mjs';
import {createCursorAssessor} from '../src/harness/adapters/cursor-agent.mjs';

const result={kind:'result',summary:'Result observed',actions:[],read:null};
const contract={kind:'work-event',version:1};
const input=()=>({event:{id:'result-one',kind:'result',text:'Original result'},context:{tickets:[]},contextContract:contract,projectRoot:'/tmp',runId:'work-event-test',timeoutMs:1000});
function registry(assessor){return createHarnessRegistry({adapters:[{id:'custom',version:'1',roles:['coordinator'],validate:options=>options,createAssessor:()=>assessor}]});}

test('built-in coordinator adapters declare the same scoped work-event contract without starting a process',()=>{
 const backend={auth:'api-key',provider:'deepseek-official',protocol:'anthropic-messages',baseURL:'https://example.com/anthropic',apiKeyEnv:'WORK_EVENT_FIXTURE_KEY'};
 for(const assessor of [createCodexAssessor(),createDshAssessor({backend,model:'fixture-model'}),createCursorAssessor()]){
  assert.equal(assessor.workEventContextVersion,1);assert.equal(typeof assessor.handleEvent,'function');
 }
});

test('registry validates declarations but does not prohibit existing candidate or operator assessors',async()=>{
 for(const invalid of [{workEventContextVersion:2,handleEvent:async()=>result},{workEventContextVersion:1}]){
  assert.throws(()=>registry({assess:async()=>({kind:'ignore'}),...invalid}).createAssessor({driver:'custom'}),/work-event context capability/);
 }
 const existing={assess:async()=>({kind:'ignore'}),handleEvent:async()=>result};
 const selected=registry(existing).createAssessor({driver:'custom'});
 assert.equal(selected.workEventContextVersion,undefined);assert.deepEqual(await selected.assess(),{kind:'ignore'});
 assert.deepEqual(await selected.handleEvent({event:{kind:'operator'}}),result);
 const current={...existing,workEventContextVersion:1};assert.equal(registry(current).createAssessor({driver:'custom'}),current);
});

test('work-event reads and format correction continue only the supplied attempt session',async()=>{
 const calls=[],reads=[];
 const assessor=createTurnAssessor({config:{timeoutMs:1000},assessmentPrompt:()=>'',runTurn:async turn=>{
  calls.push(turn);turn.checkpoint({driver:'fixture',id:'attempt-one'});
  if(calls.length===1)return {kind:'read',summary:'',actions:[],read:{resource:'tickets',recordId:'related',query:null,cursor:null,offset:0}};
  if(calls.length===2)return {kind:'result',summary:'',actions:[],read:null};
  return result;
 }});
 await assessor.handleEvent({...input(),readContext:request=>{reads.push(request);return {text:'Related fact',tickets:[{id:'related'}]};}});
 assert.equal(calls.length,3);assert.equal(reads.length,1);assert.equal(calls[0].session,undefined);
 assert.equal(calls[1].session.id,'attempt-one');assert.equal(calls[2].session.id,'attempt-one');
 await assessor.handleEvent({...input(),runId:'work-event-second-attempt'});
 assert.equal(calls[3].session,undefined,'the shared assessor must not retain a previous call session');
 for(const turn of calls)assert.deepEqual(turn.input.contextContract,contract);
});
