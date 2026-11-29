import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Store } from '../src/store.mjs';
import { Effects, Later } from '../src/effects.mjs';
import { Outbox } from '../src/outbox.mjs';
import { runtimeOwner } from '../src/runtime-owner.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'superagent-effects-'));
  const stores = [new Store(join(root, 'state.sqlite')), new Store(join(root, 'state.sqlite'))];
  t.after(() => { stores.forEach(store => store.close()); rmSync(root, { recursive: true, force: true }); });
  return stores;
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }

test('effects dispatch only committed work and never invoke handlers inside transactions', async t => {
  const [store] = fixture(t), effects = new Effects(store);
  assert.throws(() => store.atomic(() => { effects.enqueue('launch', 'a', {}); throw new Error('rollback'); }));
  let calls = 0;
  assert.equal(await effects.runNext({ launch: async () => { calls++; } }), false);
  let refusal;
  store.atomic(() => { effects.enqueue('launch', 'a', {}); refusal = effects.runNext({ launch: async () => { calls++; } }); });
  await assert.rejects(refusal, /inside a transaction/);
  assert.equal(calls, 0);
  assert.equal(await effects.runNext({ launch: async () => { calls++; assert.equal(store.inTransaction, false); } }), true);
  assert.equal(calls, 1);
  assert.equal(effects.pending('launch'), false);
});

test('failures and deferrals persist with bounded backoff across instances', async t => {
  const [store, other] = fixture(t);
  let time = 100;
  const options = { now: () => time, retryMs: 10, maxRetryMs: 20 };
  const effects = new Effects(store, options), reopened = new Effects(other, options);
  effects.enqueue('work', 'a', { n: 1 });
  const fail = { work: async () => { throw new Error('offline'); } };
  await effects.runNext(fail);
  assert.equal(reopened.list()[0].attempts, 1);
  assert.equal(reopened.list()[0].due, 110);
  assert.equal(await reopened.runNext(fail), false);
  time = 110; await reopened.runNext(fail);
  assert.equal(effects.list()[0].due, 130);
  time = 130; await effects.runNext({ work: async () => { throw new Later('waiting'); } });
  assert.equal(effects.list()[0].attempts, 2);
  assert.equal(effects.list()[0].due, 140);
  time = 140; await effects.runNext({ work: async () => {} });
  assert.equal(effects.list().length, 0);
});

test('cross-instance claims prevent duplicate execution and preserve new generations', async t => {
  const [store, other] = fixture(t), first = new Effects(store), second = new Effects(other), gate = deferred();
  first.enqueue('work', 'a', { version: 1 });
  let calls = 0;
  const active = first.runNext({ work: async payload => { calls++; assert.equal(payload.version, 1); await gate.promise; } });
  assert.equal(await second.runNext({ work: async () => { calls++; } }), false);
  second.enqueue('work', 'a', { version: 2 });
  assert.equal(await second.runNext({ work: async () => { calls++; } }), false);
  gate.resolve(); await active;
  assert.equal(second.list()[0].payload.version, 2);
  assert.equal(second.list()[0].token, null);
  await second.runNext({ work: async payload => { calls++; assert.equal(payload.version, 2); } });
  assert.equal(calls, 2);
  assert.equal(first.list().length, 0);
});

test('cancel and requeue during execution cannot let an old attempt remove new work', async t => {
  const [store, other] = fixture(t), first = new Effects(store), second = new Effects(other), gate = deferred();
  first.enqueue('work', 'a', { version: 1 });
  const active = first.runNext({ work: async () => { await gate.promise; throw new Error('old error'); } });
  second.cancel('work', 'a');
  assert.equal(second.pending('work', 'a'), false);
  second.enqueue('work', 'a', { version: 2 });
  assert.equal(await second.runNext({ work: async () => {} }), false);
  gate.resolve(); await active;
  assert.equal(second.list()[0].attempts, 0);
  assert.equal(second.list()[0].error, '');
  assert.equal(await second.runNext({ work: async () => {} }), true);
  assert.equal(second.list().length, 0);
});

