# Making comments of videos saved earlier searchable (decision D b)

Design paper, 25 December 2026 UTC. It takes the place of the paper of 16 December, which is lost (R1166). Nothing of it is built.

Made by reading; no test, no build and no app was run. The code is `af85a1f8`, compared with the joining line `wip/r1165-line` at `7a5e16ac`. What the code does today was read at the place given. What is worked out or only likely says **estimate** or **inferred**. Records are below `docs/`. Short forms: `library/` = `packages/library/src/`, `ui/` = `packages/ui/src/`, `shared/` = `packages/shared/src/api/`, `service/` = `apps/library-service/src/`.

Sections 1, 2, 5 and 6 are for the owner. The others are for the people who build it.

## 1. In short

1. Some videos were saved with their comments before the search could read comments: you can open and read those comments today, but the search does not find their words.
2. The Library screen gets a second button beside “Make saved pages searchable”, shown only while the open project has such videos.
3. One press goes through these videos one after the other: the app checks each saved comments file, notes in the video's record that its comments may be searched, and the search then reads the words.
4. The comments files are never changed, and the names shown with the comments stay out of the search.
5. The press is remembered after a restart, an unlock, a rebuild of the search and a restored backup; no button takes it back.
6. Locking the project, closing the library or quitting the app stops the work, and another press does only the videos left.
7. The price is paid in encrypted projects, where all searchable comments are read again at every unlock, so this is measured before the button ships.
8. Most of it can be built now; only the button and its words wait for the owner.

## 2. What the owner has already decided

| Date | Exact words | Place |
|---|---|---|
| 8 December, D | “Comments of videos saved before this build: when do they become searchable?: (b) Only after you press a button, as for saved pages.” | `review/owner-answers-2026-12-08.md:52` |
| 8 December, C | “How are commenters' names treated?: (a) Names are never searchable. They are shown, except in a project whose rules replace names: there they read “Commenter 1”, “Commenter 2”…” | the same file, `:51` |
| 8 December | To the words of the button for pages (N7 to N14) and of the saved comments (N15 to N23): “These are fine” | the same file, `:40-41`; the texts in `review/test-build-27.md`, R5 and R6 |
| 12 December | N9, the line above the button for pages: “The app makes the text of saved pages searchable. It also records any title, author, date and site the pages provide. Your edits are kept.” | R1042, `handoff/LEDGER.md:4497` |
| 16 December | To repairs of listed faults that change no word on any screen: “Allow no-word repairs” | R1089 |

So these are not asked again: that there is a button, that names stay out of the search, and the words of the button for pages.

The ruling that follows from D is R1044 (4), `handoff/LEDGER.md:4515`: “Require explicit opt-in for previously saved videos and retain that permission across rebuild, restart and unlock without rewriting original files. The control needs an approved label.”

Two remarks:

- **One small thing in the library does change.** The question of 8 December said “nothing in the library itself changes” (`review/test-build-27.md:282`). But a press has to outlive the search index, which is thrown away and built again at times. So one note per video is written into that video's record. The comments stay as they are, byte for byte. The new sentence on the screen promises only that.
- R1090 calls this “decision 41 b”. That is a slip: 41 is the default legal basis. This is decision D.

## 3. What happens today

**Who meets it.** Everyone who saved a channel or profile with “Include comments” ticked in Build 30, in `main` or in anything older. Those versions save comments (since `dcef9ca6`, 10 November) but do not know the comment search (`c3975f78`, 12 December UTC). Of the three Mac builds that can be downloaded, only preview #46 (`6b91374d`) has it. This was checked with git. So every further video saved with Build 30 adds to the number, until the update. No screen says that these comments are missing from the search.

**Most of these projects are encrypted** (inferred from the rules). A project without encryption can save comments only if its rules do not replace names, and by default they do (`library/capture/profile-capture.ts:460-463`, `library/repo/mutate.ts:424-431`, FR-860). So what happens at an unlock is the main case, not the exception.

**How comments are saved and searched:**

