import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { Store } from '../src/store.mjs';
import { projectStateDirectory } from '../src/state-paths.mjs';
import { runtimeOwner } from '../src/runtime-owner.mjs';
import { createMachineCoordinator } from '../src/machine-coordination.mjs';
import { createProjectAgent, isolatedMachineDirectory } from './helpers/runtime-fixture.mjs';
import { fakeCodexIsolationPrelude } from './helpers/codex-isolation-fixture.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function until(check) { for (let count = 0; count < 800; count++) { if (check()) return; await delay(10); } assert.fail('Timed out waiting for runtime state'); }
function fixture(t, driver, workspace = 'copy') {
  const projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'js-superagent-jobs-runtime-')));
  writeFileSync(join(projectRoot, 'example.txt'), 'unchanged\n');
  const runtime = createProjectAgent({ projectRoot, workspace, driver }).init();
  t.after(async () => { await runtime.stop(); runtime.close(); rmSync(projectRoot, { recursive: true, force: true }); });
  return { projectRoot, runtime };
}
const command = milliseconds => ({ kind: 'command', version: '1', command: process.execPath,
  args: ['-e', `setTimeout(()=>{},${milliseconds})`], environment: 'host', allowHostExecution: true, timeoutMs: 20_000 });
const configure = (runtime, profiles, extra = {}) => runtime.configureJobs({ paths: ['example.txt'], profiles, ...extra }, { expectedRevision: 0 });

test('managed wait yields an isolated Worker slot, bounds spare execution, then reacquires before returning', { timeout: 15_000 }, async t => {
  const release = deferred(), started = [], resumed = []; let jobId;
  const { runtime } = fixture(t, { async run(input) {
    started.push(input.ticket.text);
    if (input.ticket.text === 'parent') {
      jobId = input.jobs.launch({ profileId: 'check' }).id;
      assert.equal((await input.jobs.wait(jobId)).status, 'completed');
      resumed.push('parent');
    } else await Promise.race([release.promise, new Promise(resolve => input.signal.addEventListener('abort', resolve, { once: true }))]);
    return { status: 'completed', summary: 'Verified' };
  } });
  t.after(() => release.resolve());
  configure(runtime, { check: command(180) });
  const parent = runtime.submit({ text: 'parent' }); runtime.start({ intervalMs: 10 });
  await until(() => runtime.schedulerStatus().active.some(item => item.yielded));
  const second = runtime.submit({ text: 'second' }), third = runtime.submit({ text: 'third' });
  await until(() => started.includes('second'));
  await until(() => runtime.listJobs(parent.id).find(job => job.id === jobId)?.status === 'completed');
  assert.deepEqual(resumed, []); assert.deepEqual(started, ['parent', 'second']);
  for (let count = 0; count < 15; count++) {
    assert.ok(runtime.schedulerStatus().active.filter(item => !item.yielded).length <= 1);
    await delay(10);
  }
  release.resolve(); await until(() => [parent, second, third].every(ticket => runtime.get(ticket.id).status === 'completed'));
  assert.deepEqual(resumed, ['parent']); assert.equal(started.filter(value => value === 'parent').length, 1);
  assert.equal(runtime.getDomainTicket(parent.id).undelivered.length, 0);
  assert.ok(runtime.schedulerStatus().active.length <= 1);
});

test('in-place managed jobs retain capacity until their parent returns', { timeout: 10_000 }, async t => {
  const started = []; let jobId;
  const { runtime } = fixture(t, { async run(input) {
    started.push(input.ticket.text);
    if (input.ticket.text === 'parent') { jobId = input.jobs.launch({ profileId: 'check' }).id; await input.jobs.wait(jobId); }
    return { status: 'completed', summary: 'Verified' };
  } }, 'in-place');
  configure(runtime, { check: command(400) });
  const parent = runtime.submit({ text: 'parent' }), second = runtime.submit({ text: 'second' }); runtime.start({ intervalMs: 10 });
  await until(() => jobId); await delay(100);
  assert.deepEqual(started, ['parent']); assert.equal(runtime.schedulerStatus().active.some(item => item.yielded), false);
  await until(() => [parent, second].every(ticket => runtime.get(ticket.id).status === 'completed'));
  assert.deepEqual(started, ['parent', 'second']);
});

