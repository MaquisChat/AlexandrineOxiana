## 24. Added on 3 December: a locked project now stops its jobs and clears their copies, a destroyed text leaves the search index, and encrypted pages and transcripts are sealed while they are stored

This part is round 24. It has six fixes, all of OLDER faults: they are in every build you have, build 23 and `main` included, and all of them are about data safety. Each fix was built by one agent and then attacked by a second agent who had not built it. The builder mended what the second found, and a third agent looked again. FR-829 was small enough for a lighter check: I read the whole change and ran its tests myself. FR-833 needed the most rounds: built, attacked, mended, looked at again, and one more mend from that last look, which I checked myself (see F).

- **Tested together on my side:** yes, in three parts, with nothing else running tests beside it. Passed: 127 of 127 script tests, 75 of 75 tests that must not run as the administrator, both style checks, the build of the screens, 244 browser scenarios, the media worker's 430 tests, the desktop shell's 144, the Linux build, 10 desktop scenarios and the start check. **Of 13,813 unit tests, 13,802 passed, 9 are skipped as always, and 2 failed.** Both failures were faults in tests that came with FR-833, not in the app (see "Where I was wrong", last point). They were mended in the two test files only, and those files pass. I did not repeat the half-hour run of all unit tests after that, because no line of the app changed.
- **Pushed as build request 24** on 3 December at 4:16 pm Central.
- **GitHub's own check and the Mac build:** as before, I cannot read them from here. You can see them on [the repository's Actions page](https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights): the two runs named "Build request 24: …".
- **Not in `main`.** `main` holds build 17. Builds 18 to 24 wait for your word and for a check that has been read.

### First: older faults, in every build you have