- Only the form for profiles asks for comments (`ui/screens/Capture.tsx:1469-1474`). For a post that is already saved they are not fetched again (`library/capture/link-capture.ts:540`). So saving a video again does not help. Picture posts give none (`services/media-worker/ao_worker/download.py:623-624`).
- They are kept in a file of their own beside the video, kind `platform-comments`, with the date (`link-capture.ts:606-616`). A video without comments gets an empty list of 2 bytes (`download.py:557-569`, `link-capture.ts:380-391`).
- A new video gets the mark `commentsSearchable: true` on that file's entry in its record (`library/repo/sources.ts:679-680`, `packages/core/src/model/asset.ts:70-71`). Nothing brought in from outside can set it (`sources.ts:47-48`).
- The search reads a comments file only with the mark (`library/index/load.ts:135`, `library/capture/comment-original.ts:231-237`), and only the words, never a name or an id (`:253-262`). For an encrypted project the words are only in memory, and only while it is unlocked (`library/index/db.ts:215`, `:453-461`).
- Showing comments does not need the mark (`library/capture/saved-comments.ts:12-31`). So earlier comments are shown already, with “Commenter 1” where the rules replace names (`service/routes/sources.ts:285-314`).
- Tests hold that earlier comments stay out of the search through edits, rebuild, restore and restart (`library/index/comments-load.test.ts:55`, `:183`, `:281`).
- **There is no older format.** The kind, the date and the list have been the same since the first day (`dcef9ca6`).

**The button for pages is the model.** List `library/capture/page-text-backfill.ts:57-67`; one page `:110-140`; one checked change per page `library/repo/assets.ts:138-149`, `:154-302`. Count and press `service/routes/page-text.ts:35-62`, `:64-130`: one job per project, stopped by a lock or a close (`:116-121`), carried on after a move of the library (`:95-101`), any other error counts as failed (`:106-109`). Screen `ui/components/SavedPagesButton.tsx`, placed at `ui/screens/Library.tsx:1037-1041`. Words `shared/sources.ts:287-300`.

**For earlier comments nothing exists** beyond the rule and its tests. The code, all commit messages and the changes on every branch were searched.

**Limits that hold for every comments file, new ones too:**

- Over 8 MiB it is neither shown nor searched (`comment-original.ts:80`, `:140`, `:163`; R1045 (1)).
- Two comments files with the same date in one post (a post with several videos): neither is shown nor searched (`:169-185`; R1044 (4), R1045 (1)).
- The search keeps the first 2 MiB of words of one video (`library/index/text.ts:163-165`).

## 4. The design

### Finding the button

Library screen, project selected. It is in the row of buttons at the top, after “Recheck project” and “Make saved pages searchable” and before “Import” (`Library.tsx:1036-1046`). Above it stand the number of videos and what the press does, as for pages. It is not there when there is nothing to do, when the project is locked, or when the library is read-only, closed or its folder is gone.

If the count has not come after 20 seconds, the button shows without a number. The button for pages disappears then (FR-901). Both get the same repair, with existing words.

### Which videos count

Decided from the video's record alone, without opening the comments file:

- its newest comments file is still there (not destroyed), is stored in the library (not linked) and has no mark;
- the app's own video downloader saved it (`captureMethod: downloader`, tool `yt-dlp`), the condition used for new videos. It keeps picture posts out, so the word “videos” is true;
- the file is longer than the 2 bytes of an empty list.

Videos that a press cannot help today count as well: a file over 8 MiB, or two newest files with the same date. The button for pages leaves out pages with several snapshots (`library/capture/page-parent.ts:58-62`). Here nothing is left out, or a person would believe that all comments are searchable. The price is a button that can stay.

### One press

1. The service makes a fresh list, in the order of the folders.
2. For each video the comments file is read and checked, outside any change: size, checksum, seal, a real list, at most 8 MiB. If something is wrong, nothing is written.
3. Then one governed and audited change per video, protected by the change marker (R26). The nearest existing one is `hideAssetRow` (`library/repo/sources.ts:1063-1095`). It asks the project's rules, reads the record again, checks that the same comments file is still the newest one and untouched, and sets `commentsSearchable: true` with who and when. It compares that file's entry and the file itself, not the whole record, so an edit made at the same moment is kept.
4. After the change, the step every change uses brings the words into the search (`library/index/sink.ts:192-222`). No index code changes.
5. The bar moves on after each video. At the end the screen says the result and counts again.

Each video ends as *made searchable*, *not made searchable* or *gone* (destroyed or deleted meanwhile; not counted).

### Every state

