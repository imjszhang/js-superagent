# Changelog

## 0.18.0-alpha.11 — 2026-12-19

- Honor the optional private JS Mesh interpreter pin when installing a background service. Reject conflicting Node paths, unsafe pins and drifted launch environments before start or restart.
- Keep stop and uninstall available for recovery. Unenrolled projects retain normal runtime selection. No changes to project data, schema or schedules.
- Include the Cursor Agent DPoP key-unavailable classification previously merged in #48.

## 0.18.0-alpha.10 — 2026-12-15

- Adapt the `dsh-sdk` native profile and version ladder in `src/drivers/dsh.mjs` and `src/drivers/dsh-versions.mjs` for `@deepseek-ai/dsh@0.3.0-rc.2` while preserving backward compatibility with earlier supported `0.2.x` releases (#46).
- Deduplicate `{ pid, host, unknown: true }` fallback guardians across `registerChildOwner`, `addGuardianOwner`, coordinator/slot registrations, and `runVerification` persistence callbacks (`src/runtime-owner.mjs`, `src/runtime/jobs.mjs`, `src/index.mjs`, `src/runtime/machine-guard.mjs`) so transient capture failures or terminal `persist()` calls never accumulate duplicate lock-holding entries (#47).
- Add bounded local `ESRCH` recovery in `inspectRuntimeOwner` and `src/machine-coordination.mjs` guardian checks so stale local `{ pid, host, unknown: true }` entries whose PID is proven absent by kernel `ESRCH` recover cleanly on settle and startup, while keeping live/reused PIDs, `EPERM`, remote hosts, and malformed modern identities strictly fail-closed (#47).

## 0.18.0-alpha.9 — 2026-12-15

- Harden native process birth inspection in `src/process-identity.mjs` (`nativeBirth`) by fast-pathing kernel `ESRCH` via `process.kill(pid, 0)`, increasing `ps` timeout from `1500ms` to `5000ms`, and retrying once on `ETIMEDOUT` so heavy host CPU load does not misclassify live or exited processes as `unknown`.
- Guard `registerChildOwner` in `src/runtime-owner.mjs` so redundant child process registrations that hit a transient `unknown: true` probe preserve an already-recorded valid non-dead guardian identity for the same PID instead of appending a permanent `unknown: true` lock-holding entry, while keeping fail-closed behavior on PID reuse after a dead prior incarnation.

## 0.18.0-alpha.8 — 2026-12-14

- Honor `supportedResultFormat: "structuredContent"` on Codex App Server dynamic tool call responses in `src/drivers/codex-app-server.mjs` (`toolReply`), returning structured JSON objects when requested by newer Codex CLI runtimes (e.g. `codex-cli 0.177.x` JS `exec` tool orchestrator) while preserving legacy `contentItems` (`inputText`) serialization when omitted.
- Include `jobId` alongside `id` in managed job tool payloads (`jobView`) so callers reading `result.jobId` or `result.id` receive the job identifier consistently.
- Add read-only `js_superagent_job_list` dynamic tool returning up to 50 managed job views for recovery/inspection without starting duplicate jobs, rejecting unexpected arguments with `category: "invalid-arguments"`.

## 0.18.0-alpha.7 — 2026-12-13

- Initialize brand-new project SQLite databases directly at schema 18 (`PRAGMA user_version = 18`) with `runtime:minimum-version` (`0.18.0-alpha.0`) and bound `instance:identity` written atomically during `init` and `project reinitialize`, so read-only project observation (`openProjectObserver`), `setup check`, and downstream tooling succeed immediately after fresh `init` without requiring `upgrade`.
- Preserve fail-closed backward compatibility for existing pre-18 databases: read-only observers and `init()` never silently auto-migrate existing databases (schemas 2–17), legacy v1 databases continue upgrading to schema 2 with `.v1-backup` and require explicit `upgrade`, and unknown schemas (`> 18`) continue to be rejected without mutation.
- On macOS, attach an advisory WAL file watcher (`state.sqlite-wal`) alongside the directory watcher in `watchStateChanges` so in-place SQLite WAL commits on already-initialized schema-18 databases reliably deliver change notifications without leaking watcher handles.

## 0.18.0-alpha.5 — 2026-12-12

- Replace exact native CLI version locks with forward-compatible minimum-version checks across Codex, Cursor, and DSH adapters while keeping all fail-closed protocol, structural, and session-binding guarantees intact:
  - Codex (`codex-history.mjs`): accept `codex-cli >= 0.166.0-alpha.5.1` for both the active CLI and `thread.cliVersion` in `thread/read`, enabling `retry` and recovery across Codex CLI upgrades (e.g. `0.173.0` sessions inspected on `0.177.3`).
  - Cursor (`cursor-versions.mjs`, `cursor-home.mjs`): accept CalVer CLI releases `>= 2026.11.05-86047df` and allow forward-compatible session resumption while still rejecting downgrades and unsupported builds.
  - DSH (`dsh-versions.mjs`, `dsh.mjs`): accept SemVer releases `>= 0.2.1-rc.5` (with native handoff `>= 0.2.2-alpha.2` and team/Office tool blocking `>= 0.2.2-rc.5`), while retaining immutable per-session `cordis.patch.yml` profile version bindings.

## 0.18.0-alpha.4 — 2026-12-08

- Add optional boolean `holdSlot` on trusted managed command profiles (`kind: 'command'`) so `wait()` keeps the parent scheduling slot held while waiting on that command (and while any non-preview `holdSlot: true` command remains active in the same manager). Strictly serializes isolated `worktree`/`copy` executions when `maxWorkers` is `1` without acting as a cross-worker mutex when `maxWorkers > 1`.
- Preserve existing `profileDigest`, SQLite schema 18, and default yield/reacquire behavior when `holdSlot` is omitted or `false`. Reject non-boolean values and reject `holdSlot` on `kind: 'agent'` profiles.
- Re-check `assertWait` under `releaseSlot: false` for finite machine execution budgets so `holdSlot: true` commands run without deadlock while conflicting child-agent waits fail fast with `MACHINE_CHILD_CAPACITY`.

## 0.18.0-alpha.3 — 2026-12-06

- Fix isolation preflight with ChatGPT bundled Codex 0.174.0-alpha.17 by using ordinary stdio startup and the existing initialize identity handshake.
- Verify compatibility with standalone Codex 0.173.0 and cover managed-auth startup flag rejection in regression tests.

## 0.18.0-alpha.2 — 2026-11-30

Published through the verified GitHub trusted workflow; see the [source, archive and validation record](docs/releasing.md#0180-alpha2-publication). Deployment remains separate.

- Unify explicit-routing field guidance and validation across adapters. Correct malformed deferrals with precise field errors while preserving their routing decision and original host identity. Keep authority checks, two-correction limit and shared deadline unchanged.
- Record host-owned routing call/format-correction counts separately from outer coordination attempts. Count only initiated calls after budget checks and retain counts when a newer failure cause takes priority.
- Preserve original intent and authority during repair while allowing host-required branch changes; retain the kind for irrelevant-field corrections. Cover incomplete input, unread targets, explicit stops, expiry boundaries and failure-cause replacement in synthetic regressions.

## 0.18.0-alpha.1 — 2026-11-30

Published to npm `alpha` through the verified GitHub trusted workflow. See the [publication record](docs/releasing.md#0180-alpha1-publication) for exact source, archive and provenance. Deployment and real channel delivery remain separate checks.

- Keep a terminal Worker's result coordination stable while that same run releases its execution lane after committing its report. Match the original public ticket, domain, assignment and run, require `resultCommitted: true`, and retain any background-held or other active lease as running.
- Derive the scoped status from current business state rather than assuming completion. Preserve cancelled, interrupted, queued, waiting and failed outcomes, material redaction, actual expanded-read dependencies and authority checks. Public ticket/observer status continues to represent retained execution ownership.
- Keep schema 18, receipt identities, retry budgets and consumer batch schedules unchanged. Add synthetic cleanup-race and boundary regressions to the minimum Node 22.13 CI suite; see [validation](docs/work-event-validation.md#terminal-run-cleanup-regression).

## 0.18.0-alpha.0 — 2026-11-30

Published to npm `alpha` through the verified GitHub trusted workflow. See the [publication record](docs/releasing.md#0180-alpha0-publication) for the original source, archive and provenance; deployment remains a separate step.

- Replace broad project snapshots for coordinated result/report/ended events with event-scoped input, verified host dependencies and isolated per-attempt sessions. Preserve bounded cross-ticket reads and authorized multi-action coordination.
- Require workEventContextVersion 1 from work-event assessors. Keep event, material, target, authority, deadline and Outbox checks; unrelated progress does not invalidate an independent result.
- Persist attempt diagnostics atomically, distinguish authority from retryable context changes, and separate current status from historical errors in SDK/CLI/HTTP/UI.
- Advance runtime state to schema 18 without replaying completed/failed work, resetting pending deadlines or replacing receipt identities. Consumer business schedules and queues remain unchanged.

## 0.17.0-alpha.0 — 2026-11-30

- Replace the manager-age job deadline with a run-scoped tool permit bound to the shared execution budget after machine admission. Completion, cancellation and stale run callbacks cannot start new work.
- Remove `limits.maxDurationMs`. Command and child deadlines begin at job startup; assignment background settlement and preview TTL use separate explicit limits. Preserve child continuation deadlines, process ownership and request deduplication.
- Fence phased lifecycle state at schema 17, reject obsolete settings before execution, and expose read-only job settings for stopped-project configuration replacement. Historical business results remain intact; no automatic retry or replay.
- Apply the lifecycle contract to Codex/DSH managed tools and DSH native handoff, with bounded diagnostics and independent preview ownership. Consumer queues and batch intervals are unchanged.

## 0.16.0-alpha.0 — 2026-11-29

- Add versioned explicit-request routing with host-owned original-input identity, scoped freshness checks and an opt-in coordinator mode. Legacy coordination and inferred assessments remain supported.
- Use verified process-tree cleanup without an unconditional grace delay, asynchronous snapshots, identity-preserving supervision and awaited fallback cleanup.
- Enforce absolute execution deadlines across machine admission, bounded assessment and native drivers, preserving existing task-specific budget origins and cleanup ownership.
- Explicit mode requires assessor capability version 1 and state schema 16. Default legacy initialization stays on schema 15; reverting the mode does not downgrade state. Preserve original stop targets, material provenance, manual recovery cycles and legacy session bindings. See the explicit-routing, process-cleanup and execution-budget guides for adoption boundaries.

## 0.15.0-alpha.23 — 2026-11-29

- Correct alpha.22's overstrict Codex coordinator compaction validation: consume the lifecycle method, item type, string identifiers, active thread/turn and absence of an RPC request ID; ignore unused metadata on the native protocol's open objects. In particular, accept the optional `contentTokenCount` on completed notifications.
- Preserve tool/approval denial, unknown-item rejection, structured-result selection, inspection-only failures and cancellation cleanup. Metadata cannot dispatch a tool or replace a classification result; coordination freshness, retries and other Harness adapters are unchanged.
- Derive separate start/completion fixtures from the actual Codex `0.171.0-alpha.13.2` generated protocol, with `0.135.0` as an older comparison. Cover nullable/numeric completion telemetry, opaque string identifiers and future metadata alongside the existing scope and capability rejection cases. Alpha.22's historical test results do not establish compatibility with the completed frame discovered in subsequent live acceptance.

## 0.15.0-alpha.22 — 2026-11-29

- Accept normal Codex coordinator `contextCompaction` start/completion notifications after validating their shape, optional timing metadata and active thread/turn identity. Preserve the same native session and wait for the actual structured decision after compaction.
- Keep execution tools, approval requests and unknown items blocked. Distinguish forbidden capabilities, unsupported requests/items and invalid or mismatched control events with bounded private diagnostics instead of labeling every rejection a tool attempt.
- Cover candidate assessment, resumed work-event notification, malformed/foreign frames, actual tool denial, runtime inspection-only failure handling and cancellation cleanup using isolated protocol fixtures. Worker permissions, other Harness adapters and coordination freshness/retry policy are unchanged.

## 0.15.0-alpha.21 — 2026-11-29

- Expose a public existing-state project observer with read-only SQLite sessions, coherent ticket snapshots, batched host-reference lookup and host-fact previews. Observations never initialize, migrate, recover or start execution.
- Pin project, instance and database identity, validate before and after reads, and fail closed on missing or replaced state. Native file events remain advisory; consumers own their periodic reconciliation policy.
- Share ticket status and host-fact binding validation with the writer runtime, and remove implicit prompt initialization from detailed reads. Preserve existing execution and notification semantics.
- Cover cross-process commits without file hints, identity replacement, snapshot consistency, ambiguous references, unchanged facts and public types using isolated synthetic projects.

## 0.15.0-alpha.20 — 2026-11-29

- Give Codex app-server session start/resume a separate validated 120-second startup timeout; preserve the 30-second ordinary RPC timeout and the total execution cap.
- Wake the shared, driver-independent scheduler after committed ingress, effect/coordination/control changes and released capacity. Coalesce local hints and use a 2-second default fallback for external writers and deadlines; explicit polling intervals remain supported.
- Skip empty/future effect claim transactions and worker reservations, filter active/open/literal-prefix reads in SQLite, and retain full priority ordering, generation checks, conservative owner recovery and transaction fencing.
- Reconcile dirty operator attention with bounded retry and periodic full compensation; explicit notification flush retains full reconciliation. Preserve durable delivery receipts, stop/restart isolation and pause behavior.
- Add isolated regression coverage for transaction callbacks, concurrent claims, event-driven lanes, notification retries and loop lifecycle. These changes introduce no Collector business dependency and do not alter consumer batch cadence.

## 0.15.0-alpha.19 — 2026-11-28

- Reserve each Feishu App for one project in the per-user machine registry, including legacy registered configurations and concurrent claims; reject cross-project configuration and service startup before opening a competing channel.
- Preserve App ownership across stop/disable/config removal; add read-only binding status and explicit settled release, recover interrupted configuration reservations, and keep project tasks, receipts and history intact.
- Cover same-App conflicts, legacy configuration repair, state-home changes, concurrent initialization, failed publication and service lifecycle; isolate default machine state for tests.
- Ignore only unindexed legacy registrations whose project root and configuration are both provably absent and whose recorded process owners have all exited; preserve every registration and audit record, restore checks when the root returns, and never drop saved App ownership or treat permission errors as absence.

## 0.15.0-alpha.18 — 2026-11-28

- Use stable machine, boot-session, PID-namespace and process-start identity for durable execution, coordinator, operation, effect, source and managed-job claims. Hostname changes and reboots no longer strand newly written claims.
- Preserve complete native handoff and guardian identities across recovery. Do not recapture an old PID or discard a new incarnation merely because its numeric PID matches an older record.
- Treat hostname and legacy boot diagnostics as best-effort for v2 identities. Missing legacy evidence, foreign machines, unknown namespaces and incomplete records remain unverifiable instead of authorizing takeover.
- Add regression coverage for hostname changes, reboot, PID reuse, failed diagnostic probes, native handoff, managed jobs, maintenance and legacy compatibility. Existing tasks and state require no schema rewrite; see [process ownership](docs/process-identity.md).

## 0.15.0-alpha.17 — 2026-11-27

- Remove private host deployment evidence from public documentation and add a documentation privacy regression check.

- Add exact DSH `0.2.2-rc.5` SDK, history, native handoff and preview compatibility; retain the two older supported versions and reject unverified releases.
- Disable newly bundled native agent-team and Office plugins alongside the existing plugin manager, scheduler and interaction restrictions. Preserve literal `session/prompt`, scoped host tools and coordinator/host-only permissions.
- Keep older profile bytes and version bindings unchanged. Test explicit coordinator executable changes, new session selection and rollback through the existing public settings API; do not migrate Worker sessions automatically.
- Extend profile, session, cancellation, history and handoff regressions plus opt-in native loopback acceptance. See [DSH compatibility and migration](docs/dsh-rc5-compatibility.md) for deployment and dependency-security limits.
- Preserve the live business-report agreement check during DSH native recovery. A valid JSON report with conflicting state, question, recipient, artifacts or answers enters the existing bounded final-report repair instead of being recovered as completed; explicit repair lineage retains verified tool evidence across final-only continuations.

## 0.15.0-alpha.16 — 2026-11-27

- Persist bounded host project/ticket query facts and atomic original task references; retain explicit domain/assignment identity, saved times, semantic no-op publication and historical generations.
- Prioritize active coordinator work and provide permission-safe, freshness-aware facts through the existing bounded reader. Keep project facts and native sessions restricted to authenticated operators.
- Preserve cancellation source, reason and authenticated actor separately from the unchanged DSH human/stopped category; reject stale domain/assignment stops.
- Queue one fixed Outbox receipt for newly terminal operator coordination failures, with route/generation revalidation. Preserve retry policies and historical records; no new work, Worker input or replay is introduced.
- Add identity, no-write, active-work visibility, material freshness, route withdrawal and failed-event regressions. See [host context](docs/host-context.md).

## 0.15.0-alpha.15 — 2026-11-16

- Record stable machine, boot-session and PID-namespace identity for service processes, machine leases and maintenance owners; hostname changes and prior-boot PID reuse no longer strand v2 owners.
- Share the identity inspector between service control and independent wrapper startup; preserve live/unknown owner protection and conservative legacy receipt handling.
- Add rename/reboot, foreign-machine, unavailable-probe, PID reuse, lease reclamation and actual wrapper/child lifecycle regression coverage. See [process identity](docs/process-identity.md) for upgrade and legacy boundaries.

## 0.15.0-alpha.14 — 2026-11-16

- Describe a material-protected message withdrawal without claiming that the ticket failed, its final result was not delivered, or a new investigation is required.
- Keep exact legacy notice text verifiable with its retained digest, preserving queued messages, receipt identities and restart deduplication. New notices use the corrected fixed text.
- Preserve material authorization and freshness checks, Engine behavior, delivery rules, configuration, budgets and retry counts.

## 0.15.0-alpha.13 — Released 2026-11-16

- Project the original text of current execution inputs into one shared bounded Worker view, including inputs attached or fanned out before launch. Preserve record identities, require version-matched full consumption, and keep native pending-input adoption separate.
- Prioritize required current inputs inside the existing context limits and expose complete, truncated and missing coverage with the existing read references. No configuration, budget or retry limit is added.
- Record the host-verified `WORKER_INPUT_UNREAD` / `host-context-unread` failure without falsely attributing it to budget exhaustion. Keep the blocked report and original unread inputs; do not invoke business coordination or native automatic recovery.
- Atomically retain a fixed, content-free host failure notice for the original authorized route. Validate run, assignment, fault, template and channel identity before sending; use existing Outbox delivery and deduplication. Ordinary model reports and historical failures do not qualify.
- Withdraw superseded notices only before a proven first send. Preserve uncertain or accepted remote delivery facts, and prevent an uncertain superseded notice from blocking a later authorized result. No notice creates attention, a new task or an automatic retry.

## 0.15.0-alpha.12 — Released 2026-11-15

- Scope running assessment invalidation to the context actually exposed, while retaining conservative native-session isolation and source authorization.
- Distinguish a material binding from disclosed material body content so normal worker reads do not invalidate metadata-only routing cards.
- Freeze exposed material proofs and preserve bounded invalidation evidence when the existing two-refresh allowance is exhausted.
- Preserve candidate target checks, Engine ownership, Feishu intake, Worker execution and original-request recovery; no new configuration or retry counts.

Details: [Assessment context boundaries](docs/assessment-context-boundaries.md).

## 0.15.0-alpha.11 — Released 2026-11-15

- Align candidate context references with the host-authorized record view so enabling material protection does not advertise unreadable thread records.
- Preserve the original operator request while providing bounded, source-bound conversation context for routing; keep material provenance, freshness and destination checks.
- Distinguish unavailable assessment context from actual material authorization refusal, retaining original request recovery and durable receipts.
- Preserve prototype domain ownership, Worker execution, material grants and longrun settlement boundaries; no new access settings or automatic replay of historical failures.

Details: [Assessment context boundaries](docs/assessment-context-boundaries.md).

## 0.15.0-alpha.10 — Released 2026-11-14

- Retain bounded Feishu read failure reasons, allowlisted transport codes, HTTP status, failure stage, elapsed time and timestamp without retaining credentials or message content.
- Distinguish read deadlines from stop/caller cancellation even when the official SDK reports a generic cancellation; retain the original error and dispatched-write lifecycle.
- Carry safe diagnostics through persisted source state, business health and bounded service summaries; distinguish known local validation errors from network/API failures.
- Preserve cursor recovery, admission, ordering, deduplication, timeouts, request budgets and retry counts. No new configuration or performance changes.

Details: [Feishu history diagnostics](docs/feishu-history-diagnostics.md).

## 0.15.0-alpha.9 — Released 2026-11-13

- Classify host-confirmed changes to an authorized candidate ticket snapshot separately from missing targets, revoked authority, changed routes and input ownership conflicts.
- Recheck hard refusals before material invalidation and before consuming the existing two-refresh allowance; preserve the original evaluation deadline, input and fresh assessment sessions.
- Retain bounded target/version diagnostics across native callback error copying, and keep exhausted requests available for explicit recovery without replaying historical failures.
- Preserve the prototype domain, Feishu admission and worker ownership rules. No configuration, retry-count or material-access changes.

## 0.15.0-alpha.8 — Released 2026-11-13

- Add GitHub Actions trusted npm publishing with an isolated publishing job and no stored npm token.
- Publish the exact package validated on macOS, checking its source commit and integrity; safely verify repeated runs without republishing an existing version.
- Keep publication explicit and limited to main. No runtime, skill or project configuration changes.

## 0.15.0-alpha.7 — Released 2026-11-13

- Retain attempt-local evidence of host context invalidation across assessor callback error redaction, so a copied error still follows the existing bounded refresh path.
- Discard an assessor result after a trusted callback invalidation even when the assessor catches the callback error; keep authority, ownership, deadline and other host refusals ahead of refresh.
- Preserve original failed requests for explicit recovery. Do not replay old failures, change driver error redaction or add configuration.

## 0.15.0-alpha.6 — Released 2026-11-13

- Retain authorized human Feishu topic supplements before ticket creation in the existing pending/evaluation flow, without granting independent work authority or replaying previously filtered messages.
- Permit the existing single-input ignore command to close an unadmitted batch input without borrowing the batch's authority or altering worker ownership.
- Refresh host-verified stale assessment snapshots at most twice per original request, retaining the evaluation deadline and durable allowance across restarts. Recheck authority, isolate model sessions and report exhaustion only for the affected original request.
- Cancel Feishu history/context reads at the actual SDK transport, fence late connection callbacks during shutdown, and retain in-flight write receipts.
- Confirm both owned service processes have exited before reporting a stop or allowing replacement; do not kill unknown processes or force-stop active work.

Scope, invariants and acceptance: [Feishu continuity and reliability plan](docs/feishu-continuity-reliability-plan.md).

## 0.15.0-alpha.5 — Released 2026-11-13

- Recover configured Feishu group messages and active/subscribed topic replies through bounded, resumable history scans, preserving admission rules and existing ticket associations.
- Validate returned message/container identities, retain platform thread routing metadata, and deduplicate live and historical intake transactionally.
- Make public business-health queries read-only; let the running owner persist observations and report connection/history failures separately without masking failed groups behind successful private-chat scans.
- Preserve actionable platform error codes and verify migration, pagination, partial failure, offline recovery, and diagnostic-read invariants.

Implementation and deployment acceptance: [Feishu history recovery](docs/feishu-history-recovery.md).

## 0.14.0-alpha.4 — Released 2026-11-11

- Distinguish a completed DSH turn with no final report from an incomplete turn or an invalid report, preserving the original native evidence.
- Recover settled native sessions without replaying consumed inputs or completed tools; keep final-report repair bounded by the existing recovery policy.
- Let authenticated operator conversations request recovery of an existing failed ticket, with current-state validation and durable outcome receipts.
- Cover missing reports after tool execution, recovery limits, stale state, duplicate instructions and conversation-based ticket recovery.

Published with the alpha tag from `50a70419904e9ea8c6fa8bd1141fd637e9594743`; registry integrity and clean consumer verification passed.

## 0.14.0-alpha.3 — Released 2026-11-11

- Let authenticated operator conversations recover original failed requests through a scoped retryRequest action.
- Expose current recovery eligibility and bounded lookup for older requests; preserve authorization and original request identity.
- Return durable acknowledgements for recovery, pending work, existing tickets and blocked requests without duplicate admissions.
- Cover conversation recovery, replay, stale state, current authority and request lookup in regression tests.

Published to npm with the alpha tag from `4108e81e817479c6c6276ab60b7e902ca74ffb3b`; registry integrity and clean consumer verification passed.

## 0.14.0-alpha.2 — Released 2026-11-10

- Make per-action candidate assessment constraints explicit in the model contract and runtime validation.
- Correct malformed assessment output within a bounded budget, without retrying authorization or ownership failures.
- Preserve failed assessment diagnostics and original request identity for safe recovery; expose request outcomes to operator conversations.
- Add regression coverage for format correction, exhaustion, recovery, policy changes and duplicate prevention.

Published to npm on 2026-11-10 with the alpha tag from commit `923a1c09761b46f785ba4faf06877cf6cd2bfdde`; registry integrity matches the tested artifact.

## 0.14.0-alpha.1 — Released 2026-11-10

- Apply per-ticket `managedJobs: false` to the effective DSH execution configuration as well as runtime tool inputs.
- Keep execution and recovery capability settings consistent; allow retry of tickets that failed before a native session was created.
- Add regression coverage for disabled jobs, default-enabled jobs and recovery bindings.

Published to npm with the `alpha` tag; Git tag `v0.14.0-alpha.1` points to `88adf7ea6b2288af9cd162a82eab08a07f7c1cd9`. Registry integrity matches the tested artifact. The existing `latest` tag remains on alpha.0.

## 0.14.0-alpha.0 — First standalone npm release (2026-11-09)

- Persistent CLI/SDK agent runtime with isolated workspaces, task ownership and restart recovery.
- Registered Codex, DSH and Cursor execution adapters; optional GitHub and Feishu integrations.
- Structured human review, host snapshots and cross-process state change observation.
- Per-ticket controls for managed jobs and operator notifications.
- Standalone repository, MIT license, release metadata checks and reproducible package preparation.

Earlier version numbers reflect development inside x-pkm-research, not npm releases. Published to npm under the `alpha` dist-tag. Registry integrity and clean consumer CLI/SDK checks passed. Git tag: `v0.14.0-alpha.0`; source commit: `b176f5a073a467aa499189712cdb0a222674c98a`.
