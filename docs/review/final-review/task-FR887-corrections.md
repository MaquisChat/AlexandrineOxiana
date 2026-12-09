# FR-887: the coordinator's corrections after reading 18baf33 (9 December 2026)

For the builder of `fr-887-mac-probe` (worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-1b`). One more
commit. All rules of your brief still hold (tests first, each seen to fail by an assertion; single `node --test`
commands in the foreground; logs with names that start with `FR887-`; never push; never git stash; a refused command
is not tried again another way; remove only your own files by exact name).

## Correction 1 (the brief's own fault, and the most important): the step's name breaks the workflow file

The name the brief prescribed holds a colon followed by a space (`(FR-887: can a file …`). In YAML an unquoted value
cannot hold that: the whole file `.github/workflows/desktop-macos.yml` no longer parses at 18baf33 ("mapping values
are not allowed here", line 310, column 38), so the Mac build would not start at all. The coordinator checked this
with a YAML parser: the file parses at f71f98b and does not at 18baf33.

- New name, exactly: `Held-copy probe (FR-887, can a file without a name be overwritten on this file system?)`
  (a comma in place of the colon). Change the name in the workflow and in the tests.
- A new test FIRST, in the same `describe("the Mac workflow …")` of `apps/desktop/scripts/build-macos.test.mjs`: for
  EVERY line of the workflow of the form `<spaces>- name: <value>` or `<spaces>name: <value>`, a value that does not
  begin with a quotation mark holds no colon followed by a space, no space followed by `#`, and does not end with a
  colon. Seen to fail by assertion on 18baf33's file (it names the probe's step), then green with the new name. Make
  sure it passes for every other name already in the file; if an existing name trips it, STOP and report that name.
- After your change, check the file with a real YAML parser, once (this machine's system Python has one):
  `/usr/bin/python3 -I -c "import yaml,sys; d=yaml.safe_load(open(sys.argv[1])); print(sorted(d['jobs']))" /home/user/AlexandrineOxiana/.claude/worktrees/kg-1b/.github/workflows/desktop-macos.yml`
  It must print `['build', 'extension', 'plan']`. Put the output into your report.

## Correction 2: the sync must not block (the "largest pause" was measuring it)

In `measureZeroing` the zeros are synced with `fsyncSync`, inside the timed window. Your real run showed "largest pause
277 ms" of 388 ms: that is the synchronous sync, not the writes. The app's own code awaits an asynchronous `fsync`.
Use the asynchronous `fs.fsync` (awaited) there. Add to the program test (size 4 MB) nothing about the pause's size
(it depends on the machine); say in your report what the real run shows afterwards.

## Correction 3: measurement (d) must read the Node process's OWN limit

Two faults in (d), the first from the brief. (i) `ulimit -n 256` lowers the HARD limit too, so nothing could ever be
raised and the answer is always 256: use `ulimit -S -n 256` (the soft limit only), which is what a Mac gives an app
it starts. (ii) Ask the Node process ITSELF, not a child of it: in the inner Node program read
`process.report.getReport().userLimits.open_files.soft` and print it (a number, or the word `unlimited`). The
coordinator tried this here: `sh -c 'ulimit -S -n 256; exec node -e "…"'` gives soft 20000 on this machine. The
line's wording stays: `open files for a Node process started at 256: <N>`. Adjust the test of the line's form if
needed; say in your report what the real run shows (if it shows 256, report that as a fact, do not bend it).

## Runs and report

Run again: `node --test scripts/held-copy-probe.test.mjs`, `node --test scripts/build-macos.test.mjs`,
`node --test scripts/launch-check.test.mjs scripts/mac-targets.test.mjs` (in apps/desktop), the YAML check above, and
ONE real run of the script as before (`--size-mb 512` if less than 6 GB are free). Mutation: the old name put back
must fail the new name test by assertion. One commit, message starting "FR-887: ", the same two trailer lines.
Append a section "Corrections" to `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR887-report.md`. Hand
back: the head, the counts, the YAML check's output, the real run's line.
