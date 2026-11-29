import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { once } from 'node:events';
import { createManagedJobs, normalizeManagedJobsSettings } from '../src/runtime/jobs.mjs';
import { withExecutionBudget, EXECUTION_COMPLETED, EXECUTION_CONTINUING } from '../src/runtime/execution-budget.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareWorkspace } from '../src/workspaces.mjs';

function fixture(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'superagent-jobs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'example.txt'), 'original');
  const workspace = prepareWorkspace({ projectRoot: root, ticketId: 'parent', config: { mode: 'copy' }, persist() {} });
  const records = new Map(), wakes = [], slots = [], controller = new AbortController();
  const options = { projectRoot: root, parent: { ticketId: 'ticket', assignmentId: 'assignment', runId: randomUUID(), workspace, scope: { instruction: 'Modify only example.txt', paths: ['example.txt'] } },
    profiles: { check: { kind: 'command', version: '1', command: process.execPath, args: ['-e', "console.log('checked')"], environment: 'host', allowHostExecution: true },
      child: { kind: 'agent', version: '1', instruction: 'Complete the delegated change and report evidence', paths: ['example.txt'] } },
    journal: { list: () => [...records.values()].map(value => structuredClone(value)), save: value => records.set(value.id, structuredClone(value)) },
    wakeParent: event => wakes.push(event), slotChanged: event => slots.push(event), signal: controller.signal,
    prepareChildWorkspace: ({ jobId }) => prepareWorkspace({ projectRoot: root, ticketId: `child-${jobId}`, config: { mode: 'copy' }, persist() {} }),
    createChildDriver: () => ({ async run({ projectRoot }) { writeFileSync(join(projectRoot, 'example.txt'), 'child change'); return { version: 2, state: 'ready', summary: 'Changed example.txt', artifacts: ['example.txt'] }; } }),
    ...overrides };
  return { root, workspace, options, records, wakes, slots, controller, manager: () => { const manager = createManagedJobs(options); manager.forTurn({ runId: options.parent.runId }).bindExecution({ deadlineAt: new Date(Date.now() + 60_000).toISOString(), signal: controller.signal }); return manager; } };
}
async function until(fn, ms = 5000) { const deadline = Date.now() + ms; while (!fn()) { if (Date.now() >= deadline) throw new Error('Condition timed out'); await new Promise(resolve => setTimeout(resolve, 10)); } }
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

test('trusted background command persists intent and completion, wakes once and releases wait capacity', async t => {
  const f = fixture(t), release = join(f.root, 'release-check');
  // This case asserts two observed process identities. Keep the command alive
  // until registration rather than racing an instantaneous console-only child.
  f.options.profiles.check.args = ['-e', `const fs=require('node:fs');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);console.log('checked');}},5);`];
  const manager = f.manager(); t.after(() => manager.close());
  const handle = manager.launch({ profileId: 'check' });
  assert.equal(manager.get(handle.id).status, 'pending');
  const waiting = manager.wait(handle.id);
  await until(() => manager.get(handle.id).guardians.length >= 2);
  writeFileSync(release, 'registered');
  const result = await waiting;
  assert.equal(result.status, 'completed'); assert.equal(result.result.exitCode, 0);
  assert.ok(result.guardians.length >= 2); assert.ok(result.guardians.every(owner => !alive(owner.pid)));
  assert.ok(result.guardians.every(owner => owner.identityVersion === 2 && owner.birth));
  assert.match(readFileSync(result.result.logs.stdout, 'utf8'), /checked/);
  assert.deepEqual(f.slots.map(event => event.held), [false, true]);
  assert.equal(f.wakes.length, 1); assert.equal(f.wakes[0].parent.assignmentId, 'assignment');
  manager.recover(); assert.equal(f.wakes.length, 1);
});

