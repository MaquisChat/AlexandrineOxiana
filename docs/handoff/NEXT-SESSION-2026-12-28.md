# Handoff, 28 December 2026 (paused by the owner, usage spent)

Written 14:45 UTC (08:45 US Central). Nothing is running. Everything named here is pushed.

## Prompt for the next session

```text
You are the single coordinating agent for MaquisChat/AlexandrineOxiana ("Alexandrine Oxiana"). The owner paused the work on 28 December 2026 at 08:40 US Central because the week's usage was spent. Carry on from there.

BEFORE ANYTHING ELSE: check for an owner hold, a usage warning, an unresolved permission refusal, or another active coordinator. If another session is working, stop quietly. A scheduled message is not the owner's return and not an approval.

READ FIRST, on branch `work`: CLAUDE.md, docs/handoff/NEXT-SESSION-2026-12-28.md (this file), docs/handoff/PROCESS.md, the newest update in docs/handoff/HANDOVER-2026-12-15.md, R1182 and R1183 at the end of docs/handoff/LEDGER.md, and G22 and G23 in docs/review/open-decisions-2026-12-25.md.

THEN, in this order:
1. Read GitHub's run 52302935205 of `717e0f845` (head of `wip/r1166-join`), and write its result into the addendum of R1183. If only the bulk-import speed test failed (limit 120 s), run the job again: that is the drive, not a repair (FR-1245).
2. Carry on batch 85 from the table below. Do not rebuild what is built.
3. Join what is ready into `wip/r1166-join`, run the full verification alone, push, read GitHub's run, write the records as R1184.
4. Put the owner's open questions to them together, your recommendation first.

RULES THE OWNER SET
- Development branches only. No change to `main`, no pull request, no release, no message to others, no research data sent anywhere. The `claude/eager-sagan-ndp8ku*` branches are frozen. No git stash.
- No new on-screen word without the owner's approval of that word and place. A repair that makes an existing sentence, count or value show, stop showing or differ in a new case goes to the owner; build only the test that shows the fault. Listed repairs that change no word are free (R1089, R1168 (5)); FR-900 is excluded.
- Tests first. Two adversarial reviewers for data loss, privacy, encryption, keys, the lock, the audit log or policy; one otherwise; a second look after repairs. Three test runs at once; the full verification alone.
- On a usage warning: stop at once, start nothing new, leave the files true, tell the owner, wait. Never work around a permission refusal.
- Plain words, US Central time, multiple choice with the recommendation first. Quiet about routine progress. The owner's e-mail address is private.
- Never treat a question as answered because time has passed. G7 and G13 are unanswered; do not nag about G7.
- Commit trailers come from your own session's instructions, never from an older commit.
```

## Where things stand

- **Joined line:** `wip/r1166-join` at `717e0f845`. It is R1182, R1183 and two test-only branches.
  - `d4c46ba6e` (R1182 with the sound route) passed on GitHub as a whole.
  - `80ccc251e` had the full verification on the coordinator's machine: one unit test failed, a test weakness, repaired in `75ef78314`. Two repairs were taken out afterwards (`ef47dd5e3`). The whole verification has not been run on that machine since.
  - `ef47dd5e3` on GitHub: all 22,724 unit tests passed; the bulk-import speed test failed twice, by 3.9 s and 0.3 s. That stopped the job, so its browser scenarios did not run.
  - `75ef78314` (run 52295361382) was still in progress and `717e0f845` (run 52302935205) still queued at the pause. **Neither is confirmed.**
- **Records:** `work`. The last ruling is R1183; next ruling R1184, next list number FR-1247.

## Batch 85: 36 finds of the second scout

It stopped when the usage limit was reached. All branches start at `717e0f845`; **none is joined and none is finished.** Plans (`s<n>.md`), the builders' reports (`reports.md`) and all 37 finds (`finds.md`) are in [briefs/batch85](briefs/batch85/finds.md).

| Step | Branch `wip/…` | State | Next |
| --- | --- | --- | --- |
| s1 FR-056 | `fr056-anchors-race` (`40fe4d1ed`) | product change in `audit-store.ts` and tests; builder cut off, no report; last commit is unfinished tests | finish, then two reviewers |
| s2 FR-1225 (6) | `fr1225-captured-recording` | tests only; **confirms the fault** (below) | two reviewers |
| s4 FR-1222 (7) | `fr1222-run-finally` | built (`worker-client.ts`) | two reviewers |
| s6 FR-1219 (4) | `fr1219-removals-register` (`ea8a66f12`) | unfinished tests only | finish, then two reviewers |
| s8 FR-1246 (2) | `fr1246-first-list` | built, tests only | two reviewers |
| s11 FR-892 | `fr892-queue-item-cut` (`4551233ec`) | unfinished tests only | finish, then two reviewers |
| s14 FR-1190 (5) | `fr1190-restore-annotations` | built, tests only | two reviewers |
| s16 FR-1239 (2) | `fr1239-index-locked-row` | built, tests only | two reviewers |
| s18 FR-820 (5) | `fr820-schedules-read-tests` | built, tests only | one reviewer |
| s21 FR-993 | `fr993-memory-guard-tests` | built, tests only | one reviewer |
| s25 FR-1224 (2) | `fr1224-service-tests` | built, tests only | one reviewer |
| s28 FR-687 | `fr687-onsend-test` | built, tests only | one reviewer |
| s30 FR-1109 | `fr1109-late-banner-test` | built, tests only, review READY with one minor finding | look at the finding, then join |
| s33 FR-1207 (6) | `fr1207-carry-over` (`36b8da783`) | product change in `move.ts` and `approved-folders.ts`, committed; builder cut off, no report | check, then two reviewers |

Not started, 22 steps: s3, s5, s7, s9, s10, s12, s13, s15, s17, s19, s20, s22, s23, s24, s26, s27, s29, s31, s32, s34, s35, s36. They are in `finds.md` under their step numbers.

**FR-1225 (6), confirmed by the builder's run, not yet reviewed:** in a project that hides places and is not encrypted, a saved link stores the downloaded file with its place still in it: a sound recording or a film with a route, a recording with a position of its own, and a preview picture. Shown with made-up files and a stand-in downloader; whether real downloads carry a place was not checked. The repair needs the owner: refuse the post, or keep it without that file. `s2.md` lists eight points to settle. **It has no heading in the decisions file yet: add it (G24) and mark FR-1225.**

## Waiting for the owner

- Built, pushed and held: `wip/fr1187-empty-section` (G23 (7), also needs its second reviewer), `wip/fr1202-follow-up-retry` (G23 (4)), `wip/fr814-file-lock-clock` (G22 (4), recommendation no), `wip/fr1200-where-now-unreadable` (G22 (1), not ready).
- 75 headings in the [decisions file](../review/open-decisions-2026-12-25.md), the newest G22 (eleven points) and G23 (eleven points); FR-1225 (6) comes to them.
- A try by hand of a long wait on macOS 15 (FR-1071).
- Whether only some projects were ever moved out of a library that matters.

## Small things owed

- Nine list entries still read "not built" although the code has the repair (the end of `finds.md`).
- FR-485 (a dependency change) and FR-708 (the shape of GitHub's test job) were set aside as larger than a repair.
- The coordinator's verification scripts and the queue command for tests lived on the old machine only. A new machine needs its own; R1183 (6) names the parts of the full verification.
