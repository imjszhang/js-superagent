# Work-event context and coordination-state validation

Date: 2026-11-30. Scope: isolated source and package validation of `0.18.0-alpha.0` and the `0.18.0-alpha.1` cleanup correction, followed by their separately recorded CI and publication checks. No production state or real model/channel was used by these checks; the host intake acceptance executes only a synthetic local command. Publication is established separately by the verified [alpha.0](releasing.md#0180-alpha0-publication) and [alpha.1](releasing.md#0180-alpha1-publication) release records. Neither validation nor publication establishes deployment or live delivery.

## Terminal-run cleanup regression

Subsequent deployed observation exposed a missing boundary in `0.18.0-alpha.0`: the original Worker had already committed its terminal report, but the result coordinator captured public `running` status while the producer still held its cleanup lease. Releasing that exact lease changed the scoped card to `completed` and consumed a stale retry without any new work or report. This is distinct from unrelated-ticket churn and from local or external receipt delivery. The earlier CI and synthetic acceptance results did not cover that interleaving and are retained below without claiming otherwise.

A new isolated regression started from the released implementation and a real synthetic Worker report, then reconstructed the persisted `resultCommitted`/retained-lane boundary. Removing that same-run lease during coordinator startup reproduced the defect: **4/5 checks passed, 1 failed** because the result remained pending instead of completing on its first attempt. New-run, replacement-domain, changed-report and withdrawn-policy controls passed. The fixture contains no real user content, account or production identifiers.

The `0.18.0-alpha.1` correction adjusts only the default work-event status projection. The final cleanup regression group passes **17/17** on Node 24: it additionally covers all lane orders, retained background work, incomplete identities, nonterminal/non-Worker anchors, current business-state priority, historical domains, public ownership observations, material-body redaction, explicit expanded-read dependencies, cancellation and interruption. The original failing assertion is retained and now passes.

The wider Node **24.22.1** target run passes **289/289**: the minimum-Node CI file list plus operator-channel, material-coordination, ended-correction and coordination-runtime suites. Node **22.13.0** passes the complete expanded minimum-Node CI list, **225/225**. Both new cleanup files are included in that CI list. Build, public type checks, release/core consistency and clean-package smoke pass; core and SQLite suites each pass **154/154**. All these runs have zero failures, cancellations or skips. Counts overlap and are not a unique-test total. Final CI, exact-package consumer and publication results follow below. Deployment and real channel acceptance remain separate gates; earlier local native-watch limitations below have not been relaxed.

## Alpha.1 final CI and package verification

[Main CI](https://github.com/imjszhang/js-superagent/actions/runs/46357640721) at published source `86f4e0492419c0036a0f2ed54512e2d73ffee0ba` passed **2,039/2,039 Node tests**, **154/154 core**, **154/154 SQLite** and **225/225** contracts on minimum Node **22.13.0**, with zero failures or skips. [The single publishing run](https://github.com/imjszhang/js-superagent/actions/runs/46357719381/attempts/1) independently passed the full **2,039 + 154 + 154** preparation plus declarations, upstream-core and clean-package checks. These CI results include the existing real directory-event tests; they do not erase the separately recorded local host limitation.

The final candidate archive from clean source `bd7895546705ea83881939650b5ba7c7dc70da1d` matches the publishing workflow, registry and Release archive byte-for-byte. The complete isolated package matrix used that archive, the original published `js-longrun@0.2.0-alpha.8` archive from source `1f8a7feabb88d29edf323fa6682fab0ba3452703`, and skill candidate source `b867b5ac27313c4fd91cb425d7619c8888431408`:

| Exact-package consumer check | Node 24.22.1 | Node 22.13.0 |
| --- | ---: | ---: |
| Full skill suite | 60/60 | 60/60 |
| Longrun package check and full suite | 213/213 | 213/213 |
| Independent host unit/integration suite | 172/172 | Not run |
| Synthetic managed-command intake and notifications | 1/1 | Not run |

All final matrix runs had zero failures, cancellations or skips. One SDK peer served all consumers, and **343 SDK + 31 longrun archived files** retained identical bytes and full modes before and after testing; longrun was not repacked. The first host suite ran alongside four other suites and passed **171/172**, failing an existing 30 ms crash-fixture lease while claiming its first item. The unchanged standard command passed **172/172** when rerun alone. That initial failure is retained; no implementation, timeout or assertion was changed to make it pass. Matrix counts overlap across Node versions and are not a sum of unique tests.

Separate clean registry consumers on Node **24.22.1** / npm **11.19.1** verified exact SDK alpha.1 installation, public observer and CLI smoke, rejection of missing state without creating runtime state, registry signatures and signed provenance. A second consumer installed unchanged longrun alpha.8 with alpha.1, verified a single exact SDK peer and both packages' signed attestations, then checked the original longrun tag and Release assets. The SDK peer's attestation binds the exact publishing source/run above. Hashes and release identities are in the [alpha.1 publication record](releasing.md#0180-alpha1-publication).

These are source/package and synthetic channel checks. They establish neither deployment nor real model, human approval or external message delivery. The original **4/5 red cleanup regression** and later **17/17** correction remain above; the correction does not replay failed notices, renew retry budgets or change a host business schedule.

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

Full SDK release checks, minimum-supported Node checks, clean-package installation and end-to-end delivery are separate gates. The completed CI and package results are recorded below; the unit results alone do not establish those outcomes or live delivery.

## Reviewed work-event candidate

Independent source review identified four concrete integration defects before release: progress and terminal reports from one execution were counted as ambiguous results; an old review event could bind to a newer review cycle; an adapter could erase a trusted callback conflict's metadata; and adding domain identity to a review request's hash would change its existing deduplication ID. The candidate now selects the original terminal report, anchors review cycles, retains trusted callback evidence while prioritizing current authority/deadline rejection, and stores domain metadata without changing the review-request hash inputs.

The reviewed Node 24 target run passed **58/58** across coordination state, explicit routing, work-event context/materials, material result notifications and PR review runtime. Minimum Node **22.13.0** passed **63/63**, adding the new contract/schema tests. Neither run had failures, cancellations or skips. The material notification fixture emits two real structured progress reports through the synthetic Worker API before its terminal report and verifies one simulated channel delivery. These tests do not use a real account or native model.

The separate core and SQLite suites each passed **154/154**. Build, public type checks, upstream-core verification, release metadata and clean-package smoke passed. Before the candidate was frozen, the first full local Node run finished with **2,004/2,010 passed**, six failures, zero cancellations and zero skips; this was not a run of the final `522a46f` source. Two old explicit-routing assertions expected generic error prose/inspection instead of the new typed owner/authority rejection; their updated assertions require the concrete rejection and pass in the focused runs above. The future-schema rejection fixture still used 18, which is now supported; it now tests 19, and the storage/schema/upgrade group passes **27/27**. The remaining three native directory-event tests reproduce the previously recorded local host limitation: their unchanged serial rerun passed the asynchronous-reader test and failed the three real-event tests. No watch assertion, timeout or fallback behavior was changed to conceal that observation. The later complete CI and publication results below do not erase these earlier failed observations.

## Runtime interruption regression

Review found that classifying ordinary active pause/stop/abort as authority withdrawal would make pending notifications terminal. Pure runtime interruption now records the trusted `execution-control` / `interrupted` conflict and retains the original finite retry cycle. Owner/generation rejection still prevents obsolete callbacks from writing anything; current policy, route and disclosed-material authorization are checked before interruption, and true withdrawal remains terminal. The original deadline and attempt cap are not renewed.

The expanded Node 24 group passed **95/95**, without failures, cancellations or skips. It includes the earlier 74-contract group, coordination-state checks, the new material-withdrawal-plus-pause regression and eight interruption tests. The eight lifecycle tests also passed separately after fixture environment cleanup. They cover active result and operator pause/resume, stop/reopen, unchanged event identity and deadline, a new generation, one simulated delivery, authority priority, expired deadlines and attempt exhaustion. These counts overlap earlier groups and are not a sum of unique tests. They use synthetic accounts and do not establish real channel delivery.

## Final CI and published-package verification

[The first CI run](https://github.com/imjszhang/js-superagent/actions/runs/46336861800) at `9ab7650` passed **2,012/2,013** Node tests and **198/199** minimum-Node contracts. Both jobs failed only on the future-schema fixture that still treated supported schema 18 as unsupported. The fixture was corrected to schema 19 without weakening its rejection assertions. The later runtime-interruption regressions were also added before the final run; those additions explain why the final suite counts differ.

[Final PR CI](https://github.com/imjszhang/js-superagent/actions/runs/46337436062) passed **2,022/2,022 Node tests**, **154/154 core**, **154/154 SQLite** and **208/208** contracts on the minimum supported Node **22.13.0**, with no failures or skips. [Main CI](https://github.com/imjszhang/js-superagent/actions/runs/46338708458) then passed at released source `bc1fe2b3382ad3e7c72624d0c82b453c1bb3d490`. The [single publishing run, attempt 1](https://github.com/imjszhang/js-superagent/actions/runs/46338752801/attempts/1), completed successfully and independently ran the full **2,022 + 154 + 154** test preparation plus build, declarations, upstream-core checks and clean-package smoke. These complete CI runs include the original native-directory-event tests; their success does not erase the local host limitation above.

The final local candidate archive from source `522a46fc74f237f70dec971dae17ee4eb5624cfa` matches the workflow, registry and retained release archive byte-for-byte. The different source identity of the published merge is recorded in its manifest and provenance; the tag remains on the exact publishing source. A separate clean registry consumer verified SDK/CLI loading, observer capability, missing-state rejection without state creation, exact package integrity, registry signatures and signed provenance. Exact digests and source/workflow identities are in the [publication record](releasing.md#0180-alpha0-publication).

The complete isolated package matrix used the exact local archives, one shared SDK peer, `js-longrun@0.2.0-alpha.8` from source `10dd6753b7f23e1e9fea9a262a9e8c3144251011`, and skill source `241be354b6cafef8689a894ca21c0d33dcdb43d6`:

| Consumer check | Node 24.22.1 | Node 22.13.0 |
| --- | ---: | ---: |
| Full skill suite against the installed pair | 60/60 | 60/60 |
| Longrun package check and full suite | 213/213 | 213/213 |
| Independent host unit/integration suite | 172/172 | Not run |
| Synthetic managed-command intake and notifications | 1/1 | Not run |

All six matrix runs had zero failures, cancellations or skips. Packing and installation used disabled lifecycle scripts after an explicit SDK build. Longrun test/scripts/lockfile additions were verification-only; **343 SDK files and 31 longrun files** were compared against their archives after testing with zero differences. The synthetic host test preserves each of two original messages, executes the actual authorized local queue command once per message, completes both result events on their first attempt and sends each notification once through a simulated channel. It opens no collection batch and retains the host's 30-minute cadence. It does not test a real account, model, business collection or external delivery.

Initial consumer failures were retained and corrected at their actual boundary. A noncanonical macOS `/tmp` runtime-home path and an outer environment override of a fixture's saved home were correctly refused; the validation runner now uses canonical paths and the standard longrun fixture environment. The skill's trial test had asserted the old development peer's project-local layout; it now verifies the modern public runtime layout with an explicit isolated home, retaining the original source-state/artifact assertions. The host's simulated Feishu API was completed with the required read/reply methods before rerunning the unchanged notification-count assertions. No runtime permission check or business assertion was weakened to obtain the final matrix.

Publication is complete. Project deployment, approved recovery of historical failures and real model/channel acceptance require separate evidence; none is implied by these CI or synthetic consumer results.
