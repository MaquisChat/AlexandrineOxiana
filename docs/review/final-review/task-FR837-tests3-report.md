# FR-837 — two guard tests from the third look (Ruling R912): report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`. Base faaae66, head **908fe52** (one commit, not pushed). Only `packages/library/src/import/bulk/fr837-bulk-copies.test.ts` changed (+162, no line removed or changed: five new import lines after the existing ones, two new `describe` blocks at the end). No product code changed. **NEEDS A RULING: none.**

## Tests added (4)

### R912 1 (m-1): `FR-837 (R912 1): a person's own file that an update finds unchanged is never touched`
- **OWN1 (TL1, plain)** and **OWN1 (TL1, a destruction of another source held in the project during the re-import)**. Taken from the third look's probe TL1 (checked line by line; the probe's `console.log`s dropped, the release of the held destruction asserted to return a certificate). A Zotero Web `linked_file` attachment to a file in a folder outside the library approved with `rememberApprovedFolders`; the first import stores it (1 created/needs-review, 0 failed, 1 asset); the attachment's title and the parent are edited, the file not; the re-import answers `unchanged: 1, updated: 0, failed: 0`; the person's file still exists, is byte-identical, and has the same `[ino, size, mtimeMs]`.
- **OWN2 (the Zotero Local twin): ADDED** (about 40 lines, the package's own `buildZoteroFixture`). The fixture's Zotero data folder and linked folder under the test's temp dir; the governance of `zotero-local.test.ts`'s engine tests; the first import with the linked folder approved (0 failed); then the versions of item 1 (its PDF in the person's `storage/ATTPDF01/`) and item 2 (its linked PDF in the approved folder) are bumped in `zotero.sqlite` and nothing else; the re-import answers `created 0, needsReview 0, failed 0, updated 0, unchanged 5`; both files still exist, byte-identical, same `[ino, size, mtimeMs]`.

### R912 2 (m-2): `FR-837 (R912 2): an item marked gone from Zotero and seen again unchanged gets its mark back first; its download goes after`
- **MO1.** A Zotero Web item with a PDF; first import; the item is put in the Zotero bin and imported (`goneInZotero: 1, failed: 0`, availability `{ zotero: "bin" }`); a later located photo is added (the run is held at its store, as in UN1); the item is restored, its attachment given a new version (title) with the same file, the parent edited. At the hold: one batch folder; the attachment's file was downloaded again in this run (exactly 1 `/items/<att>/file` request); the photo's own download is there; the source's availability equals what it was before the mark (the mark-only change went through); still 1 asset; nothing under `zotero-web/<att>/` and no `.tmp` file holds the PDF's mark. At the end: counts `backInZotero: 1, backInZoteroUpdated: 0, updated: 0, unchanged: 0` (the outcome `zotero-back`, counted by `batch.ts:463` as `backInZotero`), and the availability is still the earlier one.

## Mutations (each applied to `run.ts`, the whole test file run, then `git checkout -- packages/library/src/import/bulk/run.ts`)
- **O3** (`await this.dropStored(inputs);` before the early `unchanged` return replaced by `for (const f of inputs) await fsp.rm(f.path, { force: true });`): **3 failed, 17 passed**, all by assertion:
  - OWN1 plain and OWN1 destruction held: `AssertionError: expected false to be true` at `expect(existsSync(person)).toBe(true);` (:988, after the re-import).
  - OWN2: `AssertionError: expected [ false, false ] to deeply equal [ true, true ]` at `expect([existsSync(fx.storagePdf), existsSync(fx.linkedPdf)]).toEqual([true, true]);` (:1028): both the Zotero storage file and the linked file were removed.
- **O5** (the original line removed; `if (!anything && !preAnn.backfilled.length) await this.dropStored(inputs);` put before the `if`): **1 failed (MO1), 19 passed**, by assertion: `AssertionError: expected { …(3) } to deeply equal { status: 'available' }` at `expect(atHold!.availability).toEqual(earlier);` (:1091): the mark stayed (the change could not hash its removed download).
- After each restore `git status --short` showed only the test file.

## Runs (head of the test file as committed; each in the foreground, `nice -n 10`, the package's own time-outs, no `--testTimeout`)
| run | result | slowest test |
|---|---|---|
| `fr837-bulk-copies.test.ts` whole ×3 | 20/20 ×3 | 755 ms U1; 893 ms UN1; 774 ms UN2 |
| OWN1 plain alone ×5 | 1 passed ×5 | 601–805 ms |
| OWN1 destruction held alone ×5 | 1 passed ×5 | 671–824 ms |
| OWN2 alone ×5 | 1 passed ×5 | 818–992 ms |
| MO1 alone ×5 | 1 passed ×5 | 1163–1340 ms |
| `src/import/zotero-web.test.ts` ×1 | 99 passed | "R83/R85 M5: a located photo goes through the shared location flow…" 696 ms |
| `pnpm --filter @ao/library typecheck` | exit 0 | |

Steady: no failure in any unmutated run.

## Notes
- MO1 is slower alone (about 1.2–1.3 s, a fresh worker) than its time in the whole-file runs (below the file's slowest, 893 ms).
- The probe file and its folder `scratchpad/tl/` were only read. My runner and logs are in my own folder `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/t3/`; nothing removed there.
- No permission check refused a command. No background process. `git status --short` is empty; nothing pushed.
