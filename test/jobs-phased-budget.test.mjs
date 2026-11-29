import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createManagedJobs, normalizeManagedJobsSettings } from '../src/runtime/jobs.mjs';
import { createExecutionBudget } from '../src/runtime/execution-budget.mjs';
import { prepareWorkspace } from '../src/workspaces.mjs';

const ready = { version: 2, state: 'ready', summary: 'Completed bounded work' };
const command = (ms, timeoutMs = 3000) => ({ kind: 'command', version: '1', command: process.execPath,
  args: ['-e', `setTimeout(()=>{},${ms})`], timeoutMs, environment: 'host', allowHostExecution: true });
async function until(check) { for (let n = 0; n < 400; n++) { if (check()) return; await delay(5); } assert.fail('Condition did not settle'); }
function fixture(t, { profiles = { check: command(0) }, persistentMode = false, limits, createChildDriver, onExecutionEvent } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'js-phased-jobs-')); writeFileSync(join(root, 'value.txt'), 'initial');
  const workspace = prepareWorkspace({ projectRoot: root, ticketId: 'parent', config: { mode: 'copy' }, persist() {} });
  const records = new Map(), events = [], budgets = [];
  const options = { projectRoot: root, persistentMode, limits,
    parent: { ticketId: 'ticket', assignmentId: 'assignment', runId: 'run-1', workspace, scope: { instruction: 'Only value.txt', paths: ['value.txt'] } }, profiles,
    journal: { list: () => [...records.values()].map(value => structuredClone(value)), save: value => records.set(value.id, structuredClone(value)) },
    wakeParent() {}, onExecutionEvent: value => { events.push(value); onExecutionEvent?.(value); },
    prepareChildWorkspace: ({ jobId }) => prepareWorkspace({ projectRoot: root, ticketId: `child-${jobId}`, config: { mode: 'copy' }, persist() {} }), createChildDriver };
  const manager = createManagedJobs(options);
  const bind = (timeoutMs = 10_000, runId = 'run-1') => {
    const budget = createExecutionBudget({ timeoutMs }); budgets.push(budget);
    const scope = manager.forTurn({ runId }).bindExecution({ deadlineAt: budget.deadlineAt, signal: budget.signal, check: budget.check });
    return { scope, budget };
  };
  t.after(async () => { await manager.close(); budgets.forEach(budget => budget.dispose()); rmSync(root, { recursive: true, force: true }); });
  return { manager, bind, records, events, options };
}

test('tools require an admitted turn; manager age does not spend a command budget', async t => {
  const f = fixture(t, { profiles: { child: { kind: 'agent', version: '1', instruction: 'Read value.txt', paths: ['value.txt'], timeoutMs: 1000 } }, createChildDriver: () => ({ async run() { return ready; } }) });
  assert.throws(() => f.manager.launch({ profileId: 'child' }), { code: 'JOB_EXECUTION_INACTIVE' });
  const realNow = Date.now, start = realNow();
  t.mock.method(Date, 'now', () => start + 61_000);
  const { scope } = f.bind();
  const result = await scope.launch({ profileId: 'child' }).done;
  assert.equal(result.status, 'completed');
  assert.equal(Date.parse(result.timing.ownDeadlineAt), start + 62_000);
  assert.ok(f.events.some(event => event.phase === 'rejected' && event.code === 'JOB_EXECUTION_INACTIVE'));
  t.mock.restoreAll();
});

test('expired parent refuses the first job with a typed execution cause and no fictional job row', async t => {
  const f = fixture(t); const { scope } = f.bind(30);
  await delay(45);
  assert.throws(() => scope.launch({ profileId: 'check' }), error => ['EXECUTION_BUDGET_EXHAUSTED', 'JOB_EXECUTION_INACTIVE'].includes(error.code));
  assert.equal(f.records.size, 0);
  assert.ok(f.events.some(event => event.phase === 'aborted' && event.code === 'EXECUTION_BUDGET_EXHAUSTED'));
});

test('sixty-one seconds of admitted AI work does not consume the first job own timeout', async t => {
  const f = fixture(t, { profiles: { child: { kind: 'agent', version: '1', instruction: 'Read value.txt', paths: ['value.txt'], timeoutMs: 1000 } }, createChildDriver: () => ({ async run() { return ready; } }) });
  const start = Date.now(); const { scope } = f.bind(120_000);
  t.mock.method(Date, 'now', () => start + 61_000);
  const result = await scope.launch({ profileId: 'child' }).done;
  assert.equal(result.status, 'completed');
  assert.equal(Date.parse(result.timing.ownDeadlineAt), start + 62_000);
  assert.ok(Date.parse(result.timing.parentExecutionDeadlineAt) >= start + 120_000);
  t.mock.restoreAll();
});

