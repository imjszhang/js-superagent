import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../store.mjs';
import { readProjectConfig } from '../config.mjs';
import { projectStateDirectory } from '../state-paths.mjs';
import { inspectProjectIdentity } from '../project-identity.mjs';
import { assertDatabaseAvailable } from '../database-maintenance.mjs';
import { inspectWorkspace } from '../workspaces.mjs';
import { normalizeHostReference, publishHostFacts, hostFactRows, bindHostFactsInput } from './host-facts.mjs';
import { watchStateChanges } from './state-watch.mjs';
import { readTicketObservation, ticketMeta, ticketReference } from './ticket-observation.mjs';

const identityKeys = ['projectRoot', 'projectId', 'instanceId', 'stateId'];
const fail = (code, message, cause) => Object.assign(new Error(message, cause ? { cause } : undefined), { code });
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
const sameIdentity = (a, b) => identityKeys.every(key => a[key] === b[key]);
export function projectObserverCapabilities() { return { version: 1 }; }

/** An existing-state reader, not an execution runtime. It owns no worker, channel or writer. */
export function openProjectObserver({ projectRoot } = {}) {
  if (typeof projectRoot !== 'string' || !projectRoot.trim()) throw new TypeError('projectRoot is required');
  const requestedRoot = projectRoot, root = realpathSync(projectRoot), directory = projectStateDirectory(root);
  const path = join(directory, 'state.sqlite');
  let store, closed = false, invalid, pinned;
  const watches = new Set();

  function facts() {
    if (realpathSync(requestedRoot) !== root || projectStateDirectory(root) !== directory) throw fail('PROJECT_IDENTITY_CONFLICT', 'Project location changed');
    const config = readProjectConfig(root), identity = inspectProjectIdentity(root, config.projectId);
    if (!identity.initialized) throw fail('PROJECT_IDENTITY_REQUIRED', 'Observation requires an existing project instance; explicitly initialize or adopt it first');
    if (!identity.matches) throw fail('PROJECT_IDENTITY_CONFLICT', 'Project configuration and instance identity disagree');
    const file = lstatSync(path);
    if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1) throw fail('PROJECT_STATE_INVALID', 'State database must be a regular local file');
    assertDatabaseAvailable(path);
    return { config, identity: Object.fromEntries(identityKeys.map(key => [key, identity[key]])), file };
  }
  function databaseIdentity() {
    const schema = Number(store.db.prepare('PRAGMA user_version').get().user_version);
    if (![14, 15, 16, 17, 18].includes(schema)) throw fail('PROJECT_STATE_UNSUPPORTED', `Observation requires supported state schema 14, 15, 16, 17 or 18; found ${schema}`);
    const saved = store.getMeta('instance:identity');
    if (!saved || saved.instanceId !== pinned.identity.instanceId || saved.stateId !== pinned.identity.stateId)
      throw fail('PROJECT_IDENTITY_CONFLICT', 'State database does not belong to the project instance');
  }
  function invalidate(cause) {
    invalid ??= fail('WATCH_REOPEN_REQUIRED', 'Project state changed or became unavailable; close this observer and reopen existing state', cause);
    for (const stop of watches) stop();
    return invalid;
  }
  function assertCurrent() {
    if (closed) throw fail('OBSERVER_CLOSED', 'Project observer is closed');
    if (invalid) throw invalid;
    try {
      const current = facts();
      if (!sameFile(current.file, pinned.file) || !sameIdentity(current.identity, pinned.identity)) throw fail('PROJECT_IDENTITY_CONFLICT', 'Project database or instance identity changed');
      databaseIdentity();
      return structuredClone(pinned.identity);
    } catch (cause) { throw invalidate(cause); }
  }
  function read(fn) {
    assertCurrent();
    store.db.exec('BEGIN');
    let result;
    try { databaseIdentity(); result = fn(); store.db.exec('COMMIT'); }
    catch (error) {
      try { store.db.exec('ROLLBACK'); } catch (cause) { throw invalidate(cause); }
      assertCurrent();
      throw error;
    }
    assertCurrent();
    return result;
  }
  try {
    pinned = facts();
    store = new Store(path, { readOnly: true });
    store.db.exec('PRAGMA query_only = ON');
    databaseIdentity();
    assertCurrent();
  } catch (error) {
    store?.close();
    if (error.code === 'ENOENT') throw fail('PROJECT_STATE_MISSING', 'Existing project configuration, identity and database are required', error);
    throw error;
  }

  return Object.freeze({
    projectRoot: root, projectId: pinned.identity.projectId, identity: Object.freeze(structuredClone(pinned.identity)),
    capabilities: projectObserverCapabilities,
    assertCurrent,
    readJobsSettings: () => read(() => structuredClone(store.getMeta('jobs:settings') ?? {revision:0,settings:null})),
    readTicket: id => read(() => readTicketObservation(store, id)),
    findTicketsByHostReferences(references) {
      if (!Array.isArray(references) || references.length > 1000) throw new TypeError('Expected at most 1000 host references');
      const refs = references.map(reference => {
        const normalized = normalizeHostReference(reference);
        if (!normalized) throw new TypeError('Host reference is required');
        return normalized;
      });
      return read(() => {
        const matches = new Map(refs.map(reference => [JSON.stringify(reference), []]));
        if (refs.length) for (const { value: meta } of store.listMeta('ticket:')) {
          if (!meta.hostReference) continue;
          const rows = matches.get(JSON.stringify(normalizeHostReference(meta.hostReference)));
          if (rows) rows.push(ticketReference(store, meta));
        }
        return refs.map(reference => ({ reference, matches: structuredClone(matches.get(JSON.stringify(reference))) }));
      });
    },
    hostFactsCapabilities: () => { assertCurrent(); return { version: 1 }; },
    materialCapabilities: () => { assertCurrent(); return { version: 1, boundedReadsVersion: 1, workspacePreparationVersion: 1, localApplicationVersion: 1, schemaVersion: 15 }; },
    listHostFacts: (filters = {}) => read(() => hostFactRows(store, filters).map(row => structuredClone(row.record))),
    previewHostFacts: input => read(() => {
      const result = publishHostFacts(store, bindHostFactsInput(store, input), { projectId: pinned.identity.projectId, commit: false });
      return result.status === 'stored' ? { status: 'would-store' } : result;
    }),
    readNotificationConfiguration: () => read(() => {
      const config = readProjectConfig(root), coordinator = store.getMeta('coordinator:settings');
      return { feishu: { enabled: !!config.feishu && config.feishu.enabled !== false, operatorConfigured: !!config.feishu?.operator?.openId },
        coordinator: { assessorConfigured: !!coordinator?.assessor, workflowMode: coordinator?.workflowMode ?? 'candidates' } };
    }),
    listJobs: id => read(() => { ticketMeta(store, id); return store.listMeta('managed-job:').map(row => row.value).filter(job => job.parent.ticketId === id); }),
    inspectWorkspace(id) {
      const workspace = read(() => structuredClone(ticketMeta(store, id).workspace ?? null));
      // Filesystem inspection must not keep a SQLite transaction/snapshot open.
      const result = workspace ? inspectWorkspace({ projectRoot: root, workspace }) : { workspace: null, changes: [] };
      read(() => {
        if (JSON.stringify(ticketMeta(store, id).workspace ?? null) !== JSON.stringify(workspace)) throw fail('OBSERVER_WORKSPACE_CHANGED', 'Workspace changed during observation');
      });
      return result;
    },
    watchChanges(listener, { onError = () => {} } = {}) {
      assertCurrent();
      if (typeof listener !== 'function' || typeof onError !== 'function') throw new TypeError('Watch listener and error handler must be functions');
      const stop = watchStateChanges(path, async () => { assertCurrent(); await listener(); }, { onError: error => {
        if (error?.code === 'WATCH_REOPEN_REQUIRED') invalidate(error);
        onError(error);
      } });
      const unsubscribe = () => { stop(); watches.delete(unsubscribe); };
      watches.add(unsubscribe);
      return unsubscribe;
    },
    close() {
      if (closed) return;
      closed = true;
      for (const stop of watches) stop();
      store.close();
    },
  });
}
