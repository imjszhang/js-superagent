# Explicit request routing (version 1)

`routingMode: "explicit"` is an opt-in coordinator setting. Its default is `legacy`.
It separates the decision to accept an explicit request from the full coordinator
that handles questions, human answers, recovery, management and notifications.
A successful routing receipt confirms a ticket, not a business queue or completed
external delivery. Applications keep their own queues and schedules.

```js
const {settings} = runtime.coordinatorStatus();
runtime.configureCoordinator({routingMode: 'explicit'}, {
  expectedRevision: settings.revision,
});
```

The selected assessor must implement both `explicitRoutingVersion: 1` and the
read-only `routeExplicit(input)` method. Codex App-server, DSH SDK and Cursor
assessors use the same versioned output contract and bounded turn loop. Existing
custom assessors remain valid in legacy mode; enabling explicit mode without the
capability fails before changing configuration. CLI `coordinator set` and online
coordinator settings accept the same public setting, with revision checking.

An adapter returns all six fields, using `null` where irrelevant:

```js
{
  kind: 'accept', // accept | attach | stop | ignore | defer | read
  triggerId: input.intent.triggerIds[0],
  ticketId: null,
  title: 'Short label for the original request',
  reason: 'The user explicitly requested this work',
  read: null,
}
```

Only accept has a title. Attach and stop must name a target obtained from a host
`readContext` call. A read has only its reason and a `CoordinationReadRequest`;
a defer has only its reason. Neither carries a domain action or a reply. The
model cannot supply actor, scope, permission, execution configuration or arbitrary
trigger identities. Similar subject alone is not an attachment. Truncated inputs
must defer to the full coordinator. Invalid output, failed reads, timeout and host
refusal do not cause an automatic fallback.

Each new operator event created in explicit mode retains its versioned routing
marker. Older pending/failed events keep the legacy contract. Source candidates
fix their routing contract at first assessment; inferred candidates remain legacy.
Operator acceptance creates a deterministic project/event proxy only inside the
commit transaction. Its origin is saved before domain reception and ticket
metadata. Original text supplies the mandate; the model title only labels it.
The original Feishu identity and reply destination remain authoritative. An
already accepted input cannot create another ticket. All receipt and domain
changes commit atomically.

Source routing retains the original Trigger and Eval. Accept covers the original
candidate batch, attach and ignore consume the selected input, and stop uses the
selected explicit input and target. It does not split a batch into invented
requests. The host rechecks policy, source revisions, candidate membership,
thread/target authority and material destinations at commit.

A defer is a persisted one-way transition into the full existing coordinator or
candidate assessor. Automatic retry/reopen of that event or Eval cannot return it to routing. A proxy created by a deferred operator event continues directly into legacy assessment, without another routing call. The next phase gets
a fresh native session and the original strict context checks; it inherits the
effective deadline. An operator-origin candidate also retains the originating
explicit cycle's deadline cap. Manual coordination retry creates a new cycle
under the existing retry rules. A successful explicit manual re-evaluation of an unowned failed proxy records a new budget cycle and its previous cap; automatic context refresh and Eval requeue cannot renew that cap. A new native source Eval may have its own one-way routing phase. No automatic recovery is added by this mode.

## Context and stale decisions

The default projection contains the bounded original input, same-source operator
conversation, project host facts and necessary ticket identities. Running state,
recovery tokens and full domain fingerprints are excluded from initial identity
cards. The first 20 candidate identities are sorted; omitted counts are explicit.
The host checks exactly the supplied projection and every bounded read, including
query membership, missing records and pagination. Attach/stop require an actual
target read. A changed unrelated ticket outside that projection does not invalidate
an independent acceptance; an observed target or read dependency still does.

A routing attempt never resumes an older native session. Reads and format repairs
may continue only within the same attempt. Material configuration/identity is
checked globally, while content/freshness checks follow only exposed provenance.
Replies to operator events retain their strict coordinator checks. Work-result
notifications use the separate [scoped work-event contract](work-event-context.md),
with event-specific sessions and dependencies.
Conflict records contain identifiers and version digests, not material content.
Source context refresh retains the existing two-refresh limit; operator retries
retain the configured attempt limit and original effective deadline.

Budget covers slots, native startup, reads, corrections and phase transitions.
Final results with an internal native completion receipt may finish process
cleanup after the deadline; all current authorization and dependency checks still
run before commit. Custom late results without that receipt are rejected. Reads,
defer and repair cannot use the receipt to start another expired model call.
Ownership is retained until process cleanup finishes.

