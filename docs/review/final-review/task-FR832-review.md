# FR-832 adversarial review (range 56dbf89..0709b1a, head 0709b1a)

**Verdict: READY WITH FIXES.** I found no hole in the product code. The check runs inside the change, before anything is written, on every source of the plan. A stale attempt leaves the library unchanged byte for byte. The retry plans everything again. The gaps are in the tests: three ways to break the rule or the check pass the builder's suite (findings I1 and M1). There are also two NEEDS A RULING items next to this fix.

Findings: 0 Critical, 1 Important, 3 Minor, 2 NEEDS A RULING (outside the window this branch closes).

## Findings

### Important
**I1. No test checks a plan of more than one source.**
- The code is right. `destroy.ts:146` loops over every plan item.
- Mutation R1 limits the check to the first plan item (`input.plan.slice(0, 1)`). All 14 tests of `retention-plan-stale.test.ts` still pass, and so do the 23 of `retention.test.ts`.
- What it would leave behind: a late derived text of an original in the second or a later source of the plan. It would stay live, on disk and searchable, and the certificate would not name it.
- My probe P1 kills it. P1 plans three sources and makes the third stale. It also proves that the stale attempt changed no byte of the library: every file and folder was hashed before and after.
- Fix: add a test with several sources.

### Minor
**M1. The shape of the one rule is not pinned.** Both mutations below are in `goesWithDestroyed`, `destroy.ts:65-79`, and both pass the builder's file and `retention.test.ts`.
- R26 (`parents.some` → `every`) would leave a derived file with two parents (one destroyed original, one kept) live and uncertified. My probe P8 kills it.
- R7 (the fixpoint becomes a single pass) is caught only by my 20,000-tree comparison (P7). In real data a parent always comes before its child in `assets`, so a single pass happens to give the same answer.
- The gap existed at 56dbf89 too, but this function is now the one rule. Add two small unit tests of it.

**M2. Nothing pins `assertDue` running before the check.**
- Mutation R6 (`assertDue` moved after the check) survives.
- Effect: when the files are not due and background work keeps storing derived files, the answer is the stale error after four attempts instead of the not-due refusal. No data is affected.
- My probe P9 kills it.

**M3. A derived file outside the library (linked) can exist, and the new rule handles its children differently.**
- Can a path make one? The schema allows it: `core/src/model/asset.ts:41` puts no role limit on `linked`. The app's own path never makes one: `deriveAssets` always copies (`repo/assets.ts:136`). A hand-edited `source.json` can, and so can a restore of a backup that holds one.
- Old rule (56dbf89): the linked derived file joined the plan. The destroy loop skipped it, but its in-library children were taken.
- New rule: the walk stops at the linked file, so a translation stored in the library and derived from it stays live and is missing from the certificate.
- My 20,000-tree comparison (P7) found 4,610 trees where the old and new answers differ. Every one disappears when the `linked` flags are removed.
- Recommendation: walk through a linked derived file without taking it. That is one condition in `goesWithDestroyed`. Or accept it as the coordinator has.

## NEEDS A RULING
**N1. A destruction can stay stale in practice when it covers many originals whose background jobs are still running.**
- The OCR queue adds at most one OCR text per original (`import/ocr.ts:98-109`). The proxy queue adds one proxy per original. So one original cannot keep a plan stale for ever.
- But consider a destruction of many PDF originals while a bulk import's OCR backlog is still running. Each attempt reads the backups again (seconds). Any OCR result for any planned original during that time makes the attempt stale.
- After four attempts the route answers 500 INTERNAL, "Something went wrong. Nothing was changed by this request unless it says otherwise." (`apps/library-service/src/errors.ts:247`). The log line carries only the error's name and stack frames, never its message (`errors.ts:290`). The message names no path anyway.
- It fails closed, but the researcher gets no hint to wait and try again.
- I did not measure the timing.
- Options:
  - (a) Accept it.
  - (b) The destruction first drops its originals' pending OCR and proxy jobs, which the fix round already plans for OCR.
  - (c) Back off between attempts.
- Recommendation: (b) with (a).

