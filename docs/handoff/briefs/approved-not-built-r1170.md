# Approved, but not in the code: the checked list

> Written 25 December 2026 UTC by a reader (R1170). "You" is the coordinator. Several of its rows are being built since; the current state stands in the handover.

25 December 2026. The code was read in the repository at `bf87010e`, the papers in `docs` at `7121055d` (R1167 included). This is reading only. Nothing was run and nothing was changed.

## In short

- The three lists held 79 lines. Without doubles they are 62 things.
- **8 can be started now** (rows 1 to 8). Four of them are small.
- **2 need one ruling from you first** (rows 9 and 10). They need no Mac and no live site.
- **44 wait** (rows 11 to 54): 13 for a decision of the owner, 14 for words and a place on a screen, 7 for a Mac or a live site, 2 for another piece of work, 8 for a design or a later phase.
- **8 do not hold as listed** (section 4).
- Two gaps matter most. Neither has a number of its own in the fault list.
  1. **A person cannot bring back a backup** (row 11). The app tells people to do so in four places. No screen, route or command does it.
  2. **The app finds damaged files and does not say so** (row 24). It can answer "No files are missing." while a file is damaged.
- Most of the rest is of one kind: the engine can do it, and no screen offers it.
- My advice for today: rows 1, 2 and 3, then row 5. Leave rows 4, 6 and 7 for a quiet time.

## How to read this

A statement without a mark is verified **[V]**: I opened the place named beside it. **[I]** marks a conclusion of mine. Paths in code are below the repository. The papers, all below `docs`:

| Short | Paper |
|---|---|
| L | `handoff/LEDGER.md` |
| DEC | `handoff/DECISIONS.md` |
| PLAN | `PLAN.md`, the working plan of 11 November 2026 |
| OA | `review/owner-answers-2026-12-08.md` |
| OI | `review/open-items-2026-12-25.md` (the fault table) |
| FRL | `review/final-review/final-review-list.md` (the fault list) |
| FRO | `review/final-review-for-the-owner.md` |
| FG | `review/feature-guide-2026-12-21.md` |
| DES | `superpowers/specs/2026-11-09-research-workbench-design.md`, approved 9 November 2026 |
| FND | `superpowers/plans/2026-11-09-phase-1-foundation.md`, 9 November 2026 |
| CAP | `superpowers/specs/2026-12-03-capture-more-design.md`, approved 3 December 2026 |
| PAGE | `superpowers/plans/2026-12-03-paste-an-address.md` |

Three rules decide what may start:

- R1029 (L:4413, 10 December): the owner reads every new word on a product screen before it is built. No other listed fault is started without the owner's choice.
- R1089 (L:5056, 16 December): a listed fault may be repaired without asking when no word on any screen changes.
- R1166 (2) (L:6281, 25 December): everything else in the fault table that a person would see goes to the owner.

## 1. Can be started now

