# Phased job lifecycle validation

This change removes the old manager-age tool window. Runtime execution is gated by the admitted run's deadline; command/child execution, assignment background settlement and human-preview leases have distinct bounds. Historical tasks and receipts are retained without replay. Consumer collection intervals are outside this SDK.

## Source validation

- Minimum supported Node 22.13: 325 targeted tests passed with no skips.
- Type declarations, core boundary check and clean package consumer passed.
- Core and SQLite suites: 154 tests each passed.
- Managed-job and lifecycle suites: 57 passed, including 15 new phase/permission/diagnostic cases.
- Execution-budget suite: 26 passed, including real manager safe retry and cleanup-hook failure.
- DSH bridge, handoff and resume-rebind failures were checked with local fake native executables; HTTP 403 and hung rebinding settle owned processes before rejecting.
- Schema 17, existing-state observer, CLI and historical-record preservation tests were updated for the new writer boundary. Obsolete settings are replaced only through a stopped, revision-checked public configuration write.
- Consumer candidate checks: knowledge intake 172 unit tests plus one isolated actual-command intake; skill 60 and longrun 213 candidate tests, including minimum Node 22.13. These are source candidate results, not registry or live-channel evidence.

The first full macOS runtime pass exposed stale schema expectations (updated and rerun separately) and three native directory-watch tests that also fail unchanged on the pre-change baseline. A bare Node directory watcher under both the temporary filesystem and a private home directory received no events while a file watcher did receive changes. This is an observed local event-delivery limitation, not proof of its OS-internal cause. Do not replace these tests with mocks or change production reconciliation to hide it. The normal CI runner must run the original real-event tests before publication.

## Deployment and live acceptance

Publication, exact registry installation, stopped-service configuration replacement and live inputs are pending. The intended host acceptance uses new channel messages, actual intake receipts and the host's natural batch interval. No historical failed input is automatically retried. An SDK ticket, a persisted host queue item, a business result and a delivered channel message remain separate facts.
