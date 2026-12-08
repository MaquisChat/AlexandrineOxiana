# FR-849 — third look (after the second fix round, Ruling R920)

Looked at: worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`, branch `fr-849-bulk-copies`, head 26f0aeb (this round cce9ce5..26f0aeb; the branch's product change 85f70f9..26f0aeb in `run.ts`, with `stored-copies.ts` and `fs/source-stop.ts`). Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`, files `FR849-look3-*.log`. My mutation helpers are `fr849look3-mut.py`, `fr849look3-mut.sh`, `fr849look3-probe.sh` and the probe's text `fr849look3-probe-tail.ts` in the same folder. The probe file `packages/library/src/import/bulk/zz-probe3-FR849-linked.test.ts` (a copy of `fr837-bulk-copies.test.ts` with a `PROBE3` block appended) was removed by its exact name. At the end `git status --short` is empty and HEAD is still 26f0aeb. Nothing was committed.

**Verdict: READY WITH FIXES**

The mend is right and is what R920 1 asks: the real spelling is worked out lexically (`join(workReal, relative(work, p))`), no system call is made on the path judged, the spelling filter is not widened, and a skipped file still goes at the archive's end or the run's cleanup. The check of point 2 is answered correctly: I read the adapters and no adapter hands a work-folder file in its real spelling (proven also with the real archive and Zotero Web adapters in a linked library, probes P3 and P4). Every ruled point is done as ruled and nothing else changed. Two halves of the guard have no test: its spelled half where the spellings differ (mutation REALONLY passes all 49 tests), and "no system call on the path judged" while its folder has a read outstanding (mutation AFTERCALL passes all 49 tests). Both are proven by probes and both need tests only.

## Ruled points (R920, the FR-849 part)

| point | ruled | state | how I checked |
|---|---|---|---|
| 1 | SL-1 (a): guard also asks of the real spelling, `join(this.workReal ?? work, relative(work, p))`, no call on `p`; test first (T16 linked, read under the real path) | done as ruled | Diff of `run.ts` (3 code lines, 1 comment, `dropItemCopies` only). `sourceFolderOutstanding` is purely lexical (`dirname(resolve(path))` compared to stored folders; `fs/source-stop.ts:489-493`). Red log `FR849-fix2-red.log` at cce9ce5: `expected [] to deeply equal [ 'zotero-web/22222KM4/survey.bin' ]` (1 failed, 45 passed); the same with cce9ce5's `run.ts` and the new tests (`FR849-fix2-T1L-at-cce9ce5.log`). My mutations SPELLED, BASE, BASE2, AND and WORKREALIGN are each caught by T16L. |
| 2 | check whether an adapter hands `item.files` in real spelling; prove it with one linked-library test; mend only if it fails | done (no mend), answer right; the proof test uses a synthetic adapter (TL-3) | I read every `ctx.workDir()` user: `scan.ts` `zipItems` (`join(await ctx.workDir(), "zip-n")`), `extract/zip.ts` (`resolve(destDir)`, `join(base, ...segs)`, no realpath), `sniff` (path handed on as given), `zotero-web.ts` (`join(work, a.key)`, `fileOnce` returns `dest`, `dest.zip` or the entry path of `extractArchive`), `zotero-local.ts` and `calibre.ts` (database copies only), `device.ts` (no work folder). The engine never rewrites `item.files` before `dropItemCopies`. T1L runs `archiveOf`, the test file's own adapter, not a real one; my probes P3 (Zotero Web, T10 in a linked library) and P4 (the real folder and archive adapter, the person's folder also reached through a link) pass at head and fail under WITHINREAL, so the real adapters hand spelled paths. |
| 3 | SL-2 (a): `realpath` of the work folder fails once in `ensureWorkDir`, OWN3's case; no call on the person's files; batch finishes; entries go; fails under L8 | done as ruled | OWN3F; L8 caught by it (`FR849-look3-2-L8.log`: `expected [ …(2) ] to deeply equal []`, the two calls being `realpath …/own-…/a.pdf` and `…/b.pdf`). It asserts `failed === 1`, so it cannot pass with the fault not injected. |
| 4 | SL-3 (a): MF1 with the first file already gone; second file still goes; fails under L7 | done as ruled | MF1G; L7 caught by it (`FR849-look3-1-L7.log`: `- "b-extra.bin": false` / `+ "b-extra.bin": true`). The fixer's choice of a second file of no known type is right: a PDF would be stored and removed by `dropStored` whatever the loop does. |
| 5 | SL-4, SL-5 accepted | nothing done (correct) | diff |
| 6 | the seven files alone and the typecheck | done | Fixer's logs `FR849-fix2-final-*.log`: 49, 25, 4, 134, 50, 6, 99 passed; typecheck log present. I re-ran only `fr837-bulk-copies.test.ts` and the typecheck (below). |