test('holdSlot command profile serializes tickets with maxWorkers:1 while preserving git worktree isolation', { timeout: 15_000 }, async t => {
  const projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'js-superagent-jobs-holdslot-')));
  const git = args => execFileSync('git', args, { cwd: projectRoot, stdio: 'ignore' });
  writeFileSync(join(projectRoot, 'example.txt'), 'unchanged\n');
  git(['init', '-b', 'main']);
  git(['config', 'user.email', 'test@example.invalid']);
  git(['config', 'user.name', 'Test User']);
  git(['add', 'example.txt']);
  git(['commit', '-m', 'Initial commit']);
  const releaseFile = join(projectRoot, '.release-first');
  const started = [], workspaces = [];
  let firstJobId;
  const runtime = createProjectAgent({ projectRoot, workspace: 'auto', driver: { async run(input) {
    started.push(input.ticket.text);
    workspaces.push(input.workspace.mode);
    if (input.ticket.text === 'first') {
      firstJobId = input.jobs.launch({ profileId: 'exclusive' }).id;
      assert.equal((await input.jobs.wait(firstJobId)).status, 'completed');
    }
    return { status: 'completed', summary: 'Verified' };
  } } }).init();
  t.after(async () => { writeFileSync(releaseFile, 'cleanup'); await runtime.stop(); runtime.close(); rmSync(projectRoot, { recursive: true, force: true }); });
  configure(runtime, {
    exclusive: {
      kind: 'command', version: '1', command: process.execPath,
      args: ['-e', `const fs=require('node:fs');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(releaseFile)})){clearInterval(timer);}},10);`],
      environment: 'host', allowHostExecution: true, timeoutMs: 20_000, holdSlot: true,
    },
  });
  const first = runtime.submit({ text: 'first' }), second = runtime.submit({ text: 'second' });
  runtime.start({ intervalMs: 10 });
  await until(() => firstJobId && runtime.listJobs(first.id).find(job => job.id === firstJobId)?.guardians.length >= 2);
  await delay(150);
  const status = runtime.schedulerStatus();
  assert.equal(status.active.length, 1);
  assert.equal(status.active.some(item => item.yielded), false);
  assert.deepEqual(started, ['first']);
  assert.equal(runtime.get(second.id).status, 'queued');
  assert.deepEqual(workspaces, ['worktree']);
  writeFileSync(releaseFile, 'done');
  await until(() => [first, second].every(ticket => runtime.get(ticket.id).status === 'completed'));
  assert.deepEqual(started, ['first', 'second']);
  assert.deepEqual(workspaces, ['worktree', 'worktree']);
});

test('stop persists cancellation of running managed jobs before releasing ownership and survives reopen', { timeout: 10_000 }, async t => {
  let jobId;
  const { runtime, projectRoot } = fixture(t, { async run(input) {
    jobId = input.jobs.launch({ profileId: 'long-check' }).id;
    try { await input.jobs.wait(jobId); } catch { /* Runtime records interruption. */ }
    return { status: 'completed', summary: 'Stopped' };
  } });
  configure(runtime, { 'long-check': command(15_000) });
  const ticket = runtime.submit({ text: 'Run managed check' }); runtime.start({ intervalMs: 10 });
  await until(() => runtime.listJobs(ticket.id).some(job => job.guardians.length >= 2));
  await runtime.stop();
  const job = runtime.listJobs(ticket.id).find(record => record.id === jobId);
  assert.equal(job.status, 'cancelled'); assert.equal(runtime.schedulerStatus().active.length, 0);
  for (const owner of job.guardians) assert.throws(() => process.kill(owner.pid, 0), error => error.code === 'ESRCH');
  const reopened = createProjectAgent({ projectRoot, driver: { async run() { assert.fail('Interrupted work must not replay'); } } }).init();
  try {
    assert.equal(reopened.listJobs(ticket.id)[0].status, 'cancelled');
    assert.equal(reopened.get(ticket.id).status, 'interrupted'); assert.equal(await reopened.runNext(), null);
  } finally { reopened.close(); }
});

