import { randomUUID } from 'node:crypto';
import { runtimeOwner, inspectRuntimeOwner } from './runtime-owner.mjs';

export class Later extends Error {}
const isDead = owner => inspectRuntimeOwner(owner) === 'dead';
const decode = row => ({ ...row, payload: JSON.parse(row.payload), owner: row.owner ? JSON.parse(row.owner) : null, cancelled: !!row.cancelled });
const handlerKinds = handlers => Object.getOwnPropertyNames(handlers).filter(kind => typeof handlers[kind] === 'function');

/** At-least-once durable queue. Handlers must reconcile external effects after crashes. */
export class Effects {
  constructor(store, { now = () => Date.now(), retryMs = 1000, maxRetryMs = 60_000, onChange } = {}) {
    if (onChange !== undefined && typeof onChange !== 'function') throw new TypeError('Effects onChange must be a function');
    this.store = store; this.now = now; this.retryMs = retryMs; this.maxRetryMs = maxRetryMs;
    this.onChange = onChange;
  }
  #changed() { if (this.onChange) this.store.afterCommit(this.onChange); }
  enqueue(kind, key, payload) {
    if (!this.store.inTransaction) return this.store.atomic(() => this.enqueue(kind, key, payload));
    this.store.assertWritable();
    if (!kind || !key) throw new Error('Effect kind and key are required');
    this.store.db.prepare(`INSERT INTO effects(kind, key, payload, due) VALUES (?, ?, ?, ?)
      ON CONFLICT(kind, key) DO UPDATE SET payload = excluded.payload, generation = generation + 1,
      attempts = 0, error = '', due = excluded.due, cancelled = 0`).run(kind, key, JSON.stringify(payload), this.now());
    this.#changed();
  }
  pending(kind, key) {
    return !!(key === undefined
      ? this.store.db.prepare('SELECT 1 FROM effects WHERE kind = ? AND cancelled = 0 LIMIT 1').get(kind)
      : this.store.db.prepare('SELECT 1 FROM effects WHERE kind = ? AND key = ? AND cancelled = 0').get(kind, key));
  }
  list() {
    return this.store.db.prepare('SELECT * FROM effects ORDER BY seq').all().map(decode);
  }
  /** Read-only hints; ownership and eligibility are checked again when claiming. */
  hasRunnable(handlers) {
    const kinds = handlerKinds(handlers);
    return kinds.length > 0 && !!this.store.db.prepare(`SELECT 1 FROM effects
      WHERE token IS NULL AND cancelled = 0 AND due <= ? AND kind IN (SELECT value FROM json_each(?)) LIMIT 1`)
      .get(this.now(), JSON.stringify(kinds));
  }
  ready(handlers) {
    const kinds = handlerKinds(handlers);
    if (!kinds.length) return [];
    return this.store.db.prepare(`SELECT * FROM effects
      WHERE token IS NULL AND cancelled = 0 AND due <= ? AND kind IN (SELECT value FROM json_each(?)) ORDER BY seq`)
      .all(this.now(), JSON.stringify(kinds)).map(decode);
  }
  cancel(kind, key) {
    if (!this.store.db.prepare('SELECT 1 FROM effects WHERE kind = ? AND key = ? AND (token IS NULL OR cancelled = 0)').get(kind, key)) return;
    this.store.atomic(() => {
      const removed = this.store.db.prepare('DELETE FROM effects WHERE kind = ? AND key = ? AND token IS NULL').run(kind, key);
      const cancelled = this.store.db.prepare('UPDATE effects SET cancelled = 1, generation = generation + 1 WHERE kind = ? AND key = ? AND token IS NOT NULL AND cancelled = 0').run(kind, key);
      if (removed.changes || cancelled.changes) this.#changed();
    });
  }
  recover() {
    // Recovery must run before the no-work fast path: every row may be claimed
    // by a dead owner. Empty, live and unknown-owner queues remain read-only.
    const candidates = this.store.db.prepare('SELECT seq, token, owner FROM effects WHERE token IS NOT NULL').all()
      .filter(row => isDead(row.owner ? JSON.parse(row.owner) : null));
    if (!candidates.length) return 0;
    return this.store.atomic(() => {
      let recovered = 0;
      for (const candidate of candidates) {
        const row = this.store.db.prepare('SELECT seq, token, owner, cancelled FROM effects WHERE seq = ? AND token = ?').get(candidate.seq, candidate.token);
        if (!row || !isDead(row.owner ? JSON.parse(row.owner) : null)) continue;
        const changed = row.cancelled
          ? this.store.db.prepare('DELETE FROM effects WHERE seq = ? AND token = ?').run(row.seq, row.token)
          : this.store.db.prepare('UPDATE effects SET token = NULL, owner = NULL, due = ? WHERE seq = ? AND token = ?').run(this.now(), row.seq, row.token);
        recovered += Number(changed.changes);
      }
      if (recovered) this.#changed();
      return recovered;
    });
  }
  async runNext(handlers, { compare } = {}) {
    if (this.store.inTransaction) throw new Error('Effects cannot run inside a transaction');
    this.recover();
    if (!this.hasRunnable(handlers)) return false;
    const row = this.store.atomic(() => {
      const available = this.ready(handlers);
      if (compare) available.sort(compare);
      const next = available.find(value => Object.hasOwn(handlers, value.kind) && typeof handlers[value.kind] === 'function');
      if (!next) return null;
      next.token = randomUUID();
      const owner = runtimeOwner();
      const claimed = this.store.db.prepare('UPDATE effects SET token = ?, owner = ? WHERE seq = ? AND token IS NULL AND cancelled = 0 AND generation = ? AND due <= ?')
        .run(next.token, JSON.stringify(owner), next.seq, next.generation, this.now());
      return claimed.changes === 1 ? next : null;
    });
    if (!row) return false;
    let failure, failed = false;
    try { await handlers[row.kind](row.payload, row.key); }
    catch (error) { failed = true; failure = error; }
    this.store.atomic(() => {
      const current = this.store.db.prepare('SELECT generation, cancelled FROM effects WHERE seq = ? AND token = ?').get(row.seq, row.token);
      if (!current) return;
      if (current.cancelled) {
        this.store.db.prepare('DELETE FROM effects WHERE seq = ? AND token = ?').run(row.seq, row.token);
      } else if (current.generation !== row.generation) {
        // A later payload owns this row; release only this attempt's claim.
        this.store.db.prepare('UPDATE effects SET token = NULL, owner = NULL WHERE seq = ? AND token = ?').run(row.seq, row.token);
      } else if (!failed) {
        this.store.db.prepare('DELETE FROM effects WHERE seq = ? AND token = ?').run(row.seq, row.token);
      } else {
        const attempts = row.attempts + (failure instanceof Later ? 0 : 1);
        const delay = failure instanceof Later ? this.retryMs : Math.min(this.maxRetryMs, this.retryMs * 2 ** Math.min(row.attempts, 16));
        this.store.db.prepare('UPDATE effects SET token = NULL, owner = NULL, attempts = ?, due = ?, error = ? WHERE seq = ? AND token = ?')
          .run(attempts, this.now() + delay, String(failure?.message ?? failure).slice(0, 1000), row.seq, row.token);
      }
      this.#changed();
    });
    return true;
  }
}
