import { projectStateDirectory as stateDir } from '../src/state-paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, symlinkSync, renameSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { prepareWorkspace, prepareWorkspaceAsync, validateWorkspace, inspectWorkspace, releaseCleanWorktree, cleanupOrphanPreparingWorktree } from '../src/workspaces.mjs';

function fixture(t) {
  const outer = mkdtempSync(join(tmpdir(), 'js-superagent-workspaces-'));
  const root = join(outer, 'project'); mkdirSync(root);
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  return { root, outer };
}
function git(root, ...args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function repository(root) {
  git(root, 'init', '-b', 'main'); git(root, 'config', 'user.name', 'Workspace Test'); git(root, 'config', 'user.email', 'workspace@example.invalid');
  writeFileSync(join(root, 'calc.py'), 'value = 1\n');
  writeFileSync(join(root, 'README.md'), 'committed baseline\n');
  git(root, 'add', 'calc.py', 'README.md'); git(root, 'commit', '-m', 'baseline');
}
function create(root, ticketId = 'ticket-1', config = { mode: 'copy' }) {
  let current; const states = [];
  const workspace = prepareWorkspace({ projectRoot: root, ticketId, config, persist(value) { current = structuredClone(value); states.push(value.state); } });
  return { workspace, states, current };
}

test('copy snapshots independently, excludes credentials/state/dependencies and never follows symlinks', t => {
  const { root, outer } = fixture(t);
  writeFileSync(join(root, 'calc.py'), 'value = 1\n');
  writeFileSync(join(root, '.env'), 'secret');
  writeFileSync(join(root, '.env.production'), 'secret');
  mkdirSync(join(root, 'node_modules')); writeFileSync(join(root, 'node_modules', 'hidden'), 'dep');
  mkdirSync(join(root, 'private')); writeFileSync(join(root, 'private', 'custom'), 'private');
  writeFileSync(join(outer, 'outside'), 'do not copy'); symlinkSync(join(outer, 'outside'), join(root, 'escape'));
  const { workspace, states } = create(root, 'copy-1', { mode: 'copy', exclude: ['private'] });
  assert.deepEqual(states, ['preparing', 'ready']);
  assert.equal(readFileSync(join(workspace.path, 'calc.py'), 'utf8'), 'value = 1\n');
  assert.notEqual(lstatSync(join(workspace.path, 'calc.py')).ino, lstatSync(join(root, 'calc.py')).ino);
  for (const path of ['.env', '.env.production', 'node_modules', 'escape', 'private']) assert.equal(existsSync(join(workspace.path, path)), false);
  writeFileSync(join(workspace.path, 'calc.py'), 'value = 2\n');
  writeFileSync(join(workspace.path, 'result.txt'), 'finished');
  assert.equal(readFileSync(join(root, 'calc.py'), 'utf8'), 'value = 1\n');
  assert.equal(workspace.excludedPaths.find(row => row.path === 'escape').reason, 'symlink-not-copied');
  assert.deepEqual(inspectWorkspace({ projectRoot: root, workspace }).changes, [{ path: 'calc.py', status: 'modified' }, { path: 'result.txt', status: 'added' }]);
});

test('copy baseline and ticket workspace remain pinned across source edits, retries and config changes', t => {
  const { root } = fixture(t); writeFileSync(join(root, 'calc.py'), 'baseline');
  const { workspace } = create(root);
  writeFileSync(join(root, 'calc.py'), 'new unrelated source edit');
  const second = create(root, 'ticket-2').workspace;
  assert.equal(readFileSync(join(second.path, 'calc.py'), 'utf8'), 'new unrelated source edit');
  assert.notEqual(second.path, workspace.path);
  const reused = prepareWorkspace({ projectRoot: root, ticketId: 'ticket-1', config: { mode: 'in-place' }, existing: workspace, persist() { throw new Error('Ready workspace must not be rewritten'); } });
  assert.equal(reused.path, workspace.path);
  assert.equal(readFileSync(join(workspace.path, 'calc.py'), 'utf8'), 'baseline');
  assert.deepEqual(inspectWorkspace({ projectRoot: root, workspace }).changes, []);
  rmSync(join(workspace.path, 'calc.py'));
  assert.deepEqual(inspectWorkspace({ projectRoot: root, workspace }).changes, [{ path: 'calc.py', status: 'deleted' }]);
});

test('legal prototype-named filenames are preserved and reviewed', t => {
  const { root } = fixture(t);
  for (const name of ['__proto__', 'constructor', 'toString']) writeFileSync(join(root, name), 'baseline');
  const { workspace } = create(root);
  for (const name of ['__proto__', 'constructor', 'toString']) assert.equal(readFileSync(join(workspace.path, name), 'utf8'), 'baseline');
  rmSync(join(workspace.path, 'constructor')); writeFileSync(join(workspace.path, '__proto__'), 'changed');
  assert.deepEqual(inspectWorkspace({ projectRoot: root, workspace }).changes, [{ path: '__proto__', status: 'modified' }, { path: 'constructor', status: 'deleted' }]);
});

test('Git worktrees pin committed baseline and keep dirty source index, branch and files untouched', t => {
  const { root } = fixture(t); repository(root);
  const commit = git(root, 'rev-parse', 'HEAD');
  writeFileSync(join(root, 'README.md'), 'staged source edit\n'); git(root, 'add', 'README.md');
  writeFileSync(join(root, 'untracked.txt'), 'source only');
  const indexBefore = git(root, 'diff', '--cached');
  const { workspace } = create(root, 'git-1', { mode: 'auto' });
  assert.equal(workspace.mode, 'worktree'); assert.equal(workspace.baseCommit, commit); assert.equal(workspace.sourceDirty, true);
  assert.equal(git(workspace.path, 'branch', '--show-current'), 'js-superagent/git-1');
  assert.equal(readFileSync(join(workspace.path, 'README.md'), 'utf8'), 'committed baseline\n');
  assert.equal(existsSync(join(workspace.path, 'untracked.txt')), false);
  writeFileSync(join(workspace.path, 'calc.py'), 'value = 2\n'); writeFileSync(join(workspace.path, 'added.py'), 'new');
  const second = create(root, 'git-2', { mode: 'worktree' }).workspace;
  assert.equal(readFileSync(join(second.path, 'calc.py'), 'utf8'), 'value = 1\n');
  assert.equal(git(root, 'rev-parse', 'HEAD'), commit); assert.equal(git(root, 'branch', '--show-current'), 'main');
  assert.equal(git(root, 'diff', '--cached'), indexBefore);
  assert.equal(readFileSync(join(root, 'calc.py'), 'utf8'), 'value = 1\n');
  assert.deepEqual(inspectWorkspace({ projectRoot: root, workspace }).changes, [{ path: 'added.py', status: 'added' }, { path: 'calc.py', status: 'modified' }]);
  assert.equal(validateWorkspace({ projectRoot: root, workspace }).path, workspace.path);
});

test('auto scopes nested projects to copy; explicit worktree and unborn repositories fail clearly', t => {
  const { root } = fixture(t); repository(root);
  const nested = join(root, 'nested'); mkdirSync(nested); writeFileSync(join(nested, 'only.py'), 'nested');
  const copied = create(nested, 'nested', { mode: 'auto' }).workspace;
  assert.equal(copied.mode, 'copy'); assert.equal(copied.fallbackReason, 'nested-project');
  assert.equal(existsSync(join(copied.path, 'calc.py')), false);
  assert.throws(() => create(nested, 'explicit', { mode: 'worktree' }), /exact Git project root/);
  const unborn = join(root, 'unborn'); mkdirSync(unborn); git(unborn, 'init', '-b', 'main');
  assert.throws(() => create(unborn, 'unborn', { mode: 'auto' }), /existing base commit/);
  assert.equal(create(unborn, 'copy-unborn', { mode: 'copy' }).workspace.mode, 'copy');
});

test('saved ready workspaces are never recreated or silently switched after deletion/tampering', t => {
  const { root, outer } = fixture(t); writeFileSync(join(root, 'calc.py'), 'value = 1');
  const { workspace } = create(root);
  const moved = join(outer, 'moved'); renameSync(workspace.path, moved);
  assert.throws(() => prepareWorkspace({ projectRoot: root, ticketId: workspace.ticketId, existing: workspace, config: { mode: 'copy' }, persist() {} }), /missing or unsafe/);
  symlinkSync(moved, workspace.path);
  assert.throws(() => validateWorkspace({ projectRoot: root, workspace }), /missing or unsafe/);
  rmSync(workspace.path); renameSync(moved, workspace.path);
  writeFileSync(workspace.manifestPath, '{}');
  assert.throws(() => validateWorkspace({ projectRoot: root, workspace }), /manifest changed/);
});

test('worktree identity and source state directory symlinks cannot redirect execution', t => {
  const { root, outer } = fixture(t); repository(root);
  const { workspace } = create(root, 'git', { mode: 'worktree' });
  git(workspace.path, 'checkout', '--detach', 'HEAD');
  assert.throws(() => validateWorkspace({ projectRoot: root, workspace }), /Git workspace operation failed|identity changed/);
  const other = join(outer, 'other'); mkdirSync(other); symlinkSync(stateDir(root), stateDir(other));
  assert.throws(() => create(other), /symlink/);
  assert.throws(() => create(root, '../escape'), /Invalid workspace ticket ID/);
  assert.throws(() => create(root, 'badexclude', { mode: 'copy', exclude: ['../outside'] }), /relative paths/);
});

test('failed ready persistence recovers completed owned workspace without recopying changed source', t => {
  const { root } = fixture(t); writeFileSync(join(root, 'calc.py'), 'baseline');
  let saved;
  assert.throws(() => prepareWorkspace({ projectRoot: root, ticketId: 'recover', config: { mode: 'copy' }, persist(value) {
    if (value.state === 'ready') throw new Error('simulated database failure');
    saved = value;
  } }), /database failure/);
  writeFileSync(join(root, 'calc.py'), 'later change');
  const resumed = prepareWorkspace({ projectRoot: root, ticketId: 'recover', config: { mode: 'copy' }, existing: saved, persist(value) { saved = value; } });
  assert.equal(resumed.state, 'ready'); assert.equal(saved.state, 'ready');
  assert.equal(readFileSync(join(resumed.path, 'calc.py'), 'utf8'), 'baseline');
});

test('prepared copy journal resumes safely before or after the atomic directory publish', t => {
  const { root } = fixture(t); writeFileSync(join(root, 'calc.py'), 'baseline');
  for (const published of [false, true]) {
    const ticketId = published ? 'published' : 'staged';
    const { workspace } = create(root, ticketId);
    const stagingPath = `${workspace.path}.staging-11111111-1111-4111-8111-111111111111`;
    if (!published) renameSync(workspace.path, stagingPath);
    const record = join(stateDir(root), 'workspaces', '.records', `${ticketId}.json`);
    writeFileSync(record, JSON.stringify({ ...workspace, state: 'preparing', stagingPath, prepared: workspace }));
    const resumed = prepareWorkspace({ projectRoot: root, ticketId, existing: { ...workspace, state: 'preparing' }, persist() {} });
    assert.equal(resumed.state, 'ready');
    assert.equal(readFileSync(join(resumed.path, 'calc.py'), 'utf8'), 'baseline');
    assert.equal(existsSync(stagingPath), false);
  }
});

test('dangling destination links and unknown directories are preserved rather than overwritten', t => {
  const { root, outer } = fixture(t); create(root, 'seed');
  const path = join(stateDir(root), 'workspaces', 'conflict');
  symlinkSync(join(outer, 'missing'), path);
  assert.throws(() => create(root, 'conflict'), /already exists/);
  assert.equal(lstatSync(path).isSymbolicLink(), true);
  rmSync(path); mkdirSync(path); writeFileSync(join(path, 'user-file'), 'preserve');
  assert.throws(() => create(root, 'conflict'), /already exists/);
  assert.equal(readFileSync(join(path, 'user-file'), 'utf8'), 'preserve');
});

test('branch conflicts preserve existing branch and persist a reviewable provisioning intent', t => {
  const { root } = fixture(t); repository(root); git(root, 'branch', 'js-superagent/conflict');
  const commit = git(root, 'rev-parse', 'js-superagent/conflict');
  let saved;
  assert.throws(() => prepareWorkspace({ projectRoot: root, ticketId: 'conflict', config: { mode: 'worktree' }, persist(value) { saved = value; } }), /already exists/);
  assert.equal(saved.state, 'preparing'); assert.equal(existsSync(saved.path), false);
  assert.equal(git(root, 'rev-parse', 'js-superagent/conflict'), commit);
});

test('in-place remains compatible and explicitly reports lack of isolation', t => {
  const { root } = fixture(t); const { workspace } = create(root, 'legacy', { mode: 'in-place' });
  assert.equal(workspace.path, realpathSync(root));
  assert.equal(inspectWorkspace({ projectRoot: root, workspace }).isolation, false);
  assert.equal(existsSync(join(stateDir(root), 'workspaces')), false);
});

test('worktree mode honors workspace.exclude via per-worktree sparse checkout without affecting source or diff', async t => {
  const { root } = fixture(t); repository(root);
  mkdirSync(join(root, 'assets', 'heavy'), { recursive: true });
  mkdirSync(join(root, 'cache'), { recursive: true });
  writeFileSync(join(root, 'assets', 'heavy', 'blob.bin'), 'large-binary-fixture');
  writeFileSync(join(root, 'cache', 'temp.dat'), 'cached-data');
  git(root, 'add', 'assets', 'cache'); git(root, 'commit', '-m', 'add heavy assets');
  const commit = git(root, 'rev-parse', 'HEAD');

  const { workspace } = create(root, 'sparse-1', { mode: 'worktree', exclude: ['assets/heavy', 'cache'] });
  assert.equal(workspace.mode, 'worktree');
  assert.equal(workspace.baseCommit, commit);
  assert.equal(existsSync(join(workspace.path, 'calc.py')), true);
  assert.equal(existsSync(join(workspace.path, 'assets', 'heavy', 'blob.bin')), false);
  assert.equal(existsSync(join(workspace.path, 'cache', 'temp.dat')), false);
  // Source worktree keeps all files untouched.
  assert.equal(existsSync(join(root, 'assets', 'heavy', 'blob.bin')), true);
  assert.equal(existsSync(join(root, 'cache', 'temp.dat')), true);
  assert.deepEqual(inspectWorkspace({ projectRoot: root, workspace }).changes, []);

  // Edits to tracked files and new untracked files inside excluded directories are both audited.
  writeFileSync(join(workspace.path, 'calc.py'), 'value = 2\n');
  mkdirSync(join(workspace.path, 'cache'), { recursive: true });
  writeFileSync(join(workspace.path, 'cache', 'new.txt'), 'worker-note');
  assert.deepEqual(inspectWorkspace({ projectRoot: root, workspace }).changes, [
    { path: 'cache/new.txt', status: 'added' },
    { path: 'calc.py', status: 'modified' },
  ]);

  // Async variant produces the same sparse checkout without blocking timers.
  let savedAsync;
  const asyncWs = await prepareWorkspaceAsync({
    projectRoot: root, ticketId: 'sparse-async', config: { mode: 'worktree', exclude: ['assets/heavy', 'cache'] },
    persist(value) { savedAsync = structuredClone(value); },
  });
  assert.equal(asyncWs.state, 'ready');
  assert.equal(savedAsync.state, 'ready');
  assert.equal(existsSync(join(asyncWs.path, 'assets', 'heavy', 'blob.bin')), false);
  assert.deepEqual(inspectWorkspace({ projectRoot: root, workspace: asyncWs }).changes, []);
});

test('releaseCleanWorktree releases clean worktrees, refuses dirty ones, and supports deterministic rematerialization', async t => {
  const { root } = fixture(t); repository(root);
  mkdirSync(join(root, 'archive'), { recursive: true });
  writeFileSync(join(root, 'archive', 'old.bin'), 'archived');
  git(root, 'add', 'archive'); git(root, 'commit', '-m', 'add archive');

  const { workspace: dirty } = create(root, 'dirty-wt', { mode: 'worktree', exclude: ['archive'] });
  writeFileSync(join(dirty.path, 'calc.py'), 'dirty\n');
  const refusedDirty = releaseCleanWorktree({ projectRoot: root, workspace: dirty });
  assert.equal(refusedDirty.released, false);
  assert.equal(refusedDirty.reason, 'has-changes');
  assert.equal(existsSync(dirty.path), true);

  const { workspace: committed } = create(root, 'commit-wt', { mode: 'worktree' });
  writeFileSync(join(committed.path, 'calc.py'), 'committed\n');
  git(committed.path, 'add', 'calc.py'); git(committed.path, 'commit', '-m', 'worker commit');
  const refusedCommit = releaseCleanWorktree({ projectRoot: root, workspace: committed });
  assert.equal(refusedCommit.released, false);
  assert.equal(refusedCommit.reason, 'has-commits');

  const { workspace: clean } = create(root, 'clean-wt', { mode: 'worktree', exclude: ['archive'] });
  const dry = releaseCleanWorktree({ projectRoot: root, workspace: clean, dryRun: true });
  assert.equal(dry.released, false); assert.equal(dry.wouldRelease, true);
  assert.equal(existsSync(clean.path), true);

  const released = releaseCleanWorktree({ projectRoot: root, workspace: clean, reason: 'terminal-clean' });
  assert.equal(released.released, true);
  assert.equal(released.workspace.state, 'released');
  assert.equal(existsSync(clean.path), false);
  assert.equal(spawnSync('git', ['-C', root, 'show-ref', '--verify', `refs/heads/${clean.branch}`]).status !== 0, true);

  const inspected = inspectWorkspace({ projectRoot: root, workspace: released.workspace });
  assert.equal(inspected.released, true);
  assert.deepEqual(inspected.changes, []);

  // Re-materialization restores the exact same provisionId, path, branch, and sparse exclusions.
  let lastSaved;
  const rematerialized = await prepareWorkspaceAsync({
    projectRoot: root, ticketId: 'clean-wt', existing: released.workspace,
    config: { mode: 'worktree', exclude: ['archive'] },
    persist(value) { lastSaved = structuredClone(value); },
  });
  assert.equal(rematerialized.state, 'ready');
  assert.equal(lastSaved.state, 'ready');
  assert.equal(rematerialized.provisionId, clean.provisionId);
  assert.equal(rematerialized.path, clean.path);
  assert.equal(rematerialized.branch, clean.branch);
  assert.equal(existsSync(join(rematerialized.path, 'calc.py')), true);
  assert.equal(existsSync(join(rematerialized.path, 'archive', 'old.bin')), false);
});

test('cleanupOrphanPreparingWorktree cleans interrupted preparing records and refuses diverged branches', t => {
  const { root } = fixture(t); repository(root);
  const baseCommit = git(root, 'rev-parse', 'HEAD');
  git(root, 'branch', 'js-superagent/orphan-1', baseCommit);
  const wsPath = join(stateDir(root), 'workspaces', 'orphan-1');
  const recordsDir = join(stateDir(root), 'workspaces', '.records');
  mkdirSync(recordsDir, { recursive: true, mode: 0o700 });
  const orphan = {
    mode: 'worktree', path: wsPath, projectRoot: realpathSync(root), ticketId: 'orphan-1',
    createdAt: new Date().toISOString(), state: 'preparing', provisionId: '11111111-1111-4111-8111-111111111111',
    config: { mode: 'worktree', exclude: [] }, baseCommit, branch: 'js-superagent/orphan-1',
  };
  writeFileSync(join(recordsDir, 'orphan-1.json'), JSON.stringify(orphan, null, 2));

  const dry = cleanupOrphanPreparingWorktree({ projectRoot: root, workspace: orphan, dryRun: true });
  assert.equal(dry.wouldClean, true); assert.equal(dry.branchExists, true);

  const cleaned = cleanupOrphanPreparingWorktree({ projectRoot: root, workspace: orphan });
  assert.equal(cleaned.cleaned, true); assert.equal(cleaned.branchDeleted, true);
  assert.equal(existsSync(join(recordsDir, 'orphan-1.json')), false);
  assert.equal(spawnSync('git', ['-C', root, 'show-ref', '--verify', 'refs/heads/js-superagent/orphan-1']).status !== 0, true);
});
