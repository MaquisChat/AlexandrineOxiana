# FR-928 · HTML cleanup in a separate process

**Resume at step 2 after GitHub #613 passes.** GitHub runs [#610](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/51287845924) at `caeff465` and [#611](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/51291997561) at `3aa6d9ba` passed. GitHub #612 failed the Search sources TypeScript test recorded in [R1141](../LEDGER.md#r1141--search-sources-copy-and-record-checkpoints-23-december-2026-utc). Continue from `wip/fr928-strip-checks` at `046aeea3` after [GitHub #613](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/51326028834) passes. Read the latest [handover](../HANDOVER-2026-12-15.md) on `work`. Follow the [reviewed contract](../drafts/2026-12-21-fr928-step2-review.md) with [ledger](../LEDGER.md) R1113, R1126, R1128 and R1135–R1141.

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
2. **Launch and packaging.** In parallel extend `helper-process.ts` and `resources.ts` by kind. Reuse `startHelper` and the native launcher. Resolve parse5 and its entities package from source and real paths under pnpm, including decode and escape exports. Do not fall back to an unrelated ancestor copy. Keep parse5 bundled and strip independent of citeproc. Preserve cleaner-specific missing-resource errors. In `apps/library-service/scripts/{citation-smoke,smoke}.mjs` retain citation checks, verify a separate one-shot strip launch and reject unknown kinds. Check relocated Apple Silicon staging with embedded Node and `--artifact`.
3. **Capture and memory.** Prepare tests alongside 1 and 2, then connect their interfaces in `capture/{browser-capture,page-capture}.ts`. In `stripHtmlSnapshot` reserve each FIFO handoff before waking the waiter. Hold capacity through `Helper.exited` or confirmed launch failure without a child. Add `alive` to `htmlStripStats()`. Start ten seconds at admission. A complete reply wins over a delayed write callback. Remember only actual timeouts for ten minutes.
4. **Session tests.** Independently replace `holdCleaner`’s BroadcastChannel in `apps/library-service/src/browser-capture-session.test.ts` with a controlled cross-process fixture. Run against the joined capture path.

## Evidence before merge

- Share `citation/sandbox-input.ts`’s `HelperBudget` trial of 384 MiB with 128 MiB V8 headroom. Keep 80/36 MiB specific to citations. Charge queued inputs before retention and reserve both maximum replies before dispatch. Track retained strings, buffers and pending writes through storage and text extraction. Measure two simultaneous 48 MiB replies through plain and sealed storage with mixed workloads. Show charges return to zero. If the trial would lose a supported case, revisit the accounting and transport before adopting any limits.
- In `capture/html-strip.test.ts` replace parent Worker spies with decoded replies and real PID exits. Prove two active, eight waiting, eleventh busy, ten correct answers and recovery. Keep at most two live strip PIDs through retirement. Verify FR-948 plain failure before exhaustion with explicit 256 and 512 MiB inner heaps and the 512 MiB default. Show service survival under both allocation faults. Test blocked writes and parent loss.
- Reopen larger imports in plain and encrypted projects. Check surviving PNG/PDF and no-parts outcomes, both sealed suites and FR-969 through disconnect. Preserve the 60-second pre-plan wait, refusal on timeout while saving continues, lock precedence, close and switch barriers against staging and publication, durable saves and audits.

Use synthetic offline fixtures and the [full process](../PROCESS.md). Record first failures, planted faults, focused results, typechecks, gaps, two independent reviews, fixes and second looks. Run full verification alone after integration. Stop affected work on lost support or new refusals. Report the evidence and defer any change to size, concurrency or wording to the owner. No release.
