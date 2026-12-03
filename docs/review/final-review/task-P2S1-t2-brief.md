# Phase 2, stage 1, Task 2 — schedules inside the project

You are a FRESH implementer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2-t2`, branch `p2s1-t2-schedules`, head 755451f. Work only there. Your task letter is `t2` (report: `task-P2S1-t2-report.md`).

## Read first
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/p2-common.md` (it sends you to the working rules; all bind you).
2. The plan, as the common brief says; your task is **"Task 2: Schedules inside the project"**. Read Task 3's and Task 4's "Interfaces" too: they are built against what you produce.
3. The models to copy (read, do not change): `packages/library/src/repo/automation.ts` with `automation.test.ts` (a governed, audited project change through `runMutation`), `packages/library/src/repo/pseudonyms.ts` (a project file sealed with the project key), the crash-point loop in `transcript-store.test.ts`, the test kit `packages/library/src/export/test-kit.ts`.
4. Rulings to grep in the ledger: R26 (every mutation governed, audited, crash-safe through the txn marker), R30 and R50 (nothing of a locked project in memory, on screen or in logs), R177 (what an audit entry may name), R19 (file modes).

## What to build
Exactly Task 2: the shared types, `"schedule"` in the change log's entity types, `packages/library/src/repo/schedules.ts` with the seven functions and `SchedulesNewerError`, the `Repo` wrappers and exports, and the tests named in the plan (including the one added by Ruling R827 (5): in a project where a capture is refused, an outcome is still recorded and pause and remove still work).

## This task is on the FULL process (R825)
It adds a governed, audited record that must be sealed in an encrypted project. A fresh adversarial reviewer with mutations follows you, then a second look. So:
- Every write goes through `runMutation`; there is no other way to change the file. Prove each of the seven changes leaves exactly one audit event with its op.
- **An audit entry names the schedule's id, the platform, the interval and the outcome's kind, and nothing else**: never an address, a handle, a title, a legal basis or a reason text. Prove it by searching the serialised event.
- In an encrypted project the whole file is sealed (`schedules.json.enc`); prove the raw bytes on disk, and `project.json`, hold neither the address nor the handle; prove a locked project's schedules cannot be read (`ProjectLockedError`), and that nothing of them is cached in the process after a read.
- Crash safety at the three crash points: the old list or the new one after a reopen, never half, never both files.
- A newer `formatVersion`: reads throw `SchedulesNewerError`, every write is refused, the file stays byte-identical.
- If the policy engine refuses one of the "always allowed" stores of pause, resume, remove, attempt or outcome in a project whose protocol has expired, do NOT weaken or bypass the engine: stop and put it under NEEDS A RULING with the engine's decision and reason (file:line).

## Must not change
- The policy engine, `runMutation`, the audit log's format, the lock: you call them, you do not change them.
- `packages/core/src/dates.ts` and anything that formats a date (another batch is changing those files).
- Any screen or route (Tasks 3 and 4).

## Runs to report
`nice -n 10 pnpm --filter @ao/library exec vitest run src/repo/schedules.test.ts --testTimeout 120000`; then `src/repo/automation.test.ts` and `src/repo/txn-completion.test.ts`; every test file that imports what you changed in `packages/core/src/changelog.ts` (find them by search; run them one at a time); `nice -n 10 pnpm --filter @ao/core typecheck`, the same for `@ao/shared` and `@ao/library`. Name your mutations (at least: skip the seal, put the address into the audit details, write outside `runMutation`, accept a newer format) and the test each one fails.

Commit: `feat(library): profile schedules inside the project, governed and sealed (stage 1, T2)`.