| Fault | In build 24 |
|---|---|
| **A page saved with the browser extension into an encrypted project lay unsealed in the library's temporary folder while it was stored.** Its text and its screenshot, for seconds, or for minutes when the post's video is downloaded in between, and after a crash until the folder was next cleaned. FR-821. | **Mended**: see A. |
| **A transcript you had edited lay unsealed there while the edit was stored.** The whole text, a participant's words. FR-824. | **Mended**: see B. |
| **Locking an encrypted project did not stop the media worker's running jobs.** A transcription, a scan reading or a viewing copy went on, and its unsealed working copy of your recording stayed in the temporary folder for the rest of the job. In the tests, in all ten situations tried, something unsealed was left after the lock had answered; one kind of job even stored its result into the locked project afterwards. FR-825. | **Mended**: see C. What it does not cover is said there: the unsealed copy still exists while a job runs. |
| **The desktop shell's rule for which network addresses it may connect to missed seven special-purpose ranges.** FR-829. | **Mended**: see D. |
| **A destruction "with derived files" could miss a derived file stored at the same moment** (an OCR text or a page's text arriving while the destruction was preparing). That file stayed live, searchable and in the next backup, and the certificate did not name it. FR-832. | **Mended**: see E. |
| **The search index kept the words of a destroyed text.** After a destruction with derived files, search still found the source by those words, and in an ordinary (not encrypted) project the words stayed in the index file. FR-833. | **Mended**: see F. |

### What changes for you

**A. A saved page of an encrypted project is sealed while it is stored (FR-821).** The two temporary files, the page's text and its screenshot, are now sealed with the project's key before they are written, in the same format as the project's other files. Stored results are the same bytes as before (the tests check this, with accents and non-Latin text). A project that is locked is refused before anything is written. If a lock arrives in the middle of a capture, you get the same "project is locked" answer as before. You will not notice anything else. A leftover after a crash is now sealed too. Plain (not encrypted) projects work as before. No new sentence.

**B. An edited transcript is sealed while it is stored (FR-824).** The same mend, in the same place in the code and reviewed together with A. No new sentence, no change you will see.

**C. A lock now ends the project's media jobs and clears their working copies (FR-825).**
- When you lock an encrypted project, the app asks the media worker to cancel the project's jobs and removes each job's working folder before the lock answers. Nothing from a cut job is stored into the locked project afterwards. This holds for a transcription (single or from the list), a scan reading, a viewing copy of a photo or a video, a link capture's download, and the unpacked archive of a Bulk Import. Plain projects are untouched.
- **The one new wait:** the lock waits at most 2 seconds for the worker to confirm, and does not wait for the rest of the job.
- In the place of the removed folder the app leaves an empty file, so that a worker that is slow to stop cannot write there. It is removed once the worker says the job has ended. If the worker never says so, the file stays until the app is closed.
- A job cut by a lock is not lost. A transcription runs again, once, when the project is unlocked; an OCR or a viewing copy comes back the way it did before.
- The media worker itself was changed in one place: a cancelled transcription now stops between its stages instead of computing on for minutes.
- **No new sentence.** The sentence you will see for a transcription cut by a lock already existed: "The project was locked before the transcription could finish, so nothing was saved. It runs again when the project is unlocked."
- **What this does not cover.** The unsealed working copy still exists while a job runs. Decision 38 below is where it may lie. It is still inside the library's own folder, as in part 23's option (a). Also not covered: see "Still open" (FR-826, FR-828, FR-831).

**D. The shell's network-address rule (FR-829).** The desktop shell refuses addresses that lead to your own machine or your local network. It now also refuses seven ranges reserved for special purposes that lead nowhere public. You will not see it. A new test of the edges of these ranges is added. I ran the three tests of that rule myself; the project's full Rust check runs in the tested-together step. No sentence changes.

**E. A destruction checks its list inside the change (FR-832).** The destruction used to make its list of files first and then spend seconds reading the backups. It now checks, inside the governed change itself, that the list is still complete. If a derived file arrived meanwhile, nothing is changed and the destruction plans again from the start, at most three more times. Then the late file is destroyed and named in the certificate like the others. Two further pieces came with it: a destruction now also drops the waiting OCR entries of the files it destroys, so a failed OCR of a destroyed file no longer stays in your list of OCR failures. If the plan is stale on every attempt (a very busy library), nothing is destroyed and you see the generic sentence that already exists: "Something went wrong. Nothing was changed by this request unless it says otherwise." Pressing again works. No new sentence.

**F. A destroyed text leaves the search index (FR-833).** The search index is the app's own word list that makes search fast. What is built:
- A destroyed file is never counted as text. When a source has no live text file left, its indexed words are cleared. This happens at the destruction itself.
- The index keeps old words in its file even after they are deleted, until the file is cleaned up. So the app now sets the index to overwrite deleted words, and the destruction cleans the index file at once. The words are gone from the index file and its log when the destruction returns. The same holds for the leftovers an index can leave (a kept-aside damaged copy, an unfinished rebuild): each destruction overwrites and removes them.
- **One-time rebuild.** Libraries that already exist have the index rebuilt once, at the first opening with build 24, to remove words of earlier destructions. Search works meanwhile and may still find an old destroyed word until the rebuild ends. How long it takes depends on the library's size. No sentence tells you about it. The two existing sentences about annotations are not used for it.
- A rebuild that a destruction overtakes is stopped at once, thrown away (overwritten, then removed) and made again, so the destroyed words never come back through it. The destruction waits until that unfinished file is overwritten, at most 10 seconds; on almost every library this is far less than a second.
- No index file is thrown away or replaced without being overwritten first. This covers an unfinished rebuild's file, and the old index file when a rebuild takes its place.
- "Overwritten" is best effort on modern disks, and the destruction certificate already says so. What is not overwritten: the index's log is cut to zero length, not overwritten (the bytes then lie in freed disk blocks, never in a file), and old copies of the library that a move left behind still hold their own index.
- No new sentence.

### Where I was wrong

- **Part 23 said a lock "may not" remove the working copy. It was worse.** I wrote that I had read it in the code and had not shown it. The tests then showed that in all ten situations something unsealed stayed after the lock had answered, and the worker was never even asked to cancel. This was in every build so far. Part 23 gave "may" where "does" was true.
- **I thought FR-821 was the only place of its kind.** The builder of its mend found FR-824 (the edited transcript). My search of the whole product then found 19 places, 9 of them unsealed for some time.
- **My first ruling for FR-825 left a gap.** I ruled that an empty file takes the place of the removed folder. The reviewer proved that the next sweep removed that file, and a worker still stopping could then write unsealed text under a project that was locked. I ruled that the place is held until the worker confirms. I had also said the worker needed no change; I overruled that, because it computed on for minutes. An older ruling of mine said a job that started while unlocked "may finish". I replaced it.
- **I had not foreseen that FR-832's brief could not be tested on the live search index.** I wrote "search no longer finds its words". The builder found that it could not be so: the live index kept the destroyed words whatever FR-832 did. That is how FR-833 was found. FR-834 was found by FR-832's reviewer.
- **For FR-833 I ruled "no byte of the destroyed text stays" and missed two ways.** The builder measured that the words stay in the index file until a particular kind of cleaning (a checkpoint) that the destruction did not make. Afterwards I found that a rebuild already running could put the destroyed text back as the live index. The reviewer then found one more: a rebuild's unfinished file was removed without being overwritten. While that was being mended I saw that my own ruling for it could overwrite the old index while a search was still reading it, and added the order that prevents it. The last look found a fifth: an overtaken rebuild's own file kept the destroyed words until that rebuild ended, which on a large library can be minutes after the destruction had answered. Each was ruled and built.
- **I also ruled that the sentence for the rebuild would be the annotations one.** The builder showed that the code displayed it for this mark, and it says the wrong thing. It is not used.
- **My own checks of FR-833 ran its tests with a longer time limit than the project's.** That hid one test that had grown to just over the normal 30 seconds, and nobody had run a second test that still expected the old version number of the index. The full run of all tests caught both. They were faults in tests, not in the app, and are mended. From now on acceptance checks use the project's own limits.

### Things only you can check (with the Mac build of build 24, when it exists)

Each takes a few minutes. Use a test project, not real data. To see the library's hidden temporary folder, open the library's folder in Finder and press Command-Shift-Period.

1. **Lock during a transcription (C).** Make an encrypted test project with a recording of a few minutes. Start the transcription, wait a few seconds, then lock the project. *You should see* the lock answer within a couple of seconds, and the temporary folder hold no folder with your recording or text inside (an empty file named like a work folder may remain). After you unlock, the transcription starts again and gives a transcript; while locked, the job shows the sentence quoted in C. *Wrong:* a folder holding the recording or a transcript after the lock; a transcript stored while the project is still locked; a lock that hangs.
2. **Lock during a scan reading or a viewing copy (C).** The same with a scanned PDF (OCR) or a video's viewing copy. The same things to see.
3. **Destroy with derived files, then search (F).** Make a source with a text that only it contains: a scan that was OCR'd, or a transcribed recording with a rare word. Search for the word: the source is found. Destroy the source "with derived files". *You should see* the search no longer finds it. If the library existed before build 24, open it once first and wait a minute or two for the one-time rebuild. *Wrong:* the source is still found by the word after the destruction (more than a few minutes after the first opening).
4. **The certificate (E).** In the same destruction, read the certificate. *You should see* the derived text (OCR or transcript) named as destroyed. *Wrong:* a text file of the source that the certificate does not name.
5. **A saved page into an encrypted project (A).** Save a page with a video post, which takes minutes, and while it runs look in the temporary folder. A file of the capture may be there; if you can open it, you should see only unreadable characters. *Wrong:* you can read the page or see the picture.
- **Nothing can be seen by hand** for B (the edit's moment is too short), D (a rule about network addresses) and the in-between moment of E.

### Still open

Found in these days, not in build 24:

- **FR-834:** a media job running on a file at the moment you destroy it keeps its working folder (with text made from the destroyed file) until the job ends, and the folder is then removed without overwriting. The mend is built (a destruction ends the jobs on its files, overwrites their working folders and lets no new job on them start) and is now with its reviewer. It is not in build 24; it comes in the next build.
- **FR-837:** if you destroy a file within the minutes of its own import, link capture or export, the copy that work holds in its temporary folder stays until that work ends, and is then removed without overwriting. Listed, not built.
- **FR-838:** if the app is closed at the wrong moment right after a destruction, a job that the destruction stopped can be run once more at the next start and show as failed. Listed, not built.
- **FR-835:** one search fired in the few milliseconds while a rebuilt index is put in place fails once. Listed, not built.
- **FR-830:** the page proxy of the next stage and the address rule: on some network setups (a special IPv6-only network) a private address can slip through; the proxy has no cap on connections; a plain-http site with large headers is answered with an error. Listed, not built.
- **FR-831:** Bulk Import's trial scan unpacks archives unsealed and does not remove them at once at a lock (copies of your own archive, which lies outside the library). Listed, not built.
- **FR-828:** four small leftovers of the lock rule (for example: a lock and an unlock within 2 seconds may delay a transcription's rerun to the next start; a link capture's own transcription step cut by a lock says "The source was saved, but the transcript could not be stored."). Listed, not built.
- **FR-826:** the smaller places where something unsealed lies for a moment (a copy for a picture's location data; a fetched publication; the Bulk Import work folder; a crashed export's unfinished folder; the temporary folder cleaned only when a library is opened for writing). Listed, not built.
- **FR-827:** a source's file list shows the code's own words for a file kind ("page-text", "ocr-text", "transcript"). Listed, not built (new sentences, for you to read first).
- **FR-823:** the two tests that failed once on a busy machine; causes not proved.
- **Left with FR-832 and FR-833, Minor:** a few test gaps, a failed OCR entry of a file destroyed by an EARLIER build stays in the failures list until Retry, a checkpoint owed while an outside program reads the index waits for the next destruction, close or open, and on Windows (which comes later) the index is not overwritten.

### Waiting for you

- **Whether the two runs named "Build request 24: …" are green** on GitHub's Actions page (the link above; it is also the first card on the checks page).
- **Your word about `main`.** It holds build 17. Builds 18 to 24 wait for your word and for a check that has been read.
- **The five checks above**, when you have the Mac build. They are on the checks page as a section of their own, "What build 24 changed".
- **Still unanswered on the checks page:** the new sentences of stages 1, 2 and 3, and eleven decisions. They need no Mac.

- **Decision 38 (part 23) is still open.** Where may the app keep an unsealed working copy while it works on a file of an encrypted project: (a) inside the library's own folder, as now; (b) in a private folder on this computer, outside the library (my recommendation); (c) as (a) with a warning for synced folders? **Build 24 does not depend on it.** The lock rule of C holds wherever the copy lies, and nothing was moved. Your answer governs where the copy lies while a job runs: FR-825's remaining part, FR-826 and FR-831. The next stage's browser is planned as outside the library, as I recommended, and is not built.
