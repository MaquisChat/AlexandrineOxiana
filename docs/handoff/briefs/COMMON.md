> Copied 20 December 2026 UTC (R1104) from the coordinator's machine for the next coordinator. Paths under `/tmp/claude-0/s/386105085435/`
> and `/home/user/` were that machine's; use your own session's scratchpad and worktrees. The session trailers are left out on purpose.

# Rules for every worker (coordinator's brief, 16 December 2026)

You are a worker for the coordinator of Alexandrine Oxiana (amanuensis), a local-first research workbench
(pnpm 10 monorepo, Node 22, TypeScript strict, ESM, Vitest; Python 3.13 media worker). The coordinator owns design,
scope, acceptance and integration. Stay inside your brief.

Binding rules come from the `work` branch, checked out (read-only for you) at `/home/user/wt/work`:
`CLAUDE.md`, `docs/handoff/PROCESS.md`, `docs/handoff/LEDGER.md` (grep by ruling number, e.g. `^## R1088`).
The code checkout you work in may carry older handoff notes; where they differ, the `work` copies win.

Hard rules
- Work only in the worktree named in your brief. Never touch another worktree, never `git stash`, never `git push`,
  never rewrite history, never switch branches. Implementers commit early and often on their own branch; reviewers
  never commit (scratch probes only, deleted afterwards, and the worktree left exactly as found: `git status` clean).
- Tests first: write the failing test, run it, see it fail for the right reason, then fix. Your report states for each
  new test whether it failed first and why.
- Run checks ONE FILE AT A TIME, in the foreground, ONLY through the helper, which enforces the project's limit of three
  checks at once across all agents, `nice -n 10`, an empty network namespace, a temporary HOME and a ten-minute stop:
  `/home/user/bin/aotest <logfile> <command...>` from inside your worktree, e.g.
  `/home/user/bin/aotest /tmp/claude-0/s/386105085435/scratchpad/<you>-1.log pnpm exec vitest run packages/ui/src/screens/X.test.tsx`
  Use each package's own test time-outs (no `--testTimeout` on the command line for an acceptance run). The helper may
  wait for a free slot; that is normal. Never run the whole suite.
- Also run `pnpm --filter <package> run typecheck` (or `pnpm -r typecheck` once at the end) and `git diff --check`.
  For UI changes also `pnpm --filter @ao/ui run lint:css` and `pnpm --filter @ao/ui run lint:colours`.
- No new on-screen words. Any word a person can read on a screen (including accessible names and alerts) needs the
  owner's approval first; reuse only the existing strings your brief names. If a fix seems to need a new word, stop
  and report instead.
- Synthetic data only. Never contact Instagram or any live service. Picture-post comment capture stays off.
- Probes and temporary files go under `os.tmpdir()` (or the scratchpad `/tmp/claude-0/s/386105085435/scratchpad/`),
  never elsewhere on the machine.
- Commit messages: Conventional prefix (`test(...)`, `fix(...)`), plain English, and end with
  the session's own two trailers (Co-Authored-By and Claude-Session), exactly as that session's instructions give them.
  Apart from those trailers, never put a model name or identifier in code, comments, docs or commit messages.
- UI conventions: theme tokens only for colours; user and source text through `UserText`; never `innerHTML`; archived
  HTML only through `SnapshotFrame`; accessible labels, keyboard support and visible focus.
- Service conventions: every library mutation governed, audited and crash-safe through the txn marker (R26); errors
  shaped `{error:{code,message,reason?}}` with paths scrubbed.

Report (short, plain): what you changed (commits with ids), each test and whether it failed first, the exact checks you
ran with pass/fail counts and the log paths, anything you could not do, and your doubts. No essay.
