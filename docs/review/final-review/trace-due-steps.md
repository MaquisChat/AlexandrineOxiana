# Trace: the steps that make a recording "due for destruction" (read-only; checkout kg-join, branch r25-join)

Paths are relative to `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join`. UI = `packages/ui/src`, LIB = `packages/library/src`, SVC = `apps/library-service/src`.

## 1. Creating the project (UI/screens/NewProject.tsx)

Reached from the Library screen by the button "New project" (UI/screens/Library.tsx:1021-1022; off while the library is read-only or the project list is not read yet). A dialog "New project" opens (NewProject.tsx:560).

Every choice:
- Text field "Project name" (563). Empty gives "Give the project a name." (366).
- Group "Compliance profiles" (582), text "Turn on each set of rules this project must follow. You can make the rules stricter later under Governance." (583). Four tick boxes, all UNTICKED by default (`useState<Profile[]>([])`, 219): "University IRB", "GDPR", "HIPAA", "Funder DMP" (UI/screens/governanceModel.ts:11-16). Each shows a line "Requires ..." (requirementText, 106-112).
- Group "Data and encryption" (598):
  - Tick box "This project holds identifiable information about people" (601). DEFAULT TICKED (`useState(true)`, 220). Hint under it: "Names, faces, voices or anything else that identifies a person. File and folder names are then pseudonymised, and the list of pseudonyms is kept encrypted." (604).
  - Tick box "Encrypt this project" (608). Default ticked (`encryptChoice` true, 221). It is greyed out (cannot be unticked) when encryption is required (`disabled={mandatory}`, 607).
  - Line under it (611-613): "Encryption is required. {reasons}" or "Encryption is optional for these rules."
  - When encryption is on: warning "The project is opened with a passphrase. You will also be given a recovery code, once. Without the passphrase or the recovery code, no one can open the project." (617), fields "Passphrase" and "Passphrase again" (620, 636).
- Buttons "Create project" and "Cancel" (695, 698).

When encryption is REQUIRED (`encryptionRequirement`, 74-87): when the rules would set `encryption.atRest` to required (HIPAA does: governanceModel.ts:151), OR when `containsIdentifiable` and `pseudonymizeFileNames` are both true. The engine default is both true (packages/core/src/governance/schema.ts:238), and IRB also sets pseudonymize true (governanceModel.ts:143). So with the default tick (identifiable) and no profile, encryption is required, the box is ticked and greyed, and the line reads: "Encryption is required. The project holds identifiable information, so its list of pseudonyms must be kept encrypted." (NewProject.tsx:84, 612).

What the person types for an encrypted project: a passphrase, twice. Refusals: "Choose a passphrase for the project and enter it twice." (367); "The two passphrases do not match. Enter the same passphrase in both fields." (369); at most 1024 characters (368). After "Create project" a second view shows the recovery code once: button "Copy recovery code", tick box "I have saved the recovery code", button "Done" (disabled until ticked) (UI/components/RecoveryCodeStep.tsx:119-136). The dialog cannot be closed before that. A new encrypted project is unlocked right away (the key is put in the key ring at creation, LIB/repo/projects.ts:~193 `core.keyRing.add`). The passphrase is asked again only to unlock later (section 7).

Simplest set of choices giving identifiable sources: type a name, tick no profile, leave "This project holds identifiable information about people" ticked, keep "Encrypt this project" ticked, type a passphrase twice, "Create project", tick "I have saved the recovery code", "Done".

Plain (not encrypted) AND identifiable: NOT possible from this dialog. If the identifiable box stays ticked, encryption is forced (above); the service also refuses an unencrypted create with identifiable+pseudonymise: "This project contains identifiable data and pseudonymizes file names; the pseudonym map must be stored encrypted, so enable encryption for this project" (LIB/repo/projects.ts:103-108). Unticking the identifiable box lets the box "Encrypt this project" be unticked ("Encryption is optional for these rules.") but then the rules get `identifiability.containsIdentifiable: false` (NewProject.tsx:65) and every source is NOT identifiable, hence never due (see 2). Whether the Governance screen could later make a plain project identifiable: NOT DETERMINED, not needed.

## 2. When is `provenance.identifiable` true?

It is taken from the project's rule `identifiability.containsIdentifiable`, nothing on the Import screen. Proof: `storeInputs` (LIB/import/common.ts:80-97): `identifiable = policy?.identifiability.containsIdentifiable ?? true`, then used for the provenance of an attached file (LIB/import/attach.ts:384-390, `itemProvenance(... identifiable ...)`) and of a wizard import (LIB/import/bulk/run.ts:704, 2005-2009, 3177). No control on the Import wizard or the drop zone asks about it (checked StepSource.tsx, StepOptions.tsx; the only mention is the project's policy). The Governance screen has the same rule as tick box "This project holds identifiable data" (UI/screens/GovernanceSettings.tsx:422), under the card "Identifiability". Note the fallback `?? true`: if rules cannot be read the source counts as identifiable.