test('crash recovery releases only a demonstrably dead local owner', async t => {
  const [store] = fixture(t), effects = new Effects(store);
  const deadPid = spawnSync(process.execPath, ['-e', '']).pid;
  assert.throws(() => process.kill(deadPid, 0), { code: 'ESRCH' });
  effects.enqueue('work', 'dead', {}); effects.enqueue('work', 'live', {}); effects.enqueue('work', 'remote', {});
  for (const [key, owner] of [['dead', { host: hostname(), pid: deadPid }], ['live', { host: hostname(), pid: process.pid }], ['remote', { host: 'unrelated-machine', pid: deadPid }]]) {
    store.db.prepare('UPDATE effects SET token = ?, owner = ? WHERE key = ?').run(key, JSON.stringify(owner), key);
  }
  assert.equal(effects.recover(), 1);
  assert.equal(effects.list()[0].token, null);
  assert.equal(effects.list()[1].token, 'live');
  assert.equal(effects.list()[2].token, 'remote');
});

test('outbox receipts are atomic, idempotent, withdrawable and local-only', async t => {
  const [store, other] = fixture(t), effects = new Effects(store), outbox = new Outbox(store, effects);
  const message = { id: 'm', kind: 'reply', channel: { source: 'local', thread: 't', address: {} }, text: 'hello' };
  outbox.send(message); outbox.send({ ...message, text: 'duplicate must not overwrite' });
  assert.equal(outbox.list().length, 1);
  assert.equal(outbox.list()[0].text, 'hello');
  assert.equal(new Outbox(other, new Effects(other)).status('m'), 'pending');
  await effects.runNext({ reply: (payload, id) => outbox.deliver(payload, id) });
  assert.equal(outbox.status('m'), 'sent');
  outbox.send({ ...message, id: 'withdraw' }); outbox.withdraw('withdraw');
  assert.equal(outbox.status('withdraw'), 'dropped');
  assert.equal(effects.pending('reply', 'withdraw'), false);
  outbox.send({ ...message, id: 'remote', channel: { ...message.channel, source: 'github' } });
  await effects.runNext({ reply: (payload, id) => outbox.deliver(payload, id) });
  assert.equal(outbox.status('remote'), 'pending');
  assert.equal(effects.list()[0].attempts, 0);
});

test('empty, future, ineligible and unverifiable claimed queues do not open write transactions', async t => {
  const [store] = fixture(t), effects = new Effects(store, { now: () => 100 });
  const atomic = store.atomic.bind(store);
  let writes = 0;
  store.atomic = fn => { writes++; return atomic(fn); };
  const handlers = { work: () => assert.fail('nothing is eligible') };
  assert.equal(effects.hasRunnable(handlers), false);
  assert.deepEqual(effects.ready(handlers), []);
  assert.equal(effects.recover(), 0);
  assert.equal(await effects.runNext(handlers), false);
  assert.equal(writes, 0);

  effects.enqueue('work', 'future', {});
  effects.enqueue('another-lane', 'other', {});
  effects.enqueue('work', 'unknown', {});
  effects.enqueue('work', 'live', {});
  store.db.prepare('UPDATE effects SET due = 101 WHERE key = ?').run('future');
  store.db.prepare('UPDATE effects SET token = ?, owner = ? WHERE key = ?').run('unknown-token', JSON.stringify({ pid: 1, unknown: true }), 'unknown');
  store.db.prepare('UPDATE effects SET token = ?, owner = ? WHERE key = ?').run('live-token', JSON.stringify(runtimeOwner()), 'live');
  writes = 0;
  assert.equal(effects.hasRunnable(handlers), false);
  assert.deepEqual(effects.ready(handlers), []);
  assert.equal(await effects.runNext(handlers), false);
  assert.equal(effects.recover(), 0);
  assert.equal(writes, 0);
});