**N2. A running OCR or transcription job leaves text of a destroyed original in `.tmp/worker-*`.** This is older than this branch and missing from the builder's table.
- `import/ocr.ts:239` makes `.tmp/worker-ocr-<uuid>`, and the worker writes the text there. In a plain project that text is in the clear.
- When `addOcrAsset` refuses the destroyed parent, the folder is removed with `fsp.rm` (`ocr.ts:288`). That is not the overwrite-then-unlink the certificate states.
- A crash leaves the folder until the next temp-folder cleanup (`tmp-registry.ts:13`).
- The destruction shreds only `.tmp/trash-*`.
- I did not probe this.
- Options:
  - (a) Shred the worker folders of destroyed originals.
  - (b) The destruction cancels and waits for running jobs on its originals.
  - (c) Accept it as short-lived.
- Recommendation: (b), or (a) at least.

## Answers to the points already ruled (R863)
- **Live index (FR-833).** FR-832's tests check that a destroyed file's words are gone only on a rebuilt index (`foundFromLibrary`). A late file that survived would be found there, so they neither hide FR-833 nor pass wrongly because of it. Their live-index checks are only "found = 1" before the destruction and for a file that is kept, and both are correct.
- **Pending OCR entries of a destroyed original, today:**
  - At the next `resumePending` (at launch, `apps/library-service/src/state.ts:2214`, or when a worker becomes available), `runJob` finds the asset destroyed (`ocr.ts:235-236`). It returns ORIGINAL_GONE without reading any file or starting the worker.
  - `recordFailure` (`ocr.ts:217-221`) then removes the entry in a governed `asset.ocr-pending` change. That change writes `source.json` and an audit entry, and is weighed as a store request about the identifiable source (`repo/assets.ts:~205-228`). If the rules refuse that store, the entry stays and the same thing happens at every launch.
  - The UI gets `job.progress {kind:"ocr", ok:false, code:"ORIGINAL_GONE"}` (`state.ts:1354`).
  - An entry already marked failed before the destruction is skipped (`ocr.ts:189`). It stays listed under the researcher's OCR failures indefinitely (`ocr.ts:136`, `routes/jobs.ts:39`). "Retry" clears it, and the run after that removes it.
  - A job already running when the destruction happens uses a `source.json` it read before the destruction (`ocr.ts:181`); see N2.
  - So the fix round should drop `pendingOcr` entries whether they are failed or not.
- **Retry keeps the first attempt's old copies** (mutation R3). It survives the builder's suite.
  - My probe P6 deletes an old copy between the two attempts. With the mutation, the certificate names that copy as still holding the data (`oldCopies.status: "pending"`, with it under `notDestroyed`), and the warning is raised, although the copy is gone.
  - The opposite case, an old copy appearing between attempts, would leave it out of the certificate. That would need a move to finish during the destruction's hold, and I did not test whether one can.
- **Linked derived file:** see M3.

## What I checked, and how
1. **Inside the change.**
   - Every planned source is read once (`destroy.ts:139-143`), and the rule is applied at `:146-151` before the first `tx.destroy` (`:158`).
   - The awaits in between cannot let another write in. Every write of `source.json` goes through a transaction (`writeSourceFile` takes a `tx`), and every transaction runs in `core.serial` (`mutate.ts:474/504`). `deriveAssets` goes through the same queue.
   - A second process cannot write while one holds the library: the library's `.lock` (`lock.ts`) keeps a second writer out.
   - Mutation R25 (the destroy loop reads `source.json` again) survives, and must: under the serial turn a fresh read sees the same file.
   - P1: with three sources and the third stale, nothing of the first two is touched.
   - P2 uses no acting seam. A real `addDerivedAssets` is started from inside the planner's own read of the source. It is caught, a second attempt runs, and the late file is destroyed and named in the certificate.
2. **One rule.**
   - No second copy of the rule remains in `retention.ts`, `repo/` or the service. The planner's loop is gone, and the destroy loop only applies the plan.
   - It always ends: the set only grows and is bounded by the source's files. 6,367 of the generated trees had a parent that points forward or at itself, and all ended.
3. **Stale changes nothing.** P1 hashed the whole library folder, including the audit log, `.tmp` and the place of the transaction marker: identical across the stale attempt.
   - The builder's tests show that the retry's certificate and audit entry name the late file, that the chain verifies, and that there is exactly one destruction entry.
4. **Plan again.**
   - Backups: the builder's test, plus mutation R20.
   - Stray copies: P3 removes one stray copy (no longer named) and adds one with the late file's name (named and shredded).
   - Old copies: P6.
   - Mutation R13 shares `names`/`paths` across attempts and survives. That is equivalent in practice: a planned file cannot leave a live source except with the whole source, which then ends in NotFound.
