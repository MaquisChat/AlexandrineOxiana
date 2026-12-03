# Round 23, batch D2 — review (decision 37 = (c), Ruling R824)

Reviewer: fresh. Worktree `.claude/worktrees/kg-3a`, branch `r23-d-utc`, range `755451f..a7bc58a`, also compared with `4fd348d`.

## Verdict: READY

No Critical or Important findings. 3 Minor findings (below). Every place writes the UTC day or time with " UTC" whatever the computer's zone or the project's zone. The folder date is the bare UTC day. Nothing that must not change has changed. Each place's test goes red when that place alone is switched back to a function that follows a zone.

## Point 1: every place, both clocks

The instant is 2026-12-04T02:00Z, which is 20:00 on 3 December in Chicago. The computer's zone is America/Chicago. It is set as the repository's `tz` in the library tests, and as process `TZ=America/Chicago` for every run below.

How I checked:
- Library: I edited each test table temporarily. The Chicago row's `zone: null` became `"Pacific/Auckland"`, and then `"America/Chicago"`. I added three rows to `date-zone.test.ts`. I ran each file with `-t Chicago` and then restored it.
- UI and CLI: no project zone can reach these places. `git grep timeZone` finds nothing in `Fieldwork.tsx`, `FieldEvidencePopover.tsx` or `VerificationBadge.tsx`. `maintenance.ts` has no zone input.
- UI: I ran the three UI files under `TZ=America/Chicago AO_CLOCK_AT=2026-12-04T02:00:00Z` with the clock shift script. All passed.

| place | no project zone | project America/Chicago | project Pacific/Auckland |
|---|---|---|---|
| `repo/fieldwork.ts:456` "…was withdrawn on …" | 2026-12-04 UTC | 2026-12-04 UTC | 2026-12-04 UTC |
| `Fieldwork.tsx:500` "Withdrawn on …" | 2026-12-04 UTC (UI test, Chicago) | no zone input | no zone input |
| `FieldEvidencePopover.tsx:91` "recorded …" | 2026-12-04 UTC (SourceDetail test, Chicago) | no zone input | no zone input |
| `import/attach.ts:211` "<kind> added …" | 2026-12-04 0200 UTC | same | same |
| `repo/review.ts:791` "free/fetched/library copy …" | 2026-12-04 UTC | same | same |
| `capture/link-capture.ts:400` "platform-metadata …" | 2026-12-04 0200 UTC | same | same |
| `capture/profile-capture.ts:1178` "platform-metadata …" | 2026-12-04 0200 UTC | same | same |
| `capture/browser-capture.ts:166` "page screenshot …" | 2026-12-04 UTC | same | same |
| `import/bulk/run.ts:2697` "pdf added …" (merge) | 2026-12-04 0200 UTC | same | same |
| `import/bulk/review.ts:192` "pdf added …" (review merge) | 2026-12-04 0200 UTC | same | same |
| `repo/sources.ts:396` folder date | 2026-12-04 (bare, no "UTC") | 2026-12-04 | 2026-12-04 |
| `AuditLog.tsx:27,37` "…found altered on …" | 2026-12-04 UTC (by construction; the test pins Kiritimati and Pago Pago) | no zone input | no zone input |
| `apps/cli/src/commands/maintenance.ts:43` | 2026-12-04 UTC (by construction; the CLI test pins Kiritimati and Pago Pago) | no zone input | no zone input |

Callers the implementer might have missed. I ran `git grep` at a7bc58a over product code for `slice(0, 10|16)`, `formatModified(`, `dayIn(`, `split("T")`, `getUTC*` and `toISOString().replace`:
- I found no researcher-visible place from the FR-807 family (a label, a sentence, or the day of an app event) that still writes a bare UTC day.
- The places that remain either follow the project's zone (export, backup, retention, the engine's `localDate`), are internal (the grouping by day in `library-audit.ts`), or are a source's own data (the device date, the issued date).
- Some library places outside the implementer's point-7 scope are listed under Minor 2.

## Point 2: nothing else moved

- `git diff 4fd348d a7bc58a -- apps/library-service/src/routes/fieldwork.ts apps/library-service/src/routes/sources.ts packages/shared/src/api/sources.ts` is empty (0 lines).
- `VerificationBadge.tsx`, `SourceDetail.tsx` and `ReviewQueue.tsx` against 4fd348d: empty.
- `packages/library/src/export`, `retention.ts`, `packages/core/src/governance` and `packages/core/src/citation` against 4fd348d: empty. So "lost on", the export, backup and certificate names, "(restored …)", every date rule and the policy engine, and the "accessed" day are untouched.
- FR-808 is kept:
  - `routes/governance.ts` answers `timeZone: project.timeZone ?? null`.
  - `shared/api/governance.ts` documents it.
  - `ui/api/governance.ts` adds only `GovernanceFile.timeZone`.
  - `GovernanceSettings.tsx` has `protocolToday(projectZone)`.
