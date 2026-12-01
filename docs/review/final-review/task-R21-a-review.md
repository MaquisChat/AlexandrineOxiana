# Round 21, batch A: review (FR-789, FR-792, FR-700, FR-701 i)

Worktree `.claude/worktrees/kg-1`, branch `r21-a-engine`, range 7a7125e..ce8bbf7. Reviewer did not build it.

## Verdict: READY WITH FIXES (three Important, five Minor)

## Important

**I1. FR-789: the "two relinks of the same file" test does not guard the serialisation.** `packages/library/src/reconnect.test.ts:1197`: `relinkSeams.awaitingTurn = () => releaseFirst()`. The FIRST relink calls `awaitingTurn` too, before its own copy, so it releases itself and is never held. The second relink then finds the target already restored. Mutation: `const inTurn = (fn) => fn()` (no queue) in `relinkMissing`. The test still **passes** (`copies === 1`). The same test with the release on the second call only (`if (++turns === 2) releaseFirst()`) fails under that mutation (`expected 2 to be 1`) and passes on the head. The report's "seen failing first" held only because the seam did not exist at the base. **Fix:** release on the second `awaitingTurn` call only.

**I2. FR-789: the copy now runs inside a write-queue turn, but without the turn's source stop (FR-780 / R715).** `reconnect.ts:1323` runs `copyBack` in `inTurn`, and `:1332` calls `copyFileAtomic(src, staged, { mode })` with no `stop`. The verify's `hashStream` has none either. The relink's source is, by its nature, an outside drive or share. Before this change a stalled read there held only the relink. Now it holds the library-wide queue:
- A lock waits for the running turn (`projects.ts` `lockAtOnce`; `state.ts` `serialNext`).
- A close waits for it too.
- `askRunningTurnToEnd` (`state.ts:280`) aborts `turn.stop`, but only reads made through `sourceStop()` (`mutate.ts` `copyFile`) listen to it.
- No source-wait report is raised (FR-783).

So a silent source can keep a lock or a close waiting with nothing said and no way to stop it. Known by reading. A governed change that waits behind a held copy turn, and no deadlock, was seen in a probe. I did not reproduce a real stall. **Fix:** pass the turn's stop (`core.turnStop()` through a package helper) to `copyFileAtomic` and to the verify read, as `Tx.copyFile` does. Or report the wait through the turn's source-wait.

**I3. FR-792: the "one rule" misses a third reader of `Sources/`.** `reconnect.ts:453` (`expectedFiles`, used by `checkIntegrity` and `relinkMissing`) still has `if (name.startsWith(".")) continue;`. A dot-named source is now loaded by the repo and found by search, but its files are never checked by "Check library", and a missing one is never relinked. The probe showed `checkIntegrity` checking two of three present sources. The brief asked that the readers of `Sources/` decide by one rule. **Fix:** `if (!maySourceFolder(name)) continue;` (`readSource` already returns null for a file).

## Minor

