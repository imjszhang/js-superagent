# Scheduling validation for 0.15.0-alpha.20

The scheduler changes are generic runtime behavior. The core provenance remains unchanged, and consumer business queues and batch intervals are not part of this implementation.

## Behavioral coverage

- Store queries preserve active/open selection, order, returned copies and literal prefix semantics. Commit callbacks are discarded on rollback, merged across successful savepoints, and isolated from commit success when a callback fails.
- Effects skip writes for empty, future and unsupported queues. Recovery still checks dead owners before the ready check and rechecks tokens in the transaction. Priority comparators see all eligible rows; cancellation, generations and retry deadlines remain authoritative.
- Runtime tests use a 60-second fallback to prove committed intake, released child capacity, pause/resume and control completion can trigger the next pass themselves. Blocked coordination and recovery do not create microtask loops. Stop invalidates queued passes from an old loop.
- Notification tests cover dirty versions, rollback, bounded snapshot retries, explicit full reconciliation, startup compensation and stopping during machine preparation. With the only Worker occupied, 101 due notifications pass the 100-message drain boundary without waiting for the 60-second fallback.
- Existing assessment-refresh tests protect a subtle fast-path boundary: after an invalid supplementary input is rejected, the surviving primary input must still enter its next evaluation. Checking for an empty worker queue cannot skip `evaluateDue()`.

Targeted validation passed: 16 event/notification tests, 46 assessment-refresh tests, 15 Store tests, 19 Effects/owner tests, and 26 coordination/control tests. Full release checks and clean package integration are also required before publication; the release workflow and retained manifest identify the exact published source.

The final alpha.20 publication completed those release checks: 1,811 Node tests and both 154-test core/SQLite suites passed. Exact archive identity, registry signatures/provenance and separate generic/consumer acceptance are recorded in the [publication record](releasing.md#0150-alpha20-publication).

The Store/Effects compatibility group (`storage`, `store-queries`, `effects`) passed 29/29 on both the minimum supported Node 22.13.0 and Node 24.22.1. This includes NUL-containing metadata keys: SQL prefix results still apply literal matching to the strings returned by SQLite, preserving the earlier API behavior on Node 22.

## Empty runtime observation

An isolated empty project was measured sequentially for approximately five seconds on Node 24.22.1. Both versions used their default `start()` settings, a registered fixture Harness, and no source, channel or model calls. Initialization, preparation and shutdown were excluded; start was included. Baseline source was `40ea4e0` (the startup-timeout patch without scheduling changes).

| Observed operation | Baseline | Candidate |
| --- | ---: | ---: |
| Store atomic calls, including nested calls | 661 | 14 |
| Execution metadata writes | 50 | 0 |
| Notification history reads | 100 | 0 |
| Full ticket metadata reads | 50 | 0 |
| Process CPU time | 1376 ms | 94 ms |
| Event loop p95 delay | 31.23 ms | 12.08 ms |

This is one short local observation, not a throughput guarantee. CPU and latency depend on host load. The deterministic regression assertions are the empty-queue write checks and the event-driven progress tests. A previous sample taken during unrestricted parallel tests was retained separately and was not used for these timings.

The lower-frequency fallback still discovers other processes' writes and due retries. It is not a replacement for machine lease heartbeats, a consumer's business scheduler, or verified delivery receipts.
