# Build 27: rulings on the third look at FR-849 and on the three closing checks (Ruling R921, 8 December 2026, 10:01 UTC)

## The three closing checks: accepted

- **FR-848** (`fr-848-capture-raw`, 6294b96): READY. C-1 (the test file's header does not name the new seams): accepted,
  nothing to do.
- **FR-851** (`fr-851-overwrite-guard`, 4cb4269): READY. C-2: the ruled sentence stands straight after the list of what
  is not closed and names that list's "timed swap there and back": that is what was meant; the words stay where they
  are. C-1 (NF19 passes when the walk's re-check is removed): accepted; removing the re-check is caught by NF4, NF14
  and NF20, and NF19 pins the boundary of the mend, as ruled.
- **Screens** (`r27-screens`, 18a4b03): READY. The one mutation not caught is equivalent in the product. G-2's test
  now uses a failed job (a done job shows nothing on the screen that a test can wait for): accepted.

## FR-849 (`fr-849-bulk-copies`, worktree `.claude/worktrees/fr-833`, head 26f0aeb): tests only

The third look found the mend right and no product fault. What is ruled, all in
`packages/library/src/import/bulk/fr837-bulk-copies.test.ts`:

1. **TL-1 (a).** Add the third look's probe P1 as a mode of the T16 loop: a library reached through a symbolic link,
   the given-up read registered under the SPELLED folder; the download is still there at the batch's end. It must fail
   under REALONLY (the guard asks only `sourceFolderOutstanding(join(workReal, relative(work, p)))`).
2. **TL-2 (a).** T16 and T16L (and the new mode of point 1) also assert that no `realpath`, `lstat`, `stat`, `open` or
   `rm` is made on the download, under either spelling, after the read is registered (probe P2's check). It must fail
   under AFTERCALL (the guard moved after `fsp.realpath(p)` and asked of the real path that call returns).
3. **TL-3 (a).** Add the probes P4 and P3 as tests with the REAL adapters, in a library reached through a symbolic
   link: P4, the folder-and-archive adapter with the person's folder also reached through a link (the duplicate's
   unpacked copy is gone before the archive's end; no call on the person's own file after its store); P3, T10's case
   (the Zotero Web adapter) in a linked library. Each must fail under WITHINREAL (the spelling filter
   `within(workReal, p)` only). T1L stays as it is.
4. **TL-4.** Accepted. Nothing to do.
5. No product code changes. If a test seems to need one, stop and report.
6. After the changes run, each alone: `fr837-bulk-copies.test.ts`, `fr825-bulk-lock.test.ts`, `zotero-web.test.ts`,
   and the library typecheck.

The rules at the top of `task-R27-fix2-rulings.md` hold for this round too (logs named `FR849-fix3-<what>.log`).

## What follows (the coordinator's)

This round is tests only: a fresh closing check (each new test fails under its named mutation; nothing else changed)
and no fourth look. Then the coordinator's own check of every branch, the join `r27-join`, the full verification alone,
and build request 27.
