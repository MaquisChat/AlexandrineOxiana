# Round 29, stage S5: second look at the mend (a591dd2..1e6b9e8)

**Verdict: READY WITH FIXES.** The Critical point of the first review is mended in the product code. In every place I
tried, no removal on the branch reads or removes another folder's files through a link put at its path. The mend has
one small product flaw (S5L-F1, Minor). Three of its guards against the Critical class are not pinned by any test:
the second walk's `folderStill` (S5L-F2), the lock's removal for a set-aside name (S5L-F3), and `ownerEnds.lockStopNow`
(S5L-F4). When I planted faults in those guards, every test of the branch still passed, and two of the faults empty
another folder. The fixes are tests I give ready to add, one small product change, and some comments.

Worktree at the end: HEAD 1e6b9e8, branch `r29-s5-in-place`, `git status --short` empty (checked first and last). No
process of mine is left: `ps` shows no vitest, tsc or node process. My probe files under packages/library/src
(`zz-s5-look-probes.test.ts`, `zz-s5-look-ownerends.test.ts`) were removed by exact name. Copies are in the scratch
folder as `S5-look-probes.ts.txt` and `S5-look-ownerends.ts.txt`. The logs are `S5-look-*.log`. The planted faults are
in `S5-look-mutations.py.txt` and are applied with `S5-look-mut.sh`. Every link and target my probes made was inside the
tests' own temporary library folders, which `kit.close` removed. The one immutable file (probe 5b) was made mutable
again before the close. No `/tmp/ao-*` folder is mine: all of them predate my first run.

## Findings

### S5L-F1 (Minor, product code): the second walk of `shredPath` throws a raw ENOENT when the set-aside folder goes between "not empty" and its readdir
**What happens.** The second walk starts with a bare `fsp.readdir(path)`, and nothing checks the folder before it.
Suppose a lock takes a set-aside folder (or another program removes it) after the `rmdir` that answered ENOTEMPTY and
before that readdir. The readdir then throws ENOENT. For a set-aside name the try goes to `leaveAside` and rejects with
`ENOENT: no such file or directory, scandir '…/worker-…'`. Before the change, the destruction then fails with the
general sentence.

**Evidence.**
- S5-look-1.log, probe S5L-2a (set-aside, lock in that window): `try=rejected:ENOENT … scandir`. Data is safe:
  `plainAtLock=[]`, and the late file reads zeros.
- Probe S5L-2b (another program removes it, no lock): `try=rejected:ENOENT`, and the owner then holds a name that is
  gone until its next try.
- In place the same window resolves (ENOTDIR, then M-3's quiet end).
- At a591dd2 all three resolve (S5-look-4-at-a591dd2.log, product files swapped in for that one run, then restored).
  So this is new with the mend.

It goes against the mend's own comment at `shredAside`'s catch ("For a set-aside name nothing changes: … otherwise the
try resolves"). It also differs from how the first walk treats a missing name (`folderStill`'s ENOENT ends the walk
quietly). The window is narrow: something must write into the folder after the first walk (only a job process that is
still alive), and a lock or a removal must land between two calls.

**What a fix must do.** On a walk after the first, check the folder before reading it, with the walk's own rule:
- `folderStill(path, st)` before the second `readdir`, its ENOENT ending the walk as the existing catch does
  (`if (failed) throw first; return;`), and anything else thrown as it is;
- or the second readdir's ENOENT taken as "gone" and its ENOTDIR as `NotTheCheckedFile("folder")`.

Add S5L-2a (set aside and in place) and S5L-2b as tests (source in `S5-look-probes.ts.txt`).

### S5L-F2 (Important, tests): the second walk's `folderStill` is unpinned, and without it a link swapped in before the second walk lets `shredPath` overwrite and delete another folder's files
I planted X6 (the second walk skips `folderStill`). All 40 tests of fr828-lock-aside pass (S5-look-mut-X6-aside.log).
My probe S5L-1d (the folder swapped for a link to a target between the ENOTEMPTY answer and the second readdir) fails
under X6 with `targetIntact=false`: the target's `keep.txt` and `keepdir/k.txt` were overwritten and removed through
the link (S5-look-mut-X6-probe.log). On the product, S5L-1d leaves the target intact and `shredPath` rejects with
`NotTheCheckedFile` (S5-look-1.log). This is exactly the Critical class of S5-F1, and no test guards it.

**Fix.** Add S5L-1d as a test. It is about 25 lines, in the style of T3 and T4, and the source is in
`S5-look-probes.ts.txt`.

### S5L-F3 (Important, tests): the lock's removal for a SET-ASIDE name is unpinned; going back to the twin's way for that kind empties the target
T6 and T7 swap only a folder IN PLACE. I planted X11b (in `asideAtLock`, the deleted twin's entry-by-entry way for a
set-aside name only) and X11c (the same in `endAtLock`). Both pass all 40 tests (S5-look-mut-X11b-aside.log,
S5-look-mut-X11c-aside.log). My probes S5L-1g and S5L-7b swap the set-aside name for a link at `onHold`. They fail
under X11b and X11c with `targetIntact=false` (S5-look-mut-X11b-probe.log, S5-look-mut-X11c-probe.log). On the
product the target is intact and the link is removed as a link (S5-look-1.log, S5-look-3.log). The comments' "(tests
T6 and T7)" are therefore true only for the in-place kind.

