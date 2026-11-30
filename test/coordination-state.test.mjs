import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { CoordinationInbox, coordinationFailure, coordinationContextChanged, coordinationAuthorityChanged,
  completeCoordinationEvent, coordinationEventView, workEventPrompt } from '../src/runtime/coordination.mjs';
import { routingConflict, routingDenied } from '../src/runtime/explicit-routing.mjs';
import { AssessmentContextChanged } from '../src/runtime/assessment-refresh.mjs';

const actor = { source: 'local', kind: 'human', id: 'operator' };
const reply = { summary: 'Status', actions: [{ kind: 'reply', ticketId: null, text: 'Current status.' }] };
const settings = { autoRetry: true, maxAttempts: 3, initialDelayMs: 10, timeoutMs: 1000 };
function fixture(t) {
  let clock = 1000;
  const store = new Store(':memory:'); t.after(() => store.close());
  const inbox = new CoordinationInbox(store, { now: () => new Date(clock).toISOString() });
  const host = { currentPolicyVersion: () => 'policy', currentContextVersion: () => 'context', validateAction: () => true,
    applyAction(action) { store.setMeta(action.id, { applied: true }); return { receiptId: action.id }; } };
  const enqueue = (id = 'event') => inbox.enqueue({ id, kind: 'operator', actor, text: 'Current status?' });
  const complete = (id = 'event', hooks = host, extra = {}) => {
    const event = inbox.get(id);
    return inbox.complete(id, { expectedVersion: event.version, expectedGeneration: event.generation,
      policyVersion: 'policy', contextVersion: 'context', context: {}, result: reply, ...extra }, hooks);
  };
  return { store, inbox, host, enqueue, complete, advance: ms => { clock += ms; } };
}

test('coordination classification trusts host conflicts and prioritizes authority over stale', () => {
  assert.equal(coordinationFailure(new Error('Stale coordinator callback; context or policy changed')), 'inspection');
  assert.equal(coordinationFailure(Object.assign(new Error('fabricated'), { code: 'assessment_context_changed', failureKind: 'stale' })), 'inspection');
  assert.equal(coordinationFailure(new AssessmentContextChanged()), 'stale');
  assert.equal(coordinationFailure(routingConflict('tickets', 'a', 'one', 'two')), 'stale');
  assert.equal(coordinationFailure(routingDenied('tickets', 'a')), 'authority');
  assert.equal(coordinationFailure(coordinationContextChanged('tickets', 'a', 'one', 'two')), 'stale');
  const mixed = coordinationContextChanged('tickets', 'a', 'one', 'two'); mixed.statusCode = 403;
  assert.equal(coordinationFailure(mixed), 'authority');
  mixed.code = 'EXECUTION_BUDGET_EXHAUSTED'; delete mixed.statusCode;
  assert.equal(coordinationFailure(mixed), 'exhausted');
  assert.equal(coordinationFailure(coordinationAuthorityChanged('route', 'a')), 'authority');
  assert.equal(coordinationFailure(Object.assign(new Error('temporary'), { code: 'ECONNRESET' })), 'transient');
});

test('stale attempts retain individual diagnostics and complete without current errors or duplicate actions', t => {
  const f = fixture(t); f.enqueue();
  const first = f.inbox.begin('event', settings), deadline = first.deadlineAt;
  const conflict = coordinationContextChanged('tickets', 'a', 'one', 'two', { changeKind: 'read-set' });
  const failed = f.inbox.fail('event', conflict.message, { settings, expectedGeneration: first.generation, failureKind: coordinationFailure(conflict),
    diagnostic: { code: conflict.code, runId: 'run-a', phase: 'work-event', contextChange: conflict.contextChange } });
  assert.equal(failed.status, 'pending'); assert.equal(failed.lastConflict.resource, 'tickets');
  assert.equal(failed.history[0].error, conflict.message); assert.equal(failed.history[0].runId, 'run-a');
  const second = f.inbox.begin('event', settings);
  assert.equal(second.deadlineAt, deadline); assert.equal(second.error, undefined); assert.equal(second.lastConflict, undefined);
  const done = f.complete();
  for (const key of ['error', 'failureKind', 'lastConflict']) assert.equal(done[key], undefined);
  assert.equal(done.status, 'completed'); assert.equal(done.attempts, 2); assert.equal(done.history.length, 1);
  assert.equal(done.history[0].conflict.previousVersion, 'one'); assert.equal(done.receipts.length, 1);
  assert.deepEqual(f.complete('event', { ...f.host, applyAction() { throw Error('duplicated'); } }), done);
});

