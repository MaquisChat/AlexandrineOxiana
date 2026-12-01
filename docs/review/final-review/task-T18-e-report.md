# Round 18, batch E — FR-770 (a destruction certificate a person can read): report

Branch `t18-e-certificate`, worktree `.claude/worktrees/kg-4`, base 765e02b, head **d50c529** (one commit). Not pushed.

## The facts found

**Storage.** `Projects/<p>/retention/destruction-<YYYY-MM-DD HHmm>.json` (mode 0600), sealed as `.json.enc` with the project key in an encrypted project (`packages/library/src/repo/destroy.ts:150-158`, name rule `:33`). Each later fact is a separate amendment file beside it, `<stem>.amendment-<n>.json[.enc]` (`destroy.ts:40-45`, written by `amendDestruction` `:185-206`). Neither is ever rewritten. Content: `retention.ts:403-430` (certificate: `at`, `actor`, `assets`, `backups: {status, containing, deleted}`, `oldCopies`, `notice`); amendment `retention.ts:922-941` (`number`, `at`, `backups: {…, status}`).

**Verification.** A sha256 over the file's JSON text (`certificateText` = `JSON.stringify(c, null, 2) + "\n"`, `destroy.ts:36`; the plaintext, also when sealed). The sha256 is recorded in the governed change's audit event (op `retention.destroy`, `destroy.ts:160-168`; each amendment's in its op `retention.backups` event, `:203`), and the audit log is a hash chain. On read, `onDisk` (`retention.ts:547-572`) compares `sha256(bytes)` with the sha256 the folded audit log holds (`auditedDestructions`, `destruction-record.ts:132`) and says any disagreement in `problem`; `listDestructions` also verifies the chain (`retention.ts:631`). Certificates the log does not record (older builds') are listed with `verified` only if their hash appears in a `retention.destroyed` event (`retention.ts:648-667`).

**Where a person SEES one.** Only one place: the Governance screen, card "Retention and destruction", section "Destruction certificate", shown right after "Destroy permanently" from the answer of `POST /projects/:id/retention/destroy` (`apps/library-service/src/routes/governance.ts:215-248`; `packages/ui/src/screens/GovernanceSettings.tsx:1332-1370`). It is held in component state: leaving the screen loses it, and it never shows a certificate made earlier. `GET /projects/:id/retention/certificates` (`routes/governance.ts:253-258`) lists every certificate with amendments, but **no screen, client or command reads it** (only service tests). The audit log screen shows the audit events (not the certificate).

**How a person can TAKE one out.** No way the app offers: no export (`packages/library/src/export/project-export.ts` leaves destroyed files out and writes only a sentence in notes.txt, `:146-150`), no save, no copy button, no command line (`apps/cli/src` has no `certificate`/`destroy`/`retention` command). The screen shows the library-relative path ("Saved as `Projects/…/retention/destruction-….json`"); a person can open that file in the Finder by hand in an unencrypted project. In an encrypted project the file is sealed and cannot be read outside the app at all. Backups and library moves copy the folder, but those are not hand-outs.

So rule 5 applies: rule 3 built on the screen; rule 4 not built (nothing to put a reading beside).

## What was built
- `packages/shared/src/api/destruction.ts:97-129` — `backupsReading(original, amendments)` → `BackupsReadingLine[]` (`{at?, text, unknownCode?}`): the first line from the certificate as written (`at`, `backups.status`), then one line per amendment with content, oldest first as the record gives them (`content.at`, `content.backups.status`). Every sentence is `backupsStatusText` (one definition, no copy). A code this version does not know gives the existing unknown sentence plus `unknownCode` (never dropped or guessed). It reads only; the inputs are not changed.
- `packages/ui/src/api/governance.ts:97-106` — `DestroyAnswer`: the destroy answer's `original` and `amendments` (already sent by the service, `routes/governance.ts:247`) are now typed; `destroyRaw` returns it.
- `packages/ui/src/screens/GovernanceSettings.tsx:1339-1361` — the single backups line (which showed only the CURRENT status) becomes an ordered list: `<time>{at}</time> — {sentence}`, and for an unknown code ` (<code><UserText>{code}</UserText></code>)`. Falls back to the presented certificate when the answer has no `original`. The date is shown in the same raw ISO form as the existing line "… files destroyed on {at} by …".
- No library or service code changed; the certificate and amendment formats are unchanged.

## Sentences shown (word for word; all from `BACKUPS_STATUS_TEXT`/`backupsStatusText`, `packages/shared/src/api/destruction.ts:83-95`)
- none: "Backups holding them: no listed backup held these files."
- pending: "Backups holding them: at least one listed backup is still to be removed; the app will try again."
- unknown-pending: "Backups holding them: at least one listed backup that may still hold them is still there."
- deleted: "Backups holding them: none is left that holds them; the app removed each one that did."
- no-longer-present: "Backups holding them: none is left. At least one listed backup is no longer there, and the app has no record of removing it."
- unknown: "Backups holding them: the app cannot tell how they stand." followed by "(<code>)".
New, not words: the separator " — " between date and sentence, and the parentheses around an unknown code. No new sentence. There was no existing "not recognised by this version" wording for this screen; the existing unknown sentence is used with the code beside it.