| No | What | Approved | What is missing | What blocks it | Size |
|---|---|---|---|---|---|
| 1 | A README for `packages/core`, `packages/library`, `packages/shared` and `e2e` | DES:616 (9 Nov): "README.md per package with plain-language purpose, how to run, how to test". Also FND:859. | None of the four has one, on any branch. All other packages do. Also, `README.md:45` is out of date: it says that the app's end-to-end suite does not exist yet. | Nothing. It is no product screen. `packages/ui/README.md` can serve as the model. | small |
| 2 | The promised line in the next build's note: an older build cannot change a project once "Pasted addresses" is on | OA:62 (8 Dec): "(a) Accept this; the build's note says so." | It stands in no draft and in no note. The last request is number 30 (`apps/desktop/mac-build-request.json`). | Nothing for the draft. Use the text that the owner has read, `review/test-build-27.md:322-327`. It reaches the owner with the next numbered build. | small |
| 3 | The word "UTC" at the last places that show a raw time (FR-807 (1), (2)) | Decision 37 (c), 3 Dec: R824 (L:2864-2876), DEC:332. The option that the owner chose says that the screens add the word "UTC". | `packages/ui/src/screens/AuditLog.tsx:85, 88, 119, 186, 451`; `GovernanceSettings.tsx:1958-1959`; `packages/shared/src/api/destruction.ts:178, 183`. Names of files set aside as damaged, all in `packages/library/src`: `app-settings.ts:52-54`, `old-copies.ts:108-110`, `registry.ts:69-79`, `import/watch.ts:3073-3075`, `import/approved-folders.ts:104-106`, `import/watch-choices.ts:124-126`. Table: OI:119, 225. | Nothing from the owner. These places were only left for a later round (DEC:370). Two small calls for you. (a) R1166 (2) would send this to the owner, but the owner has answered it, and OI:119 says so too. (b) The form: `eventStamp` (`packages/core/src/dates.ts:38-40`) drops the seconds that the audit log shows today. In a certificate add the word only; a new heading there is the owner's (OI:130). Leave the command line's JSON as it is. | small |
| 4 | A photo's exposure is read and kept | DES:279 (9 Nov): "capture time with time zone, device make/model, lens, exposure, GPS, orientation" | `packages/library/src/extract/exif.ts:76-140` does not read it. `packages/core/src/model/asset.ts:72-87` has no field for it. | Nothing for reading and keeping it. A label on a screen would be a new word. FND:547, of the same day, leaves exposure out of its list. Photos already in the library are not read again. An older build can open the record; it may drop the new values when it writes the record again [I]. | small, low worth |
| 5 | The test suites run on a Mac (Task 59) | PLAN:548-554 (11 Nov) | The planned `mac-tests.yml` is on no branch. There are only `ci.yml` (Linux) and `desktop-macos.yml` (build and start check). | PLAN:912 says "held", for the owner's word on Mac build minutes, "private repository, 10× rate". That reason is gone. The repository is public since 17 Nov (L:2064), and "standard machines cost nothing" (R631, L:2472). Write one line about it into the ledger, then start. If you would rather not settle that yourself, it is one question to the owner. It needs GitHub's Mac, not the owner's. Start it with a request file, as the Mac build does; a run by hand needs the file on `main`. FR-857 (OI:55) waits for it too. | medium; how many tests fail there is unknown |
| 6 | A late cancel of a sign-in search undoes a new start (FR-734 (2)) | "Merge and keep building please", 24 Nov: R502, R503 (L:2214, 2216). Also R1089. | `packages/ui/src/screens/FindAcquire.tsx:285-305`; `apps/library-service/src/routes/your-library.ts:318-331`. Table: OI:174. | Nothing. Nobody would see the repair. The fault is very rare. The case "the window was closed" does not belong to it: R782 (L:2774) leaves that. It is also one of the points of row 8. | medium, low worth |
| 7 | Zotero's timer moves onto the shared timing core | CAP:44 (3 Dec): it "moves onto the core later, as its own small step". R826 (L:2891). | Only `apps/library-service/src/profile-checks.ts:73, 200, 240` uses the core. `apps/library-service/src/zotero-sync-scheduler.ts` still has its own timer. | Nothing. The design itself warns that a change here "risks what works for no gain you would see". | medium, low worth |
| 8 | Repairs of listed faults that change no word (standing permission) | R1089 (L:5056, 16 Dec): "Allow no-word repairs". | The table has 81 points whose repair nobody would see. Fifteen were picked on 25 Dec, and thirteen of them stand (R1167, L:6292). 66 are left. | Nothing for most of them. By their own text 23 of the 66 wait for decision 38, for Windows, for a Mac or for the owner, or need no repair. So at most 43 can be picked [I]. I would take the wrong results first [I]: FR-623 (3), FR-799 (4), FR-814, FR-820 (1), FR-911 (OI:75, 80, 84, 85, 94), then FR-866 (OI:63). Points about data loss, privacy, keys, the lock, the audit log or the rules need two adversarial reviewers. FR-900 is excluded by name (L:5058). | large as a whole; most are small |

