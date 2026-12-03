# FR-821 — a page saved with the browser extension into an ENCRYPTED project must never lie unsealed on the disk. FULL process.

You mend one older fault in a TypeScript monorepo (pnpm 10, Node 22, TypeScript strict, ESM, Vitest). Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-821-capture-temp`, cut from `r23-join` (a7bc58a). Work only there. This change touches what an encrypted project exposes: a fresh reviewer will try to break it, with mutations. Every rule needs a test that fails without the line that keeps it.

## The fault
`captureBrowserPage` (`packages/library/src/capture/browser-capture.ts`, about lines 140–156 and on to the end of the function) writes the page's stripped HTML (`page.html`) and its screenshot (`screenshot.png`) as PLAIN files (mode 0600) into `<library>/.tmp/capture-<id>/`, and only afterwards stores them as originals (sealed, in an encrypted project). When the page is a social post, the post's download (`opts.linkCapture.captureUrl`) runs in between and can take minutes. The folder is removed at the end; after a crash it stays until the temporary folder is next swept. So for the time of a capture, and after a crash, the text and picture of a page of an encrypted project are readable by anything that can read the library's folder. Link capture does not do this: for an encrypted project it seals what it writes there (`packages/library/src/capture/link-capture.ts`, `writeSnapshot`, about :367, and the worker's outputs), and the store takes an already sealed input through `fromEncrypted` (`packages/library/src/repo/assets.ts`, about :33, :142, :366).

## Read first
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` IN FULL, then `r22-common.md` and `r23-common.md` in the same folder: every working rule in them binds you (tests first and seen failing; single test files in the FOREGROUND at `nice -n 10`, one command at a time; never `git stash`; never push; do not edit anything under `docs/`; remove only files you created, by exact name; a refused command is not tried again in another spelling or with another tool; no model name anywhere but the two commit trailers).
2. `browser-capture.ts` in full with its tests (`browser-capture*.test.ts` beside it, and the service's route test for the extension's capture); `link-capture.ts` around `writeSnapshot` and wherever it hands sealed files to the store; `repo/assets.ts` (`addCapturedOriginal`, `fromEncrypted`) and the source-creating path the browser capture uses when there is no post to join (`createSource…` with its `files`), to see whether that path takes a sealed input too; `repo/io.ts` (`encryptBytes`, `decryptBytes`); how the project's data key is got in a capture (`projectDataKey`).
3. In `/home/user/AlexandrineOxiana/docs/handoff/LEDGER.md`, grep `Ruling R30` and `Ruling R50` (an encrypted project's content; nothing of a locked project readable), `Ruling R26` (governed, audited, crash-safe changes), and R99, R104 as `browser-capture.ts` cites them.

## What must hold after your change
1. **Encrypted project:** from the moment `captureBrowserPage` is called to its end, whatever its outcome (stored, refused by the rules, the post's download failed, an exception, a crash at any point), NO file anywhere under the library's folder holds the page's HTML or its screenshot in the clear. Prefer the smallest change that follows what the code already does: seal the two files in the temporary folder with the project's key, as link capture does, and store them through `fromEncrypted`; or hand the bytes to the governed change without a temporary file, if the store already offers that. Do not invent a second sealing format.
2. **A locked encrypted project:** the capture is refused before anything is written (check what happens today; the key is not available). Nothing of the page is written anywhere.
3. **A project that is not encrypted:** behaviour unchanged, byte for byte: the same originals, kinds, labels, hashes, audit entries. Its existing tests pass unchanged.
4. **What is stored is unchanged** in an encrypted project too: the same originals and metadata as before; the recorded hash is the hash it was before your change (say in your report what it is a hash of, and prove it equal with a test against the unchanged code path or a known value).
5. **After a crash** (the process dies between writing the temporary files and storing them): what is left in `.tmp/capture-*` is sealed; the existing sweep removes it as before.
6. No new sentence a person reads; no new dependency; the API of the service and of `captureBrowserPage` unchanged.

## Tests (write them first; see each fail on a7bc58a)
- An encrypted project, a page whose HTML carries a marker string (make sure the marker survives `stripHtmlSnapshot`) and a PNG with known bytes: at a point INSIDE the capture where today the plain files exist (use the `linkCapture` stand-in's `captureUrl`, which runs between the write and the store; and for the page-only path find or make the equivalent seam without changing product behaviour), walk every file under the library's folder: none contains the marker or the PNG's bytes. The same walk after the capture has ended, after a capture that the rules refuse, after a capture whose post download fails, and after an exception thrown at the store.
- The same captures in a plain project: results equal to what the unchanged code gives (the existing tests; add one that pins originals, kinds, labels and hashes if none does).
- The stored originals of the encrypted project decrypt to exactly the stripped HTML and the PNG.
- A locked encrypted project: refused; the library folder holds nothing new.

## Runs to report
Each file alone, in the foreground: `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run <file> --testTimeout 120000` for the browser-capture test files and your new one; the service's capture route test file the same way with `--filter @ao/library-service`; `nice -n 10 pnpm --filter @ao/library typecheck` and `--filter @ao/library-service typecheck`. Start with `pnpm install --frozen-lockfile` in your worktree. The machine is shared with a long verification run and may restart: commit as soon as a step is green. `git status --short` empty at the end.

## Commit
`fix(library): a page saved by the extension into an encrypted project is sealed in the temporary folder too (FR-821)`. Each commit message ends with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR821-report.md`: what you changed with file:line; each test and that it failed first; how each of the six points is proved; any other place you saw that writes an encrypted project's content in the clear to a temporary file (list it with file:line, do NOT mend it); anything you could not do as written under NEEDS A RULING (what the brief says, what you found, the options, your recommendation); the runs with counts. Final message: at most 150 words — the head commit, the counts, what is uncertain.
