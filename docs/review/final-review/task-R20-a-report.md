# Round 20, batch A: report

Worktree `.claude/worktrees/kg-1`, branch `r20-a-engine`. The base is ed9d4b6 and the head is **af22421** (one commit, FR-784). Not pushed. `git status --short` is empty.

A note on the house rules. `impl-common-reader.md` is the common brief of the PDF-reader round. Its "First" step (`git merge --ff-only claude/pdf-reader-highlights` or a reset to that branch) contradicts this round's common brief, which says the base is build request 19 (ed9d4b6). I did not merge or reset, and kept the base the round brief names.

---

## Item 1: FR-784 (built)

### 1. Every writer of a temporary name inside the library or beside a destination

All the generic writers name their temporary file `<dest>.tmp-<16 hex>` (`fs/atomic.ts:22`, `tempPathFor`). "Line before write" means the marker records the destination's path on a `created` or `replaced` line before the write starts.

| Writer (file:line) | Destination | Inside a governed change? | Where a kill at the worst moment leaves the temp file | What removes it today (after this change) |
|---|---|---|---|---|
| `Tx.writeFile`, `repo/mutate.ts:271-276` (writeSmallFileAtomic / writeFileAtomic) | a project file (source.json, project.json, annotations…) | yes; line before write (`replaced` or `created`, `mutate.ts:271-272`) | beside the destination, in a folder that existed; or in a folder the change made | **new:** the marker's roll-back (`txn.ts:692`, `removeTempFilesNamed` at 705). Folders the change made: the roll-back already removed the folder |
| `Tx.copyFile`, `repo/mutate.ts:286-299` (copyFileAtomic) | an original or derived file (the named case: `original/` of an existing source, `assets.ts:357-366`) | yes; `created` line before the copy (`mutate.ts:286`) | beside the destination; `original/` existed | **new:** the marker's roll-back (same). Before this change: nothing |
| `TxnLog.add` / `retractDir` / `recordResolve`, `repo/txn.ts:180, 254, 1019` (writeSmallFileAtomic) | the marker `.tmp/txn-<id>.json` | the marker itself | `.tmp/txn-<id>.json.tmp-<hex>` | **new:** the open's sweep, once the marker is gone (`isOrphanScratchTemp`, `txn.ts:1219`, from `repo.ts:559`). Before: nothing. `MARKER` and `BACKUP` are anchored, so they never matched it |
| `TxnLog.replaced` backup copy, `repo/txn.ts:211` (copyFileAtomic) | `.tmp/txn-<id>.orig-<n>` | yes; the copy is made **before** its line | `.tmp/txn-<id>.orig-<n>.tmp-<hex>` | **new:** the open's sweep once the marker is gone (same function). Before: nothing |
| Roll-back's put-back, `repo/txn.ts:655` (writeFileAtomic) | the replaced path | the marker's undo | beside the path | the next run of the roll-back. A kill keeps the marker, and the rerun's sweep removes it |
| `repo/projects.ts:157-166` (create project) and `repo/restore.ts:566, 784, 800` (restore) | the staging folder `Projects/.creating-<id>/` | not a marker; staging | inside the staging folder | the open's existing sweep of `Projects/.creating-*` (`repo.ts:553`) |
| `repo/projects.ts:417, 467-468` (recovery-code key activation) | `<project>/keys/project-key.json`, `<project>/<UNSHOWN_FILE>` | after the commit point, outside a marker (its own crash points R141) | beside the key file (project folder, existed) | **nothing** |
| `repo/collections.ts:336, 342, 422` | `<Library>/tags.json` | no marker (workspace change, put back by hand on failure) | library root | **nothing** |
| `repo/attention.ts:118` | `<project>/attention/<id>.json` | no marker | `attention/` folder | **nothing** |
| `repo/kept-warnings.ts:112` | `<Library>/recovery-warnings.json` | no marker | library root | **nothing** |
| `library.ts:220, 357` | `<Library>/library.json` | no | library root | **nothing** |
| `lock.ts:95, 162` | `<Library>/.lock` | no | library root | **nothing** |
| `lookup/http.ts:564` | `<Library>/.cache/lookups/<name>.json` | no | `.cache/lookups/` | **nothing** |
| `citation/custom-styles.ts:469` | `<Library>/styles/<id>.csl` | no (authorized and audited, no marker) | `styles/` | **nothing** |
| `job-journal.ts:559` | `<project>/jobs/journal.jsonl` | no | `jobs/` | its own sweep at the next compaction turn (`sweepCompactionTemps`, `job-journal.ts:359`; pattern `job-journal.ts:353`) |
| `export/backup.ts:351, 589, 1302` | `<Library>/Backups/` (manifest, state, `.zip.tmp-<12 hex>`) | no marker; its own pending-state journal | `Backups/` | its own settle/cleanup at the next run (`backup.ts:494, 987, 1096-1153`; tests `backup.test.ts:323`) |
| `reconnect.ts:1290-1293` (relink) | staged `<target>.tmp-<16 hex>` beside a library path, then copyFileAtomic makes `<staged>.tmp-<hex>` | no marker (audited `library.relink`) | beside the target in the library | its own `finally` in-process. After a kill: **nothing** |
| `worker-client.ts:536` (decrypted input) and `926/932` (publish output) | `.tmp/worker-<id>/` and the job's `output` (transcription: `.tmp/worker-<id>/transcript`, `transcription-jobs.ts:40`) | no marker | inside the `.tmp` work folder | the open's existing sweep of stale work folders (`repo.ts:558`, `isStaleWorkDir`). I checked the transcription job's output only; other job types name their `output` themselves |
| `import/proxies.ts:341`, `export/project-export.ts:609` (decrypt for check) | the job's or export's own `.tmp` work folder | no | `.tmp/<work>/` | the same sweep of work folders, or the caller's own cleanup |
| `export/project-export.ts:570, 627-659`, `export/refman-export.ts:566`, `export/bibliography.ts:259` | the export destination: **outside** the library (refused inside it, `refman-export.ts:546`) | no | outside the library | not the library's |
| `move.ts:792, 1241, 341` | the new place of a moved library | its own move journal | the destination library | its own resume (`move.test.ts:582` tests a stray temp) |
| `app-settings.ts`, `registry.ts`, `old-copies.ts`, `import/watch.ts:3030`, `watch-choices.ts:152`, `approved-folders.ts:114`, `zotero-sync-settings.ts:440`, `repo/audit-store.ts:326` (anchors), `attention.ts:270` (outbox) | the app's config folder: **outside** the library | no | outside the library | **nothing** (not the library's) |

