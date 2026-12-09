# Second look: round 29, stage S4, the fix round 317bf09..41b6968 (branch `r29-s4-held-copies`)

**Verdict: READY WITH FIXES.** Nothing Critical. One Important finding (test-only): the new "closed exactly once" test
does not catch a second close made with `closeSync` (S4L-F1). Six Minor findings: four about comments, two about tests.
I checked that the product's behaviour is unchanged. Outside comments, the only product change is `lockOverwriteSeams.settle`.
It does nothing outside NODE_ENV "test", and no product code calls it.

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-22`. Before I started: HEAD 41b6968, branch `r29-s4-held-copies`,
`status --short` empty. The same at the end (section 12). All my logs and scripts are in
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/` and their names start
with `S4-look-`. The mutation scripts are `S4-look-mut.py` and `S4-look-mut.sh`. The settle probe outside vitest is
`S4-look-settle.mts`. Below, "lib" means `packages/library/src/fr828-lock-overwrite.test.ts`, "fill" means the new
`packages/library/src/fr828-fill-syncs-and-closes-once.test.ts`, and "svc" means
`apps/library-service/src/fr828-service-lock-overwrite.test.ts`.

## 1. The thirteen rulings

| Ruling | Result | Evidence (file:line at 41b6968) |
|---|---|---|
| R-1 | built as ruled | lib:306-348. B's later entry is shown not started by `expect(filled).toEqual([333, 111])` (lib:340). A's drain does not wait for B: `expect(took).toBeLessThan(bound / 2)` (lib:341). R12 fails by assertion `[333,222,111]`. Its starting half alone (L-R12s) fails the same way. Its waiting half alone (R12w) fails with `3003 < 1500`. |
| R-2 | built as ruled | Unit drain test lib:295, `within(…, 600 + 1_000)` must give `"drained"`. W9 lib:746, `within(kit.lib.close()…, LOCK_CANCEL_BOUND_MS + 1_000)` must give `"closed"`. R21 fails both by assertion (`'late'`). |
| R-3 | built differently | The new fill file, fill:87-92. A spy on `node:fs`'s `close`, with the count per held descriptor `[1, 1]`. R09 fails by assertion. A second close through `closeSync` is **not** caught (S4L-F1). |
| R-4 | built as ruled | lib:723-724 is `toBeLessThan(1_000)`. Lines 727-728 (`maxGap * 3 < fillMs`, `maxGap < 100`) are unchanged. M8 fails W5 by assertion (`417 < 140`). INCALL fails W4b by assertion (`1 >= 1950`). |
| R-5 | built as ruled | (a) lock-overwrites.ts:206-211. (b) worker-client.ts:398-402 (wording: S4L-F5). |
| R-6 | built as ruled | lock-overwrites.ts:174-176. The timer stays not `unref`ed (line 176). The comment is misleading for the service (S4L-F2). |
| R-7 | built as ruled | shred.ts:174-175 |
| R-8 | built by the second way | lib:762-783. The fill order is checked through `beforeFill`: `expect(fillSizes).toEqual([copySize, 290, …, 230])`. X2 fails by assertion, and so does smallest first. |
| R-9 | built as ruled | `afterEach` lib:125-147, svc:181-206 (`rm` in `finally` at svc:204-205), fill:61-68. `settle` is at lock-overwrites.ts:66-86, inside `lockOverwriteSeams`, and there is no new export. I proved it myself in lib AND svc (section 3e). |
| R-10 | built as ruled | shred.ts:175-177 |
| R-11 | nothing | — |
| R-12 | built as corrected | shred.ts:238-241. The macOS sentence is right in direction but leaves out a step (S4L-F4). |
| R-13 | built as ruled | fill:71-85. R27 fails. A sync before the writes, a sync before the last write, a close before the sync, and a sync of the first file only each fail by assertion. |

## 2. Findings

