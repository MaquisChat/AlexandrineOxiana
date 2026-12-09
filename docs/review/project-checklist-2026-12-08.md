# Where the whole project stands, and when the rest may come

*Written 8 December 2026, 10:30 pm US Central, at the owner's request. All times are US Central.*

*Updated 11:35 pm Central the same evening: the Microsoft-report fix is closed; build request 29 moves from about 8 am to about 5 am Wednesday.*

*Updated 10:50 pm Central the same evening: the two second looks are back; build request 29 moves from about 6 am to about 8 am Wednesday.*

**How to read the dates.** They assume work can go on without a pause for usage, that reviews find nothing large, and that the Mac builds turn green. Dates for this week rest on measured times. Dates for Phase 2 rest on the scope paper of 25 November, stretched by what the last week showed (safety rounds took about five of the last six days). Everything after Phase 2 has no plan yet: those are guesses, given as ranges.

Signs: ✅ done · 🔄 in work now · ⬜ not started · ⏸ waits for the owner

## 1. Phase 1: the core app on the Mac

- ✅ Library, projects, encryption and lock, rules (governance), audit log, backups and restore
- ✅ Adding files, the Zotero import, citations in five styles, search
- ✅ Capture screen (links, profiles, whole channels), transcription on the Mac, transcript viewer, verification badges
- ✅ Browser extension and its pairing
- ✅ The Mac app, built by GitHub, with an automatic smoke test
- ✅ PDF reader with highlights and notes
- ✅ Zotero sync, watched folders, "Find and acquire" (all slices)
- ✅ The final review, the rough-edges round and the known-gaps round; `main` moved twice (18 and 23 November)
- ⏸ A signed download that other people's Macs open without a warning: needs your Apple Developer account. About 1 day of work after that.
- ⏸ Corrections to the five citation styles: waits for your reading of the citation pages. Size unknown until then; probably 1 to 2 days.
- ⏸ Moving `main` to the newest checked build: waits for your six hands-on tests. Under an hour of work after you say they are fine.
- ⬜ Area highlights in the PDF reader (optional): 1 to 2 days, not scheduled.

## 2. Safety rounds (builds 23 to 29): in work now