## Tests (each seen failing first unless said)
- `packages/shared/src/api/destruction.test.ts` (new, 14): each of the five codes at the destruction and as an amendment, with its date; two amendments in order; an unknown code kept (`archived-offsite`, and `toString` for the prototype); inputs deep-frozen and unchanged; an unreadable amendment has no line. Failed first (no `backupsReading`), pass.
- `packages/library/src/destruction-reading.test.ts` (new, 2): a certificate and its amendment generated by today's `destroyRaw` (unencrypted project, one backup that held the file: `pending` then amendment `deleted`), kept as literal bytes with the literal audit events and sha256s; the real fold `auditedDestructions` + `sha256` verify them, `certificateText(parse(bytes))` gives the same bytes, and the reading gives the two sentences while the codes stay in the file. A guard: it passed at once (it proves no change; no library code was touched).
- `packages/ui/src/screens/GovernanceSettings.test.tsx` (+7): `:424` original `unknown-pending` + two amendments (`pending`, `deleted`) in order with dates, no code on screen, the actor (a right-to-left name) in `UserText` (`dir="auto"`), nothing of it in any console call; `:453` (×5) each amendment code's sentence with its date after the destruction's line; `:462` an unknown code shown as itself in `<code>` via `UserText`. All 7 failed first ("Unable to find … role list"), pass.
- Existing tests changed: none. The FR-751 loop (`:353-384`, incl. "something-new") and the locked-project test (`:608-645`) pass unchanged.

## NEEDS A RULING
1. **No way out (rule 5).** What exists: the screen shows a certificate only once, right after its destruction, until the screen is left; the file path is shown; an unencrypted project's file can be opened by hand in the Finder (raw codes, JSON); an encrypted project's cannot be read outside the app. An ethics board today would be handed that JSON file (if not sealed), or a screenshot of the screen. **Recommendation (smallest honest way):** (a) on the Governance screen's Retention card, a list "Destruction certificates" read from the existing `GET /retention/certificates`, each drawn with the same reading (this also brings rule 3 to older builds' certificates, which no screen shows today) and the route's `problem` sentence when the files disagree with the audit log; (b) one "Save a copy…" per certificate that writes the verifiable file(s) as plaintext (unsealed) plus the rule-4 plain-text reading with the sha256 — this needs new words (button, the "not evidence by itself" sentence) and a decision on writing unsealed copies of a sealed project's certificate outside the library, so it is for the owner.
2. **Date form.** Dates are shown as the file gives them (ISO 8601, UTC), matching the existing "on {at}" line. A friendlier date in the project's time zone would change the existing line too; not done.

## Not expected by the brief
- The screen's old single line showed the presented (current) status, not the status at the destruction; it is now the ordered reading (its last line is the current status whenever an amendment was written).
- `GET /retention/certificates` has no consumer outside tests.

## Runs (last summary line of each)
- `@ao/shared vitest src/api/destruction.test.ts`: Tests 14 passed (14)
- `@ao/shared vitest src/api/boundary.test.ts`: Tests 19 passed (19)
- `@ao/library vitest src/destruction-reading.test.ts`: Tests 2 passed (2)
- `@ao/ui vitest src/screens/GovernanceSettings.test.tsx`: Tests 85 passed (85)
- typecheck `@ao/shared`, `@ao/ui`, `@ao/library`: clean (no output after `tsc -p tsconfig.json`)
- CSS lints not run: no CSS touched. `git status --short`: empty.

---

# E2 (Ruling R705): the list of certificates, and "Copy the reading"

Head **a1c91d4** (one commit on d50c529). Not pushed.

