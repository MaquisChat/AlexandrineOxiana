# FR-848: adversarial review

**Verdict: READY WITH FIXES.** The product change is exactly the design's section C and nothing more. Every attack I tried on the product failed. Four mutations that no test of the branch catches remain. Each one is a missing test, not a product fault. Probes show that the product is right in each case, and each probe fails under its mutation. The fixes are tests only.

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`, branch `fr-848-capture-raw`, head 676db32, base 85f70f9. Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/` as `FR848-rev-*.log`. At the end `git status --short` was empty and the head was still 676db32. I committed nothing.

## 1. Does the change match the design and the rulings?

Yes. The product diff is `capture/link-capture.ts` (+14/-3) and comments only in `stored-copies.ts`.

- Call A (`link-capture.ts:540`) comes right after the one read of the raw info (:537). It takes all of `infoFiles`, is not guarded by `raw`, and comes before the duplicate check, the refresh and the nothing-saved return. This is C.2 step 1.
- `others` (:567, :574) is the final `else` of the single classification loop. This is C.2 step 2.
- Call B (:598-599) comes after the comments loop and before `provenance`, the recheck and the store. `keep` holds `resolve` of every input and caption. This is C.2 step 3.
- The code comment at :519 and the doc lines in `stored-copies.ts` read as C.2 step 4 and the helper section ask.
- Nothing listed in C.2 step 5 or "Not changed" was touched. No existing test was edited. No sentence a person sees was added or changed. There is no migration.
- I.2, I.3, I.4 and I.6 were all answered (a), and none of them was built. That matches the rulings.

**The builder's six named deviations.** All six are harmless.
1. T11's name `zextra`: correct. `aoTest00001.extra.info.json` sorts before `aoTest00001.info.json` ('e' < 'i'), so the design's name would have become `infoFiles[0]`. Design F7 is caught (log F7).
2. T3 checks the stored comments while held: correct. The destruction in T3 removes that original, so it cannot be checked after release.
3. T9's extra chat file: needed. Without it T9 cannot fail at the base. Design F4 is still caught (log F4).
4. T12's `failed > 0`: fine. This is the same pattern as FR-837's F2.
5. T7 and T8 compare against a reference run: a fair reading of the design.
6. T13 locks the project from inside the `rm` hook: fine, and it did not hang.

**Unnamed deviations.** I found none in the product. In the tests, T12's name says "an info or comments file", but a single link never asks for comments, so only call A's failure is exercised (finding F-6).

## 2. Findings

### F-1 (Important, tests only): Ruling A on call B has no test
- **What is wrong.** T5 and T10 pin the overwrite under a destruction for call A only. No test pins that a raw comment list, or an unclassified download, is overwritten when a destruction is in progress.
- **Evidence.**
  - Mutation M1 gives call B `projectId: "not-this-project"`, so B never overwrites. All 13 tests pass (log `FR848-rev-M1.log`).
  - Design F10b (call B replaced by a plain `fsp.rm` loop) is caught only by T8's person-file guard, not for the overwrite.
  - Probes PB (a comment list hard-linked at publish, another destruction held) and PC (a `live_chat.json` hard-linked, another destruction held) pass on the product: their links read zeros (log `FR848-rev-probe-1.log`). Under M1 both fail (log `FR848-rev-M1-probe.log`).
