import test from 'node:test';
import assert from 'node:assert/strict';
import { PosixProcessTree, parseProcessSnapshot } from '../src/drivers/posix-process-tree.mjs';

const birth = 'Sun Nov 29 03:00:00 2026', later = 'Sun Nov 29 03:00:01 2026';
const row = (pid, ppid, pgid = pid, at = birth) => `${pid} ${ppid} ${pgid} S ${at}`;
const unrelated = row(900001, 1);
function fixture(initial) {
  let rows = initial, time = 0; const signals = [];
  const tree = new PosixProcessTree(900101, { read: async () => { if (rows instanceof Error) throw rows; return rows; },
    kill: (pid, signal) => signals.push([pid, signal]), now: () => time, sleep: async ms => { time += ms; } });
  return { tree, signals, set(value) { rows = value; }, get time() { return time; } };
}

test('complete snapshots only: malformed, truncated and duplicate rows are unknown', async () => {
  for (const value of ['', `${row(900101, 1)}\ntruncated`, `${row(900101, 1)}\n${row(900101, 1)}`, '900101 1 900101 S Nov 29']) assert.throws(() => parseProcessSnapshot(value));
  const f = fixture(row(900101, 1)); assert.equal(await f.tree.scan(), true);
  for (const value of [new Error('ps timeout'), `${row(900101, 1)}\nbroken`]) {
    f.set(value); assert.equal(await f.tree.scan(), false); assert.equal(f.tree.signal('SIGKILL'), false);
    assert.equal(f.tree.descendants.get(900101), birth); assert.deepEqual(f.signals, []);
  }
});

test('root PID reuse and sealed groups cannot become owned again', async () => {
  const f = fixture(row(900101, 1)); await f.tree.scan();
  f.set(row(900101, 1, 900101, later)); await f.tree.scan(); f.tree.signal('SIGTERM');
  assert.equal(f.tree.sealed, true); assert.deepEqual(f.signals, []);
  f.set(unrelated); await f.tree.scan();
  f.set(`${row(900101, 1, 900101, later)}\n${row(900102, 900101, 900101, later)}`);
  await f.tree.scan(); f.tree.signal('SIGKILL'); assert.deepEqual(f.signals, []);
});

test('observed detached descendants and reparented group members survive root exit', async () => {
  const f = fixture(`${row(900101, 1)}\n${row(900102, 900101)}`); await f.tree.scan();
  const ownership = f.tree.exportSnapshot();
  const parentSignals = []; const parent = new PosixProcessTree(900101, { snapshot: ownership,
    read: async () => `${row(900102, 1)}\n${row(900103, 1, 900102)}`,
    kill: (pid, signal) => parentSignals.push([pid, signal]) });
  await parent.scan(); parent.signal('SIGTERM');
  assert.deepEqual(parentSignals, [[900102, 'SIGTERM'], [900103, 'SIGTERM']]);
  assert.throws(() => parent.importSnapshot({ ...ownership, rootBirth: later }), /identity changed/);
});

test('cleanup uses a new scan after an in-flight scan and concurrent scans coalesce', async () => {
  let release, calls = 0;
  const tree = new PosixProcessTree(900101, { read: () => ++calls === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve(unrelated) });
  const first = tree.scan(); assert.equal(tree.scan(), first);
  const stopped = tree.stop(4000); assert.equal(tree.stop(10), stopped);
  release(row(900101, 1)); await stopped; assert.equal(calls, 2);
});

test('cleanup returns as soon as exit is verified instead of sleeping the full grace', async () => {
  const f = fixture(row(900101, 1));
  f.tree.kill = (pid, signal) => { f.signals.push([pid, signal]); f.set(unrelated); };
  await f.tree.stop(4000); assert.equal(f.time, 25); assert.deepEqual(f.signals, [[900101, 'SIGTERM']]);
});

test('unknown snapshots do not signal, finish or spend the TERM grace before observation', async () => {
  const f = fixture(new Error('scan unavailable')); let attempts = 0;
  f.tree.sleep = async () => { if (++attempts === 2) f.set(row(900101, 1)); };
  f.tree.kill = (pid, signal) => { f.signals.push([pid, signal]); f.set(unrelated); };
  await f.tree.stop(4000); assert.equal(attempts, 3); assert.deepEqual(f.signals, [[900101, 'SIGTERM']]);
});

test('TERM resistant processes receive KILL only after grace and remain owned until gone', async () => {
  const f = fixture(row(900101, 1));
  f.tree.kill = (pid, signal) => { f.signals.push([pid, signal]); if (signal === 'SIGKILL') f.set(unrelated); };
  await f.tree.stop(50); assert.equal(f.time, 75);
  assert.deepEqual(f.signals.map(x => x[1]), ['SIGTERM', 'SIGTERM', 'SIGKILL']);
});

test('slow asynchronous scans leave the event loop available and never overlap', async () => {
  let active = 0, peak = 0, ticks = 0;
  const tree = new PosixProcessTree(900101, { read: async () => {
    peak = Math.max(peak, ++active); await new Promise(resolve => setTimeout(resolve, 40)); active--; return unrelated;
  } });
  const ticker = setInterval(() => ticks++, 2);
  try { await Promise.all(Array.from({ length: 30 }, () => tree.scan())); }
  finally { clearInterval(ticker); }
  assert.equal(peak, 1); assert.ok(ticks > 1);
});

