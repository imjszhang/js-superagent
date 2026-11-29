import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { createManagedJobs } from '../src/runtime/jobs.mjs';
import { prepareWorkspace } from '../src/workspaces.mjs';

// Delay only the real guardian's registration IPC frame, not command execution.
// This deterministically permits a listening endpoint before its durable owner receipt.
function registrationGate(t) {
  const spawn = childProcess.spawn;
  let deliver, received;
  const registered = new Promise(resolve => { received = resolve; });
  const mocked = t.mock.method(childProcess, 'spawn', (...args) => {
    const child = spawn(...args);
    if (args[1]?.[0]?.endsWith('/codex-supervisor.mjs')) {
      const emit = child.emit;
      child.emit = function (event, message, ...rest) {
        if (event === 'message' && message?.type === 'child') {
          deliver = () => { if (child.connected) emit.call(child, event, message, ...rest); };
          received(); return true;
        }
        return emit.call(child, event, message, ...rest);
      };
    }
    return child;
  });
  syncBuiltinESMExports();
  const release = () => { const pending = deliver; deliver = undefined; pending?.(); };
  t.after(() => { release(); mocked.mock.restore(); syncBuiltinESMExports(); });
  return { registered, release };
}
async function freePort() {
  const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
async function fixture(t, { code, timeoutMs = 10_000, save } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'js-preview-registration-'));
  writeFileSync(join(root, 'value.txt'), 'initial');
  const workspace = prepareWorkspace({ projectRoot: root, ticketId: 'parent', config: { mode: 'copy' }, persist() {} });
  const port = await freePort(), url = `http://127.0.0.1:${port}/`, records = new Map();
  const state = { allowed: true };
  const manager = createManagedJobs({ projectRoot: root, persistentMode: true,
    parent: { ticketId: 'ticket', assignmentId: 'assignment', runId: 'parent', workspace, scope: { instruction: 'Read value.txt', paths: ['value.txt'] } },
    profiles: { preview: { kind: 'command', version: '1', command: process.execPath,
      args: ['-e', code ?? `require('http').createServer((request, response) => response.end('owned')).listen(${port}, '127.0.0.1')`],
      timeoutMs, environment: 'host', allowHostExecution: true, preview: { url, ttlMs: 1000 } } },
    limits: { maxPreviewTtlMs: 10_000 },
    journal: { list: () => [...records.values()].map(value => structuredClone(value)), save(value) { save?.(value); records.set(value.id, structuredClone(value)); } },
    wakeParent() {}, assertActive() { if (!state.allowed) throw new Error('Preview authority revoked'); } });
  manager.forTurn({ runId: 'parent' }).bindExecution({ deadlineAt: new Date(Date.now() + 60_000).toISOString() });
  t.after(async () => { await manager.close(); rmSync(root, { recursive: true, force: true }); });
  return { manager, state, url };
}
function observe(promise) {
  const state = { settled: false };
  state.done = promise.then(value => { state.settled = true; return { value }; }, error => { state.settled = true; return { error }; });
  return state;
}
async function listening(url) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await delay(10);
  }
  assert.fail('Preview command did not begin listening');
}

test('preview waits for durable command ownership after HTTP is already ready', { timeout: 10_000 }, async t => {
  const gate = registrationGate(t), f = await fixture(t), handle = f.manager.launch({ profileId: 'preview' });
  await gate.registered; await listening(f.url);
  assert.equal(f.manager.get(handle.id).execution.childPid, undefined);
  const pending = observe(f.manager.preview(handle.id)); await nextTurn();
  assert.equal(pending.settled, false, 'Listening alone cannot publish an unregistered owner');
  gate.release(); const result = await pending.done;
  assert.ifError(result.error); assert.equal(result.value.status, 'active');
  const record = f.manager.get(handle.id);
  assert.ok(record.guardians.some(owner => owner.pid === record.execution.childPid && owner.birth));
  assert.ok(result.value.endpoint.listeners.length > 0);
  await f.manager.closePreview(handle.id);
});

