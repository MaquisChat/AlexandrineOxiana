# Round 18, batch E (FR-770, R704/R705) — review

Worktree `.claude/worktrees/kg-4`, branch `t18-e-certificate`, range `765e02b..a1c91d4`. Reviewer did not build it. `git status --short` empty at the end; every probe was removed and every mutation was undone.

## Verdict: READY WITH FIXES

## Important

**I1. A destruction answer that arrives after a lock is kept in memory through the lock. On unlock it is shown and takes the focus.**
- Where: `packages/ui/src/screens/GovernanceSettings.tsx:1258-1259` (`destroy`). It checks `live` and `projectId` but not `locked`. The clearing effect at `:1201-1203` runs only when `locked` changes, so it never sees an answer that lands after the lock.
- Probe (a temporary `zz-probe-e.test.tsx`, since removed):
  1. Press "Destroy permanently" with the destroy answer held.
  2. Rerender with `projectLocked`, then release the answer.
  3. While locked, nothing is in the DOM, but `made` (actor "Dr. Secret Name" and the certificate path) is held in `Retention`'s state.
  4. Rerender unlocked while the list read is held: the entry is shown at once, and `document.activeElement` is its h4. Output: `shown after unlock before list answered: true active: H4 Destruction certificate destruction-x.json`.
- This breaks the house rule "nothing identifying kept in memory after a lock".
- Fix: keep `locked` in a ref and do not `setMade` when locked at arrival. Add the probe as a test.

**I2. An unverified certificate is drawn, and copied, exactly like a verified one.**
- The route's `verified` is typed (`packages/ui/src/api/governance.ts` `DestructionRecordView.verified`) and then ignored by the screen.
- `listDestructions` gives `verified:false` with no `problem` in this case (`packages/library/src/retention.ts:648-667`): a certificate the audit log does not record in today's form and that lists no outstanding backup. That covers an older build's file whose hash is not in a `retention.destroyed` event, and also ANY file named `destruction-YYYY-MM-DD HHmm.json` placed in the retention folder by hand.
- The test fixture `OLDER` (`GovernanceSettings.certificates.test.tsx`, `verified:false`) shows the result: same heading, same lines, same "Copy the reading", nothing said about verification.
- The reading is what may be handed to an ethics board, and nothing in it tells a verified record from an unverified file.
- A related point: unverified amendments' contents are still read as dated facts (`backupsReading` takes every amendment with `content`). `present()` (`retention.ts:588`) uses only verified ones. The `problem` line does disclose the disagreement.
- Fix: a sentence, shown and copied, when `verified` is false and there is no `problem`. It needs new words: NEEDS A RULING.

## Minor

1. **The "shown exactly once" path is untested.** I removed the dedupe `fresh && !listed?.some(...)` (`GovernanceSettings.tsx` in `Certificates`) and all 9 tests still pass. The "once" test never has the route list the just-made file. The case to add: the list read finishes after the destroy answer and includes that file.
2. **The fixture test proves the hash and `certificateText` round-trip, not the real read path.** Mutating `certificateText` (dropping the trailing `\n`) fails both tests, so that part holds. But:
   - it never goes through `readPlain`/`onDisk`/`listDestructions` over a repo;
   - it never compares the fixture with what `destroyRaw` writes now, so a drift in the certificate's fields would not be caught.
   Smallest fix: write the literal bytes and events into a temporary library and assert `listDestructions(...)[0].verified === true`.
3. **A status that is not a string, and an amendment without `backups.status`, lose their value.**
   - Where: `packages/shared/src/api/destruction.ts` `lineOf`.
   - What: both become "the app cannot tell how they stand." with no `unknownCode`. A newer build's status as an object, or an amendment kind that is not about backups, is replaced by a sentence without the value. Rule 6 says such a value is never dropped.
4. **Outside text is drawn without `UserText`.** React escapes it, so this concerns text direction (bidi) only:
   - `<code>{entry.certificateFile}</code>`: the path starts with the project's folder, which is the project's name (`packages/library/src/repo/projects.ts:131-133`);
   - `<time>{line.at}</time>`, and `destroyed.before`, which carries the file's `at`;
   - the `notice`.
   All of these come from files that anyone can edit (see I2). The pattern was already there for one certificate; it now repeats for every listed one.
