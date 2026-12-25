# The records beside the sorted paper of 47 differences

> Written 25 December 2026 UTC by a reader and corrected by a second one (R1172). NEW-1 to NEW-14 are FR-1116 to FR-1129 in the list. "(session folder)" was a folder on that session's machine and is gone.

Checked 25 December 2026, 16:45 to 16:55 UTC; checked again by a second reader the same day, whose corrections are in the text and listed at the end (C1 …). Reading only. No test, build or typecheck was run, and no repository was changed.

Marks: [ran] I ran it and saw it (here only `git` and searches). [read] I read it in the code, a record or a task. [think] I infer it.
"The paper" is `(session folder)/realtools/real-tools.md`. "The list" is `docs/review/final-review/final-review-list.md`. "The owner's list" is `docs/review/open-decisions-2026-12-25.md`. Both are read on the work branch (head be451323; it differs from 243adc9f only in the handover) [ran].
Code lines are those of `the worktree n1` at the joined line. Short forms are the paper's: Y video tool, G picture tool, M media tools, Z Zotero and Calibre, F Find, B saved pages. "G+3" is the second reader's third extra.
What the real tools do is taken from the readers' papers. I ran none of those tools myself.

**The three things that matter most**
1. FR-1023 (4) and the owner's question C27 point 2 say that highlights made by other programs stay out. When the app reads the Zotero file on this computer, they come in as if made in Zotero. The question must be corrected before it is answered (part 3).
2. The entry FR-1051, the ledger and the owner's list still say "very likely" or "probably" about the check of build 30. It is a possible cause and is not explained (part 3).
3. Nobody has committed anything on the branches of these repairs, so every addition can still go in before the builder starts (part 5).

## 1. Every standing difference and its place

"Part" means: the entry holds the main fault, but not all of it; the rest is in part 2. "No" under "Waits" means that no word of the owner is needed for the repair.

