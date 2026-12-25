# The tests' stand-ins beside the real tools: what stands

> Written 25 December 2026 UTC (R1172): every difference between the tests' stand-ins and the real tools, sorted from the reports in this folder. "(session folder)" was a folder on that session's machine and is gone.

25 December 2026. Code: the worktree n1 at bf87010e (unchanged). Read in full: the six reports, the five second readers' papers with their additions, the sixth second reader's verdicts on the media tools, FR-1017 to FR-1076 of the fault list (copy of 92c4ec4e), rulings R1168 to R1170, the briefs of the sixteen repair branches. Left out as asked: FR-1006, FR-1007, FR-840.

**Marks.** [V1] the first reader ran it. [V2] the second reader ran it. [V me] I ran it, offline ((session folder)/realtools/real-tools/look1.py and look1.out). [R] read in the real tool's source or documentation, place named; [R2] by the second reader; [R me] by me. [I] inferred. Nobody asked a live service. Nothing ran on a Mac.

**Short forms.** `worker/` = services/media-worker/ao_worker/. `lib/` = packages/library/src/. `core/` = packages/core/src/. `ext/` = apps/browser-extension/src/. Other paths without a slash at the start are under . `yt_dlp/` = (session folder)/realtool/pkg/yt_dlp/. `gallery_dl/` = (session folder)/realtools/gallerydl/tool/gallery_dl/. Y, G, M, Z, F, B with a number: that finding in the report on the video tool, the picture tool, the media tools, Zotero and Calibre, Find, saved pages. "Y+3": the second reader's third addition to that report.

**Count.** 158 claims. 156 stand. 2 are refuted (Z21, F27). 23 are narrowed, or their repair is corrected (part 3). The second readers add 55 faults. Not in the fault list I read: the six additions on the media tools (M+1 to M+6), the six on saved pages (B+1 to B+6; B1 to B27 have numbers kept from FR-1077 on, their entries are being written), and six on the picture tool (G+3, +6, +7, +8, +9, +11).

## 1. Where two colleagues differed: what I found

1. **A photo with a broken place block (M5).** The first reader names `worker/image_proxy.py:87` as the failing line and says the library takes the block for a place. The second reader names `worker/location.py:28` and says the library takes it for no place. The second reader is right. [V me] "Not a number" passes `dms_to_decimal` and `coarsen` and fails at `location.py:28` (`int(v)`, ValueError), called from `image_proxy.py:91`, outside the `try` that ends at line 85. An infinite value fails at the same line with OverflowError, which nothing catches. [R me] The library takes a place only from two numbers (`lib/extract/exif.ts:113`) or from place words (`:124`); a block that gives no numbers counts as no place (`lib/import/resolve.ts:707-709`). The Canon photo counts as located only through its words "England, United Kingdom" [V2]. See S5.
2. **Build 30 (M1, FR-1051, the brief of `wip/fr1051-whole-recording`).** The list says "very likely", the brief "the likely cause" of the owner's transcript that ends at 0:48. [R me] The records do not: docs/review/transcript-resume-diagnosis.md ends with "remain unexplained"; the owner's report (docs/review/test-build-30.md) says the model, the length of the recording and the build are unknown, and the last try showed "The speech model 'medium' is not installed". [R me] A cancel at a lock writes nothing (`worker/transcribe.py:205-262`), so the lock cannot leave half a text. Four ways to a short text are known now: a damaged spot (S6), a file cut short (S6), speech that gets no text (S7), a screen that keeps the older version (FR-900). None is shown for the owner's recording. The words "very likely" and "likely cause" should go.
3. **Instagram share links (Y11, G10).** One paper says both tools follow them, the other that the video tool has no reader for them. Each is half right. [V me] The video tool's own patterns take none of `/share/reel/<code>`, `/share/p/<code>`, `/share/<code>` and `/s/<code>` (`yt_dlp/extractor/instagram.py:278, 634, 703`). [R me] They fall to its general reader, which follows a redirect if one comes (`yt_dlp/extractor/generic.py:847`). The picture tool has a reader of its own that asks where the link leads (`gallery_dl/extractor/instagram.py:574-586`). So: never read "share" as a name, hand the link on unchanged, and give `/share/p/`, `/share/<code>` and `/s/...` to the picture tool. Whether Instagram answers a program that is not signed in with a redirect, nobody knows.
4. **TikTok's answer 10204 (Y14).** [R me] The two tools read the same answer in opposite ways: "Your IP address is blocked from accessing this post" (`yt_dlp/extractor/tiktok.py:1013-1014`) and "Requested post not available" (`gallery_dl/extractor/tiktok.py:484-485`). The repair of FR-1029 (7) must not show a tool's guess as the platform's own words.
5. **"Maximum number of items" (G19).** The brief of `wip/fr1033-picture-tool`, point 5, says `max-posts`. [R me] `max-posts` cuts the list before any date is looked at (`gallery_dl/extractor/instagram.py:103-110`). `--post-range` and `--post-filter` exist in 1.32.19 (`gallery_dl/option.py:826-847`); the filter comes first, then the count [V2]. The second reader's repair is the right one.
6. **Z21 and F27** are refuted. I read both places (part 3).
7. **Scans (M9).** The brief of `wip/fr1059-real-scans` decides from "the first page without text". [R me] `lib/extract/pdf.ts:186` looks at page 1 only, with a limit of 50 characters (`lib/extract/types.ts:6`). A scan with a stamp line on every page has text on every page, so the brief's rule passes it by; and `--skip-text` then skips every page: the stored text is "[OCR skipped on page(s) 1-3]" [V2; I read the output: (session folder)/realtools/media-tools-check/r3/out/stamp.txt and redo.txt]. See S17.

## 2. The differences that stand, the gravest first

Each: what a person meets; what the product asks; what the real tool does; the smallest repair; the test that fails today and the change to the stand-in. The head line gives the list number, the harm, the size of the repair, whether a word on a screen changes, and the branch.

### Private data and loss

