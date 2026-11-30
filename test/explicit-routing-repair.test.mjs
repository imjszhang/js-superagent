import test from 'node:test';
import assert from 'node:assert/strict';
import {createTurnAssessor} from '../src/runtime/turn-assessor.mjs';

const input=extra=>({intent:{kind:'operator',eventId:'repair',triggerIds:['original'],text:'Original request',...extra},context:{version:1},runId:'routing-repair',timeoutMs:1000});
const result=(kind,extra={})=>({kind,triggerId:['read','defer'].includes(kind)?null:'original',ticketId:null,title:kind==='accept'?'Original work':null,reason:'Original request',read:null,...extra});
function scripted(outputs){
 const turns=[];
 const assessor=createTurnAssessor({config:{timeoutMs:1000},assessmentPrompt:()=>'',runTurn:async turn=>{
  turns.push(turn);turn.checkpoint({driver:'test',id:'repair-session'});
  assert.ok(turns.length<=outputs.length,'unexpected additional model turn');
  return outputs[turns.length-1];
 }});
 return {assessor,turns};
}
function correction(turn,error){
 const prefix=turn.prompt.split('\n')[0];
 assert.match(prefix,error);
 assert.match(prefix,/Preserve the original request intent, supplied authority and any explicitly authorized target/);
 assert.match(prefix,/make a branch change required by the host/);
 assert.match(prefix,/Do not invent work, widen authority or choose accept merely to bypass validation/);
 assert.doesNotMatch(prefix,/Preserve the routing decision/);
}

test('incomplete input repairs an invalid acceptance by deferring without reading or accepting work',async()=>{
 const {assessor,turns}=scripted([result('accept'),result('defer')]);
 const value=await assessor.routeExplicit({...input({incomplete:true}),readContext:()=>assert.fail('no host read requested')});
 assert.equal(value.kind,'defer');assert.equal(turns.length,2);
 correction(turns[1],/Incomplete original input requires defer/);
 assert.equal(turns[1].session.id,'repair-session');
});

test('unread attachment repairs through a bounded read of the same target before attaching',async()=>{
 const {assessor,turns}=scripted([result('attach',{ticketId:'target'}),result('read',{read:{resource:'tickets',recordId:'target'}}),result('attach',{ticketId:'target'})]);
 const reads=[];
 const value=await assessor.routeExplicit({...input(),readContext:request=>{reads.push(request);return {tickets:[{id:'target'}]};}});
 assert.equal(value.kind,'attach');assert.equal(value.ticketId,'target');assert.equal(value.triggerId,'original');
 assert.deepEqual(reads,[{resource:'tickets',recordId:'target'}]);assert.equal(turns.length,3);
 correction(turns[1],/Read the target ticket before attaching or stopping/);
 assert.equal(turns[2].session.id,'repair-session');
});

test('misclassified stop request can read and stop only its original target',async()=>{
 const {assessor,turns}=scripted([result('accept'),result('read',{read:{resource:'tickets',recordId:'original-target'}}),result('stop',{ticketId:'original-target'})]);
 const reads=[];
 const value=await assessor.routeExplicit({...input({stopTicketId:'original-target'}),readContext:request=>{reads.push(request);return {tickets:[{id:'original-target'}]};}});
 assert.equal(value.kind,'stop');assert.equal(value.ticketId,'original-target');assert.equal(turns.length,3);
 assert.deepEqual(reads,[{resource:'tickets',recordId:'original-target'}]);
 correction(turns[1],/An explicit stop command must preserve its original target and action/);
});

test('invalid kind is not binding during repair',async()=>{
 const {assessor,turns}=scripted([result('unknown'),result('defer')]);
 assert.equal((await assessor.routeExplicit(input())).kind,'defer');assert.equal(turns.length,2);
 correction(turns[1],/Invalid explicit routing kind/);
});

test('a malformed defer still carries the specific host requirement to retain defer',async()=>{
 const {assessor,turns}=scripted([result('defer',{triggerId:'original'}),result('defer')]);
 const value=await assessor.routeExplicit(input());
 assert.equal(value.kind,'defer');assert.equal(value.triggerId,null);assert.equal(turns.length,2);
 correction(turns[1],/triggerId must be null when kind=defer; preserve kind=defer and correct only its fields/);
 assert.match(turns[1].prompt,/When the host requires retaining a kind while correcting its fields, retain that kind/);
});

test('repair cannot change an explicit stop to a different target or new work',async()=>{
 const {assessor,turns}=scripted([result('accept'),result('stop',{ticketId:'other-target'}),result('accept')]);
 await assert.rejects(assessor.routeExplicit({...input({stopTicketId:'original-target'}),readContext:()=>assert.fail('no host read requested')}),/An explicit stop command must preserve its original target and action/);
 assert.equal(turns.length,3);
});
