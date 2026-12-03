# FR-824 — a researcher's EDITED transcript of an ENCRYPTED project must never lie unsealed on the disk. FULL process.

You mend one older fault in a TypeScript monorepo (pnpm 10, Node 22, TypeScript strict, ESM, Vitest). Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-821-capture-temp`, head 0c9b4c8 (it already holds the mend of the same fault for a saved page, FR-821: read its two commits first, your change follows their pattern). Work only there. This change touches what an encrypted project exposes: a fresh reviewer will try to break it, with mutations. Every rule needs a test that fails without the line that keeps it.

## The fault
`addTranscriptVersion` (`packages/library/src/transcript-segments.ts`, about lines 400–440) writes the researcher's edited transcript as a PLAIN file (mode 0600) to `<library>/.tmp/worker-edit-<id>/transcript.<format>` and then stores it through `repo.addDerivedAsset(projectId, sourceId, { fromPath: file, kind: "transcript", … })`, which seals it in an encrypted project. So for the length of that store, and after a crash until the temporary folder is next swept (at the library's next writable opening), the words of an interview of an encrypted project are readable by anything that can read the library's folder. The engine holds the text itself; no external tool needs the plain file.

## Read first
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` IN FULL, then `r22-common.md` and `r23-common.md` in the same folder: every working rule in them binds you (tests first and seen failing; single test files in the FOREGROUND at `nice -n 10`, one command at a time; never `git stash`; never push; do not edit anything under `docs/`; remove only files you created, by exact name, never a wildcard; a refused command is not tried again in another spelling or with another tool; no model name anywhere but the two commit trailers).
2. `git -C <worktree> show 5a1851d 0c9b4c8` (FR-821's mend) and its report `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR821-report.md`: how `projectDataKey`, `encryptBytes`, `isLockedRefusal`/`ProjectLockedError` and the store's sealed input (`fromEncrypted` on `addDerivedAsset`? check `packages/library/src/repo/assets.ts`: does the derived-asset path take an already sealed input as `addCapturedOriginal` does, about :33, :142, :366) are used. Note the report's "Uncertain": `encryptStream` zero-fills the plain buffer it seals; make sure nothing reads your text buffer after the sealing.
3. `transcript-segments.ts` in full with its tests; every caller of `addTranscriptVersion` (the service's route for saving an edit); `packages/library/src/tmp-registry.ts` and the sweep (`repo/repo.ts` about :580-602).
4. The search that found this: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR824-sweep.md`, section P1.
5. In `/home/user/AlexandrineOxiana/docs/handoff/LEDGER.md`, grep `Ruling R30`, `Ruling R50`, `Ruling R26`.

## What must hold after your change
1. **Encrypted project:** from the call of `addTranscriptVersion` to its end, whatever its outcome (stored, refused by the rules, an exception at the store, a crash at any point), NO file anywhere under the library's folder holds the transcript's text in the clear. Smallest change that follows FR-821's: seal the temporary file with the project's key and hand it to the store as an already sealed input; or, if the store offers it without a new API, hand the text over with no temporary file at all. No second sealing format.
2. **A locked encrypted project:** refused before anything is written; the answer of the service's route is what it is today (check and pin it). A lock landing mid-way answers as FR-821's does, with nothing in the clear and no work folder left.
3. **A project that is not encrypted:** unchanged, byte for byte: the same derived asset, kind, label, tool (`human-edit`), hash, audit entries. Existing tests pass unedited.
4. **What is stored is unchanged** in an encrypted project too; the recorded hash is the hash it was before (say what it is a hash of; pin it with a test written against the unchanged code first).
5. **After a crash** what is left in `.tmp/worker-edit-*` is sealed; the existing sweep removes it.
6. No new sentence a person reads; no new dependency; the API of the service and of `addTranscriptVersion` unchanged.

## Tests (write them first; see each fail on 0c9b4c8)
A new test file beside `transcript-segments.ts`'s tests, built like `packages/library/src/capture/browser-capture-sealed.test.ts`: an encrypted project; an edit whose text carries a marker string; at a seam INSIDE the store (a spy on `repo.addDerivedAsset`, whose input file exists when it is called) walk every file under the library's folder: none contains the marker. The same walk after the edit is stored, after one the rules refuse, after an exception thrown at the store, and for a copy of the work folder taken at the seam (the crash case: sealed, decrypts with the project's key, removed by the next open's sweep). The stored transcript decrypts to exactly the edited text. A locked project: refused, the library's file list unchanged. Plain project: pins of the asset, hash and audit entries that pass before and after.

## Runs to report
Each file alone, in the foreground: `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run <file> --testTimeout 120000` for your new file, the existing transcript-segments test files, and `src/capture/browser-capture-sealed.test.ts` (unchanged, still 13 of 13); the service's test file for the transcript edit route the same way with `--filter @ao/library-service`; `nice -n 10 pnpm --filter @ao/library typecheck` and `--filter @ao/library-service typecheck`. The machine may restart: commit as soon as a step is green. `git status --short` empty at the end.

## Commit
`fix(library): an edited transcript of an encrypted project is sealed in the temporary folder too (FR-824)`. Each commit message ends with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR824-report.md` (start it early): what you changed with file:line; each test and that it failed first; how each of the six points is proved; the mutations you ran; anything you could not do as written under NEEDS A RULING (what the brief says, what you found, the options, your recommendation); the runs with counts. Final message: at most 150 words — the head commit, the counts, what is uncertain.