test('transient retry, manual retry and legacy completion preserve historical failure details', t => {
  const f = fixture(t); f.enqueue();
  f.inbox.begin('event', settings);
  f.inbox.fail('event', 'Temporary reset', { settings, failureKind: 'transient', diagnostic: { code: 'ECONNRESET' } });
  f.advance(10); f.inbox.begin('event', settings);
  f.inbox.fail('event', 'Inspect the configured account', { settings });
  const retried = f.inbox.retry('event');
  assert.equal(retried.error, undefined); assert.equal(retried.failureKind, undefined); assert.equal(retried.lastConflict, undefined);
  assert.equal(retried.attempts, 2); assert.equal(retried.history.filter(item => item.kind === 'failure').length, 2);
  assert.equal(retried.history.at(-1).kind, 'manual-retry');
  const legacy = { ...retried, error: 'Old failure retained', failureKind: 'stale', lastConflict: { resource: 'ticket', id: 'a' } };
  const done = completeCoordinationEvent(legacy, { completedAt: '2026-01-01T00:00:00.000Z', error: 'Must not restore', failureKind: 'stale', lastConflict: legacy.lastConflict, history: [] });
  assert.equal(done.error, undefined); assert.equal(done.nextAt, null);
  assert.equal(done.history.at(-1).kind, 'diagnostic-archived');
  assert.equal(done.history.at(-1).error, legacy.error);
  assert.equal(done.history.at(-1).at, '2026-01-01T00:00:00.000Z');
  assert.equal(done.history.at(-1).source, 'retained-event-state');
  assert.equal(done.deadlineAt, legacy.deadlineAt);
});

test('expired pending attempt archives its terminal reason without losing original conflicts', t => {
  const f = fixture(t); f.enqueue(); f.inbox.begin('event', settings);
  f.inbox.fail('event', 'Changed dependency', { settings, failureKind: 'stale', diagnostic: { contextChange: { resource: 'tickets', id: 'a', previousVersion: 'one', currentVersion: 'two' } } });
  f.advance(1001); assert.equal(f.inbox.begin('event', settings), null);
  const ended = f.inbox.get('event');
  assert.equal(ended.failureKind, 'exhausted'); assert.equal(ended.attemptActive, false); assert.equal(ended.nextAt, null);
  assert.equal(ended.lastConflict, undefined);
  assert.equal(ended.history[0].conflict.currentVersion, 'two');
  assert.equal(ended.history.at(-1).code, 'EXECUTION_BUDGET_EXHAUSTED');
});

test('last permitted stale attempt records both the conflict and terminal budget outcome', t => {
  const f = fixture(t); f.enqueue(); const one = { ...settings, maxAttempts: 1 }; f.inbox.begin('event', one);
  const failed = f.inbox.fail('event', 'Dependency moved', { settings: one, failureKind: 'stale' });
  assert.equal(failed.status, 'failed'); assert.equal(failed.failureKind, 'exhausted');
  assert.deepEqual(failed.history.map(item => item.failureKind), ['stale', 'exhausted']);
});

test('authority never retries even under explicit retry or opt-in transient settings', t => {
  const f = fixture(t); f.enqueue(); f.inbox.begin('event', settings);
  const failed = f.inbox.fail('event', 'Destination revoked', { settings, failureKind: 'authority', retry: true,
    diagnostic: { code: 'COORDINATION_AUTHORITY_CHANGED', contextChange: { resource: 'route', id: 'a' } } });
  assert.equal(failed.status, 'failed'); assert.equal(failed.failureKind, 'authority');
  assert.equal(failed.lastConflict.retryable, false); assert.equal(failed.history[0].retryable, false);
});

test('old generation failure cannot overwrite a newer attempt or a completed event', t => {
  const f = fixture(t); f.enqueue(); const first = f.inbox.begin('event', settings);
  f.inbox.fail('event', 'Changed', { settings, failureKind: 'stale', expectedGeneration: first.generation });
  const second = f.inbox.begin('event', settings);
  assert.deepEqual(f.inbox.fail('event', 'Old failure', { expectedGeneration: first.generation }), second);
  const done = f.complete();
  assert.deepEqual(f.inbox.fail('event', 'Late failure', { expectedGeneration: second.generation }), done);
});