test('model requests cannot substitute commands or broaden a child path scope', async t => {
  const f = fixture(t), manager = f.manager(); t.after(() => manager.close());
  assert.throws(() => manager.launch({ profileId: 'missing' }), /trusted job profile/);
  assert.throws(() => manager.launch({ profileId: 'check', command: 'arbitrary' }), /trusted profile ID/);
  assert.throws(() => manager.launch({ profileId: 'check', text: 'Run a different command' }), /send only profileId for a command profile/);
  assert.throws(() => manager.launch({ profileId: 'check', paths: ['example.txt'] }), /send only profileId for a command profile/);
  assert.throws(() => manager.launch({ profileId: 'child', text: 'Edit everything', paths: ['.'] }), /parent path scope/);
  assert.throws(() => manager.launch({ profileId: 'child', text: 'Escape', paths: ['../outside'] }), /project-relative/);
  assert.equal(f.records.size, 0);
});

test('child agent uses a separate owned workspace and never silently adopts its changes', async t => {
  const f = fixture(t), manager = f.manager(); t.after(() => manager.close());
  const result = await manager.launch({ profileId: 'child', text: 'Change example.txt' }).done;
  assert.equal(result.status, 'completed'); assert.notEqual(result.workspace.path, f.workspace.path);
  assert.equal(readFileSync(join(result.workspace.path, 'example.txt'), 'utf8'), 'child change');
  assert.equal(readFileSync(join(f.workspace.path, 'example.txt'), 'utf8'), 'original');
  assert.equal(readFileSync(join(f.root, 'example.txt'), 'utf8'), 'original');
  assert.equal(result.changes[0].path, 'example.txt');
});

test('omitted child text uses its trusted instruction without changing request identity or scope', async t => {
  const received=[];
  const f=fixture(t,{createChildDriver:()=>({async run(input){received.push(input.ticket);return{version:2,state:'ready',summary:'Trusted child instruction checked'};}})});
  const manager=f.manager();t.after(()=>manager.close());
  const request=Object.freeze({profileId:'child',paths:['example.txt']});
  const handle=manager.launch(request,{requestId:'default-instruction'}),result=await handle.done;
  assert.equal(result.status,'completed');assert.equal(received[0].text,f.options.profiles.child.instruction);
  assert.match(received[0].scope,/Allowed change paths: example\.txt/);
  assert.equal(result.requestDigest,createHash('sha256').update(JSON.stringify(request)).digest('hex'));
  assert.equal(manager.launch(request,{requestId:'default-instruction'}).id,handle.id);
  assert.throws(()=>manager.launch({...request,text:f.options.profiles.child.instruction},{requestId:'default-instruction'}),/identity conflict/);
  assert.throws(()=>manager.launch({profileId:'child',paths:['.']}),/parent path scope/);
  for(const value of ['',null,undefined,42])assert.throws(()=>manager.launch({profileId:'child',text:value}),/Invalid child task/);
  await manager.launch({profileId:'child',text:'An explicit, narrower task'}).done;
  assert.equal(received[1].text,'An explicit, narrower task');assert.equal(received.length,2);
});

test('shared child workspaces and out-of-scope writes fail before delivery', async t => {
  const shared = fixture(t); shared.options.prepareChildWorkspace = () => shared.workspace;
  const first = shared.manager(); t.after(() => first.close());
  assert.equal((await first.launch({ profileId: 'child', text: 'Change file' }).done).status, 'failed');
  const outside = fixture(t, { createChildDriver: () => ({ async run({ projectRoot }) { writeFileSync(join(projectRoot, 'outside.txt'), 'not authorized'); return { version: 2, state: 'ready', summary: 'Changed outside', artifacts: [] }; } }) });
  const second = outside.manager(); t.after(() => second.close());
  const result = await second.launch({ profileId: 'child', text: 'Only example.txt' }).done;
  assert.equal(result.status, 'failed'); assert.match(result.error, /outside its delegated path scope/);
});

test('job count, concurrent capacity and nested depth are bounded across child managers', async t => {
  const f = fixture(t, { limits: { maxJobs: 2, maxActive: 1, maxDepth: 0 } });
  const manager = f.manager(); t.after(() => manager.close());
  assert.throws(() => manager.launch({ profileId: 'child', text: 'Cannot delegate' }), /depth budget/);
  const one = manager.launch({ profileId: 'check' });
  assert.throws(() => manager.launch({ profileId: 'check' }), /active capacity/);
  await one.done; await manager.launch({ profileId: 'check' }).done;
  assert.throws(() => manager.launch({ profileId: 'check' }), /count budget/);
});