## 2. One ruling from you first, and nothing else

| No | What | Approved | What is missing | The ruling | Size |
|---|---|---|---|---|---|
| 9 | A destroyed file has no mark in the review queue (FR-867) | The words "destroyed on Dec 7, 2026": OA:13, R931 (L:3670), 8 Dec. | `packages/ui/src/screens/import/ReviewQueue.tsx:2332-2341` shows only name and type. The words are made in `SourceDetail.tsx:163-171`. Table: OI:136. | Does the approval cover this second list of files? The question to the owner was about the source's own list (FR-846). FRL:1007 says "the same words … once the owner has read them", and the owner has read them. But R1166 (2) sends it to the owner. One line in the owner's list would settle it as well. Once FR-839 is built, people will meet it more often (`handoff/briefs/designs-r1166/fr839-destroy-the-texts-too.md:274`). | small |
| 10 | A pasted page does not say why its PDF or its picture is missing (P53, P54) | OA:47 (8 Dec). Words: PAGE:489-490. | The two sentences are only constants (`packages/shared/src/api/page-capture.ts:126-127`). The page browser reports both cases (`packages/library/src/capture/page-fetch/render.ts:141, 160`). The screen drops them (`packages/ui/src/components/PageCaptureOutcome.tsx:71-72`), and tests hold that (`PageCaptureOutcome.test.tsx:26-48`). A person sees "Picture saved." and is not told why there is no PDF. | Each sentence also says that the text was kept. The app cannot know that when it answers: the text is made after the answer (R847 (2), L:3072), and a page with very long HTML gets no text at all (`packages/library/src/capture/browser-capture.ts:416-427`). The owner wants a sentence only "when the app knows that much" (R1068, L:4701). Two ways. (a) Show the sentence once the text is stored: no new word, medium. (b) Ask the owner for the first half alone: small. No paper takes P53 or P54 back. P49, P50, P55 and P56 of the same group are in use. | medium |

**The same kind of ruling, for part of row 8.** Nine repairs would be noticed by a person, but change no word: OI:116, 133, 134, 141, 142, 143, 153, 156, 159 (FR-655 (WB7 M7), FR-852 (6) and (7), FR-883 (1) to (3), FR-923, FR-927, FR-934; all small). By its words R1089 covers them. R1166 (2) sends them to the owner. Which of the two holds?

## 3. Waits, and for what

### 3.1 For a decision of the owner

