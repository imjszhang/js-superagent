import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectAgent } from './helpers/runtime-fixture.mjs';
import { projectStateDirectory } from '../src/state-paths.mjs';
import { Store } from '../src/store.mjs';
import { CoordinationInbox } from '../src/runtime/coordination.mjs';
import { OPERATOR_CHAT_KEY } from '../src/runtime/operator-channel.mjs';

const notice = 'INTERRUPTED_COORDINATION_RESULT';
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

async function fixture(t, kind = 'report') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'coordination-interruption-'))), sent = [], calls = [];
  const api = { list: async () => ({ code: 0, data: { items: [], has_more: false } }),
    get: async request => ({ code: 0, data: { items: [{ message_id: request.path.message_id, chat_id: 'oc_fixture' }] } }),
    create: async request => { sent.push(request); return { code: 0, data: { message_id: `om_sent_${sent.length}`, chat_id: 'oc_fixture' } }; },
    reply: async request => { sent.push(request); return { code: 0, data: { message_id: `om_sent_${sent.length}` } }; } };
  const sdk = { Client: class { constructor() { this.im = { message: api }; } },
    EventDispatcher: class { register() { return this; } }, WSClient: class { async start() {} close() {} } };
  const result = { summary: 'Deliver the admitted result', actions: [{ kind: kind === 'report' ? 'notify' : 'reply', ticketId: null, text: notice }] };
  const callbacks = { handle: () => result };
  const options = { projectRoot: root, feishuSDK: sdk,
    assessor: { workEventContextVersion: 1, async assess() { return { kind: 'ignore', reason: 'fixture', rules: [] }; },
      async handleEvent(input) { calls.push(input); return callbacks.handle(input); } } };
  let runtime = createProjectAgent(options).init();
  const previousSecret = process.env.INTERRUPTION_FEISHU_SECRET;
  process.env.INTERRUPTION_FEISHU_SECRET = 'fixture-secret';
  t.after(() => { if (previousSecret === undefined) delete process.env.INTERRUPTION_FEISHU_SECRET; else process.env.INTERRUPTION_FEISHU_SECRET = previousSecret; });
  runtime.configure({ feishu: { appId: 'cli_fixture', appSecretEnv: 'INTERRUPTION_FEISHU_SECRET', botOpenId: 'ou_bot', tenantKey: 'tenant',
    chats: [{ chatId: 'oc_group', type: 'group', mode: 'mentions' }], operator: { openId: 'ou_reader' } } });
  runtime.configureCoordinator({ assessor: { driver: 'fixture-assessor' }, workflowMode: 'continuous' }, { expectedRevision: 0 });
  const store = new Store(join(projectStateDirectory(root), 'state.sqlite')), inbox = new CoordinationInbox(store);
  t.after(async () => { await runtime.stop(); runtime.close(); store.close(); rmSync(root, { recursive: true, force: true }); rmSync(projectStateDirectory(root), { recursive: true, force: true }); });
  await runtime.prepareExecution();
  if (kind === 'operator') runtime.coordinate({ id: 'interrupted-event', text: 'Report current status' });
  else inbox.enqueue({ id: 'interrupted-event', kind: 'report', text: 'Saved host result', requiresCoordination: true });
  return { get runtime() { return runtime; }, root, store, inbox, sent, calls, callbacks, result,
    async reopen() { runtime.close(); runtime = createProjectAgent(options).init(); await runtime.prepareExecution(); } };
}