**S1. A YouTube video with automatic captions cannot be saved. A whole channel stops at the first one.** FR-1025 (Y1, Y24, half of Y5). Severe. Size medium. No word. `wip/fr1025-video-tool`, point 1.
- Meets: "The platform is limiting requests right now. Wait a while, then try again." Nothing is saved; the next try ends the same way. Capture profile waits 1, 2, 4, 15, 30 and 60 minutes, then every 2 hours for 12 hours, then pauses; a pasted channel link waits 1, 2 and 4 minutes; a pasted video fails at once [V2]. A refresh of a saved video fails too [V1].
- Asks: `worker/download.py:410` asks `--write-subs --write-auto-subs --sub-langs all` in every job, also "details only" [R me]. `:626-642` fails the job when the exit is not 0 and no finished video is there.
- Real: the order is captions, thumbnail, details, video. "all" holds every machine translation: 157 files for one automatic track. The first refused caption ends the video (`yt_dlp/extractor/youtube/_video.py:4256, 4330-4341`; `yt_dlp/YoutubeDL.py:4493-4494`) [R]. Run offline with made-up answers: the first request is the translation "ab", answer 429, exit 1, nothing kept [V1; V2 on the newest release]. The tool's open reports 13831 and 18244 say that YouTube refuses these [R]. How often is known only from such reports.
- Repair (the second reader's, tried [V2]): two steps. Step 1, the video: `--write-subs --sub-langs -all --no-playlist --abort-on-error --match-filters !is_live`, without `--write-auto-subs`. Step 2, only when the video is saved: `--load-info-json <details file> --skip-download --write-subs --write-auto-subs --sub-langs <the author's languages>,.*-orig --ignore-errors`. A refused caption is then a warning and never touches the video. `lib/capture/link-capture.ts:223-227` must cut "-orig". "Details only" asks no captions. Step 1 also repairs Y4, Y7, Y24, Y28 and the endless wait of Y5. The brief's single call for the author's captions keeps the risk: `--ignore-errors` and `--abort-on-error` exclude each other.
- Test, stand-in: worker test in services/media-worker/tests/test_download.py: a video whose translated captions are refused ends "done" with video and details; today RATE_LIMITED with nothing. Both stand-ins write in the real order, bring the translations when all languages are asked, and can refuse them with 429 before the video. Today each writes one caption after the video (packages/library/tests/fixtures/fake-tools/yt-dlp:155; services/media-worker/tests/fixtures/bin/yt-dlp:54).

**S2. During a signed-in capture the browser's sign-ins for every website lie readable inside the library folder.** FR-1074 (Y+1; Y+10 = FR-1076 (9)). Private data. Size medium. The sentence "it is never copied or stored" (packages/ui/src/screens/Capture.tsx:1430) is untrue: the owner's. Waits for the private folder of decision 38 (b).
- Meets: nothing on the screen. A synced folder or a backup can pick the files up while the capture runs; after a crash they stay until the library is next opened. The tool also unpacks about 75 MB there at every start.
- Asks: `worker/download.py:429-430` gives `--cookies-from-browser`; `worker/jobs.py:127-143` puts the tool's temp folder beside the output, inside `<library>/.tmp/worker-<id>/`.
- Real: the video tool copies the browser's whole cookie file into its temp folder; for TikTok its details file holds the TikTok sign-in until the download ends. After a normal end nothing is left [V2, newest release, made-up sign-ins].
- Repair: the tool's temp folder lies in the private folder outside the library, for every project; the sign-in is taken out of the details file before it enters the library.
- Test, stand-in: a stand-in that, given `--cookies-from-browser`, writes a marked cookie file into its temp folder and a marked `sessionid` into the details file. During and after the job no file under the library holds the mark.

**S3. The picture tool keeps what Instagram says about a person in a plain file outside the library, also for encrypted projects, and uses it again.** FR-1033 (G1, G3). Private data and wrong records. Size small. No word. `wip/fr1033-picture-tool`, point 1.
- Meets: a second capture of a profile shows the text, link and counts of the first. Posts that still exist are marked removed, or removed ones are missed [V1]. The plain file `~/.cache/gallery-dl/cache.sqlite3` names the persons captured.
- Asks: `worker/download.py:458-475` starts the tool with `--config-ignore` and no word about its memory [R me].
- Real: the tool keeps a person's record in its cache file and reads it again [V1, V2; real 1.32.19, invented answers].
- Repair: `-o user-cache=memory` together with `-o cache.file=:memory:`, or a cache file inside the job's folder [V2: both work]. The rows that older builds left stay there: the owner's.
- Test, stand-in: the stand-in keeps the first person it saw in `<home>/.cache/gallery-dl/cache.sqlite3` and gives it again unless both settings are passed. Test 1: capture, change text and count, capture again; expect the new values. Test 2: the job gets a home folder of its own; after a list, reels, a highlight, a post and a TikTok post no file lies under it.

**S4. The place of a post is stored in clear text where the project hides places; the researcher's own "liked" is stored.** FR-1034 (G2). Private data. Size medium. No word. `wip/fr1033-picture-tool`, point 2.
- Meets: in a project that is not encrypted and hides places (the default rule) a post is stored with the place's name, number and address, without a question, although a photo with a place is refused there (`lib/repo/mutate.ts:416-424`) [V2]. An export keeps them in source.json and in the details file [V1]; no screen calls that export today (FR-841) [R2].
- Asks: `lib/capture/snapshot.ts:25-34` removes a fixed list of names; `lib/capture/link-capture.ts:519` tells the rules `hasLocation: false`.
- Real: the tool writes `location`, `location_id`, `location_slug`, `liked`, `coauthors` and `tagged_users` for a post [V1].
- Repair: `liked` and every field about the signed-in person are never stored. The place is taken out before storing only where the project hides places and is not encrypted (docs/handoff/SPEC.md 5.5 asks for "location tags"). In an export the details file and `provenance.platformSnapshot` are treated like the derived files that are left out already (R94).
- Test, stand-in: a fixture in the tool's real form with an invented place, liked, co-authors and tagged people. (a) Plain project, default rule: no file of the library holds the place. (b) Encrypted: stored; an export under "coarsen" or "strip" holds none. (c) "keep": as today.

**S5. A photo whose place block is half readable counts as "no place"; an export would copy the original out with the exact place.** Not listed (M+2). Private data, rare. Size small. No word. New. The worker's half is point 2 of `wip/fr1055-real-pictures`, whose library half must be turned round.
- Meets: nothing. A real Canon photo holds 51 degrees 25.4903 minutes north with seconds 0/0: an exact place. With its place words removed, the library says "may have a place: false" [V2]. Its viewing copy fails (S16), so an export has no clean copy and copies the original (`lib/export/project-export.ts:669-674`: `if (!located) await copyOut(a)`) [R me; the export itself was not run].
- Asks: `lib/extract/exif.ts:113` wants two numbers; `lib/import/resolve.ts:707-709`.
- Real: ExifTool gives an empty latitude for such a block; Pillow reads (51.0, 25.4903, nan) [V2].
- Repair: a place block that is there but gives no two numbers counts in the library as "may have a place, unread", never as no place. The worker drops a block it cannot read and makes the copy (`worker/image_proxy.py:77-95`: also catch what line 91 raises, ValueError and OverflowError). The brief's sentence "an empty block names no place: repair it there too" would open this way wider.
- Test, stand-in: a small JPEG made with Pillow, place block (51, 25.4903, 0/0), no place words. Expect `mayHaveLocation` true; an export under "coarsen" without the original's place; the copy job "done", its bytes without a place. Other forms: one number broken, infinite, sign letters missing, minutes over 60.

**S6. A transcription ends without a word at the first damaged or joined spot; times shift when the sound starts late or has a gap; a recording cut short in copying ends early and says "done".** FR-1051 (M1, M6) and M+4 (not listed). Wrong result. Size large. The loop needs no word; telling a person that a file is cut short needs one. `wip/fr1051-whole-recording`, point 1 (first in the queue, R1169).
- Meets: a transcript that stops after 30, 40 or 50 seconds of a lecture of 203 seconds, with no note [V1, V2]. After a late start or a gap the lines stand 10 or 20 seconds early (60.10 of 70 s and 99.97 of 120 s were read) [V2].
- Asks: `worker/transcribe.py:207` gives the file to the speech library's `decode_audio`; `:210` takes the length from what was read [R me].
- Real: that reader stops at the first packet it cannot decode and does not look at time stamps (faster_whisper audio.py:79-88, 95; PyAV container/input.py:241-255) [R2].
- Repair: a reading loop of the app's own: packet by packet, a damaged packet passed over, silence where time is missing. [V2] The colleague's loop reads the damaged and joined files to about 203 s, the late and the gap file to 70.03 and 120.00 s, healthy files as before. It does not help a file that is cut short (48.51 of 203.28 s): compare the length read with the length the file states (M4A, FLAC, MP3, WAV and MKV state the full length; Ogg and WMA only the cut one) and keep the difference with the transcript.
- Test, stand-in: files made with ffmpeg: a damaged packet in the middle, two joined files, a sound that starts 10 s late, a gap, a file cut at one quarter. Expect the length read to be the true length, and a stored mark for the cut file. Today the tests give the recognizer healthy made sound only.

**S7. In a recording with two languages whole passages are missing, with the default speech model.** FR-1052 (M2; M12 beside it). Wrong result. Size medium. No word. `wip/fr1051-whole-recording`, point 2.
- Meets: in a made talk, two of four English turns inside German get no text; other lines carry the wrong language [V1, V2]. It depends on the length of the turns. Wrong labels remain after the repair [V2].
- Asks: `worker/transcribe.py:219-227` one pass with language "auto"; `:154-173, 245-246` one language for each 30 seconds. docs/handoff/SPEC.md:277 asks "per segment, handling code-switching".
- Real: the speech library follows the language it found first; speech that the voice filter heard gets no line [V1, V2].
- Repair: read once more every stretch of 2 seconds or more where the filter heard speech and no line lies, each with its own language.
- Test, stand-in: a talk in two languages in turns; expect a line in every stretch of speech. The committed test needs a recognizer stand-in that drops the second language, as the real one does.

**S8. Zotero online: one item with a Word file, a picture, a recording, a text file or only a link, or a note that stands alone and holds a picture, stops every later sync.** FR-1018 (Z1, Z+3). Feature broken. Size small. No new word (the existing sentence "Zotero's online service answered with an error. Try again later."). `wip/fr1018-zotero-online`, point 1.
- Meets: after the first such item no sync works again; the status blames the internet connection.
- Asks: `lib/import/zotero-web.ts:823-833` asks for the children of every changed item and of every attachment among them, whatever its kind.
- Real: the server answers 400 for the children of an attachment that is not exactly a PDF, an EPUB or a web page, or that is a linked address (the server's own source) [R, R2].
- Repair: ask for children only where the server allows it; a 400 from Zotero is "answered with an error".
- Test, stand-in: fake-zotero.ts answers 400 with the server's sentence, as the server does. Add a book with a Word file, and a note with a picture: the sync goes on and the next one works.

**S9. Zotero online: the attached files are refused when the storage answers under its regional name; a library with more than about 50,000 entries cannot be read.** FR-1019 (Z2), FR-1020 (Z3). Feature broken; both are read, not run. Sizes small and medium. No word. `wip/fr1018-zotero-online`, points 2 and 3.
- Meets: every file refused; or the first import of a large library ends with an error (up to 50,100 entries come in) [R2].
- Asks: `lib/import/zotero-web.ts:116-130` allows three hosts; `:696-723, 760-773` ask with a growing `start`; `:189` promises 500,000.
- Real: the server's storage library can build the regional name; the server refuses a `start` above 50,000 (its source) [R]. One sync and one file by the owner with a real key would settle both.
- Repair: allow `zoterofilestorage.s3.<region>.amazonaws.com` in a strict form; beyond 50,000 read the keys first and the entries by key.
- Test, stand-in: the table of refused look-alike hosts first. The stand-in sends files to the regional name and refuses a deep `start` (its limit set small in the test).

**S10. TikTok: a picture post behind a "/video/" address is saved as a song only, and the pictures cannot be fetched later; videos are saved with the song in place of their own sound; a short link to a picture post fails; the thumbnail is lost.** FR-1027 (Y2, Y3, Y17 = G9, Y23). Data loss. Size medium. No word. `wip/fr1025-video-tool`, point 3.
- Meets: "created" with one sound file; the "/photo/" link then says "duplicate" [V2]. Through a profile this is met once FR-1006 is repaired; today with a pasted link.
- Asks: `lib/capture/link-capture.ts:216-220` takes the picture tool only for "/photo/"; `lib/capture/profile-snapshot.ts:67` builds "/video/" for every TikTok post; `worker/download.py:49-55, 71` asks `bv*+ba/b`.
- Real: for a picture post the video tool gives only the sound; `bv*+ba` prefers a separate sound, which is the song [V1, V2].
- Repair: when a TikTok link gives only sound and "Audio only" was not chosen, fetch the same post with the picture tool through "/photo/". For TikTok only: `-f b/bv*+ba`, and `b/ba` with `-x` for sound. The second does not mend the first [V2]. Posts already stored as a song stay so; they need a step of their own.
- Test, stand-in: library test: a "/video/" link whose post is a picture post gives the pictures. The stand-in answers a short link to a picture post with the real line "ERROR: Unsupported URL: .../photo/<number>"; for TikTok it writes "<id>.image", not "<id>.webp".

**S11. A post that was saved only in part can never be completed.** FR-1072 (G+2; with the corrections to G5 and G6). Data loss later. Size medium. No word. No branch yet: after the capture branches are joined.
- Meets: "Wait a while, then try again." The next try finds the post already in the project and brings nothing (0 new). If the post is deleted later, the missing pictures are gone.
- Asks: `lib/capture/link-capture.ts:532, 564-572`; `lib/capture/profile-capture.ts:743, 820, 975` (the run waits only after "failed"); `worker/download.py:634-638`.
- Real: when Instagram slows down or the line breaks after the first picture of a post, the tool ends with an error and one file [V2].
- Repair: for the picture tool a slow-down or a lost connection in the middle of a post fails the whole post, as already ordered for a full disk; then the run waits and tries again. And a source stored "in part" may be asked again.
- Test, stand-in: stand-in modes with the real lines: the first picture saved, then "429 Too Many Requests" and "[download][error] Failed to download <file>", exit 4; and a lost connection after the first picture. Expect: the run waits, tries again, and every post is whole at the end.

**S12. A pasted page with many photographs keeps less and less without a word: at 13 photographs the PDF is dropped, at 16 the picture too; when the HTML is over its limit the page has no text, no author and no date.** B16. Data loss. Size small for the measuring; the notes P53 and P54 wait for the owner (R1170). `wip/fr1078-page-as-seen`, point 5.
- Meets: only "Page HTML saved." [V2].
- Asks: `lib/capture/page-fetch/render.ts:140-141` (picture over 25 MB), `:160` (PDF over 50 MB), `:176, 181` (HTML over 5 Mi characters, measured with the page's scripts still in it).
- Real: made pages of the size of ordinary photo reports reach these limits [V1, V2].
- Repair: take the scripts out before the HTML is measured; show the approved notes once the owner has shortened them.
- Test, stand-in: a made page with 13 and with 16 photographs, and one whose scripts alone pass 5 Mi characters. Expect the text kept, and a note for each part left out.

**S13. A pasted page that changes its own address while it opens is not saved at all.** B1. Feature broken: every Wikipedia redirect title [V1; V2 with the real MediaWiki script]; links with campaign words where the site cleans its own address. Size medium. No word. `wip/fr1077-pages-that-move`, point 1 (R1170 changes R1061 (2)).
- Asks: `lib/capture/page-fetch/fetch.ts:168-173, 200, 213` end the run with "no-answer" when the main frame's address is not the answered one.
- Real: sites call `history.replaceState` while loading, or load once more after a cookie check.
- Repair: a change inside the same document is accepted; up to five further documents are followed through the same checks.
- Test, stand-in: the three test cases that expect "no-answer" for such pages are turned round; a page that calls replaceState, and one with a refresh after 2 seconds.

**S14. Extension: "Capture profile as I scroll" finds no video on a YouTube channel.** B2. Feature broken. Size small. No word. `wip/fr1082-extension-details`, point 3.
- Asks: `ext/content/selectors.json:72` reads only `ytd-rich-grid-media a#video-title-link` and `a#thumbnail`.
- Real: 0 of 9 and 0 of 23 videos found on two channel pages that were really captured; `ytd-rich-grid-renderer a[href]` finds them [V2]. The channel's shown name is not found either.
- Test, stand-in: a channel page with the present cards among tests/fixtures/pages, beside the old one.

**S15. On a Mac a long list ends with "The library service could not be reached."; a large profile, channel or playlist can then never be captured.** FR-1071 (G+1). Feature broken; read in the source of the Mac's web view, not tried on a Mac. Size large (one repair in the middle for all such requests). No word. First the proof on a Mac.
- Asks: apps/library-service/src/routes/downloads.ts:53-85: the list before "Start" is one request, answered only when the whole list is read.
- Real: the Mac's web view gives up a request that gets no byte for 60 seconds [R2].
- Test, stand-in: a stand-in list that stays silent for 70 seconds, run in the Mac's web view. On Linux nothing shows it.

### Broken for many

**S16. Raw photos of iPhones, Canon, Nikon and others never get a viewing copy; a photo with an empty place block gets none; very large pictures get none; 16-bit grey scans come out white.** FR-1055, FR-1056, FR-1057 (M3, M5, M15, M19, M20, M21). Feature broken. Size small each. No word. `wip/fr1055-real-pictures`, points 1 to 6.
- Asks: `worker/image_proxy.py:60` closes the file and `:102, 107` read its inner parts afterwards [R me]; `:85, 91` (S5); `:72` catches three kinds of error; `:132-133`.
- Real: two CR2, two NEF, an iPhone DNG and a DJI DNG fail with "seek of closed file" under the default rule [V2]. 16-bit grey TIFF and PNG give a fully white copy, a floating-point TIFF a black one [V2]. A cut HEIC mostly ends "done" with a grey lower part (9 of 13) [V2].
- Test, stand-in: the tests use the one raw file for which the fault cannot show. Add a small TIFF-based raw with an EXIF part and a place part, a 16-bit grey PNG, and a picture over Pillow's limit.

**S17. Scans are not read: behind a typed cover sheet never; before typed pages only page 1; with a stamp or download line on every page never.** FR-1059 (M9) and M+1 (not listed). Wrong result. Size medium. No word. `wip/fr1059-real-scans`, point 1.
- Asks: `lib/extract/pdf.ts:186` decides from page 1 (under 50 characters); `worker/ocr.py:64` passes `--skip-text`.
- Real: `--skip-text` skips every page that has any text; the stored text is "[OCR skipped on page(s) 1-3]". `--redo-ocr` reads the scan and keeps the typed text [V2]. For a PDF with a form it must fall back to `--skip-text` (ocrmypdf _pipeline.py:350-355) [R2].
- Repair: decide from all pages; a page with a picture over most of it and little text needs reading; use `--redo-ocr`; take the tool's remarks out of the stored text.
- Test, stand-in: made PDFs: cover sheet then scan; scan then typed pages; a stamp line on every scanned page; a blank page. fake-ocrmypdf skips pages with text, as the real one does.

**S18. Every scan is read as English; a person cannot name the language of a scan or a recording.** FR-1063 (M10, M12). Wrong result for every scan in another language. Size small in code. Needs a word (a choice of language): the owner's.
- Asks: `worker/ocr.py:20, 65` ask "eng"; `lib/import/ocr.ts:313` queues without languages.
- Real: tesseract reads only the languages it is given [V1].
- Test, stand-in: a German and a Russian scan; expect their letters. The stand-in does not look at the language today.

**S19. Find and the lookups store incomplete or wrong details.** FR-1038 (F2, F3, F4, F5, F12, F14, F15, F19, F25; F+3, +5, +6, +8). Wrong result. Size medium. No word. `wip/fr1038-lookup-records`.
- Meets: "Record complete" without volume, issue, pages or ISSN; titles with tags, after which the right DOI is distrusted; the website that hosts a book as the book it appeared in; an invented 1 January; people a book is about as its authors; "Center, P. R." for an organisation.
- Asks: `lib/find/search.ts:68` (the fields asked of Crossref); `lib/find/candidates.ts:9-19`; `lib/lookup/crossref.ts:85-106`; `lib/lookup/openalex.ts:32-58`.
- Real: the services' published forms [R]. `edition-number`, `language` and `institution` are not valid `select` names; one unknown name gets the whole search refused [R2].
- Test, stand-in: fixtures in the real form (tags in titles, two container titles, `published-print`, `article-number`), and a test that holds the list of allowed `select` names.

**S20. OpenAlex's short "wait" is taken for "today's free allowance is used up"; a Bulk Import then crawls; a refused key makes Find worse than no key.** FR-1039 (F1, F6, F17, F18, F20, F22, F23; F+9), FR-1050 (F+7). Feature broken, hang. Size small to medium. No word. `wip/fr1039-lookup-limits`.
- Asks: `lib/find/search.ts:119-137, 371-378`; `lib/find/people.ts:281, 392`; `lib/lookup/openalex.ts:69-79`; `lib/lookup/http.ts:827-916`.
- Real: only the `reason` "daily_budget" means that the day is spent [R]. The short refusal comes with more than one search in 3 seconds under a new account's key, or from an address shared without a key [R2]. A blocked port 210 of the Library of Congress costs 45.6 seconds for each ISBN [V2].
- Test, stand-in: the stand-in answers 429 with a short wait and no reason. Expect a wait and a second question, no pause for the day.

**S21. One link brings many videos as one source: a video link with "list=", a search, a feed, a hashtag, one Instagram story, a video filmed with several cameras.** FR-1026 (Y4, Y16, Y28), FR-1076 (4). Wrong result. Size small. No new word. `wip/fr1025-video-tool`, point 2.
- Asks: `core/capture/platforms.ts:174` keeps "list="; `worker/download.py:406-450` has no `--no-playlist` [R me]; `lib/capture/link-capture.ts:550-555` reads the first details file in the alphabet.
- Real: `--no-playlist` takes the one video [V2]; it does not help for search and feed pages [R2].
- Test, stand-in: "watch?v=B&list=..." gives one video under B's title; search and feed addresses are refused without starting the tool. The stand-in must be able to give a list for such a link.

**S22. "Details only" can leave an empty source that is never mended.** FR-1028 (Y6, Y25). Data loss. Size small. No word. `wip/fr1025-video-tool`, point 4.
- Asks: `worker/download.py:635`: any file counts [R me]; `lib/capture/snapshot.ts:246` stores an empty title.
- Test, stand-in: a "details only" job whose captions are refused before the details file ends "failed". With `--skip-download` the stand-in still writes captions and thumbnail, as the real tool does.

**S23. Lists of an Instagram profile: 3 to 8 seconds for every picture although nothing is downloaded; reels beyond the end of a short list marked removed; a private profile or an empty list called "The whole profile was listed" and "Nothing new to download"; the maximum counts pictures; dates do not shorten the reading.** FR-1035 (G11, G12, G14, G19, G24). Hang, wrong result. Size medium. No word. `wip/fr1033-picture-tool`, points 3 to 5.
- Asks: `worker/download.py:459` always `--sleep 3-8`, `:462-463` `--range`, `:464-470` `--filter` [R me]; `lib/capture/profile-capture.ts:268, 318, 894, 1296-1297`; the second sentence: packages/shared/src/api/background.ts:189, 201-203.
- Real: `--sleep` waits before each file also with `--no-download`: well over an hour for a large profile [V1]. A removed post answers 400, not 404 [R2]. A list of reels can end early without a line [V1, invented answers].
- Repair: no `--sleep` for a list only; mark nothing beyond the end of a list; `--post-range 1-N` with `--post-filter` (part 1, no. 5). To stop early: `--post-filter "(date >= datetime(...) or (not pinned and abort())) and date < datetime(...)"` [V2].
- Test, stand-in: the stand-in counts its waits, can end a list early with exit 0, reads `--post-range` and `--post-filter` (filter first), and gives a pinned post first.

**S24. Instagram highlights are listed but not one can be saved, and one saved by hand is stored again each time; the pictures of a post stand in the order of their file names; one of several links is kept; reels with their own sound are listed as picture posts.** FR-1036 (G8, G16, G17, G23, G25, G26), FR-1073 (3) (G+5), G+11. Feature broken. Size medium. No word. `wip/fr1033-picture-tool`, points 6 to 8.
- Asks: `lib/capture/profile-capture.ts:317-318`; `worker/download.py:529` sorts by name [R me]; `lib/capture/link-capture.ts:549-555, 587-593`.
- Real: a highlight carries the id "highlight:<number>" and a code shared by all its items; file names do not follow the order; a song has `num` 0; an empty `external_url` hides `bio_links` [V1, V2].
- Test, stand-in: the stand-in gives highlights, numbers out of order, a song first and two links, in the real form.

**S25. What the tools say is read wrongly.** FR-1029 (G4, G5, G6, G7, G15, G21, G22; Y7, Y9, Y14, Y15, Y21, Y22), FR-1076 (2) (Y+6), and not listed: G+3, G+6, G+9. Wrong sentence, in places feature broken. Size medium. No new word; the sentences for members-only, premieres and coming streams are the owner's (FR-1037, point 10). `wip/fr1029-tool-words`.
- Meets: "The platform may have changed; updating the capture tools may help." for a missing sign-in, a lost connection, a slow-down, a removed post, a full disk; "saved no media" for TikTok's refusals; a silent video called "created" when the video tool cannot start; a post called whole although Instagram gave no address for one picture.
- Asks: `worker/download.py:85-104, 141-152` (the patterns, looked for in the whole error line); after exit 0 the lines are not read (`:626`) [R me].
- Real: the real lines differ from the invented ones in the shared cases: "HTTP redirect to login page", "NameResolutionError", the tool's stumble (UnboundLocalError) after a 429, exit 0 with an [error] line for TikTok, 401 "Please wait a few minutes before you try again", 400 for a removed post [V1, V2].
- Repair as listed, with three corrections. Naming the code is not enough (S11). Use `--abort-on-error` and teach `download.py:86` the words "ffmpeg is not installed" [V2]; without ffmpeg ask `-f b`. Do not show a tool's guess as the platform's words (part 1, no. 4).
- Test, stand-in: services/media-worker/tests/fixtures/download-error-cases.json gets the real lines word for word in place of the invented ones ("Log in required", "(404)"). The library's stand-in worker holds the same patterns a second time: change both.

**S26. A capture is recorded as made in a signed-in session although the sign-in could not be read, nobody was signed in, or it had expired; of several browser profiles the tool takes the one used last.** FR-1032 (Y8, G13, Y+3), FR-1075 (Y+2), G+8 (not listed). Wrong result. Size small for the record. Telling the person, and naming the account, need words: the owner's. `wip/fr1029-tool-words`, point 9.
- Asks: `worker/download.py:430, 473-474` give only the browser's name [R me]; `lib/capture/link-capture.ts:633` writes "signed-in-session" because it was asked for.
- Real: on a Mac Chrome, Edge and Brave need the password store; refused, the tool warns, runs signed out and ends with 0 [V1 for the lines; not on a Mac]. "Extracted N cookies" counts all websites; the form `firefox/instagram.com` gives 0 when signed out; the picture tool reads and decrypts the sign-ins of all websites for every single post [V2].
- Test, stand-in: stand-in modes with the real warnings and exit 0. Expect that the record does not say "signed-in-session".

**S27. Films get the wrong day or hour: a phone's film the day of the copy; a film with an impossible date is not imported; an action camera's film is stored 7 hours off; a guessed time zone is stored as the file's own.** FR-1058 (M4, M16, M22) and M+3 (not listed). Wrong result. Size small to medium. No word. `wip/fr1055-real-pictures`, points 7 to 9.
- Asks: `lib/extract/exif.ts:80-97` takes CreateDate before CreationDate; `:98-103` takes the offset from another tag than the time; `lib/import/device.ts:255-268`.
- Real: cameras often store local time in a film's header (ExifTool's documentation) [R2]; the reader's default takes it for world time (exiftool-vendored DefaultExifToolOptions.js:97) [R2]. A public GoPro HERO5 film: header 10:31:43, its own track 17:31 UTC, stored 2017-04-17T03:31:43-07:00 [V2].
- Repair: the time of filming with its zone first; time and offset from the same tag; pass over an impossible time and take the next good one [V2]; no world time from a header without a zone.
- Test, stand-in: small made films with CreationDate only, CreateDate only, both, the years 0000 and 1904.

