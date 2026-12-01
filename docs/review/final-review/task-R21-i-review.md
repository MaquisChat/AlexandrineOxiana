# Round 21, batch I — review (FR-636, FR-692, FR-787)

Worktree `.claude/worktrees/kg-8`, branch `r21-i-rules-details`, range 7a7125e..8149778.

## Verdict: READY WITH FIXES

There is one Important finding: one of FR-636's sentences is false in a case it can show. Everything else is Minor, or is the sibling refusal the coordinator has already ruled to mend.

## Important

**I1. FR-636, "exception-unknown-control": "…it waives nothing, and the rules apply as written." is false when a profile is selected.**
- Where: `packages/shared/src/api/governance.ts:57`.
- How I know: I ran a probe against core.
  - The rules file was `profiles: [hipaa]`, `encryption: { atRest: off }`, plus an exception for `encryption.atrest` (misspelt).
  - The parser gives the note `exception-unknown-control`.
  - `effectivePolicy` applies `atRest: required`, not the `off` that is written, and reports violations for `encryption.atRest` and `sharing.locationMetadata`.
  - With the control spelt correctly, `off` applies.
- What it means: an exception exists to approve a line looser than a profile's minimum. When the exception names an unknown rule, the profile's minimum replaces what the file says. So the rules do not "apply as written". The sentence tells the researcher the opposite of what happens.
- "It waives nothing" is true. Nothing queries an unknown path: `exceptionFor` matches exact paths, and every profile `require`/minimum path is a leaf of `DEFAULT_GOVERNANCE`.
- Fix: "An exception in this project's rules file names a rule the app does not know. The app does not use it: it waives nothing, and every rule applies as if the exception were not there. The exception is at: {key}."

## Minor

1. **The service sends `notes` uncapped, while `warnings` are capped at 20 plus "and N more."** (`apps/library-service/src/routes/governance.ts:88`).
   - The rules file's 64 KB limit bounds the size, so this is harmless. It is still inconsistent with R397 b.
   - Fix: leave it as is, or cap `notes` to the same bound.
2. **"and N more." is written twice**: in the service's `capped` (`routes/governance.ts:129`) and in the screen (`GovernanceSettings.tsx:730`). The house rule is that a sentence lives once. Fix: one helper in `@ao/shared`.
3. **The screen does not check the elements of `notes`** (`GovernanceSettings.tsx:665`).
   - A `null` element from a malformed or newer answer throws in `NoteLine` and takes the screen down.
   - A missing `key` renders "undefined".
   - Fix: keep only elements whose `code` and `key` are strings.
4. **FR-787: no test covers the bulk merge and update paths.**
   - The `unread` values at `packages/library/src/import/bulk/run.ts:2306` (merge) and `:2423` (update) are not exercised by any test. I found this by reading, not by running a mutation.
   - Fix: one bulk test that merges a photo into an existing source with the exif reader failing.
5. **A test name claims more than the test does.** At `bulk.test.ts:879` the name says "(a located photo keeps today's)", but the test only checks the constant's text. The pre-existing test just above covers a located TIFF. Fix: rename it, or add a located file to the run.
6. **The new note's second sentence promises "its viewing copy … will be made once the media helper is available."**
   - For a file whose details exiftool could not read (a damaged file), the media worker may fail as well. The pending job then fails, and no copy is made.
   - The words are the existing note's own continuation, word for word (checked: `LOCATION_NOTE_REST`; the test at `attach.test.ts` holds it).
   - "As this project's rules allow" is true in a strip project: the file is stored only when the decision allows, and encrypted as it requires.
   - Leave it as is, or rule on it.
7. **`ProxyQueue.pendingNote`** (`packages/library/src/import/proxies.ts:209`) still returns `LOCATION_REASON` and has no caller. It is dead code: remove it, or list it.

## The coordinator's points

