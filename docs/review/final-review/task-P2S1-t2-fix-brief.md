# Phase 2, stage 1, Task 2 — fix round (schedules inside the project). FULL process.

You are a FRESH fixer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2-t2`, branch `p2s1-t2-schedules`, head ee64c65. Work only there. Report: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-P2S1-t2-fix-report.md`.

This code decides what is written into a research project, sealed in an encrypted one, under the rules engine and the audit log. A second reviewer will try to break what you build, with mutations. Every rule below needs a test that fails without the line that keeps it.

## Read first
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/p2-common.md` (it sends you to the working rules; all bind you: tests first and seen failing; single test files in the FOREGROUND at `nice -n 10`, one command at a time; never `git stash`; never push; do not edit anything under `docs/`; remove only files you created, by exact name; a refused command is not tried again in another spelling or with another tool).
2. The review `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-P2S1-t2-review.md` in full.
3. `packages/library/src/repo/schedules.ts` and `schedules.test.ts` in full; the plan's Task 2 (`/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-03-scheduled-profile-checks.md`).

## The coordinator's rulings on the review (build these, nothing else)

**1. I1: fail closed.** Where a project's rules (`governance.yaml`) cannot be read, NO change of a schedule is allowed, pause, resume, remove, attempt and outcome included, exactly as nothing else in that project can be changed. Do NOT pass `unreadablePolicyFallback` (it stays for the repair of the rules only). What changes:
   - the head comment of `schedules.ts` and the comment on `PLAIN_STORE`: not "always allowed" but "allowed in every project whose rules can be read, whatever they say (an expired protocol, a platform not approved, a method switched off); refused, like every change, where the rules cannot be read";
   - a test: with a damaged `governance.yaml` each of the five changes and a set is refused with `PolicyDeniedError`, the schedules file is byte for byte what it was, and no txn marker is left.
   (The service will hold such a project's checks without asking; that is Task 3's, not yours.)

**2. A set clears the pause.** `setSchedule` on an existing schedule writes `paused: false` and removes `resumedAt` (setting a schedule is the researcher's deliberate act, R116; the implementer kept the pause). Test first.

**3. The read is strict (review Minor 1 and 2).** `readBody` refuses, with the same fixed "could not be read" error, a file in which any entry: has no `setAt` or one that is not a readable instant; has a `lastAttempt` (or whatever the type's attempt and resume instants are called) that is present and not a readable instant; has a `lastOutcome` that is present and not one of the shapes of the shared type; has a `title` or `legalBasis` that is present and not a string; has an `options` key outside the keys `scheduledOptions` can write (so `until` and `maxItems` in a file are refused, not carried); shares its `id` with another entry; or shares its `url` with another entry. Use the shared type in `packages/shared/src/api/scheduled-checks.ts` as the authority for the shapes; say in the report exactly which fields you check. One table-driven test (each bad file: the read throws "could not be read"; a `setSchedule` on top is refused and the file is untouched).

**4. Comments need a legal basis when the schedule is set (review Minor 4).** A profile capture with comments always ends `LEGAL_BASIS_REQUIRED` without a legal basis, and asks the store decision as identifiable (`packages/library/src/capture/profile-capture.ts:456-461`). `setSchedule` must refuse the same case at once instead of storing a schedule every check of which will be refused: when `options.includeComments` is true, (a) with no basis (neither given nor the rules' default for the category) refuse before the change is run, with the plain reason the capture gives for `LEGAL_BASIS_REQUIRED` (find how `plainReason` words it; no audit entry, no marker, as the other input refusals); (b) with a basis, the store request is asked as `identifiable: true`. Two tests. The sentence is an existing one: quote it in your report.

**5. A restored copy's schedules come back paused (review Minor 5).** A restore makes a copy, "(restored …)", beside the original; both would check the same profile. In `packages/library/src/repo/restore.ts` (the walker at about `:738-790`), the project's schedules file (`schedules.json` or `schedules.json.enc`, directly in the project's folder) is rewritten so that every schedule has `paused: true` and no resume instant; everything else of it as restored. A schedules file the strict read refuses (unreadable, or a newer format) is restored as it is, byte for byte: it reads as "could not be read" or "newer" in the copy, and nothing runs. Export from `schedules.ts` whatever small pure function the walker needs (do not duplicate the format in `restore.ts`). Tests in the restore's test file, plain and encrypted: after backup and restore, the copy's `listSchedules` gives every schedule paused; the original's are unchanged; in the encrypted case nothing of the schedule (address, handle, title, legal basis) is in the clear anywhere under the library after the restore. This is its own commit.

**6. Tests for rules nothing pins (review Minor 6, 7, 8).** Each is checked by breaking the line it guards and seeing it red; say so per test.
   - a sealed schedules file that cannot be decrypted (truncated; another project's sealed file) reads as "could not be read", and a `setSchedule` on top is refused and leaves the bytes untouched;
   - the change log: after a set and after each of the five changes, the project's change log holds one entry for the schedule with its before and after (plain project: readable; encrypted project: present and nothing of the address, handle, title or basis in the clear in the change log's file);
   - `formatVersion` 1.5 reads as "could not be read" (not "newer");
   - unknown option keys given to `setSchedule` are dropped;
   - an instant given to the attempt and outcome changes is stored normalised (one form), a bad one refused;
   - a set without a title on a schedule that had one removes the title.

## Listed, NOT built (do not mend)
Review Minor 3 (capital letters in a handle: belongs to `classifyUrl`, shared with capture), Minor 9 (the rules are read outside the write queue, as capture does), the integrity check not listing the file.

## Must not change
The names, ops, entity and error types of the plan's "Produces" block for Task 2 (the reviewer found them exact); the Zotero code; the engine (`packages/core/src/policy/…`) and `mutate.ts`.

## Runs to report
`NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run src/repo/schedules.test.ts --testTimeout 120000`; the restore test file you touched; the backup test file (one run, to see the walker still passes); `nice -n 10 pnpm --filter @ao/library typecheck`, and `@ao/shared`, `@ao/core` typecheck if you touched them. `git status --short` empty at the end.

## Commits
Two: `fix(library): a schedule's file is read strictly; a set clears the pause; comments need a legal basis at the set; unreadable rules refuse every change (stage 1, T2 review)` and `fix(library): a restored copy's scheduled checks come back paused (stage 1, T2 review)`. Each message ends with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report and final message
Report file: per ruling 1–6 what you built with file:line, each test and that it failed first (for 6: that breaking the line turns it red), anything you could not do as written under NEEDS A RULING (what the brief says, what you found, options, your recommendation), the runs with counts. Final message: at most 150 words — the head commit, the counts, each of the six points done or not, what is uncertain.