- **Fix.** Add PB and PC as tests (the design's T5 for call B).
- **Product change needed:** no.

### F-2 (Important, tests only): nothing pins that call B is awaited before the store
- **What is wrong.** The design's guarantee C.1 point 4 needs B to finish before `createSourcePreAuthorized`. T3 checks `hasPost` when its `rm` hook is entered, and an unawaited removal still gets there before the store.
- **Evidence.**
  - Mutation M7b (`void dropStoredCopies(...)` for call B): all 13 tests pass (log `FR848-rev-M7b.log`).
  - With A and B both unawaited (M7), only T13 fails, and only for call A (log `FR848-rev-M7.log`).
  - Probe PE delays the comments `rm` by 300 ms in the hook, then checks `hasPost`. It gives `[false]` on the product (log `FR848-rev-probe-1.log`) and fails under M7b (log `FR848-rev-M7b-probe.log`).
- **Fix.** Make T3's hook wait before it checks for a source, as PE does. Do the same for T1.
- **Product change needed:** no.

### F-3 (Minor, tests only): D.10's exclusion is pinned for the snapshot name but not for the stripped comments name
- **Evidence.**
  - Mutation M10 builds `keep` before the comments loop, so the `comments-<i>.platform-comments.json` inputs are not in it. All 13 tests pass (log `FR848-rev-M10.log`).
  - Probe PD is a profile item with comments whose download list also names `comments-0.platform-comments.json` (bytes `RAW-COLLIDE`). It passes on the product: the stored comments are stripped. Under M10 the item's store fails and the run ends without being held (log `FR848-rev-M10-probe.log`).
- **Fix.** Add PD as a test (T9's twin for comments).
- **Product change needed:** no.

### F-4 (Minor, tests only): "call A is not guarded by `raw`" has no test
- **What is wrong.** The design says an unreadable info file goes too (C.2 step 1). A truncated or non-JSON info file can still hold the cookie.
- **Evidence.**
  - Mutation M9 (`if (raw) await dropStoredCopies(...)`): all 13 pass (log `FR848-rev-M9.log`).
  - Probe PF replaces the info file with non-JSON text that holds `fake-secret-cookie`. On the product the file is gone while the capture is held, and the outcome is `needs-review` with the source saved. Under M9 the probe fails (log `FR848-rev-M9-probe.log`).
- **Fix.** Add PF as a test.
- **Product change needed:** no.

### F-5 (Minor, tests only; the helper's guard comes from FR-837)
- **What is wrong.** No test pins that one failing removal does not stop the removals after it. FR-848 now hands in lists of several files: every gallery-dl `.json`, and the comment lists together with `others`.
- **Evidence.**
  - Mutation F12 as I first wrote it removes only the per-file `.catch(() => {})` in `stored-copies.ts:43`. The first failure then jumps to the outer catch and the remaining paths are skipped.
  - That mutation passes the fr848 file (log `FR848-rev-F12.log`) and `fr837-working-copies.test.ts` (log `FR848-rev-F12x-fr837.log`).
  - The design's F12 in its full form (both catches removed, so the error really escapes) is caught by T12 (log `FR848-rev-F12c.log`).
- **Fix.** Give T12 a variant with two info files (as T11 has), where only the first one's `rm` fails. The second must be gone while the capture is held.
- **Product change needed:** no.

### F-6 (Minor, tests only): two test bodies say less than their names
- T12's name says "an info or comments file", but a single link has no comment list, so call B's failure path is never run. Either rename it or add a profile item with comments.
- T13's `expect(settled).toBeDefined()` is always true, and the outcome is not asserted. The probe PA shows the outcome: `captureUrl` rejects with `ProjectLockedError`. That is the existing contract for a lock at this point; `captureUrls` turns it into `PROJECT_LOCKED` (`link-capture.ts:767`). Asserting that would make T13 say what it checks.

### F-7 (Minor, the report): the builder ran 3 of the design's 12 mutations
- The report's mutation table lists F2, F4 and F6 only.
- I ran all twelve. Every one is caught by the test the design names, or by more tests. F12 is caught only in its full form (see F-5).

### F-8 (Minor, already in the base; no change asked here): media that the capture does not recognise now goes earlier and costs more
- **What happens.** The worker counts `.ts`, `.mpg`, `.mpeg` and `.weba` as finished media (`download.py` `_MEDIA_SUFFIXES`). The capture's `VIDEO_EXT`/`AUDIO_EXT` (`link-capture.ts:205-206`) do not list them.
- **Before and after.** Before FR-848 such a file was never stored (the outcome was `NO_MEDIA`) and was removed at `done()`. Now it lands in `others` and is removed before the store, overwritten over its full length if a destruction is in progress.
- **Effect.** Nothing stored changes. Only the timing and the cost of an overwrite change. The mismatch itself is a separate fault, left to the coordinator (Q2).

## 3. Attacks (step 3)

- **(a) A person's file removed or overwritten.** The attack fails.
  - A person's file and a symbolic link to it, listed in all three lists, are untouched with and without a destruction (T8).
  - Mutation M2 (no `within(work, …)`) is caught by T8.
  - Mutation M3b (`within` widened to the library root) is not caught by the fr848 file but is caught by `fr837-working-copies.test.ts` U1 and H2 (log `FR848-rev-M3b-fr837.log`).
  - A hard link inside the work folder, between a stored input and an unclassified file, would let call B's overwrite zero the input before the store. Neither the worker nor the app makes such a link: publish renames each file, and the encrypted path copies. It needs another program, which is the accepted class W1 / R906 6. I did not probe it.
- **(b) A file removed while something still reads it.** The attack fails. The raw info is read whole before A (:537), and each comment list is read whole before B (:591). Nothing reads `others`. The store reads only the inputs, and `keep` protects them (T9, PD).
- **(c) A readable copy with no known bound.** Only D.6 remains, which the rulings accept as I.1 (a).
- **(d) Crash safety.** The store and its transaction marker are unchanged. Removals under `.tmp` are not library changes.
- **(e) New failures or hangs.** None found.
  - At head: `link-capture.test.ts` 70 passed, 1 skipped (logs `FR848-rev-reg-*.log`); `link-capture-locked.test.ts` 3 passed; `fr837-capture-copies.test.ts` 4 passed; `profile-capture.test.ts` 69 passed (119.6 s).
  - A lock during call A ends the capture with `ProjectLockedError`, as a lock anywhere in this window did before (probe PA).
  - No overwrite guard was added on this branch; that guard is FR-851.

## 4. The tests themselves

- The tests have no timing dependence that I can see. Every held point is a gate, and `heldCapture` races "held" against "settled".
- Slowest tests in my runs:
  - fr848 file: T12 (619 ms, verbose log `FR848-rev-0-head.log`).
  - `link-capture.test.ts`: file 14.9 s.
  - `profile-capture.test.ts`: file 119.6 s. I did not run it verbose; the builder names I1 (4078 ms).
- The probes were in `packages/library/src/capture/zz-probe-FR848-a.test.ts`, which was removed afterwards. Their output is in `FR848-rev-probe-1.log` and the `*-probe.log` files.

## 5. Mutation table

All mutations were run against `src/capture/fr848-raw-output.test.ts` unless another file is named. Each was restored with `git checkout --`.

| # | mutation | caught | by |
|---|---|---|---|
| F1 | call A removed | yes | T1, T2, T3, T4, T5, T6, T8, T10, T11, T12, T13 |
| F2 | `commentFiles` removed from B | yes | T3 |
| F3 | `else others.push(f)` removed | yes | T7, T9 |
| F4 | `keep` filter removed in B | yes | T9 |
| F5 | A and B moved after the store | yes | T1, T2, T3, T10 |
| F6 | A folded into B | yes | T10 |
| F7 | A takes `infoFiles[0]` only | yes | T11 |
| F8 | A moved before the read | yes | T1, T2, T4, T5, T6, T9, T10, T11, T12 |
| F9 | comments removed in A, before their read | yes | T3 |
| F10a | A as a plain `fsp.rm` loop | yes | T5, T8, T10 |
| F10b | B as a plain `fsp.rm` loop | yes (person guard only) | T8 |
| F11a | helper always overwrites | yes | T6 |
| F11b | helper never overwrites | yes | T5, T10 |
| F12 | per-file catch removed (a failure ends the loop) | **NO** (also not by fr837-working-copies) | none (F-5) |
| F12b | outer catch rethrows, per-file catch kept | no (the mutation does not change behaviour) | none |
| F12c | both catches removed (the error escapes) | yes | T12 |
| M1 | call B never overwrites (wrong project id) | **NO** | none; probes PB, PC catch it (F-1) |
| M2 | `within(work, real)` removed | yes | T8 |
| M3 | `work` realpath of the root (helper returns at once) | yes | all 13 |
| M3b | `within` widened to the library root | not by fr848 | fr837-working-copies U1, H2 |
| M4 | `keep` without the inputs | yes | T9 |
| M5 | B given `files` instead of `others` | no (behaves the same, because `keep` removes inputs and captions) | none needed |
| M6 | captions pushed to `others` and dropped from `keep` | yes | T7 |
| M7 | A and B not awaited | yes | T13 |
| M7b | B not awaited | **NO** | none; probe PE catches it (F-2) |
| M8 | A moved after the duplicate and refresh branch | yes | T10 |
| M9 | A guarded by `raw` | **NO** | none; probe PF catches it (F-4) |
| M10 | `keep` built before the comments loop | **NO** | none; probe PD catches it (F-3) |

## 6. Questions for the coordinator

**Q1. Are the missing tests (F-1 to F-6) needed before merge?**
- (a) Yes. The builder adds PB, PC, PE (T1 and T3 with a delayed hook), PD and PF, a two-file variant of T12, and an outcome assertion in T13. Then a short second look runs M1, M7b, M9, M10 and F12 again.
- (b) Only F-1 and F-2 before merge; F-3 to F-6 listed as a follow-up.
- (c) Merge as it is and list all of them.

Recommended: (a). It is tests only, about 120 lines that the probes have already written once, and two of the gaps are guards of the ruled rule.

**Q2. The worker's and the capture's media extensions disagree (F-8: `.ts`, `.mpg`, `.mpeg`, `.weba`).**
- (a) List it as a new entry and leave FR-848 as it is.
- (b) Widen `VIDEO_EXT`/`AUDIO_EXT` on this branch.
- (c) Leave it.

Recommended: (a). It is outside FR-848, it changes what is stored, and it needs its own tests.
