# Task P2S1-t1 — fix round: report

Worktree `.claude/worktrees/p2-t1`, branch `p2s1-t1-due-core`, base 4278dcb, head **76615ee** (one commit, not pushed). Files changed: `apps/library-service/src/due-core.ts`, `apps/library-service/src/due-core.test.ts` only. No Vitest configuration changed. The interface ("Produces" block) is unchanged: the only changes are private methods and doc comments. R2, R4, R5 and the Minor findings were not mended.

## 1. I1 (Important): a forgotten group is let go during another group's run — DONE
- `due-core.ts:238` new private `choose(forgets, told)`: reads `items()`, builds the due list, asks `obstacle`, and returns only `{ picked }` (or "none" / "again" / "stopped"). `read` and `due` live only in its frame.
- `due-core.ts:204` `passOnce` keeps only `picked` across `await this.runOne(picked)`. The loop, the forget re-read, the lock-ends-the-pass rule and the obstacle note are kept as before.
- Test `due-core.test.ts:485` "a forgotten group's items are let go while another group's run goes on". The `items()` stand-in keeps a `WeakRef` to each object of group A it hands out. B's run is held open, then `locked.add("A")` and `forget("A")`, then `collect()` (gc, setImmediate, gc, setImmediate, gc). The test expects no A object alive and `memory()` = `{groups:["B"],keys:["b"]}`. The collector is got at run time (`due-core.test.ts:24-36`): `node:v8` `setFlagsFromString("--expose_gc")` and `node:vm` `runInNewContext("gc")`.
- Failed first on 4278dcb: "expected [ WeakRef{} ] to have a length of +0 but got 1" (1 of A's objects alive, as the review found). Steady over three runs after the mend.

## 2. R1: `stop()` returns even if `items()` or `obstacle` never settles — DONE
- `due-core.ts:274` new private `orStop(p)`. It races `p` with the same `wake` that `stop()` calls, returns undefined if the core is stopped first or meanwhile, and throws a rejection of `p` (so a throwing `items()` still gives the "could not be read" note, and a throwing `obstacle` still counts as held).
- It is used for `items()` (`:239`), `obstacle` (`:251`) and the run (`runOne`, `:300`, which replaces the old inline race).
- A pass woken this way starts nothing and counts nothing. `passOnce` returns false (`:204-224`). Then `pass()` (`:191`) leaves `failing` alone, and the `finally` (`:226-231`) leaves `obstacleFailing` alone and gives no note.
- The `stop()` doc comment was updated (`:118-121`).
- Tests:
  - `due-core.test.ts:512` "stop returns even if items() never settles; no timer is left and nothing starts";
  - `:527` "stop returns even if obstacle never settles; no timer is left and nothing starts or is counted".
  - Each checks that `stop()` has settled after `advance(0)`, timer count 0, then a day later: no start, no note, `memory()` empty.
- Both failed first on 4278dcb ("expected false to be true", and the `afterEach` stop hung to the 60 s hook timeout).
- **Existing test changed:** test 15, "stop leaves no timer; a pass in flight starts nothing more; paused items never run", `due-core.test.ts:435-443`. It asserted that `stop()` WAITS for a pass reading the items (`expect(stopped).toBe(false)`). R1 makes stop return at once, so the assertion is now `expect(stopped).toBe(true)`. After `letItems()`, the test still checks that nothing starts and no timer is left (an `advance(0)` was added before that check). This change also failed on 4278dcb, as it should.

## 3. R3: a query never writes — DONE
- `parts(item, now, pin)` (`due-core.ts:310`): the future-base pin is written (`:326`) and dropped (`:329`) only when `pin` is true. `choose` passes true (`:245`), and `dueAt` passes false (`:156`). Without a pin, a query answers "from now + everyMs", as a pass would on first sight. For an item the pass has already seen, the matched-pin branch is unchanged, so the answer is the same as before.
- Test `due-core.test.ts:550` "dueAt is a query: it puts nothing of a forgotten group back into memory()":
  - a pass pins a and b;
  - `forget("A")`;
  - `dueAt(a)` = now + DAY, and `memory()` stays `{groups:["B"],keys:["b"]}`;
  - the same for a never-seen item c;
  - `dueAt(b)` stays T0 + MIN + DAY (the pinned answer) before and after.
- Failed first on 4278dcb: "expected { groups: [ 'A', 'B' ] … } to deeply equal { groups: [ 'B' ], keys: [ 'b' ] }".

## 4. Three tests for choices no test pinned — DONE
Each passed on 4278dcb (the behaviour exists). Each was then seen red with the line it guards broken, and the product file was restored with `git checkout -- apps/library-service/src/due-core.ts`.
- `due-core.test.ts:575` "an obstacle that throws counts as held: no run, asked again at the next tick, one debug note".
  - Broken: `ob = { kind: "held", why: "unknown" }` → `ob = undefined` (4278dcb `:225`).
  - Red: "expected [ { key: 'a', … } ] to deeply equal []".
- `:592` "a run that throws counts as an attempt: the item waits its interval".
  - First break tried: the rejection handler returns `{ attempted: false }` (`:269`). The test stayed GREEN. That return value alone changes nothing, because the mark set at the start is kept, so the own count still holds the item.
  - The true break of "counted as not attempted" (the review's U3): the rejection handler also puts back the earlier mark, as the not-attempted path does, and returns `{ attempted: false }`.
  - Red: "expected 1804842120000 to be 1804928520000" (due at once instead of a day later).
- `:611` "dueAt on a stopped core answers Infinity".
  - Broken: `this.stopped ||` removed from `parts` (`:280`).
  - Red: "expected 1804842120000 to be Infinity".

## Runs (foreground, one at a time, `nice -n 10`)
- `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library-service exec vitest run src/due-core.test.ts --testTimeout 120000`:
  - before the mend, on 4278dcb's product: 5 failed | 17 passed (22). Failed: I1, R1 ×2, R3, and test 15 as changed.
  - after the mend, three runs: **22 passed (22)** each time.
- `src/zotero-sync-scheduler.test.ts`, same command: **43 passed (43)**.
- `nice -n 10 pnpm --filter @ao/library-service typecheck`: clean (`tsc -p tsconfig.json`, no output).

## Uncertain
- The collector test depends on V8 letting go of a finished async frame. It was steady in three runs on this machine's Node 22, but it is not guaranteed by the language.
- The obstacle-failure note is still said at the end of a pass, which is after the run when an item was picked; this is as before. A pass ended by stop now leaves the "said once" state as it was, where before it reset it.

`git status --short`: empty. No scratch files were created; nothing was removed.
