# FR-849: closing check of the third fix round (Ruling R921)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`, branch `fr-849-bulk-copies`, round 26f0aeb..9e76f35 (one commit). Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`, files `FR849-check3-*.log`. My mutation helper is `fr849check3-mut.py` in the same folder. I changed and committed nothing. At the end `git status --short` is empty and HEAD is still 9e76f35.

**Verdict: READY**

## What changed

`git diff --stat 26f0aeb..HEAD`: only `packages/library/src/import/bulk/fr837-bulk-copies.test.ts` (85 lines added, 14 removed). It is a test file. No product code changed.

- No assertion was removed or weakened. The old "the download is still there" assertion stands for T16, T16L and T16LS. Two assertions were added for the abandoned modes: `expect(registered).toBe(true)` (the read was in fact registered, so the call check cannot pass empty) and `expect(onDownload).toEqual([])`.
- The one change to existing setup: the abandoned read is now registered at the first `stat` of the download (the Zotero Web adapter's own `fsp.stat(got.path)`, `zotero-web.ts:1180`, made before the item is yielded) instead of at the `mkdir` of its folder. I agree with the fixer's reading: that `stat` is the adapter's hand-over, it still comes before the item is yielded (the test names stay true), and the guard's skip is still checked (SPELLED is still caught by T16L, REALONLY by T16LS). The coordinator's alternative (registration at `mkdir`, the call check starting at the hand-over) would test the same thing.
- No new test uses a fixed wait (no `setTimeout`, `sleep` or delay in the diff; the `never` promise is a read that never answers, not a wait).
- The commit message carries no model name outside the trailers.

## Ruled points (R921, the FR-849 part)

| point | ruled | state | evidence |
|---|---|---|---|
| 1 (TL-1 a) | P1 as a mode of the T16 loop; fails under REALONLY | done | T16LS; REALONLY fails only T16LS at line 1691 (`FR849-check3-REALONLY.log`) |
| 2 (TL-2 a) | T16, T16L and the new mode assert no realpath, lstat, stat, open or rm on the download after the read is registered; fail under AFTERCALL | done, with the registration point moved to the adapter's stat (see above) | AFTERCALL fails T16, T16L and T16LS, each at line 1692 (`FR849-check3-AFTERCALL.log`; each test's own failure confirmed in a JSON report, `FR849-check3-AFTERCALL-json.json`) |
| 3 (TL-3 a) | P4 and P3 as tests with the real adapters in a linked library; each fails under WITHINREAL; T1L unchanged | done | T10L (line 1693) and ZIPL (line 1896) fail under WITHINREAL; T1L unchanged in the diff and still fails (line 1788) (`FR849-check3-WITHINREAL.log`) |
| 4 (TL-4) | accepted, nothing to do | nothing done (correct) | diff |
| 5 | no product code changes | done | diff --stat |
| 6 | the three test files and the typecheck, each alone | done by the fixer (their logs `FR849-fix3-final-*.log`); I re-ran the bulk-copies file and the typecheck | below |

## Mutations

Each applied alone to `packages/library/src/import/bulk/run.ts`, `src/import/bulk/fr837-bulk-copies.test.ts` run alone (52 tests), `run.ts` restored with `git checkout --` and `git status --short` seen empty after each.

