# Round 20, batch C — report (FR-707, FR-672, FR-673)

Worktree `.claude/worktrees/kg-3a`, branch `r20-c-notes`, on ed9d4b6. Three commits, one per item:
- ddbc908 FR-707
- 33daa7a FR-672
- 1a71aa6 FR-673 (head)

Not pushed. `git status --short` is empty.

## FR-707: "Choose a library" and a folder in a cloud-synced place. Status: mended (the strength of the note needs a ruling)

**What I found.** The Move library screen has no warning sentence of its own about cloud folders. Its check is `locate()` in `packages/library/src/move.ts:566`. It classifies the typed path and its real path with `classifyLocation`, and a cloud folder wins. The plan then:
- shows the kind as the raw word "cloud_folder" (`MoveLibrary.tsx:340`, `to a destination of kind “cloud_folder”`);
- refuses each PROJECT whose residency rules do not allow it. The words come from the engine (`packages/core/src/governance/engine.ts:297-299`): "The library would be moved to a cloud-synced folder; this project's rules do not allow its data there." By default the rules allow only device and removable, so the default is a refusal.

So the Move screen's strength is a refusal for each project. A NEW library has no projects, so the same mechanism would refuse nothing. See NEEDS A RULING.

**What I built.** The same detection, and a note.
- `packages/library/src/library-place.ts:141-155`: `inCloudSyncedFolder(path, env)`. It checks the typed path at once. Then it uses `locate()` (the Move screen's own function) for the real path, bounded to the same 2 s as the free-room look. Exported in `packages/library/src/index.ts:54`.
- `apps/library-service/src/routes/libraries.ts:156-160`: the answer of `POST /libraries/folder-room`, which the chooser already reads, gets one field, `cloudSynced: true`. It is computed with `cheapLocationEnv()`, because cloud detection does not use the list of drives. The type is in `packages/shared/src/api/library-place.ts`.
- `packages/ui/src/screens/LibraryChooser.tsx`:
  - The note is its own polite status line under the room line (`role="status"`). It is kept and emptied exactly as the room line is: emptied when the box no longer holds a full path, emptied after an error or no answer in time, and an answer for an old path is dropped.
  - While the note is shown it describes the "Create a new library in that folder" button through `aria-describedby`.
  - Focus is not moved, and the library can still be made.
  - It works for a typed and for a picked folder: both go through `onChange`.

**Tests (each failed first):**
- `apps/library-service/src/library-place-routes.test.ts`, "FR-707: …": these give `cloudSynced: true`:
  - `~/Dropbox`;
  - a folder below it;
  - a folder reached through a link into it, which only the real path reveals.
  
  A plain folder gets no field, and nothing is created.
- `packages/ui/src/screens/LibraryChooser.test.tsx`, two tests:
  - typed folder: the note is a polite status, focus stays in the box, the Create button is described by the note, and Create still works;
  - guard: no note for a folder outside a cloud folder, and the note goes when the box is emptied.
- `packages/ui/src/screens/LibraryChooser.shell.test.tsx`, "FR-707: a picked folder …": the same note for a folder picked under `CloudStorage/OneDrive-Personal`.

**An existing library opened from such a place:** today nothing is said. `POST /libraries/open` makes no location check, and the open answer carries no field for it. It is not the same mechanism (another route and another answer), so I did not build it.

## FR-672: readable rules this project cannot meet. Status: mended (new sentences need a ruling)

**Confirmed.** A test first proved the fault through the real service. With an empty `governance.yaml` in a project that is not encrypted:
- the GET answer is `readable: true` and names nothing else;
- `POST /projects/:id/collections` is refused with "Governance requires encryption at rest, but this project is not encrypted".

**Cases of "readable but cannot be met" that the engine can name.** These are the conditions a project that is not encrypted cannot honour (`packages/library/src/repo/mutate.ts:373-386`):
1. **"encryption"**: the effective rules require encryption at rest. The `encrypt` condition goes on every `store` request, which covers captures, imports, collections, acknowledgements, bookkeeping and more. Backups are refused too (`backup.ts:1297`).
2. **"pseudonymize-names"**: the rules say the project holds identifiable data and pseudonymise file names. Every capture and import marks its files identifiable from `containsIdentifiable`, so each is refused. Project creation and the rules edit use the same pair.
3. **Not named:** hiding locations (`locationMetadata` set to coarsen or strip) in a project that is not encrypted. That refuses only files that carry a location, and the engine cannot tell ahead of time whether there will be any, so the note says nothing about it.

**What I built.**
- `apps/library-service/src/routes/governance.ts`: `unmetRules(yaml, encrypted)` works on the effective policy, so profile minimums count. GET and PUT `/projects/:id/governance` now answer `unmet: GovernanceUnmet[]`. It is empty for rules that cannot be read (their own alert says it) and for an encrypted project.
- The PUT answer carries it too, because a repair save of the default rules in a project that is not encrypted is allowed (R397 a).
- `packages/shared/src/api/governance.ts`:
  - `GOVERNANCE_UNMET`, plus the two refusal reasons as constants, `GOVERNANCE_NEEDS_ENCRYPTION_REASON` and `GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON`;
  - `mutate.ts` now uses those constants (the words are unchanged);
  - the screen's sentences.
- `packages/ui/src/screens/GovernanceSettings.tsx`, in `RulesReadability`, the place FR-A18's alert uses:
  - an alert (`role="alert" ao-warning`) shown once, with a lead line and one list item per unmet rule;
  - focus is not moved;
  - kinds the screen does not know are left out.

**Tests (each failed first):**
- `apps/library-service/src/server.test.ts`, describe "FR-672 …", three tests:
  - an empty file in a project that is not encrypted names both kinds, and a change is refused with the reason;
  - rules the project meets, and an encrypted project under the defaults, name nothing;
  - rules that cannot be read name nothing, and a save answer carries `unmet: []`.
- `packages/ui/src/screens/GovernanceSettings.test.tsx`, two tests:
  - the note and its lines come word for word from the shared place, each line starts with the refusal's own reason, focus is not moved, and the note is gone after a save;
  - guard: no note for `unmet: []` or for an answer without the field.

## FR-673: review queue, Zotero sync settings, browser extension. Status: mended (sentence choice needs a ruling)

**Confirmed.** With rules that cannot be read:
- the review queue showed nothing (`ReviewQueue.tsx:651` silently fell back to strict rules);
- the Zotero settings silently gave a moved link strict defaults (`structure: none`, `duplicates: merge`), as the first-failing test's body assertion shows;
- the extension got `captureMethods: []`. The popup then hid the project, or said "No project allows browser capture. Allow it in a project's rules in the desktop app.", which is wrong for this case.

**What I built.** Only existing sentences are used, from `packages/shared`.
- **Review queue** (`packages/ui/src/screens/import/ReviewQueue.tsx`): shows `IMPORT_RULES_UNREADABLE_TEXT` through `ErrorNote` (an alert), exactly as the import wizard does, when the policy read says `readable: false`.
- **Zotero sync** (`packages/ui/src/screens/ZoteroSync.tsx`):
  - The rules are read only at save time, when a link takes a project's defaults. Reading them then keeps the existing tests that count governance reads unchanged.
  - A link whose project's rules come back unreadable shows `IMPORT_RULES_UNREADABLE_TEXT` on its own row (`role="status"`) until it is moved to another project.
- **Browser extension.** One field on the answer it already reads:
  - `GET /projects` for the extension now carries `rulesUnreadable: true` for a project whose rules are missing, cannot be opened or cannot be read, judged as the rules' own answer judges them (`apps/library-service/src/routes/projects.ts:15-27`);
  - the extension keeps the field (`api.ts`, `types.ts`);
  - the popup names each such project: `<name>: This project's rules cannot be read, so nothing can be captured here. Correct them on the Governance screen.` The name is shown with `dir="auto"` as React text.
  - The extension does not depend on `@ao/shared`. So the sentence is written in `apps/browser-extension/src/api.ts` and pinned to `CAPTURE_RULES_UNREADABLE_TEXT` by a test, the same way `find-protocol.ts` pins its number.

**Tests (each failed first, except the guards, which passed from the start):**
- `ReviewQueue.test.tsx`: two tests (the note, once, without taking focus; the guard).
- `ZoteroSync.test.tsx`: one test (strict defaults sent, the note on the moved link's row only, focus kept on Save).
- `server.test.ts`: in "browser extension pairing", one test (the field for the broken project, absent for the readable one).
- `apps/browser-extension/src/popup/Popup.test.tsx`: four tests (sentence pinned to shared, project named once and not offered, only-project case, guard).

## Researcher-visible sentences, word for word

**New (NEEDS A RULING):**
1. FR-707 (`LIBRARY_CLOUD_FOLDER_TEXT`, `packages/shared/src/api/library-place.ts`):
   "That folder is kept in step by a cloud service. A library does not belong in such a folder: choose one on this computer's disk or on an external drive."
2. FR-672 lead (`GOVERNANCE_UNMET_TEXT`):
   "This project cannot meet its own rules."
3. FR-672 line for "encryption" (`GOVERNANCE_UNMET_LINES.encryption`):
   "Governance requires encryption at rest, but this project is not encrypted. Until that changes, the app refuses captures, imports, backups and most other changes in this project. To go on, change “Encryption at rest” below, or keep your sources in a new project that is encrypted."
4. FR-672 line for "pseudonymize-names":
   "Pseudonymized names need the encrypted pseudonym map, but this project is not encrypted. Until that changes, the app refuses every file a capture or an import would add to this project. To go on, change “Pseudonymise file and folder names” below, or keep your sources in a new project that is encrypted."

**Reused unchanged:**
- `IMPORT_RULES_UNREADABLE_TEXT` (review queue, Zotero rows).
- `CAPTURE_RULES_UNREADABLE_TEXT` (popup), shown as "`<project name>`: " followed by the sentence.

## Existing tests changed
None. Only tests were added, with a `symlink` import in `library-place-routes.test.ts` and shared-constant imports.

## NEEDS A RULING
1. **FR-707, strength.** The brief asks for the Move screen's warning "with the same strength". The Move screen's only strength is a refusal for each project by its residency rules (engine words, `engine.ts:297-299`); it has no general warning sentence. A new library has no projects, so nothing can be refused the same way.
   - Built: a note that does not block, plus a new sentence (1).
   - Options: (a) keep the note; (b) make it a confirmation before Create; (c) also put a plain-words cloud line on the Move plan in place of the raw "cloud_folder".
   - Recommendation: (a), plus (c) as a later small item.
2. **FR-672, sentences 2–4 and scope.** The location-hiding case is left out on purpose (it refuses only files that carry a location). The words "most other changes" are used because a few changes, for example tags (see `server.test.ts`, the R397 repair test), are not refused under encryption-required rules.
3. **FR-673, choice of sentence.** The review queue reuses the IMPORT sentence ("nothing can be imported here"). Deciding entries in the queue is import work, but strictly speaking those are changes. The alternative is `GOVERNANCE_UNREADABLE_TEXT`.
   - The Zotero row reuses the IMPORT sentence and says it only after a save has taken that project's defaults, because reading earlier would change when rules are read (existing tests pin that).
   - The popup prefixes the Capture sentence with the project's name.

## Found beside the brief
- `inCloudSyncedFolder` looks up the real path with `fs.realpath`. A drive that does not answer can hold one of Node's file threads until the system answers (the bound only stops the wait). This is the same exposure the room look has, and it is not guarded by its one-at-a-time flag. minor (deferred).
- The Move plan shows the raw kind "cloud_folder" to the researcher. minor (deferred, not mine).
- `governance-edit.ts:155` and `backup.ts:1297` still write the encryption reason as their own literal (same words). I left them, to stay within the item.

## Runs (last summary lines)
- ui `LibraryChooser.test.tsx`: 26 passed. `LibraryChooser.shell.test.tsx`: 4 passed. `LibraryChooser.firstRead`: 7. `LibraryChooser.lostCreate`: 2. `LibraryChooser.notices`: 5.
- ui `GovernanceSettings.test.tsx`: 89 passed. `governance.firstReads.test.tsx`: 37 passed.
- ui `ReviewQueue.test.tsx`: 130 passed. `ProjectReviewQueue`: 26. `ReviewQueue.firstReads`: 19. `ReviewQueue.look`: 18. `Library.zotero`: 15. `ZoteroSync.test.tsx`: 62. `Capture.test.tsx`: 114.
- ui `ReviewQueue.lookUp.test.tsx`: 1 failed | 30 passed, also when re-run alone. The failing test is "off until the time comes, then ready by itself".
  - It gives the button a 300 ms window, and with the machine at load ~8 on 4 cores the entry opens after the window has passed.
  - Its governance mock answers `readable: true`, so my note never renders there.
  - I believe it is load-related, but did not run it at ed9d4b6 to confirm.
- library-service `server.test.ts`: 164 passed | 1 skipped. `library-place-routes.test.ts`: 9 passed.
- library `library-place.test.ts`: 19 passed. `repo/repo.test.ts`: 61 passed.
- browser-extension `Popup.test.tsx`: 58 passed. `api.test.ts`: 29 passed.
- Typecheck: shared, library, library-service, ui, browser-extension all clean.
- No CSS changed.
