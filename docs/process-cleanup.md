# Supervised process cleanup

The shared POSIX guardian tracks the native process and observed descendants by PID and process birth time. A guardian records and transfers the initial identity before acknowledging native readiness or accepting a prompt. The host retains that identity for fallback; it never reacquires an arbitrary process that later occupies the same PID.

Process snapshots are asynchronous and bounded (`ps` has a one-second timeout and a 4 MiB output limit). Each tree has at most one snapshot in flight. Parsing must succeed for the entire output before replacing its ownership view. Failed, truncated or malformed observations are unknown, not evidence that processes exited. An unknown observation cannot authorize signals or finish cleanup.

During execution the guardian observes approximately every 100 ms. Successful observations, including those taken during cleanup, transfer tracked identities over the existing private IPC connection. Transfers have a monotonic sequence for that guardian: the parent accepts a newer observed descendant identity if its PID was reused, and ignores reordered older frames. Group tombstones retain the old PID and birth identity. A new group with that numeric PID is authorized only after a fresh observation links its new leader to a still-owned lineage; a reused number by itself is insufficient. The original root identity never changes or becomes authorized again after sealing. Verification also retains its parent-side backup observations. If a newer transfer arrives during an asynchronous backup or cleanup scan, that older OS observation is discarded and checked again, preserving the transferred identities. This does not remove all process-scan CPU work.

Shutdown stops ordinary polling, waits for any in-flight observation, then takes a new snapshot. It sends TERM only to currently observed managed processes. As soon as a fresh observation proves the tree empty, cleanup finishes; `killGraceMs` is the upper bound for graceful shutdown rather than a mandatory sleep. Processes still alive at that boundary receive KILL, followed by continued exit verification. Repeated stop requests share one promise. The grace clock is monotonic.

A result is released only after the tree is verified empty and the native child closes. Cleanup starts before waiting for `close`, because descendants can retain stdout/stderr pipes. If a guardian dies without its cleanup acknowledgement, the parent uses the transferred identities, waits for fallback cleanup and pipe closure, and still reports guardian failure. Cleanup success does not turn an abnormal exit into a successful task. Codex app-server, the legacy verification launcher, DSH/Cursor transport and registered DSH preview producers use this contract.

DSH background handoff and preview leases deliberately keep processes alive. Ordinary turn completion does not dispose accepted leases: expiry, explicit close, collection or owner disposal still determines their lifetime. A preview guardian crash settles its registered job only after fallback cleanup.

This is cooperative POSIX cleanup, not kernel containment. Snapshot and signal are separate OS operations, and birth-time precision is limited by `ps`. Unobserved descendants that deliberately detach are outside the proven set. If the initial root already vanished while an unverified group remains, ownership stays unknown rather than adopting that group by number. A guardian crash can recover identities already transferred to its parent, not observations lost before IPC delivery. Unknown ownership remains visible through the existing runtime owner and can block shutdown until the OS can verify cleanup.

## Validation

`test/posix-process-tree.test.mjs` uses injected snapshots, clocks and signals to cover PID reuse, malformed snapshots, failed scans, retired groups, detached descendants, snapshot transfer, scan coalescing/freshness, unknown ownership, early completion and TERM-to-KILL escalation without signalling fabricated OS PIDs.

Independent review found two ownership-transfer regressions and added deterministic coverage: a reused descendant PID retained its first birth identity in the fallback owner, and an older asynchronous backup scan could erase a newer transferred detached child. Both scenarios now verify that fallback cleanup signals the current owned descendant before settling. Reordered transfers, unrelated group-number reuse and sealed-root reuse remain rejected.

Codex and registered-preview crash tests use real local Node children, including detached descendants that ignore TERM and inherit no output pipes. They assert process exit at the moment the driver/job promise settles, rather than polling after settlement. Existing DSH/Cursor, verification, handoff and preview lifecycle tests preserve their original ownership contracts.

A local macOS/Node 24.22.1 fixture ran a 100 ms Node command through the shared transport three times per configuration on 2026-11-29. The baseline was alpha.23; the candidate used verified early cleanup:

| Grace | Baseline samples (ms) | Candidate samples (ms) | Median before → after |
| --- | --- | --- | --- |
| 1000 ms | 1241, 1232, 1236 | 187, 185, 186 | 1236 → 186 ms |
| 4000 ms | 4233, 4239, 4238 | 184, 182, 183 | 4238 → 183 ms |

With only three observations, nearest-rank p95 equals the largest sample (1241 → 187 ms and 4239 → 184 ms). These measurements demonstrate removal of the fixed tail wait on this fixture; they do not measure model startup or end-to-end service latency. Deterministic tests establish the contract; CI does not impose these local millisecond thresholds.

### Commands that become ready before registration

A listener can become reachable before asynchronous process registration completes. Managed `preview()` waits for the command's durable ownership receipt before inspecting its listener. This wait consumes the original execution budget and rejects cancellation, ended work or changed authority; it never grants a preview lease merely because HTTP responded. The manager reloads the current job and verifies the same persisted process identity before and after listener inspection. Early command exit and failed registration release the wait into rejection rather than leaving a pending promise.
