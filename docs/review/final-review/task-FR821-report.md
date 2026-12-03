# FR-821 report: a page saved by the extension into an encrypted project is sealed in the temporary folder

Status: DONE_WITH_CONCERNS (the concern is two service tests that fail for a reason unrelated to this change; see Runs).
Branch `fr-821-capture-temp`. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`. Base a7bc58a. Head **0c9b4c8**. Not pushed.

Commits:
- 5a1851d `fix(library): a page saved by the extension into an encrypted project is sealed in the temporary folder too (FR-821)`
- 0c9b4c8 `fix(library): a lock landing while the page's files are sealed answers PROJECT_LOCKED (FR-821)`

## What changed (`packages/library/src/capture/browser-capture.ts`)
- :142-145: `const key = projectDataKey(repo, projectId)` is read before the work folder is made. If the project is not encrypted, it is `null`. If the project is encrypted and locked, it throws `ProjectLockedError` there, before anything is written.
- :153-164: a small `put` helper. In an encrypted project it seals with `encryptBytes(key.key, key.keyId, data)`: the project's one file format, the same call link capture's `writeSnapshot` makes (link-capture.ts:368-377). It then writes 0600. In a plain project it writes the bytes as before. If the sealing refuses because the key was wiped (`isLockedRefusal`: a lock landed mid-capture), the capture throws `ProjectLockedError(projectId)`. Link capture does the same at link-capture.ts:285 and :318 (FR-700). Without this, the service would answer a 500 where it used to answer 423 PROJECT_LOCKED.
- :167, :172: the screenshot and the stripped HTML are written through `put`.
- Merged path, `addCapturedOriginal(... { ..., fromEncrypted: true } ...)` when keyed. Page-only path, `repo.createSource(..., files.map(... encrypted: true ...))` when keyed. Both paths already took sealed inputs (assets.ts:366-371 `sourceEncrypted`; sources.ts:52 `SourceInputFile.encrypted`, :625-626). No new format and no new store API.
- :13-15: the doc comment now says the work files are sealed in an encrypted project.
- Imports :26-28 (`ProjectLockedError`, `isLockedRefusal`, `encryptBytes`, `projectDataKey`).

No new sentence a person reads. No new dependency. The APIs of `captureBrowserPage` and the service are unchanged.

## Tests: `packages/library/src/capture/browser-capture-sealed.test.ts` (new, 13 tests)
Seams, with no product change:
- the `linkCapture` stand-in's `captureUrl`, which runs between the write and the store;
- a `vi.spyOn(kit.repo, "createSource")` wrapper, for the page-only path, whose files exist when it is called;
- a passthrough `vi.mock("../repo/io.js")` whose `encryptBytes` can run a one-shot hook first, used only for the mid-capture lock.

Each seam walks every file under the library folder and looks for the HTML marker (checked to survive `stripHtmlSnapshot`), for the whole PNG, and for the PNG's unique tail bytes.

| Test | On a7bc58a |
|---|---|
| the marker survives the stripping (premise) | passes (premise) |
| page of its own: nothing in the clear at the store or after; originals decrypt to stripped HTML / PNG; sha256 = hash of plain bytes | FAILED (plain files found at the seam) |
| joined to the downloaded post: same, walked inside `captureUrl` | FAILED |
| post download fails: walked inside `captureUrl` and at the store of the page's own source | FAILED |
| refused by the rules (browser_capture not allowed) | FAILED |
| exception thrown at the store | FAILED |
| crash between write and store: the work folder copied at the seam to `.tmp/capture-crashed-fr821`; its two files are sealed, decrypt with the project key, and are removed by the next open's sweep | FAILED (the copies were plain) |
| locked encrypted project: `ProjectLockedError`, with and without `linkCapture`; `createSource` and `captureUrl` never called; library file list unchanged | FAILED (`createSource` was reached with plain files on disk) |
| lock landing mid-capture (at the first sealing): `ProjectLockedError`, store not called, nothing in the clear, no work folder left | FAILED after commit 1 (KeyWipedError); added before commit 2's fix |
| encrypted, what is stored, page of its own: names, kinds, `encrypted`, sha256 (literal), bytes, mime, audit entries | passes on a7bc58a (a pin of the unchanged code) |
| encrypted, what is stored, joined to the post | passes on a7bc58a (pin) |
| plain project, page of its own: originals, names, hashes, bytes, mime, stored bytes hash to sha256, audit entries | passes on a7bc58a (pin) |
| plain project, joined to the post: same | passes on a7bc58a (pin) |

