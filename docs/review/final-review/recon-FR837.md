# FR-837 — reconnaissance: copies of a library file under `.tmp` that a destruction does not reach

Checkout read: `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` (branch `r25-join`, head d7bc7aa "Merge FR-834"). Read-only: only `git`, `grep`, `sed` and file reads; nothing built or run. Paths are under `packages/library/src/` unless they start with `apps/`.

## 0. The FR-834 report's table, checked against the code

I read `task-FR834-report.md` (the "Ruling 8" table, lines 85-98) and all of `destroy-jobs.ts` (289 lines). The line numbers in the report come from before the merge. In the merged file, `enterJob` is at :107, `beginDestruction` :136, `coverPlan` :143, `endJobsOn` :206, `endDestruction` :237, `setAsideAndHold` :265 and `covers` :91. Each row of the table, checked:

- **OCR and viewing-copy queue rows.** Correct, and now built: the folder is registered with `folder:` (`import/ocr.ts:243`, `import/proxies.ts:321`).
- **Bulk Import row.** Partly wrong. The report says the unpacked entries stay "for the life of the batch". In fact a ZIP's `zip-<n>/` folder is removed when the scan moves past that archive (`import/bulk/scan.ts:389-392`, plain `fsp.rm`). Only the Zotero Web downloads (`batch-<id>/zotero-web/<attKey>/`) last for the whole batch (see B).
- **Link capture row.** Wrong about how long the files stay. They do not go when the capture stores them. They stay until the very end of `captureOne`, after the captions and after the capture's own transcription (`capture/link-capture.ts:669-671`). That can be many minutes (see C).
- **Export row.** Wrong. `.tmp/worker-export-<uuid>/` never holds the exported files. It holds only `check-<uuid>.<ext>`: a decrypted copy of ONE located original while its location is checked. That copy is overwritten with `shredPath` right after the check (`export/project-export.ts:636-650`). The exported files go straight into `<dest>/<name>.partial`, outside the library (see D).
- **Backup row, worker scratch row, lock row, crash-sweep row.** Correct as stated.
- **Item 6 of the report's "needs a ruling" list.** It names `profile-capture.ts:1013` as a place where a destruction is read as "the media helper is not running". That place cannot be reached by a destruction. :1013 is the listing download, a `capture.download` job, and such a job is registered with NO input (`worker-client.ts:570`), so it is never refused and never ended. The one reachable place is `link-capture.ts:444` (the capture's transcription; see C).

## A. The registry's surface (`destroy-jobs.ts`)

**Exported functions and types**

- `interface JobInputRef { root; projectId; input?: string; inputAsset?: {sourceId, assetId}; folder?: string }` (:20). What a job runs on. `folder` is a queue's own work folder, held for the item's whole span.
- `interface JobHandle` (:63). What a registered job gets back:
  - `signal`: aborted when a destruction ends the job.
  - `setAside(path)`: tells the destruction which folder to overwrite.
  - `onAfter(fn(destroyed))`: told how the destruction went.
  - `leave()`: the job's run has ended.
  - `shredded`: a promise that settles once the set-aside folder has been dealt with.
  - `busy(on)`: the job is in a step that reads its folder and does not stop.
- `interface Destruction { root; projectId; assets: Set; paths: Set; ended: RunningJob[] }` (:54). Opaque to callers.
- `queueSeams` and `storeSeam(kind)` (:79-82). A test seam before an OCR or proxy store.
- `beingDestroyed(j): boolean` (:98). Whether any destruction in progress covers this input.
- `enterJob(j): JobHandle | null` (:107). Checks and registers in one synchronous step; `null` means refused.
- `beginDestruction(root, projectId): Destruction` (:136). Registered before the plan.
- `coverPlan(d, files[{sourceId, assetId, path}])` (:143). Adds each attempt's plan to the covered set, which only grows.
- `endJobsOn(d, boundMs)` (:206). Before the change, ends every covered running job, all together.
- `endDestruction(d, destroyed, boundMs)` (:237). The destruction has returned: overwrites what is left and tells each ended job how it went.
- `setAsideAndHold(path): string | undefined` (:265). Moves a folder aside.

**Fields of a registered job** (`RunningJob`, :33): everything in `JobInputRef`, plus `stop` (an AbortController), `done`, `left`, `busy`, `aside`, `after`, `ended` (the destruction that cut it), `shred` (memoised), `shredded` and `markShredded`.