Nothing else changed: the round touches only `run.ts` (`dropItemCopies`) and `fr837-bulk-copies.test.ts` (T16 loop gains T16L; a `realpathFails` hook in the `fs/promises` mock, reset in `afterEach`; a new describe with T1L, OWN3F, MF1G). No file under `docs/`. The commit messages carry no model name outside the trailers. No sentence a person sees was added or changed.

## Findings

### TL-1 — Important (a guard has no test) — the guard's spelled half is not pinned where the two spellings differ
- **What is wrong.** Mutation REALONLY (the guard asks only `sourceFolderOutstanding(join(workReal, relative(work, p)))`, the spelled `sourceFolderOutstanding(p)` dropped) passes all 49 tests (`FR849-look3-4-REALONLY.log`). T16 runs in a library at its real path, where both spellings are one, and T16L registers only the real spelling.
- **Reachable.** The run's own given-up reads register the spelled path too: `prepareFiles` reads `this.read("stat", f.path, …)` and `this.read("realpath", f.path, …)` (`run.ts:1793`, `:1802`), and `read` registers its path when given up (`run.ts:1438-1462`, `noteAbandonedRead`). R920 1 says "a file is skipped when a given-up read is outstanding in its folder under either spelling".
- **Evidence.** Probe P1 (T16 in a linked library, the read registered under the spelled folder) passes at head (`FR849-look3-probe3-head.log`) and fails under REALONLY (`FR849-look3-probe3-REALONLY.log`: `expected [] to deeply equal [ 'zotero-web/22222KM4/survey.bin' ]`).
- **Fix.** Tests only: add P1's case to the T16 loop (mode "spelled" in a linked library). It must fail under REALONLY.