test('nested child job wait retains root ownership and emits no redundant root completion turn', { timeout: 15_000 }, async t => {
  let runs = 0;
  const { runtime, projectRoot } = fixture(t, { async run(input) {
    runs++;
    const child = input.jobs.launch({ profileId: 'child', text: 'Use the trusted nested check.', paths: ['example.txt'] });
    assert.equal((await input.jobs.wait(child.id)).status, 'completed');
    return { version: 2, state: 'ready', summary: 'Nested check completed' };
  } });
  const executable = join(projectRoot, 'fake-child-codex');
  writeFileSync(executable, `#!/usr/bin/env node
${fakeCodexIsolationPrelude({ appServer: true })}
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
const threadId=randomUUID(),turnId='nested-turn',send=value=>process.stdout.write(JSON.stringify(value)+'\\n');
const tool=(id,callId,tool,args)=>send({id,method:'item/tool/call',params:{threadId,turnId,callId,namespace:null,tool,arguments:args}});
createInterface({input:process.stdin}).on('line',line=>{const request=JSON.parse(line);
if(request.method==='initialize')send({id:request.id,result:{}});
if(request.method==='config/read')send({id:request.id,result:__isolationConfig()});
if(request.method==='thread/start')send({id:request.id,result:{thread:{id:threadId}}});
if(request.method==='turn/start'){send({id:request.id,result:{turn:{id:turnId}}});send({method:'turn/started',params:{threadId,turn:{id:turnId}}});tool(100,'nested-start','js_superagent_job_start',{profileId:'check'});}
if(request.id===100&&request.result){const job=JSON.parse(request.result.contentItems[0].text);tool(101,'nested-wait','js_superagent_job_wait',{jobId:job.id});}
if(request.id===101&&request.result){const result=JSON.parse(request.result.contentItems[0].text);send({method:'item/completed',params:{threadId,turnId,item:{type:'agentMessage',phase:'final_answer',text:JSON.stringify({state:result.status==='completed'?'ready':'failed',summary:'Nested check complete',artifacts:[],question:null,questionForTriggerId:null,answers:null,acknowledgedInputIds:[]})}}});send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed',items:[]}}});}
});

`, { mode: 0o700 });
  configure(runtime, { check: command(30), child: { kind: 'agent', version: '1', instruction: 'Use the check profile without editing files.', paths: ['example.txt'] } },
    { childExecution: { driver: 'codex-app-server', executable, timeoutMs: 5000, killGraceMs: 40, enableManagedJobs: true } });
  const ticket = runtime.submit({ text: 'Run a nested check' }); runtime.start({ intervalMs: 10 });
  await until(() => ['completed', 'failed', 'cancelled', 'interrupted', 'waiting'].includes(runtime.get(ticket.id).status));
  const settled = runtime.get(ticket.id);
  assert.equal(settled.status, 'completed', JSON.stringify({ ticketStatus: settled.status, report: settled.reports.at(-1),
    jobs: runtime.listJobs(ticket.id).map(job => ({ kind: job.kind, status: job.status, error: job.error,
      deadlineAt: job.deadlineAt, turns: job.turns?.map(turn => ({ status: turn.status, error: turn.error })),
      executionStatus: job.execution?.status, executionError: job.execution?.error })) }));
  await delay(100);
  const jobs = runtime.listJobs(ticket.id); assert.equal(jobs.length, 2); assert.ok(jobs.every(job => job.status === 'completed'));
  assert.equal(runs, 1); assert.equal(runtime.getDomainTicket(ticket.id).undelivered.length, 0);
  assert.equal(runtime.getDomainTicket(ticket.id).inputs.filter(input => input.kind === 'note' && input.text.startsWith('Managed job ')).length, 1);
});