test('nested jobs share the root budget and completion identifies the actual parent', async t => {
  const f = fixture(t, { limits: { maxJobs: 3, maxActive: 2, maxDepth: 1 }, createChildDriver: () => ({ async run({ jobs }) {
    assert.throws(() => jobs.launch({ profileId: 'child', text: 'Another child' }), /depth budget/);
    const check = jobs.launch({ profileId: 'check' });
    assert.equal((await jobs.wait(check.id)).status, 'completed');
    return { version: 2, state: 'ready', summary: 'Nested command verified', artifacts: [] };
  } }) });
  const manager = f.manager(); t.after(() => manager.close());
  const child = manager.launch({ profileId: 'child', text: 'Run the trusted check' });
  assert.equal((await child.done).status, 'completed');
  assert.equal(f.records.size, 2);
  assert.equal(new Set([...f.records.values()].map(record => record.rootRunId)).size, 1);
  assert.equal(f.wakes[0].parent.jobId, child.id);
  assert.equal(f.wakes[1].parent.runId, f.options.parent.runId);
});

test('parent cancellation and human handoff stop owned jobs before releasing them', async t => {
  for (const mode of ['cancel', 'handoff']) await t.test(mode, async t => {
    const f = fixture(t);
    f.options.profiles.check.args = ['-e', 'setInterval(() => {}, 1000)'];
    const manager = f.manager(); t.after(() => manager.close());
    const handle = manager.launch({ profileId: 'check' });
    await until(() => manager.get(handle.id).guardians.length >= 2);
    const result = mode === 'handoff' ? await manager.handoff(handle.id, 'A person must inspect the environment') : (f.controller.abort(), await handle.done);
    assert.equal(result.status, mode === 'handoff' ? 'handed-off' : 'cancelled');
    assert.ok(result.guardians.every(owner => !alive(owner.pid)));
    if (mode === 'handoff') assert.equal(f.slots.at(-1).held, false);
    else assert.throws(() => manager.launch({ profileId: 'check' }), /stopped/);
  });
});

test('timeout is distinct and completion wakes can be durably retried', async t => {
  const f = fixture(t, { wakeParent() { throw new Error('local notification store unavailable'); } });
  f.options.profiles.check.args = ['-e', 'setInterval(() => {}, 1000)'];
  f.options.profiles.check.timeoutMs = 200;
  const manager = f.manager(); t.after(() => manager.close());
  const result = await manager.launch({ profileId: 'check' }).done;
  assert.equal(result.status, 'timed-out'); assert.equal(result.completion.deliveredAt, null);
  const stableId = result.completion.id;
  const resumed = createManagedJobs({ ...f.options, wakeParent: event => f.wakes.push(event) }); t.after(() => resumed.close());
  resumed.recover(); resumed.recover();
  assert.equal(f.wakes.length, 1); assert.equal(f.wakes[0].id, stableId);
});

test('recovery never replays interrupted commands or adopts unverifiable old owners', async t => {
  const f = fixture(t), manager = f.manager(); t.after(() => manager.close());
  const completed = await manager.launch({ profileId: 'check' }).done;
  const record = { ...completed, status: 'running', completion: undefined, owner: { host: hostname(), pid: 99999999 }, guardians: [] };
  f.records.set(record.id, record);
  assert.equal(manager.recover().interrupted, 1);
  assert.equal(manager.get(record.id).status, 'interrupted');
  record.status = 'running'; record.owner = { host: 'remote-host', pid: 1 }; f.records.set(record.id, record);
  assert.equal(manager.recover().unverifiedOwners, 1);
  assert.equal(manager.get(record.id).status, 'running');
});

