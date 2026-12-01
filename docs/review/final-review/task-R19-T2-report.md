# Report — R19 T2 (wave 2): drag-and-drop attach and the consent form (FR-780)

Worktree `.claude/worktrees/kg-4`, branch `r19-t2-attach`, base 6a23a7c (T1 reviewed and fixed). Head: **435547e**, the commit
`fix(library): a drop whose file stops answering lets go at a stop (FR-780)`. Not pushed.

## What was built

### `packages/library/src/import/attach.ts`
- `AttachOpts.stop?: AbortSignal` (:103-115), as pinned, documented.
- `ATTACH_REASONS.notAnswering = "The folder did not answer. Try again when it is reachable."` (:161-162).
- `anyStop(...)` helper (:196): one signal from the given ones (`AbortSignal.any` only when there are two or more).
- `stoppedByCaller(path)` = `{ path, outcome: "cancelled" }` with no reason (:193).
- **`attachOne`** (:441-):
  - `now = anyStop(repo.lockStopOf(projectId), deps.closing, opts.stop)` (:445).
  - When `now` is already aborted (a stop asked before the file's turn), nothing is read: it throws
    `SourceAbandonedError(now.reason, "realpath")`, classified in `attachEach` (:447).
  - `sourceFolderOutstanding(path)` → `failed(notAnswering)` before anything is read (:449); repeated on `real` once
    known (:458).
  - Through `abandonable(now, …)`: `realOrNearest` and `realInsideLibrary` ("realpath", :457, :459), the stat (:460), the
    sniff (:472; a `SourceAbandonedError` is rethrown, other errors still answer "missing"), the hash
    `sha256File(real, { stop: now })` (:497), `extractMetadata` in `ontoSource` (:320), and `findSidecars` together with
    `resolveItem` as one "metadata" await in `ontoLibrary` (:358-367; the watch's `notReadable` check stays between them).
  - The stores: `addCapturedOriginal` (:326) and each `create(...)` (:390) run inside
    `withSourceStop(anyStop(deps.closing, opts.stop), …)` (`Dropped.storeStop`).
- **`attachEach`** (:502-): the comment is rewritten to say all this. The catch maps `SourceAbandonedError` through
  `stopped()` (:565) and `SourceFolderNotAnsweringError` → `failed(notAnswering)`. `stopped()` follows the plan's order:
  1. `deps.closing?.aborted` or reason `LibraryClosedError` → `cancelled(path)` (attachClosedSentence);
  2. reason `ProjectLockedError` of THIS project → "locked" (see choice 2);
  3. step "copy"/"open" → notAnswering;
  4. else → `{ path, outcome: "cancelled" }`.

### `packages/library/src/consent-docs.ts`
- `attachConsentDocument` is now a wrapper (:58-88) around the old body (`attachForm`).
  - `now = lockStopOf(projectId)`, plus the library session's `closingSignal(lib)` when the caller runs in one.
  - Its outstanding-folder check (:106) runs before the first read.
  - These go through `abandonable(now, …)`: `insideLibrary` ("realpath"), lstat, sniff, hash (`{ stop: now }`), metadata (:109-132).
  - The store (:107 of old) is unchanged.
- Mapping of a `SourceAbandonedError`:
  - closing or `LibraryClosedError` → `LibraryClosedError`;
  - `ProjectLockedError` of this project → `abandonReason(err)`;
  - otherwise → `SourceFolderNotAnsweringError`.
- An outstanding folder → `SourceFolderNotAnsweringError`.

## Choices beyond the letter (please look; none needs a ruling in my view)
1. **`opts.stop` also cancels a file still waiting for its store turn** (`one()`, :526-540). The answer is `{path, outcome:"cancelled"}` at once, in the same way the closing already does (R546 2). Without this, a watch's stop (T4) would wait for ever when the same project's turn is held by ANOTHER drop's stuck read for which no stop was asked. Pinned by a test.
2. **"Locked" is also said when the turn stop's reason is ANOTHER project's lock but this project's own lock stop has aborted.** This is the T1 review's M2: the turn stop keeps the first reason. Under R717 this can only be an encrypted project that really is locked. Otherwise the plan's rule 3 would say "The folder did not answer…" of a project that was locked. The consent form uses the same test, and it never answers "locked" with another project's id. Pinned by a test.
3. **The caller's stop also ends the attach's lookups.** The session's lookup signal is `anyStop(lockStopOf, opts.stop)`, :266. A "metadata" read given up is registered as outstanding until it settles, and with it its lookups. Without this, a watch stopped during a lookup would leave its folder "outstanding" for up to a minute, and T4's next watch would then falsely say "This folder is not answering…".
4. **A stop asked before the file's turn begins reads nothing** (:447). For a LOCKED encrypted project, a missing, folder or unsupported file therefore now answers "The project is locked. Unlock it, then try again." It used to answer missing, folder or unsupported, because the policy check came after the stat and the sniff. This is the plan's `now` applied literally (the lock stop is already aborted). No existing test depended on it.
5. **The consent form also takes `closingSignal(lib)`.** It has no effect today, because the service's route is not in a `whileOpen` scope. The section B table says "Service close: … consent: at once"; that needs the route wrapped in `whileOpen(lib, s.closing.signal, …)`, which is T5's file.

## Tests (each run first; all failed for the right reason: holds never reached, or no rejection/wrong outcome)
`import/attach-abandon.test.ts` (14):
- the plan's it.each over stat/sniff/hash/metadata (closing → cancelled with attachClosedSentence at once; snapshot unchanged; `serialStore` turn free while held);
- the closing while the copy is held (cancelled after `fire()`, not before; no source/marker/temp);
- an encrypted project locked while the hash is held → "The project is locked. Unlock it, then try again.", key wiped before release;
- **R717**: a lock of an UNENCRYPTED project while its drop's hash is held changes nothing (no timer, `fire()` cuts nothing, the drop waits, then comes in after release);
- opts.stop while the sniff is held → `{path, outcome:"cancelled"}` with no reason, the second path also cancelled and never seen by the seam;
- (added) opts.stop while the file waits for its store turn → cancelled at once, nothing read;
- the second drop from an outstanding folder → notAnswering, nothing read; also through a link from another folder (refused on its real path); after release the folder is read again;
- a copy given up for another project's lock → notAnswering;
- (added) own encrypted project locked after another's lock → "locked";
- a held then released read with no stop → same outcome and reason as an unheld twin;
- a metadata read abandoned and answered late → `/dev/fd` count equals baseline, no source.
Mutations (each restored): without choice 2 → its test fails; without choice 1 → its test fails; without the
real-path folder check → the link case fails; without the store stop → the closing-copy test fails.

`consent-docs-abandon.test.ts` (2): the plan's two.

## Researcher-visible sentences
New attach reason (an existing sentence, errors.ts:40, now also `ATTACH_REASONS.notAnswering`): "The folder did not
answer. Try again when it is reachable." Otherwise only existing sentences: attachClosedSentence, "The project is
locked. Unlock it, then try again." A `{ outcome: "cancelled" }` with no reason is new (only for a caller giving `opts.stop`).

## Existing tests changed
None.

## NEEDS A RULING
None. Choices 2 and 4 are changes of wording in edge cases; please confirm or overrule.

## Found in the code
- The consent route (`apps/library-service/src/routes/fieldwork.ts:110`) is not in a closing scope (see choice 5; for T5).
- The plan's attach.ts line numbers matched 6a23a7c to within a line or two.

## Runs (single files, `nice -n 10`)
- import/attach-abandon.test.ts — Tests 14 passed (14)
- consent-docs-abandon.test.ts — Tests 2 passed (2)
- import/attach.test.ts — 69 passed (69); import/attach-closing.test.ts — 5 passed (5)
- repo/fieldwork.test.ts (consent forms) — 31 passed (31); repo/audit-reasons.test.ts — 32 passed (32); import/in-library.test.ts — 32 passed (32)
- import/attach-asked-to-wait.test.ts — 12 passed (12); repo/lock-mid-read.test.ts — 44 passed (44); import/watch.test.ts — 144 passed (144)
- apps/library-service close-during-attach.test.ts — 14 passed (14)
- `pnpm --filter @ao/library typecheck` — clean

## Fix round (Ruling R722) — head 18f48e1

One commit: `test(library): pin every give-up of a drop and a consent form; one home for the folder sentence (FR-780, R722)`.
Every mutation below was applied by script and restored; afterwards all three files were byte-equal to the commit.

1. **M1: the realpath and the in-library check.**
   - New `it.each` in attach-abandon: "the library's closing while the real path / the in-library check is held answers cancelled at once; nothing written; the store turn is free". A link from another folder is dropped:
     - the real path is held on the link;
     - the in-library check is held on its target.
   - Mutations:
     - `realOrNearest` unwrapped: the real-path case FAILS;
     - `realInsideLibrary` unwrapped: the in-library case FAILS.
2. **M2: `opts.stop` reaching the copy.**
   - Test: "the caller's own stop while the copy is held: after the clock fires, 'The folder did not answer…' (the plan's rule 3); no source, no marker, no temp file".
   - Mutation: `storeStop: deps.closing` (without `opts.stop`) FAILS.
   - **Please look:** R722's item 2 says the outcome should be `{ path, outcome: "cancelled" }` with no reason. The plan's T2 rule 3 says step "copy"/"open" → notAnswering, before rule 4. T4 is built against that: a watch's import that answers notAnswering adopts the outstanding read and goes "not answering". The review's M2 fix says notAnswering too.
   - I kept the code as the plan pins it and wrote the test to match. If "cancelled" is wanted for the caller's own stop at the copy, it is a one-line change in `stopped()` (check `opts.stop?.aborted` before rule 3). T4 would then rely on its own `sourceReadsOutstandingUnder` check after a cancelled outcome.
3. **M3: the closing comes before the lock.**
   - Test: "the library's closing and the project's lock asked together while the hash is held: the closing's answer, not 'locked'" (encrypted project; the lock is asked first, so its reason is the read's).
   - Mutation: the "locked" line moved above the "closing" line FAILS.
4. **M4: the consent form's other steps.**
   - `it.each(["stat","sniff","metadata"])`: "a lock while the consent form's %s is held rejects ProjectLockedError; nothing stored". The form is a PNG, so its metadata is read.
   - Mutations: unwrapping the lstat, the sniff or the metadata each FAILS its case.
5. **M5: one home for the sentence.**
   - `FOLDER_NOT_ANSWERING_TEXT` is now in `packages/shared/src/api/sources.ts`, beside `ATTACH_CLOSED_TEXT`.
   - `ATTACH_REASONS.notAnswering` takes it.
   - `apps/library-service/src/errors.ts` changes only its import and the one `FolderNotAnsweringError` line, so it leaves room for T5's addition.
   - Test "the sentence of a folder that did not answer has one home, shared with the service":
     - the values are equal;
     - neither `attach.ts` nor `errors.ts` contains the literal sentence;
     - both import `FOLDER_NOT_ANSWERING_TEXT` from `@ao/shared`.
   - Mutations: the literal put back in attach.ts FAILS; put back in errors.ts FAILS.
6. **M6: a held-then-released drop compared with an unheld one.**
   - The test is now "reads held and then released with no stop asked: the same audit entries and source.json as an unheld drop":
     - identical bytes in two folders;
     - the hash, the metadata and the copy are each held, then released;
     - the drop's new audit entries and its `source.json` are compared with an unheld twin in another project, after the ids, folder names, times, seq, hashes and txn ids are normalised.
   - The review named no mutation for this one. It passes, and it asserts that there are audit entries to compare.
7. **(d): `opts.stop` ends the attach's lookups.**
   - Test "the caller's own stop ends the attach's lookups: the request in the air is aborted". A wrapping dispatcher keeps each OpenAlex request's `signal`. The request is not aborted before the stop, and every one is aborted after it. The given-up metadata read then settles.
   - Mutation: the session's lookup signal without `opts.stop` FAILS.

I1 (the consent route's closing scope) is T5's, by the coordinator's ruling; nothing was done for it here.

Runs (single files, `nice -n 10`):
- attach-abandon 20/20
- consent-docs-abandon 5/5
- attach 69/69
- attach-closing 5/5
- repo/fieldwork (consent forms) 31/31
- service close-during-attach 14/14
- typechecks of `@ao/library`, `@ao/library-service` and `@ao/shared`: clean
