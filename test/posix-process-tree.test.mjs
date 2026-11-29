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
