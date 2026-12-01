# Round 20, batch C — review (FR-707, FR-672, FR-673)

Worktree `.claude/worktrees/kg-3a`, branch `r20-c-notes`, `ed9d4b6..1a71aa6`. Every probe and mutation was restored; `git status --short` is empty.

## Verdict: READY WITH FIXES

## Critical
None.

## Important

**I1. FR-672: the advice "To go on, change “Encryption at rest” below" is false. The save it points to is refused.** (`packages/shared/src/api/governance.ts:341`, and the second half of :342 whenever both kinds are unmet.)

How the save is judged: `setGovernance` (`packages/library/src/repo/governance-edit.ts:169-207`) writes the rules through `runMutation` as a `store` under the project's CURRENT rules. Those rules require encryption, so the save gets an `encrypt` condition and a project that is not encrypted refuses it. Only a missing file or one that cannot be read takes the repair path (`unreadablePolicyFallback`). An empty file is readable, so it does not.

Probe through the real service (a probe test in `server.test.ts`, since removed), in a project that is not encrypted with an empty `governance.yaml`:
- PUT `encryption: {atRest: optional}` alone → 400: "This project contains identifiable data and pseudonymizes file names; that needs an encrypted project".
- PUT with both encryption optional and `pseudonymizeFileNames: false`, with a reason → **403 POLICY_DENIED: "Governance requires encryption at rest, but this project is not encrypted"**.
- PUT with `pseudonymizeFileNames: false` alone → 400: "Governance requires encryption at rest, …".
- `profiles: [hipaa]` with `atRest: optional` (unmet `["encryption"]`) → any PUT gets 403 with the same reason. Changing the select would not help in any case, because the profile's minimum keeps encryption required.
- The pseudonymise-only case does work: rules `encryption: {atRest: optional}` → unmet `["pseudonymize-names"]`, and PUT with `pseudonymizeFileNames: false` → 200 with `unmet: []`.
- A deleted file (the repair path) → 200.

So in the named case, and in every "encryption" case, the screen sends the person to a change the app refuses. The UI test "gone after a save that meets them" (`GovernanceSettings.test.tsx`) mocks a PUT that succeeds in exactly that case, so it asserts something that does not happen.

Smallest fix:
- Words only, since what is refused must not change. For "encryption", drop the "change … below" clause. Say that while these rules require encryption, the app also refuses changes to them in this project, and keep the new encrypted project as the way on.
- Say the "Pseudonymise … below" advice only when "encryption" is not also unmet. Or give its line a variant for when both are unmet.
- Change the UI test to match.

The coordinator chooses the words.

## Minor (8)
1. **`ReviewQueue.test.tsx`, "FR-673: readable rules: no such note".** It waits `await new Promise((r) => setTimeout(r, 50))` and then asserts an absence. That is a real-timer sleep, which the house rules forbid. Fix: wait for the policy read's answer to have rendered, for example a marker the read sets, or `findBy` on something that the read changes.
2. **The review queue reuses the IMPORT sentence ("nothing can be imported here").** Deciding an entry is a change, and with unreadable rules the service refuses it as "Policy could not be evaluated: …" (`mutate.ts:427`). The sentence is true but says less than what happens. `GOVERNANCE_UNREADABLE_TEXT` ("refuses every capture, import, change and export") covers it.
3. **FR-672: "the reason the refusals already give".** Under the default rules, an attach or an import is refused first with "Record a legal basis for identifiable data before storing it" (probe: `/attach` gives `outcome: failed` with that reason, and `/import` gives 403 with it). The legal-basis check comes before the conditions in `engine.ts:235`. So a capture's refusal may not carry the reason the note quotes. Backups and tags are refused with the encryption reason (probe). This is acceptable, but worth knowing when the words are chosen.
4. **FR-707: the cloud answer rides on the room look** (`routes/libraries.ts:159`, `Promise.all`). The note is emptied after an error and after `ROOM_ANSWER_LIMIT_MS`. A slow free-space look therefore hides a cloud answer that the typed path alone gives at once, and the silence then reads as "fine". Fix: answer the path-only classification without waiting for the room, or keep the note after a time-out when the typed path alone classifies as cloud.
5. **FR-707: no test for a folder merely named "Dropbox" elsewhere.** By reading, `location.ts:89` recognises only `~/Dropbox`, plus `~/Library/CloudStorage/*`, iCloud and the OneDrive variables, so `/Volumes/X/Dropbox` gives no note. That is right, but nothing pins it.
6. **The refusal reason still lives in three places.** `governance-edit.ts:155` and `backup.ts:1297` write it as their own literals, besides the new constant. The report notes this.
7. **Popup, only-project case.** It shows "No project allows browser capture. Allow it in a project's rules in the desktop app." next to "<name>: This project's rules cannot be read …". The test asserts both. The first line's advice is beside the point for that project.
8. **`ReviewQueue.lookUp.test.tsx`, "off until the time comes, then ready by itself"** (not touched by this batch). It uses a real 300 ms window (`Date.now() + 300`), so it is uncertain under load. This was there before the batch.