What else the import needs before it is allowed (engine `capture` and `store`, packages/core/src/governance/engine.ts):
- Capture method `manual_upload` must be enabled: it is in the default list (schema.ts:244). OK by default.
- If the rule `protocol.requireBeforeCapture` is on (the "University IRB" profile turns it on, governanceModel.ts:142) and no protocol number is recorded: the refusal "An approved protocol number is required before capture" (engine.ts:202). Also "Protocol expired on ..." / "Protocol approval starts on ..." (209, 214).
- If the rule `consent.requireLegalBasis` is on (the "GDPR" profile turns it on, governanceModel.ts:147; Governance tick box "Every identifiable source records its legal basis", GovernanceSettings.tsx:425) and the source is identifiable and no legal basis is recorded: the refusal "Record a legal basis for identifiable data before storing it" (engine.ts:249-251). The basis a drag-and-drop or wizard import uses is `consent.defaultLegalBasis["manual-upload"]` (LIB/import/common.ts:54, 93-95). I searched the UI for a place to set that key: there is NONE. The Governance screen's default legal bases are only for web captures (key "social-media", label "Default legal basis for captures from the web ...", GovernanceSettings.tsx:876) and typed references (1104); the screen text in governanceModel.ts:283 is only about web capture. So with GDPR ticked, an identifiable project cannot take a file from the screens. (The raw rules editor on the Governance screen might allow typing it: NOT DETERMINED, not looked at.)
- No consent record is demanded by the engine for a plain file import (`consent.requireStatus` is a separate tick box, GovernanceSettings.tsx:424; I did not trace whether it blocks an import: NOT DETERMINED, it is off by default as far as the shown default policy goes, schema.ts:238 region not fully read for `consent`).
- Therefore: choose NO compliance profile in the test project. Then nothing more is needed.

## 3. Importing one recording

Two ways. For ONE file the drop zone is shorter.

A. Drop zone on the Library screen (UI/components/DropZone.tsx, mounted Library.tsx:1225; section named "Attach files to {project name}"):
- Text "Drop PDFs, EPUBs, images, audio or video here to attach them." (DropZone.tsx:149). Buttons: "Choose files…" (only inside the desktop app: native file picker, 152-154) and "Attach files…" (157), which opens a box "File paths, one per line" with buttons "Attach" and "Cancel" (161-166). A dropped file also works.
- The file is always COPIED into the library: attach stores the original with `handling: "copy"` (LIB/import/attach.ts:402). There is no link choice on this route. A copy is what makes it eligible (a linked file is never due).
- Result lines under the drop zone, e.g. "{file} — Added as a new source" (Library.tsx:124, 1263), or "Stored; it needs review" with a link "needs review" (127, 1263-1268), or "Not added: {reason}" (128). A refusal shows the engine sentence from section 2 as the reason.
- This route does NOT start a transcription (no transcription code in LIB/import/attach.ts).

B. Import wizard (Library header link "Import", Library.tsx:901-903, shown only when the project is unlocked and the library writable). Steps (UI/screens/import/ImportWizard.tsx:34-42): Source, Scan, Identify (runs during Scan and Run), Review, Options, Run, Report and undo.
- Source: drop-down "Project"; radios "Import from": "Folder", "ZIP archive", "Zotero library", ..., "Camera or phone folder" (StepSource.tsx:36-44). There is NO single-file choice: the person must point "Folder path" at a folder holding the recording (typed absolute path or the picker), then "Scan". Then "Next" through Scan and Review.
- Options: legend "Files": radio "Copy into the library" (DEFAULT, "Recommended. Files are stored, protected and backed up with the project.") and radio "Link in place" ("Files stay where they are; the library only points to them."). For a project that requires encryption "Link in place" is greyed out: "Not available: this project keeps its files encrypted, so they are always copied." (StepOptions.tsx:35-43). Default options: copy, merge duplicates, OCR on, transcribe OFF (StepOptions.tsx:18). Legend "After import": tick boxes "OCR scanned PDFs" and "Transcribe audio and video" (off by default) (88-96). Button "Start import" (ImportWizard.tsx:406).
- So the wizard can start the transcription itself: tick "Transcribe audio and video". Whether the transcription then runs and finishes (media helper, speech model installed): NOT DETERMINED here.

Starting the transcription after route A (from the earlier trace and re-checked): on the Library list the source title opens the source (UI/components/SourceTable.tsx:98); the source page shows a link "Play the recording and transcribe it" (UI/components/TranscriptLink.tsx:34-36; shown only for an original audio/video asset not destroyed, line 24-27); the Transcript screen has section "Transcribe again", drop-down "Speech model", button "Re-transcribe" (UI/screens/TranscriptViewer.tsx:959, 969, 981), which is off while a job runs or when the chosen model is known not installed (978). Whether the model is installed on the owner's Mac: NOT DETERMINED.

