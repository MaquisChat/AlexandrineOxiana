# R21 T4 review: the probe says what it found; `markOffline` exported (FR-795)

Worktree `.claude/worktrees/agent-af6a47bbaabbe0f35`, branch `r21-t4-folder-verdict`, range 48d5a82..513827f (one commit). Line numbers are of 513827f, `packages/library/src/`.

## Verdict: READY

No Critical, no Important. Five Minors. None is reachable with the real `fs.promises.stat` on the folder the service watches, except M3 (a test that could fail on a heavily loaded machine) and M5 (a note for T5).

## Findings

### Critical
None.

### Important
None.

### Minor
- **M1. An `isFile` that throws gives no `onAnswer` for that probe.** `fs/library-folder-watch.ts:56` calls `v.isFile()` with no guard. `hand` (:119-126) wraps the classification and the call in one `try`, so the throw is swallowed and `onAnswer` is skipped. A getter `isFile` that throws does the same. That breaks "once per settled probe". `onChange(false)` still follows. How I know: a probe whose injected `stat` resolves `{ isFile: () => { throw } }` gave `onAnswer` nothing (log `[]`), and `folderAnswerOf` itself throws. A real `Stats` never does this. Smallest fix: in `hand`, `let a: FolderAnswer; try { a = folderAnswerOf(r); } catch { a = { kind: "no-verdict" }; }`, then call `onAnswer(a)` in its own try.
- **M2. An error whose `code` is `""` is `gone` with code `""`.** `fs/library-folder-watch.ts:64`. The plan says "no string code → no-verdict". An empty code says nothing about the folder. Not reachable from libuv. Fix: `typeof code !== "string" || code === "" || NO_VERDICT_CODES.has(code)`.
- **M3. Two real-file-system tests wait with `vi.waitFor`'s default limit of 1 s:** `fs/library-folder-watch.test.ts:635` and `:694`, `:697`, `:700`. A real `stat` on this heavily shared machine could take longer. The test would then fail with no fault in the code. It waits on a true state with no sleep, which is right; only the limit is short. Fix: `{ timeout: 10_000 }`.
- **M4. Codes the plan does not name are all `gone`:** ENOBUFS, ECANCELED, and Node's own `ERR_*` codes (for example ERR_INVALID_ARG_VALUE, or ERR_ACCESS_DENIED under the permission model). This follows R759 3 as written: every code except the six counts as gone. ENOBUFS and ECANCELED are faults of the system or the request, not of the disk. Neither is plausible from a `stat` on macOS, and the service acts only on two in a row. Listed for the owner's Mac; no change asked of T4.
- **M5 (for T5, not a T4 fault).** `markOffline` (`library.ts:526`) awaits `stopLock`, and `stopLock` awaits a heartbeat tick already in flight (`lock.ts:187-190`). If that tick's write is stuck in the operating system, `markOffline` does not return. T5's code calls it on two `gone` answers before it locks keys and stops work. T5 should not chain the key-locking behind that await. The `markOffline` doc does not mention the wait.

## Inputs and verdicts (`folderAnswerOf`; probe run in the worktree, then removed)

