# Routing and execution lifecycle validation

The `0.16.0-alpha.0` candidate keeps three independent contracts: version-1 explicit routing and its state schema, process ownership, and an execution attempt's effective deadline. None changes a consumer's business queue or schedule. Installation, opting in, publication and live channel delivery are separate acceptance steps.

## Reproducible checks

Run `npm run check` on Node 24. It includes release metadata, upstream core provenance, build, declarations, the Node runtime suite, core and SQLite suites, and a clean-package consumer. Runtime test files run serially because their real process, identity, Git and workspace fixtures share host resources with wall-clock budget assertions. Four-file runs on constrained macOS CI still caused unrelated deadline fixtures to exhaust their real budgets. The runner now isolates whole runtime files; core and SQLite suites retain their existing execution settings. No per-test deadline or assertion was relaxed.

The minimum-Node CI job additionally runs storage, queries, effects, observer, explicit-routing, execution-budget and process-tree contracts on Node 22.13.0. The local focused minimum-Node check passed 75 tests before the final review corrections; it is not a claim that the whole runtime suite ran on Node 22.

Focused tests cover:

- Original operator/source identities, atomic accept/attach/ignore/stop, no second candidate assessment after direct acceptance, repeated input, source batch granularity and host-parsed stop targets.
- Default legacy behavior, unsupported-assessor rejection, schema 16 observer/setup/patrol compatibility, persistent one-way defer, manual recovery cycles and retained material provenance.
- Unrelated observations versus actual read dependencies, including missing records, query membership, pagination, changed target authority and withdrawn material access.
- All three native read-only routing adapters with local fake executables. These establish protocol behavior without calling a model or a live channel.
- PID/birth reuse, reordered ownership transfers, asynchronous stale scans, guardian failure, independent cleanup, child-close evidence and preview/handoff leases.
- Admission, shared readiness, preflight, reads, correction/retry, child and recovery budgets; timely results followed by slow cleanup; explicit cancellation; late results; reused completion objects; and unchanged default-budget/session configuration.

Independent review reproduced and corrected ownership-transfer loss, an operator stop-target substitution, missed schema gates, an expiring deferred recovery cap, child deadline cancellation during cleanup, Cursor output replacement after its terminal result, reused old completion receipts and default native timeout renewal. Their regressions remain in the ordinary suites. The command-identity fixture uses an explicit registration/release handshake rather than racing an instantaneous process; it still requires both real registered identities and verified exit.

## Consumer and performance evidence

The first unpacked SDK/scheduler candidate combination passed the skill's 60 tests and scheduler's 213 tests, with no skips. A separate host integration passed 164 tests and an additional actual-command intake fixture. These consumer results establish the optional public binding boundary; they neither gate the SDK on that application's private rules nor establish publication or real external delivery. Final registry installation must verify the exact archive separately.

Process timing samples and their limits are in [process cleanup](process-cleanup.md). Routing removes a redundant semantic assessment for eligible explicit work; bounded reads and corrections can still need additional model turns. No test establishes a particular provider startup latency or guarantees that every request can avoid a genuine stale dependency.

The first local full check used automatic 32-CPU file concurrency and produced timing failures. It was stopped and its partial results retained, not recorded as a passing check. The subsequent complete local Node run used four files at a time and recorded 1,929 passes and six failures out of 1,935, with no skips or cancellations. Two assertions still treated the newly supported schema 16 as unknown; they now reject schema 17 and the storage/maintenance files passed 14/14. One file could not import `dist/core/index.js` because a concurrent local archive preparation rebuilt that directory; sequential build and rerun passed all four tests in that file. The core and SQLite suites each passed 154/154, and clean-package smoke passed separately.

The remaining three failures are the unchanged native directory-event tests in `test/state-watch.test.mjs`, also observed before this change. An isolated serial rerun reproduced them; bare Node directory-watch probes on the local host delivered no events, while a watch on the changed file did. This local filesystem limitation does not turn that full run into a passing check. Periodic reconciliation is tested separately by consumers; native event assertions remain enabled and unchanged in release CI. The final CI run and archive manifest identify the fully tested release source. No test timeout was increased or test skipped to hide a failure.

## Final CI corrections

Complete macOS CI exposed an actual preview startup race: a command could start listening before its guardian's asynchronous PID/birth registration was durably saved. The manager now awaits that internal receipt, bounded by the existing cancellation/deadline, then rechecks current token, status, authority and process identity before and after the unchanged listener/HTTP verification. It does not renew an exhausted budget or add a public control field. Seven deterministic delayed-IPC regressions cover successful registration, cancellation, original deadline, early command exit, authority withdrawal, failed persistence and an incorrect PID birth. These passed 7/7 on Node 22.13; the related preview/verification/runtime group passed 31/31 on Node 24, including the original 900 ms launch-deadline fixture.

The verification facts fixture now waits for durable ownership acknowledgement before its short-lived command exits, preserving its exact five-state assertion and adding the child PID evidence check. It passed 9/9 on both supported Node versions. An isolated nested-child diagnostic completed normally, and separate slow-preflight and active-child-command probes both exhausted the original five-second budget while clearing all ownership and slots. The original CI timeout lacked phase evidence, so these probes do not claim its exact cause; the nested fixture now reports a saved terminal failure immediately instead of waiting only for success. Its timeouts remain unchanged.
