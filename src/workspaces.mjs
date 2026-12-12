import {
  constants, lstatSync, realpathSync, mkdirSync, readdirSync, readFileSync,
  writeFileSync, renameSync, openSync, closeSync, readSync, writeSync, fstatSync, readlinkSync, chmodSync, rmSync,
} from 'node:fs';
import { join, resolve, isAbsolute, dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { ensureProjectStateDirectory, projectStateDirectory } from './state-paths.mjs';
import { assertProjectIdentity } from './project-identity.mjs';
import { materialSnapshotDigest, materialPathAllowed } from './materials.mjs';

const MODES = new Set(['in-place', 'auto', 'copy', 'worktree']);
const IGNORED = new Set(['.git', '.js-superagent', 'node_modules', '.venv', 'venv', '__pycache__', '.cache', 'coverage']);
const MAX_FILES = 20_000;
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const DEFAULT_GIT_TIMEOUT_MS = 180_000;
const digest = data => createHash('sha256').update(data).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
function exists(path) {
  try { lstatSync(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function text(value, name) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error(`${name} must be a non-empty string`);
  return value;
}
function normalizeConfig(value = { mode: 'in-place' }) {
  if (!value || typeof value !== 'object' || !MODES.has(value.mode)) throw new Error('Unsupported workspace mode');
  if (value.baseRef !== undefined) text(value.baseRef, 'workspace.baseRef');
  if (value.exclude !== undefined && (!Array.isArray(value.exclude) || value.exclude.some(path =>
    typeof path !== 'string' || !path || path.includes('\\') || path.includes('\0') || isAbsolute(path) ||
    path.split('/').some(part => !part || part === '.' || part === '..')))) throw new Error('workspace.exclude must contain relative paths without dot segments');
  if (value.gitTimeoutMs !== undefined && (!Number.isSafeInteger(value.gitTimeoutMs) || value.gitTimeoutMs < 1_000 || value.gitTimeoutMs > 600_000)) throw new Error('workspace.gitTimeoutMs must be an integer between 1000 and 600000');
  return { mode: value.mode, ...(value.baseRef === undefined ? {} : { baseRef: value.baseRef }), exclude: value.exclude ?? [], ...(value.gitTimeoutMs === undefined ? {} : { gitTimeoutMs: value.gitTimeoutMs }) };
}
function canonicalProject(projectRoot) { return realpathSync(text(projectRoot, 'projectRoot')); }
function ensureDirectory(path) {
  if (exists(path)) {
    if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isDirectory()) throw new Error(`Workspace directory must not be a symlink or file: ${path}`);
  } else mkdirSync(path, { mode: 0o700 });
}
function generationOf(value = 0) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000) throw new Error('Invalid workspace generation');
  return value;
}
function workspaceName(ticketId, generation = 0) {
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(ticketId ?? '')) throw new Error('Invalid workspace ticket ID');
  return generationOf(generation) ? `${ticketId}.g${generation}` : ticketId;
}
function layout(projectRoot, ticketId, create = false, generation = 0) {
  const name = workspaceName(ticketId, generation);
  const state = projectStateDirectory(projectRoot);
  if (create) ensureProjectStateDirectory(projectRoot);
  const root = join(state, 'workspaces');
  const records = join(root, '.records');
  for (const directory of [state, root, records]) {
    if (create) ensureDirectory(directory);
    else if (!exists(directory) || lstatSync(directory).isSymbolicLink() || !lstatSync(directory).isDirectory()) throw new Error(`Missing or unsafe workspace directory: ${directory}`);
  }
  if (create && !exists(join(root, '.gitignore'))) writeFileSync(join(root, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 });
  return { path: join(root, name), record: join(records, `${name}.json`), manifest: join(records, `${name}.baseline.json`) };
}
function writeRecord(file, value) {
  if (exists(file) && (lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile())) throw new Error(`Unsafe workspace record: ${file}`);
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(temporary, file);
}
function gitEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  return { ...env, GIT_TERMINAL_PROMPT: '0' };
}
function sparseCheckoutInput(exclude) {
  const escape = path => path.replace(/([\\*?[\]])/g, '\\$1');
  const lines = ['/*'];
  for (const entry of exclude) {
    const escaped = escape(entry);
    lines.push(`!/${escaped}`, `!/${escaped}/`);
  }
  return `${lines.join('\n')}\n`;
}
function git(cwd, args, options = false) {
  const { allowFailure = false, timeout = DEFAULT_GIT_TIMEOUT_MS, input = undefined } = typeof options === 'boolean' ? { allowFailure: options } : (options ?? {});
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-C', cwd, ...args], {
    encoding: 'utf8', env: gitEnv(), timeout, maxBuffer: 8 * 1024 * 1024, ...(input === undefined ? {} : { input }),
  });
  if (!allowFailure && (result.error || result.status !== 0)) throw new Error(`Git workspace operation failed: ${result.error?.message ?? result.stderr.trim()}`);
  return result;
}
function gitAsync(cwd, args, options = {}) {
  const { allowFailure = false, timeout = DEFAULT_GIT_TIMEOUT_MS, input = undefined, signal = undefined } = typeof options === 'boolean' ? { allowFailure: options } : (options ?? {});
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) return rejectPromise(new Error('Git workspace operation failed: aborted'));
    const child = spawn('git', ['-c', 'core.hooksPath=/dev/null', '-C', cwd, ...args], {
      env: gitEnv(), stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    const stdoutChunks = [], stderrChunks = [];
    let stdoutBytes = 0, stderrBytes = 0, settled = false, timedOut = false, aborted = false, killTimer;
    const maxBuffer = 8 * 1024 * 1024;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
    };
    const terminate = () => {
      try { child.kill('SIGTERM'); } catch { /* Already exited. */ }
      killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* Already exited. */ } }, 2_000);
      killTimer.unref?.();
    };
    const onAbort = () => { aborted = true; terminate(); };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = timeout > 0 ? setTimeout(() => { timedOut = true; terminate(); }, timeout) : null;
    timer?.unref?.();
    child.stdout.on('data', chunk => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= maxBuffer) stdoutChunks.push(chunk);
    });
    child.stderr.on('data', chunk => {
      stderrBytes += chunk.length;
      if (stderrBytes <= maxBuffer) stderrChunks.push(chunk);
    });
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input, 'utf8');
    }
    child.on('error', error => {
      if (settled) return;
      settled = true; cleanup();
      if (allowFailure) resolvePromise({ status: null, stdout: '', stderr: '', error });
      else rejectPromise(new Error(`Git workspace operation failed: ${error.message}`));
    });
    child.on('close', (status, exitSignal) => {
      if (settled) return;
      settled = true; cleanup();
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      const error = aborted ? new Error('aborted') : timedOut ? Object.assign(new Error(`spawn git ETIMEDOUT (${timeout}ms)`), { code: 'ETIMEDOUT' }) : null;
      const result = { status, signal: exitSignal, stdout, stderr, ...(error ? { error } : {}) };
      if (!allowFailure && (error || status !== 0)) rejectPromise(new Error(`Git workspace operation failed: ${error?.message ?? (stderr.trim() || `exit ${status}`)}`));
      else resolvePromise(result);
    });
  });
}
function rollbackWorktreeSync(root, paths, branch, createdBranch) {
  try { if (exists(paths.path)) rmSync(paths.path, { recursive: true, force: true }); } catch { /* Best-effort rollback. */ }
  git(root, ['worktree', 'prune'], true);
  if (createdBranch) git(root, ['branch', '-D', '--', branch], true);
}
async function rollbackWorktreeAsync(root, paths, branch, createdBranch) {
  try { if (exists(paths.path)) rmSync(paths.path, { recursive: true, force: true }); } catch { /* Best-effort rollback. */ }
  await gitAsync(root, ['worktree', 'prune'], { allowFailure: true, timeout: 30_000 });
  if (createdBranch) await gitAsync(root, ['branch', '-D', '--', branch], { allowFailure: true, timeout: 30_000 });
}
function detectGit(projectRoot) {
  const result = git(projectRoot, ['rev-parse', '--show-toplevel'], true);
  if (result.status === 0) {
    const top = realpathSync(result.stdout.trim());
    return { top, nested: top !== projectRoot };
  }
  if (exists(join(projectRoot, '.git'))) throw new Error('Project has an unreadable or invalid .git entry; repair it before creating a workspace');
  if (result.error && result.error.code !== 'ENOENT') throw new Error(`Cannot inspect Git project: ${result.error.message}`);
  return null;
}
function regularRecord(path) {
  if (!exists(path) || lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) throw new Error(`Missing or unsafe workspace record: ${path}`);
  return json(path);
}
function sameIdentity(a, b) {
  return ['projectRoot', 'path', 'ticketId', 'mode', 'provisionId', 'baseCommit', 'branch', 'sourceWorkspaceProvisionId', 'generation', 'previousProvisionId', 'continuationId', 'preparationId', 'materialSnapshotDigest'].every(key => a[key] === b[key]) &&
    (!a.materialSnapshotDigest || JSON.stringify(a.materialSource) === JSON.stringify(b.materialSource) && JSON.stringify(a.config) === JSON.stringify(b.config));
}

