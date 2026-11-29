import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createProjectAgent } from './helpers/runtime-fixture.mjs';
import { projectStateDirectory } from '../src/state-paths.mjs';
import { Store } from '../src/store.mjs';
import { Outbox } from '../src/outbox.mjs';
import { Effects } from '../src/effects.mjs';
import { RuntimeMachineGuard } from '../src/runtime/machine-guard.mjs';
import { PassScheduler } from '../src/runtime/pass-scheduler.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function until(predicate) {
  for (let i = 0; i < 400; i++) { if (predicate()) return; await delay(10); }
  assert.fail('notification condition timed out');
}
function fixture(t, { operator = true, run = async () => ({ status: 'waiting', summary: 'Review this local result.' }) } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'notification-scheduling-'))), calls = [], control = {};
  const sdk = { Client: class { constructor() { this.im = { message: {
    create: async request => { calls.push(request); await control.deliver?.(request); return { code: 0, data: { message_id: `om_${calls.length}`, chat_id: 'oc_operator' } }; },
    list: async () => ({ code: 0, data: { items: [], has_more: false } }),
    reply: async () => ({ code: 0, data: { message_id: 'om_reply' } }),
    get: async () => ({ code: 0, data: { items: [] } }),
  } }; } }, EventDispatcher: class { register() { return this; } }, WSClient: class { async start() {} close() {} } };
  process.env.TEST_NOTIFICATION_SECRET = 'fixture-secret';
  const runtime = createProjectAgent({ projectRoot: root, feishuSDK: sdk, driver: { run } }).init();
  runtime.configure({ feishu: { appId: 'cli_notifications', appSecretEnv: 'TEST_NOTIFICATION_SECRET', botOpenId: 'ou_bot', tenantKey: 'tenant',
    chats: [{ chatId: 'oc_group', type: 'group', mode: 'mentions' }], ...(operator ? { operator: { openId: 'ou_operator' } } : {}) } });
  t.after(async () => { await runtime.stop(); runtime.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, runtime, calls, control, databasePath: join(projectStateDirectory(root), 'state.sqlite') };
}

test('idle background passes do not reconcile all tickets or enumerate notification history', async t => {
  const f = fixture(t); await f.runtime.prepareExecution();
  let ticketScans = 0, receiptScans = 0;
  const listMeta = Store.prototype.listMeta, listOutbox = Outbox.prototype.list;
  t.mock.method(Store.prototype, 'listMeta', function(prefix) {
    if (this.path === f.databasePath && prefix === 'ticket:' && new Error().stack.includes('#reconcileAttention')) ticketScans++;
    return listMeta.call(this, prefix);
  });
  t.mock.method(Outbox.prototype, 'list', function() { if (this.store.path === f.databasePath) receiptScans++; return listOutbox.call(this); });
  f.runtime.start({ intervalMs: 10 });
  await until(() => ticketScans > 0); await delay(100);
  const before = [ticketScans, receiptScans];
  await delay(120);
  assert.deepEqual([ticketScans, receiptScans], before);
});

test('explicit flush reconciles historical attention during an in-flight background delivery', async t => {
  const f = fixture(t, { operator: false }); await f.runtime.prepareExecution();
  const first = f.runtime.submit({ text: 'First historical question' }); await f.runtime.runNext();
  const second = f.runtime.submit({ text: 'Second historical question' }); await f.runtime.runNext();
  const external = new Store(f.databasePath), secondDomain = f.runtime.getDomainTicket(second.id);
  t.after(() => external.close());
  external.tickets.save({ ...secondDomain, attention: undefined });
  await f.runtime.stop();
  f.runtime.configureV2({ feishu: { operator: { openId: 'ou_operator' } } });
  const gate = deferred(); f.control.deliver = () => gate.promise;
  t.after(() => gate.resolve());
  f.runtime.start({ intervalMs: 10 }); await until(() => f.calls.length === 1);
  // Another writer changes attention without touching this instance's dirty map.
  external.tickets.save(secondDomain);
  const flushing = f.runtime.flushNotifications();
  await until(() => f.runtime.notifications().some(message => message.ticketId === secondDomain.id));
  assert.equal(f.runtime.get(first.id).status, 'waiting');
  gate.resolve();
  assert.equal(await flushing, 2);
  assert.equal(f.calls.length, 2);
});

