import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectAgent } from './helpers/runtime-fixture.mjs';
import { projectStateDirectory } from '../src/state-paths.mjs';
import { Store } from '../src/store.mjs';
import { CoordinationInbox } from '../src/runtime/coordination.mjs';
import { runtimeOwner } from '../src/runtime-owner.mjs';

const observed = { summary: 'Observed the persisted result', actions: [] };

async function fixture(t, { material = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'work-event-cleanup-'))), calls = [];
  const callbacks = { handle: () => observed };
  const secret = 'SYNTHETIC_CLEANUP_MATERIAL';
  if (material) writeFileSync(join(root, 'notes.md'), secret);
  const runtime = createProjectAgent({ projectRoot: root, ...(material ? { execution: { driver: 'fixture', enableAgentTools: true } } : {}),
    driver: { ...(material ? { capabilities: { agentTools: true, boundedMaterialReadsVersion: 1, sessionResume: true } } : {}),
      async run(input) {
        if (material) {
          const sessionId = `worker-${input.runId}`; input.checkpoint({ driver: 'fixture', id: sessionId });
          const refs = () => input.agentTools.contextResources().filter(ref => ref.resource === 'materials'); let calls = 0;
          const read = ref => input.agentTools.call({ name: 'js_superagent_read', arguments: { resource: 'materials', id: ref.id },
            callId: `read-${++calls}`, sessionId, turnId: 'synthetic-material-turn' });
          await read(refs().find(ref => ref.value.kind === 'directory')); await read(refs().find(ref => ref.value.kind === 'file'));
        }
        return { version: 2, state: 'ready', summary: material ? secret : 'Synthetic work completed', artifacts: [], attention: null };
      } },
    assessor: { workEventContextVersion: 1,
      async assess() { return { kind: 'ignore', reason: 'fixture', rules: [] }; },
      async handleEvent(input) { calls.push(input); return callbacks.handle(input); } },
  }).init();
  if (material) {
    const principal = { source: 'local', id: 'operator' };
    runtime.configureMaterials({ entries: [{ id: 'project', project: 'self', include: ['notes.md'], views: ['current'],
      readers: [principal], destinations: [principal] }] }, { expectedRevision: 0 });
  }
  runtime.configureCoordinator({ assessor: { driver: 'fixture-assessor' }, workflowMode: 'continuous' }, { expectedRevision: 0 });
  const store = new Store(join(projectStateDirectory(root), 'state.sqlite')), inbox = new CoordinationInbox(store);
  t.after(async () => {
    store.deleteMeta('execution:9');
    await runtime.stop(); runtime.close(); store.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(projectStateDirectory(root), { recursive: true, force: true });
  });
  const ticket = runtime.submit({ text: 'Complete a synthetic isolated task',
    ...(material ? { materials: { sources: [{ id: 'project', view: { kind: 'current' } }] } } : {}) });
  await runtime.runNext();
  const meta = store.getMeta(`ticket:${ticket.id}`), domain = runtime.getDomainTicket(ticket.id);
  const original = inbox.get(`report:${meta.runId}`);
  assert.equal(original.kind, 'result'); assert.equal(original.references.reportState, 'ready');
  assert.equal(domain.ended.outcome, 'completed'); assert.equal(runtime.get(ticket.id).status, 'completed');
  // A live service already holds this lease while its Worker is cleaning up.
  await runtime.prepareExecution();
  const event = inbox.enqueue({ id: 'synthetic-cleanup-result', kind: original.kind, text: original.text,
    ticketId: original.ticketId, references: original.references, requiresCoordination: true });
  if (material) store.setMeta(`material-event:${event.id}`, store.getMeta(`material-event:${original.id}`));
  // Model the persisted boundary in #execute: the final report/event and
  // resultCommitted marker exist, while #runOne has not released its lane.
  // This fixture owns its process and state; it never attaches to a real run.
  store.setMeta('execution:9', { token: 'synthetic-cleanup-owner', ...runtimeOwner(),
    publicId: ticket.id, ticketId: domain.id, assignmentId: original.references.assignmentId,
    runId: original.references.runId, resultCommitted: true });
  assert.equal(runtime.get(ticket.id).status, 'running', 'the public process view still reflects retained execution ownership');
  return { runtime, store, inbox, calls, callbacks, ticket, domain, original, event, root, secret };
}