test('durable request identity prevents duplicate tool starts and rejects changed payloads', async t => {
  const f = fixture(t), manager = f.manager(); t.after(() => manager.close());
  const first = manager.launch({ profileId: 'check' }, { requestId: 'tool-call-1' });
  assert.equal(manager.launch({ profileId: 'check' }, { requestId: 'tool-call-1' }).id, first.id);
  await first.done;
  const resumed = f.manager(); t.after(() => resumed.close());
  assert.equal(resumed.launch({ profileId: 'check' }, { requestId: 'tool-call-1' }).id, first.id);
  assert.throws(() => resumed.launch({ profileId: 'child', text: 'Different action' }, { requestId: 'tool-call-1' }), /identity conflict/);
  assert.equal(f.records.size, 1);
});

test('all concurrent waits remain blocked until async slot reacquisition completes', async t => {
  let releaseCapacity, reacquiring = false;
  const available = new Promise(resolve => { releaseCapacity = resolve; });
  const f = fixture(t, { slotChanged: async event => { if (event.held) { reacquiring = true; await available; } } });
  const manager = f.manager(); t.after(() => manager.close());
  const first = manager.launch({ profileId: 'check' }), second = manager.launch({ profileId: 'check' });
  let resumed = 0;
  const waits = [manager.wait(first.id).then(() => resumed++), manager.wait(second.id).then(() => resumed++)];
  await until(() => reacquiring);
  assert.equal(resumed, 0); releaseCapacity();
  await Promise.all(waits); assert.equal(resumed, 2);
});

test('managed job configuration is JSON-only, explicit about paths, and normalizes idempotently', () => {
  const raw = { paths: ['src'], profiles: { worker: { kind: 'agent', version: '1', instruction: 'Only edit src', paths: ['src'] } }, childExecution: { driver: 'codex-app-server', enableManagedJobs: true } };
  const normalized = normalizeManagedJobsSettings(raw);
  assert.deepEqual(normalizeManagedJobsSettings(normalized), normalized);
  assert.equal(normalized.limits.backgroundTimeoutMs, 30 * 60 * 1000);
  assert.equal(normalized.limits.maxPreviewTtlMs, 30 * 60 * 1000);
  assert.throws(() => normalizeManagedJobsSettings({ profiles: raw.profiles }), /paths/);
  assert.throws(() => normalizeManagedJobsSettings({ ...raw, childExecution: { driver: 'codex', enableManagedJobs: true } }), /app-server/);
});

import { runtimeOwner } from '../src/runtime-owner.mjs';
test('managed-job journals retain v2 owners and recover rebooted renamed owners without stealing live or foreign jobs', async t => {
  const f=fixture(t), manager=f.manager();t.after(()=>manager.close());
  const completed=await manager.launch({profileId:'child'}).done;
  assert.equal(completed.owner.identityVersion,2);
  const oldBoot={...runtimeOwner(),host:'previous-network-name',bootSessionId:'11111111-1111-4111-8111-111111111111'};
  const owners=[['dead',oldBoot],['live',{...runtimeOwner(),host:'previous-network-name'}],['foreign',{...oldBoot,machineId:`sha256:${'f'.repeat(64)}`}]];
  for(const [id,owner] of owners)f.records.set(id,{...structuredClone(completed),id,token:id,status:'running',endedAt:undefined,completion:undefined,owner,guardians:[]});
  const reopened=f.manager();t.after(()=>reopened.close());
  assert.deepEqual(reopened.recover(),{interrupted:1,unverifiedOwners:2});
  assert.equal(f.records.get('dead').status,'interrupted');assert.equal(f.records.get('live').status,'running');assert.equal(f.records.get('foreign').status,'running');
});

