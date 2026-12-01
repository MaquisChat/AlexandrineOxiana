# Review — R19 T2: drag-and-drop attach and the consent form (FR-780)

Worktree `.claude/worktrees/kg-4`, branch `r19-t2-attach`, range `6a23a7c..435547e`. The reviewer did not build it.

## Verdict: READY WITH FIXES

I could not break the product code of attach. Every read before the change gives up at once under each of the three stops, and the outcome table is exact. Nothing changes for a file that answers. The fixes are about tests, plus one gap in the plan (consent and the service's close) that no task builds.

## Important

**I1. Under the service's close, the consent form's reads before its change are not let go "at once"; no task is planned to do it.**
- Section 2's bound table says "Service close: attach, watch, consent: at once".
- `attachConsentDocument` reads the close through `closingSignal(lib)` (`consent-docs.ts:72`). The route calls it outside any `whileOpen` scope (`apps/library-service/src/routes/fieldwork.ts:110`), so `closing` is always undefined. In the service, the only stop the form has is the project's lock.
- So a consent drop whose read hangs holds the service's close until `IN_FLIGHT_WAIT_MS` (60 s, server.ts:49). It does not hold the lock or the library's close, because it holds no store turn before its change.
- T5's task touches only `errors.ts` and its test. Its tests cover the consent form only for the outstanding-folder 503.
- The implementer noted this ("for T5"), but the plan does not give it to T5.
- Fix: T5 (or a line added to T5) wraps the consent route in `whileOpen(lib, s.closing.signal, …)`, as the attach route already passes `closing` (routes/sources.ts:355). Add a test: the service's close while a consent form's hash is held returns before the read is released.
- The code T2 put in `consent-docs.ts` for this case is right, but nothing reaches it today and nothing pins it (see M4).

## Minor (6)

**M1. The realpath and the in-library check are wrapped, but no test pins them** (`attach.ts:457`, `:459`).
- Mutations: unwrapping `realOrNearest`, or unwrapping `realInsideLibrary`, leaves 14/14 passing in each case.
- Probes on the head (P-B, P-C) show the code is right:
  - realpath held, closing → cancelled with `attachClosedSentence`;
  - realpath held, lock of the encrypted project → "locked";
  - realpath held, `opts.stop` → `{cancelled}` with no reason;
  - the store turn is free while held, and nothing is written;
  - the in-library check held, then the lock → "locked".
- Fix: add `"realpath"` to the `it.each`.

**M2. `opts.stop` reaching the COPY is not pinned.**
- Mutation `storeStop: deps.closing` (dropping `opts.stop`) leaves 14/14 passing.
- `AttachOpts.stop` documents this, and T4's "stop while the import's copy is held" depends on it.
- Fix: one test. Hold the copy, abort `opts.stop`, `fire()`; expect `failed` "The folder did not answer…" (rule 3), with no source and no marker.

**M3. The order "closing before locked" in `stopped()` (`attach.ts:566-569`) is not pinned.**
- Moving the "locked" line above the closing line leaves 14/14 passing.
- Fix: in an encrypted project, with the hash held, close and lock together; expect `cancelled` with `attachClosedSentence`.

**M4. The consent form's wrappers are pinned only for the hash and the outstanding folder.**
- With the lstat unwrapped, the tests pass 2/2.
- With the closing branch of the mapping removed (`consent-docs.ts:79`), they also pass 2/2. That branch cannot be reached until I1 is done.
- The realpath, sniff and metadata wrappers have no test either.
- Fix: with I1, an `it.each` over the steps, and a closing case run in a `whileOpen` scope.

**M5. The sentence "The folder did not answer. Try again when it is reachable." now lives twice.**
- The two places are `ATTACH_REASONS.notAnswering` (`attach.ts:162`) and `apps/library-service/src/errors.ts:189`.
- The plan asks for this, but the house rule is one home per sentence.
- Fix (T5): `errors.ts` takes the sentence from the library's constant.

**M6. "A read held and then released with no stop asked" compares only the outcome and the reason** (`attach-abandon.test.ts:378-397`).
- My probe P-A held the hash, the metadata and the copy, then released each with no stop.
- Compared with an unheld twin, after normalising ids, names and times:
  - the last three audit events are identical (3 = 3 events);
  - `source.json` is identical apart from the random short id in the folder name.
- So the behaviour holds. Pinning this would make the guard real.

## The implementer's choices (the dispatch's letters; the report's numbers in brackets)

- **(a) [2] "Locked" when the turn stop carries another project's lock but this encrypted project is locked too.** Right.
  - It asks `lockStopOf(projectId).aborted`. That is never true for an unencrypted project (projects.ts:602 checks `encrypted` and `isUnlocked`), so it cannot say "locked" falsely.
  - Without it, a person whose project really was locked would read "The folder did not answer…".
  - Pinned: swapping the order fails "whichever lock came first".
- **(b) [4] A locked encrypted project answers "locked" before "missing", "folder", "unsupported", "in the library", and so on.** Right by R386: from the moment a lock is asked, the project counts as locked for every new change. Nothing of the file is looked at for a project that cannot store it.
  - Probe P-H: a missing file and a folder, dropped into a locked project, both get "The project is locked. Unlock it, then try again."
  - No existing test or screen depends on the old order. `attach.test.ts` passes 69/69, `watch.test.ts` 144/144, the service's `lock-during-lookups` 8/8 and `close-during-attach` 14/14. A grep of every test for the sentence finds only the new file and Zotero's.
  - The watch already treats "locked" as pause-and-retry (watch.ts:2030).
- **(c) [1] `opts.stop` also cancels a file still waiting for its store turn.** Right, and T4 needs it: a watch's stop would otherwise wait on another drop's turn, which no stop releases.
  - When the queued run reaches its turn, it throws at `now.aborted` (`attach.ts:447`) before any read.
  - Pinned by its test.
- **(d) [3] `opts.stop` also ends the attach's lookups.** Right. Without it, the abandoned "metadata" op would keep its folder "outstanding" for as long as its lookups take (up to the 30 s HTTP limits). T4's next watch would then say "not answering" falsely.
  - FR-767 holds: `http.ts:409` keeps nothing in the cache when its signal aborted after the answer.
  - `forgetSensitiveIfLocked`, which now can run before the late op ends, is therefore not needed for that op.
  - Not pinned by a T2 test (it is behind the abandonment), but harmless.

## What was pressed, and what held

1. **Contract.**
   - `AttachOpts.stop?: AbortSignal` and `ATTACH_REASONS.notAnswering` match the plan's text exactly.
   - `stopped()` follows the plan's order 1→4, with (a) added to rule 2.
   - The catch classes are disjoint, so their order does not matter.
   - What the person reads, word for word:
     - closing → "The library was closed or went offline before {name} was attached, so nothing was changed. Attach it again when the library is open." (existing, `ATTACH_CLOSED_TEXT`);
     - own lock → "The project is locked. Unlock it, then try again." (existing);
     - a copy or open given up, or an outstanding folder → "The folder did not answer. Try again when it is reachable." (existing, errors.ts:189);
     - the caller's own stop → `cancelled` with no reason (only a caller that passes `opts.stop`; the route never does).
2. **Reads before the change.**
   - Wrapped: realpath (`:457`), the in-library check (`:459`), stat (`:460`), sniff (`:472`), hash (`:497`, "at-once"), the metadata onto a source (`:320`), and the sidecars + `resolveItem` with its lookups as one await (`:358`).
   - Not wrapped:
     - `notReadable` (the watch's own gated call; the watch's gate and T4 cover it);
     - `s.policy`, `s.target`, `s.keys`, `storeInputs` and `collectionExists`, which read the library and not the source.
   - `createSource` and `addCapturedOriginal` read the source only inside `runMutation` (sources.ts:600, through `tx.copyFile`).
   - Probes P-B, P-C and P-D (the metadata of a png onto a source, and its copy) and the it.each cover every step under each stop. After the give-up: nothing written, no marker, no temp file, and `serialStore` runs while the read is held.
3. **Files that answer.** The probe P-A above. `git diff --stat` shows that no existing test file changed.
4. **R717.**
   - A lock of an unencrypted project arms nothing (the new test, and T1's `hasKey`).
   - `lockStopOf` never aborts for an unencrypted project.
   - A `ProjectLockedError` reason only ever comes from a lock that has a key.
   - So no path can say "locked" of a project that is not encrypted.
5. **Outstanding folder.**
   - Refused before anything is read, at `:449`, ahead of the realpath.
   - Repeated on the real path (the link case). Through a link, only the link's own realpath is read.
   - A sibling folder and a subfolder are not refused (probe P-E: both came in).
   - Once the read settles, the folder works again (test).
   - It cannot refuse for ever after a read has settled: `noteAbandonedRead` deletes its entry when the op settles (source-stop.ts:257), and the metadata op's lookups are bounded (aborted by the lock or `opts.stop`, cut by the closing scope, 30 s HTTP limits).
6. **Review Focus 1 (handles).** An abandoned op is never cancelled; it runs to its own end, and its value is dropped (no `onLate`, nothing written).
   - Each extractor closes its handle in its own `finally`: pdf.ts:116-119 (and :90), mobi.ts:115, html.ts:29, and zip's callers epub.ts:110 and docx.ts:75.
   - file-type opens `O_NONBLOCK`, refuses non-regular files, and closes the tokenizer in `finally` (strtok3 FileTokenizer:18-31; file-type `fromTokenizer`).
   - FIFO probe P-G: html's `extractHtml` was given up while its open was pending. After the late open and the writer's close, the descriptor count went back to its baseline (23 = 23).
   - A late result reaches the library by no path: the lookup cache refuses it under an aborted signal, and the closing scope cuts the late lookups.
7. **Consent.** The stops and outcomes are as the plan says:
   - closing or `LibraryClosedError` → `LibraryClosedError`;
   - its own lock → `ProjectLockedError`;
   - otherwise → `SourceFolderNotAnsweringError`;
   - an outstanding folder → `SourceFolderNotAnsweringError`.

   Left unbounded or not "at once", and not planned:
   - I1;
   - the wait for its store turn (`serialStore`, :147), which no stop releases. This is older than T2, and a turn is held only by a read with no stop asked (FR-783's class).

## Mutations (each restored with `git checkout -- <file>`)

| Mutation | Result |
|---|---|
| realpath read unwrapped | **survives** 14/14 (M1) |
| in-library check unwrapped | **survives** 14/14 (M1) |
| swap "locked" and "copy/open → not answering" | fails "…whichever lock came first" |
| "locked" moved above "closing" | **survives** 14/14 (M3) |
| outstanding check on `path` dropped | fails "a second drop … reads nothing" |
| both outstanding checks dropped | fails the same test |
| no stop into the store (`storeStop: undefined`) | fails "closing while the copy is held" |
| store stop without `opts.stop` | **survives** 14/14 (M2) |
| consent lstat unwrapped | **survives** 2/2 (M4) |
| consent closing mapping removed | **survives** 2/2 (M4, I1) |

## Runs (single files, `nice -n 10`)

| Test file | Result |
|---|---|
| attach-abandon | 14/14 |
| consent-docs-abandon | 2/2 |
| attach | 69/69 |
| attach-closing | 5/5 |
| repo/fieldwork (consent forms) | 31/31 |
| watch | 144/144 |
| service close-during-attach | 14/14 |
| service lock-during-lookups | 8/8 |

`@ao/library` typecheck is clean. The probe file is removed and `git status --short` is empty.

## What only a real Mac with a real stalled drive can show
- Whether `realpath`, `stat` or `open` hang on a stalled SMB, NFS, iCloud or File Provider mount, or fail (EIO, ETIMEDOUT), and where.
- Whether file-type's `O_NONBLOCK` open of a regular file on such a mount returns at once.
- Whether a pending read there still closes its handle when it answers late.
- A "dataless" cloud file that is silent for minutes while it is fetched. It is let go only at a stop, so a watch's stop then marks its folder "not answering" until the fetch ends.
- exiftool reading a stalled image or video after its wait was given up: the child keeps working until its 30 s limit (FR-785).
- The service when its 16 file threads are used up by abandoned reads.
- A real Finder drop and a real consent drop through the app while the service closes (I1).
