# FR-821 and FR-824 — fix round (TESTS ONLY). FULL process.

You are a FRESH fixer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-821-capture-temp`, head f534651. Work only there. You change NO product code: an independent reviewer tried to break two small mends (a page saved by the browser extension, and a researcher's edited transcript, are now sealed in the library's temporary folder in an encrypted project) and found the product code correct, but eight of his mutations survived the tests. You close the gaps he names, in the two test files, and nothing else.

## Read first
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` IN FULL, then `r22-common.md` and `r23-common.md` in the same folder: every working rule in them binds you (single test files in the FOREGROUND at `nice -n 10`, one command at a time; never `git stash`; never push; do not edit anything under `docs/`; remove only files you created, by exact name, never a wildcard; a refused command is not tried again in another spelling or with another tool; no model name anywhere but the two commit trailers).
2. The review `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR821-review.md` in full (findings M1 to M5 and the mutation table).
3. `packages/library/src/capture/browser-capture-sealed.test.ts` and `packages/library/src/transcript-segments-sealed.test.ts` in full, with the product code they test (`capture/browser-capture.ts`, `transcript-segments.ts` about :400-440).

## The coordinator's rulings (Ruling R841): build these, nothing else
1. **M1 (both files): the "no work folder left" checks must see a folder that is left.** In the after-checks list EVERY `capture-*` (and `worker-edit-*`) folder under the library's `.tmp`, except the crash test's own copy by its exact name (`capture-crashed-fr821`, `worker-edit-crashed-fr824`); do not filter by `activeTemp`. Prove it: with the product's `fsp.rm(work…)` removed from the `finally` (mutations A4 and B5 of the review; apply each alone, then `git checkout -- <file>`), the suites now FAIL.
2. **M2 (FR-821): an encrypted capture with only a screenshot, with only HTML, and with HTML that is refused while the screenshot is kept** (the review names the refusal: "too deeply nested"): one parameterised test over the three inputs, walked at the `createSource` seam (nothing in the clear), and the stored originals decrypt to the PNG and/or the stripped HTML. Prove it kills mutation A10 (the screenshot written unsealed when there is no HTML).
3. **M3 (FR-824): the text's encoding is guarded.** The pinned edit carries a byte-order mark, accented letters, CJK, an emoji and a lone surrogate; the stored transcript of an encrypted project decrypts to exactly the bytes a plain project stores for the same text (same sha256). Prove it kills mutation B8 (`Buffer.from(text, "latin1")` sealed). If a pinned literal hash changes because the pinned text changed, re-derive it from the UNCHANGED code path (the plain project) and say so.
4. **M4 and M5: not built** (nothing can be exposed: an empty folder for a locked project; a plain write that is overwritten before any seam cannot be seen by a walk, and the code makes exactly one write). Leave them.

## Runs to report
`NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run <file> --testTimeout 120000` for each of the two files (three times each at the end: are they steady?), `src/capture/browser-capture-fallback.test.ts`, `src/capture/browser-capture-legal.test.ts`, `src/transcript-segments.test.ts`; `nice -n 10 pnpm --filter @ao/library typecheck`. `git diff --stat f534651..HEAD` shows the two test files only. `git status --short` empty at the end.

## Commit
`test(library): the sealed-temp tests see a leftover work folder, the screenshot-only and HTML-only captures, and a transcript that is not ASCII (FR-821, FR-824 review)`, ending with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR821-fix-report.md`: per ruling, the test and the mutation it now kills (with the failing count you saw); anything in the product you found WRONG while doing this (do not mend it: report it); the runs with counts. Final message: at most 120 words — the head commit, the counts, anything wrong in the product.
