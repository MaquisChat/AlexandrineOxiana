# Making comments of videos saved earlier searchable (decision D b)

Design paper, 25 December 2026 UTC. It takes the place of the paper of 16 December, which is lost (R1166). Nothing of it is built.

Made by reading; no test, build or app was run. The code is `af85a1f8`, and line numbers are from there. It was compared with `wip/r1166-join` at `bf87010e`, from which new work starts (R1167); below it is called “the new line”. What is worked out or only likely says **estimate** or **inferred**. Records are below `docs/`. Short forms: `library/` = `packages/library/src/`, `core/` = `packages/core/src/`, `ui/` = `packages/ui/src/`, `shared/` = `packages/shared/src/api/`, `service/` = `apps/library-service/src/`.

Sections 1, 2, 5 and 6 are for the owner. The others are for the people who build it.

## 1. In short

1. Some videos were saved with their comments before the search could read comments. You can open and read those comments today, but the search does not find their words.
2. So far only reels and videos from Instagram can have saved comments, and of each only the first part. Whole channels of YouTube and TikTok brought in no posts until now (FR-1006, being repaired). So probably few videos are meant.
3. The Library screen gets a second button beside “Make saved pages searchable”, shown only while the open project has such videos.
4. One press goes through them one after the other. The app checks each comments file and notes in the video's record that its comments may be searched. Then the search reads the words.
5. The comments files are never changed. The names shown beside the comments stay out of the search. Names that people wrote inside a comment are another matter: question 1.
6. A press is remembered: after a restart, after a rebuild of the search, and in every later backup. No button takes it back. A lock or a close stops the work, and another press does the videos left.
7. In an encrypted project every later unlock takes a little longer, because the comments are read again each time. How much is measured before you are asked about the button.
8. A video with more than about 12,000 comments stays out of the search, with or without a press. We expect this only with YouTube videos, and a line on the screen says it.
9. Most of it can be built now. The button and its words wait for the owner.

## 2. What the owner has already decided

| Date | Exact words | Place |
|---|---|---|
| 8 December, D | “Comments of videos saved before this build: when do they become searchable?: (b) Only after you press a button, as for saved pages.” | `review/owner-answers-2026-12-08.md:52` |
| 8 December, C | “How are commenters' names treated?: (a) Names are never searchable. They are shown, except in a project whose rules replace names: there they read “Commenter 1”, “Commenter 2”…” | the same file, `:51` |
| 8 December | To the words of the button for pages (N7 to N14) and of the saved comments (N15 to N23): “These are fine” | the same file, `:40-41`; texts in `review/test-build-27.md`, R5 and R6. N9 was replaced on 12 December (R1042) |

So these are not asked again: that there is a button, that the names shown with comments stay out of the search, and the words of the button for pages.

The ruling that follows from D is R1044 (4), `handoff/LEDGER.md:4515`: “Require explicit opt-in for previously saved videos and retain that permission across rebuild, restart and unlock without rewriting original files. The control needs an approved label.” The label was asked on 16 December (R1087) and is not answered yet. (R1090 calls this “decision 41 b”. That is a slip: 41 is the default legal basis.)

**Two things in the library do change.** The question of 8 December said “nothing in the library itself changes” (`review/test-build-27.md:282`). But a press has to outlive the search index, which is thrown away and built again at times. So the app writes a note into each video's record and one line per video into the audit log. The comments stay as they are, byte for byte. Question 2 tells the owner.

## 3. What happens today

**Who meets it.** Everyone who saved an Instagram profile with “Include comments” ticked in Build 30, in `main` or in anything older. Those versions save comments (since `dcef9ca6`, 10 November) but do not know the comment search (`c3975f78`, 12 December UTC). Of the three Mac builds that can be downloaded, only preview #46 (`6b91374d`) has it (checked with git). No screen says that these comments are missing from the search.

**Why only Instagram, and why the files are small.** Comments are saved only when a whole profile is saved. With the real video downloader a YouTube channel, a playlist and a TikTok profile bring in no posts, in any build so far (FR-1006; `library/capture/profile-snapshot.ts:108-152`). On Instagram only reels and videos go to that downloader, never picture posts (`core/capture/platforms.ts:196-211`, `library/capture/link-capture.ts:216-220`). It takes the first page of the comments and no answers to them (FR-840): some tens of comments (**estimate**). Once FR-1006 is repaired, YouTube videos come in with all their comments and the answers. Those are searchable by themselves and need no press.