5. **The retries end.** The builder's tests and M4a/M4b cover this. The route's answer and log are as in N1.
6. **Due path.** The same `attemptOnce` is used, and `assertDue` is unchanged at `destroy.ts:136`.
   - If a source stops being due between attempts, the next change's `assertDue` refuses with the not-due InvalidInputError. That error is not retried and goes out as it would at 56dbf89 (P9 shows the refusal goes out at the first attempt).
7. **Without "include derived files", encrypted, locked.**
   - The builder's tests cover the first two.
   - P5: on a locked encrypted project, `destroyRaw` stops with ProjectLockedError and no byte changes. No existing test pins this. The plan code that throws is unchanged from 56dbf89.
   - P4: a lock that lands between attempts gives ProjectLockedError and nothing is destroyed. At 56dbf89, a lock between the plan and the change gave the same from `assertUnlocked`.
8. **Nothing else changed.**
   - `git diff --stat` shows the 7 files the report names; the lockfile is unchanged.
   - No line of an existing test was removed or changed: the service test file only gains a test.
   - The certificate pin (`retention-plan-stale.test.ts:389`, fixed clock) also passes with 56dbf89's `retention.ts` and `destroy.ts` put back. It copies `oldCopies` and `notice` from the result rather than pinning their values, which is a small weakness.
   - No new sentence a person reads.
   - The seam runs only when `NODE_ENV === "test"`. No product code assigns `retentionSeams`, and it is not exported from the package entry.
9. **Crash.** The builder's two crash tests (between attempts; inside the retry's change) pass. A crash between the change and the `retention.destroyed` line runs through code unchanged from 56dbf89; I did not probe it.
10. **Ruling 6 table.**
    - Checked: that every write of `source.json` goes through a transaction, and the OCR queue.
    - Missing from the table: N2.
    - Not checked one by one: delete source, participants, import undo, restore, merge, and moves between projects.

## Mutations (each alone, restored with `git checkout --`; "builder" = `retention-plan-stale.test.ts`, "probe" = my temporary probe file)
| # | Mutation | Builder | Probe | If it survived, what could be left behind |
|---|---|---|---|---|
| R1 | check only the first plan item | survived | killed (P1) | late file of the 2nd+ source live, not certified (I1) |
| R2 | check moved to after the certificate is written | killed (1) | — | — |
| R3 | retry reuses the first attempt's old copies | survived | killed (P6) | certificate names a deleted old copy as holding the data |
| R4 | `includeDerived` dropped from the planner and the change on the retry | killed (6) | killed (3) | — |
| R5 | first attempt checks without derived files | killed (8) | killed (4) | — |
| R6 | `assertDue` moved after the check | survived | killed (P9) | nothing (wrong error) |
| R7 | the rule's fixpoint becomes one pass | survived | killed (P7) | nothing in real data (parents come first) |
| R9 | check ignores late proxies | killed (1) | — | — |
| R11 | the rule takes linked derived files again (56dbf89 behaviour) | survived | survived | equivalent today (M3) |
| R13 | `names`/`paths` shared across attempts | survived | survived | equivalent in practice |
| R15 | NotFound check moved back into the destroy loop | survived | survived | equivalent (the change rolls back) |
| R20 | settle the first attempt's backups list | killed (1) | — | — |
| R23 | check skipped for a plan item with one file | killed (8) | killed (4) | — |
| R25 | destroy loop re-reads `source.json` | survived | survived | equivalent (serial turn) |
| R26 | the rule needs every parent planned (`every`) | survived | killed (P8) | derived file with a second, kept parent live (M1) |

## Runs (each alone, foreground, `nice -n 10`)
| Run | Result |
|---|---|
| `retention-plan-stale.test.ts`, three times | 14/14 each time (5-8 s): steady |
| `retention.test.ts` | 23 passed |
| `retention-confirm.test.ts` | 3 passed |
| `retention-closing.test.ts` | 10 passed |
| `retention-old-copies.test.ts` | 41 passed |
| `export/retention-r147.test.ts` | 37 passed |
| `destruction-reading.test.ts` | 4 passed |
| service `fieldwork-governance.test.ts` | 31 passed |
| library typecheck and service typecheck | both clean |

## Not checked
- Timing of N1 under a real OCR backlog.
- N2 by probe.
- The rows of the ruling 6 table one by one.
- A crash after the change and before the `retention.destroyed` line.
- `server.test.ts`: not run.

My probe file and the mutation script were removed by exact name. `git status --short` was empty at the end.