### TL-2 — Important (a guard has no test) — "no system call on the path judged" while its folder has a read outstanding is not pinned
- **What is wrong.** Mutation AFTERCALL (the guard moved after `fsp.realpath(p)` and asked of the real path the call returns, the natural alternative R920 1 rules out) passes all 49 tests (`FR849-look3-9-AFTERCALL.log`). T16 and T16L check only that the download is still there; the mutated code still skips the file, after making a `realpath` call into the folder that has not answered (R729 N1).
- **Evidence.** Probe P2 (T16L recording every `realpath` on the download after the read is registered) passes at head and fails under AFTERCALL (`FR849-look3-probe3-AFTERCALL.log`: `expected [ Array(1) ] to deeply equal []`, the call being `realpath …/via-link/Lib/.tmp/batch-…/zotero-web/22222KM4/survey.bin`).
- **How bad.** On a drive that does not answer, the run's drop would wait on that call (it is not let go), which is what the guard exists to prevent. The guard order dates from 7d11494; this round made it part of the ruling's wording.
- **Fix.** Tests only: T16 and T16L also assert that no `realpath`, `lstat`, `stat`, `open` or `rm` is made on the download (either spelling) after the read is registered (P2's check). It must fail under AFTERCALL.

### TL-3 — Minor — T1L's name speaks of "the adapters", but it runs the test file's own adapter
T1L uses `archiveOf`, which builds its paths with `join(await ctx.workDir(), …)` itself, so it shows only that `ctx.workDir()` gives the spelled path; `zipItems`, `extractArchive`, `sniff` and the Zotero Web download are not run. The answer to the check is right (my reading above, and probes P3 and P4 with the real adapters fail under WITHINREAL: `FR849-look3-probe3-WITHINREAL.log`, `expected [ 'zotero-web/22222KM4/survey.bin' ] to deeply equal []` and `expected [ 'b.pdf' ] to deeply equal []`). Tests only: either rename T1L so its name does not claim the adapters, or add P4 (the real folder and archive adapter, the person's folder also through a link, the duplicate's unpacked copy gone before the archive's end, no call on the person's file) and P3 (T10 in a linked library).

### TL-4 — Minor — widening the spelling filter of `dropItemCopies` to the real path is not caught (equivalent today)
Mutation WIDEN (`!within(work, p) && !within(workReal, p)`) passes all 49 tests (`FR849-look3-8-WIDEN.log`) and the probes (`FR849-look3-probe3-WIDEN.log`). It is equivalent today: no adapter hands a real-spelled work path, and a person's own file cannot lie in the work folder's real path (the same argument as the second look's for `dropStored`; P4 with the person's folder through a link sees no call on the person's file). Listed for completeness, like SL-4. No fix.

## Attacks on the mend (section 3)
- **A system call on the path judged or on a person's file.** None: `join`, `relative` and `sourceFolderOutstanding` are lexical; the guard is asked before `fsp.realpath(p)`. P2 at head records no `realpath` on the download after the read is registered. OWN3 and OWN3F pass; P4 (linked library, person's folder through a link) records no realpath, lstat, stat, open or rm on the person's file after its store.
- **A person's file reaching a removal.** Point 2 did not widen the filter: `if (!within(work, p)) continue;` is unchanged and comes first. Nothing new reaches `dropStoredCopies`, which re-checks the real path inside the work folder's real path.
- **A file skipped for ever.** A skip only leaves the file in the work folder: the archive's `finally` removes `zip-n` and the run's cleanup removes the batch folder (`run.ts:1053`). T16 and T16L see the file at the batch's end, then the folder is removed. Unchanged by the round.
- **Fallback.** With `workReal` falling back to `work`, the real spelling equals `p`: the guard is as before the mend. A `p` equal to the work folder itself would ask of `.tmp` (an extra skip only).
- **A linked library behaves as one at its real path?** For `dropStored`'s filter and the owner check, yes (SL1, T9L). For `dropItemCopies`: the spelling filter (T1L, P3, P4), the owner check (by `realpath(p)`), `cutAtLock` (no path) and now the outstanding guard under both spellings (T16L, P1) hold. `dropStored` has no outstanding guard in either form (FR-837's design, unchanged). The spelled half and the no-call property are the untested parts (TL-1, TL-2).

## The new tests (section 4)
- **T16L**: asserts what its name says; discriminates (SPELLED, BASE, BASE2, AND, WORKREALIGN caught). It registers the read by converting the path in the test through the library root's real path, which equals the work folder's real path unless `.tmp` itself is a link; acceptable. No fixed wait.
- **T1L**: asserts the duplicate's copy is gone and the paths are spelled; catches WITHINREAL. Its name overclaims (TL-3).
- **OWN3F**: asserts the injected failure happened (`failed === 1`), so it cannot pass with the fault missed; catches L8. As the fixer says, it fails the first realpath of the batch folder after its `mkdir`; if another such call came first, `failed === 1` still holds but the fault would land elsewhere. Acceptable.
- **MF1G**: catches L7. Its name says "as MF1", but b is no longer a duplicate (its only kept file is gone, so b ends as a failed item); the assertion is about the second file going at b's outcome, which is what matters.
- None uses a fixed wait.

## Mutations
Each applied alone to `packages/library/src/import/bulk/run.ts`, `src/import/bulk/fr837-bulk-copies.test.ts` run alone (49 tests), restored with `git checkout --`. Probe runs used the probe file with `-t PROBE3`.