**S28. Find misses works and free copies that are there.** FR-1040 (F7, F10, F11, F13, F21; F+1). Feature broken. Size medium. No word; a DOI or an ISBN typed into Find (F13) is the owner's. `wip/fr1040-find-ways`.
- Asks: `lib/find/free-copy.ts:94, 131, 401-430`; `lib/find/fetch-file.ts:107, 382-385`; `lib/lookup/openalex.ts:69-79`.
- Real: the Directory of Open Access Books gives the file's address in `dc.identifier`, not where the app looks, so no free book is found; the subtitle is the smaller half [R2]. The Internet Archive sends downloads, books too, to `dn<number>.ca.archive.org` [R]. OpenAlex's word search does not look at authors and wants every word [R].
- Test, stand-in: the stand-in for the Directory loses its invented places and gives the real form; the table of refused look-alike hosts first.

**S29. Library links: the library's name is lost for 75 of the 432 public resolver addresses (17 per cent); two sign-in forms are read wrongly.** FR-1041 (F8, F26; F9 is the owner's). Feature broken. Size small. No word. `wip/fr1040-find-ways`, points 5 and 6.
- Asks: `lib/find/where.ts:102-108, 149-154, 163-172, 207`.
- Real: Zotero's public list of resolvers, run through the app's reading [V1, V2]; keep `profile` too [V2].
- Test, stand-in: the public list as a fixture; each address keeps its naming part.

