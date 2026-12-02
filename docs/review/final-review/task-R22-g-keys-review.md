# R22 G: review of the key handling (cb02e25, 42aaeaf; checkout kg-1b at dca3a48)

## Verdict: READY WITH FIXES

The engine door is sound and fails closed. Two service paths leave key bytes in memory past the time with no timer to wipe them: a Close while gone, and a reopen that is superseded while its open hangs. Both breach rulings 15, 17 and 18. Before this change the first path did not exist, because the keys were wiped when the folder went.

## Important

**I1. A Close, a switch, or another library opened while gone: the kept keys outlive the time when the engine's close does not return.**
- Where: `apps/library-service/src/state.ts:1696` stops the keys timer at the very start of `closeLibrary`. The ring is only cleared at `:1720` (`s.ring.clear()`), after `await goneStop`, `stopSessionWork` and `await s.lib.close(...)`. `keysTimeUp` (:2604) also returns when `this.session !== s`.
- What happens: on a lost network share an engine close can hang (lock-file release, the index close, a heartbeat). Until it returns, every kept key stays live and unhidden in the old ring, and no timer will wipe it. Before R796 the same keys had been wiped at the going.
- Probe B3, in library-back with the engine's `lib.close` held at a gate: went away, then POST /libraries/close. Results:
  - session gone, key not zeroed;
  - wall clock moved 30 min and 3 ticks later, key still not zeroed and no keys timer left;
  - key zeroed only once the close was let go.
- Smallest fix: at the start of `closeLibrary`, before any await, wipe the kept keys: `for (const id of goneEntry?.kept ?? []) void s.repo.lockProject(id).catch(() => {})`, then `goneEntry.kept = undefined`. This follows R379 under a stuck write, and is immediate otherwise. Do it after the reopen has taken its carried copies (the quiet close also goes through here). Test: hold `lib.close` and assert the key is zeroed before releasing it.

**I2. A reopen superseded (Close, switch, another library) while its open or quiet close hangs: the carried copies stay until that open returns, possibly never. No timer covers them, and no lock can reach them.**
- Where: `state.ts:2544`. The carried copies are zeroed only in the reopen's `finally`. The supersede in `closeLibrary` (:1676-1680) sets `superseded` and drops `goneReopen`, which also makes `lockWhileGone` (:2629) answer false, so a lock gets S6. The keys timer was stopped when the reopen began (:2498).
- What happens: probe B1, with the reopen's open held:
  - POST /libraries/close answered 200 with no session, and the carried copies were not zeroed;
  - wall clock +30 min and ticks later, still not zeroed (no timer);
  - zeroed only when the open was let go.
- Why the existing test misses it: the test `it.each(... "close" ...)` opens the gate before asserting, so it cannot see this.
- Without any Close, a hung open also holds the copies for ever. Ruling 17 lets a reopen that began in time end after the time, but it does not say "never". This needs a bound or a ruling.
- Smallest fix: in `closeLibrary`'s supersede branch, zero and clear `reopen.carried` at once (`unlockCarried` already skips a superseded run, and a zeroed key fails the check, `assertLiveKey`). For the hung open without a Close, keep the deadline running during the reopen: when it passes before `unlockCarried` has begun, zero the carried copies (or rule it).

## Minor (4)

**M1. A clock set backward while gone lengthens the time.**
- Where: `state.ts:2577/2580`. The deadline is `now() + minutes` on the wall clock alone, so a clock set back one hour keeps the keys about 70 minutes.
- Fix: the time is up when `now() >= deadline`, OR `now() < start`, OR a monotonic elapsed time is at least the minutes. The monotonic clock does not count sleep on macOS, so the wall clock is still needed for the slept-machine case.

