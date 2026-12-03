# FR-821 and FR-824: second look at the test-only fix round (f534651..0c8d831)

Fresh reviewer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-821-capture-temp`, head 0c8d831. Nothing changed or committed. Each mutation was applied alone, run, and restored with `git -C <worktree> checkout -- <file>`. `git status --short` is empty at the end. Nothing was refused by a permission check.

## Verdict: READY

The fix round does what the coordinator's ruling asked. All four mutations it had to kill are killed. No assertion was removed or weakened. The suites are steady and the typecheck is clean. One gap is left: the FR-821 HTML is still only ASCII (C1 below). It can corrupt a page but cannot expose one. I would not hold the change for it.

## Check 1: the diff
- Only the two test files change: `browser-capture-sealed.test.ts` (+50/-3) and `transcript-segments-sealed.test.ts` (+49/-12).
- I went through every removed line. Each one was replaced by something as strong or stronger:
  - `import { activeTemp }` (both files): removed because the `workDirs()` filter no longer uses it.
  - `workDirs()` filter `startsWith(...) && activeTemp.has(n)` (both files): replaced by `startsWith(...) && n !== CRASHED`. This is stronger, because it now sees a folder left behind after the run ends (M1).
  - The crash test's literal folder name (two places in each file): replaced by the `CRASHED` constant, which holds the same string.
  - `EDIT`: it gained a BOM and a non-ASCII line. The ASCII content and `MARKER` are kept.
  - The `readTranscript(...).text` expectation `toBe(EDIT)`: replaced by `toBe(EDIT.replace(NON_ASCII, NON_ASCII_STORED))`. Only the lone surrogate is swapped for U+FFFD, which is what UTF-8 forces. It is still an exact equality.
  - The two pinned stored literals: replaced by the shared `STORED` literal, the same text plus the BOM and the non-ASCII line. Still exact equality.
  - The pinned hash `b91198ee...`: replaced by `STORED_SHA`. The plain test also gains `expect(sha(raw)).toBe(STORED_SHA)`.
- New after-checks `workDirs() == []` were added to three tests. A new `it.each` covers the three capture inputs (M2). A new test checks that non-ASCII text gives the same bytes in an encrypted and a plain project (M3).
- I derived the hash myself. sha256 of the UTF-8 bytes of `STORED`, with the BOM and the lone surrogate stored as U+FFFD, is `16425a8316c4ad77b3f83783b2c1e52cbb39f3f193f85a0750d9dad3e0105262`. This equals `STORED_SHA`. Hashing the string with the raw `\uD800` in it gives the same value, because Node encodes it as EF BF BD.

## Checks 2 and 3: mutations (each alone, against the sealed test file of its product file)

| # | Mutation | Result |
|---|---|---|
| A4 | `fsp.rm(work)` removed from capture's `finally` | KILLED, 9 of 16 fail |
| A10 | screenshot written unsealed when there is no HTML | KILLED, 2 of 16 |
| B5 | `fsp.rm(work)` removed from the edit's `finally` | KILLED, 5 of 10 |
| B8 | edit sealed as `Buffer.from(text, "latin1")` | KILLED, 3 of 10 |
| A1 | capture `projectDataKey` moved after the `mkdir` | survived (ruled not built, M4) |
| A9 | capture writes plain, then overwrites with the sealed bytes | survived (ruled not built, M5) |
| B1 | edit `projectDataKey` moved after the `mkdir` | survived (M4) |
| B2 | edit writes plain, removes it, then seals | survived (M5) |
| B12 | edit's locked key read falls back to plain | survived (M4, unreachable) |
| C1 (mine) | capture seals string data (the HTML) as latin1 | **survived** |
| C2 (mine) | capture work file mode 0o644 instead of 0o600 | survived |
| C3 (mine) | joined path: screenshot written plain in the work folder and stored unflagged (consistent) | KILLED, 2 of 16 (joined, and download fails) |
| D1 (mine) | edit work file mode 0o644 instead of 0o600 | survived |
| D2 (mine) | edit's BOM dropped only when sealed | KILLED, 3 of 10 |
| D3 (mine) | edit work folder removed only on success (not in `finally`) | KILLED, 3 of 10 (rules refusal, store exception, lock mid-seal) |

A4 now fails 9 tests where the fix report saw 6. More tests now carry the after-check. Either way it is killed.

### The survivors, and whether they matter
- **C1** survives because the capture test's `HTML` is ASCII only. It is the FR-821 twin of M3. In an encrypted project, every page whose HTML is not ASCII would be stored corrupted (mojibake), and its sha256 would not be that of the page. **Nothing is exposed**: the bytes are still sealed under the right key. It is a data-integrity gap, not a confidentiality one. The product is correct today, because it passes the string straight to `encryptBytes`, which encodes it as UTF-8.
- **C2 and D1** (file mode) survive. No test checks modes, and the tests run as root. In an encrypted project the file is sealed, so a wider mode exposes nothing. In a plain project the bytes are briefly readable by other local users in `.tmp`, as they would be in the project folder itself. Minor.
- A1, A9, B1, B2 and B12 survive, as expected under the ruling (M4, M5): nothing can be exposed.

## Check 4: runs (foreground, nice -n 10, one at a time)
- `browser-capture-sealed.test.ts` x3: 16/16, 16/16, 16/16. Steady.
- `transcript-segments-sealed.test.ts` x3: 10/10, 10/10, 10/10. Steady.
- `pnpm --filter @ao/library typecheck`: clean.

## What I would still want (not blocking)
- Put a non-ASCII character (and perhaps a BOM) into the capture test's `HTML`, so that C1 is killed in the same way as B8.
- Optionally, a mode check (0o600 files, 0o700 folder) on the work folder, taken from inside the `createSource` / `addDerivedAsset` spy.