test('ready filtering retains the full priority set and accepts only callable own handlers', async t => {
  const [store] = fixture(t), effects = new Effects(store);
  store.atomic(() => {
    for (let i = 0; i < 40; i++) effects.enqueue('work', `item-${i}`, { priority: i });
    effects.enqueue("quoted'kind", 'quoted', {});
    effects.enqueue('inherited', 'not-owned', {});
    effects.enqueue('disabled', 'not-callable', {});
  });
  const calls = [];
  const handlers = Object.assign(Object.create({ inherited: () => assert.fail('inherited handler') }), { disabled: true });
  Object.defineProperty(handlers, 'work', { value: payload => { calls.push(payload.priority); }, enumerable: false });
  handlers["quoted'kind"] = () => { calls.push('quoted'); };
  assert.equal(effects.ready(handlers).length, 41);
  assert.equal(await effects.runNext(handlers, { compare: (a, b) => (b.payload.priority ?? -1) - (a.payload.priority ?? -1) }), true);
  assert.deepEqual(calls, [39], 'a high-priority row beyond any small candidate window must be selected');
  assert.equal(await effects.runNext({ "quoted'kind": handlers["quoted'kind"] }), true);
  assert.deepEqual(calls, [39, 'quoted']);
  assert.equal(effects.pending('inherited'), true);
  assert.equal(effects.pending('disabled'), true);
});

test('read-only readiness does not authorize work cancelled before the claim transaction', async t => {
  const [store, other] = fixture(t), effects = new Effects(store), concurrent = new Effects(other);
  effects.enqueue('work', 'a', {});
  const atomic = store.atomic.bind(store);
  let crossed = false;
  store.atomic = fn => {
    if (!crossed) { crossed = true; concurrent.cancel('work', 'a'); }
    return atomic(fn);
  };
  assert.equal(await effects.runNext({ work: () => assert.fail('cancelled before claim') }), false);
  assert.equal(crossed, true);
  assert.deepEqual(effects.list(), []);
});

test('runNext recovers a queue containing only dead claims before checking readiness', async t => {
  const [store] = fixture(t), effects = new Effects(store, { now: () => 123 });
  const owner = { ...runtimeOwner(), bootSessionId: '11111111-1111-4111-8111-111111111111' };
  effects.enqueue('work', 'dead', { value: 'retained' });
  store.db.prepare('UPDATE effects SET token = ?, owner = ?, due = ?').run('old-claim', JSON.stringify(owner), 999);
  assert.equal(effects.hasRunnable({ work() {} }), false);
  let calls = 0;
  assert.equal(await effects.runNext({ work(payload) { calls++; assert.equal(payload.value, 'retained'); } }), true);
  assert.equal(calls, 1);
  assert.equal(effects.list().length, 0);
});

test('recovery rechecks the current owner under the writer lock', t => {
  const [store, other] = fixture(t), effects = new Effects(store);
  const dead = { ...runtimeOwner(), bootSessionId: '11111111-1111-4111-8111-111111111111' };
  effects.enqueue('work', 'a', {});
  store.db.prepare('UPDATE effects SET token = ?, owner = ?').run('claim', JSON.stringify(dead));
  const atomic = store.atomic.bind(store);
  let crossed = false;
  store.atomic = fn => {
    if (!crossed) {
      crossed = true;
      other.atomic(() => other.db.prepare('UPDATE effects SET owner = ?').run(JSON.stringify(runtimeOwner())));
    }
    return atomic(fn);
  };
  assert.equal(effects.recover(), 0);
  assert.equal(crossed, true);
  assert.equal(effects.list()[0].token, 'claim');
});

