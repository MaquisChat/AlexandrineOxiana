# FR-848: a link capture's raw tool output. Design, smallest-change lens

Read at `.claude/worktrees/fr-837`, branch `fr-837-working-copies`, commit 908fe52. Nothing there was run or changed. All line numbers below come from my own reading of that commit. Paths are under `packages/library/src/` unless another root is named.

**In one paragraph.** After the source is stored, the capture already hands the files it just stored to `dropStoredCopies` (`capture/link-capture.ts:630`). The mend adds the downloader's raw info files and raw comment lists to that same call. The raw output then leaves the work folder at the moment the source first exists, which is the first moment a destruction could cover it. When a destruction is in progress in the project the raw files are overwritten, and otherwise they are unlinked. The helper, the registry, the sweeps, the worker and every sentence stay as they are. There is one product edit (one expression, plus two code comments), and seven new tests are written first.

---

## 1. What happens today

### 1.1 Who writes into `.tmp/capture-<uuid>/`

- **The folder is made** by `makeWork()` (`capture/link-capture.ts:346-366`): `.tmp/capture-<uuid>/`, mode 0700, with its name in `activeTemp`. Its `done()` (:361-364) is a plain `fsp.rm(work, {recursive, force})` with errors swallowed, after which the name leaves `activeTemp`.
- **The download job** is `download()` (:381-396), which is `worker.submit` of a `capture.download` with `output: work`. The worker client registers it with the destruction registry *without an input* (`worker-client.ts:570`: `job.type === "capture.download" ? {}`), so no destruction ever covers or ends it.
- **Where the worker writes.** The worker writes into its own `.tmp/worker-<id>/out/` (`worker-client.ts:682`, :726-729). The Python side (`services/media-worker/ao_worker/download.py`) works as follows:
  - yt-dlp is given `--write-info-json --write-subs --write-auto-subs --sub-langs all --write-thumbnail`, and `--write-comments` when `includeComments` is set (:406-450, comments :427-428).
  - `_split_comments` (:557-569) moves the comments out of each `*.info.json` into `<id>.comments.json`.
  - `_list_outputs` (:525-539) lists them as `meta.comments`. The info files go into `meta.infoJson`, and everything else goes into `meta.files` except names ending `.part/.ytdl/.temp/.tmp` or containing `.part-Frag`, which are left unlisted.
- **Publishing.** The client publishes every file of `out/` into the capture folder (`publish`, `worker-client.ts:1303-1321`).
  - **Plain project:** the files are moved by rename (:1311), so the raw files exist only in the capture folder.
  - **Encrypted project:** each file is copied through `encryptStream` with the project key (:1307-1308), so the capture folder holds **sealed** files. The plain originals stay in `worker-<id>/out/` until that job's `finally` removes them plainly (:867). This happens at the end of the download job, before anything is stored.
  - `result.encrypted = dataKey !== null` (:817).

### 1.2 The life of each file of one `captureOne` (`capture/link-capture.ts:475-680`)

