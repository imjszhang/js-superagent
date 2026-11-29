import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.mjs';

function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'superagent-store-query-'));
  const path = join(root, 'state.sqlite');
  const stores = [];
  t.after(() => { for (const store of stores.reverse()) store.close(); rmSync(root, { recursive: true, force: true }); });
  return { path, open(overrides = {}) { const store = new Store(path, { ...options, ...overrides }); stores.push(store); return store; } };
}

test('active and open queries retain optional JSON values, insertion order and isolated snapshots', t => {
  const store = fixture(t).open();
  const optional = [undefined, null, false, 0, -0, '', '0', 'false', true, 1, [], {}, { at: '2026-11-29' }];
  store.atomic(() => {
    for (const [index, value] of optional.entries()) {
      store.threads.save({ key: `thread-${index}`, pending: [], evaluating: value });
      store.tickets.save({ id: `ticket-${index}`, undelivered: [], assignments: [], ended: value });
    }
    store.threads.save({ key: 'pending-thread', pending: ['input'] });
    for (const [id, assignments, undelivered] of [
      ['pending', [{ state: 'pending' }], []],
      ['running', [{ state: 'running' }], []],
      ['completed', [{ state: 'running' }, { state: 'completed' }], []],
      ['missing-state', [{}], []],
      ['null-assignment', [null], []],
      ['null-state', [{ state: null }], []],
      ['false-state', [{ state: false }], []],
      ['human-input', [{ state: 'completed' }], ['input']],
    ]) store.tickets.save({ id, assignments, undelivered });
  });
  // Updates must not change the insertion-order contract.
  store.threads.save(store.threads.get('thread-0'));
  store.tickets.save(store.tickets.get('ticket-0'));
  assert.deepEqual(store.threads.active(), store.threads.list().filter(value => value.pending.length > 0 || value.evaluating !== undefined));
  assert.deepEqual(store.tickets.open(), store.tickets.list().filter(value => !value.ended));
  assert.deepEqual(store.tickets.active(), store.tickets.list().filter(value => value.undelivered.length > 0 || ['pending', 'running'].includes(value.assignments.at(-1)?.state ?? '')));
  store.threads.active().at(-1).pending.push('not-saved');
  store.tickets.active()[0].undelivered.push('not-saved');
  store.tickets.open()[0].ended = { at: 'not-saved' };
  assert.deepEqual(store.threads.get('pending-thread').pending, ['input']);
  assert.deepEqual(store.tickets.get('human-input').undelivered, ['input']);
  assert.equal(store.tickets.get('human-input').ended, undefined);
});

test('decision queries preserve strict thread matching and original order', t => {
  const store = fixture(t).open();
  const values = ['local:thread', 'local:THREAD', 'other', null, undefined, 0, '0', false];
  store.atomic(() => {
    for (const [index, threadKey] of values.entries()) store.decisions.save({ id: `d-${index}`, threadKey, detail: { index } });
    store.decisions.save({ id: 'last', threadKey: 'local:thread', detail: { index: values.length } });
  });
  const all = store.db.prepare('SELECT data FROM domain_decisions ORDER BY rowid').all().map(row => JSON.parse(row.data));
  for (const key of values) assert.deepEqual(store.decisions.byThread(key), all.filter(value => value.threadKey === key));
  store.decisions.byThread('local:thread')[0].detail.index = -1;
  assert.equal(store.decisions.get('d-0').detail.index, 0);
});

test('metadata prefix ranges remain literal and case-sensitive for Unicode, NUL and maximum code points', t => {
  const store = fixture(t).open();
  const keys = ['ticket:one', 'Ticket:one', 'ticket%:one', 'ticket_:one', 'ticket\\:one',
    '中文:one', '中文:two', '中午', 'é:one', 'e\u0301:one', '🙂:one', '🙃:two',
    '\0nul', '\0next', 'a\0tail', 'a\0z', 'a\u0001tail', '\ud7ff:last', '\ue000:first',
    '\u{10ffff}', '\u{10ffff}:one', '\u{10ffff}\u{10ffff}', '\u{10ffff}\u{10ffff}:one'];
  store.atomic(() => { for (const [index, key] of keys.entries()) store.setMeta(key, { index }); });
  store.setMeta('ticket:one', { index: 100 });
  const all = store.listMeta();
  for (const prefix of ['', 'ticket', 'Ticket', 'ticket%', 'ticket_', 'ticket\\', '中文', 'é', 'e\u0301',
    '🙂', '\ud83d', '\0', 'a\0', '\ud7ff', '\u{10ffff}', '\u{10ffff}\u{10ffff}', 'missing']) {
    assert.deepEqual(store.listMeta(prefix), all.filter(row => row.key.startsWith(prefix)), JSON.stringify(prefix));
  }
  store.listMeta('ticket:')[0].value.index = -1;
  assert.equal(store.getMeta('ticket:one').index, 100);
});

