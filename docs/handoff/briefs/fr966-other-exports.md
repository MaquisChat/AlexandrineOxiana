> Written from reading the code only, 24 December 2026 UTC. Section 7's four sentences wait for the owner. "Started" goes before the copying of a whole project (coordinator, R1159). Task D is FR-983 and is not part of this step.

# FR-966, next step: "started" and "finished" for reference files and whole-project exports

Implementation brief, 24 December 2026 UTC. Read at `wip/fr928-page-text` `6b879e28`. The bibliography repair (`91f88813`) is in it, and the export, `repo.ts`, audit-screen, command-line export and route files have not changed since. Nothing was run.

**[V]** = verified by reading. **[I]** = inferred, not run. Unmarked text is a recommendation.

Short paths: `refman` = `packages/library/src/export/refman-export.ts`, `project` = `packages/library/src/export/project-export.ts`, `bib` = `packages/library/src/export/bibliography.ts`, `repo` = `packages/library/src/repo/repo.ts`, `citations` = `apps/library-service/src/routes/citations.ts`.

## 1. What needs new words and what does not

**Buildable now, no new words**
- Both entries for reference files and for whole-project exports, with a shared id.
- No file when "started" cannot be written.
- The whole-project folder gets its final name inside the write turn, and the code that deletes the finished folder at a close goes.
- If "finished" fails, the caller gets an error, as today.
- On the audit screen the new entries show raw names, as most entries do.

**Must wait for approved words**
- Succeeding with a sentence when only "finished" fails (`notes`, printed by the command line).
- A plain-words line for each "started" entry on the audit screen.

Neither approved sentence can be reused. Both say "bibliography".

## 2. Who can reach these exports

### (a) Reference files

| Caller | Where | Result |
|---|---|---|
| Command line `ao export` | `apps/cli/src/commands/export.ts:13-43`, call at `:38` | **A person can use this today** [V] |
| Service `POST /export/refman` with `outputPath` | `citations:150-163`, call at `:161` | Writes a file; no screen calls it [V] |
| Same route without `outputPath` | `citations:164` → `refman:533-543` | Returns text, writes no file |
| Screens | none in `packages/ui/src` | No caller; "refman" there is only an import setting (`governanceModel.ts:51,121`) [V] |
| Browser extension | `apps/library-service/src/server.ts:170` | Not on its allowed list; refused [V] |
| Desktop shell | none found | [V] |

`buildExport` (`refman:434`) is also called by the whole-project export (`project:671-672`). It writes no file and must get no entries of its own.

### (b) Whole project

`exportProjectOpenFormats` (`project:431`) is exported from the package (`packages/library/src/index.ts:333`) and called only by tests. **No route, command, screen or extension calls it** [V]. The service maps its errors (`apps/library-service/src/errors.ts:183-185`), but nothing can raise them. FR-841 already says so, and lists what must be fixed before it gets a screen.

## 3. Today's order

### (a) Reference files, `writeRefmanExport` (`refman:569-583`) [V]

1. `checkDestination` (`:577`, body `:558-563`): refuses a place in the library outside `Exports`, a folder, or a link.
2. `buildExport` (`:578`): reads the sources, one rules decision per source. A refusal is audited; an allowance is not.
3. `writeFileAtomic` (`:579`): temporary file, fsync, rename (`fs/atomic.ts:130-154`). **It replaces an existing file.** This runs outside the write turn.
4. `export.refman` (`:581`, `:526-527`): `format`, `exported`, `excluded` (a count), `includeTags`.

### (b) Whole project, `exportInner` (`project:445-732`) [V]

1. Destination check, then rules decisions for every source (`:454-492`).
2. Makes the destination, checks again, removes this project's own `.partial` folders over an hour old (`:533-546`).
3. Makes `<name>.partial` (`:547-575`) and copies originals and derived text into it, **decrypted** (`:586-667`).
4. Writes the reference files and `notes.txt` (`:669-709`).
5. Renames to the final name (`:710`), outside the write turn.
6. `export.project` (`:721-726`): `exported`, `withheld`, `files`, `omittedFiles`.
7. If step 6 is refused **because the library closed**, overwrites and deletes the finished folder by name (`:728`).

## 4. What happens at each failure