| mutation | caught? | by | failing assertion | log |
|---|---|---|---|---|
| REALONLY (ruled): the guard asks only `sourceFolderOutstanding(join(workReal, relative(work, p)))` | caught | T16LS (only) | line 1691 `expect(inAtt).toEqual([...survey.bin])`: `expected [] to deeply equal [ 'zotero-web/22222KM4/survey.bin' ]` | FR849-check3-REALONLY.log |
| AFTERCALL (ruled): the guard moved after `fsp.realpath(p)` and asked of the returned real path | caught | T16, T16L, T16LS | line 1692 `expect(onDownload).toEqual([])`: `expected [ Array(1) ] to deeply equal []`, the call `realpath …/Lib/.tmp/batch-…/zotero-web/22222KM4/survey.bin` | FR849-check3-AFTERCALL.log, FR849-check3-AFTERCALL-json.log |
| WITHINREAL (ruled): the spelling filter `within(workReal, p)` only | caught | T10L, ZIPL (and T1L) | T10L line 1693 `expect(inAtt).toEqual([])`: `expected [ 'zotero-web/22222KM4/survey.bin' ] to deeply equal []`; ZIPL line 1896 `expect(atArchiveEnd).toEqual([])`: `expected [ 'b.pdf' ] to deeply equal []`; T1L line 1788 | FR849-check3-WITHINREAL.log |
| SPELLED (own): the SL-1 mend removed, the guard asks only of `p` | caught | T16L | line 1691: `expected [] to deeply equal [ 'zotero-web/22222KM4/survey.bin' ]` | FR849-check3-SPELLED.log |
| NOFILTER (own): the first filter `if (!within(work, p)) continue;` of `dropItemCopies` removed | caught | OWN3, OWN3F, ZIPL | ZIPL line 1898 `expect(calls).toEqual([])`: `expected [ …(2) ] to deeply equal []`; OWN3 line 1535, OWN3F line 1830 | FR849-check3-NOFILTER.log |
| NOOWNER (own): the owner check of `dropItemCopies` removed | caught | T9, T9L | line 1425: `expected [] to have a length of 1 but got +0` | FR849-check3-NOOWNER.log |
| DSANY (own): the filter of `dropStored` lets every path through | caught | OWN3, OWN3F, ZIPL | ZIPL line 1898 `expect(calls).toEqual([])`: `expected [ Array(1) ] to deeply equal []`; OWN3 line 1535, OWN3F line 1830 | FR849-check3-DSANY.log |

Every mutation kept all other tests passing (REALONLY 1 failed and 51 passed; AFTERCALL 3 and 49; WITHINREAL 3 and 49; SPELLED 1 and 51; NOFILTER 3 and 49; NOOWNER 2 and 50; DSANY 3 and 49).

## The new tests

- **T16LS** asserts what its name says: linked library (`expect(realRoot).not.toBe(spelled)`), the read registered under the spelled folder (`toReal` is the identity in this mode), the download still there at the batch's end, no call on it afterwards. It cannot pass with the read never registered (`registered` is asserted).
- **T16, T16L** (strengthened): the recorder matches any path ending `zotero-web/<att>/survey.bin`, so both spellings are seen. It records only calls through the mocked `node:fs/promises`; the product's drop (`run.ts`, `stored-copies.ts`) uses that module, as AFTERCALL's capture shows.
- **T10L**: the real Zotero Web adapter in a linked library; the download is gone at the batch's end. It does not itself assert the spelling of the handed path, but WITHINREAL shows it depends on it.
- **ZIPL**: the real `folderAdapter`, library and person's folder each through a link. It asserts the duplicate's unpacked copy is gone at the archive's end, the archive folder is spelled through the library's link, and no realpath, lstat, stat, open or rm is made on the person's file (either spelling) once a group is stored; the person's file keeps bytes, inode, size and modification time. With the product at head no such call is made on the person's file after its store (the assertion at line 1898 passes); NOFILTER and DSANY show the recorder does see such calls when they happen.

## Findings

### C-1: Minor: a leftover reset of the hook no longer used
In the T10/T16 loop, `fsHooks.onMkdir = undefined;` (line 1684) stays although the loop no longer sets `onMkdir`. Harmless (the `afterEach` also resets it). A fix would only remove the line; not needed for this round.

## Test results at 9e76f35 (alone)

- `src/import/bulk/fr837-bulk-copies.test.ts`: 52 passed, duration 17.6 s. Slowest test MO1 (FR-837 R912 2, an item marked gone from Zotero and seen again unchanged), 927 ms. Log `FR849-check3-head.log`.
- `@ao/library` typecheck: passes, exit 0. Log `FR849-check3-typecheck.log`.

## Questions for the coordinator

None that block. The moved registration point (fixer's first uncertainty) is acceptable as done.