- No zone plumbing of batch D is left in the consents read, the source record, the props or the stand-ins.
- Only `formatModified` moved from `naming.ts` to `dates.ts`. Its single change, `padStart(4, "0")` on the year (made by D, not D2), alters output only for years before 1000. That is negligible, so it is not a finding.

## Point 3: researcher-visible strings that differ between 4fd348d and a7bc58a

Each string differs only by " UTC" after the day or the time:
1. The stored review reason: "Consent from participant P… (scope: …) was withdrawn on 2026-12-04 UTC[ — why]. Decide whether…"
2. The Fieldwork screen: "Withdrawn on 2026-12-04 UTC".
3. The evidence pop-up: "recorded 2026-12-04 UTC".
4. The Audit log screen: "The audit log was found altered on 2026-12-04 UTC (recorded when the library was opened)." An instant that cannot be read is shown as before, without "UTC".
5. The `ao verify-audit` line: "  the audit log was found altered on 2026-12-04 UTC." The `--json` `alteredAt` field is unchanged (the raw instant).
6. Labels, shown on screens and used in file names:
   - "<kind> added YYYY-MM-DD HHmm UTC" (attach, bulk merge, review merge);
   - "free copy / fetched copy / library copy YYYY-MM-DD UTC";
   - "platform-metadata YYYY-MM-DD HHmm UTC" (link refresh, profile edit);
   - "page screenshot / page snapshot YYYY-MM-DD UTC".

A grep of every added or removed string literal in the product diff from 4fd348d found no other sentence change. The lock changes of batch L add comments only, no sentence.

## Point 4: labels become file names

- **Nothing parses, sorts or matches a label or an original's file name.** I checked product code and `e2e/`. The e2e scenarios read `asset.path` from the API; they never build a name.
- **The "(2)" suffix:** `withCollisionSuffix` adds it after " UTC". The test `attach.test.ts` "two files added in the same UTC minute…" shows this, and it passed.
- **The sanitizer** keeps the word.
- **Length:** with the default templates, a source name has at most 172 bytes (creator 60 + title 100 + date 10 + separators). Probe:
  - I used `sourceFolderName` with a creator of 200 "é" and a title of 200 "漢", the label "html-snapshot added 2026-12-04 0200 UTC" and the extension "webarchive".
  - The file name is 225 bytes and still ends in "UTC.webarchive".
  - So the cut cannot fall inside the date or the word with the shipped templates.
- **Mixed folders:** old names without "UTC" and new names with it cannot collide.
- **Old labels:** there is no migration or rename path. Nothing rewrites a stored label.

## Point 5: an instant that cannot be read

Every other caller is fed a value that cannot be unreadable:
- **The withdrawal day (library):** `tx.at`, the change's own instant.
- **The withdrawal day (UI):** `c.withdrawn.at` comes from `project.json`. `parseProjectJson` (`repo/state.ts:92`) validates it with `ConsentRecord`, whose `Timestamp` is `z.string().datetime()`.
  - A zod probe rejects `2026-13-45…`, `2026-02-30…`, `…T24:00…` and `…:60Z`.
  - Every form zod accepts (any fractional precision, no seconds, year 0000) is read by `Date.parse`.
  - A damaged record leaves the project out as damaged, as it did at 4fd348d.
- **The folder date:** `Provenance.parse` runs before `folderDate` (`sources.ts:510`).
- **The evidence day:** `FieldEvidencePopover` guards with an ISO regex and `Date.parse`.
- **The labels:** the capture and label instants are clock readings.

So no screen, route or consent is worse off than at 4fd348d. The audit-alteration guard works: an unreadable time is shown as written, without "UTC". It is not perfect: see Minor 1.

## Point 6: tests and mutations

Each mutation was undone with `git checkout -- <file>`.

**Per-place switch to a zone-following function.** At each of the 13 places I replaced the call with `formatModified/dayIn(…, "Pacific/Kiritimati") + " UTC"`. This keeps the word but uses the wrong zone, which is the worst case.

| place | tests red | file |
|---|---|---|
| fieldwork | 2 | `fieldwork.test.ts` |
| review | 2 | `review-held.test.ts` |
| browser | 2 | `browser-capture-legal.test.ts` |
| link | 4 | `link-capture.test.ts` |
| profile | 3 | `profile-capture.test.ts` |
| attach | 5 | `attach.test.ts` |
| bulk run | 3 | `bulk.test.ts` |
| bulk review | 3 | `bulk.test.ts` |
| folder | 2 | `date-zone.test.ts` |
| Fieldwork.tsx | 2 | `Fieldwork.test.tsx` |
| popover | 2 | `SourceDetail.test.tsx` |
| AuditLog | 2 | `AuditLog.test.tsx` |
| CLI | 1 | `cli.test.ts` (it printed "2026-12-04 UTC") |