**What `covers` matches on** (:91-95). First the resolved library root and the projectId must be equal. Then:
- If the job has `inputAsset`: by `sourceId\0assetId`.
- Otherwise: by `resolve(input)` against `resolve(root, ...plannedAsset.path.split("/"))`. That is the library-relative STORED path made absolute, with no `realpath`.
- A job with neither field is never covered (`capture.download`).

**Where the plan is fed from.** `retention.ts:401` `planned.push`, then `coverPlan` at :407. The plan holds the originals, their proxies, and the other derived files only when `includeDerived` is set.

**The model for a piece of work that is not a `WorkerClient` job: the OCR queue item** (`import/ocr.ts`)
- :240-241: the name `worker-ocr-${randomUUID()}`, the folder `.tmp/<name>`.
- :243: `const held = enterJob({ root, projectId, inputAsset: { sourceId, assetId: asset.id }, folder: work });`
- :244: if `held` is null, it returns `PENDING`.
- :245: `activeTemp.add(name)`.
- :260-262: `storeSeam("ocr")`, then `if (held.signal.aborted) return … "PENDING"` before the store.
- :288: the catch maps `held.signal.aborted` to `PENDING`.
- :297-299: the finally does `if (!held.signal.aborted) await fsp.rm(work …)`, then `activeTemp.delete(name)` and `held.leave()`.
- The item never calls `setAside` itself. Because it registered a `folder`, `endJobsOn` sets that folder aside for it (:217).

**`setAsideAndHold(path)`** (:265-281).
- First it adds `basename(path)` to `heldTemp`.
- The folder is renamed to `` `${path}-${randomUUID()}` ``. So the names are `worker-<id>-<uuid>`, `worker-ocr-<uuid>-<uuid>` and `worker-proxy-<uuid>-<uuid>`. The aside name is in `activeTemp` until it has been overwritten.
- The "held" file: an EMPTY file is written at the old path (`writeFileSync(path, "", { flag: "wx", mode: 0o600 })`, `placeHolder` :283). A late `mkdir -p` or a late write by the worker therefore fails.
- If the folder does not exist (ENOENT), the held file is placed and `undefined` is returned.
- Any other rename error returns `path` itself. The folder is then overwritten in place, and the held file is put there afterwards.
- It works on any path, a single file as well as a folder: `renameSync` plus `shredPath`.

**`shredPath`** (`fs/shred.ts:52`): `shredPath(path: string): Promise<void>`.
- One pass. Each regular file is opened `r+` and its whole length is overwritten with zeros in chunks of 1 MiB (`overwriteThrough`). Then `fh.sync()` (fsync), close, and `fsp.rm`.
- A folder is walked recursively, one file at a time with no parallelism, and then `rm -r`. Symbolic links are removed, never followed. A missing path is a no-op.
- It stops at the FIRST failure: the rest is neither overwritten nor removed.
- Cost: the code gives no figure. It is one sequential write of the file's size plus one fsync per file, so roughly the disk's write speed: about 1–3 s per GB on an SSD, about 10 s per GB or more on a spinning disk (an estimate, not measured). Folders with many small files pay one fsync per file.

**When an overwrite fails**
- Inside `destroyAside` (:166-198) there is no catch. It runs `markShredded`, and either puts back the held file or drops the aside name from `activeTemp`, then the error goes on.
- **Before the change** (in `endJobsOn` :223, for a job that has already ended): the rejection reaches `Promise.all`, so `endJobsOn` throws. The attempt is not a `DestroyPlanStaleError`, so the destruction FAILS before its change. `endDestruction(…, false)` follows, and the ended jobs become pending again. The partly overwritten aside folder is no longer in `activeTemp`. The next `removeStaleTemp` (any `resumePending`, for example at the re-offer) or the next open removes it with a plain `rm`.
- For a job still running at the bound (:224, `void j.done.then(() => destroyAside(j)).catch(() => {})`), and **after the change** (`endDestruction` :241, `destroyAside(j).catch(() => {})`): the failure is swallowed. The destruction returns success, and the certificate says nothing. The leftover is then removed plainly by a later sweep.

## B. Bulk Import (`import/bulk/run.ts`, `scan.ts`, `zotero-web.ts`)