| No. | In a few words | In the list | Branch | Waits for the owner |
|---|---|---|---|---|
| S1 | YouTube video with automatic captions | FR-1025 | wip/fr1025-video-tool, 1 | No |
| S2 | Browser sign-ins readable in the library folder | FR-1074, FR-1076 (9) | no branch; after wip/fr825-private-copies | Only the sentence: D11 row 35 |
| S3 | Picture tool keeps people's details in a plain file | FR-1033 | wip/fr1033-picture-tool, 1 | Only the old rows: C24 point 1 |
| S4 | Place of a post stored in clear text; "liked" | FR-1034 (one word wrong, part 3) | wip/fr1033-picture-tool, 2 | No |
| S5 | Half readable place counts as no place | FR-1106; helper's half FR-1056 | wip/fr1106-unreadable-place; wip/fr1055-real-pictures, 2 | No |
| S6 | Transcript ends at a damaged or joined spot; cut-short recording | FR-1051, FR-1107 (3) | wip/fr1051-whole-recording, 1 and note 2 | Only telling about a cut-short recording: "Not ready to ask yet" |
| S7 | Two languages: passages missing | FR-1052. Part: labels (NEW-13) | wip/fr1051-whole-recording, 2 | No |
| S8 | Zotero online stops for good | FR-1018 (the note with a picture only in FR-1045) | wip/fr1018-zotero-online, 1 | No |
| S9 | Zotero online: regional storage name; over 50,000 entries | FR-1019, FR-1020 | wip/fr1018-zotero-online, 2 and 3 | No |
| S10 | TikTok pictures missing; song in place of sound | FR-1027. Part: posts already stored so (NEW-5) | wip/fr1025-video-tool, 3 | No |
| S11 | Post saved in part can never be completed | FR-1072 | first half wip/fr1029-tool-words (additions); second half no branch | No |
| S12 | Pasted page with many photographs | FR-1081 (1) | wip/fr1078-page-as-seen, 5 | Only the notes: D11 rows 30, 31 |
| S13 | Page that changes its own address | FR-1077 (1) | wip/fr1077-pages-that-move, 1 | No |
| S14 | Extension finds no video on a YouTube channel | FR-1083 (1) | wip/fr1082-extension-details, 3 | No |
| S15 | Long answers on a Mac | FR-1071 | no branch; plan `docs/handoff/briefs/long-requests-on-a-mac-r1171.md`; proof on a Mac first | No |
| S16 | Raw photos, empty place, very large, 16-bit | FR-1055, 1056, 1057. Part: cut-off HEIC, two more forms (NEW-9) | wip/fr1055-real-pictures, 1 to 6 | No; a note for a cut HEIC would |
| S17 | Scans behind a typed page or with a stamp | FR-1059, FR-1107 (1) | wip/fr1059-real-scans, 1 and note | No |
| S18 | Every scan read as English; no language to name | FR-1063 (1), (2) | no branch | Yes: "Not ready to ask yet"; E2 touches it |
| S19 | Find stores incomplete or wrong details | FR-1038 | wip/fr1038-lookup-records | No |
| S20 | OpenAlex's waits and refused key | FR-1039, FR-1050 | wip/fr1039-lookup-limits | Only sentences: D5 point 11 |
| S21 | One link brings many videos | FR-1026, FR-1076 (4). Part: several cameras (NEW-7) | wip/fr1025-video-tool, 2 | No |
| S22 | "Details only" leaves an empty source | FR-1028. Part: thumbnail (NEW-7) | wip/fr1025-video-tool, 4 | No |
| S23 | Lists of an Instagram profile | FR-1035. Part: untrue sentence before "Start" (NEW-8) | wip/fr1033-picture-tool, 3 to 5 | No |
| S24 | Highlights, order of pictures, titles | FR-1036, FR-1073 (3), FR-1015 (1). Part: "TikTok audio" (NEW-8) | wip/fr1033-picture-tool, 6 to 8 | No. The reel listed as a picture post is repaired without a word (point 8); only the sentence of D11 row 33 waits, and it may become needless |
| S25 | What the tools say is read wrongly | FR-1029, FR-1076 (2). Part: NEW-1, NEW-2, NEW-3 | wip/fr1029-tool-words; `-f b` in wip/fr1025-video-tool | Only NEW-2 |
| S26 | Recorded as signed in; several browser profiles | FR-1032, FR-1075. Part: NEW-4 | wip/fr1029-tool-words, 9; FR-1075 no branch | Telling: D5 point 6. Which account: "Not ready to ask yet" |
| S27 | Films: wrong day or hour | FR-1058, FR-1107 (2) | wip/fr1055-real-pictures, 7 to 9; action cameras no branch | No, but action cameras need a rule |
| S28 | Find misses works and free copies | FR-1040 | wip/fr1040-find-ways, 1 to 4 | FR-1040 (1) and (8) |
| S29 | Library links | FR-1041 | wip/fr1040-find-ways, 5 and 6 | FR-1041 (2) only |
| S30 | A review for the book; any work with the title | FR-1047, FR-1048 | wip/fr1038-lookup-records, 11 and 12 | No |
| S31 | Extension stores another page's details | FR-1082, FR-1083 (3) | wip/fr1082-extension-details, 1, 2, 8, 9 | No |
| S32 | No author, date or text on today's pages | FR-1083 (2), FR-1084, FR-1088 (5) | wip/fr1082-extension-details, 4, 5, 10, 11 | No |
| S33 | Saved page does not show what the reader saw | FR-1078, 1079, 1080, 1086 | wip/fr1078-page-as-seen, 1 to 4 and 8; wip/fr1086-extension-picture, 1, 3, 4, 6, 7 | No |
| S34 | Zotero: dates, authors, numbers, names | FR-1022, FR-1021. Part: other fields (NEW-10) | wip/fr1022-zotero-fields; wip/fr1018-zotero-online, 4 | Only NEW-10 |
| S35 | Zotero: four things stay out | FR-1023 ((4) is wrong, part 3). Part: order in EPUB books (NEW-10) | no branch | Yes: C27 point 2 |
| S36 | Calibre: dates, names | FR-1024, FR-1046 (arXiv). Part: NEW-11 | wip/fr1024-calibre | Only the second half of NEW-11 |
| S37 | Reference files; a PDF that came late; untrue answers | FR-1043, 1044, 1045, 1046 | FR-1043 and the RIS half of FR-1046: no branch. FR-1044: wip/fr1022-zotero-fields. FR-1045: wip/fr1018-zotero-online | No; a note about what an RDF file loses would |
| S38 | Untrue records of videos | FR-1030, FR-1076 (3), (5), (6), (7) | wip/fr1025-video-tool, 5 and additions 6, 7 | Note about a smaller video: D5 point 5 |
| S39 | Instagram "share" links | FR-1031. Part: "/s/" links (NEW-6) | wip/fr1025-video-tool, 6 | No |
| S40 | Marks and limits of a transcript | FR-1053, FR-1054, FR-1107 (4) | wip/fr1051-whole-recording, 3 to 5 and note 3 | Second sound track: "Not ready to ask yet" |
| S41 | PDFs as they really come | FR-1060, 1061, 1062 | wip/fr1059-real-scans, 2 to 5 | New reasons on the screen, FR-1063 (3): "Not ready to ask yet" |
| S42 | Refused reel ends the list; profile picture; export | FR-1073 (1), (2), (4) | (1), its end only: wip/fr1033-picture-tool, addition to 4; (4) no branch | (2): E8 row 32 |
| S43 | Captures that need a word | FR-1037, FR-1076 (1), (8) | `!is_live` in wip/fr1025-video-tool; FR-1076 (1) with FR-1006, no track yet | Yes: D5; FR-1076 (8) is missing there |
| S44 | Extension: smaller ones | FR-1085, 1087, 1088 (2) | wip/fr1082-extension-details, 6, 7, 12; wip/fr1086-extension-picture, 2 and 5 | B15 only |
| S45 | Pasted pages: smaller ones | FR-1077 (2) to (5), 1081 (2), (3), 1088 (3), (4) | wip/fr1077-pages-that-move, 2 to 5; wip/fr1078-page-as-seen, 6 and 7 | B22, B23 |
| S46 | Memory guard counts shared memory many times | FR-1088 (1) | no branch | No; a measurement on a Mac first |
| S47 | Small leftovers | FR-1049, 1039 (5), 1064, 1107 (5). Part: F24 (NEW-12), stand-ins (NEW-14) | FR-1049, FR-1064: no branch | F24; the licence look (Part F) |

No standing difference is wholly missing from the list. What is missing are single points inside fourteen of them. [read]

## 2. New entries for the list

Written so that they can be copied. The numbers NEW-1 … are only for this paper.

(NEW-1 and NEW-3 are additions to FR-1029, not faults of their own. Put them under FR-1029, or give them numbers that name it.)

### NEW-1 — Three more answers of the picture tool are read wrongly

Found 25 December 2026 UTC by the second reader of the picture tool; the line for (1) was run with a made-up answer, the public reports were read. (1) Instagram's other way of slowing down is the answer 401, "Please wait a few minutes before you try again". The app knows only 429 and answers of 500 and more (`services/media-worker/ao_worker/download.py:89-91`). It says "The downloader could not read this page. The platform may have changed; updating the capture tools may help.", and a run fails at once instead of waiting. (2) A removed Instagram post answers 400, not 404 (`download.py:101-103`). The app gives the same advice to update, though the post is gone. (3) For TikTok the name of a refused picture holds the post's caption, and the app looks for its words in that name too (`download.py:141-152`). A caption such as "429 days at sea" makes it wait for a limit that is not there, and "How to log in to the archive" makes it ask for a sign-in. It belongs to FR-1029. Being repaired on `wip/fr1029-tool-words`, with sentences that exist.

### NEW-2 — A browser that is not installed, or that Safari's protection closes to the app, is answered with "updating the capture tools may help"

Found 25 December 2026 UTC, run offline on a pretend Mac; the text for Safari was made up after the system's usual refusal. A person chooses "Use my browser session" and a browser that is not on the computer, or Safari while the Mac does not let the app read its files. The video tool stops with "could not find … cookies database" or "Operation not permitted". Neither is among the texts the app knows (`services/media-worker/ao_worker/download.py:85-104`), so it says "The downloader could not read this page. The platform may have changed; updating the capture tools may help." No update helps. No sentence that exists is true here, so it needs one from the owner. This is not FR-1037 (5) and D5 point 6: there the sign-in cannot be read and the capture goes on without it; here the capture stops, with the wrong advice. Listed. Not repaired.

