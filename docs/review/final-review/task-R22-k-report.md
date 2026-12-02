# Round 22, batch K — the test suite under a shifted clock (FR-710; R796): report

Status: **DONE_WITH_CONCERNS** (whole library suite under A and B, and the command line's surveyed files under E and F, not run: see "Not run").
Branch `r22-k-clock`, worktree `.claude/worktrees/kg-3a`, base e793996. Commits:

| commit | what |
|---|---|
| aedbca9 | `scripts/clock-shift.mjs`, its test `scripts/clock-shift.test.mjs`, added to `pnpm test:scripts` (root `package.json`) |
| f93517f | UI: ZoteroSync's two tests pinned; two `it.fails` product faults (Fieldwork, GovernanceSettings) |
| d6e8a16 | library: one `it.fails` product fault (fieldwork withdrawal sentence) |
| 2423481 | service: zotero-sync-routes' "sync running elsewhere" test pinned |

No product code changed, no `.github/`, no Vitest configuration changed, no test loosened, skipped or deleted. `git status --short` is empty.

## 1. The clock shift (`scripts/clock-shift.mjs`)

- Loaded by `NODE_OPTIONS="--import <absolute path>/scripts/clock-shift.mjs"`; the instant is `AO_CLOCK_AT` (an ISO time), the zone is `TZ` as usual. Unset or empty: the module does nothing (tested: `Date` stays the native one, no variable set).
- Set: `globalThis.Date` becomes a function that shares `Date.prototype` (so `instanceof Date` holds for every date, both ways, and subclasses work), with `Date.now()`, `new Date()` and `Date()` reading real time + an offset; `new Date(value)`, `Date.UTC`, `Date.parse` are the native ones. `performance.now()` is untouched.
- **It reaches Vitest's workers, no setupFiles needed**: checked in the forks pool (the default; worker entry is tinypool's `dist/entry/process.js`) and the threads pool (worker threads run `--import` too), in the node environment (`@ao/library`) and in jsdom (`@ao/ui`; jsdom does not replace `Date`). Each worker (one per test file, isolation on) starts its clock afresh at the instant. The module exports the offset as `AO_CLOCK_OFFSET_MS` to its children, so a service or CLI that a test spawns (they inherit `NODE_OPTIONS`) reads the same clock as the test.
- Fake timers: `vi.useFakeTimers()` starts from the shifted `Date.now()`; `vi.setSystemTime`, `vi.useRealTimers` and `vi.setSystemTime` without fake timers all behave as usual (probed).
- Its own test (node:test, 4 tests): shifted vs native behaviour, worker/offset rules, inertness when unset, a preloaded process and its child. Seen failing first (child-inheritance check failed when the export of the offset was removed). `pnpm test:scripts`: `# pass 127 # fail 0`.
- **Known limit (an artifact, not a fault):** only `Date` is shifted; file times (mtime) stay real. Code that compares a file's mtime with `Date.now()` sees every fresh file as days old (or in the future) under any instant more than its window away from the real time. Three tests hit this (below); each passes with the shift set to the real time + 20 s, and under the real clock.

## 2. The survey (by reading)

