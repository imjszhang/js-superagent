# Phased job lifecycle validation

This change removes the old manager-age tool window. Runtime execution is gated by the admitted run's deadline; command/child execution, assignment background settlement and human-preview leases have distinct bounds. Historical tasks and receipts are retained without replay. Consumer collection intervals are outside this SDK.

## Source validation

- [PR CI](https://github.com/imjszhang/js-superagent/actions/runs/46286765540) passed **1,973 Node tests**, **154 core tests**, **154 SQLite tests**, and **160 minimum-supported Node 22.13 contracts**, with no failures or skips. [Main CI](https://github.com/imjszhang/js-superagent/actions/runs/46288148848) and the [publishing workflow](https://github.com/imjszhang/js-superagent/actions/runs/46288177760) also succeeded at the released source.
- Separately, local minimum-supported Node 22.13 validation passed **325 targeted tests** with no failures, cancellations or skips. This is a broader focused selection than the 160-contract CI job, not a full Node 22 runtime run.
- Type declarations, core boundary check and clean package consumer passed.
- Core and SQLite suites: 154 tests each passed.
- Managed-job and lifecycle suites: 57 passed, including 15 new phase/permission/diagnostic cases.
- Execution-budget suite: 26 passed, including real manager safe retry and cleanup-hook failure.
- DSH bridge, handoff and resume-rebind failures were checked with local fake native executables; HTTP 403 and hung rebinding settle owned processes before rejecting.
- Schema 17, existing-state observer, CLI and historical-record preservation tests were updated for the new writer boundary. Obsolete settings are replaced only through a stopped, revision-checked public configuration write.
- Consumer candidate checks: knowledge intake 172 unit tests plus one isolated actual-command intake; skill 60 and longrun 213 candidate tests, including minimum Node 22.13. These are source candidate results, not registry or live-channel evidence.

The first full macOS runtime pass exposed stale schema expectations (updated and rerun separately) and three native directory-watch tests that also fail unchanged on the pre-change baseline. A bare Node directory watcher under both the temporary filesystem and a private home directory received no events while a file watcher did receive changes. This is an observed local event-delivery limitation, not proof of its OS-internal cause. Do not replace these tests with mocks or change production reconciliation to hide it. The original real-event tests subsequently passed in PR CI, including cross-process commit observation, completed-work subscription cleanup and WAL/replacement detection. No mocks, weakened assertions or production reconciliation changes were used to hide the local limitation.

## Published package validation

`js-superagent@0.17.0-alpha.0` was published through [trusted workflow attempt 1](https://github.com/imjszhang/js-superagent/actions/runs/46288177760/attempts/1) from `d93cde3bc749fcaecfc8a5031fe8717985fb42b7`. The final tested archive, workflow artifact and registry archive are byte-identical: SHA-256 `54b88df1020a50ef7caab4aeda9221af2c679543821870f5639208959761658f`.

An independent clean consumer on Node 24.22.1/npm 11.19.1 installed the exact registry version with lifecycle scripts disabled and verified its lockfile integrity, CLI/SDK version and observer capability. The missing-state probe rejected access without creating runtime state. Registry signature and signed provenance verification passed; the provenance identifies the same archive, source commit, repository, `publish.yml`, main ref and workflow attempt. At verification, `alpha` pointed to `0.17.0-alpha.0` and historical `latest` remained `0.14.0-alpha.0`. The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.17.0-alpha.0) retain the verified workflow archive and manifest; see the [publication record](releasing.md#0170-alpha0-publication) for artifact identities.

## Deployment and live acceptance

Publication and clean registry installation do not update existing deployments or establish host business success. Stopped-service configuration replacement, schema/session checks and live inputs require separate host-owned acceptance. The intended host acceptance uses new channel messages, actual intake receipts and the host's natural batch interval. No historical failed input is automatically retried. An SDK ticket, a persisted host queue item, a business result and a delivered channel message remain separate facts.
