# FR-832 fix round (Ruling R864): report

- Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-832`, branch `fr-832-destroy-plan`, base 0709b1a. Not pushed.
- Commits:
  - ab90853: walk through a linked derived file; unit tests of the rule.
  - dd537b0: pending OCR entries dropped.
  - 15980ec: review tests and the certificate pin.
  - 2022b43: the several-sources test also uses `failUndo`.
- Head **2022b43**. `git status --short` is empty.
- Status: **DONE**.

## Per ruling

### 1 (I1): a plan of several sources
- **Test:** `packages/library/src/retention-plan-review.test.ts`, "three sources, the third made stale".
  - The third source is the third in the plan's order (`listSourceIds`).
  - At the seam of attempt 0, a late text is stored for the third source, and then every file and folder under the library root is hashed: path plus sha256, with the audit log, `.tmp` and the txn marker's place included. The seam of attempt 1 hashes again, and the two lists must be identical.
  - The test also runs with `seams.failUndo = "trashed"` and checks that no `rolled-back-incomplete-write` warning appears. A stale attempt that had moved a file and rolled back would otherwise leave the hashes equal.
  - The attempt that succeeds destroys all three originals and the late file (status and disk). The returned certificate and the written one name all four, the late file under the third source. There is one `retention.destroy` entry, its `destroyedAssets` are those four, and the chain verifies.
- **Mutation R1** (check on `input.plan.slice(0, 1)`): **1 failed** (this test).
- **Extra mutation:** the whole check moved to after the destroy loop. Caught by this test, through `failUndo`. The hashes alone would not catch it, because the roll-back restores every byte.

### 2 (M1): unit tests of the one rule
- **New file:** `packages/library/src/repo/destroy-rule.test.ts`, 10 tests of the pure function, with no library. Cases:
  - a file with two parents (one destroyed, one kept) is taken;
  - children that stand before their parents are taken (two and three levels, and a proxy of a proxy);
  - a file that names itself, a loop, and a forward pointer all end;
  - proxies only without "include derived"; everything with it;
  - destroyed files are never returned, and the walk stops at them;
  - an original is never taken as derived, and a file of no planned original is left;
  - ruling 4's rows (below).
- **Mutations:**

| Mutation | Failed |
|---|---|
| R26 (`some` → `every`) | 3 |
| R7 (single pass) | 3 |
| destroyed check removed | 2 |
| proxies only with "include derived" | 4 |

### 3 (M2): `assertDue` comes before the check
- **Test:** `retention-plan-review.test.ts`, "files not due and a late derived file stored in the seam". The seam stores a late text on every call, and the clock is set to 2026-11-20 against a rule date of 2026-12-01. The test expects:
  - `InvalidInputError` ("not due for destruction");
  - the seam called once (`[0]`);
  - nothing destroyed and no destruction entry.
- **Mutation R6** (`assertDue` moved after the check): **1 failed**.

### 4 (M3): walk through a linked derived file
- **Product change:** `packages/library/src/repo/destroy.ts:66-82`, `goesWithDestroyed`.
  - A second set, `reached`, drives the walk.
  - A linked derived file that meets the rule (a proxy, or any derived file with "include derived") joins `reached` but not the result.
  - The signature is unchanged.
- **Unit rows:** 4 tests in `destroy-rule.test.ts`:
  - linked text: not returned; its children taken with "include derived"; nothing taken without it;
  - linked proxy: its proxy child taken without "include derived", its text child only with it;
  - two linked files in a row, the child first in the list;
  - a destroyed child of a linked file is not returned.
- **Failed first:** 3 of the 4 failed before the change. The destroyed-child row passed on the old code, as it should.
- **Mutations:**

| Mutation | Failed |
|---|---|
| linked file taken again (`set.add` without `!a.linked`) | 4 |
| walk stops at a linked file (the 0709b1a rule) | 3 |

- **Compared with 56dbf89**, for a source with a linked derived file of a planned original:
  - **At 56dbf89:** the linked file was in the plan set. So:
    - its base name was in `names`, used to search the stray copies in `.tmp/trash-*`;
    - its library-relative path (starting with `..`) was in `paths`, used to look at old copies;
    - its id was in `allIds`, used for the backups and the old copies, and in the plan item's `assetIds`.
    - The destroy loop skipped it (`a.linked`). It was never marked, moved or put in `destroyed`, so the certificate never named it.
  - **Now:** the linked file is in none of `names`, `paths`, `allIds` or `assetIds`. Its in-library children are taken, as at 56dbf89.
  - **Certificate:** the same as at 56dbf89. It names the originals and the in-library files, never the linked one.
  - **The only possible differences:**
    - a stray copy in `.tmp/trash-*` that happens to have the linked file's base name is no longer shredded;
    - an old copy or a backup that matched only on the linked file's path or id is no longer counted as holding the destroyed data.
  - I did not probe these by test. No app path makes a linked derived file.

### 5 (R863 2a): old copies read again on a retry
- **Test:** `retention-plan-review.test.ts`, "an old copy that holds the planned files, removed between the stale attempt and the next". It uses a moved library, as in `retention-old-copies.test.ts`.
  - At seam 0, the test checks that the old copy holds the file, then removes it (`rm` of the old root) and stores a late text.
  - The destruction that succeeds has `oldCopies` equal to `{status:"none", notDestroyed:[], note: OLD_COPIES_NONE_HOLDS}`. That is what the existing test "an old copy that no longer holds the project's files does not count" gets.
  - `r.status` is `"none"`, there is no `destruction-old-copies-pending` warning, and the audit entry has no `oldCopiesNotDestroyed` and no `oldCopiesUnchecked`.
- **Mutation R3** (`copies` kept from the first attempt): **1 failed**.

### 6 (R863 2b): pending OCR entries dropped
- **Product change:** `packages/library/src/repo/destroy.ts:171-177`.
  - Inside the governed change, in the same `source.json` write that drops the pending proxies, `pendingOcr` loses every entry whose `assetId` is an asset marked destroyed by this change. Failed and unfailed entries go alike.
  - An empty list is removed, as `pendingProxies` is.
  - No `tx.record` is added, so the audit entry's `changes` count is unchanged.
- **Tests:** `packages/library/src/retention-ocr-pending.test.ts`, 5 tests. On 0709b1a, **4 failed first**. The fifth, the audit-entry guard, passed on the base, as a guard should; it pins `changes: 4`, the value seen on the base. The tests:
  1. Destroying a (pending entry) and b (failed entry) of one source: `source.json` keeps only c's failed entry, and `failures()` lists only c.
  2. Dropped in the destruction's own change:
     - nothing but `delete` and `retention.destroyed` is added to the audit log, and no `asset.ocr-pending` entry;
     - the details keys are as before, with `destroyedAssets` [a, b] and `changes: 4`, as on the base;
     - the certificate's assets are a and b.
  3. `resumePending` afterwards returns `[]`. No listener result, no worker call, no audit entry; c's entry stays.
  4. A refused destruction (not due) drops nothing and writes nothing.
  5. A source whose only entries are dropped keeps no empty `pendingOcr` key, and a source without one gets none.
- **Certificate and audit entry:** unchanged. The certificate pin and the details-keys pin are green, so there was nothing to STOP on.
- **Mutations of my own:**

| Mutation | Failed |
|---|---|
| O1: only unfailed entries dropped | 3 |
| O2: every entry of the source dropped | 2 |
| O3: the drop moved outside the change (an `editPendingOcr` after `destroyProjectAssets`) | 1 |
| O4: the drop done before the change, even when the destruction does not happen (an `editPendingOcr` of the wanted ids before the attempts) | 2 |

### 7: two pins
- **Certificate pin:** `retention-plan-stale.test.ts:414-416` now pins the VALUES of `oldCopies` (`{status:"none", notDestroyed:[], note:"Old copies of the library left by a move: none known to this computer."}`) and of `notice` (the full sentence, literal).
  - Check: a mutation that always says some old copy is known fails it (1 failed).
- **Locked project (P5):** `retention-plan-review.test.ts`, "a destruction in a locked encrypted project".
  - It stops with `ProjectLockedError`, and every file and folder of the library has the same hash before and after.
  - It stops while planning: the seam is never called.
- **Lock between attempts (P4):** `retention-plan-review.test.ts`, "a lock that lands between two attempts".
  - Attempt 0 is made stale. The seam of attempt 1 locks the project, after attempt 1's plan and before its change.
  - The result is `ProjectLockedError` with seam calls `[0, 1]`. The library is byte for byte as it was once the late file was stored.
  - After unlocking: nothing is destroyed and there is no destruction entry.
- **Not mutation-tested:** the lock check itself. These are pins of behaviour unchanged since 56dbf89.

### 8 and 9
- N1 and N2 were not touched: no change to the worker's folders or to running jobs.
- No new sentence a person reads, no new dependency, and the lockfile is unchanged.
- The `it.fails` live-index probe is untouched.

## Changed lines of tests that existed at 0709b1a
- `packages/library/src/retention-plan-stale.test.ts`:
  - **Before:** `oldCopies: r.original.oldCopies,` and `notice: r.original.notice,`
  - **After:** `oldCopies: { status: "none", notDestroyed: [], note: "Old copies of the library left by a move: none known to this computer." },` and `notice:` followed by the literal notice sentence on the next line.
  - This is a stronger pin, not a weaker one.
- No other line of an existing test was changed.

## Interface changes
- None to signatures.
- **Behaviour:** `goesWithDestroyed` now walks through linked derived files (ruling 4). `destroyAssets` also rewrites `pendingOcr` (ruling 6).

## NEEDS A RULING
None.
- **Note:** the pending proxies are dropped by planned id (`wanted`). The OCR entries are dropped by the ids actually marked destroyed in the change. The two are the same today, because the planner refuses linked and already-destroyed originals.

## Runs (each alone, foreground, `nice -n 10`)
| Run | Result |
|---|---|
| `src/retention-plan-stale.test.ts`, ×3 | 14 passed each time |
| `src/repo/destroy-rule.test.ts`, ×3 | 10 passed each time |
| `src/retention-plan-review.test.ts`, ×3 | 5 passed each time |
| `src/retention-ocr-pending.test.ts`, ×3 | 5 passed each time |
| `src/retention.test.ts` | 23 passed |
| `src/retention-confirm.test.ts` | 3 passed |
| `src/retention-closing.test.ts` | 10 passed |
| `src/retention-old-copies.test.ts` | 41 passed |
| `src/export/retention-r147.test.ts` | 37 passed |
| `src/destruction-reading.test.ts` | 4 passed |
| OCR queue: `src/service-support.test.ts` | 31 passed |
| OCR queue: `src/import/queues-closed.test.ts` | 2 passed |
| OCR queue: `src/job-journal-paths.test.ts` | 26 passed |
| `src/seams-inert.test.ts` | 10 passed |
| service `src/fieldwork-governance.test.ts` | 31 passed |
| service `src/server.test.ts` (imports the OCR queue) | 167 passed, 1 skipped, 2 failed: the two known citation tests that need `pnpm fetch-csl` |
| `pnpm --filter @ao/library typecheck` | clean |
| `pnpm --filter @ao/library-service typecheck` | clean |

- **Scratch:** a folder in my own session scratchpad (`fr832fix/` holding `mut.py`). Both were removed by exact name.
- No command was refused, and no background process was started.