**S4L-F1, Important, tests.** "Each held descriptor is closed exactly once" is pinned only for closes made through the
callback `fs.close`. My mutation L04 adds `try { closeSync(fd) } catch {}` after `await closeFd(fd)` in the fill's
`finally`. Under it every test passes, in fill (`S4-look-mut-L04-second-closeSync-fill-1.log`, 2 passed) and in lib
(`S4-look-mut-L04-second-closeSync-lib-1.log`, 28 passed). The spy replaces only `close`, and `closeSync` is passed
through unspied (fill:25). The held count does not move, so no other check sees it either. The test's name (fill:87) and
the file's header (fill:4) promise the general property. This matters for a person: a second close of a number that
was reused in the meantime closes some other open file of the service. A second close through the existing `giveUp`
(L04b) IS caught, by `expect(heldCount()).toBe(0)` (fill:91, `-2`) and by the registry check. **Fix (tests):** in the
fill file's `vi.mock`, spy `closeSync` too, and count `close` plus `closeSync` calls per held descriptor.

**S4L-F2, Minor, comment.** R-6 at lock-overwrites.ts:174-175 says: "a process that would otherwise end stays alive
until the zeroing has run, because an unref'ed timer would let a clean exit leave the decrypted copy un-overwritten".
That is TRUE only when the event loop runs empty. The product's service never ends that way. Its shutdown
(`apps/library-service/src/main.ts:87-99`) runs `svc.close()` and then `endService`. That is `process.exit(code)`
(`end-process.ts:41-42`), or SIGKILL when a read is outstanding or at the forced exit. Neither waits for a timer,
`unref`ed or not. At the service's clean end, what zeroes is the library close's drain, which is bounded. Whatever is
not done when the bound runs out is cut by `process.exit`, as the drain's own comment says ("a quit counts as a crash").
A signal with no handler kills the process at once either way. **Fix (comment):** add that this holds for a natural end
of the event loop, and that the service ends by `process.exit` after its library's close, so there only the close's
bounded drain applies.

**S4L-F3, Minor, tests.** The `afterEach` can name the wrong test. It checks for a moment when
`entryCount() === 0 && heldCount() === 0`. A fill that ends after that moment is charged to the next test. I saw it
under mutation L11 (`started` never set; `S4-look-mut-L11-started-never-set-lib-1.log`). The R-1 test failed by its own
assertion `[333,111,333,222]`, but its second, doubled fill decremented the count only after R-1's check. The next test
("a fill that fails on one file …") then failed at lib:365 with `expected -1 to be +0`, and the registry message carried
that test's name. The mutant is still caught by assertion, so this concerns only how faults are diagnosed. **Fix
(tests, optional):** once the condition holds, check it again after a short pause (one or two event-loop turns, or
50 ms) before passing.

**S4L-F4, Minor, comment.** R-12 as corrected (shred.ts:240-241) says Node's fsync on macOS "falls back to a plain
fsync" when the file system refuses F_FULLFSYNC. libuv 1.51.0 (`uv__fs_fsync`, fs.c:170-191) tries F_FULLFSYNC, then
F_BARRIERFSYNC (`fcntl(…, 85)`), and only then `fsync`. On the main point the coordinator is right and the review's
section 10 was wrong. **Fix (comment, optional):** "falls back to F_BARRIERFSYNC or a plain fsync".

**S4L-F5, Minor, comment.** R-5b (worker-client.ts:399-401) says a lock that arrives during the close "registers its
drain too late". That happens only when no earlier lock of that library has registered one. When an earlier lock has,
`watchClose` registers nothing (it returns at `overwritesDrained.has(lib)`, worker-client.ts:405). The drain that is
already running took its list of entries when it started (`drain`: lock-overwrites.ts:214, called synchronously from
`library.ts:499`). Either way, the statement about the effect ("its entry has only its timer") is TRUE. **Fix (comment,
optional):** "… is not taken by that close (its drain was mapped already, or is registered too late), so its entry has
only its timer".

**S4L-F6, Minor, tests (comment in a test).** W12's comment (lib:762-763) says "no order of the directory's entries is
also the order by size". The arrangement guarantees this only for the creation order and its reverse. A hash order of
the directory could match the size order by chance, though the chance is negligible with 21 files. The test itself is
sound: X2 fails it in both of my runs. **Fix:** "neither the order in which the files are made nor its reverse is the
order by size".