for (const kind of ['report', 'operator']) for (const control of ['pause', 'stop']) {
  test(`active ${kind} ${control} preserves the original retry cycle and delivers only once after resuming`, { timeout: 15000 }, async t => {
    const f = await fixture(t, kind), entered = deferred(), released = deferred();
    f.callbacks.handle = async input => {
      if (f.calls.length === 1) {
        entered.resolve(input); await released.promise;
        if (control === 'stop') input.signal.throwIfAborted();
        assert.throws(() => input.checkpoint({ driver: 'fixture-assessor', id: 'interrupted-session' }), error => error.contextChange?.resource === 'execution-control');
      }
      return f.result;
    };
    const running = f.runtime.runNext(), input = await entered.promise;
    const admitted = f.inbox.get('interrupted-event');
    let stopping;
    if (control === 'pause') f.runtime.pause();
    else { stopping = f.runtime.stop(); assert.equal(input.signal.aborted, true); }
    released.resolve(); await running; await stopping;
    const pending = f.inbox.get('interrupted-event');
    assert.equal(pending.status, 'pending', pending.error); assert.equal(pending.failureKind, 'stale');
    assert.equal(pending.lastConflict.resource, 'execution-control'); assert.equal(pending.lastConflict.changeKind, 'interrupted');
    assert.equal(pending.deadlineAt, admitted.deadlineAt); assert.equal(pending.attempts, 1); assert.equal(pending.receipts.length, 0);
    assert.equal(f.sent.length, 0); assert.equal(f.runtime.notifications().length, 0);
    if (control === 'pause') { await f.runtime.runNext(); assert.equal(f.calls.length, 1); f.runtime.resume(); }
    else await f.reopen();
    await f.runtime.runNext(); await f.runtime.flushNotifications();
    const completed = f.inbox.get('interrupted-event');
    assert.equal(completed.status, 'completed', completed.error); assert.equal(completed.id, admitted.id);
    assert.equal(completed.deadlineAt, admitted.deadlineAt); assert.equal(completed.generation, admitted.generation + 1); assert.equal(completed.attempts, 2);
    assert.equal(completed.error, undefined); assert.equal(completed.failureKind, undefined); assert.equal(completed.receipts.length, 1);
    assert.equal(completed.history.filter(item => item.kind === 'failure').length, 1);
    assert.equal(completed.history[0].conflict.changeKind, 'interrupted');
    assert.equal(f.calls[1].deadlineAt, input.deadlineAt);
    if (kind === 'report') { assert.equal(f.calls[1].session, undefined); assert.equal(f.sent.length, 1); assert.ok(f.sent[0].data.content.includes(notice)); }
    const messages = f.runtime.notifications().length;
    await f.runtime.runNext(); await f.runtime.flushNotifications();
    assert.equal(f.calls.length, 2); assert.equal(f.runtime.notifications().length, messages); assert.equal(f.sent.length, kind === 'report' ? 1 : 0);
  });
}

for (const revoked of ['policy', 'route']) test(`${revoked} withdrawal takes precedence over a simultaneous runtime pause`, async t => {
  const f = await fixture(t);
  f.callbacks.handle = () => {
    f.runtime.pause();
    if (revoked === 'policy') { const settings = f.store.getMeta('coordinator:settings'); f.store.setMeta('coordinator:settings', { ...settings, version: 'revoked-policy' }); }
    else f.store.setMeta(OPERATOR_CHAT_KEY, { chatId: 'oc_replaced' });
    return f.result;
  };
  await f.runtime.runNext();
  const event = f.inbox.get('interrupted-event');
  assert.equal(event.status, 'failed'); assert.equal(event.failureKind, 'authority'); assert.equal(event.receipts.length, 0); assert.equal(f.sent.length, 0);
});

test('runtime interruption cannot renew an expired deadline', async t => {
  const f = await fixture(t);
  f.callbacks.handle = input => { f.runtime.pause(); f.store.setMeta('clock', Date.parse(input.deadlineAt) + 1); return f.result; };
  await f.runtime.runNext();
  const event = f.inbox.get('interrupted-event');
  assert.equal(event.status, 'failed'); assert.equal(event.failureKind, 'exhausted'); assert.equal(event.deadlineAt, f.calls[0].deadlineAt);
  f.runtime.resume(); await f.runtime.runNext(); assert.equal(f.calls.length, 1); assert.equal(f.sent.length, 0);
});

test('repeated runtime interruption consumes the existing finite attempt limit', async t => {
  const f = await fixture(t);
  f.callbacks.handle = () => { f.runtime.pause(); return f.result; };
  for (let attempt = 1; attempt <= 3; attempt++) {
    await f.runtime.runNext(); const event = f.inbox.get('interrupted-event');
    assert.equal(event.attempts, attempt); assert.equal(event.deadlineAt, f.calls[0].deadlineAt);
    assert.equal(event.status, attempt < 3 ? 'pending' : 'failed'); f.runtime.resume();
  }
  await f.runtime.runNext();
  const event = f.inbox.get('interrupted-event');
  assert.equal(event.failureKind, 'exhausted'); assert.equal(f.calls.length, 3); assert.equal(f.sent.length, 0); assert.equal(event.receipts.length, 0);
});
