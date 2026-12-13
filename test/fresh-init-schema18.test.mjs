import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  createProjectAgent,
  openProjectObserver,
  projectObserverCapabilities,
  inspectProjectIdentity,
  checkProjectSetup,
  reinitializeProject,
  inspectDatabase,
} from './helpers/runtime-fixture.mjs';
import { projectStateDirectory } from '../src/state-paths.mjs';
import { Store, CURRENT_SCHEMA_VERSION, CURRENT_MINIMUM_VERSION } from '../src/store.mjs';
import { initializeProjectConfig } from '../src/config.mjs';
import { ensureProjectIdentity } from '../src/project-identity.mjs';

const cli = fileURLToPath(new URL('../bin/js-superagent.mjs', import.meta.url));

function temporary(t, prefix = 'fresh-init-schema18-') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => {
    rmSync(projectStateDirectory(root), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function schemaSnapshot(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const objects = db
      .prepare(
        "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY type, name",
      )
      .all();
    const columns = Object.fromEntries(
      objects
        .filter(row => row.type === 'table')
        .map(row => [
          row.name,
          db.prepare(`PRAGMA table_info(${row.name})`).all().map(({ name, type, notnull, dflt_value, pk }) => ({
            name,
            type,
            notnull,
            dflt_value,
            pk,
          })),
        ]),
    );
    return {
      userVersion: Number(db.prepare('PRAGMA user_version').get().user_version),
      journalMode: db.prepare('PRAGMA journal_mode').get().journal_mode,
      objects,
      columns,
    };
  } finally {
    db.close();
  }
}

test('fresh SDK init creates a schema 18 database matching upgraded schema-18 structure and identity invariants', async t => {
  const freshRoot = temporary(t, 'fresh-sdk-init-');
  const upgradedRoot = temporary(t, 'upgraded-sdk-init-');

  const freshAgent = createProjectAgent({ projectRoot: freshRoot }).init();
  t.after(async () => {
    await freshAgent.stop();
    freshAgent.close();
  });

  const freshDir = projectStateDirectory(freshRoot);
  const freshDbPath = join(freshDir, 'state.sqlite');
  const freshIdentity = inspectProjectIdentity(freshRoot, freshAgent.projectId);
  assert.equal(freshIdentity.initialized, true);
  assert.equal(freshIdentity.matches, true);

  // Observer works immediately while the writer is still open, without calling upgrade.
  const observerWhileOpen = openProjectObserver({ projectRoot: freshRoot });
  t.after(() => observerWhileOpen.close());
  assert.deepEqual(projectObserverCapabilities(), { version: 1 });
  assert.deepEqual(observerWhileOpen.capabilities(), { version: 1 });
  assert.deepEqual(observerWhileOpen.hostFactsCapabilities(), { version: 1 });
  assert.deepEqual(observerWhileOpen.materialCapabilities(), {
    version: 1,
    boundedReadsVersion: 1,
    workspacePreparationVersion: 1,
    localApplicationVersion: 1,
    schemaVersion: 15,
  });
  assert.deepEqual(observerWhileOpen.listHostFacts(), []);
  assert.deepEqual(observerWhileOpen.findTicketsByHostReferences([]), []);
  assert.deepEqual(observerWhileOpen.readJobsSettings(), { revision: 0, settings: null });
  const unsub = observerWhileOpen.watchChanges(() => {});
  unsub();

  // Check schema metadata and invariants directly in SQLite.
  const freshStore = new Store(freshDbPath, { readOnly: true });
  try {
    assert.equal(Number(freshStore.db.prepare('PRAGMA user_version').get().user_version), CURRENT_SCHEMA_VERSION);
    assert.equal(freshStore.getMeta('runtime:minimum-version'), CURRENT_MINIMUM_VERSION);
    assert.deepEqual(freshStore.getMeta('instance:identity'), {
      instanceId: freshIdentity.instanceId,
      stateId: freshIdentity.stateId,
    });
  } finally {
    freshStore.close();
  }

  // Build an upgraded schema-18 database from schema 2 and compare exact table/column/index DDL.
  const upgradedAgent = createProjectAgent({ projectRoot: upgradedRoot }).init();
  t.after(async () => {
    await upgradedAgent.stop();
    upgradedAgent.close();
  });
  const upgradedDbPath = join(projectStateDirectory(upgradedRoot), 'state.sqlite');
  const seed = new Store(upgradedDbPath);
  seed.db.exec('PRAGMA user_version = 2');
  seed.deleteMeta('runtime:minimum-version');
  seed.close();
  assert.equal(upgradedAgent.upgradeRuntime().schemaVersion, 18);

  const freshSchema = schemaSnapshot(freshDbPath);
  const upgradedSchema = schemaSnapshot(upgradedDbPath);
  assert.equal(freshSchema.userVersion, 18);
  assert.equal(freshSchema.journalMode, 'wal');
  assert.deepEqual(freshSchema.objects, upgradedSchema.objects);
  assert.deepEqual(freshSchema.columns, upgradedSchema.columns);

  // upgradeRuntime on a fresh project is idempotent and does not create a migration backup.
  assert.equal(freshAgent.upgradeRuntime().schemaVersion, 18);
  assert.equal(readdirSync(freshDir).filter(name => name.endsWith('.backup')).length, 0);
});

test('fresh CLI init lands on schema 18 and passes observer and setup checks without upgrade', async t => {
  const root = temporary(t, 'fresh-cli-init-');
  const initResult = spawnSync(process.execPath, [cli, '--project', root, 'init'], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(initResult.status, 0, initResult.stderr);
  const parsed = JSON.parse(initResult.stdout);
  assert.equal(parsed.projectRoot, root);
  assert.ok(parsed.projectId);

  const dbPath = join(projectStateDirectory(root), 'state.sqlite');
  const facts = inspectDatabase(dbPath);
  assert.equal(facts.schemaVersion, 18);
  assert.equal(facts.integrity, 'ok');

  const observer = openProjectObserver({ projectRoot: root });
  t.after(() => observer.close());
  assert.equal(observer.projectId, parsed.projectId);
  assert.deepEqual(observer.hostFactsCapabilities(), { version: 1 });
  assert.deepEqual(observer.materialCapabilities(), {
    version: 1,
    boundedReadsVersion: 1,
    workspacePreparationVersion: 1,
    localApplicationVersion: 1,
    schemaVersion: 15,
  });
  assert.deepEqual(observer.listHostFacts(), []);
  assert.deepEqual(observer.readNotificationConfiguration(), {
    feishu: { enabled: false, operatorConfigured: false },
    coordinator: { assessorConfigured: false, workflowMode: 'candidates' },
  });

  const setup = await checkProjectSetup({ projectRoot: root }, {
    directory: join(root, '.test-machine'),
    platform: 'linux',
  });
  assert.equal(setup.checks.find(item => item.id === 'database').status, 'passed');
  assert.equal(setup.checks.find(item => item.id === 'database').message, 'Project database schema: 18.');
  assert.equal(setup.checks.find(item => item.id === 'identity').status, 'passed');
});

test('reinitializeProject produces a schema 18 database observable immediately', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'fresh-reinit-schema18-')));
  const from = join(base, 'from');
  const to = join(base, 'to');
  const deps = { directory: join(base, 'machine') };
  mkdirSync(from);
  mkdirSync(to);
  t.after(() => {
    rmSync(projectStateDirectory(from), { recursive: true, force: true });
    rmSync(projectStateDirectory(to), { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  });

  const original = createProjectAgent({ projectRoot: from }).init();
  await original.stop();
  original.close();

  const result = await reinitializeProject({ projectRoot: from, apply: true }, deps);
  assert.equal(result.phase, 'completed');
  const dbPath = join(projectStateDirectory(from), 'state.sqlite');
  assert.equal(inspectDatabase(dbPath).schemaVersion, 18);

  const observer = openProjectObserver({ projectRoot: from });
  t.after(() => observer.close());
  assert.equal(observer.projectId, result.identity.projectId);
  assert.deepEqual(observer.hostFactsCapabilities(), { version: 1 });
});