**Fix.** Add the set-aside variants of T6 and T7 (S5L-7b for both places; source in `S5-look-probes.ts.txt`).

### S5L-F4 (Important, tests): `ownerEnds` giving `lockStopNow` is unpinned
I planted X1 (the `lockStopNow` member removed from `ownerEnds` in retention.ts). It passes all 40 tests of
fr828-lock-aside (S5-look-mut-X1-aside.log), and 10a-link passes too. The fixer said so. With X1, finding S5-F2 comes
back silently. The test below goes through the real `destroyRaw` and `ownerEnds`. It passes on the product
(S5-look-2.log, 3.3 s) and fails BY ASSERTION under X1 and under A1 ("expected [ Array(1) ] to deeply equal []":
the set-aside name is still there when `lockProject` returns; S5-look-mut-X1-probe.log, S5-look-mut-A1-probe.log).
It is given under point 4 (i), ready to add to fr834-destroy-ends-jobs.test.ts.

### S5L-F5 (Minor, tests): four more conditions of the mend are unpinned (each passes all 40 tests)
- **X10** (`shredPath`'s `rmdir` ENOENT not taken as done). Probe S5L-7a: a set-aside folder taken by a lock right
  before the first try's last `rmdir`. It resolves on the product and rejects under X10.
- **X12** (`taken` set although the lock's identity check failed). Probe S5L-7c: another program swaps the folder in
  place for its own folder, and the lock takes nothing. The try rejects on the product. Under X12 it ends quietly.
- **X4** (`stillAt` ignores the identity). Probe S5L-7d: the lock took the folder in place, then another program put
  its own folder at the place. The try resolves on the product and rejects under X4.
- **X3** (`stillAt` answers false on an `lstat` error). Not staged: that needs an `lstat` error other than ENOENT, and
  as root here permissions cannot make one.

In all four the only effect is the try's outcome, never data. Logs: S5-look-mut-X10-probe.log,
S5-look-mut-X12-probe.log, S5-look-mut-X4-probe.log, S5-look-3.log.

**Fix.** Add S5L-7a, 7c and 7d if the coordinator wants these conditions pinned.

### S5L-F6 (Minor, comments): some comments the mend wrote say more than the code does
- `removeHeldFolder`'s comment says "without ever reading or removing through something put at the path".
  `removeBounded`'s says "a link put at the path is left, and nothing is read through it (test T5)". Both overclaim.
  As ruled, there is no check before the `readdir`, and a `readdir` of a link reads the TARGET's names. I ran this on
  this machine (Node 22.23.4): `readdir(link)` gave `k,keep.txt`. Probe S5L-1c goes through it too. Better wording:
  "nothing is removed through it; at most its names are read".
- `shredAside`'s catch says "For a set-aside name nothing changes: … otherwise the try resolves". That is untrue in
  S5L-F1's window.
- The two lock comments name "(tests T6 and T7)" for the removal of a link as a link. Those tests pin only the
  in-place kind (S5L-F3).
- Some sentences are claims about Node's internals that I did not run here, and they should be marked as unchecked:
  - "as inside Node's own recursive removal" (`removeHeldFolder`);
  - HELD_PASSES's "Node's own recursive removal makes one more at ENOTEMPTY" (from the earlier stage, extended by the
    mend).

No added comment says what macOS or Windows does. The only "windows" in the added lines means time windows.

### S5L-F7 (Minor, product code, log only): after a failed lock removal the same file is counted twice, as "deleted" although it was not deleted
I ran M-3 (iii) with a real refusal (probe S5L-5b: one file of the folder in place made immutable with `chattr +i`).
- The lock's recursive removal removed one file and failed on the immutable one, so the folder stayed.
- The try rejected with EPERM and went to the owner. The owner held the folder again through `endAtLock`, and that
  removal failed again.
- The log then has TWO lines "A lock deleted 1 working files … without overwriting them". Both count the same
  immutable file, and that file was never deleted: it is still named in the place.
- Data otherwise as ruled: the other files read zeros; `heldCount` and `entryCount` are back to 0.

S5-look-1.log. The "deleted" wording is stage S4's count of files not held. The double count comes from this stage's
second hold. The numbers stay within P0-4.

**Fix (optional).** Accept and note it, or count a file the removal left as "left" rather than "deleted". The second
would need lock-overwrites.ts (stage S4, closed), so it is the coordinator's call.

## Answers to the ten points

### 1. M-1, links and swaps, everywhere: HOLDS in the product (two guards unpinned, S5L-F2 and S5L-F3)
In every probe each target holds `keep.txt` and `keepdir/k.txt` inside the test's own folder. Results are in
S5-look-1.log and S5-look-3.log; the branch's own tests T1 to T8 pass five times out of five.

- `removeHeldFolder`:
  - a link from the start (T1);
  - a swap before the second entry, for a link and for another real folder (T2);
  - a swap before the `rmdir`, for an empty real folder (T2) and for a link, both after the last entry and inside the
    `rmdir` call itself (S5L-1b: `rmdir` of the link answers ENOTDIR and the link is left);
  - written into, then swapped for a link before the second pass's `readdir` (S5L-1c: the check before the first entry
    returns);
  - a link at a CHILD's place right before that child's removal (S5L-1a: Node's recursive `rm` removes the link only).

  Target intact in every case.
- `shredPath`:
  - the last `rmdir` of a subfolder and of the top folder (T3, T4);
  - a link at a subfolder's place before its `lstat` (S5L-1e);
  - the second walk with the folder swapped for a link (S5L-1d: rejects with `NotTheCheckedFile`).

  Target intact in every case.
- `removeBounded`: a link (T5) and another real folder (S5L-1f) at the helper's first `readdir`. The other folder is
  untouched.
- `lockProject`:
  - `endAtLock` and `asideAtLock` with the folder in place (T6, T7);
  - `endAtLock` and `asideAtLock` with a set-aside name (S5L-1g, S5L-7b).

  In all four the link is removed as a link and the target is intact. Nothing is thrown out of `lockProject`. The
  folder moved away keeps its file by name; the lock counts it as "1 overwrites … failed", because that file still
  has a name.

### 2. M-1 (a), the second walk of `shredPath`: DOES NOT HOLD in one window (S5L-F1); the rest holds
**When the folder goes between "not empty" and the second readdir:**
- taken by a lock, set aside: rejects with raw ENOENT; nothing plain named; the late file is held by the lock and reads
  zeros;
- taken by a lock, in place: readdir answers ENOTDIR, then M-3's quiet end, so the try resolves;
- removed by another program: rejects with ENOENT;
- swapped for a link: rejects with `NotTheCheckedFile`, target intact.

**`carryOn` and the walk count.** With `carryOn`, a failure in the second walk is thrown as the first failure, and the
folder is left (S5L-2c: `simulated overwrite failure`, `walks=2`, `left=["late.txt"]`). `HELD_PASSES` gives exactly two
walks (T8; X7 and X8, one off in each direction, are both caught by T8).

**Callers of `shredPath` that can hand it a folder.** I checked each caller:
- export/project-export.ts, lines 545, 649, 713, 717 and 728, and fr851 directly: these hand it folders.
- backup.ts (1004, 1117, 1120, 1183, 1327, 1336, 1593): archives and their temp files.
- repo/mutate.ts 600 and repo/txn.ts 1051: trashed assets (`tx.destroy` is called only from repo/destroy.ts:177 and
  repo/review.ts:589, both on files).
- repo/restore.ts 675: an asset file.
- repo/destroy.ts 212: stray copies, regular files only by `strayCopies`.
- stored-copies.ts 44: a regular file, checked by `lstat`.
- worker-client.ts 945: written output files.

So the fixer is right: project-export.ts is the only folder caller outside destroy-jobs.ts. backup.ts:1004 would walk a
folder only if one bore a backup temp file's name.

What the new answers mean for project-export:
- A thrown "not empty" after two walks is swallowed by its `.catch(() => {})` at every call. The partial export folder
  is left until the stale-partial sweep at line 545. That is the same outcome as the earlier removal failing.
- A quiet end at a path that is no longer a folder leaves whatever is there. Under export folders nothing writes after
  a failure, so I see no harm.

Both export test files pass (24/24, 4/4).

### 3. M-1 (c), the lock's recursive `rmSync`: HOLDS for links; one thing the twin guarded is now open (a file at the path)
The window is between the hold's opens and the removal (`onHold`), inside the synchronous step, so only another program
can swap there.
- **A link** is removed as a link (T6, T7, S5L-1g). The twin followed it.
- **Another real folder** is removed whole (S5L-3 folder: `theirsStillThere=false`). The twin emptied it the same way,
  and so did the code before the branch.
- **A file put at the place** is now removed and replaced by the lock's empty file (S5L-3 file:
  `placeAtLock=empty-file`). The twin's `readdirSync` answered ENOTDIR and left it.