test('releasing the completed producer run during coordinator startup does not stale its result', async t => {
  const f = await fixture(t);
  f.callbacks.handle = input => {
    const card = input.context.tickets[0];
    assert.deepEqual(input.contextContract, { kind: 'work-event', version: 1 });
    assert.equal(card.reportState, 'ready'); assert.equal(card.eventSource.runId, f.original.references.runId);
    assert.equal(card.eventSource.historical, false);
    f.store.deleteMeta('execution:9');
    assert.equal(f.runtime.get(f.ticket.id).status, 'completed');
    assert.doesNotThrow(() => input.checkpoint({ driver: 'fixture-assessor', id: 'synthetic-result-session' }),
      'cleanup of the very run whose terminal result is being reported must not invalidate that result');
    return observed;
  };
  await f.runtime.runNext();
  const result = f.inbox.get(f.event.id);
  assert.equal(result.status, 'completed', result.error); assert.equal(result.attempts, 1);
  assert.equal(result.history.length, 0); assert.equal(result.error, undefined); assert.equal(f.calls.length, 1);
});

test('cleanup uses the same status projection after stale material bodies are removed', async t => {
  const f = await fixture(t, { material: true });
  writeFileSync(join(f.root, 'notes.md'), 'Different material, unavailable to the prior report');
  f.callbacks.handle = input => {
    const card = input.context.tickets[0];
    assert.equal(card.materialState, 'stale'); assert.equal(card.status, 'completed');
    assert.equal(card.summary, undefined); assert.equal(card.scope, undefined);
    assert.ok(!JSON.stringify([input.event, input.context]).includes(f.secret));
    f.store.deleteMeta('execution:9');
    assert.doesNotThrow(() => input.checkpoint({ driver: 'fixture-assessor', id: 'redacted-result-session' }));
    return observed;
  };
  await f.runtime.runNext();
  const result = f.inbox.get(f.event.id);
  assert.equal(result.status, 'completed', result.error); assert.equal(result.attempts, 1);
  assert.equal(result.history.length, 0); assert.equal(f.calls.length, 1);
});

test('an explicitly expanded live ticket read retains ownership as an actual dependency', async t => {
  const f = await fixture(t);
  f.callbacks.handle = input => {
    input.readContext({ resource: 'tickets', recordId: f.ticket.id });
    f.store.deleteMeta('execution:9');
    return observed;
  };
  await f.runtime.runNext();
  const result = f.inbox.get(f.event.id);
  assert.equal(result.status, 'pending'); assert.equal(result.failureKind, 'stale');
  assert.equal(result.lastConflict.resource, 'tickets'); assert.equal(result.receipts.length, 0);
});

for (const changed of ['new-run', 'replacement-domain', 'report', 'cancel', 'interrupted', 'policy']) {
  test(`completed-run cleanup does not exempt a concurrent ${changed} change`, async t => {
    const f = await fixture(t);
    f.callbacks.handle = input => {
      f.store.deleteMeta('execution:9');
      if (changed === 'new-run') {
        const meta = f.store.getMeta(`ticket:${f.ticket.id}`);
        f.store.setMeta(`ticket:${f.ticket.id}`, { ...meta, runId: 'synthetic-new-run',
          executionIdentity: { ...meta.executionIdentity, runId: 'synthetic-new-run' } });
      } else if (changed === 'replacement-domain') {
        const replacement = { ...f.domain, id: 'synthetic-replacement-domain',
          assignments: [{ ...f.domain.assignments.at(-1), id: 'synthetic-replacement-assignment' }] };
        f.store.tickets.save(replacement); f.store.setMeta(`public:${replacement.id}`, f.ticket.id);
        const meta = f.store.getMeta(`ticket:${f.ticket.id}`);
        f.store.setMeta(`ticket:${f.ticket.id}`, { ...meta, domainId: replacement.id });
      } else if (changed === 'report') {
        const domain = f.runtime.getDomainTicket(f.ticket.id);
        domain.assignments.at(-1).report.summary = 'The supplied current result changed';
        f.store.tickets.save(domain);
      } else if (changed === 'cancel') {
        const domain = f.runtime.getDomainTicket(f.ticket.id);
        f.store.tickets.save({ ...domain, ended: { ...domain.ended, by: 'human' } });
      } else if (changed === 'interrupted') {
        const meta = f.store.getMeta(`ticket:${f.ticket.id}`);
        f.store.setMeta(`ticket:${f.ticket.id}`, { ...meta, interrupted: true });
      } else {
        const settings = f.store.getMeta('coordinator:settings');
        f.store.setMeta('coordinator:settings', { ...settings, version: 'synthetic-revoked-policy' });
      }
      assert.throws(() => input.checkpoint({ driver: 'fixture-assessor', id: 'invalidated-result-session' }), error =>
        error.failureKind === (changed === 'policy' ? 'authority' : 'stale'));
      return observed;
    };
    await f.runtime.runNext();
    const result = f.inbox.get(f.event.id);
    assert.equal(result.failureKind, changed === 'policy' ? 'authority' : 'stale');
    assert.equal(result.status, changed === 'policy' ? 'failed' : 'pending');
    assert.equal(result.attempts, 1); assert.equal(result.receipts.length, 0);
    assert.equal(result.history.length, 1); assert.equal(f.calls.length, 1);
  });
}