**(1) FR-692: confirmed that no approver field exists anywhere.**
- Route: `routes/governance.ts:162-180` reads only `yaml`, `reason`, `baseSha256` and If-Match.
- Library: `setGovernance(…, { baseSha256, reason? })` (`governance-edit.ts:139`, `repo.ts:549`).
- UI client: `putGovernance(projectId, yaml, baseSha256, reason?)` (`packages/ui/src/api/governance.ts:272`).
- Screen: it folds the approver into the reason (`GovernanceSettings.tsx:317`, `` `${reason} (${by})` ``).
- `approvedBy` and `approver` occur nowhere else in apps or packages (the CLI, the desktop app and the extension included). The only other approver in the repository is the rules file's own exception field `by`.

**(2) FR-787: the sibling refusal, `LOCATION_NEEDS_ENCRYPTION`.**
- Where it is made: `packages/library/src/repo/mutate.ts:378`, in `enforceConditions(core, st, d)`. That is called once, at `mutate.ts:433`, where `req` is in scope.
- When it fires: the project is not encrypted and the engine's decision carries a `location` condition. That covers `atRest: optional` with coarsen or strip.
  - It also covers `atRest: required` in a project that is not encrypted, because the location check comes before the encrypt check.
- Does the new flag reach it? `store.locationUnread` reaches the request, through `storeRequest` from attach, bulk create, merge and update, the consent form, and `addOriginalAsset`. It does **not** reach `enforceConditions`, because that function does not receive `req`.
- The mend:
  - Pass `req.store?.locationUnread === true` into `enforceConditions`.
  - Add `LOCATION_NEEDS_ENCRYPTION_UNREAD` in core `engine.ts`, beside `LOCATION_NEEDS_ENCRYPTION`.
- Proposed words: "This file's details could not be read, so it is treated as if it had a location, and this project hides locations, so such a file can only be stored in an encrypted project."

**(3) FR-636: ending the sentence with the rules file's key is accepted.** The key goes through `UserText`, and markup in it is shown as text (the screen test asserts there is no `<b>`).

## Truth table: FR-636's sentences, checked against the engine (probe in core)

| Code | Rules file | What the engine does | The sentence |
|---|---|---|---|
| legal-basis-old-name | `consent.defaultLegalBasis: { manual_upload: consent }` | The policy has `manual-upload: consent`: the value written under the old name. Every manual-upload category reads `[category]` with `category = "manual-upload"` (`common.ts:96`; bulk `legalCategory` `run.ts:574`; attach, watch and consent form through `storeInputs`). | TRUE |
| legal-basis-old-name-ignored | both `manual_upload: consent` and `manual-upload: public task` | The policy uses `public task`. No reader uses the `manual_upload` key. | TRUE |
| exception-unknown-control | an exception whose control is unknown | It waives nothing (true). But with a profile, the line it was meant to approve gives way to the profile's minimum. | FALSE in part (I1) |
| unknown code (from a newer service) | — | Shown as "A line of this project's rules file is not used by this version of the app: {key}." The key is shown as text. | TRUE |

**Every warning the parser can produce** (`schema.ts:351-370`) has a code: the three above, one for one and in the same order. The probe checked that `notes.length === warnings.length`.
- Unknown keys and bad values throw, which makes the rules unreadable. They are not warnings.
- `parsePartial` makes no warnings.
- An exception on `consent.defaultLegalBasis` is warned as unknown. That is correct: it is not a leaf of the defaults, and nothing queries it.

**The screen:**
- The notes are shown once, in an `ao-hint` that is not an alert, after the unmet alert. `GOVERNANCE_UNMET_TEXT`/`LINES` are untouched by the diff.
- At most 20 notes are shown, then "and N more.".
- A locked project shows none of them.
- The raw lines are not shown when `notes` is present; they are still shown when it is absent (an older service).
- Nothing new is logged. The `debug` line about `manual_upload` in `common.ts:91` already existed before this batch.

## Where the location reason and sentence reach