test('active parent expiry cancels its running command and waits for process settlement', async t => {
  const f = fixture(t, { profiles: { check: command(10_000) } }); const { scope, budget } = f.bind(250);
  const handle = scope.launch({ profileId: 'check' });
  await until(() => budget.signal.aborted); await f.manager.close();
  const result = await handle.done;
  assert.equal(result.status, 'timed-out');
  assert.ok(result.guardians.length > 0);
  assert.ok(result.guardians.every(({ pid }) => { try { process.kill(pid, 0); return false; } catch { return true; } }));
});

test('diagnostic persistence failures remain inspectable without preventing cancellation and owned cleanup', async t => {
  const changes = [];
  const f = fixture(t, { persistentMode: true, profiles: { check: command(10_000) }, onExecutionEvent() { throw new Error('diagnostic journal unavailable'); } });
  f.manager.beginTurn({ runId: 'run-1', slotChanged: value => changes.push(value) });
  const { scope } = f.bind(250); const handle = scope.launch({ profileId: 'check' });
  const result = await scope.wait(handle.id);
  assert.equal(result.status, 'timed-out');
  assert.ok(f.manager.diagnostics().some(event => event.phase === 'aborted' && event.error === 'diagnostic journal unavailable'));
  assert.equal(f.manager.diagnosticError.error, 'diagnostic journal unavailable');
  assert.ok(result.guardians.length > 0);
  assert.ok(result.guardians.every(({ pid }) => { try { process.kill(pid, 0); return false; } catch { return true; } }));
  assert.deepEqual(changes.map(value => value.held), [false], 'Expired work must not reacquire execution capacity');
  await f.manager.close();
});

test('normal assignment handover survives its former parent cap without extending the job own deadline', async t => {
  const f = fixture(t, { persistentMode: true, profiles: { check: command(350, 1500) }, limits: { backgroundTimeoutMs: 1000 } });
  const { scope } = f.bind(200); const handle = scope.launch({ profileId: 'check' });
  const ownDeadline = f.manager.get(handle.id).deadlineAt;
  scope.completeExecution(); scope.closeExecution();
  assert.throws(() => scope.launch({ profileId: 'check' }), { code: 'JOB_EXECUTION_INACTIVE' });
  await f.manager.endTurn();
  const result = await handle.done;
  assert.equal(result.status, 'completed'); assert.equal(result.deadlineAt, ownDeadline);
  assert.ok(result.timing.backgroundStartedAt); assert.ok(result.timing.backgroundDeadlineAt);
});

test('background expiry does not reset on repeated endTurn and retains the own deadline', async t => {
  const f = fixture(t, { persistentMode: true, profiles: { check: command(10_000) }, limits: { backgroundTimeoutMs: 150 } });
  const { scope } = f.bind(); const handle = scope.launch({ profileId: 'check' });
  scope.completeExecution(); await f.manager.endTurn();
  const first = f.manager.get(handle.id); await delay(60); await f.manager.endTurn();
  assert.equal(f.manager.get(handle.id).timing.backgroundDeadlineAt, first.timing.backgroundDeadlineAt);
  assert.equal((await handle.done).status, 'timed-out');
  assert.equal(f.manager.get(handle.id).deadlineAt, first.deadlineAt);
});

test('a new admitted turn removes the previous idle timer and rejects stale scoped calls', async t => {
  const f = fixture(t, { persistentMode: true, profiles: { check: command(400) }, limits: { backgroundTimeoutMs: 150, maxActive: 2 } });
  const first = f.bind(); const handle = first.scope.launch({ profileId: 'check' });
  first.scope.completeExecution(); await f.manager.endTurn(); await delay(40);
  f.manager.beginTurn({ runId: 'run-2' }); const second = f.bind(1500, 'run-2');
  assert.throws(() => first.scope.launch({ profileId: 'check' }), { code: 'JOB_EXECUTION_INACTIVE' });
  assert.throws(() => first.scope.bindExecution({ deadlineAt: new Date(Date.now() + 1000).toISOString() }), { code: 'JOB_EXECUTION_INACTIVE' });
  assert.equal((await handle.done).status, 'completed');
  assert.equal((await second.scope.launch({ profileId: 'check' }).done).status, 'completed');
});

test('a late wait cannot reacquire a replacement turn slot', async t => {
  const f = fixture(t, { persistentMode: true, profiles: { check: command(200) } });
  const changes = []; f.manager.beginTurn({ runId: 'run-1', slotChanged: value => changes.push(value) });
  const first = f.bind(); const handle = first.scope.launch({ profileId: 'check' });
  const waiting = first.scope.wait(handle.id); const rejectedWait = assert.rejects(waiting, { code: 'JOB_EXECUTION_INACTIVE' });
  await until(() => changes.some(event => !event.held));
  first.scope.completeExecution(); await f.manager.endTurn();
  f.manager.beginTurn({ runId: 'run-2', slotChanged: value => changes.push(value) }); f.bind(2000, 'run-2');
  await rejectedWait;
  assert.equal(changes.filter(event => event.held).length, 0);
  assert.ok(changes.every(event => event.parent.runId === 'run-1'));
});