| State | What happens |
|---|---|
| A new project | No button. New videos are searchable by themselves. |
| An existing project | After the update the button shows, with the number. Nothing is written before a press. |
| A second press, nothing left | There is no button any more. |
| A second press while it runs | The button is greyed. From a second window the press is refused with a sentence, and that window then shows the running work. |
| A second press, some failed | Only those are tried again. A file that was repaired works then. |
| Encrypted and unlocked | The note lies inside the sealed record. The words are only in memory. |
| Locked | No button and no number. The service answers “locked” (423). |
| Locked while it runs | The one change being written is finished or undone. Nothing more is read, and the words leave the memory with the lock. The screen says that it stopped. After the next unlock the button shows the videos left. |
| Read-only library | No button. A press is refused with the existing sentence (`service/state.ts:1018-1025`). Only a whole library can be read-only, not a single project. The search looks at titles only then, and says so (`ui/components/SourceTable.tsx:71`). |
| Library closed, app quit | As a lock. |
| The library's drive is unplugged | As a close (`service/state.ts:2495-2543`, `:2192`). When the drive is back, the button shows the videos left. |
| The library is moved | The work waits between two videos and goes on by itself after the move, as for pages. |
| A crash or a power cut | The one video being written is finished or undone at the next opening. Those before it stay done. A search index that missed one is found and built again (`library/index/rebuild.ts:694-700`). Nothing goes on by itself; the button shows the videos left. |
| Comments file damaged, missing, swapped for a link, over 8 MiB, or two with the same date | Nothing is written. The video is reported as not made searchable and stays in the number, so the button can stay. The video's own page says: “The saved comments could not be read. The file is kept as it was.” |
| The project's rules refuse | Nothing is written. The audit log gets one “Denied” entry per video. Rare: the rules were made stricter later, for example they now ask for encryption and the project has none. |
| Comments destroyed later | They leave the search at once, as today (`comments-load.test.ts:164`). |
| Backup | One made after the press keeps the note. Restoring one from before brings the button back. |
| Build 30, `main` or older opens the library | It does not know the note and does not search comments. If it changes such a video's record, the note is dropped, because it keeps only the fields it knows (read in `8bf98e77`, `repo/sources.ts:142`, `:354`; not run). The newer app then offers that video again. Nothing is lost. |

### What is written, and what the audit log says

- **In the project:** one field on the comments file's entry in `source.json` (sealed: `source.json.enc`), the record's date and name of the last change, one line in the change log, one entry in the audit log. The project's list of sources is not touched (`library/repo/sources.ts:330-341`). No new file, format or setting.
- **In the search index:** the words, as for new videos.
- **Audit log, per video:** when, who, action “store”, the operation (section 5, no. 10), “Allowed” or “Allowed with conditions”. No title, no name, no word of a comment. A press that finds nothing writes nothing.

### What it costs

**Estimate**, worked out from two invented comments in the downloader's form: 650 to 700 bytes per stored comment, of which about 100 are words. With very few fields it is about 250 bytes.

| Library | Comments files | Words |
|---|---|---|
| 200 videos, 1,000 comments each | 0.14 GB | 20 MB |
| 2,000 videos, 1,000 each | 1.4 GB | 200 MB |
| 2,000 videos, 10,000 each | 14 GB | 2 GB |
| 2,000 videos, 30,000 each | 40 GB | none: every file is over 8 MiB |

- **Tens of thousands of comments under one video cannot be helped by this button.** A file reaches 8 MiB at roughly 12,000 comments (up to about 33,000 with very few fields). The app can then neither show nor search it, today and for new videos as well. The press refuses it by its size, without reading it.
- **The press** reads each file twice, once to check and once for the search, and makes one change per video. It runs in the background; other work goes on between two videos.
- **Every unlock** of an encrypted project reads all its searchable comments again (`library/index/sink.ts:29-100`). The unlock waits for that (`library/repo/projects.ts:325`), and the screen shows only a greyed “Unlock” (`ui/screens/UnlockProject.tsx:34-55`). In memory they need about twice the words (**inferred**): 0.4 GB in the second line of the table, 4 GB in the third.
- **A project without encryption** pays with disk space instead, also about twice the words, and at each rebuild of the search.
- Each edit of such a video reads its comments file again (`sink.ts:206`).
- A search with several words is refused if one of them stands in more than 50,000 places (`library/index/search.ts:106-111`, `:163`). Only the largest libraries reach that.
- **The count** reads every record of the project. FR-901 measured 37 to 84 ms per 100 sources, on a local disk and with small records. Two buttons must not double it, so one walk serves both.