So every place is caught on its own.

**Computer-zone mutation in `Fieldwork.tsx`:** `formatModified(new Date(at)).slice(0, 10) + " UTC"` turns all 3 FR-710 UI cases red.

**`eventStamp` without the word:** `browser-capture-legal` goes red 4/6, and review-held "R347 c" goes red 5. This confirms the report's claim that the `eventDay` places go red through `eventStamp`.

**Shifted-clock runs:**
- Chicago (`TZ=America/Chicago AO_CLOCK_AT=2026-12-04T02:00:00Z`, clock shift):
  - library: fieldwork 35, attach 82, browser-capture-legal 6, link-capture 71;
  - ui: AuditLog 23, Fieldwork 39, SourceDetail 50.
- Tokyo (`TZ=Asia/Tokyo AO_CLOCK_AT=2026-12-03T23:30:00Z`):
  - core: dates 7;
  - library: date-zone 4, fieldwork 35, review-held 70, attach 82.
- All passed.

**Real clock:**
- core: dates 7;
- library: profile-capture 69, review-held 70, bulk 134;
- service: fieldwork-governance 30, records 10;
- cli: the whole `cli.test.ts`, 45 passed (8 min).
- Running `-t "verify-audit"` alone gives 2 failures, because those tests depend on earlier tests in the same file. The whole file is green.

**Typecheck:** core, shared, library, ui, cli and library-service are all clean.

**Changed tests:** D's repeated-hour test was replaced by a same-minute "(2)" test and by a test that gives two distinct UTC labels. They pin the same things exactly, so nothing was loosened.

## Point 7: browser scenarios

I searched `e2e/*.ts` for `added 20`, `copy 20`, `Withdrawn on`, `withdrawn on`, `recorded 20`, `altered on`, `platform-metadata`, `screenshot 20`, `snapshot 20`, ` UTC`, date regexes, `.path`, `basename`, `label` and `endsWith(`.
- The only date hit is an unrelated input file name ("Ana's conflicted copy 2026-11-13", `watched-folders.spec.ts:557`).
- Asset paths are read from the API, never built or matched.
- The folder name is the same as at 4fd348d (the bare UTC day).

**No browser scenario can fail because of this change**, going by this search. The suite was not run.

## Findings

### Critical
None.

### Important
None.

### Minor
1. **The audit-alteration guard trusts `Date.parse` too far.**
   - Where: `packages/ui/src/screens/AuditLog.tsx:27` and `apps/cli/src/commands/maintenance.ts:43`.
   - What happens: `Date.parse` accepts strings with no zone and non-ISO strings, and reads them in the computer's zone. The result is then labelled "UTC".
   - Probe (`TZ=Asia/Tokyo`, through the guard's logic):
     - `"2026-12-04T02:00:00"` gives "2026-12-03 UTC";
     - `"12/04/2026"` gives "2026-12-03 UTC";
     - at 4fd348d both read "2026-12-04" and "12/04/2026".
   - The engine always writes ISO-Z, so only a tampered log is affected.
   - Smallest fix: use the popover's test (`/^\d{4}-\d{2}-\d{2}T.*Z$/u` plus `Date.parse`) and otherwise show the text as written.
2. **The FR-807 list misses library places.** The implementer's search was scoped to the UI and the CLI, as their brief said. These library places also show a bare UTC time or day to a person (list them; do not mend them):
   - Set-aside file names `….corrupt-YYYYMMDD-HHMMSS`: `app-settings.ts:52,244`, `old-copies.ts:108`, `registry.ts:69`, `import/watch.ts:3021`, `import/approved-folders.ts:104`, `import/watch-choices.ts:124`.
   - `recovery-warnings.damaged-<ISO>`: `repo/kept-warnings.ts:130`.
   - `repo/attention.ts:565` and `index/rebuild.ts:417`.
   - A captured post's issued date, which is the UTC day of the platform timestamp: `capture/snapshot.ts:149,220`. It is shown on screens and in the folder name.
3. **The profile capture reads the real clock.** `capture/profile-capture.ts:1173` takes `const at = new Date().toISOString()`, whereas link-capture's refresh (`:399`) and the other places read the repository's clock. This was already so at 755451f, and the brief says D's clock choices stay. Its FR-807 test hides the difference with `vi.useFakeTimers`. The day is still UTC with the word, so this is consistency only.

## What I could not check

- The browser suite (by instruction).
- The UI build. The implementer reports it built; I did not rebuild it.
- `ProjectReviewQueue.test.tsx` and the service's `server.test.ts`. I did not run them.
- How the Finder on a real Mac shows the new file names.

`git status --short` in the worktree is empty. My probes were scratch files I created and removed by exact name: two zod probes in `packages/core` and one script in my scratchpad.
