# Brief: FR-928 step 2 — design: each helper in its own process (design only, no product change)

Read `/home/user/briefs/COMMON.md` first; it binds. You are the DESIGNER. Crash-safety ground and a security boundary;
the full process follows your design (implementer, two adversarial reviewers, fixer, second looks). No new on-screen
words (R1089): if the design seems to need one, say so as an open question instead.

**What the owner chose (R1101):** "guards now, then child processes for page-text, the HTML strip and the citation
sandbox". Step 1 (the guards) is finished and joined (R1103): read `git diff a399ddd2 75c585eb` on `origin/wip/worker-oom`,
the list entries FR-928, FR-948, FR-949, FR-953, FR-954 in `/home/user/wt/work/docs/review/final-review/final-review-list.md`,
and the rulings R847, R1100-R1103 in `/home/user/wt/work/docs/handoff/LEDGER.md` (grep `^## R1100` etc.). FR-948's fix
round (a bound on each strip round's output) is in progress on `wip/strip-round-limit`; assume it lands.

**Where to read:** a fresh, read-only worktree is at `/home/user/wt/step2-design`, detached at `held/ci-test-fixes`
(`c3b4d95d`, everything joined so far). Write nothing there. Your only output file is
`/tmp/claude-0/s/386105085435/scratchpad/fr928-step2-design.md`. You may run small probes (under the scratchpad, through
`/home/user/bin/aotest`, at most one at a time, deleted afterwards) to measure a cost you need (e.g. a child's start time
with jsdom loaded); no installs, no network.

## The three helpers today
- page-text: `packages/library/src/capture/page-text.ts` (worker thread, jsdom), with step 1's Guard A (3 Mi characters)
  and Guard B (no page before the worker has loaded; a stop while loading held until loaded).
- HTML strip: `packages/library/src/capture/html-strip.mjs`, started from `browser-capture.ts` (worker thread, parse5).
- citation sandbox: `packages/library/src/citation/sandbox.ts` (worker thread running imported citation styles: untrusted
  input, FR-949).
Each is a worker thread with `resourceLimits`, so a large allocation at its cap, or (page-text) a stop while loading, can
end the whole library service instead of the helper alone (R847 (2)).

## What the design must settle (be concrete: files, functions, message shapes, numbers)
1. **How a helper process is started** in development, in tests and in the packaged desktop app (find how the service is
   run there: `apps/library-service/scripts/build.mjs`, the service folder, `apps/desktop`; which executable, which
   flags, whether `ELECTRON_RUN_AS_NODE` or a bundled `node` applies; macOS and Windows as well as Linux). Its heap
   limit, its environment (no secrets, keys or tokens inherited; say exactly what it gets), its working directory.
2. **How a page or a style reaches it and the answer comes back** without plaintext of sealed or archived content
   touching disk (pipes or IPC, not temporary files; check the sealed-capture rules and tests,
   `browser-capture-sealed`, `page-capture-sealed`). Size limits on both directions; what a malformed or oversized
   answer does.
3. **Stops and ends:** a library close, a lock, a move's quiesce, a time-out, the service's own exit (no orphans, also
   when the service is killed: e.g. the child watches its parent), and a child that dies (out of memory, a signal, an
   exit code). Each must give exactly today's outcome (same state, same words, same journal entry). Map every current
   stop path and outcome to the new one.
4. **Cost:** a process per job, or a small pool kept warm; start time measured; how many at once (keep today's limits
   on concurrency); memory in bursts (step 1's reviewers measured at most 2 workers alive and 278 MB).
5. **Security of the citation sandbox:** what the worker thread's isolation does today and how the process keeps at least
   the same (no file, network or process access for style code; say how it is enforced and tested).
6. **Guard A after step 2:** can its 3 Mi limit be raised or removed once page-text runs in its own process? What would
   the right limit be (measure if you can)? This answers the owner's open question about Guard A; give the options in
   plain words with your recommendation first.
7. **Order and size of the work:** one helper at a time or all three; which first; what can be shared; which existing
   tests change and which new tests prove containment (a child that runs out of memory ends alone, under the app's 512 MB
   setting and without this machine's `--max-old-space-size`, run in a child process so a fatal error fails the test
   rather than the runner).
8. **Risks and open questions**, plainly, including anything the owner must decide.

## Report
End your turn with a short report (under 25 lines): the design in brief, the measured numbers, the open questions, and
the path of the design file. No product code, no commits.