## Built
- `packages/shared/src/api/destruction.ts:131-189`: `CERTIFICATE_READING_TEXT` (the words below); `destroyedParts(certificate)`, which is the screen's sentence "N files destroyed on {at} by {actor}." in parts around the researcher's name (moved here so that the screen and the copied text share one definition); `backupsLineText(line)`; `CertificateForReading`; `certificateReadingText(c)`. `backupsReading` is still the one source of the backups sentences.
- `packages/ui/src/api/governance.ts`: `DestructionRecordView` (the route's record) and `certificates(projectId, {signal})` → `GET /projects/:id/retention/certificates`. No service change.
- `packages/ui/src/screens/GovernanceSettings.tsx`:
  - `Retention` (`:1180-1346`) takes `locked`. Its single "Destruction certificate" region is gone. The answer of "Destroy permanently" is kept for its own project as `made`, only while the answer is for the project shown now (a late answer is dropped), and is cleared when the project is locked.
  - `Certificates` (`:1372`) is the list under h3 "Destruction certificates", newest first (by `at`, then file name). It is keyed by project and not rendered while the project is locked, so nothing of it stays in memory then and it is read again on unlock. One read at a time goes through `useLatestRead` (cancelled on leave or project change). Loading shows `<p role="status">Checking…</p>`, the card's own pattern. A failed read shows one alert and `TryAgain`; a press while a read is out does nothing. The just-made certificate is added at once, and only when the route's list does not already hold that file.
  - `CertificateReading` (`:1425`) is the ONE drawing, used for every certificate, the just-made one too. It shows: an h4 "Destruction certificate {file name}" (the just-made one's heading takes focus, R467 I2); the destroyed line with the actor in `UserText`; the ordered backups lines (E1); the route's `problem` in `UserText`; the notice; "Saved as {path}"; the "Copy the reading" button; a `role="status"` line. The button's accessible name is "Copy the reading Destruction certificate {file name}" (aria-labelledby button + heading, the WorkLines `named` pattern). The clipboard code is the same as WorkLines' "Copy the list".
- Mocks: `packages/ui/src/test/msw-governance.ts` gets a default `GET …/retention/certificates` → `{certificates: []}`; `App.test.tsx:143` gets the same handler.

## New sentences shown (word for word; all in `CERTIFICATE_READING_TEXT`)
- Heading: "Destruction certificates"
- Each certificate's heading: "Destruction certificate" followed by its file name. The words are the old region's heading; only the file name is added.
- Empty list (the card's pattern is one `ao-hint` sentence, like "Nothing is due for destruction."): "No destruction certificate has been written for this project."
- Read failed: "The destruction certificates could not be read." with "Try again". This fixed sentence is shown instead of the service's message, so a read error never shows a server sentence.
- Button: "Copy the reading". Status: "The reading was copied." / "The reading could not be copied. Select it and copy it by hand."
- Last line of the copied text: "This is a reading of the certificate, not the certificate itself."
- "Saved as" and "Checking…" are this screen's existing words.

## The copied text (`certificateReadingText`), line by line
1. "{N files destroyed} on {at} by {actor}." (left out when the certificate gives no time, actor or file list)
2. One line per backups state, in order: "{at} — {sentence}", with " ({code})" for an unknown code.
3. "Saved as {library-relative path}"
4. The route's `problem` sentence, when there is one. **Added beyond R705's list:** a reading handed on without "this file was changed afterwards" would mislead. One line; it can be dropped on your word.
5. "This is a reading of the certificate, not the certificate itself."
**No SHA-256.** The route does give `certificateSha256`, but it is the hash the AUDIT LOG recorded, of the plaintext JSON. For a sealed (`.json.enc`) certificate it is not the hash of the file on disk, and where `verified` is false the file differs from it. Printed beside a file name, it would invite a check that fails. I left it for the Save-a-copy ruling, where the unsealed file it does match would travel with it.

## Tests (each seen failing first)
- `packages/shared/src/api/destruction.test.ts` (+3, 17 in all): the whole copied text (order, dates, an unknown code as itself, RTL actor); one file + problem + a certificate with no content; `destroyedParts`/`backupsLineText`. Failed first (no exports).
- `packages/ui/src/screens/GovernanceSettings.certificates.test.tsx` (new, 9): the list from the route, newest first, with the literal fixture of E1 (today's) and an older build's certificate (status written in place, no amendments, not verified), each with its reading; the empty sentence; the problem through UserText; loading → failure → Try again with two clicks in one tick sends ONE request → answer shown; a stale answer after a project change (the first request's `signal.aborted` is asserted, the other project's list stays); locked: no request, no section; locked after showing: nothing in the DOM, read again on unlock; just destroyed: appears at once, once, focus on its heading; "Copy the reading" writes exactly the whole expected text, says "The reading was copied." only in its own certificate, and a rejected clipboard says the failure sentence; two certificates → two buttons with distinct names; an unknown code shown and copied as itself. All failed first, before the list existed. The locked test also failed once on its own wait (getByRole before load), which was mended to findByRole.
- **Existing tests changed** (the region's accessible name now carries the file name; the assertions are otherwise the same):
  - `GovernanceSettings.test.tsx`: the three `findByRole("region", { name: "Destruction certificate" })` now use `"Destruction certificate destruction-2026-11-11 0930.json"`. These are the "retention: lists what is due…" test, the FR-751 loop, and E1's helper.
  - `dialogs.r145.test.tsx:920`: the R145 Destroy case's focus target is now the heading "Destruction certificate destruction.json".

## Save a copy: the facts
- **There is no native save dialog anywhere.** The desktop shell grants only `dialog:allow-open` (`apps/desktop/src-tauri/capabilities/main-window.json:10`). It has three open choosers: `pickFolder` and `pickFiles` (`packages/ui/src/desktopShell.ts:248-255`, through `@tauri-apps/plugin-dialog` `open`), and `pick_watch_folder`, a folder grant (`apps/desktop/src-tauri/src/lib.rs:264`). Saving would need a new shell capability (`dialog:allow-save`) and a command, or a folder picked with `pickFolder`.
- **There is no browser download anywhere.** The UI never receives a file to save.
- **The existing pattern is "the service writes into a folder".**
  - Bibliography: `POST /bibliography` with an optional absolute `dest` (`apps/library-service/src/routes/citations.ts:60-77`). The file goes to `dest` or to the library's `Exports/` folder (`packages/library/src/export/bibliography.ts:254-259`). A `dest` inside the library is refused before anything is evaluated, made, written or audited (`:244`, `exportDestinationInsideLibrary`, R390 c / R408 c). Each source passes the policy engine `evaluate({action:'export', export:{identifiable…}})`, and withheld sources are noted (`:13-16`, `:248`). The export is audited after the write as `export.bibliography`, with counts and no path (`:261`).
  - Reference-manager export: `POST /export/refman` with `outputPath` (`citations.ts:79-93`), the same way, and the CLI `export` command (`apps/cli/src/commands/export.ts:37`, `writeRefmanExport`).
  - The project's open-formats export (`exportProjectOpenFormats`, `packages/library/src/export/project-export.ts:403`): it decrypts the files of an encrypted project as it writes them (`:572`, `:609`) and is audited `export.project` (`:671`), but it has no route and no screen.
  - On screen, a folder is typed into a `PathField`, with the shell's `pickFolder` where available (MoveLibrary, LibraryChooser, StepSource).
- **Encrypted projects.** Both service exports work for them: they write metadata or decrypted content outside the library. A certificate is readable unsealed through `readPlain` (`packages/library/src/destruction-record.ts:176`), and only while the project is unlocked.
- **The smallest "Save a copy…", in my estimate:**
  - A library function `saveDestructionCopy(repo, projectId, certificateName, destDir)`, about 120 lines in `retention.ts` or a new `export/destruction-copy.ts`. It would: refuse a destination inside the library; read the certificate with `readDestruction` and decrypt it with `readPlain`; write the plaintext bytes exactly (so they hash to the recorded sha256), plus each amendment, plus `<name>.reading.txt` (`certificateReadingText` + "SHA-256 of {file}: {hash}" + the one-sentence disclaimer); write atomically at 0600 with collision suffixes; then audit `export.destruction-certificate` (certificate name and sha256, never a path).
  - A route `POST /projects/:id/retention/certificates/:name/copy {dest}`.
  - A UI "Save a copy…" per certificate: a PathField + `pickFolder`, a small dialog (R145), and the success and failure sentences.
  - Files: about 6 product files and 4 test files (library: same bytes, same sha, sealed → plaintext, locked refusal, inside-library refusal, policy refusal audited, closing library; route; UI dialog and double click; R145).
  - **Risks / decisions for the owner:**
    - (i) A certificate holds each destroyed file's library path, and those paths carry source titles and possibly names (e.g. "2026-11-10 Smith - Interview one.mp3"). An unsealed copy takes them out of an encrypted project. Is a copy an "export" under `deidentifiedExportsOnly` (refused or redacted)?
    - (ii) The copy verifies only against the audit log, which does not travel with it. The board gets a file and a hash, not proof.
    - (iii) A shell `allow-save` capability would be new surface; the folder pattern avoids it.

## Runs (E2; last summary line of each)
- `@ao/shared vitest src/api/destruction.test.ts`: Tests 17 passed (17)
- `@ao/ui vitest src/screens/GovernanceSettings.certificates.test.tsx`: Tests 9 passed (9)
- `@ao/ui vitest src/screens/GovernanceSettings.test.tsx`: Tests 85 passed (85)
- `@ao/ui vitest src/dialogs.r145.test.tsx`: Tests 42 passed (42)
- `@ao/ui vitest src/screens/governance.firstReads.test.tsx`: Tests 37 passed (37)
- `@ao/ui vitest src/screens/GovernanceSettings.backup.test.tsx`: Tests 6 passed (6)
- `@ao/ui vitest src/routes/governance.test.tsx`: Tests 26 passed (26)
- `@ao/ui vitest src/App.test.tsx`: Tests 16 passed (16). One App test, "Governance and records opens the Task 36 screens…", already had unhandled requests (zotero/sync and others) and now also logs one for `…/retention/certificates`; it passes. I left that test's handlers as they were.
- Typecheck `@ao/ui`, `@ao/shared`: clean. No CSS touched. `git status --short`: empty.