**Most of these projects are encrypted** (inferred from the rules). A project without encryption can save comments only if its rules do not replace names, and by default they do (`library/capture/profile-capture.ts:460-463`, `library/repo/mutate.ts:424-431`, FR-860). So what happens at an unlock is the main case.

**How comments are saved and searched:**

- They are fetched when a profile is saved with that box ticked (`ui/screens/Capture.tsx:1469-1474`), by the checks that repeat such a run (`service/profile-checks.ts:149`, `library/repo/schedules.ts:231`) and by the command-line tool (`apps/cli/src/commands/capture.ts:113`). For a post that is already saved they are not fetched again (`library/capture/link-capture.ts:540`), so saving a video again does not help.
- They lie in a file of their own beside the video, kind `platform-comments`, with the date (`link-capture.ts:606-616`). No comments give an empty list of 2 bytes (`services/media-worker/ao_worker/download.py:557-569`, `link-capture.ts:380-391`). There is no older form; it is the same since `dcef9ca6`. Comments that came unasked (FR-1007) are not in such a file, and the button does not touch them.
- A new video gets the mark `commentsSearchable: true` on that file's entry in its record (`library/repo/sources.ts:679-680`, `core/model/asset.ts:70-71`). Nothing brought in from outside can set it (`sources.ts:47-48`). The search reads a comments file only with the mark (`library/index/load.ts:135`, `library/capture/comment-original.ts:231-237`). Showing the comments does not need it (`library/capture/saved-comments.ts:12-31`).
- For an encrypted project the words are only in memory, and only while it is unlocked (`library/index/db.ts:215`, `:453-461`).
- Three tests hold that earlier comments stay out of the search through edits, rebuild, restore and restart (`library/index/comments-load.test.ts:55`, `:183`, `:281`).

**Names.** The app keeps each commenter's name apart from the words. It never reaches the search, and where the rules replace names it reads “Commenter 1” (`service/routes/sources.ts:297`, `:305-314`). A name that someone wrote inside a comment is not kept apart. It goes into the search (`comment-original.ts:252-262`) and onto the screen (`service/routes/sources.ts:327`) as it was written. People call a friend that way, also under a reel, and an answer often begins with the name of the person it answers (general knowledge; no real file was looked at). Then “In reply to Commenter 1” stands above “@anna_k …” (`ui/components/SavedComments.tsx:100-103`), and the number is given away. No ruling and no listed fault speaks of this.

**The button for pages is the model.** List `library/capture/page-text-backfill.ts:57-67`; one page `:110-140`; one checked change per page `library/repo/assets.ts:138-149`, `:154-308`. Count and press `service/routes/page-text.ts:35-62`, `:64-130`: one job per project, stopped by a lock or a close (`:116-121`), carried on after a move of the library (`:95-101`), any other error counts as failed (`:106-109`). Screen `ui/components/SavedPagesButton.tsx`, placed at `ui/screens/Library.tsx:1037-1041`. Words `shared/sources.ts:287-300`. For earlier comments nothing exists beyond the rule and its tests; the code, all commit messages and the changes on every branch were searched.

**Limits that hold for every comments file.** The small files saved so far should not reach them (**inferred**); large YouTube videos will.

- Over 8 MiB it is neither shown nor searched (`comment-original.ts:80`, `:140`, `:163`; R1045 (1)). That is roughly 12,000 comments, or up to 33,000 with very few fields (**estimate**). More than 64 levels or 500,000 parts, or 20,000 parts in the video's record, are refused as well (`:81-98`, `:165`), but 8 MiB is reached first (**estimate**).
- Several comments files of the same date in one post: none is shown or searched (`comment-original.ts:169-185`; R1044 (4)). A post with several videos gets one file for each, all with the same date (`link-capture.ts:577`, `:606-616`).
- The search keeps the first 2 MiB of words of one video (`library/index/text.ts:161-185`).

## 4. The design

### Finding the button

