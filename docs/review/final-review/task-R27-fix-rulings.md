# Rulings on the adversarial reviews of build 27's four branches (the coordinator's; they bind the fixers and the second looks)

Ledger: Ruling R919 (8 December 2026). The reviews: `task-FR848-review.md`, `task-FR849-review.md`,
`task-FR851-review.md`, `task-SCREENS-review.md` (same folder). The first rulings, `task-R27-rulings.md`, stay in force.
No reviewer found a way to make a branch remove or overwrite a person's own file, or a file still being read.

## FR-848 (branch `fr-848-capture-raw`, head 676db32, worktree `fr-834`) — tests only, no product change
- Q1: (a). Add as tests the reviewer's probes PB and PC (call B overwrites during a destruction: a raw comment list, an unclassified download; F-1), PE (call B is awaited before the store: the hooks wait before they look for a source; F-2), PD (the stripped comments file's name is spared; F-3), PF (call A runs when the info file cannot be read; F-4); a two-file variant of T12 where only the first removal fails and the second file is gone (F-5); T12 gains a profile item with comments or is renamed for what it checks, and T13 asserts the real outcome (the capture rejects with ProjectLockedError, or `captureUrls` gives PROJECT_LOCKED) in place of `toBeDefined()` (F-6).
- For each new test: show it fail under the review's mutation that it is meant to catch (M1, M7b, M10, M9, F12 without the per-file catch), then restore.
- Q2: (a). The worker counts `.ts`, `.mpg`, `.mpeg`, `.weba` as media and the capture does not: listed by the coordinator as FR-859. Nothing is changed for it here.
- F-7 (only three of twelve mutations run by the builder): the builder was asked for three. Nothing to do.

## FR-849 (branch `fr-849-bulk-copies`, head 7d11494, worktree `fr-833`)
- 1: (a). **I1 is mended (product change, test first):** the "inside the work folder" filter keeps a path that lies, by its spelling, inside the work folder as spelled OR inside the work folder's REAL path. The real path is computed ONCE from the work folder itself (never from the path being judged, so that still no system call is made on a person's file), and a work folder whose real path cannot be read falls back to the spelled one. First a test with the library root reached through a symbolic link that asserts FR-837's `dropStored` hands over the stored entry (it fails at 7d11494); then the mend. The test that pins "no system call on a person's file" must still pass.
- 2: (a). Add as tests the reviewer's two probe cases: the catch in `dropItemCopies` (I2) and that more than an item's first work file goes (I3). Add a test that fails if the owner check is done on the spelled path (M2). Run the design's section F in full and give the table.
- 3: (a). T15 gains a lock taken inside the drop (a hook before the removal of b's file).
- 4: (a). The Windows note goes to FR-825's entry (the coordinator's).
- 5: (a). The second look is limited to the I1 mend and the new tests.

## FR-851 (branch `fr-851-overwrite-guard`, head 0694459, worktree `fr-837`)
- Q-A: (a). The press point is accepted as argued for APFS, HFS+, exFAT and network shares. What could not be run here is said plainly in the papers. The Mac run is the owner's hands-on checks of build 27 (the cards that destroy raw data are a real overwrite of an unswapped file on the Mac's own disk); the coordinator writes that into the build's notes. A library inside a cloud-synced folder is named as not covered. No hold of the merge.
- Q-B: (b). **F2 is mended (product change, test first):** when the re-check of a walked folder finds that the name is gone (ENOENT), that folder's walk ends there without an error, as at the base (a missing name follows nothing). Any other error, and a name that is now something else, is refused as built. A test like the reviewer's probe P3 first (it fails at 0694459).
- Q-C: (a), in part here: the fixer runs, one file at a time, every test file of `packages/library` that mocks `node:fs/promises` or `node:fs` and was not yet run on this branch (find them with grep; the review names how many were run), and names any that fails. The whole library suite and the library-service suite run in the coordinator's full verification of the join.
- Q-D: (a). Add: the ancestor-swap tests for BOTH walks (`shredPath` and the sweep's `overwriteEach`; the reviewer's P1 and P2; F1); a test that pins the seam-first order in `openForOverwrite` (F3); tests for the device half of the compare and for the open's flags (no link followed, non-blocking) as far as a mock can show them (F4); the stronger assertions for NF9 and NF3 (F5). Each is shown to fail under the mutation it is meant to catch (the review's M-13 and the others it lists as not caught).
- The builder's deviations (the guarded open without the seam for `overwriteFile`, the exported `folderStill`, the handle closed when `fstat` fails, NF4's hook, NF10, NF11) are accepted as the review left them.

## The screens (branch `r27-screens`, head 1e94099, worktree `fr-832`)
- Q1: (a). FR-852 point 2 is NOT built: the header line comes from events only and there is nothing to read again; clearing it at a lock could hide another project's work. It stays listed.
- Q2: (a). The list keeps the model of a run after any end, as ruled and built (also a failed run: the notice says why).
- Q3: (a). **S-2 is mended (product change, test first):** when a run ends, the list shows the ended run's model in the same render, with no render in between on the starting model. A test that records every value the list takes across the end of a run (it fails at 1e94099).
- S-1: add tests for the three guards (a title click while "Edit details" is open is not replayed when the form closes; the job-id check; switching from one source to another reads the new one once). S-3: no fixed waits in the new tests (wait for the state); a test's name says what it checks.
- The added prop `readAgain` on SourceDetail is accepted.
- The whole `@ao/ui` test folder is run once after the fixes.