### NEW-3 — A robot check, a copyright block and a full disk get the wrong reason

Found 25 December 2026 UTC, run offline. (1) "Video unavailable. YouTube is requiring a captcha challenge before playback" and "Video unavailable. This video contains content from …, who has blocked it in your country on copyright grounds" both end as "This post could not be found. It may have been removed, or the link may be wrong.", because the words "video unavailable" always mean "removed" to the app (`services/media-worker/ao_worker/download.py:101-103`). The platform's own words stand beside it and say something else. (2) For an empty answer of Instagram the words that are shown stop in the middle of a sentence. (3) FR-1029 already says that a full disk is shown as the platform's fault. One more way to it: the video tool unpacks itself at each start (FR-1076 (9)). When the disk is too full for that, it ends before its work begins, and the app blames the platform and advises an update. Being repaired on `wip/fr1029-tool-words`, with sentences that exist.

### NEW-4 — "Signed in" is recorded for a person who was not signed in; the picture tool reads the sign-ins of every site

Found 25 December 2026 UTC, run offline. FR-1032 names only a sign-in that cannot be read. (1) The same untrue record is made when the browser was never signed in to that site, without any warning, and when the sign-in has expired: the app writes down what was asked for, not what happened (`packages/library/src/capture/link-capture.ts:633`). In a methods section that is a false statement. (2) The picture tool gets the browser's name only (`services/media-worker/ao_worker/download.py:472-473`), so for each single post it reads and decrypts the sign-ins of all sites. With 3,002 made-up ones that took 4 seconds each time; limited to the one site it took none. In a run of 300 posts that is about 20 minutes, and the app reads more than it needs. Being repaired on `wip/fr1029-tool-words`, without a new word. For the video tool cases without any warning do remain: it says nothing when the browser was never signed in to the site. For Safari the limit to one site has no effect.

### NEW-5 — TikTok picture posts that are already stored as a song stay without their pictures