## 4. The date

- The field: card "Retention and destruction", date input labelled "Destroy raw data after" (GovernanceSettings.tsx:460-469). The input is `type="date"` with NO `min` attribute: the screen does not limit to the future. I found no past-date check in the screen, the schema (packages/core/src/governance/schema.ts:70-73 only checks the form YYYY-MM-DD and that it is a real date), the loosening check, or the service PUT route (searched for "past" wording: none). A past date is therefore accepted. (The macOS date picker: the person may need to type or pick yesterday or earlier; not proven.)
- `isDue` (LIB/retention-date.ts:13-17): for a plain date, it is due when the calendar date of "now" in the project's zone is the same as or later than that date (`localDate(now, tz) >= date`). So YESTERDAY is due today, and TODAY's date is due today (from 00:00 of that day in the zone). Zone: the project's saved time zone when set; otherwise UTC for the retention date (`dateRuleZone`, packages/core/src/model/project.ts:104-108; the screen says it too: "No time zone is set: protocol dates in this computer's time zone, the retention date in UTC.", GovernanceSettings.tsx:1368 region, hint 1357-1360). Because of UTC, a date of today in the Mac's own zone may not be due yet late in the evening or early morning; YESTERDAY or earlier is safe.
- Reason dialog: a first date where none was saved is NOT looser (UI governanceModel.ts:199-202: `next` set and `prev` empty gives false), so no "Record a reason" dialog. A date earlier than the saved one is also not looser. Only a LATER date than a saved one, or clearing it, asks (dialog "Record a reason": "Reason", "Approved by"). With a profile (`belowProfile`, governanceModel.ts:224-229) a reason is asked only when the value is emptied (kind "present", Funder DMP) or looser than a minimum; setting a date does neither.
- Profiles: Funder DMP lists `retention.rawDataDestroyAfter` as "present" (governanceModel.ts:159), shown as "Required by Funder DMP" beside the field (GovernanceSettings.tsx:469, 771-775). It requires a date to exist; it does not limit it to the future. IRB, GDPR, HIPAA do not mention it.
- "Save changes" (GovernanceSettings.tsx:542): off while busy, while the text equals the saved text, or when read-only/locked (`off`). Beyond that, the service can refuse with "This change loosens the project's rules, so it needs a reason" (LIB/repo/governance-edit.ts:49) only for a looser change; a past first date is not refused. After a good save: "Saved." (earlier trace, line 548).
- Refreshing the list: the "Due for destruction" list is read only when the screen opens, after "Save time zone" (GovernanceSettings.tsx:1333) and after a destruction (1352). So after "Save changes" the person must leave and reopen Governance (or press "Save time zone", which also calls `load()`; not exercised, and it writes the time zone, an audited change). Reading of the engine side: GET /projects/{id}/retention returns `due` from `retentionDue` (SVC/routes/governance.ts:212-228).

## 5. Reaching the Governance screen, and back

From the Library screen header: link "Governance and records" (Library.tsx:923-925; shown whenever a project is selected, even when locked). The screen's title is "Governance" (GovernanceSettings.tsx:362-364). Back: the link "Back to library" at the top of the screen (UI/navigation.tsx:115-120; App.tsx:48 `back: true` for Governance). It keeps the project (`libraryHref(projectId)`). From the library the person opens the source by its title in the list. The Governance screen also has its own nav ("Governance", "Audit log", "Fieldwork", "Move library", "Missing files" and a "Project" picker, routes/governance.tsx:200-215).

## 6. Anything else that blocks "Destroy raw data"

