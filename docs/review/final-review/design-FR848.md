# FR-848: a link capture's raw tool output. The design to build (judged from two)

Code read: `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, commit 908fe52. I ran nothing there and changed nothing there. Paths are under `packages/library/src/` unless another root is named. The two designs judged here are `design-FR848-small.md` (called SMALL below) and `design-FR848-worst.md` (called WORST below).

**The decision in one paragraph.** The raw tool output leaves the capture's work folder before the source is stored, through the helper FR-837 already reviewed (`dropStoredCopies`), in two calls inside `captureOne`. Call A removes every info file right after the one read of the raw info. Call B removes the raw comment lists, plus every downloaded file the capture does not classify, right after the stripped comments are written and before the recheck and the store. Under Ruling A each file is overwritten when a destruction is in progress in the project, and otherwise unlinked. The registry, the sweeps, `done()`, the worker and every sentence stay as they are. WORST is right about the moment (before the store, so that no destruction of the new source can exist while raw output is on disk), and its first removal (call A) is grafted. SMALL is right about the means: one reviewed helper, explicit lists of paths, no walk by exclusion, no change to `done()` or to `destroy-jobs.ts`. A third gap that neither design saw (downloaded files the capture never classifies, which are listed in `meta.files`) is closed by call B from a positive list.

---

## A. What happens today (verified)

### A.1 Who writes into `.tmp/capture-<uuid>/`, and how

- **The folder.** `makeWork()` (`capture/link-capture.ts:346-366`) makes `<root>/.tmp/capture-<uuid>` with mode 0700 and puts its name in `activeTemp`. Its `done()` (:361-364) is `fsp.rm(work, { recursive: true, force: true })` with errors swallowed, and only then does the name leave `activeTemp`. It never overwrites.
- **The download.** `download()` (:381-396) is `worker.submit` of a `capture.download` job with `output: work`. The job registers with the destruction registry without an input (`worker-client.ts:570`: `job.type === "capture.download" ? {}`). `covers` (`destroy-jobs.ts:92-96`) is therefore never true for it, and no destruction ever ends a download.
- **Where the worker writes.** The worker writes into `.tmp/worker-<id>/out/` (`worker-client.ts:682`, :726-729).
  - yt-dlp is called with `--write-info-json --write-subs --write-auto-subs --sub-langs all --write-thumbnail`, and with `--write-comments` when `includeComments` is set (`services/media-worker/ao_worker/download.py:406-450`; comments at :427-428).
  - `_split_comments` (:557-569) moves the comments out of each `*.info.json` into `<id>.comments.json`.
  - `_list_outputs` (:525-539) sorts the files into three lists:
    - `*.comments.json` goes into `comments`;
    - for yt-dlp only a name ending `.info.json` goes into `infoJson` (for gallery-dl, any `.json`);
    - **every other file goes into `files`**, except names ending `.part`, `.ytdl`, `.temp` or `.tmp`, names containing `.part-Frag`, and the archive file.
- **Publishing.** `publish` (`worker-client.ts:1303-1321`) walks every regular file of `out/` (`walkFiles` :1268-1276; links and other kinds are skipped) and puts each one at the same relative path under the capture folder.
  - In a plain project the file is renamed (:1311).
  - In an encrypted project it is copied through `encryptStream` with the project key (:1307-1308). The capture folder then holds **sealed** files, and the plain output stays in `worker-<id>/out/` until the job's `finally` removes it plainly (:867), or until a lock's `holdPlace` removes it (:687).
  - `meta` is rewritten from `out/` to the capture folder (:816), and `result.encrypted = dataKey !== null` (:817).
- **The capture's own writes.** `writeSnapshot` (:369-379; sealed in an encrypted project, :372-374) writes `snapshot.platform-metadata.json` (:579), `comments-<i>.platform-comments.json` (:587) and, on a refresh, `refresh.platform-metadata.json` (:402).
- **The capture's transcription.** It runs through `runTranscription` (:417-441), with its output in `work/transcript` (:432). The job is registered by the stored media (:428, :431), so FR-834 refuses it or ends it. A job a destruction ends unpublishes its output (`worker-client.ts:815`).

### A.2 The life of each file of one `captureOne` (:475-680)

| file | written | last read | removed today |
|---|---|---|---|
| `<id>.info.json` = `infoFiles[0]` (raw: request headers with cookies, signed media links, the local path) | publish, before :522 returns | :537 `readJson`, whole file into memory (`readAny` :310-328 decrypts in memory) | :678 `done()`, plain |
| `infoFiles[1..]` (gallery-dl writes one `.json` per image) | publish | never | :678, plain |
| `<id>.comments.json` (raw third-party comments: authors, ids, avatars with signed links). Only for a profile item with `includeComments`, because `comments = !existing && !!item?.includeComments` (:522); a single link never asks for comments | publish | :585 `readAny` | :678, plain |
| a file in `meta.files` whose extension is in none of `CAPTION_EXT`, `VIDEO_EXT`, `AUDIO_EXT`, `IMAGE_EXT` (:205-208). `json` is not in `CAPTION_EXT`, so for yt-dlp any `.json` other than `.info.json` lands here | publish | never (it falls through the loop :564-569; nothing after :569 uses `files`) | :678, plain |
| unlisted leftovers (`.part`, `.ytdl`, `.temp`, `.tmp`, `.part-Frag`) | publish | never | :678, plain |
| media and thumbnail (`inputs`) | publish | the store (:612) | :630 `dropStoredCopies` (FR-837) |
| stripped snapshot and stripped comments (`inputs`) | :579, :587 | the store (:612) | :630 |
| captions | publish | their store (:640) | :658 after a store that went through; one whose store fails stays to :678 |
| `transcript/*` | the transcription's publish | `storeTranscript` (:437) | :439 after a store that went through |
| `refresh.platform-metadata.json` | :402 | :403 | :678 (R906 6: not built, milliseconds) |

The early returns (:524-529 download failed or cancelled; :546 a duplicate found only now; :547-551 a refresh; :553 nothing saved; :610-611 rules changed or cancelled) all go straight to `done()`.

**The unclassified row is a gap neither design names.** With `--sub-langs all`, yt-dlp also fetches a live replay's chat as a "subtitle" written as `<id>.live_chat.json`. That is raw third-party chat: authors and messages. This is the downloader's documented behaviour, not something this repository shows. The file would go into `meta.files`, be classified as nothing, never be stored, and lie to `done()`. It is not a copy of a stored file, so it falls outside R896 2's rule in the strict sense, but it is the same kind of data as the comments. It is listed here because the mend closes it for one extra line.

### A.3 What a destruction does to these files today

`destroyRawLocked` runs inside the project's maintenance hold (`retention.ts:339`). It calls `beginDestruction` (:353; from this point `destroyingIn` is true for the project), then `coverPlan` (:407), then `endJobsOn` (:422; this ends the capture's transcription, whose input is covered), then the change, then `endDestruction` (:358). Nothing in `capture-<uuid>/` is registered.

FR-848's case runs like this:

1. A capture is in its transcription (minutes).
2. The person destroys the source's originals.
3. The transcription is ended, `transcribe()` turns the error into a note (:443-455), and the destruction returns with its certificate.
4. The raw info file (and for a profile item the raw comment list) is still in the folder.
5. `done()` then unlinks it without overwriting it.

The second look's SLC1 saw exactly this: `capture-<uuid>/aoTest00001.info.json` left behind, plain and encrypted (`task-FR837-second-look.md:127-129`).

### A.4 A crash, a lock, a failed capture

- **A crash.** The folder stays. The next writable open removes it plainly: `repo/repo.ts:599` calls `isStaleWorkDir` (`tmp-registry.ts:24-26`) and then `removeStaleEntry` (`destroy-jobs.ts:314-317`). A `capture-` name is not a set-aside name (`SET_ASIDE` :298), so nothing is overwritten. The worker client's sweep (`worker-client.ts:1212-1224`) does the same. A read-only open does not sweep, and it cannot destroy either.
- **A lock (encrypted projects only).** The capture folder holds sealed files. A lock as a file is read gives `ProjectLockedError` (:319), and `done()` follows. `link-capture-locked.test.ts` writes its stand-in info file sealed (:47-53) for this reason.
- **A failed capture.** Every failure goes through the `finally` to `done()`, plain.

### A.5 The encrypted project

The list entry calls the raw output "unsealed". **In the capture folder it is sealed** (`worker-client.ts:1307-1308`; `writeSnapshot` :372-374), and it is decrypted only in memory (:314-317). A sealed copy is still readable by anyone who holds the passphrase, because a destruction does not change the key. So R896 2's rule applies to these sealed copies exactly as it does to plain ones.

The plain raw output of an encrypted project exists only in `worker-<id>/out/`, from the downloader's write until the download job ends (a plain `rm` at :867, or `holdPlace` at a lock, :687). That is seconds, and it is over before `submit` returns. For a new post this is before any source exists. It belongs to the class of plain working copies in encrypted projects (FR-826/FR-831), not to FR-848.

### A.6 The two designs' claims, checked

Every file:line claim below was checked against the code. True unless marked otherwise.

**SMALL.**
- True: `makeWork`/`done` :346-366; `worker-client.ts:570`; publish :1303-1321, :1307-1308, :1311, :867, :816-817; the table t0-t13 (:517, :522, :529, :532, :537, :544-552, :579, :583-589, :610-611, :612-628, :630, :638-662, :665-671, :677-679); `stored-copies.ts:31-44`; `repo.ts:599`; `tmp-registry.ts:24-26`; `SET_ASIDE` :298; that a single link never asks for comments (:522); the fixture markers (`youtube-video.info.json` contains `fake-secret-cookie`/`sig=SECRET`; `fake-tools/yt-dlp:79-86` contains `FAKECOOKIE`, `commenter_one`, `Lovely!`).
- Incomplete: section 3.7 ("Files of an unknown extension … None of these holds the info JSON's or the comments' content"). That is true of the info JSON, but a yt-dlp `.json` that is not `.info.json` goes into `meta.files` (`download.py:537-538`) and can be raw third-party chat (A.2).

**WORST.**
- True: the same lines, plus `walkFiles`, `rewritePaths` :1329-1340, `holdPlace` :687, `overwriteEach` :320-337, `openForOverwrite`/`overwriteThrough` (`fs/shred.ts:19-36`), `setAsideAndHold` :278-294, and `retention.ts:353`, :407, :422, :358.
- Inaccurate: 2.1 point 5 says "`destroyAside` waits for the work's end (`j.done`)". After a change that went through, `endDestruction` waits **at most one more bound** for jobs still running, and then overwrites and removes what they set aside "ended or not" (`destroy-jobs.ts:250-254`). For a registered capture folder this would be worse than WORST says: the folder would be shredded under a capture still storing its captions. That is one more reason against the second option (B.3).

---

## B. The attacks and their outcomes

"Succeeds" means the sequence ends in a forbidden state. "Fails" means the design holds.

### B.1 Attacks on SMALL (raw files added to the existing call at :630, after the store)

| # | sequence | outcome |
|---|---|---|
| S1 | **A refresh of an existing source while that source's metadata is being destroyed.** The download (not cut, :570) runs, then the raw info is read (:537). `refresh()` calls `addOriginalAsset` (:403), which meets the destruction. The destruction returns, the refresh stores, and `done()` unlinks the raw info plainly. SMALL's call at :630 is not on this path. | **Succeeds, narrowly.** A fresh raw info of a post whose stored metadata was just destroyed lies readable from the destruction's return to `done()` (milliseconds to the refresh's store), and is unlinked, not overwritten. Bounded. The same shape as R906 6's accepted refresh file. Closed by call A in the final design. |
| S2 | **A crash in the 1g window (after the store's commit, before :630) while a destruction of the new source is in progress.** | **Fails in practice.** From the screen a destruction cannot name a source created milliseconds earlier (R896 3). If it happened anyway, the next writable open sweeps the raw files plainly. Under the final design no raw file exists after the store at all. |
| S3 | **A live replay** (or any yt-dlp `.json` that is not `.info.json`). It is listed in `meta.files`, never classified, and left by SMALL to `done()`. A destruction during the transcription returns. | **Succeeds against the spirit, not the letter.** Raw third-party chat lies for the minutes of the transcription and is then unlinked plainly. It was never stored, so it is not "a copy of a destroyed file". Closed by call B's `others` list. |
| S4 | **The unlink fails** (EACCES, or EBUSY on Windows), no destruction at that moment. A destruction starts later and returns. | **Succeeds, known and bounded.** The file is readable until `done()`, then until the next writable open's sweep. The same class FR-837 accepted for stored copies (R906 3, ruling 1f). The final design shares this case and lists it (I.1). |
| S5 | **A person's file named in `meta.infoJson`/`meta.comments`**, or a link in `work` leading to it. | **Fails.** The helper uses realpath, `within(work, real)` and `lstat().isFile()` (`stored-copies.ts:31-38`). |
| S6 | **A file removed while something still reads it.** | **Fails.** The info file is read whole at :537 and the comment lists whole at :585, both long before :630. |
| S7 | **R26.** | **Fails.** The store is unchanged. Removals under `.tmp` are not library changes (R896 3). |

### B.2 Attacks on WORST (R1 after the read, an exclusion walk R3 before the store, `zeroIfLeft`, and `done()` overwriting under a destruction)

| # | sequence | outcome |
|---|---|---|
| W1 | **A hard link to a person's file inside `capture-<uuid>/`** (made by another program of the same user; the app never makes one: there is no `link()` on the store's path, `grep` shows only `backup.ts:1087` and `reconnect.ts:1364`). A destruction of another source is in progress. R3's walk takes every regular file not kept, and `removeOne` shreds it. | **Succeeds in principle, the same as everywhere.** The shared inode is zeroed, and that is the person's file. Through `dropStoredCopies` the same is true only for a path the worker named. The walk widens this to **anything in the folder**. R906 6 accepted the hard-link case because nothing in the app makes one. It stays accepted, but the walk is a wider door than needed. |
| W2 | **`zeroIfLeft` on Windows: the unlink fails with EBUSY because another program has the file open** (an indexer, an antivirus, or the person's own viewer). `openForOverwrite` then writes zeros into a file another program is reading. | **Succeeds in widening only.** It is not the person's own file, and nothing of the app reads it. But it adds one more open-by-name-then-write, which is FR-851's class, for a case FR-837 already accepted. Not grafted. |
| W3 | **R4: `done()` overwrites the whole folder when any destruction is in progress in the project.** A capture whose store failed (a lock, or ENOSPC on a caption) still holds gigabytes of media, and a destruction of an unrelated source runs. | **Fails as an attack** (nothing forbidden happens), but it costs a full overwrite of media that was never stored. It also widens the change into `CaptureCore.makeWork`, `profile-capture.ts` and `transcribeSource`. It is not needed for FR-848, because no raw output reaches `done()` except through S4. Not grafted (question I.2). |
| W4 | **The refactor of `removeStaleEntry` into an exported `overwriteAndRemove`.** | **Fails** (the behaviour is the same, pinned by S1-S5 of `fr837-working-copies.test.ts`). It adds review surface to the module FR-851 will harden, for no gain once R4 is dropped. Not grafted. |
| W5 | **R3 removes a file the store reads.** `keep` = `inputs[].path` plus `captions`, compared by realpath, and the store reads only `inputs`. | **Fails.** One edge: a published file whose name equals a name the capture writes (`snapshot.platform-metadata.json`, `comments-<i>.platform-comments.json`). `writeSnapshot` overwrites it at :579/:587, so it becomes an input and is kept. Safe in WORST. In the final design's positive list the same edge needs an explicit exclusion (C.2, step 3). |
| W6 | **The order of R1 and R3 before the store, under a crash, a lock or two captures.** | **Fails.** Before the store no source exists. A lock does not stop an unlink. Each walk is limited to its own real folder. This is WORST's best idea and it is grafted. |
| W7 | **Its test harness: "held at the store" through `vi.mock("../repo/repo.js")`.** | Not an attack on the product. Mocking the repository module beneath a whole capture is fragile. The final design pins the order through the existing `rm` hook instead (E, T1). |

### B.3 The list entry's second option (register the folder), attacked

- A capture's folder has no covered input until after its store, and `covers` matches only an asset or an input path (:92-96). A new kind of key would be needed.
- `setAsideAndHold` puts an empty file at the folder's name. The capture's later steps (`addDerivedAsset` of captions from `work/…`, the transcription's publish into `work/transcript`) then fail, which brings new outcomes and new notes.
- After a change that went through, `endDestruction` overwrites what was set aside after **at most one bound**, whether the work has ended or not (:253-254). That is a removal while something still reads it (the captions still to be stored), which is forbidden.

**Rejected.**

---

## C. The final design

### C.1 In words

Inside `captureOne`, and only there:

1. **Call A.** Right after the raw info has been read (:537), every info file of the download leaves the folder: all of `infoFiles`, read or not. This comes before the duplicate check, the refresh and the nothing-saved return, so the raw info of an existing post (S1) goes too.
2. **Call B.** Right after the comments loop (:589), and before `provenance`, the recheck (:610) and the store (:612), two groups leave the folder:
   - every raw comment list;
   - every file the worker listed in `meta.files` that the classification loop put in none of media, thumbnails or captions (`others`).

   Any path that is also one of `inputs` or `captions` is excluded from this call.
3. **The helper and the rule are unchanged.** Both calls go through `dropStoredCopies`, unchanged. It touches only a regular file whose real path is inside this capture's own folder under `.tmp`. It overwrites through `shredPath` when `destroyingIn(root, projectId)` holds at that file's moment (Ruling A, R904 2), and falls back to a plain removal if the overwrite fails. Otherwise it unlinks. It never throws.
4. **What this guarantees.** Both calls are awaited before `createSourcePreAuthorized`. So when the new source first exists, and therefore when a destruction can first name it, no raw output is in the folder, except a file whose removal failed (D.6).
5. **What does not change.** The registry, the sweeps, `done()`, the worker, the profile capture's own folders and every sentence. Removals under `.tmp` are not library changes: there is no audit entry and no transaction marker, as for FR-837 (R896 3). The store itself is unchanged and stays governed, audited and crash-safe (R26).

**For an encrypted project.** Nothing extra in the capture folder: the files are sealed, the removal and the overwrite need no key, and a lock does not stop them. The plain copy in `worker-<id>/out/` is outside FR-848 (A.5) and is put to the coordinator (I.3).

### C.2 File by file

**`packages/library/src/capture/link-capture.ts`, `captureOne`** (the only product change)

1. **After :537** (`const raw = …`), before :538: call A, `await dropStoredCopies({ root, projectId, work, paths: infoFiles })`. Code comment: FR-848, the raw info has been read for the last time (into memory), and it leaves now. It is not guarded by `raw`: an unreadable info file goes too.
2. **:560-569.** Beside `const captions: string[] = []` (:562), add `const others: string[] = []`. In the loop add a final `else others.push(f)` after the `IMAGE_EXT` branch (:568). `others` is built from the same single classification, so a later change to the extension sets moves a file between "stored" and "removed" in one place.
3. **After :589** (the end of the comments loop), before :590: call B.
   - Make `keep` = a `Set` of `resolve(p)` for each `inputs[].path` and each `captions` entry.
   - Then `await dropStoredCopies({ root, projectId, work, paths: [...commentFiles, ...others].filter((p) => !keep.has(resolve(p))) })`.
   - Code comment: FR-848, the raw comment lists (their stripped forms are written) and the downloaded files nothing stores leave before the source exists. A path that is also an input or a caption is never handed in.
4. **:519, code comment only.** "The raw tool output … stays in this folder" becomes "… stays in this folder until its stripped form is made (FR-848)".
5. **Not touched:** :630, :658, :439 (FR-837's removals after each store), `refresh` (:399-411), `done` (:361-364), `fetchMetadata` (:682-698), `runTranscription`, `transcribeSource`.

**`packages/library/src/stored-copies.ts`** (no code change)

- The doc line of `paths` (:24) becomes: "The files just stored, or a capture's raw tool output once its last read is done (FR-848)."
- One sentence in the module comment names FR-848's use.
- The signature stays `dropStoredCopies(c: StoredCopies): Promise<void>`.

**Not changed:** `destroy-jobs.ts`, `fs/shred.ts`, `worker-client.ts`, `retention.ts`, `profile-capture.ts`, `import/bulk/run.ts`, the Python worker, the screens, every sentence a person sees.

**The order of one capture after the mend:** download returns → cancelled check → raw info read → **A** → strip → duplicate check, refresh or nothing-saved returns → draft and verify → classify (media, thumbs, captions, **others**) → write the stripped snapshot → for each comment list, read it raw and write it stripped → **B** → provenance → recheck → cancelled check → store (governed, audited, under the transaction marker) → FR-837's drop of the inputs → captions stored, each dropped → transcription, its output dropped → `done()`.

---

## D. What each bad moment does under the final design

**D.1 A crash.**

| when | what is in the folder | does a source exist? | what happens |
|---|---|---|---|
| before A | all raw output | no | swept plainly at the next writable open; no destruction of this content can have returned |
| between A and B | raw comments and `others`, media, stripped snapshot | no | the same |
| inside A or B (a file half zeroed) | the same | no | the same |
| between B and the store's commit | inputs and captions only | no, or the transaction marker rolls the store back or forward (R26) | swept plainly; these are FR-837's class (R896 5) |
| after the store | no raw output | yes | as FR-837 |

**D.2 A lock (encrypted projects).**
- A lock during the read at :537 or :585 ends the capture `PROJECT_LOCKED` as today, before A or B, and `done()` removes the sealed files.
- A lock during A or B: unlinks and overwrites need no key, so they finish.
- A lock after B: the store refuses or the cancelled check ends the capture, as today, and no raw file is left.

**D.3 A destruction in progress at a file's check** (of another source, or of an existing post on the refresh path). The file is overwritten over its full length, then unlinked. If the overwrite fails, it is unlinked plainly.

**D.4 A destruction registered just after a check said "not destroying".** The file is unlinked, not overwritten, before that destruction's change goes through. That is outside R896 2's rule (the class of every earlier working copy).

**D.5 A destruction after B** (during the captions or the transcription: FR-848's case). No raw output is left. The transcription is ended by FR-834, as today. When the destruction returns, `.tmp` holds no raw info, raw comments or unclassified file of that capture.

**D.6 A removal that fails** (EACCES, or EBUSY on Windows), possibly with its overwrite failing too. The helper swallows the error, and the capture answers as before (F2). The file stays until `done()` (minutes when the capture transcribes), then until the next writable open. This is the one way a destruction can return while raw output of its source is readable. It is **known** (this design and the list entry's closing note) and **bounded** (the end of the capture, then the next open). The person is not told, because that would need a new sentence (I.1).

**D.7 Early returns after A and before B** (a duplicate found only now, at :546; nothing saved, at :553). Raw comment lists, if any were downloaded, go at `done()` within the same few steps (milliseconds), plainly. This is R906 6's accepted class.

**D.8 Two at once.** Two captures use two `capture-<uuid>` folders, and each call checks `within(work, real)` against its own folder. A profile runs each item in its own folder through `captureItem` (`profile-capture.ts:958`). Two destructions: one is enough for `destroyingIn`. A sweep against a live capture skips it (`activeTemp`).

**D.9 A link where a file was, or a person's file under a removed name.** Only paths the worker listed are handed in, and the helper resolves each one. A path outside `work`, or one that leads out through a link, is skipped, and only a regular file is touched. A planted symbolic link inside `work` is resolved and skipped if its target is outside. A link swapped in between the check and the open by another program is FR-851's accepted residual (R910 4), not widened here.

**D.10 A name collision.** If the worker listed a file whose name equals `snapshot.platform-metadata.json` or `comments-<i>.platform-comments.json`, the capture overwrites it at :579/:587 and stores it. Call B excludes every input and caption path, so the file the store reads is never removed.

---

## E. Tests first

One new file, `packages/library/src/capture/fr848-raw-output.test.ts`. It uses the kit of `fr837-capture-copies.test.ts`: the in-process stand-in worker with the fake downloader; the `node:fs/promises` `rm` hook (`fsHooks.beforeRm`); `heldTranscription`; `gate`; `retentionSeams.betweenPlanAndChange`; and `publishSeams.afterFile` for hard links taken into a folder outside the library.

- Comments come from a profile item with `includeComments`, as in `profile-capture.test.ts`'s comments test.
- The markers are `fake-secret-cookie` and `sig=SECRET` (the info fixture), and `FAKECOOKIE`, `commenter_one` and `Lovely!` (the fake yt-dlp's profile items).
- Every test is seen failing at 908fe52 by assertion before the product change.

The mend lines named below:
- **L-A**: call A after :537.
- **L-B-c**: `commentFiles` in call B.
- **L-B-o**: `others` (the `else` branch and its use in B).
- **L-B-x**: the exclusion of input and caption paths in B.
- **L-order**: A and B placed before the store.

| test | exact assertion | catches |
|---|---|---|
| **T1.** Plain link, capture held in its transcription; the `rm` hook records, at the removal of `aoTest00001.info.json`, whether the project already has a source for post `aoTest00001` (the lookup `findExisting` uses) | the hook fired for that file, and at that moment no source existed. While held: no `*.info.json` in `capture-<uuid>/`, and no file in it contains `fake-secret-cookie` or `sig=SECRET`. After release: outcome `created`; the stored platform-metadata original contains the fixture's title and not `fake-secret-cookie` | L-A; L-order (moving the removal after the store makes "no source existed" false); a removal before the read (the title would be missing) |
| **T2.** T1 in an ENCRYPTED, unlocked project | the same assertions, by name only (sealed bytes are not searched); the stored snapshot decrypts and holds the title | L-A on sealed files (the meta paths name the sealed copies) |
| **T3.** Profile run of one item with comments, held in the item's transcription; the hook records the source check at the removal of `<postId>.comments.json` | at that moment no source for the post existed, and `comments-0.platform-comments.json` already existed. While held: no `*.comments.json` and no `*.info.json` in the item's folder. Then `destroyRaw` of all the post's originals returns a certificate, and no file under `.tmp` (walked) contains `Lovely!`, `commenter_one` or `FAKECOOKIE`. After release: the outcome and the stored `platform-comments` original are as in the existing comments test | L-B-c; L-order; a removal of the comments before their read (the stored comments original would be missing) |
| **T4.** The FR-848 scenario: plain link, held in its transcription, `destroyRaw` of every original of the captured source | a certificate. Before release: no file under `.tmp` is named `*.info.json` or contains `fake-secret-cookie` or `sig=SECRET`. After release: outcome `created` as today | L-A |
| **T5.** A destruction of ANOTHER source of the project planned and held before its change; then a plain link capture; hard links to the info file taken at `publishSeams.afterFile` | once the info file's name has gone from the folder (the `rm` hook resolves), the hard link reads zeros over its full, unchanged length. Destruction released: certificate. Capture: `created` | Ruling A on call A (an always-unlink leaves the bytes) |
| **T6.** T5 with no destruction anywhere | once the name is gone, the hard link still reads the raw bytes (contains `fake-secret-cookie`) | a mutation that always overwrites (no blanket overwriting, R896 3) |
| **T7.** A worker wrapper adds `aoTest00001.live_chat.json` (content holds `chat_author_x`) into the published folder and into `meta.files`; capture held in its transcription | while held: no such name in the folder, and no file under `.tmp` contains `chat_author_x`. After release: the stored assets' kinds and count equal those of the same run without the wrapper; the captions are stored (Ruling B unchanged) | L-B-o; an `others` that took in captions (caption missing) |
| **T8.** A wrapper whose result lists in `meta.infoJson`, `meta.comments` and `meta.files` (unknown extension) (a) a file in a person's folder outside the library and (b) a symbolic link inside the work folder leading to that file; run once with no destruction and once with a destruction of another source held | in both runs the person's file is byte-identical, with the same inode, size and modification time. The capture answers as with the real worker | the helper's guards on both new calls (a plain `fsp.rm` loop replacing either call fails it) |
| **T9.** A wrapper lists in `meta.files` a published file named `snapshot.platform-metadata.json` (bytes `NOT-STRIPPED`) | the source is created; its platform-metadata original is the stripped snapshot (it contains the fixture's title, not `NOT-STRIPPED`); the store did not fail | L-B-x (without it B would remove the file the store reads, and the store would fail) |
| **T10.** Refresh of an existing source (`refreshIfExists`) with a destruction of another source held, hard link to the new info file | once the name is gone, the hard link reads zeros over its full length; the outcome is `refreshed` | L-A placed before the existing-source branch (folding A into B leaves this file to `done()`) |
| **T11.** A wrapper adds a second info file `aoTest00001.extra.info.json` (sorted after the first) to `meta.infoJson` | while held: neither info file is in the folder | A taking only `infoFiles[0]` |
| **T12.** Every `rm` of a file whose name ends `.info.json` or `.comments.json` inside `capture-*` fails (EACCES from the hook), no destruction | the capture's outcome, notes and stored kinds and hashes equal those of a run where removals work; no unhandled rejection; after `done()` (not hooked) no `capture-*` folder remains | that a failing removal in A or B never throws out of the capture (ruling 1f) |
| **T13.** ENCRYPTED: the project is locked from the `rm` hook at the removal of the info file | the info name is gone afterwards (the removal needs no key); the capture's promise settles (no hang, no unhandled rejection); no `capture-*` folder remains afterwards | A's independence from the key; no new hang at a lock |

---

## F. Mutations a reviewer should try (each alone, restored)

1. Remove call A → T1, T2, T4, T5, T10, T11 fail. (T3's `FAKECOOKIE` comes from the info file, so T3 also fails.)
2. Remove `commentFiles` from B → T3 fails.
3. Remove the `else others.push(f)` branch → T7 fails.
4. Remove the input and caption exclusion in B → T9 fails.
5. Move A and B after the store (SMALL's placement, at :630) → T1 and T3 fail ("no source existed").
6. Fold A into B (one call after :589) → T10 fails.
7. Call A with `[infoFiles[0]]` → T11 fails.
8. Move call A above :537 (before the read) → T1 fails (the title is missing from the stored snapshot).
9. Remove comments in call A (before their read) → T3 fails (no stored comments original).
10. Replace either call by a plain `fsp.rm` loop → T8 fails (and T5 for A).
11. Make the helper always `shredPath` → T6 fails. Make it never shred → T5 and T10 fail.
12. Let a removal error escape the helper → T12 fails (and F2 of `fr837-capture-copies.test.ts`).

---

## G. What does not change, and the tests that pin it

- **Every outcome, code and note of a capture.** `created`, `needs-review`, `incomplete`, `duplicate`, `refreshed`, `failed` with the same codes; "The source was saved, but …". Pinned by `capture/link-capture.test.ts`, `capture/link-capture-locked.test.ts` (a lock at the info read still gives `PROJECT_LOCKED`; a missing info file still gives "nothing was saved"), `capture/profile-capture.test.ts` (comments stripped and stored), and F2 in `capture/fr837-capture-copies.test.ts`.
- **What is stored, byte for byte:** media, thumbnail, stripped snapshot, stripped comments, captions, transcript. Pinned by C1-C3 and F2, T7 and T9, and the link and profile tests.
- **FR-837's removals after each store** (:630, :658, :439) and the helper's guards. Pinned by U1, H1-H3, D1 and the others in `fr837-working-copies.test.ts`; C1-C3 and F2.
- **Bulk Import's use of the same helper.** Pinned by `import/bulk/fr837-bulk-copies.test.ts`.
- **The sweeps.** A `capture-` leftover is removed plainly, and a set-aside folder is overwritten. Pinned by `link-capture.test.ts` I3, `repo/txn-temp-sweep*.test.ts`, and S1-S5 of `fr837-working-copies.test.ts`.
- **The destruction and its registry.** Pinned by `fr834-destroy-ends-jobs.test.ts`, `fr834-review-fix.test.ts`, `fr825-worker-lock.test.ts`, `import/bulk/fr825-bulk-lock.test.ts`, `apps/library-service/src/fr825-service-lock.test.ts`.
- **Left alone on purpose:**
  - `done()` stays a plain removal;
  - `refresh.platform-metadata.json` (R906 6);
  - `fetchMetadata` and the profile listing, snapshot and edit folders (seconds; no comment lists);
  - unlisted `.part`/`.ytdl` leftovers;
  - the plain `worker-<id>/out/` of an encrypted download;
  - browser capture;
  - FR-849, FR-850, FR-851.
- **No existing test is edited.** If one must be, the builder stops and asks for a ruling.

---

## H. Size and words

**Small.**
- `link-capture.ts`: about 8 product lines (one array, one `else` branch, a `keep` set, two awaited calls) and three comment lines.
- `stored-copies.ts`: two comment lines.
- Tests: one new file of 13 tests.

**No sentence a person sees is added or changed.** A note in the list entry (not shown in the app) should correct "unsealed" and name the unclassified files (I.4).

---

## I. Questions for the coordinator

**I.1 The residual case D.6** (a raw file that cannot be unlinked outlives a destruction until the end of the capture, then until the next open; the destruction does not know).
- (a) Accept it and name it in the entry's closing note, as FR-837 accepted it for stored copies.
- (b) Tell the person through the destruction's result. This needs a new sentence and the owner's approval, and the destruction would have to learn about capture folders.
- (c) Zero the file in place when its unlink fails (WORST's `zeroIfLeft`).

**Recommended: (a).** It needs a failing unlink in the app's own 0700 folder. Option (c) adds an open-by-name-then-write (FR-851's class) and can write into a file another program holds open.

**I.2 `done()` overwriting the folder when a destruction is in progress** (WORST's R4).
- (a) Not built: no raw output reaches `done()` except in D.6 and D.7's milliseconds.
- (b) Built for `captureOne` only.
- (c) Built for every capture work folder.
- (d) Listed as its own entry.

**Recommended: (a).** It does not serve FR-848's rule, and it widens the change into `CaptureCore`, the profile capture and `transcribeSource`.

**I.3 The plain raw output in an encrypted project's `worker-<id>/out/`** (seconds, removed plainly when the download job ends or at a lock; before any source exists for a new post).
- (a) Add it to FR-826's list of plain working copies in encrypted projects and leave FR-848 as it is.
- (b) Make the job folder's removal (`worker-client.ts:867`) overwrite when `destroyingIn` holds. This affects every worker job and FR-825/FR-834 code.
- (c) Leave it unlisted.

**Recommended: (a).**

**I.4 The list entry's wording when built.**
- (a) Correct it: the raw output in the capture folder is sealed in an encrypted project; raw comment lists come only from profile items; the mend also removes downloaded files that nothing stores (such as a live replay's chat).
- (b) Leave it.

**Recommended: (a).**

**I.5 Process.**
- (a) FULL as listed: adversarial review with mutations, then a second look. The new calls hand a person-reachable list (the worker's `meta`) to a removal.
- (b) Lighter.

**Recommended: (a).**

**I.6 Unlisted leftovers** (`.part`, `.ytdl`, `.temp`, `.tmp`, `.part-Frag`; not in any `meta` list).
- (a) Leave them to `done()`: they are pieces of media, never stored, and never raw metadata.
- (b) Remove them with a walk of the folder (WORST's R3).

**Recommended: (a).** A walk removes by exclusion and widens W1. A positive list from the worker is enough for every raw file the worker names.