test('missing snapshot evidence remains dirty, backs off, and recovers without restart', async t => {
  const f = fixture(t); await f.runtime.prepareExecution();
  const file = 'review/evidence.txt';
  const ticket = f.runtime.submit({ text: 'Review missing evidence', attentionSnapshotPaths: [file] });
  await f.runtime.runNext();
  let attempts = 0;
  const setMeta = Store.prototype.setMeta;
  t.mock.method(Store.prototype, 'setMeta', function(key, value) {
    if (this.path === f.databasePath && key.startsWith('attention-snapshot-error:')) attempts++;
    return setMeta.call(this, key, value);
  });
  f.runtime.start({ intervalMs: 10 }); await until(() => attempts > 0);
  const before = attempts; await delay(150);
  assert.equal(attempts, before, 'frequent scheduler passes must respect snapshot retry delay');
  assert.equal(f.calls.length, 0);
  const workspace = f.runtime.getWorkspace(ticket.id).path;
  mkdirSync(join(workspace, 'review'), { recursive: true }); writeFileSync(join(workspace, file), 'original evidence');
  await until(() => f.calls.length === 1);
  assert.equal(f.runtime.listAttentionSnapshots(ticket.id).length, 1);
  assert.equal(f.runtime.getDetailed(ticket.id).attention.snapshotError, undefined);
});

test('rolled-back ticket writes do not leave attention dirty for the next background pass', async t => {
  const f = fixture(t); await f.runtime.prepareExecution(); f.runtime.start({ intervalMs: 10 }); await delay(120);
  const setMeta = Store.prototype.setMeta;
  let rolledBackId;
  const fail = t.mock.method(Store.prototype, 'setMeta', function(key, value) {
    const result = setMeta.call(this, key, value);
    if (this.path === f.databasePath && key.startsWith('public:')) { rolledBackId = value; throw new Error('rollback after ticket save'); }
    return result;
  });
  assert.throws(() => f.runtime.submit({ text: 'This submission must roll back' }), /rollback after ticket save/);
  fail.mock.restore();
  let reads = 0; const getMeta = Store.prototype.getMeta;
  t.mock.method(Store.prototype, 'getMeta', function(key) { if (this.path === f.databasePath && key === `ticket:${rolledBackId}`) reads++; return getMeta.call(this, key); });
  await delay(120);
  assert.equal(reads, 0); assert.equal(f.runtime.list().length, 0); assert.equal(f.calls.length, 0);
});

test('restarting the same runtime promptly reconciles attention changed by another writer', async t => {
  const f = fixture(t, { operator: false }); await f.runtime.prepareExecution();
  const ticket = f.runtime.submit({ text: 'Question created while delivery was disabled' }); await f.runtime.runNext();
  f.runtime.start({ intervalMs: 10 }); await delay(100); await f.runtime.stop();
  f.runtime.configureV2({ feishu: { operator: { openId: 'ou_operator' } } });
  f.runtime.start({ intervalMs: 10 }); await until(() => f.calls.length === 1); await f.runtime.stop();
  // Restart again inside the 30-second compensation interval. A different writer
  // replaces the question while this instance is stopped.
  const external = new Store(f.databasePath), domain = f.runtime.getDomainTicket(ticket.id);
  external.tickets.save({ ...domain, attention: { ...domain.attention, id: 'replacement-question', question: 'Review the replacement result.' } });
  external.close();
  f.runtime.start({ intervalMs: 10 }); await until(() => f.calls.length === 2);
  assert.match(JSON.parse(f.calls[1].data.content).text, /replacement result/);
});

