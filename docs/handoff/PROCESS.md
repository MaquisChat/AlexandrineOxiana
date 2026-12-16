# PROCESS — how this project has been built

## Workflow: subagent-driven development (SDD)
- **Plan.** `docs/superpowers/plans/2026-11-09-phase-1-foundation.md` has 37 tasks, each with files, interfaces, tests and a commit message.
- **Controller.** The main session acts as controller. It never writes product code itself. For each task it:
  1. Generates a brief from the plan with `bash <skills>/subagent-driven-development/scripts/task-brief <plan> <N>`. This writes `.superpowers/sdd/2026-11-09-phase-1-foundation/task-N-brief.md`. The script reads `### Task N:` headings, so it works for the original plan only; tasks in `docs/PLAN.md` get a hand-written brief that quotes the rulings named in the task's `[ledger: …]` tag.
  2. Records binding rulings in the ledger, `docs/handoff/LEDGER.md`, which is committed; new rulings continue from R120. (The old git-excluded `.superpowers/sdd/2026-11-09-phase-1-foundation/progress.md` existed only in the previous session's container.) Each ruling is numbered `Ruling RNN` and states what it costs if wrong. Briefs, reports and review packages for the current plan are working files under `.superpowers/sdd/PLAN/` (git-ignored).
  3. Dispatches an **implementer** subagent (opus) with the brief plus the rulings.
  4. Generates a review package with `bash <skills>/.../review-package <plan> <BASE> <HEAD>`, which writes `review-BASE..HEAD.diff`.
  5. Dispatches a **reviewer** subagent (opus). Reviewers run adversarial probes in scratch files, delete them afterwards, and report findings as Critical, Important or Minor with file:line and a failing input.
  6. Turns the findings into a ruling, sends a fix round back to the same implementer (via SendMessage), then has the same reviewer re-review.
- **Fix rounds.** Up to three rounds with the same implementer; rounds four and five go to a fresh implementer on a more capable tier. Then the controller adjudicates what is left and records it in the ledger. Small final rounds may be verified by the controller running the targeted tests itself.
- **Parallel work.** Run independent tasks in isolated git worktrees from the [verified development base](HANDOVER-2026-12-15.md#where-to-resume) under R1062. The original `claude/eager-sagan-ndp8ku-tNN` branches are frozen. The controller merges each branch after its review is clean, using `--no-ff`, regenerating `pnpm-lock.yaml` with `pnpm install --no-frozen-lockfile`.
- **Integration.** After a merge, an integration step adds the service-side gaps that the UI tasks found (R111, R118).

## Two weights of process (the owner's instruction of 3 December 2026; Ruling R825)

**The lighter process is the default for new features.**
- One implementer, then ONE fresh review. The coordinator checks the fix round (reads the diff, runs the tests); the reviewer does not look twice.
- Critical and Important findings are fixed before the build. Findings about rare situations, and Minor ones, go on the list of known faults and into the owner's page.
- One full verification per build stays.
- Records are short: a ruling says what was decided and why in a few lines; the owner's page gets one part per build.

**The full process** (a fresh adversarial review with mutations, a second look by the same reviewer, every Important finding fixed) **stays for anything that can lose or damage a library's data, expose a participant or anything of a locked project, or that touches encryption, keys, the library's lock, the audit log, or the policy engine's decisions.** Each brief says which weight applies; in doubt, the full one.

**Models.** Routine work goes to Sonnet (Haiku where purely mechanical): test-only batches, wording rounds, list and document upkeep, collation, searches. Opus keeps engine work, everything under the full process, and reviews. A task that fails twice on a cheaper model is taken back or goes one model up.

**Reuse.** Existing open-source tools are used where possible, licence permitting (AGPL-3.0-or-later, R218). Each design names what it reuses, and what it looked at and did not take.

## Conventions
- **Stack.** pnpm 10 monorepo, Node 22, TypeScript strict, ESM, Vitest, dependencies pinned exactly (the rule; the root `package.json` dev tools still use `^` ranges). A Python 3.13 media worker.
- **TDD.** Tests are written first and watched failing. Reports must state whether each test failed first.
- **Commit messages.**
  - Use a Conventional prefix: `feat(...)`, `fix: Task N review round K ...`, or `merge: Task N ...`.
  - End every commit with:
    ```
    Co-Authored-By: <as given by the session's own instructions>
    Claude-Session: <as given by the session's own instructions>
    ```
    That is, the trailers of the session making the commit; never copy a previous session's link.
  - Apart from those trailers, never put a model identifier in code, commit messages or docs.
- **Branches.** Keep project records on `work`. Start code in isolated worktrees from the verified base the coordinator confirms for each task. `main` is the approved state and changes only with the owner's approval. The `claude/eager-sagan-ndp8ku*` branches are frozen. Never open a PR unless asked. [Current handover and development bases](HANDOVER-2026-12-15.md#where-to-resume)
- **After each task.** Push the working branch after every completed task, and update the status table in `docs/PLAN.md` section 8 in the same commit or the next.
- **UI.**
  - Theme tokens only (`lint:css`, `lint:colours`).
  - Use `UserText` for user or source text (`dir="auto"`). No `innerHTML`.
  - Archived HTML only via `SnapshotFrame`. Codes via `CodeSwatch` (colour plus shape plus name).
  - Accessible labels, keyboard support and visible focus everywhere.
- **Service.**
  - A thin layer over `@ao/library`.
  - Every mutation is governed: policy evaluated, audited, R26 txn-safe.
  - Errors are shaped `{error:{code,message,reason?}}`, with paths scrubbed.

## What worked
- Adversarial reviewers caught many real Critical issues: XSS/mXSS, data loss, participant-code mixups, location leaks, and audit tamper gaps. Keep reviews adversarial and probe-based.
- Rulings with "cost if wrong" kept decisions consistent across about 120 dispatches.
- Parallel worktrees for UI tasks saved hours.

## What didn't and what to avoid
- **Container restarts and usage limits killed agents mid-task.** Always tell implementers to commit early. To resume, send the existing agent a message instead of starting a new one. Uncommitted work survives in the worktree.
- **The stop hook repeatedly asks to commit uncommitted changes.** Those changes belong to running agents. Don't commit an agent's half-finished work.
- **Merging parallel branches silently duplicated code** (two `ndjson()` functions in `client.ts`). Always typecheck after a merge.
- **Load-sensitive timing tests flake** when several suites run at once. Re-run them alone before acting.
- **A longer test time-out on the command line hid a test that no longer fits the suite's own.** Agents and the coordinator ran single files with `--testTimeout 120000`; the full run uses each package's own limit (30 seconds in the engine), and a test that had grown to 30 seconds failed only there (build 24, Ruling R885). For an acceptance run, use the package's own time-outs, and have the report name each file's slowest test. A new schema migration also needs a search for tests that pin the newest version.
- **A hands-on check for the owner was written from the engine, not from the screen.** Two checks of build 24 told the owner to destroy a source "with derived files"; the engine and the service have that option, and no screen sends it. Write an owner's check from what the screen offers and sends: read the dialog's words and the client's request body first, and say so in the brief for a write-up or a check card (R889).
- **The correction of that check was wrong again, because it was written from a LOOK at the screen, not from a trace of the whole path.** The coordinator had read the dialog's words and the request the screen sends, and rewrote the steps; they still left out "Save changes", that the due list is only read when the screen opens, and that only an identifiable (and so encrypted) project has anything due; and they said the certificate names files where the screen shows a count. What works (R897): before a check card is written or changed, a cheap read-only agent traces the whole path through the screens' code, from "create the project" to the last thing the person should see, proves every control's label and every "you should see" with file:line, marks what it could not determine, and writes the shortest path; the card is written from that file. The same trace costs little and found three older faults nobody had looked for (FR-842, FR-843, FR-844).
- **A trace of the screens' code was not enough either (R898).** Two cheap agents traced the same path and disagreed on whether a new project accepts a dropped file; the careful one was right, and the card rewritten from the other failed at its second step, minutes after it was published. What works: a REHEARSAL. An agent does every step in the running app with a scripted browser (the end-to-end harness), reads the words from the page, keeps screenshots, and says what it could not do here; the card is written only from that. A code trace is the rehearsal's script, not evidence. Until a card has been rehearsed it is not published; a published card found wrong is marked ON HOLD at once instead of being corrected from another reading.
- **`/fast` needs usage credits** on this account.
- **The 2026-11-11 handoff was committed but not pushed,** so the next session (a fresh clone) could not see it. A handoff is not done until it is on GitHub.
- **Reviewer probes once created libraries outside temp directories** (`/nonexistent-root-dir`, `/root/.ssh/x y` in the old container). Tell reviewers to use `os.tmpdir()`.