| step | line | what happens to the files |
|---|---|---|
| t0 | :517 | `makeWork()`: the folder exists, empty. |
| t1 | :522 | Download. Published into the folder: media, thumbnail (`IMAGE_EXT`), captions (`CAPTION_EXT`), `<id>.info.json` (raw: request headers, cookies, signed URLs, the local `filepath`), and for a profile item with comments `<id>.comments.json` (raw comment list: authors, ids, avatars with signed URLs). **A single link capture never asks for comments**: `comments = !existing && !!item?.includeComments` (:522). Raw comment lists exist only for items of a profile capture (`capture/profile-capture.ts:950`, the item options). |
| t2 | :529 | Cancelled (a lock, a close): return; `done()`. |
| t3 | :532, :537 | `infoFiles` sorted; **`infoFiles[0]` is read for the last time** (`readJson` → `readAny` :310-328, which decrypts in memory for a sealed file). `infoFiles[1..]` are never read. |
| t4 | :539-540 | Stripped in memory. |
| t5 | :544-552 | Duplicate: return (`done()` at once). Refresh: `refresh()` (:399-411) writes and stores `refresh.platform-metadata.json`, then returns, and `done()` follows. |
| t6 | :579 | The stripped snapshot is written (`snapshot.platform-metadata.json`, sealed in an encrypted project :372-374). |
| t7 | :583-589 | For each raw comment list: **its last read** (:585), then the stripped list is written as `comments-<i>.platform-comments.json` (:587). |
| t8 | :610-611 | `stillAllowed` / cancelled: return; `done()`. |
| t9 | :612-628 | `createSourcePreAuthorized`: the governed, audited change under the transaction marker. It stores media, thumbnails, the stripped snapshot and the stripped comments as originals. **From here a destruction can cover the source.** |
| t10 | :630 | `dropStoredCopies(paths: inputs.map(f => f.path))`. The stored files leave the folder (overwritten if `destroyingIn(root, projectId)`, else unlinked). **The raw info files and raw comment lists are not in `inputs` and stay.** |
| t11 | :638-662 | Each caption is stored (`addDerivedAsset`, :640), then dropped (:658). A caption whose store fails stays. |
| t12 | :665-671 | The capture's own transcription (`runTranscription` :417-441). Its job is registered by the stored media (:428, :431), so FR-834 refuses or ends it. Its output goes to `work/transcript/`, which is stored and then dropped (:437-439). **This step lasts minutes for a long recording.** |
| t13 | :677-679 | `finally { done() }`: a plain recursive removal of everything left, **the raw info and comment files included**. |

### 1.3 The gap, step by step

1. The person destroys the captured source's originals during t12 (Governance, "Destroy raw data").
2. `destroyRawLocked` (`retention.ts:352-360`) plans, then calls `endJobsOn` (:422). This ends the capture's transcription job, and its `worker-<id>` is set aside and overwritten.
3. The destruction's change goes through, it writes the certificate, and it returns.
4. The capture folder is in no registry. `strayCopies` (`retention.ts:301-324`) looks only in `trash-*` folders, so the destruction does not see it.
5. Until t13 the raw `<id>.info.json` (and for a profile item `<id>.comments.json`) lie readable. In a plain project they are plain text. In an encrypted project they are sealed under the live key.
6. At t13 they are unlinked, not overwritten.

### 1.4 The other events

- **A crash anywhere from t0 to t13.** The folder is stale. The next open sweeps it (`repo/repo.ts:599`, `isStaleWorkDir` `tmp-registry.ts:24-26`, `removeStaleEntry` `destroy-jobs.ts:314-317`). The removal is plain because the name is not a set-aside name (`SET_ASIDE` :298). The worker client's own sweep (`worker-client.ts:1212-1222`) is the same. The sweep runs at open, before any destruction can run in that process.
- **A lock, in an encrypted project only.** The raw files are sealed. A lock while they are read gives `PROJECT_LOCKED` (`link-capture-locked.test.ts`, FR-700), and then `done()`. A lock after t9 makes t12 refuse or end, and then `done()`.
- **A failed capture before t9.** `done()`. Nothing was stored, so nothing can be destroyed: the rule of R896 2 does not apply.

### 1.5 Neighbours with raw output, read and left alone (§5)

- `fetchMetadata` (:682-698).
- The profile listing, snapshot and edit folders (`profile-capture.ts:990-1027`, :1097-1111, :1174-1188).
- `refresh()` (ruled not built, R906 6).

All of these are short-lived, and none holds an item's comment list.

---

## 2. The design

### 2.1 In words

At t10, hand the raw info files and raw comment lists to the call that is already there, beside the stored files. The helper treats them exactly as it treats a stored copy:

- only a regular file whose real path lies inside this capture's own folder under `.tmp`;
- overwritten through `shredPath` when any destruction is in progress in the project (Ruling A), falling back to a plain removal if the overwrite fails;
- otherwise unlinked;
- never thrown.

