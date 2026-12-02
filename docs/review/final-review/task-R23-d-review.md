# Round 23, batch D: review (FR-807, FR-808; R811, R812)

Worktree `.claude/worktrees/kg-3a`, branch `r23-d-dates`, range `4fd348d..f8319a6`. Reviewer: fresh, did not build it.

## Verdict: READY WITH FIXES

One Important finding (FR-808 is mended only once the Retention part's read has answered) and two Minor ones. Everything else the brief asked me to press on held up under a test or a command (listed below).

## Findings

### Important

**I1. Until the Retention read answers, or when it fails, the capture card reads "today" in the computer's zone and can say "Nothing else under these rules." while the engine refuses every capture.**
- Where: `packages/ui/src/screens/GovernanceSettings.tsx:463` (`protocolToday(projectZone)` with `projectZone` null), `:836`, and the `Retention` part's read at `:1309-1316`.
- What happens: `projectZone` starts as `null`, and only the Retention read's success sets it (`setZone`, then `onZone`). Its failure branch sets only `error`. So before the read answers, and for good when it fails, the card uses the computer's zone. Nothing on the card says that its list is provisional.
- Probe: a Chicago computer at 2026-12-04T02:00Z, protocol `expires: "2026-12-03"`, `containsIdentifiable: false`, and the `/retention` handler made either (a) never to answer or (b) to answer 500. The project zone (Pacific/Auckland on the service side) is never seen. In both cases the card read `"What a capture from the web also needs before it will run:Nothing else under these rules."`. The engine, reading in Auckland (2026-12-04), refuses with "Protocol expired". I ran these as two tests appended to `GovernanceSettings.test.tsx` (`-t REVIEWPROBE`), asserting `not.toContain("Nothing else under these rules.")`, and both FAILED. The file is restored.
- Not a regression: the base always read the computer's zone. But the brief says the card "must never say 'Nothing else under these rules.' from a day it worked out in the wrong zone".
- Smallest fix: hold `projectZone` as `undefined` until the read has answered, and keep it `undefined` when the read failed. While it is `undefined`, the card shows no conclusion about dates. It could say, for example, "The protocol's dates are checked once the project's time zone is read." It must not show "Nothing else…". Add a test for both the pending case and the failed case. Another option: the governance read itself returns the zone, so the card does not depend on a sibling part.

### Minor

**M1. The report's table row for `ui/screens/governanceModel.ts:288` says the card's protocol-day "matches the engine's `datePart`". That is true only for a date-only value.**
- For a protocol date written as an instant with an offset, the card slices the text, while the engine (`packages/core/src/governance/engine.ts:188-193`) takes the UTC day of the instant.
- Probe (tsx, `TZ=UTC`): `expires: "2026-12-03T22:00:00-06:00"`, now 2026-12-04T10:00Z. `captureNeeds(readConfig(yaml), "2026-12-04")` gives `["A renewed protocol approval: it expired on 2026-12-03, …"]`, but `evaluate(parseGovernance(yaml), …capture…)` gives `{"result":"allow","warnings":["Protocol expires today"]}`.
- This is pre-existing and outside this diff. It is the same card-against-engine class as FR-808, so it belongs in the list and not in the row as "matches".

**M2. `formatModified` is not byte for byte the base's `toISOString().slice(…)` for years below 1000.**
- Probe: `0999-01-01T00:00:00.000Z` gives `"999-01-01 0000"` against the base's `"0999-01-01 0000"`.
- Clock-made instants never reach it, so the effect is cosmetic only. For every other instant I tried (UTC midnight, 23:59:59.999, leap day, year end) the strings are identical on a `TZ=UTC` computer.

## The brief's points, each checked

1. **UTC computer, same strings.** I built the table from the base code: the base stamp was `toISOString().slice(0,16).replace("T"," ").replace(":","")` and the base day was `.slice(0,10)`. Under `TZ=UTC` with no project zone, 8 instants give the same output in old and new, except the year-999 case (M2). `GovernanceSettings`' old `localToday` used local getters, which give the same day as `dayIn(now, computerZone)`.
2. **Midnight and odd zones.** `hourCycle: "h23"` prints `0000` at midnight, never `2400`. Results:

   | instant | zone | stamp |
   |---|---|---|
   | 18:30Z | Kolkata | `2026-12-04 0000` |
   | 10:30Z | Kiritimati | `2026-12-04 0030` |
   | 11:30Z | Pago_Pago | `2026-12-04 0030` |
   | spring change, 07:59:59Z | Chicago | `0159` |
   | spring change, 08:00Z | Chicago | `0300` |
   | autumn change | Chicago | `0130` twice |
   | 2026-09-06 (midnight change) | Santiago | `2330`, then `0130` |

   The attach test covers the repeated hour: the second file gets " (2)". An invalid instant now throws (`Invalid time value`), where `.slice` did not. The callers are `tx.at`, the clock, or a `Timestamp` that zod validates (`2026-02-30…` is refused), so this cannot be reached.
3. **The one function.** I mutated `project.ts:118` alone:
   - `return "UTC"` turned red: core dates 5, library fieldwork 2, review-held 2, date-zone 2, attach 5, link-capture 4, browser-capture-legal 2, UI Fieldwork 3.
   - `return computerZone ?? Intl…` turned red the project-zone case in each of those 7 files.

   No mended FR-807 place stays green. The FR-808 card deliberately calls `dateRuleZone(…, "protocol")` and not `eventZone`. Breaking it (`dateRuleZone({}, …)`) turned red its Auckland-project test. Reverting `sources.ts` `folderDate` to `.slice(0,10)` turned red 2 of 6 date-zone tests.
4. **Names recomputed later.** No:
   - `sourceFolderName(` has one product caller, at creation (`sources.ts:582`).
   - The original labels are used only in `originalFileName` at add time (`assets.ts:359`, `import-ops.ts:112`).
   - The withdrawal sentence is written only in `withdrawConsent`.

   I found no rename, rebuild, integrity check or relink that recomputes a name from a date. Nothing written earlier, or under a later zone change, is renamed or reported as drifted.
5. **FR-808.**
   - Set: the card agrees with the engine, tested.
   - Unset: both use the computer's zone.
   - A name that names no zone: both go through `timeZoneName` and read it as unset. It cannot be stored through the API.
   - Pending or failed read: does not agree (I1).
   - Where the engine's computer zone comes from: `apps/library-service/src/state.ts:553` `readonly tz = Intl…resolvedOptions().timeZone`, read once at start. The desktop shell passes `TZ` through its allow-list (`apps/desktop/src-tauri/src/helper_env.rs:20`, after `env_clear` in `service.rs:212`).
6. **Consents' `timeZone`.**
   - `packages/shared/src/api/` has no shared type for this answer. The only type is the UI's `governance.ts:309`, now with `timeZone?: string | null`.
   - The CLI and e2e have no reader of `GET /consents`. The MSW handlers in `Fieldwork.test.tsx` omit the field, and the screen then falls back to the computer's zone (`c.timeZone ?? null`). That is correct.
   - The service test asserts null, then Auckland, and that `/sessions` is unchanged.
7. **Isolation.**
   - UI vitest config: jsdom, default pool, file isolation. `TZ` and `setSystemTime` are restored in `onTestFinished`.
   - `Fieldwork.test.tsx` passed shuffled with seeds 1 and 2 (41/41 each). `GovernanceSettings.test.tsx` passed shuffled with seed 7 (99/99).
   - Under `clock-shift` at Kolkata local midnight (2026-12-03T18:30Z, `TZ=Asia/Kolkata`): `attach.test.ts` 81/81 and `Fieldwork.test.tsx` 41/41.
   - Library tests fake `Date` only (`toFake: ["Date"]`) and restore it in `onTestFinished`.
8. **The `@ao/core/dates` export.** Typecheck gave 0 errors in `@ao/core`, `@ao/library`, `@ao/library-service`, `@ao/ui`, `@ao/cli`, `@ao/shared` and `@ao/browser-extension` (the extension does not import `@ao/core`). `pnpm --filter @ao/ui build` built.
9. **The clock.**
   - `RepoCore.clock` always exists (`state.ts:380`, the real clock when none is injected), so `repoClock(repo)()` never fails.
   - `attach`'s label reads the clock in its own call, before the change, as the base did with `new Date()`.
   - `link-capture`/`browser-capture` (real clock) and `itemProvenance` (`import/common.ts:178`, real clock) are as the report says.
10. **NEEDS A RULING and the search.**
    - I opened each line. The report describes them truly: `profile-capture.ts:1172/1177` (real clock, UTC stamp), `bulk/run.ts:2696`, `bulk/review.ts:192`, `AuditLog.tsx:33`, `maintenance.ts:41`, `FieldEvidencePopover.tsx:87`, `csl-map.ts:290`, `backup.ts:2299` (the computer's zone through `repoTz`), and `common.ts:178`.
    - My own search (`.slice(0,10|16)`, `substring(0,10)`, `toISOString().slice|replace|…`, `getUTC*`, `split("T")`) over the seven packages gave 44 hits. Every time-related hit is in the report's table. I found no new place of the class, apart from the M1 correction.

Other runs (real clock, single files, `nice -n 10`):
- fieldwork 36/36
- review-held 71/71
- date-zone 6/6
- link-capture 71/71
- browser-capture-legal 6/6
- service fieldwork-governance 29/29
- core dates + naming 125/125 (these two small files went in one command)
- `log-fields.test.ts` 13/13
- `node --test scripts/clock-shift.test.mjs`: pass 4, fail 0

## Could not check
- **A real Mac.** Whether the WebView and the service can disagree on the computer's zone after the system zone changes while the app runs. The service reads `tz` once at start (`state.ts:553`), and the page reads `Intl` at each render. That could put the card and the engine apart until a restart. This needs a Mac to confirm.
- Whether `attach`'s label instant and the change's `tx.at` can straddle a minute or day boundary. They are two clock reads, as in the base. I did not prove it either way.
- I did not run every touched file under all three of the implementer's shifted instants. I ran one new instant (Kolkata midnight) on two files.

All mutations and probe tests were undone with `git checkout -- <file>`. The scratch scripts are in my session scratchpad, not in the worktree. `git status --short` in the worktree is empty.