Library screen, project selected, in the row of buttons at the top: after “Recheck project” and “Make saved pages searchable” and before “Import” (`Library.tsx:1036-1046`). Above it stand the number of videos and what a press does, as for pages. It is not there when there is nothing to do, when the project is locked, or when the library is read-only, closed or its folder is gone. When the count takes longer than 20 seconds it does not show either, like the button for pages today (FR-901; that is on the owner's list, and its repair will serve both).

### Which videos count

The list is made from the videos' records. It takes the newest comments file by the reader's own rule (`newest`, `comment-original.ts:169-185`), so that both always mean the same file. The file must be stored in the library (not linked), be longer than an empty list, and come from the app's own video downloader (`captureMethod: downloader`, tool `yt-dlp`), the condition used for new videos. This keeps picture posts out, so the word “videos” is true. There are two groups:

1. **A press can help.** These make the number and the button. Either the file has no mark. Or it has the mark, but the search does not hold its words, because a reading failed after a press, at an unlock or later. Only in this second, rare case is the file opened, to see whether it has words at all. While the index is being rebuilt, waits for a rebuild or is being filled after an unlock, the second case is left out.
2. **No press can help:** over 8 MiB, or several files of one date. They are not in the number and get a line of their own (section 5, no. 4). New videos count here too, because no other place says that their comments are missing.

A damaged or missing file cannot be seen from the record. It stays in the first group on purpose, because the next press works once the file is back. So the button can stay while such a file is there.

### One press

1. The service makes a fresh list, in the order of the folders.
2. Before the first video and between two videos the work waits while the search index is being rebuilt (`service/state.ts:1142-1219`) or the library's folder does not answer (`library/fs/library-folder-watch.ts:87-92`). A lock, a close or a move ends the wait. Without it every word written would disturb the running rebuild, which gives up after three disturbed passes (`library/index/rebuild.ts:460-463`, `:806`, `:838-848`). The screen would say “Finished”, while every search says that saved comments are not searchable yet (`ui/components/SourceTable.tsx:77-81`). The button for pages has this gap today (`service/routes/page-text.ts:64-130`); both get the same wait.
3. The comments file is read and checked, outside any change: size, checksum, seal, a real list. It is given up after 60 seconds. If something is wrong, nothing is written.
4. Then one governed and audited change per video, protected by the change marker (R26). The model is the change behind the button for pages, `addSavedPage` and `deriveAssets`. It asks the project's rules, reads the record again, checks the file before and after writing, stops at a lock, knows “gone”, and itself asks the index to read the record again (`library/repo/assets.ts:295`). The new one sets `commentsSearchable: true`. It compares the comments file and its entry, not the whole record, so an edit made at the same moment is kept.
5. After the change the app asks the index whether it holds words of this video. That question is new; what the index stores does not change. It is needed because the reading for the search stops after 15 seconds and swallows its errors (`library/index/load.ts:135-143`). Only a yes, or a file without any words, counts as made searchable.
6. The bar moves on after each video. At the end the screen says the result and counts again.

For a video that already has the note, step 4 falls away. The index reads it again in a turn of its own, as after a restore (`library/repo/restore.ts:891`), and nothing is written into the project.

Each video ends as *made searchable*, *not made searchable* or *gone* (destroyed or deleted meanwhile; not counted).

### Every state

| State | What happens |
|---|---|
| A new project | No button. New videos are searchable by themselves. |
| An existing project | After the update the button shows, with the number. Nothing is written before a press. |
| A second press | While the first runs the button is greyed. From a second window the press is refused with a sentence, and that window then shows the running work. Later a press does only the videos left, also those whose file was repaired. With nothing left there is no button. |
| The search index is being rebuilt | The bar stands still until it is done, then the work goes on. The search says meanwhile, as today, that saved comments become searchable when the rebuild finishes (`SourceTable.tsx:73-76`). This will be common: on the new line every library with a plain project rebuilds its index once, at its first opening after the update (`library/index/changes.ts:11-17` there; R1096), just when the button first shows. If an earlier rebuild failed and none is running, the press does not wait; the search goes on saying that the index needs rebuilding (`SourceTable.tsx:77-81`). |
| Encrypted project | The note lies inside the sealed record, the words only in memory. While it is locked there is no button and no number, and the service answers “locked” (423). |
| Locked while it runs | The one change being written is finished or undone. Nothing more is read, and the words leave the memory with the lock. The screen says that it stopped. After the next unlock the button shows the videos left. |
| Read-only library | No button. A press is refused with the existing sentence (`service/state.ts:1018-1025`). The search looks at titles only then, and says so (`SourceTable.tsx:71`). |
| Library closed, app quit, drive unplugged | As a lock (`service/state.ts:2495-2551`). |
| The drive does not answer | The file in hand is given up after 60 seconds and counts as not made searchable. No further video is begun until the folder answers. The app's own notice says what it waits for (`ui/components/SourceWaitNotice.tsx:73-74`). |
| A synced folder or a network drive | Supported (`handoff/SPEC.md:240-242`). Files that lie only online are fetched one by one while the bar stands still. Afterwards the changed records and the search file are sent up again. With many videos both can take long. On a slow drive the second reading, which has 15 seconds, can still fail; then the next press tries that video again. |
| A second computer | It opens the library read-only while the first has it open. If the lock file arrives late, both can write for a short time, as with every change (`library/lock.ts:190-196`). |
| The library is moved | The work stops between two videos and goes on by itself after the move, as for pages. It first waits for the rebuild of the moved copy. |
| A crash or a power cut | The one video being written is finished or undone at the next opening, and those before it stay done. An index that missed one is found and built again (`library/index/rebuild.ts:694-700`). Nothing goes on by itself; the button shows the videos left. |
| Comments file damaged, missing or swapped for a link | Nothing is written. The video counts as not made searchable and stays in the number. Its own page says: “The saved comments could not be read. The file is kept as it was.” |
| The video's highlights cannot be read, or do not match its record | Nothing is written, and the video counts as not made searchable. Today every edit forgets highlights that cannot be read just then, and the next edit deletes their file (FR-1005, repaired on its own; `library/repo/sources.ts:286-300`, `:373-392`). Videos rarely have highlights (`library/repo/annotations.ts:164`), but a press writes many records that nobody is looking at. |
| The project's rules refuse | The press ends at the first refusal, with no. 9 and the existing sentence “This project's rules do not allow that.” (`service/errors.ts:121`). One “Denied” entry, nothing else is written. The next video would get the same answer, because the rules look only at what all these videos share: identifiable data and a legal basis (`core/governance/engine.ts:235-255`; `library/capture/profile-capture.ts:460-466`, `:727`). Rare: the rules were made stricter later, for example they now ask for encryption and the project has none. |
| Comments destroyed later | They leave the search at once, as today (`comments-load.test.ts:164`). |
| Backup | One made after the press keeps the note. Restoring one from before brings the button back. |
| Build 30, `main` or older opens the library | It does not know the note and does not search comments. If it changes such a video's record, the note is dropped, because it keeps only the fields it knows (read in `8bf98e77`, `library/repo/sources.ts:142`, `:354`; not run), and the newer app offers that video again. In a project without encryption, the words of comments that are destroyed there, or whose video is deleted there, stay in the search file (FR-1016 (5); `8bf98e77`, `library/index/db.ts:572-627`, `:670-685`; not run). The new line notices this and builds the file again at its next opening; `af85a1f8` does not. New videos have the same today. |

### What is written, and what the audit log says

- **In the project:** one field on the comments file's entry in `source.json` (sealed: `source.json.enc`), the record's date and name of the last change, one line in the change log, one entry in the audit log. The project's list of sources is not touched (`library/repo/sources.ts:330-341`). No new file, format or setting.
- **In the search index:** the words, as for new videos.
- **Audit log, per video:** when, who, action “store”, the operation (section 5, no. 11), “Allowed” or “Allowed with conditions”. No title, no name, no word of a comment. A press that finds nothing writes nothing, and a video that is only read again gets no entry.

### What it costs

**Estimate**, from invented comments in the downloader's form: 500 to 700 bytes per stored comment, of which about 100 are words.

| Project | Comments files | Words |
|---|---|---|
| 200 reels, 50 comments each | 6 MB | 1 MB |
| 2,000 reels, 50 each | 60 MB | 10 MB |
| To compare, YouTube after the repair of FR-1006: 2,000 videos, 1,000 each | 1.2 GB | 200 MB |
| 2,000 videos, 10,000 each | 12 GB | 2 GB |

- **A press** reads each file twice, once to check and once for the search, and makes one change per video. Other work goes on between two videos.
- **Every unlock** of an encrypted project reads all its searchable comments again (`library/index/sink.ts:29-100`). The unlock waits for that (`library/repo/projects.ts:325`), and the screen shows only a greyed “Unlock” (`ui/screens/UnlockProject.tsx:34-55`). After a press that is one more small file per video.
- **A project without encryption** pays with disk space, about twice the words (**inferred**), and at each rebuild of the search. Each edit of such a video reads its comments file again (`sink.ts:206`).
- **The count** reads every record of the project. FR-901 measured 37 to 84 ms per 100 sources. Two buttons must not double it, so one walk serves both.

**YouTube videos will bring far more, without any press.** In the last line of the table an encrypted project needs about 4 GB of memory (**inferred**). While a large file is looked through, the service answers nothing else, because all of this runs in its one thread (`comment-original.ts:81-98`, `:158-165`). In the tests a hold of about a second made a page capture fail (FR-904, `handoff/LEDGER.md:6243`, `:6275`). A search with several words is refused if one of them stands in more than 50,000 places (`library/index/search.ts:106-111`, `:163`). So the large cases should be measured before a build with the repair of FR-1006 goes out (task 4, second part).

### What stays exactly as it is

New videos become searchable by themselves. The display of comments, the numbering of names, the order of the hits and the words of the button for pages do not change. Live capture of picture-post comments stays off. (Answer (a) to question 1 changes names with “@”, as a step of its own.)

### Other ways, and why not

**One permission for the whole project** is the nearest rival, and close to what the owner was told on 8 December: “Making them searchable rebuilds the search index”. It is one checked change and one audit entry instead of one per video, no video record is rewritten, no button stays, and an existing sentence covers the wait. Its costs:

- a second rule in every place that checks the mark (`load.ts:135`, `comment-original.ts:231-237`);
- an older app that writes the project's record drops the permission for all videos at once (`core/model/project.ts:21-64` keeps only known fields);
- videos saved later with an older app become searchable by themselves, unless the permission carries a date;
- a damaged file is passed over without a word.

The note per video is chosen because the app can then say truthfully, file by file, what was done; because old and new videos follow one rule; and because an older app can undo only the videos it changes itself. Tasks 1 to 3 are built on this choice.

- **Only in the search index:** lost at every rebuild and every lock; against R1044 (4).
- **A separate text file per video, as for pages:** a second copy of other people's words, which then has to be destroyed as well.
- **One button for pages and comments:** no separate choice about other people's words, and approved words would change.
- **By itself after the update:** the owner chose (b), not (a). **A button at each video:** one press for every video.
- **Many videos in one change:** one bad file or a crash would undo the whole group.
- **Marking without reading the file first:** “made searchable” would be untrue for damaged files.
- **A “Stop” button:** pages have none, and a lock or a close stops the work. The existing word “Stop” could serve both later.

## 5. Every sentence, label and accessible name

This is what a person sees in a project with 12 such videos, if the answer to question 1 is (a):

> The comments of 12 videos are not searchable yet. The app makes the words of these comments searchable. The names shown with them and names that begin with “@” are not searched. Other names written in a comment can be found. The comments themselves are not changed.
> **[ Make saved comments searchable ]**

All of these are NEW:

| No. | Place, and when it shows | Text (recommended) | The other possibility |
|---|---|---|---|
| 1 | The button | “Make saved comments searchable” | “Make earlier comments searchable” |
| 2 | Above the button | “The comments of 1 video are not searchable yet.” / “The comments of {n} videos are not searchable yet.” | |
| 3 | After no. 2, also read out with the button | With answer 1 (a): “The app makes the words of these comments searchable. The names shown with them and names that begin with “@” are not searched. Other names written in a comment can be found. The comments themselves are not changed.” With answer 1 (b): “The app makes the words of these comments searchable. The names shown with them are not searched. Names written in a comment can be found. The comments themselves are not changed.” | |
| 4 | A line of its own, with or without the button, while the project has such videos, new ones too. Expected only with large YouTube videos | “The app cannot show or search the comments of 1 video: the comments file is too large, or the post has several videos. The file is kept.” / “The app cannot show or search the comments of {n} videos: the comments file is too large, or the post has several videos. The files are kept.” | Leave the line out until YouTube channels can be saved (FR-1006). After that nothing would say that these comments are missing. |
| 5 | Accessible name of the progress bar | “Saved comments progress” | |
| 6 | At the end | “Finished: the comments of 1 video made searchable.” / “Finished: the comments of {n} videos made searchable.” If some failed, in place of the full stop: “, {m} could not be made searchable.” | |
| 7 | Stopped by a lock or a close | “Stopped before the end, because the project was locked or the library closed. Press “Make saved comments searchable” again to go on with the videos left.” | |
| 8 | Pressed in a second window while it runs | “The saved comments of this project are already being read.” | |
| 9 | The press failed; {error} is an existing sentence, for example “The library service could not be reached.” or “This project's rules do not allow that.” | “The saved comments could not be made searchable. {error}” | |
| 10 | Only with answer 1 (a): inside a comment, where the project's rules replace names | “@Commenter 3” for a person who commented under the same video, “@…” for anyone else | “@…” for everyone |
| 11 | Audit log, column Operation | Allowed: “Saved comments were made searchable”. Refused: “Making saved comments searchable was asked for”. | Leave the code `asset.comments-searchable`, as the pages show `asset.derive` today. |

**Existing texts used again, unchanged:** “Reading the saved comments…” beside the greyed button while it runs (`shared/sources.ts:341`); as refusals “This project is locked. Its passphrase is needed.”, “This project's rules do not allow that.” (`service/errors.ts:144`, `:121`) and “This library is open read-only, so nothing can be changed.” (`service/state.ts:1022`). The search (`shared/sources.ts:342-343`, `SourceTable.tsx:69-82`), the video's own page (`shared/sources.ts:340`) and the audit log's column Decision (`ui/screens/AuditLog.tsx:98-107`) say what they say today.

**The old sentence N19.** The records keep a “revised N19” open (R1044 (4), R1046 (1)). No new text is needed: its second half, “All of them are searchable.”, was not always true and is already gone (`shared/sources.ts:335`, R1045 (2)).

## 6. Questions for the owner

**Question 1. May names that people wrote inside their comments be found and shown?** (Can be asked now. It concerns new videos too.)
On 8 December you decided that commenters' names are never searchable, and that a project whose rules replace names shows “Commenter 1”, “Commenter 2” instead. That works for the name beside a comment. But people also write names inside a comment, for example “@anna_k look at this”. Today the search finds such a name, and the screen shows it, also in a project that replaces names. There it can be the very name that “Commenter 1” stands for: an answer often begins with the name of the person it answers. One press of the new button would bring the names in all earlier comments into the search at once, and no button takes that back.

- **(a) Treat names that begin with “@” like the names beside the comments** (recommended). The search does not find them. A project that replaces names shows “@Commenter 3” if that person commented under the same video, and “@…” if not. The saved file is not changed. This follows your decision of 8 December. The price: the search cannot find whom people mention with “@”, also when it is an organisation or a public person. A name written without “@” cannot be recognised and stays. The button comes after this step.
- **(b) Leave the comments as people wrote them.** Names inside them can be found and are always shown. The text above the button says so.

**Question 2. What should the button be called, and are its sentences right?** (To be asked after the measurement, task 4. Then it can name a number, and nothing that is measured later changes the sentences again. It takes the place of the question of 16 December about the name.)
You can read the comments of videos you saved before the update, but the search does not find them. You decided that they become searchable only when you press a button. It will stand on the Library screen, beside “Make saved pages searchable”. What you should know:

- So far only reels and videos from Instagram can have such comments. Whole channels of YouTube and TikTok brought in no posts; that fault is being repaired. If you never saved an Instagram profile with “Include comments”, say so: then the button can wait, and nothing is lost.
- The comments stay as they are, and the names shown with them stay out of the search.
- The app writes a note into each video's record and one line per video into the audit log. On 8 December we wrote that nothing in the library itself changes; this is the exception.
- In an encrypted project each unlock then takes a little longer, because these comments are read again (here stands the measured time for 2,000 videos).
- No button takes a press back.
- A press does not help a video with more than about 12,000 comments, or a post with several videos. These are not in the number; sentence no. 4 names them. We expect them only from YouTube.

The choices:

- **(a) “Make saved comments searchable”** (recommended). It follows the words of its neighbour. With it you approve the new sentences in the table above.
- **(b) “Make earlier comments searchable”.** It says more clearly that only videos saved before the update are meant; later ones are searchable by themselves. The sentences are the same, with this name in no. 7.
- **(c) Your own words,** for the button or for any of the sentences.

(For the coordinator: row 10 of the table goes with question 1, the other rows with question 2.)

**Question 3. Held back. It is not about the videos of this button.** It goes out with question 2 if the second part of the measurement shows that YouTube videos with thousands of comments make an encrypted project slow to unlock. The app reads all searchable comments into the computer's memory, because they must not lie readable on the disk, and the project opens only when that is done.

- **(a) Open the project at once and read the comments in the background** (would be recommended). You can work straight away. Until the reading is done, the search says that comments are still missing. This needs one new sentence, and more work with the lock.
- **(b) Leave it as it is.** You wait longer at each unlock, and the search is complete from the first moment.

If the memory is too small, only a ceiling helps: then a very large project can search only a part of its comments. That is the owner's decision too. It needs a sentence of its own, and nos. 2, 3 and 6 would no longer be true as they stand.

## 7. Tasks in order, tests first

“Full” means the full process: tests first, two independent reviews with planted faults, and a second look. “Can start now” means that no new word and no answer of the owner is needed; R1167 (4) lets such parts be built (R1087 had asked only for a plan). None of it is urgent: probably few videos are meant, and nothing is lost while they wait.

Files named here that differ on the new line: `library/index/changes.ts`, `rebuild.ts` and `sink.ts`, `library/repo/mutate.ts` and `library/repo/state.ts`, `library/index.ts`, `service/errors.ts`, `shared/errors.ts`, `ui/screens/Library.tsx`, `Capture.tsx` and `AuditLog.tsx`.

**What this paper decides itself, for the ruling that accepts it** (R1090 spoke only of the lost paper): (1) a note per video, not one permission per project; (2) which videos count, and the second group; (3) a change compares the comments file and its entry, not the whole record; (4) the work waits for a rebuild and for a silent folder, and the button for pages gets the same wait; (5) 60 seconds per file; (6) the press ends at the first refusal by the rules; (7) the index is asked after each video; (8) nothing is written when the highlights cannot be read.

### Task 1. The engine and the change. Full. Medium. Can start now.

Files: new `library/capture/comment-backfill.ts`; `library/capture/comment-original.ts` (its checked reading, also for a file without the mark, giving back the file's entry, its state and whether it has words); `library/repo/sources.ts` (the change; the repair of FR-1005 touches the same file); `library/index/db.ts` (the question which videos' comments the index holds); `library/repo/repo.ts` and `library/index.ts` (make it reachable); the note at `core/model/asset.ts:70`.

Tests in a new `comment-backfill.test.ts`. All fail today, because the function does not exist:

1. After one call the words are found, in a plain and in an encrypted project. The names shown with them, account ids and comment ids are not. The comments file is the same byte for byte, and no new file appeared.
2. This stays so after a restart, a lock and unlock, a rebuild, an edit of the title, and a backup restored. A backup from before lists the video again.
3. The list gives the two groups apart, in folder order, with new videos in the second. Picture posts, empty lists and destroyed files are in neither. Listing writes nothing.
4. File damaged, shortened, missing, a link, with a second name on the disk, not a list, or silent for longer than the limit: nothing is written. After a repair the next call works.
5. The file is swapped between the check and the change: nothing is written.
6. Comments destroyed, video deleted or a newer comments file meanwhile: “gone”, nothing written.
7. An edit made at the same moment is kept.
8. The video's highlights file missing, damaged, not matching or unreadable for a moment: nothing is written, the record still knows its highlights, and their file is still there.
9. The reading for the search fails after the change: the answer is “not made searchable”, the list still has the video, and the next call reads it again without a new change or entry. A file without any words is not listed again.
10. A lock during the reading and during the writing: it ends, and nothing of the comments is in memory or readable on the disk.
11. A crash before the changes, before the audit entry and before the marker goes: all or nothing each time, and the audit log verifies.
12. The rules refuse: one denied entry, no mark, and the answer carries the refusal.
13. A second call changes nothing and makes no second entry. No entry holds a title, a name or a word of a comment.

### Task 2. The service. Full. Small to medium. Can start now, after task 1.

Files: new `service/routes/comment-text.ts`, or `page-text.ts` made to serve both; `service/state.ts` (one wait for a running rebuild and a silent folder, for both jobs); `service/routes/sources.ts:49`; `shared/sources.ts` (types); `shared/errors.ts:31` (code `COMMENT_TEXT_RUNNING`).
Paths: GET and POST `/projects/:id/comment-text`. Kind of job: `comment-text`. Every reading and the change run inside `runPageTextJob` (`library/capture/page-text.ts:154-200`), as for the comments viewer and the pages, so that a close and a move end them (`service/state.ts:1689`).

Tests, after the 12 of `service/page-text-routes.test.ts`: only the desktop app may ask, not the browser extension; locked gives 423, read-only 409; one job per project, also while the list is still being made; both numbers and the progress; a lock with a quick unlock; a close; nothing carried into another library; failures are counted and their reason stays inside the service. New, for both kinds of job: a press during a rebuild; a rebuild that begins during a press ends complete; a press that goes on after a move waits for the rebuild of the moved copy; a lock, a close and a move end the wait; no new page or video while the folder is silent. New for comments: a refusal by the rules ends the work and is told; the two kinds of job in one project do not disturb one another.

Until the words are approved, the refusal of a second press carries the existing “Reading the saved comments…”. No person can reach it before task 6.

### Task 3. One walk for both counts. Full, reviewed together with task 2. Small. Can start now, after task 2.

Files: `library/capture/page-text-backfill.ts`, `comment-backfill.ts`, the two service files.
Tests: asking for both numbers at the same time reads each record once; a lock during the walk gives neither number; the number of pages is what it was.

### Task 4. The measurement. Small. No change to the product. When a test place is free.

Synthetic projects, plain and encrypted.

- **First part, for the button; can start now, after task 1:** 200 and 2,000 videos with 50 comments each. Measured: the press, the unlock with and without these comments, a rebuild, the size of the index. The numbers go into question 2.
- **Second part, for the repair of FR-1006; can start now and needs nothing of this paper:** 200 videos with 1,000 comments each and 200 with 10,000 each, about 1.3 GB for each kind of project (**estimate**). Measured as well: the highest memory, a search with two words, the longest time the service's thread is held, and a page capture beside it. The result decides about question 3. If the thread is held too long, the reading moves out of the main thread, as a task of its own.

### Task 5. Names that begin with “@”. Full. Small to medium. Only with answer 1 (a), with a short design of its own.

Places: the words for the search (`comment-original.ts:252-262`) and the display where names are replaced (`service/routes/sources.ts:315-331`), for new and earlier videos. The design must settle what counts as such a name (a name with a space in it, an e-mail address), how it is matched with the commenters, and whether the existing words above the comments, “are shown as they were saved” (`shared/sources.ts:330`), still hold there. The index is built once more, because words of new videos already lie in it.

### Task 6. The button. Full, because it shows the lock and names the audit entry. Small to medium. Waits for questions 1 and 2 and for tasks 2 to 4 (with answer 1 (a) also for task 5).

Files: `ui/components/SavedPagesButton.tsx`, made to serve both; `ui/screens/Library.tsx:1037-1041` (the place) and `:546` (the new kind of job must be left out there too, or `:558` shows a line “Working”); `ui/api/library.ts:449-450`; `shared/sources.ts` (words); `ui/screens/AuditLog.tsx:63-66`; `ui/test/service.ts:277`. No new colour; the text of an error goes through `UserText`, as today (`SavedPagesButton.tsx:208`).

Tests: the 13 cases of `SavedPagesButton.test.tsx` for the new button. New: both buttons side by side keep their own number, progress and result; each is tied to its own description (the ids are fixed today, `SavedPagesButton.tsx:200-207`); the line of no. 4 with and without the button; no line “Working”; the words exactly as approved; the two texts in the audit log.

Not part of it: FR-901, and the two readable names of FR-883 (e) for the same table of the audit screen. A person sees both, so they are on the owner's list (R1166 (2)).

### Task 7. The browser scenario and the check card. Lighter process. Small. After task 6.

Files: `e2e/saved-comments.spec.ts`; new `e2e/plant-older-saved-comments.mjs`, after `plant-older-saved-page.mjs`, which puts in an earlier video while the service is stopped.
Scenario: the search finds nothing; press; the words are found and the names are not; lock and unlock; still found; the button is gone. Then the owner's check card, after a rehearsal (R898).

**In one line:** tasks 1 to 4 need no new word and no answer. Question 1 can go to the owner now, question 2 after task 4. Tasks 5 to 7 wait for the answers.

## 8. Risks, what must not break, and what could not be found out

**Must not break:** earlier comments stay out of the search until the press (the three tests of section 3); nothing of an encrypted project is readable after a lock; the names shown with comments stay out of the search; comments files are never rewritten; the button for pages keeps its words and results and gains only the wait.

**Risks:**

1. **The large files come with the repair of FR-1006, not with this button.** An unlock could then become very slow, or fail on a small computer. Hence the second part of task 4.
2. **The new line** gives each change its own view of the index with a fixed list of steps (`library/index/sink.ts:190` there). The change uses only `indexSource`, which is on it. A new step would have to be added to the list.

**Faults that exist without this button, to be listed:**

1. Names inside comments are searched, and shown where the rules replace names (section 3; question 1).
2. Comments over 8 MiB, or of a post with several videos, are neither shown nor searched, and the search does not say so. With YouTube channels this will hit the most discussed videos. No. 4 says it on the Library screen; nothing here makes them searchable.
3. The button for pages does not wait for a rebuild. Mended in task 2.
4. A marked video can be missing from the search without a word: the reading stops after 15 seconds (`load.ts:135-143`), and nobody reads the errors of an unlock (`sink.ts:270-276`). After task 6 the button offers such a video again.

**Could not be found out:**

- how many such videos the owner has;
- how many comments the first page of a reel holds, and how often a comment names someone with “@”; no real file was looked at;
- real times and real memory; section 4 has only estimates;
- whether Build 30 really behaves as its code reads (note dropped on an edit, words left after a destruction).
