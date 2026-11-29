import test from 'node:test';
import assert from 'node:assert/strict';
import {runExplicitRoute,validateExplicitRoute,explicitRoutingPrompt} from '../src/runtime/explicit-routing.mjs';
import {createTurnAssessor} from '../src/runtime/turn-assessor.mjs';
import {copyExecutionReceipt} from '../src/runtime/execution-budget.mjs';
const input=()=>({intent:{kind:'operator',eventId:'e',triggerIds:['original'],text:'Original request'},context:{version:1},runId:'routing-test',timeoutMs:1000});
const result=(kind='accept',extra={})=>({kind,triggerId:['read','defer'].includes(kind)?null:'original',ticketId:null,title:kind==='accept'?'Original work':null,reason:'Explicit input',read:null,...extra});

test('routing schema rejects authority expansion, invented inputs, unread targets and omitted fields',()=>{
 for(const invalid of [{...result(),actor:{}},{...result(),triggerId:'invented'},{...result('attach'),ticketId:'unknown'},{...result(),title:null},{kind:'defer',reason:'ambiguous'},result('defer',{triggerId:'original'}),result('ignore',{title:'invalid'})]){
  assert.throws(()=>validateExplicitRoute(invalid,input()),/routing|Route|Read|Accept|fields|Defer|Only/i);
 }
 assert.equal(validateExplicitRoute(result('attach',{ticketId:'known'}),input(),[{id:'known'}]).ticketId,'known');
});
test('bounded reads preserve target provenance and native session is fresh per route attempt',async()=>{
 const turns=[],reads=[];let attempt=0;
 const assessor=createTurnAssessor({config:{timeoutMs:1000},assessmentPrompt:()=>'',runTurn:async turn=>{
  turns.push(turn);turn.checkpoint({driver:'test',id:`route-session-${attempt}`});
  if(!turn.session)return result('read',{read:{resource:'tickets',recordId:'target'}});
  return result('attach',{ticketId:'target'});
 }});
 for(attempt=0;attempt<2;attempt++)await assessor.routeExplicit({...input(),session:{id:'old-wide-session'},readContext:request=>{reads.push(request);return {tickets:[{id:'target'}],text:'current target'};}});
 assert.equal(turns[0].session,undefined);assert.equal(turns[2].session,undefined);assert.equal(turns[1].session.id,'route-session-0');assert.equal(reads.length,2);
 for(const turn of turns){assert.equal(turn.kind,'route');assert.match(turn.prompt,/Similar subject is not attachment/);assert.match(turn.prompt,/Questions, management, answers, recovery/);assert.ok(turn.schema.properties.read);}
});
test('format repair is bounded and transport failures never fall back',async()=>{
 let calls=0;await assert.rejects(runExplicitRoute(input(),{call:async()=>{calls++;return {kind:'bad'};}}));assert.equal(calls,3);
 calls=0;await assert.rejects(runExplicitRoute(input(),{call:async()=>{calls++;throw new Error('transport failed');}}),/transport failed/);assert.equal(calls,1);
});
test('deadline includes reads and format repair and rejects invalid clocks',async()=>{
 let now=0,calls=0;
 await assert.rejects(runExplicitRoute({...input(),deadlineAt:'not-a-date'},{call:()=>result()}),/deadlineAt/);
 await assert.rejects(runExplicitRoute({...input(),deadlineAt:new Date(10).toISOString(),readContext:()=>{now=11;return {}; }},{now:()=>now,call:async()=>{calls++;return result('read',{read:{resource:'tickets'}});}}),{code:'EXECUTION_BUDGET_EXHAUSTED'});assert.equal(calls,1);
 now=0;calls=0;await assert.rejects(runExplicitRoute({...input(),deadlineAt:new Date(10).toISOString()},{now:()=>now,call:async()=>{calls++;now=11;return {kind:'bad'};}}),{code:'EXECUTION_BUDGET_EXHAUSTED'});assert.equal(calls,1);
});
test('timely native completion may finish cleanup after deadline but cannot start defer or another read',async()=>{
 for(const kind of ['accept','defer','read']){
  let now=0;const work=()=>runExplicitRoute({...input(),deadlineAt:new Date(10).toISOString()},{now:()=>now,call:async()=>{now=11;return copyExecutionReceipt(5,result(kind,kind==='read'?{read:{resource:'tickets'}}:{}));}});
  if(kind==='accept')assert.equal((await work()).kind,'accept');else await assert.rejects(work(),{code:'EXECUTION_BUDGET_EXHAUSTED'});
 }
});
test('the explicit prompt carries the versioned host projection without business-specific dispatch rules',()=>{
 const prompt=explicitRoutingPrompt(input(),[]);
 assert.match(prompt,/"version":1/);assert.match(prompt,/host preserves text and permissions/);assert.doesNotMatch(prompt,/Flomo|Collector|knowledge-intake|https?:/i);
});