test('effect change notifications see only committed state and rollback discards them', t => {
  const [store, other] = fixture(t), observations = [];
  const effects = new Effects(store, { onChange: () => {
    assert.equal(store.inTransaction, false);
    observations.push(new Effects(other).list().map(row => row.key));
  } });
  assert.throws(() => store.atomic(() => {
    effects.enqueue('work', 'rolled-back', {});
    assert.equal(observations.length, 0);
    throw new Error('abort');
  }), /abort/);
  assert.deepEqual(observations, []);
  store.atomic(() => {
    store.atomic(() => effects.enqueue('work', 'committed', {}));
    assert.throws(() => store.atomic(() => {
      effects.enqueue('work', 'inner-rollback', {});
      throw new Error('inner abort');
    }), /inner abort/);
    assert.deepEqual(observations, []);
  });
  assert.deepEqual(observations, [['committed']]);
  effects.cancel('work', 'absent');
  assert.equal(observations.length, 1);
  effects.cancel('work', 'committed');
  assert.deepEqual(observations, [['committed'], []]);
  effects.cancel('work', 'committed');
  assert.equal(observations.length, 2);
});

test('execution and recovery notify changes without spinning deferred work or empty completion', async t => {
  const [store] = fixture(t);
  let wakes = 0, time = 0;
  const effects = new Effects(store, { now: () => time, retryMs: 10, onChange: () => { wakes++; assert.equal(store.inTransaction, false); } });
  effects.enqueue('work', 'a', {});
  assert.equal(wakes, 1);
  assert.equal(await effects.runNext({ work: () => { throw new Later('not yet'); } }), true);
  assert.equal(wakes, 2);
  assert.equal(effects.list()[0].attempts, 0);
  assert.equal(await effects.runNext({ work: () => assert.fail('backoff must hold') }), false);
  assert.equal(wakes, 2);
  time = 10;
  assert.equal(await effects.runNext({ work() {} }), true);
  assert.equal(wakes, 3);
  assert.equal(await effects.runNext({ work() {} }), false);
  assert.equal(wakes, 3);

  effects.enqueue('work', 'dead', {});
  store.db.prepare('UPDATE effects SET token = ?, owner = ?').run('claim', JSON.stringify({ ...runtimeOwner(), bootSessionId: '11111111-1111-4111-8111-111111111111' }));
  assert.equal(effects.recover(), 1);
  assert.equal(wakes, 5);
  assert.equal(effects.recover(), 0);
  assert.equal(wakes, 5);
});

test('repeat cancellation is quiet and dead cancelled claims are deleted before dispatch', async t => {
  const [store] = fixture(t), gate = deferred();
  let wakes = 0;
  const effects = new Effects(store, { onChange: () => { wakes++; } });
  effects.enqueue('work', 'active', {});
  const active = effects.runNext({ work: () => gate.promise });
  try {
    assert.equal(wakes, 1, 'claiming does not schedule redundant passes');
    effects.cancel('work', 'active');
    const generation = effects.list()[0].generation;
    assert.equal(wakes, 2);
    effects.cancel('work', 'active');
    assert.equal(wakes, 2);
    assert.equal(effects.list()[0].generation, generation);
  } finally { gate.resolve(); await active; }
  assert.equal(wakes, 3);
  assert.deepEqual(effects.list(), []);

  effects.enqueue('work', 'dead-cancelled', {});
  store.db.prepare('UPDATE effects SET token = ?, owner = ?, cancelled = 1').run('claim', JSON.stringify({ ...runtimeOwner(), bootSessionId: '11111111-1111-4111-8111-111111111111' }));
  assert.equal(await effects.runNext({ work: () => assert.fail('cancelled work must never run') }), false);
  assert.equal(wakes, 5);
  assert.deepEqual(effects.list(), []);

  effects.enqueue('work', 'unclaimed-cancelled', {});
  store.db.prepare('UPDATE effects SET cancelled = 1').run();
  effects.cancel('work', 'unclaimed-cancelled');
  assert.deepEqual(effects.list(), []);
  assert.equal(wakes, 7);
});