**S30. Find takes a review of a book for the book; an import takes any work with the same title, whoever wrote it.** FR-1047, FR-1048 (F+2, F+4). Wrong result. Size small. No word. `wip/fr1038-lookup-records`, points 11 and 12.
- Asks: `lib/find/search.ts:74, 76, 832-863`; `lib/import/resolve.ts:435-445, 604-612, 618-624`.
- Test, stand-in: an answer in the real form where the review stands before the book; a file that names another author than the answer.

**S31. The extension stores another page's details for the page shown.** B3, B4 and B+1, B+6 (not listed). Wrong result. Size small to medium. No word. `wip/fr1082-extension-details`, points 1 and 2; the two additions are new for it.
- Meets: after a click from one YouTube video to the next, the first one's date; on sites that change pages without loading, the first page's title, author and date; a Short opened after a video gets that video's title, channel and date; a Short alone and a "/live/<id>" address get none.
- Asks: `ext/content/selectors.json:57-64`; `ext/content/extractors/index.ts:30-35, 44-58`; `ext/content/extractors/youtube.ts:6, 11-16, 20-26`; `lib/extract/html.ts:78, 90, 99`.
- Real: on pages that were really captured the first video's data block stays; a Short's title stands in `yt-shorts-video-title-view-model`; the page of the video before stays hidden in the document [V2; R2 for the hidden page].
- Test, stand-in: no fixture has a Short, a "/live/" address or a page that moved inside itself; tests/fixtures/pages/youtube-watch.html is one page loaded whole.