test('waiting for the next machine admission does not suspend the existing background cleanup cap', async t => {
  const f = fixture(t, { persistentMode: true, profiles: { check: command(10_000) }, limits: { backgroundTimeoutMs: 100 } });
  const { scope } = f.bind(); const handle = scope.launch({ profileId: 'check' });
  scope.completeExecution(); await f.manager.endTurn();
  f.manager.beginTurn({ runId: 'run-2' });
  // No bindExecution: the next Worker is still waiting for machine admission.
  assert.equal((await handle.done).status, 'timed-out');
});

test('failed assignment turn cancels ordinary jobs instead of granting background time', async t => {
  const f = fixture(t, { persistentMode: true, profiles: { check: command(10_000) } }); const { scope } = f.bind();
  const handle = scope.launch({ profileId: 'check' }); await until(() => f.manager.get(handle.id).execution?.childPid);
  scope.completeExecution({ outcome: 'failed' });
  await f.manager.endTurn({ outcome: 'failed' });
  assert.equal((await handle.done).status, 'cancelled');
  assert.equal(f.manager.get(handle.id).timing.backgroundDeadlineAt, undefined);
});

test('a command own timeout still applies after a longer background handover', async t => {
  const f = fixture(t, { persistentMode: true, profiles: { check: command(10_000, 200) }, limits: { backgroundTimeoutMs: 1000 } });
  const { scope } = f.bind(); const handle = scope.launch({ profileId: 'check' });
  scope.completeExecution(); await f.manager.endTurn();
  const result = await handle.done;
  assert.equal(result.status, 'timed-out'); assert.ok(Date.parse(result.endedAt) < Date.parse(result.timing.backgroundDeadlineAt));
});

test('completed native tools cannot start new work, and continuation cannot renew its deadline', async t => {
  const f = fixture(t); const { scope, budget } = f.bind();
  scope.completeExecution(); assert.throws(() => scope.launch({ profileId: 'check' }), { code: 'JOB_EXECUTION_INACTIVE' });
  scope.resumeExecution(); assert.equal((await scope.launch({ profileId: 'check' }).done).status, 'completed');
  assert.throws(() => scope.bindExecution({ deadlineAt: new Date(Date.parse(budget.deadlineAt) + 1000).toISOString() }), /cannot be extended/);
  scope.closeExecution(); assert.throws(() => scope.resumeExecution(), { code: 'JOB_EXECUTION_INACTIVE' });
});

test('before-start retry gets a new facade without extending its deadline or reviving the old attempt', async t => {
  const f = fixture(t); const deadlineAt = new Date(Date.now() + 2000).toISOString();
  const first = f.manager.forTurn({ runId: 'run-1', attemptToken: 'attempt-1' }).bindExecution({ deadlineAt });
  await first.close();
  const second = f.manager.forTurn({ runId: 'run-1', attemptToken: 'attempt-2' });
  assert.throws(() => second.bindExecution({ deadlineAt: new Date(Date.parse(deadlineAt) + 1000).toISOString() }), /cannot be extended/);
  second.bindExecution({ deadlineAt });
  assert.throws(() => first.launch({ profileId: 'check' }), { code: 'JOB_EXECUTION_INACTIVE' });
  await assert.rejects(first.close(), { code: 'JOB_EXECUTION_INACTIVE' });
  assert.equal((await second.launch({ profileId: 'check' }).done).status, 'completed');
  second.completeExecution(); second.closeExecution();
  assert.throws(() => f.manager.forTurn({ runId: 'run-1', attemptToken: 'attempt-3' }), { code: 'JOB_EXECUTION_INACTIVE' });
});

test('the removed maxDurationMs is rejected and phased limits normalize independently', () => {
  const base = { profiles: { check: command(0) }, paths: ['value.txt'] };
  assert.throws(() => normalizeManagedJobsSettings({ ...base, limits: { maxDurationMs: 60000 } }), /Invalid managed job limits/);
  const settings = normalizeManagedJobsSettings({ ...base, limits: { backgroundTimeoutMs: 1234, maxPreviewTtlMs: 5678 } });
  assert.equal(settings.limits.backgroundTimeoutMs, 1234); assert.equal(settings.limits.maxPreviewTtlMs, 5678);
  assert.equal(Object.hasOwn(settings.limits, 'maxDurationMs'), false);
});