The four pins were written from the values a7bc58a produces, and they still pass after the change.

Mutations run against the new file, each restored with `git checkout -- <file>` after its run:
- screenshot written unsealed: 8 fail
- HTML written unsealed: 8 fail
- `fromEncrypted` dropped (merged path): 2 fail
- `encrypted` dropped (createSource path): 2 fail
- a locked project falling back to plain writes: 1 fails

## The six points
1. **Encrypted, never in the clear.** The walks at the seams, and after success, refusal by the rules, a failed download and a store exception, all find nothing.
2. **Locked.** The capture is refused before the work folder is made: `projectDataKey` throws, so neither `createSource` nor `captureUrl` is reached, and the library's file list is unchanged. On a7bc58a the plain files were written first, and the refusal came only at the store. A lock landing mid-capture is also answered `ProjectLockedError`, with nothing in the clear.
3. **Plain project unchanged.** The existing tests (fallback, legal, service-support, review-later-conflict, server.test capture tests) pass unchanged. The new plain-project pins (originals, kinds, names/labels, hashes, audit entries) pass on a7bc58a and after.
4. **What is stored is unchanged.** The recorded `sha256` is the SHA-256 of the **plain bytes**: the stripped HTML (UTF-8) and the PNG exactly as sent. It is not the hash of the sealed file. `tx.copyFile` decrypts a `sourceEncrypted` input on the way and hashes before re-encrypting (atomic.ts:280, mutate.ts:290-301). The encrypted pins hold the literal values from a7bc58a (`dbad5e01…b9b6` for the HTML, 289 bytes; `4c013845…d5d8b` for the PNG, 178 bytes), equal to `sha256(stripped)` and `sha256(PNG)`. The names, the mime types and the audit entries are the same as on a7bc58a.
5. **Crash.** What is left in `.tmp/capture-*` is sealed in the project's format and decrypts with the project key. The existing open sweep (`isStaleWorkDir`, repo.ts:595-597) removes it.
6. No new sentence, no new dependency, no API change.

## Other places seen that write an encrypted project's content in the clear to a temporary file (not mended)
- `packages/library/src/transcript-segments.ts:414` (confirmed by reading): a researcher's edited transcript is written plain into `<library>/.tmp/worker-edit-<id>/transcript.<fmt>` before `addDerivedAsset`. In an encrypted project, that is the transcript text in the clear for the length of the store, and after a crash until the sweep.
- Not verified, worth a look: `packages/library/src/extract/zip.ts:317` (Bulk Import unpacks archives in the clear, `batch-*`), and `packages/library/src/find/fetch-file.ts:428` (free-copy download, `find-*`; that is a public file, but it is about an encrypted project's source).

## Uncertain
- A sealed temporary file names the key id it was sealed under. If the project's key were rotated between the write and the store, the store would refuse to decrypt it, and the capture would fail. It would not store wrong data. Link capture has the same property.
- `encryptStream` zero-fills the plaintext chunks it seals (format.ts:242). The validated `png` buffer may therefore be zeroed after its sealing. Nothing reads it afterwards.

## NEEDS A RULING
None.

## Runs (each alone, in the foreground, `nice -n 10`)
- `@ao/library` `src/capture/browser-capture-sealed.test.ts`: Tests 13 passed (13)
- `@ao/library` `src/capture/browser-capture-fallback.test.ts`: Tests 1 passed (1)
- `@ao/library` `src/capture/browser-capture-legal.test.ts`: Tests 6 passed (6)
- `@ao/library` `src/service-support.test.ts`: Tests 31 passed (31)
- `@ao/library` `src/review-later-conflict.test.ts`: Tests 18 passed (18)
- `@ao/library-service` `src/server.test.ts`: Tests 2 failed | 167 passed | 1 skipped (170). Both failures are citation tests ("POST /cite returns an APA string; GET /styles searches styles" and "R390 (c): POST /bibliography …"). They fail because `GET /styles` returns no styles: the CSL styles are not fetched in this worktree (`packages/core/csl` holds only licence files). This does not touch the capture route, and the capture tests in that file pass. I did not rerun this file on a7bc58a.
- `pnpm --filter @ao/library typecheck`: clean. `pnpm --filter @ao/library-service typecheck`: clean (exit 0).
- `git status --short`: empty.