test('stop waits for notification machine preparation and does not send after stopping', async t => {
  const f = fixture(t); await f.runtime.prepareExecution();
  const gate = deferred(), entered = deferred(), run = RuntimeMachineGuard.prototype.run;
  let blocked = false;
  t.mock.method(RuntimeMachineGuard.prototype, 'run', function(work) {
    if (this.projectRoot === f.root && !blocked && new Error().stack.includes('#flushNotificationsInBackground')) {
      blocked = true; entered.resolve(); return gate.promise.then(() => run.call(this, work));
    }
    return run.call(this, work);
  });
  t.after(() => gate.resolve());
  f.runtime.start({ intervalMs: 10 }); await entered.promise;
  let stopped = false; const stopping = f.runtime.stop().then(() => { stopped = true; });
  await delay(30); assert.equal(stopped, false);
  gate.resolve(); await stopping;
  assert.equal(f.calls.length, 0); assert.equal(f.runtime.status().running, false);
});

test('a full notification batch immediately continues while the Worker lane is occupied', async t => {
  const entered = deferred(), release = deferred();
  const f = fixture(t, { operator: false, run: async () => {
    entered.resolve(); await release.promise;
    return { status: 'waiting', summary: 'The fixture Worker can now stop.' };
  } });
  await f.runtime.prepareExecution();
  f.runtime.submit({ text: 'Hold the only Worker lane while notifications drain' });
  f.runtime.start({ intervalMs: 60000 });
  const external = new Store(f.databasePath), outbox = new Outbox(external, new Effects(external));
  try {
    await entered.promise; await delay(100);
    // No Worker can take these effects, and the next fallback pass is a minute
    // away. The 101st receipt needs the background drain's completion wake.
    for (let index = 0; index < 101; index++) outbox.send({ id: `drain-limit-${index}`, kind: 'reply',
      channel: { source: 'local', thread: 'notification-drain-fixture', address: {} }, text: `Fixture receipt ${index}` });
    f.runtime.resume();
    await until(() => external.db.prepare("SELECT COUNT(*) AS count FROM receipts WHERE id LIKE 'drain-limit-%' AND status = 'sent'").get().count === 101);
    assert.equal(f.runtime.status().active, true, 'the Worker lane must remain occupied throughout the drain');
  } finally { release.resolve(); external.close(); }
});

test('a failed notification claim does not self-wake and keeps its durable receipt retryable', async t => {
  const entered = deferred(), release = deferred();
  const f = fixture(t, { operator: false, run: async () => {
    entered.resolve(); await release.promise;
    return { status: 'waiting', summary: 'The fixture Worker can now stop.' };
  } });
  await f.runtime.prepareExecution();
  f.runtime.submit({ text: 'Keep the Worker lane occupied during notification failure' });
  f.runtime.start({ intervalMs: 60000 });
  const external = new Store(f.databasePath), outbox = new Outbox(external, new Effects(external));
  let attempts = 0, wakes = 0;
  try {
    await entered.promise; await delay(100);
    outbox.send({ id: 'failed-claim', kind: 'reply', channel: { source: 'local', thread: 'notification-failure-fixture', address: {} }, text: 'Durable fixture receipt' });
    const atomic = Store.prototype.atomic, request = PassScheduler.prototype.request;
    const failing = t.mock.method(Store.prototype, 'atomic', function(callback) {
      const stack = new Error().stack;
      if (this.path === f.databasePath && stack.includes('Effects.runNext') && stack.includes('#flushNotifications')) {
        attempts++; throw new Error('Fixture notification claim unavailable');
      }
      return atomic.call(this, callback);
    });
    // Bound a regression's microtask loop so the test timer can report failure.
    t.mock.method(PassScheduler.prototype, 'request', function() { if (++wakes <= 20) return request.call(this); });
    f.runtime.resume(); await delay(50);
    assert.equal(attempts, 1, 'A rejected claim must wait for another event or the fallback timer');
    assert.ok(wakes < 3, `A rejected flush scheduled ${wakes} passes`);
    assert.equal(outbox.status('failed-claim'), 'pending');
    assert.equal(new Effects(external).list().find(effect => effect.key === 'failed-claim').token, null);
    failing.mock.restore();
    f.runtime.resume();
    await until(() => outbox.status('failed-claim') === 'sent');
    assert.equal(attempts, 1);
  } finally { release.resolve(); external.close(); }
});
