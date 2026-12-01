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

## Fix round (R770)

A fresh implementer, branch `r21-i-rules-details`, from 8149778. One commit per finding:
- 1a46164 Important (FR-636 sentence)
- 547f705 FR-787's other refusal (`LOCATION_NEEDS_ENCRYPTION`)
- 698a2c7 Minor 6 (the unread note)
- 7e204b9 Minors 1 and 2 (notes bounded; "and N more." once)
- db7ffd4 Minor 3 (malformed notes)
- cc3f918 Minor 4 (bulk merge and update tests)
- 7e5401d Minor 5 (the test's name made true)
- 916664a Minor 7 (`pendingNote` removed)

### Important — the unknown-exception sentence (FR-636)
- `packages/shared/src/api/governance.ts:59-60`: the sentence changed as ruled. The schema's comment (`packages/core/src/governance/schema.ts:319-320`) says the same.
- Tests:
  - `packages/core/src/governance/merge.test.ts`, "FR-636 (R770): with a profile selected, an exception naming a misspelt rule waives nothing…". It uses `profiles: [hipaa]`, `atRest: off` and an exception on `encryption.atrest`. The note is `exception-unknown-control`. The policy has `atRest: required`, with violations on `encryption.atRest` and `sharing.locationMetadata`. Every rule and every violation equals the same file without the exception (the policy's own `exceptions` list aside). Spelt correctly, `off` applies.
  - This test pins what the engine already does, so it passed at once; the review's probe had shown the same.
  - The sentence itself is pinned word for word in `packages/ui/src/screens/GovernanceSettings.test.tsx`, in the first FR-636 test. **It failed first**: it received "…and the rules apply as written…".

### FR-787's other refusal (`LOCATION_NEEDS_ENCRYPTION`)
- Core `engine.ts:86`: `LOCATION_NEEDS_ENCRYPTION_UNREAD`, exported from `@ao/core` (`index.ts:71`).
- `packages/library/src/repo/mutate.ts:379-383`: `enforceConditions(…, locationUnread = false)` picks the words.
- `mutate.ts:439` passes `req.store?.locationUnread === true`.
- The decision, the audit's shape and the order of the checks are unchanged.
- Tests in `packages/library/src/import/attach.test.ts`, describe "FR-787…". Both **failed first**, with `mutate.ts` alone undone; both pass now.
  - "R770: a project that hides locations but is not encrypted (optional with coarsen or strip)…". Through attach, a located TIFF gets `LOCATION_NEEDS_ENCRYPTION` and an unread PNG gets the new sentence. Nothing is stored. The audit's deny reasons are `[store, today's]` and `[store, new]`, and "timed out" appears nowhere.
  - "R770: `atRest: required` in a project that is not encrypted…".
    - Such a project cannot be created, so the rules file is written afterwards.
    - Through `repo.createSource` with `hasLocation` and with `locationUnread`, each case gets its own sentence, and the audit says the same.
- **Found:** in such a project, attach never reaches the location refusal. Its first check of the store (made with no location yet) is refused with "Governance requires encryption at rest, but this project is not encrypted" for every file. The test holds that too. No change was made there.

### Minor 6 — the unread note
- `packages/library/src/import/common.ts:21-29`: both notes are now written out whole, and the shared `LOCATION_NOTE_REST` is gone. `LOCATION_REASON` is unchanged, word for word.
- Changed test: `attach.test.ts` "the note: its own first sentence, then the rest of the existing note" is now "the note: its own first sentence, and it promises no viewing copy that may not be made (R770); a located file's note is unchanged". It pins both notes word for word. It **failed first**.
- The other tests that hold the unread note use the constant `LOCATION_UNREAD_REASON` and needed no change: attach I2 and I-2, the FR-787 attach tests, and the bulk tests.

### Minors 1 and 2 — the notes bounded; "and N more." said once
- `@ao/shared` (`api/governance.ts:67`): `andMoreText(n)`.
- New optional answer field `notesMore?: number` (`:34`): how many notes beyond those sent. It is absent when none were left out. It is a new field, added rather than a changed one; without it the screen could not say a true N.
- Service (`apps/library-service/src/routes/governance.ts`):
  - `notes` is cut to `MAX_LINES`, with `notesMore` (`:88-96`).
  - `MAX_LINES = GOVERNANCE_NOTES_SHOWN` (20, `:126`).
  - `capped` uses `andMoreText` (`:137`).
- Screen (`GovernanceSettings.tsx`):
  - `readabilityOf` keeps `notesMore` only when it is a positive whole number (`:667`).
  - The count shown is the notes beyond 20 plus `notesMore` (`:734`), said by `andMoreText` (`:748`).
- Tests, all of which **failed first**:
  - `packages/shared/src/shared.test.ts` "R770 (FR-636, R397 b): what follows a bounded list, said once".
  - `server.test.ts` "FR-636: the answer carries each warning…" (extended): 23 unknown exceptions give 20 notes, `notesMore: 3`, and warnings[20] === `andMoreText(3)`. A file with no notes has no `notesMore`.
  - Screen "R770: a service that sends twenty and says how many more…" gives "and 5 more.".

### Minor 3 — malformed notes
- `GovernanceSettings.tsx:680` `isNote`: `readabilityOf` keeps only objects whose `code` and `key` are strings.
- Test "R770: a malformed or newer element of the notes shows nothing and takes nothing down…" uses `[null, {}, {code:"x"}, {code:"legal-basis-old-name", key:5}]` and one good note. Only the good sentence is shown, there is no "undefined", and the screen stays up.
- It **failed first**: "Cannot read properties of null (reading 'code')", and the screen went down.

### Minor 4 — bulk merge and update
- `bulk.test.ts`, describe "R770 (review Minor 4): a merge into an existing source and an update of one". It has two tests, merge and update. In each, the exif reader fails.
  - An encrypted coarsen project with no media worker: `notes` and `fileNotes` carry `LOCATION_UNREAD_REASON` and not `LOCATION_REASON`.
  - Encryption off: the failure is `LOCATION_UNREAD_REFUSAL`.
  - "timed out" appears nowhere.
- The tests cover code that already works, so they passed at once.
- Proof that they reach the paths: with `unread` forced to false at `run.ts:2306` (merge) and `:2423` (update), both failed. The original was restored from a copy, and `git status` was clean apart from the test.

### Minor 5 — the test's name
- `bulk.test.ts` "encryption off + coarsen: refused in words that say the details could not be read (a located photo keeps today's)".
- The run now holds IMG_0001.tif, whose read gives a location, beside IMG_0002.tif (other bytes), whose read fails. It expects `LOCATION_REFUSAL` and `LOCATION_UNREAD_REFUSAL` respectively.
- With the engine forced to always give the unread words, it failed (the engine was restored from a copy).

### Minor 7 — `ProxyQueue.pendingNote`
- A search of the whole repository (node_modules aside) found no caller, so it was removed. `LOCATION_REASON` is no longer imported there; `proxies.ts:34` now imports only the type.
- Typechecks of core, shared, library, library-service, ui, cli, desktop and browser-extension all exit 0.

### Sentences a researcher sees, new or changed (word for word)
- "An exception in this project's rules file names a rule the app does not know. The app does not use it: it waives nothing, and every rule applies as if the exception were not there. The exception is at: {key}."
- "This file's details could not be read, so it is treated as if it had a location, and this project hides locations, so such a file can only be stored in an encrypted project."
- "This file's details could not be read, so the app treats it as if it contained location data. It was stored as this project's rules allow; the app will try to make its viewing copy, with the location coarsened or removed, once the media helper is available."
- "and N more." is unchanged in words; it now lives once, in `@ao/shared`, as `andMoreText`.

### Existing tests changed
- `attach.test.ts` "the note: its own first sentence…" was renamed and now pins both notes word for word (Minor 6).
- `bulk.test.ts` "encryption off + coarsen: refused in words that say the details could not be read (a located photo keeps today's)" now runs a located photo as well (Minor 5).
- `server.test.ts` "FR-636: the answer carries each warning…" was extended with the bound. Nothing in any of these was loosened.

### Runs (single files, nice 10; last summary line)
- core: `merge.test.ts` 57 passed; `engine.test.ts` 145 passed.
- shared: `shared.test.ts` 16 passed.
- ui: `GovernanceSettings.test.tsx` 95 passed.
- service: `server.test.ts` 2 failed | 165 passed | 1 skipped. The 2 are the known citation tests, "POST /cite returns an APA string; GET /styles searches styles" and "R390 (c): POST /bibliography refuses a dest…", which fail for want of the styles file.
- library:
  - `attach.test.ts` 74 passed
  - `bulk/bulk.test.ts` 107 passed
  - `repo/fieldwork.test.ts` 32 passed
  - `zotero-web.test.ts` 95 passed
  - `device.test.ts` 28 passed
  - `zotero-local.test.ts` 85 passed
  - `repo/audit-reasons.test.ts` 32 passed
  - `attach-closing.test.ts` 5 passed
  - `consent-docs-abandon.test.ts` 5 passed
  - `watch.test.ts`: 1 failed | 143 passed. The failure is "status is coalesced to one per second during a burst of 2,000 files" (`until` "timed out"). It failed again alone, with the load average at 16 on 4 cores. It uses a stub attach (`quickAttach`) and touches no code this round changed; the first implementer saw it pass. See the last line.
- Typechecks: core, shared, library, library-service, ui, cli, desktop and browser-extension all exit 0.
- `git status --short`: empty.
- `watch.test.ts` "status is coalesced…" was re-run alone a third time at the end (load average 11.6): it failed again, with the same `until` time-out waiting for 2,000 files to come in. I did not run it at the base commit, because that would mean leaving this worktree. It is left for the coordinator's verification run.
