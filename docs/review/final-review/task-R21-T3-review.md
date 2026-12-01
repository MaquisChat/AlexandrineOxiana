# R21 T3 review: the notice says when the library's folder or the service stops answering (FR-786)

Worktree `.claude/worktrees/agent-aec5814627adb9fd4`, branch `r21-t3-folder-notice`, range 7a7125e..74c5fd0. Reviewer did not build it.

## Verdict: READY

No Critical and no Important finding in T3's code. The ruling 11 answer below is a fact the coordinator needs: the threshold is about 57 s, not 80 s.

## Findings

### Critical
None.

### Important
None.

### Minor
1. **The report's claim "after a start or a refusal, two open-limit no-answers (about 42 s) are not yet a minute" is false when the refusals lasted 18 s or more.**
   - Where: `SourceWaitNotice.tsx:236-241`. A refusal resets the count but not `lastHeard`.
   - What happens: after a minute of refusals, L2 comes at the second no-answer, about 42 s after the service starts accepting connections without answering.
   - How I know: a probe ran 3 refusals, then moved the injected clock on a minute, then ran 2 hangs. The region read L2 after attempt 5.
   - Judgement: the sentence is still literally true (nothing has answered for more than a minute), and the behaviour fits ruling 4 as written.
   - Smallest fix: correct the report. Add `heard()` to the refused branch only if the coordinator wants "a minute of no answer once the service is listening".
2. **The "ended" variant of "a stream %s clears everything … starts the count again" cannot fail on the count.**
   - Where: `SourceWaitNotice.test.tsx:772`.
   - What happens: the ending stream opened, so `onOpen` updates `lastHeard` after the clock jump. The next no-answer then finds less than `streamQuietMs` of silence whatever the count is.
   - How I know: mutation M3 (`noAnswers = 0` dropped from the refused/ended branch) failed only the "refused" variant; "ended" passed.
   - Smallest fix: in the ended variant, move the clock after attempt 2 (or give it two hangs after the end and move the clock between them).
3. **The new L2 tests run on real timers with sub-second limits.**
   - Where: `SourceWaitNotice.test.tsx:736`, `waitFor(() => expect(ev.attempts()).toBe(2), { timeout: 3000 })`. Attempt 2 is open for only 1000 ms, so a poll that misses that window (under heavy load) sees 3 and times out.
   - This is the same pattern as round 20's quiet-limit test, which is why it is not rated higher.
   - Smallest fix: a larger `streamOpenMs` there, or assert on `regionHistory()` instead of the exact attempt number.
4. **`if (opened) lastHeard = Math.max(lastHeard, clock() - streamQuietMs)` never changes an outcome.**
   - Where: `SourceWaitNotice.tsx:233`.
   - At a quiet-limit give-up the true last piece was `streamQuietMs` ago, so `now − lastHeard ≥ streamQuietMs` gives the same answer with or without the line. Later decisions are at least 22 s further on and hold either way.
   - It is harmless, but no test can tell it is there. Fix: none needed; or drop it and say why in the comment.
5. **N3 can be lost unseen under L1.**
   - What happens: if the stop of a wait is confirmed (N3) while L1 shows, and the person leaves the screen before the folder answers, they never see N3 (round 20 clears N3 on leaving the screen).
   - What is not lost: a failed-stop sentence is kept underneath and comes back with N1 (probe and reading, `:326`); N3 comes back when L1 goes on the same screen (probe).
   - Accepted by the plan's order; recorded only.

Observations, not findings:
- A malformed `libraryFolder` (`"yes"`, `{}`, `{ lockWaiting: "yes" }`, `[]`, `5`) clears L1, so it is read as "answered". This matches `sourceWaitOf`.
- A stream dropped by the service (R99) or ended empties L1 for the 2 s pause, and the next `library.state` brings it back. It is announced again then.

## L2 walk-through (real constants: open 20 s, quiet 60 s, pause 2 s, keep-alive 25 s)

The first four rows and "frozen 3 min then back" were run as a probe scaled 1:100, on the component's real `performance.now`, with an MSW service that freezes (no keep-alive, new streams held until it thaws). The remaining rows were worked out from the code; three of them have the short-limit probes named in the row.

