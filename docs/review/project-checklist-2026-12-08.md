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
- ✅ Build 28: everything it held is in build 29, which is confirmed green (below); build 28's own runs no longer need looking at.
- Round 29:
  - ✅ The transcription helper (stage 1) and "Hide from this list"
  - ✅ The fix that stops the voice filter's library reporting to Microsoft: closed at 11:35 pm Central on Tuesday 8 December, after my own check of its second fix round (the fault was in the build's check tool, not in the app).
  - ✅ **Build request 29** (helper, "Hide from this list", the Microsoft fix): **confirmed green** (11:20 am Central, Wednesday 9 December, from your photo). It is the build to test, and the hands-on cards were rehearsed in the running app. I read both Mac checks directly, so you can skip that photo. The hands-on cards are still open.
  - ✅ Stage 2 (each transcription in its own process): closed at 11:02 pm Central on Tuesday 8 December, after my own check of its last small fix round.
  - ✅ Stages 3 to 5 (the lock waits until a transcription has really stopped; leftover copies erased safely): **stage 3 is closed** (4:20 am Central, Wednesday 9 December, after my own check: eight faults planted on purpose, each caught by the tests); **stage 4 is closed** (5:26 am Central, Wednesday 9 December, after my own check: five faults planted on purpose, each caught by the tests); **stage 5 is closed** (8:08 am Central, Wednesday 9 December): its independent review found a real fault in the new clean-up code (it could have emptied another folder through a link) before it reached any build; it was mended, a second independent look found the mend sound, and my own check planted nine faults on purpose, each caught by the tests. **All three stages are closed**, a day ahead of the estimate.
  - ✅ A small check added to the Mac build (does "erase a leftover copy" work on the Mac's own file system?): built. Its answer comes with build 30, as one line starting `held-copy:` in the run summary, which I will ask you to read out.
  - ✅ Two smaller privacy switches (the speech model's library and one download tool may not ask an outside host by themselves): **closed** (2:48 pm Central, Wednesday 9 December). The independent second look found everything built as decided and nothing that must change; three small points for later are on the list (FR-894).
  - ✅ **Build request 30** (stages 2 to 5, two smaller privacy switches): retry `8bf98e77` is green on CI #438 attempt 2 and Mac Desktop #43. The Build 30 card is READY FOR YOUR TWO CHECKS. [CI #438 run](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744327) · [Desktop (macOS) #43](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243) · [Download the Apple Silicon disk image](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243/artifacts/16354457573) · [Build 30 checks](test-build-30.md)
  - ✅ **Search-index fix (FR-893):** a rebuild that overlapped edits could leave new files missing, deleted files still listed or old titles still searchable. The fix passed its independent reviews and GitHub's move, backup and search-index checks. It is saved for the build after 30. If changes interrupt all three rebuild passes, new changes may stay missing from search until you reopen the library or run a manual rebuild. [GitHub checks](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48431481691/job/148758960955)
  - ⬜ About a dozen small entries left on the review list: **Friday 11 to Saturday 12 December**.

## 3. Phase 2, first part: "capture more, and on a schedule"

You approved every sentence and decision for these on 8 December, so nothing here waits for you except the hands-on checks of each build.

- ✅ Scheduled profile checks: the engine (timing, schedules in the project, the run)
- 🔄 Scheduled profile checks: weekly capture, the rules warning, pause, and removal passed a browser rehearsal with a fake channel. GitHub verified the development branch for a later Mac test build. [R1033 status](../handoff/LEDGER.md) · [CI #477](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48503633095)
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

**Planning note — 9 December 2026, US Central.** This proposal does not change the existing order. The full specification is roughly September 2027 to February 2028 if scope and pace hold. Phase 6 is provisionally 2–4 months. The estimates below start after design approval.

- I recommend running Web alongside Capture. Path A provides private, read-only, one-owner browsing and searching of opted-in captured pages, text, and transcripts, with the Mac as writer and local-only material excluded. Estimate 6–8 calendar weeks.

- Path B adds permitted browser media playback. Estimate 8–12 weeks.

- Path C adds true two-way browser edits and conflict handling. Estimate 3–4 months.

- All paths need upfront decisions about hosting and key handling, data residency, and revocation and deletion.

This proposal is pending your priority choice. The existing dates and order remain in force until then.

## 5. Later phases (no plan yet: guesses)

- ⬜ Phase 3, annotation and coding (highlights beyond PDF, codebook, coding, memos, REFI-QDA exchange): 4 to 6 weeks.
- ⬜ Phase 4, writing (Word add-in, Obsidian plugin, Scrivener, quote cards): 3 to 5 weeks.
- ⬜ Phase 5, sync server, web app and mobile app: 2 to 3 months.
- ⬜ Phase 6 (themes, collaborators, analysis, AI features): not estimated.
- ⬜ The Windows app: 2 to 3 weeks, after everything else, as you decided.

## 6. What waits for you now

1. Try the two Build 30 checks in [the Build 30 file](test-build-30.md). Both runs are green. Download the [Apple Silicon disk image](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243/artifacts/16354457573). See the [CI run](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744327) and [Mac run](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243).
2. Report any outstanding hands-on results from Builds 28 and 29 using Part 2 of [the Build 29 file](test-build-29.md), which carries forward Build 28's checks. Moving `main` is separate and still requires your explicit approval after the remaining hands-on reports.
3. Three small answers still open from 8 December: which of your two answers on destroying texts holds (tick box only, or also one source at a time); where the warning about an unsealed working copy shows; whether the comments tool is off by default.
4. Later, when you want other people to install the app: the Apple Developer account.
5. Later: your reading of the citation pages.
