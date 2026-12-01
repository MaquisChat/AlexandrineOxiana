# Round 21, batch I — report (FR-636, FR-692, FR-787)

Branch `r21-i-rules-details`, worktree `.claude/worktrees/kg-8`, base 7a7125e. Commits:
- 660291f feat(governance): say each rules-file line the app does not use (FR-636)
- 8149778 fix(location): a file whose details could not be read is said to be so (FR-787)
- FR-692: nothing built (see NEEDS A RULING).

## FR-636 — rules-file lines the app ignores

**Found.** The entry no longer fully holds. Since FR-A18 the service calls `parseGovernanceWithWarnings` (`apps/library-service/src/routes/governance.ts` `governanceReadability`), and the Governance screen already showed the warnings as the engine's raw text under "The rules were read, with these notes:". What was missing was the ruled form: a code and a key, with plain sentences.

**Every warning the parser can produce** (`packages/core/src/governance/schema.ts` `parseGovernanceWithWarnings`; no other warning source exists, because unknown keys and bad values make the file unreadable):
1. `legal-basis-old-name`, key `consent.defaultLegalBasis.manual_upload`. The file has `manual_upload` and no `manual-upload`. The app reads that value as the legal basis for `manual-upload`, the category for files the researcher adds themselves.
2. `legal-basis-old-name-ignored`, same key. The file has both. The app ignores `manual_upload` and uses the value under `manual-upload`.
3. `exception-unknown-control`, key `exceptions.<i>.control`. The exception names a control path the app does not know. The app ignores the exception: it waives nothing, and the rules apply as written.

**Built.**
- In core, `schema.ts`: the parser also returns `notes: GovernanceWarning[]` (`{code, key}`). They match `warnings` one for one and in the same order. `GovernanceWarning` is exported from `@ao/core` (`index.ts`).
- In shared, `packages/shared/src/api/governance.ts`:
  - `GovernanceReadability.notes?` and the `GovernanceNote` type.
  - `GOVERNANCE_NOTE_CODES`, `GOVERNANCE_NOTE_LINES`, `GOVERNANCE_NOTE_UNKNOWN_TEXT` and `GOVERNANCE_NOTES_SHOWN = 20`.
- In the service (`routes/governance.ts`): GET and PUT carry `notes`. The list is `[]` when the rules are unreadable, missing or cannot be opened. `warnings` is unchanged, and nothing is logged.
- On the screen (`GovernanceSettings.tsx`, `NoteLine` and `RulesReadability`):
  - When `notes` is present, each note is shown in its own sentence, at most 20, then "and N more.".
  - This sits in the existing hint block below the unmet note, under the existing lead "The rules were read, with these notes:".
  - Keys are shown through `UserText`.
  - An older service (no `notes`) still gets its raw warnings.
  - A locked project (`projectLocked`) shows nothing.