- ✅ Builds 23 to 27: dates and time zones, the lock against a second computer, unsealed content in the temporary folder, and more
- ⏸ Build 28: requested. I cannot see GitHub's result from here: I need the colour of its two runs from you.
- Round 29:
  - ✅ The transcription helper (stage 1) and "Hide from this list"
  - ✅ The fix that stops the voice filter's library reporting to Microsoft: closed at 11:35 pm Central on Tuesday 8 December, after my own check of its second fix round (the fault was in the build's check tool, not in the app).
  - 🔄 **Build request 29** (helper, "Hide from this list", the Microsoft fix): **requested at 2:48 am Central, Wednesday 9 December; not confirmed.** The whole verification was green after one mend (a check of the desktop app did not yet know the new "no reports to Microsoft" switch; the check now requires it). I need from you the colour of the two runs named "Build request 29: …" and the two lines "telemetry:" and "one-job:" from the Mac run's summary. Its check cards were rehearsed in the running app and are in `docs/review/test-build-29.md` and on the checks page (one new card, T7).
  - ✅ Stage 2 (each transcription in its own process): closed at 11:02 pm Central on Tuesday 8 December, after my own check of its last small fix round.
  - ✅ Stages 3 to 5 (the lock waits until a transcription has really stopped; leftover copies erased safely): **stage 3 is closed** (4:20 am Central, Wednesday 9 December, after my own check: eight faults planted on purpose, each caught by the tests); **stage 4 is closed** (5:26 am Central, Wednesday 9 December, after my own check: five faults planted on purpose, each caught by the tests); **stage 5 is closed** (8:08 am Central, Wednesday 9 December): its independent review found a real fault in the new clean-up code (it could have emptied another folder through a link) before it reached any build; it was mended, a second independent look found the mend sound, and my own check planted nine faults on purpose, each caught by the tests. **All three stages are closed**, a day ahead of the estimate.
  - ✅ A small check added to the Mac build (does "erase a leftover copy" work on the Mac's own file system?): built. Its answer comes with build 30, as one line starting `held-copy:` in the run summary, which I will ask you to read out.
  - 🔄 Two smaller privacy switches (the speech model's library and one download tool may not ask an outside host by themselves): built and reviewed (nothing unsafe was found; three small points); the small mends are made and tested, but saving them into the project's history was refused by the permission check, so **it waits for your yes** (asked 5:06 am Central, Wednesday 9 December). After that: one more independent look. Closed about **Thursday 10 December, afternoon**, if the yes comes by Thursday morning.
  - ⬜ **Build request 30** (stages 2 to 5, two smaller privacy switches): **Thursday 10 December, evening**. It is held back until a Mac run of build 29 is known green. A trial of everything joined ran the whole test suite on Wednesday 9 December: all passed except one older test, once. The cause is found (10:39 am Central): an older fault in the app, not in the new work, so build 30 does not wait for it (see the next line).
  - ⬜ **Newly found, older fault (FR-893):** when the search index is being rebuilt (for example right after a library is moved) while files are being added, changed or deleted, the source list and the search can afterwards show the old state: a new file missing, a deleted file still listed and found, an old title. The files themselves are safely stored. Checked on purpose (10:46 am Central, Wednesday 9 December): nothing of a **locked** project and nothing **permanently erased** can be left behind this way. **Your choice** when it is mended (asked 10:46 am Central): my advice is to start now, beside the rest, without holding build 30 back. It needs the full process: about **one to one and a half days** once started.
  - ⬜ About a dozen small entries left on the review list: **Friday 11 to Saturday 12 December**.

## 3. Phase 2, first part: "capture more, and on a schedule"

You approved every sentence and decision for these on 8 December, so nothing here waits for you except the hands-on checks of each build.

- ✅ Scheduled profile checks: the engine (timing, schedules in the project, the run)
- ⬜ Scheduled profile checks: the screens. About **Saturday 12 December**.
- 🔄 Saved pages and comments searchable: 2 of 8 tasks done. Rest about **Tuesday 15 December**.
- 🔄 Paste a web address in the app: 1 of 8 tasks done (the safety core). Rest about **Saturday 19 December**.
- ⬜ Instagram stories, and comments on picture posts: about **Tuesday 22 December**.
- ⬜ Your decisions 39 to 41 (a tick box to destroy texts too, editing a kept transcript, a default legal basis for your own files): inside the dates above.
- ⬜ Scheduled checks while the app is closed: needs a short design for you first. **Early January.**

**This first part complete: about 22 to 24 December.** The scope paper hoped for 13 to 17 December; the safety rounds took the difference.

## 4. Phase 2, the rest (sizes from the scope paper; order is yours to change)

- ⬜ Many languages (translation, speakers, the editor side by side, search across languages): 2 to 3 weeks. **Mid to late January.**
- ⬜ Finding new material (research watches and the Research Inbox): 2 to 3 weeks. **First half of February.**
- ⬜ Research agents: 1 to 2 weeks, after a decision about outside services. **Late February.**
- ⬜ Whole-site archive: 1 to 2 weeks, after one open question about replay. **March.**
- ⬜ Official platform interfaces (YouTube, Meta, TikTok): 3 to 5 days each, only where you hold the approval.

## 5. Later phases (no plan yet: guesses)

- ⬜ Phase 3, annotation and coding (highlights beyond PDF, codebook, coding, memos, REFI-QDA exchange): 4 to 6 weeks.
- ⬜ Phase 4, writing (Word add-in, Obsidian plugin, Scrivener, quote cards): 3 to 5 weeks.
- ⬜ Phase 5, sync server, web app and mobile app: 2 to 3 months.
- ⬜ Phase 6 (themes, collaborators, analysis, AI features): not estimated.
- ⬜ The Windows app: 2 to 3 weeks, after everything else, as you decided.

## 6. What waits for you now

1. The colour of the two runs "Build request 28: …" on GitHub ("CI" and "Desktop (macOS)").
2. Your six hands-on tests; then `main` can move.
3. Three small answers still open from 8 December: which of your two answers on destroying texts holds (tick box only, or also one source at a time); where the warning about an unsealed working copy shows; whether the comments tool is off by default.
4. Later, when you want other people to install the app: the Apple Developer account.
5. Later: your reading of the citation pages.
