# Task P2S1-t2 — adversarial review (schedules inside the project)

Worktree `.claude/worktrees/p2-t2`, branch `p2s1-t2-schedules`, range `755451f..ee64c65`. Reviewer did not build it.

## Verdict: READY WITH FIXES

There is one Important finding, and it needs a ruling before it is fixed. Sealing, auditing, crash safety and memory held under every probe I ran. Encrypted projects: nothing identifying reached any file of the library after any of the seven changes, nor after a crash at any of the three points, before or after the reopen.

## Findings

### Important

**I1. "Always allowed" is false: if governance.yaml cannot be read or is missing, pause, resume, remove, attempt and outcome are all refused (NEEDS A RULING).**
- Where: `schedules.ts:71-72` (`PLAIN_STORE`), `changeOne` at `:308-312` → `mutate.ts:426-439` (`decide`). When the rules cannot be read, `decide` denies every request: "Policy could not be evaluated: …".
- What it breaks: R827 (5) and the plan's Task 2 Decisions ("always allowed, so an outcome can always be recorded").
- Probe: I wrote `identifiability: [unclosed` into the project's governance.yaml. Each of the five changes then threw `PolicyDeniedError`. The audited reason quotes the parser's text, including the damaged line of the file. That part is old `decide` behaviour, not new.
- What the researcher meets:
  - The schedule cannot be paused or removed until the rules are repaired.
  - In Task 3, a check refused at the door cannot record `refused`. The list keeps the old outcome, which is Review Focus 2.
  - Each new attempt (at most hourly, by the steady floor) adds deny entries to the audit log.
- Possible fixes, for the coordinator to choose:
  - (a) Pass `unreadablePolicyFallback` (`mutate.ts:107`) with a minimal policy for the five plain stores only.
  - (b) Accept fail-closed. Then correct the plan's and the head comment's "always", and let Task 3 handle a refused record.
- Every other rules file the engine accepts allows `store {identifiable:false, hasLocation:false}`:
  - `engine.ts:235-254` checks no protocol date, retention, capture method or platform.
  - `encryption.atRest: required` on a plain project is refused by `governance-edit.ts:154-156`, so a governed edit cannot produce it.

### Minor

1. **The read accepts entries whose `setAt` is missing or unreadable** (`schedules.ts:99-102`). Probe results:
   - `setAt` absent, or `"garbage"`, is listed as is.
   - So are a `lastAttempt` of `"x"`, a `lastOutcome` of `{kind:"weird"}`, a numeric `title`, an object `legalBasis`, and `options: {until, maxItems}`. The last breaks the rule "until and maxItems are never stored" for any file not written by this code.
   - A later `setSchedule` succeeds on top of them.
   - Task 1 treats a missing date as "no date", so such a check would run 2 minutes after the app opens.
   - Recommendation: the read should refuse an entry without a readable `setAt`, and check the shapes of `lastAttempt`, `lastOutcome` and `options`, giving the same fixed "could not be read" error. Only a hand-edited or damaged file gets there, hence Minor.
2. **Duplicate entries pass the read.** If two entries share one address, `setSchedule` replaces only the first, so two schedules remain (`:278`). If two entries share one id, every change acts on the first only (`:314`). The same probe shows both.
3. **One profile, two schedules, through capital letters.** `classifyUrl` keeps capitals: `instagram.com/Fake.Dancer` gives `…/Fake.Dancer/`, while `…/fake.dancer` gives `…/fake.dancer/`. TikTok `@SomeOne` and YouTube `@SomeChannel` behave the same way. These platforms ignore capitals in handles. The handling of `www`/`m.`, trailing slashes, query strings and YouTube tabs (`/videos`, `/shorts`, `/streams`) is correct. A channel given by `/channel/UC…` and by `@handle` cannot be joined offline. Concurrent sets cannot duplicate a schedule, because `runMutation` is serial and the list is read inside the change. The fix belongs in `classifyUrl` (shared with capture), so Minor here.
4. **Comments without a legal basis.** In a project that is not identifiable and needs no legal basis, `setSchedule(..., {includeComments: true})` with no basis is allowed (probe: "allowed"). A capture with comments and no basis always ends `LEGAL_BASIS_REQUIRED` (`profile-capture.ts:451-453`), so every check of that schedule will be refused. The refusal is recorded, not silent.
5. **A restored copy inherits live schedules.** Restore rewrites every `*.json(.enc)` generically (`restore.ts:738-745`), which keeps `schedules.json(.enc)`, still unpaused, in the "(restored …)" copy. Once Task 3 lands, the original and the copy will both check the profile. This needs a ruling: perhaps pause them in a restore.
6. **Test gap: a sealed file that cannot be decrypted.** Changing the decrypt failure to `return []` (`:116-118`) leaves all 16 tests green. The code is right today; probe:
   - a truncated `.enc` gives "could not be read";
   - another project's sealed file gives "could not be read".

   But a regression there would let the next `setSchedule` overwrite a researcher's whole sealed list without a word. The plain "cannot be read" test has no sealed twin.