**S4L-F7, Minor, tests (observation, within the ruling).** No committed test covers `settle` itself. Four `settle`
mutations pass every committed test (section 9): the `testing()` guard removed (L01), not closing (L02), resetting the
count always (L03), not releasing waiters (L12). R-9 asked for the leak demonstration not to be committed, so this
follows the ruling. None of these mutations changes what the product does for a person, because no product code calls
`settle` (point 3a). My uncommitted probe does catch L02.

## 3. Point 3: the `settle` seam

**(a) Inert outside tests.** I ran `S4-look-settle.mts` with `tsx` outside vitest
(`S4-look-settle-prod.log`, `S4-look-settle-test.log`).
- NODE_ENV unset: `after hold: entries=1 held=1`, then `after settle(): entries=1 held=1`. At the bound (806 ms) the copy
  was zeroed (`zeroed=true nlink=0`).
- NODE_ENV "production": the same.
- NODE_ENV "test": `after settle(): entries=0 held=0`, and the copy was **not** zeroed (`zeroed=false`), as documented.

No product code calls it. A search for `.settle()` finds only the three test files (lib:135, svc:200, fill:65) and an
unrelated `h.settle()` in `downloads.ts`. `lockOverwriteSeams` is not re-exported from the package index. The service
test reaches it by a deep path. The `const testing` declared after the object is not a problem. `settle`'s body reads
`testing` only when it is called, after the module has been evaluated. `lock-overwrites.ts` imports only `node:fs` and
`./fs/shred.js`, which does not import it back, so no cycle can call it during evaluation.

**(b) What it does to each entry it drops.** It closes every descriptor through `giveUp`, with `closeSync` and
`heldNow--` for each. My AFTER-LEAK probe checked `/proc/self/fd` after a leak: no descriptor still points at the
leaked files (`S4-look-mut-P-LEAK-LIB-lib-1.log`, the probe passed). Under L02 the same probe fails with
`expected [ …(2) ] to deeply equal []`. `settle` sets `started`, clears the timer (`clearTimeout`), deletes the entry
and calls `resolveDone()`. That releases `overwritesSettled` (in the probe under NODE_ENV test it resolved in 2 ms with
`pending=0`) and any drain, which awaits the same `done`.

**(c) An entry whose fill has started.** `settle` skips it (`if (e.started) continue`), so the entry stays. The held
count is reset to 0 only when no entry is left, so a running fill's own decrements stay consistent. The leak message is
built BEFORE `settle` in all three files (lib:134 then 135, svc:199 then 200, fill:64 then 65), so the leaking test's
own numbers are reported. The reset cannot make a later test pass that should fail: it runs only in the `afterEach` of
a test that is failing anyway. It cannot clean a hung fill either, so the tests after it keep failing. The one way
blame can land on the wrong test is S4L-F3, and that does not come from `settle`.

**(d) Called by mistake.** It is called only in the three `afterEach` hooks, each inside `if (leak)` (or `if (left)`),
right before the throw. No test body calls it.

**(e) A deliberately leaking test.** Committed nothing, and restored with `git checkout`.
- In lib (`S4-look-mut-P-LEAK-LIB-lib-1.log`): `Tests 1 failed | 29 passed (30)`. The only failure was
  `the test "zz-S4-look LEAK probe: leaves one entry with two descriptors" left the lock-overwrite registry not empty:
  1 entries, 2 descriptors`. The next tests (my AFTER-LEAK probe, then the unit drain test with its
  `heldCount() === 2`) passed.
- In svc (`S4-look-mut-P-LEAK-SVC-svc-1.log`): `Tests 1 failed | 2 passed (3)`, with its own name in the message. W5b,
  which comes after it, asserts `heldCount() === 1` and passed. No `ao-fr828-p0-service-*` folder was left in /tmp, so
  the `finally` removed it.

## 4. Point 4: the new file

