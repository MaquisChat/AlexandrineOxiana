# FR-928 · HTML cleanup in a separate process

**Paused at R1151.** The owner requested a pause. Scheduled automation was disabled and verified. Resume only on the owner's explicit instruction. R1152 preserves a separately reviewed, unintegrated draft for an opt-in bounded wire reader. Caller and storage accounting and full-load capacity remain open before wiring. R1151 returns an internal promise through each page-text job's own derived write. The verified change is pushed at `57743466` on `wip/fr928-combined-session`. Both independent full reviews and second looks passed. Across the original run and isolated reruns, 366 focused cases passed. The R1150 probe's estimated admission exceeded the trial budget and full-load capacity remains open. GitHub #618 and #619 were in progress at 1:32 p.m. Central. Keep the first-write guard, two active and eight waiting in FIFO order, the ten-second deadline from admission and capacity held through `Helper.exited`. Preserve larger direct imports, the separate managed browser and extension limits, Guard A and on-screen wording. Keep capture on the original Worker until wiring. After wiring, show a fresh cleaner PID and its exit around `/capture/browser`. Follow ledger R1113, R1126, R1128 and R1135–R1151. [Handover](../HANDOVER-2026-12-15.md) · [Reviewed contract](../drafts/2026-12-21-fr928-step2-review.md) · [R1151](../LEDGER.md#r1151--individual-background-page-text-completion-for-fr-928-23-december-2026-utc) · [GitHub #618](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/51404468491) · [GitHub #619](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/51419823728) · [R1152 draft patch](fr928-bounded-frames.patch)

## Approved scope

Keep larger direct HTML imports. R1135 supersedes the draft’s 10 MiB input trial for caller-supplied fetchers. R1137 demonstrates 5,242,881 UTF-16 units. No new ceiling was approved. One Han character can take that request to 10,485,762 wire bytes. Keep the managed browser and extension limits at 5 Mi UTF-16 units. Page text follows separately. Keep Guard A at 3,145,728 stored units. Preserve every on-screen word.

Alongside R1137’s retained-body tests, copy the [direct import probe](fr928-direct-size.test.ts.txt) into `packages/library/src/capture/r1138-direct-size.test.ts` in a clean test checkout. From `packages/library` run `pnpm exec vitest run src/capture/r1138-direct-size.test.ts` offline on the base and candidate. It exercises spaces inside the opening paragraph tag at 10,485,761 UTF-16 units with ASCII alone and with one Han character. On `3aa6d9ba` both direct inputs cleaned to small snapshots (283 and 285 bytes), reopened with derived text and passed audit verification. The extension capture API refused both as expected. The probe checks UTF-8 bytes via `Buffer.byteLength`. The proposed transport would instead occupy 10,485,761 Latin-1 bytes and 20,971,522 UTF-16LE bytes respectively.

