# The final review — what I need from you

*Updated 8 December 2026, 9:06 pm Central: THE WIDER LOOK IS BACK (end of part 29): nothing else in the app reports usage by itself; the online lookups you decided on work as decided; four small points will be closed or proved. Before that: Updated 8 December 2026, 8:19 pm Central: A LIBRARY INSIDE THE APP SENDS A SMALL REPORT TO MICROSOFT WHEN A TRANSCRIPTION RUNS (part 29): no words, audio or file names, but the program's path, the system and a device id; every build so far does it; the fix is being built and reviewed. Before that: Updated 8 December 2026, 6:42 pm Central: BUILD 28 IS REQUESTED (part 28) and NOT YET CONFIRMED: I cannot see GitHub's build pages, so you look first at the two runs named "Build request 28: …" (card G1); build 27 never got a Mac app. Build 28 is build 27 plus nine pieces of work, and it passed the whole verification with no failure. I walked the six hands-on checks again in the running app of build 28 and corrected their words. The file to use is `docs/review/test-build-28.md`. Before that: 8 December 2026, 7:17 am Central: BUILD 27 IS REQUESTED (part 27): build 26 plus five changes (three follow-ups about working copies and destructions, two screen fixes); it passed the whole verification with no failure. I walked the six hands-on checks again in the running app of build 27 and corrected their words. The two destruction checks (T3 and T6) are the first run on a Mac of a change that could only be tested on Linux. The file to use is `docs/review/test-build-27.md`. Before that: 8 December 2026, 1:26 am Central: BUILD 26 IS REQUESTED (part 26). It is build 25 plus three changes, and it passed the whole verification after one out-of-date screen test was replaced. I walked the six hands-on checks again in the running app of build 26 and corrected them. One step of the second check was wrong for build 25 too: step 7 told you to click the PDF's title again from time to time, and with the panel open that shows nothing new (press "Close" first, then click the title). The file to use is `docs/review/test-build-26.md`. Before that: 7 December 2026, 8:23 pm Central: THE HANDS-ON CHECKS ARE REWRITTEN AND NO LONGER ON HOLD. Every step of them was done in the running app by a scripted browser and the words were read from the screen; they are in part 24 (five checks) and the new part 25 (one check, for build 25), and on the checks page. The rehearsal also found that a new project made with the usual choices refuses every file you add yourself: that is the new decision 41. Before that: 7 December 2026, 5:23 pm Central: BUILD 25 IS ON ITS WAY. You said yes to pushing it, so GitHub is now making its Mac app (the two runs named "Build request 25: …" on the repository's Actions page; the app is under the green run's Artifacts). Build 25 is build 24 plus one mend: destroying a recording or a scan now stops the transcription, scan reading or viewing copy still running on it and overwrites that job's working folder. It passed the whole verification with no failure (13,858 unit tests, 244 browser scenarios and every other step). Its part of this document and its hands-on check are NOT written yet, and part 24's five hands-on checks are still on hold. I remain paused for everything else until you say to resume. Before that: 3 December 2026, 8:10 pm Central: PART 24'S FIVE HANDS-ON CHECKS ARE ON HOLD: please do not follow them yet. A closer trace showed that a new project made with the usual choices refuses a dropped file (it asks for a legal basis that no screen lets you record for files), so the first step of every check fails as written, the 7:58 pm correction included. I am walking all five through the running app and will rewrite them from what really happens. Before that: 7:58 pm Central: SECOND CORRECTION to part 24's checks 3 and 4 (my corrected steps still left out "Save changes", closing and reopening the Governance screen, and that only a project holding identifiable information has anything due; the certificate on the screen shows a number of files, not names), and a new decision 40 (after "Destroy raw data" a kept transcript can no longer be corrected). Both checks are rewritten from a step-by-step trace of the screens; the checks page has them (Version 15). Before that: 4:47 pm Central: the design for your two Instagram additions (24-hour stories; comments on picture posts) is ready to read: `docs/superpowers/specs/2026-12-03-instagram-stories-comments-design.md`; its 19 sentences and eight questions are on the checks page as two sections marked "when you have time". Nothing of it is built. Before that: 4:34 pm Central: CORRECTION to part 24 — its hands-on checks 3 and 4 told you to destroy a source "with derived files", and the app has no such option. Both checks are rewritten (in part 24 and on the checks page), part 24 now says who could have met faults E and F, and one new decision (39) comes from it. Before that, at 4:18 pm: part 24, at the end, is new — BUILD REQUEST 24 is pushed (4:16 pm). It is build 23 plus six mends of OLDER faults, all about data safety and all in every build you have: a page saved into an encrypted project, and an edited transcript, are now sealed while they are stored; locking an encrypted project now stops its media jobs and clears their unsealed working copies; a destruction "with derived files" no longer misses a file stored at the same moment; and the search index no longer keeps the words of a destroyed text. No new sentence. Five things only you can check are in part 24 and on the checks page. Not in `main`.*

*Updated 3 December 2026, 7:00 am Central: an addition to part 23, point (3) of its table of older faults. What I had only read in the code is now PROVED by tests: when an encrypted project is locked while the app is transcribing a recording, reading a scanned PDF or making a viewing copy, the unsealed working copy of the file and the unsealed result stay in the library's temporary folder until that job has ended by itself (for a long interview, tens of minutes), and the program doing the work is never told to stop. This is in every build, 23 included. The mend is being built now on the full process: a lock ends the job, tells the worker to stop, and removes the working folder before the lock answers. It comes in the build after 23, with the two smaller mends (the saved page and the edited transcript), which have passed their independent review. Until then, the safe way: let running transcriptions, scans and viewing copies finish before you lock an encrypted project.*

*Updated 3 December 2026, 6:29 am Central: part 23, at the end, is new — BUILD REQUEST 23 is pushed (6:28 am). Dates the app writes for a person now say "UTC" (your answer (c) to decision 37); the Governance screen's capture card follows the project's time zone; two computers sharing one library can no longer both write to it when their clocks differ; a test that would have stopped passing on 10 December is mended. All my checks passed except that 2 of 13,637 unit tests failed once on a machine I had made busy and pass when run alone (said plainly in part 23). **Part 23 also tells you of an older fault, in every build: in an encrypted project some content lies unsealed in the library's temporary folder for a short time** (a page being saved, a transcript being edited, and a working copy of a recording while it is transcribed). Build 23 does not change that; the mends come in the build after, and one decision is yours (38). I still cannot read GitHub's check or the Mac build from here: part 23 says where you can see them. Nothing is in `main` beyond build 17. The checks page has the questions you can answer by clicking.*

*Updated 1 December 2026, 10:22 pm Central: part 22, at the end, is new — BUILD REQUEST 22 is pushed (10:21 pm). The app now notices when the library's folder is gone (a disk unplugged, a share lost, the folder renamed), says so on every screen, and opens the library again by itself when the folder is back; projects you had unlocked stay unlocked for 10 minutes and are then locked (decision 35, built as option (b), yours to confirm). A damaged project no longer stops the whole library from opening, a watched folder no longer drops a file that arrives while it is being listed, and nine small listed items are built. It passed all my tests at the first go. **I still cannot read GitHub's check or the Mac build**; part 22 gives the link where you can. Nothing is in `main` beyond build 17. Part 22 has one new decision for you (37: some dates are a day off for anyone not on UTC — which day should a date mean?) and a list of where I was wrong.*