**Why after the store, and not "as soon as its stripped form is written" (the list entry's first option).**

- Nothing reads the raw files after t3 and t7, so removing them earlier would be safe. It would not shorten the gap that matters, though: a destruction cannot cover this source before t9.
- Every path that leaves between t7 and t9 (`POLICY_CHANGED`, `CANCELLED`, a store that throws) ends in `done()` within milliseconds, with nothing stored.
- Removing at t10 is a change to one existing line. It inherits the tested behaviour of that line: F2 (a failed removal fails nothing), C3 (overwrite under a destruction) and the 1g window ruled in R896 3. An earlier removal would be a second call site with its own tests.

**Why not the second option (register the capture folder with the registry, so that a destruction sets it aside and overwrites it).**

- The registry matches work to a destruction by asset id or input path (`covers`, `destroy-jobs.ts:92-96`). The capture's raw files belong to no asset, and before t9 to no source. That would need a new key (a source id, or a project) in a registry that has been through four reviews.
- `setAsideAndHold` moves the whole folder away under a capture that is still working: the captions still to be stored, and the transcript output being published into `work/transcript` (:431). Those steps would then fail, and the capture would answer in ways it does not today. That risks new outcomes and new words.
- Once the raw files are gone at t10, the folder that registration would protect holds nothing of the destroyed data (see 3.7).

**Better than both?** I considered removing everything in the folder except the captions still to be stored (a keep-list walk). It also catches files the capture never classifies, such as `.part`/`.ytdl` leftovers and thumbnails in an unknown format. I left it out: it removes files by exclusion, which is the shape of mistake the FR-837 reviews pressed hardest on, and none of those files is a superset of a destroyed original. It is listed as question Q2.

### 2.2 File by file

**`packages/library/src/capture/link-capture.ts`, `captureOne`**

- **:630, the one product edit.** The `paths` argument becomes the stored inputs' paths, then `infoFiles` (all of them, not only `[0]`), then `commentFiles`:

  `dropStoredCopies({ root, projectId, work, paths: [...inputs.map((f) => f.path), ...infoFiles, ...commentFiles] })`

  Both arrays are already in scope (:532, :583) and already hold paths under `work` (the client rewrites `meta` from `out/` to `work`, `worker-client.ts:816`).

  The call stays where it is, right after `createSourcePreAuthorized` returns and before the captions. So the order is: store (governed, audited, txn marker) → one `destroyingIn` check per file → overwrite-or-unlink of the stored copies and the raw files → captions → transcription → `done()`.
- **:519, code comment only.** "The raw tool output … stays in this folder" becomes "… stays in this folder until the source is stored (FR-848)".
- **:629, code comment only.** It also names the raw output whose stripped form was just stored.
- **Not touched:** `refresh` (:550), `done` (:361), `fetchMetadata`, `runTranscription`.

**`packages/library/src/stored-copies.ts`.** No code change. The `paths` field's doc line (:24) becomes "The files just stored, or the raw files whose stripped form was just stored", so that the helper's contract says what its callers hand it. Signature unchanged: `dropStoredCopies(c: StoredCopies): Promise<void>`.

**Not changed:** `destroy-jobs.ts`, `fs/shred.ts`, `worker-client.ts`, `retention.ts`, `profile-capture.ts`, `import/bulk/run.ts`, the Python worker, every user-facing sentence.

### 2.3 What an encrypted project needs

The list entry's premise needs a correction: in an encrypted project the raw output in `capture-<uuid>/` is **not** unsealed.

- `publish` seals every file with the project key (`worker-client.ts:1307-1308`). The capture decrypts only in memory (`readAny` :314-317). The test stand-in in `link-capture-locked.test.ts:47-53` writes it sealed for this reason.
- A sealed copy is still readable by the app while the project is unlocked, so the same removal applies. Overwriting sealed bytes during a destruction costs nothing new.
- **Plain raw output does exist in an encrypted project,** in one place: `worker-<id>/out/` of the download job, from the downloader's write until that job ends (`worker-client.ts:867`, a plain `rm`; or `holdPlace` at a lock, FR-825). That window closes before t9, so no destruction can cover it. It is of the class FR-826/FR-831 deal with (plain working copies in encrypted projects), not of FR-848. The design leaves it alone and asks Q4.
- **Nothing needs the key** to remove or overwrite a file. A lock between t9 and t10 does not stop the removal.

---

## 3. What each bad moment does

**3.1 A crash between steps.**

- **Before t9:** the folder is stale and swept plainly at the next open (`repo.ts:599`). Nothing was stored.
- **Inside t9:** the transaction marker rolls the store back or forward at the next open (R26). The folder is swept plainly at that same open, before any destruction can begin in the new process, so the raw files are unlinked before any destruction's change.
- **Between t9 and t10, or during t10** (a file half zeroed): the same sweep. If the crash came during a destruction of another source, that destruction did not return, and its own marker recovers it.
- **After t10:** the raw files are already gone. Only failed captions, unlisted partial files and the transcript output remain, as today.

**3.2 A lock** (encrypted project).

- **Before t9:** as today (`PROJECT_LOCKED` or `CANCELLED`, then `done()`).
- **After t9:** the removal at t10 needs no key and runs anyway. If the lock made the store throw, there is no t10, `done()` removes the folder, and nothing was stored.
- The files are sealed throughout.

**3.3 A destruction that begins before t10 (in progress at the `destroyingIn` check).** This one can only be of another source, or of this source in the milliseconds after t9. The raw files are overwritten over their full length (`shredPath`), then unlinked. If the overwrite fails, the file is unlinked plainly (`stored-copies.ts:39`).

**3.4 A destruction that begins between the check and the unlink.** The file is unlinked plainly, milliseconds after the check. This is the 1g window ruled in R896 3: the removal is not ordered before a destruction's return. From the screen it cannot matter, because the Governance screen destroys only files it listed before its dialog opened.

**3.5 A destruction that begins after t10.** This is the FR-848 case: during the captions or the transcription. The raw files were unlinked before the destruction's change went through, which R896 2 puts outside the rule. When the destruction returns, no raw file is in the folder. The destruction still ends the transcription through FR-834, unchanged.

**3.6 A removal or overwrite that fails** (EACCES, a file held open on Windows). The helper swallows the error (`stored-copies.ts:40`, :42-44). The capture answers as before (pinned by F2). The raw file stays until t13 `done()`, then until the next open's sweep if that fails too. This is the one case where a destruction could return while a raw copy is still on disk.

- It is bounded: by the end of the capture, then by the next open.
- It is not known to the destruction.
- It has the same shape FR-837 accepted for stored copies (R906 3, R910 3).

Q3 asks whether to accept it.

**3.7 What is left in the folder after t10, and why the design leaves it.**

- Captions not yet stored, or whose store failed. A failed one was never stored, so it is not a copy of a destroyed file.
- `work/transcript/`, until its store. It is derived output and is dropped once stored.
- Unlisted partial files (`.part`, `.ytdl`, `.temp`, `.tmp`, `.part-Frag`). yt-dlp removes these on success.
- Files of an unknown extension.

None of these holds the info JSON's or the comments' content.

**3.8 Two at once.**

- Two captures run in two folders (uuids). A profile runs its items one after another, one folder each (`profile-capture.ts:958`).
- Two destructions: `destroyingIn` is true while any destruction is registered in the project.
- A sweep against a live capture: the folder's name is in `activeTemp`, so it is skipped (`isStaleWorkDir`).
- A raw path handed in twice: the second `realpath` fails, and it is skipped.

**3.9 A person's file.** The raw paths come from the worker's `meta`. Even if a path pointed outside `work`, or through a link, the helper's real-path checks skip it (`stored-copies.ts:31-38`), and only regular files are touched. Test P1 pins this on this call site.

---

## 4. Tests first

One new file, `packages/library/src/capture/fr848-raw-output.test.ts`, with the same kit as `fr837-capture-copies.test.ts` (in-process tool worker, fake yt-dlp, the `fs/promises` `rm` hook, `heldTranscription`, `retentionSeams.betweenPlanAndChange`). The comment tests use the profile capture harness with `includeComments` (as `profile-capture.test.ts:572-592`).

The markers come from the fixtures:

- `fake-secret-cookie` and `sig=SECRET` are in `tests/fixtures/capture/youtube-video.info.json` and absent from the stripped snapshot.
- `FAKECOOKIE`, `Lovely!` and `commenter_one` are in the fake yt-dlp's profile items (`tests/fixtures/fake-tools/yt-dlp:79-86`).

Each test must be seen failing first at 908fe52, by assertion.

Two mend lines are named in the table: **L-info** is `...infoFiles` in the paths at :630, and **L-comm** is `...commentFiles` at :630.

| test | what it asserts | catches if removed |
|---|---|---|
| **R1.** A link capture held in its own transcription (plain project). | While held, `capture-<uuid>/` has no `aoTest00001.info.json`, and no file in it contains `fake-secret-cookie` or `sig=SECRET`. The stored `platform-metadata` original exists and does not contain `fake-secret-cookie` (the strip is unchanged). After release, outcome `created`, the folder gone. | L-info |
| **R2.** The same in an ENCRYPTED, unlocked project. | While held, no `aoTest00001.info.json` by name in the folder (sealed content cannot be searched). The stored snapshot, decrypted, has no `fake-secret-cookie`. After release, `created`. | L-info (on sealed files; proves the meta paths name the sealed copies) |
| **R3.** A profile capture of one post with comments, held at the removal of the post's own folder: the first `rm` of a `capture-*` folder after a source with a `platform-comments` asset exists. | At the hold: no `*.comments.json` and no `<postId>.info.json` in that folder. Then `destroyRaw` of all that post's originals (video, platform-metadata, platform-comments) returns a certificate. Then no file under `.tmp` (walked) contains `Lovely!`, `commenter_one` or `FAKECOOKIE`. | L-comm (and L-info for `FAKECOOKIE`) |
| **D1.** The FR-848 scenario. A link capture held in its transcription; `destroyRaw` of every original of the captured source. | It returns a certificate. Afterwards no file under `.tmp` is named `aoTest00001.info.json` or contains `fake-secret-cookie` / `sig=SECRET`. Released: outcome `created` (unchanged). | L-info |
| **O1.** A destruction of ANOTHER source in the project, planned and held before its change, from the moment the capture's `aoTest00001.info.json` is published (`publishSeams.afterFile`; a hard link to it taken outside the library at that moment). | With the capture held in its transcription: the hard link reads zeros over its full, unchanged length. Change released: certificate; capture `created`. | L-info (and Ruling A's overwrite for raw files) |
| **O2.** The same with no destruction anywhere. | While held, the name is gone from the folder, and the hard link still reads the raw bytes (contains `fake-secret-cookie`): unlinked, not overwritten. | a mutation that always overwrites (no blanket overwriting, Ruling A); L-info (name gone) |
| **P1.** A person's file is never touched. A worker wrapper whose `capture.download` result lists in `meta.infoJson`, beside the real info file: (a) a copy of the fixture info JSON in a person's folder outside the library, and (b) a symbolic link inside `work` leading to that person's file. | After the capture, the person's file is byte-identical with the same inode, size and modification time. The link alone may be gone. The capture answers as with the real worker. | the helper's real-path guards (`stored-copies.ts:33`, :36); a mend that bypasses the helper with a plain `rm` |