All of this holds for new videos today. What is new: one press can add thousands at once, and no button takes it back. So the measurement (task 4) comes before the button.

### What stays exactly as it is

New videos become searchable by themselves. The display of comments, the numbering of names, the 2,000 comments shown, the order of the hits, the button for pages with its words, and the index code do not change. Live capture of picture-post comments stays off.

### Other ways, and why not

- **One permission for the whole project:** a new setting and a second rule for the search to follow.
- **Only in the search index:** lost at every rebuild, and at every lock of an encrypted project; against R1044 (4).
- **A separate text file per video, as for pages:** a second copy of other people's words, which then has to be destroyed as well.
- **One button for pages and comments:** no separate choice about other people's words, and approved words would change.
- **By itself after the update:** the owner chose (b), not (a).
- **A button at each video:** thousands of presses.
- **Many videos in one change:** one bad file or a crash would undo the whole group. To be thought of again only if the measurement asks for it.
- **Marking without reading the file first:** “made searchable” would be untrue for damaged files.
- **A “Stop” button:** pages have none, and a lock or a close stops the work. The existing word “Stop” could serve both later.

## 5. Every sentence, label and accessible name

This is what a person sees in a project with 12 such videos:

> The comments of 12 videos are not searchable yet. The app makes the words of these comments searchable. The names shown with them are not searched. The comments themselves are not changed.
> **[ Make saved comments searchable ]**

| No. | Place, and when it shows | Status | Text (recommended) | The other possibility |
|---|---|---|---|---|
| 1 | The button | NEW | “Make saved comments searchable” | “Make earlier comments searchable” |
| 2 | Above the button | NEW | “The comments of 1 video are not searchable yet.” / “The comments of {n} videos are not searchable yet.” | |
| 3 | After no. 2, also read out with the button | NEW | “The app makes the words of these comments searchable. The names shown with them are not searched. The comments themselves are not changed.” | “The app makes the words of these comments searchable, but not the names shown with them. The comments themselves are not changed.” |
| 4 | Accessible name of the progress bar | NEW | “Saved comments progress” | |
| 5 | Beside the greyed button while it runs | EXISTING `shared/sources.ts:341` | “Reading the saved comments…” | |
| 6 | At the end | NEW | “Finished: the comments of 1 video made searchable.” / “Finished: the comments of {n} videos made searchable.” If some failed, in place of the full stop: “, {m} could not be made searchable.” | For the failed ones: “, {m} could not be read.”, as for pages. It is not true when the rules refuse. |
| 7 | Stopped by a lock or a close | NEW | “Stopped before the end, because the project was locked or the library closed. Press “Make saved comments searchable” again to go on with the videos left.” | |
| 8 | The press failed; {error} is an existing sentence, for example “The library service could not be reached.” | NEW | “The saved comments could not be made searchable. {error}” | |
| 9 | Pressed in a second window while it runs | NEW | “The saved comments of this project are already being read.” | |
| 10 | Audit log, column Operation | NEW | Allowed: “Saved comments were made searchable”. Refused: “Making saved comments searchable was asked for”. | Leave the code `asset.comments-searchable`, as the pages show `asset.derive` today. |
| 11 | Audit log, column Decision | EXISTING `ui/screens/AuditLog.tsx:98-107` | “Allowed”, “Allowed with conditions”, “Denied: …” | |
| 12 | A press on a locked project or a read-only library | EXISTING `service/errors.ts:144`, `service/state.ts:1022` | “This project is locked. Its passphrase is needed.” / “This library is open read-only, so nothing can be changed.” | |
| 13 | Search results | EXISTING `shared/sources.ts:342-343` | “Found in a saved comment” / “(Only part of its saved comments is searchable)” | |
| 14 | The video's own page, when its file cannot be read | EXISTING `shared/sources.ts:340` | “The saved comments could not be read. The file is kept as it was.” | |

**The old sentence N19.** The records keep a “revised N19” open (R1044 (4), R1046 (1)). No new text is needed. The screen shows only its approved first sentence, “The first 2,000 of {n} comments are shown.” (`shared/sources.ts:335`, R1045 (2)). The second, “All of them are searchable.”, was not always true and is already gone.

