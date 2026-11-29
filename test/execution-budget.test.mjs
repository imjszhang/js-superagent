import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExecutionBudget, ExecutionBudgetExhausted, EXECUTION_COMPLETED, EXECUTION_CONTINUING, EXECUTION_TIMEOUT_MS, EXECUTION_SCOPE, withExecutionBudget, copyExecutionReceipt } from '../src/runtime/execution-budget.mjs';
import { createManagedJobs } from '../src/runtime/jobs.mjs';
import { RuntimeMachineGuard } from '../src/runtime/machine-guard.mjs';
import { coordinationFailure, runBoundedWorkEvent } from '../src/runtime/coordination.mjs';
import { assessmentFailure } from '../src/runtime/assessment.mjs';
import { runBoundedAssessment } from '../src/context-requests.mjs';
import { createCodexAppServerDriver } from '../src/drivers/codex-app-server.mjs';
import { executeDshTurn, createDshSdkDriver } from '../src/drivers/dsh.mjs';
import { executeCursorTurn, createCursorAgentDriver } from '../src/drivers/cursor-agent.mjs';

import { createHarnessRegistry } from '../src/harness/registry.mjs';
import { createTurnAssessor } from '../src/runtime/turn-assessor.mjs';

const at = value => new Date(value).toISOString();
const exhausted = error => error.code === 'EXECUTION_BUDGET_EXHAUSTED' && error.retryable === false;
function machine(clock, acquire) {
  const guard = Object.create(RuntimeMachineGuard.prototype), released = [], cancelled = [];
  Object.assign(guard, { now: () => clock.now, assert() {}, ready: async () => {}, heartbeatIfOwned() {},
    slots: new Map(), yieldedSlots: new Map(), finishedSlots: new Set(), waiting: new Map(),
    coordinator: { acquireSlot: acquire, cancelSlot: key => cancelled.push(key), releaseSlot: slot => released.push(slot) } });
  return { guard, released, cancelled };
}
test('absolute cap cannot be extended; expiry is distinct from a retryable transport timeout', () => {
  let now = 10;
  const budget = createExecutionBudget({ deadlineAt: at(100), timeoutMs: 1000, now: () => now });
  assert.equal(budget.remaining(), 90); now = 99; assert.equal(budget.input({}).timeoutMs, 1);
  const child = createExecutionBudget({ ...budget.input({}), timeoutMs: 5000, now: () => now });
  assert.equal(child.deadlineAt, at(100)); now = 100;
  assert.throws(() => child.check('read'), error => {
    assert.ok(error instanceof ExecutionBudgetExhausted);
    assert.equal(coordinationFailure(error), 'exhausted'); assert.equal(assessmentFailure(error).retryable, false); return true;
  });
  for (const deadlineAt of ['tomorrow', '2026-01-01', 123, null]) assert.throws(() => createExecutionBudget({ deadlineAt }), /UTC ISO/);
});
test('expired coordinator and routeExplicit never launch or retain a queued slot', async () => {
  const clock = { now: 0 }; let calls = 0, acquisitions = 0;
  const f = machine(clock, () => { acquisitions++; clock.now = 101; return { acquired: false }; });
  const facade = f.guard.driver({ routeExplicit: async () => { calls++; } }, 'coordinator');
  await assert.rejects(facade.routeExplicit({ runId: 'route', deadlineAt: at(100) }), exhausted);
  assert.equal(calls, 0); assert.equal(acquisitions, 1); assert.deepEqual(f.cancelled, ['route']); assert.equal(f.guard.waiting.size, 0);
});
test('expiry immediately after acquiring an empty slot returns it without starting a model', async () => {
  const clock = { now: 0 }, slot = { id: 'slot' }; let calls = 0;
  const f = machine(clock, () => { clock.now = 100; return { acquired: true, slot }; });
  await assert.rejects(f.guard.model(async () => { calls++; }, { runId: 'run', deadlineAt: at(100) }, 'coordinator'), exhausted);
  assert.equal(calls, 0); assert.deepEqual(f.released, [slot]); assert.equal(f.guard.slots.size, 0);
});
test('machine waiting consumes coordinator budget, ordinary worker timeout starts after admission', async () => {
  for (const kind of ['coordinator', 'worker']) {
    const clock = { now: 0 }; let acquisitions = 0, seen;
    const f = machine(clock, () => { clock.now += 30; return ++acquisitions === 1 ? { acquired: false } : { acquired: true, slot: {} }; });
    const result = await f.guard.model(async input => { seen = input; return 'done'; }, { runId: kind, timeoutMs: 100 }, kind);
    assert.equal(result, 'done'); assert.equal(seen.timeoutMs, kind === 'coordinator' ? 40 : 100);
    assert.equal(seen.deadlineAt, at(kind === 'coordinator' ? 100 : 160)); assert.equal(f.guard.slots.size, 0);
  }
});
test('one expired ready waiter cannot cancel another shared identity probe', async () => {
  const clock = { now: 0 }; let finish, calls = 0;
  const ready = new Promise(resolve => { finish = resolve; });
  const f = machine(clock, ({ key }) => ({ acquired: true, slot: { key } }));
  f.guard.ready = () => ready;
  const first = f.guard.model(async () => { calls++; }, { runId: 'a', deadlineAt: at(10) }, 'coordinator');
  const rejected = assert.rejects(first, exhausted);
  const second = f.guard.model(async () => { calls++; return 'ok'; }, { runId: 'b', deadlineAt: at(100) }, 'coordinator');
  clock.now = 20; finish(); await rejected; assert.equal(await second, 'ok'); assert.equal(calls, 1);
});
test('late custom results are rejected only after owned work has settled', async () => {
  const clock = { now: 0 }, f = machine(clock, () => ({ acquired: true, slot: {} })); let cleaned = false;
  await assert.rejects(f.guard.model(async () => {
    clock.now = 200; assert.equal(f.released.length, 0); await Promise.resolve(); cleaned = true; return 'late';
  }, { runId: 'late', deadlineAt: at(100) }, 'coordinator'), exhausted);
  assert.equal(cleaned, true); assert.equal(f.released.length, 1);
});
test('host reads cannot renew the cap or return late actions', async () => {
  const candidate = { thread: { key: 'test:thread' }, triggers: [{ id: 'trigger', threads: [] }], tickets: [] };
  let now = 0, calls = 0;
  await assert.rejects(runBoundedAssessment({ candidate, deadlineAt: at(100), timeoutMs: 1000, now: () => now,
    call: async () => { calls++; return { kind: 'read', resource: 'triggers', recordId: 'trigger', offset: 0 }; },
    readContextRecord: async () => { now = 101; return { resource: 'triggers', id: 'trigger', version: 'one', offset: 0, text: 'data' }; },
  }), exhausted); assert.equal(calls, 1);
  now = 0; calls = 0;
  await assert.rejects(runBoundedWorkEvent({ deadlineAt: at(100), context: {}, readContext: async () => { now = 101; return {}; } }, {
    timeoutMs: 1000, now: () => now, call: async () => { calls++; return { kind: 'read', summary: '', actions: [], read: {} }; },
  }), exhausted); assert.equal(calls, 1);
});
test('Codex total cap covers slow isolation preflight and never creates a working guardian', async t => {
  const root = mkdtempSync(join(tmpdir(), 'budget-preflight-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const executable = join(root, 'slow.mjs'), pidFile = join(root, 'probe-pid');
  writeFileSync(executable, `#!${process.execPath}\nimport {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},1000);`, { mode: 0o700 });
  let registered = 0;
  await assert.rejects(createCodexAppServerDriver({ executable, timeoutMs: 10000 }).run({ projectRoot: root, runId: 'slow-preflight',
    deadlineAt: at(Date.now() + 200), ticket: { id: 'ticket', text: 'work', scope: 'work', messages: [], reports: [] },
    checkpoint() {}, registerProcess() { registered++; },
  }), exhausted);
  assert.equal(registered, 0);
  if (existsSync(pidFile)) assert.throws(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0), { code: 'ESRCH' });
});
test('direct native entry points refuse an expired cap before probing executables', async () => {
  const input = { deadlineAt: at(0), projectRoot: '/', runId: 'expired', prompt: 'work', checkpoint() {}, registerProcess() { throw new Error('must not launch'); } };
  await assert.rejects(executeCursorTurn({ executable: '/nonexistent', timeoutMs: 1000 }, input), exhausted);
  await assert.rejects(executeDshTurn({ executable: '/nonexistent', timeoutMs: 1000, model: 'fixture',
    backend: { auth: 'api-key', provider: 'deepseek-official', protocol: 'anthropic-messages', baseURL: 'https://api.deepseek.com/anthropic', apiKeyEnv: 'TEST_BUDGET_NO_KEY' } }, input), exhausted);
});

test('DSH and Cursor version probes consume the absolute execution budget', async t => {
  const root = mkdtempSync(join(tmpdir(), 'budget-version-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const executable = join(root, 'slow.mjs'), pidFile = join(root, 'probe-pid');
  writeFileSync(executable, `#!${process.execPath}\nimport {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},1000);`, { mode: 0o700 });
  const input = { projectRoot: root, runId: 'probe-budget', prompt: 'work', checkpoint() { throw new Error('must not checkpoint'); }, registerProcess() { throw new Error('must not launch'); } };
  for (const run of [
    bounded => executeCursorTurn({ executable, timeoutMs: 5000 }, bounded),
    bounded => executeDshTurn({ executable, timeoutMs: 5000, model: 'fixture', backend: {
      auth: 'api-key', provider: 'deepseek-official', protocol: 'anthropic-messages', baseURL: 'https://api.deepseek.com/anthropic', apiKeyEnv: 'TEST_BUDGET_NO_KEY' } }, bounded),
  ]) {
    await assert.rejects(run({ ...input, deadlineAt: at(Date.now() + 200) }), exhausted);
    if (existsSync(pidFile)) assert.throws(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0), { code: 'ESRCH' });
  }
});

test('a parent cannot reacquire a yielded machine slot after its execution cap expires', async () => {
  const clock = { now: 0 }, f = machine(clock, () => ({ acquired: true, slot: {} }));
  f.guard.coordinator.yieldSlot = () => {};
  await assert.rejects(f.guard.model(async () => {
    await f.guard.slotChanged({ parent: { runId: 'parent' }, held: false });
    clock.now = 101;
    await f.guard.slotChanged({ parent: { runId: 'parent' }, held: true });
  }, { runId: 'parent', deadlineAt: at(100) }, 'worker'), exhausted);
  assert.equal(f.guard.waiting.size, 0); assert.equal(f.guard.slots.size, 0); assert.equal(f.guard.yieldedSlots.size, 0);
});

test('a before-start retry using the same execution input cannot obtain a fresh budget', async () => {
  const clock = { now: 0 }, f = machine(clock, () => ({ acquired: true, slot: {} })), input = { runId: 'retry', timeoutMs: 100 };
  await assert.rejects(f.guard.model(async () => { clock.now = 40; throw Object.assign(new Error('temporary fork error'), { code: 'EAGAIN' }); }, input, 'worker'), { code: 'EAGAIN' });
  let remaining;
  await f.guard.model(async value => { remaining = value.timeoutMs; }, input, 'worker');
  assert.equal(remaining, 60);
});


test('timely native completion keeps ownership through slow cleanup without spending execution budget', async () => {
  const clock = { now: 0 }, f = machine(clock, () => ({ acquired: true, slot: {} }));
  const result = await f.guard.model(async input => {
    clock.now = 50; input[EXECUTION_COMPLETED](50);
    clock.now = 150; assert.equal(f.released.length, 0); assert.equal(input.signal.aborted, false);
    return { state: 'ready' };
  }, { runId: 'timely', deadlineAt: at(100) }, 'worker');
  assert.equal(result.state, 'ready'); assert.equal(f.released.length, 1);
  const budget = createExecutionBudget({ deadlineAt: at(100), now: () => 150 });
  budget.checkResult(result); assert.throws(() => budget.remaining('next-read'), exhausted);
  assert.throws(() => budget.checkResult(structuredClone(result)), exhausted, 'Untrusted JSON cannot forge a receipt');
});

test('direct native wrapper rejects late results and preserves timely results through cleanup', async () => {
  await assert.rejects(withExecutionBudget({ deadlineAt: at(Date.now() + 30) }, 1000, async () => {
    await new Promise(resolve => setTimeout(resolve, 60)); return { late: true };
  }), exhausted);
  let owned = true;
  const result = await withExecutionBudget({ deadlineAt: at(Date.now() + 30) }, 1000, async input => {
    input[EXECUTION_COMPLETED]();
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(input.signal.aborted, false); owned = false; return { timely: true };
  });
  assert.equal(result.timely, true); assert.equal(owned, false);
});

test('a timely native read result cannot initiate a host read after cleanup used the remaining time', async () => {
  let now = 0, reads = 0;
  const candidate = { thread: { key: 'test:thread' }, triggers: [{ id: 'trigger', threads: [] }], tickets: [] };
  await assert.rejects(runBoundedAssessment({ candidate, deadlineAt: at(100), now: () => now,
    call: async () => { now = 150; return copyExecutionReceipt(50, { kind: 'read', resource: 'triggers', recordId: 'trigger', offset: 0 }); },
    readContextRecord: async () => { reads++; },
  }), exhausted); assert.equal(reads, 0);
});

test('long absolute deadlines do not overflow the Node timer into an immediate timeout', async () => {
  const budget = createExecutionBudget({ deadlineAt: at(Date.now() + 2 ** 31 + 10000) });
  try { const signal = budget.signal; await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(signal.aborted, false); }
  finally { budget.dispose(); }
});


test('continuing after native cleanup restores deadline cancellation during a host read', async () => {
  const f = machine({ get now() { return Date.now(); } }, () => ({ acquired: true, slot: {} }));
  let readAborted = false, settled = false;
  await assert.rejects(f.guard.model(async input => {
    input[EXECUTION_COMPLETED](Date.now());
    await new Promise(resolve => setTimeout(resolve, 10));
    input[EXECUTION_CONTINUING]();
    await new Promise(resolve => {
      const ownedRead = setTimeout(resolve, 200);
      input.signal.addEventListener('abort', () => { readAborted = true; clearTimeout(ownedRead); resolve(); }, { once: true });
    });
    assert.equal(f.released.length, 0); settled = true;
    return { late: true };
  }, { runId: 'host-read', deadlineAt: at(Date.now() + 60) }, 'coordinator'), exhausted);
  assert.equal(readAborted, true); assert.equal(settled, true); assert.equal(f.released.length, 1);
});

test('a reused result object cannot lend a previous attempt receipt to a late execution', async () => {
  const clock = { now: 0 }, f = machine(clock, () => ({ acquired: true, slot: {} }));
  const shared = { state: 'ready' };
  await f.guard.model(async input => { clock.now = 10; input[EXECUTION_COMPLETED](10); return shared; },
    { runId: 'first', deadlineAt: at(100) }, 'worker');
  await assert.rejects(f.guard.model(async () => { clock.now = 200; return shared; },
    { runId: 'second', deadlineAt: at(100) }, 'worker'), exhausted);
  const oldReceipt = copyExecutionReceipt(Date.now() - 1000, { state: 'ready' });
  await assert.rejects(withExecutionBudget({ deadlineAt: at(Date.now() + 20) }, 1000, async () => {
    await new Promise(resolve => setTimeout(resolve, 40)); return oldReceipt;
  }), exhausted);
});


test('native default timeout stays runtime metadata and leaves legacy execution binding unchanged', () => {
  const registry = createHarnessRegistry(), saved = { driver: 'codex-app-server' };
  assert.deepEqual(registry.validateExecution(saved), saved);
  const description = registry.describeExecution(saved), driver = registry.createDriver(saved);
  assert.equal(JSON.stringify(description.execution), '{"driver":"codex-app-server"}');
  assert.equal(driver[EXECUTION_TIMEOUT_MS], 600000);
  assert.equal(Object.hasOwn(driver.capabilities, 'timeoutMs'), false);
  assert.equal(Object.getOwnPropertySymbols(driver.capabilities).length, 0);
  assert.equal(createCodexAppServerDriver({ timeoutMs: 7000 })[EXECUTION_TIMEOUT_MS], 7000);
  assert.equal(createCursorAgentDriver({})[EXECUTION_TIMEOUT_MS], 900000);
  assert.equal(createDshSdkDriver({ model: 'fixture', backend: { auth: 'api-key', provider: 'deepseek-official',
    protocol: 'anthropic-messages', baseURL: 'https://api.deepseek.com/anthropic', apiKeyEnv: 'TEST_BUDGET_NO_KEY' } })[EXECUTION_TIMEOUT_MS], 600000);
  assert.equal(createTurnAssessor({ config: { timeoutMs: 120000 }, runTurn() {} })[EXECUTION_TIMEOUT_MS], 120000);
  assert.deepEqual(registry.describeExecution(saved).execution, saved);
});

test('omitted native timeout is fixed after admission and before-start retry keeps the same original input cap', async () => {
  const clock = { now: 0 }, seen = [], original = { runId: 'default-native-retry' };
  const f = machine(clock, () => ({ acquired: true, slot: {} })), native = createCodexAppServerDriver();
  native.run = async input => {
    seen.push({ deadlineAt: input.deadlineAt, timeoutMs: input.timeoutMs });
    if (seen.length === 1) throw Object.assign(new Error('temporary fork error'), { code: 'EAGAIN' });
    return { state: 'ready' };
  };
  const facade = f.guard.driver(native);
  await assert.rejects(facade.run(original), { code: 'EAGAIN' }); clock.now = 45000;
  await facade.run(original);
  assert.deepEqual(seen, [{ deadlineAt: at(600000), timeoutMs: 600000 }, { deadlineAt: at(600000), timeoutMs: 555000 }]);
  assert.deepEqual(original, { runId: 'default-native-retry' });
  clock.now = 600000; await assert.rejects(facade.run(original), exhausted); assert.equal(seen.length, 2);
});

test('native default metadata preserves ordinary worker queue timing and never widens an explicit local cap', async () => {
  for (const [kind, supplied, expected] of [['worker', undefined, 600000], ['coordinator', undefined, 599950], ['worker', 1000, 1000], ['worker', 900000, 600000]]) {
    const clock = { now: 0 }, f = machine(clock, () => { clock.now = 50; return { acquired: true, slot: {} }; });
    let observed;
    const driver = { [EXECUTION_TIMEOUT_MS]: 600000, async run(input) { observed = input; return { state: 'ready' }; } };
    await f.guard.driver(driver, kind).run({ runId: `${kind}-${supplied}`, ...(supplied === undefined ? {} : { timeoutMs: supplied }) });
    assert.equal(observed.timeoutMs, expected);
    assert.equal(observed.deadlineAt, at(50 + expected));
  }
});


test('managed tools bind after admission and close at native completion, before slow cleanup', async () => {
  const clock = { now: 0 }, events = []; let binding;
  const f = machine(clock, () => { clock.now = 70_000; return { acquired: true, slot: {} }; });
  const scope = { completeExecution() { events.push('complete'); }, resumeExecution() { events.push('resume'); }, closeExecution() { events.push('close'); } };
  await f.guard.model(async input => {
    assert.equal(input.jobs, scope); assert.equal(binding.deadlineAt, at(170_000));
    clock.now = 131_000; binding.check('first-tool');
    input[EXECUTION_COMPLETED](131_000); assert.deepEqual(events, ['bind', 'complete']);
    clock.now = 180_000; assert.equal(f.released.length, 0);
    return { state: 'ready' };
  }, { runId: 'late-tool', timeoutMs: 100_000, [EXECUTION_SCOPE](value) { binding = value; events.push('bind'); return scope; } }, 'worker');
  assert.equal(events.at(-1), 'close'); assert.equal(f.released.length, 1);
});

test('managed tools refuse an unbounded custom execution before calling its driver', async () => {
  const f = machine({ now: 0 }, () => ({ acquired: true, slot: {} })); let calls = 0;
  await assert.rejects(f.guard.model(async () => { calls++; }, { runId: 'unbounded', [EXECUTION_SCOPE]() { calls++; } }, 'worker'), { code: 'MISSING_EXECUTION_BUDGET' });
  assert.equal(calls, 0); assert.equal(f.released.length, 1);
});

test('failure revokes the scope and a retry binds the original deadline', async () => {
  const clock = { now: 0 }, deadlines = [], closed = [];
  const f = machine(clock, () => ({ acquired: true, slot: {} }));
  const input = { runId: 'scope-retry', timeoutMs: 100, [EXECUTION_SCOPE](value) {
    deadlines.push(value.deadlineAt); return { completeExecution() {}, resumeExecution() {}, closeExecution() { closed.push(value.deadlineAt); } };
  } };
  await assert.rejects(f.guard.model(async () => { clock.now = 40; throw Object.assign(new Error('fork'), { code: 'EAGAIN' }); }, input, 'worker'), { code: 'EAGAIN' });
  await f.guard.model(async () => 'done', input, 'worker');
  assert.deepEqual(deadlines, [at(100), at(100)]); assert.deepEqual(closed, deadlines);
});


test('a real managed scope can safely retry before starting while old callbacks stay revoked', async t => {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'scope-retry-'))), records=new Map();
  const manager=createManagedJobs({projectRoot:root,parent:{ticketId:'ticket',assignmentId:'assignment',runId:'retry-run',workspace:{projectRoot:root,path:root,state:'ready',mode:'in-place'},scope:{instruction:'Check the workspace',paths:['.']}},profiles:{check:{kind:'command',version:'1',command:process.execPath,args:['-e','process.exit(0)'],environment:'host',allowHostExecution:true,timeoutMs:1000}},journal:{list:()=>[...records.values()],save:record=>records.set(record.id,structuredClone(record))},wakeParent(){},slotChanged(){}});
  t.after(async()=>{await manager.close();rmSync(root,{recursive:true,force:true});});
  const f=machine({get now(){return Date.now();}},()=>({acquired:true,slot:{}})), deadlines=[];
  const input={runId:'retry-run',timeoutMs:5000,[EXECUTION_SCOPE](binding){deadlines.push(binding.deadlineAt);return manager.forTurn({runId:binding.runId,attemptToken:binding.attemptToken}).bindExecution(binding);}};
  let previous;
  await assert.rejects(f.guard.model(async scoped=>{previous=scoped.jobs;throw Object.assign(new Error('before spawn'),{code:'EAGAIN'});},input,'worker'),{code:'EAGAIN'});
  await f.guard.model(async scoped=>{
    assert.notEqual(scoped.jobs,previous);
    assert.throws(()=>previous.launch({profileId:'check'}),{code:'JOB_EXECUTION_INACTIVE'});
    const handle=scoped.jobs.launch({profileId:'check'});
    assert.equal((await scoped.jobs.wait(handle.id)).status,'completed');return {state:'ready'};
  },input,'worker');
  assert.equal(deadlines[0],deadlines[1]);assert.equal(records.size,1);
});


test('a failing managed scope close cannot skip budget disposal or slot release', async () => {
  for (const failExecution of [false,true]) {
    const f=machine({get now(){return Date.now();}},()=>({acquired:true,slot:{}}));
    const closeError=new Error('scope persistence fence'), executionError=new Error('original execution failure');
    let signal;
    const input={runId:'failing-close',timeoutMs:30,[EXECUTION_SCOPE]() {return {completeExecution(){},resumeExecution(){},closeExecution(){throw closeError;}};}};
    await assert.rejects(f.guard.model(async value=>{signal=value.signal;if(failExecution)throw executionError;return 'ok';},input,'worker'),error=>error===(failExecution?executionError:closeError));
    assert.equal(f.released.length,1);assert.equal(f.guard.executionBudgets.size,0);
    await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal(signal.aborted,false,'disposed execution timers cannot fire after a failed close hook');
  }
});
