import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { openProjectObserver, projectObserverCapabilities } from '../src/index.mjs';
import { initializeProjectConfig } from '../src/config.mjs';
import { ensureProjectIdentity } from '../src/project-identity.mjs';
import { projectStateDirectory } from '../src/state-paths.mjs';
import { Store } from '../src/store.mjs';
import { publishHostFacts } from '../src/runtime/host-facts.mjs';
import { prepareWorkspace } from '../src/workspaces.mjs';

const reference = { producer: 'scheduler', taskId: 'alpha', runId: 'one', kind: 'report' };
const fact = { scope: 'project', producer: 'scheduler', key: 'alpha', sourceVersion: 'v1', observedAt: '2026-11-29T00:00:00.000Z', facts: { status: 'queued' } };
function temporary(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'project-observer-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function fixture(t) {
  const root = temporary(t), config = initializeProjectConfig(root), identity = ensureProjectIdentity(root, config.projectId);
  const directory = projectStateDirectory(root), path = join(directory, 'state.sqlite'), store = new Store(path);
  let writerClosed = false;
  const closeWriter = () => { if (!writerClosed) { writerClosed = true; store.close(); } };
  store.db.exec('PRAGMA user_version = 15');
  store.setMeta('instance:identity', { instanceId: identity.instanceId, stateId: identity.stateId });
  t.after(() => { closeWriter(); fs.rmSync(directory, { recursive: true, force: true }); });
  function ticket(id = 'one', ref = reference) {
    const domainId = `domain-${id}`, assignmentId = `assignment-${id}`, at = '2026-11-29T00:00:00.000Z';
    store.atomic(() => {
      store.setMeta(`ticket:${id}`, { id, projectId: config.projectId, domainId, initialDomainId: domainId,
        hostReference: ref, hostReferenceDomainId: domainId, hostReferenceAssignmentId: assignmentId,
        createdAt: at, updatedAt: at, messages: [], reports: [], policyStatus: { status: 'ready' } });
      store.setMeta(`public:${domainId}`, id);
      store.tickets.save({ id: domainId, createdAt: at, assignments: [{ id: assignmentId, report: null }], mandate: { scope: 'Read a report' } });
    });
    return id;
  }
  function observer() { const value = openProjectObserver({ projectRoot: root }); t.after(() => value.close()); return value; }
  return { root, config, identity, directory, path, store, closeWriter, ticket, observer };
}
function mockWatch(t) {
  const registrations = [];
  const mock = t.mock.method(fs, 'watch', (target, listener) => {
    const emitter = new EventEmitter(); emitter.closed = false;
    emitter.close = () => { emitter.closed = true; };
    registrations.push({ target, emitter, listener }); return emitter;
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  return registrations;
}

test('observer opens existing state only and does not create configuration or database', t => {
  const root = temporary(t), directory = projectStateDirectory(root);
  assert.deepEqual(projectObserverCapabilities(), { version: 1 });
  assert.throws(() => openProjectObserver({ projectRoot: root }), { code: 'PROJECT_STATE_MISSING' });
  assert.equal(fs.existsSync(directory), false);
  const f = fixture(t); f.closeWriter(); fs.unlinkSync(f.path);
  assert.throws(() => openProjectObserver({ projectRoot: f.root }), { code: 'PROJECT_STATE_MISSING' });
  assert.equal(fs.existsSync(f.path), false);
});

test('observer queries and close have no application writes or settings initialization', t => {
  const f = fixture(t); f.ticket();
  const before = f.store.db.prepare('PRAGMA data_version').get().data_version;
  const observer = f.observer(), first = observer.readTicket('one');
  for (let i = 0; i < 3; i++) {
    assert.equal(observer.readTicket('one').status, 'queued');
    assert.deepEqual(observer.listJobs('one'), []);
    assert.deepEqual(observer.inspectWorkspace('one'), { workspace: null, changes: [] });
    assert.deepEqual(observer.listHostFacts(), []);
    assert.equal(observer.materialCapabilities().version, 1);
    assert.equal(observer.hostFactsCapabilities().version, 1);
    assert.equal(observer.previewHostFacts(fact).status, 'would-store');
  }
  first.answers.push({ fake: true }); assert.deepEqual(observer.readTicket('one').answers, []);
  assert.equal(f.store.getMeta('prompts:revision:0'), undefined);
  observer.close(); observer.close();
  assert.equal(f.store.db.prepare('PRAGMA data_version').get().data_version, before);
  assert.throws(() => observer.readTicket('one'), { code: 'OBSERVER_CLOSED' });
  assert.equal('submit' in observer, false); assert.equal('publishHostFacts' in observer, false);
});

test('observer refuses legacy, unbound and conflicting existing state without repair', t => {
  for (const change of ['legacy', 'unbound', 'configuration']) {
    const f = fixture(t);
    if (change === 'legacy') f.store.db.exec('PRAGMA user_version = 13');
    if (change === 'unbound') f.store.deleteMeta('instance:identity');
    if (change === 'configuration') fs.writeFileSync(join(f.directory, 'config.json'), JSON.stringify({ ...f.config, projectId: 'another-project' }));
    const before = f.store.db.prepare('PRAGMA data_version').get().data_version;
    assert.throws(() => openProjectObserver({ projectRoot: f.root }), { code: change === 'legacy' ? 'PROJECT_STATE_UNSUPPORTED' : 'PROJECT_IDENTITY_CONFLICT' });
    assert.equal(f.store.db.prepare('PRAGMA data_version').get().data_version, before);
  }
});

test('readTicket keeps current status, report and original host binding separate', t => {
  const f = fixture(t); f.ticket(); const observer = f.observer();
  const domain = f.store.tickets.get('domain-one');
  domain.assignments[0].report = { state: 'waiting', summary: 'Earlier report' };
  f.store.tickets.save(domain);
  assert.equal(observer.readTicket('one').status, 'waiting');
  f.store.setMeta('execution:0', { publicId: 'one', assignmentId: 'assignment-one' });
  assert.equal(observer.readTicket('one').status, 'running');
  f.store.deleteMeta('execution:0');
  domain.assignments.push({ id: 'assignment-two', report: { state: 'ready', summary: 'Done' } });
  f.store.tickets.save(domain);
  f.store.setMeta('attention-answer:a', { ticketId: 'one', at: '2026-11-29T00:00:01.000Z', text: 'Accepted' });
  f.store.setMeta('attention-snapshot:a', { ticketId: 'one', at: '2026-11-29T00:00:01.000Z', files: [] });
  const current = observer.readTicket('one');
  assert.equal(current.status, 'completed'); assert.equal(current.report.summary, 'Done');
  assert.equal(current.assignmentId, 'assignment-two'); assert.equal(current.hostReferenceAssignmentId, 'assignment-one');
  assert.equal(current.initialAssignmentId, 'assignment-one'); assert.equal(current.answers.length, 1); assert.equal(current.attentionSnapshots.length, 1);
  domain.ended = { by: 'human' }; f.store.tickets.save(domain);
  assert.equal(observer.readTicket('one').status, 'cancelled');
});

test('ticket queries hold a short coherent read snapshot across a concurrent commit', t => {
  const f = fixture(t); f.ticket(); const observer = f.observer();
  const original = Store.prototype.getMeta; let committed = false;
  t.mock.method(Store.prototype, 'getMeta', function (key) {
    const result = original.call(this, key);
    if (this.readOnly && key === 'ticket:one' && !committed) {
      committed = true;
      f.store.atomic(() => {
        const domain = f.store.tickets.get('domain-one'); domain.assignments.push({ id: 'new-assignment', report: { state: 'ready', summary: 'New' } }); f.store.tickets.save(domain);
        f.store.setMeta('attention-answer:new', { ticketId: 'one', at: '2026-11-29T00:00:01.000Z', text: 'New' });
      });
    }
    return result;
  });
  const first = observer.readTicket('one');
  assert.equal(first.assignmentId, 'assignment-one'); assert.deepEqual(first.answers, []);
  const second = observer.readTicket('one');
  assert.equal(second.assignmentId, 'new-assignment'); assert.equal(second.answers.length, 1);
});

test('workspace and job observations preserve material evidence without initializing a runtime', t => {
  const f = fixture(t); f.ticket(); fs.writeFileSync(join(f.root, 'note.txt'), 'before');
  const workspace = prepareWorkspace({ projectRoot: f.root, ticketId: 'one', config: { mode: 'copy' }, persist(value) {
    const meta = f.store.getMeta('ticket:one'); meta.workspace = value; f.store.setMeta('ticket:one', meta);
  } });
  const meta = f.store.getMeta('ticket:one');
  meta.materialBinding = { version: 1, digest: 'fixture' }; meta.materialObservations = [{ source: 'fixture' }];
  meta.workspacePreparation = { id: 'preparation', status: 'ready' }; meta.sessionHistory = [{ kind: 'material-preparation', id: 'preparation', workspace }];
  f.store.setMeta('ticket:one', meta);
  f.store.setMeta('managed-job:job', { id: 'job', parent: { ticketId: 'one', assignmentId: 'assignment-one' }, status: 'completed' });
  const observer = f.observer(), before = f.store.db.prepare('PRAGMA data_version').get().data_version;
  fs.writeFileSync(join(workspace.path, 'note.txt'), 'after');
  assert.deepEqual(observer.inspectWorkspace('one').changes, [{ path: 'note.txt', status: 'modified' }]);
  const view = observer.readTicket('one');
  assert.equal(view.workspace.provisionId, workspace.provisionId); assert.deepEqual(view.materialBinding, meta.materialBinding);
  assert.deepEqual(view.materialObservations, meta.materialObservations); assert.equal(view.workspaceHistory[0].preparationId, 'preparation');
  assert.equal(observer.listJobs('one')[0].status, 'completed');
  assert.equal(f.store.db.prepare('PRAGMA data_version').get().data_version, before);
});

test('batch reference lookup scans metadata once and preserves absent and ambiguous matches', t => {
  const f = fixture(t); f.ticket('one'); f.ticket('two'); f.ticket('unrelated', { ...reference, runId: 'elsewhere' });
  const observer = f.observer(), original = Store.prototype.listMeta; let scans = 0;
  t.mock.method(Store.prototype, 'listMeta', function (prefix) { if (this.readOnly && prefix === 'ticket:') scans++; return original.call(this, prefix); });
  const result = observer.findTicketsByHostReferences([reference, { ...reference, runId: 'missing' }, reference]);
  assert.equal(scans, 1); assert.deepEqual(result.map(row => row.matches.map(match => match.id)), [['one', 'two'], [], ['one', 'two']]);
  result[0].matches.length = 0; assert.equal(result[2].matches.length, 2);
  assert.throws(() => observer.findTicketsByHostReferences([{}]));
});

test('host fact preview shares semantic validation and never writes', t => {
  const f = fixture(t); f.ticket(); const observer = f.observer();
  const first = publishHostFacts(f.store, fact, { projectId: f.config.projectId, now: () => '2026-11-29T00:00:01.000Z' });
  const before = f.store.db.prepare('PRAGMA data_version').get().data_version;
  assert.deepEqual(observer.previewHostFacts({ ...fact, observedAt: '2026-11-29T00:00:02.000Z' }), { status: 'unchanged', record: first.record });
  assert.equal(observer.previewHostFacts({ ...fact, sourceVersion: 'old', observedAt: '2026-11-28T00:00:00.000Z' }).status, 'stale');
  assert.throws(() => observer.previewHostFacts({ ...fact, facts: { status: 'other' } }), { code: 'HOST_FACTS_CONFLICT' });
  assert.equal(observer.previewHostFacts({ ...fact, scope: 'ticket', ticketId: 'one', domainId: 'domain-one' }).status, 'would-store');
  assert.throws(() => observer.previewHostFacts({ ...fact, scope: 'ticket', ticketId: 'one', domainId: 'domain-one', assignmentId: 'wrong' }), { code: 'HOST_DOMAIN_CHANGED' });
  assert.equal(observer.listHostFacts().length, 1);
  assert.equal(f.store.db.prepare('PRAGMA data_version').get().data_version, before);
});

test('notification configuration returns safe facts and refreshes configuration', t => {
  const f = fixture(t), observer = f.observer(), file = join(f.directory, 'config.json');
  assert.deepEqual(observer.readNotificationConfiguration(), { feishu: { enabled: false, operatorConfigured: false }, coordinator: { assessorConfigured: false, workflowMode: 'candidates' } });
  fs.writeFileSync(file, JSON.stringify({ ...f.config, feishu: { enabled: true, appId: 'cli_fixture', appSecretEnv: 'PRIVATE_SECRET', botOpenId: 'ou_bot', tenantKey: 'fixture', chats: [{ chatId: 'oc_private', type: 'p2p', mode: 'all' }], operator: { openId: 'ou_private' } } }));
  f.store.setMeta('coordinator:settings', { assessor: { driver: 'codex-app-server' }, workflowMode: 'continuous' });
  const view = observer.readNotificationConfiguration();
  assert.deepEqual(view, { feishu: { enabled: true, operatorConfigured: true }, coordinator: { assessorConfigured: true, workflowMode: 'continuous' } });
  assert.equal(JSON.stringify(view).includes('private'), false); assert.equal(JSON.stringify(view).includes('PRIVATE'), false);
});

test('periodic reads find cross-process commits even when every native hint is suppressed', t => {
  const registrations = mockWatch(t), f = fixture(t); f.ticket(); const observer = f.observer();
  let calls = 0; observer.watchChanges(() => { calls++; });
  execFileSync(process.execPath, ['--input-type=module', '-e', `import {DatabaseSync} from 'node:sqlite';
    const db=new DatabaseSync(${JSON.stringify(f.path)});const row=db.prepare('SELECT data FROM domain_tickets WHERE id=?').get('domain-one');
    const ticket=JSON.parse(row.data);ticket.assignments[0].report={state:'ready',summary:'External commit'};
    db.prepare('UPDATE domain_tickets SET data=? WHERE id=?').run(JSON.stringify(ticket),'domain-one');db.close();`], { encoding: 'utf8' });
  assert.equal(calls, 0); assert.equal(registrations.filter(r => r.target === f.directory).length, 1);
  assert.equal(observer.readTicket('one').report.summary, 'External commit');
  f.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  assert.equal(observer.readTicket('one').status, 'completed');
});

test('silent main database replacement invalidates the reader before returning stale data', t => {
  const registrations = mockWatch(t), f = fixture(t); f.ticket(); const observer = f.observer();
  observer.watchChanges(() => assert.fail('No invalidation was delivered'));
  f.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); f.closeWriter();
  fs.copyFileSync(f.path, `${f.path}.replacement`); fs.renameSync(`${f.path}.replacement`, f.path);
  assert.throws(() => observer.readTicket('one'), { code: 'WATCH_REOPEN_REQUIRED' });
  assert.equal(registrations.every(r => r.emitter.closed), true);
  assert.throws(() => observer.assertCurrent(), { code: 'WATCH_REOPEN_REQUIRED' });
  observer.close();
  const replacement = f.observer(); assert.equal(replacement.readTicket('one').status, 'queued');
});

test('opening catches database replacement between the initial stat and the opened connection', t => {
  const f = fixture(t); f.ticket(); f.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); f.closeWriter();
  fs.copyFileSync(f.path, `${f.path}.replacement`);
  const original = fs.lstatSync; let reads = 0;
  const mock = t.mock.method(fs, 'lstatSync', (path, ...args) => {
    if (path === f.path && ++reads === 2) fs.renameSync(`${f.path}.replacement`, f.path);
    return original(path, ...args);
  });
  syncBuiltinESMExports();
  try { assert.throws(() => openProjectObserver({ projectRoot: f.root }), { code: 'WATCH_REOPEN_REQUIRED' }); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(f.observer().readTicket('one').status, 'queued');
});

test('missing or changed identity is not recovered by an observer', t => {
  for (const change of ['missing', 'instance', 'database', 'schema']) {
    const f = fixture(t); f.ticket(); const observer = f.observer();
    if (change === 'missing') fs.unlinkSync(f.path);
    if (change === 'instance') fs.writeFileSync(join(f.directory, 'instance.json'), JSON.stringify({ ...f.identity, stateId: 'other' }));
    if (change === 'database') f.store.setMeta('instance:identity', { instanceId: f.identity.instanceId, stateId: 'other' });
    if (change === 'schema') f.store.db.exec('PRAGMA user_version = 19');
    assert.throws(() => observer.assertCurrent(), { code: 'WATCH_REOPEN_REQUIRED' });
    if (change === 'missing') assert.equal(fs.existsSync(f.path), false);
  }
});

test('observer rejects identity changes during a read, including after the SQLite snapshot', t => {
  const f = fixture(t); f.ticket(); const observer = f.observer(), original = Store.prototype.getMeta;
  let changed = false;
  t.mock.method(Store.prototype, 'getMeta', function (key) {
    const result = original.call(this, key);
    if (this.readOnly && key === 'ticket:one' && !changed) {
      changed = true; fs.writeFileSync(join(f.directory, 'instance.json'), JSON.stringify({ ...f.identity, stateId: 'changed-mid-read' }));
    }
    return result;
  });
  assert.throws(() => observer.readTicket('one'), { code: 'WATCH_REOPEN_REQUIRED' });
});

test('watch errors remain explicit and closing cancels queued callbacks', async t => {
  const registrations = mockWatch(t), f = fixture(t); f.ticket(); const observer = f.observer();
  const errors = []; let calls = 0;
  const dirWatchers = () => registrations.filter(r => r.target === f.directory);
  observer.watchChanges(() => { calls++; }, { onError: error => errors.push(error.code) });
  dirWatchers()[0].emitter.emit('error', new Error('Lost native watcher'));
  assert.deepEqual(errors, ['WATCH_FAILED']); assert.equal(registrations.every(r => r.emitter.closed), true);
  assert.equal(observer.readTicket('one').status, 'queued');
  observer.watchChanges(() => { calls++; });
  dirWatchers()[1].listener('change', 'state.sqlite-wal'); observer.close();
  await delay(40); assert.equal(calls, 0); assert.equal(registrations.every(r => r.emitter.closed), true);
});

test('schema 16 explicit-routing state remains readable and host-reference reconciliation is read-only',t=>{
 const f=fixture(t);f.ticket();const observer=f.observer();f.store.db.exec('PRAGMA user_version=16');
 const before=f.store.db.prepare('PRAGMA data_version').get().data_version;
 assert.equal(observer.readTicket('one').status,'queued');assert.equal(observer.findTicketsByHostReferences([reference])[0].matches[0].id,'one');
 assert.equal(observer.previewHostFacts(fact).status,'would-store');assert.equal(f.store.db.prepare('PRAGMA data_version').get().data_version,before);
 const reopened=f.observer();assert.equal(reopened.readTicket('one').status,'queued');
 f.store.db.exec('PRAGMA user_version=19');assert.throws(()=>reopened.readTicket('one'),{code:'WATCH_REOPEN_REQUIRED'});assert.throws(()=>f.observer(),/newer|schema|version/);
});


test('job settings observation stays detached and read-only across the phased schema', t => {
 const f=fixture(t);
 const settings={revision:4,settings:{paths:['example.txt'],profiles:{},limits:{maxPreviewTtlMs:60000}},at:'2026-01-01T00:00:00.000Z'};
 f.store.setMeta('jobs:settings',settings);
 f.store.db.exec('PRAGMA user_version=17');
 const observer=f.observer();
 const before=f.store.db.prepare('SELECT data FROM kv WHERE key=?').get('jobs:settings').data;
 const snapshot=observer.readJobsSettings();snapshot.settings.paths.push('untrusted');
 assert.deepEqual(observer.readJobsSettings(),settings);
 assert.equal(f.store.db.prepare('SELECT data FROM kv WHERE key=?').get('jobs:settings').data,before);
 assert.equal(f.store.db.prepare('PRAGMA user_version').get().user_version,17);
 observer.close();assert.throws(()=>observer.readJobsSettings(),{code:'OBSERVER_CLOSED'});
});