test('cancellation interrupts preview registration without creating or extending a lease', { timeout: 10_000 }, async t => {
  const gate = registrationGate(t), f = await fixture(t), handle = f.manager.launch({ profileId: 'preview' });
  await gate.registered;
  const before = f.manager.get(handle.id).deadlineAt, pending = observe(f.manager.preview(handle.id)); await nextTurn();
  assert.equal(pending.settled, false);
  const cancellation = f.manager.cancel(handle.id);
  const result = await pending.done;
  assert.match(result.error?.message ?? '', /stopped before process ownership registration/);
  assert.equal(f.manager.get(handle.id).previewLease, undefined);
  assert.equal(f.manager.get(handle.id).deadlineAt, before);
  gate.release(); await cancellation;
});

test('preview registration consumes the original command deadline', { timeout: 10_000 }, async t => {
  const gate = registrationGate(t), f = await fixture(t, { timeoutMs: 200 }), handle = f.manager.launch({ profileId: 'preview' });
  const before = f.manager.get(handle.id).deadlineAt;
  const result = await observe(f.manager.preview(handle.id)).done;
  assert.match(result.error?.message ?? '', /budget is exhausted/);
  assert.equal(f.manager.get(handle.id).deadlineAt, before);
  assert.equal(f.manager.get(handle.id).previewLease, undefined);
  gate.release(); assert.equal((await handle.done).status, 'timed-out');
});

test('a command that exits before registration settles the preview wait without a lease', { timeout: 10_000 }, async t => {
  registrationGate(t);
  const f = await fixture(t, { code: 'process.exit(0)' }), handle = f.manager.launch({ profileId: 'preview' });
  const result = await observe(f.manager.preview(handle.id)).done;
  assert.match(result.error?.message ?? '', /ended during verification/);
  assert.equal((await handle.done).status, 'completed');
  assert.equal(f.manager.get(handle.id).previewLease, undefined);
});

test('preview rechecks current authority after registration', { timeout: 10_000 }, async t => {
  const gate = registrationGate(t), f = await fixture(t), handle = f.manager.launch({ profileId: 'preview' });
  await gate.registered;
  const pending = observe(f.manager.preview(handle.id)); await nextTurn();
  assert.equal(pending.settled, false);
  f.state.allowed = false; gate.release();
  const result = await pending.done;
  assert.match(result.error?.message ?? '', /authority revoked/);
  assert.equal(f.manager.get(handle.id).previewLease, undefined);
});

test('failed ownership persistence settles preview without publishing a lease', { timeout: 10_000 }, async t => {
  const gate = registrationGate(t); let rejected = false;
  const f = await fixture(t, { save(record) {
    if (record.execution?.childPid && !rejected) { rejected = true; throw new Error('Ownership journal unavailable'); }
  } }), handle = f.manager.launch({ profileId: 'preview' });
  await gate.registered;
  const pending = observe(f.manager.preview(handle.id)); await nextTurn();
  assert.equal(pending.settled, false);
  gate.release(); const result = await pending.done;
  assert.match(result.error?.message ?? '', /ended during verification/);
  assert.equal((await handle.done).status, 'failed');
  assert.equal(f.manager.get(handle.id).previewLease, undefined);
});

test('preview refuses a registered PID whose current durable birth identity does not match', { timeout: 10_000 }, async t => {
  const gate = registrationGate(t);
  const f = await fixture(t, { save(record) {
    if (record.execution?.childPid) for (const owner of record.guardians) {
      if (owner.pid === record.execution.childPid) owner.birth = 'Thu Jan 1 00:00:00 1970';
    }
  } }), handle = f.manager.launch({ profileId: 'preview' });
  await gate.registered;
  const pending = observe(f.manager.preview(handle.id)); gate.release();
  const result = await pending.done;
  assert.match(result.error?.message ?? '', /no verifiable process owner/);
  assert.equal(f.manager.get(handle.id).previewLease, undefined);
});