test('agent and command guardians retain both incarnations when a PID is reused between registrations',async t=>{
 for(const kind of ['agent','command'])await t.test(kind,async t=>{
  const original=childProcess.execFileSync,observed=new Set();
  const probe=t.mock.method(childProcess,'execFileSync',(file,args,options)=>{
   const value=original(file,args,options);
   if(file==='ps'&&args.includes('lstart=')&&Number(args[1])!==process.pid&&!observed.has(args[1])){
    observed.add(args[1]);return 'S previous-incarnation\n';
   }
   return value;
  });
  syncBuiltinESMExports();
  let child,closed,registeredPid;
  const f=fixture(t,{createChildDriver:()=>({async run(input){
   child=childProcess.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
   closed=once(child,'exit');await once(child,'spawn');registeredPid=child.pid;
   input.registerProcess(child.pid);input.registerProcess(child.pid);
   child.kill();await closed;return {version:2,state:'ready',summary:'Guardian registrations checked',artifacts:[]};
  }})});
  f.options.profiles.check.args=['-e','setTimeout(()=>{},100)'];
  const manager=f.manager();
  try {
   const result=await manager.launch({profileId:kind==='agent'?'child':'check'}).done;
   assert.equal(result.status,'completed');
   const owners=result.guardians.filter(owner=>owner.pid===(registeredPid??result.result.pid));
   assert.equal(owners.length,2);assert.equal(new Set(owners.map(owner=>owner.birth)).size,2);
   assert.ok(owners.every(owner=>owner.identityVersion===2));
  } finally {
   if(child?.exitCode===null&&child.signalCode===null){child.kill();await closed;}
   await manager.close();probe.mock.restore();syncBuiltinESMExports();
  }
 });
});


const childReady = { version: 2, state: 'ready', summary: 'Child result verified', artifacts: [] };
function cleanupGate() { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; }
const afterJobDeadline = async (manager, id) => delay(Math.max(1, Date.parse(manager.get(id).deadlineAt) - Date.now() + 30));

test('child timely native result pauses its outer timer while cleanup retains ownership', async t => {
  const cleanup = cleanupGate(); let completed = false;
  const f = fixture(t, { limits: { maxActive: 1 }, createChildDriver: () => ({ reportVersion: 2,
    run: input => withExecutionBudget(input, 1000, async bounded => {
      bounded[EXECUTION_COMPLETED](); completed = true;
      await cleanup.promise; return childReady;
    }),
  }) });
  f.options.profiles.child.timeoutMs = 400;
  const manager = f.manager(); t.after(async () => { cleanup.release(); await manager.close(); });
  const handle = manager.launch({ profileId: 'child' });
  await until(() => completed); await afterJobDeadline(manager, handle.id);
  assert.equal(manager.get(handle.id).status, 'running'); assert.equal(f.wakes.length, 0);
  assert.throws(() => manager.launch({ profileId: 'child' }), /active capacity/);
  cleanup.release();
  const result = await handle.done;
  assert.equal(result.status, 'completed'); assert.equal(result.turns[0].status, 'completed');
  assert.equal(f.wakes.length, 1); assert.ok(Date.parse(result.endedAt) > Date.parse(result.deadlineAt));
});

test('child late custom result times out only after its owned work settles', async t => {
  const cleanup = cleanupGate(); let input;
  const f = fixture(t, { createChildDriver: () => ({ reportVersion: 2, async run(value) {
    input = value; await cleanup.promise; return childReady;
  } }) });
  f.options.profiles.child.timeoutMs = 400;
  const manager = f.manager(); t.after(async () => { cleanup.release(); await manager.close(); });
  const handle = manager.launch({ profileId: 'child' });
  await until(() => input); await afterJobDeadline(manager, handle.id);
  assert.equal(input.signal.aborted, true); assert.equal(manager.get(handle.id).status, 'running'); assert.equal(f.wakes.length, 0);
  cleanup.release(); const result = await handle.done;
  assert.equal(result.status, 'timed-out'); assert.equal(result.turns[0].status, 'inspection');
});

test('manual child cancellation still overrides a timely receipt and waits for cleanup', async t => {
  const cleanup = cleanupGate(); let input, completed = false;
  const f = fixture(t, { createChildDriver: () => ({ reportVersion: 2,
    run: value => withExecutionBudget(value, 1000, async bounded => {
      input = bounded; bounded[EXECUTION_COMPLETED](); completed = true;
      await cleanup.promise; return childReady;
    }),
  }) });
  f.options.profiles.child.timeoutMs = 400;
  const manager = f.manager(); t.after(async () => { cleanup.release(); await manager.close(); });
  const handle = manager.launch({ profileId: 'child' });
  await until(() => completed);
  const cancelled = manager.cancel(handle.id); await until(() => input.signal.aborted);
  assert.equal(manager.get(handle.id).status, 'running'); assert.equal(f.wakes.length, 0);
  cleanup.release(); assert.equal((await cancelled).status, 'cancelled');
  assert.equal((await handle.done).status, 'cancelled'); assert.equal(f.wakes.length, 1);
});