**S32. The extension reads no author, date or text on today's Instagram and TikTok pages, and no author for YouTube channels with names outside a to z.** B7, B8 and B+2, B+3 (not listed). Wrong result. Size small. No word. `wip/fr1082-extension-details`, points 4 and 5; the two additions are new for it.
- Meets: "tiktok post <number>" without its text; an Instagram post opened over a profile without its author, or with a comment's time as its date [V2, on pages that others really saved].
- Asks: `ext/content/selectors.json:10, 13, 33-35`; `ext/content/extractors/engine.ts:69-78` takes a value only when exactly one element matches.
- Test, stand-in: tests/fixtures/pages/tiktok-video.html:19-27 and instagram-post.html have names and shapes that none of the real pages has.

**S33. A saved page does not show what the reader saw.** B5, B6, B9, B10, B12, B26 and B+4, B+5 (not listed). Wrong result. Size medium. No word. `wip/fr1078-page-as-seen`, points 1 to 4; `wip/fr1086-extension-picture`, points 1, 3, 4 and 6; the two additions are new.
- Meets: the PDF prints every fixed bar and consent banner on every page, over the text; the extension's picture leaves out sticky headings and table heads; text in a box that scrolls by itself: only the first screen; parts that fade in are blank; pictures fetched on scrolling are blank; a page that grows while it is photographed is cut (the picture stops at part 8 of 12); text in page components and frames is missing from the HTML and from the search.
- Asks: `lib/capture/page-fetch/render.ts:39-67, 120-138, 165-177`; `ext/content/screenshot.ts:47-65, 128-154, 196-206`; `ext/content/index.ts:26-38`.
- Real: made pages in the shape of real ones, in a real browser [V1, V2]. The first reader's runs had no network card, which hid the blank pictures [V2].
- Repair as in the briefs, and: wait up to 5 seconds until every picture of the page is complete (a second wait for a quiet network returns at once [V2]); measure the page again after each step.
- Test, stand-in: `lib/capture/page-fetch/render.test.ts:71-87` uses a picture written into the page itself; the extension's test pages never change their height.