**M2. The audit entry of a hand-over cannot be told apart from a passphrase unlock.**
- Where: `packages/library/src/repo/projects.ts:304`. `finishUnlock` writes the same `key.unlock` entry, with no detail.
- Effect: a reader of the audit log would take it that someone typed the passphrase at that moment, when nobody did.
- It carries nothing it should not (no key, no key id beyond the project's).
- Fix (needs a ruling, since ruling 16 says "as at any unlock"): `details: { keyCarriedOverReopen: true }`.

**M3. The report's NEEDS A RULING 3 rests on a wrong premise.**
- `purgeProject` (`packages/library/src/index/db.ts:484`) deletes only from the `temp.*` schema, and `temp_store = MEMORY` (db.ts:80). A lock while gone therefore writes nothing to `library.sqlite`, renamed folder or not.
- With the disk truly gone it cannot fail on I/O. Even if it threw, `lockAtOnce` catches the purge before `keyRing.remove` (projects.ts:651-669), so the key is wiped anyway.
- Option (a) holds. The report should say this, not "I cannot claim it never writes".

**M4. Work an unlock starts runs twice after a hand-over.** This is not a key leak.
- `activate` (inside `adopt`) already starts the scheduled backups, the look-up-again pass and the carried holds for the whole library. `afterUnlock` (:2717) then starts them again for each handed-over project.
- This is the same as an unlock made right after an open, and nothing breaks. Noted for the record.

## Checked and holding (by probe unless marked "read")
- **Exception in the hand-over** (probe B2): with three projects and `unlockProjectWithKey` throwing for the first, the other two are unlocked. All three carried copies and every buffer the engine saw are zeroed, the old ring is zeroed, and the new ring holds 2.
- **Engine edge cases**: a change log that is empty, missing, torn, or begins with an unsealed line; a 16-byte key; an all-zero key. Each gives `CarriedKeyDoesNotFitError`, the project stays locked, the ring stays empty, the lock count is unchanged and no pending unlock is left behind (engine probe).
- **Read**: a `recoveryPending` project gets `RecoveryPendingError`, caught in `unlockCarried`. A plain project returns with nothing added. A key file or `project.json` naming another key id is refused before any decryption. A different project under the same id with the same key id fails on the tag (AAD `ao-changes|<project id>`). No path to change a passphrase or rotate a key exists today, so "a passphrase changed elsewhere" cannot happen.
- **Who can call `unlockProjectWithKey`**: only `unlockCarried` (`state.ts:2701`). No route, CLI or extension reaches it, and the caller must already hold the 32 key bytes.
- **Old ring cleared before the new session exists**: yes. The quiet close is awaited before the open, and the existing test asserts the old buffer is zeroed while the open is held.
- **Races with a lock**:
  - A lock asked between taking the copies and the quiet close cannot land: that stretch is synchronous.
  - During the quiet close or the open: the carried copy is zeroed and the key is not handed over (tested).
  - During the hand-over: the copy is zeroed, and `run.repo.lockProject` bumps `lockAsks`, so the add is overtaken, or `openLine` refuses the zeroed key (`assertLiveKey`).
  - After the hand-over, before the session is set: `run.unlocked` leads to a lock in the new repository.
  - A key being locked under a stuck write is hidden by the ring, so it is never carried.
- **Using a kept key while gone** (probe and read):
  - `requireSession` answers S6 for an offline session.
  - `/media/:ticket` bypasses `requireSession`, but `folderGone` revokes every ticket (`state.ts:2383`), and the probe got 404 "ended" for a kept project's recording.
  - `retryWaitingWork` checks read-write. The routes that use `state.session` directly reach only stopped runners.
  - New changes are refused by the offline handle.
- **Quit**: `shutdown` → `closeLibrary`; the process ends.
- **The test-only override**: honoured only when `NODE_ENV === "test"` (`server.ts`, `state.ts` `folderGoneSeams`). A value of 0 locks everything at the going, Infinity starts no timer, and NaN or a negative value counts as 0.

## Every copy of a key, and the line that zeroes it

| Copy | Zeroed by | Left behind when |
|---|---|---|
| Old session's ring buffer (`KeyRing.add`'s `Buffer.from`, keys.ts) | `KeyRing.remove` (keys.ts:307) through `lockAtOnce` (projects.ts:668): time's end state.ts:2607, lock while gone :2649; `KeyRing.clear` in `closeLibrary` :1720 (close, switch, other library, quit, the reopen's quiet close) | **I1**: Close / switch / other library while gone with the engine close hung (timer stopped at :1696); also the reopen's quiet close hung (the copies then sit in the carried map, I2). Under a stuck write: hidden at once, zeroed when the write returns (R379) |
| Reopen's carried copy (`Buffer.from`, state.ts:2504) | `unlockCarried` finally :2706; `lockWhileGone` :2634; reopen `finally` :2544 | **I2**: reopen superseded while its open or quiet close hangs; a hung open with no Close |
| New session's ring buffer | lock / close as any key; `adopt`'s unwanted path :1068 | — |
| Caller's buffer inside `unlockProjectWithKey` | not kept (borrowed); `createDecipheriv` copies it into an OpenSSL context, freed after use, as for every read | — |
| `onKeysCarried` seam | references only; test only (NODE_ENV) | — |
| Strings, logs, errors, frames, answers, worker jobs | none found: `CarriedKeyDoesNotFitError` has a fixed message; `unlockCarried` logs nothing; no key reaches the worker client | — |

## What I could not check
- A real pulled disk or lost SMB share on a Mac: whether `lib.close` or the reopen's `openLibrary` really hangs, and for how long (I1, I2 were shown with seams).
- Sleep and a wall clock changed on a real Mac.
- Whether OpenSSL zeroes the cipher context's copy of the key on free in Node 22's build. I did not inspect native memory.
- Files left: none (`git status --short` empty; all probes removed).
