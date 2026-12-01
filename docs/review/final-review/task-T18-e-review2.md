# Round 18, batch E (FR-770): second look at the fix round (R706, R709)

Range `a1c91d4..924b094` (c2e13d9, 924b094). At the end the probe is removed, every mutation is undone and `git status --short` is empty.

## Verdict: READY WITH FIXES

There are only two new Minors, and both are rare races on the screen. Nothing is left open from the first look.

## Earlier findings

| Finding | Closed? | How I know |
|---|---|---|
| I1: a late destroy answer was kept through a lock | Closed | I re-ran my probe, unchanged. Answer held, lock, release, unlock with the list read held: nothing is shown, and `document.activeElement` is BODY. The fix is the `lockedNow` ref (`GovernanceSettings.tsx:1205-1207`, `:1264`). |
| I2: an unverified certificate looked like a verified one | Closed | Every certificate now has one standing line, defined once in `certificateStanding` (`destruction.ts`), shown on screen and in the copy. Unverified amendments: `backupsReading` reads only `verified === true`. Mutation: removing that filter fails the UI I2 test. |
| Minor 1: "shown exactly once" was untested | Closed | Removing the dedupe now fails 4 tests (Minor 1 and three R709 tests). |
| Minor 2: the fixture bypassed the real read path | Closed | The fixture is now written into a real library with chained events and read with `listDestructions` (verified). Its shape is compared with what `destroyRaw` writes today. |
| Minor 3: a non-string status lost its value | Closed | `shownValue` keeps it. It is cut at 60 characters. |
| Minor 4: outside text without `UserText` | Closed | The `at` dates, the destroyed line, the notice and the path now go through `UserText`. |
| Minor 5: a second Copy press was not announced | Closed as ruled | It now does what "Copy the list" does. |
| Minor 6: an inherited certificate read as this project's | Closed | The ruled sentence is shown and copied. The project id is not shown. |

**Can an unverified amendment still reach the screen or the copy?** No. I checked every path:
- the dated lines come only from `backupsReading`, which keeps only `verified === true`;
- `certificate`, the presented form, comes from `present()`, which also uses verified amendments only;
- the destroyed line and the notice read only `at`, `actor`, `assets` and `notice`;
- the destroy answer's amendments are `verified: true` (`retention.ts:1005`), written in the same governed change.

## The re-read after a destruction (R709)

Pressed with a second probe:
- **Requests:** one extra request per destruction. Two destructions gave 3 requests in all: the first read and one per destruction.
- **Stale answers:** the first re-read, aborted by the second destruction, has its answer dropped. No standing line appears from it.
- **Final state:** both certificates, each with the route's line ("matches" for the first; "not confirmed" for the second, where the route said `verified:false`). There is no "Checking…" left, and focus is on the newest heading.
- **No inference:** the copy before the re-read answers carries no standing line. This is asserted in a test.
- **The listed record replaces the fresh one:** same element, focus unchanged. This is asserted in a test.

## New findings

### Minor

1. **A second destruction while the first re-read is out hides the first certificate.**
   - Where: `GovernanceSettings.tsx`, `Retention` `made` (single) and the `Certificates` re-read effect.
   - What happens: `made` holds only the latest answer, and the aborted re-read never put the first certificate into `listed`. So the first certificate disappears from the screen until the second re-read answers. If that read fails, it stays hidden until "Try again".
   - Shown by the probe: `after 2nd destroy: Alpha shown? false`; it is back after the read answers.
   - Smallest fix: keep the destroy answers of this mount as a list in `made`, or move the fresh entry into `listed` before the re-read.
2. **"Try again" after a failed re-read empties the list, and the result of the check is not announced.**
   - Where: `GovernanceSettings.tsx:1432`. "Try again" calls `load()` without `keep`.
   - What happens:
     - the certificates already listed vanish while it reads;
     - two `role="status"` "Checking…" lines show at once (the list's and the fresh certificate's);
     - the standing line that replaces the per-certificate "Checking…" is a plain `<p>`, so a screen reader is not told the result.
   - I found this by reading; there is no probe.
   - Smallest fix: `load(listed !== null)` in "Try again".

## Runs (single files, nice 10)

| Package | File | Result |
|---|---|---|
| shared | `destruction.test.ts` | 22 passed |
| library | `destruction-reading.test.ts` | 4 passed |
| ui | `GovernanceSettings.certificates.test.tsx` | 19 passed |
| ui | `GovernanceSettings.test.tsx` | 85 passed |
| ui | `dialogs.r145.test.tsx` | 42 passed |
| ui | `App.test.tsx` | 16 passed |
| ui | `governance.firstReads.test.tsx` | 37 passed |
| ui | `GovernanceSettings.backup.test.tsx` | 6 passed |
| ui | `routes/governance.test.tsx` | 26 passed |

Typecheck of `@ao/ui`, `@ao/shared` and `@ao/library`: exit 0.

## Not checked

The same as in the first look:
- the clipboard and VoiceOver in the Mac app's web view (WKWebView, Tauri);
- a sealed project's list through the real service.
