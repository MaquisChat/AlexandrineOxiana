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

---

# Second look (fix round 8149778..916664a, Ruling R770)

## Verdict: READY

No Critical or Important finding remains. There are two Minors, and neither needs to be mended before the merge.

## The three sentences, checked against the fix brief
They match character for character.
- **Unknown exception.** The text is at `packages/shared/src/api/governance.ts:60`; the screen appends " {key}.". It is true:
  - Without a profile, nothing queries the unknown path.
  - With a profile, the profile's minimum applies, as it would with no exception. My first probe showed this, and it is now pinned in `merge.test.ts`.
- **The other location refusal.** `LOCATION_NEEDS_ENCRYPTION_UNREAD` (`packages/core/src/governance/engine.ts:86-87`) is said only when the decision carries a `location` condition. That condition exists only when locations are not kept, so "this project hides locations" is true whenever the sentence shows.
- **The unread note.** `packages/library/src/import/common.ts:28-29` is true: the jobs are queued and pending, and the copy is not promised.
- **The located note.** `LOCATION_REASON` is unchanged, word for word, and a test pins it.

## FR-787's other refusal: the decision and the paths
- **The decision is unchanged.** `enforceConditions` (`packages/library/src/repo/mutate.ts:379-384`) changes only the string. The order of the checks, `denyOf`'s shape and the audit entry (`[action, reason]`) are the same. Tests:
  - `optional` with coarsen and with strip, through attach.
  - `required` in a project that is not encrypted, through `repo.createSource`.
  - In both, the audit's deny reasons are as expected and "timed out" is absent.
- **Which refusal each path shows in a `required` project that is not encrypted** (checked by reading the code):
  - **Attach** (a new source or a drop onto a source), and with it the watched folders and Zotero sync: `attach.ts:242-252` first checks the store with `hasLocation: false`, which fails with the ENCRYPTION refusal.
  - **Bulk create, merge and update**, and device import and Zotero local and web: `run.ts:697-704` checks the store when the batch starts and refuses the whole batch with the encryption refusal. No item is reached.
  - **Captures**: they always store with `hasLocation: false`, so the encryption refusal.
  - **The consent form** (`consent-docs.ts`) has no early check, so a photo form reaches `enforceConditions`. There the location check comes before the encrypt check, as it already did at the base, so it shows the location refusal: the new words for an unread photo, today's for a located one. A PDF form gets the encryption refusal.
  - The order is the base's own on every path. Nothing now shows the new sentence where the encryption refusal used to come first, or the reverse.

## `notesMore` and "and N more."
- **It is needed.** The service now cuts `notes` to 20 (`apps/library-service/src/routes/governance.ts:89-96`), so the screen cannot know the true N without it.
- **It is absent when nothing was cut.** The guard is `more > 0`, and `server.test` checks a file with no notes.
- **An older page ignores it.** `readabilityOf` there copies only the fields it knows.
- **"and N more." lives once:** `andMoreText` in `@ao/shared` (`api/governance.ts:67`). The service's `capped` (`:137`) and the screen (`GovernanceSettings.tsx:748`) both use it; no other literal is left (checked by search).

## Malformed notes
- `isNote` (`GovernanceSettings.tsx:680`) keeps only objects whose `code` and `key` are strings. The test feeds `[null, {}, {code:"x"}, {code:…, key:5}]` beside a good note: the screen stays up, only the good sentence shows, and no "undefined" appears.
- The service caps the notes with the same bound it uses for the warnings (`MAX_LINES = GOVERNANCE_NOTES_SHOWN`).

## Bulk tests
- **Merge:** with `unread` forced off at `run.ts:2306`, the merge test fails (confirmed below).
- **Update:** the implementer reports the same failure for `:2423`; I did not repeat that mutation.
- **The renamed test** (Minor 5) now runs a located TIFF beside one whose read fails, and expects `LOCATION_REFUSAL` and `LOCATION_UNREAD_REFUSAL`. It does what its name says.

## `watch.test.ts` "status is coalesced to one per second during a burst of 2,000 files"
- **It passes now.** Alone (`-t`) it took 4.3 s at load 9.3. The whole file, run alone, passed 144 of 144 at load 10.6.
- **What it waits for:**
  - It writes 2,000 `.txt` files to a real folder, with real polling (`stabilityMs 200`, `pollMs 100`).
  - It waits with `until(cameIn === 2000, 60 s)`, a real-clock loop that sleeps 50 ms between checks.
  - It then sleeps for a real `WATCH_STATUS_INTERVAL_MS + 300` and checks the timestamps of the statuses.
- **This batch cannot reach it.**
  - It uses `quickAttach()` (`watch.test.ts:290`), a stub that stores nothing and reads no details, and the files are text files, not media.
  - This batch's changes are in `attach.ts`, `common.ts`, `run.ts` and `mutate.ts`, all behind the stub. Nothing in `watch.ts` changed (`git log` over the batch range shows no commit touching it).
  - So the batch changes neither what a watch's status publishes nor how often.
- **It is uncertain by construction:** a real timer, and a real file system under load. The time-outs the implementer saw at load 11–16 fit that.
- **Smallest mend (not this batch's):** drive the watcher's polling and the status interval with an injected clock, or raise the `until` bound. List it as its own item.

## Minor (second look)
1. **An older page with a newer service shows the 20 notes without "and N more."** It computes the count from `notes.length` and ignores `notesMore`. This happens only if the page and the service differ in version; the desktop app ships the two together. No mend needed.
2. **The consent form is the one path a person can take to the location refusal in a `required` project that is not encrypted, and no test covers it.** The new sentence there comes from the same `enforceConditions` call that the `createSource` test covers. Smallest fix: one case in `fieldwork.test.ts`.

## Existing tests
Nothing was loosened or deleted. The fix round removed these lines from tests:
- import lines that were then widened;
- the old note-shape test, replaced by one that pins both notes word for word;
- the bulk refusal test's single-file run, replaced by one with a located file and an unread one.

## Mutations (each restored with `git checkout`; `git status --short` is empty)
| Mutation | Result |
|---|---|
| `mutate.ts:439`: flag forced to `false` | attach's two R770 tests fail |
| `run.ts:2306` (merge): `unread` forced off | the bulk merge test fails; the update test passes (it uses `:2423`) |
| Screen: the `isNote` filter removed, and `notesMore` left out of the count | the two R770 screen tests fail |
| Service: `notes` not cut | server.test FR-636 fails |

## Runs (single files, nice 10)
**Tests:**
- core `engine.test.ts` and `merge.test.ts`: 202 passed.
- shared `shared.test.ts`: 16 passed.
- ui `GovernanceSettings.test.tsx`: 95 passed.
- service `server.test.ts`: 165 passed, 1 skipped, 2 failed. The 2 are the same two citation-style tests as in the first review; the styles file is missing.
- library:
  - `attach.test.ts`: 74 passed
  - `bulk/bulk.test.ts`: 107 passed
  - `repo/fieldwork.test.ts`: 32 passed
  - `repo/audit-reasons.test.ts`: 32 passed
  - `watch.test.ts`: 144 passed

**Typechecks:** core, shared, library, library-service and ui all exit 0.

## What I could not check (second look)
- I did not repeat the update-path mutation (`run.ts:2423`).
- I did not run the zotero, device and abandon test files.
- I did not run the watch test at the base commit; its stub makes the batch's code unreachable from it.
