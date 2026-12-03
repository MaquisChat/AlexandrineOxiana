# FR-821 and FR-824 — two small TEST gaps closed (tests only; no product code)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join`, branch `r24-join`, head 83736b0. Work only there. TypeScript monorepo (pnpm 10, Node 22, strict ESM, Vitest). You change NO product code: you ADD tests to two existing test files, at the END of each file (after the last existing `describe`/`it`; do not edit, move or re-indent any existing line: another branch edits the middle of these files and must merge cleanly).

## Background
A research app stores a web page sent by its browser extension (`packages/library/src/capture/browser-capture.ts`, `captureBrowserPage`) and a researcher's edited transcript (`packages/library/src/transcript-segments.ts`, `addTranscriptVersion`). Both first write a temporary file under `<library>/.tmp/…` and then store it. In an ENCRYPTED project the temporary file is sealed (`encryptBytes`) before it is written. Two test files guard this: `packages/library/src/capture/browser-capture-sealed.test.ts` (16 tests) and `packages/library/src/transcript-segments-sealed.test.ts` (10 tests). A reviewer found two mutations of the product that these tests do not catch.

## Rules that bind you
Single test files in the FOREGROUND at `nice -n 10`, one command at a time; no background processes; never `git stash`; never push; do not edit anything under `docs/`; remove only files you created, by exact name, never a wildcard; a command a permission check refuses is not tried again in another spelling or with another tool; use `git -C <path>` and absolute paths; no model name anywhere but the two commit trailers below.

## What to add
1. **`browser-capture-sealed.test.ts`: a page that is not ASCII.** Read the file in full first and reuse its own helpers (how it makes a library, an encrypted and a plain project, calls `captureBrowserPage`, reads the stored originals and decrypts them). New test at the end: the page's HTML holds accented letters, CJK characters and an emoji inside a `<p>` (for example `<p>Zoë café — 研究ノート 📚</p>`). Save the same page into an encrypted project and into a plain project. Assert: the stored HTML original of the encrypted project decrypts to EXACTLY the bytes the plain project stores (compare buffers, and their sha256); those bytes, read as UTF-8, contain the paragraph's text unchanged; the asset's recorded sha256 (in the source's record) is the sha256 of those plain bytes in both projects.
   - Prove it: apply this mutation alone in `packages/library/src/capture/browser-capture.ts`: where the HTML string is sealed with `encryptBytes(...)`, seal `Buffer.from(<the string>, "latin1")` instead. Your new test must FAIL with it (say how many tests fail). Restore with `git -C <worktree> checkout -- packages/library/src/capture/browser-capture.ts`.
2. **Both files: the temporary file's mode.** New test at the end of each file: at the moment the store is called (the files already spy on or wrap `repo.createSource` / `repo.addDerivedAsset` to walk the folder at that seam: reuse that seam), every file under the library's `.tmp/capture-*` (first file) or `.tmp/worker-edit-*` (second file) has mode `0o600` (`(stat.mode & 0o777) === 0o600`), in an encrypted project and in a plain one. Do not assert the folder's mode unless the product sets it explicitly (read the code: assert only what the code states).
   - Prove it: mutate the `mode: 0o600` of the temporary write to `0o644` in `browser-capture.ts`, then (separately) in `transcript-segments.ts`; each new test must FAIL with its mutation. Restore each with `git checkout -- <file>`.
   - If the tests run as root and the mode still reads as written (it does: `stat` shows the mode bits regardless of the user), fine; if a umask makes the plain write differ from 0600, report what you see rather than weakening the assertion.

## Runs to report
`NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run <file> --testTimeout 120000` for each of the two files (twice each at the end), then `nice -n 10 pnpm --filter @ao/library typecheck`. If `node_modules` is missing in the worktree run `pnpm install --frozen-lockfile` there first. `git -C <worktree> diff --stat 83736b0..HEAD` shows the two test files only; `git status --short` empty at the end.

## Commit
`test(library): the sealed-temp tests cover a page that is not ASCII and the temporary files' mode (FR-821, FR-824)`, ending with exactly:

```
Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report (your final message, at most 120 words)
The head commit; the tests added (names); for each of the three mutations how many tests failed; the run counts; anything in the product you found WRONG (do not mend it: report it).