The marker as written **can** tell where its change's temporary files lie. Every write that is not inside a folder the change made is named on a line before it starts (`mutate.ts:271-272, 286`), and the temporary file is always `<that path>.tmp-<16 hex>` in that path's folder. A write inside a folder the change made has no line before it, but its temporary file goes with that folder. **The marker's format is unchanged.**

### 2. The test that proves the fault, seen failing first

The test is `packages/library/src/repo/txn-temp-sweep.test.ts:163`: *"a second original copied into the source's existing original/ folder, killed mid-copy: the reopen rolls the change back and no .tmp- file is left anywhere in the library"*. It uses the real `repo.addOriginalAsset`, a reopen, and a walk of the whole root.

The kill uses the marker's own crash seam, a `SimulatedCrash` ("as if the process died": `mutate.ts:558` does not roll back). It is thrown at the seam of a held copy, `sourceTest.before("copy")`, where the temporary file already exists (D21 in `sources-read-race.test.ts:196` throws a SimulatedCrash from a pause seam the same way).

At the first run, all 7 tests failed at the precondition: no temporary file was there. `copyFileAtomic`'s own catch removed it, which a kill would never do. The seam was therefore made faithful (see "Built"). I then ran the 7 tests again with the seam faithful and the sweep turned off by a temporary edit, later restored. All 7 failed for the right reason: `expected [ Array(1) ] to deeply equal []`, which is the leftover. The last test failed with `expected undefined to be defined`.

### 3–6. Built