test('late transferred snapshots cannot revive a confirmed empty process group', async () => {
  const f = fixture(`${row(900101, 1)}\n${row(900102, 900101)}`); await f.tree.scan();
  const old = f.tree.exportSnapshot(); f.set(unrelated); await f.tree.scan();
  f.tree.importSnapshot(old);
  f.set(row(900103, 1, 900102, later)); await f.tree.scan(); f.tree.signal('SIGKILL');
  assert.deepEqual(f.signals, []);
});

test('an initially missing root with an unverified group cannot be adopted later by PID', async () => {
  const f = fixture(row(900102, 1, 900101));
  assert.equal(await f.tree.scan(), false);
  f.set(row(900101, 1, 900101, later));
  assert.equal(await f.tree.scan(), false); assert.equal(f.tree.signal('SIGKILL'), false);
  f.set(unrelated); assert.equal(await f.tree.scan(), true); assert.equal(f.tree.sealed, true);
});

test('new owner observations transfer reused descendant PIDs and their new groups without reviving old identities', async () => {
  const owner = fixture(`${row(900101, 1)}\n${row(900102, 900101)}`);
  await owner.tree.scan(); const old = owner.tree.exportSnapshot();
  owner.set(`${row(900101, 1)}\n${row(900102, 900101, 900102, later)}`);
  await owner.tree.scan(); const current = owner.tree.exportSnapshot();
  assert.equal(owner.tree.groups.get(900102), later, 'new group requires a freshly observed owned descendant');
  // Both original root and the new group leader now exited. A new member of
  // that transferred group remains; it was never separately sent over IPC.
  let rows = row(900103, 1, 900102, later); const signals = [];
  const parent = new PosixProcessTree(900101, { snapshot: old, read: async () => rows,
    kill: (pid, signal) => { signals.push([pid, signal]); rows = unrelated; }, sleep: async () => {} });
  parent.importSnapshot(current); parent.importSnapshot(old);
  assert.equal(parent.descendants.get(900102), later, 'out-of-order IPC cannot replace the new identity');
  assert.equal(parent.groups.get(900102), later);
  assert.ok(parent.closedGroups.get(900102).has(birth));
  await parent.stop(0);
  assert.deepEqual(signals, [[900103, 'SIGKILL']]);
});

test('retired groups stay closed when an unrelated process reuses their numeric PID', async () => {
  const owner = fixture(`${row(900101, 1)}\n${row(900102, 900101)}`);
  await owner.tree.scan(); owner.set(row(900101, 1)); await owner.tree.scan();
  owner.set(`${row(900101, 1)}\n${row(900102, 1, 900102, later)}\n${row(900103, 900102, 900102, later)}`);
  await owner.tree.scan(); owner.tree.signal('SIGTERM');
  assert.deepEqual(owner.signals, [[900101, 'SIGTERM']]);
  assert.equal(owner.tree.groups.has(900102), false);
});

test('an in-flight scan cannot erase newer transferred ownership, including during fallback cleanup', async () => {
  for (const duringStop of [false, true]) {
    const owner = fixture(row(900101, 1)); await owner.tree.scan();
    let release, rows = row(900102, 1), calls = 0; const signals = [];
    const parent = new PosixProcessTree(900101, { snapshot: owner.tree.exportSnapshot(),
      read: () => ++calls === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve(rows),
      kill: (pid, signal) => { signals.push([pid, signal]); rows = unrelated; }, sleep: async () => {} });
    const pending = duringStop ? parent.stop(0) : parent.scan();
    owner.set(`${row(900101, 1)}\n${row(900102, 900101)}`); await owner.tree.scan();
    parent.importSnapshot(owner.tree.exportSnapshot()); release(row(900101, 1));
    if (!duringStop) {
      assert.equal(await pending, false, 'older OS snapshot becomes unknown');
      assert.equal(parent.descendants.get(900102), birth);
      await parent.stop(0);
    } else await pending;
    assert.deepEqual(signals, [[900102, 'SIGKILL']]);
    assert.equal(calls, 3);
  }
});

test('a sealed root PID cannot be reacquired through a still-owned descendant', async () => {
  const f = fixture(`${row(900101, 1)}\n${row(900102, 900101)}`); await f.tree.scan();
  f.set(`${row(900101, 900102, 900101, later)}\n${row(900102, 1)}`);
  await f.tree.scan(); f.tree.signal('SIGTERM');
  assert.deepEqual(f.signals, [[900102, 'SIGTERM']]);
});

test('an unbound sealed root remains transferable after numeric PID reuse', async () => {
  const f = fixture(unrelated); await f.tree.scan();
  f.set(row(900101, 1, 900101, later)); await f.tree.scan();
  const parent = new PosixProcessTree(900101, { snapshot: f.tree.exportSnapshot() });
  assert.equal(parent.rootBirth, null); assert.equal(parent.sealed, true);
});
