# Brief: FR-948 — a short page must never make the HTML strip helper end the whole library service

Read `/home/user/briefs/COMMON.md` first; it binds. You are the IMPLEMENTER. Crash-safety ground: full process (two
adversarial reviewers follow you). No new on-screen words (R1089): reuse an existing sentence or reason that is true.

**Worktree and branch:** `/home/user/wt/strip-guard`, branch `wip/strip-round-limit`, at `a399ddd2` (the head of
`held/ci-test-fixes`). Dependencies are installed. Commit there; never push.

**TWO PHASES.** Phase 1 (now): read, design, write the tests (do not run them), and END YOUR TURN with a short phase-1
report (the design; each test and what you expect it to do on `a399ddd2`). Run nothing: no `pnpm`, `vitest`, `node`,
builds (three other agents are testing). The coordinator resumes you with "phase 2": then run the tests (they must fail
first; quote it), write the fix, run the checks, and report.

## The fault (list item FR-948; found by a reviewer of FR-928 by probe)
The HTML strip worker (`packages/library/src/capture/html-strip.mjs`; started in `browser-capture.ts` ~483, cap
`HTML_STRIP_HEAP_MB` 256, or the process's `--max-old-space-size`, 512 in the app) pre-scans the page
(`PRESCAN_LIMITS`, `prescanCounts`), then parses and serialises it once per round (`stripHtml` ~983-995, at most 3
rounds). R847 (2) / R104 I2 want a strip that runs out of memory to end only its worker. Node gives a worker at its cap
only about 16 MB more while it stops it; a single allocation that does not fit ends the whole process (SIGABRT).

The reviewer's page: about 65,000 characters, 20 `<b title="…">` elements each with a 1,440-character title (CJK), then
9,000 `<p>`. The parser reopens the open formatting elements in each new paragraph, so each `<p>` gets copies of the
20 `<b>` with their titles. The pre-scan counts the reopened elements again (`elements`) but NOT their attributes'
bytes again (~363 and the reopening code; check), so the page passes the pre-scan. The first round serialises about
263 million characters; the second round's parse of that ends the whole process (SIGABRT at 256 MB and at 512 MB).

## The ruling
1. **Root cause:** the pre-scan counts a reopened formatting element's attributes and attribute bytes again, as the
   parser makes them again; the page above is then refused by the existing limit with its existing reason ("too many
   attribute bytes", shown as today's sentence "The page's HTML was not kept (…); its screenshot was."). Find every
   other place where the parser copies an element with its attributes (the adoption agency's clones, reconstruction of
   active formatting elements, anything else) and count it the same way.
2. **Defence in depth:** before each round's `serialize` (or as the tree is built), bound the size the round's output
   would have, and refuse the page before any single allocation could reach the cap. Measure on the real worker (Node
   22) what output size a round can reach safely at 256 MB, and set the bound with a clear margin. A page over it gets
   the existing outcome of a strip that failed ("The page's HTML could not be processed, so only its screenshot was
   kept." — a plain error, not a `SnapshotRefused` with a new reason), its screenshot kept, as today.
3. Nothing else changes: every capture fixture and test page is stored as today (check: none is refused by the new
   counts). Do not change the page-text worker or the citation sandbox (they are other items).

## Tests first
- The reviewer's page (and a variant shaped to pass the root-cause fix but reach the defence) in a CHILD PROCESS under
  the app's heap setting (512 MB) and at 256 MB, running the real worker through `stripHtmlSnapshot`, so a fatal error
  fails the test instead of killing the runner (see how `packages/library/src/capture/page-text.test.ts`'s "FR-928"
  block on branch `wip/worker-oom` does it: `git show 64f06582:packages/library/src/capture/page-text.test.ts`). They
  must fail on `a399ddd2` (the child aborts).
- Pins: the pre-scan's counts for a page with reopened formatting elements with attributes (unit test of
  `prescanCounts`); the existing fixtures unchanged; a strip that grows in small steps still ends only its worker.

## Phase-2 checks (one file at a time through `/home/user/bin/aotest <log> <cmd>`)
`packages/library/src/capture/html-strip.test.ts`, `browser-capture.test.ts`, `browser-capture-text.test.ts`, any other
test file that uses the strip (grep), `pnpm --filter @ao/library run typecheck`, `git diff --check a399ddd2`. Run the new
tests 5 times each, and also WITHOUT this machine's `NODE_OPTIONS` `--max-old-space-size` (from `packages/library`:
`env NODE_OPTIONS=--use-openssl-ca pnpm exec vitest run src/capture/...`). Logs:
`/tmp/claude-0/s/386105085435/scratchpad/strip-<n>.log`.

## Report (phase 2)
Commits (tests before fixes); each test's first failure (quoted) or "pin"; the measured bound and margin; checks with
counts and logs; anything you could not test; your doubts.
