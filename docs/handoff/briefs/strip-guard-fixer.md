# Brief: FR-948 fix round — pin the per-round bound, make it conservative, truthful comments

Read `/home/user/briefs/COMMON.md` first; it binds. You are a FRESH FIXER (you did not write this code). Crash-safety
ground (the library service must never be ended by a helper) and a security boundary (archived HTML, R101-R107). No new
on-screen words (R1089).

**Worktree and branch:** `/home/user/wt/strip-guard`, branch `wip/strip-round-limit`, at `2334adc3` (pushed). Commit
there (tests in their own commit first); never push. Read first: `/home/user/briefs/strip-guard-implementer.md`,
`/home/user/briefs/strip-guard-reviewer.md`, `git diff a399ddd2 2334adc3`, and the reviewers' phase-1 notes
`/tmp/claude-0/s/386105085435/scratchpad/strip-rev1-phase1.md` and `strip-rev2-phase1.md`. Their logs
(`strip-rev1-*.log`, `strip-rev2-*.log`) are in the scratchpad; their probe scripts were deleted, the page shapes are
below.

You MAY run tests now (one file at a time through `/home/user/bin/aotest`; at most one run at a time). Run strip tests
also WITHOUT the machine's heap setting (from `packages/library`: `env NODE_OPTIONS=--use-openssl-ca pnpm exec vitest
run src/capture/html-strip.test.ts`).

Both reviewers found nothing that ends the process on `2334adc3` (hundreds of real-worker runs at 256 MB and 512 MB),
and the security of stripping holds. Both request changes. Rulings:

1. **Important (reviewer 1): pin the per-round bound in `stripOnce`.** Keeping the bound only in `withCsp` (plant P10)
   passes all 168 tests, and then a 65 KB page ends the whole process at 256 and at 512. Add child-process tests (real
   worker through `stripHtmlSnapshot`, at 256 and 512, like the existing `CHILD_PAGES`) with pages that PASS the pre-scan
   and then grow, expecting today's sentence "The page's HTML could not be processed, so only its screenshot was kept."
   and the process going on:
   - `<style>\3c /style\3e ` followed by the original reviewer's page (20 `<b title="…1,440 CJK…">` then 9,000 `<p>`):
     markup hidden in a style, decoded by `cleanCss`, parsed first in round 2;
   - reviewer 1's template unit: 600 × `</template><small t="漢…(1440)…r"></select><table></a><div><template><table>`
     with a different value each time (905 KB), which ends the process on `a399ddd2`;
   - reviewer 2's "amp8" page: `<strong><code><strong>` + 20 × `<b title="T_k">` + `</strong></strong>y</code>` +
     9000 × `<p>x`, T_k = 1,440 copies of U+4E00+k (65 KB; passes the pre-scan; parse5 builds 260 M attribute
     characters; ends the process at 256 on `a399ddd2`).
   Each must fail under P10 (and under "the bound raised to 512 MiB") — show it.
2. **Make the bound conservative about two-byte strings (both, Minor).** `serializedSize` decides one or two bytes from
   the characters, but V8 can keep a round's output at two bytes a character with none above U+00FF (e.g. `cleanUrl`
   drops a CJK query and the kept slice stays two-byte), so 48 MiB can mean ~96 MiB. Treat a round as wide whenever its
   INPUT had a character above U+00FF (or another rule you show is safe). Test it (a page whose only wide character is in
   a dropped URL query).
3. **Do not double-count the clone kept after 8 rounds (reviewer 2, Minor 3; reviewer 1, Minor 5).** With `insertAt`,
   repeated end tags now count `ADOPTION_CLONES` (32) elements each where parse5 builds 8, so a 2 MB page parse5 builds
   with ~196,000 elements is now refused "too many elements" (it was stored before). And reviewer 1's unit
   `<small><i t="v…1">x</small><pre><nobr t="v…1"><mi><tt t="v…2"><br><nobr t="v…1"><em t="v…2"></div><strong></tt></tt><p>`
   is now short by one element per repetition (it was not before). Make the counts follow parse5 for both (never
   below, and not needlessly above), with tests. If one cannot be fixed without a larger model change, say so and pin
   the current behaviour instead.
4. **Comments state the truth.**
   - The `OLDER_GAPS` comment (`html-strip.test.ts` ~720-726) and the module comment: the reopening-order gap is NOT
     small: it multiplies (amp8: about k × N copies) and gets past every R104 I2 limit; rounds 2-3 are not pre-scanned;
     template / select / table shapes make R²/2 copies the model does not see. The per-round bound is the guard that
     holds for all of them.
   - `ROUND_OUTPUT_MAX_BYTES`'s comment (`html-strip.mjs` ~319-331): say the margins are in output bytes; that safety
     near the cap also depends on what else the heap holds (reviewer 2's mechanism probe: a large chain of pieces left
     as garbage once ended the process after the result was posted, in isolation; 144 real-worker runs never did).
   - The `withCsp` bound is redundant by design (the CSP round adds ~250 characters); say so (no test needed).
5. **Not ruled in (listed as FR-953, a follow-up): an exact pre-scan model** (reopening order, markers, pre-scanning
   rounds 2-3, template/select/table copies). Do not attempt it in this round. Keep the two set-aside units, with the
   corrected comment.
6. The child test "5 MB U+00A0 + CJK under the 256 MB cap" passes on `a399ddd2`: call it a pin in its name or comment.

## Faults to plant (each must be caught; report which)
P10 (the bound only in `withCsp`); the bound raised to 512 MiB; the wide-input rule removed; each part of 3 reverted;
and the earlier faults P1-P6, P9, P11-P16 of reviewer 1 (they must stay caught).

## Checks (one file at a time through `/home/user/bin/aotest`)
`html-strip.test.ts` (with and without the heap setting), the new child tests 5 times each, `browser-capture-text`,
`browser-capture-details`, `browser-capture-legal`, `browser-capture-sealed`, `page-capture`, `page-capture-sealed`,
`pnpm --filter @ao/library run typecheck`, `git diff --check a399ddd2`. Logs:
`/tmp/claude-0/s/386105085435/scratchpad/strip-fix-<n>.log`.

## Report
Commits (tests before fixes); each new test's first failure on `2334adc3`'s product (quoted) or under its fault; planted
faults and results; checks with counts and logs; doubts.
