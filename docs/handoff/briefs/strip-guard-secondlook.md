# Brief: FR-948 second look — the fix round (both reviewers)

Same rules as your first review (`/home/user/briefs/COMMON.md` binds; `/home/user/briefs/strip-guard-reviewer.md`).
Never commit; probes only under the scratchpad, deleted afterwards; leave your worktree exactly as found.

**Your worktree:** recreated, detached at `4b93326e` (`wip/strip-round-limit`, pushed), dependencies installed:
reviewer 1 `/home/user/wt/strip-rev1`, reviewer 2 `/home/user/wt/strip-rev2`. You MAY run checks now, one file at a time
through `/home/user/bin/aotest` (another agent may hold a slot). Run the strip tests also WITHOUT this machine's heap
setting (from `packages/library`: `env NODE_OPTIONS=--use-openssl-ca pnpm exec vitest run src/capture/html-strip.test.ts`).

## What changed (range `2334adc3..4b93326e`)
The rulings the fixer worked to: `/home/user/briefs/strip-guard-fixer.md` (read it whole).
- `6e800997` tests: six child-process tests at 256 and 512 MB with pages that pass the pre-scan and then grow (markup
  hidden in a style by CSS escapes; 600 template/select/table units; amp8), each expecting the existing sentence and the
  process going on; wide-output tests (a 5 MB U+00A0 page whose only wide character is in a dropped link query, as is,
  as `&#x6f22;`, as a CSS escape; stored when the query holds only the five plain references); a soundness test over nine
  shapes (`mayWiden(page)` must equal whether `stripOnce`'s output is two-byte); exact clone counts; your x1 and x40 unit
  pinned at today's shortfall (FR-953).
- `4b93326e` fix: `mayWiden(html)` counts a round two bytes a character when its input has a character outside
  U+0001-U+00FF, a backslash, or an `&` reference other than amp, lt, gt, quot, nbsp; `serializedSize(node, stop, wide)`;
  `serializeBounded(doc, input)` in both `stripOnce` and `withCsp`; the adoption agency counts the formatting element's
  clone `min(8, rounds)` times (no more 32 per end tag) and inner-loop clones at most three a round; comments rewritten
  (the bound is the guard for every gap; margins in output bytes; heap dependence a measure, not a proof; `withCsp`'s bound
  redundant by design).
- The fixer's plants (all caught): P10, the bound raised to 512 MiB, W1, W2 (input characters only), A1, A2, and your
  earlier P1-P6, P9, P11-P16. The coordinator reran P10: the 6 growing child tests fail; clean, 179/179 without the heap
  setting.

## Look for
1. **A page that still ends the process** at 256 or 512 MB through the real worker on `4b93326e`. In particular: a
   narrow input whose round output V8 keeps two bytes a character that `mayWiden` misses (any other way a string is cut
   from or built as two-byte: cleanUrl, cleanCss, srcset, parse5's attribute or text building, `toLowerCase`, the CSP
   round); a round whose output fits under 48 MiB yet whose join or the next round's parse still ends the process.
2. **Over-refusal:** an ordinary page stored before (on `a399ddd2`) and now refused or reduced to its screenshot. Weigh
   `mayWiden`'s cost (backslashes and references are common in real pages: a page between 24 and 48 MiB written now
   counts double) and the new clone counts (the 2 MB 196,000-element page is accepted again; anything else now refused?).
3. **Counts below parse5's** introduced by the change to `min(8, rounds)` and three inner clones a round (the model must
   not count fewer than parse5 builds, beyond the listed FR-953 gaps).
4. **Tests that pass with the fix reverted** in part; comments that still say more than is true.
5. Security of the strip (R101-R107) unchanged.

## Report (short)
Verdict (approve / approve with Minors / request changes), findings with severity and the page or plant that shows each,
the checks you ran with counts and logs (`/tmp/claude-0/s/386105085435/scratchpad/strip-rev<N>-2-<n>.log`), doubts.
