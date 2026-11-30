import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { Effects } from '../src/effects.mjs';
import { ticketState, readTicketObservation } from '../src/runtime/ticket-observation.mjs';
import { workEventTicketStatus } from '../src/runtime/work-event-context.mjs';

function fixture(t) {
  const store = new Store(':memory:'); t.after(() => store.close());
  const meta = { id: 'public-ticket', domainId: 'domain', initialDomainId: 'domain', runId: 'run', createdAt: '2026-01-01T00:00:00.000Z' };
  const domain = { id: 'domain', createdAt: meta.createdAt, assignments: [{ id: 'assignment', report: { state: 'ready', summary: 'Committed result' } }] };
  store.tickets.save(domain); store.setMeta(`ticket:${meta.id}`, meta); store.setMeta(`public:${domain.id}`, meta.id);
  const anchor = { kind: 'worker', domainId: domain.id, assignmentId: 'assignment', runId: 'run', reportState: 'ready' };
  const lease = { publicId: meta.id, ticketId: domain.id, assignmentId: 'assignment', runId: 'run', resultCommitted: true };
  store.setMeta('execution', lease);
  return { store, meta, domain, anchor, lease, status: value => workEventTicketStatus(store, meta, value ?? anchor) };
}

test('result projection ignores cleanup while public observation retains the execution owner', t => {
  const f = fixture(t);
  assert.equal(f.status(), 'completed');
  assert.equal(ticketState(f.store, f.meta).status, 'running');
  assert.deepEqual(ticketState(f.store, f.meta).execution, f.lease);
  assert.equal(readTicketObservation(f.store, f.meta.id).status, 'running');
  f.store.deleteMeta('execution');
  assert.equal(f.status(), 'completed');
  assert.equal(readTicketObservation(f.store, f.meta.id).status, 'completed');
});

for (const cleanupFirst of [true, false]) {
  test(`a different live run remains running when its lane sorts ${cleanupFirst ? 'after' : 'before'} cleanup`, t => {
    const f = fixture(t), newLease = { ...f.lease, runId: 'new-run', resultCommitted: false };
    f.store.setMeta('execution', cleanupFirst ? f.lease : newLease);
    f.store.setMeta('execution:9', cleanupFirst ? newLease : f.lease);
    assert.equal(f.status(), 'running');
    f.store.deleteMeta(cleanupFirst ? 'execution' : 'execution:9');
    assert.equal(f.status(), 'running');
    f.store.deleteMeta(cleanupFirst ? 'execution:9' : 'execution');
    assert.equal(f.status(), 'completed');
  });
}

test('unrelated ticket leases and non-lane metadata do not become target owners', t => {
  const f = fixture(t);
  f.store.setMeta('execution:8', { ...f.lease, publicId: 'unrelated-ticket', runId: 'other-run', resultCommitted: false });
  for (const key of ['execution:observation', 'execution:-1', 'execution:2:guardian']) f.store.setMeta(key, { ...f.lease, resultCommitted: false });
  assert.equal(f.status(), 'completed');
});

test('retained background work, uncommitted results and mismatched identities stay running', t => {
  const f = fixture(t);
  for (const patch of [
    { backgroundHeld: true }, { resultCommitted: false }, { resultCommitted: undefined }, { resultCommitted: 'true' },
    { ticketId: 'other-domain' }, { assignmentId: 'other-assignment' }, { runId: 'other-run' },
    { ticketId: undefined }, { assignmentId: undefined }, { runId: undefined },
  ]) {
    f.store.setMeta('execution', { ...f.lease, ...patch });
    assert.equal(f.status(), 'running', JSON.stringify(patch));
  }
});

test('only a verified terminal worker anchor permits the cleanup exception', t => {
  const f = fixture(t);
  for (const patch of [
    { kind: 'review' }, { kind: 'ended' }, { kind: 'host' }, { kind: 'event' },
    { reportState: 'waiting' }, { reportState: 'progress' }, { reportState: undefined },
    { domainId: undefined }, { assignmentId: undefined }, { runId: undefined },
    { domainId: '' }, { assignmentId: '' }, { runId: '' },
  ]) assert.equal(f.status({ ...f.anchor, ...patch }), 'running', JSON.stringify(patch));
});

test('current business facts determine status even when the event report was ready', t => {
  const f = fixture(t), effects = new Effects(f.store);
  const save = patch => { f.store.tickets.save({ ...f.domain, ...patch }); };
  for (const state of ['blocked', 'failed']) {
    save({ assignments: [{ id: 'assignment', report: { state } }] });
    assert.equal(f.status(), 'failed');
  }
  save({ assignments: [{ id: 'assignment', report: { state: 'waiting' } }] });
  assert.equal(f.status(), 'waiting', 'unread input after a ready report still waits');
  save({ attention: { id: 'attention', question: 'Review this result' } });
  assert.equal(f.status(), 'waiting');
  save({}); effects.enqueue('delivery', 'domain', {});
  assert.equal(f.status(), 'queued');
  effects.cancel('delivery', 'domain'); effects.enqueue('launch', 'assignment', {});
  assert.equal(f.status(), 'queued'); effects.cancel('launch', 'assignment');
  save({ ended: { by: 'human', outcome: 'cancelled' } });
  assert.equal(f.status(), 'cancelled');
  save({ ended: { by: 'system', outcome: 'completed' } });
  f.meta.interrupted = { reason: 'Cleanup failed after report commit' };
  assert.equal(f.status(), 'interrupted');
  delete f.meta.interrupted;
  assert.equal(f.status(), 'completed');
});

test('historical report cleanup never supplies the replacement domain outcome', t => {
  const f = fixture(t);
  f.meta.domainId = 'replacement-domain'; f.meta.runId = 'replacement-run';
  f.store.tickets.save({ id: 'replacement-domain', assignments: [{ id: 'replacement-assignment', report: { state: 'waiting' } }] });
  assert.equal(f.status(), 'waiting');
  f.store.deleteMeta('execution'); assert.equal(f.status(), 'waiting');
  f.store.setMeta('execution:2', { ...f.lease, ticketId: 'replacement-domain', assignmentId: 'replacement-assignment', runId: 'replacement-run', resultCommitted: true });
  assert.equal(f.status(), 'running', 'even a committed different run has no exception under this old event');
});