Button (GovernanceSettings.tsx:1422): `disabled={!assetIds.length || !!whyId}`.
- No file due: button off, and the list says "Nothing is due for destruction." (1411).
- `whyId` set (the page's own warning, GovernanceSettings.tsx:368-372, text from UI/routes/governance.tsx:191-196): read-only library: "This library is open read-only here, so its rules cannot be changed."; locked project: "This project is locked, so its rules cannot be changed until it is unlocked." On a locked project the screen also says "This project is locked. Unlock it in the library to see and change everything in it here." (governance.tsx:236-240).
- Dialog "Destroy raw data": text "{1 raw original | N raw originals} will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept." field "Type destroy to confirm", buttons "Destroy permanently" / "Cancel" (earlier trace).
Service refusals for `POST /projects/{id}/retention/destroy` (SVC/routes/governance.ts:240-262):
- library read-only: "This library is open read-only, so nothing can be changed." (SVC/state.ts:993, READ_ONLY 409).
- `confirm` missing: "Destroying raw data cannot be undone: confirm it (confirm: true)." (246; the screen always sends it).
- nothing sent or a file not due now: "Only raw originals that are due for destruction can be destroyed." (258).
- engine, checked again inside the change (LIB/repo/destroy.ts:297-316): "These files are not due for destruction under the project's retention rule now; nothing was destroyed" (no date, date not yet reached, file not an original, or source not identifiable).
- locked project: "Project {id} is locked; unlock it with its passphrase or recovery code" (LIB/repo/errors.ts:49; destroy.ts:134 `assertUnlocked`).
On failure the screen shows the sentence in red under the button, or "The raw data could not be destroyed." (1355-1357).
Also from the engine: a LINKED file or a derived copy (transcript, viewing copy) is never in the due list (retention.ts:183, 191-194).

## 7. An encrypted project instead

This IS the simplest path (section 1). Differences: the passphrase twice and the recovery code at creation; the project is unlocked right after creation. The lock button "Lock project" is in the Library header row (Library.tsx:873-891), shown only for an encrypted project that is unlocked. After locking (or restarting), the Library shows the "UnlockProject" card in place of the sources: "This project is encrypted. Enter its passphrase, or the recovery code you saved when it was created, to open it on this computer." field "Passphrase or recovery code", button "Unlock" (UI/screens/UnlockProject.tsx:49-56). Locked: the Import/Capture links are hidden (Library.tsx:898), the Import wizard's project list marks it "(locked)" and disables it (StepSource.tsx:112-115), and Governance is read-only with the sentences in section 6. Also "New recovery code…" button beside it (Library.tsx:893-897).

## The shortest path

1. Library screen: press "New project". (proved)
2. Dialog "New project": type a name in "Project name". Leave all four compliance boxes ("University IRB", "GDPR", "HIPAA", "Funder DMP") UNTICKED (GDPR would block the import with "Record a legal basis for identifiable data before storing it", IRB with "An approved protocol number is required before capture"). (proved)
3. Leave "This project holds identifiable information about people" TICKED (it makes the sources identifiable; unticking it makes nothing ever due). "Encrypt this project" is then forced on. (proved)
4. Type the same passphrase in "Passphrase" and "Passphrase again". Press "Create project". (proved)
5. Recovery code view: press "Copy recovery code" if wanted, tick "I have saved the recovery code", press "Done". The project opens, unlocked. (proved)
6. Library screen, drop zone "Attach files to {name}": drop the recording, or press "Choose files…" (desktop app) or "Attach files…" (type the absolute path, press "Attach"). Wait for "{file} — Added as a new source" (or "Stored; it needs review"). The file is copied. (proved; the wizard "Import" needs a folder and has the box "Transcribe audio and video" unticked by default, so it is not shorter)
7. Click the recording's title in the sources list; on the source page press the link "Play the recording and transcribe it". (proved)
8. Transcript screen, section "Transcribe again": press "Re-transcribe" (off if the chosen "Speech model" is not installed). Wait until it runs; the Library's "Background jobs" shows "Transcribing recordings". (button proved; that it runs on the Mac: NOT DETERMINED)
9. Press "Back to library", then "Governance and records". (proved)
10. Governance screen, card "Retention and destruction": set "Destroy raw data after" to YESTERDAY or earlier (no minimum is enforced; the date is read in UTC unless a time zone is saved). No reason is asked for a first date. (proved)
11. Press "Save changes" (bottom of the screen) and wait for "Saved." CANNOT BE SKIPPED. (proved)
12. Press "Back to library", then "Governance and records" again (leave and reopen; CANNOT BE SKIPPED, the list is read only on opening, after "Save time zone", and after a destruction). (proved)
13. Under "Due for destruction" the recording's title should show with "(1 file)". Press "Destroy raw data": the dialog "Destroy raw data" opens. (proved)

What can stop it: GDPR or IRB ticked (section 2); identifiable box unticked (nothing due); a locked project or read-only library (button off, sentences in section 6); not leaving and reopening Governance after saving (list stays "Nothing is due for destruction."); a date of today late/early in the day because UTC; a transcription model not installed (step 8); a file imported as a link (not possible on these routes for an encrypted project).

## NOT DETERMINED
- Whether the owner's Mac has the media helper and a speech model installed, so that "Re-transcribe" starts and runs.
- Whether the raw rules editor on the Governance screen can set a "manual-upload" legal basis (no ordinary control does).
- Whether `consent.requireStatus` (tick box "Every source records its consent status") is on by default or blocks a file import.
- Whether pressing "Save time zone" is a safe substitute for leaving and reopening the Governance screen (it does call the list read, but I did not trace its other effects).
- How the macOS date picker presents a past date (the field itself has no minimum).