| No | What | Approved | What is missing | What it waits for | Size |
|---|---|---|---|---|---|
| 11 | **Bring back a backup** | DES:577 (9 Nov): "Encrypted, versioned local backups". FND:683 names the function, PLAN:646-649 (11 Nov) also "the restore route's answer". | The engine is built (`packages/library/src/export/backup.ts:2155`). Only tests call it. No screen, route or command does. The app tells people to restore: `packages/ui/src/components/StatusBanner.tsx:135, 230`, `PendingWritesDialog.tsx:186`, `packages/shared/src/api/interrupted-changes.ts:157`. | "Whether a restore screen belongs to this phase is the owner's decision" (L:794, 12 Nov). After a yes: a route, a screen, words. FR-1008 and FR-1012 (FRL:1663, 1679) and the note at L:835 belong to the same work. **Ask this first.** | medium |
| 12 | Review of the five citation examples (Task 53) | PLAN:701-704 (11 Nov) | All five files in `packages/core/src/citation/__snapshots__` say "PENDING HUMAN REVIEW". | The owner reads `review/citations.html`; 8 entries are flagged (PLAN:1008, FRO:427). No code work before that. | small |
| 13 | A one-time explanation when a capture method is switched on | DES:259 (9 Nov): "shown with a one-time explanation when enabled" | `packages/ui/src/screens/GovernanceSettings.tsx:1156-1260` says what a capture needs. It does not name the platforms' terms or the risk for the account. | FND:32 and 473 speak only of the browser's sign-in, and that explanation is built. The owner says whether that is enough. If not: words. | small |
| 14 | Looking up books in WorldCat | DES:245 (9 Nov): "WorldCat where available" | Only a link is offered (`packages/library/src/find/where.ts:361`). | Decision 19 (FRO:174-178) has no answer. It needs a key from an institution. | small |
| 15 | A Mac app signed with the owner's Apple account (Task 37g) | R122 (L:297), PLAN:597-602 (11 Nov) | PLAN:919: "blocked" | The owner's paid Apple membership. It is needed only before the app is given to anyone else (R151, L:502). | medium |
| 16 | Export of a whole project in open formats | DES:577 (9 Nov): "one-click full project export in open formats". FND:684. | The engine is built (`packages/library/src/export/project-export.ts:445`). Nothing calls it (FR-841, OI:246). | Decision 24 (FRO:334-338) has no answer. Then words. The export and a destruction must not overlap (DEC:440). | medium |
| 17 | A source's consent status, and "identifiable" for one source | DES:472-473 (9 Nov) | The fields exist (`packages/core/src/model/source.ts:49-53`). Captures write "unknown" (`packages/library/src/capture/browser-capture.ts:381`). An import takes "identifiable" from the project (`packages/library/src/import/common.ts:93-96`). No screen sets either. | Decision 23 (FRO:328-332) has no answer. See FR-634 (OI:109) and FR-1002 (FRL:1639). Then words. | medium |
| 18 | Templates for file names, and Latin letters where a disk needs them | DES:186-187 (9 Nov) | The naming code takes a template (`packages/core/src/naming.ts:10-23, 83, 102, 121`). Nothing passes one, and no setting stores one. Nothing turns names into Latin letters (FG:52). | Latin letters: decision 20 (FRO:180-184) has no answer; the advice there is to leave them out. Templates: no paper for the owner asks about them. They need a stored setting, words and a place. | medium |
| 19 | The rest of the Zotero import: notes that stand alone, linked addresses, pictures inside notes, related links | DES:318 (9 Nov) | `packages/library/src/import/zotero-local.ts:14-21`, `zotero-web.ts:56-58` | Decision 16 (FRO:156-160) has no answer. | medium |
| 20 | Text recognition offered as a download on the Mac | R126 (L:301, the owner, 11 Nov), R133 (L:359) | `services/media-worker/ao_worker/toolpins.py:193-203` calls it unavailable. | Decision 17 (FRO:162-166) has no answer. Then a build of the tool on GitHub's Mac, and a look on the owner's. | large |
| 21 | A list of approved profiles, and a check for profiles that may be minors' | DES:351, 356 (9 Nov) | The rules know platforms, not profiles (`packages/core/src/governance/schema.ts:154-162`). FR-816 (OI:102), CAP:77. | The owner decides whether the rules get such a list and such a mark. | large |
| 22 | Transcription by an outside service, where the rules allow it | DES:265 (9 Nov) | No such service in the code. FG:224 says "Proposed". | The question "May anything use an outside service?" (`superpowers/specs/2026-11-25-phase-2-capture-and-media-scope.md:58`) has no answer. | large |
| 23 | The library in step across the owner's own devices | L:906 (12 Nov): "I want 1 2 and 3"; R204 (L:983) | Not planned (PLAN:692). The other two parts are built. | One answer: which devices? Then a design. | large |

### 3.2 For words and a place on a screen

The engine is ready unless a row says otherwise.

