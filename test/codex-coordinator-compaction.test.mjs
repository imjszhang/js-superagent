import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCodexAssessor } from '../src/coordinator.mjs';
import { createCodexAppServerAssessmentDriver } from '../src/drivers/codex-app-server.mjs';
import { assertCoordinatorEvent } from '../src/drivers/codex-coordinator-events.mjs';
import { projectStateDirectory } from '../src/state-paths.mjs';
import { fakeCodexIsolationPrelude } from './helpers/codex-isolation-fixture.mjs';
import { createProjectAgent } from './helpers/runtime-fixture.mjs';
import { coordinationFailure } from '../src/runtime/coordination.mjs';
import { assessmentFailure } from '../src/runtime/assessment.mjs';

const threadId = '11111111-1111-4111-8111-111111111111', turnId = 'turn-1';
const state = { threadId, turnId }, at = 1700000000000;
const compaction = method => ({ method, emittedAtMs: at, params: { threadId, turnId,
  startedAtMs: at, item: { type: 'contextCompaction', id: '22222222-2222-4222-8222-222222222222',
    startedAtMs: at, completedAtMs: method === 'item/completed' ? at + 1 : null } } });
const event = { id: 'result-1', kind: 'result', ticketId: 'ticket-1', text: 'The authorized task completed.' };
const context = { tickets: [{ id: 'ticket-1', scope: 'Existing authorized task', status: 'completed' }] };
const notification = { summary: 'Report the completed task', actions: [{ kind: 'notify', ticketId: 'ticket-1', text: 'The authorized task completed.' }] };
const accepted = { kind: 'accept', reason: 'Explicit bounded request', title: 'Parser regression', scope: 'Add one parser test', ticketId: null, note: null, rules: [] };

function fixture(t, frames = [compaction('item/started'), compaction('item/completed')], { finish = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'codex-compaction-')), executable = join(root, 'codex.mjs');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(executable, `#!/usr/bin/env node
${fakeCodexIsolationPrelude({ appServer: true })}
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = value => console.log(JSON.stringify(value));
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.method === 'initialize') send({ id: request.id, result: {} });
  else if (request.method === 'config/read') send({ id: request.id, result: __isolationConfig() });
  else if (['thread/start', 'thread/resume'].includes(request.method)) {
    assert.equal(request.params.sandbox, 'read-only'); assert.equal(request.params.approvalPolicy, 'never');
    assert.ok(!request.params.dynamicTools?.length);
    appendFileSync(${JSON.stringify(join(root, 'calls.jsonl'))}, JSON.stringify({ method: request.method, threadId: request.params.threadId }) + '\\n');
    send({ id: request.id, result: { thread: { id: ${JSON.stringify(threadId)} } } });
  } else if (request.method === 'turn/start') {
    send({ id: request.id, result: { turn: { id: ${JSON.stringify(turnId)} } } });
    send({ method: 'turn/started', params: { threadId: ${JSON.stringify(threadId)}, turn: { id: ${JSON.stringify(turnId)} } } });
    for (const frame of ${JSON.stringify(frames)}) send(frame);
    if (${finish}) {
      const result = request.params.outputSchema.properties.actions ? ${JSON.stringify(notification)} : ${JSON.stringify(accepted)};
      send({ method: 'item/completed', params: { threadId: ${JSON.stringify(threadId)}, turnId: ${JSON.stringify(turnId)}, item: { type: 'agentMessage', phase: 'final_answer', text: JSON.stringify(result) } } });
      send({ method: 'turn/completed', params: { threadId: ${JSON.stringify(threadId)}, turn: { id: ${JSON.stringify(turnId)}, status: 'completed' } } });
    }
  } else if (request.method === 'turn/interrupt') {
    send({ id: request.id, result: {} });
    send({ method: 'turn/completed', params: { threadId: ${JSON.stringify(threadId)}, turn: { id: ${JSON.stringify(turnId)}, status: 'interrupted' } } });
  }
}
`, { mode: 0o700 });
  return { root, executable, input: { projectRoot: root, event, context, registerProcess() {}, checkpoint() {} } };
}

