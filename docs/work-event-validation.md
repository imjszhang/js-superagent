# Work-event context and coordination-state validation

Date: 2026-11-30. Scope: isolated source validation of the work-event-context candidate. No production state, real model session, channel message or host business job was used by these checks. This record is not publication, deployment or live-delivery evidence.

## State and error contract checks

On Node 24.22.1, the following command passed **38/38 tests**, with zero failures, cancellations or skips:

```sh
node --import ./test/helpers/state-home.mjs --test \
  test/coordination-state.test.mjs test/execution-budget.test.mjs
```

The 12 new coordination-state tests cover:

- Host-created dependency conflicts are eligible for bounded reassessment; matching error prose or a fabricated error code is not. Trusted authorization failures take precedence over a conflicting stale field, and exhausted execution budgets remain terminal.
- Each failed attempt persists its bounded diagnostic and conflict metadata in the same event write. Automatic and manual retries preserve history while clearing current error fields; neither an old generation nor a late failure can overwrite current/completed state.
- Completion clears current `error`, `failureKind`, `lastConflict` and `nextAt`, including when a caller passes a spread of an older event. It cannot discard already archived failures or create a second action/receipt on duplicate completion.
- Expired pending work and the last permitted retry retain the original conflict plus the distinct terminal budget diagnosis. Retry does not silently extend the existing deadline.
- The scoped contract requires a synchronous host dependency verifier. Policy validation still precedes it; missing/false verification or a failed action cannot commit an event or its effects.
- The public display projection preserves legacy diagnostics as historical evidence without mutating stored events or delivery receipts. Archival time is labelled separately from the timestamp on an older record; missing historical details are not fabricated.
- Diagnostic fields are allowlisted and bounded; private payload fields are excluded and obvious credentials/URLs in error text are redacted.
- The scoped prompt explains that missing context is not proof of absent work and retains authorized cross-ticket note/status actions.

The unchanged execution-budget tests verify that these transitions do not bypass the shared deadline, result-arrival/cleanup boundary or managed-scope revocation rules.

## Integration checks

An initial state-only integration run of `coordination-state`, `w2-coordination` and `w8-w11-coordination` passed **24/24**. While integrating the new work-event host path, the same run exposed two regressions: transient transport errors were inadvertently marked non-retryable, and a handled invalid reader request poisoned the unrelated operator path. These were host-integration defects, not grounds for relaxing the existing tests. After preserving the original transient retry policy, limiting legacy callback failure latching to trusted host rejections, and checking owner/generation inside the failure transaction, the rerun below passed **33/33**, with zero failures, cancellations or skips:

```sh
node --import ./test/helpers/state-home.mjs --test \
  test/coordination-state.test.mjs test/w2-coordination.test.mjs \
  test/w8-w11-coordination.test.mjs test/host-facts.test.mjs
```

This rerun includes the original host-facts transient-retry receipt test; no assertion was weakened to hide either defect. The counts above overlap and must not be added together as a unique-test total.

Full SDK release checks, minimum-supported Node checks, clean-package installation and end-to-end delivery are separate gates. Their results must be added after they have actually run; unit results do not establish them.

## Reviewed work-event candidate

Independent source review identified four concrete integration defects before release: progress and terminal reports from one execution were counted as ambiguous results; an old review event could bind to a newer review cycle; an adapter could erase a trusted callback conflict's metadata; and adding domain identity to a review request's hash would change its existing deduplication ID. The candidate now selects the original terminal report, anchors review cycles, retains trusted callback evidence while prioritizing current authority/deadline rejection, and stores domain metadata without changing the review-request hash inputs.

The reviewed Node 24 target run passed **58/58** across coordination state, explicit routing, work-event context/materials, material result notifications and PR review runtime. Minimum Node **22.13.0** passed **63/63**, adding the new contract/schema tests. Neither run had failures, cancellations or skips. The material notification fixture emits two real structured progress reports through the synthetic Worker API before its terminal report and verifies one simulated channel delivery. These tests do not use a real account or native model.

The separate core and SQLite suites each passed **154/154**. Build, public type checks, upstream-core verification, release metadata and clean-package smoke passed. The first full local Node run finished with **2,004/2,010 passed**, six failures, zero cancellations and zero skips. Two old explicit-routing assertions expected generic error prose/inspection instead of the new typed owner/authority rejection; their updated assertions require the concrete rejection and pass in the focused runs above. The future-schema rejection fixture still used 18, which is now supported; it now tests 19, and the storage/schema/upgrade group passes **27/27**. The remaining three native directory-event tests reproduce the previously recorded local host limitation: their unchanged serial rerun passed the asynchronous-reader test and failed the three real-event tests. No watch assertion, timeout or fallback behavior was changed to conceal that observation. Final complete CI and publication evidence remain separate gates.

## Runtime interruption regression

Review found that classifying ordinary active pause/stop/abort as authority withdrawal would make pending notifications terminal. Pure runtime interruption now records the trusted `execution-control` / `interrupted` conflict and retains the original finite retry cycle. Owner/generation rejection still prevents obsolete callbacks from writing anything; current policy, route and disclosed-material authorization are checked before interruption, and true withdrawal remains terminal. The original deadline and attempt cap are not renewed.

The expanded Node 24 group passed **95/95**, without failures, cancellations or skips. It includes the earlier 74-contract group, coordination-state checks, the new material-withdrawal-plus-pause regression and eight interruption tests. The eight lifecycle tests also passed separately after fixture environment cleanup. They cover active result and operator pause/resume, stop/reopen, unchanged event identity and deadline, a new generation, one simulated delivery, authority priority, expired deadlines and attempt exhaustion. These counts overlap earlier groups and are not a sum of unique tests. They use synthetic accounts and do not establish real channel delivery.