test('legacy pre-18 databases are never silently auto-migrated by observer or init and still require explicit upgrade', async t => {
  for (const legacyVersion of [2, 13, 14, 15, 16, 17]) {
    const root = temporary(t, `legacy-schema-${legacyVersion}-`);
    const config = initializeProjectConfig(root);
    const identity = ensureProjectIdentity(root, config.projectId);
    const dir = projectStateDirectory(root);
    const dbPath = join(dir, 'state.sqlite');

    const seed = new Store(dbPath, {
      initialIdentity: { instanceId: identity.instanceId, stateId: identity.stateId },
    });
    seed.db.exec(`PRAGMA user_version = ${legacyVersion}`);
    seed.setMeta('runtime:minimum-version', `0.${legacyVersion}.0-alpha.0`);
    seed.close();

    // Observer fails closed on pre-14 schemas and never migrates supported pre-18 schemas.
    if (legacyVersion < 14) {
      assert.throws(() => openProjectObserver({ projectRoot: root }), { code: 'PROJECT_STATE_UNSUPPORTED' });
    } else {
      const observer = openProjectObserver({ projectRoot: root });
      assert.deepEqual(observer.hostFactsCapabilities(), { version: 1 });
      observer.close();
    }
    assert.equal(inspectDatabase(dbPath).schemaVersion, legacyVersion);

    // ProjectAgent.init() must not silently auto-migrate an existing pre-18 database.
    const agent = createProjectAgent({ projectRoot: root }).init();
    t.after(async () => {
      await agent.stop();
      agent.close();
    });
    assert.equal(inspectDatabase(dbPath).schemaVersion, legacyVersion);
    assert.equal(readdirSync(dir).filter(name => name.endsWith('.backup')).length, 0);

    // Explicit upgrade creates a backup and advances to schema 18.
    assert.equal(agent.upgradeRuntime().schemaVersion, 18);
    assert.equal(inspectDatabase(dbPath).schemaVersion, 18);
    assert.equal(readdirSync(dir).filter(name => name.endsWith('.backup')).length, 1);

    const observerAfterUpgrade = openProjectObserver({ projectRoot: root });
    assert.deepEqual(observerAfterUpgrade.hostFactsCapabilities(), { version: 1 });
    observerAfterUpgrade.close();
  }
});