**Researcher-visible sentences (new):**
- legal-basis-old-name: "This project's rules file gives a legal basis under the old name “manual_upload”. The app does not use that name: it uses this legal basis for files you add yourself, under the name “manual-upload”. Rename the line to “manual-upload” in the rules file."
- legal-basis-old-name-ignored: "This project's rules file gives a legal basis under the old name “manual_upload” as well as under “manual-upload”. The app does not use the one under the old name: it uses the one under “manual-upload”."
- exception-unknown-control: "An exception in this project's rules file names a rule the app does not know. The app does not use it: it waives nothing, and the rules apply as written. The exception is at: {key}."
- unknown code: "A line of this project's rules file is not used by this version of the app: {key}."
- Beyond 20 notes: "and N more." (the service's existing words).

**Tests (all seen failing first):**
- `packages/core/src/governance/merge.test.ts`: "FR-636: each warning also as a code and the rules file's key…", plus a `notes` assertion added to "no warnings for known paths".
- `apps/library-service/src/server.test.ts`: "FR-636: the answer carries each warning as a code and the rules file's key; a file with none carries none". It covers GET, PUT, a file with no notes, and unreadable rules, and it ties every code to a sentence in `GOVERNANCE_NOTE_LINES`.
- `packages/ui/src/screens/GovernanceSettings.test.tsx`, describe "FR-636: …", three tests:
  - The sentences, the unknown code with markup as text, shown once below the unmet note and not as an alert, and the raw lines not shown.
  - More than 20 notes.
  - No notes; a locked project.

## FR-692 — an approver for a repair save

**Found: the request carries no approver field. Nothing is built.**
- `PUT /projects/:id/governance` reads only `yaml`, `reason` and `baseSha256`/If-Match (`apps/library-service/src/routes/governance.ts`, the PUT handler).
- The library's `setGovernance(core, projectId, yaml, { baseSha256, reason? })` has no approver either (`packages/library/src/repo/governance-edit.ts:139`).
- The screen folds the approver into the reason text. `confirmReason` builds `` `${reason} (${by})` `` (`GovernanceSettings.tsx`, about :317), and `save` joins all reasons with "; " into the single `reason` (about :288). The screen test "R397 a: a missing file…" holds `reason: "Putting the rules back (Ana)"`.
- See NEEDS A RULING.

## FR-787 — a file whose details could not be read

**Found.**
- `extract/exif.ts` already records the outcome as `media.readFailed: true`.
- `mayHaveLocation` (`import/resolve.ts`) folds "found" and "could not read" into one boolean `hasLocation`.
- Where the two sentences are made, the two cases could not be told apart:
  - the note `LOCATION_REASON` (`import/common.ts`), chosen in `attach.ts` `proxyNote` and in bulk `run.ts` `notePending`;
  - the refusal, an inline literal in core `engine.ts` `store()`.

**Built (the smallest record that tells them apart; never the reason's text):**
- Core (`engine.ts`):
  - `PolicyRequest.store.locationUnread?: boolean`, type-checked when present.
  - `LOCATION_REFUSAL`, today's words now as a constant.
  - `LOCATION_UNREAD_REFUSAL`.
  - The decision is otherwise identical; a test holds this.
- Library:
  - `resolve.ts`: `locationUnread(mime, extracted)` and `Resolution.locationUnread?`.
  - `proxies.ts`: `ProxyPlan.unread?`, true only when no file's location was found.
  - Plumbing: `storeRequest(p, hasLocation, locationUnread)`, `CreateSourceOptions.locationUnread`, `addCapturedOriginal` / `addOriginalAsset` `locationUnread`.
  - `common.ts`: `LOCATION_UNREAD_REASON` and `locationNote(unread)`.
  - Used in `attach.ts` (new source, and a file dropped onto a source), in bulk `run.ts` (create, merge, update; helper `locatedUnread`), and in `consent-docs.ts` (refusal only, since its note names no location).
  - `LOCATION_UNREAD_REASON` is exported from `@ao/library`.
- Files stored before this change: the note is said only when the item is stored and is not re-derived, so nothing old changes.
- Nothing re-reads the details (not built, as briefed).

**Researcher-visible sentences (new):**
- note: "This file's details could not be read, so the app treats it as if it contained location data. It was stored as this project's rules allow; its viewing copy, with the location coarsened or removed, will be made once the media helper is available."
- refusal: "This file's details could not be read, so it is treated as if it contained location data, and location data requires encryption or locationMetadata: keep."

**Tests (all seen failing first; the library ones were also run with only the library change undone, and 4 of 5 failed as expected):**
- `core/engine.test.ts` "FR-787: a file whose details could not be read is refused in words that say so; the decision is otherwise the same".
- `library/import/attach.test.ts`, describe "FR-787…":
  - The note's form.
  - Encryption off with strip: refused with the new words on a new source and on a drop onto a source; a located TIFF keeps today's words; a file without location is stored; the audit's deny reasons match and the raw error text is absent.
  - An encrypted coarsen project: a located file gets today's note, an unread one the new note.
- `library/import/bulk/bulk.test.ts`, describe "FR-787…": the refusal in an off project; no worker gives the new note in `notes` and `fileNotes`.
- `library/repo/fieldwork.test.ts` "FR-787: encryption off and locations coarsened: a photo whose details could not be read…" (consent form).

**Existing tests changed:** in `packages/library/src/import/attach.test.ts`, "I2: when exiftool cannot read a photo, it is treated as having location data (fail closed)" and "I-2: an exiftool result carrying an Error counts as unreadable…" now expect `LOCATION_UNREAD_REASON` where they expected `LOCATION_REASON`. This is exactly the behaviour FR-787 changes; their other assertions are unchanged.

## NEEDS A RULING
1. **FR-692.**
   - Adding the approver would touch:
     - the PUT route, with a new optional field such as `approvedBy`;
     - the library's `setGovernance` options: required for a repair by the R421 a test, and recorded in the audit, sealed in an encrypted project as the reason is (R362/R369);
     - the UI client's `putGovernance` signature, and the screen's `confirmReason`/`save`, which would stop folding "(by)" into the reason;
     - `@ao/shared` for the request type;
     - tests in all four places.
   - The refusal sentence would also need settling. Today the repair refusal is the library's "The project's rules file is missing/cannot be read, so putting rules back needs a reason", and the screen keys on "needs a reason".
   - Options:
     - (a) Add the field as above. An old client that sends no field is refused on a repair only.
     - (b) Leave it listed.
   - Recommendation: (a) as its own small task, since the screen already asks for the approver.
2. **FR-787, the sibling refusal.** In a project that hides locations with `atRest: optional` and no encryption, `LOCATION_NEEDS_ENCRYPTION` (core `engine.ts:77`, used at `library/repo/mutate.ts:378`) says "This project hides locations, so files with a location can only be stored in an encrypted project." For an unread file this overstates in the same way. Options: leave it; or with `locationUnread` (now on the request) say "This file's details could not be read, so it is treated as if it had a location, and this project hides locations, so such files can only be stored in an encrypted project." Recommendation: the second, using the same flag.
3. **FR-636 wording.** The exception sentence ends "The exception is at: exceptions.N.control." I chose the rules-file key, as the ruling asks for code and key. A friendlier form would name the exception's control (user text), which the answer does not carry today.

## Found beyond the brief
- FR-636's premise ("no caller outside core; said nowhere") had already been partly closed by FR-A18: the raw warnings were shown. That is why the coded notes replace the raw lines on screen, with the raw lines kept as a fallback for an older service.
- `ProxyQueue.pendingNote` (`import/proxies.ts:204`) returns `LOCATION_REASON` and has no caller.
- The bulk `planFor` and `pendingForAdded` copy `located` but not `unread`. This is harmless, because only `proxies` is used there.

## Runs (last summary line each)
- core `merge.test.ts`: 56 passed. core `engine.test.ts`: 145 passed. Later, by mistake, I ran the `src/governance` directory (several small files) in one command: 222 passed.
- shared/core/ui/library-service typecheck after FR-636: all exited 0. core/library/library-service typecheck after FR-787: exited 0.
- service `server.test.ts` (full, after FR-636): 2 failed / 166 passed. The 2 are "POST /cite…" and "R390 (c): POST /bibliography…", both answering 503 "The citation styles are not installed." (`pnpm fetch-csl` has not been run in this worktree). They are unrelated to this batch, and the FR-636 test passed in that run.
- ui `GovernanceSettings.test.tsx`: 93 passed. Some MSW "unmatched request" warnings were printed for retention and protocol documents; no test failed.
- library:
  - `attach.test.ts`: 72 passed
  - `bulk/bulk.test.ts`: 105 passed
  - `repo/fieldwork.test.ts`: 32 passed
  - `zotero-web.test.ts`: 95 passed
  - `device.test.ts`: 28 passed
  - `consent-docs-abandon.test.ts`: 5 passed
  - `bulk/bulk-abandon.test.ts`: 50 passed
  - `attach-closing.test.ts`: 5 passed
  - `watch.test.ts`: 144 passed
  - `repo/audit-reasons.test.ts`: 32 passed
  - `in-library.test.ts`: 32 passed
  - `zotero-local.test.ts`: 84 passed, 1 failed. The failure was the time limit "1 MB <img> flood converts in under 1 s"; it passed when re-run alone (1 passed).
- `git status --short`: empty. No CSS was touched.

minor (deferred): the bulk `planFor`/`pendingForAdded` do not carry `unread`, which is unused there.