**(a) Counting by descriptor number.** Only code that imports the mocked `node:fs` goes through the spied `close`. That
is the transformed source modules: `lock-overwrites.ts` (its `closeFd`) and the test itself. These do NOT go through
it:
- `closeSync` (`giveUp`, `openForOverwriteSync`, the walk's catch);
- `rmSync` (Node's internal binding);
- `fs/promises` `FileHandle.close`;
- vitest's own file I/O (its externalized modules get the real `node:fs`).

The only spied closes in the window are therefore the fill's closes of the held numbers. Those numbers are all distinct
and all open from the hold until their own close. If a number freed by one close were reopened by something else, that
other close would not go through the spy. So the count cannot reach 2 by chance, and a doubled callback close cannot be
hidden. Ten runs in a row (`S4-look-fill10-1.log` … `-10.log`) gave 2 passed each time, that is, counts `[1, 1]` every
time. Three more verbose runs gave the same (`S4-look-head-fill-1..3.log`).

**(b) A second close not made through `fs.close`.** Through `closeSync` (L04): NOT caught (S4L-F1). Through `giveUp`
(L04b): caught by `expect(heldCount()).toBe(0)` (`-2`) and by the registry message.

**(c) The mock reaches the product.** The counts prove it: one close per held descriptor seen through the spy, and 3
writes on the 3 MB descriptor seen through the `write` spy behind `promisify(write)` in shred.ts. If the spy had broken
`promisify`'s `{ bytesWritten }`, the loop would have stopped after one write and `toHaveLength(3)` would have failed.
R27 gives `expected [] to have a length of 1`, so the `fsync` spy is the product's too. The mock does not leak into
other files: vitest's default `isolate: true` applies (`packages/library/vitest.config.ts` does not change it), and 13
other test files use the same `vi.mock("node:fs")` pattern.

**(d) The order test.** Writes, syncs and closes are matched per descriptor (`callsOn(f, fd)`), so "after the last
write" means the last write of THAT descriptor. Each case below fails by assertion:
- sync before every write (L05): `expected 1 to be greater than 4`;
- sync before the last write only (L05b): `expected 3 to be greater than 4`;
- close before the sync, both inside the zeroing (L06b): `expected 5 to be less than 4`, and the once-test `[2, 2]`;
- sync deferred until after the close (L06): `expected [] to have a length of 1`;
- sync of the first file only (L07): `expected [] to have a length of 1`, on the second descriptor.

## 5. Point 5: R-1's test

B's later entry is shown not started by `filled` equalling `[333, 111]` right after A's drain. `beforeFill` was never
called for 222, and that entry's timer is a minute plus 3 s away. Each half of R12 fails for its own reason:
- starting every library's entries (L-R12s): `expected [ 333, 222, 111 ] to deeply equal [ 333, 111 ]`;
- waiting for every library's entries (R12w): `expected 3003 to be less than 1500`.

Measured with the P-TIMES probe (`S4-look-mut-P-TIMES-lib-1.log`): A's drain took 2 ms against a limit of 1 500 and a
race of 4 000. The whole test took 11 ms and 14 ms (`S4-look-head-lib-2.log`, `-3.log`). That leaves more than a second
for a loaded disk's fsync of one 111-byte file, and the mutant (3 003 ms) is twice the limit. The first wait (up to
3 000 ms for B's fill to start) has its timer already due.

## 6. Point 6: W12

The sizes are `100 + ((i*7) % 20) * 10`. Since gcd(7, 20) = 1 this is a permutation of 100…290, all different. In
creation order they run 100, 170, 240, 110, 180, …, which is neither ascending nor descending. The copy is asserted
larger than 290 (lib:772) and measured 4 038.
- Directory order (X2): fails, `[4038, 100, 170, 200, 270, 140, …]`.
- Smallest first (L10): fails, `[100, 110, 120, …]`.
- "Largest first, ties in directory order": this IS the product's comparator (stable sort, 0 for ties), and W12 has no
  ties, so it must pass, and it does.

Under X2 the copy happened to come first in directory order in both my run and the fixer's. Only the new order
assertion catches it.

## 7. Point 7: R-4

With the 1 000 ms limit:
- The zeroing inside the lock's own call (INCALL) fails five tests by assertion: W4b (`expected 1 to be greater than or
  equal to 1950`), W5's ratio (`429 < 146`), "opens before the removal…" (`[false,false]`), "an entry not yet started"
  (`{pending: 0}`), and R-1.
- The synchronous fill (M8) fails W5 by assertion: `expected 417 to be less than 140`.

## 8. Point 8: are the comments true?

| Comment | Verdict | Shown by |
|---|---|---|
| R-5a, at `drain` (lock-overwrites.ts:209-210) | TRUE | `WorkerClient.close` (worker-client.ts:454-459): kills, then `allUntil(…, Date.now() + LOCK_CANCEL_BOUND_MS)` |
| R-5b, at `watchClose` (worker-client.ts:399-401) | TRUE in effect, imprecise wording (S4L-F5) | worker-client.ts:405, library.ts:497-499, lock-overwrites.ts:214 |
| R-6, at the timer (lock-overwrites.ts:174-175) | TRUE for a natural end of the event loop. MISLEADING for the service, which ends by `process.exit` or SIGKILL. A signal with no handler ends the process at once either way (S4L-F2) | main.ts:87-99, end-process.ts:40-57 |
| R-7, at `holdTreeForOverwriteSync` (shred.ts:174-175) | TRUE | shred.ts:183-211: every entry is `lstat`ed before the sort; the cap applies only at the open (213) |
| R-10 (shred.ts:175-177) | TRUE in substance. "Closed at the bound" means at its fill, which may come earlier at a library close. "Never written" holds while the outside file keeps a name, and zeroing it after its owner deletes it would harm nothing | `openForOverwriteSync` needs `nlink === 1`; `overwriteDetached` writes only at `nlink === 0` (shred.ts:245) |
| R-12, sparse files (shred.ts:238-239) | TRUE | shred.ts:246-253 write `st.size` bytes; an error is thrown and the fill counts it (lock-overwrites.ts:193-194) |
| R-12, macOS (shred.ts:240-241, as corrected in 41b6968) | Right in direction, incomplete: F_BARRIERFSYNC comes before the plain fsync (S4L-F4) | libuv fs.c:170-191; `node -p process.versions.uv` gives 1.51.0 |
| The comment of `settle` (lock-overwrites.ts:67-71) | TRUE | its body (74-85); my probe (section 3) |
| Test comments in lib (afterEach, the drain test, R-1, W5, W9) | TRUE, except that "fails here, by its own name" can name the next test (S4L-F3) | logs above |
| W12's test comment | Overclaims "no order of the directory's entries" (S4L-F6) | — |
| fill header and spy comment | TRUE ("keep the real functions' own properties": the 3-writes assertion would fail otherwise) | fill:84 |

**Which is right about macOS?** The coordinator. On macOS, Node's `fs.fsync` goes through libuv's `uv__fs_fsync`, which
asks for `F_FULLFSYNC` first. The review's section 10 ("Node's fsync on macOS is fsync(2), not F_FULLFSYNC") was wrong.
`fsyncSync`, used by `overwriteDetachedSync` (shred.ts:160) and by the by-name overwrite through `FileHandle.sync()`
(shred.ts:78), takes the same libuv request (`uv_fs_fsync`, run synchronously, or on the thread pool for the handle), so
it takes the same path. That last point comes from my knowledge of Node's `fs` bindings. I did not read Node's source
here.

## 9. Point 2: nothing loosened

**Product code.** I filtered the diff's `-` and `+` lines and dropped those that start with `*`, `//` or `/**`. What
remains is only `-} = {};` replaced by the `settle` member and its body (lock-overwrites.ts:72-86). The `^export` lines
of all three product files are identical between 317bf09 and 41b6968. `packages/library/src/index.ts` is untouched.

**Removed or changed lines in the tests:**

| File | Removed line (−) | What stands in its place | At least as strong? |
|---|---|---|---|
| lib | `afterEach(async () => {` | `afterEach(async (ctx) => {` | yes (same body, plus the name) |
| lib | the comment "…a test that leaves one fails here." | the same comment plus "by its own name, after the registry has been settled" | comment |
| lib | `if (left === "late") throw new Error(\`the lock-overwrite registry was not empty…\`)` | `const leak = left === "late" ? \`the test "${name}" …\` : undefined; if (leak) settle(); … if (leak) throw new Error(leak);` | yes: same condition, still thrown last, the numbers taken before `settle` |
| lib | `await drains[0]!();` | `expect(await within(drains[0]!().then(() => "drained"), 1_600)).toBe("drained")` | stronger |
| lib | `expect(lockMs).toBeLessThan(100);` | `expect(lockMs).toBeLessThan(1_000);` | **loosened, as ruled (R-4)**; the ratio and `maxGap < 100` are unchanged; M8 and INCALL are still caught |
| lib | `await kit.lib.close();` | `expect(await within(kit.lib.close().then(() => "closed"), 3_000)).toBe("closed")` | stronger |
| lib | `writeFileSync(f, \`p${i} ${IN_MARK}\`);` | the same text padded with `w` to its own size (100–290) | yes: it still holds IN_MARK, and the 13-file `includes(IN_MARK)` check is kept |
| svc | the whole old `afterEach` (14 lines) | the same steps inside `try`; the same check (`entryCount() === 0 && heldCount() === 0`, 10 000 ms), now `.then(() => false, () => true)` and a throw after `settle`; `rm` moved to `finally` | yes: same condition, same wait; an error from `svc.close()` still propagates (`finally` does not swallow it) |

## 10. Mutations

Each mutation was run alone and restored with `git checkout --` on all six touched files. Status was empty and HEAD was
41b6968 after every run. The logs are `S4-look-mut-<id>-<file>-1.log`.

| Id | Mutation | File | Result |
|---|---|---|---|
| R12 | drain takes every library's entries | lib | ASSERTION: R-1 `[333,222,111]` |
| R12w | drain waits for every library's entries | lib | ASSERTION: R-1 `3003 < 1500` |
| L-R12s | drain starts every library's entries (waits only for its own) | lib | ASSERTION: R-1 `[333,222,111]` |
| R21 | drain without a bound | lib | ASSERTION: unit drain `'late'`, W9 `'late'` |
| R09 | second `closeFd` in the fill's `finally` | fill | ASSERTION: once-test `[2,2]` |
| R27 | no `fsync` | fill | ASSERTION: order test `expected []…length of 1` |
| M8 | synchronous fill | lib | ASSERTION: W5 `417 < 140` |
| INCALL | zeroing inside the lock's call | lib | ASSERTION: W4b `1 ≥ 1950`, W5, opens-before, not-yet-started, R-1 |
| X2 | directory order | lib | ASSERTION: W12 order, W13 `+0 to be 1` |
| L01 | `settle` without the `testing()` guard | lib | NOT caught (no product caller: no effect for a person) |
| L02 | `settle` does not close what it drops | lib | NOT caught by committed tests; caught by my uncommitted probe (`L02-settle-noclose+P-LEAK-LIB`: AFTER-LEAK `[…(2)]`) |
| L03 | `settle` sets the count to 0 even with entries left | lib | NOT caught (test-only seam; no effect for a person) |
| L12 | `settle` does not release waiters | lib | NOT caught (test-only seam) |
| L04 | second close by `closeSync` | fill, lib | **NOT caught** in either (S4L-F1; it would change the product for a person: it can close another open file) |
| L04b | second close by `giveUp` | fill | ASSERTION: `heldCount() -2 to be +0`, plus the registry check |
| L05 | sync before every write | fill | ASSERTION: `1 > 4` |
| L05b | sync before the last write | fill | ASSERTION: `3 > 4` |
| L06 | sync deferred past the close | fill | ASSERTION: `[]…length of 1` |
| L06b | close, then sync, inside the zeroing | fill | ASSERTION: `5 < 4` and `[2,2]` |
| L07 | sync of the first held file only | fill | ASSERTION: `[]…length of 1` |
| L08 | drain waits twice the bound | lib | ASSERTION: W9 `'late'` (the unit drain test, bound 600, still passes at 1 200 < 1 600) |
| L09 | drain takes only other libraries' entries | lib | ASSERTION: unit drain `+0 to be 1`, R-1 `[333,222]`, W9 `[]` |
| L10 | smallest first | lib | ASSERTION: W12 `[100,110,…]`, W13 `2 to be 1` |
| L11 | `started` checked but never set | lib | ASSERTION: R-1 `[333,111,333,222]`; the next test is wrongly blamed for `-1` (S4L-F3); W8 by the registry check |

No mutation was caught only by a time-out, and no run printed "Test timed out". Of the mutations not caught, only L04
changes what the product does for a person.

## 11. Head runs and measured times

| File | Runs | Results and times |
|---|---|---|
| lib | 3 | 28 passed ×3; 39.5 s, 40.0 s, 39.4 s (`S4-look-head-lib-1..3.log`) |
| fill | 3 + 10 | 2 passed ×13; about 0.65 s each (`S4-look-head-fill-1..3.log`, `S4-look-fill10-1..10.log`) |
| svc | 3 | 2 passed ×3; 16.3 s, 16.4 s, 16.4 s (`S4-look-head-svc-1..3.log`) |
| `fs/fr828-held-copies.test.ts` | 1 | 15 passed (`S4-look-head-shred.log`) |
| `fs/fr851-overwrite-opens-what-was-checked.test.ts` | 1 | 24 passed (`S4-look-head-f851.log`) |
| typecheck library / service | 1 each | exit 0 (`S4-look-tc-lib.log`, `S4-look-tc-svc.log`) |

No test failed by a time-out.

Measured against each bound (`S4-look-mut-P-TIMES-lib-1.log`, a probe that only added `console.log` lines, restored
afterwards):

| Bound | Measured |
|---|---|
| R-1: A's drain < 1 500, race 4 000 | 2 ms (mutant R12w: 3 003) |
| Unit drain: ≥ 590, < 1 600, race 1 600 | 603 ms |
| W9: ≥ 1 900, < 2 500, race 3 000 | 2 002 ms |
| W5: lock < 1 000; maxGap·3 < fillMs; maxGap < 100 | lockMs 3, maxGap 2, fillMs 203 (M8: 417 vs 140; INCALL: 429 vs 146) |
| W4b: zeroing ≥ 1 950 after the lock | passes (INCALL: 1) |
| svc W5b, W7 | 3.8 s and 5.5–5.7 s per test |

## 12. What I could not check, and the state at the end

- macOS: I did not run anything on a Mac. The libuv statement rests on the downloaded fs.c (read only). That its version
  is 1.51.0 is the coordinator's statement; `node -p process.versions.uv` gives 1.51.0 here. That `fsyncSync` takes the
  same path comes from my knowledge of Node's bindings, not from reading Node's source here.
- Windows, and a real power cut (for the fsync): not checked.
- The worktree: HEAD 41b6968, branch `r29-s4-held-copies`, `git status --short` empty.
- Processes: `ps` showed no vitest, tsx or kg-22 process of mine left.
- Scratch files: mine all start with `S4-look-` and are left as evidence. I removed none and changed no other file.

## 13. Questions for the coordinator

- **Q1 (S4L-F1).** Spy `closeSync` too in the fill file, so that "closed exactly once" covers both kinds of close?
  Recommendation: yes. It is a small, test-only change.
- **Q2 (S4L-F2).** Add a clause to the R-6 comment saying that the service ends by `process.exit` after its library's
  bounded close drain, so the timer keeps nothing alive there? Recommendation: yes, one clause.
- **Q3 (S4L-F3).** Check the `afterEach` registry condition a second time after a short pause, so that a late decrement
  is charged to the test that caused it? Recommendation: optional; list it.
- **Q4 (S4L-F4, F5, F6).** Make the three small wording fixes (F_BARRIERFSYNC; "not taken by that close"; "neither
  creation order nor its reverse")? Recommendation: fold them into the same pass if Q1 is done, otherwise list them.