## Compatibility and adoption

The original explicit-routing adoption introduced schema 16 and minimum runtime
`0.16.0-alpha.0`. Current execution and explicit upgrade adopt schema 18 for
[scoped work-result coordination](work-event-context.md); ordinary read-only
queries do not migrate existing state. Older writers reject the new schema.
Switching the configuration back to legacy does not downgrade the database or
rewrite retained events. Stop old writers before enabling the mode; do not restore
an old database over new inputs, decisions or sent receipts.

The public capability belongs to the assessor object returned by a registered
Harness adapter, not to an application-specific command. No URL, collection,
video, business queue or third-party delivery routing is built into this contract.
Applications can adopt it through public settings while preserving their own
batch cadence and independent data model.

Validation includes `explicit-routing-contract.test.mjs`,
`explicit-routing-runtime.test.mjs`, shared output schemas, and existing operator,
candidate-link, material-context and coordination retry suites. Offline fixtures
prove host contracts, not live provider latency or downstream business delivery.

## Field-contract repair

The shared router derives prompt guidance, schema descriptions and forbidden-field
validation from one branch contract. `defer` requires `triggerId`, `ticketId`,
`title` and `read` to be null; the host retains the original input identity.
`read` likewise has null action fields. Irrelevant-field errors name the offending
field and require retaining that kind while repairing its fields. General repair
preserves the original request intent, authority and explicitly authorized target,
not a rejected decision: incomplete input can defer, an unread attachment can read
before attaching, and a misclassified stop must retain its original stop target.
The host never silently removes an invalid action field or accepts work to bypass
validation.

There are still at most two format corrections within the original execution
budget. A valid defer enters full coordination; malformed output does not cause
fallback. Read failures and authority checks remain host decisions. When the shared
routing runner fails during operator coordination, the failure-history entry's
`routingAttempts` distinguishes initiated runner `turnCalls` from
`formatCorrections`; these are not provider RPC counts or outer event attempts.
Counters advance only after the pre-call budget checks pass. A newer authority,
deadline or control failure may remain the final cause without discarding counters
from that same original route failure. Counts are host-owned and cannot be supplied
through arbitrary error properties. Candidate assessment records are unchanged.
No application-specific entry recognition, queue or schedule is part of this fix.

### Field-contract regression validation

The synthetic regressions in `test/explicit-routing-contract.test.mjs`,
`test/explicit-routing-repair.test.mjs` and `test/explicit-routing-runtime.test.mjs`
cover every forbidden branch field,
malformed defer repair with session continuity, exhausted repair without work
creation, failure-history counters, host-read refusal and reopening completed or
failed requests without replay. Additional regressions cover required branch
changes, pre-call expiry (including either correction), synchronous runner failure,
replaced failure causes and forged counters. No production event is replayed by
these checks.

Review follow-up validation (2026-11-30): Node 24 passed 128 tests covering routing,
coordination state, execution budgets, shared harnesses and Codex/Cursor adapters.
The minimum Node 22.13 run passed all 84 routing/state/budget tests. Build, types,
release metadata, upstream hash checks and the clean package smoke test passed.
The new repair test file is included in minimum-version CI. The full legacy suite
was not rerun for this follow-up; the known prior watcher failures below remain
unresolved and this is not a claim of a green full release check.

Prior local full-check result (2026-11-30, before this review follow-up): release metadata, upstream hashes, build,
types and syntax checks passed; legacy tests passed 2045/2047. The two failures
were `state-watch.test.mjs` SDK watcher timeouts (`State change was not observed`).
An isolated rerun and an unchanged `9d1957f` baseline both reproduced watcher
timeouts (including the directory-watch case on isolated runs). This does not
establish their underlying cause; the full check remains non-green. Core and
SQLite suites each passed 154 tests, and the clean package smoke check passed
when run separately after the legacy suite stopped the full-check chain.
The follow-up was subsequently published as `0.18.0-alpha.2` after full macOS CI
passed all 2,057 Node tests (including the original watcher assertions), both
154-test core/SQLite suites and 243 minimum-Node contract tests. Main CI and the
trusted publishing checks also passed. See the [publication evidence](releasing.md#0180-alpha2-publication).
This does not establish deployment or real channel acceptance, nor resolve a
consumer host’s native directory-event delivery failure.