### Product code that reads the clock or cuts a date (what, which instants can turn it)
| file:line | reads | instants | verdict |
|---|---|---|---|
| packages/ui/src/screens/Fieldwork.tsx:499 | `withdrawn.at.slice(0,10)` (UTC day) shown | C, D (and A/B at the turn) | **product fault 1** |
| packages/library/src/repo/fieldwork.ts:456 | `tx.at.slice(0,10)` in the review sentence | C, D | **product fault 2** |
| packages/ui/src/screens/GovernanceSettings.tsx:133–136, 829 | "today" in the computer's zone for the capture needs; ignores the project's zone | any instant where project zone and computer zone are on different days | **product fault 3** |
| packages/library/src/import/attach.ts:207–209, :331 | label `"<kind> added YYYY-MM-DD HHMM"` from `new Date()` (UTC, and the real clock, not the repo's injected clock) | C, D | NEEDS A RULING (reading only) |
| packages/library/src/capture/link-capture.ts:399–400, browser-capture.ts:166 | label stamp from `toISOString()` (UTC) | C, D | NEEDS A RULING (reading only) |
| packages/library/src/repo/review.ts:791 | label `"free copy YYYY-MM-DD"` from `tx.at` (UTC) → the stored file's name `… - free copy 2026-12-04.pdf` | C, D | NEEDS A RULING (reading only) |
| packages/library/src/repo/sources.ts:394 | source folder's date from `capturedAt.slice(0,10)` when no issued date (UTC) | C, D | NEEDS A RULING (reading only, minor) |
| packages/library/src/repo/library-audit.ts:44–160 | "the same refusal already recorded today" by UTC day | any | internal dedupe; minor, noted only |
| packages/ui/src/screens/AuditLog.tsx:33 (and apps/cli/src/commands/maintenance.ts:41) | "altered on `at.slice(0,10)`" | C, D | consistent with the screen, which shows every event's time as raw UTC ISO; not reported as a fault |
| packages/library/src/import/device.ts:286 | title date from `capturedAt.slice(0,10)` | — | camera's own local stamp, not the clock; fine |
| packages/core/src/governance/engine.ts:184–215 | protocol "today" via `Intl` with the project/computer zone; days to expiry | C, D, F | correct (zone-aware); tests pass under all six |
| packages/library/src/retention-date.ts, retention.ts:823/875/1024/1523, export/backup.ts:1831/2171, retention.ts:1829 (certificate name), project-export.ts:524 | zone-aware `formatModified(…, tz)` / day windows by ms | all | correct; surveyed tests pass |
| packages/shared/src/api/zotero-sync.ts:272–300 | "today" by local midnight | A, B, C, D, F | correct; its tests used the real clock (mended, below) |
| packages/library/src/find/search.ts:133 | next 00:00 UTC for an allowance reset | A, B | correct by design (R231 b) |
| packages/library/src/job-journal.ts:510, lookup/http.ts:388, core/verify/checks.ts:296 | ages in ms | — | no boundary |
| packages/ui: import.tsx:64, ReviewQueue.tsx:258/264, ImportWizard.tsx:417, SourceDetail.tsx:96, AvailabilityMark.tsx:15/17, TranscriptViewer.tsx:96, ExtensionPairing.tsx:79 | `Intl`/`toLocaleString` of stored instants, local zone | C, D | display only, consistent; tests pass |

### Test files
167 test files were surveyed (every test file that reads the real clock: `new Date()`, `Date.now()`, `Date()`, `get{Date,Month,FullYear,Day,Hours}`, `toLocale…`, `toISOString().slice`; plus the tests beside the product files above): library 104, service 32, UI 20, core 4, CLI 2, extension 2, desktop 2, shared 1. Those whose reads can be turned by a day, month or zone boundary (the "narrow" list, run under all six where not covered by a whole pass):
- UI: ZoteroSync, GovernanceSettings(.certificates), FindAcquire, Capture, ExtensionPairing, SourceDetail, WatchedFolders, AppearanceSettings, AvailabilityMark, LibraryParts, ReviewQueue.lookUp, reader, readerHandoff; core: engine, naming, citation; shared: zotero-sync; extension: extractors; CLI: zotero.
- library: capture/link-capture, destruction-reading, export/backup, export/project-export, export/restore-governed, find/search, import/{attach, attach-asked-to-wait, bulk/bulk, look-again, look-up-state, resolve-titles, sidecar, zotero-web}, job-journal, lookup/http-leave-out, move, repo/{date-zone, library-audit, linked-file, rollback-rerun, txn-temp-sweep}, resources, retention.
- service: lock-clears-import-memory, lock-during-zotero, log-fields, move-finish, records, zotero-sync-routes, zotero-sync-scheduler.

## 3. The runs (instants)
A 2026-12-02T23:59:57Z TZ=UTC · B 2026-12-31T23:59:57Z TZ=UTC · C 2026-12-04T02:00Z TZ=America/Chicago (20:00 on 3 Dec) · D 2026-12-03T19:00Z TZ=Pacific/Auckland (08:00 on 4 Dec) · E 2027-01-31T12:00Z TZ=UTC · F 2027-03-14T07:59:57Z TZ=America/Chicago (01:59:57 CST, the spring change). Every run at `nice -n 15`, `--maxWorkers=2`, one package at a time.

Table: files run / failures that counted (failed ALONE shifted and passed ALONE under the real clock). "s" = surveyed files, "W" = whole package, "n" = the narrow library/service list.

| package | A | B | C | D | E | F |
|---|---|---|---|---|---|---|
| core | W 19 / 0 | W 19 / 0 | s 4 / 0 | s 4 / 0 | s 4 / 0 | s 4 / 0 |
| shared | W 8 / 0 | W 8 / 0 | s 1 / 0 | s 1 / 0 | s 1 / 0 | s 1 / 0 |
| ui | s 20 / **1** (ZoteroSync, 2 tests); W 142 / 0 after the mend | s 20 / **1** (same); W 142 / 0 after | s 20 / 0 | s 20 / 0 | s 20 / 0 | s 20 / 0 |
| browser-extension | W 11 / 0 | W 11 / 0 | s 2 / 0 | s 2 / 0 | s 2 / 0 | s 2 / 0 |
| desktop | W 7 / 0 | W 7 / 0 | s 2 / 0 | s 2 / 0 | s 2 / 0 | s 2 / 0 |
| library-service | W 64 / **1** (zotero-sync-routes "sync elsewhere") + 2 artifact | W 64 / **1** (same) + 2 artifact | n 7 / 0 + 2 artifact | n 7 / 0 + 2 artifact | n 7 / 0 + 2 artifact | n 7 / 0 + 2 artifact |
| library | n 24 / 0 + 2 artifact | n 24 / 0 + 2 artifact | n 24 / 0 + 2 artifact | n 24 / 0 + 2 artifact | n 24 / 0 + 2 artifact | n 24 / 0 + 2 artifact |
| cli | s 2 / 0 + 1 artifact | s 2 / 0 + 1 artifact | s 2 / 0 + 1 artifact | s 2 / 0 + 1 artifact | not run | not run |

Not counted (one line each):
- Artifact (file mtime vs shifted `Date`, see §1): service zotero-sync-routes "R306 b: a save while another program holds the settings' lock…" and "R306 b: an undo whose pause cannot be written…"; CLI zotero.test.ts "R306 b: …cannot be set aside because another program holds their lock…" (`fs/file-lock.ts:130`, 30 s window); library project-export.test.ts "I1: …stale .partial folders are removed" and "R94 after FR-638: …begins with a dot" (the 2-hour sweep by mtime). Each passes with the shift set to real time + 20 s, and alone under the real clock.
- Load: service search-settings-routes.test.ts :935 "a save that still switches every copy service off…" failed in the A whole pass only; passes alone under A.
- Load/race: library find/search.test.ts :525 "each service receives exactly the typed words…" failed once under C (in its list run and once alone), passed alone under C the next time: the two services' requests arrive in either order (not a clock matter; may be worth its own item).

## 4. The mends (test reads the real clock where it should not)
- `packages/ui/src/screens/ZoteroSync.test.tsx`, tests "a failed run reads as a failure, never up to date; …" and "each pause says why and offers its remedy": their runs ended five minutes before the real now and the lines were expected to say "at HH:MM today"; in a day's first five minutes the product rightly says "on 2 December at 23:57". Pinned with `vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true, now: new Date(2026, 10, 12, 12, 0, 0) })` (the file's own back-off test does the same; the file's `afterEach` already calls `vi.useRealTimers()`). The original failed alone under A (2 failed / 60 passed) and passed alone under the real clock; the mended file passes under REAL, A–F.
- `apps/library-service/src/zotero-sync-routes.test.ts`, "a record with no end, started while another live process … reads as running there; an older one does not": the record started a minute before the real now and the line was expected to say "today"; at 00:00:57 it names the day before. Same pin, restored by `onTestFinished`. Failed alone under A (3 failed, two being the artifact) and passed alone under REAL; the mended test passes under REAL and A–F; the whole file passes under REAL (43/43). Typecheck clean.

## NEEDS A RULING (product faults; not mended)
1. **The Fieldwork screen dates a consent's withdrawal by UTC.** A researcher in Chicago who withdraws a consent at 20:00 on 3 December sees "Withdrawn on 2026-12-04" (in Auckland at 08:00 on 4 December: "2026-12-03"). Where: `packages/ui/src/screens/Fieldwork.tsx:499` (`c.withdrawn.at.slice(0, 10)`). Every hour from UTC midnight to local midnight in a zone behind UTC (the evening in the Americas), from local midnight to UTC midnight ahead of it (the morning in Asia/Oceania). Smallest mend: format the instant's local day (as `GovernanceSettings.tsx` `localToday` does), or, better, the project's zone where set. Test: `packages/ui/src/screens/Fieldwork.test.tsx`, `it.fails("FR-710: a withdrawal is dated by the computer's day, not UTC's (Chicago, 20:00 local)")` — fails with "expected 'Withdrawn on 2026-12-04' to be 'Withdrawn on 2026-12-03'".
2. **The review queue's sentence for a withdrawal dates it by UTC.** Same researcher, same hour: the queue says "Consent from participant P-001 (scope: audio) was withdrawn on 2026-12-04. Decide whether …" — and this sentence is stored in the review entry. R17/R160 (`dateRuleZone`) read every other project date in the project's zone, else the computer's. Where: `packages/library/src/repo/fieldwork.ts:456` (`tx.at.slice(0, 10)`). Smallest mend: `formatModified(new Date(tx.at), dateRuleZone(project, "protocol", core.tz)).slice(0, 10)` (the pattern `export/backup.ts:2171` uses). Test: `packages/library/src/repo/fieldwork.test.ts`, `it.fails("FR-710: the review's sentence dates a withdrawal by the computer's day, not UTC's (Chicago, 20:00 local)")` — fails with "…was withdrawn on 2026-12-04…".
3. **The capture card's "what a capture also needs" reads today in the computer's zone, the engine in the project's.** A project set to Pacific/Auckland, opened on a computer in Chicago at 20:00 on 3 December (15:00 on 4 December in Auckland), protocol expired on 2026-12-03: the engine refuses every capture ("Protocol expired on 2026-12-03"), while Governance settings → Capture methods says "Nothing else under these rules." (and the reverse near the start date). Where: `packages/ui/src/screens/GovernanceSettings.tsx:133–136` (`localToday`) used at :829, while the project's zone is already read on the same screen (`api.retention(...).timeZone`, :1303). Any hour when the two zones are on different days. Smallest mend: compute today with `Intl.DateTimeFormat("en-CA", { timeZone: projectZone ?? undefined, … })` and pass the project zone down to the capture card. Test: `packages/ui/src/screens/GovernanceSettings.test.tsx`, describe "FR-710: the protocol's dates on the capture card", `it.fails("reads today in the project's time zone when one is set (Chicago computer, Auckland project)")`; a control (the same test with the computer in Auckland) passes, so the miss is the zone alone.
4. **Labels and file names of added originals are stamped in UTC** (found by reading; no test written). A file added at 20:00 on 3 December in Chicago is labelled "original added 2026-12-04 0200" (`packages/library/src/import/attach.ts:207–209`, which also reads the real clock `new Date()` at :331 rather than the repo's injected clock); a refreshed platform record "platform-metadata 2026-12-04 0200" (`capture/link-capture.ts:399–400`; also `capture/browser-capture.ts:166`); a used held file "… - free copy 2026-12-04.pdf" / "fetched copy" / "library copy" (`repo/review.ts:791`); and a source's folder date when it has no issued date (`repo/sources.ts:394`). Backups, export names and destruction certificates use the zone (`formatModified(…, tz)`), so the library mixes the two. Smallest mend: `formatModified(at, repo zone)` in each place (and the repo clock in attach.ts). Options: mend all to the zone (my recommendation), or keep UTC and say "UTC" in the label. A ruling is needed because these strings become file names.

## Not run, and why
- The whole library suite (206 files) under A and B: the pass under A was lost to the container restart, and on the coordinator's instruction a pass longer than ~15 minutes was skipped. Instead the 24 boundary-sensitive library files ran under all six instants (above). The other 80 surveyed library files (direct `Date.now()`/`new Date()` reads without a day cut) were not run shifted.
- The whole UI, core, shared, extension, desktop, service suites under C (time).
- The command line's surveyed files under E and F (each run ~8–10 minutes; lost to the restart, then skipped for time). The CLI's whole suite was not run.
- The whole library suite was never run under the real clock by me either; only single files.

## Researcher-visible sentences
None new or changed.

## How to repeat (three lines)
```
S=$PWD/scripts/clock-shift.mjs   # from the repository root
cd packages/ui && AO_CLOCK_AT=2026-12-31T23:59:57Z TZ=UTC NODE_OPTIONS="--import $S" nice -n 15 pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/screens/ZoteroSync.test.tsx
# other instants: AO_CLOCK_AT=2026-12-04T02:00:00Z TZ=America/Chicago | 2026-12-03T19:00:00Z TZ=Pacific/Auckland | 2027-01-31T12:00:00Z TZ=UTC | 2027-03-14T07:59:57Z TZ=America/Chicago
```