| No | What | Approved | What is missing | What it waits for | Size |
|---|---|---|---|---|---|
| 24 | **Say which files are damaged, and check every file on request** | DES:219 (9 Nov): "a sample of file hashes; full check optional". It does not say in words that changed files are named. | The screen checks the content of one file in twenty (`packages/ui/src/api/governance.ts:443-451`). The service could check all (`apps/library-service/src/routes/libraries.ts:531-540`). Files with a wrong size or content are found (`packages/library/src/reconnect.ts:557-582`). `packages/ui/src/screens/MissingFiles.tsx:159-175` shows only missing and online-only ones. FG:55 says so since R1167. | A sentence for damaged files, and one for the full check. It deserves a number in the fault list: today the app knows and is silent. | small |
| 25 | A participant's name and details, and who took part in a session | DES:122-123, FND:343 (9 Nov) | The screen adds an empty participant (`packages/ui/src/screens/Fieldwork.tsx:363`). A session's editor has date, place and notes only (`:47-67`). The service takes both (`apps/library-service/src/routes/fieldwork.ts:53-72, 149-152`). | Words. It matters more than it looks. The app learns from these details which names to replace by codes (`packages/library/src/repo/pseudonyms.ts:45-76`). A participant added by hand has no name that the app could replace [I]. FR-1003 (FRL:1643) is on the same screen. | small |
| 26 | Put a source that is already there into a collection or give it a tag; a tag's colour; move a collection | DES:128-129, FND:342, 758 (9 Nov) | The service takes all of it (`apps/library-service/src/routes/sources.ts:334-349, 535-565`). `packages/ui/src/screens/SourceDetail.tsx:636-643, 806-818` sends title, date and publisher only. Only the review queue can do it. | A place on the screen. The words "Add tag" and "Move to collection" exist (`packages/ui/src/screens/import/ReviewQueue.tsx:2157-2187`). | small |
| 27 | Switch off the daily backup; choose how many are kept | FND:683 (9 Nov): "Automatic daily backup when the app is open (setting, default on)" | The setting and its route are ready (`packages/library/src/repo/backup-settings.ts:10-25`, `apps/library-service/src/routes/projects.ts:210`). Nothing calls the route. | Words. | small |
| 28 | Right advice when the folder with the speech models cannot be read (FR-254 (2)) | R460 (L:2124, 23 Nov), R467 M8 (L:2144) | The worker says it rightly (`services/media-worker/ao_worker/transcribe.py:72-100`). The service replaces it (`apps/library-service/src/errors.ts:243`). The screens say "Remove it and install it again" (`packages/ui/src/screens/TranscriptViewer.tsx:109-110`, `packages/ui/src/api/capture.ts:269`). OI:108. | The owner has not read the worker's sentence. | small |
| 29 | A citation style of one's own | DES:521, FND:668 (9 Nov) | The route is ready (`apps/library-service/src/routes/citations.ts:90-104`). The screens only read styles (`packages/ui/src/api/library.ts:490-491`). | Words. | small |
| 30 | Titles in Latin letters or translated in a citation | DES:523 (9 Nov) | The engine can do it (`packages/core/src/citation/csl-map.ts:83-85, 269-280`). The citation and the reference export are fixed to the original title (`packages/library/src/export/bibliography.ts:153-154`, `refman-export.ts:469-471`). | Words and a choice on the screen. | small |
| 31 | File-name patterns of one's own for Bulk Import | DES:304 (9 Nov): "user-definable". FND:530. | The engine takes them (`packages/core/src/model/import-batch.ts:14, 40`, `packages/library/src/import/bulk/run.ts:634-638, 1194`). No screen or command offers them. | Words. | small |
| 32 | Save a bibliography; export references | DES:538, 605, FND:682, 710 (9 Nov) | The routes are ready (`apps/library-service/src/routes/citations.ts:123, 150`). No screen calls them. References can be exported by command only (`apps/cli/src/commands/export.ts:15-27`). | A place, a button and result texts. The screen must show the sentence approved on 23 Dec (R1154, L:6024-6038; R1155, L:6063). | medium |
| 33 | Page numbers and times in a copied citation | DES:522 (9 Nov) | The engine takes them (`packages/library/src/export/bibliography.ts:273-274`). The screen sends only the source (`packages/ui/src/api/library.ts:492-497`). | Words. | medium |
| 34 | A fuller editor for a source, and its case attributes | DES:98-102 (9 Nov) | The service takes the fields (`apps/library-service/src/routes/sources.ts:57`). The screen shows three. FG:41 says so. | Words and a layout. | medium |
| 35 | Link a source that is already there to a participant or a session | DES:123, 281, FND:343 (9 Nov) | The function is built (`packages/library/src/repo/fieldwork.ts:123`). Only tests call it, and the source route refuses the fields (`apps/library-service/src/routes/sources.ts:57, 342`). Only the phone and camera import makes such links (`apps/library-service/src/routes/import.ts:230-250`). | Words, and a small addition to the service. A withdrawn consent flags linked sources only (`packages/library/src/repo/withdrawn.ts:1-17`). An interview that was dropped in is therefore not flagged [I]. | medium |
| 36 | Read the text of a scan that was dropped in, attached or taken from a watched folder | DES:241 (9 Nov), R97 (L:231) | The route is ready (`apps/library-service/src/routes/sources.ts:513`). Nothing calls it. Only import runs start the reading: Bulk Import and the Zotero sync (`packages/library/src/import/bulk/run.ts:2311, 2392`; `apps/library-service/src/routes/zotero-sync.ts:247`). The code for dropped, attached and watched files (`packages/library/src/import/attach.ts`) never asks for it. | Words. On a Mac it also needs the tool of row 20, or one that is already installed. | medium |
| 37 | Zotero files kept relative to a base folder (FR-132 (2)) | R460 (L:2124, 23 Nov) | The import knows such a folder (`packages/library/src/import/zotero-local.ts:91, 181-182, 490-494, 626`). Nothing can give it one. OI:166. | A field and its words. | medium |

