# Second look — round 18, batch D (FR-771, R708), `t18-d-zotero` 44a1a8d..6e3949d

## Verdict: READY

## Earlier findings
| Finding | State | How I know |
|---|---|---|
| I1: the dry run ignored the lock | **Closed** | Probe P2, unchanged, held the listing: aborted at the lock, 0 requests after it, answer 423 `PROJECT_LOCKED` with the existing reason "The project is locked. Unlock it, then try again." Probe P5, unchanged, asked after the lock: 423, 0 requests. Mutation: with `scan(AbortSignal.any([ac.signal, lockStop]))` back to `ac.signal`, the in-flight test fails. |
| I2: one project's lock ended the other links of a "Sync now" | **Closed** | Probe P3, unchanged: `group:7` is `finished` (its source stored) and `user:42` is `stopped`/`project-locked`. Mutation: with the old `break` restored, both two-link tests fail; the stop-by-the-person guard still passes. |
| Minor 1: the plain-project guard | Closed | It now asserts 200 `{ unlocked: false }`. |
| Minor 2: the added checks | Closed | The redundant check in `accountCall` was removed; the checks in `refusedFor` and the "unchanged since" question each have a test. The implementer reports mutating each; I did not repeat those mutations. |
| P1 (retry on a timer), P4 (lock twice, then unlock at once; the resume) | No regression | Re-run unchanged; both pass. |

## (a) The check after the scan (`packages/library/src/import/bulk/run.ts:2916`)
- **Where it acts.** The scan is over and no request is in the air. The lock lands during `anyImportedBefore` or `spaceOfScan`.
  - `anyImportedBefore` reads the project's journals, so a lock there throws `ProjectLockedError`. The catch at `:2918` turns that into the refusal already.
  - `spaceOfScan` (`preflightLink`, `freeRoom`) reads nothing sealed, so a lock there does not throw. Only `:2916` stops the summary.
- **Can it matter?** Yes, in that narrow window. Without the check, a locked project's preview would go to the screen. The preview holds item counts, types, notes and the Zotero keys of unreadable items. It holds no titles, and it would be the answer to a request made before the lock.
- After the check, a Zotero Web dry run makes no work folder (`made` stays false), so the `finally` does not await. The window closes at the check.
- **Is a test owed?** No, I would not ask for one. The window cannot be held with the fake without a new seam inside `spaceOfScan`, and the check is one line that matches the rule. Leave it and note it untested (Minor 1 below).

## (b) Sentences, and the renamed library test
- Every line shown already exists, word for word:
  - `zoteroSyncStatusLine` (`packages/shared/src/api/zotero-sync.ts:378`, "Stopped syncing with Zotero {at}: …") and `:380`.
  - The reason "The project is locked. Unlock it to sync." (`:217`).
  - `leftBehind` (`:320`): "Nothing here was changed." when there is no batch.
  - The dry run's refusal is `preflight`'s own sentence, now held in the constant `LOCKED_REFUSAL`.
  - No file in `packages/shared` or `packages/ui` changed.
- **The test rename is justified by R708 alone.** The old test, "startBatch refused because the project was locked meanwhile", really locks during the key question (its own `serve` hook). Since FR-771 that question is cut, so R708's "`stopped` / `project-locked` wherever the lock landed" is what decides it.
  - The real `startBatch` case is now a separate new test: the lock lands in `getProject` after the key answer, and only `/keys/current` and `/users/42/groups` are asked.
  - Nothing else was loosened.
  - A lock before the start (step 1) is still a refusal, `failed`.

## (c) The scheduler's pass (R276 a) — for your ruling
- **How the scheduler runs links.** It starts one link per `holder.start([link])` (`routes/zotero-sync.ts:335`). After a `stopped` record, `passOnce` returns (`zotero-sync-scheduler.ts:197`). `arm()` then sets the next tick `ZOTERO_SYNC_TICK_MS` = **60 s** after the pass has ended.
- **When the other links run.** At that next tick, not at their own next interval. Their `dueAt` depends on their own last record, the steady floor and back-off. The hold of a full interval applies only to `stopped-by-you` (R278). The locked link itself is then "held" by its obstacle.
- **Is the delay recorded?** No. Nothing records that they were put off, and nothing needs to: no run was refused, and `nextRunAt` stays correct.
- **What changed in this round.** Before R708, a lock during the key question ended `failed`, and the pass went on. Under R708 (b) it ends `stopped`, so the 60-second wait now follows a lock wherever it lands. Before, it followed only a lock during the batch.
- **Consistency.** R276 a rules this delay explicitly; it is a delay, not a loss. It differs in form from I2's rule, but not in effect: under I2 the other links of a "Sync now" would never run, while here they run a minute later.
- **Recommendation:** keep it, as R276 a rules (option a). If you want one rule in both places, it is a one-line change, `ended?.outcome === "stopped" && ended.reason !== "project-locked"`, plus an update to the S9 test. It is not needed for the house rule.

## The other questions
- **A stop by the person during a "Sync now" of several links** still ends the whole run. `stop()` aborts `cur.ac`, and the loop breaks at its top. The new guard test shows that B is not run.
- **A close of the library during it** also ends the whole run. `stop("library-closed")` aborts the same `cur.ac`, and `state.session !== s` is checked too. `zotero-sync-routes.test.ts` (43, the close test included) passes.
- **When a lock and a stop come together**, the person's stop wins (`isAbort(err, o.signal)` / `o.signal.aborted` are checked first). The loop breaks either way.
- **Nothing identifying kept on the new dry-run path.** The summary, the adapter (the key is inside `ZoteroApi`) and the dedupe are local to the request and dropped with the refusal. The one thing kept is `rememberScan`'s entry (`space.ts:126`), written inside `spaceOfScan` before the check at `:2916`. For Zotero Web its key is projectId, `zotero-web`, `user:42` and empty approvals, with byte totals. That is not identifying (Minor 2 for the wider point).

## New findings
**Critical / Important:** none.

**Minor (2)**
1. `run.ts:2916`: the check after the scan has no test, and removing it fails none (see (a)). Accept it, with the comment stating that it is untested.
2. Older than this round, and outside FR-771: `lastScans` (`packages/library/src/import/bulk/space.ts:120`) is never purged at a lock. Its keys hold `approvalsKey`, the approved folder and FILE paths of a folder or Bulk Import dry run (`:116–117`). After a lock they stay reachable until 64 newer scans push them out. For the Zotero path the key is not identifying. Smallest fix: a `lockPurges` entry that deletes the project's keys from `lastScans` (as `watch-register.ts:182` does). I suggest it goes on the list rather than into this batch.

## Runs (single files, `nice -n 10`)
| Package | File | Result |
|---|---|---|
| service | lock-during-zotero | 15/15 |
| service | zotero-sync-routes | 43/43 |
| service | zotero-sync-scheduler | 43/43 |
| library | zotero-sync | 78/78 |
| service | probes P1–P5 (removed afterwards) | 5/5 |

`git status --short` is empty.

## Could not check
- The real Zotero service, and a real Mac.
- The window at `:2916` (no seam).
- Memory was checked by reading the code, not with a heap snapshot.