### Wrong records, with a smaller reach

**S34. Zotero, both ways: dates of court cases, laws and patents, authors of videos and broadcasts, numbers, colleagues' names, line breaks and typed dates are lost without a word; an old Better BibTeX file wins over Zotero's own citation keys.** FR-1022 (Z5, Z8, Z9, Z10, Z12, Z14), FR-1021 (Z11, Z18, Z19, Z20, Z24). Wrong result. Size medium. No word. `wip/fr1022-zotero-fields`; `wip/fr1018-zotero-online`, point 4 without its (5).
- Asks: `lib/import/zotero-local.ts` and `lib/import/zotero-web.ts`; the lines stand with each finding in the report.
- Real: Zotero's schema and source; a database made from the SQL files of Zotero 10.0.10 [V1, R]. About 50 field names are not read, not 25 [R2].
- Test, stand-in: packages/library/tests/fixtures/zotero/build-fixture.mjs gets the real schema's item types, a "creator", a comment of several lines, a colleague's highlight, and a native citation key beside an old Better BibTeX file.

**S35. Zotero: tags on highlights, the items of group libraries in the local file, the second part of a highlight over two pages and highlights by other programs stay out, and nothing says so.** FR-1023 (Z7, Z13, Z17, Z23). Wrong result, wrong sentence. Needs words or a design: the owner's.
- Asks: `lib/import/zotero-local.ts:213, 364-384, 639-648`; `lib/import/zotero-web.ts:911-933`; packages/ui/src/screens/import/StepSource.tsx:29-30.

**S36. Calibre: the publication date comes in as the wrong day, and 1 January as the year before, east of Greenwich; names with a bar; an author called "Unknown"; an arXiv number is not read.** FR-1024 (Z4, Z6, Z15, Z22; the series from Z16), FR-1046 (Z+8). Wrong result. Size small. No word. `wip/fr1024-calibre`.
- Asks: `lib/import/calibre.ts:131-132` takes the first 10 characters of `pubdate`; `:135-141`.
- Real: a library made with the real Calibre 9.21.0 [V1]. Never keep the day: read in local time, keep year and month [R2].
- Test, stand-in: packages/library/tests/fixtures/refman/calibre.mjs writes dates and names as Calibre does; the tests set a time zone east and one west.

**S37. Reference files: a Zotero RDF file comes in without its attached files and most details; a PDF that Zotero had not yet downloaded at the first import never comes later; three untrue answers of Zotero online; RIS files made by Zotero.** FR-1043, FR-1044, FR-1045, FR-1046 (Z+1, +2, +4, +5, +6, +7, +9). Wrong result. Size medium. FR-1043: the import page says "with the files it links to" (packages/ui/src/screens/import/StepSource.tsx:31): repair it, or the word changes. No branch yet.
- Asks: `lib/import/zotero-rdf.ts:204-211, 333-334`; `lib/import/bulk/run.ts:1472`; `lib/import/zotero-web.ts:222, 462, 562`; `lib/import/zotero-web-account.ts:241-242`; `lib/import/refman.ts:1030, 1036, 1042`.
- Real: Zotero's own exporters and its server's source [R2].
- Test, stand-in: an RDF file as Zotero writes it (`z:path`), a RIS file made by Zotero, a local database whose attachment arrives later.

**S38. Untrue records of captured videos.** FR-1030 (Y10, Y18, Y19, Y20), FR-1076 (3), (5), (6), (7). Wrong result. Size small. No word; a note that a smaller video came is the owner's. `wip/fr1025-video-tool`, point 5.
- Meets: an Instagram reel's account number as the handle, marked "verified"; the wrong post number for a reel with two videos, and the same link stored twice; asked 1080p, got 360p; a trailer saved as the film; a premiere under the day it was put in; a second caption track without its language; a joint video with only the first channel; a private reel's long link as a new source each time.
- Asks: `lib/capture/snapshot.ts:207`; `core/verify/checks.ts:306`; `lib/capture/link-capture.ts:223-227, 531-532, 565`; `core/capture/platforms.ts:202`.
- Test, stand-in: details as the real tool writes them (`uploader_id` a number and `channel` the handle; a height that differs from the asked one; another id than the one asked). No stand-in can answer with another id today.

**S39. Instagram "share" links lead to a post that does not exist.** FR-1031 (Y11 = G10) and G+7 (not listed). Feature broken. Size small. No word. `wip/fr1025-video-tool`, point 6.
- Meets: "This post could not be found." or "This post needs a signed-in session" although the post is there; the phone's link to a highlight ("/s/...") fails.
- Asks: `core/capture/platforms.ts:197-213` reads "share" as a person's name.
- Real and repair: part 1, no. 3.
- Test, stand-in: in platforms.test.ts the three share forms have no post number and keep their address. A stand-in that knows a share code only through its redirect and answers 404 for "/p/<share code>/".

**S40. Marks and limits of a transcript.** FR-1053 (M7, M17), FR-1054 (M14), and M+5 (not listed). Wrong sentence, hang. Size medium; the change for the memory is large. No word. `wip/fr1051-whole-recording`, points 3 to 5.
- Meets: rightly written sentences marked "Possibly invented text over silence" (7 of 47 lines with the default model) [V2]; a sentence around a long pause as one line marked "Outside detected speech"; about 3.3 GB of memory for each hour; a stereo recording whose two channels are opposite gives no line at all, and only the first sound track of a film is read [V2].
- Asks: `worker/hallucination.py` (no-speech above 0.6); docs/handoff/SPEC.md:461 asks for the voice filter too; `worker/transcribe.py:207-227`.
- Test, stand-in: made recordings: speech with a pause of 5 seconds; opposite channels; an hour of sound for the memory.