| Input | Verdict | Right? |
|---|---|---|
| real `stat` of a file | there | yes |
| real `stat` of a folder | gone NOTFILE | yes |
| real `stat` of a link to a file (the probe uses `stat`, which follows links) | there | yes: a library reached through a link is there |
| `lstat` of the same link (for comparison; not what the probe uses) | gone NOTFILE | — |
| `null`, `undefined`, `{}` | there | as the plan says (T1's injected stats resolve to nothing) |
| `isFile` returns `0` or `"no"` | there | acceptable: only a strict `false` says "not a file" |
| `isFile` throws, or a getter that throws | **throws** (no answer handed) | M1 |
| rejection: a string, `null`, `undefined` | no-verdict | yes |
| an Error with code `5` | no-verdict | yes |
| an Error with code `""` | gone `""` | M2 |
| ENOENT ENOTDIR EIO ENXIO ENOTCONN ESTALE ETIMEDOUT EACCES EPERM | gone (code) | yes (R759 3) |
| EMFILE ENFILE ENOMEM EAGAIN EINTR EBUSY | no-verdict | yes; the set is exactly these six, as ONE exported `ReadonlySet` (`:46`, index.ts:7) |
| ELOOP (also a real link loop), ENAMETOOLONG, EHOSTDOWN, EHOSTUNREACH, ENETDOWN, EROFS, ENODEV | gone | yes: each says the folder cannot be reached by its path |
| ECANCELED, ENOBUFS, `ERR_INVALID_ARG_TYPE`, `enoent` | gone | M4 |
| EWOULDBLOCK | gone | harmless: libuv reports it as EAGAIN |
| a `stat` that throws at once, with no code (TypeError) | no-verdict; `onChange` untouched | yes |
| a real folder replaced by an EMPTY folder of the same name | gone ENOENT | yes |
| a real `library.json` that is a folder | gone NOTFILE | yes |
| the root a link to the library / `library.json` a link to a file | there | yes |
| `library.json` a dangling link | gone ENOENT | yes |
| the root is a file | gone ENOTDIR | yes |

## Claims tested
- **The 15 earlier tests are untouched.** The test file's diff removes one line, the import. The rest are additions. All 41 tests pass.
- **`onChange` is unchanged by the synchronous-throw change** (`:141-149`). Both branches reach the same `answered`, which sets `inflight` and `silent` exactly as before. `onAnswer` is the only addition, and its throw is swallowed. A synchronous throw with no code gives `no-verdict`, which is right: it says nothing about the folder. Mutation (e) below shows the new test catches the old `Promise.resolve()`. The report said this was shown by reading only.
- **Order and counts on the default clock (my probe; fake `setInterval` and `performance`, real `setImmediate`):**
  - Run: silence, then a throwing `onAnswer` on the late ENOENT, then the next tick and its answer.
  - Log: `[true, {gone ENOENT}, false, {there}]`.
  - The next tick probed again, and nothing reached `uncaughtException` or `unhandledRejection`.
- **The `markOffline` control is a true control.** The second library is built by the same helper, with its own fake clock and held heartbeat timer. Only the `markOffline` call differs. The control reaches "locked-by-other-device" after the same five ticks.
- **The public surface.** The only additions are `markOffline`, `NO_VERDICT_CODES`, `folderAnswerOf` and the type `FolderAnswer`. `markOnline` is still not exported.
- **The doc lines.** `reconnect.ts` changes only by the two-line doc on `watchAvailability`. `library.ts` changes in comments only (the `markOffline` and `markOnline` docs).

## Mutations (each restored with `git checkout -- <file>`)
| Mutation | Tests that failed |
|---|---|
| (a) ENOENT added to the no-verdict set | "ENOENT is gone with its code", "exactly the six", "real folder renamed away and back", "once per settled probe", both rejected/no-clock throw tests (6) |
| (a2) EIO alone made no-verdict | "EIO is gone with its code", "a stat that throws at once…", "once per settled probe", "throws on a rejected probe" (4) |
| (b) the not-a-file rule disabled | "library.json that is a folder is gone (NOTFILE)" (1) |
| (c) `onAnswer` moved after `onChange(false)` | "once per settled probe…", both "an onAnswer that throws on a resolved/rejected probe…" (3) |
| (d) the throw of `onAnswer` not swallowed | both manual-clock throw tests and "…without a clock, is no unhandled rejection…" (3) |
| (e) synchronous throw back to `Promise.resolve()` | "a stat that throws at once is classified like a rejection" (1) |
| (f) `onAnswer` called before the `stopped` check | "once per settled probe; none after stop()…" (1) |
| (g) `markOffline` no longer stops the heartbeat | the markOffline test: `expected 'locked-by-other-device' to be 'offline'` (1) |

## Runs (each alone, `nice -n 10`)
- `src/fs/library-folder-watch.test.ts`: 41 passed (41).
- `src/reconnect.test.ts`: 58 passed (58).
- `src/library.test.ts`: 35 passed (35).
- `src/import/zotero-sync.test.ts`: 78 passed (78).
- `pnpm --filter @ao/library typecheck`: clean.
- My probe file `src/fs/r21t4-reviewprobe.test.ts` was removed by its exact name. `git status --short` is empty.

## Could not check
- A real pulled disk: which code `stat` gives while files are open (ENOENT, or EIO/ENXIO for a moment).
- A real unmounted SMB or AFP share (ENOENT, or a hang).
- A real Mac:
  - `/Volumes/<name>` left as an empty folder after an unclean eject (tested here only as an empty folder under a temp root).
  - The macOS privacy setting withdrawing access to removable volumes (EPERM).
  - Whether ENOBUFS or ECANCELED ever come from a `stat` (M4).