5. **"Copy the reading" says nothing new on a second press.** A second successful press sets the same status string, so a screen reader is not told again. The status also stays after later changes.
6. **An inherited certificate reads as this project's own.** `inheritedFrom` (a restored project's certificate) is not shown or copied.

## Checked and holding

- **Evidence untouched.** No path writes: there is no library or service change. `backupsReading` only reads (frozen-input test). `setListed` makes shallow copies, local to the UI.
- **One definition of every sentence.** I grepped `packages` and `apps` for every sentence: each exists once, in `packages/shared/src/api/destruction.ts`. "Checking…" is this screen's existing word.
- **Order.** Amendments come in audit-log order (`destruction-record.ts:173`), oldest first. Certificates are shown newest first by ISO `at`.
- **Older shape.** A certificate with no `original` or with fields missing does not break the list: there is simply no destroyed line, and the backups line says "cannot tell".
- **The list.**
  - The route's shape matches `DestructionRecordView`.
  - Locked: no request and no section (mutation: removing the `locked` gate fails the locked test).
  - Project switch: `GovernanceSettings` is keyed by `pid` (`routes/governance.tsx:35`), and the stale read is aborted (asserted).
  - Try again: one request for a double press (`reads.out()`).
  - Focus after destroy is asserted through `document.activeElement`.
  - Rendering is linear: the DOM is unbounded but grows with the number of certificates, and nothing is quadratic.
- **What is copied against what is shown.** The copy carries nothing the screen does not show; it omits the notice. It carries the researcher's name and the library path with the project's folder name. It carries no destroyed file's path or title.
- **Copy precedent.**
  - `packages/ui/src/components/WorkLines.tsx:475-484` ("Copy the list") copies what the screen shows, with no policy check and no audit.
  - `CitePanel.tsx:87-95` copies a citation the SERVICE renders, governed as an export (`packages/library/src/export/bibliography.ts:117-137`: `authorizeProcessing` with action `export`, `deidentified-only` withholds sources, audited `export.citation`).
  - The reading is screen text with no participant data, so it is consistent with WorkLines. It is not a finding; the owner may rule otherwise.
- **Accessible names.** Two certificates give two distinct button names (asserted).
- **The four changed assertions.** The region's and heading's names now carry the file name through the h4. Each reason holds.
- **Nothing logged.**

## Runs (single files, nice 10)

| Package | File | Result |
|---|---|---|
| shared | `destruction.test.ts` | 17 passed |
| library | `destruction-reading.test.ts` | 2 passed |
| library-service | `fieldwork-governance.test.ts` (route) | 23 passed |
| ui | `GovernanceSettings.certificates.test.tsx` | 9 passed |
| ui | `GovernanceSettings.test.tsx` | 85 passed |
| ui | `dialogs.r145.test.tsx` | 42 passed |
| ui | `App.test.tsx` | 16 passed |
| ui | `governance.firstReads.test.tsx` | 37 passed |
| ui | `GovernanceSettings.backup.test.tsx` | 6 passed |
| ui | `routes/governance.test.tsx` | 26 passed |

UI typecheck is clean.

## Mutations

| Mutation | Result |
|---|---|
| `certificateText` without the trailing newline | 2 tests failed (good) |
| `locked` gate removed | 1 test failed (good) |
| Dedupe removed | 0 tests failed (Minor 1) |

## Not checked / only a real Mac can show

- `navigator.clipboard.writeText` in macOS WebKit (WKWebView) under Tauri: whether it is permitted, and whether it needs the click gesture.
- VoiceOver: the h4 names, the per-certificate status line, and right-to-left names.
- Visible focus on the heading after a destruction.
- Not checked anywhere: `server.test.ts` and `close-during-attach.test.ts` (unchanged service code); a real encrypted (sealed) project's list over the real service.