- **M1.** `index/sink.ts:45` (the unlocked encrypted project's load) is untested for the dot rule. Mutating it back to `startsWith(".")` leaves `index/index.test.ts` at 59/59 passing. **Fix:** an encrypted variant of the FR-792 test that goes through `indexUnlockedProject`.
- **M2.** FR-700 narrowing of `readAny`: `capture/profile-capture.ts:1119` (`recordEdit`, reading a STORED platform-metadata asset) is missing from the report's table. Before, any failure there (a damaged sealed file, EACCES, an evicted cloud file) was "unchanged". Now everything but ENOENT is thrown out of `recordEdit`, and `:837` has no catch around it, so one unreadable stored snapshot ends the whole profile run. **Fix:** in `recordEdit`, a non-lock failure → `"not-checked"`.
- **M3.** `index/annotations-cap.test.ts:241` asserts wall-clock time (`m.ms < 1000`, `performance`-timed) and RSS peak sampled by a worker on a real 2 ms timer. Under load it is uncertain by construction and will fail again in a full run on a loaded machine. This predates the round, and the batch did not change it. **Smallest fix:** measure CPU time (`process.cpuUsage()` delta) for the synchronous `indexSource` call instead of elapsed time, or move the time bound to a performance-only run.
- **M4.** FR-701 (i): the publish happens only in the HTTP error handler (`server.ts:384–389`). Some changes run outside any request and are not covered: the scheduled Zotero sync (`zotero-sync-scheduler.ts`), watched-folder intake, a background capture. When their undo fails, the main screen is still not told until something else publishes. A bulk import's end does publish (`state.ts` ≈:1386). The 409 sentence stays true, because that refusal itself passes through the error handler and publishes first. **Fix:** call `publishIfWarningsChanged()` at the end of those runs too.
- **M5.** This finding is outside the scope and predates the round. The same ENOTDIR pattern holds one level up: `repo/state.ts:556–572` reads `Projects/<name>/project.json` for every name that does not begin with a dot. A FILE directly in `Projects/` whose name has no dot (the Finder's custom-icon file `Icon\r`) therefore makes `readMaybe` throw ENOTDIR, and the library does not open. Known by reading; not probed. Worth a line in the list.

(Seen, not a finding: in an unlocked encrypted project, a damaged `source.json.enc` is reported twice in the rebuild's errors: by `populate` and again by the reload of unlocked projects.)

## What lies directly in `Sources/` (probe, real files under a temp root; head unless said)

| Entry | Open / list (repo) | Rebuild + search | Check library (`checkIntegrity`) |
|---|---|---|---|
| `.DS_Store` (file) | plain: opens (**base: open THROWS ENOTDIR**); encrypted: opens (manifest, base too) | not a source, no error | not seen |
| `._2026-01-01-some-source` (file) | as `.DS_Store` (base: ENOTDIR on plain as well, if alone) | not a source, no error | not seen |
| dot folder with a valid source (`.hand-made`) | loaded (base too) | **indexed, found** (base: not) | **skipped** (I3) |
| dot folder, no record | nothing | nothing, no error | nothing |
| dot folder, damaged record | plain: skipped silently (unchanged) | reported in errors (base: silently skipped); encrypted: reported twice | — |
| empty folder | nothing | nothing | nothing |
| symbolic link to a folder outside holding a source | loaded through the link (base too) | indexed (base too) | walked |
| `.creating-0123` holding a valid source | plain: NOT loaded (base: loaded); encrypted: from the manifest | not indexed (base: not) | skipped |

- The app makes no staging folder inside `Sources/`: `.creating-` is used only in `Projects/`, and trash goes to `.tmp/`. So the `.creating-` exception in `maySourceFolder` excludes nothing the app makes there; a crash leaves no source-looking leftover in `Sources/`.
- The repo's loader, the rebuild, `sink.ts` and `readSource` now share `maySourceFolder` and `readSourceRecord`. `reconnect.ts:453` does not (I3).
- Nothing stored changes. Ids come from the records. The index can be rebuilt. The export's `_.` stem and its sweep are untouched by the diff; an export already included dotted sources, because the repo loaded them before this change.

## `.DS_Store`: before, or introduced?

**It existed before.** The same probe was run with the base versions of `repo/io.ts`, `repo/state.ts`, `index/rebuild.ts`, `index/sink.ts` and `index/load.ts` written into the working tree, then restored. Opening a plain project that has `.DS_Store` (or an AppleDouble `._x` file) directly in `Sources/` threw `ENOTDIR … Sources/.DS_Store/source.json`. The cause is base `state.ts` `loadSourceIndex` → `readMaybe`, which only treats ENOENT as "nothing"; `openRepo` → `loadProjects` has no catch, so the library does not open. The base rebuild did not fail, because it skipped dot names. Encrypted projects were unaffected: they load from the manifest. FR-792 did not introduce the fault. A naive FR-792 (only dropping the dot skip) would have added the same ENOTDIR to the rebuild; the head's `readSourceRecord` covers both.

## The lock-mid-read harness

`packages/library/src/repo/lock-mid-read.test.ts`, run alone (`nice -n 10`, `--testTimeout 2400000`, load ≈ 11–12): **Test Files 1 passed, Tests 44 passed (44), Duration 2158 s.** Every row finished, including:
- `rebuildIndex` (211 s)
- `indexUnlockedProject` (115 s)
- `relinkMissing (an encrypted original)` (80 s)
- `checkIntegrity` quick and full
- the backup and restore rows (the longest, 566 s)

## Mutations (each restored with `git checkout --`)

| Mutation | Result |
|---|---|
| relink not serialised (`inTurn = fn => fn()`) | implementer's same-file test **PASSES** (I1); corrected probe fails |
| `removeStagedLeftovers` made a no-op | "a leftover of either form …" fails |
| `state.ts` back to `readMaybe` (no ENOTDIR → null) | FR-792 test fails (ENOTDIR) |
| `rebuild.ts` back to `startsWith(".")` | FR-792 test fails (`indexed` differs) |
| `sink.ts` back to `startsWith(".")` | `index.test.ts` 59/59 pass (M1) |
| `undoneBatchIds` swallows the lock again | readers-locked fails ("resolved Set{} instead of rejecting") |
| `findExisting` swallows the lock again | link-capture-locked fails (`expected 1 to be +0`) |
| service error handler without `publishIfWarningsChanged` | server.test FR-701 (i) fails |

## Other probes

- **Relink.** Two relinks of DIFFERENT files at once both completed; each restored its own file. The probe used a held copy turn that a governed change (`updateSource`) waited behind; both then completed, with no deadlock. Names that are not leftovers were never removed:
  - `<target>.tmp-notes`
  - 16 uppercase hex digits
  - 15 or 17 hex digits
  - `<target>x.tmp-<16 hex>`
  - a folder named `<target>.tmp-<16 hex>`
- **FR-701 restart** (`rollback-words`, a failed undo during a session, then two reopenings):
  - with the undo still failing: `rolled-back-incomplete-write/try-again` exactly once in the session, after the first reopening and after the second;
  - with the undo then working: once, as the completed (kept) warning, and nothing pending.

  The kept warning the brief asked for is indeed not needed for persistence, and no warning shows twice.
- **What the main screen is told now.** A `library.state` event published by the error handler of the failing request, holding `rolled-back-incomplete-write` with `state: "try-again"`. `GET /libraries/integrity` has it at that moment, so the 409 sentence ("…The warning on the library's main screen says what to do.") is true then. The new code keeps only an in-memory mark of the warnings (project id, kind, state, kept id, detail), compared with what was last published; it logs nothing and publishes no new field.

## Runs (single files, `nice -n 10`)

- Typecheck `@ao/library`: clean; `@ao/library-service`: clean.
- `reconnect.test.ts`: 60/60
- `readers-locked.test.ts`: 4/4
- `link-capture-locked.test.ts`: 3/3
- `zotero-sync.test.ts`: 80/80
- `link-capture.test.ts`: 66/66
- `server.test.ts`: 167 passed, 1 skipped (the root-only `skipIf`)
- `index.test.ts`: 59/59
- `rollback-words.test.ts`: 22/22 (with the probe)
- `lock-mid-read.test.ts`: 44/44

`git status --short` is empty; the probes are removed.

## Not checked

- A real stalled drive under a relink copy (I2 is by reading).
- macOS itself: a real Finder `.DS_Store`, AppleDouble files on exFAT or SMB, `Icon\r` (M5).
- The other test files that import `repo/io.ts`, left to the coordinator's full run.
- `profile-capture.test.ts` and `bulk.test.ts`, not re-run (the implementer reports them passing).
- The background-run paths of M4, not probed.
