# Existing-state observation

`openProjectObserver({ projectRoot })` opens one reusable, read-only session for an already initialized project. `projectObserverCapabilities()` returns `{ version: 1 }`. Consumers can require this capability without constructing an execution runtime.

The observer does not call `init()`, create configuration/state, adopt an identity, migrate a schema, recover work, publish facts, or start a Worker, coordinator, channel or polling loop. It supports existing schemas 14, 15, 16, 17 and 18 with matching configuration, local instance identity and database identity. A legacy project missing this binding requires an explicit stopped-project upgrade. SQLite may use its normal WAL/SHM coordination files; the observer performs no application/schema writes.

```javascript
import { openProjectObserver } from 'js-superagent';

const observer = openProjectObserver({ projectRoot });
// The host serializes and coalesces requests from startup, hints and its safety timer.
const reconcile = () => {
  observer.assertCurrent();
  const ticket = observer.readTicket(ticketId);
  // Reconcile host-owned receipts from current facts, using the host's lock/deduplication.
};
const stop = observer.watchChanges(() => requestReconcile('filesystem'), {
  onError: error => failWatcher(error),
});
requestReconcile('startup');
// A host-owned safety timer must also call requestReconcile('periodic').
// On shutdown: stop(); cancel the timer; await the host's active reconciliation;
// then observer.close(). Helpers above belong to the host, not the SDK.
```

Queries return detached facts. `readTicket(id)` includes current status, attention ID, latest assignment report, current/initial domain and assignment IDs, original host-reference binding, workspace/material metadata, answers and attention snapshots. It deliberately omits the broad execution-runtime `getDetailed()` view. A completed ticket is not proof of notification delivery. `listJobs(id)` returns stored managed jobs. `inspectWorkspace(id)` verifies the existing workspace and reads its change summary; it does not hold a database transaction during filesystem/Git inspection and rejects a concurrent workspace change.

`findTicketsByHostReferences(references)` accepts up to 1,000 complete `{ producer, taskId, runId, kind }` references. It returns `{ reference, matches }` in input order, scanning ticket metadata once per call and expanding only matches. Send all pending references in one call per reconciliation. Zero matches do not prove a previous ambiguous submission failed; multiple matches require inspection. The API never selects a ticket or submits a replacement automatically. No private database access or persistent index is required in the host.

`readNotificationConfiguration()` returns only `{ feishu: { enabled, operatorConfigured }, coordinator: { assessorConfigured, workflowMode } }`. It exposes no credentials or recipient identifier. The host decides which configuration is necessary for its business operation. This is a configuration preflight, not a delivery receipt.

`hostFactsCapabilities()`, `materialCapabilities()` and `listHostFacts(filters)` reuse the session. `previewHostFacts(input)` shares the writer's validation and semantic comparison: it returns `{ status: 'would-store' }` or the existing `{ status: 'unchanged' | 'stale', record }`. Only `would-store` needs a separate explicit writer call. The writer must validate again inside its transaction because a preview is neither a reservation nor write authorization. Do not call a normal runtime's `init()` on every unchanged observation; initialization may write or recover state.

Every query validates project location, configuration/instance identity, the database's device/inode and saved identity before and after its short read snapshot. `assertCurrent()` makes this check available independently of file events. Replacing, deleting, moving or losing access to state invalidates the session with `WATCH_REOPEN_REQUIRED`; later reads cannot fall through to the old connection. WAL rotation and checkpoints do not change the main database identity. Once invalidated, close the observer and explicitly reopen existing state, or exit and let the host's process manager restart it. Never use ordinary `init()` as a missing-state recovery path.

`watchChanges` retains the [advisory watch contract](state-watch.md): duplicate, coalesced or missing native events are possible. The SDK supplies no automatic polling or restart policy. `WATCH_FAILED` means the native watcher closed; a host may shut down and let its supervisor restart. Listener errors are reported separately through the same handler and do not imply a database replacement. `OBSERVER_WORKSPACE_CHANGED` is a failed individual workspace observation. `close()` is idempotent and cancels future watch callbacks, but the host must drain callbacks already in progress. Queries after close throw `OBSERVER_CLOSED`.

For bounded eventual refresh, the host owns a safety interval, serial reconciliation, timing/error diagnostics and shutdown. An interval is a trigger bound; actual freshness also includes queued work and check duration. This observation interval must not change a business batch's execution schedule.

The observer also exposes `readJobsSettings()` for a detached, read-only configuration snapshot (`revision`, `settings`, optional `at`). It may return obsolete saved fields for an explicit maintenance plan; it never normalizes or replaces them. Schema 17 is supported. A writer must recheck the current revision and stopped state before applying any replacement.

Schema 18 adds the scoped work-event execution contract. The observer remains a read-only ticket/host-fact API; it does not expose or repair coordination history. Use the SDK/CLI coordination status for current versus historical errors. The database version does not change the version-15 material capability contract. See [work-result coordination](work-event-context.md).