- **One shared pattern** (`fs/atomic.ts:16-29`): `TEMP_RANDOM_BYTES = 8`, so 16 hex digits. Both `tempPathFor` (the writer) and `isTempNameOf(name, destName)` (the sweep) use the same `TEMP_SUFFIX`, so the writer and the sweep cannot drift.
- **`removeTempFilesOf(dest, {beforeLook})`** (`fs/atomic.ts:391`) reads `dest`'s folder only, with no walk, and removes regular files whose name is exactly `dest`'s name plus the suffix. It uses `lstat`, so it never removes a folder and never follows a symbolic link. A missing folder means nothing to do. It tries every leftover, then throws the first failure. It **replaces** `cleanupTempFiles`, which walked a folder and matched any `.tmp-<hex>` file older than an hour, so it matched too widely. That function is deleted, together with its export from `src/index.ts:3`. No other package imported it (checked with grep across the repo).
- **The marker's roll-back** (`repo/txn.ts:692` in `undoEntries`; `removeTempFilesNamed` at 705) gathers the distinct paths on `created` and `replaced` lines and calls the sweep in each one's folder. It skips a folder whose real path is not inside the library's real root. `undoEntries` is the one roll-back behind every recovery: the open's (`recoverTransactions` → `rollBackMarker`), the in-process undo of a failed change (`mutate.ts:560`), and the researcher's resolve and close (`pending-writes.ts:244, 467`). The sweep runs after the steps and after the cut seam, so a cut roll-back leaves the leftovers for its rerun.
- **The marker's own scratch** (`repo/txn.ts:1213-1223`, `isOrphanScratchTemp`): `.tmp/txn-<id>.json.tmp-<16hex>` and `.tmp/txn-<id>.orig-<n>.tmp-<16hex>`, regular files only, removed by the open's existing sweep of `.tmp/` once that marker no longer exists (`repo/repo.ts:559`, one predicate added).
- **A failure of the sweep:** a leftover that cannot be looked at or removed counts as a step that failed (`stepFailed`). This is what the recovery already does for any step it cannot finish: the open succeeds, the marker is kept, the warning is the existing `rolled-back-incomplete-write` with its existing incomplete state (no cause, no path), and the next open tries again. **No new sentence.**
- **An encrypted project locked at the open:** recovery at the open needs no key, so its roll-back, and with it the sweep, happens at that open. Nothing new is logged, and no file name appears in any warning or log line (the test spies on the console and checks the warnings' JSON).
- **Read-only open:** `recoverTransactions` is not called (`repo.ts:688`), so there is no sweep and nothing is written. The test also asserts that the next writable open does sweep.
- **The crash seam** (`fs/atomic.ts:32, 256`): when NODE_ENV is "test" (R47) and the failure at the held copy is a `SimulatedCrash`, `copyFileAtomic` leaves its temporary file, as a kill does. Every other failure there still removes it (tested).

### Tests (all new ones were seen failing first)

`packages/library/src/repo/txn-temp-sweep.test.ts` (new, 7 tests):
- :163: the fault itself; the marker rolled back as today; no `.tmp-` file anywhere under the root.
- :178: only the leftover goes. A neighbour `<first original>.tmp-<16hex>`, a look-alike with an 8-hex suffix, a **folder**, and a **symbolic link** with the leftover's exact pattern all stay, and the file the link points to is untouched.
- :205: killed during the backup copy of source.json. The backup's temporary file in `.tmp/`, and a marker temporary file planted beside the marker, go once the marker is gone.
- :222: an encrypted project locked at the open. It stays locked; its roll-back and sweep happen at the open; no console line and no warning names the file, its temporary name, or the source title.
- :241: read-only open: marker and leftover kept, `Projects/` unchanged; the next writable open sweeps.
- :258: a second open after the sweep: nothing to do, no error, `Projects/` unchanged.
- :272: a leftover that cannot be removed (the `seams.failLook` look seam, matched by the leftover's library-relative path). The open succeeds; there is one `rolled-back-incomplete-write` with a rollback state and no causes; no warning names the file; the marker is kept; the next open completes.

`packages/library/src/fs/atomic.test.ts`:
- :105: `removeTempFilesOf` removes only `<dest>.tmp-<16hex>` regular files. It keeps the destination, another name, an 8-hex suffix, a 17-hex suffix, an upper-case-hex suffix, a longer name with the same ending, an extra extension, a folder, and a symbolic link (whose target is untouched).
- :133: a missing folder gives no error.
- :137: a leftover that cannot be removed fails the sweep after the others are tried.
- :154: a SimulatedCrash at the held copy leaves the temporary file; another failure there removes it.

**Existing test changed:** `atomic.test.ts:67`, previously *"a crash before rename leaves the original intact and only a *.tmp-* file, which cleanup removes after 1 hour"*. It asserted `cleanupTempFiles`, which is deleted. It is now *"… which the sweep of its destination removes (FR-784)"*: the same crash, then `removeTempFilesOf` removes it. The two tests of `cleanupTempFiles` (*"only removes old *.tmp-* files"* and *"returns 0 for a missing directory"*) were **deleted together with the dead function**. Their place is taken by the `removeTempFilesOf` tests above.

### Researcher-visible sentences
None are new and none changed. A sweep failure uses the existing incomplete-roll-back words (`incompleteDetail`).

### NEEDS A RULING
1. **A leftover that cannot be removed blocks the project's writes until the roll-back completes.** The brief says to "use whatever the marker's recovery already does for a step it cannot finish". That is `stepFailed`: the marker is kept, the project refuses changes, and the existing words say the change could only be partly undone. For a stray temporary file that is heavy. The other option is to ignore the failure, so the leftover stays until a later roll-back of the same path. **I built `stepFailed`, as the brief directs. I recommend keeping it:** it is rare (the file has to resist deletion), it is retried at every open, and the existing close (R509) remains.
2. **The name pattern cannot tell this change's leftover from an older one at the same destination name.** For example, an older build's change was killed while it wrote `source.json` and its leftover `source.json.tmp-<hex>` was never swept. A roll-back now removing that leftover too is within the brief's definition ("one of the change's destination names followed by exactly the suffix"), and such a file is always the app's own debris, never the researcher's. Telling them apart would need the marker to record the temporary name (an extra field on the line, which an older reader ignores, R519 (2)). That needs the name generated before the line is written, which is a change of the writer's interface. **I did not do it; I recommend not doing it.**

### Found that the brief did not expect
- Writers inside the library **outside any governed change** whose leftovers nothing removes: `tags.json`, `recovery-warnings.json`, `library.json`, `.lock`, `attention/<id>.json`, `.cache/lookups/*.json`, `styles/<id>.csl`, the recovery-code key files after the commit point, and relink's staged copies (see the table). Who should remove them: the open's existing sweep, folder by folder, for the fixed names of the library root (`tags.json`, `recovery-warnings.json`, `library.json`, `.lock`) using the same `removeTempFilesOf`. These are fixed folders, not a walk, so I would call it the same small mechanism. The others are per project or per name and are not the same mechanism. **I did not build any of them.** The brief's step 5 limits building to "the same small mechanism", and it is not yet ruled which folders count as fixed. A one-line call per fixed name in `sweep()` would do it.
- `job-journal.ts:353` keeps its own copy of the suffix pattern (`{16}`). It could use `isTempNameOf(n, "journal.jsonl")` so it cannot drift. I left it as it is (not this item).
- `export/backup.ts:1302` makes its own temporary names with **12** hex digits (`randomBytes(6)`). It has its own sweep and is not covered by this pattern, which is correct as it stands.

---

## Item 2: FR-785 (investigated only; no product code changed)

**What the 30 s limits.** `exif.ts:19`: `new ExifTool({ maxProcs: 2, geolocation: false, taskTimeoutMillis: 30_000 })`. In batch-cluster 19.6.0 (`BatchProcess.js:352-360`), the timer is armed when **one task** (one `read`/`readRaw` of one file) is written to an exiftool process. Time spent waiting in the queue is not counted. The timer is `taskTimeoutMillis + streamFlushMillis`, that is 30 000 + 1 ms. On a timeout (`#onTimeout` → `#checkDrain` → `#onError`, `BatchProcess.js:501-580`), the task is cleared first so that it is **not retried**. That exiftool process is ended with `end(false)` (killed), and the task rejects with `TaskTimeoutError`. Later files go to the other process or to a newly spawned one (at most 2). A process stuck in a read on a drive that stopped answering may take time to die. The limit is per process instance and cannot be set per call (only `ExifToolOptions.taskTimeoutMillis`).

**What the person gets after a timeout.** `extractExif` catches the error and returns `media: { readFailed: true }` (`exif.ts:157-158`). `mayHaveLocation` then gives `true` for image, video and audio (`resolve.ts:702-705`, R57), so the file is "possibly located". The paths:
- **Attach** (drop onto a source, `import/attach.ts:320`), **bulk import** (`resolveItem` → `resolve.ts:321, 689`) and **watched folders** (`watch.ts` goes through `createAttach`): the store asks with `hasLocation: true`. Under the project's rules (`core/src/governance/engine.ts:228-233`):
  - `locationMetadata: keep` changes nothing.
  - coarsen or strip with encryption optional or required: the original is stored **encrypted**, and its viewing copy is made with the location coarsened or removed (proxies, R83). With no media worker, the item carries the existing note "This file contains location data. It was stored as this project's rules allow; its viewing copy, with the location coarsened or removed, will be made once the media helper is available." (`common.ts:21`), which is untrue in this case.
  - coarsen or strip with encryption **off**: the store is **refused** with "Location data requires encryption or locationMetadata: keep".
  - Missing fields on these paths: none are stored. The media fields (capture time, device, duration, size) are read only to decide the location; they are not written to the record.
- **Device import** (`import/device.ts:220-221`): reads without `-ee`. On `readFailed`, the file loses its capture time, time offset, device, model, lens and **content identifier** (no Live Photo pairing, no dated title).
- **Capture's downloaded files:** link and profile capture store with `hasLocation: false` without reading exiftool (`capture/link-capture.ts:478`, `capture/profile-capture.ts:431, 444`). Exiftool reaches them only through viewing-copy planning (`import/proxies.ts:63`), where a timeout makes the copy be treated as located.
- **Others:** consent documents (`consent-docs.ts:132`), the export's location check (`export/project-export.ts:610`, which reads a decrypted copy on the library disk), and the file check (`find/file-check.ts:470`, which returns null).
- **Re-read later:** none. `readFailed` is not kept on the asset, and "Look up again" (`import/look-again.ts`) only repeats identifier lookups.

**Does exiftool read the whole file?** No, apart from the case below. I measured with `strace` the bytes read from the file by the app's exact calls (exiftool-vendored 39.0.1 with the app's options):

| file | `read()` (device import) | `read(-ee)` (video in `extractMetadata`) | `readRaw(-G1 -a -n -ee)` (`readLocationTags`) |
|---|---|---|---|
| 829 MB MOV, moov at end | 34 701 B | 20 064 181 B | 20 064 181 B |
| 829 MB MOV, moov at start | 32 769 B | 20 062 249 B | 20 062 249 B |
| 85 MB H.264 MP4 | 28 182 B | 20 057 662 B | n/a |

The `-ee` read scans at most the first **20 MB** of `mdat` for embedded GPS (`QuickTimeStream.pl:3700-3715`: "limit the scan to the first 20 MB"). The exception: once a `freeGPS` block is found (dash cams), it keeps scanning the **whole** mdat. Timed-metadata tracks (GoPro and similar) are read sample by sample across the file. In practice, then, the 30 s is hit by a typical phone or camera video only when the drive gives less than about 0.7 MB/s (20 MB / 30 s), or when it spins up or stalls before answering.

**Sign of life.** The bundled exiftool carries an exiftool-vendored patch (`ImageHashProgress`, `exiftool-vendored.pl/bin/lib/Image/ExifTool/HashProgress.pm`, wired at `ExifTool.pm:2808`). It prints `{progress:BYTES}` while **image data is being hashed**, and each report resets the task timer (`ExifToolTask.js:122-135` → `Task.resetTimeout` → `BatchProcess.js:396-406`). It reports only when an image-data hash is requested (`imageHashType`; `ReadTask.js:147-156`). The app's reads ask for none, so for them there is **no sign of life during a file**. Turning on the hash to get one would make exiftool read all of the file's image data, which is the opposite of what is wanted. Watching the child's I/O counters is Linux-only (`/proc`), not macOS.

**Options:**
- (a) **No change.** It is fail-closed, as R57 requires. The cost is rare but real: a slow-drive video is stored encrypted, or refused in a coarsen or strip project without encryption, its viewing copy is degraded, and the note can say it contains location data.
- (b) **A larger fixed limit,** for example 120 s, by changing the constant at `exif.ts:19`. It is simple. A hung exiftool holds one of the two processes longer and the import waits longer on a bad file, but a lock or close already gives up the read at once (`abandonable`, `attach.ts:320`; `consent-docs.ts:132`).
- (c) **A limit that scales with the file's size.** It does not fit: the read is about 20 MB whatever the size, and exiftool-vendored has no per-call limit, so it would need a second instance.
- (d) **Read from the app's own copy.** The decision is needed before the store (it decides encryption or refusal), so the file would have to be copied twice. For an encrypted project it would leave a plaintext copy in `.tmp`. Costly and riskier.
- (e) **Keep `readFailed` on the asset and offer "Read the file's details again".** This means a new field, new words and a new governed act, and it still cannot undo an encryption already applied.
- (f) **A limit counted from the last sign of life** (the question of R715) is not available for these reads, as shown above.

**Recommendation:** (b), raising `taskTimeoutMillis` to a larger fixed value such as 120 s, plus no new words. If the owner wants the misleading note addressed, that is a separate item: on a `readFailed`, say "its details could not be read in time" instead of "contains location data".

---

## Runs (last summary line of each, single files at `nice -n 10`)
- `src/repo/txn-temp-sweep.test.ts`: Tests 7 passed (7)
- `src/fs/atomic.test.ts`: Tests 25 passed (25)
- `src/repo/rollback-own-writes.test.ts`: Tests 14 passed (14)
- `src/repo/rollback-hand-put.test.ts`: Tests 42 passed (42)
- `src/repo/rollback-rerun.test.ts`: Tests 30 passed (30)
- `src/repo/rollback-words.test.ts`: Tests 20 passed (20)
- `src/repo/txn-completion.test.ts`: Tests 9 passed (9)
- `src/repo/pending-writes.test.ts`: Tests 22 passed (22)
- `src/repo/pending-writes-close.test.ts`: Tests 14 passed (14)
- `src/repo/copy-abandon.test.ts`: Tests 9 passed (9)
- `src/fs/atomic-abandon.test.ts`: Tests 10 passed (10)
- `src/repo/sources-read-race.test.ts`: Tests 13 passed (13)
- `src/repo/close-inside-change.test.ts`: Tests 3 passed (3)
- `src/repo/repo.test.ts`: Tests 61 passed (61)
- `pnpm --filter @ao/library typecheck`: tsc -p tsconfig.json (no errors)

The known-gaps round's "never destroys a file that is not its own" tests (`rollback-hand-put`, `rollback-own-writes`, `rollback-rerun`, `rollback-words`, `txn-completion`) pass unchanged. No permission check refused anything.

---

## Second part (the rulings of R736)

Same worktree and branch (`r20-a-engine`). Four commits on af22421, head **677779c**: f5ec3e5 (piece 1), bd34260 (piece 2), bffd48f (piece 3), 677779c (piece 5). Piece 4 is **not built** (NEEDS A RULING below). Not pushed. Every new test was run and seen failing for the right reason before its mend.

### 1. The library root's fixed names (built, f5ec3e5)

**Who can be writing them when the sweep runs.** The open's sweep (`repo/repo.ts:543`, `sweep`) runs only in a writable open, inside `openRepo`, after `recoverTransactions` and before the Repo exists. Every caller makes a fresh `openLibrary` right before `openRepo` (service `apps/library-service/src/state.ts:930`, `reconnect.ts:793`, `move.ts:1049/1415`). One process cannot hold two read-write handles of one root (`openRoots`, `library.ts:336`).
- `library.json`: written by `createLibrary` (`library.ts:220`) and by the writable open itself (`library.ts:357`), both finished before `openRepo` starts. The only other writer is a move's split, which writes the OLD copy's `library.json` under that copy's lock (`move.ts:1236-1281`, R247 c). Nothing is writing it while we hold the lock.
- `tags.json` (`repo/collections.ts:336, 342, 422`) and `recovery-warnings.json` (`repo/kept-warnings.ts:112`): written only through a Repo. While the sweep runs no Repo exists for this handle, and another process cannot hold the library. `keepRecoveryWarnings` is called by the open itself after the sweep (`repo.ts:696`), in sequence.
- **`.lock`: not swept.** The heartbeat starts in `openLibrary` BEFORE `openRepo` (`library.ts:349`). Each 30 s tick writes `.lock` with `writeFileAtomic` (`lock.ts:162`), so a tick can have `.lock.tmp-<hex>` in flight while the sweep runs. Another process in `acquireLock` (`lock.ts:95`; it writes before it settles and re-reads, "last writer wins") or a stale holder that wakes up can also be writing it. A leftover of `.lock` can therefore belong to a live writer. A sweep that removed it would make that tick's rename fail (`ENOENT`, caught and retried; the lock is lost after 120 s without a refresh).

**Built.** `repo/repo.ts:564`: after the existing entries, `removeTempFilesOf(<root>/<name>)` for `ROOT_FILES_SWEPT = ["tags.json", "recovery-warnings.json", "library.json"]` (`repo.ts:568`). These are fixed names in one folder, so there is no walk. A read-only open does not sweep (the sweep is in the writable branch only). **A failure** is handled as the sweep's other entries are (`.catch(() => {})`, as `clear` does): the open goes on, nothing is said, and the next writable open tries again. The test seam is a new helper `failLookIn(root)` (`repo/seams.ts:63`, NODE_ENV test only, R47). It is the same `seams.failLook` (a library-relative path) that the roll-back's look uses.

**Tests** (`repo/txn-temp-sweep.test.ts:293`, all 3 failed first with `expected [...] to not include 'tags.json.tmp-0000000000000000'` and similar):
- :303 a writable open removes the three leftovers. `.lock.tmp-<16hex>`, an 8-hex look-alike and another name's leftover stay. No warning.
- :312 a read-only open removes nothing (the root is unchanged); the next writable open removes them.
- :325 a leftover that cannot be removed: the open succeeds, the others go, no warning, and the next open removes it.

### 2. `job-journal.ts`'s pattern (built, bd34260)
`COMPACTION_TEMP` is deleted. `sweepCompactionTemps` now tests `isTempNameOf(n, basename(JOBS_FILE))` (`job-journal.ts:362`), and its behaviour is unchanged. **Test** `src/job-journal-temp.test.ts` (new): it mocks the shared predicate so that it also accepts `journal.jsonl.tmp-notours`, and asserts that the compaction's sweep removes it. This shows the sweep follows the writer's predicate. It failed first (the old regex kept the file). The existing N-4 test (`job-journal.test.ts:665`) passes unchanged.

### 3. The key files (built, bffd48f)

**Every writer of a key file** (the key files are `keys/project-key.json` and the staged `keys/project-key.next.json`, both holding wrapped keys):
| Act | Write (file:line) | What it does now |
|---|---|---|
| New recovery code, `issueRecoveryCode` | staged file `tx.writeFile`, `repo/projects.ts:392` (in a marker) | **before:** `removeKeyFileTemps` in the write queue's turn, inside the governed change, before anything is written (`projects.ts:389`). It runs after the "key file unchanged" check |
| its activation, `activateStaged` (after the commit, same queue turn) | `projects.ts:432` (was 417) | **after:** `projects.ts:442`, after the staged file is removed |
| Activation completed at a writable open, `completeRecoveryActivation` (R141 b) | `UNSHOWN_FILE` `projects.ts:487`, key file `:488` (were 467–468) | **before:** `projects.ts:486`, only when it will write (the staged file is the committed one). **after:** `projects.ts:496` |
| New project, `createProject` | `projects.ts:157`, into `Projects/.creating-<new id>/keys/` | none needed: a folder the act has just made under a fresh id cannot hold a leftover. After a kill, the whole staging folder goes with the open's existing sweep (`repo.ts:554`) |
| Restore | the restored project is built in its own staging folder (`repo/restore.ts`) | the same as a new project |
| Move | copies the key file to the new place (`move.ts`) | its own journal and resume (the first report's table) |

There is **no** act that changes the passphrase and **no** act that encrypts an existing project (`wrapKey` is called only at `projects.ts:153`). `keys/pseudonyms.json.enc` is encrypted WITH the project key, so it is not a wrapped key, and it is written in a marker. `recovery-code-unshown.json` holds no key.

**Why these sweeps cannot hit a live writer:** a new recovery code and its activation run in the library's write queue (one turn), and the open's completion runs before any Repo exists. Two codes asked at once are serialised by the queue, and the loser is a `KeyFileChangedError` before its sweep.

**A leftover that cannot be removed.** In the new-code act, the sweep throws inside the governed change before its first write. `runMutation` undoes an empty change and rethrows that error as it is (`repo/mutate.ts:558-588`), which is exactly what the act does with a file it cannot write today. In the service that is the existing EACCES/EPERM answer "That file or folder cannot be written to." (`apps/library-service/src/errors.ts:225`). Nothing is staged or audited, and the marker goes. At the open's completion, the throw is caught where a failed write of the key file was already caught (`repo.ts:807-815`). That marks the project as refusing changes until the next open, under the existing `audit-append-failed-at-open` warning. **No new sentence.** The "after" sweeps are best effort (`.catch`). The new file is in place either way. The only file there that this act could have left is its own temporary file, and `writeFileAtomic` removes that on its own failure.

**Tests** (`repo/recovery-code.test.ts:494`; all 4 failed first, for the right reason):
- :509 a new code: leftovers beside both key files are gone, and the 8-hex look-alike stays. The test first proves the exposure: the planted leftover's recovery wrapping unwraps the project key with the code that the act then revokes.
- :523 a leftover that cannot be removed: the act rejects (the seam's error). The key file is byte-identical, there is no staged file, no audit event, and no marker. The leftover is still there. Once it can be removed, the act goes through.
- :544 crash at `recovery-before-activate`, leftovers planted, then a writable open: the activation completes and the leftovers are gone.
- :557 the same with a leftover that cannot be removed: the only warning of the project is `audit-append-failed-at-open`. The key file and the staged file are unchanged, there is no unshown mark and no audit event, and unlocking is refused until the next open. The next open completes the activation and removes the leftover.
R141's crash-point tests (`:239–:345`) pass unchanged.

**Does a leftover really open the project after a later change? Yes, outside the app, for the recovery code.** The project key never changes. A new code only re-wraps the same key (`issueRecoveryCode`: `{ keyId, passphrase: file.passphrase, recovery: next.file }`, `projects.ts:372`). A `project-key.json.tmp-<hex>` left by a kill during an activation holds that time's recovery wrapping. After a later new code, `unwrapWithRecovery(leftover.recovery, <revoked code>)` still yields the project key, and with it every encrypted file of the project. The app itself never reads the leftover, so the app's own unlock refuses the revoked code. Someone with the folder and the revoked code needs only the documented wrap format. Two limits: there is no passphrase change in the product, so the passphrase case does not arise today. And a backup made before a new code also opens with the old code, by design (R91, R92; `recovery-code.test.ts:470`).

### 4. Relink's staged copy (NOT built: NEEDS A RULING)
**Nothing serialises relink.** `relinkMissing` (`reconnect.ts:1019`) does not take the write queue and holds no lock or guard of its own. The route `POST /libraries/relink` (`apps/library-service/src/routes/libraries.ts:617-628`) calls it directly. Two relink requests at the same time both find the same file missing and both run `copyBack` on the same target (`reconnect.ts:1279`). If the second one first removed `<target>.tmp-*`, it would remove the first one's staged copy while that copy is being verified or linked. Something else can therefore be writing that target at that moment, so per the brief I did not build it. Also seen: the staged name is made by its own `randomBytes(8)` (`reconnect.ts:1290`), not by the shared `tempPathFor`. And a kill in the middle of its `copyFileAtomic` leaves `<target>.tmp-<16hex>.tmp-<16hex>`, which `removeTempFilesOf(target)` does not match.
**Options:** (a) serialise relink (one at a time per library: a flag in the service, or a turn of the write queue per file around `copyBack`), then sweep the target's leftovers, including the nested name, in that turn. (b) Leave it listed. **Recommendation:** (a) with a one-at-a-time guard in `relinkMissing` itself (a module-level promise per library root), because a sweep in the write queue's turn would still race a relink of the same file from a second request.

### 5. FR-785: exiftool's limit (built, 677779c)
`extract/exif.ts:16-18`: `export const EXIFTOOL_TASK_TIMEOUT_MS = 120_000`, with the two-line reason. It is given to the pool at `exif.ts:23`. It is exported from the module only, not from the package index. **Test** `src/extract/exif-limit.test.ts` (new; it mocks `exiftool-vendored` and captures the pool's options; it failed first with `expected undefined to be 120000`).
**What names or depends on exiftool's 30 s:** nothing else. Every other "30 s" in `packages/library/src`, `apps/library-service/src` and `packages/ui/src` is another limit: the folder gate `SOURCE_STALL_MS` and the watch's `WATCH_FS_TIMEOUT_MS` (`watch.ts:153`), the lock's heartbeat, `fetch-file`'s header limit, the file-lock age, and the transcription list's retry. No test uses fake timers against exiftool's limit. The tests that make their own `ExifTool` (`attach.test.ts:705`, `watch.test.ts:1325`, `attach-closing.test.ts:217`) set no limit. The service's exit path (`apps/library-service/src/end-process.ts:17`) does not wait for exiftool: batch-cluster's exit listener SIGKILLs the children.
**A finding on the comment's last sentence.** "A stop still lets go of the read at once" holds for every read of a SOURCE file: attach `import/attach.ts:320` and the watch through it, bulk import through `this.read` → `abandonable` (`import/bulk/run.ts:1331, 1747`), device import `scanRead` (`import/device.ts:220`), and consent forms `consent-docs.ts:132`. It does not hold for the reads of the library's own copies: the viewing copy's check (`import/proxies.ts:343`), the export's location check (`export/project-export.ts:610`) and the file check (`find/file-check.ts:470`) are not under `abandonable`, so a stuck read there now holds for up to 120 s instead of 30. These are files on the library's own disk.

### Existing tests changed
None changed or loosened. `recovery-code.test.ts`'s `afterEach` also clears `seams.failLook` (one added line).

### Researcher-visible sentences
None new and none changed.

### NEEDS A RULING
1. **Relink's leftovers (piece 4):** not built, because nothing serialises relink. See the options above.
2. **The library-side exiftool reads that a stop does not let go of** (piece 5 finding): whether the 120 s should be paired with a stop for the viewing copy's check and the export's check. Recommendation: list it, do not widen this item.

### Runs (last summary line of each, single files at `nice -n 10`)
- `src/repo/txn-temp-sweep.test.ts`: Tests 10 passed (10)
- `src/fs/atomic.test.ts`: Tests 25 passed (25)
- `src/repo/rollback-own-writes.test.ts`: Tests 14 passed (14)
- `src/repo/rollback-hand-put.test.ts`: Tests 42 passed (42)
- `src/repo/rollback-rerun.test.ts`: Tests 30 passed (30)
- `src/repo/rollback-words.test.ts`: Tests 20 passed (20)
- `src/repo/txn-completion.test.ts`: Tests 9 passed (9)
- `src/repo/pending-writes.test.ts`: Tests 22 passed (22)
- `src/repo/pending-writes-close.test.ts`: Tests 14 passed (14)
- `src/repo/copy-abandon.test.ts`: Tests 9 passed (9)
- `src/fs/atomic-abandon.test.ts`: Tests 10 passed (10)
- `src/repo/sources-read-race.test.ts`: Tests 13 passed (13)
- `src/repo/close-inside-change.test.ts`: Tests 3 passed (3)
- `src/repo/recovery-code.test.ts`: Tests 31 passed (31)
- `src/repo/repo.test.ts`: Tests 61 passed (61)
- `src/repo/kept-warnings.test.ts`: Tests 13 passed (13)
- `src/repo/lock-guards.test.ts`: Tests 7 passed (7)
- `src/library.test.ts`: Tests 35 passed (35)
- `src/job-journal.test.ts`: Tests 28 passed (28)
- `src/job-journal-temp.test.ts`: Tests 1 passed (1)
- `src/job-journal-paths.test.ts`: Tests 25 passed (25)
- `src/extract/exif-limit.test.ts`: Tests 1 passed (1)
- `src/extract/extract.test.ts`: Tests 43 passed | 2 skipped (45)
- `src/import/device.test.ts`: Tests 28 passed (28)
- `src/import/attach.test.ts`: Tests 69 passed (69)
- `src/import/attach-closing.test.ts`: Tests 5 passed (5)
- `pnpm --filter @ao/library typecheck`: tsc -p tsconfig.json (no errors)

Not run (too large for this shared machine, one at a time): `import/watch.test.ts` and `import/bulk/bulk.test.ts`, which make their own exiftool or call `extractMetadata`. Nothing in them names exiftool's limit. No permission check refused anything. `git status --short` is empty.

---

## Fix round (R743)

Same worktree and branch. Seven commits on 677779c; the head is **5586a0d**. Not pushed. `git status --short` is empty.

1. **I1: the roll-back's sweep is best effort (commit 209132f).**
   - What changed: `repo/txn.ts:692-695`. `undoEntries` calls `removeTempFilesNamed` and ignores what it finds. A leftover that cannot be looked at or removed no longer sets `stepFailed`. It stays, nothing is said about it, and the next roll-back that names the same destination tries again. The function now returns nothing (`txn.ts:705`).
   - Unchanged, as ruled: the key-file sweep (strict), the marker's scratch files and the root's fixed names.
   - **Existing test changed:**
     - Old: `txn-temp-sweep.test.ts:272`, *"a leftover that cannot be removed: the open still succeeds, the roll-back is said to be incomplete …, the marker is kept; the next open completes it"*.
     - New name: *"a leftover that cannot be removed does not hold the roll-back up (R743): the change is rolled back completely, the project takes a new change, the leftover stays and nothing names it"*.
     - It now asserts:
       - the marker is gone;
       - there is one warning, the plain "a change interrupted before it was audited was rolled back" one that any roll-back gives (as at ed9d4b6), with no `rollback` state and no causes;
       - `pendingWrites()` is empty;
       - no console line and no warning names the leftover;
       - the leftover is still there;
       - `addOriginalAsset` then succeeds.
   - **New test** `:300`: the leftover kept by that roll-back goes at the next roll-back naming the same destination. The marker's copy is written back into `.tmp/` and the library reopened.
   - Both tests failed against the old `txn.ts` (checked by restoring it).
2. **Minor 1: the containment check gets a unit test (commit 750973d).**
   - `removeTempFilesNamed` is exported from `txn.ts`, but not from the package.
   - New test `repo/txn-temp-sweep-unit.test.ts:38`: a named folder that is a link to a folder outside the library keeps its leftover, and an inside folder is swept.
   - With `|| !dir.startsWith(realRoot + sep)` removed, it failed: `expected [] to deeply equal [ 'x.pdf.tmp-0123456789abcdef' ]`.
   - A comment at `txn.ts:724-725` says which path the check guards.
3. **Minor 3: one read per folder (commit 9ddd32f).**
   - `removeTempFilesNamed` groups the destinations by folder (`txn.ts:707-716`).
   - New `removeTempFilesIn(dir, names)` (`fs/atomic.ts:396`); `removeTempFilesOf` is now this function for one name (`:391`).
   - Test `txn-temp-sweep-unit.test.ts:52`: the test wraps `node:fs/promises`' `readdir` and checks that four created files and one replaced file in one folder make one read. It failed first with `expected [ …(4) ] to have a length of 1 but got 4`.
4. **Minor 4 (commit 5a8c4c4):** the doc comment of `undoEntries` (`txn.ts:467-469`) states the exception: a regular file named `<destination>.tmp-<16 lowercase hex>` beside a destination the change names is taken as the app's own leftover.
5. **Minor 2 (commit d3faa7e):** `extract/exif.ts:17` now reads "… still lets go of a source file's read at once."
6. **The new recovery code dialog (commit 5586a0d).**
   - Where: `packages/ui/src/screens/NewRecoveryCode.tsx:178`. It is the one constant `backups`, shown in two places:
     - where the code is asked for (`:210`), followed by the existing " Keep the old code if you keep those backups.";
     - where the code is shown (`:201`).
   - The service and `packages/shared` do not hold these words.
   - **New words, as given:** "Backups made before now still open with the old recovery code or the passphrase, not with the new code; they are not changed. The project's key itself stays the same, so someone who has the old recovery code and a copy of such a backup could still read this project, including what you add later."
   - **Existing test changed:** `NewRecoveryCode.test.tsx` *"explains, asks for the passphrase, then shows the new code once with the same saved-it step"*. Its two `/backups made before now/i` matches became exact matches of the new words: with the suffix in the asking step, without it in the shown step. It failed first: the words were not found.
   - Nothing changed in the backups, the manifest, or `recovery-code.test.ts:471`.

**Runs** (single files, `nice -n 10`):

| File | Tests passed |
|---|---|
| txn-temp-sweep | 11 |
| txn-temp-sweep-unit | 2 |
| fs/atomic | 25 |
| rollback-hand-put | 42 |
| rollback-own-writes | 14 |
| rollback-rerun | 30 |
| rollback-words | 20 |
| txn-completion | 9 |
| pending-writes | 22 |
| pending-writes-close | 14 |
| recovery-code | 31 |
| repo/repo | 61 |
| copy-abandon | 9 |
| extract/exif-limit | 1 |
| ui NewRecoveryCode | 12 |
| ui dialogs.r145 | 42 |

Checks: `@ao/library typecheck` and `@ao/ui typecheck` found no errors; `lint:css` passed; `lint:colours` gave "ok: no hard-coded colours".