**S41. PDFs as they really come: a digitally signed scan is refused as "not a readable PDF"; failures that cannot pass are tried three times; older Chinese, Japanese and Korean PDFs are read as empty; on a Mac a tesseract installed with Homebrew is not found.** FR-1060, FR-1061, FR-1062 (M8, M11, M13, M18). Feature broken. Size small to medium. No word (new reasons on the screen are the owner's). `wip/fr1059-real-scans`, points 2 to 5.
- Asks: `worker/ocr.py:24, 62-69`; `lib/extract/pdf.ts:89-109`; apps/library-service/scripts/build.mjs:92; `worker/tools.py:121-129, 376`; apps/desktop/src-tauri/src/helper_env.rs.
- Real: the real ocrmypdf 17.14.1 and tesseract [V1, V2]; two public pdf.js test files [V2]; Homebrew's own documentation for the PATH [R2]. The Mac half is read, not run.
- Test, stand-in: a signed PDF made in the test; a PDF with an older character map; a PATH without Homebrew's folder.

**S42. Picture tool: one reel that Instagram lists but refuses ends the list in every run, and the screen says "Finished"; the picture of a profile is kept only as an address that stops working; the export of a project without encryption is refused as soon as it holds one picture.** FR-1073 (1), (2), (4) (G+4, +10, +12). Feature broken. Size small to medium. (2) is the owner's. No branch yet.
- Asks: `lib/capture/profile-capture.ts:307-322, 988-1039`; `lib/capture/profile-snapshot.ts:165`; `lib/export/project-export.ts:492-495`; `lib/repo/mutate.ts:416-424`.
- Test, stand-in: a stand-in list of reels with one refused in the middle. Expect the rest listed and the list not called whole.

**S43. Captures: what needs the owner's word.** FR-1037 (ten points), FR-1076 (1) and (8). Y5: a job for a live stream runs until the stream ends; step 1 of S1 passes it by with `!is_live` and the general sentence. Y12: the dates of YouTube comments are estimates, shown to the minute. Y13: comments without a limit. Y19, G18: smaller than asked, and nothing says so. G20: "updating the capture tools may help" cannot help for pictures. TikTok's captions do not say whether a person or a machine wrote them.

**S44. The extension: smaller ones.** B13: likes, views and comments are read, sent and then thrown away, although docs/handoff/SPEC.md:262 names them (`wip/fr1082-extension-details`, point 6). B11: on a tab that shows a PDF it says "Captured", but one screen of the viewer is kept (`wip/fr1086-extension-picture`, point 2). B21: an address over 2,048 characters. B27: a day of difference. B15: a capture that fails after the popup has closed is told to nobody (`ext/background.ts:132, 154-156`); the owner's. Size small each.

**S45. Pasted pages: smaller ones.** B17: the stored page.html of an older character set is unreadable outside the app. B18: a consent page of ordinary length gets no note. B19: the address of a picture or a film reads "looks empty or blocked". B20: a letter file that never arrives ends in "The app's browser stopped unexpectedly" and nothing is saved, in two cases only [V2]. B24, B25. For the owner: B22 (an invalid certificate or a mistyped name reads "Try again later") and B23 (the browser calls itself HeadlessChrome and names no language). `wip/fr1077-pages-that-move`, points 2 to 5; `wip/fr1078-page-as-seen`, points 6 and 7.

**S46. Pasted page: the memory guard counts shared memory many times, so pages with about 20 to 35 photographs are refused with a number they did not reach.** B14. Feature broken. Size medium. No word. No branch ("not yours" in both page briefs); after S12; near FR-904.
- Asks: `lib/capture/page-fetch/fetch.ts:38-85` adds the resident size of every browser process and ends the run above 1.5 GiB.
- Test, stand-in: a `ps` list with real shared sizes; the present test uses made numbers that share nothing.

**S47. Small leftovers.** FR-1049: "Jr." and "III" are dropped; there is no place for them yet. F16: Elicit's "your plan has no access" is shown as "did not accept the key" (`wip/fr1039-lookup-limits`, point 8); its 402 needs a word. F24: Unpaywall refuses some e-mail addresses; the owner's. FR-1064 (M23: the list of invented phrases is short and nearly only English; M24: the pinned ffmpeg is never run on GitHub). M+6, not listed: the tool card's licence sentence (`worker/toolpins.py:300`, "GPL") is untrue for the pinned Linux build, which reports `--enable-nonfree` and "not legally redistributable" [V2]; a word or another build: the owner's. Y26, Y27, Y29: the stand-ins say "public" for TikTok, give two TikTok comments where the real tool gives none, and fail in an order the real tool cannot produce; repaired with point 0 of the capture branches.

## 3. Refuted, and narrowed

Refuted:
- Z21, a key that may read the library but not its files: there is no such key. The right to a library gives the right to its files ((session folder)/realtools/zotero-calibre/dl/src/dataserver/model/Key.inc.php:153, 684-692) [R2, R me]. The stand-in invents it (fake-zotero.ts:264, 581, 904). FR-1021 (5) is withdrawn; point 4 (5) of the brief of `wip/fr1018-zotero-online` goes too.
- F27, a reference in a usual style always asks "Choose": a decided rule, not a fault (docs/superpowers/plans/2026-11-13-find-and-acquire.md:450) [R me]; "always" is too strong [V2]. The owner's.

Narrowed or corrected; the claim stands, this part of it does not:
- M1: Build 30 is not explained by it (part 1, no. 2).
- M5: the failing line and the library's reading (part 1, no. 1).
- M9: the switch `--redo-ocr` is needed, not only a better decision (S17).
- M15: a cut HEIC gives no EOFError: 9 of 13 end "done" with a grey lower part, 4 "not a supported image". A public damaged HEIF does give it [V2].
- M16: take the next good time; do not leave the date out [V2].
- Y1: one call is not enough (S1). Y3: its repair does not mend Y2 [V2].
- G2: nobody can send such an export today [R2].
- G5, G6: naming the code is not enough (S11).
- G11: leave the wait out for lists only; the single posts of a "details only" run keep it [V2].
- G12: a removed post answers 400, not 404 [R2].
- G19: `max-posts` is wrong with dates (part 1, no. 5).
- Z14: about 50 names, not 25. Z13: the web-page half only locally. Z8: mainly online. Z19: for each internet address [R2].
- F2: three of the proposed `select` names are not valid [R2]. F10: the subtitle is the smaller half (S28).
- B1: campaign words only where the site cleans its own address. B10: blank only where parts hide again. B14: about 20 to 35 photographs. B20: in two cases only [V2].

## 4. Found equal

- Video tool [V1]: exit codes; file names, also of unjoined files; every option the app gives; the version line; pauses and retries; progress lines; YouTube's and TikTok's title, date, handle and id; a TikTok short link to a video; "Ready-made file" and "Audio only"; the original voice beside a dubbed one; refusals in the real words (private, removed, account closed, age limit); a failed name lookup, a refused proxy, a full disk while downloading; "youtu.be", "/live/", "/embed/" and "/shorts/" links; the five browser names; the stored details hold no media addresses and no sign-ins; the work folder is empty after every run.
- Picture tool [V1]: every option; one details file beside each file; the field names of a post; an exit status that is not 0 for Instagram's refusals; 429 and 5xx at a list or a post; a removed single post; one failed picture of several; `--range` counts files in both; date limits include both days; an empty list marks nothing as removed; signed addresses are taken out; a cut picture is not stored; no run went on for ever.
- Media tools [V1]: the pinned ffmpeg files have the pinned checksums and hold what the worker asks for; 18 real films in three place settings; 19 real HEIC files; about 98 real JPEG and TIFF photos but one; Sony, Canon CR3, Olympus and Fuji raw photos; ExifTool on 50 photos and 18 films; the speech models' files; a natural lecture of 203 s read to its end; FR-877 holds for 24 disguised play lists; a real English scan; a PDF with only an owner password. [V2] Film copies with the pinned ffmpeg hold the place to one decimal, or none; times without a zone are not turned into world time by the camera-folder import.
- Zotero and Calibre [V1, R]: tables and columns of the local database; annotation types and link modes; notes become Markdown; Zotero's folder is found as Zotero finds it; online lists, versions, keys and groups, 403 and 404 for files, zipped files, waiting times; Calibre's tables in a library made with Calibre 9.21.0.
- Find [V1, R]: OpenAlex's key as a Bearer header, and a true daily refusal; Crossref's e-mail in the User-Agent; Open Library; Unpaywall's address and fields; arXiv; Europe PMC's search; Semantic Scholar; the Internet Archive's matching; Elicit's request; the OpenAthens and EZproxy forms; 333 of 432 resolver addresses kept whole; refused downloads (a web page for a PDF, a strange host, over 100 MB, over 3 redirects).
- Saved pages [V1]: pairing in Chromium 159 and Firefox 162 and 128; requests to 127.0.0.1; the browser's limit of two pictures a second; double pixels and zoom; the page put back after a stopped capture; the limits agree on both sides; https through the app's proxy, and redirects; files answered with P57; dialogs closed; a change of the # part; a picture that never arrives; 30 foreign frames; a page behind a password question; windows-1251 and windows-1256 inside the app; the form of the `ps` list.

## 5. What nobody could compare

- Any live service. YouTube, Instagram, TikTok, Zotero, OpenAlex, Crossref and the others were never asked. The answers were made up from what the real tools read, or taken from public source, documentation, reports and pages that others saved. So nobody knows: how often YouTube refuses captions; whether Instagram's answers of today fit the pinned picture tool; whether Zotero's server sends files to a regional name and refuses a deep `start`; whether a share link is answered with a redirect. The owner's hand checks O1, O31 and O32, and one sync and one file with a real Zotero key, would settle these.
- Anything on a Mac: FR-1071 (60 silent seconds), the password store and Safari's permission, the tool's start time, Homebrew's PATH, the pinned Mac builds, ExifTool without Perl, the page browser's memory figures, scroll bars.
- The owner's own recording of Build 30; a natural interview in two languages; the speech model large-v3; recordings of two hours and more.
- Versions: the newest video tool (2026.12.06) beyond one public report; the picture tool's 1.32.20 and 1.32.23 (read only); the page browser 158 (159 ran); Edge; Safari; an installed Firefox add-on; Deno itself; ffmpeg 9.0.2 with the video tool (6.1.1 ran); Zotero 5 and 6.
- The export under "coarsen" or "strip" for S5 (read, not run). The packaged app with the picture tool.
- TikTok's and Instagram's names in the extension's selectors were compared with a few pages that others saved, not with today's pages.
- Not in the product, so not compared: stories, tagged posts and reposts; PubMed, DataCite, DOAJ, Google Books, CORE, WorldCat's own interface.

## 6. Groups for repair

Sixteen branches exist (R1168, R1169, R1170), and the findings fit them. Below: the order, what each brief lacks, and what has no branch.

**First, in this order.**
1. `wip/fr1025-video-tool`, point 1 (S1). Before FR-1006 or with it: once whole channels are listed, each stops at its first video with captions.
2. Private data: `wip/fr1033-picture-tool`, points 1 and 2 (S3, S4). S5: new and small; correct point 2 of `wip/fr1055-real-pictures` first. S2 as soon as the private folder of decision 38 (b) is joined.
3. `wip/fr1051-whole-recording`, point 1 (S6).
4. `wip/fr1018-zotero-online`, points 1 to 3 (S8, S9).
5. `wip/fr1077-pages-that-move`, point 1 (S13); `wip/fr1082-extension-details`, point 3 (S14); `wip/fr1078-page-as-seen`, point 5 (S12).
6. FR-1071 (S15): the proof on a Mac, then the repair in the middle.
Then the rest of each branch.

**One file, three branches.** `worker/download.py` is changed by `wip/fr1025-video-tool` (the video tool's command), `wip/fr1033-picture-tool` (the picture tool's command) and `wip/fr1029-tool-words` (the reading of the result). The two stand-ins of each tool and download-error-cases.json are shared as well. Join them in this order, one after the other, with the tools' tests after each. S11 (FR-1072) comes after the three. For Find: `wip/fr1039-lookup-limits`, then `wip/fr1038-lookup-records`, then `wip/fr1040-find-ways`; the first two change the same lookup files.

**What the briefs lack (the second reader counts).**
- `wip/fr1025-video-tool`: two steps for captions; `--abort-on-error`; "-orig"; the old TikTok cases; Y+7, +8, +9, +11, +12 (FR-1076 (3) to (7)); G+7.
- `wip/fr1033-picture-tool`: both cache settings; `--post-range` with `--post-filter` in place of `max-posts`; the place taken out only where the project hides places and is not encrypted; G+5; G+11.
- `wip/fr1029-tool-words`: failure of the whole post (with S11); no guessed words of a tool as the platform's; the pattern "ffmpeg is not installed" and `-f b` without ffmpeg; G+3 (401 "Please wait a few minutes"); G+6 (400 for a removed post); G+9 (words of a TikTok caption in a file name decide the sentence: look only at the tool's own part of the line).
- `wip/fr1051-whole-recording`: the words about Build 30; the length read beside the length stated (M+4); opposite channels and the first sound track (M+5).
- `wip/fr1055-real-pictures`: point 2 turned round (S5), with OverflowError; point 8: the next good time; point 7: time and offset from one tag, and action cameras (M+3).
- `wip/fr1059-real-scans`: stamped scans and `--redo-ocr` (M+1).
- `wip/fr1018-zotero-online`: point 4 (5) out; point 1 must cover a note with a picture and every attachment that is not exactly a PDF, an EPUB or a web page.
- `wip/fr1082-extension-details`: B+1 (Shorts), B+6 ("/live/"), B+2 (TikTok), B+3 (Instagram over a profile).
- `wip/fr1078-page-as-seen`: B+4 (pictures fetched on scrolling). `wip/fr1086-extension-picture`: B+5 (a page that grows).

**Without a branch.**
- S5, the library's half: small, private data.
- S11 (FR-1072) and S42 (FR-1073 (1), (4)): one branch after the capture branches.
- S37 (FR-1043 to FR-1046): one branch for reference files.
- S46 (B14), after S12.
- FR-1049, FR-1064.
- One offline test for each tool that runs the real program against made answers, so that a stand-in cannot drift again. Both first readers of the download tools left such runs under (session folder)/realtools/.

**For the owner (a word or a decision).** S18 (languages of scans and recordings). The sentence of S2. The notes P53 and P54 (S12). S26 and FR-1075 (the sign-in that was not read; which account). S35 (FR-1023). S43 (FR-1037). B15, B22, B23. F9, F13, F24, F27. The note for a recording cut short (S6). The licence sentence (S47).

**State.** Nothing was changed in any repository. I wrote this file and the folder (session folder)/realtools/real-tools/ (look1.py, look1.out and a copy of location.py). No test suite, build or typecheck was run.