function boundedPaths(paths, label) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 256 || paths.some(path => typeof path !== 'string' || !path ||
      isAbsolute(path) || /^[A-Za-z]:/.test(path) || /[\\\0]/.test(path) || path !== '.' && path.split('/').some(part => !part || part === '.' || part === '..'))) {
    throw new Error(`${label} requires bounded relative paths`);
  }
  return [...new Set(paths)];
}
const inScope = (path, paths) => paths.some(scope => scope === '.' || path === scope || path.startsWith(`${scope}/`));

/** Only the trusted material provider constructs this input. Contents are checked before any copy is written. */
function checkedMaterialSnapshot(value, projectRoot) {
  if (!value || value.version !== 1 || !/^[a-f\d]{64}$/.test(value.digest ?? '') ||
      value.source?.root !== projectRoot || !value.source.entryId || !value.source.projectId || !value.source.instanceId ||
      !['current', 'commit', 'snapshot'].includes(value.source.view?.kind) || !Number.isFinite(Date.parse(value.observedAt)) ||
      !value.files || typeof value.files !== 'object' || Array.isArray(value.files)) throw new Error('Invalid material snapshot identity');
  if (materialSnapshotDigest(value) !== value.digest) throw new Error('Material snapshot digest changed');
  const identity = assertProjectIdentity(projectRoot, value.source.projectId);
  if (identity.instanceId !== value.source.instanceId) throw new Error('Material snapshot project instance changed');
  const include = boundedPaths(value.include, 'Material snapshot scope'), exclude = value.exclude ?? [];
  const config = normalizeConfig({ mode: 'copy', exclude });
  config.includePaths = include;
  const files = Object.create(null), bytes = Object.create(null);
  let size = 0;
  if (Object.keys(value.files).length > MAX_FILES) throw new Error('Material snapshot exceeds file count limit');
  for (const path of Object.keys(value.files).sort()) {
    boundedPaths([path], 'Material file');
    if (path === '.' || !inScope(path, include) || ignored(path, config) || !materialPathAllowed({ include, exclude }, path)) throw new Error('Material snapshot file exceeds its allowed scope');
    const file = value.files[path];
    if (!file || file.encoding !== 'base64' || typeof file.content !== 'string' ||
        !/^[a-f\d]{64}$/.test(file.sha256 ?? '') || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_FILE_BYTES ||
        !Number.isSafeInteger(file.mode) || file.mode < 0 || file.mode > 0o777) throw new Error('Invalid material snapshot file');
    const content = Buffer.from(file.content, 'base64');
    if (content.toString('base64') !== file.content || content.length !== file.size || digest(content) !== file.sha256) throw new Error('Material snapshot content changed');
    size += content.length;
    if (size > MAX_BYTES) throw new Error('Material snapshot exceeds byte limit');
    files[path] = { type: 'file', sha256: file.sha256, size: file.size, mode: file.mode };
    bytes[path] = content;
  }
  // A regular file cannot also be an ancestor of another entry.
  for (const path of Object.keys(files)) for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) {
    if (Object.hasOwn(files, parent)) throw new Error('Material snapshot has conflicting file paths');
  }
  return { source: structuredClone(value.source), digest: value.digest, include, exclude, config, files, bytes,
    fileCount: Object.keys(files).length, size, observedAt: value.observedAt };
}
function ownerMarker(path, workspace, create = false) {
  const dir = join(path, '.js-superagent'), marker = join(dir, 'workspace-owner.json');
  if (create) {
    ensureDirectory(dir);
    if (!exists(marker)) writeFileSync(marker, JSON.stringify({ provisionId: workspace.provisionId, ticketId: workspace.ticketId, projectRoot: workspace.projectRoot }) + '\n', { flag: 'wx', mode: 0o600 });
  }
  if (!exists(dir) || lstatSync(dir).isSymbolicLink()) throw new Error('Workspace owner directory is missing or unsafe');
  const owner = regularRecord(marker);
  if (owner.provisionId !== workspace.provisionId || owner.ticketId !== workspace.ticketId || owner.projectRoot !== workspace.projectRoot) throw new Error('Workspace directory has a different owner');
}
function ignored(path, config) {
  const parts = path.split('/');
  return parts.some(part => IGNORED.has(part) || part === '.env' || part.startsWith('.env.')) ||
    config.exclude.some(prefix => path === prefix || path.startsWith(`${prefix}/`));
}