**What lies in `.tmp/batch-<id>/`** (the name is `batch-${rec.id}`, `run.ts:942`). The folder is made on first use by `ensureWorkDir` (:1007-1018): `rm`, then `mkdir 0700`. What goes in it:
- (a) `zip-<n>/`: a whole archive unpacked by `extractArchive` (`scan.ts:314-360`). This covers ZIP batches and the ZIPs inside a folder batch. Always plain.
- (b) `zotero-web/<attKey>/<file>`: Zotero Web downloads (`zotero-web.ts:1069-1171`). Plain.
- (c) Copies of `zotero.sqlite` and `better-bibtex.sqlite` (`zotero-local.ts:428`) and of Calibre's `metadata.db` (`calibre.ts:210`, removed at once after reading). These are metadata, not library files.

The comment at `run.ts:1022` confirms: "all plain". In an encrypted project they are plain too.

**When each is made and removed**
- ZIP entries. The archive is unpacked all at once before its first entry is yielded. Entries are then yielded one by one, and the whole `zip-<n>` folder is removed in the generator's `finally` once the scan moves past the archive (`scan.ts:389-392`, `fsp.rm`). That is not per file and not at the batch's end: it is at the end of the archive. Entries of an archive are stored AT ONCE, one by one, not grouped (`run.ts:2059-2069`: "Unpacked files are removed once the scan moves past their archive … those are stored at once, one by one"). So a stored entry's unpacked copy stays until every later entry of the same archive has been processed: their checks, look-ups, stores and the OCR wait after each store (`createOneInner` awaits `this.ocr`, :2286).
- Zotero Web downloads. They are grouped (up to 32 per store, :767, :2064) and are never removed per item. They go only at `cleanup()` at the batch's end (:1036-1050, :1337, plain `fsp.rm`), or at a lock (`holdPlace`, plain `rmSync`).

**Records of which path became which asset**
- The journal line holds `{ key, outcome, sourceId, files: counts }` (:2192, :2278). Its key is `<archive key>!/<entry name>` or `zotero:<key>`. It records no asset id and no unpacked path.
- In memory, `this.fileOwners: Map<realPath, itemKey>` (:879, set at :1816), and `out.realOf`. Inside the store's `inTx`, `created.assets` is at hand (:2278), which is where an assetId-to-path map could be made.

**Reads after store**
- I found no read of an unpacked copy after its asset is stored.
- Duplicate checks use the index (`dedupe.storedBySha`, :2128).
- Proxies and OCR read the stored asset through their queues.
- `revalidate` (:2079) runs only before the store.
- `merge` (:2735) copies from `f.path` only while that item is being stored.

**Resume.** It needs nothing from the folder. `ensureWorkDir` empties it, and a resumed batch unpacks again (`tmp-registry.ts:21-22`). Zotero Web items in the journal are skipped, not downloaded again.

**When a stored asset is destroyed while its batch runs.** Today nothing happens in the batch. The batch does not hold `withProjectMaintenance`, so the two run side by side. How the destruction's change is ordered with the batch's stores (the write queue the FR-834 report mentions) is NOT DETERMINED: I did not trace `destroyProjectAssets` in `repo/destroy.ts`. The unpacked copy stays readable until the archive's end, or until the batch's end for Zotero Web, and is then unlinked without an overwrite. The batch's OCR and proxy queue items on that asset ARE registered.

