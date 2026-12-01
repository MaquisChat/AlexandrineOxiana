# Round 18, batch D: FR-771 (branch `t18-d-zotero`, 765e02b..44a1a8d)

One commit: `44a1a8d` fix(library): a project's lock ends a Zotero import's and sync's own requests (FR-771).

## FR-771: what the check found
**The fault existed.** The lock stop of FR-769 (`Repo.lockStopOf`) went only into the run's lookup context. The adapter's scan got `this.abort.signal`, which only Cancel aborts (`bulk/run.ts` ≈ :1012 before the mend). The sync's own questions to Zotero (`checkZoteroKey`, `zoteroLibraryUnchanged`) carried only the sync's own `o.signal`. The service's lock route (`apps/library-service/src/routes/projects.ts:174`) never stops the sync.

Shown by the new test file before the mend, with an encrypted project, a held Zotero answer and the lock route:
- (a) The held request's signal was NOT aborted at the lock. This was true of a file download and of the item listing in a Zotero Web import, of a file download in a sync's batch, and of the sync's `/keys/current` question. 4 tests failed at this check.
- (b) A probe without check (a) showed requests still going to Zotero after the held answer was released. After a file it was the storage redirect (1 request). After a listing it was 2 more requests. After the key question it was 1 more request. Each run then ended only when the next store was refused.

## What was built
- `packages/library/src/import/bulk/run.ts:974-977`: the run takes its project's lock stop once and gives it to the lookup context, as before. It also gives the adapter's `scan` (:1015) and `count` (:996) the signal `AbortSignal.any([this.abort.signal, lockStop])`. This covers a Zotero Web import, its resume and a sync's batch, because they are one `Run`. Zotero Web already throws the signal's reason, `ProjectLockedError`, so the run ends exactly as at any lock today: "failed", nothing counted as a failed item, resumable.
- `packages/library/src/import/zotero-sync.ts:394-397`: the sync's questions to Zotero carry the signal `AbortSignal.any([o.signal, lockStop])`. These are the key check (:498), the "unchanged since" question (:492) and the key re-check for a group (:405). A question cut by the lock ends the run as `failed` / `project-locked`. That is the same ending as today's lock just before the batch, where `startBatch` is refused. The check is `lockStop.aborted` in `accountCall` and in `refusedFor`. It runs before the existing abort check, which would otherwise call this "stopped-by-you".
- One stop for everything, and nothing new in the scheduler or the records. The stop aborts only when an encrypted project is locked (FR-769's rule). Another project's stop is untouched.

## Tests (new file `apps/library-service/src/lock-during-zotero.test.ts`, 6 tests)
The `Held` dispatcher keeps the held request as `heldRequest`, and its `signal` is read at the asserts. Requests to Zotero after the lock are counted exactly, as `toEqual([])`. The library has 32 titled items (one group, stored before the file is asked for) plus one item with a PDF, which is listed last.
1. :199 Zotero Web import, file download held. Checks: (a) aborted at the lock; (b) no Zotero or storage request after it; (c) after the unlock there are 32 sources, not 33; (d) the report counts 32 items and 0 failed, the batch is listed "interrupted" and is resumable, and its resume finishes with 33. **Failed first** at (a).
2. :241 Zotero Web import, item listing held. Checks (a), (b), 0 sources, and the report is interrupted with 0 items. **Failed first** at (a).
3. :269 Another encrypted project's import, with its file held while this project is locked. It is not aborted and finishes with 33. Passes before and after the mend (a guard).
4. :290 A project that is not encrypted, with the lock route called. Not aborted, finishes. Passes before and after (a guard).
5. :319 Zotero sync, file download in its batch held. Checks (a), (b), the history saying `stopped` / `project-locked`, 32 sources, and the report as in test 1. **Failed first** at (a).
6. :346 Zotero sync, its `/keys/current` question held. Checks (a), (b), the history saying `failed` / `project-locked` with no batch, and 0 sources. **Failed first** at (a).

Each part of the mend was reverted on its own. With `run.ts` reverted, tests 1, 2 and 5 fail. With `zotero-sync.ts` reverted, test 6 fails.

Encrypted and plain projects: only an encrypted project can be locked (`lockProject` aborts the stop only when it is encrypted). Test 4 covers the plain project.

## Sentences a person sees
None new or changed.

## Existing tests changed
None. `zotero-sync.test.ts` "startBatch refused because the project was locked meanwhile is failed / project-locked, with no batch" locks the project while Zotero answers the key check. It failed with my first ending, `stopped`. I then chose `failed` / `project-locked`, which is today's ending, and the test passes unchanged.

## NEEDS A RULING
1. **(d) "the record says truthfully where it stopped, with the existing sentence".** The sentence exists: "The project was locked during the import; unlock it and resume the batch." (`bulk/run.ts` ≈ :1106). But for an encrypted project it is never saved. The run's last save comes after the lock and is refused, because the record is sealed with the key. So on disk the batch stays "running", and after the unlock it is listed and reported as **"interrupted"** (resumable) with no note. Its counts come from the journal and are truthful (32 items stored before the lock). The live event says "failed". This behaviour is older than this round: it is the same for any lock mid-run, including FR-769's lookup case. Fixing it would change how the batch's records are saved after a lock, which the brief says to stop on. Options: (a) accept "interrupted, resumable, counts from the journal" as the truthful record (recommended; nothing is written for a locked project); (b) keep the lock note in memory and show it after the unlock, as `unsavedStops` does for the stop notes (R413 b, c). That is a small change in `run.ts`, but it is a change to the records and its sentence would show where none shows today. The tests assert (a) as it stands.

## Found that the brief did not expect
- The dry run of a batch (`bulk/run.ts` ≈ :2797, `adapter.scan(ac.signal, …)`, a preview with no store) does not carry the lock stop. If a Zotero Web preview is running when its project is locked, it may still ask Zotero. I did not check this and did not change it.
- An adapter that throws a bare `AbortError` when cut by the lock, rather than the signal's reason (for example a zip extraction in a folder import), would end with the "stopped because…" note in memory instead of the lock note. That note is not saved either (point 1). Zotero Web throws the reason, so I left this alone.

## Runs (single files, `nice -n 10`, `NODE_OPTIONS=--use-openssl-ca`)
- `@ao/library-service`: lock-during-zotero 6 passed (three times) · lock-during-lookups 8 passed · zotero-web-resume 2 passed · zotero-sync-routes 43 passed · zotero-sync-scheduler 43 passed.
- `@ao/library`: zotero-sync 77 passed · zotero-web 95 passed · bulk 103 passed · device 28 passed · lock-stop 5 passed · bulk-closing 2 · bulk-asked-to-wait 1 · failure-cause 5 · zotero-gone 26 · zotero-conflict 41 · key-lock-race 11 · lock-guards 7, all passed.
- Typecheck clean: `@ao/library`, `@ao/library-service`.
- `git status --short` empty. Not pushed.