R1139 traced the two comment-padded failures to `ERR_WORKER_OUT_OF_MEMORY` on the unchanged `3aa6d9ba` Linux base. At 10,485,761 UTF-16 units, the all-ASCII input and the input with one Han character exhausted the worker before the 10-second limit. Both direct imports succeeded with the 512 MiB old-space option and reopened with the expected bytes, derived text and verified audits. The supported ceiling remains undetermined. [R1139](../LEDGER.md#r1139--html-cleanup-worker-ran-out-of-memory-on-large-comments-23-december-2026-utc)

Copy the [comment heap probe](fr928-comment-heap.test.ts.txt) into `packages/library/src/capture/r1139-compare.test.ts` in a clean test checkout. From `packages/library`, run the same Vitest file offline on the base and candidate in both modes.

```sh
env -u NODE_OPTIONS pnpm exec vitest run src/capture/r1139-compare.test.ts
NODE_OPTIONS=--max-old-space-size=512 pnpm exec vitest run src/capture/r1139-compare.test.ts
```

Record results for both padding shapes. To count the run with the 512 MiB option, check for `desktop: true` and a `reopened` line for each comment fixture. Keep both reopened-output checks passing through migration. Use the default outcome for diagnosis. A clean refusal can pass in that run. The observer reports on the first in-process worker. Gather separate evidence for the child helper's PID and heap limit on the candidate.

## Proposed branch split

Use separate development worktrees. Paths below start at `packages/library/src` unless marked otherwise. Agree the frame, launch, completion and memory interfaces first. Write failing tests before fixes in each branch. Preserve all three R1137 checks as passing baselines.

1. **Transport and host, [R1140](../LEDGER.md#r1140--first-html-cleanup-protocol-for-fr-928-23-december-2026-utc).** `helper-frames.mjs`, its declarations and `helper-host.mjs` now handle `strip workerPath heap`. The host takes one `clean` request and the existing `capture/html-strip-worker.mjs` supplies the answer. Keep canonical lossless text, the `html` reply, five known refusals and plain `failed`. Preserve `capture/html-strip.mjs`’s `serializeBounded` through final CSP and the 48 MiB reply bound. Capture still uses its original launch path.
2. **Launch and packaging.** The parent takes one clean request, uses pinned parse5 and entities lookup and real pnpm paths for exact read roots including decode and escape, and waits through process and pipe cleanup via `Helper.exited`. Keep parse5 bundled, strip independent of citeproc and cleaner-specific missing-resource errors. The Linux packaging smoke checks cover both kinds and reject unknown kinds. They preserve cold and warm citation launches and check the relocated single-use cleaner separately for exact output, rejection of unexpected output, exit and permissions. Both full smoke runs contained citeproc. The separate guarded launcher, host and cleaner probe passed and exited without citeproc or `node_modules`. Show a fresh PID and its exit around `/capture/browser` after wiring. Relocated Apple Silicon staging with embedded Node and `--artifact` remains pending. [R1143](../LEDGER.md#r1143--html-cleaner-launch-for-fr-928-23-december-2026-utc) · [R1144](../LEDGER.md#r1144--linux-packaged-html-cleaner-checks-for-fr-928-23-december-2026-utc)
3. **Capture and memory.** Internal `capture/strip-pool.ts` has isolated coverage in `strip-pool.test.ts` and `strip-pool-real.test.ts`. The FIFO reserves handoffs before waking waiters, permits two active and eight waiting, and holds slots through `Helper.exited` or a confirmed launch failure without a child. It uses a 512 MiB default inner heap, starts the ten-second timer at admission, lets a complete reply win over a delayed write callback and remembers actual timeouts for ten minutes for retry refusal. It uses compact copies and charged scratch, then hands decoded bytes to the consumer. Gather the offline pressure evidence below before connecting `capture/{browser-capture,page-capture}.ts`. Add `alive` to `htmlStripStats()` when wiring the pool. Preserve larger direct imports, the managed browser and extension limits, Guard A and shared memory accounting through storage.
4. **Session tests.** `holdCleaner` in `apps/library-service/src/browser-capture-session.test.ts` uses cleaner selection as the initial barrier. Separate tests cover a real blocked helper and its release. The parent writes the private release marker, and the helper has test-only read access to it. Run session tests again against the joined capture path.

## Offline pressure harness

In an isolated checkout with dependencies available, copy the [manual pressure test](fr928-pressure.test.ts.txt) to `packages/library/src/capture/r1147-pressure.test.ts`. Use Node 22.23.5 and run each command separately from `packages/library` offline with the package's configured 30-second Vitest timeout.

```sh
NODE_OPTIONS=--max-old-space-size=512 nice -n 10 pnpm exec vitest run src/capture/r1147-pressure.test.ts -t 'pressure plain' --reporter=verbose
NODE_OPTIONS=--max-old-space-size=512 nice -n 10 pnpm exec vitest run src/capture/r1147-pressure.test.ts -t 'pressure encrypted' --reporter=verbose
NODE_OPTIONS=--max-old-space-size=512 nice -n 10 pnpm exec vitest run src/capture/r1147-pressure.test.ts -t 'rejects both pressure gate' --reporter=verbose
```

Each pressure run sends ten distinct 5 Mi UTF-16-unit wide inputs through a synthetic fetch and a test bridge to the real pool and pipes, with a synthetic inner worker. The two 48 MiB ASCII replies meet at the write gate and eight replies are small. Check two active and eight waiting at admission, ten starts, a peak of two live helpers and full retirement. Reopen the real store to check SHA-256 digests, provenance and capture/store audit pairs. Guard A skips page text for both large replies and the eight small captures have derived text.

Compare `helperUsage` with V8 headroom, external memory and RSS across the sampled writes and retirement. R1147 charged 388,169,728 bytes at the first file write in both modes, leaving less than 14 MiB against the 384 MiB trial. The tally excludes caller strings and storage allocations. The sampled parent alone reported 407,989,844 bytes external and 804,450,304 bytes RSS at the first encrypted pre-write callback. The samples include the test runner and cover specific moments in the parent. Whether the workload fits remains open. Design and measure accounting through caller retention and storage, hold smaller jobs with `holdPageTextWorkers`, and measure mixed workloads before wiring. Preserve larger direct inputs and current limits. [R1147](../LEDGER.md#r1147--offline-html-cleaner-pressure-tests-23-december-2026-utc)

The manual runs did not cover ten wide direct imports of 10 Mi UTF-16 units each. If all ten compact copies were held together, they would use 200 MiB. Reserving two 97 MiB active jobs on top of those copies would exceed the 384 MiB trial. No new limits were approved.

### Replay the offline mixed workload

Use an isolated checkout of `0b903930` on `wip/fr972-citation-memory` with the complete pnpm dependency layout. Check `df -i` before making a copy. Copy the [manual mixed test](fr928-mixed.test.ts.txt) to `packages/library/src/capture/r1148-mixed.test.ts`. From `packages/library` under Node 22.23.5, run this command offline with the package's default 30-second Vitest timeout.

```sh
NODE_OPTIONS=--max-old-space-size=512 nice -n 10 pnpm exec vitest run src/capture/r1148-mixed.test.ts --reporter=verbose
```

Both modes send five small synthetic pages through a test bridge and real storage with held synthetic page text. The fifth cleaner overlaps a real citation helper with synthetic CSL style and locale data. Verify two active and two queued text jobs during overlap and two parked with three queued after helper exit. Both modes charged 101,717,758 bytes at the fifth cleaner start and 102,772,950 bytes during overlap. The 1,833-byte caller charge persisted through page-text idle and reached zero on release. Check reopened snapshots, derived text digests, the audit chain and five capture/store pairs in each mode. The checkout replay exited zero and library typecheck passed. This test reopens the repository in the same process and leaves storage allocations and full-load capacity to be measured. [R1148](../LEDGER.md#r1148--offline-mixed-capture-and-citation-test-23-december-2026-utc)

### R1149 staging results

The change applies to HTML at 65,536 UTF-16 units and above, using chunks of up to 64 KiB of UTF-8. The existing encryption holds all sealed parts until the first-write guard permits direct writes of those parts. Pasted writes check Stop and lock at that guard. Binary files and smaller HTML keep their existing encoding and sealing paths.

On Linux with Node 22.23.5 and `--max-old-space-size=512`, the maximum-reply runs took 10,931 ms plain and 15,205 ms encrypted. Both reopened correctly and charges reached zero on release. Plain still charged 388,169,728 bytes at the first write. The first encrypted pre-write callback sampled 221,538,376 bytes external and 620,032,000 bytes RSS, compared with 407,989,844 and 804,450,304 at R1147. The parent snapshots cover different interleavings, with three helper starts at that point in R1149 and four in R1147. Peak use and fit within the trial budget remain open. The R1148 mixed checks and both R1138 tag-padded direct imports passed on the candidate. Both R1139 comment-padded imports at 10,485,761 UTF-16 units reopened with desktop settings and reproduced the expected worker heap exhaustion at defaults. [R1149](../LEDGER.md#r1149--large-html-staging-for-fr-928-23-december-2026-utc)

### Replay the combined offline pressure test

Use an isolated checkout of `6f058fe0` on `wip/fr928-mixed-join` with the complete pnpm dependency layout. Check `df -i` before copying. Copy the [manual combined test](fr928-combined.test.ts.txt) to `packages/library/src/capture/r1150-combined.test.ts`. As for R1147, use Node 22.23.5 and run each command separately from `packages/library` offline with the package's 30-second Vitest timeout.

```sh
NODE_OPTIONS=--max-old-space-size=512 nice -n 10 pnpm exec vitest run src/capture/r1150-combined.test.ts -t 'combined plain' --reporter=verbose
NODE_OPTIONS=--max-old-space-size=512 nice -n 10 pnpm exec vitest run src/capture/r1150-combined.test.ts -t 'combined encrypted' --reporter=verbose
NODE_OPTIONS=--max-old-space-size=512 nice -n 10 pnpm exec vitest run src/capture/r1150-combined.test.ts -t 'releases the barrier' --reporter=verbose
```

Verify that both maximum replies are pending with two held page-text workers and a live citation helper. Check reopened snapshots, Guard A, eight derived texts, ten distinct source and transaction audit pairs and zero charge after release. At overlap, compare shared helper usage, logical caller retention, sealed payload and V8 headroom. Decoded reply charges are already part of shared usage. These samples cover different interleavings and omit sealing scratch and later repository copies. Full-load capacity remains open. [R1150](../LEDGER.md#r1150--combined-offline-html-cleaner-pressure-test-23-december-2026-utc)

## Evidence before merge

- Share `citation/sandbox-input.ts`’s `HelperBudget` trial of 384 MiB with 128 MiB V8 headroom. Keep 80/36 MiB specific to citations. Charge queued inputs before retention and reserve both maximum replies before dispatch. Track retained strings, buffers and pending writes through storage and text extraction. Measure two simultaneous 48 MiB replies through plain and sealed storage with mixed workloads. Show charges return to zero. If the trial would lose a supported case, revisit the accounting and transport before adopting any limits.
- In `capture/html-strip.test.ts` replace parent Worker spies with decoded replies and real PID exits. Prove two active, eight waiting, eleventh busy, ten correct answers and recovery. Keep at most two live strip PIDs through retirement. Verify FR-948 plain failure before exhaustion with explicit 256 and 512 MiB inner heaps and the 512 MiB default. Show service survival under both allocation faults. Test blocked writes and parent loss.
- Reopen larger imports in plain and encrypted projects. Check surviving PNG/PDF and no-parts outcomes, both sealed suites and FR-969 through disconnect. Preserve the 60-second pre-plan wait, refusal on timeout while saving continues, lock precedence, close and switch barriers against staging and publication, durable saves and audits.

Use synthetic offline fixtures and the [full process](../PROCESS.md). Record first failures, planted faults, focused results, typechecks, gaps, two independent reviews, fixes and second looks. Run full verification alone after integration. Stop affected work on lost support or new refusals. Report the evidence and defer any change to size, concurrency or wording to the owner. No release.
