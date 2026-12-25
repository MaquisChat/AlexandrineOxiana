# Where the whole project stands, and when the rest may come

*Written 8 December 2026, 10:30 pm US Central, at the owner's request. All times are US Central.*

*Updated 11:35 pm Central the same evening: the Microsoft-report fix is closed; build request 29 moves from about 8 am to about 5 am Wednesday.*

*Updated 10:50 pm Central the same evening: the two second looks are back; build request 29 moves from about 6 am to about 8 am Wednesday.*

*Updated 14 December 2026, US Central. The three Capture stages have reached development milestones. The estimates below reflect that progress and the checks still due on your Mac.*

**How to read the dates.** These are working estimates based on the recent pace and the November scope. They depend on continued working time, timely approvals, and passing GitHub and Mac checks. Calendar windows show when work could land. Durations show how long the work could take once it starts. The later phases still need detailed plans. [Phase 2 scope](../superpowers/specs/2026-11-25-phase-2-capture-and-media-scope.md)

Signs: ✅ done · 🔄 in work now · ⬜ not started · ⏸ waits for the owner

## 1. Phase 1: the core app on the Mac

- ✅ Library, projects, encryption and lock, rules (governance), audit log, backups (bringing one back has no screen or command yet; corrected 24 December)
- ✅ Adding files, the Zotero import, citations in five styles, search
- ✅ Capture screen (links, profiles, whole channels), transcription on the Mac, transcript viewer, verification badges
- ✅ Browser extension and its pairing
- ✅ The Mac app, built by GitHub, with an automatic smoke test
- ✅ PDF reader with highlights and notes
- ✅ Zotero sync, watched folders, "Find and acquire" (all slices)
- ✅ The final review, the rough-edges round and the known-gaps round; `main` moved twice (18 and 23 November)
- ⏸ A signed download for other Macs needs your Apple Developer account. Timing depends on account access and verification.
- ⏸ Corrections to the five citation styles: waits for your reading of the citation pages. Size unknown until then; probably 1 to 2 days.
- ⏸ Moving `main` to the newest checked build waits for the outstanding hands-on results and your explicit approval.
- ⬜ Area highlights in the PDF reader (optional): 1 to 2 days, not scheduled.

## 2. Safety rounds (Builds 23–30)