| Event | (a) today | (b) today | With the entries |
|---|---|---|---|
| Audit log cannot be written | File stays, error, no entry [V] | Finished folder stays, "could not be completed", no entry [V] | Refused at "started": no file or folder |
| Writing or renaming fails | Error, no entry; failed temp removal is ignored [V] | `.partial` shredded; a failed shred is ignored (`:713`) [V] | Today's error; "started" stays |
| Crash before the final name | Perhaps a temp file, no entry | `.partial` may hold readable originals, no entry | "Started" |
| Crash after the final name | File, no entry | Folder, no entry | "Started" |
| Only "finished" fails | – | – | File or folder stays; "started". Error until words are approved |
| Lock while reading | "Locked", no file | "Locked", `.partial` shredded | Same; (b) keeps its "started" |
| Lock after reading | File and entry; neither needs the key [V] | Same [V] | Same. Do not add a refusal |
| Close before publication | (a) can still write its file, then the entry is refused [V] | `.partial` shredded; or the finished folder removed | Publication never begins. (b) keeps its "started" |
| Close during publication | File may stay without an entry | Finished folder removed | Close waits; file or folder and both entries |
| Drive goes offline before the entry | File stays, no entry | Finished folder **stays**: only a close triggers the removal [V] | Refused before the final name if noticed by then |
| Interrupted move | Nothing recorded to carry over | Same | Entries are copied as ordinary log lines, as in the bibliography move test [I] |

**Command line, Ctrl+C.** The first press closes the library, which waits for a change in its turn (`apps/cli/src/index.ts:116-130`, `session.ts:147-177`) [V]. So a save in its turn finishes with both entries. A second press exits at once, as a crash does.

**Moves, a fault there today.** The bibliography route is stopped at an accepted move, close or switch (`citations:137-149`; `routes/libraries.ts:344-373`; `state.ts:1800-1801`). The reference route has no such guard [V]. Connected requests are counted, so a move waits for them. **If the client has disconnected, the export can still write the old library's log while a move copies it** [I]. The new entries make that two lines instead of one. See task D.

**Encrypted and plain projects.** The audit log is plain text in both, so the details must be safe in both. Exported files are always readable. Encryption adds the "locked" outcomes and, for (b), decrypted originals in `.partial`.

## 5. The finished folder at a close

**Yes, (b) removes it today** (`project:726-730`), by name, and only for `LibraryClosedError`.

Do the rename and "finished" in one write turn:
- turn admitted: a close waits for both;
- turn refused: the rename never happened, and the existing `catch` shreds only the `.partial` folder this export made.

So a close can no longer leave a finished folder without its entry. **Delete lines 726-730's removal and never delete `finalRoot`.** The existing sentence "…so no export was made. Export it again when the library is open." (`packages/shared/src/api/errors.ts:88-91`) stays right.

## 6. What to build

### Shared part, in `repo`

Reuse `saveBibliography` (`repo:987-1017`): the write turn, both `assertWritable` checks, the recovery check, the random id, and "finished" failing without undoing the file. Move its body into:

```ts
export function newSaveId(): string // randomBytes(16).toString("hex")

export async function publishRecorded<T>(
  repo: Repo, projectId: string,
  action: "export.bibliography" | "export.refman" | "export.project",
  details: Record<string, string | number | boolean>,
  publish: (clock: () => Date, tz: string, started: () => Promise<void>) => Promise<T>,
  saveId = newSaveId(),
): Promise<{ result: T; finished: true } | { result: T; finished: false; error: unknown }>
```

- `started()` writes `${action}-started`.
- Rethrow `SimulatedCrash`, as now (`repo:1013`).
- Keep `saveBibliography` as a thin wrapper with its present name and result. A test looks for that name in the call stack (`bibliography-audit.test.ts:379`), and `bib` then needs no change.
- Use the same field, `saveId`, everywhere: one matching rule.

**Do not reuse** `publishIn`, `sameFolder` or the shorter-name retry (`bib:376-407`). They exist because a bibliography chooses a free name. A reference file has the exact path it was given; (b) reserves its name by making `.partial` exclusively.

### (a) `writeRefmanExport`

1. First `checkDestination` and `buildExport`, unchanged.
2. `publishRecorded("export.refman", …)`: check, `started()`, check, `writeFileAtomic`.
3. If not finished, throw the error for now. After approval, return the sentence in `notes`.