The last point is under the app's own `.tmp`, at a held name, so I list it as a question, not a finding.

Unchecked here: whether Node 22's `rmSync` makes another pass when a writer from another process fills the folder
during the removal, as the twin did.

**Recursive removals of a held place's own path outside a lock's synchronous step.** None is new on this branch; the
diff of these files is empty.
- worker-client.ts:830 is the job's own folder at its start, before the listeners.
- worker-client.ts:1021 is the job's end when it was not cut; a lock sets `cut.at`, so this branch is not taken after a
  lock.
- tmp-registry.ts:39 `holdPlace` runs inside a lock.
- tmp-registry.ts:59 `releasePlace` deliberately removes the held place when it is released.
- destroy-jobs.ts:776 `removeStaleEntry` is the sweep at an opening; `isStaleWorkDir` excludes held names.
- lock-overwrites.ts has none.

### 4. M-2, the current stop
**(i) Not pinned (S5L-F4).** The cheapest sure test is below. It passes on the product, and X1 and A1 each fail it by
assertion. It needs no new seam: a spy on `kit.repo.getSource` stands at the destruction's first read, after
`beginDestruction` and before `coverPlan`. There the project is locked and unlocked, and the job starts. All imports
are already in fr834-destroy-ends-jobs.test.ts.

```ts
  it("10a-stale. a lock and an unlock after the destruction began and before its cut (the project's lock stop is then a new one); a job that started after the unlock is cut; a lock inside the worker's cancel takes its set-aside folder: no set-aside name is left when lockProject returns, and the held descriptors read zeros", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p);
    const original = sf.assets[0]!;
    let dir: string | undefined;
    let asideAtLock: string[] | undefined;
    let held: number[] = [];
    onTestFinished(() => held.forEach((fd) => closeSync(fd)));
    const worker = await heldWorker(writeTranscript, "slow", {
      onCancel: async () => {
        await kit.repo.lockProject(p.id);
        asideAtLock = readdirSync(tmpDir()).filter((n) => n.startsWith(`${dir}-`));
      },
    });
    const { c } = client(worker);
    let t: Awaited<ReturnType<typeof transcribe>> | undefined;
    // The destruction's first read of a source (after `beginDestruction`, before its plan is covered): the project is
    // locked and unlocked there, and the job starts after the unlock.
    const getSource = kit.repo.getSource.bind(kit.repo);
    let once = false;
    vi.spyOn(kit.repo, "getSource").mockImplementation(async (projectId: string, id: string) => {
      if (!once) {
        once = true;
        await kit.repo.lockProject(p.id);
        await kit.repo.unlockProject(p.id, "correct horse battery staple");
        t = await transcribe(c, p, sf);
        await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
        dir = `worker-${t.id}`;
        held = (await walkFiles(join(tmpDir(), dir))).map((rel) => openSync(join(tmpDir(), dir!, rel), "r"));
      }
      return getSource(projectId, id);
    });
    kit.clock.now = DAY;
    const err = await destroyRaw(kit.repo, p.id, [original.id], "tester").catch((e: unknown) => e);
    expect(once).toBe(true);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(await t!.run).toBeInstanceOf(JobEndedByDestructionError);
    expect(asideAtLock).toEqual([]);
    expect(await overwritesSettled(p.id, Date.now() + 10_000)).toEqual({ pending: 0 });
    expect(held.length).toBeGreaterThan(0);
    expect(held.map(heldZeros)).toEqual(held.map(() => true));
    expect(await plainInTmp()).toEqual([]);
    worker.stop(worker.jobs[0]!);
    await c.tailsEnded();
    expect(await workEntries()).toEqual([]);
    expect(unhandled).toEqual([]);
  });
```

