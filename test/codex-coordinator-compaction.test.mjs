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
const state = { threadId, turnId };
const nativeProtocol = JSON.parse(readFileSync(new URL('./fixtures/codex-compaction-protocol.json', import.meta.url)));
const compaction = method => structuredClone(nativeProtocol.frames[method]);
const event = { id: 'result-1', kind: 'result', ticketId: 'ticket-1', text: 'The authorized task completed.' };
const context = { tickets: [{ id: 'ticket-1', scope: 'Existing authorized task', status: 'completed' }] };
const notification = { summary: 'Report the completed task', actions: [{ kind: 'notify', ticketId: 'ticket-1', text: 'The authorized task completed.' }] };
const routed={kind:'accept',triggerId:'original-route',ticketId:null,title:'Original request',reason:'Explicit authorized request',read:null};
const accepted = { kind: 'accept', reason: 'Explicit bounded request', title: 'Parser regression', scope: 'Add one parser test', ticketId: null, note: null, rules: [] };

// Check fixtures against the retained native schema branches, not the adapter's
// deliberately smaller consumption contract. Formats/descriptions are annotations.
function assertNativeShape(value, schema) {
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  assert.ok(types.some(type => type === 'null' ? value === null : type === 'integer' ? Number.isInteger(value)
    : type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value) : typeof value === type));
  if (schema.enum) assert.ok(schema.enum.includes(value));
  if (typeof value === 'number' && schema.minimum !== undefined) assert.ok(value >= schema.minimum);
  if (value !== null && typeof value === 'object') {
    for (const key of schema.required ?? []) assert.ok(Object.hasOwn(value, key), `Native schema requires ${key}`);
    for (const [key, child] of Object.entries(schema.properties ?? {})) if (Object.hasOwn(value, key)) assertNativeShape(value[key], child);
    if (schema.additionalProperties === false) assert.ok(Object.keys(value).every(key => Object.hasOwn(schema.properties, key)));
  }
}

test('Compaction fixtures retain the actual native start and completion schemas', () => {
  for (const schemas of Object.values(nativeProtocol.schemas)) for (const [method, schema] of Object.entries(schemas)) {
    for (const object of [schema, schema.properties.params, schema.properties.params.properties.item]) assert.notEqual(object.additionalProperties, false);
    assertNativeShape(compaction(method), schema);
  }
  const current = nativeProtocol.schemas['0.171.0-alpha.13.2']['item/completed'];
  assert.deepEqual(current.properties.params.properties.contentTokenCount.type, ['integer', 'null']);
  const completed = compaction('item/completed'); completed.params.contentTokenCount = 1234;
  assertNativeShape(completed, current);
  delete completed.params.completedAtMs;
  assert.throws(() => assertNativeShape(completed, current), /requires completedAtMs/);
});

function fixture(t, frames = [compaction('item/started'), compaction('item/completed')], { finish = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'codex-compaction-')), executable = join(root, 'codex.mjs');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(executable, `#!/usr/bin/env node
${fakeCodexIsolationPrelude({ appServer: true })}
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = value => console.log(JSON.stringify(value));
let isolationProbe = false;
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if(request.method === 'initialize') isolationProbe = request.params.clientInfo.name === 'js-superagent-isolation';
  if(isolationProbe){if(request.method === 'initialize')send({id:request.id,result:{}});else if(request.method === 'config/read')send({id:request.id,result:__isolationConfig()});continue;}
  appendFileSync(${JSON.stringify(join(root, 'transport.jsonl'))}, JSON.stringify(request) + '\\n');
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
      const result = request.params.outputSchema.properties.kind?.enum?.includes('defer') ? ${JSON.stringify(routed)} : request.params.outputSchema.properties.actions ? ${JSON.stringify(notification)} : ${JSON.stringify(accepted)};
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

test('Native completion telemetry and future metadata cannot execute tools or replace the structured result', async t => {
  const completed = compaction('item/completed');
  completed.trace = { extension: 'future' };
  completed.params.contentTokenCount = 1234;
  completed.params.telemetry = { duration: 1.5, labels: ['native', 'future'] };
  completed.params.result = { summary: 'Untrusted metadata', actions: [{ kind: 'request', text: 'Invented work' }] };
  completed.params.item.id = 'opaque/compaction α#1';
  completed.params.item.tool = { method: 'item/tool/call', id: 999, name: 'unavailable', arguments: {} };
  completed.params.item.phase = 'final_answer'; completed.params.item.text = 'not a classification result';
  assertNativeShape(completed, nativeProtocol.schemas['0.171.0-alpha.13.2']['item/completed']);
  const f = fixture(t, [compaction('item/started'), completed]);
  const assessor = createCodexAssessor({ executable: f.executable, killGraceMs: 10 });
  assert.deepEqual(await assessor.handleEvent({ ...f.input, runId: 'metadata' }), notification);
  const requests = readFileSync(join(f.root, 'transport.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(requests.map(request => request.method), ['initialize', 'initialized', 'config/read', 'thread/start', 'turn/start']);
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
    { ...valid, params: { ...valid.params, item: { type: 'contextCompaction' } } },
    ...[123, true].map(id => ({ ...valid, params: { ...valid.params, item: { ...valid.params.item, id } } })),
    ...['threadId', 'turnId'].flatMap(key => [undefined, 123, null].map(value => ({ ...valid, params: { ...valid.params, [key]: value } }))),
  ]) assert.throws(() => assertCoordinatorEvent(frame, state), error => error.diagnostic.reason === 'invalid-control-item');
  assert.throws(() => assertCoordinatorEvent(valid, { threadId }), error => error.diagnostic.reason === 'event-scope-mismatch');
  assert.throws(() => assertCoordinatorEvent({ ...valid, id: null }, state), error => error.diagnostic.reason === 'unsupported-request');
  const minimal = { method: 'item/completed', params: { threadId, turnId, item: { type: 'contextCompaction', id: 'compact-1' } } };
  assert.doesNotThrow(() => assertCoordinatorEvent(minimal, state));
  for (const id of ['', 'opaque/id α#1', 'id'.repeat(200)]) assert.doesNotThrow(() => assertCoordinatorEvent({ ...minimal, params: { ...minimal.params, item: { ...minimal.params.item, id } } }, state));
  const nativeScope = { threadId, turnId: 'opaque/turn α#1' };
  assert.doesNotThrow(() => assertCoordinatorEvent({ ...minimal, params: { ...minimal.params, ...nativeScope } }, nativeScope));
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

test('Codex explicit routing uses its strict schema and fresh read-only native thread',async t=>{
 const f=fixture(t),assessor=createCodexAssessor({executable:f.executable,killGraceMs:10,timeoutMs:5000});
 const result=await assessor.routeExplicit({...f.input,intent:{kind:'operator',eventId:'e',triggerIds:['original-route'],text:'Original request'},context:{version:1},runId:'explicit-route',session:{driver:'codex-app-server',id:threadId},signal:new AbortController().signal});
 assert.deepEqual(result,routed);assert.equal(assessor.explicitRoutingVersion,1);
 const calls=readFileSync(join(f.root,'calls.jsonl'),'utf8').trim().split('\n').map(JSON.parse);assert.deepEqual(calls,[{method:'thread/start'}]);
});