| Case | What the region says, and when | L2 goes |
|---|---|---|
| Healthy, 5 min | L1 (if set) throughout; never L2 | n/a |
| One hitch of 30 s while open | No give-up (the gap is at most 25 + 30 < 60). Region unchanged | n/a |
| Hitch of 30 s during an opening | No-answer 1 at 20 s (round 20's notice cleared, L1 stays). Attempt 2 opens when the hitch ends and its frame resets the count | never shown |
| Frozen for good (probe) | No-answer 1 at last-heard + 60 (L1 stays, N1 cleared); **L2 at ≈ last-heard + 82** (probe: 79 s after the freeze, which began about 3 s after the last piece heard) | stays until a stream opens |
| Frozen 3 min, then back (probe) | L2 at ≈ 79 s; it goes 3 s after the thaw (probe: back at 181 s, L1 again at 183–184 s). At most 22 s plus the time to open | at the first frame of the next opened stream |
| Page started, service refused, then up | Region empty, count 0. The first opened stream's frame says what holds | n/a |
| Refused for a minute or more, then accepting but not answering (probe) | Count 1 at 20 s, **L2 at 42 s** (Minor 1) | at the first frame |
| Opens, then sends nothing at all (probe) | No-answer at open + 60 (heard at open). If it was the second in a row: L2, with exactly 60 s of silence. True | at the first frame |
| Refused → unanswered → refused | Cleared → count 1 (L1 stays if it was there; no L2) → cleared, count 0, L1 cleared | never shown |

- **Is "has not answered for more than a minute" true whenever L2 shows?** Yes. At an open-limit no-answer, L2 needs `now − lastHeard ≥ 60 s` (`:235`). At a quiet-limit no-answer, the last piece was 60 s before. Every frame and every open updates `lastHeard`; only keep-alives are not handed over, and the quiet limit's reconstruction covers them.
- **Is there a path where L2 shows and the next stream's first frame does not take it away?** No. `onEvent` clears `silent` before looking at the data (`:186-189`), so any parsed frame clears it. A refused or ended stream clears it too (`:236-241`). The service always sends `library.state` first (`svc/routes/libraries.ts:666`). Effect re-runs keep `silent` until the next frame, which is correct.
- **What a reader should know:** L2 is decided only at a no-answer, so it can appear up to about 2 s after the service has resumed (probe: busy 57 s, L2 at 105 s, gone at 108 s). It can then stay up to one more attempt cycle (≤ 22 s plus the time to open).

## Ruling 11: can the service's own work hold its thread long enough to bring L2 when nothing is wrong?

**The threshold is about 57 s, not 80 s.** With an open stream, L2 needs no headers by last-piece + 82 s. If the thread blocks just before a keep-alive is due (25 s after the last piece), a block of about 57 s is enough. If it blocks just after one, about 82 s is needed.

Probe, scaled 1:100, freeze phased against the keep-alive:

| Block | When it started | L2? |
|---|---|---|
| 55 s | just before a keep-alive | no |
| 57 s | just before a keep-alive | yes, about 3 s |
| 60 s | just before a keep-alive | yes, about 2 s |
| 70 s | just after a keep-alive | no |
| 85 s | just after a keep-alive | yes, about 5 s |

Also, `GET /events` awaits `projectWarnings` before its headers (`svc/routes/libraries.ts:659`). After a block, that read lowers the threshold further.

**Candidates looked at: none found that plausibly runs 57 s without yielding.**
- **Index rebuild** (`packages/library/src/index/rebuild.ts:296-322`): it yields at every source (`await job()`, async `readSource` / `readExtractedText`).
  - The sync parts are one `indexSource` transaction per source (`index/db.ts:403-420`, bounded by `MAX_TEXT_CHARS`).
  - Also sync: the carried-rows loop (`rebuild.ts:323-328`), sub-second at library sizes.
  - Migrations (`index/db.ts:104-114`) hold no heavy statement (0001–0003).
- **Backup** (`packages/library/src/export/backup.ts`): the zip is streamed through yazl (`:866-923`); hashing is per chunk from a read stream (`:619-622`). It is async throughout.
- **Export** (`packages/library/src/export/project-export.ts`): async throughout (no `*Sync`, no sync zip).
- **scrypt** (`crypto/keys.ts:86`): async (callback form).
- **Not measured, but bounded:**
  - pdf.js runs without a worker in the service process (`extract/pdf.ts:17, :40`; first 3 pages only). One pathological page's content stream is parsed synchronously between awaits.
  - `settleCopy` (`import/sqlite-copy.ts:143-151`) opens a copied Zotero database synchronously (WAL replay), bounded by `maxBytes`.
  - `purgeProject` and `indexProjectEntities` are single transactions (`index/db.ts:451-525`). Seconds at most at expected sizes.
- **The real long sync blocks** are those the plan names: a sync write stuck on the silent disk (marker, `appendDurable`, better-sqlite3). There L2 is the intended result.

## Checked and holding

- **Between the two no-answers** (`:228-235`): round 20's notice is cleared (`show(undefined)`, `:228`) and `folder` is untouched, so L1 stays. Proved by both variants of "amended" and by my strict-mode probe.
- **Refused or ended** (`:236-241`): the wait, L1, L2 and the count are all cleared. Mutation M3 is caught by the "refused" variant.
- **Frames:**
  - a frame with only `libraryFolder` leaves the wait, and one with only `wait` leaves the folder (`:200-201`; mutation M4 is caught);
  - `{ wait: null, ended: "given-up" }` still gives N3 (probe, including under L1 and back);
  - `library.state` without `libraryFolder` clears L1 (`:193`);
  - `open: false` with `libraryFolder` keeps L1, and without it clears L1 (test).
  - The service always sends `wait: null`, never omits the key (`svc/state.ts:1192, :1561`), so "a frame without `wait` leaves it" loses nothing.
- **The sentences** match section 2 character for character: a script compared them (L1 319, lock 124, L2 476 characters; no non-ASCII, the plan has straight apostrophes). There is one `" "` between L1 and the lock sentence. Each lives once (grep finds them nowhere else).
- **Focus:**
  - "Stop waiting" focused, then L1 replaces it: focus moved to the next focusable after the notice ("Back to library"), by `document.activeElement` (probe).
  - L1 appearing does not move focus (tests over 3 screens and App).
- **Live region:**
  - six identical `library.state` / `libraryFolder` frames while L1 shows cause 0 DOM mutations in the region (probe), so it is announced once;
  - tokens only (same `ao-banner--warn` class, no CSS changed);
  - `lint:colours` ok and `lint:css` clean.
- **React strict mode** (probe): the first, aborted mount does not count. L2 came at attempt 3 (aborted, then a silent stream, then a hang), not earlier; the history was `[L1, L2]`.
- **No existing test changed:** the diff of `SourceWaitNotice.test.tsx` is the import list plus appended tests; `App.test.tsx` is an import plus one appended test.

## Mutations (each applied alone, the file restored with `git checkout --`)

| # | Mutation | Result |
|---|---|---|
| M1 | L2 after one no-answer (`noAnswers >= 1`) | 5 failed: the original "quiet limit (R744 M3)", both "amended", refused, ended |
| M2 | source wait shown over L1 (`folder && !wait`) | `SourceWaitNotice.test.tsx`: 3 failed (L1 and a source wait together; only-libraryFolder frame; open: false). `App.test.tsx`: "L1 shows on the About screen" failed |
| M3 | refused/ended does not reset the count | 1 failed (refused only; the ended variant passed: Minor 2) |
| M4 | a frame without `wait` clears the wait again | 2 failed |
| M5 | a frame does not clear L2 | 3 failed (both amended; not opened within its limit) |

## Runs (each alone, `nice -n 10`)
- `SourceWaitNotice.test.tsx`: 53 passed
- `App.test.tsx`: 18
- `reachability`: 3
- `routes/tools`: 10
- `NewProject.outcome`: 26
- `@ao/ui` and `@ao/shared` typecheck: clean
- `lint:css` clean; `lint:colours` ok
- Probe files `packages/ui/src/components/ReviewProbeT3.test.tsx` and `ReviewProbeT3b.test.tsx` were removed by exact name.
- `git status --short` is empty.

## Not checked
- WebKit (Tauri) fetch streaming: whether `reader.cancel()` at the quiet limit ends the read as jsdom and undici do.
- The monotonic clock and timers across a Mac's sleep.
- What a real screen reader announces.
- How long `projectWarnings` takes after a real block.
- pdf.js per-page timing on a pathological PDF.
- The real frames from T2 (not built yet): T3 is tested against the plan's shapes only.