test('hard parent death leaves a durable interrupted job after owned supervisors exit, without replay', { timeout: 15_000 }, async t => {
  const projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'js-superagent-job-recovery-')));
  const setup = createProjectAgent({ projectRoot, workspace: 'copy', driver: { async run() { assert.fail('Setup cannot execute'); } } }).init();
  configure(setup, { check: command(15_000) }); const ticket = setup.submit({ text: 'A recoverable managed job' }); setup.close();
  const script = `import {createProjectAgent} from ${JSON.stringify(new URL('./helpers/runtime-fixture.mjs', import.meta.url).href)};
const runtime=createProjectAgent({projectRoot:${JSON.stringify(projectRoot)},driver:{async run(input){
const handle=input.jobs.launch({profileId:'check'});
const timer=setInterval(()=>{const record=input.jobs.get(handle.id);if(record.guardians.length>=2){clearInterval(timer);process.send({jobId:handle.id,guardians:record.guardians});}},10);
await input.jobs.wait(handle.id);return{status:'completed',summary:'Done'};
}}}).init();runtime.start({intervalMs:10});`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let diagnostics = ''; child.stderr.on('data', chunk => { diagnostics += chunk; });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); rmSync(projectRoot, { recursive: true, force: true }); });
  const message = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Child did not launch managed work: ${diagnostics}`)), 5000);
    child.once('message', value => { clearTimeout(timeout); resolve(value); });
    child.once('error', error => { clearTimeout(timeout); reject(error); });
  });
  const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGKILL'); await exited;
  await until(() => message.guardians.every(owner => { try { process.kill(owner.pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } }));
  const reopened = createProjectAgent({ projectRoot, driver: { async run() { assert.fail('Recovery must not replay effects'); } } }).init();
  try {
    const job = reopened.listJobs(ticket.id).find(record => record.id === message.jobId);
    assert.equal(job.status, 'interrupted'); assert.equal(job.completion.status, 'interrupted');
    assert.equal(reopened.get(ticket.id).status, 'interrupted'); assert.equal(await reopened.runNext(), null);
    assert.equal(reopened.schedulerStatus().active.length, 0);
  } finally { reopened.close(); }
});

test('runtime settles and recovers startup when stale local ESRCH unknown guardians exist while staying fail-closed for live or remote unknowns', { timeout: 15_000 }, async t => {
  const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  assert.equal(exited.status, 0);
  const deadPid = exited.pid, currentHost = hostname();
  const deadOwner = { ...runtimeOwner(), bootSessionId: '11111111-1111-4111-8111-111111111111' };
  const deadGuardian = { ...deadOwner, pid: deadPid, host: currentHost };
  const deadUnknown = { pid: deadPid, host: currentHost, unknown: true };

  // 1. Settle recovery: stale local ESRCH unknown:true entries in execution.guardians must NOT hold delivery.
  {
    const projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'js-superagent-settle-unknown-')));
    writeFileSync(join(projectRoot, 'example.txt'), 'unchanged\n');
    const dbPath = join(projectStateDirectory(projectRoot), 'state.sqlite');
    const runtime = createProjectAgent({ projectRoot, workspace: 'copy', driver: { async run() {
      const store = new Store(dbPath);
      try {
        const exec = store.getMeta('execution');
        exec.guardians = [...(exec.guardians ?? []), deadGuardian, deadUnknown, deadUnknown, deadUnknown];
        store.setMeta('execution', exec);
      } finally { store.close(); }
      return { status: 'completed', summary: 'Settled with stale local ESRCH unknown guardians' };
    } } }).init();
    t.after(async () => { await runtime.stop(); runtime.close(); rmSync(projectRoot, { recursive: true, force: true }); });
    const ticket = runtime.submit({ text: 'Settle with stale unknown guardians' });
    const settled = await runtime.runNext();
    assert.equal(settled.id, ticket.id);
    assert.equal(settled.status, 'completed');
  }

  // 2. Settle fail-closed: live PID or remote-host unknown:true in execution.guardians MUST hold execution.
  for (const blockingGuardian of [
    { pid: process.pid, host: currentHost, unknown: true },
    { pid: deadPid, host: 'remote-host.invalid', unknown: true },
  ]) {
    const projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'js-superagent-settle-block-')));
    writeFileSync(join(projectRoot, 'example.txt'), 'unchanged\n');
    const dbPath = join(projectStateDirectory(projectRoot), 'state.sqlite');
    const runtime = createProjectAgent({ projectRoot, workspace: 'copy', driver: { async run() {
      const store = new Store(dbPath);
      try {
        const exec = store.getMeta('execution');
        exec.guardians = [...(exec.guardians ?? []), deadGuardian, blockingGuardian];
        store.setMeta('execution', exec);
      } finally { store.close(); }
      return { status: 'completed', summary: 'Should be held for inspection' };
    } } }).init();
    t.after(() => {
      // Clear synthetic blocking guardian before cleanup so test teardown can close cleanly.
      const store = new Store(dbPath);
      try { store.deleteMeta('execution'); } finally { store.close(); }
      try { runtime.close(); } catch {}
      rmSync(projectRoot, { recursive: true, force: true });
    });
    runtime.submit({ text: 'Must hold for inspection' });
    await assert.rejects(runtime.runNext(), /Driver settled while owned processes are still alive/);
  }

  // 3. Startup recovery: stale local ESRCH unknown:true entries in BOTH state.sqlite execution.guardians
  //    and coordination.sqlite leases.guardians must recover cleanly on restart without PROJECT_EXECUTION_ACTIVE / PROJECT_GUARDIANS_ACTIVE.
  {
    const projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'js-superagent-startup-unknown-')));
    writeFileSync(join(projectRoot, 'example.txt'), 'unchanged\n');
    const dbPath = join(projectStateDirectory(projectRoot), 'state.sqlite');
    const setup = createProjectAgent({ projectRoot, workspace: 'copy', driver: { async run() {
      return { status: 'completed', summary: 'Initial run' };
    } } }).init();
    const first = setup.submit({ text: 'Initial run' });
    assert.equal((await setup.runNext()).id, first.id);
    const projectId = setup.projectId;
    setup.close();

    // Inject crashed execution with duplicate stale local ESRCH unknown:true guardians into state.sqlite
    // and matching dead lease with duplicate unknown:true guardians into coordination.sqlite.
    const store = new Store(dbPath);
    try {
      store.setMeta('execution', { ...deadOwner, token: 'crashed-token', runId: 'crashed-run',
        guardians: [deadGuardian, deadUnknown, deadUnknown, deadUnknown] });
    } finally { store.close(); }
    const staleCoordinator = createMachineCoordinator({ projectRoot, projectId }, { directory: isolatedMachineDirectory(projectRoot), processIdentity: () => deadOwner });
    staleCoordinator.register();
    staleCoordinator.acquireLease('runtime', { guardians: [deadGuardian, deadUnknown, deadUnknown, deadUnknown] });

    const restarted = createProjectAgent({ projectRoot, workspace: 'copy', driver: { async run() {
      return { status: 'completed', summary: 'Recovered after restart' };
    } } }).init();
    t.after(async () => { await restarted.stop(); restarted.close(); rmSync(projectRoot, { recursive: true, force: true }); });
    const second = restarted.submit({ text: 'Work after restart' });
    const completed = await restarted.runNext();
    assert.equal(completed.id, second.id);
    assert.equal(completed.status, 'completed');
  }

  // 4. Startup fail-closed: live PID or remote-host unknown:true in state.sqlite execution.guardians
  //    MUST still reject startup with PROJECT_EXECUTION_ACTIVE.
  for (const blockingGuardian of [
    { pid: process.pid, host: currentHost, unknown: true },
    { pid: deadPid, host: 'remote-host.invalid', unknown: true },
  ]) {
    const projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'js-superagent-startup-block-')));
    writeFileSync(join(projectRoot, 'example.txt'), 'unchanged\n');
    const dbPath = join(projectStateDirectory(projectRoot), 'state.sqlite');
    const setup = createProjectAgent({ projectRoot, workspace: 'copy', driver: { async run() {
      return { status: 'completed', summary: 'Initial run' };
    } } }).init();
    setup.submit({ text: 'Pending work' });
    setup.close();
    const store = new Store(dbPath);
    try {
      store.setMeta('execution', { ...deadOwner, token: 'crashed-token', runId: 'crashed-run',
        guardians: [deadGuardian, blockingGuardian] });
    } finally { store.close(); }
    const restarted = createProjectAgent({ projectRoot, workspace: 'copy', driver: { async run() {
      assert.fail('Must not start while live or remote unknown guardian exists');
    } } }).init();
    t.after(() => { restarted.close(); rmSync(projectRoot, { recursive: true, force: true }); });
    await assert.rejects(restarted.runNext(), { code: 'PROJECT_EXECUTION_ACTIVE' });
  }
});