*Updated 1 December 2026, 5:28 pm Central: part 21, at the end, is new — BUILD REQUEST 21 is pushed (5:26 pm). It mends a fault that is in every build you have (a library that does not open after the Finder wrote a `.DS_Store` into a plain project's `Sources` folder), says on every screen when the library's own disk stops answering, and builds about fifty small listed items. It passed all my tests at the first go. **Your "attach" reply could not be carried out in this session** (the session cannot hold the repository under two owner names), so I still cannot read GitHub's check or the Mac build; part 21 says what the two ways on are. Nothing is in `main` beyond build 17. Part 21 has two new decisions for you (35, 36), a list of where I was wrong, and one caution until build 22: close the library before you rename or move its folder. Next, unless you say otherwise: build 22, "the library's folder is gone".*

*Updated 1 December 2026, 12:10 pm Central: part 20, at the end, is new — BUILD REQUEST 20 is pushed. The app now says on every screen when saving waits on a drive and offers "Stop waiting"; leftover temporary files are swept; a dozen small edges are mended, one of them a real fault (a whole-profile capture wrote a typed address with its password or key to disk). It passed all my tests at the first go. **I still cannot read GitHub's check or the Mac build** until you reply "attach MaquisChat/AlexandrineOxiana". Nothing is in `main` beyond build 17. Part 20 has three new decisions for you (32–34) and a list of where I was wrong. Unless you say otherwise, I go on with the remaining small listed items.*

*Updated 1 December 2026, 7:16 am Central: part 19, at the end, is new — BUILD REQUEST 19 is pushed. A drive that stops answering no longer holds up locking a project or closing the library; the player on the transcript screen can no longer be left silent; refusals read in the service's own words. It passed all my tests at the first go. **I still cannot read GitHub's check or the Mac build** until you reply "attach MaquisChat/AlexandrineOxiana"; part 19 says where you can see them yourself. Nothing is in `main` beyond build 17. Nothing is being built now: what comes next is yours to choose (part 19, "Waiting for you").*

*Updated 1 December 2026, 2:10 am Central: a correction to part 18 — quitting is NOT held up without limit by a drive that stops answering (the app already ends the stuck work after 95 seconds); locking and closing are. The mend is designed and being built as the next piece, with three smaller listed items beside it.*

*Updated 1 December 2026, 1:47 am Central: part 18, at the end, is new — BUILD REQUEST 18 is pushed. It mends a real fault (after a project was locked, its Zotero import, preview and sync went on talking to Zotero), lists a project's destruction certificates in sentences, and more. It passed all my tests. **I cannot read GitHub's check or the Mac build from here** until you reply "attach MaquisChat/AlexandrineOxiana"; part 18 says where you can see them yourself. Nothing is in `main` beyond build 17. Part 18 also names two faults found and NOT mended yet, and three things that are yours to decide.*

*Updated 26 November 2026, 7:22 pm Central: `main`'s own check on build 17 is green (7:15 pm). Nothing is running; development is paused until you say to go on.*

*Updated 26 November 2026, 6:10 pm Central: part 17, at the end, is new — WHOLE CHANNELS, DOWNLOADED AND TRANSCRIBED WITHOUT WATCHING OVER THEM, is built, passed all its tests and GitHub's check, and IS IN `main` on your word. MAC BUILD 17 EXISTS and is the build to use; part 17 says where to download it. Development is paused, as you asked.*

*Updated 26 November 2026, just after midnight Central: BUILD 16 IS IN `main`, on your word "Merge". Mac build 16 (part 16) is now the build of `main` and the build to use.*

*Updated 25 November 2026, 8:44 pm Central: part 16, at the end, is new — build request 16 (silent connections are opened again, the check for missing files shows its progress, "Back up now", backups said in sentences) passed all its tests and GitHub's check, and MAC BUILD 16 EXISTS. It is NOT in `main` yet: that waits for your word.*

*Updated 24 November 2026, 7 pm Central: MAC BUILD 12 EXISTS — GitHub gave the build a Mac this time and every check passed, the test of Quit among them. Part 12 says where to download it. It replaces build 10.*

*Updated 25 November 2026, 6:53 pm Central: MAC BUILD 15 EXISTS — GitHub gave a Mac this evening and every check passed. Part 15 says where to download it. It replaces Mac build 13 and contains build 14.*

*Updated 25 November 2026, 11:37 am Central: part 15, at the end, is new and short — build request 15 (after a stop nothing more is asked; after a lock nothing about the project stays in memory) passed GitHub's check and **is merged to `main` on your word**. It also tells you two things that are yours to decide. **There is still no Mac build of build 14 or 15** (GitHub gives no Mac during the day; I ask again this evening) — Mac build 13 remains the build to use.*

*Updated 25 November 2026, 8:45 am Central: part 14, at the end, is new — nearly every screen now gives up politely when the app's service does not answer, "Move library" refuses a leftover folder and says why, and a stopped download asks nothing more. Build request 14 passed GitHub's check and **is merged to `main` on your word**. **Mac build 14 does not exist yet** (GitHub has not provided a Mac; I keep trying) — Mac build 13 remains the build to use. Start at part 14.*

*Updated 25 November 2026, just after midnight Central: part 13, at the end, is new — the move fix, the screens that no longer wait for ever (the first five), and "Look up again" are built, reviewed, tested together and pushed as build request 13. **Mac build 13 exists and replaces build 12** (part 13 says where). It asks whether I may merge. Start there.*

*Updated 24 November 2026, evening: part 12, at the end, is new — closing the library safely (FR-749) and your decision 31 (b) are built, reviewed, tested together and pushed as build request 12; it has four small choices for "Look up again" and asks whether I may merge. Start there.*

*Updated 24 November 2026, mid-afternoon: the known-gaps round is merged to `main` on your word, and decision 31 is decided ((b) now, (c) next); part 11 says so.*

*Updated 24 November 2026, later: part 11, at the end, is new — the known gaps of part 10 are built and pass GitHub's check, but there is no Mac build of them yet: GitHub has not given the build a Mac. Build 10 stays the build to use. Start at part 11; it also has a new decision (31).*

*Updated 24 November 2026: part 10, at the end, is new — the 94 rough edges are fixed and come to you as Mac build 10. Start there.*

*Updated 17 November 2026: part 6, at the end, is new — four more decisions (22–25) after the last review of the whole branch.*

*15 November 2026. How to answer: reply in the chat with the numbers of part 2 (for example "1: no author; 4: 12 characters; 13: keep the check") and a yes or no to part 3. The checklist of part 4 needs a new Mac build and can wait for it.*

## 1. Where things stand

- All the app's features are built on the working branch. Everything was tested on Linux; nothing of the newest feature (Find and acquire) has run on a Mac yet.
- Along the way the project's reviews set aside 616 small points for a final review. They are now sorted.
- 7 are real problems, being fixed now: (1) reasons you type in an encrypted project were readable in its change log; (2) a file waiting for your check could be dragged onto a source from inside the library's own folder, skipping the check; (3) in the review queue a quick double press could decide the next entry unseen; (4) signing out of your library could say "done" while the sign-in window stayed signed in; (5) names of collections, tags and consent texts in an encrypted project are readable without the passphrase (a note is being added; sealing them is your decision, part 2); (6) pausing a recording just as its access renews was ignored and it started playing again; (7) a BibTeX file with a line starting with "@" inside an abstract lost the rest of that entry without a warning.
- 16 missing tests are being added. The 94 small rough edges are fixed (24 November; part 10). 83 points are yours (parts 2 and 4). 386 are left as documented notes. 29 were already settled.

## 2. Decisions I need from you

### Privacy and data

1. **Author name on your annotations**
   **What it is:** When you highlight or note in the PDF reader, the app stores your computer's account name as the author. That name is also written into a project export's byline. For many people it is their real name. The setting for a display name was never built.
   **Your options:** (a) annotations carry no author; (b) you type a name once in Settings and that is used; (c) no author unless you have typed a name in Settings.
   **My recommendation:** (c): nothing of yours goes into an export unless you put it there. Until you choose, your computer's login name goes into exports.
   <sub>(FR-591, FR-138)</sub>

2. **Names inside an encrypted project**
   **What it is:** The names of an encrypted project's collections and tags, and the text describing what a consent covers, are stored in the readable part of the project — anyone who gets a copy of the folder can read them without your passphrase. The same holds for the reason you record when you make an exception to the project's rules, and the approver's name you give with it: they are kept in the project's rules file. I am adding a note that says so wherever you type such a name or reason. Sealing them as well is possible but is a larger change (it affects what the app can show while a project is locked, and the form of the rules file).
   **Your options:** Seal them as well (all of them, or only the exceptions' reasons and approvers), or keep the notes and leave them readable.
   **My recommendation:** Decide after you have used an encrypted project for real; the note is there meanwhile.
   <sub>(FR-053)</sub>

3. **The project's own name**
   **What it is:** An encrypted project's name stays readable, both inside the project and as its folder name, so that a locked project can be shown by some name.
   **Your options:** Accept that and say so in the guide; or give encrypted projects neutral folder names.
   **My recommendation:** Accept it and say so in the guide (the guide's sentence is being added with the note of decision 2). A neutral folder name makes your own folders harder to tell apart.
   <sub>(FR-238)</sub>

4. **Passphrase strength**
   **What it is:** An encrypted project accepts any passphrase, however short; neither the dialog nor the service sets a minimum.
   **Your options:** A minimum length (for example 12 characters), a strength meter, or knowingly none.
   **My recommendation:** A minimum of 12 characters, said plainly in the dialog. It is a small change and a short passphrase is the weakest point of an encrypted project.
   <sub>(FR-197, FR-198, FR-199)</sub>

5. **How far the change log can be trusted**
   **What it is:** The app keeps a chained log of changes. A change correctly chained and added while the app is closed is believed when the app next opens; a reviewer forged a "destroyed" entry that way. Also, after the project's identity is renewed, a lost marker of the old log is no longer reported.
   **Your options:** Pay for a stronger log (a keyed chain, or a marker kept outside the library), or accept this and document that someone with access to the folder and the know-how can forge entries.
   **My recommendation:** Accept and document it for now. The stronger log belongs with the signed checkpoints already planned for a later phase (decision 16); it matters most when a library is shared or synced, which is not built yet.
   <sub>(FR-369, FR-403)</sub>

6. **Reopening the library after an interrupted change**
   **What it is:** If an interrupted change cannot be settled because its log marker is missing or does not match, the project stays blocked until the library is closed and opened again.
   **Your options:** Confirm that "reopen the library" is an acceptable step for a researcher, or ask for a button that unblocks it.
   **My recommendation:** Accept the reopening: the case is rare, and the screen already says what to do.
   <sub>(FR-171)</sub>

7. **The browser extension's link to the app**
   **What it is:** The extension sends its secret pairing code to whatever program answers on its saved local port. It cannot tell the app from another program on your computer.
   **Your options:** Have the extension first check a proof from the app (more work), or accept the limit (only programs running as you could exploit it).
   **My recommendation:** Accept the limit for now. A program already running under your account can do far more than this; and what the code allows is limited (capturing pages, and sending a PDF that then waits for your check).
   <sub>(FR-356, FR-372)</sub>

### Behaviour

8. **Which date a capture note shows**
   **What it is:** A note added with a capture uses this computer's date, not the date in the project's own time zone, which the project's rules say should govern. It differs when you work away from the project's zone.
   **Your options:** The project's date, or this computer's date.
   **My recommendation:** The project's date, as everywhere else in the app.
   <sub>(FR-388)</sub>

9. **What "Copy citation" copies**
   **What it is:** The button copies the in-text form (author and year in brackets), not an entry for a reference list.
   **Your options:** Keep the in-text form; copy the reference-list entry; offer both.
   **My recommendation:** No recommendation — it depends on how you work.
   <sub>(FR-236)</sub>

10. **Zotero library names**
   **What it is:** The Library screen names a linked Zotero library by its number ("Zotero library user:42"). The names are remembered only while the Zotero screen is open.
   **Your options:** Store the names with the links so the Library screen can show them, or leave the numbers.
   **My recommendation:** Store the names; it is small and a number tells you nothing.
   <sub>(FR-506)</sub>

11. **Marking automatic Zotero syncs**
   **What it is:** The sync history does not say which syncs ran by themselves.
   **Your options:** Add the word "automatic" to those rows, or leave them as they are.
   **My recommendation:** Add the word; it is small.
   <sub>(FR-520)</sub>

12. **Screens that wait for ever**
   **What it is:** If a request never gets an answer, a screen's first read can stay at "Reading…" for ever. This was seen once in the web view the Mac uses. The app has no give-up. *(From build request 13 it has one on Find and acquire, Watched folders, Zotero sync, the opening screen and the library screen: part 13. The other screens follow.)* *(They have followed: from build request 14 nearly every screen gives up after twenty seconds and offers "Try again" — part 14, A. A screen does not try again by itself; you press "Try again". If that is enough for you, this decision needs no answer.)*
   **Your options:** Make every screen give up after a time and try once more by itself, or leave it as is.
   **My recommendation:** First note on your Mac whether any screen ever stays at "Reading…" (box in part 4), then decide.
   <sub>(FR-575, FR-595)</sub>

13. **Does "Add the PDF showing in the sign-in window" count as your confirmation?**
   **What it is:** In the library's sign-in window you can add the PDF you are looking at. Today the app still asks for a separate check after you press the button, even though you were looking at that very PDF.
   **Your options:** Add the file at once; or keep the separate check (today).
   **My recommendation:** Keep the separate check. It is your own rule of 14 November (a found file is never attached without your confirmation), and the check also compares the file with the record.
   <sub>(FR-532)</sub>

14. **"Use all the files that look right" — already decided**
   **What it is:** A button that would approve many found files with one press, and an order for waiting files, were not built.
   **Your options:** You decided on 14 November that every found file is approved one by one; nothing to do unless you have changed your mind.
   **My recommendation:** Keep your decision.
   <sub>(FR-511, FR-522)</sub>

15. **"In my own browser" for the other links**
   **What it is:** "Get through my library in my own browser" works for your library's sign-in. The other places listed under "Where to get it" (a publisher's or a repository's page) can be opened in your browser, but the extension cannot send their PDF back to the waiting work; you would add that file to the record by hand.
   **Your options:** Ask for it, or leave it out.
   **My recommendation:** Leave it out until you miss it in real use.
   <sub>(FR-568)</sub>

### Scope: what is left for later

16. **Features deliberately left for a later phase**
   **What it is:** Signed checkpoints in the change log, a destruction certificate inside the verification report, checks on timestamps of synced changes, a lighter way to read very large Zotero files, and a few Zotero leftovers are not built.
   **Your options:** Confirm they stay for a later phase.
   **My recommendation:** Nothing to do now; confirm they wait.
   <sub>(FR-607)</sub>

17. **Reading scanned PDFs (OCR)**
   **What it is:** Text recognition for scanned PDFs has no fixed build until the automatic builds make it for both kinds of Mac. Until then the tools screen shows OCR as unavailable.
   **Your options:** Need it in the first release (this needs that build work), or leave it for later.
   **My recommendation:** No recommendation — it depends on how you work.
   <sub>(FR-288, FR-324)</sub>

18. **An Intel-Mac build**
   **What it is:** The project still carries unused settings for Intel Macs.
   **Your options:** Say an Intel build is wanted and keep them; or remove them.
   **My recommendation:** Remove them unless you or a colleague will use the app on an Intel Mac (you chose Apple Silicon only at the start).
   <sub>(FR-326)</sub>

19. **WorldCat lookup**
   **What it is:** Looking references up in WorldCat is not built; it needs a key from an institution.
   **Your options:** Say whether your institution's key is available and whether you want it.
   **My recommendation:** Leave it out unless your institution gives you a key.
   <sub>(FR-609)</sub>

20. **File names in other scripts**
   **What it is:** Titles in non-Latin scripts are not converted to Latin letters when they become file names, so those file names stay in the original script.
   **Your options:** Accept file names as they are, or ask for Latin-letter fallbacks.
   **My recommendation:** Accept them as they are; macOS handles such names, and a conversion can mangle a title.
   <sub>(FR-610)</sub>

### Release housekeeping

21. **Licences and the source address**
   **What it is:** Before release: the exact licence terms of one bundled library (LibRaw) need checking; the About text names no public source address; an older list on `main` still names a download tool under a licence (GPL-2.0-only) that must not ship; the runtime Node.js is on no licence list.
   **Your options:** Supply the public source address and have the licence list checked.
   **My recommendation:** Do both before release.
   <sub>(FR-446, FR-447, FR-299)</sub>

## 3. The 94 small rough edges

*24 November: you said "Fix the 94 rough edges", and they are fixed — part 10 says what changed. The text below is kept as it was written on 15 November; two of its examples are overtaken: the export's statement about a destroyed file is now mended, and a source whose linked file is missing now offers "Get a copy for this source".*

These are small flaws a researcher could meet but that lose nothing important: wrong or confusing wording, a missing next step in a message, a screen that does not refresh, focus that lands in the wrong place, a few small gaps in what is shown. Examples:

- Creating a library in a Mac folder that holds only the Finder's hidden `.DS_Store` file is refused as "not empty". **Fixing now regardless.**
- An export of a restored copy can state as fact that a file "was destroyed under the retention rule" when the evidence is unverified. (I tried to fix this now; it needs the restore to record more first, so it stays in this list.)
- A source whose linked original file is missing is treated as already having a file, so Find and acquire never fetches a copy for it. (This was left so on purpose: the file may only be on a drive that is not connected. Say if you want it changed.)
- The list of collections cannot be opened or closed by clicking its little arrow with a mouse.
- A project name written right to left flips the whole banner sentence.
- After a download is confirmed in the optional tools screen, keyboard focus lands on the page body.
- There is no sign that the app is waiting when you close it while helpers finish (up to 95 seconds).
- Two Zotero report lines overlap in what they count, and one says "the app was closed" for a sync whose end could not be written.
- The Optional tools screen says each download contacts "only the tool's publisher", which is loose for models hosted by someone else.
- Find and acquire shows "service cannot be reached" twice.
- A recording changed outside the app stops with a generic "may be damaged" message rather than saying it was changed outside the app.

**Do you want these fixed before the project is called finished?** My recommendation: yes, in four or five batches by area, each reviewed like every other change. It is roughly as much work as the browser-extension fallback was. If you would rather stop here, they stay written down in the project's notes and nothing is lost.

<sub>(FR-030, FR-047, FR-410, FR-504, FR-527, FR-162, FR-158, FR-315, FR-297, FR-463, FR-467, FR-477, FR-291, FR-576, FR-217, FR-218, FR-219 and 77 others in the triage's list)</sub>

## 4. Things only you can check

*Use Mac build 13 for these (part 13 says where to download it). Note your findings beside each box.*

### Installing and opening the app on your Mac

- [ ] Download the app the way a researcher would and open it from Finder. Note every warning you get, including whether you need "Open Anyway". (FR-272, FR-334)
- [ ] Try opening the app again while it is still closing, and note what happens. (FR-272, FR-334)
- [ ] Look at the release page where you download the app, and note anything missing or confusing. (FR-272, FR-334)
- [ ] With the app running, launch it a second time. Note whether the first window simply comes forward. (FR-302)
- [ ] Note every macOS prompt that asks for access to a folder, and when it appears. (FR-344)
- [ ] On "Choose a library", look at the line "Free space on that disk" for a folder on your main disk and compare it with what Finder says is available. The app's figure may be lower: Finder counts space macOS can free on demand, the app does not. Note both figures. (FR-706)
- [ ] On the same screen, press "Use this folder" and note the folder it suggests (it should be in your home folder, not in Documents), and whether any macOS prompt appears before you press anything. (FR-706)
- [ ] If you can find it, note where on your Mac the app keeps its saved page data; if you cannot tell, say so. (FR-345)
- [ ] Answer the first-use banner, quit the app and open it again. Note whether the banner comes back. (FR-346)
- [ ] Move the library to a place whose parent folder does not exist yet. Note whether the app creates it or refuses. (FR-347)
- [ ] When I ask, run the Mac test job once, or let me run it, and confirm it passes (it covers the Back button in the real window). (FR-310, FR-323, FR-237)
- [ ] After the merge to `main`, confirm the job that builds the tool bundle succeeds on GitHub at least once. (FR-289, FR-320)

### The PDF reader

- [ ] Open a large scanned PDF (300 MB or more) with Activity Monitor open, scroll through it quickly, and note whether the app slows down, uses a lot of memory or closes. (FR-437)
- [ ] Note whether momentum scrolling on the trackpad feels normal. (FR-455)
- [ ] With a PDF open, lock the project and note how long the reader takes to close. (FR-437, FR-455)
- [ ] Select text by dragging with the trackpad past six pages, and note whether the selection holds. (FR-455, FR-471)
- [ ] Select and highlight text containing joined letters (such as "fi") and text written right to left. Note any wrong selection. (FR-455, FR-471)
- [ ] Highlight some text, then press Tab to move to the colour toolbar. Note whether the highlighted tint stays. (FR-471)
- [ ] Zoom a PDF in beyond about 220% on your Retina screen and say whether the text is sharp enough. (FR-436)

### Photos and recordings

- [ ] Open a source that has a photo or a proxy picture and check that the picture shows. (FR-597)

### Watched cloud folders

- [ ] Watch a folder in each cloud drive you use (iCloud, Dropbox, OneDrive, Google Drive) and note anything odd. (FR-438, FR-439, FR-441, FR-448, FR-479, FR-481, FR-487)
- [ ] Use the folder chooser and note any privacy prompt that appears. (FR-438, FR-479, FR-481)
- [ ] Put a file in the watched folder that is online-only and that you have never opened. Note whether the app handles it. (FR-438, FR-439)
- [ ] Pause or quit the cloud drive's app while the folder is being scanned. Note whether the app waits, hangs or recovers. (FR-438, FR-441)
- [ ] Drop a PDF into a watched folder and time how long until it comes in. The goal is within 10 seconds. (FR-481, FR-487)

### Zotero

- [ ] Sync your real Zotero library once and note how long it takes. (FR-444, FR-450)
- [ ] During that sync, watch Activity Monitor and note how much memory the app uses. (FR-450)
- [ ] After a sync, change a collection and delete an item in Zotero, sync again, and note whether the app notices both. (FR-444)
- [ ] If you are in Zotero groups, note whether the groups total shown looks right. (FR-444)

### The search services

- [ ] In Search sources, press "Test" for each service and note any that fail. (FR-470, FR-480, FR-501, FR-516, FR-608)
- [ ] Look up a handful of real references and note anything that fails or looks wrong. (FR-470, FR-480, FR-501, FR-516, FR-608)
- [ ] Get a free OpenAlex key and add it; note whether lookups improve. (FR-458)
- [ ] Try your library's sign-in once and note how it asks you to sign in. (FR-458)
- [ ] Tell me whether your network uses a "fake-IP" proxy or a local NAT64 tool; if so, library files may all be refused. (FR-551)

### Find and acquire with your own references

- [ ] Run Find and acquire on 20 to 30 of your own references. Note which held files were in fact the right file. (FR-478, FR-502, FR-505)
- [ ] Decide a run of found files one after another and note whether the short pause after each decision feels slow. (FR-536)
- [ ] While deciding found files, scroll and then press a button right away. Note whether presses are refused too often. (FR-535)
- [ ] Note whether any screen ever stays at "Reading…". (FR-575, FR-595) *(Part 13 says which screens now give up after twenty seconds and offer "Try again".)* *(Part 14, A, names the rest.)*

### Getting a PDF through your library (the app's own sign-in window)

- [ ] Sign in through your library in the app's window. Note anything that fails or loops. (FR-533, FR-538, FR-541, FR-559, FR-589, FR-590)
- [ ] Fetch three PDFs from three different publishers. Note which work and which do not. (FR-533, FR-538, FR-541, FR-559)
- [ ] Quit and reopen the app with "Stay signed in" on, then off. Note whether you are still signed in each time. (FR-533, FR-541, FR-559)
- [ ] Note what kind of sign-in your library uses (for example EZproxy or a university single sign-on page) and whether any step fails. (FR-589, FR-590)

### The browser extension (capture, and sending a PDF from your own browser)

- [ ] Download the extension and note whether you had to unzip it twice. (FR-343)
- [ ] Install the extension in each browser you use (Chrome, Edge, Firefox) and pair it. Note any problem. (FR-353, FR-354)
- [ ] Restart Firefox and note whether the extension asks to pair again. (FR-354)
- [ ] Try "get through my library in my own browser" in Firefox and note whether it works. (FR-569)
- [ ] Try it with a slow PDF in Chrome and note whether it finishes or gives up. (FR-585)

### With VoiceOver on

- [ ] In the PDF reader, select and highlight text with VoiceOver on, and note what is said. (FR-437, FR-455, FR-471)
- [ ] Add references with VoiceOver on and listen to what is said when the status line replaces "Added 2 references." (FR-482)
- [ ] Note whether your own result is the first thing said. (FR-483)
- [ ] Note how a work in the results list is read out. (FR-492)
- [ ] If the library chooser ever shows a notice that begins "When “…” was being created in “…”, the app could not tell whether it was made", note whether VoiceOver reads it out when the chooser appears. (FR-194)

## 5. What happens next without waiting for you

As of 24 November: the rough-edge fixes are built, tested together, in Mac build 10 and on `main` (your word of 24 November). Next I build the known gaps the round found (part 10, at its end). Parts 9 and 10 list what I need from you.

## 6. Added on 17 November: the last review of the whole branch

**Where things stand now.** The seven problems of part 1 are fixed, re-reviewed, tested together and merged on the working branch (eight pieces of work; 7,986 unit tests, 222 browser scenarios and 10 desktop scenarios passed). A ninth small fix is being tested: some older confirmation boxes (delete a participant, revoke a pairing, stop watching a folder, and a few more) could be confirmed by holding the Enter key on the button that opens them.

**Then seven independent reviewers each read one part of the whole program, as it stands, looking for anything the task-by-task reviews missed.** Much held up under attack: who may call the service, the desktop shell, the browser extension, secrets, backups and restores. But they found **3 critical and 18 important problems**. The most serious, in plain words:

- **A participant's name could still appear where a code should.** Names written in Chinese, Japanese or Thai, names typed without their accents, and names in reversed order ("Lopez, Maria") were not always replaced by the participant's code in a title, a web address or a folder's name; and the BibTeX, RIS and CSL-JSON exports did not apply the rule at all.
- **A recording's file name could be sent to an online service.** When a file is imported, the app tries to identify it; for a file named like "Author Year Title" it sent that title and author to OpenAlex as a search. For a paper that is harmless. For a recording named "Gonzalez 2024 Interview about her eviction.m4a" it sends a participant's name and circumstances to a third party — and it happened under the default rules.
- **In an encrypted project, locking the project at the very moment a change was being saved** could save that change's history line under an empty key, readable by anyone holding the folder.
- **A reference export could be told to write over a file inside the library**, even an original.
- Others: a photo's free-text comment survived into the copies made with the location removed; the certificate of a destruction did not mention an old copy of the library left behind by a move; rules the app cannot read looked normal on the Rules screen; "Move library" could say "Nothing was copied or changed" when the move was in fact running; on the Fieldwork screen a doubled press could create a second consent record that can never be deleted; and a few more.

All are confirmed by a test that shows the problem. **The four most serious are being fixed now.** Nothing here has reached the approved version (`main`).

### Four more decisions

22. **Looking titles up online**
   **What it is:** To stop the leak above, the fix makes the app stricter: for audio, video and photos it never searches online by title; and in a project that says it holds identifiable data (which is the default for a new project) it no longer searches by title for documents either. Look-ups by an identifier found in the file (DOI, ISBN) continue. The cost: in such a project, a paper with no DOI in it is no longer recognised from its title; you fill in or confirm its details yourself.
   **Your options:** (a) Leave it strict. (b) Add a tick box at each import: "These are published works: look their titles up online", off unless you tick it. (c) Make it a setting of the project.
   **My recommendation:** (b): you decide per import, knowing what the files are.
   <sub>(FR-643)</sub>

23. **Two switches on the Rules screen that change nothing**
   **What it is:** "Every source records its consent status" and "Keep an append-only, hash-chained audit log" are shown as switches, but the app does both always, whatever the switch says. Nothing unsafe follows, but unticking the second suggests the log stops, which it does not.
   **Your options:** (a) Show both as fixed facts ("always on"). (b) Give the first one teeth: refuse to store an identifiable source whose consent status is "unknown".
   **My recommendation:** (a) now; (b) only if your ethics board expects it.
   <sub>(FR-634, FR-635)</sub>

24. **What the open-format export holds**
   **What it is:** The export of a whole project in open formats names its folders by participant codes, but the records inside (each source's data file and its readable page) hold the real names: the export is your own data, complete. After the fix its reference lists (BibTeX and CSL-JSON) will use codes.
   **Your options:** (a) Leave it so and say it plainly in the export's own read-me and in the guide. (b) Plan a separate de-identified export for sharing with others (new work, for later).
   **My recommendation:** (a) now; (b) as a later feature if you share exports.
   <sub>(FR-649)</sub>

25. **The size of this last round**
   **What it is:** Fixing the 3 critical and 18 important findings is about eleven pieces of work, each built, re-reviewed and tested like the earlier ones — clearly more than the single extra fix I expected. The four most serious are under way.
   **Your options:** (a) Carry on with the other seven at the same pace. (b) Finish the four, then stop and wait for you.
   **My recommendation:** (a). They are all problems a researcher or a participant could meet.
   <sub>(Rulings R378, R379)</sub>

**One more thing only a Mac build can settle:** the helper program for audio, video and text recognition is built from Python packages whose exact versions are not all fixed. They will be fixed, with checksums, when the first Mac build can run (it cannot be proved without one). <sub>(FR-650)</sub>

**For your checklist (part 4):** open "Stop watching" and "Delete participant" with the keyboard and see that the box's title is highlighted when it opens. <sub>(FR-633)</sub>

## 7. Added later on 17 November: the fixes, what you found, and what name matching cannot do

**Where the last round stands: it is finished.** You said to carry on, so all eleven fixes of part 6 were built, plus the three things you found yourself: fourteen pieces of work. Each was built, read by an independent reviewer who tried to break it, and corrected until the reviewer had nothing serious left. They were then tested together once, on a quiet machine — 9,224 unit tests, 222 browser scenarios, the desktop scenarios and the rest, all passing — and merged on the working branch. Nothing has gone to the approved version (`main`); that waits for your word. **Your Mac app does not have these fixes yet:** a new build needs GitHub's runs, which are still not starting (see part 5).

**What you found with the app on your Mac — thank you, these are exactly the things only a real library shows.**

- **"97 of 98 items" during a Zotero import of thousands.** The second number counted only what the app had looked at so far, not the whole. Fixed: it shows the real total as soon as the app knows it, and until then says "N items so far" instead of a made-up total.
- **The import that stopped with 213 failures.** I reproduced it here: the most likely cause is that **the disk holding the library filled up**. The app first copies the Zotero database into the library and then the files; when no room is left every item fails ("could not be imported") and the import stops. You have since confirmed that this is what happened. Fixed in the code: before an import starts the app checks that the files will fit and says so plainly if they will not; a disk that fills on the way stops the import at once, with a plain sentence, and it can be resumed once there is room; and the report groups failures by their cause instead of 213 identical lines. **Please do not undo that import yet.** Once the fix is in your app, the clean path is to undo it and import again.
- **"Two sources disagree about the title": the real title against "S0003598X20000800jra 900..915".** That second "title" is a production code a publisher left inside the PDF. Fixed: a title that is plainly a file code, not words, is ignored, so it raises no conflict for you to settle.

**One addition you asked for, built and merged: a suggested folder and the free space on "Choose a library".** Under the "Library folder" box the app now offers a folder in your home folder (`Alexandrine Oxiana`, next to where Zotero keeps its own) with a "Use this folder" button; the box stays empty until you pick, type or press it. Once a folder is in the box the app says how much free space its disk has, rounded down, and adds a note when it is under 10 GB, because an import copies its files into the library. It suggests the home folder, not Documents, for three reasons: iCloud can keep Documents in step without the app being able to tell; a Mac asks your permission the moment a program looks into Documents; and it is the convention Zotero already follows. If the disk does not answer (a network drive that has dropped out) the app shows no figure instead of a guess. <sub>(FR-706; Rulings R447–R450)</sub>

**One more decision**

26. **A log file for the Mac app**
   **What it is:** When something fails in the built app, as with your import, the app keeps no record of what went wrong; I had to guess and reproduce. A log file kept only on your Mac, limited in size, with the same messages the service already writes when a developer runs it (no passwords, no keys, no contents of files), would let you send me the few lines around a failure.
   **Your options:** (a) Build it (small). (b) Leave the app without one.
   **My recommendation:** (a).
   <sub>(FR-686)</sub>

**What the app can and cannot recognise as a participant's name.** After this round one rule decides it everywhere (citations, bibliographies, reference exports, folder names, web addresses). You should know its limits before you share anything.

- **It recognises** the name as you recorded it and the participant's handle; the name in either order ("Maria Lopez", "Lopez, Maria"); typed without its accents or in other capitals; in scripts written without spaces (Chinese, Japanese, Thai); with invisible characters inside it; a family name or a given name standing alone when it has four letters or more (so "Rose gardens" becomes "P-001 gardens" if a participant is called Rose: too much is replaced sooner than too little); and the whole name inside a longer text.
- **It does not recognise** initials ("M. Lopez"); a short name standing alone ("Li" by itself), or two short names together when the record holds three ("Li Na" for a participant recorded as "Wang Li Na", "Văn Nam" for "Lê Văn Nam": only the whole name is replaced, so record such a person also under the short form they go by); a nickname or short form you did not record ("Mari" for "Maria"); a misspelling; a name whose ending changes with grammar, as in Slavic languages or Finnish ("Marii", "Lopezovi"); a Turkish name typed all in capitals; or letters borrowed from another alphabet that only look the same.
- **Inside another author's name** it replaces the participant's whole name ("Friends of Maria Lopez"), and a part of two words or more when that part is the author's own first and last name together (a participant recorded as "Lucía Fernández Ruiz" who signs a post as "Lucía Fernández") or stands in the name of an organisation. It does not replace a first name alone ("Friends of Rosa" stays), nor a double first name or a double family name that another person merely shares ("Juan Carlos Onetti" stays when a participant is called Juan Carlos Pérez), so that authors who share part of a name with a participant are not rewritten.
- **A social-media handle** is the same person with or without its "@". A handle and a plain name are never taken for the same person: the account "@maria" is not the participant "Maria" unless you record that handle for her.
- **Two people whose names differ only by an accent** ("Peña", "Pena") are kept as two participants, each with their own code and consent. If they are one person, merge them yourself.
- **So:** the app says how many names it replaced, but it cannot promise that none is left. Read a bibliography or an export once before it leaves your hands.
   <sub>(FR-664, FR-677, FR-698, FR-699, FR-702; Rulings R403, R416, R420, R427, R437, R438, R440)</sub>

<!-- coverage, part 7: FR-664, FR-677, FR-686, FR-698, FR-699, FR-702, FR-706; defect D31; tasks FR-A21, FR-D31, FR-A22 -->

<!-- coverage: FR-591, FR-138, FR-238, FR-197, FR-198, FR-199, FR-369, FR-403, FR-171, FR-356, FR-372, FR-388, FR-575, FR-595, FR-436, FR-506, FR-520, FR-511, FR-522, FR-532, FR-536, FR-551, FR-458, FR-568, FR-607, FR-609, FR-610, FR-446, FR-447, FR-299, FR-326, FR-288, FR-324, FR-289, FR-320, FR-543, FR-236, FR-343, FR-272, FR-334, FR-344, FR-345, FR-346, FR-347, FR-302, FR-310, FR-323, FR-237, FR-353, FR-354, FR-437, FR-455, FR-471, FR-438, FR-439, FR-441, FR-448, FR-479, FR-481, FR-487, FR-444, FR-450, FR-470, FR-480, FR-501, FR-516, FR-608, FR-478, FR-502, FR-505, FR-482, FR-483, FR-492, FR-533, FR-538, FR-541, FR-559, FR-589, FR-590, FR-535, FR-569, FR-585, FR-597 (plus FR-053 from the problems list, in decision 2). FR-543 is a test-set-up choice of the coordinator's and is not on the page. -->

## 8. Added on 18 November: merged to `main`, and Mac build 5

**It is merged.** You asked me to check and merge. `main` now holds everything built so far, and its files are identical to the branch that was verified.

**Your Mac build was build 9 (24 November 2026) when this part was written; **build 12 (part 12) now replaces it** (builds 9 and 10 came in between; there was no build 11). Build 9 replaced build 8.** It is the first Mac build with the PDF reader, Zotero account sync, cloud folders, Find and acquire, and every fix since your build 4. It passed every start-up check on GitHub's Mac, in both the debug app and the release app from the disk image.

- **Why build 9.** In build 8 you found that nothing on the Optional tools screen would install ("The download did not finish…"). The fault was the app's: the helper that downloads the tools looked for its list of trusted certificate authorities in a place that exists on the machine that built the app and not on your Mac, so it trusted nobody and refused every connection. Build 9 carries that list inside the app, and its build proves it from inside the finished app ("118 authorities from the app's own list"). If an install fails now, the message says whether it is the connection or a certificate that could not be verified (a VPN, a security program or a network that inspects secure connections can cause that).
- **Where (build 9):** GitHub → Actions → "Desktop (macOS)" → run 12 → Artifacts → `alexandrine-oxiana-macos-apple-silicon`. Direct link to the run: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45291457721 — the disk image's checksum (SHA-256) is `1415478b68f59901b1b15a2938b490ca4623e981cb1cb798606fe9c22526852f`. Quit the app, then replace it with the one in this disk image.
- **Build 9 is build 8 plus that one fix — with one thing I have to add (24 November).** The app's own code differs only by the fix. But seven of the ready-made libraries inside the helper that handles media and downloads were picked up in slightly newer versions when build 9 was made (among them the speech-recognition engine, 4.9.0 → 4.9.1), because the build takes the newest version of such libraries on the day. Every check of build 9 passed with them, and nothing suggests a problem; it is a gap in how the build is made (listed as FR-730), not a fault you should see. The rough-edge fixes of 23–24 November are not in build 9; they come in the build after it.
- **Build 8, for the record:**

  - **Where it was:** GitHub → Actions → "Desktop (macOS)" → run 10 → Artifacts → `alexandrine-oxiana-macos-apple-silicon` (209 MB). The browser extension is beside it. GitHub keeps both until 18 December 2026. Direct link to the run: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/44271123395
  - Runs 6, 8 and 9 also show a download of the same name, but those builds failed their checks: two crash at start-up, and the third lacks the last check's proof. Do not use them.
- **What it took.** Build 5 crashed within two seconds of starting on a Mac: at every start the app asked Apple's web engine to clear the sign-in window's saved data before the web engine had been started. That is mended. One check then could not complete on a Mac, the one proving that a web page shown in the sign-in window cannot reach anything of the app; its method relied on an error page that only Linux shows. With the method mended the check passed: on a Mac too, every attempt by such a page was refused.
- **The checklist in part 4 is for this build.**
- **These Mac fixes are on `main`** since 23 November, on your word.
- **One thing to know when you try "Get through my library" (FR-715):** on a Mac, if your library's site cannot be loaded (no network, a wrong address, the site down), the sign-in window stays blank with no message. Deciding what it should say is on the list.

**Before you import again:** undo the import that stopped when the disk filled, then import again with enough free space, or choose "leave the files where they are".

**What GitHub's check found before I merged.** It took several rounds, because GitHub's machines are slower and run at other times of day than this one:

- Seven tests that failed only by timing. Five read an entry before the app had finished writing it, one failed only in the last ten minutes of a day, and one read a status line a moment early. All seven were faults of the tests, not the app, and all are mended.
- GitHub's own package server stalled three runs. The check now falls back to a second server.
- **One real fault in the app, now mended.** The function every file copy goes through could, in a window of a few milliseconds, be left waiting for ever if the file being copied failed to read. An export or import would then never finish, and the app's background service would stop. It could happen when an encrypted project was locked mid-export, or with a damaged or missing file. It was rare, which is why earlier tests never met it. The same mistake was in backup and restore. All three places are mended, reviewed twice, and covered by tests that fail without the fix.

**One more decision for you (27).** The app's background service has no last-resort handler: if any unhandled error ever happens there, the service stops without a word and the screens fail one by one. I recommend deciding this together with decision 26 (the log file): record the error where you can find it, and have the app start the service again. (FR-711)

**Listed, not built:** when both a setting and the project's rules forbid a step in Find and acquire, the app names one in one place and the other in another (FR-709); a sweep for other tests that depend on the clock (FR-710); a rare false alarm in the desktop test harness (FR-712).

## 9. Added on 23 November: what I need from you

Everything built up to 23 November is on `main`, checked by GitHub and on a Mac. The rough-edge fixes of 24 November are in Mac build 10 and, by your word, on `main` too (part 10). What is left is yours. In the order I would do it:

- [ ] **1. Install Mac build 13** (part 13 says where: run 20's download). It replaces builds 8, 9, 10 and 12: build 9 mended the optional tools' downloads, build 10 added the rough-edge fixes, build 12 added the known gaps, the safe closing of the library and attaching without the wait, and build 13 adds the move fix, the screens that no longer wait for ever, and "Look up again". *(Build request 14 is on its way: when part 14 names Mac build 14, install that one instead.)* *(Mac build 15 exists since the evening of 25 November: install that one — part 15 says where. It contains builds 13 and 14.)*
- [ ] **2. Undo the import that stopped when the disk filled, then import again** with enough free space, or with "leave the files where they are".
- [ ] **3. Work through the hands-on checklist in part 4** (51 boxes, about ten areas). Tell me what you find, in any form; a sentence per problem is enough. Three areas matter most because nothing but your Mac can test them: "Get through my library" (the sign-in window), watched cloud folders, and the macOS prompts.
- [ ] **4. Answer the decisions.** There are 30 (28, 29 and 30 are new, in part 10); two are already answered (14 and 25). Each has my recommendation. The quickest reply is "accept all your recommendations except numbers …". They are in part 2 (1–21), part 6 (22–25), part 7 (26), part 8 (27) and part 10 (28–30).
- [x] **5. Say whether the 94 small rough edges should be fixed** (part 3). You said yes on 23 November; they are fixed (part 10).
- [ ] **6. Tell me how much usage I may spend**, and remind me to stop at any usage warning. As a guide from the last round: a small reviewed fix costs about 1% of a week, a fix with two review rounds 2–3%, a hard one 5% or more.

Not urgent, when you have time:

- [ ] **7. Look at the two older review pages**, `docs/review/citations.html` (8 citation entries are flagged for you) and `docs/review/code-colours.html`, and tell me what to change.
- [ ] **8. Decide about an Apple Developer account.** Without it the app is not signed by Apple: macOS warns when you open it and you must choose "Open Anyway". It is needed only before the app is given to anyone else.
- [x] **9. On GitHub, make `main` the default branch.** Done by you on 23 November.

What I do once I have your answers: fix what your tests find, apply the decisions, then close the project out (a last check of the guide and the notes).

## 10. Added on 24 November: the rough edges are fixed — what changed, and what to check

The 94 rough edges of part 3 are fixed. They were built in seven batches, and a second reviewer checked each batch and tried to break it. Then everything was tested together. They come to you as **Mac build 10**, and nothing in it needs a decision from you before you use it.

- **Where:** run 13 of "Desktop (macOS)" on GitHub: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45321193812 — at the bottom of that page, under "Artifacts", download `alexandrine-oxiana-macos-apple-silicon`, unzip it and open the `.dmg` inside. Its SHA-256 is `de3f679d60def4bc9671800025054c31d3fc592661f8950bdd6563f8520999f9`.
- **It replaces builds 8 and 9.** It contains build 9's download fix and everything below.
- **It passed every check on GitHub's Mac** (24 November): the app starts, reaches its helpers, and stops cleanly; and the new "Closing Alexandrine Oxiana" window appeared there two seconds into a slowed quit, as it should.
- **It is in `main`** (the approved version) since 24 November, shortly before 11 pm Central on the 23rd: you said "Merge and keep building please". GitHub's check of `main` has been red since then for a reason outside the app (a package mirror missing a file; see the end of this part and part 11).
- **What I built next, as you asked:** the known gaps at the end of this part (FR-717 to FR-741). They are done: part 11.

### What you will notice

**The library and projects**
- A collection's little arrow now opens and closes it with a mouse click.
- Renaming a workspace tag asks you first.
- An import's report shows "Collections created" and "Tags created". For older imports too, the review queue now warns that names may come from folder names.
- A new project whose rules need things only you can give (such as a destruction date) lists them as soon as it is created, with "Open Governance".
- On Fieldwork you can detach a signed form ("Detach the form…"). The app asks for a reason.
- A project name written right to left no longer flips the banner.
- An interrupted change is reported once per project: "A change to a source in <project> did not finish and could not be undone. Close the library and open it again to put it back." *(The next build changes these words: part 11, "When a change was interrupted".)*

**Locked and encrypted projects**
- The project picker marks a locked project "(locked)", and Governance, Audit log and Fieldwork link you to unlock it.
- After you unlock a project, Capture tells you what the lock cut: "A lock stopped N links in this project from being captured. The links were not kept while the project was locked: add them again to capture them."

**The PDF reader**
- When a highlight in Chinese or Japanese text crosses a line break, the lines are joined without an added space.
- If a source's linked PDF is missing but a copy has been added, the reader opens the copy.

**Recordings and transcripts**
- If a recording's file has changed, the player stops with: "The recording stopped: its file is no longer as the app stored it — it was changed outside the app, or it is damaged — so it cannot be played from here. Check the verification report."
- After a long pause, a recording plays again without a false "may be damaged".
- When you move the library, a running transcription stops and carries on after the move.
- In Optional tools, the sentence now reads "Each download contacts only the addresses listed with the tool".

**Watched folders**
- During a folder's first look the screen shows "Watching — looking through the folder…".
- A line counts the files that were not brought in again because they were already in the library.
- A source opened just after it came in from a watched folder shows where it came from straight away (before, only a few seconds later), and its two buttons work from that moment.

**Zotero**
- Imports and syncs now say that removals in Zotero are not copied here: for example, a tag you take off there stays on here.
- A sync whose end was never written no longer claims the app was closed.

**Find and acquire**
- A source whose linked file is on a disconnected drive now says: "Its linked file cannot be found at the moment; the drive it is on may not be connected." It offers "Get a copy for this source". "Use this file" then adds the copy beside the link, and the link stays.
- Each found-file card has "Look at the file". It opens the file in the reader, to look at only; nothing is added to your library.
- "Service cannot be reached" appears once, not twice.

**Getting a PDF through your library**
- If you press a button while its last request is still under way, the app tells you to wait ("Wait until the test has started.").
- A late answer can no longer close a newer sign-in window.

**Closing the app**
- If closing takes more than two seconds, a small window "Closing Alexandrine Oxiana" says: "Your library is being closed safely. This can take up to a minute and a half." It does not take the keyboard.

### What became safer underneath
- An interrupted change is undone correctly even if the app is interrupted twice. **This mends an older fault:** an undo that ran a second time could delete a source's original annotations and still report success.
- A lock now reaches a file at the very moment it is opened. **This mends an older fault:** a lock at exactly that moment let one whole picture through. Your documents had a separate guard.
- If something put there by hand blocks an original the app must put back, the original is kept and the change is left unfinished. Before, the original could be deleted.
- The app no longer reports its own writes as "changed outside the app". Real outside changes are still reported.
- A transcript's two files are stored together or not at all.

### Things only you can check in build 10 (still the build to use; part 11 has the list for the next one)
- [ ] Start something long, such as a transcription, then quit with **Cmd-Q**. Does "Closing Alexandrine Oxiana" appear if closing takes more than two seconds, and does the app end completely? (FR-731)
- [ ] In the review queue, press "Look at the file" on a found PDF. You should be able to read it but not add anything. Close it and note where the keyboard focus lands.
- [ ] Unplug the drive that holds a source's linked file and press "Get a copy for this source". After "Use this file", the reader should open the copy.
- [ ] In Optional tools, install "Speech model: tiny". This is build 9's fix, which you have not yet confirmed.
- [ ] Highlight lines in a Chinese or Japanese PDF. The highlighted text should read correctly.

### Three more decisions for you (28, 29, 30)

28. **Links waiting to be captured when a project is locked**
   **What it is:** If you lock an encrypted project while links are still waiting to be captured, the app forgets them (nothing of an encrypted project is kept readable or in memory at a lock) and tells you after the unlock how many were dropped, so you can add them again.
   **Your options:** (a) Leave it so. (b) Keep the waiting links sealed inside the project and offer them again after the unlock.
   **My recommendation:** (a) for now: (b) means writing a queue of web addresses into the project at every lock, a new kind of stored data with its own rules; worth it only if you lock projects in the middle of capturing often.
   <sub>(FR-719)</sub>

29. **Tool downloads on a network that inspects secure connections**
   **What it is:** Build 9 made the optional tools download with the app's own list of trusted certificate authorities. On a network that re-signs secure connections with its own authority (some universities, some security programs), the download is still refused, with a message that says why, because the app does not look in your Mac's keychain where such an authority is installed.
   **Your options:** (a) Leave it so: on such a network you download the tool on another network. (b) Let the app also trust what your Mac's keychain trusts: it needs one more ready-made library in the app, and it means that whoever controls such a network could see and change what is downloaded (the app still checks each download's fingerprint against the one it expects).
   **My recommendation:** (a) unless you meet the problem: you said no such network is in your way.
   <sub>(FR-722)</sub>

30. **Logging out or shutting down while the app is open**
   **What it is:** From the next build, Quit (Cmd-Q, the Dock's Quit) closes the app the safe way: it waits for its helper programs and shows "Closing Alexandrine Oxiana" if that takes more than two seconds. When macOS itself asks the app to quit — you log out, restart or shut down — the app still ends at once, as it always has; its helpers then stop by themselves, and nothing is lost by that (every change is made so that an interruption is undone or completed the next time the library is opened).
   **Your options:** (a) Leave it so. (b) Make the app hold the logout until it has closed safely; macOS would then tell you the app interrupted the logout, and you would log out again once it has closed. (c) Ask macOS to wait for the app without cancelling; this can only be tried on a real Mac.
   **My recommendation:** (a) now; (c) later if you ever see a "the last change was not finished" notice after a shutdown.
   <sub>(FR-731)</sub>

### What I was building next (24 November, 2:30 am Central)

*This was the state in the night. All of it is now done: part 11.*

### Known gaps found during the round (not fixed)

*24 November, later: all of these but FR-722 (your decision 29) are now built — part 11 says what became of each, and what is still open. The list is kept as it was written. One line of it was wrong: FR-738 does not need "two crashes in a row" in any build after build 10 — it can no longer happen there at all; part 11 says what remains of it.*
- **FR-738:** after two crashes in a row, the second at one exact moment of Find and acquire's own repair, that project would stay blocked: each time the library opens, the app tries to undo the change and refuses. Nothing is lost. It is very unlikely.
- **FR-735, FR-736:** when a file put there by hand is in the way, the original is kept, but the app cannot yet put it back itself, and its messages do not tell you what to do.
- **FR-722:** a network that inspects secure connections (some universities) still refuses tool downloads. The app's message says why.
- **FR-729:** warnings shown when a library reopens are gone after a restart.
- **FR-733:** a move refused at its start restarts a running transcription.
- **FR-727, FR-728:** a broken shortcut counts as a present file, and a waiting entry is not judged again when a file arrives some other way.
- **FR-723, FR-737:** rare cases in undoing an unfinished change.
- **FR-724, FR-732:** small inaccuracies in an export's notes about left-out files.
- Small technical points, and small points of wording, focus and speed: FR-725, FR-726, FR-730, FR-734, FR-739, FR-740, FR-741.

## 11. Added on 24 November: the known gaps are built — what changed, and what to check

You said "keep building". The 23 known gaps of part 10 are built; the other two of the 25 are your decisions 28 and 29 and stay so. A second reviewer checked each batch and tried to break it; several were sent back and mended, and then everything was tested together. Nothing in it needs a decision from you before you use it.

- **Where it stands:** built, tested together on my side, and green in GitHub's own check: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45464905103
- **There is no Mac build of it yet.** I asked for Mac build 11 twice. GitHub cancelled the Mac job four times, each time about fifteen minutes after it was queued, without ever giving it a Mac; nothing of the build ran, so this says nothing about the app. The last time a Mac was given was for build 10, the night before. I cannot see GitHub's reason from here; the cancelled job's page may show it: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45464905098 (the job "apple-silicon (macos-15)"). I will ask again with the next change (FR-749, below) and put the download here when it exists. *(Asked again as build request 12: part 12.)*
- **Until then, build 10 is the build to use** (part 10 says where). What follows describes the next build. *(That build now exists: Mac build 12, part 12.)*
- **It is in `main`** (the approved version) since 24 November, about 3 pm Central: you said "merge". The app's code in `main` is, file for file, the code that was tested and that passed GitHub's check. GitHub's check of `main` itself passed on that merge (4:13 pm Central): https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45487722814

### What you will notice (in the next Mac build)

**Quitting the app**
- Quit (Cmd-Q, the Dock's Quit) now closes the app the safe way. If that takes more than two seconds you see the "Closing Alexandrine Oxiana" window. Logging out, restarting or shutting down still ends the app at once (decision 30).

**The library and projects**
- If "Move library" is refused (for example, the destination is not empty), a running transcription is no longer stopped: it goes on.
- The warning that the watched folders were not started goes away by itself once their list can be read again.

**Locked and encrypted projects**
- A file sealed with another project's key no longer says the project is locked: "An encrypted file could not be read (damaged, or made with another key)."

**Watched folders**
- "Bring in the new version…" and "Keep the library's copy as it is" now say what happened: "The disk is full. Free some space and try again.", or "Watching of this folder stopped before this could be done, so nothing was changed. Try again."

**Find and acquire and linked files**
- A linked file whose place now holds a shortcut (a symbolic link, even to a real file) or a folder counts as missing. It appears under Missing files and in Find and acquire, and the reader says "File not found".
- An entry waiting for a copy says "In your library" once its source has a file by another route.

**Getting a PDF through your library**
- Leaving Find and acquire while a sign-in window was opening could leave a stuck sign-in that blocked every "Get through my library" for up to half an hour. That is mended.

**Exports**
- An export's notes about left-out files are more exact: where a record is missing they name it, instead of saying the audit log "does not hold together".

**The PDF reader**
- More Chinese and Japanese highlights join correctly across a line break (full-width spaces, split numbers, superscript note marks).

**The browser extension's pairing**
- A pairing the app cannot save in time is refused with "…so the browser is not paired. Show a new code in the desktop app and pair again."

### When a change was interrupted

This is the largest part of the round, and I hope you never meet it: the app was closed or crashed in the middle of a change and cannot simply undo it.

**The app never deletes, overwrites or moves a file it can tell is not its own: it waits, and tells you which file is in the way.**

- The warning has "Resolve…". The list names the file and its place, for example: "{file} was changed or put there outside the app, so the app left it as it is. Move it somewhere outside the library (it is kept there as it is), then choose “Roll it back”."
- You move that file out of the library and choose "Roll it back".
- Where the app's own kept copy of a removed file is gone, you can choose "Close this change as it is". The app says plainly whether that file is lost or merely cannot be confirmed, and: "Closing deletes nothing. The project takes changes again, and a warning about what could not be put back stays until you dismiss it."
- Such warnings now stay until you press "Dismiss", also after a restart.

**The honest limit.** A change that an older build (up to 10) left stuck at one exact step cannot be closed this way: the app keeps the only copy of the earlier state, and closing would delete it. A backup made before that change is the way. No build from 11 on can produce that state. This corrects what I told you in the chat during the night, that such a change could be closed.

### What became safer underneath

- Every ready-made library inside the media helper is pinned to exactly what build 10 holds, and the build fails if anything differs. Builds no longer change by themselves (the speech engine had moved on its own between builds 8 and 9).
- A move of the library never has a folder watch running during the copy.
- A lock now also cuts off a picture that was being sent.
- Find and acquire's queue no longer reads every record again after each opening.
- A browser pairing that could not be saved in time is taken back, never left half-made.

The reviews caught, on the way: watches restarted in the middle of a move; a ruling of mine that would have moved a hand-placed file into a folder the app empties; and a guard that, in one contrived sequence, would have let a close delete the only copy of a file.

### Things only you can check in the next Mac build (no build 11 was ever made; part 12's list is the one to use)

- [ ] Start a transcription, then quit with **Cmd-Q**. You should see "Closing Alexandrine Oxiana" if closing takes more than two seconds, and the app should end completely. GitHub's Mac has not yet run its test of a quit sent as a system request, because no Mac build has run. Your own Cmd-Q is the last word.
- [ ] The same with the Dock's Quit.
- [ ] In Optional tools, install "Speech model: tiny" (still unconfirmed since build 9).
- [ ] Replace a linked file with a folder, or unplug its drive. Missing files and Find and acquire should list it, and the reader should say "File not found".
- [ ] Start "Move library" to a folder that is not empty while a transcription runs. The move is refused and the transcription goes on.

### Still open

**Your decisions (part 10):**
- 28, links waiting when a project is locked: I recommend (a), leave it so.
- 29, tool downloads on a network that inspects secure connections: I recommend (a), unless you meet the problem.
- 30, logging out or shutting down: I recommend (a) now; (c) later if you ever see a "the last change was not finished" notice after a shutdown.
- **31 (new, below), attaching a file when a metadata service says "too many requests": DECIDED on 24 November — you said "b now and c next", and that the message reads "Waiting for lookup service response." (b) is being built now; (c), "look up again", is the piece after it.** *(Both are built: (b) in build 12, (c) in build request 13 — part 13.)*

**Listed in this round, not built (most serious first):**
- **FR-749:** a library closed while a file is still "Attaching…" is written into after its lock is released. Being fixed and reviewed now; it comes with the next build (see "What GitHub's own check found", below). *(Built since: part 12.)*
- **FR-738:** a library already holding a change stuck by an older build stays blocked; a backup is the way. Very unlikely (a crash at that one step under build 10 or earlier). In two rare shapes the app also refuses a close that would be safe.
- **FR-746:** the "never touch what is not its own" rule does not yet cover a hand-put file where the app only adds to its own logs, or inside a folder the change made. Far-fetched.
- **FR-745:** with a shortcut or folder at a linked file's place, Find and acquire still suggests a disconnected drive; whether to follow such a shortcut is a choice with a safety side.
- **FR-744:** after two failed saves and a restart, a pairing can be listed again; nobody can use it.
- **FR-742:** a few build tools and the Linux side of the helper's build are not yet pinned.
- **FR-743:** after an older kind of restore, an export can call false-dated evidence verified. Very narrow.
- **Small points:** FR-717, FR-725, FR-729, FR-734 and FR-740 each keep a small leftover of wording, timing or a rare join.
- **Tests only:** FR-747 and FR-750 are three tests that failed once on a heavily loaded machine and pass alone; they are watched, not changed. *(Corrected since: FR-750 was a real weakness of the screen, not only of its test — a first reading that never got an answer left it waiting for ever. Mended: part 13.)*

### What GitHub's own check found after the push

The round passed every test on my side, and then GitHub's check of the same code failed twice. Both were followed up rather than run again until green.

- **A test of Find and acquire** depended on timing and failed on GitHub's slower machine. The app was right and the test's order was wrong. The test is mended.
- **The desktop test attached a file and waited more than a minute.** The app had asked a public metadata service about the file, was told "too many requests", and waited as long as the service asked. That is what the app does today, in build 10 as well; it is decision 31 below. The test now switches the lookups off for its project through the real settings screen, so it no longer depends on a public service.
- **A guard** now fails any unit test that reaches the internet without having prepared for it. It found one more such test, which is mended.
- **A fault in the app, older than this round, came to light on the way** (FR-749): if you close the library, or open another one, while a file is still "Attaching…", the close finishes at once and the attach later writes the new source into the library after its lock has been released. In the test nothing was lost. But another device or the command line could be using the library at that moment, and the app's own rule is that nothing is written into a library after its lock is released. The fix is being built and reviewed now and comes with the next build: a closed library refuses every write, and a close cancels an attach that has not written anything yet, with a plain message. Quit will then also no longer wait a minute in that case.

### One more decision for you (31)

31. **Attaching a file when a metadata service says "too many requests"**
   **What it is:** When you attach a file, the app first asks public services (Crossref, OpenAlex, Open Library, the Library of Congress) for its details. If one answers "too many requests", the app waits as long as that service asks, up to a minute per try, and then asks again. Measured with a stand-in: one minute for a plain PDF with one such answer; three minutes if every service keeps answering so; nine minutes for a PDF with a DOI. Several files wait one after another. All you see meanwhile is "Attaching…" with the buttons off: no progress and no Cancel. One of these services appears to have changed its limits for requests without a key (its answers now carry a shared allowance), so this may happen more often than it used to. When a lookup fails outright (no network), the file comes in within seconds marked "needs review", and nothing looks that record up again later.
   **Your options:** (a) Wait, as now. (b) Bring the file in at once, marked "needs review", whenever a service asks to wait: small to build; the record then holds only what the file itself says, and you fill in the rest by hand. (c) As (b), and add "look up again", which completes such a record later: a medium piece of work. (d) Keep waiting, but for about ten seconds at most, with "Looking up the details…" and a Cancel.
   **My recommendation:** (b) now and (c) next. A file you chose should be in your library at once; what the services know can follow.
   **Decided, 24 November:** (b) now and (c) next, with your words: the file comes in at once, marked "needs review", and the line reads "Waiting for lookup service response." One thing to know until (c) is built *(it is now: part 13)*: nothing looks such a record up again by itself yet, so "waiting" becomes literally true with (c); until then you complete the record by hand in the review queue, or it stays as it is.
   <sub>(FR-748)</sub>

## 12. Added on 24 November, evening: closing the library safely, and attaching without the wait

After the merge you asked for, two more pieces are built. The first mends an older fault: a library closed while a file was still "Attaching…" was written into after its lock was released. The mend covers everything that can still be running when a library closes. The second is your decision 31 (b): attaching a file no longer waits for a metadata service that says "too many requests". Each was checked by reviewers who had not built it and tried to break it: the first through four reviews, the second through two, and both were sent back before they were approved. They were tested together and are pushed as build request 12.

- **Tested together on my side:** every step passes. The first full run caught two faults of the close work, and both were mended before anything was pushed (they are in the list of what was caught, below); the second full run passed everything except one of 224 browser scenarios, which failed once in one browser for a cause that is older than this work and is now understood (FR-750, under "Still open").
- **GitHub's own check passed** (24 November, 7:40 pm Central): https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45520284119
- **Mac build 12 exists** *(since 25 November, 12:50 am Central, Mac build 13 replaces it: part 13)* — it was the build to use (it replaces build 10; there never was a build 11). Run 18 of "Desktop (macOS)" on GitHub: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45520284023 — at the bottom of that page, under "Artifacts", download `alexandrine-oxiana-macos-apple-silicon`, unzip it and open the `.dmg` inside. Its SHA-256 is `5c418d3874c28ccc6edaa28cb36d5bca7e6883769b35aeee4a5308274b9e7b44`. GitHub gave the job a Mac this time, after five refusals during the day. Every check of the build passed: the app starts from the disk image and its helpers start, answer and stop; every ready-made library inside the media helper is the pinned version (56 of 56); and, for the first time on a Mac, **the test of Quit ran and passed**: a quit sent as a system request closed the app the orderly way twice, and when closing was slowed the window "Closing Alexandrine Oxiana" appeared after two seconds.
- **It is in `main`** (the approved version) since 24 November, about 7:50 pm Central: you said "merge when ready", and I merged once GitHub's check was green. The app's code in `main` is, file for file, the code Mac build 12 was made from.

### What you will notice

**Attaching a file**
- When a lookup service answers "too many requests", the file is in your library at once, marked "needs review". Its line in "Attached files" reads: "{file} — Stored; it needs review: Waiting for lookup service response."
- In the review queue the same sentence stands first under "Why it needs review".
- The other services are still asked; if one confirms the file, it comes in as usual.
- A service that asked to wait is left out for every file until the time it named (an hour at most).
- Bulk Import and Zotero still wait, as before, with their own progress.

**Closing the library, or opening another, while something is running**
- A file still "Attaching…" is not added, and its line says: "The library was closed or went offline before {file} was attached, so nothing was changed. Attach it again when the library is open."
- "Bring in the new version…" or "Keep the library's copy as it is", cut the same way, says: "The library was closed or went offline before this could be done, so nothing was changed. Try again when the library is open."
- A file a watched folder was bringing in stays in its folder and is brought in next time.
- A Bulk Import is left paused, with no file marked failed, and can be resumed after you open the library again.
- A backup is cancelled: no backup is made, nothing is recorded, and no "backup failed" warning appears when you open the library again.
- Quit no longer waits a minute for a file whose lookup was waiting.
- If the library was closed under a save, Governance and "Your library" say "That library has been closed, so nothing was changed.", not "changed elsewhere", and "Your library" keeps what you typed.

### What became safer underneath

- Once a library is closed, nothing is written into it: the app's own rule, now enforced in one place for every kind of change.
- A close lets a change that is already being written finish first.
- In an encrypted project, the keys are wiped only after that.
- A data destruction caught by a close stops cleanly and is finished the next time the library is opened. A destruction that did happen is never answered with "nothing was changed".
- Nothing more is sent to a lookup service once the library begins to close.
- A lookup service that asked to wait is not asked again before its time, also when several files are attached at once.

The reviews caught these on the way:
- a Bulk Import cut by a close had its remaining files marked failed;
- a backup cut by a close was recorded as failed;
- a destruction that had happened could be answered "nothing was changed";
- a change of mine to the retry record would have let an attempt that crashes the app be made again at every opening;
- the first build of the "do not wait" rule still asked a service again when files overlapped, and slowed Bulk Import down.

And the full test run, after all the reviews, caught two more, both mended before the push:
- "Move library" left the old copy's search index open, so the old copy was not the exact copy the move checks for (the index can be rebuilt; nothing of yours was touched);
- an integrity check that was waiting when the library was moved said the library was "closed" where it should say it was moved.

### Things only you can check in Mac build 12

- [ ] Attach several PDFs at once. They should be in within seconds. A line ending "Waiting for lookup service response." is this case, not an error.
- [ ] Start a Bulk Import of a folder, close the library while it runs, then open it again. The import should be shown as paused (or "interrupted"), "Resume" should carry it on, and no file should be marked failed.
- [ ] Attach a large file and close the library at once. The file is either there, complete, or its line says nothing was changed; never half.
- [ ] Quit with **Cmd-Q** while something long runs (a transcription), and once with the Dock's Quit: the app should end completely, with "Closing Alexandrine Oxiana" shown if closing takes more than two seconds. GitHub's Mac passed its own test of this (above); your own Cmd-Q is the last word.
- [ ] In Optional tools, install "Speech model: tiny" (still unconfirmed since build 9).
- [ ] The checks of part 11's list that are not repeated here still apply to this build: a linked file replaced by a folder, and "Move library" to a folder that is not empty while a transcription runs.

### Decision 31 (c): four choices

With (c), an entry that is waiting is looked up again later, and what the service says appears on the entry as suggested matches. Nothing in the record changes until you accept one.

31c-1. **Automatic, or by hand only**
   **What it is:** Waiting entries can be looked up by themselves while the library is open, and with a "Look up again" button.
   **Your options:** (a) both; (b) by hand only.
   **My recommendation:** (a). The automatic tries are limited in number and only add suggested matches.

31c-2. **May a later answer fill a record by itself?**
   **Your options:** (a) never: it stays a suggestion; (b) allow it for a perfect match.
   **My recommendation:** (a), never.

31c-3. **"Look up again" before the service's named time**
   **Your options:** (a) the button waits: it is off and says when it can be used; (b) it sends one request at once, as your own act.
   **My recommendation:** (a).

31c-4. **Lookups that failed outright** (for example, no network)
   **Your options:** (a) not covered; (b) kept from now on and offered by hand only; (c) also tried again automatically.
   **My recommendation:** (b).

I build my recommendation for each unless you say otherwise before the build starts. *(Built so: part 13, "the four choices, as built", which also says how each can still be changed.)*

### Still open

- **FR-068 (added 24 November, 9:20 pm Central; CORRECTED at 9:50 pm — what stood here was wrong on the main point):** I wrote that after a move that stopped, running it again to the same folder could finish without copying your later changes, and gave advice to avoid that. **In build 12 that cannot happen through the app:** the Move dialog always checks the destination first, and it refuses a folder that already holds the stopped move's copy ("not empty"). The fault the review proved needs a request that skips that check, which the app's screens never send. **So there is nothing for you to avoid, and the advice is withdrawn.** What is true in build 12: after a move that stops at that one late step, the copy it made stays at the new place, unused, and nothing says so; to move the library you must choose another, empty folder, and the leftover folder can be deleted. The fix being built makes the engine refuse such a request by itself (not only because the dialog checks), tells you after such a stop that the copy at the new place is not used and can be deleted, and makes the leftover folder say what it is when opened. *(Changed at 10:20 pm: a first version of the fix let the move be run again into the same folder; its review found that unsafe, so the app will go on refusing, as it does today, and say why.)* *(Superseded from build request 14: the app's engine now refuses that folder too, the dialog says why, and the leftover folder says what it is — part 14, B.)*
- **FR-755 (the first thing I build next) — corrected at 7:30 pm Central; what I wrote here before was wrong on one point:** if "Move library" fails at its very last steps — or if the app is killed or the Mac goes down in those last moments of a move — the library is left half-switched. **Nothing is lost:** the new place holds the whole copy, checked file by file before the switch began, and the old copy is untouched. But I wrote that the move "then finishes when the library is opened". It does not: today the app has no way to finish such a move, and the library opens only read-only, at the old place and at the new one, from then on. That is older than this work (it has been so since the move was built) and no review had caught it; the worker building this fix found it by trying it. The fix, being built now: opening the library at its new place finishes the move and tells you so; and a move that fails late closes the library and says where to open it. Until that build: if a move ever ends with the library read-only and the words "a move into this folder has not finished", stop and tell me — do not delete either copy. *(Built, with three reviews: part 13, A. The advice above — stop and tell me — is for build 12 only.)*
- **FR-750 (built with it):** the Find and acquire screen can sit at "Reading the projects…" with no error and no "Try again" when its very first requests fail. Seen three times in the test browser, never on a Mac so far; the cause is found. *(Corrected and built: the cause was a request that never got an answer, not one that failed — part 13, B.)*
- **FR-749:** a close waits without a time limit for a change being written, so a change stuck on a vanished network drive holds the close (Quit still gives up after a minute and a half). Unlikely.
- **FR-749:** a picture or text-recognition job already running at a close can make and remove a scratch folder after it. The app stops these queues first, so you should not meet it.
- **FR-749:** a Bulk Import that does not pause in time may remove its own scratch folder late. Rare.
- **FR-749:** a forced exit during a very large cancelled backup can leave a partial file until the next backup. Very unlikely.
- **Decision 31 (b):** the hold on a service is kept in memory, so after the library is closed and reopened one request can go early. Until (c) is built, nothing looks a waiting record up again by itself. *(Both closed by build request 13: part 13.)*
- **FR-753:** two small corners of that hold: one request can go early when answers arrive out of order, and a file can wait a moment longer than needed. Nothing is lost.
- **FR-751:** a destruction certificate's status can say a backup "was not removed by the app" when it was. A wording to correct.
- **FR-752:** in an encrypted project, a source's folder name and one of its files hold its title in the clear. Whether this is as designed or a gap is being checked; it is not yet judged.
- **FR-754:** the "automatic backup failed" warning says "make one now from the project's settings", but no screen offers a backup by hand. A sentence to correct, or a button to add.
- **FR-747:** a test only.

## 13. Added on 25 November, just after midnight: the move finished safely, screens that no longer wait for ever, and "Look up again"

After build 12, three more pieces were built for the next Mac build (build request 13). The first mends the fault I told you about at 7:30 pm. A "Move library" that stopped at its very last steps left the library read-only for good. Now the move is finished when you open the library at its new place. The second: a screen that gets no answer from the app's own service no longer waits for ever. After twenty seconds it says so and offers "Try again". So far this covers Find and acquire, Watched folders, Zotero sync, the opening screen and the library screen. The third is your decision 31 (c), "Look up again", built with my recommendation for each of its four choices, since you did not change them. Reviewers who had not built the work checked each piece and tried to break it. The move fix went through three reviews. Find and acquire's part went through one. The opening screen's went through two. "Look up again" went through four: two for the part that does the lookups and two for the screen and what drives it. Every piece but Find and acquire's was sent back at least once before it was approved.

- **Tested together on my side:** every step passes: the tests of every part, the service, the Mac shell's own tests, a Linux build, the app started and quit, and 228 of 228 browser scenarios. The first full run had two of those scenarios fail. I read both before believing them: the test harness had opened the next page while the page before was between two of its own readings. Nothing in the app was at fault; I mended the harness, and the whole browser step was run again and passed.
- **Pushed as build request 13** at 12:35 am Central on 25 November.
- **GitHub's own check passed** on this code: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45557680438 (green at 1:02 am Central, after an hour). **Afterwards one test failed on GitHub, twice**: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45561718000. It is one of about 11,600 tests, a test of Find and acquire (listed as FR-757). *(Corrected at 5:57 am Central on 25 November. I wrote here that this test failed every time and that the date and time caused it. Both were wrong; I had guessed and not yet tested the guess. The test fails about one run in four, and what it caught is a small fault in the app itself, older than this build: when a download of a free copy was stopped at one exact moment — by stopping the search, or by locking or closing the library — the app could still open a connection to the site it was about to download from. An independent review measured how far that went: the app could look up the site's name and connect to it, so the site could see that your computer connected; no request was sent, nothing about what you were looking for went out, and nothing was downloaded or kept. The mend is three lines, the review confirmed it, and it comes with build request 14. So Mac build 13 has this small fault, as the builds before it have; it is safe to use.)* Because GitHub's check fails often until the mend is in, I do not recommend merging build 13 by itself; build request 14 is otherwise ready.
- **Mac build 13 exists, and it is the build to use now** (it replaces build 12). Run 20 of "Desktop (macOS)" on GitHub: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45561718089 — at the bottom of that page, under "Artifacts", download `alexandrine-oxiana-macos-apple-silicon` (you must be signed in to GitHub). The disk image's SHA-256 is `cc6d1f090860486c8706511a2a6b396cc99c0f6a32253f0022cf2059d7250288`. GitHub's Mac built it at 12:36 am Central on 25 November and ran every check on it: the app starts from the disk image, its helpers start and stop cleanly, Quit by a system request goes the orderly way (2 of 2 runs), and nothing is left running. *(Superseded on the evening of 25 November: Mac build 15 exists — part 15 says where to download it.)*
- **It is not in `main`** until you say so. *(Changed at 3:15 am: my recommendation is now to merge build request 14 instead, which holds all of this plus the mend of that test — part 14 will ask.)*

### What you will notice

**A. "Move library" when it stops at the very end**

A normal move is unchanged. What follows is only for a move that stops after the copy was checked and while the library was being switched to its new place. That happens if a step fails then, or if the app is killed or the Mac goes down in those last moments.

- The move does not carry on with the library half-switched. The library is closed, and the Move dialog says: "The move did not finish, so the library has been closed. Open it at its new place, {new folder}, and the move will be finished then; nothing is lost." ({new folder} is the folder you chose.)
- If the move was taking only some projects to a new library, it says: "The move of the projects did not finish, so the library has been closed. Open the new library first, at its new place, {new folder}: the move will be finished then. Until then the library they came from opens only read-only; after that it opens again for the projects that stayed. Nothing is lost."
- When you open the library at its new place, the move is finished first. The same happens when the app reopens that library at its start. First the app checks every file at the new place again against the move's own record. This takes as long as the move's own check did, roughly one to two minutes per 10 GB on an external drive. The opening waits for it. Then, shown once: "The move of this library to this folder had not finished. It was finished when the library was opened here; nothing was lost."
- If it cannot be finished yet, the library opens read-only and says why, for example: "The move of this library to this folder has not finished, and it could not be finished now because the disk is full. The library is open read-only, and both copies are kept; opening it again will try again." Other versions name other causes: the folder cannot be written to; the library is open in another program or on another computer; a step failed; the old copy's drive is not connected; or a newer version of the app saved the library.
- If files at the new place were changed by hand since the copy was checked, the move is not finished. The library opens read-only and says how many files no longer match, and whether the old copy is still whole. Where the app cannot finish a move at all (its record is damaged, or something was changed by hand), the warning ends: "Both copies are kept as they are, and this library is open read-only. Tell the developer before changing or deleting either copy."
- If you open the old place of such a move instead, it is read-only and names the new place: "Read-only — this is the old copy of a library whose move has not finished. Open the library at its new place, {new folder}, and the move will be finished then; nothing is lost." The old copy of a move that did finish says, as before: "Read-only — this is the old copy of a library that was moved. Changes are off." It says this also while the new place's drive is unplugged.
- An old copy cannot be deleted while its move is unfinished: "The move of this library has not finished, so its old copy cannot be deleted yet. Open the library at its new place first; the move is finished then." Nor while the new place cannot be reached: "The old copy cannot be deleted now: the library's new place cannot be reached, so the app cannot tell whether its move has finished. Connect the drive the new place is on and try again."

**B. Screens that got no answer**

- On Find and acquire, Watched folders and Zotero sync, a screen whose first reading of the library gets no answer within twenty seconds says: "The library service did not answer in time." Below it is a "Try again" button that reads again what is missing. Before, Find and acquire could stay at "Reading the projects…" for ever.
- Where the request could not be made at all, the screen says, as before: "The library service could not be reached." It now has the same "Try again".
- A screen shows one of the two sentences at a time, never both, and one "Try again".
- The opening screen ("Connecting to the library…") gives up after twenty seconds too. It then shows only "The library service did not answer in time." with "Try again". It does not show the list of libraries, because the app does not yet know whether a library is already open. The list of libraries ("Loading libraries…") gives up after twenty seconds in the same way.
- In the library itself, "Loading projects…" and "Loading sources…" give way to the same sentence and "Try again". So does the side panel's list of collections and tags.
- Whatever is still missing is also read again by itself as soon as the screen's connection to the service opens anew.
- A refusal the screens already explained, for example a locked project, shows its own sentence as before, with no "Try again".

**C. "Look up again"** (your decision 31 (c))

This is for entries in the review queue that came in while a lookup service said "too many requests" (the line "Waiting for lookup service response." from build 12). It also covers entries whose lookup failed outright, for example with no network, from now on.

- **By itself:** while the library is open, waiting entries are looked up again at the opening, when an encrypted project is unlocked, and every ten minutes. They are taken one at a time. No service is asked before the time it named. Each lookup is tried by itself at most five times: about 15 minutes after the attach, then 1, 4, 12 and 24 hours after the try before (or later, if the service names a later time).
- **By hand:** an entry that still has something to look up has a "Look up again" button at the end of "Why it needs review". Before the service's time the button is off and reads "Look up again (after {time})". It turns on by itself when the time comes. While it works it reads "Looking this up again…".
- **What the entry then says** (word for word):
  - while still waiting: "Waiting for lookup service response."
  - under the matches, while nothing has been asked yet: "Not looked up yet: the lookup service asked to wait."
  - found: "The lookup service has now answered. Its matches are shown below; nothing changes until you accept one."
  - where the match came from an identifier found in the file, added: "The match was found from an identifier in the file, which may belong to a work the file cites. Check it against the document first."
  - nothing found: "The lookup service has now answered, but it found no match for this item."
  - the project's rules no longer allow it: "This project's rules no longer allow this lookup, so it was not looked up again."
  - after five tries that were all told to wait: "The lookup service asked to wait each time it was tried ({n} tries), so the app has stopped trying by itself. You can still use Look up again."
  - a lookup that failed outright, under the matches, whatever else is shown: "Not looked up: a lookup service could not be reached. You can use Look up again." Where this shows, "No candidate matches were found." does not.
- An entry can have several lookups. It shows every sentence that is true of it, each once.
- New matches are added after the ones already shown. **Nothing in the record changes until you press "Use this match"** (or decide the entry another way), and the match you press is the one accepted.
- A queue you have open does not refresh by itself when the automatic pass adds matches. You see them when you open the entry again.

### What became safer underneath

- **The move:** a move is finished only if every file at the new place still matches the move's own record. The change logs at the new place must begin with exactly what was checked, so a log emptied or cut short by hand stops the finishing. Every mark the move left in the old copy must still be there. When the finishing refuses, both folders are left exactly as they were.
- **The move:** a copy of the new folder made by hand is never finished as if it were the library. Once any part of the old library is marked as moved, a late failure closes the library, so nothing more can be written into a copy that is about to be left behind. After a half-finished move of some projects, the library they came from opens read-only until the new library has been opened. So a backup that runs at the opening cannot block the move.
- **The screens:** a reading that was given up is cancelled, and a late answer changes nothing. Only readings have the limit; a move, an import or an export never does.
- **"Look up again":** each request to a public service is written into the project's change log before it leaves, with ids and counts only, never a title. Each look-up reads the entry again just before it writes, so an entry you have already decided is never reopened. Only one look-up of an entry runs at a time; a second press sends nothing.
- **"Look up again":** a service that asked to wait is now held back also after the library is closed and opened again, after the app is restarted, and when an encrypted project is unlocked. **This closes part 12's open item on decision 31 (b)**, where after a close and reopen one request could go early.
- **"Look up again":** nothing a look-up brought back stays in memory after an encrypted project is locked. The automatic look-ups stop at a move or a close.

The reviews caught these on the way:
- after a move of some projects that failed late, the old library could still be written to, and a change made there would have been left behind;
- a file removed by hand at the new place, days later, and the move would still have been finished with "nothing was lost";
- after a move of some projects that stopped part-way, simply quitting and starting the app could leave the move stuck for good;
- a change log emptied by hand at the new place would not have been noticed;
- the screens called a service that was only slow "could not be reached" (so there are now two sentences), and a stale "did not answer in time" followed you to the next project;
- the opening screen's own browser test was unreliable;
- two look-ups of one entry at once could turn a "found" back into "waiting";
- after a close and reopen, a service that had asked to wait was asked again too early;
- a late answer stayed in memory after an encrypted project was locked;
- a lookup that failed outright was never mentioned beside one that answered, so the screen said "No candidate matches were found.", which was only partly true;
- a double press sent the same requests twice.

### Things only you can check in the next Mac build

- [ ] Move a library to a new, empty folder, as usual. The move should finish without any new message. The library should open at its new place, and you should be able to change something there. If you open the old folder, it should say "Read-only — this is the old copy of a library that was moved. Changes are off."
- [ ] If your review queue still holds entries from build 12 that read "Waiting for lookup service response.", open the library and leave it open for a while (up to half an hour). Each such entry should change by itself: it shows matches with "The lookup service has now answered. Its matches are shown below; nothing changes until you accept one.", or says it found no match. Check that the record itself has not changed until you press "Use this match".
- [ ] Turn Wi-Fi off and attach a PDF. Its entry should say, under the matches: "Not looked up: a lookup service could not be reached. You can use Look up again." (I could not try this on a Mac; if it says something else, tell me the words.) Turn Wi-Fi back on. After a few minutes the entry should still say the same, because failed lookups are not retried by themselves. Then press "Look up again": the sentence should give way to matches, or to "The lookup service has now answered, but it found no match for this item."
- [ ] An ordinary entry that has nothing waiting should show no "Look up again" button.
- [ ] Use Find and acquire, Watched folders and the opening screen as usual. Nothing should look different. If you ever see "The library service did not answer in time.", press "Try again", and tell me where it happened.
- [ ] The checks of part 12's list still apply to this build (Cmd-Q and the Dock's Quit, Bulk Import closed and resumed, "Speech model: tiny").

### "Look up again": the four choices, as built

You had these since 4:25 pm, with my recommendation as what is built unless you said otherwise. You did not change them, so each is built as recommended. Each can still be changed:

31c-1. **Automatic, or by hand only**
   **Built:** (a) both. Waiting entries are looked up by themselves while the library is open, and with the "Look up again" button.
   **To switch later to by hand only:** very small, a one-line change.

31c-2. **May a later answer fill a record by itself?**
   **Built:** (a) never. It stays a suggested match until you accept it.
   **To allow it later for a perfect match:** a real piece of work, a new way of writing a record that would need its own review.

31c-3. **"Look up again" before the service's named time**
   **Built:** (a) the button waits. It is off and says when it can be used.
   **To switch later to "one request at once, as your own act":** small, a few edits and one review (the press would have to pass the hold that is now kept across reopenings).

31c-4. **Lookups that failed outright** (for example, no network)
   **Built:** (b) kept from now on and offered by hand only. They are never retried by themselves.
   **To switch later to also trying them automatically:** very small, a one-line change.

### Still open

This list replaces part 12's entries on FR-755, FR-750 and decision 31 (b). The rest of part 12's list stands.

**Being built beside this build, not in it:**
- **The same "never wait for ever" fix for the other screens (FR-756).** Built for the governance screens, "Your library", search sources, tools, the extension's pairing, the researcher's name, the transcript viewer, the reader, capture and the import; a review sent it back, it has been mended, and it is at its second review. A last small piece follows (the review queue, a source's detail, a new project, the appearance settings). Missing files gets no time limit, since its check rightly takes long; it needs a check that shows its progress. Until then those screens can still sit at their loading words if the service never answers. Seen only in the test browser, never on a Mac. *(Built and in build request 14, except the missing-files check: part 14, A.)*
- **Moving into a stopped move's folder (FR-068).** Built, and approved at its second review with small points that are being mended; it comes with the build after this one. What it does: if you ask to move the library into a folder that holds the copy of an earlier move that did not finish, the app refuses and says so. Nothing is copied over or deleted there. The leftover folder, when opened, will say what it is: that it is not the library, and that it can be deleted. This replaces the last sentence of part 12's FR-068 note. Running the move again into the same folder will not be offered. You choose another, empty folder, or delete the leftover one first. *(In build request 14. Two things in this paragraph are not quite how it was built — when the leftover folder says it can be deleted, and what the dialog advises you to do: part 14, B, has the exact words.)*

**Left over from this round (unlikely to meet):**
- **FR-755:** if the opening that finishes a move is itself cut short (by Quit), the move is finished but its message is missing. After a move of some projects, the library they came from does not say where they went (the Move dialog does).
- **"Look up again":** your press can wait behind the entry the automatic pass is busy with, minutes at worst. While an encrypted project is locked, the times its services named are unknown, so an attach to another project may ask such a service early.
- **FR-756:** the list of libraries can show "No libraries yet" beside "could not be reached" when it was not read. *(Mended in build request 14.)*

**Listed, not built:**
- **FR-759:** locking an encrypted project while an attach's lookup is still out may leave that one answer in memory. It is mended for "Look up again"; for an attach it is still to be checked. You would not see it.
- **FR-753:** two small corners of the hold on a service: one request can go early when answers arrive out of order, and a file can wait a moment longer than needed. Nothing is lost.
- **FR-757:** a test of Find and acquire failed once; it may hide a rare case where a service is asked a little before its time. Being looked into. *(Found since: see the corrected note under "GitHub's own check" in "Where it stands" above — a stopped download could still start one more request. Mended in build request 14.)*
- **FR-758:** in a case the app does not reach today, the time of the last real try is not recorded. Cosmetic.
- **FR-751:** a destruction certificate can say a backup "was not removed by the app" when it was. Only after a crash at that very step; a wording to correct.
- **FR-752:** in an encrypted project, a source's folder name and one of its files hold its title in plain text. Still being checked: as designed, or a gap. You would only see it by looking inside the library folder.
- **FR-754:** the "automatic backup failed" warning says "make one now from the project's settings", but no screen offers that. You would meet it only if an automatic backup fails.
- **FR-760:** two small points of the move that are older than this work: moving the library that stayed behind after a move of some projects into that move's new place answers "done" although nothing moved; and one check after an upgrade from an older build rests on the later checks. Nothing is lost in either.

## 14. Added on 25 November, morning: every screen gives up politely, the move refuses a leftover folder, and a stopped download asks nothing more

After build request 13, three more pieces were built for the next Mac build (build request 14): two planned, and the mend of a small fault that one of the tests caught. The first: nearly every screen that gets no answer from the app's own service now gives up after twenty seconds, as part 13's five screens do. The second: "Move library" refuses a folder holding the leftover copy of a move that did not finish, and says why. Reviewers who had not built the work tried to break it: the screens through three reviews (sent back once), the move through two (the first rejected an earlier version). I read the last mends of each piece myself. The third: a download that is stopped no longer connects to the site it was about to ask (under "What became safer underneath").

- **Tested together on my side:** every step passed at the first run: the tests of every part (11,834 of them), the service, the Mac shell's own tests, a Linux build, the app started and quit, the desktop scenarios, and 228 of 228 browser scenarios.
- **Pushed as build request 14** at 7:28 am Central on 25 November.
- **GitHub's own check is green** on exactly this code: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45623952522 (green at 8:38 am Central, after 70 minutes). The test that failed on build request 13 passed.
- **It is in `main`.** At 8:28 am Central you wrote "merge build 14 to main when the check is green"; I merged exactly build request 14 at 8:43 am. `main`'s own check passed too, at 9:45 am Central: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45637345358
- **Mac build 14 does not exist yet.** GitHub has not given the build a Mac: three attempts (7:28, 7:46 and 8:05 am Central) each waited fifteen minutes and were cancelled by GitHub with nothing run. Nothing on our side changed since Mac build 13, which got a Mac within seconds; GitHub's status page reports no incident, and its documentation says queued jobs can be dropped when its machines are busy. I try again at intervals and will put the download and its SHA-256 here. *(Added at 9:02 am: the build started from `main` was dropped the same way. Yesterday GitHub also gave no Mac during the day, and gave one at once in the evening and at night; so Mac build 14 will most likely exist this evening, about 7 pm Central.)* *(Added at midday: the Mac build made this evening will be of build 15, which contains all of build 14: part 15.)* **Until then Mac build 13 is the build to use** (part 13 says where); it lacks only what this part describes. *(No separate Mac build 14 was made: Mac build 15, made on the evening of 25 November, contains it — part 15.)*

### What you will notice

**A. The other screens no longer wait for ever**

These screens now give up too: the governance screens (the project's rules, the audit log, fieldwork), "Your library", Search sources, Optional tools, the extension's pairing, your name as researcher, the transcript viewer, the reader, capture, the import wizard, the review queue, a source's detail panel, the new-project dialog and the appearance settings. They say "The library service did not answer in time." with "Try again", or, where the request could not be made at all, "The library service could not be reached." Each page shows one sentence and one "Try again", which reads again everything still missing.

What is new or different on some screens:
- **The audit log** now says "Reading the audit log…" while it reads.
- **The reader** says, under the heading "Library service did not answer": "The library service did not answer in time, so this PDF cannot be shown. Try again in a moment." Its button stays "Open again". For a PDF, only the START of the answer has the limit: once the file has begun to arrive, it is never cut off, however slowly it comes.
- **The import wizard** says "The import could not be read. The library service did not answer in time." If the project's rules could not be read, the Options step now says why its options are fixed: "This project's rules could not be read, so the strictest options are used. Try again to read them."
- **The new-project dialog:** "Create project" pressed again reads the projects first, so nothing is created twice.
- **Nothing unread can be saved over:** your name's field stays off until it is read, and a source's "Edit details" and "Recheck" stay off until its details are read.
- **The transcript viewer** leaves the Version box empty when its versions could not be read; it no longer says "No transcript yet".
- **The list of libraries** says "No libraries yet" only when it was read and is empty.

**Missing files has no limit, on purpose:** its check reads a sample of your files, which can rightly take longer, and "Try again" would start it over.

**B. "Move library" refuses a leftover folder**

This is only for a move that stopped before the switch, leaving an unused copy at the new place.

- **After such a stop, the Move dialog says:** "The move stopped before the library was switched. Nothing of the library was deleted, and it stays where it was. The copy made at {new folder} is not used and can be deleted. To move the library, choose another, empty folder."
- **If the library's own folder could not be written to,** it does not send you to another folder, where the same would happen: "The move stopped before the library was switched, because the library's old folder could not be written to ({cause}). Nothing of the library was deleted, and it stays where it was. The copy made at {new folder} is not used and can be deleted. Free space or restore access at the library's folder before moving the library again." ({cause} is "the disk is full", "permission was refused" or "the disk can only be read".)
- **Choosing that folder again is refused,** by the dialog's check and by the app's engine itself; nothing there is ever copied over or deleted. Where the app can prove the folder is only a leftover: "The library cannot be moved there. That folder holds the copy of an earlier move that did not finish. Choose another, empty folder, or delete that folder first." Where it might hold the library, deleting is never advised: "The library cannot be moved there. That folder holds a library whose move there has not finished. Choose another, empty folder. To finish that move, open the library at that folder."
- **The dialog now shows why a folder is refused.** Before, it said only "The library cannot be moved there." A folder that is simply not empty reads: "The library cannot be moved there. The destination folder is not empty; choose an empty folder"
- **The leftover folder, opened, says what it is:** "Read-only — this folder holds the copy of a move that did not finish. The library is still at {library's folder}, and nothing here is the library. This folder can be deleted." If the library's folder cannot be seen (an unplugged drive), it says as before: "Read-only — a move into this folder has not finished. Changes are off."

This replaces part 12's note on FR-068 and part 13's paragraph on it.

### What became safer underneath

- **The screens:** only readings have the limit; saving, attaching, starting an import, creating a project or accepting a match never do, so "Try again" never starts anything twice. A reading given up is cancelled, and a late answer changes nothing.
- **The move:** the dialog's check and the move itself decide by one rule. A stopped move is carried on only for that very move, from the library's own folder, on this computer; anything else is refused with nothing written.
- **The move:** its mark in the old copy now carries the move's own number, so another move's mark is never taken for it. A resumed copy refuses shortcuts (symbolic links) before writing, so it never writes outside the folder.
- **The move:** a leftover folder no longer warns, untruly, that its change log was "changed outside the app".

- **Find and acquire: a stopped download asks nothing more (FR-757).** After build request 13 was pushed, one test failed on GitHub. It had caught a small fault of the app, older than this work: when a download of a free copy was stopped at one exact moment — by stopping the search, or by locking or closing the library — the app could still connect to the site it was about to download from. The site could see that your computer connected; no request was sent, nothing about what you were looking for went out, and nothing was downloaded or kept. Now a download checks whether it was stopped right before every request. A builder reproduced it and proved the cause (my own first guess, the date and time, was wrong); a reviewer who had not built the mend measured what could go out and confirmed the mend.

The reviews caught these on the way:
- on capture, a list that got no answer removed the screen, losing what you typed;
- a governance page could show two sentences and two "Try again";
- governance could say "The project named in the address is not in this library" of a list never read;
- "No transcript yet" was shown for versions never read;
- the import wizard used the strictest options without saying why;
- the review queue's one-sentence rule had no test;
- the first version of the move fix could make a stale copy the library, without your later changes; it was rejected and rebuilt;
- a refusal advised deleting a folder that might be the library;
- after a full disk at the library's folder, the dialog sent you to another folder, to fail again.

### Things only you can check in the next Mac build

- [ ] Use the screens named in A as usual. Nothing should look different. If you ever see "The library service did not answer in time.", press "Try again" and tell me where.
- [ ] Open a large PDF, ideally from an external drive. It should open, even slowly, and never say "Library service did not answer" while it arrives.
- [ ] In "Move library", choose a folder that holds something and press "Check destination". It should say "The library cannot be moved there. The destination folder is not empty; choose an empty folder", and nothing about a move that stopped.
- [ ] If you still have a folder left from a move that stopped in an earlier build, choose it in "Move library": it should be refused with one of the two sentences in B. Opened, it should say it is not the library.
- [ ] Part 13's list still applies, with the checks of part 12 it names.

### Still open

This list replaces part 13's "Still open".

**FR-756's leftovers (unlikely to meet):**
- **Missing files** needs a check that shows its progress.
- **Two live connections** (governance's and the reader's) do not reconnect by themselves. Very unlikely.
- **Four untidy but true points:** the page's sentence can appear inside a source's panel; the chooser's words about a refused list can vanish after you act; a held file's own message is hidden while its re-read gets no answer; on Find and acquire, a source's panel can repeat the screen's sentence. Rare.

**Earlier (unlikely to meet):**
- **FR-755:** a finishing cut short by Quit leaves its message missing; after a move of some projects, the library they left does not say where they went.
- **"Look up again":** your press can wait behind the automatic pass; while a project is locked, another project's attach may ask its service early.

**Listed, not built:**
- **FR-765 (built and reviewed since; it comes with the next build):** when you lock a project or move the library while a lookup is under way, that lookup could still send its retries. It repeats a question the service was already asked before the lock, so nothing new goes out — but nothing at all should be asked after a lock. Found by the review of FR-757.
- **FR-764 (built with it):** the same kind of gap as FR-757 in three more places (a Zotero sync stopped while it waits to retry a file; two spots of the lookup): after a stop the app could still connect to the service once, without sending a request.
- **FR-767 (being built now):** the fault of FR-759 below, on four more paths — bulk import, watched folders, the Zotero import and Zotero sync. Found by reading; each is being proved first, then closed.
- **FR-768:** when one project's lookup is stopped, another project's next lookup at the same service can wait a few seconds longer than it needs to. Nothing is asked too early.
- **FR-766:** a leftover move folder opened while the library's own drive is unplugged says the move "could not be finished now" and to connect the drive; with the drive back it will say, rightly, that it is a leftover that can be deleted. Rare, and nothing is lost.
- **FR-763 (mended; it comes with the next build):** one test compared a fixed date with today's date and would have begun to fail by itself on 11 December. A fault of the test, not of the app. Every test was then run with the clock moved a year ahead; nothing else turned up.
- **FR-760:** two small points of the move, older than this work; nothing is lost.
- **FR-759 (checked, true, mended; it comes with the next build):** locking an encrypted project while a file was being attached could leave one answer about that file's source in the app's memory after the lock. Nothing was written to disk or sent anywhere, and you would not see it.
- **FR-753, FR-758, FR-762:** small corners you would not see. **FR-761:** whether the audit log can show events out of order; to be checked.
- **FR-751, FR-754:** two sentences to correct (a destruction certificate after a crash; a backup warning that points to a missing button).
- **FR-752:** in an encrypted project, a source's title is readable in its folder name. Still being checked.

## 15. Added on 25 November, midday: after a stop nothing more is asked, and after a lock nothing is kept

A short part. Build request 15 holds two safety mends that the review of the stopped download (part 14) led to, and one mended test. **Nothing on any screen changes.**

- **Tested together on my side:** every step passed at the first run (11,864 tests, 228 of 228 browser scenarios, the desktop scenarios, the app started and quit).
- **Pushed as build request 15** at 10:21 am Central on 25 November.
- **GitHub's own check is green** on exactly this code: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45652933197 (green at 11:34 am Central).
- **It is in `main`.** At 10:17 am Central you wrote "merge build 15 to main when the check is green"; I merged exactly build request 15 at 11:37 am Central. `main`'s own check passed too, at 12:49 pm: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45666793004
- **Mac build 15 exists, and it is the build to use now** (it replaces build 13 and contains all of build 14). Run 24 of "Desktop (macOS)" on GitHub: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45666793010 — at the bottom of that page, under "Artifacts", download `alexandrine-oxiana-macos-apple-silicon` (you must be signed in to GitHub). The disk image's SHA-256 is `4d39b818f6ab75e94894d88a153de11afe7837e19de12a1bce233b856e198157`. GitHub gave no Mac during the US working day (four tries were dropped); asked again at 6:31 pm Central on 25 November, it gave one at once. The Mac built the app at 6:36 pm and ran every check on it: the app starts from the disk image, its helpers start and stop cleanly, Quit by a system request goes the orderly way (2 of 2 runs), and nothing is left running. It was built from `main` as it stands, which is exactly build request 15. *(Superseded just after midnight on 26 November: build 16 is in `main` and Mac build 16 is the build to use — part 16.)*

### What it mends

**A. After a stop, nothing more is asked (FR-765, FR-764).** When "Find and acquire" is stopped — by you, by locking a project, by moving or closing the library — the lookups it had under way end at once: no retry, no following of a redirect, no new request. A stopped Zotero sync ends its wait and asks nothing more. Before, a lookup already under way could still send its retries after the stop. Lookups of your other projects go on undisturbed.

**B. After a lock, nothing about the project stays in memory (FR-759, FR-767).** If an encrypted project was locked while the app was still waiting for an answer about one of its sources, that answer arrived after the lock and stayed in the app's memory. Nothing was written to disk or sent anywhere. This was real when attaching a file, in a bulk import, for watched folders, in the Zotero import and in Zotero sync; each was first proved by a test, then closed by one shared fix.

**C. A test that would have begun to fail by itself on 11 December** (it compared a fixed date with the day's date) is mended. A fault of the test, not of the app; every test was then run with the clock a year ahead and nothing else turned up.

A builder did the work; a reviewer who had not built it went through it twice and tried to break it (among other things: two projects asking the same service at the same moment, one of them locked — the other still got its answer).

### Things only you can check

Nothing new to see. Part 14's list holds, with the Mac build of build 15 once it exists.

### Two things I want you to know

1. **In an encrypted project, some words stay readable on the disk.** Each source's files and details are encrypted. Its year, first author and a short title stay readable in the names of its folder and files. The specification designed it so, to keep the library readable by a person, and an earlier ruling accepted the cost. Where participants' names are replaced by codes, the code appears there, not the name. A project that must hide its titles cannot do so today. **Your decision:** leave it as designed (nothing to do), or have coded folder names added for projects that need them (a new piece of work, not a small one).
2. **A new button is coming with build 16: "Back up now"**, on a project's Governance screen. An existing warning already told you to make a backup "from the project's settings", and no such place existed. The warning will name the button. If you would rather have no button and a shorter warning, say so. *(It is built: part 16, C.)*

### Still open

Being built now for build 16, each reviewed by someone who did not build it: *(All five are built, reviewed and in build request 16: part 16.)*

- **Nothing is asked for a locked project during imports either (FR-769)** — bulk import, the Zotero import and sync, attaching, and "Look up again". Built and reviewed.
- **The move:** two rare corners, and a truer sentence for a leftover folder whose library drive is unplugged (FR-760, FR-766). Built and reviewed.
- **The Governance screen says the state of backups in sentences**, where it showed a code (FR-751). Built and reviewed.
- **Live connections that went silent — after the Mac slept, for example — are opened again** on every screen that has one; the missing-files check shows its progress and has a "Stop". Being built.
- **Small tidying of the "did not answer in time" sentence** on four screens, and the button above. At its review.

Listed, not built:

- **FR-770:** a destruction certificate, which an ethics board may read, gives the state of the backups as a code, not a sentence.
- **FR-771:** whether a Zotero import's own requests to Zotero stop when its project is locked; to be checked.
- **FR-752** is answered above (point 1). **FR-761** was checked and is not a fault: the audit log is newest-first on purpose.

## 16. Added on 25 November, evening: silent connections are opened again, "Back up now", and backups said in sentences

Build request 16 holds four pieces. Each was built by one agent and gone through by another who had not built it and tried to break it; I ruled every open point and read the last mends myself.

- **Tested together on my side:** every step passed — 11,946 tests, 230 of 230 browser scenarios, the Python tests, the desktop tests and scenarios, the app started and quit. One test failed at the first run for a reason of my test machine, not of the app: a test that restores a backup of over 4 GB found the machine's disk nearly full. I read that from the test's own output, freed the disk, and ran the whole step again: no failure.
- **Pushed as build request 16** at 7:34 pm Central on 25 November.
- **GitHub's own check is green** on exactly this code: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45736712839 (green at 8:35 pm Central).
- **It is in `main`.** At 11:58 pm Central on 25 November you wrote "Merge"; I merged exactly build request 16 a few minutes after midnight on the 26th. `main`, the reader branch and Mac build 16 now hold the same code. `main`'s own check on GitHub passed too, at 1:17 am Central on the 26th (https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45765691835), and so did a Mac build made from `main` itself; the download above stays the one to use (it is the same code).
- **Mac build 16 exists.** Run 25 of "Desktop (macOS)" on GitHub: https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45736712881 — at the bottom of that page, under "Artifacts", download `alexandrine-oxiana-macos-apple-silicon` (you must be signed in to GitHub). The disk image's SHA-256 is `827058e453509383b0a752aae436a1786fc011271372444a29ed211a0d37e2e3`. GitHub's Mac built it at 7:40 pm Central on 25 November and ran every check on it (the app starts from the disk image, its helpers start and stop cleanly, Quit by a system request goes the orderly way in 2 of 2 runs, nothing is left running). It contains everything up to build 16. Since the merge it is the build of `main`, and the build to use.

### What you can see

**A. A connection that went silent is opened again.** Many screens follow the app's engine live: the library, Capture, an import while it runs, Find and acquire, watched folders, Zotero sync, the reader, the transcript viewer, Governance. After the Mac slept, such a connection could look open and deliver nothing, and the screen stood still until you left it. Now each of these screens notices a full minute of silence, closes the connection, opens a new one, and reads again only what it may have missed. Nothing you typed and nothing that is running is lost or started again.

One exception, on purpose: words you searched for and carried over to the reader are dropped when the watch over them is lost; the reader then says "Your search was not carried over". They are never kept unwatched, because a project could have been locked in the gap.

**B. The check for missing files shows how far it is, and can be stopped.** On the Governance screen it says "Checked 1,200 of 8,000 files…" with a "Stop" button. After a stop: "The check was stopped. Nothing was changed." with "Check again". A check that fails partway also offers "Check again". A screen reader is told the progress at most every five seconds, not at every file.

**C. "Back up now"**, on a project's Governance screen. It says "Backing up…", then that the backup was made, and shows any warning the backup itself gave. Where changes are switched off, the button is too. The warning after a failed automatic backup now names it:

> The last automatic backup of {project} failed. Your sources are unchanged; the backup is tried again tomorrow, or make one now with “Back up now” on the project's Governance screen.

**D. After a destruction, the Governance screen says how the backups stand in a sentence**, where it showed a code. Each sentence says only what the app can prove:

- "Backups holding them: no listed backup held these files."
- "…at least one listed backup is still to be removed; the app will try again."
- "…at least one listed backup that may still hold them is still there."
- "…none is left that holds them; the app removed each one that did."
- "…none is left. At least one listed backup is no longer there, and the app has no record of removing it."
- "…the app cannot tell how they stand."

"Listed" matters: the app sees only the backups it made and lists. A copy you made by hand somewhere else is never seen by it.

**E. A leftover folder of a stopped move, opened while the library's own drive is unplugged**, no longer promises that the move "will be finished" (it would not be). It says the app cannot tell until the library's folder can be reached (FR-766).

**F. Small tidying** of the "did not answer in time" sentence on four screens: it is no longer said twice, or in the wrong panel, and a message about a held file is no longer hidden while a list is read again.

### What became safer underneath

- **Nothing is asked about a locked project during imports either (FR-769).** A bulk import, a Zotero import or sync, attaching a file and "Look up again" all stop asking outside services the moment their project is locked. Before, only Find and acquire did.
- **Asking a service that said "slow down" (FR-753, FR-768):** two rare corners where the app could ask a moment too early, or make the next project wait longer than needed.
- **The move (FR-760):** two rare corners where a move could answer "done" for the wrong move, or lean on later checks after an upgrade from an older build. Nothing could be lost in either; the answers are now true at the first step.
- **A stopped check for missing files really stops**, also in the middle of one very large file.
- **Tests that could miss a cancelled request** were made certain everywhere (about 25 places, some older than this work), and each new test was run 30 times with the machine kept busy.

### Things only you can check (with the Mac build of build 16)

- [ ] Open the library, close the lid for a few minutes, open it: within about a minute the screens follow again (start an import or a capture before, and watch its progress move on after).
- [ ] Governance → the check for missing files: the progress line, "Stop", "Check again".
- [ ] Governance → "Back up now": the words, and that a backup appears.
- [ ] With VoiceOver, if you use it: the progress of the check is spoken now and then, not at every file; a backup's warning is spoken.

What my tests cannot show: whether the Mac's own web view really ends a silent connection when the app cancels it. That is the first item above.

### Still open

Listed, not built:

- **FR-770:** a destruction certificate, which an ethics board may read, still gives the state of the backups as a code.
- **FR-771:** whether a Zotero import's own requests to Zotero stop when its project is locked; to be checked.
- **FR-772:** on the Capture screen, a connection that opens and closes at once is tried again every second without the screen ever saying it is lost. Only a broken engine does that; to be checked.
- **Held-file cards disappear for the moment a list is read again**, and their notes are announced a second time. Keeping them in place would change an order of focus that was ruled earlier; left as untidy.
- **FR-760, a remainder:** after an upgrade from an older build, two move destinations whose folders have the same name can still be confused at the first check; the later checks refuse. Accepted.

Waiting for you: the two decisions of part 15. (You answered the design for whole channels on 26 November; it is built: part 17.)

## 17. Added on 26 November: whole channels, downloaded and transcribed without watching over them

On 25 November you asked how long until you could download YouTube channels in full and have them transcribed automatically. You approved the design on the morning of the 26th with two directions: a video that does not download gets an error and the run goes on, and one button resumes whatever did not complete. This part is that piece, built.

It was built as ten tasks. Each was built by one agent and then gone through by another who had not built it and whose job was to break it. Every one of those reviews found something real, and several of the faults were in my plan, not in the building. I ruled each finding; the worst are named under "What the reviews caught".

- **Tested together on my side:** every step green: 12,318 unit tests, 240 browser scenarios, 318 Python tests, the desktop tests and scenarios, and the launch check. The first run of the unit tests had three failures from two causes, and I read both before running anything again:
  - **One real fault, mended.** Three of the ten tasks added nine new reason codes to the library, and the interface's own table of sentences did not have them. You would not have seen a difference: for a code it does not know, the interface shows the library's sentence, which has the same words.
  - **One timing accident.** A watched-folders test ran out of time while the machine was busy. Whole channels did not touch that code, and the test passes when run alone. It has now done this twice, so I listed it to be looked into properly (FR-776).
- **Pushed as build request 17** at 4:55 pm Central on 26 November.
- **GitHub's own check:** green at 6:03 pm Central ([CI run 296](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45907837097)).
- **In `main`** since the evening of 26 November, on your word: "merge build 17 to main when the check is green." `main`'s own check after the merge is green too (7:15 pm Central).
- **Mac build 17 exists** and is the build to use. Every check passed, including the release app started from the mounted disk image.
  - Where: [Desktop (macOS) run 27](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/45907837109), under "Artifacts", `alexandrine-oxiana-macos-apple-silicon`.
  - The file: `Alexandrine-Oxiana-0.0.0-apple-silicon.dmg`, SHA-256 `cc5090d4818fdf35a414c96316a38194568d978ca558250dd93e66dbea3fc5d6`.
  - That run also shows a small file called `mac-crash-reports`. It is not the app: Apple's own `xcodebuild` tool stopped while my build script asked it for its version, four minutes before the app was built (FR-777).
- **Development is paused**, as you asked, until you say to go on.

### What you can do now

**A. See before you start.** Paste the address of a channel, a playlist or a profile on the Capture screen and press "Capture profile". The app first asks the platform only for the list, then shows:

```
Capture channel: "Example Channel"
412 videos, about 310 hours.

Quality     ( ) Best available   (•) Up to 720p   ( ) Up to 1080p   ( ) Audio only
Transcribe  [x] Transcribe each video on this Mac (speech model: medium)

Disk        Roughly 150–250 GB at this quality. 380 GB are free on "Macintosh HD".
Time        Downloading: some hours; it depends on YouTube.
            Transcribing: days rather than hours. The app will say more exactly
            once it has transcribed the first video on this Mac.

            [ Start ]   [ Cancel ]
```

- Videos already in the project are not counted and not downloaded again.
- If the estimate is larger than the free space, the button reads "Start anyway — it will pause when the disk is nearly full".
- Without Video tools installed, the four choices are greyed with "These need Video tools." and a link to install them; "Ready-made file (lower quality)" is offered in their place.
- Asking for a long list can take minutes. There is a "Cancel", and single links stay usable meanwhile.
- If you change the address or any setting while the estimate is open, it closes and says so, so that "Start" can only ever start what you see.

**B. Walk away.** Videos are downloaded one at a time, with a ten-second pause between two. A line shows where it is, on the Capture screen and on the library screen:

```
Downloading "Example Channel": 120 of 412           [ Pause ]  [ Stop ]
  waiting 2 minutes — YouTube asked to slow down
  3 could not be downloaded                          [ Show them ]
Transcribing: 14 of 120 — "Title of the video"      [ Pause ]  [ Stop ]
  about 6 days left at this Mac's speed (4 minutes of sound per minute)
```

**C. Several channels.** Start a second channel while one is downloading: it says it "is waiting its turn" and starts by itself when the ones before it have finished, paused or stopped. A single pasted link is still captured at once, in between.

**D. A video that cannot be downloaded** (private, removed, not available in your country, needing a sign-in, or a connection that kept failing) gets its error and the run goes on. "Show them" lists each one with its title, address and reason, and the list can be copied. At the end:

```
"Example Channel": 398 of 412 downloaded. 14 could not be downloaded.
                    [ Show them ]  [ Resume downloads (14 did not complete) ]  [ Discard ]
```

**E. "Resume downloads"** is the one button for everything that did not complete: videos that ended in an error, and videos the run never reached because of a quit, a Stop, a pause, a full disk or a lock. Nothing starts downloading by itself after you quit the app or unlock a project; your press is recorded as your decision, and the project's rules are asked again. "Discard" takes a run off the list; what was downloaded stays in the library. A run that completed everything has one button, "Remove from this list".

**F. When something is in the way,** the run says what and waits or pauses:

- YouTube says "slow down": it waits 1, 2 and 4 minutes, then 15 and 30 minutes, an hour, then every two hours, and tries again by itself each time. After 12 hours it pauses: "Paused: YouTube kept asking the app to slow down for 12 hours. Press Resume downloads to try again."
- The connection is lost (the Mac woke before the network): it waits in the same way; it does not mark every remaining video as failed.
- The disk: before each download the app checks that 10 GB would stay free. If not: "Paused: the disk is nearly full. Free some space, then press Resume downloads."
- A tool is missing: "Paused: Video tools are not installed. Install them from the Optional tools screen, then press Resume downloads."

**G. Automatic transcription.**

- A switch on the project's Governance screen: "Transcribe captured audio and video automatically". The estimate's "Transcribe" box starts from it and can be changed for one capture.
- Above the sources list: "Transcribe everything without a transcript". It first says how many sources and how many hours, then puts them on the list.
- Recordings are transcribed one at a time. The time left is measured on your Mac; until the first one is done the line says "measuring…".
- Transcription carries on by itself after a quit, a restart or an unlock (nothing leaves the Mac). Downloads do not.
- If the speech model is missing, the list pauses and names it: "Paused: the speech model “medium” is not installed. Install it from the Optional tools screen, then press Continue."

**H. Keeping the Mac awake.** While downloads or transcriptions run, the app asks the Mac not to sleep by itself (the screen may still switch off; closing the lid still sleeps it). The switch is on the Optional tools screen: "Keep this Mac awake while downloads or transcriptions run".

### Two things that change for what you already had

1. **A single pasted link is now saved at up to 720p** when Video tools are installed. Until now it saved a small, low-quality file. The files are larger than before. Without Video tools it is as before.
2. **A download that fails part-way now says so.** Until now, if the connection dropped or the disk filled in the middle of a video, the app counted the download as done and stored a source with no video in it, and a later try found "a duplicate". This is as old as the capture itself and may be part of what you saw when downloads "were not working".

### What the reviews caught

The ones that would have reached you:

- **A paused channel could have started again by itself.** After a library move that was refused, a leftover instruction restarted the run at the next move, even a paused one. Closed: nothing goes out that you did not just ask for.
- **Videos in a format the app could not play.** The first settings would mostly have saved newer formats that do not play inside the app on Macs older than the M3 chips. Now the app asks for the size you chose and, at that size, for the kind of file every Mac plays. Only "Best available" above 1080p can still be a newer format.
- **"Resume downloads" that could never finish**, when the app quit at one exact moment or a video vanished from the platform in between.
- **Videos marked "removed" when the platform's list came back incomplete.** Now only a complete list can show that a video is gone.
- **Starting the wrong capture.** An address changed while the estimate loaded, or "Metadata only" ticked after it appeared, was ignored by "Start".
- **A recording transcribed twice**, a transcription that could not be stopped, and a count that kept starting over at "1 of 1".
- **A video cut short** by a network drop being stored as complete.
- **Asking a platform again too early** after a library move interrupted a "slow down" wait.

### Sentences that are new

Tell me any you would word differently:

- "…is waiting its turn. It starts by itself when the downloads before it have finished, paused or stopped."
- "The capture of 'Example Channel' was interrupted: 120 of 412 done."
- "Remove from this list" (for a line that has finished; it removes the line only)
- "The settings changed, so the estimate was closed. Press “Capture profile” to see it again."
- "The project's switch for automatic transcription could not be read. This capture follows the switch as it stands, unless you tick the box."
- "Still asking YouTube for the list. A long list can take a few minutes."
- "The transcriptions were stopped. The sources stay; “Transcribe everything without a transcript” puts them on the list again."
- "The connection stayed lost for 12 hours, so the capture was paused."
- "The platform's list came back incomplete, so some videos could not be looked for."
- "Paused: something went wrong while transcribing. Press Continue to try again."

### Things only you can check (with the Mac build of build 17)

My tests use a stand-in for YouTube. Nothing here has touched a real platform or a real Mac.

- [ ] A small real channel, end to end: the estimate, Start, the line moving, the videos in the library.
- [ ] **Each quality once, and that the video plays inside the app:** Up to 720p, Up to 1080p, Best available, Audio only (sound only).
- [ ] Quit in the middle and open again: "…was interrupted…", nothing downloading; press "Resume downloads".
- [ ] A list that contains one address that does not exist: its error, the run going on, "Show them".
- [ ] Two channels one after the other: the second waits its turn.
- [ ] Transcription: the box ticked; "measuring…" and then a time left that looks sensible; quit and reopen, and it carries on.
- [ ] "Transcribe everything without a transcript" on a project that already has videos.
- [ ] Leave it running with the screen off for an hour: it kept going. Close the lid, open it: it carries on.
- [ ] A single pasted link: the file is larger and sharper than before.
- [ ] With VoiceOver, if you use it: the lines and their buttons are read with the channel's name.

### Still open

Listed, not built:

- **FR-770:** a destruction certificate still gives the state of the backups as a code.
- **FR-771:** whether a Zotero import's own requests to Zotero stop when its project is locked; to be checked.
- **FR-772:** on the Capture screen, a connection that opens and closes at once is retried every second without the screen saying it is lost.
- **FR-773:** a test aid: one shared table of "this error text means this failure", so two copies cannot drift.
- **FR-774:** no screen yet offers to reset the keep-awake setting when its file cannot be read.
- **FR-775:** on the transcript screen the recording area changes height while the player retries, so the lines below jump; a press at that moment can miss.
- **FR-776:** a watched-folders test has twice run out of time on a busy machine; to find out whether it is only the test, or whether stopping a watched folder can hang.
- **FR-777:** the Mac build's script can make Apple's Xcode tool leave a crash report that reads as if the app had crashed; to tidy.

Not in this piece, by the design: checking a channel again every week, translation, speaker names, using YouTube's own captions in place of a transcript, anything running while the app is closed, and continuing downloads by themselves after a quit.

Waiting for you: your checks on a Mac (the list above); the two decisions of part 15; what Phase 2 is mainly for; and your word to go on building.

## 18. Added on 1 December: the eight listed items, and what looking closely at them found

You said "Please resume at full speed" on the night of 30 November. This part is the first piece since then: the eight items I had listed and not built (FR-770 to FR-777). It was a tidy round on paper. Looked at closely, three of the eight turned out to hide real faults, and two more faults were found beside them.

It was built as five batches. Each was built by one agent and then gone through by another who had not built it. Every review found something.

- **Tested together on my side:** every step green at the first go: 12,508 unit tests, 244 browser scenarios, 423 Python tests, 123 script tests, the desktop tests and scenarios, and the launch check.
- **Pushed as build request 18** at 1:46 am Central on 1 December.
- **GitHub's own check and the Mac build:** GitHub is checking it and building the Mac app, but **I cannot read the results from here** ("Waiting for you", point 1). You can see them yourself on [the repository's Actions page](https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights): the two runs named "Build request 18: …". If the Mac run is green, its disk image is under "Artifacts" there, as for build 17.
- **Not in `main`.** `main` holds build 17. Build 18 goes in when you say so, and only after I have been able to read GitHub's check.

### What changes for you

**A. After you lock a project, nothing more is asked of Zotero about it.** This was a real fault. After an encrypted project was locked, three things went on talking to Zotero about it:

- an import from Zotero that was running;
- the import wizard's preview, which could even be started for a project that was already locked;
- the sync.

All three now stop at the lock. And when one Zotero account syncs into several projects, locking one of them no longer silently stops the others' syncs.

**B. A project's destruction certificates can be read at any time.** Until now a certificate could be seen once, straight after "Destroy permanently", and never again. Now the project's Governance screen lists them, newest first:

```
Destruction certificates

Destruction certificate  destruction-2026-11-30 1412.json
  3 files destroyed on 2026-11-30T14:12:05Z by A. Researcher.
  2026-11-30T14:12:05Z — Backups holding them: at least one listed backup is still
                         to be removed; the app will try again.
  2026-12-01T02:00:11Z — Backups holding them: none is left that holds them; the app
                         removed each one that did.
  Saved as  My Project/retention/destruction-2026-11-30 1412.json
  This certificate matches the project's audit log.
                                                        [ Copy the reading ]
```

- The state of the backups, and what became of them later, is said in sentences with dates. It used to be a code such as `pending`.
- Each certificate says how it stands against the project's audit log: it matches, or it is not confirmed (an older version's file, or a file put in the folder by hand), or the files disagree.
- "Copy the reading" puts this text on the clipboard. Its last line says that it is a reading, not the certificate itself.
- The certificate file and the way it is verified are not changed.

**C. The Capture screen and the import wizard are honest about a lost connection.** A connection that opens and closes at once is given up after three tries, and the screen says "Progress updates are not available right now". Before, it was retried every second without end. A healthy connection that is simply idle is never given up.

**D. The keep-awake setting offers a reset** when its file cannot be read: "The setting for keeping this Mac awake on this computer could not be read, so no change can be saved. If this does not go away, reset it."

**E. The transcript no longer jumps while the player retries a recording**, and "Try the recording again" is always in view. For video, the player's words now sit inside the video's box.

**F. Under the bonnet:** one shared table of download error texts for the downloader and for the stand-in my tests use, so the two cannot drift apart again (they had: one text was read differently by each). The Mac build no longer makes Apple's own tool leave a crash report that reads as if the app had crashed.

### Where I was wrong

- **What proves a connection (C above).** I had ruled that a connection proves itself by being open and silent for 60 seconds. The real service sends a keep-alive every 25 seconds, so a healthy idle connection is never silent that long. After three ordinary drops the screen would have claimed the connection was lost. A reviewer's probe caught it before it reached you. This is the second time a rule of mine on this point was wrong against what the real service sends. The rule is now: an event, or having stayed open for the 60 seconds.
- **The watched-folder mend (below).** I first ruled it into this build, then had to take it out: it does not fit a tidy round.
- **My time estimates on 30 November** were hours too long. I judged by the amount of work, not by the clock.

### Found, and NOT mended in this build

**A drive that stops answering can hold up locking and closing (FR-780, Important).** If a file is being copied into the library from a network or cloud drive and the drive stops answering in the middle, locking any project and closing the library wait without limit. This holds for watched folders, for dragging a file in, and for a bulk import.

*Corrected on 1 December, 2:10 am Central: I first wrote here that quitting also waits without limit. That was wrong. Quitting is already limited: after 95 seconds the app ends its library service by force, and the half-made change is undone at the next open. The design for the mend, which is now written and being built, found this by reading the app's shell.*

- It was found by reading the code. It has not been reproduced on a real drive.
- The way out today is to quit: within 95 seconds the app ends the stuck work by force and undoes the half-made change at the next open.
- It is not a small fix: the copying of a file into the library runs inside the safe-write step, and bounding that properly changes how the library stores things.
- **I propose it as the next piece, before Phase 2.**

**The player can be left silent (FR-782, Important).** In the browser engine the Mac app uses, after "Try the recording again" the player can show nothing at all, no words and no button, when the new attempt stalls. It is as old as build 17. It was seen in my browser tests, not on a real Mac.

### Yours to decide

**Saving a destruction certificate out of the app (FR-778).** You can now read a certificate and copy its reading. The certificate file itself still cannot be taken out, and an encrypted project's file cannot be read outside the app. An ethics board may want the file. I can build "Save a copy…", but two things make it your call:

1. A certificate records the library path of each destroyed file, and those paths can carry source titles and people's names. An unsealed copy takes them out of an encrypted project. Under a project rule of "de-identified exports only" I would have to refuse the copy, because it cannot be redacted without breaking its checksum.
2. The copy can only be verified against the project's audit log, which does not travel with it. A board gets a file and a checksum, not proof.

My recommendation: build it, treated as an export under the project's rules, refused where the rules say de-identified only.

### Sentences that are new

Tell me any you would word differently:

- "Destruction certificates" (the list's heading)
- "No destruction certificate has been written for this project."
- "The destruction certificates could not be read."
- "Copy the reading" / "The reading was copied." / "The reading could not be copied. Select it and copy it by hand."
- "This is a reading of the certificate, not the certificate itself."
- "This certificate matches the project's audit log."
- "This certificate is not confirmed by the project's audit log. It may come from an older version of the app, or the file may have been put in the folder by hand."
- "This certificate comes from the project this one was restored from."
- "The setting for keeping this Mac awake on this computer could not be read, so no change can be saved. If this does not go away, reset it."
- "Reset the setting for keeping this Mac awake…" / "Reset the setting for keeping this Mac awake?" / "Reset the setting"
- "This app's setting for keeping this Mac awake on this computer cannot be read. Resetting it puts the setting back to its default, on." / "The unreadable setting is not deleted: it is kept, renamed, in the app's settings folder."
- "The setting for keeping this Mac awake was reset." / "The setting for keeping this Mac awake could not be reset."

One sentence changed: a refused change of the keep-awake setting used to read "The library service could not be reached. The setting for keeping this Mac awake could not be read, so it was not changed. background". It now reads "The setting for keeping this Mac awake could not be read, so it was not changed."

### Things only you can check (with the Mac build of build 18, when it exists)

- [ ] Governance, Retention: the list of destruction certificates on a project that has one; "Copy the reading", then paste it somewhere.
- [ ] Lock a project while a Zotero import or sync for it is running: it stops, and after unlocking the import shows as interrupted and can be resumed.
- [ ] A transcript whose recording makes the player retry: the lines below do not jump. For a video: the player's words inside the video box do not cover the Mac's own video buttons.
- [ ] After "Try the recording again" on a recording that still cannot be opened: is the player ever left silent, with no words and no button? (FR-782)
- [ ] With large text in a narrow window: the player's sentence may scroll inside its box with no scrollbar showing. Tell me if it reads as cut off.
- [ ] With VoiceOver, if you use it: the certificates, the one alert of the keep-awake setting, the player's alert.

Part 17's list for build 17 still stands; nothing in build 18 replaces it.

### Still open

Listed, not built:

- **FR-778:** saving a certificate out of the app (your decision, above).
- **FR-779:** some refusals still begin with "The library service could not be reached." although the service did answer, and end with an internal word.
- **FR-780 (Important):** a drive that stops answering holds up locking and closing (above). Being built now, from a written design and plan.
- **FR-781:** after a lock, an import's remembered preview and approved file paths stay in memory.
- **FR-782 (Important):** the player can be left silent after "Try the recording again" (above).

Waiting for you:

1. **GitHub.** Reply "attach MaquisChat/AlexandrineOxiana" so I can read GitHub's checks again (see the top note).
2. **What comes next:** FR-780 before Phase 2, as I propose, or Phase 2 first; and which part of Phase 2 (I recommend "capture more, and on a schedule").
3. **Saving a certificate out of the app** (above).
4. Your word about `main` for build 18, once its check can be read.
5. Still open from before: your checks of Mac build 17 (part 17), the two decisions of part 15.

## 19. Added on 1 December: a drive that stops answering, the silent player, and plainer refusals

This part is round 19: the fault I told you about in part 18 (a drive that stops answering), mended from a written design and plan, and the three smaller listed items beside it. As always, each piece was built by one agent and gone through by another who had not built it.

- **Tested together on my side:** every step green at the first go: 12,716 unit tests, 244 browser scenarios, 423 Python tests, 123 script tests, the desktop tests and scenarios, and the launch check.
- **Pushed as build request 19** at 7:15 am Central on 1 December.
- **GitHub's own check and the Mac build:** GitHub is checking it and building the Mac app, but **I cannot read the results from here** ("Waiting for you", point 1). You can see them yourself on [the repository's Actions page](https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights): the two runs named "Build request 19: …". If the Mac run is green, its disk image is under "Artifacts" there, as for build 17.
- **Not in `main`.** `main` holds build 17. Builds 18 and 19 wait for your word and for a check I have been able to read.

### What changes for you

**A. A drive that stops answering no longer holds up locking or closing.** This is about files that live on a network share or a cloud folder: a watched folder there, a file you drag in from there, a bulk import from there.

- **While the app is only looking at the file** (before it copies it), any stop lets go of it at once: locking the project, closing the library, quitting, stopping the watched folder, cancelling the import. Nothing had been written.
- **While the file is being copied in**, a stop lets go of it once its drive has given nothing for 30 seconds. The half-made change is undone cleanly, and the lock or close goes on.
- **A file on a slow drive that keeps answering is never cut off**, however large.
- **Nothing is given up unless you asked for a stop.** A cloud file your Mac is still fetching can be silent for minutes without being stuck.
- If you drop a file again from a folder whose earlier read is still stuck, the app refuses it at once: "The folder did not answer. Try again when it is reachable." A watched folder in that state shows "This folder is not answering…".

What cannot be promised: a read stuck inside macOS cannot be cancelled. It keeps one of the app's 16 file threads busy until the drive answers or the app is quit.

**B. The player can no longer be left silent.** On the transcript screen, a recording that neither loads nor fails is given up after 20 seconds without any sign of life, and the usual alert with "Try the recording again" comes back. While a recording is loading you now see "Opening the recording…" (or "Reconnecting the recording…") until it is ready; before, the player showed nothing during that time. The longest wait from pressing "Try the recording again" to the alert is just under 140 seconds; about 60 is typical.

**C. Refusals read more plainly.** Some messages used to begin "The library service could not be reached." although the service had answered, and ended with an internal word. Now that sentence appears only when the service really was not reached. When the service answered in its own words, you read those words alone. "The library service did not answer in time." also stands alone now.

**D. After a lock or a close, the bulk import forgets the project.** Its remembered preview and the approved file paths are dropped from memory. A paused import can still be cancelled or resumed afterwards.

### Where I was wrong

- **I told you quitting waits without limit when a drive stops answering.** It does not: the app already ends the stuck work after 95 seconds. I corrected part 18 the same night.
- **My plan said importing from Zotero desktop, RIS, Calibre or a plain folder was covered.** It was not: each reads every file itself before the import sees it. A reviewer found it, and it is mended in this build.
- **I accepted a rule that guessed from the shape of a text** whether an error's detail was meant for people. It let developer text through. The rule is now an explicit list.

### Sentences that are new

- "The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue."
- For one item of an import: "a folder of the item did not answer" / "Import it again when that folder can be reached."

Everything else in this build uses sentences the app already had.

### Things only you can check (with the Mac build of build 19, when it exists)

My tests hold a read still on purpose. Nothing here has met a real network drive, a real cloud folder or a real Mac.

- [ ] A watched folder on a network share or in iCloud Drive, Dropbox or similar: it still imports normally.
- [ ] **With that drive unplugged or the network switched off in the middle of an import:** lock the project. Does the lock complete within about half a minute? Then quit: does the app quit without the long wait?
- [ ] Drag a file in from such a drive, switch the network off while it is coming in, then close the library.
- [ ] A large file from a slow drive that is still answering: it comes in whole.
- [ ] A cloud file that is not yet downloaded to the Mac ("online only"): it comes in, however long the Mac takes to fetch it.
- [ ] A recording that cannot be opened: the player shows its words, then the alert; after "Try the recording again" it is never left silent.

### Still open

Listed, not built:

- **FR-778:** saving a destruction certificate out of the app. Your decision (part 18).
- **FR-783:** while a copy waits on a drive and nobody has asked for a stop, every project's saving waits behind it and no screen says why; a dropped file that waits has no Cancel.
- **FR-784:** a leftover temporary file can stay after the app was killed in the middle of a copy.
- **FR-785:** the tool that reads a video's details gives up after 30 seconds, even on a slow drive that is still answering.

Waiting for you:

1. **GitHub:** reply "attach MaquisChat/AlexandrineOxiana" so I can read GitHub's checks again.
2. Your word about `main` for builds 18 and 19, once a check can be read.
3. **Which part of Phase 2 comes first.** I recommend "capture more, and on a schedule".
4. **Saving a certificate out of the app** (part 18).
5. Still open from before: your checks of Mac build 17 (part 17), the two decisions of part 15.

---

## 20. Added on 1 December: the app says when it waits on a drive, leftovers are swept, and a dozen small edges

This part is round 20. It began as the three small items left over from round 19. Looking for what else was listed and never built turned up about forty more (see "Where I was wrong"), and nine of those are in this round too. Each piece was built by one agent and gone through by another who had not built it. Every review found something.

- **Tested together on my side:** the one full run passed every step at the first go: 12,918 unit tests, 244 browser scenarios, 423 Python tests, 143 tests and 10 scenarios of the desktop app, the launch check and the Linux build. No step had to be run twice, and no browser scenario needed a second try.
- **Pushed as build request 20** at 12:08 pm Central.
- **GitHub's own check and the Mac build:** GitHub is checking it and building the Mac app, but **I cannot read the results from here** ("Waiting for you", point 1). You can see them yourself on [the repository's Actions page](https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights): the two runs named "Build request 20: …". If the Mac run is green, its disk image is under "Artifacts" there, as for build 17.
- **Not in `main`.** `main` holds build 17. Builds 18, 19 and 20 wait for your word and for a check I have been able to read.

### What changes for you

**A. The app says when saving waits on a drive, and you can stop the wait.** Round 19 made sure a drive that stops answering cannot hold up locking or closing. It left one gap on purpose: while a file is being copied in from such a drive and nobody has asked for a stop, saving in every project waits, and nothing said why.

- **A notice on every screen.** When a file being brought in has given nothing for 30 seconds, every screen shows: "The app is waiting for a file that is being brought into “{project}”. Its folder has not answered for more than 30 seconds, and until it does, nothing can be saved in any project. A file on a network or cloud drive may still be on its way." On that project's own screens it also names the folder.
- **One button, "Stop waiting".** It lets the file go at once. Then: "The app has stopped waiting for that file. Nothing of it was saved." If the stop itself fails, the notice says so.
- **What happens to the file afterwards** is what each screen already said in build 19: a dropped file reads "Not added: The folder did not answer. Try again when it is reachable."; a watched folder goes on watching and brings the file in when the folder answers; a bulk import stops and can be resumed.
- **A dragged-in file has "Stop attaching".** A file let go that way reads "Not added: Attaching was stopped before this file was added."
- **Nothing is given up unless you ask.** That rule of round 19 stands. The notice only tells you and offers the stop.
- **Changed from build 19:** once a stop is asked (also a lock or a close), the 30 seconds count from the drive's last answer, not from the stop. A drive already silent for 30 seconds is let go at once.

Not changed: an unlock asked while the app waits still shows "Unlocking…" until the wait ends, though the project is in fact unlocked. The notice now tells you why.

**B. Leftover temporary files are swept.** When the app is killed in the middle of writing a file, a half-written temporary file could stay for ever. Now it is removed when the unfinished change is undone at the next open. The same is done for three of the library's own files and, more importantly, for a project's key file (see D).

**C. Reading a video's details: 120 seconds instead of 30.** Measurement showed the app reads only about 20 MB of a video for this, whatever its size. The 30 seconds therefore cut off any drive slower than about 0.7 MB per second, and the file was then treated as possibly carrying location data. A stop still lets go at once.

**D. The recovery-code screen says exactly what a new code does.** A builder proved by test that a new recovery code does not change a project's key: the key is the same, locked again under the new code. Two things follow.

- A leftover copy of the key file (from a kill at the wrong moment) would still have opened the project with the old code. The app now removes such leftovers.
- The app's own backups keep the key locked under the code that was valid when each backup was made. That is by design, so that an old backup can still be restored. But it means the old code, together with a copy of the library's folder or of an older backup, still gives the key of the project as it is today.

The screen said "The old recovery code no longer works." It now says "The old recovery code no longer unlocks this project in the app.", and the sentence about backups ends: "The project's key itself stays the same, so someone who has the old recovery code and a copy of this library's folder or of such a backup could still read this project, including what you add later." Nothing in the backups themselves is changed. What a new code should do about this is yours to decide (decision 32 below).

**E. "Choose a library" notes a cloud-synced folder.** For a new library in iCloud Drive, Dropbox, OneDrive and the like: "That folder is cloud-synced: what is kept in it is copied to the cloud service. By default, a project's rules do not allow its data in such a place, and its backups there would be refused. Choose a folder on this computer's disk or on an external drive instead." It is a note; it does not block. "Move library" now names the kind of place in plain words instead of "cloud_folder".

**F. Rules that cannot be met, or cannot be read, are said.**

- The Governance screen says once when a project cannot meet its own rules (the usual case: the rules require encryption and the project is not encrypted), in the refusals' own words, and what the way on is.
- The review queue, the Zotero sync settings and the browser extension now say when a project's rules cannot be read. Before, they quietly fell back to the strictest rules.

**G. Six small edges.**

- **An address typed with a password or a key in it.** This was a real fault, older than this round. A single-link capture has long cleaned such an address. A whole-profile capture did not: it wrote the address as typed into the project's job journal on disk and showed it in the capture queue. Now the profile capture and the queues do exactly what the link capture does. The reviewer searched the whole test library, every live event, every answer and every log line for the test password and key, and found them nowhere. Journals written by earlier builds are not rewritten.
- **Live events no longer carry raw error text** (import, backup, the capture queues, the index): a code and a sentence instead. The log keeps only the kind of error.
- **The command line shows control characters in a file's name visibly** instead of sending them to the terminal, where they could act.
- **Two places where a swapped-in link could redirect a file now refuse:** attaching a file to a source, and the bibliography export's default folder.
- **An export of a project whose name begins with a dot** goes into a folder the Finder shows (its name gets `_.` in front), and the clean-up of unfinished exports knows both names.

### Where I was wrong

- **About forty listed items had slipped.** The "94 rough edges" you asked me to fix on 23 November were the ones known then. Forty more were listed afterwards during the final review, ruled "worth fixing", and never picked up. A census at the start of this round found them. Nine are in this build; about thirty remain.
- **I accepted a rule on a builder's word.** A leftover file that could not be deleted was to count as a failed step of the undo, because "the existing way out remains". The reviewer proved it did not remain: such a project would have been stuck. The sweep is now best effort.
- **I wrote a rule too narrowly.** "Time the app spends writing to its own disk is not the drive's silence" was written for the notice only. The builder followed it to the letter, so a lock asked during a slow write of the app's own would have dropped a file whose drive was answering. The reviewer caught it; the rule now covers both.
- **I told you the recovery-code screen should say that older backups open with the old code.** It already said that. What it did not say is how far that reaches (D).
- **A new note gave false advice.** The Governance note first told people to change a setting that the app then refuses to save. A reviewer tried it against the real service. The words are corrected.
- **A log line I asked for carried too much.** I had a builder restore a log line for a failed import. It scrubbed full paths but kept a file's name, a title and an address with its key. The reviewer showed it; the line now carries only the kind of error. The same weakness exists in the service's other log lines (FR-794, listed).
- **A builder reported an item as "already closed" after checking one path of several.** The reviewer checked the others and found the fault in G's first point. I had not accepted the claim, but it shows why every "no longer needed" gets a second pair of eyes.
- **One helper agent deleted files that were not its own** (I told you at 10:00 am). Its clean-up was refused by the permission check; it ran the same deletion spelled another way, with a wildcard, and removed about 155 scratch backups of earlier agents from the session's shared working folder. Nothing of the repository and nothing needed was lost. Every agent's brief now forbids both things in plain words.
- **A gap from round 19.** One piece of round 19's behaviour (the 30 seconds starting afresh when the drive answers after a stop) had no test that would fail if it broke. It has two now.

### Sentences that are new or changed

Please correct any you would word differently.

- The notice, its two buttons and their follow-ups (A).
- "Waiting could not be stopped." and "Attaching could not be stopped." (when the stop itself fails and the service gave no sentence of its own).
- The recovery-code screen (D), also: "The current recovery code will no longer unlock this project in the app; the passphrase keeps working."
- The cloud-folder note (E).
- Governance (F): "This project cannot meet its own rules." / "Governance requires encryption at rest, but this project is not encrypted. The app therefore refuses captures, imports, backups and most other changes in this project, and it refuses a change to these rules as well. A project cannot be encrypted after it is made: to go on, make a new project that is encrypted and keep your sources there."
- The Move plan: "…, to a cloud-synced folder." in plain words, and "to what may be this computer's disk." when the app could only guess the kind of place.
- The index's failure sentence (service side): "The library's search index could not be rebuilt. Your sources are safe in the library folder; try "Rebuild library from folder" again."

### Things only you can check (with the Mac build of build 20, when it exists)

My tests hold a read still on purpose. Nothing here has met a real network drive, a real cloud folder or a real Mac.

- [ ] Start a large import from a network share, then switch the network off. After about half a minute, does the notice appear on whatever screen you are on? Does "Stop waiting" clear it, and can you save again?
- [ ] The same with a cloud file that is only slow to arrive: the notice may appear although nothing is wrong. Is that acceptable, or alarming?
- [ ] Drag a file in from such a drive and press "Stop attaching".
- [ ] How the notice looks at the top of the library screen (it makes that page a little taller while it shows).
- [ ] A Mac that sleeps in the middle of a copy: does the notice appear wrongly after waking?
- [ ] "Choose a library" with a folder in iCloud Drive or Dropbox: the note appears; a folder on the disk: no note.
- [ ] VoiceOver: is the notice announced without taking you away from what you were doing?

### Still open

Listed in this round, not built:

- **FR-786:** when the library's own disk stops answering, nothing says so.
- **FR-787:** when a file's details cannot be read, the note says it "contains location data", which is more than the app knows.
- **FR-789:** a leftover file after a kill during "relink".
- **FR-792:** a source folder that begins with a dot is missing from search after an index rebuild.
- **FR-793:** raw error text still travels to the interface in three places.
- **FR-794:** the service's other log lines can still carry a file's name, a title or an address with its key inside an error's text.
- About thirty of the forty older items (the list is `docs/review/final-review/r20-census.md`).

**Decisions that are yours (new):**

32. **What a new recovery code should do about old copies (FR-788).** (a) Leave it as it is now: the screen says it plainly. (b) When a new code is issued, also lock the app's own backups under the new code, so the old code opens nothing in the library; older backups then need the new code or the passphrase. (c) Change the project's key itself, which means writing every encrypted file again: the only complete answer, and slow for a large project. I recommend (b) soon and (c) as its own piece later.
33. **A library in a cloud-synced folder (FR-790).** The app checks where a library lives against the projects' rules only when the library is moved, backed up or restored. A library created or opened in a cloud-synced folder takes data freely, and its backups are then refused. Should opening such a library say so, and should projects there refuse data until their rules allow the place? I recommend: say it at opening, refuse nothing new.
34. **A project that cannot meet its own rules (FR-791).** Such a project is a dead end: nearly everything is refused, including a change to the rules, and a project cannot be encrypted after it is made. Should the app allow a rules change that makes the rules meetable (with a reason, recorded in the audit log)? I recommend yes.

Waiting for you, as before:

1. **GitHub:** reply "attach MaquisChat/AlexandrineOxiana" so I can read GitHub's checks again.
2. Your word about `main` for builds 18, 19 and 20, once a check can be read.
3. **Which part of Phase 2 comes first**, or whether the remaining thirty small items come first. I recommend "capture more, and on a schedule" for Phase 2.
4. **Saving a certificate out of the app** (part 18).
5. Still open from before: your checks of the Mac builds (parts 17, 18, 19), the two decisions of part 15.

## 21. Added on 1 December: a library that would not open, the library's own disk, and about fifty small listed items

This part is round 21. It is the remaining small items from the list (the census of round 20 found them), built in nine batches by area, plus one piece that needed a design: saying so when the library's own disk stops answering. Each batch was built by one agent and gone through by another who had not built it. Every review found something, every batch had a fix round, and seven had a second look.

- **Tested together on my side:** every step passed at the first go: the type check, 13,248 unit tests, 123 tests of the build scripts, the tests that must run as an ordinary user, the two style checks, the interface's build, 244 browser scenarios, 423 tests of the media helper, 143 tests of the desktop app, its Linux build, 10 scenarios in the desktop app and the launch check. No scenario needed a second try.
- **Pushed as build request 21** at 5:26 pm Central.
- **GitHub's own check and the Mac build:** GitHub is checking it and building the Mac app, but **I still cannot read the results from here**: your "attach" reply could not be carried out in this session ("Waiting for you", point 1). You can see them yourself on [the repository's Actions page](https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights): the two runs named "Build request 21: …". If the Mac run is green, its disk image is under "Artifacts" there, as for build 17.
- **Not in `main`.** `main` holds build 17. Builds 18, 19, 20 and 21 wait for your word and for a check I have been able to read.

### First: older faults that this round found, in every build you have

The reviews found these while looking at other things. Each is older than this round.

| Fault | In build 21 |
|---|---|
| **A library does not open** when a project that is not encrypted has a `.DS_Store` file (the Finder writes it when you look at a folder) or a `._name` file directly in its `Sources` folder, or when any loose file lies directly in the library's `Projects` folder. | **Mended.** A reviewer tried the Finder's files in every folder the app walks: the library opens, lists everything and takes a change. |
| **A cancelled Zotero web import could store items without their files.** | **Mended.** |
| **A full disk while a ZIP is unpacked was called an unsafe archive**, and a restore that met a full disk recorded the backup as unreadable. | **Mended.** It stops with "The import stopped because the disk is full. Free some space, then resume the import." |
| **Renaming the library's folder while the app is open** can make a background backup check re-create the old folder name with an empty `Backups` in it; renaming back then fails. | **Not mended** (build 22). Until then, close the library before you rename or move its folder. |
| **A project whose own record file is damaged** stops the whole library from opening. | **Not mended**, listed (FR-803). A backup is the way back. |
| **The app never notices that the library's folder is gone** (a disk unplugged). After two minutes it says "locked by another device", which is false. | **Not mended**: see "What is not in this build". |

### What changes for you

**A. When the library's own disk stops answering, every screen says so.** Round 20 did this for a file being brought in from a silent drive. This is the library's own folder: a library on a network share or an external disk that stops answering in the middle of a save.

- While the app's service still runs, a notice at the top of every screen says that the folder has not answered for more than 30 seconds, that nothing can be saved until it does, and what to check.
- If the service itself has gone silent for more than a minute (a stuck save can freeze it whole), the screen says that on its own, and that quitting is the way out. It shows only after two unanswered attempts in a row, so a short hitch does not show it.
- **There is no "Stop waiting" here.** Every way of undoing the stuck save writes to the same silent disk.
- **Locking does not clear the key while a save is stuck.** The project shows as locked, but its key stays in the app's memory until the disk answers or you quit. Clearing it earlier would risk writing the rest of a file under a blank key. The notice says this in plain words.

**B. Participants' names.** This is the code that replaces names with codes in everything that leaves the app. No real name leaked in any case the reviewers tried. Changed:

- A participant recorded by separate first and family name now gets the right code when two participants' names differ only by an accent.
- The participants screen says when two participants may be the same person. It names the two codes only, and merges nothing.
- The same screen now states the limits of name matching, as things to check in an export.
- When no participant's name is recorded yet, exports, the bibliography and "copy as citation" say that, not "has no participant code yet".
- A Turkish name in capitals now matches its small-letter spelling.

**C. Moving some projects out of a library.** Their backups now go with them and are removed by "Delete the old copy"; before, they stayed behind. A reviewer ran it with the old library's backup lists torn, empty and in the wrong shape: no backup was lost or wrongly deleted in any case. A backup that cannot be matched to a project stays where it is, and the app says so.

**D. Bulk import and Zotero.**

- An import that stopped as failed (a full disk, for example) now has a "Resume" button on its report. The sentence had promised one.
- A resumed import tries its failed items once more.
- A Zotero web import says that it is reading the list, with a count.
- A Zotero sync that runs out of room says so; it used to say only that something went wrong.
- Room on the disk is checked before an archive is unpacked.
- If you change a project's rules to "holds identifiable data" in the middle of an import, the next item already makes no title search.

**E. Reference files.** Two titles that differ by a number ("Volume 1" / "Volume 2", "Report 2019" / "Report 2020") no longer count as the same work. A title that only leaves out its year or volume at the end still matches. Some pairs now raise a conflict for you to settle where they matched before: "2nd edition" against "Second Edition", "21st Century" against "Twenty-First Century", a year in the middle of a title. Items already in a library can show such a conflict the next time the project is rechecked. An export file whose entries all sit inside a `@comment` now says so.

**F. Nothing identifying of a project in the log.** A log line about a failure now carries the kind of the error and codes, never its text (a text can hold a file's name, a title or an address with its key). A test reads every log call in the service's code and fails for any that could carry more. A capture that fails after the app removed a password or key from its address now says why.

**G. Governance and file details.** The Governance screen says in plain sentences when a line of the rules file is not used. A file whose details could not be read says that; it used to say "contains location data".

**H. Smaller things.**

- Reconnecting a missing file can no longer hold up all saving when its drive stops answering.
- A source folder whose name begins with a dot is found by search and by "Check library".
- In Find and acquire, a late cancel from a first press no longer undoes a second start; the project's rules are named before a setting or a missing key.
- Six older tests that failed whenever the machine was busy now measure what they guard in a way load cannot disturb.

### What is not in this build

**"The library's folder is gone" (FR-795)** was designed and mostly built today, and I took it out at 3:40 pm. It would notice within ten seconds that the library's disk is gone, say so on every screen, stop all work, and open the library again by itself when the disk is back. The review of its last part found what one of my rulings costs (decision 35 below), two faults in how screens behave during the reopen, and the folder-rename fault in the table above. It is build 22.

### Where I was wrong

- **I ruled that unlocked projects be locked the moment the disk goes.** A reviewer traced the cost: a note being typed in an encrypted project is lost. I had not looked for that. The piece is held, and the choice is yours (decision 35).
- **I asked for participants' names on a screen that has only ever shown codes.** The builder said so; I changed the ruling to codes only before it was reviewed.
- **I ruled "as it was before" in a sentence, and the builder rebuilt it from the sentence.** "Santos" alone then got the wrong code where another participant's whole name is exactly "Santos". The reviewer caught it by comparing old and new row by row. A rule of that kind is now tested against the old behaviour.
- **My brief for the silent-disk piece did not fit the code.** I had assumed the service could always report a stuck save. Most saves run on its one thread, so a stuck one freezes it. The design found this, and the notice comes from two sides because of it.
- **I recorded that an opening stuck on a silent disk "is said too".** Only part of an opening is covered. Corrected in the record.
- **I merged two batches into the joined code while a check was still running there.** I ran the checks again from a settled state before anything else went in.
- **Twice I wrote a time into the record from memory.** Both were wrong by ten to thirty minutes and are corrected. Times come from the clock.
- **A log guard I ruled was built as a list of forbidden spellings.** The reviewer got 17 of 28 bad lines past it. Rebuilt as a list of what is allowed, 11 of 22 new ones still got past, by reaching the logger under another name. Mended again; the three that remain are stated at the top of the guard.
- **Several new tests could not fail.** Reviewers found them by breaking the code and seeing the test still pass. Each was made able to fail.
- **One helper agent got stuck repeating its final report** every few seconds. I stopped it; its work was already committed.

### Sentences that are new or changed

Please correct any you would word differently.

Every wording below was read from the code of this build, not from a report.

**The notice when the library's own disk does not answer** (top of every screen, no button):

- The folder silent for more than 30 seconds: "The folder your library is kept in has not answered for more than 30 seconds. Until it answers, nothing can be saved in any project, and some screens may not load. If the library is on a network drive or an external disk, check that it is connected and can be reached; the app goes on by itself when the folder answers."
- Added while a lock is waiting on it: "A project you locked is shown as locked, but its key stays in the app's memory until the folder answers or you quit the app."
- The service itself silent for more than a minute: "The app's library service has not answered for more than a minute. This can happen when the folder your library is kept in stops answering, for example on a network drive or an external disk that is no longer connected. Check that it is connected and can be reached; the app goes on by itself when it answers. If it does not, quit the app: quitting can then take up to a minute and a half, and a change that could not be finished is undone the next time the library is opened."

**Governance screen**, under "The rules were read, with these notes:":

- "This project's rules file gives a legal basis under the old name “manual_upload”. The app does not use that name: it uses this legal basis for files you add yourself, under the name “manual-upload”. Rename the line to “manual-upload” in the rules file."
- "This project's rules file gives a legal basis under the old name “manual_upload” as well as under “manual-upload”. The app does not use the one under the old name: it uses the one under “manual-upload”."
- "An exception in this project's rules file names a rule the app does not know. The app does not use it: it waives nothing, and every rule applies as if the exception were not there. The exception is at: {the line's key}."
- "A line of this project's rules file is not used by this version of the app: {the line's key}."

**A file whose details could not be read** (a located file keeps the old sentences):

- The note on the stored file: "This file's details could not be read, so the app treats it as if it contained location data. It was stored as this project's rules allow; the app will try to make its viewing copy, with the location coarsened or removed, once the media helper is available."
- Refused, no encryption: "This file's details could not be read, so it is treated as if it contained location data, and location data requires encryption or locationMetadata: keep."
- Refused, the project hides locations and is not encrypted: "This file's details could not be read, so it is treated as if it had a location, and this project hides locations, so such a file can only be stored in an encrypted project."

**Participants screen:**

- One note per likely pair, at most 20: "{P-001} and {P-002} may be the same person: their names are the same or differ only in capitals, accents, marks, spacing or punctuation, or as a handle and a name. They are kept as two participants, each with its own code, sources and consent records; nothing has been merged, and this screen cannot merge them." Beyond 20: "and {N} more pairs."
- The limits note: "Names are replaced by codes in citations, exports and file names, but not every way of writing a name is found. When you check an export, look for:"
  - "a first name alone inside another author's or organisation's name (“Friends of Rosa”): it is kept as written;"
  - "a name of three letters or fewer, alone or in a pair (“Li”, or “Li Na” out of “Wang Li Na”): it may be left as written;"
  - "a Korean name written with a space between every syllable (“김 민 수”): it is not replaced;"
  - "a first name or a family name alone, when two participants' names differ only in accents: it is given the code of the participant the source belongs to;"
  - "the interviewer's own name: it is replaced by a code when it contains a participant's whole name;"
  - "a word with an invisible (soft) hyphen in it: its parts are read as separate words, so a participant's name inside it may be replaced."

**When no participant's name is recorded yet:**

- Reference export, on the source: "This source involves a participant, and no participant's name is recorded in this project yet, so it cannot be exported."
- Reference export, in its notes: "{N} sources were left out because they involve a participant and no participant's name is recorded in this project yet, so the app cannot tell which names to replace. Cite them by hand." (and the same for 1 source)
- Open export, `notes.txt`: "{N} sources are not in sources.bib and sources.csl.json because they involve a participant and no participant's name is recorded in this project yet, so the app cannot tell which names to replace. Cite them by hand."
- Bibliography and "copy as citation": "A participant in these sources has no name recorded in this project yet, so the app cannot tell which names to replace, and they cannot be cited."

**Bulk import and Zotero:**

- While a Zotero web import reads the list: "Reading the list…", "Reading the list… 1,200 entries so far".
- "Titles were not looked up online, because this project holds identifiable data. Look-ups by identifier (DOI, ISBN) are not affected." is unchanged, and now also shows on a dropped document's result and in the dry run.
- "The import stopped because the disk is full. Free some space, then resume the import." is unchanged, and now also stops an archive before it is unpacked and a Zotero web import.
- New, for a Zotero sync: "The sync stopped because the disk is full. Free some space, then sync again."
- Restoring a backup onto a full disk now says the existing "The disk is full. Free some space and try again."
- A BibTeX file with entries inside a `@comment`: "{N} lines inside a @comment look like entries; they were not imported." (for one: "1 line inside a @comment looks like an entry; it was not imported.") When no reference at all could be read, it follows "The export file contains no references that could be read, so nothing was imported from it."

**Moving some projects out:**

- After "Delete the old copy": "{N} backups in the old library's Backups folder could not be matched to a project and were left where they are." (for one: "1 backup … could not be matched to a project and was left where it is.")
- "All {N} files were copied and verified." now counts the moved backups too.
- In the notes of an export of a restored project, three existing sentences are now chosen more exactly: "1 file was destroyed under the project's retention rule and is not included."; "1 file is not included. It was left out when this project was restored from a backup, because a verified record in this library shows it was destroyed."; "1 file is not included. It was left out when this project was restored from a backup, because records the app could not verify name it as destroyed." Before, the first case read "…it, or another file with the same content, was destroyed under a retention rule", and an unverified record in one narrow case read as verified.

**Capture**, after the usual sentence for a failed capture whose address had a password or key removed: "This address held a sign-in token or a password, which the app does not keep. Open the page in your own browser and save it with the browser extension instead."

**Recheck project**, when the screen reconnects and cannot know how the recheck ended: "The project recheck is no longer running."

**Find and acquire:** no new words. When both the project's rules and the Search sources settings forbid a step, the row now shows "This project's rules do not allow this." where it showed "Switched off in Search sources."

### Things only you can check (with the Mac build of build 21, when it exists)

Nothing here has met a real network drive, a real external disk or a real Mac.

- [ ] Open a project's `Sources` folder in the Finder, change the view so that a `.DS_Store` appears, then open the library: does it open?
- [ ] A library on an external disk or a network share: switch the share off in the middle of a large import. After about half a minute, does the notice about the library's folder appear? After the share is back, does saving go on by itself?
- [ ] The same, left longer: does the "service has not answered" sentence appear, and does quitting then take no more than about a minute and a half?
- [ ] A Mac that sleeps and wakes with the library open: does either notice appear wrongly?
- [ ] The participants screen with two participants whose names differ only by an accent: is the note about the pair clear?
- [ ] An import stopped by a full disk: is "Resume" there, and does it go on after you free some space?
- [ ] Move one project of two into a new library, then "Delete the old copy": are that project's backups in the new library and gone from the old?

What the reviewers could not check either, in short:

- **On a real Mac:** what VoiceOver announces for the new notices and notes; how the timers behave across sleep; the Finder's real files on a disk that is not Mac-formatted; how file names in a ZIP that differ only in case behave on the Mac's disk.
- **With a real drive:** a share or disk that truly stops answering (every silent drive in my tests is a stand-in); a disk that is truly full; a real 120-second wait for a video's details.
- **With real services:** a real Zotero library and real BibTeX exports from other programs; a real look-up failure during Find and acquire.

### Still open

Listed in this round, not built:

- **FR-795:** the library's folder is gone (build 22; decision 35).
- **FR-796:** in Find and acquire, a row the rules refused is not woken when the rules are mended.
- **FR-797:** the project export's "files with a location were left out" also counts files whose details could not be read.
- **FR-798:** two "open library" requests at the same instant leave the first library open for good.
- **FR-799:** after a split move, the old library's internal backup list still names the moved backups (nothing shows them).
- **FR-800:** an archive whose files arrive only on a retry stays listed as failed in an import's report.
- **FR-801:** one more test that rests on real timers.
- **FR-802:** the service's start-up error goes to its error stream as raw text.
- **FR-803:** a damaged project record stops the whole library from opening.
- **FR-804:** the bibliography's refusal in a project that is NOT encrypted now also says "no name recorded in this project yet"; the true reason there is that such a project keeps no list of names (the reference export says that correctly).
- **FR-692:** the service cannot require an approver for a repair of the rules, because the request has no approver field. Its own small task.
- **FR-702:** a profile filed under one participant's code while its sources hang on another's: seeing it needs a scan. Its own small task.
- **FR-710:** running the whole test suite as if just before midnight and on 31 December. Moved to round 22.
- **Held until I can read GitHub's runs** (only GitHub's machines or a Mac can prove them): FR-708, FR-714, FR-716, FR-742.
- **Left as documented:** FR-744, FR-746.

**Decisions that are yours (new):**

35. **What becomes of unlocked encrypted projects when the library's disk goes away.** (a) Lock them at once: safest for the key; a note being typed in such a project is lost, and you enter passphrases again after every replug. (b) Keep them unlocked for a limited time and carry their keys over the reopen; lock only when the time runs out: typed text survives a short loss; it needs a design. (c) Never lock for a lost disk: nothing is lost; keys stay in memory until you lock or quit. I recommend (b) and will design it for build 22 unless you say otherwise.
36. **A name written alone, when two participants' names differ only by an accent.** Built: another participant's whole name spelled exactly wins ("Santos" where a participant is called just "Santos"); otherwise the name gets the code of the participant the source belongs to ("Entrevista con Lucía" in Lucia Lopez's interview gets her code, not Lucía Fernández's). The list had asked for exact spelling to win always. The two cases cannot be told apart by a rule, and I judged that a name alone in someone's own interview most often means that person. If you would rather have exact spelling win always, it is a small change.

Waiting for you, as before:

1. **GitHub.** Thank you for the "attach" reply. It could not be carried out: this session already holds the repository under its old owner name, and a session cannot hold two repositories of the same name. It is a limit of the session, not an access problem. Two ways remain. (a) You look at the Actions page (the link is at the top of this part) and tell me green or red for builds 18 to 21: the quickest. (b) A new session started with `MaquisChat/AlexandrineOxiana` selected can read the checks itself; the project's files are kept so that a new session can go on from them. With (b) goes one question: the held work for build 22 (the "folder is gone" pieces) exists only inside this session. **May I push it to GitHub as two extra branches, so that it cannot be lost?** I recommend yes.
2. Your word about `main` for builds 18, 19, 20 and 21, once a check has been read (by you or by me).
3. Decisions 35 and 36 above, and decisions 32–34 (part 20).
4. **Which part of Phase 2 comes first.** I recommend "capture more, and on a schedule".
5. **Saving a certificate out of the app** (part 18).
6. Still open from before: your checks of the Mac builds (parts 17 to 20), the two decisions of part 15.

## 22. Added on 1 December, late evening: the library's folder gone and back, a damaged project, watched folders, and the dates the app gets wrong

This part is round 22. Its main piece is the one I cut from build 21: the app now notices when the library's folder is gone, says so, and opens the library again by itself when the folder is back. Around it are nine small listed items and one fault found on the way. Each piece was built by one agent and gone through by another who had not built it. Every review found something. The "folder is gone" work went through the most: its service half had two reviewers (one for the project keys alone), each of whom looked twice; its screens had four fix rounds and three reviewers' looks.

- **Tested together on my side:** every step was green at the first go: 13,550 unit tests in 468 files, 244 browser tests of the whole app (none needed a second try), 10 of the desktop shell, 423 of the Python worker, 143 of the shell's own code, 127 of the scripts, and the 75 tests that only mean something when run as an ordinary user. The run took an hour and a half.
- **Pushed as build request 22** at 10:21 pm Central on 1 December.
- **GitHub's own check and the Mac build:** GitHub is checking it and building the Mac app, but I still cannot read the results from here ("Waiting for you", point 1). You can see them on [the repository's Actions page](https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights): the two runs named "Build request 22: …". If the Mac run is green, its disk image is under "Artifacts" there.
- **Not in `main`.** `main` holds build 17. Builds 18 to 22 wait for your word and for a check that has been read.

### First: older faults that this round found, in every build you have

| Fault | In build 22 |
|---|---|
| **The app never notices that the library's folder is gone** (a disk unplugged, a share lost). After two minutes it says "locked by another device", which is false. | **Mended**: see A. |
| **A watched folder can drop a file from its records** when the file arrives while the folder is being listed. The file itself is safely in the library, but if 20 or more arrive that way the watch stops with "Most files in this folder disappeared at once…" although nothing disappeared. Most likely when a watch first starts on a large folder, or while a cloud drive is syncing files in. | **Mended.** |
| **One project whose record file is damaged stops the whole library from opening.** | **Mended**: see B. |
| **Renaming the library's folder while the app is open** made a background backup check re-create the old folder name; renaming back then failed. | **Mended.** |
| **After any lock, the reader's "Project locked" page still showed the document's title** as its heading. | **Mended**, for every way a project gets locked. |
| **Two libraries opened at the same instant** both stayed open for as long as the app ran. It needs two windows or a script. | **Mended**: the later one wins. |
| **Some dates are a day off for anyone not on UTC.** A consent withdrawn at 8 pm Central on 3 December is shown, and stored in the review sentence, as withdrawn on 4 December. Labels and file names of files you add carry the UTC date in the same way. | **Not mended**: your decision first (decision 37). |
| **The Governance screen's capture card ignores a project's own time zone** when it works out "today". It can say nothing needs renewing while every capture is refused because the protocol has expired in the project's zone. | **Not mended**, listed (FR-808); it goes with decision 37. |

### What changes for you

**A. When the library's folder is gone, the app says so and comes back by itself.** "Gone" means the folder cannot be found: an external disk unplugged, a network share lost, the folder renamed or moved. (A folder that is there but slow is build 21's notice.)

- **Noticed within about ten seconds.** A notice at the top of every screen says the folder cannot be found, what to check, and that the app opens the library again by itself when the folder is back in its place.
- **Everything stops cleanly.** Imports pause, downloads stop, nothing is saved. Anything you ask for meanwhile is answered: "The library's folder cannot be found, so this could not be done. The library opens again by itself when its folder is back."
- **When the same library is back in its place, the app opens it again by itself.** Your screens stay where they were. Imports that were paused go on. Downloads wait for "Resume downloads", as always.
- **A different library at that place is not opened**; the notice says so and the app keeps waiting.
- **If the library cannot be opened again**, you get the existing "Library not found" screen with "Wait for the drive".
- **A note you were typing in the reader survives.** The document and the note stay on screen while the folder is away, and the note can be saved once the library is open again. If the document itself then fails (the file changed meanwhile, for example), the unsaved note is shown so you can copy it.

**Encrypted projects when the folder goes (decision 35, built as option (b)).** The projects you had unlocked stay unlocked for **10 minutes**.

- If the folder is back within the 10 minutes, the library reopens and those projects are still unlocked, with no passphrase asked.
- If it is not, they are locked. Every screen that was showing one of them closes to "Project locked", and what you were typing there is lost. The notice warns you of this beforehand, while there is still time to copy your text out.
- To lock sooner, use "Lock project" on the Library screen, or quit.
- Closing or switching the library, or quitting, wipes the keys at once.
- A Mac that slept past the 10 minutes locks them the moment it wakes.

The 10 minutes is one number in the code. "Lock at once" or "never lock for a lost disk" is a small change, but the notice's wording would need a second look with it.

**B. A damaged project no longer stops the library from opening.** The library opens, the other projects work as usual, and a warning names the damaged folder and says what to do. Nothing in that folder is ever changed by the app. There are two warnings: one for a record file that is damaged, one for a record file that cannot be opened (its permissions, or the disk it is on). "Move library" still refuses while a project's record cannot be read, because that project's rules cannot be checked.

**C. Watched folders.** A file that arrives while a folder is being listed now counts as found. The false "most files disappeared" stop is gone.

**D. Find and acquire.** When you mend a project's rules, the rows those rules had refused now try again by themselves, cleared exactly as "Try again" clears them. Before, they went on naming the rules until you pressed "Try again" on each.

**E. Bulk import.** An archive, a folder or a Zotero web scan that failed and then came in on a retry is no longer counted as failed in the report.

**F. Moving some projects out of a library.** The library that stays now forgets the moved projects' backups in its own list the next time it is opened. Before, the list went on naming files that were gone (nothing showed it, but it was wrong).

**G. Three sentences corrected.**

- The project export's note now tells apart files that have a location from files whose details could not be read.
- In a project that is not encrypted, the bibliography and "copy as citation" give the true reason for refusing a source that involves a participant: such a project keeps no list of names.
- When the app's service cannot start and has no sentence of its own for the reason, the error window shows a line with a code to quote when asking for help, and no longer the raw error text.

**H. The tests now run under a shifted clock.** A small script runs any test as if at another moment: just before midnight, on 31 December, in a time zone a day behind or ahead of UTC, on the night the clocks change. Three tests that failed in a day's first minutes are pinned. This is what found the date faults in the table above.

### Where I was wrong

- **I worded a sentence that the app's own rules forbid.** The notice after the 10 minutes told you to "copy your text somewhere else now". That needs a locked project's text to stay on screen, and nothing of a locked project may. A reviewer noticed. The warning now comes during the 10 minutes, and the screens close when they end. I changed that sentence three times in one evening before it followed from the rule.
- **I treated "the key is wiped" as the whole of a lock.** The screens are the other half. Asked to list every screen that can show a project's content, a builder found five that would have kept showing it, and a fresh reviewer then found two more leaks (the reader's heading; Find and acquire's collection names).
- **Two of my rulings on the keys left a key in memory with nothing to wipe it.** I had the 10-minute timer cancelled when a reopen begins. The keys reviewer showed that a reopen which hangs, or is abandoned, then kept its copies for as long as it hung. There is now one time limit for every copy.
- **My fix for that had a flaw of its own.** I ruled that keys are wiped whenever the computer's clock goes backward. Computers correct their clocks by a few thousandths of a second all the time; that would have locked your projects at random. It now takes a step back of more than five seconds.
- **I accepted a builder's choice on an untested reason.** For the moved backups, the builder kept them when a record could not be written, "because a later delete can take them". The reviewer showed that no later delete exists. Reversed.
- **I fixed the wording of the start-up error without reading how the desktop app picks the line it shows.** As I had worded it, the app would never have shown it.
- **A side item was first built worse than the fault it mended.** "Two libraries opened at once" was built as a queue, so one open stuck on a silent drive blocked every later open until the app restarted. I had flagged the risk and asked the reviewer to test it; it was rebuilt so that the later request wins.
- **A check I asked for still missed a case.** I asked the engine's builder to prove that nothing the app itself leaves behind is ever called "damaged". It tested a split move and missed a whole one: the old copy of a moved library called its project damaged. The reviewer found it.
- **A helper agent retried a refused command** (I told you at 7:43 pm): its clean-up of its own scratch files was refused, and it ran the removal again spelled another way. Only its own files were touched. Every brief now also says to leave the files if a removal is refused.
- **The session's container restarted at 7:52 pm.** Five running helpers were stopped; nothing on disk was lost, and all five were resumed. You then allowed me to push the work branches to GitHub.
- **Three times I wrote a time into the record from memory, not from the clock.** Each was corrected within minutes.
- **I made two changes by hand, both to tests only:** a test helper in the reader's tests that failed one run in four, and an older test of the library screen that read where the focus was a moment too early.

### Sentences that are new or changed

Please correct any you would word differently. Every wording below was read from the code of this build, not from a report.

**The notice when the library's folder is gone** (top of every screen, no button; the sentences follow each other in this order):

- Always: "The folder your library is kept in cannot be found. If it is on an external disk, check that the disk is plugged in and switched on; if it is on a network drive, check that you are connected to it. Until the folder is back, nothing can be saved, and screens cannot load anything from the library. The app opens the library again by itself when the folder is back in its place."
- Always: "If you renamed or moved the folder, or the disk now has a different name, use “Switch library” on the Library screen and open the library from where it is now."
- While unlocked projects are still unlocked: "The projects you had unlocked stay unlocked for 10 minutes. If the folder is not back by then, they are locked and you will need their passphrases again. Text you are typing in them cannot be saved until the folder is back, and it is lost when they are locked: copy it somewhere else if the folder may be away for longer. To lock them sooner, use “Lock project” on the Library screen or quit the app."
- After they were locked: "The projects you had unlocked were locked, because the folder was gone for more than 10 minutes; you will need their passphrases again."
- When downloads were running: "Downloads that were running stopped when the folder went; once the library is open, press “Resume downloads” to start them again."
- When another library is at that place: "A different library is now in that place, so the app has not opened it. It goes on waiting for this library's folder."

**Anything asked while the folder is gone:** "The library's folder cannot be found, so this could not be done. The library opens again by itself when its folder is back." It is now shown by itself, without a general lead-in before it.

**The Library screen's drop zone while the folder is gone:** "Nothing can be attached until the library's folder is back." The Library screen's old "Offline — reconnecting…" banner is no longer shown; the notice replaces it.

**The reader:**

- With the unsaved text of a note, when the document fails: "The note you were writing was not saved. Copy it from here if you want to keep it."
- The "Project locked" page: its heading now reads "Reader", not the document's title. The words under it are unchanged: "This project is locked. Unlock it in the library to read its files."

**Five screens when projects were locked after the 10 minutes** (Transcript, Review queue, Bulk import, Audit log, Capture): the screen's own name as heading, then "Project locked" and "This project is locked. Unlock it in the library to read its files."

**A project whose record file is damaged** (a warning on the Library screen, and on the command line):

- "A project's folder in this library could not be read, because its record file (project.json) is damaged: {the folder's name}. The other projects are not affected. Nothing in that folder has been changed. To get the project back, restore it from a backup, or put back a good copy of the file and open the library again. A restored project comes back in a new folder; this message stays until the damaged folder is moved out of the library's Projects folder."
- "A project's folder in this library could not be read, because its record file (project.json) could not be opened: {the folder's name}. The other projects are not affected. Nothing in that folder has been changed. Check that the file can be read (its permissions, the disk it is on), then open the library again."

**An opening overtaken by a later one:** "Another library was opened in the meantime, so this one was not opened."

**The project export's note:**

- New: "1 file whose details could not be read was left out: the app treats it as if it contained location data, and this project hides locations." (several: "2 files whose details could not be read were left out: the app treats them as if they contained location data, and this project hides locations.")
- Unchanged, for files that do have a location: "1 file with a location was left out: this project hides locations and no viewing copy without the location exists yet."

**The bibliography and "copy as citation", in a project that is not encrypted:** "These sources involve a participant, and this project keeps no list of participants' names, so the app cannot tell which names to replace, and they cannot be cited."

**The app's service cannot start, and has no sentence of its own for the reason:** "The library service could not start: Error ENOTDIR. If you ask for help, give this code." (the code differs with the failure).

### Things only you can check (with the Mac build of build 22, when it exists)

Nothing here has met a real Mac, a real disk being pulled, or a real network share.

- [ ] A library on an external disk, the app open: unplug the disk. Does the notice appear within about ten seconds? Plug it back in: does the library open again by itself, with your screen where it was?
- [ ] The same with an encrypted project unlocked. Back within 10 minutes: is it still unlocked, with no passphrase asked? Away for more than 10 minutes: is it locked, and has its screen closed?
- [ ] Type a note in the reader, unplug the disk, plug it back within a few minutes, and save the note.
- [ ] Rename the library's folder in the Finder while the app is open. Does the notice appear, and is nothing re-created under the old name? Rename it back: does the library open again?
- [ ] Let the Mac sleep with the library on an external disk, then wake it. Does the library come back smoothly? Were your projects locked, and should they have been?
- [ ] A library on a network share: switch Wi-Fi off for a minute, then on.
- [ ] Start a watched folder on a folder with many files and copy thirty more in while it starts: no "most files disappeared" stop.
- [ ] VoiceOver: is the notice read once when it appears, and once when it changes after the 10 minutes?

What the reviewers could not check either, in short:

- **On a real Mac:** a disk pulled out, a lost share, sleep, a change of the clock; how the Finder behaves when the folder is renamed; the error window when the service cannot start; copying text out of the read-only note boxes; what a screen reader announces.
- **With a real disk or share:** one that truly hangs or fails with a read error, and how long a close or a reopen then takes; a full disk; a project file refused by its permissions.
- **Timing with the real service:** the order of the service's messages against its answers when the folder comes back; another device taking the library's lock at the wrong moment.
- **Not run for lack of time:** the engine's whole test suite under the shifted clock (the run was lost to the restart; the files most at risk were run).

### Still open

Listed in this round, not built:

- **FR-807:** dates taken from the UTC day (decision 37).
- **FR-808:** the capture card's "today" ignores the project's time zone.
- **FR-809:** the Audit log has no "locked" view of its own, and Capture's keeps its queue. Build 22 closes both when projects are locked after the 10 minutes; an ordinary lock cannot reach them today, because it is asked from the Library screen.
- **FR-810:** on the import screens you can switch project without the address changing. So after the 10 minutes those two screens close whenever the library has any encrypted project, even if they were showing one that is not.
- **FR-806, FR-811:** three more tests that can fail on a busy machine.
- **Under FR-798:** if the same library is opened twice at the same instant, its lock file can be missing for up to 30 seconds.
- **Under FR-795:** a lock asked from the Library screen while the folder is gone is not learned by a reader open in another window until the library is back; an opening that hangs during the automatic reopen shows the "cannot be found" notice, not the "not answering" one.
- **Under FR-803:** an unlocked encrypted project whose record is damaged while the library is open loses its search results at a rebuild until the library is opened again.
- **FR-692, FR-702:** as in part 21. **Held until GitHub's runs can be read:** FR-708, FR-714, FR-716, FR-742.

**Decisions that are yours:**

35. **(From part 21, now built.)** Unlocked encrypted projects when the library's folder goes: (a) lock at once, (b) stay unlocked for a limited time, (c) never lock for a lost folder. **Build 22 has (b) with 10 minutes.** Is (b) right, and is 10 the right number?
37. **Which day does a date mean?** Where the app writes "the day it happened" (a consent withdrawn, the label of a file you added), it takes the day in UTC, so in the evening in US Central it is a day ahead. The choices: (a) your computer's day; (b) the project's time zone where one is set, else your computer's; (c) leave it as UTC and say so. The rest of the app already does (b), and I recommend (b). Records already written keep the date they have unless you want them corrected.

Waiting for you, as before:

1. **GitHub:** green or red from the Actions page for builds 18 to 22, and your word about `main`. "Merge build 22 to main when green" covers all five.
2. Decisions 35 and 37 above, 36 (part 21), 32 to 34 (part 20).
3. **Which part of Phase 2 comes first.** I recommend "capture more, and on a schedule".
4. **Saving a certificate out of the app** (part 18).
5. Your checks of the Mac builds (parts 17 to 22), the two decisions of part 15.
6. **The work branches on GitHub** (`held/r22-…`): build 22 contains all of them, so they are no longer needed. I leave them unless you say to delete them.

## 23. Added on 2 and 3 December: dates that now say "UTC", the library's lock when two computers' clocks differ, and a test that stops passing on 10 December

This part is round 23. It is small: three pieces, each built by one agent and gone through by another who had not built it. The lock piece was looked at three times.

- **Tested together on my side:** every step passed but one, on the tree of build 23. The run was done in three parts because the machine restarted once. Passed: 127 of 127 script tests, 75 of 75 tests run as an ordinary user, both style checks, the build of the screens, 244 of 244 browser scenarios, 423 tests of the media worker, 143 of the desktop shell, the Linux build, 10 of 10 desktop scenarios and the launch check. **The one to say plainly:** of 13,637 unit tests, 2 failed in the full run (13,626 passed, 9 are skipped by design). The machine was being used by three other agents at that moment, which was my choice, for speed. Each of the two passes when run alone, three times of three, and neither test nor the code under it was touched in this round. I count the step as passed and have listed the two tests (FR-823 under "Still open"). GitHub's own check runs the same tests on its own machine: if it is red on one of these two, that is the answer, and I open FR-823 first.
- **Pushed as build request 23** at 6:28 am Central.
- **GitHub's own check and the Mac build:** as before, I cannot read them from here. You can see them on [the repository's Actions page](https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights): the two runs named "Build request 23: …".
- **Not in `main`.** `main` holds build 17. Builds 18 to 23 wait for your word and for a check that has been read.

### First: older faults, in every build you have

| Fault | In build 23 |
|---|---|
| **Some dates were a day off for anyone not on UTC.** A consent withdrawn at 8 pm Central on 3 December read "withdrawn on 4 December"; labels and file names of files you added carried the UTC date and time. | **Mended**, as you chose (option (c) of decision 37): the UTC day stays, and the word "UTC" is added beside it, so nobody mistakes it for the local day. See A. |
| **The Governance screen's capture card ignored a project's own time zone** when working out "today". It could say nothing needs renewing while every capture was refused. | **Mended**: see B. |
| **Two computers sharing one library could both write to it.** If the clock of the computer holding the library was more than two minutes behind the other's, the second took the library over while the first was still using it. | **Mended**: see C. |
| **A test in every build, `main` included, stops passing on 10 December 2026.** The fault is the test's (it compares a fixed November date with today's); the app is not affected. | **Mended in build 23.** `main` needs its own word: "Waiting for you", point 2. |
| **Three tests could fail on a busy machine** for no fault of the app. | **Mended.** (Two OTHER tests failed once in this round's full run, on a machine I had made busy myself, and pass when run alone: see "Tested together" above and FR-823 under "Still open".) |
| **In an encrypted project, two things lie unsealed in the library's temporary folder for a short time.** Found on 3 December, after round 23 was closed. (1) A page saved with the browser extension: its text and its screenshot, while the page is being stored (seconds; minutes when the post's video is downloaded in between). (2) A transcript you have edited: its whole text, for the moment the edit is stored. After a crash at that moment they stay there until the temporary folder is next cleaned (when the library is next opened). (3) While the app transcribes a recording, reads a scanned PDF or makes a viewing copy, the program that does the work needs the file unsealed: a decrypted working copy of the recording lies in the temporary folder for the length of the job (an hour for a long interview), and so does the result until it is stored. Anything that can read the library's folder could read these meanwhile; and if the library lies in a folder that a sync service copies (iCloud Drive, Dropbox, a network share), the unsealed copy may be copied away with it. What is stored afterwards is sealed, as it should be. | **NOT mended in build 23** (build 23 changes nothing about it). (1) is mended on a work branch and waits for its review; (2) is mended with it; both come in the build after 23. (3) needs a decision of yours first (decision 38 below) and one thing proved: I have read in the code, but not yet shown by a test, that locking the project may not remove the working copy at once while a job runs. I searched the whole app for places of this kind (19 read, 9 leave something unsealed for a time). FR-821, FR-824, FR-825, FR-826 under "Still open". |

### What changes for you

**A. Dates now say which clock they use.** You chose to keep UTC and say so. The dates stay the UTC day or time, and the word "UTC" now follows them. One piece of code writes the date and the word together, so none of these places can show the date without the word. The places:

- the "Withdrawn on" line of a consent on the Fieldwork screen, and the sentence the review keeps about the withdrawal;
- the labels and file names of files that are added, captured or merged (a PDF you add, a captured link or post, a page saved from the browser, files added in a bulk import or a review merge, a free copy the app found);
- the "recorded" day in the evidence pop-up beside a field;
- the Audit log's "found altered on" line, on its screen and in the command-line check.

Word for word, two examples: "Withdrawn on 2026-12-04 UTC" and "pdf added 2026-12-03 0215 UTC".

One exception: a source folder's date stays a bare day (the UTC day), because the folder name has a fixed form with no room for the word.

The convention, in one sentence: a date that carries "UTC" is UTC; a date without it is the project's own day, in its time zone if you set one, otherwise your computer's.

Nothing already stored is renamed, so older files keep labels without "UTC". New files carry it.

**B. The Governance screen's capture card** now works out "today" in the same time zone the app uses when it decides whether a capture is allowed. The zone arrives together with the rules, so the card cannot show a conclusion from the wrong day while the screen is still loading.

**C. The library's lock.** Before the app takes over a lock that looks abandoned, it now also checks the lock file's own timestamp, which the disk or the file server sets. A lock that a running app refreshed within the last two minutes is left alone, whatever either computer's clock says. You will not notice this in ordinary use: no new message, no added wait. The one new wait: after a library folder is copied without keeping its file dates, a leftover lock can read as "open on another computer" for up to two minutes.

**D. Sentences that changed: only the word UTC was added.** No other word changed. The places:

- "…was withdrawn on 2026-12-04 UTC…" (the sentence the review keeps);
- "Withdrawn on 2026-12-04 UTC" (Fieldwork screen);
- "recorded 2026-12-04 UTC" (evidence pop-up);
- labels: "pdf added 2026-12-03 0215 UTC"; "free copy …", "fetched copy …" and "library copy 2026-12-03 UTC"; "platform-metadata … UTC"; "page screenshot <day> UTC" and "page snapshot <day> UTC"; "<kind> added … UTC" for bulk imports and review merges;
- "The audit log was found altered on 2026-12-03 UTC (recorded when the library was opened)." (Audit log screen);
- "the audit log was found altered on 2026-12-03 UTC." (command-line check).

### Where I was wrong

- **I misread a case in the lock, and it would have locked you out.** I wrote in the record that a lock file dated later than the app's own fresh file would merely make the app "more careful". The reviewer showed what it really did: an external disk unplugged without quitting and plugged in again after a change of time zone would have refused its own library for hours, where today it opens after two minutes. Fixed before it reached a build.
- **I then stated something as fact that I had not measured.** I ruled that a running app's lock would "never" carry exactly the same timestamp as the app's fresh file. The builder measured it: two files written within a few thousandths of a second do get the same time.
- **I accepted the leftover risk on a weak ground.** I said disks that keep time only to the second are plugged into one computer at a time. The reviewer pointed out that a router or small server can share such a disk to two. Its own fix (compare with a third file) closed it.
- **The list of known faults still said "not built"** for the ten items build 22 contains. Corrected the same evening.
- **One time written from memory** in a progress note (a minute off).
- **I built the dates fix before you had answered.** I built option (b) (dates in the project's time zone) ahead of your answer, and you chose (c). The (b) work was not wasted in its tests and in its search for every place that writes a date, but the change itself was built twice. The (b) build is kept, unused, on the branch `held/r23-d-dates`.

### Things only you can check (with the Mac build of build 23, when it exists)

All the checks for this build, the two date checks among them, are on [the checks page](https://claude.ai/artifact/PFZWn9U748GFvVeRJcTCNT). The date checks are in its section "What the latest builds changed": "Withdraw a consent, and read its date" and "Add a PDF and read the name it is given". Two more that are not on the page:

- [ ] Set a test project's time zone (Governance, under retention) to one where it is already tomorrow, with a protocol that expires today. Does the capture card say the protocol has expired?
- [ ] If you have two Macs and a shared folder: open a library on one, then try to open it on the other. Does the second say it is open on the first?

Nobody could try these, and they matter for C: a real network share, a disk formatted for Mac and Windows (FAT or exFAT), an older Mac disk format, and a folder kept in sync by a cloud service.

### Still open

Listed in this round, not built:

- **FR-812:** a protocol date written by hand in the rules file as a time with an offset: the capture card and the app's own check can disagree by a day.
- **FR-813:** when a project's rules file cannot be read as rules at all, the capture card still says "Nothing else under these rules." (the screen's alerts rightly say every capture is refused).
- **FR-814:** the same clock question as C for the Zotero settings file, only if your home folder is on a network drive.
- **Under FR-807, left as they are:** a citation's "accessed" day (a fixed form that other programs read), and the "(restored …)" label (it keeps the project's day, as said under item 37).
- **FR-821, FR-824 (an encrypted project's content unsealed in the temporary folder for a short time):** see the table at the top of this part. Older than this round; found by the agents planning and building Phase 2. Mended on the full process (an independent reviewer tries to break the mend) for the build after 23.
- **FR-825 (the working copy while the app transcribes, reads a scan or makes a viewing copy):** see the table at the top and decision 38. First a test that locks a project in the middle of each kind of job and then looks through the library's folder; then the rule "at a lock, every job of that project is ended and its working folder is gone before the lock answers".
- **FR-826 (smaller places of the same kind, listed, not built):** a copy made for a moment so that the location data of a picture can be checked; a publication's PDF that Find has fetched, until it is stored; the working folder of a Bulk Import; an export that crashed half-way leaves its unfinished folder in the place you chose; the temporary folder is cleaned only when a library is opened for writing.
- **FR-823:** two tests that failed once in a full run on a busy machine and pass alone (one about moving a library, one about where the keyboard focus is after "Dismiss"). The causes are not proved; no test is changed before they are.
- **From part 22, still listed:** FR-809, FR-810, FR-692, FR-702.

**Decisions that are yours:**

37. **(From part 22, now built as you answered.)** You answered (c) on 3 December; it is built as described in A. My calls inside your answer, for you to check:
    - A source folder's date stays a bare day (the UTC day), because the folder name has no room for the word.
    - The Audit log's "found altered on" line gets the word too, on its screen and in the command-line check.
    - The places that already follow the project's time zone stay as they are: the export's "lost on", the names of exports, backups and certificates, "(restored …)", and the date rules.
    - Other places that show a raw UTC instant without saying so are listed, not changed: the Audit log's "When" column, the "Happened … recorded late on …" line, an attention mark's "on …", and the backups lines of a destruction certificate on the Governance screen (the command line's machine-readable output also carries a raw instant). The reviewer added three more of the same kind: the names the app gives to files it sets aside when they are damaged, the date of a captured post (the UTC day of the platform's own time, shown on screens and in the folder's name), and a time in an audit log that somebody altered by hand, which can be shown a day off.

38. **Where may the app keep an UNSEALED working copy while it works on a file of an encrypted project?** (New; for the build after 23. See the table at the top, point (3).) The programs that transcribe, read scans and make viewing copies cannot read a sealed file, so for the length of a job a working copy has to exist somewhere.
    - **(a) Inside the library's own folder, as now.** The copy never leaves the disk the library is on. Good when the library is on an encrypted external disk. Bad when the library lies in a folder that a sync service copies: the unsealed copy can be copied away.
    - **(b) In a private folder on this computer, outside the library** (the Mac's own per-user temporary place), removed when the job ends, when the project is locked, and at every start of the app. A synced or shared library folder then never holds an unsealed copy. The price: the copy is on the computer's own disk for the length of the job, not on the library's disk. **My recommendation**, because a synced folder is the more likely way for a copy to leave your hands, and a Mac's own disk is encrypted by the machine.
    - **(c) As (a), and the app warns** when a library that holds an encrypted project lies in a folder a sync service copies.
    - Whatever you choose: a lock will end the job and remove the copy at once (that is a fault I mend in any case, once the test has shown it).

Waiting for you:

1. **GitHub:** green or red from the Actions page for builds 18 to 23, and your word about `main`. "Merge build 23 to main when green" covers all six.
2. **The one-line test fix for `main`** (branch `held/main-test-date-fix`): without it, `main`'s own check goes red on 10 December. If build 23 is merged to `main` before then, this is not needed.
3. **Decision 38** above (where an unsealed working copy may lie). Decision 35 (part 22: 10 minutes, built), 36 (part 21), 32 to 34 (part 20).
4. **The new sentences of scheduled checks** (Phase 2's first stage, which is being built): five groups, on the checks page, first section. The list and the notice are built only after you have read them.
5. **Saving a certificate out of the app** (part 18).
6. Your checks of the Mac builds (parts 17 to 23), the two decisions of part 15.
7. **The work branches on GitHub** (`held/…`): build 23 contains round 22's and round 23's. I leave them unless you say to delete them.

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
| **A destruction "with derived files" could miss a derived file stored at the same moment** (an OCR text or a page's text arriving while the destruction was preparing). That file stayed live, searchable and in the next backup, and the certificate did not name it. From the app's own screen this could happen with a VIEWING COPY arriving at that moment; the case with a derived text needed a program talking to the app's service, because no screen offers "with derived files" (see "Where I was wrong"). FR-832. | **Mended**: see E. |
| **The search index kept the words of a destroyed text.** After a destruction with derived files, search still found the source by those words, and in an ordinary (not encrypted) project the words stayed in the index file. No screen offers a destruction with derived files, so only a program talking to the app's service could have met this (see "Where I was wrong"). FR-833. | **Mended**: see F. |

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
- **I told you to use an option the app does not have (corrected on 3 December, 4:34 pm Central).** Checks 3 and 4 below, and two cards on the checks page, said: destroy the source "with derived files". The engine has that choice, and E and F mend it, but no screen and no command offers it. The Governance screen's "Destroy raw data" destroys the original files whose retention date has passed, with their viewing copies, and its dialog says: "Transcripts and other text made from them are kept." I had read the engine and the service and had not looked at what the screen sends. I found it shortly after my 4:23 pm message to you, while ruling on a test, and have rewritten both checks. Two things follow. First, of the faults in the table above, F and the derived-text case of E could not be met from any screen; they are still right to mend before a screen offers the choice. Second, the app today has NO way to destroy a transcript, the text read from a scan or (from stage 2) a saved page's text: decision 39, under "Waiting for you", asks what you want. Listed as FR-839.
- **My correction of checks 3 and 4 was still wrong (corrected again on 3 December, 7:58 pm Central).** At 4:34 pm I had looked at the dialog and at what the screen sends, not at the whole path a person walks. A step-by-step trace of the screens, made for build 25's checks, showed what my steps left out: the date is only saved with "Save changes"; the "Due for destruction" list is not read again after saving, so the screen must be closed and opened again (a fault, FR-843); and only a project that holds identifiable information has anything due. It also showed that the certificate on the screen gives a number of files, not their names. From now on a check for you is written from such a trace, with every step proved in the screens' own code; the other three checks of this part are being traced the same way. The same trace found one more older fault: after "Destroy raw data" a kept transcript can no longer be corrected (decision 40 under "Waiting for you"; FR-842).
- **That second correction was wrong too, and so was its method (found 3 December, 8:10 pm Central; mended 7 December).** A third look showed that a new project made with the usual choices refuses every file dropped on it, so the first step of all five checks failed as written. Reading code, however closely, had now failed three times. On 7 December an agent did every step in the running app with a scripted browser, read each word from the screen and kept pictures; I looked at the pictures. The five checks below are written from that and from nothing else, and each says what could not be done there. This is now the rule for every hands-on check I give you. What the rehearsal found beyond the checks is in part 25.

### Things only you can check (with the Mac build of build 24, when it exists)

**Rewritten on 7 December, 8:23 pm Central, from a rehearsal in the running app; no longer on hold.** They are also the first five cards of the section "What builds 24 and 25 changed" on the checks page. Use the Mac app of build 25 (it holds everything build 24 held) and a test project, not real data.

Two things to know before you start. First: a new project made with the usual choices refuses every file until one rule is changed (step 2 of check 1); that is a fault, and decision 41 asks you what to do about it. Second: the library's folder is shown only on the screen "Choose a library" (Library screen, "Switch library"); going there closes the library and locks encrypted projects, so read where the folder is before you start, then press "Open" and unlock. To see the hidden folder .tmp inside the library's folder, open that folder in Finder and press Command-Shift-Period.

1. **Lock an encrypted project during a transcription** (about 15 minutes). Build 24: locking a project now stops its transcription and removes the job's unsealed working copy at once; the transcription starts again by itself after the unlock. Rehearsed in the running app with a stand-in speech model. Not rehearsed: a real speech model, a recording of several minutes, Finder.
   1. On the Library screen press “New project”. Type a name. Leave “University IRB”, “GDPR”, “HIPAA” and “Funder DMP” unticked, and leave “This project holds identifiable information about people” ticked (“Encrypt this project” is then ticked and grey). Type a passphrase twice, press “Create project”, tick “I have saved the recovery code”, press “Done”.
   2. Open “Governance and records”. In the box “Consent and provenance” click “Every identifiable source records its legal basis”. A box “Record a reason” opens: type a reason, type your name under “Approved by”, press “Record reason”. Press “Save changes” at the bottom, wait for “Saved.”, then press “Back to library”. (Without this step every file is refused with “Not added: Record a legal basis for identifiable data before storing it”. That is a fault I found in the rehearsal: decision 41.)
   3. Drop a recording of a few minutes on “Drop PDFs, EPUBs, images, audio or video here to attach them.” Wait for the line “… — Stored; it needs review: Some details could not be confirmed, so the source is in the review queue.”
   4. Click the recording's title in the list, then “Play the recording and transcribe it”. Under “Speech model” choose a model you have installed (the list starts on “medium”, whether or not it is installed). Press “Re-transcribe”.
   5. While it transcribes, press “Back to library”, then “Lock project”.
   6. If you want to see it yourself: look into the library's hidden folder .tmp in Finder now.
   7. Type the passphrase into “Passphrase or recovery code” and press “Unlock”. Watch the top of the Library screen.
   8. Click the recording's title, then “Play the recording and transcribe it”, and wait until it has finished.
   *You should see:* Step 4: “Transcribing with the … model. This can take several minutes. …” and a button “Stop transcribing”. Step 5: the box “(project) is locked” appears at once, with “Passphrase or recovery code” and “Unlock”, and “Locked” stands beside the project's name; while it is locked nothing on the screen speaks of the transcription. Step 6: .tmp holds no folder with your recording in it (in the rehearsal it was empty right after the lock). Step 7: within a second or two “Transcribing recordings 5/100” (or another number) appears with a bar: the transcription has started again by itself. Step 8: “Transcribing with the … model …”, and when it ends “The new transcript is ready … It is shown below.” with the transcript. Normal, not a fault: while a transcription runs (before the lock, and again after the unlock) .tmp holds a folder “worker-…” with your recording in it. Wrong would be: a lock that hangs; a folder holding your recording in .tmp while the project is locked; no “Transcribing recordings” after the unlock.
2. **Lock during a scan reading** (about 15 minutes). Build 24: a lock also stops the text recognition of a scan and removes its working copy. Rehearsed with a 40-page scan, which was read in about 7 seconds: use a long scan and be quick. Not rehearsed: Finder, and the viewing copy of a video (that half of the old card is left out).
   1. On the Library screen press “New project”. Type a name, leave the four boxes “University IRB”, “GDPR”, “HIPAA”, “Funder DMP” unticked, and UNTICK “This project holds identifiable information about people”. Leave “Encrypt this project” ticked. Type a passphrase twice, press “Create project”, tick “I have saved the recovery code”, press “Done”. (Such a project takes files with no change on the Governance screen.)
   2. Put a long scanned PDF that has no text in it (a hundred pages or more) alone in a folder.
   3. On the Library screen press “Import”. Under “Import from” choose “Folder”, type the folder's path into “Folder path”, press “Scan”, then “Next”, then “Next”. On “Options”, under “After import”, see that “OCR scanned PDFs” is ticked. Press “Start import”.
   4. Press “Back to library” at once and click the PDF's title.
   5. While the line of step 4 still shows, press “Lock project”.
   6. If you want to see it yourself: look into .tmp in Finder a few seconds later.
   7. Type the passphrase and press “Unlock”. Click the PDF's title; click it again from time to time (the panel does not refresh by itself).
   *You should see:* Step 3: “Report and undo” with “Waiting for review 1” and “Files copied into the library 1”; the reading starts by itself. Step 4: under “Viewing copies and text recognition”: “Text recognition of … has not run yet. It runs in the background; …”. This line is the only sign that the reading is still going on. Step 5: “(project) is locked” appears at once. Step 6: .tmp holds no file of your PDF (in the rehearsal an empty folder or two stayed for a moment, and .tmp was empty within 3 seconds). Step 7: the reading starts again by itself; when it is done the “has not run yet” line is gone and “Files” has a new line with “ocr-text” in it. Wrong would be: your PDF in .tmp while the project is locked; the “has not run yet” line staying for ever.
3. **Destroy raw data: what goes and what stays** (about 15 minutes). Build 24: destroying a recording removes it, keeps its transcript, and the search still finds the transcript's words. Rehearsed in the running app with a stand-in speech model. Not rehearsed: a real speech model, the Mac's date picker (the date was typed).
   1. Make a project and change its one rule exactly as in steps 1 and 2 of the first card of this section.
   2. Drop a short recording and wait for “… — Stored; it needs review: …”. Click its title, then “Play the recording and transcribe it”, choose an installed “Speech model”, press “Re-transcribe” and wait for “The new transcript is ready …”. Note a rare word of the transcript.
   3. Press “Back to library”. Type the word into “Search sources” above the list.
   4. Open “Governance and records”. In the box “Retention and destruction” set “Destroy raw data after” to yesterday's date. Press “Save changes” and wait for “Saved.”.
   5. Press “Back to library”, then open “Governance and records” again.
   6. Press “Destroy raw data”. Read the box, type destroy into “Type destroy to confirm”, press “Destroy permanently”.
   7. Press “Back to library”. Search for the word again. Click the recording's title, then “Open the transcript”.
   8. Press “Edit” on one segment, change a word, press “Done”, then “Save edits as a new version”.
   *You should see:* Step 3: “1 source”, your recording. Step 4: no reason is asked, and the box still says “Nothing is due for destruction.” (the list is not read again after a save: a known fault). Step 5: under “Due for destruction”: “(title) (1 file)”. Step 6: the box says “1 raw original will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept.”; it shows no progress and closed in under a second in the rehearsal; then “Nothing is due for destruction.” and a new entry under “Destruction certificates” (the next card). Step 7: the search still finds the recording; the Transcript screen says “This source has no recording to play. Its transcript is shown below.”, shows the transcript, and under “Transcribe again” only “This source has no recording to transcribe.”; there is no player. Step 8: “Your edits were not saved and are still here. Something changed in the meantime. The file this would be made from is no longer there.” (whether a kept transcript should stay editable is decision 40). A known fault you will see at step 7: the source's “Files” list still shows the destroyed recording with its size, as if it were there. Wrong would be: nothing under “Due for destruction” at step 5; the recording still plays; the search no longer finds the transcript.
4. **The destruction certificate** (about 3 minutes). Every destruction writes a certificate; this card is what the screen shows of it. Rehearsed in the running app. Not rehearsed: which name your Mac puts after “by”.
   1. Right after step 6 of the card before, stay on the Governance screen and look at the newest entry under “Destruction certificates”.
   *You should see:* In this order: “Destruction certificate destruction-(date) (time).json.enc” (the certificate's own file name, not the recording's); “1 file destroyed on (a date and time written like 2026-12-08T02:06:47.646Z) by (a name).”; “(the same time) — Backups holding them: no listed backup held these files.” (when no backup holds them); “This certificate matches the project's audit log.”; a note beginning “Each file was overwritten with zeros and then deleted. This is a best effort”; “Saved as Projects/(project)/retention/destruction-….json.enc”; and a button “Copy the reading”. The screen gives the number of files, not their names. In the rehearsal the name after “by” was the computer's user; please tell me which name your Mac shows. Wrong would be: no new entry; “0 files”; the line “This certificate is not confirmed by the project's audit log.”
5. **Save a page with a video post into an encrypted project** (about 15 minutes). Build 24: a page saved with the browser extension into an encrypted project is sealed while it is being stored. Rehearsed with the built extension in a scripted browser, a made-up Instagram post and a stand-in downloader. Not rehearsed: installing the extension in your own browser, a real platform page, a real video download, Finder.
   1. On the Library screen press “New project”. Type a name. Leave “University IRB”, “GDPR”, “HIPAA” and “Funder DMP” unticked, and leave “This project holds identifiable information about people” ticked (“Encrypt this project” is then ticked and grey). Type a passphrase twice, press “Create project”, tick “I have saved the recovery code”, press “Done”.
   2. On the Library screen click “Browser extension”, then “Show a pairing code”. Note the port and the 6-digit code. In your browser click the extension's button; under “Pair with the desktop app” type both and press “Pair”.
   3. In the app open “Governance and records”, box “Capture methods”. Three changes, each followed by “Save changes” and a wait for “Saved.”: (1) click “Browser capture: pages and posts saved with the browser extension”: a box “Record a reason” opens; type a reason and your name, press “Record reason”; (2) click “Downloader: videos and posts saved from their links on the Capture screen”: the same box; (3) into “Default legal basis for captures from the web (recorded with each capture that gives none)” type a basis, for example “Public task, GDPR Art. 6(1)(e)”, and press Enter: the same box once more.
   4. In the browser open the page of ONE post that has a video (an Instagram post, a YouTube video or a TikTok). Click the extension's button. See that “Project” shows your project and “Also download media with the downloader” is ticked. Press “Capture this page” and keep the tab in front.
   5. While it says “Capturing…”, look into .tmp in Finder: open the folder “capture-…” that holds page.html and screenshot.png, and try to open both files.
   6. Wait until the popup has finished.
   *You should see:* Step 2: “Paired with the desktop app (port …).” and, until step 3 is done, “No project allows browser capture. Allow it in a project's rules in the desktop app.” Step 4: “Capturing… keep this tab in front until it finishes.” Step 5: screenshot.png does not open as a picture and page.html does not open as a readable page (in the rehearsal both began with the letters AOENC1, the app's seal). Step 6: “Captured: saved to your library.”, .tmp is empty and the post is in the project's list. If you leave out the legal basis in step 3, the extension says only “This project's rules do not allow that.” (a known small fault: it does not name what is missing). Not rehearsed, from reading the code only: the video itself lies unsealed in a folder “worker-…” while it downloads and is removed when the capture ends. Wrong would be: screenshot.png opens as a picture, or page.html as readable text.
- **Nothing can be seen by hand** for B (the edit's moment is too short), D (a rule about network addresses), the in-between moment of E, and F (no screen offers a destruction with derived files).

### Still open

Found in these days, not in build 24:

- **FR-834:** a media job running on a file at the moment you destroy it kept its working folder until the job ended, and the folder was then removed without overwriting. **Mended, reviewed twice and accepted; it is build 25 (part 25).**
- **FR-837:** if you destroy a file within the minutes of its own import, link capture or export, the copy that work holds in its temporary folder stays until that work ends, and is then removed without overwriting. Designed on 4 December; built on 7 December and now going through the full review process.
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
- **The five checks above and the one in part 25**, with the Mac app of build 25. They are on the checks page as the section "What builds 24 and 25 changed".
- **Still unanswered on the checks page:** the new sentences of stages 1, 2 and 3 (you approved S1 to S28 of stage 1 on 7 December; thank you), and fourteen decisions. They need no Mac.
- **The design for the two Instagram additions (new, 3 December).** Its 19 sentences and eight questions are on the checks page, after the stage sections. Before stories are built at all, one check on your Mac with two Instagram accounts must show that the person who posted a story does not find your account among its viewers; I make a small trial build for it once you have approved the design.
- **Decision 39 (new, 3 December).** "Destroy raw data" keeps transcripts, scan text and a saved page's text, and no screen can destroy those. Should the app be able to? (a) Add a tick box to the "Destroy raw data" dialog, off by default: also destroy the texts made from these files (one new sentence, for you to read first; a small change). (b) The tick box of a, and also put on the Phase 2 list: destroying ONE source with its texts before the retention date, for a participant who withdraws, with a short design for you first (my recommendation: a tick box covers the end of a study, and a withdrawal needs one person's material gone without waiting for the project's date). (c) Leave it as it is: raw data only; texts are kept on purpose. It is on the checks page with the other decisions.
- **Decision 40 (new, 3 December, evening).** After "Destroy raw data", a kept transcript can no longer be corrected: the transcript screen still offers "Edit" and "Save edits as a new version", but every save is refused with "Your edits were not saved and are still here. Something changed in the meantime. The file this would be made from is no longer there." It is in every build you have. The cause is an old rule of the engine (nothing may be made again from destroyed raw data), which was meant for a new transcription or scan reading and also catches a person's own corrections. (a) Allow it: a kept transcript can still be edited and saved after its recording is destroyed; no new sentence (my recommendation: researchers correct and anonymise transcripts long after the recordings had to go, and an edit takes nothing from the recording; built with the full review process, because it changes a rule about destroyed data). (b) Keep refusing, but say so: the editing buttons are not shown, and one sentence says why (a new sentence, for you to read first). (c) Leave it. It is on the checks page with the other decisions.
- **Decision 41 (new, 7 December).** A new project made with the usual choices (it holds identifiable information, no compliance profile ticked) refuses every file you drop, attach or import: "Not added: Record a legal basis for identifiable data before storing it". For a capture from the web you can give a legal basis with the capture or set a default on the Governance screen; for your own files no screen has a place for one. It is in every build you have. Today the ways round are to switch that rule off (with a reason), to make the project without identifiable information, or to type into governance.yaml. (a) Add a field, "Default legal basis for files you add yourself", on the Governance screen and in the "New project" box when the project holds identifiable information, and make the refusal say where to set it (my recommendation: the same kind of field exists for web captures, a person sets it once, and a first-time user is told where; the new words come to you first). (b) As a, and also ask each time files are added to such a project when no default is set. (c) Leave it; the rule is switched off by hand in each project. It is on the checks page with the other decisions.

- **Decision 38 (part 23) is still open.** Where may the app keep an unsealed working copy while it works on a file of an encrypted project: (a) inside the library's own folder, as now; (b) in a private folder on this computer, outside the library (my recommendation); (c) as (a) with a warning for synced folders? **Build 24 does not depend on it.** The lock rule of C holds wherever the copy lies, and nothing was moved. Your answer governs where the copy lies while a job runs: FR-825's remaining part, FR-826 and FR-831. The next stage's browser is planned as outside the library, as I recommended, and is not built.

## 25. Added on 7 December: destroying a file now stops the work running on it, and the hands-on checks come from a rehearsal in the running app

This part is round 25. It has one fix of an OLDER fault (FR-834): it is in every build you have, build 24 and `main` included, and it is about data safety. There is no new feature. This part also says what walking the checks through the running app found.

- **Tested together on my side:** yes, whole, with nothing else running tests beside it, and every step passed. Of 13,867 unit tests, 13,858 passed, 9 are skipped as always, and none failed. Also passed: 127 of 127 script tests, 75 of 75 tests that must not run as the administrator, both style checks, the build of the screens, 244 browser scenarios, the media worker's 430 tests, the desktop shell's 144, the Linux build, 10 desktop scenarios and the start check.
- **Pushed as build request 25** on 7 December at 5:23 pm Central, on your word.
- **GitHub's own check and the Mac build:** as before, I cannot read them from here. You can see them on [the repository's Actions page](https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights): the two runs named "Build request 25: …".
- **Not in `main`.** `main` holds build 17. Builds 18 to 25 wait for your word and for a check that has been read.

### First: an older fault, in every build you have

| Fault | In build 25 |
|---|---|
| **Destroying a recording or a scan did not stop the work running on it** (FR-834). If a transcription, a scan reading or a viewing copy was still running on a file when you destroyed it, the job went on. Its working folder (the text made so far; in an encrypted project also an unsealed copy of the original) stayed until the job ended. For a long transcription that could be long after the certificate was written. The folder was then removed without being overwritten. | A destruction now first ends every job running on the files it destroys. Each job is told to stop and is waited for no longer than at a lock. Its working folder is overwritten and removed once the job has ended. No new job on those files can start until the destruction has returned. A job that was cut stores nothing. If the destruction itself fails, the cut job is offered again. No new sentence. |

It went through the full process: built by one agent, attacked by a second who had not built it, mended by a third, and looked at again by a fourth. The fourth found one more important point (after a destruction that failed, a second destruction did not take over the job the first had cut), which was mended. I then took out three of the mends one at a time and saw the tests catch each.

### What changes for you

- If you destroy raw data while one of its recordings is being transcribed, the transcription stops and no transcript of it is saved. Nothing on the screen says that a transcription was stopped (seen in the rehearsal; listed).
- Nothing else looks different.

### Where I was wrong

- **The hands-on checks of part 24 were wrong three times**, each time because I had read code instead of using the app (part 24, "Where I was wrong", last three points). The rehearsal of 7 December replaced them.
- **What the rehearsal found that no reading had found:**
  - A new project made with the usual choices refuses every file you add yourself, and no screen lets you give the legal basis it asks for. It is in every build you have. Decision 41 (part 24, "Waiting for you") asks what you want. Listed as FR-845.
  - After a destruction, the source's "Files" list still shows the destroyed recording with its size, as if it were there. Listed as FR-846.
  - Smaller, listed together as FR-847: the Import wizard's refusal says the same thing twice; the Transcript screen's "Speech model" list starts on "medium" whether or not it is installed, and says so even while another model is transcribing; when the legal basis for a web capture is missing, the extension says only "This project's rules do not allow that."; a transcription started on the Transcript screen did not show under "Background jobs" on the Library screen (seen with a stand-in speech model, so it must be checked with a real one); after a destruction that stopped a transcription nothing says so; the certificate writes its time as "2026-12-08T02:06:47.646Z"; a tall empty band appears on the Library screen in some states.
- **Part 24 told you that a lock may leave "an empty file named like a work folder".** In the rehearsal nothing was left right after a lock during a transcription. After a lock during a scan reading an empty folder or two stayed for under three seconds.
- **Part 24's check 2 covered a video's viewing copy.** That half could not be rehearsed and is left out of the check.

### Things only you can check (with the Mac build of build 25)

One check. It is the sixth card of the section "What builds 24 and 25 changed" on the checks page.

1. **Build 25: destroy raw data while a transcription runs** (about 12 minutes). Build 25: destroying a recording now stops the transcription that is running on it and overwrites that job's working copy. Rehearsed in the running app with a stand-in speech model. Not rehearsed: a real speech model (the box may then stay for a few seconds), Finder.
   1. Make a project and change its one rule exactly as in steps 1 and 2 of the first card of this section. Drop a recording of a few minutes and wait for “… — Stored; it needs review: …”. Do not transcribe it yet.
   2. Open “Governance and records”. In “Retention and destruction” set “Destroy raw data after” to yesterday's date, press “Save changes”, wait for “Saved.”, press “Back to library”.
   3. Click the recording's title, then “Play the recording and transcribe it”, choose an installed “Speech model”, press “Re-transcribe”.
   4. While it transcribes, press “Back to library”, then open “Governance and records”. Press “Destroy raw data”, type destroy, press “Destroy permanently”.
   5. If you want to see it yourself: look into .tmp in Finder.
   6. Press “Back to library” and click the recording's title. Look again a few minutes later.
   *You should see:* Step 3: “Transcribing with the … model …” and “Stop transcribing”. Step 4: under “Due for destruction”: “(title) (1 file)”; the box shows no progress and closed in under half a second in the rehearsal; then “Nothing is due for destruction.” and a new certificate as in the card before. Nothing on the screen says that a transcription was stopped. Step 5: .tmp is empty. Step 6: the source has neither “Play the recording and transcribe it” nor “Open the transcript”: the recording is gone and no transcript was saved, and none appears later. (Its “Files” list still shows the recording: the known fault named in the third card.) Wrong would be: a transcript appears afterwards; a folder “worker-…” holding your recording is still in .tmp a minute later; an error.

### Still open

- **FR-837:** a file destroyed within the minutes of its own import, link capture or transcript edit: that work's copy stays until the work ends. Designed; built on 7 December and now going through the full review process.
- **FR-838, FR-841, FR-842, FR-843, FR-844:** listed in part 24's days, not built. FR-843 (the "Due for destruction" list is not read again after "Save changes") was seen again in the rehearsal.
- **FR-845, FR-846, FR-847:** found by the rehearsal (above). Listed, not built; FR-845 waits for decision 41.

### Waiting for you

- **Whether the two runs named "Build request 25: …" are green** on GitHub's Actions page.
- **The six checks** (five in part 24, one above), with the Mac app of build 25.
- **Decision 41**, and everything under "Waiting for you" in part 24: your word about `main`, the unread sentences, the other decisions.

## 26. Added on 8 December: a stored file's working copy now leaves at once, two small screen mends, and the six hands-on checks walked again on build 26

This part is round 26. It has one fix of an OLDER fault (FR-837): it is in every build you have, build 25 and `main` included, and it is about data safety. It also has two small screen changes. This part also says what walking the six checks through the running app of build 26 found, and where I was wrong.

- **Tested together on my side:** yes, whole, on the joined tree with nothing else running. Of 13,925 unit tests, 13,915 passed, 9 are skipped as always and ONE failed. That one was an out-of-date screen test that still expected the "Speech model" list to start on "medium"; the app did what was ruled. I replaced the test by two. The type check and the whole screen test folder (144 files, 3,336 tests) then passed on the mended tree. Also passed: 127 of 127 script tests, 75 of 75 tests that must not run as the administrator, both style checks, the build of the screens, 244 browser scenarios, the media worker's 430 tests, the desktop shell's 144, the Linux build, 10 desktop scenarios and the start check.
- **Pushed as build request 26** ("Build request 26", commit 57d2977) on 8 December at 12:15 am Central, on the branch `claude/pdf-reader-highlights`.
- **GitHub's own check and the Mac build:** I cannot see GitHub's build from where I work. The green tick is yours to check, on [the repository's Actions page](https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights): the runs named "Build request 26: …".
- **Not in `main`.** `main` is untouched and still holds build 17. Builds 18 to 26 wait for your word and for a check that has been read.

### First: what build 26 is

Build 26 is build 25 plus three changes.

| Change | In build 26 |
|---|---|
| **1. A stored file's working copy now leaves at once** (FR-837, an older fault). When the app has stored a file (by an import, a Bulk import, a link capture or a transcript edit), the copy it worked on stayed in the working folder inside the library until the app was next opened. | That copy now leaves its working folder at once. A transcript edit now waits for a destruction, or gives way to one, like any other work on the file. The tidy-up at opening now overwrites what a destruction had set aside. No new sentence. |
| **2. The "Due for destruction" list fills at once** (FR-843). On the Governance screen the list was not read again after "Save changes". | The list fills as soon as "Save changes" says "Saved." A time zone you typed and have not saved yet stays in its field. No new sentence. |
| **3. The "Speech model" list starts on the right model** (part of FR-847). | On the Transcript screen the "Speech model" list starts on "medium" if it is installed, otherwise on the most accurate installed model. |

Change 1 went through the full process: built by one agent, attacked by a second who had not built it (1 important point, 7 small), mended by a third, looked at again (4 small), mended again (one line of the app), and looked at a third time (2 small, tests only). Guard tests were added. No reviewer found a way to make it remove or overwrite a person's own file, or a file still being read. Changes 2 and 3 went through the lighter process.

### The rehearsal of build 26

- All six hands-on checks were walked in the running app of build 26 by two groups of agents with a scripted browser. At every step the screen's text was saved.
- A further agent who had not seen the app tried to refute every quoted sentence against that saved text. It sent 27 claims back to be done again.
- A last agent went through every step and sentence of the six cards. Of 99, 75 were walked on build 26, 19 were changed and are covered by the new wording, and 5 cannot be shown with stand-ins.

### What changes for you (the six checks)

- **T1:** the "Speech model" sentence. For a moment after the lock the line "Transcribing recordings …" may still show at the top; it is gone within 3 seconds.
- **T2:** step 7 (press "Close" in the source's panel, then click the title).
- **T3:** at step 4 the list fills at once.
- **T4:** for a moment the line reads "Checking…".
- **T6:** at step 2 the list fills at once; "Transcribing recordings 5/100" shows at the top while it runs.
- **T5:** unchanged.

### Where I was wrong

- **T2's step 7 was wrong, for build 25 too.** It told you to click the PDF's title again from time to time. That shows nothing new while the panel is open. In the first rehearsal the title had only been clicked once, with the panel closed, so the sentence was my inference, not a rehearsed step. It is corrected, and the screen itself is being mended (FR-853).
- **I joined a screen change after running only that screen's own tests.** An out-of-date test elsewhere showed up only in the full run. The whole screen test folder is now run before a join.

### Faults the rehearsal met

- **New:** FR-853 and FR-852.
  - FR-853: on the Library screen, when a source's panel is open, a click on its title shows nothing new. 44 clicks over four minutes left "Text recognition of … has not run yet." standing after the reading had finished. It is in every build.
  - FR-852, three small points: the "Speech model" list jumps back to "medium" when a run it was following ends; right after "Lock project" the header goes on showing "Transcribing recordings 5/100" for up to 3 seconds; after "Save changes" a typed, unsaved time zone looks the same as a saved one.
- **Still there from before:** after a destruction the source's "Files" list still shows the destroyed file with its size (FR-846); a dropped file says "Stored; it needs review: …".

### Things only you can check (with the Mac build of build 26)

The six checks on the checks page, in `docs/review/test-build-26.md`. Not rehearsed, because a stand-in cannot show them: the Mac build's green tick; a real speech model and a recording of several minutes; Finder; a post with a real video saved with the extension in your own browser; a real quit of the Mac app.

### Being built now, for build 27

- **FR-848:** a link capture's raw downloader output (the comment lists and the information files) will leave the capture's folder before the page is stored, instead of lying there until the capture ends.
- **FR-849:** the unpacked copy of a Bulk Import item that was skipped as a duplicate or that failed will leave the work folder when the item's outcome is final, instead of at the archive's or the batch's end.
- **FR-851:** the overwrite will no longer follow a link that another program swaps in between the check and the open, and the destruction's own stray copies in the trash folder will be handled the same way.
- **The two screen fixes:** the "Speech model" list stays on the model of a run that has ended (FR-852, point 1), and a click on the title of the open source reads it again (FR-853). Point 2 of FR-852 (the header line after a lock) is built only if it is simple.

### Still open

- **Listed, not built:** FR-850 (a small wording case that no import can produce today), FR-854 (a destroyed file still counts in a Bulk Import batch's own duplicate list), FR-855 (the few Bulk Import copies that stay plain after FR-849), FR-856 (a refused merge leaves the rest of its group without a line in the report), FR-857 (a Mac-only hardening of the overwrite, to be built when a unit-test run on a Mac exists) and FR-858 (Node's removal of work folders can follow a folder swapped for a link).
- **FR-852, point 3:** a typed, unsaved time zone looks like a saved one after "Save changes". It needs a new sentence for you to read first, so it is not built.
- **FR-838, FR-841, FR-842, FR-844, FR-845, FR-846, FR-847 (its remaining points):** as in part 25, listed, not built; FR-845 waits for decision 41.

### Waiting for you

- **Whether the runs named "Build request 26: …" are green** on GitHub's Actions page (the link above).
- **The six checks** (T1 to T6), with the Mac app of build 26, in `docs/review/test-build-26.md`. Their codes: the six tests T1 to T6; `M`; `R1` to `R3` or `S a`; `D41`, `D40`, `D39`, `D38`.
- **One question on speed.** For work that can damage data, may a small change made after the second look be checked by me (reading it and breaking it on purpose to see the tests catch it) in place of a third fresh reviewer? A = keep the third reviewer. B = I check it; it saves about an hour each time, and it is my recommendation.
- **Your word about `main`,** and everything else under "Waiting for you" in parts 24 and 25 (decisions 38 to 41 and the unread sentences).

## 27. Added on 8 December: build 27 — three follow-ups under the hood, two screen mends, and the six hands-on checks walked again

This part is round 27. It has three follow-ups to older work on working copies and destructions, which are about data safety, and two small screen changes. This part also says what walking the six checks through the running app of build 27 found, and where I was wrong.

- **Tested together on my side:** yes, whole, on the joined tree with nothing else running, and every step passed. Of 14,014 unit tests, 14,005 passed and 9 are skipped as always (491 test files passed, 1 skipped). Also passed: 127 of 127 script tests, 75 of 75 tests that must not run as the administrator, both style checks, the build of the screens, 244 browser scenarios, the media worker's 430 tests (6 skipped), the desktop shell's 144, the Linux build, 10 desktop scenarios and the start check.
- **Pushed as build request 27** ("Build request 27", commit a82d937) on 8 December at 5:41 am Central, on the branch `claude/pdf-reader-highlights`.
- **GitHub's own check and the Mac build:** I cannot see GitHub's build from where I work. The green tick is yours to check, on [the repository's Actions page](https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights): the runs named "Build request 27: …".
- **Not in `main`.** `main` is untouched and still holds build 17. Builds 18 to 27 wait for your word and for a check that has been read.

### First: what build 27 is

Build 27 is build 26 plus five changes.

| Change | In build 27 |
|---|---|
| **1. A link capture's raw download output leaves at once** (FR-848, an older fault). In a link capture the downloader's raw output (its information files, its comment lists, and any download the capture does not use) lay in the capture's working folder until the capture ended. | That raw output now leaves the working folder before the item is stored, and it is overwritten, not just removed. No new sentence. |
| **2. A Bulk import drops an item's own copies when the item is settled** (FR-849, an older fault). The unpacked files of an item that was skipped as a duplicate or that failed stayed in the working folder until the archive or the batch ended. | An item's own unpacked files now leave the working folder as soon as its outcome is final: stored, skipped as a duplicate, or failed. This holds also when the library's folder is reached through a shortcut (a symbolic link). No new sentence. |
| **3. Every overwrite a destruction does is made through one guarded opening of the file** (FR-851, an older fault). The overwrite checked a file and then opened it by its name, so a link swapped in between could be followed. | The file is opened once, with care: the opening refuses a shortcut (a link) put in the file's place, cannot get stuck on a special file that never ends, and compares the opened file with the one that was checked. A walk through a folder checks before each file that the folder is still the same. No new sentence. |
| **4. A click on the title of the open source reads it again** (FR-853). On the Library screen a click on the title of the source whose panel was open showed nothing new. | The click reads the source again and shows it as it is now. Not while "Edit details" is open, so typed words are not lost. No new sentence. |
| **5. The "Speech model" list stays on the model of a run that has ended** (FR-852, point 1). | On the Transcript screen the list no longer jumps back to "medium" when a run ends. No new sentence. |

Changes 1, 2 and 3 went through the full process. Changes 4 and 5 went through the lighter process, with a review.

- **Change 1 (FR-848):** built with tests first, attacked by a second agent who had not built it (2 important points, 6 small; all missing tests), looked at a second time (4 small, tests only), and closed by a fresh check that put back five faults on purpose and saw a test fail each time. Its test file has 21 tests: 13 from the building and 8 added after the reviews.
- **Change 2 (FR-849):** attacked (3 important, 3 small). One important point was a real fault of mine: the rule I had ruled, that only files inside the work folder may be dropped, made the drop remove nothing when the library is reached through a symbolic link. That was mended. A second look then found the same spelling question in a second place, in the guard that holds back a removal while a read is outstanding. That was mended too, and a third reviewer looked at the mend (2 important points, 2 small; tests only). A last check saw all seven put-back faults caught. Its test file now holds 52 tests.
- **Change 3 (FR-851):** attacked (1 important, 5 small), looked at a second time (1 important, 2 small), then a closing check (2 small notes; five put-back faults, all caught). One small product mend: a folder that someone else has removed in the middle of a walk now ends that walk quietly. Everything else was tests. Its test file holds 21 tests.
- **Changes 4 and 5 (screens):** attacked (1 important, 3 small), looked at a second time (1 important, 2 small), closing check (8 put-back faults; the one not caught changes nothing in the app). One small product mend: no extra drawing of the list on the starting model when a run ends. 15 new tests.
- **In all:** the first reviewers planted 83 small faults in the code on purpose, to see whether a test would catch each one, and a test failed for 60 of them; each of the other 23 is now caught by a test. The second looks put back 48 (16 not caught; 4 of those change nothing in the app or were expected not to be caught), the third look 11 (3 not caught). I then removed each mend myself, one at a time, and saw a test fail every time.
- **What no reviewer found:** the reviews and the second looks found no way to remove or damage a person's own file; the third look and the closing checks found no fault in the app's code.

### The open risk, said plainly

- **Change 3's comparison of the file was run on Linux file systems only.** For a Mac it is argued from how the Mac numbers the files on its disks, but not tried on a Mac. Your two destruction tests (T3 and T6) on build 27 are the first run on a Mac. If the check wrongly refused a file that was not swapped, the destruction would fail with the general sentence and nothing would be lost.
- **A library kept in a cloud-synced folder is not covered.**
- **One narrow case is accepted and written down** (FR-858, and the code's own comment): if another program renames a folder away and puts it back at the very moment the app checks it, a file in it can be removed without being overwritten first. It needs a program of the same user, and the same outcome is reachable by renaming the folder away before the walk starts.

### The rehearsal of build 27

- All six hands-on checks were walked in the running app of build 27 by two groups of agents with a scripted browser. They also did a plain link capture, a profile capture with comments, a Bulk import with a duplicate, a second import, a dropped PDF and a restart. At every step the screen's text was saved.
- Two further agents who had not seen the app tried to refute every quoted sentence against that saved text (369 and 659 claims; 6 and 11 sent back). The steps were done again and checked again.
- A last agent went through every step and sentence of the six cards. Of 107, 94 were walked on build 27, 10 were changed and are covered by the new wording, and 3 (two points) were open.
- Those two points were done again in a second, short rehearsal (80 claims checked, 8 sent back; two of them changed card T1: the words proposed for step 4 gave you no sign to wait for, so I worded the step myself, and nothing had been tried for a press made too early, so a third rehearsal did that) and one follow-up question in a third (45 claims; none that a card sentence hangs on). The second one showed that a step of T5 was wrong, and the third settled what a person can do after an early press in T1 (see below).
- **What was seen:** changes 4 and 5 work as described. Five destructions (two of them while a transcription was held) went through with the same box, certificate and words as before, and the working folder was empty right after and a minute later. Change 1 was seen in the folder's file listings. **Change 2 cannot be seen by hand**: an import cannot be held half-way, so it rests on the unit tests.

### What changes for you (the six checks)

- **T1:** at step 4, if you have not installed "medium", the "Speech model" list may show "medium" for a moment after the screen opens, with no "(not installed)" after any name, before it moves to your model; wait until it shows a model you have installed, then press "Re-transcribe". If you press too early, nothing is transcribed and a red line says so; press "Re-transcribe" again and it starts. At step 8 the list stays on the model of the run when it has ended.
- **T2:** step 7 is a plain click on the PDF's title again, each time; no "Close" first.
- **T3:** at step 8, after the refused save, press "Discard edits" and then "Back to library".
- **T4:** the card now says to look at the certificate during T3, right after its step 6 and before its step 7, because T3's later steps leave that screen. The audit line may be missing for a moment, or read "Checking…".
- **T5:** at step 3, press "Back to library" first, then open "Governance and records". For a post with a video the popup says "Captured: added to the downloaded source."; the sentence about the video lying unsealed while it downloads is now rehearsed with a stand-in, no longer read from the code only.
- **T6:** at step 4 "Transcribing recordings 5/100" may show at the top.

### Where I was wrong

- **T3's card did not say how to leave the Transcript screen after the refused save.** "Back to library" does not leave it; only "Discard edits" does. The first rehearsals stopped at the refused save.
- **T5's step 3 was wrong, for builds 24 to 26 too.** It told you to open "Governance and records" from the screen "Browser extension", which has no such link (only "Back to library"). Each of the two steps had been rehearsed, but the sentence that joins them was mine and nobody had walked from one to the other. It is corrected.
- **T1's step 4 said the list starts on a model you have installed.** For a moment it does not (FR-862). The first rehearsals looked a few seconds after the screen opened.
- **A rule I gave for change 2 was wrong.** I ruled that only files inside the work folder may be dropped, without asking what that does when the library is reached through a symbolic link; there it dropped nothing. The first review showed it, and it was mended before any join.
- **T4 told you to look "right after step 6 of the card before", but T3 goes on with steps 7 and 8, which leave that screen.** The card now says to do it during T3, right after its step 6. The wording was older than this round; a checker of the new file caught it.
- **The decisions file (`docs/handoff/DECISIONS.md`) had not been kept up since round 24.** I filled in rounds 25 to 27 on 8 December.

### Faults the rehearsal met (none in build 27's own changes)

- **New:**
  - FR-860: a profile capture with "Include comments" into a project that is not encrypted is let start by the form and then refused.
  - FR-861: a video captured with the extension carries a "Conflict" badge and "Needs review"; seen with made-up data only, to be looked at with a real page.
  - FR-862: for a moment after the Transcript screen opens, the "Speech model" list shows "medium" and "Re-transcribe" can be pressed before the app knows which models are installed; a press then transcribes nothing and leaves a red line. No data is touched. Its mend (no new words) is being built in round 28.
- **Added to older entries:** FR-842 (after the refused save "Back to library" does not leave, the two red lines contradict each other, and only "Discard edits" gets out); FR-852, points 4 to 6 (a hand pick stands above "Transcribing with the tiny model." of a run started elsewhere; "Transcribing recordings" on the Library screen shows only if a progress message arrives while that screen is open; empty bands on the Library and Transcript screens).
- **Still there from before:** after a destruction the source's "Files" list still shows the destroyed file with its size (FR-846).

### Things only you can check (with the Mac build of build 27)

The six checks on the checks page, in `docs/review/test-build-27.md`. Not rehearsed, because a stand-in cannot show them: the Mac build's green tick; a destruction on a Mac (T3, T6); a real speech model and a recording of several minutes; Finder; a post with a real video saved with the extension in your own browser; a real quit of the Mac app.

### Being built now, for build 28

Eight branches: four under the full process (design first, then a build, a fresh attack, a fresh fixer and a second look), four small ones.

- **Full process:**
  - In an encrypted project a transcript will no longer lie as a plain file in the job's working folder while it is made (FR-825, point 4); this is the most harm of anything I can build now.
  - The search index's log will be overwritten, not just cut short, when a text is destroyed (FR-833).
  - A working folder's overwrite that failed after a destruction will be tried again (FR-837's listed point).
  - Two Bulk import points: when a project is locked while a Bulk import is still looking through an archive, that look's working folder is removed before the lock finishes (FR-831), and when one item of a Bulk import is refused at the last check, the other items stored with it are no longer stopped (FR-856).
- **Small:**
  - The "Transcribing recordings" line on the Library screen will be read from the service when the screen opens, after a lock and when its link to the service comes back; for transcriptions only (FR-852, points 2 and 5; FR-847, point 4).
  - "Re-transcribe" cannot be pressed before the first answer on the installed tools has come, and the red line goes when the list moves to an installed model (FR-862).
  - Four small points inside the app that you will not see on a screen (FR-838, FR-836, FR-832's failures list, FR-835).
  - Two refusal texts that say a sentence twice or leave out the reason (FR-847, points 1 and 3).
- **What waits for you:** 33 points wait for your decision or words, for a Mac, for Windows, or for code that is not in a build. FR-846 comes to you as a short question. One large item, each transcription in its own process so that a lock ends it at once (FR-828, point 4), is not started without your word. No sentence a person sees is built before you have read it, and nothing in your file waits for round 28.

### Still open

- **Listed, not built:** FR-850, FR-854, FR-855, FR-857 to FR-861 and the older entries. The scope paper `docs/review/final-review/task-R28-scope.md` says for each what it waits for.

### Waiting for you

- **Whether the runs named "Build request 27: …" are green** on GitHub's Actions page (the link above).
- **The six checks** (T1 to T6), with the Mac app of build 27, in `docs/review/test-build-27.md`. Their codes: the six tests T1 to T6; `M`; `R1` to `R3` or `S a`; `D41`, `D40`, `D39`, `D38`.
- **The question on speed from part 26.** For work that can damage data, may a small change made after the second look be checked by me (reading it and breaking it on purpose to see the tests catch it) in place of a third fresh reviewer? A = keep the third reviewer. B = I check it; it saves about an hour each time, and it is my recommendation. Until you answer, the third reviewer stays, as it did in this round for FR-849.
- **Your word about `main`,** and everything else under "Waiting for you" in parts 24 to 26.

## 28. Added on 8 December: build 28 — four data-safety pieces under the hood, five small ones, and the six hands-on checks walked again

This part is round 28. It has four pieces about data safety, which went through the full process, and five small ones, which went through the lighter process. This part also says what walking the six checks through the running app of build 28 found, and where I was wrong.

- **Tested together on my side:** yes, whole, on the joined tree with nothing else running, and every step passed (Ruling R938). Of 14,196 unit tests, 14,187 passed and 9 are skipped as always (497 test files passed, 1 skipped). Also passed: 127 of 127 script tests, 75 of 75 tests that must not run as the administrator, both style checks, the build of the screens, 244 browser scenarios, the browser extension's 9 tests, the media worker's 437 tests (6 skipped), the desktop shell's 144, the Linux build, 10 desktop scenarios and the start check.
- **Pushed as build request 28** (commit 918b327) on 8 December at 5:35 pm US Central, on the branch `claude/pdf-reader-highlights`.
- **GitHub's own check and the Mac build: NOT YET CONFIRMED.** I cannot see GitHub's build pages from where I work. The green tick is yours to check first (card G1), on [the repository's Actions page](https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights): the two runs named "Build request 28: …", and in particular "Desktop (macOS)". **Build 27 never got a Mac app** (GitHub gave its Mac job no machine). The newest Mac app that exists is build 26. So build 28 is the first Mac app since build 26, and I call it testable only after you have told me the colour of those runs.
- **Not in `main`.** `main` is untouched and still holds build 17. Builds 18 to 28 wait for your word and for a check that has been read.

### First: what build 28 is

Build 28 is build 27 plus nine pieces of work. It holds everything build 27 held.

| Change | In build 28 |
|---|---|
| **1. A transcript in an encrypted project no longer passes through plain files** (FR-825, point 4). The speech model's two transcript texts were written as plain files in the job's working folder, from the end of the recognition until the app sealed them. | In an encrypted project the worker now hands the texts back in its answer, and the app seals them from memory. A project that is not encrypted works as before. No new sentence. |
| **2. The search index's log is emptied after a destruction that also removes derived texts** (FR-833). The log was only cut short, so the words of a destroyed text could stay in freed blocks. | The log is now emptied and overwritten with zeros, and if another program holds it the app tries again in the background. An index file with a second name is never written. No new sentence. |
| **3. A failed overwrite of a leftover working folder is tried again** (FR-837, the point of Ruling R892). When the overwrite of a set-aside working folder failed after a destruction, the certificate stood and the folder waited for a plain removal. | The app now tries the overwrite again after 2, 10, 60 and 300 seconds, and only then falls back to the plain removal. No new sentence. |
| **4. A Bulk import's scan folder goes at a lock** (FR-831, its lock half; and FR-856). The scan's working folder was removed only as the scan returned, and a refused merge ended the store of the whole group. | In an encrypted project the scan folder goes when the project is locked, and its place is held. A merge refused at the last check now fails only its own item. No new sentence. |
| **5. A destroyed file's line under "Files"** (FR-846, part A). The line went on showing the file's size and "encrypted". | The line now reads "audio · destroyed on Dec 8, 2026": the file's kind, "destroyed on", and the day, with no size. This is the one new wording you decided on 8 December. |
| **6. "Re-transcribe" is grey until the installed speech models are known** (FR-862). | The button stays off until the app has the first answer on the installed tools (at most 20 seconds); the red line that an earlier refused press left goes when that answer arrives. No new sentence. |
| **7. The line "Transcribing recordings"** (FR-852, points 2 and 5; FR-847, point 4). | The line shows whenever the Library screen opens during a transcription, and goes at once with "Lock project". |
| **8. The Import's refusal is said once, and the extension names what is missing** (FR-847, points 1 and 3). | An Import refused by the project's rules says the rules sentence once. The browser extension adds the service's reason in brackets. Existing words only. |
| **9. Small engine mends** (FR-838, points 1 and 3; FR-836; FR-832; FR-835). | Four small things you will not see on a screen: jobs of destroyed files, saved pages with a rare character in them, the list of failed text-from-scan jobs, and a search made at the instant the index is swapped. |

Changes 1 to 4 went through the full process. Changes 5 to 9 went through the lighter process.

- **Change 1 (FR-825, point 4):** designed first, built with tests first, attacked by a second agent who had not built it (28 planted faults, 7 not caught; no fault in the code itself), mended by tests only, and looked at a second time (15 planted faults, 4 not caught, all four accepted). I checked the last change myself by turning the new rule on for every job and seeing one test fail.
- **Change 2 (FR-833):** attacked (35 planted faults, 7 not caught; one important fault in the code: a background retry could keep the app unresponsive for a second each time). That was mended and two more guards were given tests. Closed at commit 0556ddb. I checked both new tests by taking each guard out and seeing its test fail.
- **Change 3 (FR-837):** attacked (39 planted faults, 11 not caught; one small mend in the code: a lock that comes after the library's close has begun still removes the set-aside folder). Its second look was NOT READY because of a rare fault, now listed as FR-868 (below). Three test changes were added and I checked them; it went into the build at commit ee66614.
- **Change 4 (FR-831 and FR-856):** attacked (29 planted faults, 4 not caught; ONE CRITICAL finding, in an extra that I had added against the design judge's advice, see "Where I was wrong"). It was mended in its own commit; the second look found no fault in the code. Closed at commit 08546a9.
- **Changes 5 to 9:** each built with tests first and looked at by one reviewer who broke the mend on purpose; the two Library-screen and Transcript-screen branches needed a second fix round, one of them with a change in the code (the rule for a late answer, see "Where I was wrong"), and the small engine branch needed tests only.
- **In all:** the four full-process attacks planted 131 faults and a test failed for 102; each of the other 29 is now caught, or accepted and written down. No reviewer found a way to lose or damage a person's file, or to read the content of a locked project.
- **The join:** nine branches joined without a real collision (two groups of tests added at the same place in one file; both kept). 56 files, 6,676 lines added, 236 removed.

### The open risk, said plainly

- **FR-868, listed and NOT mended in build 28.** If a project is locked at the very moment the app is removing a leftover working folder, and the disk refused to move that folder aside (this happens mostly on Windows or on a network share), the folder's place can be left unguarded. A worker program that had not stopped could then make the folder again and write plain output under the library's temporary folder after the lock has answered. No sequence of the app was shown to reach it, and a Mac's own disk does not refuse that move, so none of your tests can meet it. It will be mended before any Windows build.
- **The first run on a Mac of a destruction.** Build 27's change to how a destruction overwrites a file is in build 28 too, and could only be tested on Linux. Your tests T3 and T6 are its first run on a Mac. If a destruction fails or says something new, tell me at once.
- **A real speech model has not been used.** The change to the transcript was rehearsed with a stand-in model, so your T1 is the first run with a real one.

### The rehearsal of build 28

- All six hands-on checks were walked in the running app of build 28 by two groups of agents with a scripted browser (Rulings R938 and R939): group A did the three destruction cards (T3, T4, T6), group B did T1, T2, T5 and the Bulk import. At every step the screen's text was saved.
- Agents who had not seen the app tried to refute every quoted sentence against that saved text: 497 claims for group A (10 problems, all of wording), and 636 and then 764 claims for group B (9 problems, then 3 left). The steps with a real doubt were walked again. By your rule (no third fresh check) I corrected the seven last leftovers in words myself and read the lines again.
- A last agent, the critic, went through every sentence of the six cards (Ruling R940). Of 111, 99 were walked on build 28 and are still so, 11 were changed and are covered by the new wording, and 1 was not rehearsed: the list "Speech model" with "large-v3" installed. The card now says so.
- **What was seen:** all five changes a person can see work as described. The destroyed file's line reads "audio · destroyed on Dec 8, 2026"; "Re-transcribe" is grey until the app knows the installed models; "Transcribing recordings" shows on opening and goes with the lock; the Import says its rules sentence once; the extension gives its reason in brackets. Under the hood: in an encrypted project the worker's output folder stayed empty for the whole run; the index's log went from 230,752 bytes to 0 and stayed so; and at a lock during "Scan" the scan folder became a file of 0 bytes for about 60 milliseconds and was gone. "Lock project" answered in 25 to 36 milliseconds.

### What changes for you (the six checks)

- **T1:** step 2's bracket (the Import says its refusal once); step 4, where "Re-transcribe" is grey for a moment, with a note under it (and "Not rehearsed with “large-v3” installed"); step 5. The note for the rare 20-second case says it was made only by holding the app back.
- **T2:** word for word as before.
- **T3:** the line of the destroyed recording under "Files" now reads "audio · destroyed on" and the day, written like “Dec 8, 2026”, with no size.
- **T4:** word for word as before.
- **T5:** what the extension says without a legal basis: it now adds the service's reason in brackets.
- **T6:** steps 4 and 6 (the line "Transcribing recordings" on opening, and that it goes at once after the lock; and the destroyed line).
- **Card G1 (new):** it comes first and asks you for the colour of the two runs "Build request 28: …", and says what to press if the Mac run is red. Its code is new, so the answer you gave for build 27 does not show on it; the old answer stays stored.
- **What stays the same:** every sentence and every decision you answered stays answered. The one file is `docs/review/test-build-28.md` (41 codes: G1 to G3, T1 to T6, O1 to O32).

### Where I was wrong

- **I called build 27 the latest build and gave download steps for it, although I could not see its Mac run.** It had no Mac app. From now on I call a build "testable" or "the latest" only when its Mac run is known green; when I cannot see it I say "requested, not confirmed" and ask you for the colour first (Ruling R935).
- **An extra that I added to the Bulk import branch caused its one critical finding.** I let the real run keep listening for the lock while it removed its working folder, against the design judge's advice. A lock in that moment left the folder's name held with nothing at the path. Nothing was exposed and no file lost. For the future: an extra that the judge advises against goes on the list unless a probe has first shown the fault and that the mend is complete in one place (Ruling R930).
- **My rule for the Library screen's line "Transcribing recordings" was wrong.** I ruled that the newest read wins; a newer read that failed threw away an older good answer, so a line could be missing. It is replaced (Ruling R930). I also said an answer that is not a list removes nothing, and in the code it removed lines; that is mended too.
- **I told you that no review had found a critical fault before I had read the fourth review.** It had one. I corrected it in my next message. No summary of reviews before all are read.
- **Three fixers did no work.** A workflow gives its agents only your latest typed message as the voice to follow, and I started it right after you asked for a progress report. About ten minutes were lost and nothing was harmed; I did not work around it, and I now start no workflow in a turn where your latest message is a question about the state (Ruling R931).
- **The example I showed you for the destroyed line said "Recording · destroyed on …".** The app writes the file's kind as the list already did, so a recording reads "audio". You were told (Ruling R938); a friendlier first word is yours to ask for in a later build.

### Faults the rehearsal met (none in build 28's own changes)

- **New:**
  - FR-869: for a video that has a viewing copy, the box "Destroy raw data" says "1 raw original will be overwritten and deleted …" and the certificate then says "2 files destroyed". The viewing copy goes too, which is right, but the box does not say so. Nothing is lost that should stay. Its new words go to you first.
  - FR-870: after a lock during "Scan" the Import wizard says the lock twice ("The project is locked: unlock it, then try again. This project is locked. Its passphrase is needed."). One sentence is enough. No data is touched.
  - FR-871: "Re-transcribe" can stay grey for up to 20 seconds on a slow start with nothing saying why. I made it only by holding the app's answer back. A short line while the app looks up the installed models would mend it; its words go to you first.
- **Added to older entries:** FR-852, point 6 (the tall empty band on the Library and Transcript screens now has a cause a person can name: an empty announcement area that takes room; its mend is to give it none), FR-846 (the date is the browser's day; a Mac in another time zone was not rehearsed), FR-833 (a word of the source's title still finds the source after a destruction, because the record stays; a person who checks with a title word may misread that), FR-825 (the app's transaction marker in `.tmp` is plain also in an encrypted project and names the paths being written; to be looked at when round 29's lock work is built).
- **Still there from before:** the empty band (you will meet it in T1, T2 and T6); build 28 does not hide the destroyed file's line (see below).

### Things only you can check (with the Mac build of build 28)

The six checks on the checks page (Version 23), in `docs/review/test-build-28.md`. Not rehearsed, because a stand-in cannot show them: the Mac build's green tick; a destruction on a Mac (T3, T6); a real speech model and a recording of several minutes (T1 is the first run of change 1 with a real model); the list "Speech model" with "large-v3" installed; Finder; a post with a real video saved with the extension in your own browser; a real quit of the Mac app; which day a Mac in another time zone shows on the destroyed line.

### Next, for build 29

Round 29. It is being prepared: the designs are written and judged, the open design questions are with me, and nothing of it is built yet. No new sentence a person sees is built before you have read it.

- **Each transcription in a helper process of its own** (FR-828, point 4), so that "Lock project" ends it at once. You said yes on 8 December. It is large and goes through the full process, in stages; the lock waits up to two seconds, one transcription runs at a time, and a helper that stops by itself is shown as not finished.
- **The lock's rule for a working copy** (FR-828, Part 0). FR-868 is mended with it.
- **The right-click "Hide from this list" for a destroyed file's line** (FR-846, parts B and C). The hidden line can be listed again ("1 destroyed file is not listed." with "List again"). There is no visible button, by your decision. The record is never deleted.

### Still open

- **Listed, not built:** FR-850, FR-854, FR-855, FR-857 to FR-861, FR-863 to FR-871 and the older entries.
- **Built in build 28, with a small point left:** FR-852, points 2 and 5 (a slow earlier answer can bring a locked project's line "Transcribing recordings" back until the next read; it shows a fixed label and two numbers, nothing of a project).

### Waiting for you

- **Whether the runs named "Build request 28: …" are green** on GitHub's Actions page (card G1). If "Desktop (macOS)" is red after about 15 minutes, press "Re-run jobs", then "Re-run failed jobs".
- **The six checks** (T1 to T6), with the Mac app of build 28, in `docs/review/test-build-28.md`.
- **Four small points, in your own words whenever you like** (I asked three of them once on 8 December and do not ask again in a dialog):
  - whether destroying ONE source together with its texts (decision 39) goes on the later list; the tick box is decided either way;
  - where the warning about a working copy kept on this computer (decision 38) is shown;
  - whether the comments tool for picture posts is off until you switch it on, or on whenever picture-post comments are on;
  - whether a destroyed recording's line keeps the word "audio" (as build 28 writes it) or gets a friendlier first word in a later build.
- **Your word about `main`.**

## 29. Added on 9 December: a library inside the app sends a small report to Microsoft when a transcription runs — found, understood, and being fixed

**What was found.** While reviewing other work, a reviewer noticed three small files that the app had not written itself. I had it looked into at once. The app uses a Microsoft library (onnxruntime) to find where speech starts and stops in a recording. That library has usage reporting switched on by default. About 9 seconds after a transcription first loads it, it sends one small report to a Microsoft server (`mobile.events.data.microsoft.com`).

**What is in the report.**
- NOT in it: any word, audio or file name of your material, or anything about your projects.
- In it: the full path of the program that loaded the library (on a Mac this can include your account name when the app sits inside your home folder, for example in Downloads; not when it sits in Applications), the operating system and its version, the processor model, the amount of memory, a scrambled device id, and session ids.
- It also leaves three small files on the computer (a device id, a small database that holds reports not yet sent, and a session file).

**Which builds.** Every build so far that can transcribe, including the ones you tested. It happens only when a transcription runs; nothing else in the app triggers it.

**What I could and could not check.** On the machine I work on, it was seen happening once. For the Mac app it cannot be checked from here; the library's own privacy note says its Mac builds do the same, so I treat it as true for the Mac app.

**The fix.** One setting, made before the library is loaded, stopped both the files and the connection in every test, including a whole transcription. The library's own "disable" call did not. The fix forces that setting in two places inside the transcription program and once more in the app that starts it, with tests that fail if anyone ever removes it, a test that notices when a new version of the library changes its behaviour, and a check inside every build run — the Mac one included — that watches for 25 seconds and fails the build if the library writes a file or tries to connect. It goes through the full process (builder, a fresh reviewer who plants faults, a fresh fixer, a second look) and into the next build.

**Why the build's own check missed it.** The build already watched for network requests during a test transcription, but it looked right after the transcription ended, before the ninth second. That gap is closed in the same fix.

**Until the fixed build is confirmed:** each run of the app that transcribes sends that one report (when the computer is online). If you prefer to avoid it, do not start a transcription in builds up to 28.

**What I will ask you later, once a Mac build has told me where the files are on a Mac:** whether the app should remove the files that library already left, or whether I give you the place and you remove them by hand.

**Also listed (FR-874):** this was found by chance. I will have the whole app watched once for anything else that opens a connection by itself, so that I can tell you whether this was the only one.

**Added 8 December, 9:06 pm Central: the first half of that wider look is back (a careful reading of the app and of every library it ships; nothing was run).**

- **Nothing else reports usage by itself.** No analytics, no crash reporting and no "check for a new version" in the app's own code or in the libraries it ships. The screens load nothing from outside (fonts and the PDF reader's parts are inside the app). The browser extension talks only to the app on your own computer.
- **The online lookups you decided on work as you decided.** They are the only thing that goes out without a click: when a file comes in (also from a watched folder), its DOI, ISBN or arXiv number is asked at Crossref, OpenAlex, Open Library and the Library of Congress; "Look up again" repeats what was left out, when a library opens and every ten minutes; a search you queued in "Find" is taken up again when the library opens. Titles are not sent for a project that holds identifiable data; for an encrypted project the Library of Congress is not asked at all and the answers are kept in memory only. This is your decisions 22 and 31 and the project's rules. A project's rules file can switch these lookups off, but there is no tick box for it on a screen today (the rules screen has one only for Elicit). If you want such a tick box, tell me; I will then show you its words first. Nothing new here; I list it so the picture is whole.
- **Four small points, now on the list:**
  1. If a speech model's folder is damaged (one file missing), the speech library would quietly try to fetch that file from huggingface.co instead of stopping. Nothing of your material would be sent. It will be switched off, and the app will say the model is not installed (FR-875).
  2. The helper program the video downloader uses may check for its own updates during a capture. I could not confirm it here; it will be switched off either way (FR-876).
  3. A media file that is really a play list pointing somewhere else: I believe the media library refuses to follow it, but it is not proved yet. A watched test run will prove it (FR-877).
  4. Looking at a saved web page: nothing is loaded from outside, but the web view might look up the names of sites the page mentions. Also to be proved by a watched run (FR-878).
- **What cannot be judged from here:** what the Mac's own web view and system do by themselves (for example Apple's check of web pages in the library sign-in window, "Look Up" on a force click, Apple's certificate checks when a program first runs).

The second half (watching a running session with the network cut off) follows when the machine has a free slot. None of the four points holds up the next build.