### 3.3 For a Mac or a live site

| No | What | Approved | What is missing | What it waits for | Size |
|---|---|---|---|---|---|
| 38 | Trial build for the stories check (T0) | FRO:2123 (3 Dec); `superpowers/specs/2026-12-03-instagram-stories-comments-design.md:70, 88`; OA:63 (8 Dec) | Not built. | The ledger keeps "the story trial hold" (L:4811). It needs the owner's Mac, two accounts and live Instagram. | small |
| 39 | A check every 12 hours for stories | OA:67 (8 Dec, B3 b) | `packages/shared/src/api/scheduled-checks.ts:10-14` knows daily and weekly. | It comes with row 44. The new choice and changed hints ST6 and ST11 need the owner's reading. | small |
| 40 | The old page takes the sign-in window (FR-734 (4)) | R517 (L:2244), R757 (L:2724). Also R1089. | `apps/desktop/src-tauri/src/library_window.rs:2174-2186` | "It must be proved on a Mac" (OI:78). No words. It could be written today, but not closed. | small |
| 41 | A scheduled check gives up when nobody answers the Mac's question (S19, FR-822) | CAP:62 (3 Dec). Words: OA:35, R901 (L:3450), 7 Dec. | Nothing stops such a check (`packages/library/src/capture/download-run.ts:390-399`). A test holds that. OI:177. | R834 (L:2953) wants the Mac check first: does the Mac ask at all? (FR-822 (2), OI:267) | medium |
| 42 | Search in saved social posts beyond single Instagram picture posts | OA:49 (8 Dec, A b) | `packages/library/src/capture/page-parent.ts:7-9, 33-41`, `browser-capture.ts:315-320` | Saved pages from the live sites. "Equivalent support elsewhere is deferred" (R1050 (1), L:4557). Another way needs a design [I]: the extension already sends the caption (`browser-capture.ts:62, 118`). | medium |
| 43 | **Built, not joined:** "Download location" and the external drive (with FR-908 and the drive half of FR-907) | R1013 (L:4316-4318, 10 Dec), words in R1012 (L:4309-4314); OA:126, 132 (14 and 15 Dec) | Branch `origin/held/external-folder-lookup-check`, `21674da4`: 62 commits, 75 files. The joined line has only `packages/ui/src/components/MissingToolNotice.tsx:149`. | The check with a real drive on the owner's Mac (R1028, L:4409; still open at L:5996). | large, built |
| 44 | Instagram's 24-hour stories | R828 (L:2895, 3 Dec); OA:63, 65-68 (8 Dec) | Only highlights are saved (`packages/core/src/capture/platforms.ts:58, 204-205`). | The hold stands (L:4811). But the Mac check no longer decides **whether** it is built: by B4 (b) it is built even if the poster sees the account. The check now decides what ST2 says. | large |