// Reads without following file symlinks and stops before accepting oversized snapshots.
function readBounded(file, budget, copyTo) {
  const source = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let destination;
  try {
    const stat = fstatSync(source);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES || budget.bytes + stat.size > MAX_BYTES) throw new Error(`Workspace snapshot exceeds file/byte limits: ${file}`);
    if (++budget.files > MAX_FILES) throw new Error(`Workspace snapshot exceeds ${MAX_FILES} files`);
    if (copyTo) destination = openSync(copyTo, 'wx', stat.mode & 0o777);
    const hash = createHash('sha256'), buffer = Buffer.alloc(64 * 1024);
    let size = 0, count;
    while ((count = readSync(source, buffer, 0, buffer.length, null))) {
      size += count; budget.bytes += count;
      if (size > MAX_FILE_BYTES || budget.bytes > MAX_BYTES) throw new Error(`Workspace snapshot changed or exceeded limits while reading: ${file}`);
      hash.update(buffer.subarray(0, count));
      if (destination !== undefined) {
        let written = 0;
        while (written < count) written += writeSync(destination, buffer, written, count - written);
      }
    }
    const after = fstatSync(source);
    if (stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs || size !== stat.size) throw new Error('Workspace snapshot changed while reading');
    return { type: 'file', sha256: hash.digest('hex'), size, mode: stat.mode & 0o777 };
  } finally { closeSync(source); if (destination !== undefined) closeSync(destination); }
}
function snapshot(root, config, destination) {
  const files = Object.create(null), skipped = [], budget = { files: 0, bytes: 0 };
  const walk = (directory, prefix = '') => {
    if (realpathSync(directory) !== directory) throw new Error(`Snapshot directory changed into a symlink: ${directory}`);
    for (const entry of readdirSync(directory).sort()) {
      const rel = prefix ? `${prefix}/${entry}` : entry;
      if (config.includePaths && !config.includePaths.some(scope => scope === '.' || rel === scope || rel.startsWith(`${scope}/`) || scope.startsWith(`${rel}/`))) continue;
      if (ignored(rel, config)) { skipped.push({ path: rel, reason: 'excluded' }); continue; }
      const source = join(directory, entry), stat = lstatSync(source);
      if (stat.isSymbolicLink()) {
        if (destination) skipped.push({ path: rel, reason: 'symlink-not-copied' });
        else files[rel] = { type: 'symlink', target: readlinkSync(source) };
      } else if (stat.isDirectory()) {
        if (destination) mkdirSync(join(destination, rel), { mode: stat.mode & 0o777 });
        walk(source, rel);
      } else if (stat.isFile()) files[rel] = readBounded(source, budget, destination && join(destination, rel));
      else skipped.push({ path: rel, reason: 'special-file-not-copied' });
    }
  };
  walk(root);
  return { files, skipped, fileCount: budget.files, bytes: budget.bytes };
}
function gitIdentity(projectRoot, workspace) {
  const dotgit = join(workspace.path, '.git');
  if (!exists(dotgit) || lstatSync(dotgit).isSymbolicLink() || !lstatSync(dotgit).isFile()) throw new Error('Worktree .git link is missing or unsafe');
  const top = realpathSync(git(workspace.path, ['rev-parse', '--show-toplevel']).stdout.trim());
  const gitDir = realpathSync(resolve(workspace.path, git(workspace.path, ['rev-parse', '--git-dir']).stdout.trim()));
  const commonDir = realpathSync(resolve(workspace.path, git(workspace.path, ['rev-parse', '--git-common-dir']).stdout.trim()));
  const expectedCommon = realpathSync(resolve(projectRoot, git(projectRoot, ['rev-parse', '--git-common-dir']).stdout.trim()));
  const branch = git(workspace.path, ['symbolic-ref', '--short', 'HEAD']).stdout.trim();
  if (top !== workspace.path || commonDir !== expectedCommon || branch !== workspace.branch || (workspace.gitDir && workspace.gitDir !== gitDir)) throw new Error('Worktree identity changed; refusing to reuse it');
  const backlink = readFileSync(join(gitDir, 'gitdir'), 'utf8').trim();
  if (resolve(backlink) !== dotgit) throw new Error('Worktree registration points to another directory');
  if (git(workspace.path, ['merge-base', '--is-ancestor', workspace.baseCommit, 'HEAD'], true).status !== 0) throw new Error('Worktree HEAD no longer descends from the saved baseline');
  return { gitDir, commonDir };
}

/** Validate a saved ready workspace without creating or replacing anything. */
export function validateWorkspace({ projectRoot, workspace }) {
  const root = canonicalProject(projectRoot);
  if (!workspace || workspace.projectRoot !== root || workspace.state !== 'ready' || !['in-place', 'copy', 'worktree'].includes(workspace.mode)) throw new Error('Invalid or unfinished saved workspace');
  const generation = generationOf(workspace.generation);
  if (generation && (workspace.preparationId
    ? workspace.mode !== 'copy' || !/^[a-f\d-]{36}$/.test(workspace.previousProvisionId ?? '') || !/^[A-Za-z\d_-]{1,120}$/.test(workspace.preparationId) || workspace.continuationId !== undefined
    : workspace.mode !== 'worktree' || !/^[a-f\d-]{36}$/.test(workspace.previousProvisionId ?? '') ||
      !/^[A-Za-z\d_-]{1,120}$/.test(workspace.continuationId ?? '') || workspace.branch !== `js-superagent-continuation/${workspace.ticketId}/g${generation}`)) throw new Error('Invalid continuation workspace identity');
  if (workspace.materialSnapshotDigest && (workspace.mode !== 'copy' || workspace.snapshotOrigin !== 'project-materials' ||
      !/^[a-f\d]{64}$/.test(workspace.materialSnapshotDigest) || workspace.materialSource?.root !== root ||
      !/^[A-Za-z\d_-]{1,120}$/.test(workspace.preparationId ?? ''))) throw new Error('Invalid material workspace identity');
  if (workspace.mode === 'in-place') {
    if (workspace.path !== root) throw new Error('In-place workspace points to another project');
    return structuredClone(workspace);
  }
  const paths = layout(root, workspace.ticketId, false, generation);
  if (workspace.path !== paths.path || !exists(paths.path) || lstatSync(paths.path).isSymbolicLink() || !lstatSync(paths.path).isDirectory() || realpathSync(paths.path) !== paths.path) throw new Error('Saved workspace is missing or unsafe; inspect it before retrying');
  const record = regularRecord(paths.record);
  if (!sameIdentity(workspace, record) || record.state !== 'ready') throw new Error('Saved workspace ownership record does not match');
  ownerMarker(workspace.path, workspace);
  if (workspace.mode === 'worktree') gitIdentity(root, workspace);
  else {
    if (workspace.manifestPath !== paths.manifest) throw new Error('Copy workspace manifest points outside its managed directory');
    regularRecord(paths.manifest);
    if (digest(readFileSync(paths.manifest)) !== workspace.manifestSha256) throw new Error('Copy workspace baseline manifest changed');
    if (exists(join(workspace.path, '.git'))) throw new Error('Copy workspace unexpectedly became a Git repository');
  }
  return structuredClone(workspace);
}