## Answers to the dispatch

**FR-707's replacement sentence.**
- Statement 1 ("copied to the cloud service") is true. The folders `classifyLocation` calls `cloud_folder` are iCloud Drive, `~/Dropbox`, every `~/Library/CloudStorage/*` and the OneDrive variables; these are sync roots.
- Statement 2 is TRUE as to the rules. `DEFAULT_GOVERNANCE.residency.allowed = ["device", "removable"]` (`core/src/governance/schema.ts:213`). The engine refuses `cloud_folder` in `residencyProblem` (`engine.ts:278`).
- But statement 2 is ENFORCED only when the library is moved (`move.ts:611`), backed up (`backup.ts:1206-1276`, `locate` on the Backups folder) or restored (`restore.ts`). It is not enforced when a project is created, nor on capture, import or store. Those actions carry no location (`engine.ts:220`, `store` has no residency check). So a library made in a cloud folder takes data freely, and its backups are then refused by default. The sentence makes no claim about enforcement, so it is not false. It could say the consequence ("its backups will be refused") if the coordinator wants that.
- Statement 3 is true: the defaults allow the device and removable drives, and a network drive is rightly not offered.

**Detection.** It is the Move screen's own: `classifyLocation` on the typed path, then `locate` (the real path), with a cloud folder winning. A mutation that removes the real-path step fails the route test's link case. `cheapLocationEnv` gives the same cloud answer as `defaultLocationEnv`, because mounts play no part in cloud detection.
- Only the UI and the tests read the answer of `POST /libraries/folder-room`: `packages/ui/src/api/library.ts:390`, the LibraryChooser tests and `library-place-routes.test.ts`. The desktop shell and e2e do not read it. No exact comparison breaks.
- The note does not block Create. `aria-describedby` is set only while the note is shown, and focus is not moved.

**Can an existing project be encrypted?** No. There is no route, library function or screen for it. Encryption is chosen only at creation (`NewProject.tsx:608`, `POST /projects`). A restore of a backup is no way round either, because backups are refused in such a project. So "a new project that is encrypted" is the only way, and that part of the advice is complete.

**A locked project in the extension.** Probe: an encrypted project with browser capture allowed, locked. `GET /projects` as the extension gives `{id, name, captureMethods: ["manual_upload", "browser_capture"]}`, the same as when it is unlocked and the same as before the batch. It has no `rulesUnreadable`, because `governance.yaml` is read in plain text (`readGovernance`). So the extension is told nothing new and nothing false about a locked project. `GET /projects/:id/governance` for the locked project gives 200 with `readable: true, unmet: []`: nothing false. The rules' text was already served before the batch.
- The field is sent only on the `req.caller === "extension"` branch (`routes/projects.ts:120`).
- The popup renders the project's name as React text in `<span dir="auto">`, with no HTML.

**The FR-672 cases through the service** (probe).

| Case | `unmet` |
|---|---|
| empty file, project not encrypted | `["encryption", "pseudonymize-names"]` |
| `atRest: optional` with `containsIdentifiable: false` | `[]` |
| `{atRest: optional}` only | `["pseudonymize-names"]` |
| `atRest: "off"` | `["pseudonymize-names"]` |
| hipaa profile with `atRest: optional` | `["encryption"]` (the profile minimum counts) |
| encrypted, unlocked or locked | `[]` |