- ✅ Builds 23 to 27: dates and time zones, the lock against a second computer, unsealed content in the temporary folder, and more
- ✅ Build 28: everything it held is in build 29, which is confirmed green (below); build 28's own runs no longer need looking at.
- Round 29:
  - ✅ The transcription helper (stage 1) and "Hide from this list"
  - ✅ The fix that stops the voice filter's library reporting to Microsoft: closed at 11:35 pm Central on Tuesday 8 December, after my own check of its second fix round (the fault was in the build's check tool, not in the app).
  - ✅ **Build request 29** passed at 11:20 am Central on 9 December. It includes the helper, "Hide from this list", and the Microsoft fix. The hands-on cards were rehearsed in the running app. Any outstanding results are still requested. [Build 29 checks](test-build-29.md)
  - ✅ Stage 2 (each transcription in its own process): closed at 11:02 pm Central on Tuesday 8 December, after my own check of its last small fix round.
  - ✅ Stages 3 to 5 (the lock waits until a transcription has really stopped; leftover copies erased safely): **stage 3 is closed** (4:20 am Central, Wednesday 9 December, after my own check: eight faults planted on purpose, each caught by the tests); **stage 4 is closed** (5:26 am Central, Wednesday 9 December, after my own check: five faults planted on purpose, each caught by the tests); **stage 5 is closed** (8:08 am Central, Wednesday 9 December): its independent review found a real fault in the new clean-up code (it could have emptied another folder through a link) before it reached any build; it was mended, a second independent look found the mend sound, and my own check planted nine faults on purpose, each caught by the tests. **All three stages are closed**, a day ahead of the estimate.
  - ✅ The automated Mac check in Build 30 showed that it could overwrite and erase the test working copy. [Build 30 Mac results](test-build-30.md)
  - ✅ Two smaller privacy switches (the speech model's library and one download tool may not ask an outside host by themselves): **closed** (2:48 pm Central, Wednesday 9 December). The independent second look found everything built as decided and nothing that must change; three small points for later are on the list (FR-894).
  - ✅ **Build request 30** passed its automated GitHub and Mac checks. It includes the safety round's stages 2 to 5 and the two privacy switches. Your Check A remains incomplete after the transcript and retry problem you reported. Check B and the separate physical check of the external-drive preview are still open. [CI #438 run](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744327) · [Desktop (macOS) #43](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243) · [Build 30 checks](test-build-30.md)
  - ✅ **Search-index fix (FR-893):** a rebuild that overlapped edits could leave new files missing, deleted files still listed or old titles still searchable. The fix passed its independent reviews and GitHub's move, backup and search-index checks. It is saved for the build after 30. If changes interrupt all three rebuild passes, new changes may stay missing from search until you reopen the library or run a manual rebuild. [GitHub checks](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48431481691/job/148758960955)
  - 🔄 The two approved transcript viewer repairs passed local and GitHub verification on the development build and the separate external-drive preview. The preview repair for reporting a drive that becomes inaccessible during installation (FR-908) passed independent review and 210 local worker checks. All CI jobs passed for the storage diagnostic in #508. Desktop failed for the repair in #510 when the launch check flagged the Linux virtual display. CI #510 also failed on the test corrected by the FR-899 preview backport. All CI jobs passed for the backport in #512, including Desktop and Linux launch checks. FR-909 did not recur there. The cause of the original failure remains unconfirmed, and the launch test is unchanged. The hands-on Mac checks and the cause of the short transcript you saw remain open. Remaining review items have no current finish date. [Current handover](../handoff/HANDOVER-2026-12-15.md) · [CI #508](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/49455385942) · [CI #510](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/49456406681) · [CI #512 Desktop](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/49461266344/job/152258684267) · [Review list](final-review/final-review-list.md)
  - ⬜ The governance work on destroying derived text, editing kept transcripts, and a default legal basis for files you add remains on the review list. [Your December answers](owner-answers-2026-12-08.md) · [Review list](final-review/final-review-list.md)

## 3. Phase 2, first part: "capture more, and on a schedule"

- 🔄 **Stage 1 — Scheduled profile checks.** Weekly capture, the rules warning, pause, and removal passed a browser rehearsal. GitHub verified the development build on **10 December**. A Mac test build is still due. [CI #477](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48503633095)
- 🔄 **Stage 2 — Search saved pages and comments.** The browser checks passed late on **11 December**. The feature was included in a Mac development preview on **12 December**. Hands-on Mac checks and the live Instagram caption check are open. The label for adding previously saved comments to search and the revised explanation of which comments are searchable (N19) still need your approval. [Stage 2 verification](../handoff/LEDGER.md#r1048--stage-2-task-8-local-scenarios-and-internal-checks-draft-12-december-2026-utc) · [Mac development preview](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48966036722)
- 🔄 **Stage 3 — Paste a web address.** The final planned development task passed browser checks and two Linux rehearsals on **14 December**. Two more Linux rehearsals on **15 December UTC** checked **Download the browser** in Capture. With the archive withheld, capture stayed unavailable. With a cached archive, the app installed the browser and saved a test article after Save. Live sites, live download, TLS, quitting the desktop app during capture and the full Mac check are still due. The earlier Mac preview covered a fixed-page trial. [Stage 3 verification](../handoff/LEDGER.md#r1072--stage-3-task-8-browser-checks-and-linux-rehearsals-14-december-2026-utc) · [Browser offer rehearsals](../handoff/LEDGER.md#r1078--phase-2-picture-comment-checks-and-browser-offer-rehearsals-15-december-2026-utc)
- 🔄 **Instagram stories and comments on picture posts.** Synthetic checks passed for saving linked comments and replies in an encrypted project, searching eligible comments and blocking access when locked. Live picture-post comment capture remains unverified. The offline rules and repository work passed independent review. All 112 focused approval checks passed. The reviewed service and client are on their development branch and passed targeted shutdown checks for queued approval changes and four synthetic client-to-service checks. The coordinator passed 473 of 478 selected checks and all nine package typechecks. The other five hit the same backup restriction on both revisions in the hosted environment. Both independent reviews passed. The setting starts off and enabling it requires its own recorded reason and an identified approver. The dedicated Governance setting passed offline review and is available on the development branch. All 457 focused tests and one Chromium end-to-end check passed. CI #515 completed successfully. The scope check, test (3.13) and Desktop passed. The worker bundle was skipped. The review fixes check the saved rules behind each approval reply, keep drafts editable after a validation error, and clear staged edits when the app sees access change. The setting also waits until the app knows which library is open. The picker now checks the project list for the open library and reads fresh rules before accepting approval. A synthetic check of a library switch the app has yet to detect remains due before any live work. Next are offline checks for normalizing and reading saved comments and replies using invented examples. Instaloader with replies is the selected approach for later collection. All jobs passed in CI #508, #511, #512 (external-drive preview) and #514. The 10,000-record bulk import recorded 57,035 ms and 367 MB peak in #508, 56,793 ms and 381 MB in #511, 59,767 ms and 368 MB in #512, and 58,307 ms and 374 MB in #514. In #513, Desktop and scale passed (91,854 ms and 367 MB). Test (3.13) was cancelled during E2E after about 100 minutes 16 seconds elapsed, against the 100-minute job limit. The cause beyond the timing remains unconfirmed. The green T1c run #514 supersedes #513 for continued development. The #509 bulk import missed the two-minute limit twice. Your choices on editing in older versions and its notice, the recovery explanation, and the save-first hint are still open. Picture-post comment capture stays off. No live data was used and no build or release was made. The working target is around **22 December**. The stories trial on your Mac still needs to establish what the person who posted sees in their viewer list. [Your decisions](owner-answers-2026-12-08.md#h-supplement--15-december-2026-utc) · [Setting plan](../superpowers/plans/2026-12-15-picture-comment-governance.md) · [CI #515](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/49568234806) · [CI #511](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/49458981618) · [CI #513](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/49462043469) · [CI #509 scale check](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/49455711605/job/152240061665) · [CI #514](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/49465744358) · [CI #508 test log](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/49455385942/job/152238996463) · [CI #512](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/49461266344) · [Instagram design and Mac trial](../superpowers/specs/2026-12-03-instagram-stories-comments-design.md#6-what-only-you-can-check-on-the-mac)

**The earliest window for another Mac test candidate is 16–18 December**, if full verification passes and the required approvals are in place. The Capture checks need to be rehearsed before the hands-on instructions can be shared. **22–24 December** remains the working target for this first Capture slice, assuming the remaining approvals and Mac checks, including Instagram, are completed in time. No release is scheduled. [Current handover](../handoff/HANDOVER-2026-12-15.md)

## 4. The rest of Phase 2

- ⬜ Scheduled checks while the app is closed, targeted for **early January** after design approval.
- ⬜ Many languages (translation, speakers, the editor side by side, search across languages): 2 to 3 weeks. **Mid to late January.**
- ⬜ Finding new material (research watches and the Research Inbox): 2 to 3 weeks. **First half of February.**
- ⬜ Research agents: 1 to 2 weeks, after a decision about outside services. **Late February.**
- ⬜ Whole-site archive: 1 to 2 weeks, after one open question about replay. **March.**
- ⬜ Official platform interfaces (YouTube, Meta, TikTok): 3 to 5 days each, only where you hold the approval.

**March 2027 is the working target for completing Phase 2.** It depends on design decisions, Mac checks, and access approval for any official platform interfaces included in the work. [Phase 2 scope](../superpowers/specs/2026-11-25-phase-2-capture-and-media-scope.md)

**Early private web access is a proposal awaiting your priority and design decisions.** The current schedule follows the existing phase order. The estimates below start after design approval.

- Path A provides private, read-only browsing and search of selected captured pages, text, and transcripts for one owner. The Mac remains the sole writer, and local-only material stays on the Mac. Estimate **6–8 calendar weeks**.

- Path B adds permitted browser media playback. Estimate 8–12 weeks.

- Path C adds true two-way browser edits and conflict handling. Estimate 3–4 months.

- All paths need upfront decisions about hosting and key handling, data residency, and revocation and deletion.

The offline examples are ready to discuss. Connected browsing also needs your approval. [Private web proposal](private-web-proposal-2026-12-14.md)

## 5. Later phases

These phases are planned in sequence. Their calendar windows overlap because the start of each depends on when the previous phase finishes.

- ⬜ **Phase 3 — Annotation and coding.** Estimated finish in April–May 2027, with 4–6 weeks for highlights beyond PDF, the codebook, coding, memos, and REFI-QDA exchange.
- ⬜ **Phase 4 — Writing integrations.** Estimated finish in May–June 2027, with 3–5 weeks for the Word add-in, Obsidian plugin, Scrivener, and quote cards.
- ⬜ **Phase 5 — Sync, web, and mobile.** June–September 2027, with 2–3 months for the sync server, web app, and mobile app.
- ⬜ **Phase 6 — Themes, collaborators, analysis, and AI features.** Late 2027 to early 2028, with a provisional duration of 2–4 months.
- ⬜ **Windows app.** 2–3 weeks after the other phases, as you decided.

**The full specification could be complete between September 2027 and February 2028** if scope and pace hold. [Project plan](../PLAN.md#10-after-phase-1-outline-only)

## 6. What waits for you now

1. Build 30 Check A is incomplete and Check B is open. The separate external-drive preview also still needs its physical check. A Linux launch check flagged only its virtual display process after a deliberate startup refusal. The original large-v3 incident remains open. [FR-909](final-review/final-review-list.md#fr-909--linux-launch-check-d-reports-xvfb-after-a-deliberate-service-refusal) [Build 30 checks and your report](test-build-30.md) · [Apple Silicon disk image](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243/artifacts/16354457573)
2. Report any outstanding hands-on results from Builds 28 and 29 using Part 2 of [the Build 29 file](test-build-29.md), which carries forward Build 28's checks. Moving `main` is separate and still requires your explicit approval after the remaining hands-on reports.
3. The saved-comments opt-in label and revised N19 wording await your approval. Two other repairs also await your decisions. One concerns which transcript version the viewer shows when a resumed job finishes, and the other concerns what the Capture screen keeps when switching libraries. [Current handover](../handoff/HANDOVER-2026-12-15.md)
4. Your Apple Developer account is needed for the signed download. The citation pages still await your reading.
