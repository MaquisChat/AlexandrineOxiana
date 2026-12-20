# Brief: FR-948 (HTML strip guard) — adversarial reviewer

Read `/home/user/briefs/COMMON.md` first; it binds. You are an ADVERSARIAL REVIEWER (crash-safety ground: the library
service must never be ended by a helper; and archived HTML is a security boundary, R101-R107). Never commit; probes only
under the scratchpad; leave your worktree exactly as found (`git status` clean). Find what is wrong; do not take the
implementer's word for anything.

**Your worktree:** detached at `2334adc3` (branch `wip/strip-round-limit`, pushed): reviewer 1
`/home/user/wt/strip-rev1`, reviewer 2 `/home/user/wt/strip-rev2` (the coordinator's message says which is yours).
Dependencies installed.

**TWO PHASES.** The test slots are full now. Phase 1 is READ-ONLY: read, design your probes and planted faults, write
them as files (do not run them). Write your phase-1 findings to
`/tmp/claude-0/s/386105085435/scratchpad/strip-rev<N>-phase1.md` and end your turn with a short report. Run nothing
(no `pnpm`, `vitest`, `node`, builds, Python) until the coordinator resumes you with "phase 2". In phase 2, run checks one
file at a time through `/home/user/bin/aotest` (it may wait for a slot). Run the strip tests also WITHOUT this machine's
`--max-old-space-size` (from `packages/library`: `env NODE_OPTIONS=--use-openssl-ca pnpm exec vitest run src/capture/...`).

## What is under review
The fault and the ruling: `/home/user/briefs/strip-guard-implementer.md` (read it whole). Range `a399ddd2..2334adc3`:
- `5f75263d` tests (pre-scan counts against parse5's own tree; a random comparison; `serializedSize` exactness; child
  processes running the real worker through `stripHtmlSnapshot` at 512 MB and 256 MB; pins);
- `21772ddc` sets aside two random units (198, 383) that meet OLDER gaps of the pre-scan model (reopening order;
  markers), with their smallest pages in a comment — a judgement call the coordinator wants you to weigh;
- `2334adc3` the fix in `packages/library/src/capture/html-strip.mjs` (+ `.d.mts`):
  1. the pre-scan charges a formatting element's attributes and bytes again for each copy the parser makes (reopened by
     `reconstruct`; the adoption agency's clone each outer round, at most 8; the inner loop's clone of each formatting
     element between it and the furthest block); after 8 rounds the last clone is inserted back into the model's stack
     (`insertAt`); `<nobr>` reconstructs before its adoption agency;
  2. `serializedSize(node, stop)` mirrors parse5 8.0.1's serializer; `stripOnce` and `withCsp` refuse with a plain
     `Error` (today's sentence "The page's HTML could not be processed, so only its screenshot was kept.") when a round's
     output would pass `ROUND_OUTPUT_MAX_BYTES` (48 MiB, counting 2 bytes a character when any is above U+00FF).
The implementer's measurements (Node 22.23, real worker, 256 MB cap): old code, outputs up to 255.6 MiB (2 bytes) ended
only the worker; 266.7 MiB and up ended the process; the largest stored test page (5 MB of U+00A0) writes 30 MiB and is
still stored; the same page with one CJK character (60 MiB) now fails plainly. The random comparison over 16,000 units:
56 still short (older gaps), worst 552 counted for 669 built. Logs `strip-*.log`, `strip-measure-*.log` in the
scratchpad.

## Look hard at
1. **Can a short page still end the process?** Other amplifiers than formatting copies: the adoption agency with many
   furthest blocks, `<template>` content, foreign content (SVG / MathML) with attributes, `<select>`, tables and foster
   parenting, `<isindex>`-like legacy, comments and doctypes, very long text runs of `&`/`<`/U+00A0 (escapes multiply
   length by 5-6), attribute values of `"` (`&quot;`), mixed one- and two-byte output; the CSP round (`withCsp`); each
   of the 3 rounds; the 512 MB app setting and the 256 MB cap. Reproduce the original page at `a399ddd2` first.
2. **Is the bound itself safe?** Does the allocation that can end the process come only from the join of the
   serializer's output, or also from parse5's tree for a large input, `String(html)`, the surrogate replace, the
   worker's `postMessage` of the result (structured clone: a second copy), or the parent's string? Is 48 MiB safe when
   two strips run at once (`HTML_STRIP_MAX_WORKERS` 2) and a page-text worker runs too? Is `serializedSize` exact
   (escapes, raw-text parents, `noscript`, template content, namespaced attributes, void elements, `<!DOCTYPE>`)? Plant
   an under-count in it and see whether a test catches it.
3. **The pre-scan changes:** can `insertAt` corrupt the model (indices of `lastIndex`, `specials`, `htmlElements`,
   `boundaries`, `listStops`, `tableStops`; ghosts), throw, or make the scan non-linear (a page that makes the pre-scan
   quadratic is a denial of service)? Does `<nobr>`'s extra reconstruct over-count? Does any page that was stored before
   (real-world shapes, the fixtures) get refused now? Are the limits' reasons the existing ones?
4. **The two set-aside units:** is setting them aside right (the gaps are older, the bound contains them), or must the
   model be fixed now? Are there other older gaps the bound does not contain?
5. **Security:** stripping must stay complete (R101-R107): does any refusal path or the new walk let unstripped HTML be
   stored, or change what is stored for a page that is stored?
6. No on-screen word added, removed or changed.

## Planted faults (phase 2; report which tests catch each)
At least: no charge in `reconstruct`; no per-round clone charge; no inner-loop clone charge; no `insertAt` after 8 rounds;
no `<nobr>` reconstruct; `serializedSize` not counting `&nbsp;` (or `&quot;`, or the wide flag); the bound check removed
from `withCsp`; the bound raised to 512 MiB; `SnapshotRefused` thrown instead of a plain `Error`.

## Report (phase 2)
Verdict (approve / request changes); findings ranked Critical / Important / Minor with file:line and a failure scenario;
planted faults and results; counts with log paths.