Found 25 December 2026 UTC, run offline. The repair of FR-1027 helps new captures. A picture post that an earlier build saved as a song only is taken as known (`packages/library/src/capture/link-capture.ts:531-532, 564-572`). Its right address then answers that it is already there, and "Refresh existing" brings details only. So no capture can bring the pictures to that source, and no screen removes one stored source to start again (the owner's C2; undoing the whole import that brought it in does). The first answer was run, the part on "Refresh existing" was read. If the post is deleted on TikTok first, they are lost. To be repaired with FR-1072, after the capture branches are joined. Listed. Not repaired.

### NEW-6 — The link that a phone's Share button gives for an Instagram highlight does not work

Found 25 December 2026 UTC, run offline. Such a link has the form `/s/…`. The app does not know it (`packages/core/src/capture/platforms.ts:197-213`) and gives it to the video tool, which reads no pictures. With the browser's sign-in already in use the person reads "This post needs a signed-in session. Try again with 'Use my browser session'." The long address of the same highlight goes to the right tool. (That single highlights cannot be saved at all is FR-1036.) Small. It belongs to FR-1031, on `wip/fr1025-video-tool`.

### NEW-7 — Video tool: two small untrue sources

Found 25 December 2026 UTC; both were run. (1) A YouTube video filmed with several cameras comes in as one source with several videos and pictures, without a creator, and with the day of the capture as its date, because the tool takes the cameras for a list (`services/media-worker/ao_worker/download.py:406-450`). Rare. (2) With "details only" for a whole channel or profile (possible only once FR-1006 is repaired) the small preview picture is stored as the post's main picture, so that a video looks like a picture post (`packages/library/src/capture/link-capture.ts:591`). Being repaired on `wip/fr1025-video-tool`, with FR-1026 and FR-1028.

### NEW-8 — Picture tool: an empty list says "every post listed is already in this project", and a picture post is called "TikTok audio"

Found 25 December 2026 UTC. (1) When a profile gives an empty list, the screen says before "Start": "Nothing new to download: every post listed is already in this project. Starting checks the listed posts for changes and removals." (`packages/shared/src/api/background.ts:189, 201-203`). Nothing was listed. This point was read, not run. (2) A TikTok picture post without a caption gets the title of its song, "TikTok audio #…", because the title comes from the details that were kept (`packages/library/src/capture/snapshot.ts:177`). This point was run offline. Both small. Being repaired on `wip/fr1033-picture-tool`, with FR-1035 and FR-1036.

### NEW-9 — A cut-off HEIC photo gets a viewing copy with a grey lower part, and nothing says so

Found 25 December 2026 UTC by the second reader, run with real photos that were cut on purpose. Of 13 cut files 9 gave a viewing copy whose lower part is grey, with the answer "done"; 4 were refused as not readable. The picture library fills the missing part by itself, and the app does not notice (`services/media-worker/ao_worker/image_proxy.py:69-73`). The original stays as it came. A photo that came incomplete from a phone or a cloud folder looks finished. The branch `wip/fr1055-real-pictures` looks at cut-off files for a crash, not for this. Telling the person needs a sentence from the owner. Listed. Not repaired.

(To add to FR-1057, not as an entry: 16-bit PNG pictures come out white too, and pictures with floating-point values come out black. Both are in point 4 of the branch's task.)

### NEW-10 — Zotero: more fields are left out without a word, and highlights in EPUB books lose their order

Found 25 December 2026 UTC. For (1) a run showed that the court and the language stay out without a line; the other fields were found by comparing the code with Zotero's own list, and the "call number" was added from the code alone. (2) was read, not run. (1) FR-1022 repairs the dates, the numbers and the date of access. Still left out are the court, the reporter with volume and first page, the code, the session, the legislative body, the name and place of a conference, the language, the abstract, the short title, the archive and the place in it, the call number, the organization of a standard, and the format (`packages/library/src/import/zotero-common.ts:39-43, 203-245`). A court case or an archive letter cannot be cited from what came in, and the report of the import does not say so. Most of them need a place in the app; saying it needs a sentence. (2) Zotero gives highlights in EPUB books (and kept web pages, which come in only from the file on this computer) another kind of place number than in PDFs. The app keeps only the kind for PDFs (`zotero-common.ts:143-145, 174-175`), so such highlights stand last, in the order in which they were made, not in the order of the text (`packages/core/src/annotations/sortIndex.ts:43-69`). The repair needs a new place in the stored highlight (`packages/core/src/model/anchor.ts:32` has one for PDFs only), but no word. Listed. Not repaired.

### NEW-11 — Calibre: a second copy of a converted book comes in; language, description, rating and highlights stay out without a word

Found 25 December 2026 UTC with a library made by the real Calibre. (1) When Calibre converts a book to its own format, it keeps the old file as ORIGINAL_EPUB. The app takes both, so the source has two nearly equal files (`packages/library/src/import/calibre.ts:145, 160`). Being repaired on `wip/fr1024-calibre` (point 5). (2) A book's language, description and rating, a person's own columns and the highlights made in Calibre's viewer are not read (`calibre.ts:106-141`), and the import ends without a line about it. Saying so needs a sentence from the owner. (2): Listed. Not repaired.

### NEW-12 — "Test" says "Could not be reached" when Unpaywall refuses the e-mail address

Found 25 December 2026 UTC in Unpaywall's public source and help. Unpaywall refuses a missing address and placeholders such as you@example.com, with the answer 422. Some gmail addresses that look invented are refused too. "Test" has a few answers (`packages/library/src/find/settings.ts:428-455`), none for a refused address, so it says "unreachable". In a run every entry then says "Some services could not be reached, so a free copy may still exist". The person looks for a fault in the network. No test has such an answer (`settings.test.ts:276-309`). Small. A true answer needs a word from the owner. Listed. Not repaired.

### NEW-13 — In a recording with two languages some lines carry the wrong language

Found 25 December 2026 UTC, run with the real speech library. The app names the language for each stretch of 30 seconds, not for each line (`services/media-worker/ao_worker/transcribe.py:154-173, 245-246`). When speakers change language within a stretch, a line can be marked with the other one's. The specification asks for the language of each segment (`docs/handoff/SPEC.md:277`). FR-1052 gives the lines that are read a second time their own language; the lines of the first pass keep the label of their stretch. Small. Listed. Not repaired.

### NEW-14 — Tests: the stand-ins of the download tools promise things that TikTok does not give, and no ordinary test runs the real tools

Found 25 December 2026 UTC. (1) The made-up TikTok details say that a post is "public" (`packages/library/tests/fixtures/capture/tiktok-video.info.json`; `packages/library/tests/fixtures/fake-tools/yt-dlp:77`). The real tool says nothing about it, so the app stores "unknown" while the tests expect "public". (2) The stand-in gives two comments for a TikTok post (`fake-tools/yt-dlp:81-87`); the real tool gives none (FR-1015 (4)). (3) No test that runs by itself compares the app with the real yt-dlp or gallery-dl, and none does it offline with made-up answers. Three checks that a person must start do touch them: `packages/library/src/capture/live.smoke.test.ts` and `services/media-worker/scripts/live_check.py` (real yt-dlp, over the network), and `services/media-worker/packaging/smoke_test.py:1440-1458` (gallery-dl: its version and its list of sites only). That helped FR-1025 to FR-1036 stay hidden [think]. (The owner's D5 point 10 already asks about TikTok's "unknown".) Nothing in the product changes. Listed. Not repaired.

## 3. Entries to correct

1. **FR-1023 (4): the fact is wrong.** [read] The entry is titled "four things stay out" and names "(4) Highlights written by other programs."
   From the Zotero file on this computer they come in. Zotero marks such a highlight as external. The local import does not read that mark (query in `packages/library/src/import/zotero-local.ts:381-384`; no product file names it), and the reader saw one come in like any other. Second reader: "A row with isExternal = 1 comes in like any other in the local import" (`verdicts/zotero-calibre.md:139`). Online the case cannot be told: by the second reader's reading, Zotero's server does not know the mark (no. 23).
   - Title: "Zotero: three things stay out, one comes in unmarked, and nothing says so".
   - New (4): "When the app reads the Zotero file on this computer, highlights that another program wrote into the PDF come in as if they had been made in Zotero. Leaving them out, or marking them, is a decision." That they are still inside the PDF and may show twice at the same place is [think]: leave it out of the entry until somebody has looked.
   - The same wrong statement stands in the **owner's list, C27 point 2** ("and highlights made by other programs"), in the paper's S35, and in the task of wip/fr1022-zotero-fields ("Not to be built: … highlights written by other programs"; harmless there). A new text for C27 is in part 4.
2. **FR-1023 (3)**: "the place of a highlight on a kept web page". Add: "only when the file on this computer is read; online these pages do not come in, and the app says so." The same in C27 point 2.
3. **FR-1051**: "**Severe, and very likely the owner's open report on Build 30** (…)".
   Corrected: "**Severe.** It is a possible cause of the owner's open report on Build 30 (…), not a proven one. That report stays unexplained: a recording that was cut short in copying gives the same picture, and this repair does not help there (FR-1107 (3))." Records: `docs/review/transcript-resume-diagnosis.md:55` ("remain unexplained") and `docs/review/test-build-30.md`. The same over-claim stands in:
   - the owner's list, line 26: "This is probably what you saw in the first check of build 30." Better: "This may be what you saw in the first check of build 30; it is not proven."
   - the owner's list, line 762 (D6): "probably has another cause". Better: "may have another cause".
   - the owner's list, line 1077 (Check A): "The early end probably came from that recording". Better: "may have come".
   - the ledger, line 6341, "This is very likely the owner's report on Build 30". A ledger is not rewritten: say it in the next ruling.
4. **FR-1034**: "hold the place's name, number and address". Corrected: "hold the place's name, its number and its short name in Instagram's address". The street and the coordinates are not passed on by the tool. (The paper's S4 has the same slip.)
5. **FR-1022**: "the author of videos and radio programmes" are lost. Corrected: "the author of some videos and radio programmes is kept, but only as a contributor". Colleagues' names are missing mainly online. The old Better BibTeX file wins only where it was left behind after the move to Zotero's own key.
6. **FR-1024**: "comes in as the day before". Add: "or, from an EPUB 3 file, as the day after; west of Greenwich a book of which only the year is known gets an invented 15 December. So only the year and the month will be kept."
7. **FR-1030 (3)**: "is recorded with the size that was asked for". Add: "A link that is pasted stores no asked size at all; the true size stands only in the details file."
8. **FR-1040 (3)**: "never finds a book that has a subtitle". Corrected: "The subtitle in the question is the smaller half of this; because of (9) no book is found, with or without one."
9. **FR-1056**: "a place that holds nothing". Add: "One form is half filled: degrees and minutes are there and only the seconds are empty. For that form see FR-1106." The failing line is `services/media-worker/ao_worker/location.py:28`, called from `image_proxy.py:91`.
10. **FR-1074**: "the browser's whole cookie file, with the sign-ins of every site". Add: "For Firefox the values are readable. For Chrome, Edge and Brave the values are encrypted, but the names of the sites are not. Safari's file is read where it lies."
11. **FR-1107, last lines**: "(1), (2) and the silent half of (4) need no word and go with the media tracks (…), if their builders have not started yet". Corrected: "(1) and the silent half of (4) are ordered on wip/fr1059-real-scans and wip/fr1051-whole-recording. (2) is on no branch: no rule yet tells a camera that writes its local time from a phone that writes world time." Source: the note in the pictures worktree, ruling 2.
12. **States that are out of date** (all say "Not repaired."):
    - FR-1044: "Ordered on `wip/fr1022-zotero-fields`, as its last commit."
    - FR-1045: "Ordered on `wip/fr1018-zotero-online`."
    - FR-1046: "The arXiv number: ordered on `wip/fr1024-calibre`. The RIS half has no branch."
    - FR-1072: "The first half is ordered on `wip/fr1029-tool-words`: a slow-down or a lost connection in the middle of a post stores nothing of it. The second half has no branch."
    - FR-1073 (1): "That such a list no longer ends as plain 'Finished' is ordered on `wip/fr1033-picture-tool`. That the list goes on past the reel needs a newer tool or another way."
13. **FR-1018**: add the note that stands alone and holds a picture. Today only the end of FR-1045 says it.
14. **FR-1025**: "up to 157 files for one video". Corrected: "157 files for one automatic caption track, 469 when the author gave two tracks of his own" (`verdicts/yt-dlp-single.md:7`, run).
15. **FR-1076 (8)**: "TikTok's captions do not say whether a person or a machine wrote them." Corrected: "The download tool drops TikTok's own mark for it, so the app cannot tell. Machine translations come in too, stored like the author's captions." (`verdicts/yt-dlp-single.md:223`; the tool's loss was read, the storing was run.)

Already right: FR-1021 (5) withdrawn, FR-1040 (8) "the decided rule", FR-1035's sentence on dates, FR-1088 (1), FR-1107 (5). [read]

## 4. For the owner: where each item stands

| Item | Place in the owner's list |
|---|---|
| S18, language of scans and recordings | "Not ready to ask yet", first bullet; E2 asks which languages |
| S2, "never copied or stored" | D11 row 35 |
| P53, P54 (pasted page kept without HTML, PDF, picture) | D11 rows 30 and 31 |
| S26, sign-in that could not be read | D5 point 6 |
| FR-1075, which account | "Not ready to ask yet", first bullet |
| S35, FR-1023 | C27 point 2 — **says something wrong**, draft 1 |
| S43, FR-1037 | (1) D5.1, (2) D5.3, (3) D5.4, (4) D5.5, (5) D5.6, (6) D5.7, (7) D5.8, (8) D5.9, (9) C24.1, (10) D5.2 |
| FR-1076 (8), who made a TikTok caption | **MISSING**, draft 2 |
| B15, capture that fails after the little window closed | A2, answered with (a); G2 point 2 (b) keeps the other way open. No draft needed |
| B22, B23 | Only "a few points … about saved web pages": **no question yet**, draft 3 |
| F9, F13, F24, F27 | Only "a few points about Find": **no question yet**, draft 4 |
| Note for a recording cut short | "Not ready to ask yet", second bullet; draft 5 |
| Licence sentence of ffmpeg (FR-1107 (5)) | Part F, the lawyer's look at the licences. The Intel build is checked first |
| Found here: NEW-2, browser not there or closed | **MISSING**, draft 6 |
| Found here: NEW-9, NEW-10, NEW-11 (what stayed out) | **MISSING**; NEW-10 and NEW-11 in draft 1, NEW-9 in draft 5 |
| Found here: FR-1050, refused key shown in the settings | **MISSING**, in draft 4 |
| Found here: FR-1063 (4), a button that reads one scanned PDF | E2 says only that it does not work; no question yet. Add to "Not ready to ask yet" |

All drafts below need new words or show old ones in a new place, so nothing of them is built before an answer.

**Draft 1, to replace C27 point 2.** The heading of C27 must then be "What does not come along from Zotero and Calibre", here and in the table at the top. Size: (a) small to medium, (b) large.
2. *More things stay out, and nothing says so.*
*Today:* From Zotero these stay out: the tags on highlights, which many people use as codes; and the second half of a highlight that runs over two pages. When the app reads the Zotero file on this Mac, the items of group libraries and the place of a highlight on a kept web page stay out too. Some details of a source stay out too, for example the court, the conference, the archive and the abstract. From Calibre the language, the description, the rating, your own columns and the highlights of its viewer stay out. The other way round: when the app reads the Zotero file on this Mac, highlights that another program wrote into a PDF come in as if you had made them in Zotero.
- (a) The report names what stayed out, in the line that already says "Not imported from Zotero: …", and in the same way for Calibre (recommended). Highlights of other programs still come in. The tags on highlights come in later, as a piece of its own.
- (b) Bring in everything. Large.
- (c) Leave it.
New words: yes, for (a); you read them first.

**Draft 2, a twelfth point for D5.** *The captions of a TikTok video.* (With drafts 2 and 6 the heading of D5 says "thirteen short points", here and in the table at the top.)
Today the captions a person wrote, those a machine wrote and translations by a machine all come in and look alike. The app cannot tell them apart.
(a) Keep them, and say it beside them (recommended). *Draft:* "The app cannot tell whether a person or a machine wrote these captions." (b) Do not save captions from TikTok; then those a person wrote are missing too. (c) Leave it.

**Draft 3, two short points on pages saved by their address.**
1. *A mistyped address, or a site that cannot prove who it is.* Today: "The app could not open the page. Try again later.", though waiting does not help.
(a) Say the reason (recommended). *Drafts:* "There is no site with this name. Check the address." and "This site could not prove that it is the real one, so the app did not open it." (b) Leave it.
2. *What a site learns about the app's own browser.* Today it says openly that it is a browser run by a program, and it names no language. Some sites then send their usual language, often English; some may refuse it [think].
(a) Leave it (recommended): it is honest, and it tells nothing about you. (b) Name English and German, or your Mac's languages. (c) Also use an ordinary browser's name.

**Draft 4, five short points on Find.**
1. *Your library's search page gets only the DOI or the ISBN.* Many libraries' pages do not look these up and then say that they have nothing. (a) Send title, author, year and journal as well (recommended). Your library then learns the title too. No new words. (b) Leave it.
2. *A DOI or an ISBN typed into Find* always ends as "Not found". (a) Look it up as a number (recommended). (b) Say where numbers go. *Draft:* "Find looks for titles. Add a DOI or an ISBN on the Add page." The place would be checked first.
3. *Unpaywall, which finds free copies, refuses some e-mail addresses.* "Test" then says "Could not be reached", and a search says that some services could not be reached. (a) *Draft:* "Unpaywall did not accept this e-mail address." (recommended). (b) Leave it.
4. *A complete reference in a usual style* often asks you to "Choose", also when only one work fits. (a) Leave it (recommended), at least for now: today a review can look like the book itself; that is being repaired. (b) Take a work by itself when title, author and year all fit.
5. *A key that OpenAlex refuses.* A search then says "The search services could not be reached. Try again later." Only "Test" tells you that the key is the reason. (a) Show the words "Did not accept the key", which the app has, beside the key in the settings after a search was refused (recommended). (b) Leave it.

**Draft 5, for "Not ready to ask yet", second bullet.** Add "or when a photo came incomplete".
*Drafts for later:* "This recording says it is {length} long, but only {length} could be read. It may have been cut short in copying." and "The lower part of this photo is missing. The file may have been cut short in copying." The second can be promised only when somebody has shown that the app can notice such a photo; nobody has tried it [think].

**Draft 6, a thirteenth point for D5.** *A browser that is not on your Mac, or that your Mac does not open to the app (Safari).*
Today the app advises you to update the capture tools, which does not help. (a) Say it (recommended). *Drafts:* "{browser} was not found on this computer. Choose another browser." and "Your Mac does not let the app read Safari's sign-in. Choose another browser, or allow the app under System Settings, Privacy & Security, Full Disk Access." (b) Leave it. The path in the Mac's settings must be checked on a Mac.

## 5. What the briefs lack

**At work or not.** [ran] At 16:49 UTC the branches of all these repairs stand at their starting commit (bf87010e; wip/fr1106-unreadable-place at cb2e1d0a). Nothing is committed on any of them.
- Unfinished, uncommitted work of the helpers who were stopped this morning lies in the worktrees of wip/fr1025-video-tool (27 files), wip/fr1033-picture-tool (5), wip/fr1051-whole-recording (2, one is the note), wip/fr1055-real-pictures (3, one is the note), wip/fr1059-real-scans (7, one is the note), wip/fr1018-zotero-online (7), wip/fr1022-zotero-fields (7), wip/fr1024-calibre (3), wip/fr1039-lookup-limits (7) and wip/fr1040-find-ways (8).
- Clean: wip/fr1029-tool-words, wip/fr1038-lookup-records, the four page branches, wip/fr1106-unreadable-place.
- The newest helper's file is from 06:30 UTC; the three notes are from 10:53. So additions can still go in **before** the builder, not as follow-ups. [think]
- One warning. [think] The conveyor took its texts when it was started. A line added to the tasks file now may not reach the builder. Only the tasks of the three media branches speak of a note file; the others say that it no longer exists. Tell the builder in the way the running conveyor really reads.

| Branch | Item of the paper | Now in the task or a note? |
|---|---|---|
| fr1025 | two steps for captions; `--abort-on-error` | Yes: "TWO STEPS, tried with the real tool. Step 1, the video: `--write-subs --sub-langs -all --no-playlist --abort-on-error …`" |
| | "-orig" | Yes: "`-orig` is cut from the language" |
| | Y+7, +8, +9, +11, +12 | Yes: "FR-1030 and further finding 7, one cause"; "one Instagram story (further finding 8 …)"; "a premiere or a past stream gets the day it was shown"; "(further finding 11 …)"; "(further finding 12)" |
| | old TikTok posts stored as a song | **No.** Better in the branch after the three (part 6, A) |
| | G+7, "/s/" links | **Not in the task. But the unfinished work has it, with a test:** `leadsToOnePost` and `toolFor` in the uncommitted `platforms.ts` and `link-capture.ts` accept `/s/…` and give it to the picture tool [ran: git diff]. One line is enough: "G+7: keep what the work left behind does for `/s/…`." |
| | Y26, Y27, stand-ins for TikTok | **Not by name.** Point 0 asks for the real order (Y29) only. The unfinished work changes the TikTok fixture, but not its "public" [ran]. One line is enough |
| fr1033 | both cache settings | Yes: "'-o user-cache=memory' together with '-o cache.file=:memory:'" |
| | `--post-range`, `--post-filter` | Yes: "'max-posts' is WRONG as soon as dates are set … Right, tried with the real tool: '--post-range 1-N' together with '--post-filter …'" |
| | place only where the project hides places | Yes: "The places stay where the rules allow them; do not drop them everywhere." |
| | G+5, G+11 | Yes: "a post without a caption gets an empty title …"; "named after its first picture, not 'TikTok audio #...'" |
| fr1029 | failure of the whole post | Yes: "a slow-down or a lost connection in the middle of a post is a failure of the WHOLE post" |
| | no guessed words | Yes: "Words of the tool that are guesses are not the platform's words" |
| | "ffmpeg is not installed"; `-f b` | Yes: the pattern is given to fr1025 ("The builder of part V adds one pattern"); `-f b` is fr1025's addition 5 |
| | G+3, G+6, G+9 | Yes: "two more real answers belong to this table …"; "Cut the text behind 'Failed to download '" |
| | Y9, browser not there (not in the paper's list) | **No.** It waits for the owner (NEW-2) |
| fr1051 | words about build 30 | Yes, note 1: "Say 'a likely cause'". Better "a possible cause" |
| | length read beside length stated | Yes, note 2 |
| | opposite channels; first sound track | Yes, note 3; the second track is not built |
| fr1055 | point 2 turned round, OverflowError | Yes, note 1: "TURNED ROUND"; "Catch OverflowError as well as ValueError" |
| | next good time; one tag | Yes, note 3 |
| | action cameras | Left out on purpose, note 2 |
| | cut HEIC that ends "done" (not in the paper's list) | **No** (NEW-9). It waits for a sentence |
| fr1059 | stamped scans, `--redo-ocr` | Yes, note EXTRA 1 (a), (b) |
| fr1018 | point 4 (5) out | Yes: "Leave this point out." |
| | note with a picture; every other attachment | Yes: "Point 1 (FR-1018) is wider than the report says" |
| fr1082 | B+1, B+6, B+2, B+3 | Yes, points 8 to 11 |
| fr1078, fr1086 | B+4, B+5 | Yes, points 8 and 7 |

The four page tasks stand in `(session folder)/tracks-pages.json`, not yet in the conveyor's file. Their worktrees are clean. [ran]

## 6. Without a branch

S5's library half now has a branch (wip/fr1106-unreadable-place). FR-1071 (S15) has a plan. Nothing to propose for them. Common to all tasks below: tests first, each seen to fail; two reviews; made-up data only; no commit, comment or report names a model; tests run through the wrapper only.

**A. `wip/fr1072-complete-posts` — S11, S42 (4), NEW-5.** Starts when wip/fr1025-video-tool, wip/fr1033-picture-tool and wip/fr1029-tool-words are joined, in this order.
**Words: none changes. May be built.**
WHAT TO BUILD, IN THIS ORDER
1. FR-1072, second half. A source that is marked as saved only in part is fetched again when the same post is asked for: by its link (`link-capture.ts:531-532, 564-572`) and in a later run of its profile (`profile-capture.ts:743, 820`). Missing files are added to the same source, in their place. The mark goes only when the post came whole. Notes, codes, title and corrected details stay as they are.
2. NEW-5. A TikTok picture post that holds only a sound counts as saved in part, although it carries no such mark. Tell it by its address or its details, never by the sound alone.
3. FR-1073 (4). A project without encryption whose rules hide places refuses its own export as soon as one picture is there (`project-export.ts:492-495`; `mutate.ts:416-424`). The export already takes places out of its copies. Its own act is not refused for that; storing stays refused as today.
TESTS FIRST. A post of three pictures with one missing, then whole; again refused in the middle; deleted meanwhile: what was saved stays. A source the person has edited. An encrypted project. The same post asked for twice at once. For 3: every byte of the export searched for the place.
MUST NOT CHANGE. A whole post is still answered "already there". No file is stored twice. A destroyed file never comes back. A post saved with "details only" or "Audio only" is not taken for incomplete.
LEFT OUT. FR-1073 (1), the reel that ends the list: it needs a newer picture tool, a step of its own. Privacy, so the full process for 3.

**B. `wip/fr1043-reference-files` — S37.** Can start now. `refman.ts` is also read by wip/fr1024-calibre, so join after it.
**Words: none changes. May be built.** A line that says what stayed out would be the owner's and is not built.
WHAT TO BUILD
1. FR-1043. The place of a file is read from `z:path`, and from the old name when there is none (`packages/library/src/import/zotero-rdf.ts:324-327`). The same bounds as today: no file outside the folder of the reference file, no address, no link out of it.
2. FR-1043. Volume, issue, pages, place, edition, series and all people with their roles go to the places the app has. A newspaper article appeared in the newspaper, not in its section.
3. FR-1046, RIS. Month and day are read from DA when PY holds only the year (`refman.ts:1030`: `first("PY", "Y1", "DA")` takes the year and stops). The series of a book comes from T2 and its number of pages from SP (`refman.ts:1036, 1042`), for books only.
TESTS FIRST. Files written by Zotero's own export program (the reader's are under the scratchpad's `realtools/zotero-calibre`), made again with invented works; a file of an old Zotero; RIS files of two other programs, which use the same tags in another way.
MUST NOT CHANGE. BibTeX and CSL-JSON. A second import of an unchanged file finds the same sources and overwrites nothing that a person corrected. Notes of an RDF file: bring them in only if the app's import already has a place for them; else list it.

**C. `wip/fr1088-true-memory` — S46.** After wip/fr1078-page-as-seen, point 5, and the branch of answer A1 (wip/fr904-late-reading): all three change the same guard.
**Words: none changes. May be built, but only after a measurement on a Mac.** If the limit of 1.5 GB itself were to change, its sentence would change too; then it waits.
WHAT TO BUILD. The guard counts memory that several processes share only once (`packages/library/src/capture/page-fetch/fetch.ts:38-85`). On Linux by the kernel's own figure for each process; on a Mac by a figure that is chosen after the measurement. When the true figure cannot be read, today's count is used, never none.
TESTS FIRST. A made list of processes with real shared sizes: 20 pictures pass, 40 do not. A figure that is missing, late or absurd.
MUST NOT CHANGE. The limit; that a page above it is stopped and nothing is saved; how often it looks. A process that vanishes in between is no fault.

**D. `wip/fr1064-real-tools-in-tests` — the offline runs, NEW-14 (3), FR-1064 (2).** The three checks that a person must start (NEW-14 (3)) stay as they are; these are new. After branch A's three.
**Words: none. Tests only. May be built.**
WHAT TO BUILD. For yt-dlp and gallery-dl one test each that runs the real, pinned program against made-up answers on this computer, with the network closed; and one that runs the pinned ffmpeg once. The programs are fetched by the same fixed checksum as in the app and are not put into the repository. Where they are missing the test is skipped and says so; on GitHub a missing program is a failure.
Cases: a YouTube video with captions, one refused; `list=`; a TikTok picture post; an Instagram post of three with one refused; a profile list. The same cases run through the stand-ins, and both must give the same files, the same end and the same lines.
MUST NOT CHANGE. The product; the time of the ordinary test run by more than a minute.

**E. `wip/fr1074-signins-outside` — S2.** After wip/fr825-private-copies is joined.
**Words: none for the repair. May be built.** "Never kept" in place of "never copied or stored" is D11 row 35 and waits. **Until it is answered the old sentence stays untrue for a moment during a capture.**
WHAT TO BUILD. The video tool gets the private folder as its temporary folder in every project, encrypted or not. Its details file is written there first, and the sign-in (`cookies`, `http_headers`) is taken out before the file goes into the library's folder.
TESTS FIRST. During a held capture every file under the library folder is searched for the made-up sign-in; again after a crash, a cancel, a lock; the private folder is empty afterwards and at the next start.
MUST NOT CHANGE. What is stored; captures without a sign-in; what happens when the private folder cannot be made (say how today's rule for working copies applies).

**F. Small ones.**
- FR-1064 (1), a longer list of invented phrases: wait for the licence. No word changes; but more lines can get the mark that exists.
- FR-1049, "Jr." and "III": needs a new field in the record. **Names, citations and perhaps file names that a person sees would change.** These are data, not the app's words. Still, let the owner know first: it is **not to be built** now.
- FR-1107 (2), action cameras: needs a rule first (which cameras write local time). **Dates and titles that a person sees would change** for such films. Not to be built until the rule is written and checked with files of several makers.
- NEW-10 (2), order of highlights in EPUB books: no word, but a new place in the stored highlight, which old libraries do not have. So it is a step of its own after wip/fr1022-zotero-fields, not a last commit on it.
- NEW-13, language of each line: no word. After wip/fr1051-whole-recording.
- FR-1076 (1) goes with FR-1006, for which no track stands in the conveyor yet.

## 7. What I could not settle

- What happens online with highlights of other programs. The local import was run by the reader. By the reader's reading Zotero's server does not know the mark, so the app could not tell them there; nobody ran it.
- Whether an addition to the tasks file still reaches the running conveyor, and whether a helper started after 16:49 UTC.
- Whether the unfinished work in the worktrees is good. I looked only at the changes for S39 and NEW-14 in the video tool's worktree.
- The cause of the short transcript in build 30. Only the owner's recording could show it.
- FR-1049: whether the app's names for files use the part of the name that would change.
- Anything on a Mac or at a live service. The path in the Mac's settings in draft 6 is from memory.
- Whether the export of S5 really lets the place out: the reader read it and did not run it.
- I checked the code lines of the new entries except these, which I took from the readers' papers: `download.py:406-450`, `settings.test.ts:276-309`, `project-export.ts:645-674`, `zotero-local.ts:537-567` and the lines of `fr1055`'s and `fr1059`'s files that only the list names.

## Corrections from the check

By a second reader, 25 December 2026. Reading and searching only; no test was run and no repository was changed. Both lists were searched with other words for every "not listed" and "MISSING": none of the NEW entries is a full double, NEW-3 (3) was one in part. 32 rows of part 1 that say "listed" were compared with their entries, among them S2 to S6 and S42 (private data, loss); they hold. (S24, looked at beside them, was wrong in one point.) All places above are corrected in the text.

- C1. NEW-7: both points were run, not read; what the person gets is added; (2) needs FR-1006 first.
- C2. NEW-5: "only by deleting the source" was untrue for a person, who has no such button. What was run and what was read is now said.
- C3. NEW-14 (3) and branch D: "No test runs the real yt-dlp or gallery-dl" was too strong. Three checks that a person starts exist and are named.
- C4. NEW-8: point (1) was read, not run; the sentence is given whole.
- C5. NEW-10: "with databases of the real Zotero" was too broad: only the court and the language were run in (1), and (2) was read; two fields added; where such highlights really stand; the repair needs a new place in the stored highlight, so part 6 F no longer calls it a last commit.
- C6. Highlights of other programs (top of the paper, part 3 no. 1, draft 1, part 7): true only for the file on this computer. "They may show twice" was a guess and is out of the entry's text.
- C7. New, part 3 no. 14: FR-1025's "up to 157 files" is too low; 469 were seen.
- C8. NEW-4: cases without a warning do remain for the video tool; Safari added.
- C9. NEW-1 and NEW-3 are additions to FR-1029, which already names the full disk.
- C10. NEW-2: how it differs from FR-1037 (5) and D5 point 6.
- C11. NEW-12: the other answers of "Test", what a run says, and the gmail addresses.
- C12. Row S24: the reel's repair does not wait for the owner. "Sixteen" differences with a part missing were fourteen.
- C13. Draft 2 and FR-1076 (8) (new, part 3 no. 15): "TikTok does not say" would have been an untrue sentence on the screen. TikTok has a mark; the tool drops it. Machine translations come in as well. A choice to leave these captions out is added, because R1168 wants no machine translations.
- C14. Drafts 1, 3, 4 and 5: technical words and an entry's number are out; what a person sees today is added; the headings of C27 and D5 and the size of C27 are named; the photo sentence is marked as not yet shown to be possible.

Not checked: the rows S1, S19, S21, S24 to S29, S34, S39 to S41, S44 and S47 were seen only through the NEW entries and corrections, not compared word by word; the tasks of the four page branches, of wip/fr1106-unreadable-place, wip/fr1038-lookup-records, wip/fr1039-lookup-limits, wip/fr1040-find-ways, wip/fr1051-whole-recording and wip/fr1059-real-scans; the ledger, except line 6341; anything on a Mac or at a live service.