The builder's mutations, each run alone and restored:

1. L-info dropped: R1, R2, D1, O1, O2 fail.
2. L-comm dropped: R3 fails.
3. The call made `shredPath` always: O2 fails.
4. The call replaced by a plain `fsp.rm` loop over the raw paths: P1 fails.
5. Only `infoFiles[0]`: no new test catches this, because the fixtures write one info file. That is acceptable, and the builder should say so in the report.

---

## 5. What does not change

- **No user-facing sentence**, outcome code or note. A capture's answers are unchanged:
  - `created`, `needs-review`, `incomplete`, `duplicate`, `refreshed`, `failed` with the same codes;
  - "The source was saved, but …" and the other notes.

  Pinned by `capture/link-capture.test.ts` (70), `link-capture-locked.test.ts` (3), `profile-capture.test.ts` (69, including :572-592 comments stripped and stored), F2 in `fr837-capture-copies.test.ts` (a failed removal of any file in `capture-*` answers exactly as a working one; it now covers the raw removals too).
- **What is stored, and its bytes:** media, thumbnail, stripped snapshot, stripped comments, captions, transcript. Pinned by C1-C3, F2, and the link-capture and profile tests.
- **Leftovers:** the crash sweep removes stale `capture-*` folders plainly (`link-capture.test.ts` I3 :745-770; `repo/txn-temp-sweep*.test.ts`), and a set-aside folder is overwritten by the sweeps (`fr837-working-copies.test.ts` N1, S1-S5).
- **The destruction and its registry** (`destroy-jobs.ts`, `shred.ts`, `retention.ts`): `fr834-destroy-ends-jobs.test.ts`, `fr834-review-fix.test.ts`, `fr837-working-copies.test.ts`.
- **The helper's guards:** U1, H1-H3 (`fr837-working-copies.test.ts`).
- **Bulk Import's use of the same helper:** `import/bulk/fr837-bulk-copies.test.ts` (unchanged and unaffected).
- **The lock rules:** `fr825-worker-lock.test.ts`, `import/bulk/fr825-bulk-lock.test.ts`, `apps/library-service/src/fr825-service-lock.test.ts`.
- **Left alone on purpose:**
  - `refresh()` (R906 6);
  - `fetchMetadata` and the profile's listing, snapshot and edit folders (seconds, no comment lists);
  - `done()` staying a plain removal;
  - the plain `worker-<id>/out/` of an encrypted project's download job;
  - browser capture;
  - FR-849, FR-850, FR-851.

  No existing test is edited. If one must be, the builder stops and asks for a ruling.

