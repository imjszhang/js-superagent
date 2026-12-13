import { watch, statSync } from 'node:fs';
import { basename, dirname } from 'node:path';

/** Advisory invalidation, not an event journal. Re-read durable state in listener. */
export function watchStateChanges(databasePath, listener, { onError = () => {} } = {}) {
  if (typeof listener !== 'function') throw new TypeError('Change listener must be a function');
  if (typeof onError !== 'function') throw new TypeError('onError must be a function');
  const name = basename(databasePath), walPath = `${databasePath}-wal`, files = new Set([name, `${name}-wal`, `${name}-shm`]);
  const identity = statSync(databasePath);
  const statSafe = file => { try { const s = statSync(file); return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}`; } catch { return null; } };
  const initialState = `${statSafe(databasePath)}|${statSafe(walPath)}`;
  let closed = false, pending = false, running = false, timer, startupTimer, walWatcher, walIdentity;
  function closeWalWatcher() {
    const current = walWatcher;
    walWatcher = undefined; walIdentity = undefined;
    try { current?.close(); } catch { /* Best-effort cleanup of advisory WAL watcher. */ }
  }
  function attachWalWatcher() {
    if (closed || process.platform !== 'darwin') return;
    let current;
    try { current = statSync(walPath); } catch { closeWalWatcher(); return; }
    if (walWatcher && walIdentity && current.dev === walIdentity.dev && current.ino === walIdentity.ino) return;
    closeWalWatcher();
    try {
      const next = watch(walPath, event => {
        if (closed) return;
        pending = true;
        schedule();
        if (event === 'rename') attachWalWatcher();
      });
      next.on('error', () => { if (walWatcher === next) closeWalWatcher(); });
      walWatcher = next; walIdentity = current;
    } catch { closeWalWatcher(); }
  }
  // Watch the directory: WAL files and the database itself may be replaced.
  const watcher = watch(dirname(databasePath), (_event, filename) => {
    if (filename !== null && !files.has(String(filename))) return;
    attachWalWatcher();
    pending = true;
    schedule();
  });
  attachWalWatcher();
  if (process.platform === 'darwin') {
    // macOS FSEvents initializes asynchronously; check once for writes that landed during startup.
    startupTimer = setTimeout(() => {
      startupTimer = undefined;
      if (closed) return;
      attachWalWatcher();
      if (`${statSafe(databasePath)}|${statSafe(walPath)}` !== initialState) {
        pending = true;
        schedule();
      }
    }, 60);
    startupTimer.unref?.();
  }
  function report(error) {
    try { onError(error); } catch { /* An error observer cannot crash the state reader. */ }
  }
  function schedule() {
    if (closed || running || timer || !pending) return;
    // Collapse one transaction's WAL/SHM writes, without overlapping async readers.
    timer = setTimeout(async () => {
      timer = undefined;
      if (closed) return;
      try {
        const current = statSync(databasePath);
        if (current.dev !== identity.dev || current.ino !== identity.ino) throw new Error('Database file was replaced');
      } catch (cause) {
        close();
        report(Object.assign(new Error('State database changed identity; close and reopen the runtime', { cause }), { code: 'WATCH_REOPEN_REQUIRED' }));
        return;
      }
      pending = false; running = true;
      try { await listener(); } catch (error) { report(error); }
      finally { running = false; schedule(); }
    }, 20);
  }
  function close() {
    if (closed) return;
    closed = true; pending = false; clearTimeout(timer); clearTimeout(startupTimer); closeWalWatcher(); watcher.close();
  }
  watcher.on('error', cause => {
    close();
    report(Object.assign(new Error('State file watcher failed; register a new watcher', { cause }), { code: 'WATCH_FAILED' }));
  });
  return close;
}