| Place | Tells the two cases apart now? |
|---|---|
| Attach: a new source, and a file dropped onto a source (`attach.ts`) | Yes, both the note and the refusal |
| Watched folders (`watch.ts`, through `createAttach`) and Zotero sync (`zotero-sync.ts`, through attach) | Yes |
| Bulk import: create (`run.ts:2151/2157`), merge (`:2306`), update (`:2423`). The report's `notes` and `fileNotes`, and the batch journal. | Yes. Merge and update are untested (Minor 4). |
| Device import, Zotero local and web (bulk adapters) | Yes, through bulk |
| Command line `import` (`apps/cli/src/commands/import.ts:193`, prints `fileNotes`) | Yes, through bulk |
| Consent form (`consent-docs.ts`) | Refusal yes. Its note ("Its location-safe viewing copy is made…") names no location. |
| `LOCATION_NEEDS_ENCRYPTION` (`mutate.ts:378`) | **No**: coordinator's point (2) |
| Project export: "N file(s) with a location were left out…" (`project-export.ts:614, 659`). It counts unread files as located. | **No.** This is outside the brief; it should be listed. |
| `ProxyQueue.pendingNote` (`proxies.ts:209`) | Dead code (Minor 7) |
| Captures (browser, link, profile) | Not applicable: they always store with `hasLocation: false` |
| The UI and the service | They pass the note through (`Library.tsx:1252` through `UserText`; `Fieldwork.tsx:489`). Neither has its own copy of the sentence. |

**Decision and storage.**
- The decision is identical: only the string passed to `deny` changes (`engine.ts:239`), and `enforceConditions` ignores the flag.
- The engine test compares a whole decision for an optional project (`toEqual`) and checks that keep allows.
- No field is stored. The flag is worked out from the read at the moment of storing and lives only on the policy request. So there is no question of sealing it, of old libraries, or of older builds reading it.
- Raw error text never leaves `extractExif`: its `catch` and its `Error`/`errors` branch return `{ media: { readFailed: true } }`. Tests assert that "timed out" is absent from the audit's deny reasons and from the bulk report.
- The two changed existing tests in `attach.test.ts` are I2 (:955-958) and I-2 (:1113-1115). They are right: the exif reader fails or returns `Error` in a coarsen project. Only the expected note changed; their other assertions (source created, two assets) are untouched. Nothing was loosened.

## Mutations (each restored with `git checkout`; `git status --short` is empty)

| Mutation | Result |
|---|---|
| Screen: `locked ||` removed, and the exception's key dropped | The two FR-636 screen tests fail; "more than twenty" still passes (it checks counts only) |
| Core: the parser gives the wrong code for the old name | merge.test "FR-636: each warning also as a code…" fails |
| Service: GET's `notes` forced to `[]` | server.test "FR-636: the answer carries each warning…" fails |
| Core: always `LOCATION_REFUSAL`, and `locationNote` always the old note | attach: I2, I-2 and the two FR-787 refusal and note tests fail (4) |
| Bulk `locatedUnread` forced to false, and the consent form's `unread` forced to false | bulk FR-787 (2) fails; fieldwork FR-787 fails |

## Runs (single files, nice 10)

**Tests:**
- core `engine.test.ts` and `merge.test.ts`: 201 passed.
- library: `attach.test.ts` 72 passed; `bulk/bulk.test.ts` 105 passed; `repo/fieldwork.test.ts` 32 passed.
- ui `GovernanceSettings.test.tsx`: 93 passed.
- service `server.test.ts`: 165 passed, 1 skipped, 2 failed.
  - The two failures are "POST /cite returns an APA string; GET /styles searches styles" and "R390 (c): POST /bibliography refuses a dest inside the library…".
  - Both need `packages/core/csl/styles.zip` (`CslBundleMissingError` → 503). It is absent in kg-8 and also in `reader-main`, the base commit. The diff touches no citation code.

**Typechecks:** core, shared, library, library-service and ui all exit 0.

## What I could not check

- I could not run the two citation tests at the base commit. `reader-main` has no `node_modules`, and I did not install into a shared worktree. Instead I checked the cause by reading the code and confirming that the needed file is missing in both worktrees.
- I did not run the other library files that import the changed modules: `zotero-web`, `zotero-local`, `watch`, `device` and the abandon tests. The report lists them as passed.
- I did not test a real exiftool time limit of 120 seconds. It goes through the same `catch` as the rejected-promise seam that was tested.
