import { assertDatabaseAvailable } from './database-maintenance.mjs';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, linkSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { inspectRuntimeOwner } from './runtime-owner.mjs';

// Keep these predicates identical in the expression indexes and repository queries.
// An explicit JSON null is still an evaluating value; only a missing property is
// undefined. ended, on the other hand, uses JavaScript's falsy-value semantics.
const THREAD_ACTIVE = "json_array_length(data, '$.pending') > 0 OR json_type(data, '$.evaluating') IS NOT NULL";
const TICKET_OPEN = "json_type(data, '$.ended') IS NULL OR json_type(data, '$.ended') = 'null' OR json_extract(data, '$.ended') IN (0, '')";
const TICKET_ACTIVE = "json_array_length(data, '$.undelivered') > 0 OR json_extract(data, '$.assignments[#-1].state') IN ('pending', 'running')";

function prefixUpperBound(prefix) {
  const points = Array.from(prefix);
  for (let index = points.length - 1; index >= 0; index--) {
    const point = points[index].codePointAt(0);
    if (point < 0x10ffff) return points.slice(0, index).join('') + String.fromCodePoint(point === 0xd7ff ? 0xe000 : point + 1);
  }
  return null;
}

function validateBackup(path) {
  let backup;
  try {
    backup = new DatabaseSync(path, { readOnly: true });
    const checks = backup.prepare('PRAGMA quick_check').all();
    if (!checks.length || checks.some(row => row.quick_check !== 'ok')) throw new Error('SQLite integrity check failed');
    if (Number(backup.prepare('PRAGMA user_version').get().user_version) !== 1) throw new Error('Expected schema version 1');
    backup.prepare('SELECT id, data FROM tickets LIMIT 1').all();
  } catch (error) {
    throw new Error(`Invalid v1 migration backup: ${path}`, { cause: error });
  } finally { backup?.close(); }
}
function backupLegacy(db, path) {
  const final = `${path}.v1-backup`;
  if (existsSync(final)) { validateBackup(final); return; }
  const temporary = `${final}.${randomUUID()}.tmp`;
  try {
    db.prepare('VACUUM INTO ?').run(temporary);
    validateBackup(temporary);
    // Publish only a complete snapshot, without replacing a backup from another process.
    try { linkSync(temporary, final); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    validateBackup(final);
  } finally {
    try { unlinkSync(temporary); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

export const CURRENT_SCHEMA_VERSION = 18;
export const CURRENT_MINIMUM_VERSION = '0.18.0-alpha.0';

/** SQLite repositories and shared transaction boundary for domain state and effects. */
export class Store {
  #depth = 0;
  #savepoint = 0;
  #commitCallbacks = [];
  constructor(path, { beforeWrite, readOnly = false, onAfterCommitError, initialIdentity } = {}) {
    if (onAfterCommitError !== undefined && typeof onAfterCommitError !== 'function') throw new TypeError('onAfterCommitError must be a function');
    this.path = path; this.beforeWrite = beforeWrite; this.readOnly = readOnly; this.onAfterCommitError = onAfterCommitError;
    if (!readOnly) assertDatabaseAvailable(path);
    this.db = new DatabaseSync(path, { readOnly });
    try {
      this.db.exec('PRAGMA busy_timeout = 5000');
      const version = Number(this.db.prepare('PRAGMA user_version').get().user_version);
      if (version > CURRENT_SCHEMA_VERSION) throw new Error(`Unsupported state schema: ${version}`);
      // A v1 process must still be able to open its database and cancel work after refusal.
      // Do this before changing the schema or creating a migration backup.
      if (version === 1 && !readOnly) {
        for (const row of this.db.prepare('SELECT data FROM tickets').all()) {
          const ticket = JSON.parse(row.data);
          if (ticket.status !== 'running') continue;
          const owner = ticket.owner;
          const state = inspectRuntimeOwner(owner);
          if (state !== 'dead') throw new Error(`Cannot migrate running legacy ticket ${ticket.id}: execution owner ${state === 'alive' ? 'is still alive' : 'cannot be verified'}`);
        }
      }
      if (version === 1 && path !== ':memory:' && !readOnly) backupLegacy(this.db, path);
      if (!readOnly) this.db.exec('PRAGMA journal_mode = WAL');
      if (!readOnly) this.atomic(() => {
        const currentVersion = Number(this.db.prepare('PRAGMA user_version').get().user_version);
        if (currentVersion > CURRENT_SCHEMA_VERSION) throw new Error(`Unsupported state schema: ${currentVersion}`);
        const fresh = currentVersion === 0 && Number(this.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get().n) === 0;
        this.db.exec(`CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, data TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, data TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS effects (
            seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, key TEXT NOT NULL,
            payload TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 1,
            attempts INTEGER NOT NULL DEFAULT 0, due REAL NOT NULL, error TEXT NOT NULL DEFAULT '',
            token TEXT, owner TEXT, cancelled INTEGER NOT NULL DEFAULT 0, UNIQUE(kind, key));
          CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, data TEXT NOT NULL, status TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS effects_due ON effects(due, seq);`);
        for (const table of ['triggers', 'dispositions', 'threads', 'tickets', 'decisions']) {
          this.db.exec(`CREATE TABLE IF NOT EXISTS domain_${table} (id TEXT PRIMARY KEY, data TEXT NOT NULL)`);
        }
        this.db.exec(`CREATE INDEX IF NOT EXISTS effects_ready ON effects(kind, due, seq) WHERE token IS NULL AND cancelled = 0;
          CREATE INDEX IF NOT EXISTS effects_claimed ON effects(seq) WHERE token IS NOT NULL;
          CREATE INDEX IF NOT EXISTS domain_threads_active ON domain_threads((${THREAD_ACTIVE}));
          CREATE INDEX IF NOT EXISTS domain_tickets_open ON domain_tickets((${TICKET_OPEN}));
          CREATE INDEX IF NOT EXISTS domain_tickets_active ON domain_tickets((${TICKET_ACTIVE}));
          CREATE INDEX IF NOT EXISTS domain_decisions_thread ON domain_decisions(json_extract(data, '$.threadKey'));`);
        if (fresh) {
          this.db.prepare('INSERT OR IGNORE INTO kv(key, data) VALUES (?, ?)').run('runtime:minimum-version', JSON.stringify(CURRENT_MINIMUM_VERSION));
          if (initialIdentity?.instanceId && initialIdentity?.stateId) {
            this.db.prepare('INSERT OR IGNORE INTO kv(key, data) VALUES (?, ?)').run('instance:identity', JSON.stringify({ instanceId: initialIdentity.instanceId, stateId: initialIdentity.stateId }));
          }
          this.db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
        } else if (currentVersion < 2) {
          this.db.exec('PRAGMA user_version = 2');
        }
      });
      this.triggers = {
        get: id => this.#get('triggers', id), save: value => this.#save('triggers', value.id, value),
        disposition: id => this.#get('dispositions', id), saveDisposition: (id, value) => this.#save('dispositions', id, value),
      };
      this.threads = {
        get: id => this.#get('threads', id), save: value => this.#save('threads', value.key, value),
        list: () => this.#list('threads'),
        active: () => this.#select('threads', `(${THREAD_ACTIVE}) = 1`),
      };
      this.tickets = {
        get: id => this.#get('tickets', id), save: value => this.#save('tickets', value.id, value),
        list: () => this.#list('tickets', true),
        open: () => this.#select('tickets', `(${TICKET_OPEN}) = 1`, [], true),
        active: () => this.#select('tickets', `(${TICKET_ACTIVE}) = 1`, [], true),
      };
      this.decisions = {
        get: id => this.#get('decisions', id), save: value => this.#save('decisions', value.id, value),
        byThread: key => typeof key === 'string'
          ? this.#select('decisions', "json_type(data, '$.threadKey') = 'text' AND json_extract(data, '$.threadKey') = ?", [key])
          : this.#list('decisions').filter(value => value.threadKey === key),
      };
    } catch (error) { this.db.close(); throw error; }
  }
  get inTransaction() { return this.#depth > 0; }
  assertWritable() {
    if (this.readOnly) throw Object.assign(new Error('Project identity requires explicit relocation or reinitialization; state is read-only'), { code: 'PROJECT_IDENTITY_CONFLICT' });
    const version = Number(this.db.prepare('PRAGMA user_version').get().user_version);
    if (version > CURRENT_SCHEMA_VERSION) throw new Error(`Unsupported state schema: ${version}`);
    assertDatabaseAvailable(this.path); this.beforeWrite?.();
  }
  atomic(fn) {
    this.assertWritable();
    if (fn.constructor.name === 'AsyncFunction') throw new Error('Transactions must be synchronous');
    const outer = this.#depth === 0;
    const name = `transaction_${++this.#savepoint}`;
    this.db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`);
    this.#depth++;
    const callbacks = [];
    this.#commitCallbacks.push(callbacks);
    let result;
    try {
      // Recheck after acquiring SQLite's writer lock. Maintenance establishes its
      // marker, then a writer barrier before taking its snapshot.
      this.assertWritable();
      result = fn();
      if (result && typeof result.then === 'function') throw new Error('Transactions must be synchronous');
      this.db.exec(outer ? 'COMMIT' : `RELEASE SAVEPOINT ${name}`);
    } catch (error) {
      if (outer) this.db.exec('ROLLBACK');
      else this.db.exec(`ROLLBACK TO SAVEPOINT ${name}; RELEASE SAVEPOINT ${name}`);
      throw error;
    } finally { this.#depth--; this.#commitCallbacks.pop(); }
    // This is deliberately outside the rollback branch and after depth returns
    // to its parent: notification failure must never imply a failed COMMIT.
    if (outer) for (const callback of callbacks) this.#callAfterCommit(callback);
    else for (const callback of callbacks) this.#commitCallbacks.at(-1).push(callback);
    return result;
  }
  afterCommit(callback) {
    if (typeof callback !== 'function') throw new TypeError('afterCommit callback must be a function');
    if (this.inTransaction) this.#commitCallbacks.at(-1).push(callback);
    else this.#callAfterCommit(callback);
  }
  #callAfterCommit(callback) {
    try {
      const result = callback();
      if (result && typeof result.then === 'function') Promise.resolve(result).catch(error => this.#reportAfterCommitError(error));
    } catch (error) { this.#reportAfterCommitError(error); }
  }
  #reportAfterCommitError(error) {
    const warn = cause => { try { process.emitWarning(String(cause?.message ?? cause), { code: 'STORE_AFTER_COMMIT' }); } catch { /* Reporting cannot undo a committed transaction. */ } };
    if (!this.onAfterCommitError) { warn(error); return; }
    try {
      const result = this.onAfterCommitError(error);
      if (result && typeof result.then === 'function') Promise.resolve(result).catch(warn);
    } catch (cause) { warn(cause); }
  }
  #get(table, id) {
    const row = this.db.prepare(`SELECT data FROM domain_${table} WHERE id = ?`).get(id);
    return row ? JSON.parse(row.data) : undefined;
  }
  #save(table, id, value) {
    if (!this.inTransaction) return this.atomic(() => this.#save(table, id, value));
    this.assertWritable();
    this.db.prepare(`INSERT INTO domain_${table}(id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`).run(id, JSON.stringify(value));
  }
  #list(table, reverse = false) {
    return this.db.prepare(`SELECT data FROM domain_${table} ORDER BY rowid ${reverse ? 'DESC' : 'ASC'}`).all().map(row => JSON.parse(row.data));
  }
  #select(table, predicate, parameters = [], reverse = false) {
    return this.db.prepare(`SELECT data FROM domain_${table} WHERE ${predicate} ORDER BY rowid ${reverse ? 'DESC' : 'ASC'}`).all(...parameters).map(row => JSON.parse(row.data));
  }
  getMeta(key) {
    const row = this.db.prepare('SELECT data FROM kv WHERE key = ?').get(key);
    return row ? JSON.parse(row.data) : undefined;
  }
  setMeta(key, value) {
    if (!this.inTransaction) return this.atomic(() => this.setMeta(key, value));
    this.assertWritable();
    this.db.prepare('INSERT INTO kv(key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data').run(key, JSON.stringify(value));
  }
  deleteMeta(key) { if (!this.inTransaction) return this.atomic(() => this.deleteMeta(key)); this.assertWritable(); this.db.prepare('DELETE FROM kv WHERE key = ?').run(key); }
  listMeta(prefix = '') {
    // UTF-8 BINARY order supports an indexed literal prefix range. LIKE changes
    // case/wildcard semantics. Preserve the old JS fallback for non-string or
    // partial-surrogate prefixes that cannot be represented as a UTF-8 bound.
    let rows;
    if (typeof prefix !== 'string' || !prefix.isWellFormed()) {
      rows = this.db.prepare('SELECT key, data FROM kv ORDER BY rowid').all().filter(row => row.key.startsWith(prefix));
    } else if (!prefix) {
      rows = this.db.prepare('SELECT key, data FROM kv ORDER BY rowid').all();
    } else {
      const end = prefixUpperBound(prefix);
      rows = end === null
        ? this.db.prepare('SELECT key, data FROM kv WHERE key >= ? COLLATE BINARY ORDER BY rowid').all(prefix)
        : this.db.prepare('SELECT key, data FROM kv WHERE key >= ? COLLATE BINARY AND key < ? COLLATE BINARY ORDER BY rowid').all(prefix, end);
      // Node 22's SQLite binding truncates returned TEXT at NUL. Preserve the
      // original literal-prefix behavior for the keys actually exposed to JS.
      rows = rows.filter(row => row.key.startsWith(prefix));
    }
    return rows.map(row => ({ key: row.key, value: JSON.parse(row.data) }));
  }
  legacyList() { return this.db.prepare('SELECT data FROM tickets ORDER BY rowid').all().map(row => JSON.parse(row.data)); }
  legacyGet(id) {
    const row = this.db.prepare('SELECT data FROM tickets WHERE id = ?').get(id);
    return row ? JSON.parse(row.data) : undefined;
  }
  close() {
    if (this.inTransaction) throw new Error('Cannot close a store during a transaction');
    this.db.close();
  }
}