## 6. Questions for the owner

**Question 1. What should the button be called?**
You can read the comments of videos you saved before the update, but the search does not find them. You decided that they become searchable only when you press a button. It will stand on the Library screen, beside “Make saved pages searchable”. The comments themselves stay as they are, and the names shown with them stay out of the search. A press cannot be taken back with another button.

- **(a) “Make saved comments searchable”** (recommended). It follows the words of its neighbour. With it you approve the new sentences, no. 2 to 10 in the table above.
- **(b) “Make earlier comments searchable”.** It says more clearly that only videos saved before the update are meant; later ones are searchable by themselves. The sentences are the same, with this name in no. 7.
- **(c) Your own words,** for the button or for any of the sentences.

The button does the same in all three cases. (For the coordinator: rows 1 to 10 of the table are sent with this question.)

**Question 2. Held back. To be asked only if the measurement (task 4) shows a long wait.**
When you unlock an encrypted project, the app reads all its searchable comments into the computer's memory, because they must not lie readable on the disk. With very many comments this can take a while, and the project opens only when it is done.

- **(a) Open the project at once and read the comments in the background** (would be recommended). You can work straight away. Until the reading is done, the search says that comments are still missing. This needs one new sentence, and more work with the lock.
- **(b) Leave it as it is.** You wait longer at each unlock, and the search is complete from the first moment.

## 7. Tasks in order, tests first

“Full” means the full process: tests first, two independent reviews with planted faults, and a second look. “Can start now” means that no new word and no answer is needed; R1087 already asked for this part without its screen. Everything is built on the joining line, because `library/index/sink.ts` and `shared/errors.ts` differ there.

### Task 1. The engine and the change. Full. Medium. Can start now.

