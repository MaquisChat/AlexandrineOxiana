# Round 23, batch D: second look at the fix round (R812, R813)

Worktree `.claude/worktrees/kg-3a`, branch `r23-d-dates`, range `f8319a6..cb4e90a` (5 commits). Reviewer: the one who did the first look.

## Verdict: READY

No Critical or Important finding. Two Minor points follow, neither of them made by this round. All seven points the coordinator asked about held up under a test or a command.

## Findings

### Critical
None.

### Important
None.

### Minor
**m1. A late rules answer could bring back the old zone (not proven).**
- Where: `packages/ui/src/screens/GovernanceSettings.tsx:189` together with `:1331`.
- `projectZone` has two writers: the rules' read (`setProjectZone(g.timeZone ?? null)`) and a zone saved in the Retention part (`onZone?.(r.timeZone)`).
- Suppose a rules read is in flight when a zone is saved, and the service answered that read before the save. Its answer then puts the old zone back on the card until the next read. On this screen, a rules read runs during a save only through the "Reload" button after a conflict (`:554`). The first read draws nothing before its answer, and no `library.state` re-read exists here. The window is the length of one request.
- I did not build a test for this, so it is under "could not check" as well. The smallest guard: ignore a rules answer for `projectZone` when a zone save finished after that read began.

**m2. F1 is described truly, and it is worse than "older" suggests: the screen contradicts itself.**
- Probe: a rules answer that cannot be parsed (`protocol: [`), `readable: false`. The screen shows two alerts:
  - "The app cannot read this project's rules. Until they are corrected it refuses every capture, import, change and export in this project."
  - "governance.yaml cannot be read: … Fix it in the text below."
- On the same screen, the capture card says "What a capture from the web also needs before it will run: Nothing else under these rules." (`GovernanceSettings.tsx:836`, `:867`, with `cfg` null).
- The same line appears when the saved rules can be read but the raw editor holds text that cannot be parsed. Then no "cannot read the rules" alert is shown, and the engine still judges by the saved rules.
- This is older than the batch. I agree with the report's recommendation (a): show no conclusion while `cfg` is null.

## The coordinator's points

1. **I1 as ruled.**
   - `routes/governance.ts:169` now returns `timeZone`. The screen sets `projectZone` in the same handler as `saved`/`text` (`:188-190`), so the first paint never has rules without their zone.
   - A project switch remounts the screen (`routes/governance.tsx:36`, `key={pid}`). `useLatestRead` drops a stale answer. Saving the rules (PUT) does not touch the zone, which stays correct because the PUT does not change it.
   - Both of my first-look probes are now tests (`GovernanceSettings.test.tsx`, "I1: … never answers" and "… answers 500"), and both pass.
   - Mutations:
     - Remove `setProjectZone(g.timeZone ?? null)`: those 2 tests and the Auckland-project table test turn red (3 failed).
     - Remove `onZone?.(r.timeZone)`: "a zone saved in the Retention part changes the card at once" turns red.
   - Probe of a failed save (PUT `/time-zone` answers 500, with Pacific/Auckland typed): the alert appears and the card stays on the old zone (no "it expired on"). It passed. `onZone` is called only on success.
   - Other readers: e2e (`library.spec.ts:165`, `capture.spec.ts:82`) reads only `yaml`. The MSW stand-ins leave the field out, which reads as none set. The CLI has no reader. `packages/shared/src/api/governance.ts` names the field in its comment, and the UI type `GovernanceFile.timeZone?` carries it. The typechecks are clean.
2. **The source record's `timeZone`.**
   - It is on GET, PATCH, the fields PATCH and recheck (`routes/sources.ts:227`, `:232`, `:249`, `:277`, `:286`).
   - The popover's only users are `SourceDetail` and the Review queue:
     - `SourceDetail` sets `file` only through `showFile`, which has five callers: `sources.get` twice, `confirmField`, `recheckSource` and `sources.update`. All of these answers carry the field.
     - The Review queue's record store is filled by `api.source` (the same GET), by `confirmField`, and by an in-place bulk edit that spreads `...sf` and so keeps the field.
   - The Reader, the transcript and events do not show the popover.
   - The field is never written back. A PATCH body with `timeZone` is refused ("cannot be changed here", `EDITABLE` at `:48`). The field sits on the answer's top level, outside the stored `source`.
3. **The three labels.**
   - `eventZone` set to "UTC" turns red profile-capture 4/4 and bulk 8/8.
   - "Always the computer's zone" turns red bulk's 2 project-zone cases.
   - The popover tests under "UTC": SourceDetail 3 red, ProjectReviewQueue 1 red.
   - The format for a UTC computer is the same as before (point 5).
4. **The clock.**
   - `itemProvenance` has two callers in the whole repository, `attach.ts:385` and `bulk/run.ts:1977`. Both pass `repoClock(...)()`. Tests and the CLI do not call it.
   - Three mutations, each turned its test red:
     - `capturedAt: new Date()` in `common.ts` turns red attach's "capture instant" test and bulk's "repository's clock" test.
     - `new Date()` in link-capture's refresh turns red "one reading each".
   - **Harm of what is left: none a person would meet in use.** The service's repository clock is the real clock (`server.ts:226` `opts.now ?? (() => new Date())`, passed through `state.ts:1039`). So `profile-capture.ts:1172`'s `new Date()` reads the same clock as the rest. The two readings (label, then `tx.at`) can differ only when they straddle a minute, or at midnight a day. Nothing compares the label with `modifiedAt` or the audit time (first look, point 4).
5. **M2.** My first-look table, rerun under `TZ=UTC`: 0 differences from the base, year 999 included ("0999-01-01 0000"). Every zone row (Kolkata 0000, Kiritimati, Pago_Pago, Chicago spring and autumn, Santiago, London) gives the same string as before. The only change is `padStart(4, "0")` (`dates.ts:21`).
6. **The limit and the rules of the batch.**
   - No Vitest configuration, `.github/`, schema or migration file appears in `git diff 4fd348d..cb4e90a --name-only`.
   - The stored instants keep their text (tests assert `capturedAt` equal to the ISO instant).
   - No sentence's words changed.
   - Typecheck gave 0 errors in `@ao/core`, `@ao/shared`, `@ao/library`, `@ao/library-service`, `@ao/ui`, `@ao/cli` and `@ao/browser-extension`. `pnpm --filter @ao/ui build` built.
7. **F1:** described truly. See m2 for what else the screen says in that state.

Runs (foreground, one file per command, `nice -n 10`):
- UI: GovernanceSettings, shuffled with seed 11: 102/102. SourceDetail, shuffled with seed 3: 52/52. ProjectReviewQueue: 27/27.
- Library: link-capture 72/72, browser-capture-legal 7/7, attach 82/82, bulk 136/136.
- Service: fieldwork-governance 30/30, records 10/10.
- The FR-807 subsets under each mutation, as above.
- No failure appeared only under load.

## Could not check
- m1's race: I reasoned it from the code and built no test.
- A real Mac (carried over from the first look): the service reads the computer's zone once at start, and the page reads it at each render.
- I did not rerun profile-capture in full, nor any file under the shifted clock. I relied on the report's counts for those.

All mutations and probes were undone with `git checkout -- <file>`. My scratch files were removed each by its exact name. `git status --short` in the worktree is empty.