test('read-only stores query older databases without creating the new indexes or changing schema', t => {
  const f = fixture(t), writer = f.open();
  writer.tickets.save({ id: 'pending', assignments: [{ state: 'pending' }], undelivered: [] });
  writer.threads.save({ key: 'thread', pending: ['input'] });
  writer.decisions.save({ id: 'decision', threadKey: 'thread' });
  writer.setMeta('prefix:value', true);
  for (const name of ['effects_ready', 'effects_claimed', 'domain_threads_active', 'domain_tickets_open', 'domain_tickets_active', 'domain_decisions_thread']) {
    writer.db.exec(`DROP INDEX ${name}`);
  }
  writer.db.exec('PRAGMA user_version=15; PRAGMA wal_checkpoint(TRUNCATE)');
  const before = readFileSync(f.path);
  const schema = writer.db.prepare('SELECT type, name, sql FROM sqlite_schema ORDER BY name').all();
  const reader = f.open({ readOnly: true, beforeWrite: () => { throw new Error('read-only query attempted write'); } });
  assert.equal(reader.tickets.open()[0].id, 'pending');
  assert.equal(reader.tickets.active()[0].id, 'pending');
  assert.equal(reader.threads.active()[0].key, 'thread');
  assert.equal(reader.decisions.byThread('thread')[0].id, 'decision');
  assert.deepEqual(reader.listMeta('prefix:'), [{ key: 'prefix:value', value: true }]);
  assert.deepEqual(reader.db.prepare('SELECT type, name, sql FROM sqlite_schema ORDER BY name').all(), schema);
  assert.equal(reader.db.prepare('PRAGMA user_version').get().user_version, 15);
  assert.deepEqual(readFileSync(f.path), before);
});

test('afterCommit preserves nested ordering and runs only after the outer commit is visible', t => {
  const f = fixture(t), store = f.open(), observer = f.open(), calls = [];
  const record = name => {
    assert.equal(store.inTransaction, false);
    assert.equal(observer.getMeta('saved'), true);
    calls.push(name);
  };
  const result = store.atomic(() => {
    store.setMeta('saved', true);
    store.afterCommit(() => record('outer-before'));
    store.atomic(() => { store.afterCommit(() => record('inner')); });
    assert.deepEqual(calls, []);
    store.afterCommit(() => record('outer-after'));
    return 'committed';
  });
  assert.equal(result, 'committed');
  assert.deepEqual(calls, ['outer-before', 'inner', 'outer-after']);
  store.afterCommit(() => record('immediate'));
  assert.equal(calls.at(-1), 'immediate');
  assert.throws(() => store.afterCommit(null), /must be a function/);
});

test('afterCommit drops rolled-back callbacks, including successful savepoints in a failed outer transaction', t => {
  const store = fixture(t).open(), calls = [];
  assert.throws(() => store.atomic(() => {
    store.afterCommit(() => calls.push('outer-rolled-back'));
    store.atomic(() => store.afterCommit(() => calls.push('inner-also-rolled-back')));
    throw new Error('outer failure');
  }), /outer failure/);
  assert.deepEqual(calls, []);
  store.atomic(() => {
    store.afterCommit(() => calls.push('before'));
    assert.throws(() => store.atomic(() => {
      store.afterCommit(() => calls.push('rolled-back-savepoint'));
      throw new Error('inner failure');
    }), /inner failure/);
    store.afterCommit(() => calls.push('after'));
  });
  assert.deepEqual(calls, ['before', 'after']);
  assert.equal(store.inTransaction, false);
});

test('afterCommit failures cannot undo committed work or stop later callbacks', async t => {
  const errors = [], store = fixture(t, { onAfterCommitError: error => errors.push(error.message) }).open();
  const calls = [];
  assert.equal(store.atomic(() => {
    store.setMeta('saved', true);
    store.afterCommit(() => { throw new Error('sync notification failed'); });
    store.afterCommit(async () => { throw new Error('async notification failed'); });
    store.afterCommit(() => {
      calls.push('continued');
      store.atomic(() => store.setMeta('callback-write', true));
    });
    return 'saved';
  }), 'saved');
  await Promise.resolve();
  assert.deepEqual(errors, ['sync notification failed', 'async notification failed']);
  assert.deepEqual(calls, ['continued']);
  assert.equal(store.getMeta('saved'), true);
  assert.equal(store.getMeta('callback-write'), true);
  assert.equal(store.inTransaction, false);
});

test('afterCommit error reporters cannot turn successful commits into failures', async t => {
  const warnings = [], originalWarn = process.emitWarning;
  process.emitWarning = message => warnings.push(message);
  t.after(() => { process.emitWarning = originalWarn; });
  const store = fixture(t, { onAfterCommitError: () => { throw new Error('reporter failed'); } }).open();
  store.atomic(() => {
    store.setMeta('saved', true);
    store.afterCommit(() => { throw new Error('notification failed'); });
  });
  assert.equal(store.getMeta('saved'), true);
  assert.deepEqual(warnings, ['reporter failed']);
  store.onAfterCommitError = async () => { throw new Error('async reporter failed'); };
  store.afterCommit(() => { throw new Error('another notification failure'); });
  await Promise.resolve();
  assert.deepEqual(warnings, ['reporter failed', 'async reporter failed']);
});