Files: new `library/capture/comment-backfill.ts`; `library/capture/comment-original.ts` (its checked reading, also for a file without the mark, giving back the file's entry and state instead of the comments); `library/repo/sources.ts` (the change, beside `hideAssetRow`); `library/repo/repo.ts` and `library/index.ts` (make it reachable); the note at `packages/core/src/model/asset.ts:70`.

Tests in a new `comment-backfill.test.ts`. All fail today, because the function does not exist:

1. After one call the words are found, in a plain and in an encrypted project. Names, account ids and comment ids are not. The comments file is the same byte for byte, and no new file appeared.
2. This stays so after a restart, a lock and unlock, a rebuild, an edit of the title, and a backup restored. A backup from before lists the video again.
3. The list holds the right videos and no others, in folder order, those that a press cannot help included. Listing writes nothing.
4. File damaged, shortened, missing, a link, with a second name on the disk, over 8 MiB, not a list, or two with the same date: nothing is written. After a repair the next call works.
5. The file is swapped between the check and the change: nothing is written.
6. Comments destroyed, video deleted or a newer comments file meanwhile: “gone”, nothing written.
7. An edit made at the same moment is kept.
8. A lock during the reading and during the writing: it ends, and nothing of the comments is in memory or readable on the disk.
9. A crash before the changes, before the audit entry and before the marker goes: all or nothing each time, and the audit log verifies.
10. The rules refuse: one denied entry, no mark.
11. A second call changes nothing and makes no second entry.
12. The audit entry holds no title, name or word of a comment.

### Task 2. The service. Full. Small to medium. Can start now, after task 1.

Files: new `service/routes/comment-text.ts`, or `page-text.ts` made to serve both; `service/routes/sources.ts:49`; `shared/sources.ts` (types); `shared/errors.ts:31` (code `COMMENT_TEXT_RUNNING`).
Paths: GET and POST `/projects/:id/comment-text`. Kind of job: `comment-text`.

Tests, after the 12 of `service/page-text-routes.test.ts`: only the desktop app may ask, not the browser extension; locked gives 423, read-only 409; one job per project, also while the list is still being made; numbers and progress; a lock with a quick unlock; a close; nothing carried into another library; going on after a move; failures are counted and their reason stays inside the service. New: a job for pages and a job for comments in the same project do not disturb one another.

Until the words are approved, the refusal of a second press carries the existing “Reading the saved comments…”. No person can reach it before task 5.

### Task 3. One walk for both counts. Full, reviewed together with task 2. Small. Can start now, after task 2.

Files: `library/capture/page-text-backfill.ts`, `comment-backfill.ts`, the two service files.
Tests: asking for both numbers at the same time reads each record once; a lock during the walk gives neither number; the number of pages is what it was.

### Task 4. The measurement. Small. Can start now, after task 1, when a test place is free. No change to the product.

Synthetic projects, plain and encrypted: 200, 1,000 and 2,000 videos with 1,000 comments each, and 200 videos with 10,000 each. That is about 3.5 GB for each kind of project (**estimate**); larger cases are worked out from it. Measured: the press, the next unlock, a rebuild, the highest memory, the size of the index, a search with two words. The result decides whether question 2 is asked. If memory is the trouble, a ceiling for all searchable comments has to come before the button, as a task of its own.

### Task 5. The button. Full, because it shows the lock and names the audit entry. Small to medium. Waits for question 1, and for tasks 2 to 4.

Files: `ui/components/SavedPagesButton.tsx`, made to serve both; `ui/screens/Library.tsx:1037-1041` (the place) and `:546` (the new kind of job must be left out there too, or `:558` shows a line “Working”); `ui/api/library.ts:449-450`; `shared/sources.ts` (words); `ui/screens/AuditLog.tsx:63-66`; `ui/test/service.ts:277`. No new colour; the text of an error goes through `UserText`, as today (`SavedPagesButton.tsx:208`).

Tests: the 13 cases of `SavedPagesButton.test.tsx` for the new button. New: both buttons side by side keep their own number, progress and result; each is tied to its own description (the ids are fixed today, `:200-207`); no line “Working”; the words exactly as approved; the two texts in the audit log; a count that comes too late leaves the button, and a press then works (FR-901, for both buttons).

FR-901 changes no word, so R1089 allows it. But a person sees it, so under R1166 (2) it also stands on the list for the owner. FR-883 (5) needs two more readable names in the same table of the audit screen. It is best done together.

### Task 6. The browser scenario and the check card. Lighter process. Small. After task 5.

Files: `e2e/saved-comments.spec.ts`; new `e2e/plant-older-saved-comments.mjs`, after `plant-older-saved-page.mjs`, which puts in an earlier video while the service is stopped.
Scenario: the search finds nothing; press; the words are found and the names are not; lock and unlock; still found; the button is gone. Then the owner's check card, after a rehearsal (R898).

**In one line:** tasks 1 to 4 need no new word and no answer. Tasks 5 and 6 wait for question 1.

## 8. Risks, what must not break, and what could not be found out

**Must not break:** earlier comments stay out of the search until the press (the three tests of section 3); nothing of an encrypted project is readable after a lock; names stay out of the search; comments files are never rewritten; the button for pages works as before.

**Risks:**

1. **Unlocking a very large project.** With gigabytes of words an unlock could become very slow, or fail on a small computer, and no button takes the press back. Hence the order: measure first, button after.
2. **Names typed inside a comment.** “@name” in a reply belongs to the comment's words. The search finds it, and it is shown even where the rules replace names (`service/routes/sources.ts:327`). That is so today for new videos. No ruling on it was found. Sentence no. 3 speaks only of “the names shown with them”, which stays true. It should be listed and put to the owner apart from this paper, because it concerns all comments.
3. **The 8 MiB limit is in no list of faults.** R1045 (1) set it. It hits just the most discussed videos, new ones too. It should be listed. This button does not solve it.
4. **The button can stay for good** when files cannot be read or are too large. That is on purpose (section 4, “Which videos count”).
5. **A marked video can still be missing from the search without a word:** the reading stops after 15 seconds and its error is swallowed (`library/index/load.ts:138-143`), and nobody reads the errors of an unlock (`library/index/sink.ts:270-276`). That is so today. Right after a press it is unlikely, because the file was just read (**inferred**).
6. **The joining line.** There a change gets its own view of the index with a fixed list of steps (`index/sink.ts:190` on that line). The design uses only `indexSource`, which is on it. A new step would have to be added to the list.

**Could not be found out:**

- real file sizes, real times and real memory; section 4 has only estimates;
- how many such videos the owner has;
- how often one post gives several comments files with the same date;
- whether Build 30 really behaves as its code reads (note dropped on an edit).