7. **Test gap: the change log.** Removing `tx.record` from `changeOne` (`:321`), or from `setSchedule` (`:291`), leaves all tests green. No test reads a change-log entry of a schedule, plain or sealed. That also means the encrypted test's "change log holds nothing in the clear" passes trivially when nothing is logged.
8. **Other surviving mutations** (table below):
   - no `assertUnlocked` in `readList` (locking still refuses through `core.key`; the probe shows a locked project with no file still gives `ProjectLockedError`);
   - no platform, `paused` or `options` check in the read;
   - no `Number.isInteger` (1.5 would read as "newer");
   - unknown option keys kept (the "dropped" departure is unproven);
   - `at` not normalised;
   - `title` kept on a replace without one.
9. **The rules are read outside the write queue** (`:267-270`), so a change of rules between that read and the change goes unseen. Capture has the same window (`profile-capture.ts:444-446`), so a set cannot pass where a capture would be refused for that reason. Fields compared with capture: `identifiable` and the default legal basis are the same, a blank basis counts as none in both, and unreadable rules give `identifiable: true`. That is the careful side, and the deny comes from `decide` anyway. One difference: setSchedule trims the basis it stores.

Minor count: 9.

## What I proved, point by point

- **1, the whole folder.** I scanned every file under the kit's temporary root: library, `.tmp`, change log, audit log, markers, `.orig` copies and config. The needles were the address, the handle, the title, the legal basis and a refusal reason. I scanned after each of the seven changes, after a refused set, and around a crash at each of the three points for each of the seven changes, before and after the reopen.
  - Encrypted project: the only hit is `platform:"instagram"` in the audit details, which is allowed. `.tmp` is empty after the reopen. Markers and `.orig` copies hold nothing in the clear: the copies are copies of sealed bytes, and the markers hold only paths and hashes.
  - Plain project: everything sits in `schedules.json` (0600) and in `changes/<month>.jsonl` (0600; it keeps them after a remove). The audit log (0644) holds only the platform.
- **3, both files.** An encrypted project reads and writes only `.enc`. A planted plain `schedules.json` is ignored, never read through the API, and left on disk. No code path creates one: there is no way to encrypt an existing project or change its passphrase.
- **4, the audit log.**
  - Allow entries carry `{op, platform, every}` or `{op, outcome}`, plus `txn` and `changes`.
  - A refused set's deny entry is `{"action":"store","decision":{"result":"deny","reason":"Record a legal basis for identifiable data before storing it"},"details":{"op":"schedule.set"}}`: no entity, no basis.
  - NotFound, TypeError and InvalidInput leave no event and no marker (`.tmp` is empty).
- **6, crash safety.** All 7 changes × 3 points:
  - `before-changes` and `before-audit` give the old list and no event;
  - `before-marker-delete` gives the new list and exactly one event;
  - there is always one file, and `verifyAudit` is ok.
  - A crash during the first-ever set: no file at the two early points; at `before-marker-delete`, `schedules.json` and the list.
