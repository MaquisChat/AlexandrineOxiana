# Phase 2, stage 1, Task 1 — fix round (the timing core)

You are a FRESH fixer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2-t1`, branch `p2s1-t1-due-core`, head 4278dcb. Work only there. Report: `task-P2S1-t1-fix-report.md` in the PLAN folder.

## Read first
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/p2-common.md` (it sends you to the working rules; all bind you).
2. The review `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-P2S1-t1-review.md` in full (findings I1, R1 to R5, the Minor list, "Rules no test catches").
3. `apps/library-service/src/due-core.ts` and `due-core.test.ts` in full.

## What to do (the coordinator's ruling on the review; nothing else)
1. **I1 (Important): nothing of a forgotten group stays reachable inside a pass while another group's run goes on.** `passOnce` must not hold the `items()` answer or the `due` list across `await this.runOne(picked)`. Test first: the review describes its throwaway test (a run of group B held open, `forget("A")`, A left out of `items()`, a forced garbage collection, a `WeakRef` to A's item object). Make that a kept test. Do NOT change any Vitest configuration: get a collector at run time (`node:v8` `setFlagsFromString("--expose_gc")` with `node:vm` `runInNewContext("gc")`, or the equivalent), and make the test robust (collect, yield, collect again). See it fail on 4278dcb first.
2. **R1: `stop()` returns even if `items()` or `obstacle` never settles.** Race those two awaits with the same wake that already ends the wait for a run; a pass woken this way starts nothing and counts nothing. Test first (an `items()` that never settles; an `obstacle` that never settles): `await core.stop()` settles, and no timer is left.
3. **R3: a query never writes.** `dueAt(item)` must not add anything to the core's memory (today `parts()` writes `future` for a base dated in the future). A pass may still pin a future base, as now. Test first: `forget("A")`, then `dueAt(itemOfA)` with a `lastAttemptAt` in the future: `memory()` holds no group and no key of A. The answer `dueAt` gives must stay the same as before for an item the pass has already seen.
4. **Three tests for the choices no test pins** (the review's "Rules no test catches"; the product already behaves this way, so each test is checked by breaking the line it guards and seeing it red): an `obstacle` that throws counts as held (no run; looked at again at the next tick; one debug note); a `run` that throws counts as an attempt (the item waits its interval); `dueAt` on a stopped core answers Infinity.

## Must not change
- The interface in the plan's "Produces" block (names, parameters, constants): the reviewer found it exact.
- R2, R4, R5 and the Minor findings: they are LISTED, not built (the owner's lighter process, Ruling R825). Do not mend them.
- The Zotero scheduler and its tests; any other file. This round touches `due-core.ts` and `due-core.test.ts` only.

## Runs to report
`NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library-service exec vitest run src/due-core.test.ts --testTimeout 120000` (run it three times: the collector test must be steady), the Zotero scheduler's test file, `nice -n 10 pnpm --filter @ao/library-service typecheck`.

One commit: `fix(service): the timing core lets go of a forgotten group during a run; stop always returns; a query never writes (stage 1, T1 review)`. Final message: at most 120 words — the head commit, the counts, each of the four points done or not, what is uncertain.