- **WINDOW:**
  - ZIP entry: from its store to the end of its archive. For a large archive that can be minutes to hours (every later entry's look-ups and stores).
  - Zotero Web file: from its group's store to the batch's end, the whole batch.
- **Smallest mend:** right after each successful store (`createOneInner` after :2281 and before `this.ocr`; `flushInner` after :2199), remove that item's files that lie in the batch's work folder.
  - Cost: about 10 lines in `run.ts`, no new sentence, no time added to a destruction.
  - The remaining window is the few milliseconds between the commit and the removal. If that window must be closed too (a destruction planned in that gap), use `shredPath` for those files. That costs one overwrite per imported unpacked file, so the import takes about twice the write time; the destruction pays nothing.
- **Alternative:** register each stored file with the registry: `enterJob({ inputAsset, folder: <the unpacked file> })` per stored asset, `leave()` when the archive or the batch ends. `setAsideAndHold` already works on a single file.
  - Cost: no import overhead, about 20–30 lines, and a registry entry per stored file of a batch.
  - It is exact (the overwrite only when destroyed).
  - The batch must accept a held empty file in place of a stored entry. Nothing reads it again.
- **Tests:** `import/bulk/bulk.test.ts`, `fr825-bulk-lock.test.ts`, `bulk-abandon.test.ts`, `disk-full.test.ts`, `zotero-gone.test.ts`, `zotero-conflict.test.ts`, `import/zotero-web.test.ts`, `import/in-library.test.ts`. None has a destruction while a batch runs.

## C. Link capture and profile capture

**The folder.** `makeWork()` (`link-capture.ts:345-365`) makes `.tmp/capture-<uuid>/` (0700, in `activeTemp`). Its `done()` is a plain `fsp.rm`.

**`captureOne`** (:471-672) makes the folder at :513 and removes it in the `finally` at :669-671, at the very end. In between it holds:
- what the download job published: the media, thumbnails, captions, info JSON with request headers, comments;
- `snapshot.platform-metadata.json` and `comments-<i>.platform-comments.json`;
- later `transcript/` (the capture's transcription output, :431).

In an encrypted project these are sealed: the worker's `publish` seals them with the data key, and `writeSnapshot` encrypts. In a plain project they are plain.

**Window between "stored" and "folder removed".** `createSourcePreAuthorized` (:608) copies the inputs into the library. Then the captions are stored (:632-654), and then, when transcription is asked or is the project's default, the capture's own `audio.transcribe` job runs on the stored media (:659-663). Its published transcript sits in `capture-<id>/transcript/` until `storeTranscript` (:436). Only after all of that does `done()` run. For a long video that is minutes, up to the length of a transcription.

**Many items** (profile, channel, playlist; `profile-capture.ts:958`): one folder per item. Each item goes through `core.captureItem` = `captureOne`, and each folder is removed at the end of its own item. The listing (`enumerate` :990), the snapshot (:1097) and the edit (:1174) each use their own short-lived folder of metadata JSON.

**`browser-capture.ts:147-244`** also makes a `capture-<uuid>`: the page screenshot and HTML, sealed in an encrypted project. It is removed at :243 after `createSource` (seconds). Same pattern, short window.

**What is registered today.** Only the `WorkerClient` jobs:
- `capture.download` registers with no input (`worker-client.ts:570`), so it is never covered.
- The capture's `audio.transcribe` registers by `input` = the stored path (`link-capture.ts:427`), or by `inputAsset` when the media is linked. It is covered by the stored path, so it is refused (`DestructionInProgressError`) or ended (`JobEndedByDestructionError`); its own `worker-<id>` is set aside and overwritten.
- Both errors extend `WorkerUnavailableError`, so `transcribe()` returns the note "The source was saved, but the transcript could not be made because the media helper is not running." (:444). The capture's outcome is `created`, with that note as its reason. The words are existing ones, and inaccurate.
- The capture folder itself (the downloaded media, the transcript already published into it) is NOT registered.

- **WINDOW:** from the store (:608) to the end of `captureOne`: captions, then the whole transcription. Seconds without transcription; minutes with it. In a profile capture, only the item in hand.
- **Smallest mend:** right after `createSourcePreAuthorized` returns, remove from `work` the files just stored (`inputs[].path`).
  - The captions stay until they are stored. The transcript output is published later, but only when the job was not cut; `unpublish` already overwrites it when it was cut.
  - Cost: about 5 lines, no sentence.
  - Left over: the millisecond gap after the commit, and captions and transcript text (text made from the media) until stored. Either accept that, or use `shredPath` there.
- **Alternative:** after the store, `enterJob({ root, projectId, inputAsset: <the first media asset>, folder: work })` (needs one entry per stored asset, or a list of assets in `JobInputRef`). `leave()` in the `finally`, and skip the `rm` when the signal is aborted, as OCR does.
  - Then the captions' store fails, with the existing note "The source was saved, but some captions could not be stored."
  - Cost: about 15–25 lines, and the capture's later steps must cope with a held empty file.
  - It could also fix the note: map `JobEndedByDestructionError` and `DestructionInProgressError` to a new note, which would be one new sentence.
- **Tests:** `capture/link-capture.test.ts`, `link-capture-locked.test.ts`, `profile-capture.test.ts`, `browser-capture-sealed.test.ts`; service `capture-routes.test.ts`, `capture-queues.test.ts`.

## D. Export (`export/project-export.ts`)

**What is in `.tmp/worker-export-<uuid>/`** (:583-585). Only `check-<uuid>.<ext>` (:636-650). It is made only for a located original in a project that hides locations and has no suitable proxy. It is a decrypted copy, made so that `extractMetadata` can read it. It lives for that one read (seconds) and is overwritten with `shredPath` in its own `finally` (:649). The folder is overwritten again in the outer `finally` (:717). Errors in both places are swallowed (`.catch(() => {})`).

**Everything else** (originals and derived text, decrypted) is copied straight into `<dest>/<name>.partial/`, outside the library (:604). That folder is renamed at the end (:710), and overwritten on failure (:713).

**Cancel path: none.**
- `exportProjectOpenFormats(repo, projectId, dest)` takes no AbortSignal.
- It does not hold `withProjectMaintenance`, so it runs beside a destruction.
- I found NO caller in `apps/` (service, CLI, desktop): grep finds only the error mapping. There is therefore no service route and no UI string for it.

**Error codes and sentences** (`apps/library-service/src/errors.ts`):
- :183 `ExportCancelledError` → 409 `LIBRARY_CLOSED`, with the message "The library was closed or went offline before the export of <name> was finished, so no export was made. Export it again when the library is open." (`packages/shared/src/api/errors.ts:81-89`).
- :184 `ExportFailedError` → 500 `INTERNAL` "The export could not be finished; nothing was left half-written."
- :182 `ExportDestinationError` → 400 `VALIDATION`.
- The engine's own message: "The export could not be completed (<CODE>)" (:408).
- I found no export strings under `packages/ui/src` (grep for "could not be finished" and for export cancelled or stopped).

**A file whose asset is destroyed after the export began.** The export reads every `SourceFile` once, at the decision step (:477), and does not look again.
- If the file was copied before the destruction's change: the export package outside the library holds its bytes, and nothing marks it.
- If the copy starts after the change: the stored path has been moved into the change's trash, so `copyFileAtomic` gets ENOENT. The whole export fails with `ExportFailedError("ENOENT")`, the partial folder is overwritten, and the person sees "The export could not be finished; nothing was left half-written."
- If the copy is reading during the change: the open descriptor follows the inode into the trash, where it is zeroed after the commit. A plain file may then be exported partly zeroed, with no error. An encrypted one fails to decrypt, which gives `ExportFailedError`. This follows from the code and is NOT tested.

So yes: an export package written after a destruction CAN contain bytes of the destroyed file. That is outside `.tmp`, outside FR-837's rule as worded, and outside what the certificate covers.

- **WINDOW (`.tmp` part only):** the seconds of one `extractMetadata` on `check-<uuid>`. If the destruction returns inside them, the copy is still readable and is overwritten a moment later by the export's own `finally`. For a crash, see F.
- **Smallest mend:** register the check copy: `enterJob({ root, projectId, inputAsset: {sf.source.id, a.id}, folder: check })` around :643-650. If refused, count the file as left out; skip the export's own overwrite when cut, as OCR does.
  - Cost: about 10 lines, plus perhaps one new note (or reuse "destroyed … not included").
- **Alternative:** have the export take `withProjectMaintenance`, so it and a destruction never overlap. The destruction then waits for a whole export, which can be minutes to hours, before it starts (as it does today for a backup). That also closes the package-outside-the-library gap, but adds the export's whole length to a destruction's wait. No new sentence is needed if the wait is silent.
- **Tests:** `export/project-export.test.ts`, `project-export-read-fails.test.ts`, `project-export-anchors-locked.test.ts`, `export/closed-reads.test.ts`, `export/retention-check-unmade.test.ts`, `repo/lock-guards.test.ts`, `repo/lock-mid-read.test.ts`, `repo/key-read-race.test.ts`.

## E. Transcript edit (`transcript-segments.ts:375-457`, `addTranscriptVersion`)

**What lies there.** `.tmp/worker-edit-<uuid>/transcript.<vtt|txt>` (:413-428): the researcher's edited transcript text, with its marks. It is plain in a plain project and sealed in an encrypted one (FR-824, :411-427). It is text made, in the end, from the recording.

**Its life.** It is written, then `repo.addDerivedAsset` runs (one write-queue turn, which may wait behind other changes, a destruction's change included). Then the `finally` removes it with a plain `fsp.rm` (:453-456). Milliseconds to seconds; as long as the queue wait.

**Not through `WorkerClient.run`.** There is no worker job, no `enterJob`, so the registry never sees it. The derivation's `parents` are the media id (:390-393), so a store after the media was destroyed is refused by the store, which already maps to the 409 "The file this would be made from is no longer there." in the service (`errors.ts:186`). The file is then removed plainly. The only link to the registry is the `worker-` prefix of its name, which matters only to the sweep.

- **WINDOW:** while `addDerivedAsset` waits for or runs its turn. When the edit is queued just behind the destruction's change, the destruction can return while the file is still there; the edit's `finally` removes it plainly moments later.
- **Smallest mend:** the OCR pattern.
  - `enterJob({ root, projectId, inputAsset: {sourceId, parents[0]}, folder: work })` before the `mkdir`. If refused, throw `DestructionInProgressError`, which already maps to the same 409 words.
  - In the `finally`, `if (!held.signal.aborted) rm`, then `leave()`.
  - Cost: about 10 lines, no new sentence.
- **Alternative:** always `shredPath(work)` in the `finally`. The cost is trivial (the file is at most ASSET_TEXT_MAX_BYTES). But it does not order the overwrite before the destruction's return.
- **Needs a ruling:** does the rule apply when the destruction is WITHOUT `includeDerived`? Stored transcripts then stay readable anyway. The same question applies to the capture's transcript output and to OCR text.
- **Tests:** `transcript-segments.test.ts`, `transcript-segments-sealed.test.ts`.

## F. Sweeps of a crashed process's leftovers

**The open sweep** (`repo/repo.ts:580-600` `sweep`, called at :739). It runs at every writable open, after transaction recovery. It removes from `.tmp`:
- the names `isStaleWorkDir` matches;
- `trash-*` (only when no marker is left);
- orphan backups and scratch files.

Removal is a plain `fsp.rm(…, { recursive: true, force: true })`.

**`WorkerClient.removeStaleTemp`** (`worker-client.ts:1212-1224`). It runs at the start of EVERY `resumePending` (:445). That means not only at start-up but at every unlock or re-offer, and from the service (`apps/library-service/src/state.ts:2205`). It uses the same `isStaleWorkDir` test, also skips this client's active ids, and is also a plain `fsp.rm`.

**How a folder counts as stale** (`tmp-registry.ts:24-26`): its name starts with `capture-`, `worker-`, `batch-` or `find-`, and it is in neither `activeTemp` nor `heldTemp`. Age is not considered.

**Neither sweep recognises a set-aside folder.** `worker-<id>-<uuid>`, `worker-ocr-…-<uuid>` and `worker-proxy-…-<uuid>` all match the `worker-` prefix and are plainly removed like any leftover. While the process lives, they are protected only by `activeTemp`.

**Killed during a destruction's wait**, under `.tmp`:
- the aside folders with their content, not yet overwritten (or partly overwritten);
- the held empty files `worker-<id>`;
- every unregistered copy: `batch-<id>/…`, `capture-<id>/…`, `worker-edit-…`, `worker-export-…/check-…`;
- the destruction's own transaction marker and trash.

At the next open:
- Recovery rolls the change back if it was not committed (then nothing was destroyed, and out of scope).
- If it was committed, recovery overwrites its trash (`txn.ts:1051`, "committed-destroy-pending").
- The `sweep` then unlinks every `.tmp` work folder WITHOUT overwriting it. That includes the aside folders of a committed destruction.

Whether a crash after the commit counts as "a destruction that returned successfully" is for a ruling; FR-834 ruling 6 left crashes out of scope.

- **WINDOW:** from the kill to the next writable open (or the next `resumePending`), and then the bytes stay on the disk unoverwritten.
- **Smallest mend:** in both sweeps, use `shredPath` instead of `rm` for the matched work folders.
  - Cost: one line each; the next start pays one overwrite pass over the leftovers (about 1–3 s per GB on an SSD). No sentence.
  - Caveat: `removeStaleTemp` runs often, but it only touches folders that are stale already.
- **Alternative:** overwrite only the names that look set aside (a `-<uuid>` suffix after a work-folder id), or keep a small record in `.tmp` of the folders a destruction must overwrite. Cheaper at start-up, but it misses the unregistered copies of B to E.
- **Tests:** `repo/repo.test.ts`, `repo/txn-temp-sweep.test.ts`, `repo/txn-temp-sweep-unit.test.ts`, `worker-client.test.ts`, `fr834-destroy-ends-jobs.test.ts` (its test 11 is the crash), `fr825-worker-lock.test.ts`.

## G. Every place that puts bytes of an original (or text made from one) under `.tmp`

Search: `"\.tmp"`, `mkdtemp`, `tmpdir()`, `` `worker- ``/`capture-`/`batch-`/`find-`/`trash-`/`txn-`, in `packages/library/src` and `apps/library-service/src`, tests left out. `os.tmpdir()` appears only as a path prefix in `capture/snapshot.ts:80` and in the test kit. Nothing in the service writes under `.tmp` itself.

| place (file:line) | what it holds | encrypted? | life | how removed | covered by registry |
|---|---|---|---|---|---|
| `worker-client.ts:682` `worker-<id>/` (`in/` decrypted input, `out/`, the worker's `.work-*`) | input copy, outputs (transcripts, OCR, proxies) | `in/` plain (decrypted); `out/` plain until published | the job | aside + `shredPath` when cut; else `fsp.rm` (:867) | **yes** |
| `transcription-jobs.ts:41` `worker-<id>/transcript` | transcript output | sealed when published | inside the job's folder | as above | **yes** |
| `import/ocr.ts:240` `worker-ocr-<uuid>/` | OCR'd PDF and text | per project | item span | aside + shred / `fsp.rm` (:297) | **yes** (`folder`) |
| `import/proxies.ts:318` `worker-proxy-<uuid>/` | viewing copy | per project | item span | aside + shred / `fsp.rm` (:395) | **yes** (`folder`) |
| `import/bulk/scan.ts:314` `batch-<id>/zip-<n>/` | unpacked entries (become originals) | plain | to the archive's end | `fsp.rm` (scan.ts:391) | **no** (B) |
| `import/zotero-web.ts:1169` `batch-<id>/zotero-web/<key>/` | downloaded attachments (become originals) | plain | to the batch's end | `fsp.rm` (run.ts:1049) | **no** (B) |
| `zotero-local.ts:428`, `calibre.ts:210` DB copies | metadata databases | plain | the scan / at once | `copy.remove()` | not needed (not a library file) |
| `run.ts:3233` `batch-dry-<id>/` | a dry run's unpacked entries | plain | the preview | `fsp.rm` (:3370) | not needed (nothing stored) |
| `capture/link-capture.ts:345` `capture-<uuid>/` | downloaded media, snapshot, comments, captions, transcript output | per project | to the end of `captureOne` | `fsp.rm` (:361) | **no** (C) |
| `capture/browser-capture.ts:147` `capture-<uuid>/` | screenshot, page HTML | per project | until stored (seconds) | `fsp.rm` (:243) | **no**; short window |
| `export/project-export.ts:639` `worker-export-<uuid>/check-<uuid>` | one decrypted located original | **plain** | one metadata read | `shredPath` (:649, :717) | **no** (D); already overwritten, but not ordered before the destruction's return |
| `transcript-segments.ts:413` `worker-edit-<uuid>/transcript.*` | edited transcript text | per project | one store turn | `fsp.rm` (:454) | **no** (E) |
| `find/runner.ts:2285`, :3466 `find-<eid>/` | a free copy downloaded or handed over, before it is held | plain | until held or dropped (seconds) | `fsp.rm` (:2385, :3569) | not needed (as far as I can tell): it becomes a held file, not a raw original, in that window. NOT fully verified |
| `repo/mutate.ts:331` `trash-<txn>-<hex>` | files a change removed or replaced | as stored | the change; orphans until the next open | `shredPath` for destroyed files; others purged | the destruction's own trash: yes; orphan `trash-*`: yes (`strayCopies`, retention.ts:301, by base name) |
| `repo/txn.ts:210` `txn-<id>.orig-<n>` | backups of small files a change rewrote (JSON records) | as stored | the change | removed at commit | not needed (not file bytes) |

**Other findings**
- `shredPath` failures after the change are swallowed (see A), so a destruction can return success with a partly overwritten aside folder that a sweep then unlinks plainly.
- `holdPlace` at a lock (`tmp-registry.ts:34`) unlinks without overwriting. The FR-834 report already lists this.
