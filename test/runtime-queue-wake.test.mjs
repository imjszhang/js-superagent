import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.mjs';
import { CoordinationInbox } from '../src/runtime/coordination.mjs';
import { OwnerControls } from '../src/runtime/owner-controls.mjs';

const operator = id => ({ id, kind: 'operator', text: 'Inspect existing work', actor: { source: 'local', kind: 'human', id: 'operator' } });
const request = requestId => ({ requestId, method: 'verifyTicket', args: ['ticket'] });
const owner = { loopToken: 'loop-1', leaseToken: 'lease-1', controlProtocol: 1 };
const binding = { ticketId: 'ticket', revision: 1 };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'js-runtime-queue-wake-')), opened = [];
  const open = () => { const store = new Store(join(root, 'state.sqlite')); opened.push(store); return store; };
  t.after(() => { for (const store of opened) store.close(); rmSync(root, { recursive: true, force: true }); });
  return { open };
}

test('coordination wakes committed pending work while material binding remains transactional', t => {
  const f = fixture(t), store = f.open(), reader = f.open(), changes = [];
  const inbox = new CoordinationInbox(store, {
    onEnqueue(record) {
      assert.equal(store.inTransaction, true);
      store.setMeta(`material:${record.id}`, { bound: true });
    },
    onChange() {
      assert.equal(store.inTransaction, false);
      changes.push(reader.listMeta('coordination:event:').map(row => row.value.id));
      assert.deepEqual(reader.getMeta('material:new'), { bound: true });
    },
  });
  store.atomic(() => {
    inbox.enqueue(operator('new'));
    assert.equal(changes.length, 0);
    assert.equal(reader.getMeta('coordination:event:new'), undefined);
  });
  assert.deepEqual(changes, [['new']]);
  inbox.enqueue(operator('new'));
  assert.throws(() => inbox.enqueue({ ...operator('new'), text: 'Different request' }), /identity conflict/);
  inbox.enqueue({ id: 'fact', kind: 'report', text: 'Context only' });
  assert.equal(changes.length, 1);
  inbox.enqueue({ ...operator('management'), references: { management: true } });
  assert.equal(inbox.get('management').needsModel, false);
  assert.equal(changes.length, 2, 'Management work also needs a dispatch wake');
  assert.throws(() => store.atomic(() => {
    inbox.enqueue(operator('rolled-back'));
    throw new Error('rollback');
  }), /rollback/);
  assert.equal(changes.length, 2);
  assert.equal(inbox.get('rolled-back'), null);
  assert.equal(store.getMeta('material:rolled-back'), undefined);
});

test('coordination retry notifications preserve due times, generations and quiet completion', t => {
  const store = fixture(t).open(); let ms = 1000, changes = 0;
  const inbox = new CoordinationInbox(store, { now: () => new Date(ms).toISOString(), onChange: () => changes++ });
  const settings = { autoRetry: true, maxAttempts: 3, initialDelayMs: 10, timeoutMs: 1000 };
  inbox.enqueue(operator('retry'));
  const first = inbox.begin('retry', settings);
  assert.equal(changes, 1, 'Claiming work does not request another dispatch');
  const delayed = inbox.fail('retry', 'Temporary reset', { settings, expectedGeneration: first.generation, failureKind: 'transient' });
  assert.equal(changes, 2);
  assert.equal(delayed.nextAt, new Date(1010).toISOString());
  assert.equal(inbox.pending().length, 0);
  assert.equal(inbox.begin('retry', settings), null);
  inbox.fail('retry', 'Old response', { expectedGeneration: first.generation - 1, retry: true });
  assert.equal(changes, 2);
  ms = 1010;
  const second = inbox.begin('retry', settings);
  inbox.fail('retry', 'Inspect configuration', { expectedGeneration: second.generation });
  assert.equal(inbox.get('retry').status, 'failed');
  assert.equal(changes, 2);
  const retried = inbox.retry('retry');
  assert.equal(retried.deadlineAt, null);
  assert.equal(retried.cycleAttempts, 0);
  assert.equal(changes, 3);
  const third = inbox.begin('retry', settings);
  inbox.fail('retry', 'Read facts changed', { settings, expectedGeneration: third.generation, failureKind: 'stale' });
  assert.equal(changes, 4);
  const ready = inbox.get('retry');
  inbox.complete('retry', { expectedVersion: ready.version, expectedGeneration: ready.generation, policyVersion: 'policy', contextVersion: 'context', result: { summary: 'No action', actions: [] } }, {
    currentPolicyVersion: () => 'policy', currentContextVersion: () => 'context', validateAction: () => true, applyAction: () => assert.fail('No actions expected'),
  });
  inbox.retry('retry');
  inbox.fail('retry', 'Already complete', { retry: true });
  inbox.fail('missing', 'No event', { retry: true });
  assert.equal(changes, 4, 'Terminal and no-op operations never create an idle wake loop');
});

