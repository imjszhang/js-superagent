# Versioning and npm release

## 0.18.0-alpha.11

The alpha channel includes the native service guard for projects enrolled in JS Mesh. Exercise install, drift rejection and teardown with an isolated home before deployment. Existing applications keep their own version selections and rollout policies.

## Previous publication

Version `0.18.0-alpha.2` was published through GitHub trusted publishing on 2026-11-30. The registry archive, signatures, provenance and clean consumers are verified; see the [publication record](#0180-alpha2-publication). It repairs explicit-routing field guidance, format correction and call diagnostics while preserving original intent, authority, deadlines and consumer schedules. Publication does not automatically deploy or replay historical requests.

## Previous published version

Version `0.18.0-alpha.1` was published on 2026-11-30 (Asia/Shanghai) through GitHub trusted publishing. The workflow archive, registry signature, signed provenance, clean registry consumers and GitHub Release assets have been verified; see the [publication record](#0180-alpha1-publication). It corrects the result-notification conflict caused only by the original committed Worker's cleanup lease being released. Schema 18, ordinary execution-owner observations, actual context-read dependencies and host business scheduling remain unchanged. Publication does not upgrade a deployment, retry historical work or establish real model/channel delivery.

## Earlier development status

Version `0.17.0-alpha.0` was published on 2026-11-30 (Asia/Shanghai) through GitHub trusted publishing; the registry archive, signature, provenance, clean consumer and GitHub release assets have been verified. See the [publication record below](#0170-alpha0-publication). It removes the old manager-age window and requires stopped-project replacement of obsolete settings; new execution/configuration uses schema 17. Publication does not update existing deployments or establish real model/channel delivery. Deployment, configuration/session replacement and live acceptance require their own records.

Version `0.16.0-alpha.0` was published on 2026-11-29 through GitHub trusted publishing. It adds opt-in explicit request routing, dependency-scoped routing validation, verified process cleanup and shared execution deadlines. See the [publication record below](#0160-alpha0-publication). Explicit routing requires a version-1 capable assessor and advances existing state to schema 16 through public configuration; merely installing this package or remaining in legacy mode does not opt in. Once schema 16 has been adopted, an older SDK must not open that state for writing. Consumer schedules and business queues remain outside this SDK. Candidate validation, publication and deployed acceptance remain separate evidence scopes.

Version `0.15.0-alpha.23` was published on 2026-11-29 through GitHub trusted publishing. It corrects alpha.22's overstrict validation of unused metadata on Codex compaction notifications. It consumes only the lifecycle method, item type, string identifiers, active thread/turn and absence of an RPC request ID; native open-object extensions cannot invoke tools or replace the structured decision. See the [publication record below](#0150-alpha23-publication). Publication does not automatically upgrade deployments or recover historical notification failures; real channel delivery remains separate acceptance work.

Version `0.15.0-alpha.22` was published on 2026-11-29 through GitHub trusted publishing. Subsequent live acceptance found that its closed field list still rejected a valid completed notification containing `contentTokenCount: null`; the precise limitation is retained in its [publication record below](#0150-alpha22-publication). See [the Codex adapter](codex-driver.md#执行与恢复) for the corrected protocol contract. Publication does not automatically upgrade deployed projects or change a consumer's business schedule.

Version `0.15.0-alpha.21` introduced the [existing-state observer](project-observer.md), which reuses a read-only session without initializing or recovering execution state. Native file events remain hints; the host owns periodic reconciliation and invalid-session recovery. Its [publication record below](#0150-alpha21-publication) identifies the exact source, workflow, archive and verification evidence.

The first standalone release is `0.14.0-alpha.0`, intended for the `alpha` dist-tag. It is not a stable 1.0 release. The original implementation's version is retained rather than resetting history. The project is MIT-licensed; bundled upstream MIT notices must remain in every package.

A prepared tarball, Git tag, GitHub release and npm publication are different states. Version `0.14.0-alpha.0` was published on 2026-11-09; registry integrity and clean consumer checks passed. Its annotated tag is `v0.14.0-alpha.0` at `b176f5a073a467aa499189712cdb0a222674c98a`; the [GitHub prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.14.0-alpha.0) includes the tarball and manifest. Preparation never calls npm publish or creates a release tag.

## Prepare

From a clean checkout, use Node 24 and run:

```bash
npm ci --ignore-scripts
npm run release:prepare
```

This runs all checks, builds the core before checking declarations, validates package/lock/license/channel consistency and tests installation in a clean consumer. It then creates `release/js-superagent-<package.version>.tgz` and `release/manifest.json`, recording integrity, sizes and source commit/dirty status. `release/` is ignored. A dirty-source artifact is diagnostic, not the final release candidate: commit first, then regenerate and require sourceDirty=false.

The CI workflow performs the same preparation and retains an artifact. It cannot publish; it has only contents:read permission. The separate `publish.yml` workflow described below performs its own preparation for the exact dispatched main commit. Manual native-model/network acceptance scripts are not run by the normal test suite.

## Version changes

Update CHANGELOG, then use `npm version <exact-version> --no-git-tag-version` so package.json and package-lock.json agree. Keep prereleases on alpha/beta/rc as appropriate in publishConfig.tag; only a stable release uses latest. Run preparation, commit and push, and regenerate the final artifact from that commit. Do not reuse a version that already exists on npm.

Git release tags use `v<package.version>`; `RELEASE_TAG=v0.16.0-alpha.0 npm run check:release` checks agreement for this version. For the next release, substitute its new, unpublished version. After trusted publication succeeds, create the annotated tag and GitHub prerelease for the workflow's exact source commit and artifact, not a later main commit.

## Trusted publishing from GitHub

All subsequent npm releases must use GitHub trusted publishing. Do not run local `npm publish`, request per-release npm browser authorization, or configure a long-lived publishing token as an automatic fallback. If the workflow fails, inspect its logs and registry state, repair the GitHub path, and retry only after resolving any ambiguous publication result.

The release path is `.github/workflows/publish.yml` in `imjszhang/js-superagent`. It is explicitly dispatched on `main` with the expected package version:

```bash
gh workflow run publish.yml --ref main -f version='<new-unpublished-version>'
```

Merge the version, changelog and implementation first. The workflow publishes only its own `GITHUB_SHA`, and the input must match that commit's package and lock version. Do not change checkout to an arbitrary tag or ref: npm provenance uses the workflow's original SHA/ref. Ordinary pushes, PRs and CI checks do not publish.

The macOS preparation job runs the full release checks, including native service tests, without an OIDC publishing permission. A separate publishing job downloads that same run's archive and manifest. It checks the clean source commit, package metadata and SHA-512, then publishes the existing tarball with lifecycle scripts disabled. Only this job has `id-token: write`; no npm token or npm login is configured in GitHub.

The one-time npm trusted publisher configuration is:

| Field | Value |
| --- | --- |
| Package | `js-superagent` |
| Repository | `imjszhang/js-superagent` |
| Workflow file | `publish.yml` |
| GitHub environment | `npm` |
| Allowed operation | Direct `npm publish` |

The GitHub `npm` environment permits deployments from the `main` branch only, with no per-release approval or wait timer. Match the environment name exactly in npm. Direct publication must be enabled; staged-only publication would still require an operator to approve each release. Creating/changing this binding can require a one-time npm account verification. The first real publication must complete within two days of creating a new binding. Subsequent runs authenticate through GitHub's short-lived OIDC identity, and npm generates provenance automatically for this public repository/package.

The workflow uses Node 24 and npm 11.19.1, pins its actions, and serializes publication. If the exact version already exists with identical integrity, a rerun verifies it without republishing or moving the channel backwards. A conflicting archive fails. Only an explicit registry 404 is treated as an absent version; other registry failures stop publication. Each run invokes `npm publish` at most once, then checks the registry for up to a bounded processing period. An ambiguous result must be inspected before another run; do not bump the version just to bypass uncertainty.

After success, download `npm-release-candidate` from that run, inspect the registry version/integrity, provenance and channel, and install the exact registry version in a clean consumer. Retain the artifact/manifest with the GitHub release. Existing local runtimes are not automatically upgraded, and the historical `latest` tag is not changed by alpha publication. Local manual `npm publish` can still require npm verification; this setup removes that prompt from the authorized GitHub workflow.

Official references: [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) and [npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/).

## Historical local publication

The original releases used local `npm publish` and interactive npm authentication. These are historical records, not instructions for future releases. Subsequent releases must use the trusted GitHub workflow above. Package preparation alone never changes registry trust settings or publishes.

The trusted path was verified on 2026-11-13 by publishing `0.15.0-alpha.8` from `b18cbef26996b6c85d43f2eb39eb084e2939ca83`: [successful workflow](https://github.com/imjszhang/js-superagent/actions/runs/43421890534). Registry integrity, signed provenance and a clean registry consumer all passed.

## First-release registry processing

The first publish returned success before the version became publicly available. During processing, npm exposed a temporary `0.0.0-stage` placeholder and no manually approvable staged item. Wait for the exact version and integrity to appear; do not republish. npm also assigned `latest` to the first published prerelease, despite the explicit `alpha` tag. Inspect dist-tags after publication and remove `latest` for an alpha-only release (this can require another browser authentication).

For this release, removal of the automatically assigned `latest` tag was attempted after browser authentication, but npm returned HTTP 400. Registry verification still showed both `alpha` and `latest` pointing to `0.14.0-alpha.0`. The version remains an alpha prerelease; use the exact version or explicit `alpha` tag. Do not describe this publication as alpha-only.

## 0.14.0-alpha.1 publication

Published 2026-11-10 from clean commit `88adf7ea6b2288af9cd162a82eab08a07f7c1cd9` after CI and full release preparation passed. Registry integrity matched the prepared tarball. The annotated tag and GitHub prerelease include the tarball and source manifest. `alpha` points to alpha.1; `latest` remains alpha.0. Consumers should install `js-superagent@0.14.0-alpha.1` explicitly.

## 0.14.0-alpha.2 publication

Published 2026-11-10 from clean commit `923a1c09761b46f785ba4faf06877cf6cd2bfdde` after full checks and CI passed. Registry integrity matches the prepared artifact. `alpha` points to alpha.2; `latest` remains alpha.0. Tag `v0.14.0-alpha.2` identifies the tested source.

## 0.14.0-alpha.3 publication

Published 2026-11-11 (Asia/Shanghai) from clean commit `4108e81e817479c6c6276ab60b7e902ca74ffb3b`. Full checks (1,561 tests), CI, isolated live-model routing and registry clean-consumer verification passed. Registry integrity matches the tested artifact. Tag and GitHub prerelease `v0.14.0-alpha.3` include the package and manifest; alpha points to alpha.3, latest remains alpha.0.

## 0.14.0-alpha.4 publication

Published 2026-11-11 (Asia/Shanghai) from clean commit `50a70419904e9ea8c6fa8bd1141fd637e9594743`. Full checks (1,586 tests), CI, native-process acceptance and isolated live-model recovery passed. The real-model recovery used an explicitly injected missing report and verified the same session, consumed inputs and no repeated file read. Registry integrity matches the tested artifact; an independent registry consumer verified CLI, SDK and persistent history. Registry metadata appeared before an earlier cached tarball 404 expired, so the consumer fetched the official tarball with a fresh query and verified it through npm's content-addressed cache. Tag and GitHub prerelease `v0.14.0-alpha.4` include the package and manifest; alpha points to alpha.4, latest remains alpha.0.

## 0.15.0-alpha.11 publication

Published 2026-11-15 (Asia/Shanghai) through the [trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/43696942548) from clean commit `b590e70840cbaa813a387aaa24ada485db39eb57`. Full release preparation passed, including 1,602 Node tests, both core/SQLite suites and package smoke. The registry archive matches the workflow artifact; a clean registry consumer verified CLI/SDK loading, registry signature and provenance. The provenance names the same source commit and publishing workflow. The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.15.0-alpha.11) retain the exact archive and manifest. `alpha` points to this version; historical `latest` remains `0.14.0-alpha.0`.

## 0.15.0-alpha.12 publication

Published 2026-11-15 through the [trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/43730251250) from clean commit `892dd162a0352e957d8ae7dff960df5b5f23a6f6`. All 1,610 Node tests, both 154-test core/SQLite suites and clean-consumer package checks passed. The registry archive matches the workflow artifact; a separate registry consumer verified CLI/SDK loading, registry signature and signed provenance. The provenance identifies this commit and `.github/workflows/publish.yml`. The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.15.0-alpha.12) retain the exact archive and manifest. `alpha` points to alpha.12; historical `latest` remains alpha.0.

The first workflow attempt submitted successfully at 15:36:32 UTC, but npm processing exceeded the bounded five-minute visibility check. No second publication was attempted. After the exact version became visible with matching integrity, only the failed job was rerun: it verified the existing package and completed successfully. Do not interpret that first verification timeout as permission to publish again. Project deployment and live-channel acceptance are separate from this publication record.

## 0.15.0-alpha.13 publication

Published 2026-11-16 through the [trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/43799451460), successful on its first attempt, from clean source commit `55affb9350d9a6c6fdbc96f0e2cffe49de576367`. All 1,686 Node tests, both 154-test core/SQLite suites, declarations, upstream provenance and clean-package checks passed. The registry archive is byte-identical to the workflow artifact. A separate registry consumer verified CLI/SDK loading, material snapshots and persistent history; `npm audit signatures` verified the registry signature and provenance attestation. Provenance identifies this exact commit, repository, `publish.yml`, main ref and workflow run. The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.15.0-alpha.13) retain the archive and manifest. `alpha` points to alpha.13; historical `latest` remains alpha.0. Project deployment, original-ticket recovery and live-channel regression are recorded separately and are not implied by publication.

## 0.15.0-alpha.20 publication

Published 2026-11-29 through the [successful trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/46220988410) from clean source commit [`4e798d4c6a385a7065fd52d6cadb7712fab2ff85`](https://github.com/imjszhang/js-superagent/commit/4e798d4c6a385a7065fd52d6cadb7712fab2ff85). At verification, `alpha` pointed to `0.15.0-alpha.20`; historical `latest` remained `0.14.0-alpha.0`.

The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.15.0-alpha.20) retain the exact [npm archive](https://github.com/imjszhang/js-superagent/releases/download/v0.15.0-alpha.20/js-superagent-0.15.0-alpha.20.tgz) and [preparation manifest](https://github.com/imjszhang/js-superagent/releases/download/v0.15.0-alpha.20/manifest.json). The manifest records this source commit and `sourceDirty: false`. Its `published: false` field describes the preparation step; successful publication is independently established by the workflow and registry verification.

| Published artifact | Verified identity |
| --- | --- |
| Package | `js-superagent@0.15.0-alpha.20` |
| Archive SHA-256 | `919b445911c50e448668997b7e7139bfcfd668bd46ce9ea1a107b20fb8f1cf60` |
| Registry integrity | `sha512-boxy2Ko1+eTUs6CzPfYdZqX+5pv75Q7m2IZh9bIO0UhW/MJD0YLcUiL3GzvuIOYfQJmOGEx04NzrvMNRx7/Esw==` |
| Manifest SHA-256 | `154cc6f34d262d9e136bac97ba2bc8ba9368372362bb7f649078d43e46a40229` |

The registry archive, publishing workflow artifact, green PR CI artifact and final locally tested candidate were byte-identical. A separate clean consumer installed the exact registry version with lifecycle scripts disabled, verified the package-lock integrity and package manifest, and loaded both the SDK and CLI. `npm audit signatures --json` returned empty `invalid` and `missing` lists. The signed SLSA provenance identifies the same archive digest, repository, source commit, `.github/workflows/publish.yml` and `refs/heads/main`.

Validation was kept separate by scope:

- The publishing workflow passed **1,811 Node tests**, **154 core tests**, **154 SQLite tests**, build/declaration checks, upstream provenance and clean-package checks on Node 24.
- The Store/Effects group passed **29/29** on the minimum supported Node **22.13.0**, including returned-key matching for embedded NUL characters. The same group passed on Node 24. This focused minimum-Node runtime check does not claim that the full runtime suite ran on Node 22.
- The generic `js-superagent-skill` consumer passed **59/59**, including standard binding, actual `js-longrun@0.2.0-alpha.4` peer resolution, host references/facts and custom Harness execution/resume. After publication, [skill CI](https://github.com/imjszhang/js-superagent-skill/actions/runs/46220504900) installed the exact registry packages and passed all **59/59** on Node 22.13.0 with no skips. The generic suite does not import Collector business code.
- The independent Collector acceptance passed **151/151** against the final candidate's identical bytes, including component contract tests. Core collection was also checked without the skill or automation packages. These isolated checks do not establish live model execution, transcription, Flomo delivery or Feishu batch notification; deployment and real business acceptance remain consumer-owned records.

Local filesystem-observer checks failed on both the candidate and its baseline on one host; the full release CI passed those checks. That host observation is retained as a local validation limit, not a failed publication or a claim that every local test passed. Scheduling behavior and bounded performance observations are detailed in [scheduling validation](scheduling-validation.md).

## 0.15.0-alpha.21 publication

Published 2026-11-29 through [attempt 2 of the trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/46236724997/attempts/2) from clean source commit [`e4b56c9750e70578fe67762d307e8c79e85c13ad`](https://github.com/imjszhang/js-superagent/commit/e4b56c9750e70578fe67762d307e8c79e85c13ad). At verification, `alpha` pointed to `0.15.0-alpha.21`; historical `latest` remained `0.14.0-alpha.0`.

The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.15.0-alpha.21) retain the exact [npm archive](https://github.com/imjszhang/js-superagent/releases/download/v0.15.0-alpha.21/js-superagent-0.15.0-alpha.21.tgz) and [preparation manifest](https://github.com/imjszhang/js-superagent/releases/download/v0.15.0-alpha.21/manifest.json). The manifest records this source commit and `sourceDirty: false`. Its `published: false` field describes preparation; the successful workflow and registry checks establish publication independently.

| Published artifact | Verified identity |
| --- | --- |
| Package | `js-superagent@0.15.0-alpha.21` |
| Archive SHA-256 | `6176d4760b9ef2e7099736ec52d6141dfe90322c79f447eacf7df4033e314676` |
| Registry integrity | `sha512-Q4X3wUeybaMlQRIijnzfAF/bSp0vgFeehA7tDabw0z9OfKGDJJy6yZ0mQPdz/peuJjhpXeqCs2tAzRilg6bo5g==` |
| Manifest SHA-256 | `4076aa65d05082c76e3d68382149e7fdbd148febdad3640cbe29ee8c6fc82a46` |

The registry archive, publishing workflow artifact and final locally tested candidate were byte-identical. A fresh registry consumer on Node 24.22.1 and npm 11.19.1 installed the exact version with lifecycle scripts disabled and verified the package-lock integrity. The public observer capability returned version 1, opening a missing project state failed without initializing it, and `--version` returned the exact package version without creating runtime state.

`npm audit signatures --json --include-attestations` returned empty `invalid` and `missing` lists and verified the package's signed attestations. The verified SLSA payload matched the independently inspected provenance: archive digest, repository, source commit, `.github/workflows/publish.yml`, `refs/heads/main` and workflow run `46236724997`, attempt 2.

Validation was kept separate by scope:

- The successful publishing attempt passed **1,826 Node tests**, **154 core tests**, **154 SQLite tests**, build/declaration checks, upstream provenance and clean-package checks on Node 24.
- The storage, Store query, Effects and project-observer group passed **44/44** on the minimum supported Node **22.13.0**, including missing/replaced-state rejection and unchanged-state observation. This focused check does not claim a full runtime suite on Node 22.
- The generic `js-superagent-skill` consumer passed **59/59** on Node 22.13.0 with the final SDK archive and the `js-longrun@0.2.0-alpha.5` candidate. It covered standard component loading, actual SDK peer resolution and public observer/reconciliation contracts, including progress when native file hints are suppressed. The generic suite contains no host application's business code.
- An independent host application's acceptance suite passed **164/164** on Node 24 against the same component candidates. These isolated consumer checks are separate from registry installation and do not establish a production deployment or real model/channel delivery.

The [first publishing attempt](https://github.com/imjszhang/js-superagent/actions/runs/46236724997/attempts/1) failed during preparation: **1,825/1,826** Node tests passed, with the existing `test/jobs.test.mjs:32` guardian-count assertion failing. The publishing job was skipped. The same source had passed [main CI](https://github.com/imjszhang/js-superagent/actions/runs/46236670363), and the original jobs test file passed **19/19** in a focused local rerun. After inspecting the failed job and the exact registry version's 404 response, only the failed workflow jobs were rerun at the same source commit. Attempt 2 passed the complete preparation and published successfully; no source, test timeout or skip was changed for the rerun.

The initial local full check also recorded timing failures/cancellations under parallel load and three previously observed native-filesystem test failures. Without changing timeouts or adding skips, the affected non-native files passed **100/100** when rerun serially; the core, SQLite and package checks passed separately. Those results do not turn the original local full check into a passing run. The full successful CI preparation and these local limits are recorded separately. Deployment, live notifications and a host's business schedule remain consumer-owned acceptance work.

## 0.15.0-alpha.22 publication

Published 2026-11-29 through [attempt 1 of the trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/46245594286/attempts/1) from clean source commit [`98a40f2b8dffc15ba86fb2e3a103e879ab323489`](https://github.com/imjszhang/js-superagent/commit/98a40f2b8dffc15ba86fb2e3a103e879ab323489). Both preparation and publication succeeded on that first attempt. At verification, `alpha` pointed to `0.15.0-alpha.22`; historical `latest` remained `0.14.0-alpha.0`.

The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.15.0-alpha.22) retain the exact [npm archive](https://github.com/imjszhang/js-superagent/releases/download/v0.15.0-alpha.22/js-superagent-0.15.0-alpha.22.tgz) and [preparation manifest](https://github.com/imjszhang/js-superagent/releases/download/v0.15.0-alpha.22/manifest.json). The manifest records the same source commit and `sourceDirty: false`; `published: false` describes preparation, while the workflow and registry verification establish publication independently. Later documentation commits do not replace this release source or its artifacts.

| Published artifact | Verified identity |
| --- | --- |
| Package | `js-superagent@0.15.0-alpha.22` |
| Archive SHA-256 | `4078e73d75c542376d5f0379e5a84e2cc54ab6df330b27705151ab01c92b7a80` |
| Registry integrity | `sha512-iCEuDP5gBYKKgTPhnOV0PDUBcimpNi9ABZDtewsZ0oA5398yQSybK8DHYzDEk7z4bPX1+H5ZtYg24q5PdpaKKg==` |
| Manifest SHA-256 | `c86e05f363b03771c27a69be2aa2a43302233ffd7a95f3df539ed00c5b2c4441` |

The registry archive, publishing workflow artifact and final locally tested candidate were byte-identical. An isolated registry consumer on Node 24.22.1 and npm 11.19.1 installed the exact version with lifecycle scripts disabled and verified the lockfile integrity. SDK loading and the public observer capability passed; opening missing state failed without initialization, and the CLI returned the exact version without creating runtime state.

`npm audit signatures --json --include-attestations` returned empty `invalid` and `missing` lists and verified the package's signed attestations. The verified SLSA payload matched the independently inspected archive digest, repository, source commit, `.github/workflows/publish.yml`, `refs/heads/main` and workflow run `46245594286`, attempt 1. An exact-version registry query initially returned HTTP 404 while the original publishing job was still running. Verification waited for availability; no second publication or workflow rerun was attempted.

Validation was kept separate by scope:

- The official publishing workflow log records **1,838/1,838 Node tests**, with **0 failures, 0 cancellations and 0 skips**, plus **154/154 core tests**, **154/154 SQLite tests**, build/declaration checks, upstream provenance and clean-package checks on Node 24.
- Focused adapter/runtime checks passed **52/52** on Node 24. The **12/12** new compaction regressions also passed on minimum-supported Node **22.13.0**, with no skips. They cover candidate assessment, a resumed notification session, malformed/foreign/request frames, tool denial, inspection-only runtime failure handling and cancellation cleanup; this is not a full runtime suite on Node 22 or a real-model/channel acceptance claim.
- The generic `js-superagent-skill` consumer passed **59/59** on Node 22.13.0 with the final SDK archive and the published `js-longrun@0.2.0-alpha.5` archive. An independent host application's acceptance suite passed **164/164** on Node 24. Both had no skips and verified standard component binding, exact archive/lock integrity and a single resolved SDK peer. The generic suite contains no host application's business code.

The original local parallel Node run recorded **1,818 passes, 9 failures and 11 cancellations out of 1,838**, with no skips. All **14** affected, unchanged test files were rerun serially without editing assertions or timeouts: **101/104 passed**, with no cancellations or skips; only the three previously observed native-file-event tests in `test/state-watch.test.mjs` remained failed on that host. The core, SQLite and package checks passed separately. These local limits remain separate from the fully passing official release preparation.

This release changes only the Codex coordinator's protocol-event handling and diagnostics. It preserves the existing coordination-context freshness checks and retry policy. Deployment, recovery of an already failed notification, real channel delivery and consumer business schedules require their own acceptance records.

Subsequent live acceptance exposed a gap in alpha.22: a valid `item/started` compaction event passed, but the corresponding `item/completed` event failed inspection with `invalid-control-item`. The only field outside its closed params list was `contentTokenCount: null`; removing just that field in isolated predicate replay made the same completion pass. No classification action or delivery receipt was produced by that failed recovery. The actual Codex `0.171.0-alpha.13.2` generated schema defines this optional nullable integer, requires a distinct completion timestamp, and leaves notification/item objects open. Alpha.22's synthetic completion fixture had only changed the start frame's method and missed that native completion shape. Its successful historical tests and publication checks remain valid records of their narrower coverage, not proof of restored live delivery. Alpha.23 addresses this compatibility gap with native-schema-derived start/completion fixtures and a minimal consumption contract; it does not change the separate coordination freshness or retry policy.

## 0.15.0-alpha.23 candidate validation

On 2026-11-29, focused compaction/coordinator/work-event tests passed **30/30** on Node 24; the **14/14** compaction tests also passed on minimum-supported Node **22.13.0**. Both runs had zero failures, cancellations and skips. The fixtures cover the actual native start/completion schemas, nullable and integer completion telemetry, ignored future metadata, unchanged structured-result selection, forbidden tools/requests, foreign scope, inspection-only failures and cancellation cleanup. No real model or channel was invoked by these checks.

The core and SQLite suites each passed **154/154**; release metadata and public-documentation checks passed **5/5**. Release consistency, upstream provenance, declaration checks and clean-package smoke also passed. The previously recorded local full-suite/native-file-event limitations above remain historical evidence; this candidate's local verification did not repeat that full suite. The unchanged full PR and publishing checks subsequently passed, as recorded below. Candidate tests do not establish restored live notification delivery.

## 0.15.0-alpha.23 publication

Published 2026-11-29 through [attempt 1 of the trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/46250171842/attempts/1) from clean source commit [`7385b640f7c6bb9d862b5d97b12d3a93b1678a87`](https://github.com/imjszhang/js-superagent/commit/7385b640f7c6bb9d862b5d97b12d3a93b1678a87). Both preparation and publication succeeded on that first attempt. At verification, `alpha` pointed to `0.15.0-alpha.23`; historical `latest` remained `0.14.0-alpha.0`.

The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.15.0-alpha.23) retain the verified original [npm archive](https://github.com/imjszhang/js-superagent/releases/download/v0.15.0-alpha.23/js-superagent-0.15.0-alpha.23.tgz) and [preparation manifest](https://github.com/imjszhang/js-superagent/releases/download/v0.15.0-alpha.23/manifest.json). The manifest names the same source commit and `sourceDirty: false`; its `published: false` describes preparation, while the workflow and registry receipt establish publication. Later documentation commits do not replace this release source or artifacts.

| Published artifact | Verified identity |
| --- | --- |
| Package | `js-superagent@0.15.0-alpha.23` |
| Archive SHA-256 | `4b5dc748f1dc464262676763b70f32bbc13d40b8b9676d04a32f181d38ccb5c1` |
| Registry integrity | `sha512-G0KKUpMCUXliB+jV4f3OLHXKplIkTVfQfk20kExGATJNPzCi1M9Q+CZsRr+vn0eboy4QAbgiij2oj45gD4pwGQ==` |
| Manifest SHA-256 | `b7d7a2fb7ed0eb46f0708c1ad3d1b3a23d5ddc9d80b3ebe5e94ccd2c3e2698fa` |

The registry archive, publishing workflow artifact and final locally tested candidate were byte-identical. A fresh isolated registry consumer using Node 24.22.1 and npm 11.19.1 installed the exact version with lifecycle scripts disabled and verified its lockfile integrity. SDK loading and the version-1 public observer capability passed; opening missing state was rejected without initialization, and the CLI returned `0.15.0-alpha.23` without creating runtime state.

`npm audit signatures --json --include-attestations` returned empty `invalid` and `missing` lists and verified the package's signed attestations. The verified SLSA payload matched the archive digest, repository, source commit, `.github/workflows/publish.yml`, `refs/heads/main` and workflow run `46250171842`, attempt 1. The original publishing job waited for registry availability and completed successfully; no second publication or workflow rerun was attempted.

Validation scopes:

- The official publishing workflow log records **1,840/1,840 Node tests**, with **0 failures, 0 cancellations and 0 skips**, plus **154/154 core tests**, **154/154 SQLite tests**, build/declaration checks, upstream provenance and clean-package checks on Node 24. The preceding [PR CI](https://github.com/imjszhang/js-superagent/actions/runs/46249384888) also passed the full release check and **44/44** minimum-Node storage/observer tests.
- Local focused and minimum-version checks retain the separate **30/30** and **14/14** candidate-validation results above. These do not claim a new local full-suite run or real-model/channel acceptance.
- The generic `js-superagent-skill` consumer passed **59/59** on Node 22.13.0 with the final SDK archive and `js-longrun@0.2.0-alpha.5`. An independent host application's suite passed **164/164** on Node 24. Both had zero failures, cancellations and skips and verified standard binding, exact archive/lock integrity and a single resolved SDK peer. The generic suite contains no host application's business code.

This release corrects the observed completed-notification compatibility gap; it preserves the separate coordination-context freshness and retry policy. Publication and isolated consumer tests do not establish that a previously failed notification has recovered. Deployment, any authorized recovery attempt and real channel delivery require their own acceptance records.

## 0.16.0-alpha.0 publication

Published on 2026-11-29 through [attempt 1 of the trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/46268054821/attempts/1) from clean source commit [`3b7a42a8260cd5a95b4609ac73ac8834d6f785a4`](https://github.com/imjszhang/js-superagent/commit/3b7a42a8260cd5a95b4609ac73ac8834d6f785a4). Preparation and publication both succeeded on that first attempt. The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.16.0-alpha.0) retain the original workflow archive and manifest. Later documentation commits do not replace that release source or its artifacts.

| Artifact | Verified identity |
| --- | --- |
| Package | `js-superagent@0.16.0-alpha.0` |
| Archive SHA-256 | `95fbd5bf9373e460ae05b494dbd6022bdd4170e213c470f3bf3286c8cb680641` |
| Registry integrity | `sha512-53Am21KjgElTnejZTEaKAx8hq4xdKaONWEZFa4nxKHr/N75whe/K+PlNTMqjLJXKT7nRlRW/AtfgksjdOuYGIw==` |
| Manifest SHA-256 | `a81fe9ca21f38f4a23efc2a8715e20366310d1c7bf728e19cc945da848addcbb` |

The registry archive, publishing artifact and final tested candidate were byte-identical. The workflow's manifest records this source and `sourceDirty: false`; `published: false` describes preparation only. A clean registry consumer on Node 24.22.1 and npm 11.19.1 verified exact lockfile integrity, CLI/SDK loading and the public observer's missing-state rejection without creating runtime state. `npm audit signatures --json --include-attestations` verified the registry signature and provenance with empty invalid/missing lists; the signed payload identifies this archive, source commit, repository, main ref, `publish.yml` and workflow attempt. At verification, `alpha` pointed to this version and historical `latest` remained `0.14.0-alpha.0`.

The first read-only artifact download exceeded its 180-second network limit. No publication was repeated. The official artifact ZIP was then downloaded through the GitHub API and checked against GitHub's artifact ID, originating run/source, size and ZIP SHA-256 before applying the unchanged manifest, tarball, registry, signature and consumer checks. This download delay was separate from the successful publishing workflow.

Validation scopes:

- The publishing workflow passed **1,945/1,945 Node tests**, **154/154 core**, **154/154 SQLite**, declarations, upstream provenance and clean-package checks, with zero failures, cancellations or skips. [Final PR CI](https://github.com/imjszhang/js-superagent/actions/runs/46266668386) also passed the full check and **109/109** minimum-supported Node 22.13 contracts; [main CI](https://github.com/imjszhang/js-superagent/actions/runs/46267986921) passed at the released source.
- The exact candidate package combination passed the skill's **60/60** on Node 22.13 and 24, scheduler **213/213**, and an independent host's **164/164** plus one actual managed-command intake acceptance test, without skips. These generic component checks do not depend on a host's private business implementation.
- Local native-directory-event limitations, earlier CI failures, the corrected preview-registration race and bounded nested-child diagnostics remain in [routing/lifecycle validation](routing-lifecycle-validation.md). Runtime files run serially to isolate OS fixtures; no per-test timeout or assertion was relaxed. The complete successful release run does not rewrite the earlier failed observations.

Opting in still requires a public revisioned configuration change and capable assessor, and advances state to schema 16. Installation does not opt in or upgrade existing deployments. Consumer queues, task cadence and real model/channel/business acceptance remain independent; publication does not retry historical work or establish live delivery.

## 0.17.0-alpha.0 publication

Published on 2026-11-30 (Asia/Shanghai; 2026-11-29 UTC) through [attempt 1 of the trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/46288177760/attempts/1) from clean source commit [`d93cde3bc749fcaecfc8a5031fe8717985fb42b7`](https://github.com/imjszhang/js-superagent/commit/d93cde3bc749fcaecfc8a5031fe8717985fb42b7), merged by [PR #35](https://github.com/imjszhang/js-superagent/pull/35). Preparation and publication succeeded; [main CI](https://github.com/imjszhang/js-superagent/actions/runs/46288148848) passed at the same source.

The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.17.0-alpha.0) retain the original [workflow archive](https://github.com/imjszhang/js-superagent/releases/download/v0.17.0-alpha.0/js-superagent-0.17.0-alpha.0.tgz) and [manifest](https://github.com/imjszhang/js-superagent/releases/download/v0.17.0-alpha.0/manifest.json). Both downloaded assets were checked byte-for-byte against the verified workflow artifact. Annotated tag object `45df2df5336c42972a84ca5925a2efa6c22c2ea6` resolves to the exact source above. This later documentation update does not move the tag or replace the released artifacts.

| Artifact | Verified identity |
| --- | --- |
| Package | `js-superagent@0.17.0-alpha.0` |
| Archive SHA-256 | `54b88df1020a50ef7caab4aeda9221af2c679543821870f5639208959761658f` |
| Registry integrity | `sha512-EqilfuDUXwgqrfuBSXuSMcUS62GnOL0ukn5iFqSHWzjAFJdjVnzV+/NbLTVAZtJM36lUSr+yeqN4d25qQdkoqQ==` |
| Manifest SHA-256 | `6d73b3308df959020ad93635ce6928e2e1cdab1bbf7ef6e394ba87801c892ed0` |

The final tested candidate, publishing workflow artifact and registry archive were byte-identical. The preparation manifest identifies this exact source with `sourceDirty: false`; its `published: false` field describes preparation, while the completed workflow and registry establish publication. At verification, `alpha` pointed to this version and historical `latest` remained `0.14.0-alpha.0`.

A clean registry consumer on Node 24.22.1 and npm 11.19.1 installed the exact version with lifecycle scripts disabled, checked lockfile integrity, loaded the SDK/CLI and verified the public observer capability. Opening missing state was rejected without creating runtime state. Registry signature and signed SLSA provenance verification passed with no invalid or missing signatures. The verified provenance binds this archive digest, source commit, repository, `.github/workflows/publish.yml`, `refs/heads/main` and workflow attempt 1; its payload SHA-256 is `71331ff54cbe5c3ed3f48bae6006195b00dda9600bdba5d99d8b4565c85a8090`.

Validation scopes remain separate:

- [PR CI](https://github.com/imjszhang/js-superagent/actions/runs/46286765540) records **1,973/1,973 Node tests**, **154/154 core**, **154/154 SQLite** and **160/160 minimum-supported Node 22.13 contracts**, with no failures or skips. Main CI and the publishing workflow both completed successfully at the released source.
- The separate local minimum-Node run passed **325/325 targeted tests** with no failures, cancellations or skips. This selection is distinct from the 160-contract CI job and is not a full runtime run on Node 22.
- Managed-job/lifecycle tests passed **57/57**, including 15 new phase, permission and diagnostic cases; the execution-budget group passed **26/26**. DSH bridge/handoff failures, preserved cleanup ownership, schema 17 and exact consumer checks are detailed in [phased-job validation](phased-jobs-validation.md).
- The earlier macOS directory-event limitation remains a recorded host observation. The same original real-event tests passed in PR CI; no mock, assertion relaxation or reconciliation change was used to conceal the local failures.

This release replaces the independent managed-tool invocation window with admitted-run execution scopes, per-command/child bounds, assignment background settlement and explicit preview leases. There is no legacy budget execution mode. Old `maxDurationMs` settings require stopped, revision-checked replacement; schema 17 prevents older writers from treating the new state as compatible. DSH bridge v2 sessions and v2 active handoff leases have explicit upgrade boundaries; historical evidence is retained without automatic replay. Publication does not upgrade hosts, change consumer business cadence, recover historical failures or establish real model/channel delivery.

## 0.18.0-alpha.0 publication

Published on 2026-11-30 (Asia/Shanghai) through [attempt 1 of the trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/46338752801/attempts/1) from clean source commit [`bc1fe2b3382ad3e7c72624d0c82b453c1bb3d490`](https://github.com/imjszhang/js-superagent/commit/bc1fe2b3382ad3e7c72624d0c82b453c1bb3d490), merged by [PR #37](https://github.com/imjszhang/js-superagent/pull/37). This single OIDC run completed successfully; [main CI](https://github.com/imjszhang/js-superagent/actions/runs/46338708458) passed at the same source.

The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.18.0-alpha.0) retain the original [workflow archive](https://github.com/imjszhang/js-superagent/releases/download/v0.18.0-alpha.0/js-superagent-0.18.0-alpha.0.tgz) and [preparation manifest](https://github.com/imjszhang/js-superagent/releases/download/v0.18.0-alpha.0/manifest.json). The downloaded release assets were checked against the verified workflow artifact. Tag object `5a410fd8f03728c9b7c462a6a379598ce80c1c63` resolves to the exact source above. This later documentation update does not move that tag or replace either asset.

| Artifact | Verified identity |
| --- | --- |
| Package | `js-superagent@0.18.0-alpha.0` |
| Archive SHA-256 | `2607187f6bd1da7969825c9a65ae47a1f19c66a0ed2ebdc762955fb2fa8af376` |
| Registry integrity | `sha512-PfxwD5KPQmTVXTaJfvJ2m9fr9qDdLhHriJPc7ZgvyHA145SWVsa6cIfiXwNCBK7+VvXv2Nc/t4jv/SlPTw5IHg==` |
| Manifest SHA-256 | `242ff2af0947ee9d2c9428676a6717ed71bfd5d5c35ec67c0d5b77dc79e21dc7` |

The final local candidate, workflow artifact and registry archive were byte-identical. The manifest records the released source with `sourceDirty: false`; its `published: false` field describes preparation, while the completed workflow and registry establish publication. At verification, `alpha` pointed to `0.18.0-alpha.0`; historical `latest` remained `0.14.0-alpha.0`.

A clean registry consumer on Node **24.22.1** and npm **11.19.1** installed the exact version with lifecycle scripts disabled, checked lockfile integrity and loaded the SDK and CLI. The public observer reported capability version 1 and rejected missing state without creating runtime state. Registry signature and signed SLSA provenance verification passed with empty invalid/missing lists. The verified payload binds this archive digest, repository, released source, `.github/workflows/publish.yml`, `refs/heads/main` and attempt 1; its SHA-256 is `17e11049268ee533deb607d86582557e557a5b0af06dcd2882fc57eeb1c67aac`.

Validation scopes remain separate:

- [Final PR CI](https://github.com/imjszhang/js-superagent/actions/runs/46337436062) passed **2,022/2,022 Node tests**, **154/154 core**, **154/154 SQLite** and **208/208 minimum-supported Node 22.13 contracts**. Main CI passed, and the publishing workflow independently passed the same full Node/core/SQLite preparation, declarations, upstream-core verification and clean-package checks.
- The final isolated consumer used this SDK archive with `js-longrun@0.2.0-alpha.8` and skill source `241be354b6cafef8689a894ca21c0d33dcdb43d6`. Skill **60/60** and longrun **213/213** passed separately on Node **24.22.1** and **22.13.0**. An independent host passed **172/172** plus one synthetic intake/notification acceptance test. All had zero failures, cancellations or skips; the SDK and longrun shared one SDK peer, and **343 + 31 archived files** remained byte-identical after testing.
- Earlier storage-fixture failures and local native-directory-event limitations remain in [work-event validation](work-event-validation.md). No directory-event assertion or timeout was relaxed; successful CI is a separate observation, not a rewrite of local failures.

This release scopes work-result coordination to verified event facts and actual dependencies, separates historical failures from current status and preserves bounded pause/stop recovery. Execution uses schema 18 and requires `workEventContextVersion: 1` for coordinated work results. Stop affected services before the documented upgrade; an older writer must not open upgraded state. Installation and publication do not enable business tasks, change host queues or cadence, retry historical failures or establish real model/channel delivery.

## 0.18.0-alpha.1 publication

Published on 2026-11-30 (Asia/Shanghai) through [attempt 1 of the trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/46357719381/attempts/1) from clean source [`86f4e0492419c0036a0f2ed54512e2d73ffee0ba`](https://github.com/imjszhang/js-superagent/commit/86f4e0492419c0036a0f2ed54512e2d73ffee0ba), merged by [PR #39](https://github.com/imjszhang/js-superagent/pull/39). The single OIDC run and [main CI](https://github.com/imjszhang/js-superagent/actions/runs/46357640721) both completed successfully at that exact source.

The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.18.0-alpha.1) retain the original [workflow archive](https://github.com/imjszhang/js-superagent/releases/download/v0.18.0-alpha.1/js-superagent-0.18.0-alpha.1.tgz) and [preparation manifest](https://github.com/imjszhang/js-superagent/releases/download/v0.18.0-alpha.1/manifest.json). Downloaded assets match the verified workflow artifact. Tag object `fedeaaa1056b3d566cccd692ce0f53d935a07396` resolves to the publishing source above; this documentation update does not move the tag or replace the package or assets.

| Artifact | Verified identity |
| --- | --- |
| Package | `js-superagent@0.18.0-alpha.1` |
| Archive SHA-256 | `352ee9e1a998721d3b58303f2490a32de52151f62ee648e754c9108073d6c71e` |
| Registry integrity | `sha512-0xhnypBli/tEYb+Y28KFPd8BNng3HAzgCQTDCzDcoh93gzeRnvPBK5XOVcAMIoaquIggqsACMyZFU27v6RlVkQ==` |
| Manifest SHA-256 | `00941c8a9885efa08059ee1d4a7d8e8799e1011ea8ff7af75bdae767cc918483` |

The final local candidate from `bd7895546705ea83881939650b5ba7c7dc70da1d`, workflow artifact and registry archive are byte-identical. The release manifest identifies the publishing source with `sourceDirty: false`; its `published: false` describes the preparation stage. At verification, `alpha` pointed to `0.18.0-alpha.1` and historical `latest` remained `0.14.0-alpha.0`.

A clean registry consumer on Node **24.22.1** and npm **11.19.1** installed the exact version with lifecycle scripts disabled, checked lockfile integrity, loaded the SDK/CLI, observed public capability version 1 and rejected missing state without creating runtime state. Registry signature and signed SLSA provenance checks passed with empty invalid/missing lists. Verified provenance binds the archive digest, repository, source, main branch, publishing workflow and attempt 1; its payload SHA-256 is `a677089ba45eccc5f64fc47af55305e099b0abe054314d4c6723a78286340374`.

Main CI passed **2,039/2,039 Node tests**, **154/154 core**, **154/154 SQLite** and **225/225 minimum-supported Node 22.13 contracts**. The publishing workflow independently passed the same full Node/core/SQLite preparation, declarations, upstream-core verification and clean-package checks. Exact-package matrix and original failed-regression observations are recorded in [work-event validation](work-event-validation.md#alpha1-final-ci-and-package-verification); no native-directory-event assertion or timeout was weakened.

The unchanged `js-longrun@0.2.0-alpha.8` archive was independently reverified with this registry SDK: one exact SDK peer, both packages' signatures/attestations, source/workflow identities, CLI/public read-only smoke and original longrun Release assets passed. Its `v0.2.0-alpha.8` tag and source `1f8a7feabb88d29edf323fa6682fab0ba3452703` were retained; longrun was not republished for this pairing.

This patch changes only the default work-event status projection for a proven terminal producer's committed cleanup lease. New runs, current business outcomes, reports, actual expanded reads and authority still invalidate stale decisions. Ordinary process status keeps the retained owner until cleanup finishes. Schema remains 18; an existing alpha.0/schema18 project needs no new schema migration, but affected services must still be safely stopped, backed up and rebound for a package upgrade. Publication does not change host queues/cadence, retry historical failures or prove real delivery.

## 0.18.0-alpha.2 publication

Published through the [successful trusted workflow](https://github.com/imjszhang/js-superagent/actions/runs/46378936537) from clean source `653a62b425a9bda4c6404e2d2dd11fe8a4692dfd`, after [PR #41](https://github.com/imjszhang/js-superagent/pull/41) passed and merged. The [annotated tag and prerelease](https://github.com/imjszhang/js-superagent/releases/tag/v0.18.0-alpha.2) retain the exact workflow archive and manifest. No local npm publication or historical request retry was performed.

PR CI passed 2,057 Node tests, 154 core tests, 154 SQLite tests and 243 minimum Node 22.13 contract tests. Main CI and the publishing workflow also passed their complete release checks. The original native watcher tests passed on GitHub macOS without weakened assertions. Local directory-event delivery failures were separately reproduced with plain Node on both supported Node versions; file events remain hints and consumer-owned periodic reconciliation remains required. This publication does not claim that an affected host's native event delivery has recovered.

The workflow archive and registry archive are byte-identical. Independent clean consumers verified the SDK/CLI, registry signature and signed provenance naming this exact source, repository, main ref and publishing workflow. The unchanged longrun `0.2.0-alpha.8` was independently installed with this SDK and verified to resolve the same peer and provenance; it was not republished. Schema 18, the two-correction limit and consumer queues/schedules remain unchanged.

| Artifact | Verified digest |
| --- | --- |
| Archive SHA-256 | `3552305897680d2b52b9c15348aaa4542381210c27533818e72aaff7891d78f1` |
| Manifest SHA-256 | `2ee84fbb4659de1f296e677467339a473485026173dcfcbe9e251b9e0aacf46e` |
| Registry integrity | `sha512-y5m41odQSoD8bohNuTWWyEOHjBCK7Ei+q0XXv0c9jIsnXG+wngg7tPOv5MXfWSllcISfGjujYwuUmRXr0m1yeA==` |

At verification, `alpha` points to `0.18.0-alpha.2`; historical `latest` remains `0.14.0-alpha.0`. Deployment, new model requests and real channel delivery require separate evidence.