- Both screen labels exist: "Encryption at rest" (`GovernanceSettings.tsx:466`) and "Pseudonymise file and folder names" (:406). Saving the change is the problem (I1).
- The two refusal reasons are byte for byte those of `ed9d4b6` (compared: 73 = 73 bytes, both equal).

**What causes the `ReviewQueue.lookUp` failure.** Load, not the batch.
- At HEAD, alone: 31/31 three times (load 4–6).
- With `ReviewQueue.tsx` at `ed9d4b6`: 31/31 three times (load 7–8). The file was restored afterwards.
- The test that failed for the implementer has a 300 ms real-time window (Minor 8). The batch's change adds no request (the governance read already existed) and changes no order of reads.

## Mutations
| Mutation | Result |
|---|---|
| `inCloudSyncedFolder` without the real-path step | route test FR-707 fails |
| GovernanceSettings note made unconditional | both FR-672 UI tests fail, the guard included |
| `unmetRules` always `[]` | server FR-672 test 1 fails |
| `projects.ts` never sends `rulesUnreadable` | server FR-673 test fails |
| ReviewQueue note made unconditional | ReviewQueue guard fails |

## Runs (single files, `nice -n 10`), all passing
- library-service:
  - `server.test.ts`: 164, 1 skipped
  - `library-place-routes`: 9
  - `capture-routes`: 10
  - `fieldwork-governance`: 23
  - `project-recheck`: 5
- ui:
  - `LibraryChooser`: 26 · `.shell` 4 · `.firstRead` 7 · `.lostCreate` 2 · `.notices` 5
  - `GovernanceSettings`: 89 · `.backup` 6 · `.certificates` 21
  - `governance.firstReads`: 37
  - `ZoteroSync`: 62 · `Library.zotero`: 15
  - `ReviewQueue`: 130 · `ProjectReviewQueue` 26 · `.firstReads` 19 · `.look` 18 · `.lookUp` 31 (×6)
- browser-extension: `Popup` 58 · `api` 29 · `real-service` 4
- library: `library-place` 19 · `repo/repo` 61
- Typecheck exits 0 for shared, library, library-service, ui and browser-extension. `lint:css` and `lint:colours` are clean.

## Not checked
- A real Mac: iCloud, Dropbox and OneDrive `CloudStorage` paths, and a picked folder through the Tauri dialog.
- VoiceOver's reading of the polite cloud note and of the FR-672 alert.
- No end-to-end run, as instructed.

## Second look (after 1f83a87)

### Verdict: READY

No new Critical or Important. Two new Minors. `git status --short` is empty; every probe and mutation was restored.

### What holds

**1. FR-672 (I1 closed).** I re-ran the probes through the real service; every sentence is now true in each case.

| Case | `unmet` | Lines shown | Service behaviour |
|---|---|---|---|
| empty file, project not encrypted | `["encryption","pseudonymize-names"]` | the encryption line first, then the variant without advice | the 3 rule saves get 400 / 403 / 400 (pinned in `server.test.ts`) |
| `atRest: optional`, `containsIdentifiable: false` | `[]` | none | — |
| hipaa minimum with `atRest: optional` | `["encryption"]` | the encryption line | attach refused with the encryption reason; backup 403; tag 403; PUT 403 ("refuses a change to these rules as well" is true) |
| `{atRest: optional}`, legal basis off | `["pseudonymize-names"]` | the line with "change … below" | attach refused with the pseudonym-map reason; backup 200; tag 200; the advised PUT 200 with `unmet: []` (pinned) |
| encrypted, locked or unlocked | `[]` | none | — |

- "A project cannot be encrypted after it is made" is true: there is no route or screen for it.
- The UI test that mocked a save the service refuses is gone. The new UI tests assert the order (the encryption line first) and that no "change … below" appears when both rules are unmet.