- **7, reading what is on disk.**
  - Empty file, bad JSON, `formatVersion` 0, 1.5 or "1": "could not be read", and every write is refused with the file untouched. A `formatVersion` of 2 gives `SchedulesNewerError` (the implementer's test).
  - Other bad entries: see Minor 1 and 2.
- **9, memory.** No module-level state, no `onCommit`, and every return is a `structuredClone`. A locked project's read is refused before any read (`ProjectLockedError`, also with no file).
- **11, the interface.**
  - It matches the plan's "Produces" blocks: names, ops, the `schedule` entity, `NotFoundError("Scheduled check", id)`, `SchedulesNewerError`. Exports go through the index files, which is the same result as the plan's.
  - The four departures:
    - dropping unknown option keys is safe, but untested;
    - keeping the pause on a replace is superseded by the coordinator;
    - storing only the legal basis given is safe: Task 3 must then use the rules' default again at run time, as a capture does;
    - the deny entry having no entity is acceptable.
  - Nothing else in this commit depends on the pause being kept.
- **5(c).** The `store` decision for pause and remove follows the house model (`automation.ts:19`, `time-zone.ts:24`, `backup-settings.ts:31`). The op names what was done.

## Point 2: every walker of a project's files

| Walker | What it does with the schedules file |
|---|---|
| Encrypt an existing project / decrypt one | Does not exist (`createProject` only, `projects.ts:148`) |
| Passphrase change / re-key | Does not exist |
| Backup (`export/backup.ts:809 filesOf`) | Whole folder; the file is included. Encrypted: the whole zip is sealed. Plain: zip 0600 |
| Restore (`repo/restore.ts:738-790`, unpack `extract/zip.ts:317` 0600) | Rewritten as a JSON file (ids not in the map are kept), re-sealed with the same key, 0600. The schedules stay live in the copy (Minor 5) |
| Project export (`export/project-export.ts`) | Sources only; the schedules are not exported (no leak) |
| Move library (`move.ts`) | Copies the whole tree with hashes; the file goes along |
| Delete a project | No such operation; retention destroys assets only (`retention.ts`) |
| Integrity check (`reconnect.ts:508 expectedFiles`) | Not listed: neither checked nor repaired (presence-only files are listed by name; harmless) |
| "Loose files" rule (`stray-files.test.ts`, R778 M5) | Applies directly under `Projects/` and the library root only; not inside a project |
| `runMutation` recovery (`txn.ts:207 replaced`) | `.orig` copy with the same mode (sealed bytes, or 0600 plain); swept on reopen (probe: `.tmp` empty) |
| Pseudonym / fieldwork walkers | Name their own files only |

I did not run the test files of backup, restore and move: this commit does not touch them, and they walk generically.

## Mutations (each applied alone, the file run, then restored with `git checkout`)

| Mutation (`schedules.ts`) | Result |
|---|---|
| `encrypt: false` in `writeList` (re-check of the implementer's) | 4 failed (encrypted test, 3 crash tests) |
| `url` in the set's `auditDetails` (re-check) | 2 failed |
| no `legalBasis` in the set's request | 1 failed (legal-basis test) |
| decrypt failure → `return []` | **survived** (Minor 6) |
| no `core.assertUnlocked` in `readList` | **survived** |
| no platform check in the read | **survived** |
| no `paused` / `options` check in the read | **survived** |
| no `Number.isInteger` in the newer-format check | **survived** |
| no `tx.record` in `changeOne` | **survived** (Minor 7) |
| no `tx.record` in `setSchedule` | **survived** (Minor 7) |
| `containsIdentifiable ?? false` | survived (not observable: `decide` denies unreadable rules) |
| unknown option keys kept | **survived** |
| `moment` without normalisation | **survived** |
| `title` kept on a replace without one | **survived** |

Rules in the file's head comment that no test catches:
- "Nothing is cached … cannot be read" holds by construction, but the `assertUnlocked` line is untested.
- The change-log half of "one governed, audited change" (R26) is untested.
- "Always allowed" is false (I1).

## Runs
- `schedules.test.ts`: 16 passed.
- `src/repo/automation.test.ts`: 1 passed.
- `@ao/core src/changelog.test.ts`: 25 passed.
- typecheck of `@ao/library`, `@ao/core` and `@ao/shared`: clean.
- Probe file `src/repo/zz-review-probe.test.ts`: written, run, removed by name. `git status --short` is empty.

## Not checked
- Behaviour on a real Mac file system (modes, `.orig` copies on APFS).
- The test files of backup, restore and move (not run, see above).
- Task 3's handling of a refused record (not built).
- Whether `classifyUrl` should lower-case handles: that is a ruling for shared code.