**(ii) Holds in the probe.** Probe S5L-4ii: the destruction begins, the project is locked and unlocked, and the first
try fails once on `a.txt`.
- The owner ends at once through `endAtLock` while the project is unlocked (`unlockedThen=true`; one hold at the
  owner's end). A later real lock holds nothing more (`holdsAfterLaterLock=1`).
- All three files read zeros, and the log has no line.
- `heldCount` and `entryCount` are 0, no set-aside name is left, and nothing is held twice.

A narrow case remains, by reading. A file whose first overwrite failed for a passing reason, and that has a second
name, or that is beyond the 64-file cap, is only deleted on this path. The owner's next try would have overwritten it
by name. See question 3.

**(iii) Holds as built.**
- **Lock pending at the cut** (probe S5L-4iii, a write turn held through `importChange` as repo/lock-stop.test.ts
  does). The current stop is aborted, so nothing is armed (0 listeners). When the lock ends, the set-aside folder is
  still named with the plain words (`plainNamedWhenTheLockEnded=1`). The destruction's own try overwrites it by name
  later (zeros, nothing plain after). The comment says this. With real worker jobs, the worker client's own lock
  listener takes the folder at the lock's ask, so this is reachable only for a job without a lock listener of its own
  (see "What I could not check").
- **A plain project**: the listener is armed on its stop (1 during) and gone after the try (0).
- **A project locked at the destruction's start**: nothing armed; the try resolves; zeros; no entry.

### 5. M-3: HOLDS
Probe S5L-5a makes the lock's removal fail PART-WAY (a mock of `rmSync` removes one entry, then throws EPERM).
- **No earlier failure:** the folder stays with `c.txt`, and the try goes on by name and resolves. The place is the
  empty file, all three files read zeros, and `heldCount` and `entryCount` are 0.
- **An earlier failure:** the try rejects, the owner's `endAtLock` holds the folder a second time (`holds=2`), and the
  held files read zeros. The refused file (removed by the partial removal) is counted once. `heldCount` and
  `entryCount` are 0, and nothing stays in the owner's registry.

Probe S5L-5b is the REAL refusal (an immutable file). The try rejects with EPERM and the folder stays. The other files
read zeros, and the registry is empty after the settle. The immutable file stays named, which cannot be helped, and it
is counted twice in the log (S5L-F7).

**An ending where the folder is gone and the error should have been thrown:** I found none. Where the folder is gone,
the lock held or counted what was there (P0-4), or another program moved it away (not ours).

**An ending where the folder is there and something is lost by the throw:** none. The owner takes it, and a second
hold zeroes through both descriptors.

**`stillAt`:** reading an `lstat` error as "still there" errs on the loud side (the destruction fails). I find that
right. It is unpinned (X3).

### 6. M-4 and M-5: they pin what they say
- **M-4:**
  - Caught by O12 and by my Y1 (the bound halved in `asideAtLock`), both by assertion.
  - Measured in probe S5L-6, five runs: `lockProject` took 0 to 5 ms; the read came at t0 + 201 to 202 ms; the fill
    started at t0 + 300 to 304 ms; margin 99 to 102 ms.
  - The ordering is safe on a loaded machine: the test's own read timer always expires before the fill timer, so it
    fires first even when both are late.
  - It could fail only if the synchronous `lockProject` took more than about 200 ms after taking the folder.
  - Test time 435 to 454 ms in five runs.
- **M-5 (10a-link):** caught by M15 (no listener: the set-aside name is still there when `lockProject` returns) and by
  my Y2 (`asideAtLock` removes without holding: the held descriptors do not read zeros), both by assertion. Its wait is
  `overwritesSettled(…, now + 10 000)` against the lock's bound; the test takes about 2.3 s.
- **Other bounds:**
  - Owner try in flight: 1 500 ms bound; test 1 604 to 1 618 ms.
  - Helper bound: 300 ms; measured 314 to 323 ms (asserted 290 to 5 000).
  - M-2 test: 444 to 454 ms.

### 7. The test files
- **Removed lines.** The removed lines in fr828-lock-aside.test.ts are exactly those the fixer lists:
  - the twin's test;
  - the old import line;
  - the helper calls, which now pass `id`;
  - the "(shredPath's last removal)" words in one title.
- **Nothing weakened.** No other assertion is removed or weakened. fr834-destroy-ends-jobs.test.ts has additions only.
- **Dead hook.** The hook `hooks.rmdirSync` is now unused (harmless).
- **Every new test can fail.** Each is turned red by at least one planted fault:
  - T1, T2: H1 to H3; T3, T4, T8: S1 to S4, X7 to X9; T5: H1.
  - T6: L1; T7: L2, X11a.
  - M-2: A1; M-3 (i): B1; M-3 (ii): MNTF; M-3 (iii): B2, L2.
  - M-4: O12, Y1; 10a-link: Y2, M15.

### 8. Planted faults (one at a time; product files restored with `git checkout --` after each; status showed only my two untracked probe files, and nothing at the end)
Each fault was run against src/fr828-lock-aside.test.ts (40 tests) unless the table says otherwise. The logs are
`S5-look-mut-<id>-<file>.log`. No fault hung, and none was caught only by a time-out.

| Id | Fault | Branch's tests | My probes |
|---|---|---|---|
| H1 | helper check before an entry dropped | assertion: T1, T2 link, T2 folder, T5 | |
| H2 | helper check before rmdir dropped | assertion: T2 rmdir | |
| H3 | helper ignores identity (isDirectory only; also the brief's "keeps isDirectory only") | assertion: T2 folder, T2 rmdir | |
| S1 | last removal recursive `fsp.rm` | assertion: T3, T4, T8 x2, B1, W11 in place last removal | |
| S2 | no second walk | assertion: T3, T8 x2 | |
| S3 | second walk replaced by plain recursive removal | assertion: T8 (first) | |
| S4 | no limit of walks | assertion: T8 (second) | |
| L1 | `endAtLock` twin's way | assertion: T6 | |
| L2 | `asideAtLock` twin's way | assertion: T7, M-3 (iii) | |
| A1 | `watchAside` on captured stop | assertion: M-2 test | 10a-stale fails |
| B1 | condition narrowed to the folder error | assertion: M-3 (i) | |
| B2 | "really gone" dropped | assertion: M-3 (iii) | |
| O12 | `at` far in the past in `asideAtLock` | assertion: M-4 | |
| MNTF | in-place quiet end dropped | assertion: W11 in place x2, M-3 (i), (ii) | |
| X1 | `ownerEnds` gives no `lockStopNow` | **NOT caught** (40/40) | caught by 10a-stale (assertion) |
| X2 | `watchAside` arms on the captured stop when the current one is aborted | NOT caught | equivalent: whenever the current stop is aborted the captured one is too (the lock aborts the controller the destruction captured; a stop from a locked or pending project is created aborted) |
| X3 | `stillAt` false on an error | **NOT caught** | not staged (S5L-F5) |
| X4 | `stillAt` ignores identity | **NOT caught** | caught by S5L-7d |
| X5 | helper check keeps `sameFile` only | NOT caught | equivalent: a link or a file never has the walked folder's inode |
| X6 | second walk skips `folderStill` | **NOT caught** | caught by S5L-1d: the target is overwritten and removed (S5L-F2) |
| X7 | walk limit one more (three walks) | assertion: T8 (second) | |
| X8 | walk limit one fewer (one walk) | assertion: T3, T8 x2 | |
| X9 | `shredPath` rmdir ENOTDIR not done | assertion: T3, T4 | |
| X10 | `shredPath` rmdir ENOENT not done | **NOT caught** | caught by S5L-7a |
| X11a | lock's removal twin's way for in place only (`asideAtLock`) | assertion: T7, M-3 (iii) | |
| X11b | twin's way for a set-aside name only (`asideAtLock`) | **NOT caught** | caught by S5L-1g, S5L-7b: the target is emptied (S5L-F3) |
| X11c | twin's way for a set-aside name only (`endAtLock`) | **NOT caught** | caught by S5L-1g, S5L-7b: the target is emptied (S5L-F3) |
| X12 | `taken` set although the identity check failed | **NOT caught** | caught by S5L-7c |
| X15 | the quiet end also for a set-aside name | assertion: W11 (earlier failure) | |
| Y1 | `asideAtLock`'s bound halved | assertion: M-4 (`-t "M-4"`) | |
| Y2 | `asideAtLock` removes without holding | assertion: 10a-link (fr834, `-t "10a-link"`) | |
| M15 | no listener | assertion: 10a-link (fr834) | |

### 9. Comments
The comments the mend touched are true of the code, except the points in S5L-F6. These system-call statements I ran on
this machine (Node 22.23.4, ext4):
- `rmdir` of a link to a folder answers ENOTDIR and touches nothing;
- `rmdir` of a file answers ENOTDIR;
- `rmdir` of a missing path answers ENOENT;
- `readdir` of a link follows it;
- `readdir` of a file answers ENOTDIR;
- recursive `rmSync` of a link removes the link and leaves the target.

These are unchecked here:
- the claims about Node's own recursive removal (its extra pass at ENOTEMPTY; a swap inside it);
- "a pipe … is left" (by reading: `readdir` of a FIFO answers ENOTDIR).

### 10. Stability
fr828-lock-aside.test.ts five times: 40/40 each, tests 8.87 to 8.98 s, about 11.8 s wall (S5-look-aside-1..5.log).
No test failed, by assertion or by time-out.

## Other runs (foreground, nice 10, one file per command)
| File | Result | Log |
|---|---|---|
| src/fr828-lock-overwrite.test.ts | 30/30 | S5-look-run-fr828-lock-overwrite.log |
| src/fs/fr828-held-copies.test.ts | 15/15 | S5-look-run-heldcopies.log |
| src/fs/fr851-overwrite-opens-what-was-checked.test.ts | 24/24 | S5-look-run-fr851.log |
| src/destroy-jobs-retry.test.ts | 19/19 | S5-look-run-retry.log |
| src/fr837-working-copies.test.ts | 25/25 | S5-look-run-fr837.log |
| src/fr834-destroy-ends-jobs.test.ts | 40/40 (68.7 s) | S5-look-run-fr834.log |
| src/fr834-review-fix.test.ts | 26/26 (66.2 s) | S5-look-run-fr834rf.log |
| src/export/project-export.test.ts | 24/24 | S5-look-run-projexport.log |
| src/export/project-export-read-fails.test.ts | 4/4 | S5-look-run-projexportrf.log |
| typecheck (packages/library) | clean | S5-look-run-tc.log |
| my probes | 20 + 5 + 1 pass on the product | S5-look-1.log, S5-look-3.log, S5-look-5.log; 10a-stale S5-look-2.log |

No test failed by a time-out, so none needed a second run.

## What I could not check
- macOS and Windows: not run. Anything about them here is a claim, and I make none.
- Whether Node 22's `rmSync` makes another pass at ENOTEMPTY when another process writes during the lock's removal.
- X3: an `lstat` error other than ENOENT inside `stillAt`. Running as root, permissions cannot produce one.
- A real queue item (OCR, viewing copy, transcript edit) cut and locked through the real queues. In particular, whether
  any real job can be set aside after a lock was asked and before it ends (point 4 (iii)).
- Network shares. S5-F10 (an entry made after the destruction's wait): untouched, as ruled.

## Questions for the coordinator
1. S5L-F1: mend in this stage (a check before the second readdir), or accept that a destruction fails in that narrow
   window while data is safe? Recommendation: mend; it is a few lines and two tests.
2. S5L-F2 to S5L-F4: add S5L-1d, S5L-7b (both places) and 10a-stale as tests? Recommendation: yes. They guard the
   Critical class and the Important S5-F2, and each is turned red by a planted fault that every branch test lets
   through.
3. Point 4 (ii): should the owner use the current stop too (`e.ends.lockStopNow?.() ?? e.ends.lockStop` in
   `leaveAside`), so that after a lock and an unlock it retries by name instead of ending at once? Ending at once is
   safe for nameless files, but a file with a second name, or beyond the cap, is then only deleted while the project is
   unlocked.
4. Point 3: accept that a file another program puts at an in-place path in the lock's synchronous window is removed
   (the twin left it)?
5. S5L-F7: accept the double count in the log line after a failed lock removal, or note it in the owner's list of
   limits?
