# FR-824 report: an edited transcript of an encrypted project is sealed in the temporary folder

Status: DONE. Branch `fr-821-capture-temp`. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`. Base 0c9b4c8. Head **f534651**. Not pushed.

Commit: f534651 `fix(library): an edited transcript of an encrypted project is sealed in the temporary folder too (FR-824)`. It carries the two trailers.

## What changed (`packages/library/src/transcript-segments.ts`)
- :38-40, imports: `projectDataKey`, `ProjectLockedError`, `isLockedRefusal`, `encryptBytes`.
- :408-411: `const key = projectDataKey(repo, projectId)` is read before the work folder is made. It is `null` for a plain project. For a locked encrypted project it throws `ProjectLockedError`.
- :418-427: in an encrypted project the text is sealed with `encryptBytes(key.key, key.keyId, text)` before it is written (0600). This is the project's one file format, the same call FR-821 uses. If the sealing refuses because the key was wiped by a lock landing (`isLockedRefusal`), the edit throws `ProjectLockedError(projectId)`, as FR-821's 0c9b4c8 does. A plain project writes `text` exactly as before.
- :431: `...(key ? { fromEncrypted: true } : {})` on `repo.addDerivedAsset`. `DerivedAssetInput.fromEncrypted` already existed (repo/assets.ts:33-34, :142-147 → `sourceEncrypted`), so there is no new store API and no second format.
- The `text` passed to `encryptBytes` is a string. `encryptBytes` makes its own `Buffer.from(text)`, which `encryptStream` may zero-fill, and nothing reads that buffer afterwards. The string itself is untouched.

No new sentence a person reads. No new dependency. The APIs of `addTranscriptVersion` and of the service are unchanged.

## Tests
### New: `packages/library/src/transcript-segments-sealed.test.ts` (9 tests), built like `browser-capture-sealed.test.ts`
Seams, with no product change:
- `vi.spyOn(kit.repo, "addDerivedAsset")`, which checks that the work folder and its input file exist, then walks every file under the library folder for the marker.
- A passthrough `vi.mock("./repo/io.js")` whose `encryptBytes` runs a one-shot hook only when the data holds the marker. That is where the lock lands mid-way.

| Test | On 0c9b4c8 |
|---|---|
| WebVTT edit: nothing in the clear at the store or after; the stored version decrypts, `sha256` = hash of that plaintext, `readTranscript` gives back exactly the edited text; no work folder left | FAILED (`.tmp/worker-edit-*/transcript.vtt` plain at the seam) |
| plain-text edit: same; decrypts to exactly the text; sha256/bytes of the text | FAILED |
| refused by the rules: an identifiable source with no legal basis, then the governance tightened to `requireLegalBasis: true` → `PolicyDeniedError` from inside the store; nothing in the clear at the seam or after; nothing left | FAILED |
| exception thrown at the store: same | FAILED |
| crash at the store: the work folder copied at the seam to `.tmp/worker-edit-crashed-fr824`; its one file `transcript.vtt` is sealed, decrypts with the project key to the text, and is removed by the next open's sweep | FAILED (the copy was plain) |
| locked encrypted project (vtt and txt): `ProjectLockedError`, the store never reached, the library's file list unchanged | PASSED on 0c9b4c8 (see point 2) |
| lock landing as the edit is sealed: `ProjectLockedError`, the store not called, nothing in the clear, no work folder left | FAILED (the edit was stored) |
| pin, encrypted: stored plaintext literal (marks included), name `2026-11-10 Smith - Talk - transcript - pt - human-edit - modified 2026-11-10 0930.vtt.enc`, sha256 `b91198ee…e643`, bytes, mime `text/vtt`, metadata, derivation (except its wall-clock `at`), audit entry `store asset:the-version allow {"op":"asset.derive","txn":"-","changes":1}` | passes on 0c9b4c8 (pin written from its values) |
| pin, plain: same name without `.enc`, same sha256, the stored file is the plain text, same audit entry; a txt edit is `text/plain` with sha256 = hash of the text | passes on 0c9b4c8 (pin) |

### Added to `apps/library-service/src/records.test.ts` (1 test, a pin)
- "FR-824: saving an edited transcript in a locked encrypted project". POST `/projects/:id/sources/:sid/transcripts` answers 423 `{ error: { code: "PROJECT_LOCKED", message: "This project is locked. Its passphrase is needed." } }`. No file under the library holds the text, and there is no `worker-edit-*` folder. It passes on 0c9b4c8 and after.

No existing test was changed.

## The six points
1. **Encrypted, never in the clear.** The walks at the seam inside the store and after each outcome (stored vtt/txt, refused by the rules, store exception, mid-way lock) find nothing. They all found the plain file on 0c9b4c8.
2. **Locked.** The edit is refused before anything is written, and that was already true on 0c9b4c8: `repo.getSource` (transcript-segments.ts, before the work folder) throws `ProjectLockedError` first. The new `projectDataKey` call is a second guard in front of the writes. The route's answer is pinned (423 PROJECT_LOCKED, the message above) and unchanged. A lock landing mid-way answers `ProjectLockedError` (the route maps it to 423), with nothing in the clear and no work folder left.
3. **Plain project unchanged.** The plain pin (name, kind, tool/derivation, sha256, bytes, mime, audit entry, the stored file being the plain text) passes on both 0c9b4c8 and f534651. The existing `transcript-segments.test.ts` (20), `service-support.test.ts` (31), `records.test.ts` and `transcription-jobs.test.ts` route tests all pass unedited.
4. **What is stored is unchanged.** The recorded `sha256` is the SHA-256 of the **plain text stored**: the person's text with the service's `NOTE ao-segment` marks, as UTF-8. It is not the hash of the sealed file. `b91198eefc32a373d674a1609ca7a517dd5541167831a3b69e0adfec9224e643` is the same in the encrypted and the plain project, and the encrypted pin passes before and after. `tx.copyFile` decrypts a `sourceEncrypted` input and hashes the plaintext.
5. **Crash.** What is left in `.tmp/worker-edit-*` is sealed in the project's format and decrypts with the project key. The existing open sweep removes it (`isStaleWorkDir`: the `worker-` prefix, tmp-registry.ts), and the test shows it gone after `kit.reopen()`.
6. No new sentence, no new dependency, no API change.

## Mutations (each against the new file, restored with `git checkout -- packages/library/src/transcript-segments.ts`)
- The text written unsealed (sealing result discarded): 6 fail.
- `fromEncrypted` dropped: 3 fail (the stored version is sealed twice, so the pins and decrypt checks fail).
- The `isLockedRefusal` → `ProjectLockedError` mapping dropped: 1 fails (the mid-way lock test).
- Not killable: moving `projectDataKey` after the write. `getSource` already refuses a locked project before any write, so no test can tell.

## Uncertain
- As in FR-821: a sealed temporary file names its key id. If the project key were rotated between the sealing and the store, the store would refuse, and nothing wrong would be stored.
- The "refused by the rules" case had to be built by tightening governance after the source was made, because the test kit's `addSource` always records a legal basis. It does exercise a real `PolicyDeniedError` from inside `addDerivedAsset`.

## NEEDS A RULING
None.

## Runs (each alone, in the foreground, `nice -n 10`)
- `@ao/library` `src/transcript-segments-sealed.test.ts`: on 0c9b4c8, Tests 6 failed | 3 passed (9). On f534651, Tests 9 passed (9).
- `@ao/library` `src/transcript-segments.test.ts`: Tests 20 passed (20)
- `@ao/library` `src/service-support.test.ts`: Tests 31 passed (31)
- `@ao/library` `src/capture/browser-capture-sealed.test.ts`: Tests 13 passed (13)
- `@ao/library-service` `src/records.test.ts` (holds the POST transcripts route test and the new pin): Tests 11 passed (11), both before and after the fix
- `@ao/library-service` `src/transcription-jobs.test.ts` (also saves an edit through the route): Tests 40 passed (40)
- `pnpm --filter @ao/library typecheck`: clean (exit 0). `pnpm --filter @ao/library-service typecheck`: clean (exit 0).
- `git status --short`: empty.
- `apps/library-service/src/server.test.ts` (one more POST transcripts call, :258) was not run. FR-821's report says it has two unrelated citation failures in this worktree.
