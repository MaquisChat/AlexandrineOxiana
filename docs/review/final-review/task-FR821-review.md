# FR-821 and FR-824: adversarial review (range a7bc58a..f534651)

Reviewer: a fresh reviewer, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-821-capture-temp`, head f534651. No product code was changed and nothing was committed. Each probe file was removed by its exact name, and each mutation was restored with `git checkout -- <file>`. `git status --short` is empty at the end.

## Verdict: READY WITH FIXES

The product code of both mends is correct. Every probe I could build to break it failed: nothing was in the clear, the hashes were equal, the answers were unchanged, and the sweep worked. The fixes are test-only and all Minor. Some assertions say they check something that they cannot see (M1). Two paths and one input class have no test (M2, M3). No ruling is needed.

## Findings

### Critical: none. Important: none.

### Minor

**M1 (FR-821 and FR-824, tests): the "no work folder left" checks cannot see a folder that was left behind.**
- Where: `browser-capture-sealed.test.ts` `workDirs()` (about :73-79) and `transcript-segments-sealed.test.ts:86`. Both filter `.tmp` names by `activeTemp.has(n)`. The product's `finally` runs `activeTemp.delete(name)` whatever happens, so once the capture or edit has ended, a work folder that is still on disk no longer counts.
- Probe: mutations A4 and B5 remove the `fsp.rm(work…)` from the `finally` and keep `activeTemp.delete`. With them, a work folder is left after EVERY capture or edit, and the suites still pass (13/13 and 9/9).
- What a researcher would meet: nothing today, because the product does remove the folder. But a future regression would pile up sealed folders in an encrypted project, and plain page or transcript files in a plain project, until the next writable open, and these tests would not catch it.
- Fix: in the after-checks, list every `capture-*` / `worker-edit-*` under `.tmp` except the crash test's own copy (`capture-crashed-fr821`, `worker-edit-crashed-fr824`). Each kit has its own library, so the `activeTemp` filter is not needed.

**M2 (FR-821, tests): an encrypted capture with only a screenshot, only HTML, or HTML refused but the screenshot kept is never tested.**
- Probe: mutation A10 writes the screenshot unsealed when there is no HTML. It survives (13/13).
- My probe (removed) shows the product correct on all three paths. At the store seam nothing was in the clear. The stored originals decrypt to the PNG and the HTML. The HTML-refused path stored only the sealed screenshot, with its note ("too deeply nested").
- Fix: one parameterised test over these three inputs, walked at the `createSource` seam.

**M3 (FR-824, tests): only ASCII text is tested, so the encoding that `encryptBytes` gets is not guarded.**
- Probe: mutation B8 seals `Buffer.from(text, "latin1")`. It survives (9/9). In the product this would corrupt every non-ASCII transcript of an encrypted project.
- My probe (removed) shows the product correct:
  - for a BOM, accents, CJK, an emoji, lone surrogates and a 5 MB string, `encryptBytes(text)` decrypts to exactly the bytes `fsp.writeFile(file, text)` writes;
  - a WebVTT edit with a BOM, CJK, an emoji and a lone surrogate, stored through `addTranscriptVersion` in an encrypted project and in a plain project, decrypts to the same bytes as the plain project's stored file, with the same sha256.
- Fix: put a non-ASCII line (and a BOM) into the pinned edit.

**M4 (FR-821 and FR-824, tests): "refused before the work folder is made" is not enforced.**
- Probe: A1 and B1 move `projectDataKey` after the `mkdir`. Both survive. Under A1, a locked project makes an empty `capture-*` folder, and the `finally` removes it, so the final file list still matches.
- Nothing can be exposed this way, because the folder is empty. I record it only because the reports and comments claim this ordering.
- FR-824's early check is NOT dead code. `getSource` refuses a locked project first, but `readTranscript` awaits after that. A lock landing in that window is caught by `projectDataKey` before any write. Without the check, the error would come from `encryptBytes`/the store instead.
- It changes no answer in any order. Project not found is answered by the route's `projectParam`/`sourceOf`. Source not found and locked are answered by `getSource`, which comes first in both versions. Invalid input in a locked project is still 400, because validation runs before.
- B12 (a locked key read falling back to plain writes) also survives. It is unreachable for the same reason.

**M5 (both, tests, a limitation, no fix asked): a plain write that is overwritten before any seam cannot be seen.**
- A9 and B2 write the plain bytes first and then the sealed bytes, or remove the plain file. Both survive, because a walk at a seam cannot catch a short-lived file.
- Reading the code proves the product never does this. Each path makes exactly one `writeFile`, of `bytes`, and that is the sealed buffer whenever `key` is set.

### Observations (not findings)
- The report's "Uncertain" about `encryptStream` zero-filling `png` is unfounded. `ByteQueue.take` copies into a new buffer, and `seal` zero-fills only that copy (format.ts about :186-200, :242). My probe sealed buffers of 178 B, 64 KiB, 64 KiB+1 and 300 KB, and each was unchanged afterwards. Nothing reads `png` or `html` after the sealing anyway: the route returns only `{sourceId,status,download,htmlNote}`.
- In an encrypted project the page's caption shows in the clear in the source folder's name, the original files' names and `manifest.json`. This is ruling R32 (readable titles in folder names). It came before this change, and the change does not alter it. The HTML, the PNG and the address were found nowhere in the clear.

## Mutation table (each alone, against the new test file of its commit, restored after)

| # | Commit | Mutation | Result |
|---|---|---|---|
| A1 | FR-821 | `projectDataKey` moved after the `mkdir` | SURVIVED (M4) |
| A2 | FR-821 | HTML written plain only when a post is joined | killed (3) |
| A3 | FR-821 | locked refusal mapped to `InvalidInputError` | killed (1) |
| A4 | FR-821 | work folder never removed (`activeTemp.delete` kept) | SURVIVED (M1) |
| A5 | FR-821 | sealed under a wrong key id | killed (8) |
| A6 | FR-821 | `fromEncrypted: true` always (plain project too) | killed (1) |
| A7 | FR-821 | `encrypted: true` always on `createSource` | killed (1) |
| A8 | FR-821 | `KeyWipedError` not mapped (`instanceof ProjectLockedError` only) | killed (1) |
| A9 | FR-821 | plain write before the sealed overwrite | SURVIVED (M5) |
| A10 | FR-821 | screenshot unsealed when there is no HTML | SURVIVED (M2) |
| A11 | FR-821 | screenshot neither sealed nor flagged (consistent) | killed (6) |
| A12 | FR-821 | `activeTemp.add` removed | killed (6) |
| B1 | FR-824 | `projectDataKey` moved after the `mkdir` | SURVIVED (M4, known) |
| B2 | FR-824 | plain write then removed, before sealing | SURVIVED (M5) |
| B3 | FR-824 | `fromEncrypted: true` always | killed (1) |
| B4 | FR-824 | locked refusal mapped to `InvalidInputError` | killed (1) |
| B5 | FR-824 | work folder never removed | SURVIVED (M1) |
| B6 | FR-824 | sealing only for vtt (txt plain, consistent) | killed (2) |
| B7 | FR-824 | `input.text` sealed instead of the marked `text` | killed (1) |
| B8 | FR-824 | sealed as latin1 | SURVIVED (M3) |
| B9 | FR-824 | `activeTemp.add` removed | killed (5) |
| B10 | FR-824 | `KeyWipedError` not mapped | killed (1) |
| B11 | FR-824 | sealed under a wrong key id | killed (6) |
| B12 | FR-824 | locked key read falls back to plain | SURVIVED (M4, unreachable) |

## Press points

1. **Nothing in the clear.**
   - My walks found nothing at these seams: at the store, during the download, after a lock during the download, on the screenshot-only, HTML-only and HTML-refused paths, and after the route's capture.
   - Between the two writes, reading the code shows one `put`, which always seals first.
   - Inside the governed change: `tx.copyFile` streams decrypt and then encrypt into the staging file (mutate.ts:290-302, atomic.ts `copyFileAtomic`), so the staging file is sealed by construction. I did not walk it inside the transaction.
   - A lock cannot land inside the store: a lock waits for the change in progress (FR-783, `lockPending`).
   - Outside the library: the route parses JSON in memory (32 MB limit; no multipart, no temporary file), and it logs nothing of the page.
   - The marker and the audit entry hold no title or address at the store seam. The audit shape is pinned as unchanged.
2. **The format cannot be confused.** A PLAIN file passed with `fromEncrypted` is refused (`EncryptionFormatError: bad magic`) and nothing is added. A sealed file passed WITHOUT the flag is stored double-sealed: it opens to the sealed bytes, not the PNG. Both flags come from the one `key` variable, and A6, A7 and B3, together with the implementer's "flag dropped" mutations, kill each flag mistake.
3. **Hash and bytes.** For page-only and joined, encrypted and plain, the pins hold the literal sha256 of the plain bytes, and the stored files decrypt to the stripped HTML and the PNG. My probe P5 shows an encrypted transcript equal to a plain one, byte for byte and by hash.
4. **Zero-fill.** Unfounded, as shown above. Link capture's `writeSnapshot` passes a string, which gets its own `Buffer`.
5. **Locked.**
   - My route probe: POST /capture/browser on a locked encrypted project answers 423 `PROJECT_LOCKED` ("This project is locked. Its passphrase is needed."), with and without `alsoDownload`, and the library's file list is unchanged. The base reached the same answer at the store.
   - A lock during the download (merged path) gives `ProjectLockedError`, `.tmp` empty afterwards, nothing in the clear.
   - A lock at the sealing gives `ProjectLockedError` (tests).
   - The transcript route answers 423 (pinned in records.test.ts).
6. **Crash.** What is left is sealed (tests). My probe: a leftover `capture-*` and a leftover `worker-edit-*` are swept at an open where the project is LOCKED (the sweep goes by name only, repo.ts:595-597). A read-only open does not sweep (repo.ts:739 sweeps only on the writable branch), so the sealed leftovers wait for the next writable open.
7. **Key rotated, or encryption switched on or off later.** No such operation exists: encryption is fixed when the project is created, and I found no re-key or passphrase-rotation function. If it ever happened, a sealed file would be refused at the store, with nothing wrong stored (the store requires `tx.encrypted` for a sealed input).
8. **Plain project.** No existing test was edited: records.test.ts only gains one test and an import. The plain pins pass. All existing runs pass.
9. **The tests.** See the table. The walk reads every file, including dot-folders such as `.tmp`, but it skips unreadable files silently (`catch { continue }`); under root that cannot hide anything. A PNG that lay plain only in part would be found only through its unique tail. The test PNG is 178 bytes, a single chunk, so this does not matter here.
10. **The two server.test.ts failures.**
    - `kg-join` is at a7bc58a itself (`git rev-parse HEAD`). It has the fetched CSL files (`bundle.json`, `styles.zip`, `locales`; they are git-ignored and fetched by `pnpm fetch-csl`). There, `server.test.ts -t citations` gives 6 passed, including both of these tests.
    - fr-821's `packages/core/csl` holds only the licence files.
    - The range touches nothing in `packages/core` or the citation routes.
    - This change cannot have caused the failures.

FR-824 extras:
- `addDerivedAsset` with `fromEncrypted` was already used before this commit (transcript-store.ts:50, the worker's transcripts).
- The derivation, the tool, the name, the sha256, the metadata and the audit entry are pinned and pass on both 0c9b4c8 and f534651.
- A refusal by the rules at this store is reachable in the product: a researcher can tighten the governance after a source was made. The test shows nothing left in the clear or in `.tmp` afterwards.
- The search index gets the same plaintext through the store. I did not probe the index.

## Runs (each alone, in the foreground, nice -n 10)
- `browser-capture-sealed` x3: 13/13 each time
- `browser-capture-fallback`: 1/1
- `browser-capture-legal`: 6/6
- `service-support`: 31/31
- `review-later-conflict`: 18/18
- `link-capture`: 70 passed, 1 skipped
- `link-capture-locked`: 3/3
- `transcript-segments-sealed` x3: 9/9 each time
- `transcript-segments`: 20/20
- `transcript-store`: 6/6
- `transcription-jobs` (library): 15/15
- service `server.test.ts`: 2 failed (citations, cause above), 167 passed, 1 skipped
- service `records.test.ts`: 11/11
- typecheck: clean for both @ao/library and @ao/library-service

## Not checked
- A walk INSIDE the transaction while its staging file exists (proved only by reading `copyFileAtomic`).
- The search index's content after an encrypted transcript edit.
- `os.tmpdir()` during a real capture. Reading the code shows nothing written there, but I made no walk.
- Fastify's own handling of a 32 MB body: it was read as in memory, not probed.
- The transcription route tests in the service's `transcription-jobs.test.ts` were not run.