function validateReleasedWorkspace({ projectRoot, workspace }) {
  const root = canonicalProject(projectRoot);
  if (!workspace || workspace.projectRoot !== root || workspace.state !== 'released' || workspace.mode !== 'worktree') throw new Error('Invalid released workspace');
  const generation = generationOf(workspace.generation);
  const paths = layout(root, workspace.ticketId, false, generation);
  if (workspace.path !== paths.path) throw new Error('Released workspace path does not match managed directory');
  if (exists(paths.path)) throw new Error('Released workspace directory unexpectedly exists; inspect before continuing');
  const record = regularRecord(paths.record);
  if (!sameIdentity(workspace, record) || record.state !== 'released') throw new Error('Released workspace ownership record does not match');
  return structuredClone(workspace);
}

function provisionWorktreeSync(root, paths, workspace) {
  const gitTimeout = workspace.config?.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  if (!exists(paths.path)) {
    const branchExistedBefore = git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${workspace.branch}`], true).status === 0;
    if (branchExistedBefore) {
      git(root, ['worktree', 'add', '--no-track', '-b', workspace.branch, '--', paths.path, workspace.baseCommit], { timeout: gitTimeout });
    } else {
      writeRecord(paths.record, { ...workspace, branchCreated: true });
      try {
        if (workspace.config?.exclude?.length) {
          git(root, ['worktree', 'add', '--no-track', '--no-checkout', '-b', workspace.branch, '--', paths.path, workspace.baseCommit], { timeout: gitTimeout });
          git(paths.path, ['sparse-checkout', 'set', '--no-cone', '--stdin'], { timeout: gitTimeout, input: sparseCheckoutInput(workspace.config.exclude) });
          git(paths.path, ['checkout', '-q'], { timeout: gitTimeout });
        } else {
          git(root, ['worktree', 'add', '--no-track', '-b', workspace.branch, '--', paths.path, workspace.baseCommit], { timeout: gitTimeout });
        }
      } catch (error) {
        rollbackWorktreeSync(root, paths, workspace.branch, true);
        writeRecord(paths.record, workspace);
        throw error;
      }
    }
  }
  const identity = gitIdentity(root, workspace);
  ownerMarker(paths.path, workspace, true);
  const next = { ...workspace, ...identity, state: 'ready' };
  delete next.branchCreated;
  delete next.releasedAt;
  delete next.releaseReason;
  return next;
}

async function provisionWorktreeAsync(root, paths, workspace, signal) {
  const gitTimeout = workspace.config?.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  if (!exists(paths.path)) {
    const branchExistedBefore = (await gitAsync(root, ['show-ref', '--verify', '--quiet', `refs/heads/${workspace.branch}`], { allowFailure: true, timeout: 30_000, signal })).status === 0;
    if (branchExistedBefore) {
      await gitAsync(root, ['worktree', 'add', '--no-track', '-b', workspace.branch, '--', paths.path, workspace.baseCommit], { timeout: gitTimeout, signal });
    } else {
      writeRecord(paths.record, { ...workspace, branchCreated: true });
      try {
        if (workspace.config?.exclude?.length) {
          await gitAsync(root, ['worktree', 'add', '--no-track', '--no-checkout', '-b', workspace.branch, '--', paths.path, workspace.baseCommit], { timeout: gitTimeout, signal });
          await gitAsync(paths.path, ['sparse-checkout', 'set', '--no-cone', '--stdin'], { timeout: gitTimeout, input: sparseCheckoutInput(workspace.config.exclude), signal });
          await gitAsync(paths.path, ['checkout', '-q'], { timeout: gitTimeout, signal });
        } else {
          await gitAsync(root, ['worktree', 'add', '--no-track', '-b', workspace.branch, '--', paths.path, workspace.baseCommit], { timeout: gitTimeout, signal });
        }
      } catch (error) {
        await rollbackWorktreeAsync(root, paths, workspace.branch, true);
        writeRecord(paths.record, workspace);
        throw error;
      }
    }
  }
  const identity = gitIdentity(root, workspace);
  ownerMarker(paths.path, workspace, true);
  const next = { ...workspace, ...identity, state: 'ready' };
  delete next.branchCreated;
  delete next.releasedAt;
  delete next.releaseReason;
  return next;
}

/** Provision one pinned workspace. persist must synchronously save each state transition. */
export function prepareWorkspace({ projectRoot, ticketId, config = { mode: 'in-place' }, existing, persist, sourceWorkspace, scopePaths, materialSnapshot,
  generation = existing?.generation ?? 0, previousProvisionId = existing?.previousProvisionId, continuationId = existing?.continuationId,
  preparationId = existing?.preparationId }) {
  const root = canonicalProject(projectRoot), settings = normalizeConfig(config);
  generationOf(generation);
  if (generation && (preparationId
    ? settings.mode !== 'copy' || !/^[a-f\d-]{36}$/.test(previousProvisionId ?? '') || !/^[A-Za-z\d_-]{1,120}$/.test(preparationId) || continuationId !== undefined
    : settings.mode !== 'worktree' || !/^[a-f\d-]{36}$/.test(previousProvisionId ?? '') || !/^[A-Za-z\d_-]{1,120}$/.test(continuationId ?? ''))) throw new Error('Continuation workspace requires an explicit predecessor and identity');
  if (existing && (generationOf(existing.generation) !== generation || existing.previousProvisionId !== previousProvisionId || existing.continuationId !== continuationId || existing.preparationId !== preparationId)) throw new Error('Workspace generation changed; inspect its existing ownership');
  const material = materialSnapshot ? checkedMaterialSnapshot(materialSnapshot, root) : null;
  if (material && (settings.mode !== 'copy' || sourceWorkspace || scopePaths || !/^[A-Za-z\d_-]{1,120}$/.test(preparationId ?? ''))) throw new Error('Material preparation requires an explicit copy workspace identity');
  if (material) { settings.includePaths = material.include; settings.exclude = [...new Set([...settings.exclude, ...material.exclude])]; }
  const source = sourceWorkspace ? validateWorkspace({ projectRoot: root, workspace: sourceWorkspace }) : null;
  if (source) {
    if (settings.mode !== 'copy') throw new Error('Parent snapshots require copy mode');
    if (!Array.isArray(scopePaths) || !scopePaths.length || scopePaths.length > 100 || scopePaths.some(path => typeof path !== 'string' || !path || isAbsolute(path) || /[\\\0]/.test(path) || path !== '.' && path.split('/').some(part => !part || part === '.' || part === '..'))) throw new Error('Parent snapshot requires bounded relative scope paths');
    settings.includePaths = [...new Set(scopePaths)];
    settings.exclude = [...new Set([...settings.exclude, ...(source.config?.exclude ?? [])])];
  } else if (scopePaths !== undefined) throw new Error('Snapshot scope requires a parent workspace');
  if (typeof persist !== 'function') throw new Error('Workspace provisioning requires a persistence callback');
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(ticketId ?? '')) throw new Error('Invalid workspace ticket ID');
  if (existing?.state === 'ready') {
    if (existing.ticketId !== ticketId) throw new Error('Saved workspace belongs to another ticket');
    if (material && existing.materialSnapshotDigest !== material.digest) throw new Error('Material snapshot changed after preparation');
    return validateWorkspace({ projectRoot: root, workspace: existing });
  }
  let workspace = existing;
  if (workspace?.state === 'released') {
    if (workspace.ticketId !== ticketId) throw new Error('Saved workspace belongs to another ticket');
    const released = validateReleasedWorkspace({ projectRoot: root, workspace });
    if (git(root, ['cat-file', '-e', `${released.baseCommit}^{commit}`], true).status !== 0) throw new Error('Released workspace baseline commit is no longer available locally');
    const rematerializing = { ...released, state: 'preparing', rematerializedAt: new Date().toISOString() };
    delete rematerializing.releasedAt;
    delete rematerializing.releaseReason;
    const paths = layout(root, ticketId, true, generation);
    writeRecord(paths.record, rematerializing);
    persist(structuredClone(rematerializing));
    const ready = provisionWorktreeSync(root, paths, rematerializing);
    writeRecord(paths.record, ready);
    persist(structuredClone(ready));
    return structuredClone(ready);
  }
  if (workspace && (workspace.state !== 'preparing' || workspace.projectRoot !== root || workspace.ticketId !== ticketId)) throw new Error('Invalid saved workspace provisioning state');
  if (!workspace) {
    let mode = settings.mode, fallbackReason;
    const repository = ['auto', 'worktree'].includes(mode) ? detectGit(root) : null;
    if (mode === 'auto') {
      mode = repository && !repository.nested ? 'worktree' : 'copy';
      if (repository?.nested) fallbackReason = 'nested-project';
    }
    if (mode === 'worktree' && (!repository || repository.nested)) throw new Error('Worktree mode requires the exact Git project root; use copy for a nested project or ordinary directory');
    workspace = { mode, path: mode === 'in-place' ? root : join(projectStateDirectory(root), 'workspaces', workspaceName(ticketId, generation)),
      projectRoot: root, ticketId, createdAt: new Date().toISOString(), state: 'preparing', provisionId: randomUUID(),
      config: settings, ...(fallbackReason ? { fallbackReason } : {}), ...(generation ? { generation, previousProvisionId, ...(continuationId ? { continuationId } : {}) } : {}),
      ...(preparationId ? { preparationId } : {}) };
    if (material) {
      workspace.materialSource = material.source;
      workspace.materialSnapshotDigest = material.digest;
      workspace.snapshotOrigin = 'project-materials';
      workspace.sourceObservedAt = material.observedAt;
    }
    if (source) {
      workspace.sourceWorkspaceProvisionId = source.provisionId ?? `in-place:${root}`;
      workspace.sourceWorkspacePath = source.path;
      workspace.snapshotOrigin = 'parent-workspace';
    }
    if (mode === 'worktree') {
      const base = git(root, ['rev-parse', '--verify', '--end-of-options', `${settings.baseRef ?? 'HEAD'}^{commit}`], true);
      if (base.status !== 0) throw new Error('Git workspace needs an existing base commit; create an initial commit or explicitly select copy mode');
      workspace.baseCommit = base.stdout.trim(); workspace.branch = generation ? `js-superagent-continuation/${ticketId}/g${generation}` : `js-superagent/${ticketId}`;
      workspace.sourceDirty = !!git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', ':(exclude).js-superagent']).stdout;
    }
    if (mode !== 'in-place') {
      // Pre-existing directories are never adopted merely because their name matches.
      if (exists(workspace.path)) throw new Error(`Workspace destination already exists: ${workspace.path}`);
      layout(root, ticketId, true, generation);
    }
    persist(structuredClone(workspace));
  }
  if (workspace.mode === 'in-place') {
    workspace = { ...workspace, state: 'ready' }; persist(structuredClone(workspace)); return workspace;
  }
  const paths = layout(root, ticketId, true, generation);
  if (workspace.path !== paths.path || !['copy', 'worktree'].includes(workspace.mode)) throw new Error('Unsafe workspace provisioning destination');
  if (exists(paths.record)) {
    const recorded = regularRecord(paths.record);
    if (!sameIdentity(workspace, recorded)) throw new Error('Workspace destination has a different owner');
    if (recorded.state === 'ready') {
      const recovered = validateWorkspace({ projectRoot: root, workspace: recorded });
      persist(recovered); return recovered;
    }
    if (recorded.prepared) {
      if (!sameIdentity(recorded.prepared, workspace) || recorded.prepared.state !== 'ready' ||
          !recorded.stagingPath?.startsWith(`${paths.path}.staging-`) || !/^[0-9a-f-]{36}$/.test(recorded.stagingPath.slice(`${paths.path}.staging-`.length))) throw new Error('Unsafe prepared workspace journal');
      if (exists(paths.path)) {
        if (exists(recorded.stagingPath)) throw new Error('Both staging and final workspace exist; inspect before retrying');
        ownerMarker(paths.path, workspace);
      } else {
        if (!exists(recorded.stagingPath) || lstatSync(recorded.stagingPath).isSymbolicLink() || realpathSync(recorded.stagingPath) !== recorded.stagingPath) throw new Error('Prepared workspace snapshot is missing or unsafe');
        ownerMarker(recorded.stagingPath, workspace);
        renameSync(recorded.stagingPath, paths.path);
      }
      writeRecord(paths.record, recorded.prepared);
      const recovered = validateWorkspace({ projectRoot: root, workspace: recorded.prepared });
      persist(recovered); return recovered;
    }
  } else {
    if (exists(paths.path)) throw new Error('Unowned workspace destination exists; refusing to overwrite');
    writeFileSync(paths.record, JSON.stringify(workspace, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  }
  if (workspace.mode === 'worktree') {
    workspace = provisionWorktreeSync(root, paths, workspace);
  } else {
    if (exists(paths.path)) throw new Error('Incomplete copy workspace requires inspection; completed ownership record is missing');
    // Each incomplete staging attempt is preserved; no pre-existing user files are removed.
    const staging = `${paths.path}.staging-${randomUUID()}`;
    mkdirSync(staging, { mode: 0o700 });
    if (workspace.sourceWorkspaceProvisionId && (!source || workspace.sourceWorkspaceProvisionId !== (source.provisionId ?? `in-place:${root}`) || workspace.sourceWorkspacePath !== source.path)) throw new Error('Parent snapshot recovery requires the same owned source workspace');
    const snapshotRoot = source?.path ?? root;
    if (workspace.materialSnapshotDigest && (!material || workspace.materialSnapshotDigest !== material.digest ||
        JSON.stringify(workspace.materialSource) !== JSON.stringify(material.source))) throw new Error('Material snapshot recovery requires its original immutable input');
    let captured;
    if (material) {
      for (const [path, info] of Object.entries(material.files)) {
        if (ignored(path, workspace.config)) throw new Error('Material snapshot conflicts with workspace exclusions');
        mkdirSync(dirname(join(staging, path)), { recursive: true, mode: 0o700 });
        writeFileSync(join(staging, path), material.bytes[path], { flag: 'wx', mode: info.mode });
        chmodSync(join(staging, path), info.mode);
      }
      captured = { files: material.files, skipped: [], fileCount: material.fileCount, bytes: material.size };
      workspace.sourceSnapshotDigest = digest(JSON.stringify(material.files));
    } else captured = snapshot(snapshotRoot, workspace.config, staging);
    if (source) {
      validateWorkspace({ projectRoot: root, workspace: source });
      const after = snapshot(snapshotRoot, workspace.config);
      const regular = Object.fromEntries(Object.entries(after.files).filter(([, info]) => info.type === 'file'));
      if (JSON.stringify(captured.files) !== JSON.stringify(regular)) throw new Error('Parent workspace changed during child snapshot; inspect the preserved staging copy');
      workspace.sourceSnapshotDigest = digest(JSON.stringify(captured.files));
    }
    const manifest = { version: 1, files: captured.files, skipped: captured.skipped,
      ...(material ? { materialSnapshotDigest: material.digest, source: material.source, observedAt: material.observedAt, include: material.include, exclude: material.exclude } : {}) };
    writeRecord(paths.manifest, manifest);
    workspace = { ...workspace, manifestPath: paths.manifest, manifestSha256: digest(readFileSync(paths.manifest)),
      excludedPaths: captured.skipped, snapshotFiles: captured.fileCount, snapshotBytes: captured.bytes, state: 'ready' };
    ownerMarker(staging, workspace, true);
    // Save the completed snapshot before the atomic publish. Recovery can finish either side of rename.
    writeRecord(paths.record, { ...workspace, state: 'preparing', stagingPath: staging, prepared: workspace });
    renameSync(staging, paths.path);
  }
  writeRecord(paths.record, workspace);
  persist(structuredClone(workspace));
  return structuredClone(workspace);
}

/** Asynchronous variant of prepareWorkspace that avoids blocking the event loop during Git worktree checkout. */
export async function prepareWorkspaceAsync({ projectRoot, ticketId, config = { mode: 'in-place' }, existing, persist, sourceWorkspace, scopePaths, materialSnapshot,
  generation = existing?.generation ?? 0, previousProvisionId = existing?.previousProvisionId, continuationId = existing?.continuationId,
  preparationId = existing?.preparationId, signal } = {}) {
  const root = canonicalProject(projectRoot), settings = normalizeConfig(config);
  generationOf(generation);
  if (existing?.state === 'ready' || materialSnapshot || sourceWorkspace || settings.mode === 'in-place' || settings.mode === 'copy') {
    return prepareWorkspace({ projectRoot, ticketId, config, existing, persist, sourceWorkspace, scopePaths, materialSnapshot, generation, previousProvisionId, continuationId, preparationId });
  }
  if (existing?.state === 'released') {
    if (typeof persist !== 'function') throw new Error('Workspace provisioning requires a persistence callback');
    if (existing.ticketId !== ticketId) throw new Error('Saved workspace belongs to another ticket');
    const released = validateReleasedWorkspace({ projectRoot: root, workspace: existing });
    if ((await gitAsync(root, ['cat-file', '-e', `${released.baseCommit}^{commit}`], { allowFailure: true, timeout: 30_000, signal })).status !== 0) throw new Error('Released workspace baseline commit is no longer available locally');
    const rematerializing = { ...released, state: 'preparing', rematerializedAt: new Date().toISOString() };
    delete rematerializing.releasedAt;
    delete rematerializing.releaseReason;
    const paths = layout(root, ticketId, true, generation);
    writeRecord(paths.record, rematerializing);
    persist(structuredClone(rematerializing));
    const ready = await provisionWorktreeAsync(root, paths, rematerializing, signal);
    writeRecord(paths.record, ready);
    persist(structuredClone(ready));
    return structuredClone(ready);
  }
  const repository = ['auto', 'worktree'].includes(settings.mode) ? detectGit(root) : null;
  const resolvedMode = settings.mode === 'auto' ? (repository && !repository.nested ? 'worktree' : 'copy') : settings.mode;
  if (resolvedMode !== 'worktree') {
    return prepareWorkspace({ projectRoot, ticketId, config, existing, persist, sourceWorkspace, scopePaths, materialSnapshot, generation, previousProvisionId, continuationId, preparationId });
  }
  if (generation && (preparationId
    ? true
    : !/^[a-f\d-]{36}$/.test(previousProvisionId ?? '') || !/^[A-Za-z\d_-]{1,120}$/.test(continuationId ?? ''))) throw new Error('Continuation workspace requires an explicit predecessor and identity');
  if (existing && (generationOf(existing.generation) !== generation || existing.previousProvisionId !== previousProvisionId || existing.continuationId !== continuationId || existing.preparationId !== preparationId)) throw new Error('Workspace generation changed; inspect its existing ownership');
  if (typeof persist !== 'function') throw new Error('Workspace provisioning requires a persistence callback');
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(ticketId ?? '')) throw new Error('Invalid workspace ticket ID');
  let workspace = existing;
  if (workspace && (workspace.state !== 'preparing' || workspace.projectRoot !== root || workspace.ticketId !== ticketId)) throw new Error('Invalid saved workspace provisioning state');
  if (!workspace) {
    if (!repository || repository.nested) throw new Error('Worktree mode requires the exact Git project root; use copy for a nested project or ordinary directory');
    workspace = { mode: 'worktree', path: join(projectStateDirectory(root), 'workspaces', workspaceName(ticketId, generation)),
      projectRoot: root, ticketId, createdAt: new Date().toISOString(), state: 'preparing', provisionId: randomUUID(),
      config: settings, ...(generation ? { generation, previousProvisionId, ...(continuationId ? { continuationId } : {}) } : {}),
      ...(preparationId ? { preparationId } : {}) };
    const base = await gitAsync(root, ['rev-parse', '--verify', '--end-of-options', `${settings.baseRef ?? 'HEAD'}^{commit}`], { allowFailure: true, timeout: 30_000, signal });
    if (base.status !== 0) throw new Error('Git workspace needs an existing base commit; create an initial commit or explicitly select copy mode');
    workspace.baseCommit = base.stdout.trim();
    workspace.branch = generation ? `js-superagent-continuation/${ticketId}/g${generation}` : `js-superagent/${ticketId}`;
    workspace.sourceDirty = !!(await gitAsync(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', ':(exclude).js-superagent'], { timeout: settings.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS, signal })).stdout;
    if (exists(workspace.path)) throw new Error(`Workspace destination already exists: ${workspace.path}`);
    layout(root, ticketId, true, generation);
    persist(structuredClone(workspace));
  }
  const paths = layout(root, ticketId, true, generation);
  if (workspace.path !== paths.path || workspace.mode !== 'worktree') throw new Error('Unsafe workspace provisioning destination');
  if (exists(paths.record)) {
    const recorded = regularRecord(paths.record);
    if (!sameIdentity(workspace, recorded)) throw new Error('Workspace destination has a different owner');
    if (recorded.state === 'ready') {
      const recovered = validateWorkspace({ projectRoot: root, workspace: recorded });
      persist(recovered); return recovered;
    }
  } else {
    if (exists(paths.path)) throw new Error('Unowned workspace destination exists; refusing to overwrite');
    writeFileSync(paths.record, JSON.stringify(workspace, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  }
  workspace = await provisionWorktreeAsync(root, paths, workspace, signal);
  writeRecord(paths.record, workspace);
  persist(structuredClone(workspace));
  return structuredClone(workspace);
}

/** Read-only preflight. Committed old changes are history; uncommitted work is never discarded. */
export function inspectContinuationWorkspace({ projectRoot, workspace, expectedHead } = {}) {
  let saved;
  try { saved = validateWorkspace({ projectRoot, workspace }); }
  catch (error) { return { version: 1, status: 'inspection', reason: 'previous-workspace-invalid', detail: error.message }; }
  if (saved.mode !== 'worktree') return { version: 1, status: 'inspection', reason: 'continuation-requires-worktree' };
  const headSha = git(saved.path, ['rev-parse', '--verify', 'HEAD^{commit}']).stdout.trim();
  if (expectedHead !== undefined && (!/^[a-f\d]{40}$/.test(expectedHead) || expectedHead !== headSha)) return { version: 1, status: 'inspection', reason: 'previous-workspace-head-changed', headSha };
  const dirty = !!git(saved.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', ':(exclude).js-superagent']).stdout;
  return { version: 1, status: dirty ? 'inspection' : 'ready', reason: dirty ? 'previous-workspace-dirty' : null,
    ticketId: saved.ticketId, provisionId: saved.provisionId, generation: generationOf(saved.generation), headSha };
}

/** Host supplies a verified commit, never a model-selected ref. Existing generations remain untouched. */
export function prepareContinuationWorkspace({ projectRoot, ticketId, previousWorkspace, baseCommit, generation,
  continuationId, existing, persist, config = { mode: 'worktree' }, expectedPreviousHead }) {
  if (!/^[a-f\d]{40}$/.test(baseCommit ?? '') || previousWorkspace?.ticketId !== ticketId ||
      generationOf(generation) !== generationOf(previousWorkspace?.generation) + 1) throw new Error('Invalid pinned continuation target');
  const inspected = inspectContinuationWorkspace({ projectRoot, workspace: previousWorkspace, expectedHead: expectedPreviousHead });
  if (inspected.status !== 'ready') throw Object.assign(new Error(`Continuation requires inspection: ${inspected.reason}`), { continuationReason: inspected.reason });
  const root = canonicalProject(projectRoot);
  if (git(root, ['cat-file', '-e', `${baseCommit}^{commit}`], true).status !== 0) throw new Error('Pinned continuation commit is not available locally');
  if (existing && (existing.baseCommit !== baseCommit || existing.previousProvisionId !== previousWorkspace.provisionId ||
      existing.continuationId !== continuationId || existing.generation !== generation)) throw new Error('Continuation target changed after preparation');
  return prepareWorkspace({ projectRoot: root, ticketId, config: { ...config, mode: 'worktree', baseRef: baseCommit }, existing,
    generation, previousProvisionId: previousWorkspace.provisionId, continuationId, persist });
}

export async function prepareContinuationWorkspaceAsync({ projectRoot, ticketId, previousWorkspace, baseCommit, generation,
  continuationId, existing, persist, config = { mode: 'worktree' }, expectedPreviousHead, signal }) {
  if (!/^[a-f\d]{40}$/.test(baseCommit ?? '') || previousWorkspace?.ticketId !== ticketId ||
      generationOf(generation) !== generationOf(previousWorkspace?.generation) + 1) throw new Error('Invalid pinned continuation target');
  const inspected = inspectContinuationWorkspace({ projectRoot, workspace: previousWorkspace, expectedHead: expectedPreviousHead });
  if (inspected.status !== 'ready') throw Object.assign(new Error(`Continuation requires inspection: ${inspected.reason}`), { continuationReason: inspected.reason });
  const root = canonicalProject(projectRoot);
  if ((await gitAsync(root, ['cat-file', '-e', `${baseCommit}^{commit}`], { allowFailure: true, timeout: 30_000, signal })).status !== 0) throw new Error('Pinned continuation commit is not available locally');
  if (existing && (existing.baseCommit !== baseCommit || existing.previousProvisionId !== previousWorkspace.provisionId ||
      existing.continuationId !== continuationId || existing.generation !== generation)) throw new Error('Continuation target changed after preparation');
  return prepareWorkspaceAsync({ projectRoot: root, ticketId, config: { ...config, mode: 'worktree', baseRef: baseCommit }, existing,
    generation, previousProvisionId: previousWorkspace.provisionId, continuationId, persist, signal });
}

/** A child receives a bounded snapshot of its parent's current files, including uncommitted changes. */
export function prepareChildWorkspaceSnapshot({ projectRoot, ticketId, parentWorkspace, paths, existing, persist }) {
  return prepareWorkspace({ projectRoot, ticketId, config: { mode: 'copy' }, sourceWorkspace: parentWorkspace, scopePaths: paths, existing, persist });
}

/** Host-only copy from an immutable, authorized material bundle. No source path is selected by the model. */
export function prepareMaterialWorkspace({ projectRoot, ticketId, materialSnapshot, preparationId, previousWorkspace,
  existing, persist, assertAuthorized = () => {} }) {
  if (typeof assertAuthorized !== 'function' || typeof persist !== 'function') throw new Error('Material preparation needs synchronous authorization and persistence callbacks');
  const check = () => {
    const result = assertAuthorized();
    if (result === false || result?.then) throw new Error('Material preparation is no longer authorized');
  };
  check();
  const root = canonicalProject(projectRoot);
  const material = checkedMaterialSnapshot(materialSnapshot, root);
  let generation = 0, previousProvisionId;
  if (previousWorkspace) {
    const previous = validateWorkspace({ projectRoot: root, workspace: previousWorkspace });
    if (previous.ticketId !== ticketId || previous.mode === 'in-place') throw new Error('Material re-preparation needs the same isolated ticket predecessor');
    if (inspectWorkspace({ projectRoot: root, workspace: previous }).changes.length) throw new Error('Previous workspace has unpreserved Worker changes');
    generation = generationOf(previous.generation) + 1;
    previousProvisionId = previous.provisionId;
  }
  if (existing && (existing.preparationId !== preparationId || existing.materialSnapshotDigest !== material.digest ||
      existing.generation !== (generation || undefined) || existing.previousProvisionId !== previousProvisionId)) throw new Error('Material preparation identity changed after it started');
  const workspace = prepareWorkspace({ projectRoot: root, ticketId, materialSnapshot, preparationId,
    config: { mode: 'copy', exclude: material.exclude }, generation, previousProvisionId, existing,
    persist(value) { check(); return persist(value); } });
  check();
  return workspace;
}

/** Read-only bounded regular-file snapshot used for trusted adoption planning. */
export function captureWorkspaceFiles({ projectRoot, workspace, paths }) {
  const saved = validateWorkspace({ projectRoot, workspace });
  if (!Array.isArray(paths) || !paths.length || paths.length > 100 || paths.some(path => typeof path !== 'string' || !path || isAbsolute(path) || /[\\\0]/.test(path) || path !== '.' && path.split('/').some(part => !part || part === '.' || part === '..'))) throw new Error('Workspace capture requires bounded relative paths');
  const captured = snapshot(saved.path, { ...saved.config, exclude: saved.config?.exclude ?? [], includePaths: paths });
  return { ...captured, digest: digest(JSON.stringify(captured.files)) };
}

/** Read-only change summary against the pinned baseline, independent of later source edits. */
export function inspectWorkspace({ projectRoot, workspace }) {
  if (workspace?.state === 'released') {
    const saved = validateReleasedWorkspace({ projectRoot, workspace });
    return { workspace: saved, isolation: true, released: true, changes: [] };
  }
  const saved = validateWorkspace({ projectRoot, workspace });
  if (saved.mode === 'in-place') return { workspace: saved, isolation: false, changes: [], limitation: 'In-place execution has no isolated baseline; inspect the project directly.' };
  const changes = [];
  if (saved.mode === 'worktree') {
    const tokens = git(saved.path, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-status', '-z', saved.baseCommit, '--']).stdout.split('\0').filter(Boolean);
    for (let i = 0; i < tokens.length; i += 2) changes.push({ path: tokens[i + 1], status: ({ A: 'added', D: 'deleted', T: 'type-changed' })[tokens[i]] ?? 'modified' });
    for (const path of git(saved.path, ['ls-files', '--others', '--exclude-standard', '-z']).stdout.split('\0').filter(Boolean)) {
      if (!path.startsWith('.js-superagent/')) changes.push({ path, status: 'added' });
    }
  } else {
    const before = json(saved.manifestPath).files, after = snapshot(saved.path, { ...saved.config, includePaths: undefined }).files;
    for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!Object.hasOwn(before, path)) changes.push({ path, status: 'added' });
      else if (!Object.hasOwn(after, path)) changes.push({ path, status: 'deleted' });
      else if (JSON.stringify(before[path]) !== JSON.stringify(after[path])) changes.push({ path, status: before[path].type !== after[path].type ? 'type-changed' : 'modified' });
    }
  }
  changes.sort((a, b) => a.path.localeCompare(b.path));
  return { workspace: saved, isolation: true, changes };
}

/** Release a verified-clean Git worktree directory and branch while preserving its ownership record as released. */
export function releaseCleanWorktree({ projectRoot, workspace, reason = 'terminal-clean', dryRun = false } = {}) {
  const root = canonicalProject(projectRoot);
  const saved = validateWorkspace({ projectRoot: root, workspace });
  if (saved.mode !== 'worktree') return { released: false, reason: 'not-worktree', workspace: saved };
  const head = git(saved.path, ['rev-parse', '--verify', 'HEAD^{commit}']).stdout.trim();
  if (head !== saved.baseCommit) return { released: false, reason: 'has-commits', head, workspace: saved };
  const inspection = inspectWorkspace({ projectRoot: root, workspace: saved });
  if (inspection.changes.length) return { released: false, reason: 'has-changes', changes: inspection.changes, workspace: saved };
  if (dryRun) return { released: false, wouldRelease: true, reason, workspace: saved };
  const generation = generationOf(saved.generation);
  const paths = layout(root, saved.ticketId, false, generation);
  const next = { ...saved, state: 'released', releasedAt: new Date().toISOString(), releaseReason: reason };
  delete next.gitDir;
  delete next.commonDir;
  git(root, ['worktree', 'remove', '--force', '--', saved.path]);
  git(root, ['worktree', 'prune'], true);
  const branchRef = git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${saved.branch}`], true);
  if (branchRef.status === 0 && branchRef.stdout.trim() === saved.baseCommit) {
    git(root, ['branch', '-D', '--', saved.branch], true);
  }
  writeRecord(paths.record, next);
  return { released: true, reason, workspace: next };
}

