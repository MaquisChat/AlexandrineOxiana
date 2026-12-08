# FR-848 — a link capture's raw tool output: design (lens: everything that can go wrong does)

Code read: `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, commit 908fe52. Read only; nothing run. Paths below are relative to `packages/library/src` unless they say otherwise.

Short form of the decision: neither option of the list entry as written. The raw output is removed **before the source exists** (right after its last read, and a sweep of everything that is not about to be stored right before the recheck and the store), with the same removal rule FR-837 ruled (overwritten when a destruction is in progress in the project, else unlinked), plus two guards for the bad cases: a file that cannot be unlinked is zeroed in place, and the capture's own end (`done()`) overwrites its folder when a destruction is in progress in the project. The destruction registry is not changed; one private function of it is exported under a name.

---

## 1. What happens today

### 1.1 Who writes into `.tmp/capture-<uuid>/`

1. `capture/link-capture.ts:346-366` `makeWork()`: `mkdir` 0700 of `<root>/.tmp/capture-<uuid>`, name put in `activeTemp` (so no sweep in this process touches it). Its `done()` (:361-364) is `fsp.rm(work, { recursive: true, force: true })`, errors swallowed, then the name leaves `activeTemp`. No overwrite, whatever is going on in the project.
2. `captureOne` (:475) calls `makeWork()` at :517 and `done()` in the `finally` at :677-678. Everything below lives between those two lines.
3. The download, :522 → `download()` :381-396 → `worker.submit(… type "capture.download", output: work …)`.
   - `worker-client.ts:570`: the job registers with the destruction registry with NO input for `capture.download` (`job.type === "capture.download" ? {}`), so `covers()` (`destroy-jobs.ts:92-96`) is never true for it: no destruction ever cuts a download.
   - The Python worker runs the downloader into `.tmp/worker-<id>/out/` (`worker-client.ts:726-730`). yt-dlp writes `<id>.info.json` (with request headers, cookies of the request, signed media links), the media, the thumbnail, the captions, and with `includeComments` the worker moves the comments out of the info JSON into `<id>.comments.json` (`services/media-worker/ao_worker/download.py:557-569`). The worker LISTS only some files (`download.py:525-539`: `.part`, `.ytdl`, `.part-Frag` and the archive file are left out of the lists).
   - `publish` (`worker-client.ts:1303-1321`) walks EVERY regular file of `out/` (`walkFiles` :1268-1276, links and other kinds skipped) and puts it at the same relative path under `capture-<uuid>/`: renamed in a plain project (:1311), copied through `encryptStream` in an encrypted one (:1308). So the capture folder can also hold files no list names (a `.part` left by a cut download, an unjoined stream, any unknown extension).
   - The job's own folder `.tmp/worker-<id>/` is removed plainly in the job's `finally` (:867). In an encrypted project it held the PLAIN tool output until then (publish copies, it does not move).
4. The engine's own writes into the folder: `writeSnapshot` (:369-379; sealed in an encrypted project) for `snapshot.platform-metadata.json` (:579), `comments-<i>.platform-comments.json` (:587), `refresh.platform-metadata.json` (:402).
5. The capture's transcription (:667-668 → `runTranscription` :417-441): a second worker job whose output is `work/transcript` (:432), published into the capture folder when the job ends well.

### 1.2 The time line of each file (a new post, `captureUrl` or one item of a profile run)

| file in `capture-<uuid>/` | written | last read | removed today |
|---|---|---|---|
| `<id>.info.json` (raw; `infoFiles[0]`) | publish, before :522 returns | :537 `readJson` (into memory; `raw.availability` is read from memory at :600) | :678 `done()`, plain |
| other info files (`infoFiles[1..]`; gallery-dl writes one `.json` per image) | publish | never | :678, plain |
| `<id>.comments.json` (raw third-party comments; only a profile item with `includeComments`, :522) | publish | :585 `readAny` | :678, plain |
| unlisted files (`.part`, unjoined streams, unknown extensions in `files`) | publish | never (unknown extensions fall out of the loop at :564-569) | :678, plain |
| media, thumbnail (`inputs`) | publish | the store :612 | :630 `dropStoredCopies` (FR-837) |
| `snapshot.platform-metadata.json`, `comments-<i>.platform-comments.json` (stripped, `inputs`) | :579, :587 | the store :612 | :630 |
| captions | publish | their store :640 | :658 after a store that went through; a caption whose store fails stays to :678 |
| `transcript/*` | the transcription's publish | `storeTranscript` :437 | :439 after a store that went through; a failed store leaves them to :678 |
| `refresh.platform-metadata.json` (a refresh) | :402 | :403 | :678 (R906 6: not built, milliseconds) |

So the raw info JSON, the raw comments and the unlisted files live from the download's end to `done()`. After the store (:612) that is the captions (:638-662) and the capture's transcription (:667), minutes for a long recording.

The other paths of `captureOne`: the early returns :524-529 (download failed, cancelled), :546 (a duplicate found only now, short links; raw comments may have been downloaded), :547-551 (refresh of an existing source: raw info read, refresh stored), :553 (nothing saved), :610-611 (rules changed, cancelled): all go to `done()` at once.

Other users of `makeWork` (same `done()`): `fetchMetadata` (:682-698; info read, then `done()`), `transcribeSource` (:458-473), and in `capture/profile-capture.ts` the listing (:990, raw listing JSON read at :1022, then `done()`), the profile snapshot (:1097) and its edit (:1174). Each removes its folder within the same few steps.

### 1.3 What a destruction does to these files today

`retention.ts:353` `beginDestruction` (registered from here: `destroyingIn` is true for the project) → :407 `coverPlan` → :422 `endJobsOn` (ends the running jobs whose input is covered: the capture's transcription is one, by its input path, `worker-client.ts:570`; its `worker-<id>` folder is set aside and overwritten) → :424 the change → :358 `endDestruction`.

Nothing of `capture-<uuid>/` is registered. With the source's originals destroyed during the capture's transcription: the transcription is cut, `transcribe()` (:443-455) turns the error into a note, `captureOne` returns, `done()` removes the folder plainly. Between the destruction's return and `done()`, and on the disk afterwards (unlinked, not overwritten), lie the raw info JSON and the raw comments: everything the destroyed `platform-metadata` and `platform-comments` originals held, and more (the second look's SLC1 found exactly `capture-<uuid>/aoTest00001.info.json` left, plain and encrypted).

### 1.4 A crash, a lock, a failed capture, today

- **Crash:** the folder stays. The next writable open's sweep (`repo/repo.ts:599`) and the worker client's (`worker-client.ts:1212-1224`) call `removeStaleEntry` (`destroy-jobs.ts:314-317`); a `capture-` name is not a set-aside name (`isSetAsideName`, :296-306), so it is removed plainly. A read-only open does not sweep.
- **Lock (encrypted project only):** the capture folder's files are sealed (above), so a lock leaves ciphertext. `readAny` (:310-328) after the lock throws `ProjectLockedError`; the capture ends; `done()` removes the folder plainly. The download job's own folder is removed at the lock by `holdPlace` (`worker-client.ts:687`, `tmp-registry.ts:34-46`), plainly.
- **Failed capture:** every failure goes through the `finally` → `done()`, plain.

### 1.5 The encrypted project

The task text calls the raw output unsealed; the code says otherwise for the capture folder. In an encrypted project every file in `capture-<uuid>/` is sealed with the project key (`publish` :1308, `writeSnapshot` :372-374), and the engine decrypts only into memory (`readAny` :314-317). The PLAIN raw output exists in `.tmp/worker-<id>/out/` (written by the Python worker) from the download's run until the job's `finally` (:867) or a lock's `holdPlace` (:687): seconds, before `submit` returns, plain removal. That is the class FR-824's sweep listed as P3 ("unavoidable for tool output") and FR-826 covers. A sealed copy left after a destruction is still a readable copy for whoever holds the passphrase (a destruction does not change the key), so the rule (R896 2) applies to the sealed copies in the capture folder exactly as to plain ones.

---

## 2. The design

### 2.1 In words

1. **The raw output leaves before the source exists.** Nothing in `captureOne` reads a downloaded file after :589 except the files about to be stored (`inputs`) and the captions. So:
   - **R1:** right after the raw info is read (:537), every info file of the download (`infoFiles`, all of them, read or not) is removed. This comes before the duplicate check (:544) and the refresh (:550), so a refresh or a late-found duplicate of an EXISTING source (one a destruction may be destroying now) does not keep it either.
   - **R3:** right after the comments loop (:583-589), before the recheck (:610) and the store (:612), every regular file in the work folder that is NOT about to be stored (`inputs[].path`) and is NOT a caption is removed: the raw comments, the unlisted files, anything R1 failed to remove.
   - Because R1 and R3 are awaited before `createSourcePreAuthorized`, a destruction of the NEW source cannot exist while any raw file is still there (the source's asset ids do not exist yet; a destruction names ids it read from stored sources). This is stronger than registering the folder: the window is closed by order, not by a race against a registry.
2. **The removal rule is FR-837's** (Ruling A, R904 2): overwritten (`shredPath`) when any destruction is in progress in the project (`destroyingIn`), else unlinked. Only a regular file whose real path lies inside the work's own folder, itself under `<root>/.tmp/`, is touched (the guards of `dropStoredCopies`).
3. **A file that cannot be unlinked is zeroed in place** (R1 and R3 only: the raw output is small and nothing reads it after its last read). If the unlink (or the overwrite and its fallback unlink) leaves the file there, it is opened with `openForOverwrite` and overwritten through `overwriteThrough` (both `fs/shred.ts`). If that fails too, the file is left to `done()` and the sweep: known and bounded (section 3).
4. **R4: the capture's end overwrites its folder when a destruction is in progress in the project.** `done()` learns its project. When `destroyingIn(root, projectId)` holds at that moment, the folder goes through the sweep's own overwrite walk (every regular file overwritten, links never followed, carrying on past a failure) and is then removed; otherwise it is removed plainly as today. This covers what R1 and R3 do not reach: a caption whose store failed, transcript output whose store failed, `refresh.platform-metadata.json`, the early returns of an existing source, and a raw file whose removal failed.
5. **Not chosen: registering the capture folder with the destruction registry** (the list entry's second option). Reasons, each from the code: a capture has no covered input until after its store, and the registry covers by input (`covers`, :92-96), so a new kind of entry would be needed; setting the folder aside (`setAsideAndHold`, :278-294) puts an empty file at its name, and the capture's own transcription then publishes into `work/transcript` (:432) and fails, so a destruction of the snapshot alone would cost the person the transcript of a recording that is NOT destroyed (a changed outcome and words); `destroyAside` waits for the work's end (`j.done`), which is the capture's whole transcription, so the overwrite would still come after the destruction's return, bounded only by `endDestruction`'s one bound (:250-255) and then left to the work's end anyway; and the registry has been through three reviews (R896 3's reason for the same choice). Removal before the store makes the registry unnecessary for raw output.
6. **No governed change.** Files under `.tmp/<work>/` are not library state: no change, no audit entry, no transaction marker (R26 is not engaged, as for FR-837's removals, R896 3). No sentence a person reads changes; no outcome changes.

### 2.2 File by file

**`stored-copies.ts`** (the FR-837 helper; its existing function keeps its behaviour for its existing callers)

- `export interface StoredCopies` gains `zeroIfLeft?: boolean` (default false: every caller of today unchanged).
- `dropStoredCopies(c: StoredCopies): Promise<void>` — steps unchanged (realpath of `.tmp` and of `work`; `within(tmp, work)`; per path: realpath, `within(work, real)`, `lstat(real).isFile()`), and the per-file removal moves into a private function:
- `async function removeOne(real: string, root: string, projectId: string, zeroIfLeft: boolean): Promise<void>` (never throws), in this order:
  1. `destroying = destroyingIn(root, projectId)` (asked per file, at the moment of its removal).
  2. destroying: `shredPath(real)`; on a throw, `fsp.rm(real, { force: true })`. Not destroying: `fsp.rm(real, { force: true })`. Errors swallowed.
  3. Only when `zeroIfLeft`: `lstat(real)`; if it is still a regular file: `fh = await openForOverwrite(real)`; `overwriteThrough(fh)`; `fh.close()` in a `finally`; errors swallowed. (A link found there now is not opened: the `lstat` says it is not a regular file.)
- New: `export async function dropAllBut(c: { root: string; projectId: string; work: string; keep: Iterable<string> }): Promise<void>` (never throws):
  1. `tmp = realpath(<root>/.tmp)`, `work = realpath(c.work)`; return unless `within(tmp, work)`.
  2. `kept = Set` of `realpath(k)` for each `k` of `keep` that exists (a missing one is skipped).
  3. Walk `work` by `lstat` (never `stat`), recursing into directories; for each REGULAR file whose path is not in `kept`: `removeOne(path, root, projectId, true)`. Symbolic links and other kinds are not opened, not resolved and not removed here (the folder's own removal takes them as links, `rm` does not follow). Directories are not removed here.
  - The walk's paths are real (it starts from the real `work` and never goes through a link), so comparing them with real `kept` paths is exact.

**`destroy-jobs.ts`** (no change of behaviour)

- New export `export async function overwriteAndRemove(path: string): Promise<void>`: `await overwriteEach(path)` then `await fsp.rm(path, { recursive: true, force: true }).catch(() => {})`. Never throws.
- `removeStaleEntry` (:314-317) becomes: set-aside name → `overwriteAndRemove(path)`; else the plain `rm` as today. The same two steps in the same order; S1 to S5 pin it.
- `destroyingIn`, `shredPath`, `destroyAside`, `endJobsOn`, `endDestruction` unchanged.

**`capture/link-capture.ts`**

- `makeWork(projectId?: string)` (:346): `done()` becomes, in order:
  1. if `projectId !== undefined` and `destroyingIn(root, projectId)` and `within(realpath(<root>/.tmp), realpath(work))`: `await overwriteAndRemove(work)`;
  2. else `await fsp.rm(work, { recursive: true, force: true }).catch(() => {})` (today's line);
  3. `activeTemp.delete(name)` LAST, as today (the name stays in use until the folder is gone, so no sweep of this process races the overwrite).
  - `CaptureCore.makeWork` (:149) takes the same optional `projectId`.
- `captureOne`:
  - :517 `makeWork(projectId)`.
  - **R1**, right after :537 (after `raw` is read, before :539 is fine either way since `raw` is in memory): `await dropStoredCopies({ root, projectId, work, paths: infoFiles, zeroIfLeft: true })`. Also when `infoFiles` was empty or `raw` is undefined (nothing to do / spent anyway). If `readJson` throws (a lock), R1 is not reached and `done()` takes the file (section 3).
  - **R3**, right after the comments loop (:589), before `provenance` (:590) and long before :610: `await dropAllBut({ root, projectId, work, keep: [...inputs.map((f) => f.path), ...captions] })`.
  - :630, :658, :439 unchanged.
- `transcribeSource` (:466) and `fetchMetadata` (:683): `makeWork(projectId)`.

**`capture/profile-capture.ts`**

- :990, :1097, :1174: `core.makeWork(projectId)` (each has `projectId` in scope). Nothing else.

**Not touched:** `fs/shred.ts`, `worker-client.ts`, `retention.ts`, the Python worker, `import/bulk/run.ts`, any screen, any sentence.

### 2.3 The order of one capture after the mend

download returns → `cancelled()` check → read raw info → **R1** (info files gone) → strip → duplicate check / refresh / nothing-saved returns → draft, verify → write stripped snapshot → per comments file: read raw, write stripped → **R3** (only `inputs` and captions left) → recheck → cancelled check → store → `dropStoredCopies(inputs)` (FR-837) → captions stored, each dropped → transcription, its output dropped → `finally` **R4** `done()`.

---

## 3. What each bad moment does

Notation: "left" = still on disk, readable; "bound" = until when.

### 3.1 A crash between two steps

| crash point | what is in `capture-<uuid>/` | source exists? | bound |
|---|---|---|---|
| during the download | nothing yet (or a partial publish); the plain tool output in `worker-<id>/out` | no | next writable open's sweep, plain (as today) |
| after the download, before R1 | raw info, raw comments, media, captions, unlisted | no | sweep, plain. No destruction of this content can have returned: the source does not exist, and a destruction of an existing source's snapshot (refresh) died with the process |
| between R1 and R3 | raw comments, unlisted, media, stripped snapshot | no | sweep, plain; same reason |
| between R3 and the store's commit | only `inputs` and captions (stripped forms, media) | no, or the store's transaction marker rolls it back / forward (R26, unchanged) | sweep, plain. If the store rolled forward, these are copies of stored files: FR-837's class (R896 5: the sweep does not overwrite an interrupted work's gigabytes) |
| after the store, before `dropStoredCopies` | as above | yes | sweep, plain. NO raw output (gone before the store) |
| during the captions or the transcription | captions not yet dropped, transcript output | yes | sweep, plain. NO raw output |
| during R4's overwrite | a folder partly zeroed | yes | sweep, plain |

A crash can no longer leave raw output beside a stored source, except when R1/R3 failed to remove AND failed to zero it (3.5).

A crash while a destruction was in progress: the destruction did not return, so there is no certificate this crash could contradict; if the next start completes it from its transaction marker, the sweep at that open has already run (`repo/repo.ts:599` runs at the writable open) and found no raw output beside the stored source.

### 3.2 A lock in the middle (encrypted project only; a plain project has no lock)

- Before R1, as the raw info is read: `readAny` throws `ProjectLockedError` (:319; pinned by `link-capture-locked.test.ts`, first test). R1 is not reached; the capture ends `PROJECT_LOCKED`; `done()` removes the folder at once (overwritten if a destruction is in progress in the project). Everything in it is sealed.
- As a raw comments file is read: the same, from inside the loop; R3 not reached; `done()`.
- During R1, R3 or R4: removals and overwrites need no key; they go on and finish. Nothing reads a sealed file.
- After R3, at the recheck or the store: the store refuses or the `cancelled()` check ends the capture; the folder holds only `inputs` and captions (sealed); `done()`.
- During the transcription: unchanged (FR-825); no raw output is left by then.

### 3.3 A destruction arriving

"In progress" = registered by `beginDestruction` (`retention.ts:353`). A destruction that is waiting for the project's maintenance hold (`withProjectMaintenance`, :339) is NOT yet registered.

| arrives | new post | existing post (refresh, or a duplicate found after the download) |
|---|---|---|
| before the download | cannot cover the new source (it does not exist). R1 and R3 overwrite the raw files anyway (Ruling A: any destruction in the project). | the download is not cut (no input registered, `worker-client.ts:570`). R1 overwrites the raw info right after its read; R4 overwrites the rest at `done()`. |
| during the download | as above | as above; the plain copy in `worker-<id>/out` of an encrypted project goes plainly at the job's end (open question Q3) |
| between the download and R1 / R3 | R1/R3 ask `destroyingIn` per file: true → overwritten | R1: overwritten |
| between R3 and the store | no raw output is left; R896 1g's window for the stored copies (ruled) | n/a |
| after the store, during the captions or the transcription | no raw output is left. The transcription is cut as today (FR-834). A caption or transcript output whose store failed is overwritten by R4 if the destruction is still in progress at `done()` | n/a |
| registered just AFTER a `destroyingIn` check said false | that file is unlinked, not overwritten, before the destruction's change: outside the rule (R896 2), the class of every earlier working copy | same |
| returns before `done()` with something still in the folder | only possible for: a caption or transcript output whose store failed (not raw output; not a copy of a stored file), or a raw file whose unlink AND zeroing failed (3.5). Bound: `done()`, which follows within the same few steps (`transcribe()` returns a note, :668-676, then :678) | R4 runs right after the refresh's store (:550-551 → :678): a destruction returning in that gap is R906 6's milliseconds window (ruled) |

Two destructions at once in the project, or one in another project: `destroyingIn` asks for this project; any one of them is enough to overwrite.

A destruction that then FAILS: the files were overwritten for nothing; nothing reads them; harmless.

### 3.4 Two at once

- Two captures (two platforms in parallel, R116 lanes; or a profile run beside a single link of another platform): each has its own `capture-<uuid>`; R1, R3 and R4 touch only paths whose real path lies inside their own folder (`within(work, real)`, the walk starting at the real own folder). The other's files are untouched (test W11).
- A capture and a Bulk Import batch, a transcript edit, an OCR item: different folders and prefixes; untouched.
- A capture and the worker client's resume sweep (`removeStaleTemp`): the folder's name is in `activeTemp` until R4 has finished (step 3 of `done()`), as today.

### 3.5 A failure to remove or to overwrite

- Unlink fails (EACCES, EPERM, EBUSY on Windows): R1/R3 zero the file in place (`zeroIfLeft`). The raw bytes are gone; an empty-of-meaning file of the same size stays to `done()`. Nothing reads it (its last read is behind).
- Overwrite fails (`shredPath` throws, a full copy-on-write disk refuses the write): fallback unlink (as `dropStoredCopies` today); if that fails too, the zeroing is tried (it fails the same way, most likely); the file is left to `done()`.
- Both fail: left to `done()`; R4 tries again (overwrite walk carrying on past a failing file, then `rm`); if the folder cannot be removed either, it is left to the next writable open's sweep, plain. Bound: the next writable open. Known: this is the one case in which a destruction can return while raw output lies readable beside its source, and it needs a file that can be neither unlinked nor written (a disk gone read-only, a file another program holds locked on Windows). Nothing tells the person (it would need a new sentence: Q5).
- A full disk: the stripped snapshot or comments cannot be written (`writeSnapshot` throws ENOSPC): the capture fails as today (CAPTURE_FAILED, no source); `done()` removes the folder. Unlink works on a full disk; R1 has already removed the info files.

### 3.6 A link where a file was

- A meta path that names a file outside the work folder (the worker's meta is rewritten only under its own `out`, `rewritePaths` :1329-1340): R1's realpath is not `within(work)`: skipped. R3 never reads meta paths: it walks the folder.
- A symbolic link planted in the work folder (by another program of the same user; `publish` never makes one): R3's `lstat` walk does not open, resolve or remove it; R4's `overwriteEach` does not follow it (`lstat`, :321) and `rm` removes the link itself. A person's file it leads to stays byte-identical (W10).
- A link swapped in between a check and an open (FR-851): the same accepted residual as every overwrite of the app (R910 4); not widened (the zeroing goes through the same `openForOverwrite`).
- The work folder itself replaced by a link: `within(realpath(.tmp), realpath(work))` fails → R1, R3 do nothing; R4 falls back to today's plain `rm`, which removes the link, not its target.

---

## 4. Tests first

New file `src/capture/fr848-raw-output.test.ts` (built on `fr837-capture-copies.test.ts`'s set-up: the stand-in worker with the fake downloader, `heldTranscription`, `gate`, the `fs/promises` `rm` hook, `retentionSeams.betweenPlanAndChange`). Comments come from a profile item: `FAKE_PROFILE_FILE` with one TikTok or YouTube item, `captureProfile(…, { includeComments: true, legalBasis, transcribe: true, maxItems: 1 })`. "Held at the store" = a test-only wrapper of `createSourcePreAuthorized` through `vi.mock("../repo/repo.js")` that lists the work folder and waits on a gate (no product seam). Hard links into `tmp/links/` are taken from a wrapper of the worker client's `submit` for `capture.download`, after the real `submit` returns (as C3 does for captions). Each test is seen FAILING first by assertion.

| test | asserts | catches (if removed) |
|---|---|---|
| **W1.** a new link, held at the store | the folder holds exactly the stored inputs (the media, the thumbnail, `snapshot.platform-metadata.json`) and the captions; no `*.info.json`; each held file's bytes equal what the source holds afterwards; outcome `created` | R1 and R3 together (fails if both go); R3 removing an input or a caption (fails by the byte check) |
| **W2.** a profile item with comments, held at the store | no `*.comments.json` and no `*.info.json` in the folder; `comments-0.platform-comments.json` present; after release the source has its `platform-comments` original and the outcome is as in `profile-capture.test.ts`'s includeComments test | R3 (raw comments are not in `infoFiles`, so R1 alone does not remove them) |
| **W3.** refresh of an existing source (`refreshIfExists`), held at `repo.addOriginalAsset` (spy) | no `*.info.json` in the folder while the refresh is stored; outcome `refreshed` | R1 (R3 is not on this path) |
| **W4.** W3 with a destruction of ANOTHER source held between its plan and its change | a hard link taken to the raw info file reads zeros over its full length; the destruction then returns a certificate | R1's `destroyingIn` branch (an always-unlink removal leaves the link's bytes) |
| **W5.** W2 with a destruction of another source held, the capture held in its transcription | hard links to the raw info AND the raw comments read zeros over their full length; the folder holds no raw file; release: destruction certificate, outcome as W2 | R3's `destroyingIn` branch (the comments link), R1's (the info link) |
| **W6.** W5 without any destruction | the raw files are gone from the folder; their hard links still read their original bytes (no blanket overwrite) | an always-overwrite mutation of `removeOne` (Ruling A kept) |
| **W7.** a new link whose captions' store is made to fail (spy `addDerivedAsset` rejects for `platform-captions`), a destruction of another source held, the capture held at the folder's own removal (the `rm` hook on the folder path, as C2) | before release: a hard link to the caption reads its bytes; after `done()`: it reads zeros over its full length; the folder is gone; outcome `created` with the existing note "The source was saved, but some captions could not be stored." | R4's overwrite (a plain `rm` leaves the link's bytes) |
| **W7b.** W7 without a destruction | after `done()`: the caption's link still reads its bytes; the folder is gone | R4 overwriting always |
| **W8.** every unlink of a file in the folder fails (EACCES, the `rm` hook), no destruction | at the store the raw info file is still in the folder at its full size and reads zeros; the capture's answer and stored kinds and hashes equal those of a run where removals work (F2's comparison); nothing unhandled | the zeroing fallback (`zeroIfLeft`) |
| **W9.** unlink fails AND overwrite fails (`shredSeams.failFor` for the raw info path, the `rm` hook) | the capture answers as usual; the raw info is still in the folder with its bytes at the store (left, as designed); after `done()` (its folder `rm` not hooked) the folder is gone; nothing unhandled | that a failure in R1/R3 never throws out of the capture (a throwing removal fails the test) |
| **W10.** a symbolic link `x.part` planted in the folder (from the `submit` wrapper) leading to a person's file outside the library; and the same with a destruction held | the person's file is byte-identical, same inode, after the capture, in both runs; the capture answers `created` | R3's `lstat` walk (a `stat` walk or a realpath of walked paths would zero or remove the person's file); R4's guard |
| **W11.** two captures at once (YouTube and TikTok), one held at its store, the other run to its end with a destruction of a third source held | the held capture's folder still holds its inputs and captions with their bytes; the finished one's folder is gone | `within(work, …)` in R3 (a walk of `.tmp` instead of the own folder) |
| **W12.** W1 and W5 in an ENCRYPTED project | at the store no sealed `*.info.json` and no sealed `*.comments.json`; with the destruction held, their hard links read zeros; the stored snapshot decrypts as before | the same lines on sealed files (no key needed for the removal) |
| **W13.** encrypted, the project locked while the capture is held at the store | the capture answers as today for a lock at that point; afterwards no `capture-*` folder is left; at the moment of the lock the folder held no raw file | the order R1/R3 before the store under a lock |
| **W14.** a `capture-<uuid>` folder left as a crash after R3 would leave it (only a stored-input copy and a caption), then the library opened | the sweep removes it (plain, as today; a hard link keeps its bytes) | that the sweep is NOT widened to overwrite capture folders (R896 5) |

New file `src/fr848-spent-files.test.ts` (the helpers alone, as U1/H1-H3 do for `dropStoredCopies`):

| test | asserts | catches |
|---|---|---|
| **D1.** `dropAllBut` with `keep` = two of four files: the two others go, the kept two are byte-identical | the kept check |
| **D2.** a work folder outside `.tmp` (or `.tmp` itself) handed in: nothing removed | `within(tmp, work)` |
| **D3.** a link in the folder to a person's file, a link to a kept file, a sub-folder with a file: the person's file and the kept file are untouched; the sub-folder's file goes; the links stay as links | the `lstat` walk; link not resolved |
| **D4.** a `keep` entry that is a link to a file in the folder: the TARGET is kept only if named by its real path; documented behaviour pinned | the realpath of `keep` |
| **D5.** `dropStoredCopies` without `zeroIfLeft`, unlink failing: the file keeps its bytes (existing callers unchanged); with `zeroIfLeft`: zeros | the option's default |
| **D6.** `overwriteAndRemove` on a folder with a failing file (`shredSeams.failFor`): the other files read zeros through hard links, the folder is gone, nothing thrown | the export keeps `overwriteEach`'s carry-on |

Existing tests that must pass unedited and pin the refactor: `fr837-working-copies.test.ts` S1-S5 (`removeStaleEntry` → `overwriteAndRemove`), U1, H1-H3 (`dropStoredCopies` unchanged by default).

---

## 5. What does not change

- Every outcome, status, error code and sentence of a capture (`link-capture.test.ts` 70 passed, 1 skipped; `profile-capture.test.ts` 69; `link-capture-locked.test.ts` 3: a lock as the info file is read still ends `PROJECT_LOCKED`, a missing info file still "nothing was saved").
- What is stored, byte for byte (F2's comparison in `fr837-capture-copies.test.ts`; W1, W8).
- FR-837's removals after each store, including their order (C1, C2, C3, F2).
- The sweeps: a `capture-` leftover removed plainly; set-aside folders overwritten (S1-S5; `link-capture.test.ts` I3, which also pins that the work folder is 0700 while the download runs and gone afterwards).
- The destruction: plan, `endJobsOn`, change, `endDestruction`, the certificate (`fr834-destroy-ends-jobs.test.ts`, `fr834-review-fix.test.ts`, `fr825-worker-lock.test.ts`).
- The stripped snapshot is the only form of the platform data that leaves the folder (`stripSnapshot`, :539, :587).
- No new sentence; no change to any screen; no new dependency; the Python worker and the lockfile unchanged.

---

## 6. Open questions for the coordinator

**Q1. Overwrite the raw output always, or only when a destruction is in progress?** (a) Ruling A as for stored copies: only when `destroyingIn` holds. (b) Always (it is small, and it is third-party personal data in a plain project). (c) Always in a plain project, Ruling A in an encrypted one. **Recommend (a):** the raw output now leaves before the source exists, so no destruction of it can be in progress then except one of an existing post, which `destroyingIn` catches; overwriting beyond a destruction is a promise the certificate does not make (best effort on SSDs) and R896 3 ruled against blanket overwriting.

**Q2. The zeroing in place when a raw file cannot be unlinked.** (a) For R1/R3 only, as designed. (b) Also for FR-837's stored copies (media: possibly gigabytes, only when an unlink fails). (c) Not at all; a failed unlink is left to `done()` and the sweep. **Recommend (a).**

**Q3. The plain tool output in `.tmp/worker-<id>/out` of an encrypted project** (seconds, removed plainly at the job's end or by `holdPlace` at a lock; for a refresh of an existing post being destroyed it is plain raw output of that post). (a) List it under FR-826 (plain copies in encrypted projects) and leave it (it precedes the store and is unavoidable for the tool's output, FR-824 P3). (b) Make the worker job's own folder removal (`worker-client.ts:867`) overwrite when `destroyingIn` holds for the job's project (all worker jobs; touches FR-825/FR-834 code). (c) Register a refresh's download with the existing source's metadata asset so that a destruction cuts it. **Recommend (a)**, with (b) as the mend if FR-826 is built.

**Q4. R4's reach.** (a) Every `makeWork` folder of the capture code (link capture, its transcription, `fetchMetadata`, the profile listing, snapshot and edit), as designed: one rule. (b) Only `captureOne`'s. **Recommend (a):** the profile listing's raw JSON is raw tool output too, and the cost is nil when no destruction runs.

**Q5. The one residual case** (a raw file that can be neither unlinked nor written, beside a stored source, outliving a destruction until the next writable open). (a) Accept and list it in the entry's closing note (no sentence). (b) Tell the person through the destruction's result (needs a new sentence and the owner's approval; the destruction would have to learn of capture folders). (c) Refuse the store when R3 leaves a raw file (changes an outcome; a new sentence). **Recommend (a).**

**Q6. Process.** The list entry says FULL; the change touches `destroy-jobs.ts` only by exporting an existing walk under a name. (a) FULL as listed. (b) Lighter, since the registry's behaviour does not change. **Recommend (a):** R3 removes files by walking a folder (a new way of choosing what to remove), which is the one way such a mend could touch a person's file.