`exportRefman` (text only) keeps its single entry with no id. There is no file to be unsure about.

### (b) `exportInner`

1. After the sweep of old `.partial` folders and before the new one is made (`:547`): check the destination, append `export.project-started` with `appendLibraryEvent`, check again.
2. Copy as today, outside the turn.
3. Replace `:710` with `publishRecorded("export.project", …, saveId)`: destination check, then rename. Its `started` is not called. Keep this inside the existing `try`, so a refusal shreds `.partial`.
4. Remove `:721-730`. If not finished, throw for now.

**Why "started" goes before the copying (decision for the coordinator).** Readable originals sit in `.partial` for the whole copy, perhaps hours. Written just before the rename, "started" would leave a crash in that time unrecorded. The bibliography's "started" also precedes its temporary file, so this is the closer match. The price: an export stopped by a lock, close or error leaves a "started" line. The whole export must not be one turn: it would hold up every other change, and its own rules decisions need turns.

### Details allowed

| Entry | Fields |
|---|---|
| `export.refman-started`, `export.refman` | `format`, `exported`, `excluded`, `includeTags`, `saveId` |
| `export.project-started` | `exported`, `withheld`, `saveId` |
| `export.project` | `exported`, `withheld`, `files`, `omittedFiles`, `saveId` |

Never a path, file name, project name, title, tag, note text, error text, or a list of source ids (`excluded` holds ids: record its length only).

Update the header comments of both files and ADR 0005 (`docs/adr/0005-governance-checkpoint.md:116-121`).

## 7. Words

### What the app calls them now

- (a) Command help: "Export a project's references for Zotero and other reference managers (BibTeX, RIS or CSL-JSON)" (`export.ts:16`). Result: "Exported N source(s) as ris to refs.ris." (`:40`). README: "Export references" (`apps/cli/README.md:292`). No screen names it.
- (b) No name anywhere a person can see. Unreachable error texts say "the export of <project>" and "The export could not be finished; nothing was left half-written."

### Where new words would show

| Place | (a) | (b) |
|---|---|---|
| Command line, "finished" failed | **Yes.** `notes` are printed (`export.ts:41`) and are in `--json` (`:39`) | No command |
| Service answer | In `notes`; no screen shows it | No route |
| Audit screen, "started" | **Yes**, after any `ao export` (`AuditLog.tsx:63-78`, table `:570-605`) | Only once something can start one |

The command line has no way to list audit entries; `verify-audit` only checks the log.

### What a person sees without new words

- **Audit screen:** Action `export.refman-started`, Operation `project`, Decision `Allowed`. "Finished" is the same with `export.refman`, as today.
- **Command line, "finished" failed:** the raw system message with paths hidden, and exit code 1, although the file is there. This is today's behaviour.
- **Service, same case:** usually "Something went wrong. Nothing was changed by this request unless it says otherwise." (`errors.ts:254`). That is untrue: the file exists. A full disk or a permission error has its own sentence.

### Draft sentences for the owner

Needed for (a):
1. **"The references were exported, but the audit log shows only that the export was started."**
2. **"An export of references was started. Without a matching finished entry, the file may or may not have been written."**

Sentence 2 differs from the approved "may or may not exist" on purpose. This export can replace an existing file, so an older file may be there either way.

Needed only when (b) can be reached:

3. **"The project was exported, but the audit log shows only that the export was started."**
4. **"A project export was started. Without a matching finished entry, its files may or may not exist."** ("Its files", because a crash can leave a partly filled folder.)

"Finished" keeps its raw name for both, as for bibliographies.

## 8. Tests to write first

Copy the structure of `export/bibliography-audit.test.ts` (`onPublish`, `onEntry`, `gate`, `unchangedByReopening`) and `seams.failAuditAppendFor` / `crashAt: "torn-audit"`.

**Shared:** all bibliography tests pass unchanged.