/** Clean up an interrupted preparing worktree record and orphan branch at baseCommit when no directory exists. */
export function cleanupOrphanPreparingWorktree({ projectRoot, workspace, dryRun = false } = {}) {
  const root = canonicalProject(projectRoot);
  if (!workspace || workspace.projectRoot !== root || workspace.mode !== 'worktree' || workspace.state !== 'preparing') {
    return { cleaned: false, reason: 'not-preparing-worktree' };
  }
  const generation = generationOf(workspace.generation);
  const paths = layout(root, workspace.ticketId, false, generation);
  if (workspace.path !== paths.path) return { cleaned: false, reason: 'path-mismatch' };
  if (exists(paths.path)) return { cleaned: false, reason: 'directory-exists' };
  let branchTip = null;
  if (workspace.branch) {
    const ref = git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${workspace.branch}`], true);
    if (ref.status === 0) branchTip = ref.stdout.trim();
  }
  const branchAtBase = Boolean(branchTip && workspace.baseCommit && branchTip === workspace.baseCommit);
  if (branchTip && !branchAtBase) return { cleaned: false, reason: 'branch-diverged' };
  if (dryRun) return { cleaned: false, wouldClean: true, branchExists: Boolean(branchTip) };
  git(root, ['worktree', 'prune'], true);
  let branchDeleted = false;
  if (branchAtBase) {
    branchDeleted = git(root, ['branch', '-D', '--', workspace.branch], true).status === 0;
  }
  if (exists(paths.record)) {
    const recorded = regularRecord(paths.record);
    if (sameIdentity(workspace, recorded) && recorded.state === 'preparing') rmSync(paths.record, { force: true });
  }
  return { cleaned: true, branchDeleted };
}