**2. FR-707 sentence.** It is the ruled sentence, word for word, pinned in `shared.test.ts`. "its backups there would be refused" is true: `backup.ts` runs `locate` on the Backups folder, and the default residency refuses `cloud_folder`.

**3. The note no longer depends on the room look. Your ruling is met.**
- The route always answers, within about `FOLDER_ROOM_LOOK_MS` (2 s), carrying `cloudSynced`. `freeRoomFor` never throws (`.catch(() => undefined)` plus `withinBound`), and `inCloudSyncedFolder` is bounded the same way and classifies the typed path at once. So a slow or failing free-room look on the first request still yields an answer that says cloud.
- The screen keeps a late answer past its 4 s limit (`LibraryChooser.tsx:174`). An HTTP error is asked again through `noFigure`.
- Only a service that never answers at all gives no note. No second request or route change is needed.
- Mutation: emptying the note again in the limit branch makes "R745 3: … held past its limit: the note still shows" fail.

**4. A folder merely named "Dropbox".** The test is present: `/Volumes/X/Dropbox`, a real folder outside home, and `~/Research/Dropbox` all give no field.

**5. Move plan words.**
- `STORAGE_WORDS` and `storageWords` moved verbatim to `core/governance/schema.ts:25-33` and are used by both the engine and `MoveLibrary.tsx:341`. `engine.test` 144 and `move.test` 152 pass.
- The fallback `storage of kind "…"` cannot be reached today: `Location.kind` is typed `ResidencyKind` (`location.ts:32`), and `classifyLocation` returns only device, removable, network or cloud_folder. Accepted as a fallback.
- **The e2e regex matches.** `/files, .* MB, to /` matches "N files, X.Y MB, to <words>." for every kind, because `mb()` always prints "… MB" and every kind's words follow "to ". It was not run, as instructed.

**6. The refusal reason lives once.** `backup.ts:1297` and `governance-edit.ts:156` use `GOVERNANCE_NEEDS_ENCRYPTION_REASON`. The words are unchanged (`backup-governed`'s exact assertions pass).

**7. Popup.** The general line is dropped only when every project that cannot be captured into has rules that cannot be read. Mutation: counting unreadable projects as "readable without capture" makes the R745 7 test fail.

**8. Real-clock waits.**
- The ReviewQueue guard now waits for the file-name flag, which only the rules' answer shows, instead of sleeping.
- `lookUp` "off until the time comes" is on fake setTimeout and Date. It asserts the same states as before, plus "still off 1 ms before" and "the same button". It passed 5/5 alone (load 4).

### New Minors
1. **`LibraryChooser.tsx:143`: the note is emptied on every change of the box,** even within the same cloud folder, and comes back with the next answer. The polite status may therefore read the long sentence again after each pause in typing. Fix: keep the note until the answer for the new path, as the room line does, and drop it only when that answer lacks the field.
2. **`MoveLibrary.tsx:341`: the plan states a guessed kind as fact.** When the mount list is unknown, `classifyLocation` gives `{kind: "device", certain: false}`, and the plan says "to this computer's disk." The engine itself says "may be" for an uncertain kind. The plan answer carries `certain`, so the fix is to say "to what may be {words}" when `certain === false`. This was already so before the batch, but plain words now make it read as a fact.

### Runs (single files, `nice -n 10`), all passing
- core: engine 144, loosen 13, merge 55, profiles 8.
- shared: 15.
- library:
  - backup-governed 23, backup 23, backup-r138 20
  - restore-governed 72, retention-r147 37
  - repo/audit-reasons 32
  - move 152, library-place 19
- library-service: `server.test` 166 passed, 1 skipped; `library-place-routes` 10.
- extension: Popup 61, real-service 4.
- ui:
  - GovernanceSettings 90, .backup 6, .certificates 21, governance.firstReads 37
  - LibraryChooser 30, .shell 4, .firstRead 7, .lostCreate 2, .notices 5
  - MoveLibrary 38
  - ReviewQueue 130, .firstReads 19, .look 18, .lookUp 31 (×5), ProjectReviewQueue 26
- Typecheck exits 0 for shared, core, library, library-service, ui and browser-extension. `lint:css` and `lint:colours` are clean.