**(a), new `refman-audit.test.ts`; plain and encrypted, `Exports` and an outside folder**
1. Order is started, file, finished; one id; exact detail keys; no path, name, title, tag or source id.
2. "Started" fails: no file or temp file, no entry; **an existing file is byte-identical**; a retry works.
3. Publishing fails, with the file absent and present: today's error, "started" only; a retry has its own id.
4. "Finished" fails: file complete, "started" only, error for now. After approval: success with sentence 1 last in `notes`, never in the file.
5. Crash during "started", before the rename, after the rename, during "finished". Reopening adds nothing and the log verifies.
6. Destination turned into a link, a folder, or a place in the library around "started": refused, target untouched.
7. Close before the turn: no entry, no file. Close at each step inside: waits, both entries.
8. Lock after rendering: file and both entries.
9. Goes read-only before the turn: refused, no file. Include an **empty selection**: with no source there is no rules decision, so today a direct call on a read-only library writes the file first [V].
10. Text-only export: one `export.refman`, no "started", no id.
11. Interrupted move finishes and carries a lone "started" (beside `move.test.ts:2101`).
12. Command line: success output unchanged; "finished" failure as it is now, then with sentence 1 and exit 0.

**(b), new `project-export-audit.test.ts`**
1. "Started" precedes the first `.partial` folder; finished follows the rename; one id; exact keys.
2. "Started" fails: no `.partial`, no folder.
3. Failure and lock during the copy: `.partial` gone, "started" only.
4. Crash during the copy: `.partial` stays, "started" only.
5. Close before the publishing turn: existing closed sentence, no folder. Close during it: folder and both entries. **Finished folder never shredded.**
6. Rename reports failure after working: folder stays, "started" only.
7. "Finished" fails: folder whole, "started" only.
8. Destination moved into the library during the copy: refused before the final name.
9. Two exports at once: two folders, two ids, matching pairs.

**Existing tests to look at**
- `lock-mid-read.test.ts:793-803`: **will fail as written.** On a lock mid-read the harness allows no library change (`:439-447`), and `decisionAudited` compares `details.op`, which these entries lack. Allow exactly one `export.project-started` for this row; do not loosen the others.
- `refman-export.test.ts:366-372`: should still pass, but its title is no longer exact. Also assert the lone "started".
- `closed-reads.test.ts:65-95`: should still pass; its close comes before "started" [I].

**Audit screen, after approval:** one row test for each approved line, modelled on `AuditLog.test.tsx:464-491`.

## 9. Tasks

| Task | Files | Depends on |
|---|---|---|
| A. Shared part and reference files | `repo.ts`, `refman-export.ts`, new test, `move.test.ts`, command-line test, ADR | – |
| B. Whole project | `project-export.ts`, new test, `lock-mid-read.test.ts` | A's shared part |
| C. Words | `AuditLog.tsx` and test, `notes` in `refman` (and `project` if approved), `index.ts` | Owner; A |
| D. Guard for disconnected reference exports | `citations.ts` and a service test | A; a separate decision |

One builder doing A then B is simplest. With two, A commits the shared part first; after that the files do not overlap. B gives its ADR line to A.

## 10. Risks

- **Write turn over a slow drive (a):** other changes and a lock now wait for the file, as with bibliographies.
- **Waiting save after a lost library lock (FR-979):** (a) and (b) inherit it. Do not fix it here.
- **A failed entry and a failed undo** can break the log, the risk the design already accepts.
- **Power loss (b):** the final rename is not flushed to disk (`project:710`), unlike a single file's (`atomic.ts:113-116`) [V]. "Finished" could survive when the rename does not [I]. Suggested: flush the destination folder after the rename, best effort.
- **`saveId` missing:** older entries and text-only exports have none. Never report those as unfinished.

## 11. Beyond the approved design: decide separately

1. **Task D.** A disconnected reference export would be refused at a close, switch or accepted move, using the existing message. Recommended, with its own list number.
2. **"Started" before the copying in (b).** Section 6. Recommended.
3. **Flushing the folder in (b).** Section 10. Invisible.
4. **An empty `.partial` can be left if the project is locked between the last decision and `project:576`:** the key is fetched before the `try`, and the name also stays in `activePartials`, so this process never sweeps it [V by reading, not reproduced]. No decrypted data. Moving those lines into the `try` fixes it.
5. **FR-841** stays open and must come before any screen for (b).

Consequences of the approved design, not extras: (a) refuses at the write turn if the library has closed or become read-only, and checks the destination again just before writing.