test('Codex classification accepts compaction lifecycle for candidate and resumed notification turns', async t => {
  const f = fixture(t), sessions = [], assessor = createCodexAssessor({ executable: f.executable, killGraceMs: 10 });
  const trigger = { id: 'input-1', source: 'local', actor: { source: 'local', id: 'operator' }, human: true,
    addressed: 'direct', threads: [{ source: 'local', id: 'thread-1' }], at: '2026-01-01T00:00:00.000Z', text: 'Add one parser test' };
  const candidate = { evalId: 'eval-1', policyVersion: 'policy-1', strength: 'explicit', triggers: [trigger], tickets: [], thread: { key: 'local:thread-1', ref: trigger.threads[0] } };
  const input = { ...f.input, checkpoint: value => sessions.push(value) };
  assert.equal((await assessor.assess({ ...input, candidate, runId: 'candidate' })).kind, 'accept');
  assert.deepEqual(await assessor.handleEvent({ ...input, session: sessions[0], runId: 'notification' }), notification);
  assert.deepEqual(sessions[1], sessions[0]);
  const calls = readFileSync(join(f.root, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls, [{ method: 'thread/start' }, { method: 'thread/resume', threadId }]);
  for (const runId of ['candidate', 'notification']) {
    const frames = readFileSync(join(projectStateDirectory(f.root), 'runs', runId, 'app-server-events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(frames.filter(frame => frame.params?.item?.type === 'contextCompaction').map(frame => frame.method), ['item/started', 'item/completed']);
    assert.equal(readFileSync(join(projectStateDirectory(f.root), 'runs', runId, 'app-server-stderr.log'), 'utf8'), '');
  }
});

const invalidFrames = [
  ['wrong thread', { ...compaction('item/started'), params: { ...compaction('item/started').params, threadId: 'other-thread' } }, 'event-scope-mismatch'],
  ['wrong turn', { ...compaction('item/completed'), params: { ...compaction('item/completed').params, turnId: 'other-turn' } }, 'event-scope-mismatch'],
  ['request id', { ...compaction('item/started'), id: 71 }, 'unsupported-request'],
  ['execution item', { method: 'item/started', params: { threadId, turnId, item: { type: 'commandExecution', id: 'command-1' } } }, 'forbidden-capability'],
  ['tool request', { id: 72, method: 'item/tool/call', params: { threadId, turnId, tool: 'unavailable' } }, 'forbidden-capability'],
  ['approval request', { id: 73, method: 'item/commandExecution/requestApproval', params: { threadId, turnId } }, 'forbidden-capability'],
  ['unknown item', { method: 'item/completed', params: { threadId, turnId, item: { type: 'futureControl', id: 'unknown-1', text: 'private body must not enter diagnostics' } } }, 'unsupported-item'],
];

for (const [name, frame, reason] of invalidFrames) test(`Codex coordinator rejects ${name} with a bounded diagnostic`, async t => {
  const f = fixture(t, [frame]), assessor = createCodexAssessor({ executable: f.executable, killGraceMs: 10 });
  await assert.rejects(assessor.handleEvent({ ...f.input, runId: 'rejected' }), error => {
    assert.equal(error.code, 'CODEX_COORDINATOR_EVENT_REJECTED');
    assert.equal(error.diagnostic.reason, reason);
    assert.equal(coordinationFailure(error), 'inspection');
    assert.equal(assessmentFailure(error).retryable, false);
    if (reason !== 'forbidden-capability') assert.doesNotMatch(error.message, /attempted a tool/);
    return true;
  });
  const diagnostics = readFileSync(join(projectStateDirectory(f.root), 'runs/rejected/app-server-stderr.log'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(diagnostics, [{ type: 'coordinator-event-rejected', code: 'CODEX_COORDINATOR_EVENT_REJECTED', reason,
    method: frame.method, itemType: frame.params?.item?.type ?? null }]);
  assert.ok(!JSON.stringify(diagnostics).includes('private body'));
});

test('Compaction permission rejects malformed envelopes and requires a known active turn', () => {
  const valid = compaction('item/started');
  for (const frame of [
    { ...valid, method: 'item/tool/call' },
    { ...valid, jsonrpc: '1.0' },
    { ...valid, params: { ...valid.params, item: { type: 'contextCompaction' } } },
    ...[123, true].map(id => ({ ...valid, params: { ...valid.params, item: { ...valid.params.item, id } } })),
    { ...valid, params: { ...valid.params, item: { ...valid.params.item, tool: 'unavailable' } } },
    { ...valid, params: { ...valid.params, startedAtMs: 'invalid' } },
    { ...valid, params: { ...valid.params, item: { ...valid.params.item, completedAtMs: -1 } } },
  ]) assert.throws(() => assertCoordinatorEvent(frame, state), error => error.diagnostic.reason === 'invalid-control-item');
  assert.throws(() => assertCoordinatorEvent(valid, { threadId }), error => error.diagnostic.reason === 'event-scope-mismatch');
  assert.throws(() => assertCoordinatorEvent({ ...valid, id: null }, state), error => error.diagnostic.reason === 'unsupported-request');
  const minimal = { method: 'item/completed', params: { threadId, turnId, item: { type: 'contextCompaction', id: 'compact-1' } } };
  assert.doesNotThrow(() => assertCoordinatorEvent(minimal, state));
  for (const type of ['fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'collabAgentToolCall']) {
    assert.throws(() => assertCoordinatorEvent({ method: 'item/started', params: { threadId, turnId, item: { type } } }, state), error => error.diagnostic.reason === 'forbidden-capability');
  }
});

for (const [name, frame] of [
  ['unknown item', invalidFrames.at(-1)[1]],
  ['invalid compaction', { ...compaction('item/started'), params: { ...compaction('item/started').params, item: { type: 'contextCompaction', id: 123 } } }],
]) test(`Runtime keeps ${name} rejection inspection-only even with automatic retries enabled`, async t => {
  const f = fixture(t, [frame]), runtime = createProjectAgent({ projectRoot: f.root }).init();
  t.after(async () => { await runtime.stop(); runtime.close(); });
  runtime.configureCoordinator({ assessor: { driver: 'codex-app-server', executable: f.executable, killGraceMs: 10 },
    workflowMode: 'continuous', workRetry: { autoRetry: true, initialDelayMs: 10 } }, { expectedRevision: 0 });
  runtime.coordinate({ id: 'inspect-only', text: 'Report existing task status.' });
  await runtime.runNext();
  const failed = runtime.coordinationStatus().events.find(row => row.id === 'inspect-only');
  assert.equal(failed.status, 'failed'); assert.equal(failed.failureKind, 'inspection');
  assert.equal(failed.attempts, 1); assert.equal(failed.nextAt, null); assert.deepEqual(failed.receipts, []);
  assert.doesNotMatch(failed.error, /attempted a tool/);
  await runtime.runNext();
  assert.equal(runtime.coordinationStatus().events.find(row => row.id === failed.id).attempts, 1);
  assert.equal(readFileSync(join(f.root, 'calls.jsonl'), 'utf8').trim().split('\n').length, 1);
});

test('Compaction does not complete a coordinator turn or prevent cancellation and cleanup', async t => {
  const f = fixture(t, undefined, { finish: false }), controller = new AbortController(), owners = [];
  const driver = createCodexAppServerAssessmentDriver({ executable: f.executable, killGraceMs: 10,
    onEvent(frame) { if (frame.method === 'item/completed' && frame.params.item?.type === 'contextCompaction') controller.abort(); } });
  await assert.rejects(driver.run({ projectRoot: f.root, runId: 'cancelled', assessmentPrompt: 'Classify supplied facts.', assessmentSchema: { type: 'object', properties: {} },
    checkpoint() {}, registerProcess(pid) { owners.push(pid); }, signal: controller.signal }), /interrupted|cancelled/);
  assert.equal(owners.length, 2);
  for (const pid of owners) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