### 3.4 For another piece of work first

| No | What | Approved | What is missing | What it waits for | Size |
|---|---|---|---|---|---|
| 45 | The notice about the unencrypted copy, beside the other running jobs | OA:92-94, R1060 (2) (L:4647), 12 Dec | It shows for pasted pages only (`packages/ui/src/components/PastePage.tsx:29, 353`; `packages/ui/src/screens/GovernanceSettings.tsx:1205-1216`). | Decision 38 (b). Until then the copies lie in the library's folder (`packages/library/src/worker-client.ts:806-808`), and the sentence would not be true. The new paper has it in its Task 3 (`handoff/briefs/designs-r1166/decision-38b-working-copies.md:238`). | small |
| 46 | "Comments and replies saved: {count}. Some may be missing." | OA:144-152, R1077 (L:4811), 15 Dec | It is not in the code. The count it needs is ready (`packages/library/src/capture/comment-completeness.ts`), and only its test uses it. | The comments of Instagram picture posts. | small |

### 3.5 For a design, or a later phase

| No | What | Approved | State | Size |
|---|---|---|---|---|
| 47 | Zotero's detail readers for web pages; ask the Internet Archive to save a page | DES:247 (9 Nov); CAP:19 (3 Dec): "both can follow" | Not in the code (FG:149). Needs a design, words and live sites. The second sends an address to an outside service, so it needs a rule [I]. | medium |
| 48 | Scheduled checks while the app is closed | R826 (L:2891, 3 Dec), CAP:17, PLAN:1256 | Planned for early January, after a design (`review/project-checklist-2026-12-08.md:58`). The design could be written now. The rest needs the owner's Mac. | large |
| 49 | One source in several projects | DES:91 (9 Nov) | FG:45: "still absent". Needs its own design. | large |
| 50 | Hiding faces, voices and user names in copies | DES:472; FND:861 (9 Nov): "Phase 2, with the media pipeline" | Not in the code. **It stands on none of today's lists of Phase 2.** Put it back on one. | large |
| 51 | Requests of the people studied (GDPR), checks before a deposit, the smallest export (HIPAA) | DES:482-484; FND:861 (9 Nov, Phase 5) | Not in the code. FG:82 names the first one as absent. **PLAN:1259 (Phase 5) names none of them.** | large |
| 52 | The rest of Phase 2 | DES:606 (9 Nov) | Each part needs its own design (`review/project-checklist-2026-12-08.md`, section 4). | large |
| 53 | Phases 3 to 6 | DES:607-610 (9 Nov), PLAN:1257-1260 | Later phases, each with its own plan. | large |
| 54 | Windows app | R122 (L:297, 11 Nov); R825 (L:2880-2884, 3 Dec) | The owner put it after everything else (PLAN:1027). | large |

## 4. Does not hold as listed