---

## 6. Open questions for the coordinator

**Q1. When the raw files leave.**

- (a) Right after the store, in the existing call at :630 (this design).
- (b) Right after each stripped form is written (:579, :587), with a second call site.
- (c) Register the capture folder with the destruction registry.

**Recommended: (a).** It is the earliest moment that matters, it is one edit, and it inherits F2, C3 and the ruled 1g window. Option (b) adds a call site that closes no gap a destruction can meet. Option (c) changes the registry's matching and moves a folder away under a working capture.

**Q2. Files in the folder that the capture never classifies** (unlisted `.part`/`.ytdl` leftovers, an unknown thumbnail format).

- (a) Leave them to `done()` (this design).
- (b) After the store, remove everything except the captions still to be stored (a keep-list walk).
- (c) List as a new entry.

**Recommended: (a).** None of them holds the info JSON's or the comments' content. Removal by exclusion is the riskier shape.

**Q3. A raw file whose removal fails** (3.6): readable until the end of the capture, then until the next open, unknown to the destruction.

- (a) Accept, as FR-837 accepted it for stored copies.
- (b) Also make `done()` overwrite when `destroyingIn` holds.
- (c) List.

**Recommended: (a).** It needs an EACCES on a file in the app's own 0700 folder. Option (b) would overwrite gigabytes of media whenever any destruction runs in the project, to cover a case that has not been seen.

**Q4. The plain raw output in an encrypted project's download job folder** (`worker-<id>/out/` until the job's end, a plain removal; 2.3).

- (a) Leave it: it closes before anything is stored, so it is outside FR-848 and R896 2.
- (b) Add it to the FR-826/FR-831 list of plain working copies in encrypted projects.
- (c) Overwrite it at the job's end in encrypted projects.

**Recommended: (b).** Name it where plain copies in encrypted projects are tracked. Do not widen FR-848.

**Q5. The list entry's wording.** It says the raw output in `capture-<uuid>/` is unsealed, and that "the raw comment lists" come from a link capture.

- (a) Correct the entry when built: sealed in an encrypted project; comment lists only from items of a profile capture.
- (b) Leave it.

**Recommended: (a).**

**Q6. Process.** The list entry says FULL.

- (a) FULL as listed: adversarial review with mutations, then a second look.
- (b) Lighter, since it is one expression in a reviewed call.

**Recommended: (a).** The rulings say a change to what a destruction leaves behind gets the full process, and P1 is a person's-file guard that a reviewer should press.

No new sentence a person reads is needed by this design.