test('child queued next turn restores the original deadline rather than receiving a fresh budget', async t => {
  const firstCleanup = cleanupGate(), secondCleanup = cleanupGate(), calls = [];
  const f = fixture(t, { createChildDriver: () => ({ reportVersion: 2, capabilities: { sessionResume: true },
    run: input => withExecutionBudget(input, 1000, async bounded => {
      calls.push(bounded); bounded.checkpoint({ driver: 'fixture', id: 'child-session' });
      if (calls.length === 1) { bounded[EXECUTION_COMPLETED](); await firstCleanup.promise; }
      else await secondCleanup.promise;
      return childReady;
    }),
  }) });
  f.options.profiles.child.timeoutMs = 700;
  const manager = f.manager(); t.after(async () => { firstCleanup.release(); secondCleanup.release(); await manager.close(); });
  const handle = manager.launch({ profileId: 'child' });
  await until(() => calls.length === 1);
  manager.message(handle.id, { text: 'Check the remaining authorized detail' }, { requestId: 'next-turn' });
  await delay(80); firstCleanup.release(); await until(() => calls.length === 2);
  assert.equal(calls[0].deadlineAt, calls[1].deadlineAt);
  assert.ok(calls[1].timeoutMs < calls[0].timeoutMs);
  await afterJobDeadline(manager, handle.id);
  assert.equal(calls[1].signal.aborted, true); assert.equal(manager.get(handle.id).status, 'running');
  secondCleanup.release(); const result = await handle.done;
  assert.equal(result.status, 'timed-out'); assert.equal(result.turns.length, 2); assert.equal(result.turns[0].status, 'completed');
});

test('child completion cannot start a queued turn after cleanup exhausts the original deadline', async t => {
  const cleanup = cleanupGate(); let calls = 0;
  const f = fixture(t, { createChildDriver: () => ({ reportVersion: 2, capabilities: { sessionResume: true },
    run: input => withExecutionBudget(input, 1000, async bounded => {
      calls++; bounded.checkpoint({ driver: 'fixture', id: 'child-session' }); bounded[EXECUTION_COMPLETED]();
      await cleanup.promise; return childReady;
    }),
  }) });
  f.options.profiles.child.timeoutMs = 400;
  const manager = f.manager(); t.after(async () => { cleanup.release(); await manager.close(); });
  const handle = manager.launch({ profileId: 'child' });
  await until(() => calls === 1);
  manager.message(handle.id, { text: 'Check remaining detail' }, { requestId: 'queued' });
  await afterJobDeadline(manager, handle.id); cleanup.release();
  assert.equal((await handle.done).status, 'timed-out'); assert.equal(calls, 1);
});

test('child read continuation restores its outer cancellation timer without extending the cap', async t => {
  const cleanup = cleanupGate(); let input, resumed = false;
  const f = fixture(t, { createChildDriver: () => ({ reportVersion: 2, async run(value) {
    input = value; value[EXECUTION_COMPLETED](Date.now()); await delay(20);
    value[EXECUTION_CONTINUING](); resumed = true;
    await cleanup.promise; return childReady;
  } }) });
  f.options.profiles.child.timeoutMs = 400;
  const manager = f.manager(); t.after(async () => { cleanup.release(); await manager.close(); });
  const handle = manager.launch({ profileId: 'child' }); await until(() => resumed);
  await afterJobDeadline(manager, handle.id); assert.equal(input.signal.aborted, true);
  assert.equal(manager.get(handle.id).status, 'running'); cleanup.release();
  assert.equal((await handle.done).status, 'timed-out');
});