| What was listed | Why it does not hold |
|---|---|
| "The page is saved: a picture, a PDF and its text." (P36, OA:46) | The app now lists the saved parts one by one, also when all were saved, and a test holds that (`PageCaptureOutcome.test.tsx:15-24`). R1060 (L:4645, 12 Dec) speaks of incomplete saves, but R1068 (L:4701, 14 Dec) says "committed parts still use R1060". Also the app cannot know "its text" when it answers (row 10). No paper names P36 as withdrawn, so "replaced" is my reading [I]. |
| "… its HTML was not kept: {note}" (P36, second sentence) | The same reading [I]. Also nobody has written the texts for {note}. The existing refusal texts say that a screenshot was kept, which need not be true here. The reason needs new words. |
| "All of them are searchable." (N19, second half) | Taken back because it would be untrue for videos saved earlier: R1044 (4) (L:4515), R1045 (2) (L:4521). New words are waiting already. |
| Destroying one source with its texts | Not approved. "The list entry waits for the owner's word" (OA:24; R935, L:3710). The question now stands in section 6 of `handoff/briefs/designs-r1166/fr839-destroy-the-texts-too.md`. |
| "Recording" as the first word on a destroyed file's line | It was only an example in a question (OA:13). The owner was told of the difference (R938 (4), L:3735; DEC:540). It belongs to FR-827 (OI:123). |
| A field for the approved cloud folders | What was approved is the rule (L:63, DEC:15, 9 Nov), and the rule is built (`packages/core/src/governance/engine.ts:294-302`). It can be used through the text of the rules. No paper asks for a field. One real gap stays: no screen says which name to type, such as "icloud" (`packages/library/src/location.ts:65-105`). |
| Taking a library off the list of libraries | FND:323 names a function, and the function is built (`packages/library/src/registry.ts:264`). No paper asks for a button. |
| A profile's picture itself | DES:333 says "avatar". Its address is kept (`packages/library/src/capture/profile-snapshot.ts:165, 193`). No paper says that the picture itself is meant. |

## 5. Papers that still need a word

R1167 has already corrected the feature guide, the checklist and the handover for most of this. Left:

- `handoff/HANDOVER-2026-12-15.md:44` says about the restore screen "asked on 12 November, never answered". I found only the note "FOR THE OWNER" in the ledger (L:794). The paper for the owner does not ask it. It even speaks of restoring as something that works (FRO:1655, 1824). So it is a first question, not a reminder.
- PLAN:912 still gives the old reason for holding Task 59.
- Rows 50 and 51 are missing from the lists of later phases. FG:75 calls the evidence for hiding faces and voices "incomplete"; there is none in the code.
- `README.md:45`: see row 1.

## 6. Left out, because you have them already

FR-840. FR-845. The tick box and the other parts of FR-839. Decision 38 (b) itself. The button for comments saved earlier. The comments of Instagram picture posts. The questions of R1164 and R1165. FR-997 to FR-1016. Any release, and `main`.

## 7. What I could not establish

- Whether the owner meant R1060 to replace P36, and whether P53 and P54 were meant to stay. No paper says so by number.
- Whether "show as destroyed" was meant for every list of files.
- Whether the owner was ever asked about a restore screen outside these papers.
- Whether decisions 16, 17, 19, 20, 23 and 24 were answered outside these papers. In them I found no answer.
- Whether the 66 points of row 8 all still hold. The table was read against `af85a1f8`. I counted them and did not check them again.
- How many tests would fail on a Mac.
- Whether the drive branch joins cleanly. A colleague's trial merge met conflicts in three files (`apps/library-service/src/main.ts`, `packages/library/src/worker-client.ts`, `MissingToolNotice.tsx`). I did not repeat it.
- Nothing was run. "Nothing calls it" means that a search of the product code found no caller.

As a cross-check I searched the product code for every sentence approved on 8 December. Missing are only the ones named here or left out in section 6, apart from the words of the page browser's trial (P1 to P17). That trial was built, passed on GitHub's Mac and was removed as planned (L:4603, 4727).
