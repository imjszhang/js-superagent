# Scoped work-result coordination

The `0.18.0-alpha.0` contract replaces the broad context for `result`, `report`, and `ended` events that already require coordination. Recorded events remain recorded. Operator questions, human answers, management, subscriptions and explicit request routing keep their separate semantics. Applications keep their own queues and business schedules.

A work-result attempt receives the original event and a bounded view of its target. It does not receive the project's other tickets, recent-event window or omission counts by default. Worker reports are anchored to their original assignment/run; review reports and ended events use their own structured producer identity. A missing target is an inspection or authority failure, not permission to choose the most recent ticket. A legitimate event without a target starts with an empty ticket view and can request authorized records through `readContext`.

The host records dependencies for everything exposed, including initial facts, extra records, search membership, missing records, and pagination. An unrelated ticket progressing cannot invalidate an independent notice; an actually read record changing can. Models cannot declare `usedIds` to remove dependencies. Host facts use their existing semantic versions and ticket/domain/assignment identities; the SDK does not parse application-specific fields or ask an application to publish a new heartbeat protocol.

## Terminal results and execution cleanup

The published `0.18.0-alpha.1` release separates the scoped result's business status from the producer's execution-lane cleanup. A final report and result event can already be committed while that same Worker still owns its lane. The result's default ticket card ignores only leases whose public ticket, domain, assignment and run match its verified `ready`, `dropped`, `blocked` or `failed` Worker anchor, have `resultCommitted: true`, and do not hold background work. It scans every lane; any other lease for the target still makes the scoped status `running`.

With no relevant active lease, status follows the existing current business-state rules. A result does not force `completed`: cancellation, interruption, pending inputs, attention and failed reports keep their normal priority. Replacement domains and runs remain distinct from the original producer. The same status rule applies after material-body redaction and does not restore omitted content or weaken disclosure checks.

Public ticket status, detailed reads and the read-only observer continue to show retained execution ownership until cleanup actually releases it. An explicit expanded `readContext` ticket read likewise keeps its existing live-record dependencies. The exception changes only the default work-event card; it neither releases a process/lease early nor delays ownership cleanup. Schema, execution deadlines, retry limits, receipts and application scheduling remain unchanged.

## Assessor contract

Registered assessors that handle work results declare `workEventContextVersion: 1` and implement `handleEvent(input)`. The host passes `contextContract: {kind: 'work-event', version: 1}`. Codex App-server, DSH SDK and Cursor use the same shared turn assessor and host validation. A custom assessor without this capability remains usable for its existing candidate/operator roles, but a work-result event becomes explicitly unsupported. There is no broad-context fallback or automatic provider replacement.

The output remains the existing coordination action schema. A report may still propose authorized `notify`, `note`, or `requestStatus` actions; it does not gain permission to create work, answer for a person, or cancel a ticket. Cross-ticket coordination first reads its target and then satisfies that action's current authorization and material-flow rules. An omitted ticket means it is outside the current view, not that it does not exist.

Each work-result event and generation has its own native session scope. Reads and output corrections can continue that attempt's session; other events and new attempts cannot resume it or an old broad coordinator session. Custom assessors must use only the supplied input/session and host `readContext`, and must not maintain their own shared transcript that bypasses this scope. Original Worker sessions are not replaced.

## Commit and delivery

The host checks owner/generation, event identity, effective deadline, current authority, source/destination, exposed facts and material provenance before applying any action. Related material content still requires valid disclosure and freshness; unrelated material observations do not become a whole-project lock. All actions, receipts and the completed event commit in one transaction. A failure rolls them all back; the transaction never performs a remote send.

Outbox delivery retains stable event/action/receipt identities and channel deduplication. Permission and material destination are checked again before sending. A coordination event marked `completed` means its actions were committed, not that an external recipient received them. Local receipts, channel pending/sent/dropped state and platform delivery evidence remain distinct. A sending failure never reruns the original Worker or application business operation.

## Diagnostics and retry

Trusted authority/authentication failures are not retried as stale context. Only a host-established dependency conflict or runtime interruption can request bounded reassessment. An active pause, stop or runtime abort records `execution-control/interrupted` and leaves the same event pending while its original retry budget remains. Resume or reopen uses a new generation without renewing the deadline or attempt limit; the interrupted attempt commits no actions. Current owner, policy, route and material authority are checked first, so a simultaneous revocation remains terminal and an obsolete owner cannot write a failure. Reads, output repair and automatic retry share the original cycle deadline and attempt limit; neither a restart nor a schema upgrade renews them.

Failure history records bounded diagnostic identifiers, versions and attempt information without material bodies or credentials. Success clears current errors while retaining earlier failures. SDK status, CLI, HTTP and the management view distinguish historical errors from the current outcome. Reading an old completed record with residual error fields does not rewrite its history or send a new receipt.

## Upgrade and historical state

The new execution contract uses database schema 18. The `0.17` writer rejects it before writing. Stop affected services, confirm their owners and guardians have exited, and use the standard consistent-backup and `upgrade` workflow. An upgrade does not invoke a model, create business work or send a message.

- Recorded and completed events are not rerun; failed/unsupported events are not automatically recovered.
- Pending work results adopt the new context on their next valid attempt, preserving original identity, source, counters, deadline, next-at time and history. An exhausted old event remains exhausted.
- Already committed Outbox work continues with its original receipt and destination. Sent, dropped or unknown deliveries are not recreated.
- Old native session/provenance records remain audit history and are not resumed by new work-result attempts.
- Once new input, execution or sending has occurred, do not restore an old database or simply downgrade the package over it.

Database schema 18 does not change `materialCapabilities().schemaVersion === 15`, which identifies the material protocol. The read-only observer accepts the new database schema without initializing or migrating it. Applications need not read private coordination records or add a new scheduler.

Validation covers concurrent unrelated progress, related dependency changes, target and material authority, fresh sessions, mixed actions, duplicate delivery identities, diagnostics, schema migration and old-writer rejection. Offline adapter and host tests do not establish real-provider latency or platform delivery; those require separate deployed acceptance.