| # | mutation | caught? | by (assertion) | log |
|---|---|---|---|---|
| 1 | L7: `if (real === null) continue` becomes `break` | caught | MF1G (`"b-extra.bin": true`) | FR849-look3-1-L7 |
| 2 | L8: fallback `.catch(() => "/")` | caught | OWN3F (`expected [ …(2) ] to deeply equal []`) | FR849-look3-2-L8 |
| 3 | SPELLED: guard asks only of the spelled path (the mend undone) | caught | T16L (`expected [] to deeply equal [ 'zotero-web/22222KM4/survey.bin' ]`) | FR849-look3-3-SPELLED |
| 4 | REALONLY: guard asks only of the real spelling | NOT caught (TL-1); caught by probe P1 | none; P1 | FR849-look3-4-REALONLY, FR849-look3-probe3-REALONLY |
| 5 | BASE: real spelling from the wrong base, `join(dirname(workReal), relative(work, p))` | caught | T16L (same assertion) | FR849-look3-5-BASE |
| 6 | BASE2: `join(workReal, relative(workReal, p))` (gives `p` back) | caught | T16L (same assertion) | FR849-look3-6-BASE2 |
| 7 | AND: `\|\|` between the two spellings becomes `&&` | caught | T16L (same assertion) | FR849-look3-7-AND |
| 8 | WIDEN: spelling filter widened to `within(work, p) \|\| within(workReal, p)` | NOT caught (equivalent today; TL-4) | none | FR849-look3-8-WIDEN, FR849-look3-probe3-WIDEN |
| 9 | AFTERCALL: guard moved after `realpath(p)` and asked of the returned real path | NOT caught (TL-2); caught by probe P2 | none; P2 (`expected [ Array(1) ] to deeply equal []`) | FR849-look3-9-AFTERCALL, FR849-look3-probe3-AFTERCALL |
| 10 | WORKREALIGN: `const workReal = work` in `dropItemCopies` | caught | T16L (same assertion) | FR849-look3-10-WORKREALIGN |
| 11 | WITHINREAL: spelling filter `within(workReal, p)` only | caught | T1L (`expected { 'a.pdf': false, 'b.pdf': true, …(1) } …`); also probes P3, P4 | FR849-look3-11-WITHINREAL, FR849-look3-probe3-WITHINREAL |

## Test results at the final head (26f0aeb, alone)
- `src/import/bulk/fr837-bulk-copies.test.ts`: 49 passed, 18.8 s; slowest test UN1 (FR-837 R910 1), 893 ms (`FR849-look3-final.log`; at the start of the look 49 passed, slowest A1, 801 ms, `FR849-look3-0-head.log`).
- `@ao/library` typecheck: passes, exit 0 (`FR849-look3-typecheck.log`).
- Probe file (`-t PROBE3`, 4 tests) at head: 4 passed; slowest P4-zipL, 558 ms (`FR849-look3-probe3-head.log`).

## Questions for the coordinator

1. **TL-1, the spelled half of the guard in a linked library.**
   - (a) Add P1's case to the T16 loop (linked library, read under the spelled folder); it must fail under REALONLY. Tests only.
   - (b) Accept: T16 pins the spelled half in a library at its real path.

   **Recommend (a).** One more mode in an existing loop; the probe is the test.
2. **TL-2, no call on the path judged while its folder has a read outstanding.**
   - (a) T16 and T16L also assert that no system call is made on the download after the read is registered; it must fail under AFTERCALL. Tests only.
   - (b) Accept: the order is from 7d11494 and no one proposes to change it.

   **Recommend (a).** It is the property the guard exists for (R729 N1) and the wording R920 1 used.
3. **TL-3, T1L runs a synthetic adapter.**
   - (a) Add P4 (and P3) as tests with the real adapters; keep T1L.
   - (b) Rename T1L so its name does not speak of the adapters.
   - (c) Accept as is: the check's answer is right and the probes showed it.

   **Recommend (a)** if a fixer is at work for 1 or 2; otherwise (b).
4. **How to close.** If (a) for 1 and 2: tests only, so a closing check (each new test fails under its named mutation, nothing else changed) is enough, without a fourth look.