test('work-event verification replaces only broad context comparison and remains in the action transaction', t => {
  const f = fixture(t); f.enqueue(); f.inbox.begin('event', settings);
  let verified = 0;
  const extra = { contextContract: { kind: 'work-event', version: 1 }, dependencies: [{ resource: 'event', id: 'event', version: 'one' }] };
  const host = { ...f.host, currentContextVersion() { throw Error('broad context must not be sampled'); },
    verifyContext() { assert.equal(f.store.inTransaction, true); verified++; return true; } };
  assert.throws(() => f.complete('event', { ...host, currentPolicyVersion: () => 'changed' }, extra), error => error.failureKind === 'authority');
  assert.equal(verified, 0);
  const done = f.complete('event', host, extra);
  assert.equal(verified, 1); assert.deepEqual(done.dependencies, extra.dependencies);
  assert.deepEqual(done.contextContract, extra.contextContract);
});

test('missing verification and action failure cannot commit a work-event contract', t => {
  const f = fixture(t); f.enqueue(); f.inbox.begin('event', settings);
  const extra = { contextContract: { kind: 'work-event', version: 1 } };
  assert.throws(() => f.complete('event', f.host, extra), /Unsupported work-event/);
  assert.throws(() => f.complete('event', { ...f.host, verifyContext: () => false }, extra), /verification did not succeed/);
  assert.throws(() => f.complete('event', { ...f.host, verifyContext: () => true, applyAction(action) {
    f.store.setMeta(action.id, { applied: true }); throw Error('Synthetic transactional action failure');
  } }, extra), /Synthetic/);
  assert.equal(f.store.getMeta('coordination:event:0'), undefined);
  assert.equal(f.inbox.get('event').status, 'pending'); assert.deepEqual(f.inbox.get('event').receipts, []);
});

test('display projection removes historical current errors without writing or altering delivery evidence', t => {
  const f = fixture(t); f.enqueue(); f.inbox.begin('event', settings); const done = f.complete();
  const legacy = { ...done, error: 'Old conflict', failureKind: 'stale', lastConflict: { resource: 'tickets', id: 'a' } };
  f.store.setMeta('coordination:event:event', legacy);
  const before = JSON.stringify(f.inbox.get('event'));
  const view = coordinationEventView(f.inbox.get('event'));
  assert.equal(view.error, undefined); assert.equal(view.failureKind, undefined); assert.equal(view.lastConflict, undefined);
  assert.equal(view.historicalDiagnostics[0].error, 'Old conflict'); assert.deepEqual(view.receipts, done.receipts);
  assert.equal(JSON.stringify(f.inbox.get('event')), before);
  assert.equal(coordinationEventView({ ...legacy, status: 'failed' }).error, 'Old conflict');
  assert.equal(coordinationEventView({ ...legacy, status: 'pending', attemptActive: true }).error, undefined);
});

test('failure diagnostics are allowlisted, bounded and redact obvious secret-bearing text', t => {
  const f = fixture(t); f.enqueue(); f.inbox.begin('event', settings);
  const failed = f.inbox.fail('event', 'Fetch https://example.test/private?token=secret failed Bearer abcdef\nPRIVATE BODY', {
    diagnostic: { code: 'HOST_FAILURE', runId: 'run-a', privateBody: 'DO NOT STORE', contextChange: {
      resource: 'tickets', id: 'a', previousVersion: 'one', currentVersion: 'two', privateBody: 'DO NOT STORE',
    } },
  });
  assert.doesNotMatch(JSON.stringify(failed.history), /abcdef|PRIVATE BODY|DO NOT STORE|example\.test|token=secret/);
  assert.match(failed.error, /redacted/); assert.equal(failed.history[0].code, 'HOST_FAILURE');
});

test('scoped work-event prompt keeps cross-ticket actions and states missing context is not absent work', () => {
  const prompt = workEventPrompt({ event: { id: 'r', kind: 'result', text: 'Result' }, context: { tickets: [] }, contextContract: { kind: 'work-event', version: 1 } });
  assert.match(prompt, /scoped work-event context/); assert.match(prompt, /note\/requestStatus coordination/);
  assert.match(prompt, /Missing tickets or project facts do not mean absent work/);
});