test('owner-control notifications follow outer commit and skip duplicate or rolled back requests', async t => {
  const f = fixture(t), store = f.open(), reader = f.open(); let changes = 0;
  const queue = new OwnerControls(store, { owner: () => owner, binding: () => binding, onChange() {
    changes++;
    assert.equal(store.inTransaction, false);
    assert.equal(reader.listMeta('owner-control:').length, 1);
  } });
  store.atomic(() => { queue.enqueue(request('first')); assert.equal(changes, 0); });
  assert.equal(changes, 1);
  queue.enqueue(request('first'));
  assert.throws(() => queue.enqueue({ ...request('first'), method: 'deliverTicket' }), { code: 'CONTROL_REQUEST_CONFLICT' });
  assert.throws(() => store.atomic(() => { queue.enqueue(request('rollback')); throw new Error('rollback'); }), /rollback/);
  assert.equal(queue.list().length, 1);
  await queue.drain(owner, async () => ({ verified: true }));
  await queue.drain(owner, () => assert.fail('Completed controls do not repeat'));
  assert.equal(changes, 1);
});

test('owner pending queries filter SQL rows without listMeta or a write transaction', async t => {
  const store = fixture(t).open(), queue = new OwnerControls(store, { owner: () => owner, binding: () => binding });
  const first = queue.enqueue(request('first')), second = queue.enqueue(request('second'));
  const sample = store.getMeta(`owner-control:${first.operationId}`);
  store.atomic(() => {
    for (let i = 0; i < 200; i++) store.setMeta(`unrelated:${i}`, { ...sample, status: 'queued' });
    for (const [key, value] of Object.entries({
      completed: { status: 'completed' }, running: { status: 'running' },
      oldLoop: { owner: { ...owner, loopToken: 'old-loop' } }, oldLease: { owner: { ...owner, leaseToken: 'old-lease' } },
    })) store.setMeta(`owner-control:${key}`, { ...sample, ...value });
    store.setMeta('owner-control;outside', sample);
  });
  store.listMeta = () => assert.fail('Pending lookup must filter in SQL');
  store.atomic = () => assert.fail('Read-only queue checks must not acquire a write lock');
  assert.equal(queue.hasPending(owner), true);
  assert.deepEqual(queue.pending(owner).map(row => row.value.operationId), [first.operationId, second.operationId]);
  assert.equal(queue.hasPending({ ...owner, leaseToken: 'missing' }), false);
  assert.equal(queue.hasPending(null), false);
  assert.deepEqual(queue.pending(null), []);
  await queue.drain({ ...owner, loopToken: 'replacement' }, () => assert.fail('No matching controls'));
});

test('owner-control SQL candidates are revalidated under the write lock', async t => {
  const store = fixture(t).open(), queue = new OwnerControls(store, { owner: () => owner, binding: () => binding });
  const receipt = queue.enqueue(request('changed-owner')), key = `owner-control:${receipt.operationId}`;
  const atomic = store.atomic.bind(store); let change = true;
  store.atomic = callback => {
    if (change) {
      change = false;
      atomic(() => store.setMeta(key, { ...store.getMeta(key), owner: { ...owner, leaseToken: 'replacement' } }));
    }
    return atomic(callback);
  };
  await queue.drain(owner, () => assert.fail('A changed saved owner must not execute'));
  assert.equal(store.getMeta(key).status, 'queued');
  assert.equal(queue.hasPending(owner), false);
  const next = queue.enqueue(request('deleted')), nextKey = `owner-control:${next.operationId}`;
  store.atomic = callback => { atomic(() => store.deleteMeta(nextKey)); return atomic(callback); };
  await queue.drain(owner, () => assert.fail('A removed candidate must not execute'));
});

test('owner controls retain claim exclusion, capacity gating and completion fencing across instances', async t => {
  const f = fixture(t), store = f.open(), otherStore = f.open(); let changes = 0;
  const queue = new OwnerControls(store, { owner: () => owner, binding: () => binding, onChange: () => changes++ });
  const other = new OwnerControls(otherStore, { owner: () => owner, binding: () => binding });
  const receipt = queue.enqueue(request('first')), key = `owner-control:${receipt.operationId}`;
  await queue.drain(owner, () => assert.fail('Unavailable capacity prevents claiming'), { canClaim: () => false });
  assert.equal(queue.hasPending(owner), true);
  assert.equal(changes, 1);
  let release, calls = 0;
  const pending = queue.drain(owner, async () => { calls++; await new Promise(resolve => { release = resolve; }); return { verified: true }; });
  assert.equal(other.hasPending(owner), false);
  await other.drain(owner, () => assert.fail('Another instance cannot claim a running control'));
  const running = otherStore.getMeta(key);
  otherStore.setMeta(key, { ...running, claim: 'replacement-claim' });
  release(); await pending;
  assert.equal(calls, 1);
  assert.equal(store.getMeta(key).status, 'running', 'A stale completion cannot overwrite a different claim');
  assert.equal(changes, 1);
});

test('queue constructors reject invalid onChange callbacks', t => {
  const store = fixture(t).open();
  assert.throws(() => new CoordinationInbox(store, { onChange: true }), /onChange must be a function/);
  assert.throws(() => new OwnerControls(store, { owner: () => owner, binding: () => binding, onChange: true }), /onChange must be a function/);
});
