You are the BUILDER of one small check in the build of a desktop research app ("amanuensis"; pnpm monorepo, Node 22, ESM). You have no earlier context: this brief and the files it names hold everything. You write NO product code: one stand-alone Node script, its test, and two small additions to the Mac build's workflow file. Tests first: each new test is written and SEEN TO FAIL (by an assertion) before the code that makes it pass.

WHY. When a person locks an encrypted project, the app overwrites the working copies of the jobs it cuts: it opens the files, removes their names, and later writes zeros through the open descriptors, but ONLY into a file whose link count reads 0 (no name reaches it). On Linux this is tested. The app ships first for the Mac, and no Mac run has ever shown that this works on the Mac's file system (APFS): if the link count did not read 0 there after the name is removed, nothing would ever be overwritten. This session has no Mac. The Mac build runs on GitHub's Mac runners (.github/workflows/desktop-macos.yml) and writes a few lines into the run's summary, which the project's owner reads out to us. Your script is run there and adds ONE line, starting with `held-copy:`. List entry FR-887 in /home/user/AlexandrineOxiana/docs/review/final-review/final-review-list.md (read it).

WHERE. Worktree /home/user/AlexandrineOxiana/.claude/worktrees/kg-1b. Check first: `git -C <worktree> rev-parse --abbrev-ref HEAD` gives `fr-887-mac-probe`, `git -C <worktree> rev-parse --short HEAD` gives f71f98b, and `git -C <worktree> status --short` is empty; if not, stop and report. Work only on that branch.

READ FIRST (in the worktree): .github/workflows/desktop-macos.yml, the steps from "Packaged worker smoke test" to "Sizes and checksums in the run summary" (how a step is written here: `if:`, `timeout-minutes:`, how the summary step greps the lines `one-job:` and `telemetry:` and ends every command with `|| true`); apps/desktop/scripts/build-macos.test.mjs from `describe("the Mac workflow (.github/workflows/desktop-macos.yml)"` on (how tests pin the workflow's text); apps/desktop/package.json's `test` script (it names each test file: yours must be added); apps/desktop/scripts/launch-check.test.mjs for the style of `node --test` files here.

BUILD.

1. A new script apps/desktop/scripts/held-copy-probe.mjs. Plain `node:` modules only (fs, os, path, child_process, perf_hooks). No dependency, no network. It exports its parts for the test and runs when started as a program.
   Options: `--size-mb <n>` (default 2048), `--dir <folder>` (default the system's temporary folder), `--out <file>` (optional: the result as JSON, with the line in a field `line`).
   It makes ONE folder of its own with `mkdtempSync` under `--dir`, works only inside it, and removes it at the end (also after an error), by its exact path.
   It measures four things and never stops at the first "no":
   (a) THE LINK COUNT AND THE ZEROS. Write a file of `size` MB filled with a known non-zero pattern (1 MB chunks). Open it twice: one descriptor with `O_RDWR | O_NOFOLLOW | O_NONBLOCK`, one read-only. Remove its name (`unlinkSync`). Read `fstatSync(fd, { bigint: true }).nlink`: the answer is "yes" when it is `0n`. Then write zeros over the whole size through the first descriptor in 1 MB writes with the asynchronous `fs.write` (await each), then `fsync`; meanwhile a 5 ms interval timer records the largest gap between two of its ticks. Then read the whole file through the second descriptor: "yes" when the size is unchanged and every byte is zero. Record: nlink answer, zeros answer, the zeroing's time in ms, the largest gap in ms. Close both descriptors.
   (b) A LOCK'S OWN PART, LARGE FILE. A folder `job-a` with `in/copy.bin` of `size` MB and twenty files of 1 KB in `out/`. Time, synchronously and in one go: walk the folder with `readdirSync`/`lstatSync`, open every regular file with the flags above (at most 64 of them, largest first), then `rmSync(folder, { recursive: true, force: true })`. Record the ms. Then close the descriptors.
   (c) THE SAME, MANY FILES. A folder `job-b` with 500 files of 1 KB. The same timing (64 opened, 436 only removed). Record the ms.
   (d) THE LIMIT OF OPEN FILES. Start `sh -c 'ulimit -n 256; exec "$0" -e "…"' <the path of this node>` where the inner Node program runs `sh -c 'ulimit -n'` as a child and prints what that child says. Record the number (or the word "unlimited"). On Windows skip (d) and record "not measured".
   THE LINE, exactly this form (one line, no quotation mark in it):
   `held-copy: link count 0 after the name went: yes; zeros read back: yes; zeroing 2048 MB took 1234 ms, largest pause 7 ms; a lock's own part: 12 ms (2048 MB and 20 files), 9 ms (500 files); open files for a Node process started at 256: 10240`
   with `NO` (capitals) in place of a `yes` that failed, and `failed (<the error's code>)` in place of a measurement that threw. The script prints the line on standard output, writes the JSON when `--out` is given, and EXITS WITH 0 whenever it got as far as printing the line, also when an answer is NO. It exits with 1 only if it could not print the line at all.

2. A new test file apps/desktop/scripts/held-copy-probe.test.mjs (`node --test`), written first:
   - run with `--size-mb 4` in a temporary folder of the test's own: exit code 0; the line matches the form above (a regular expression over the whole line); on Linux both answers are `yes`; the JSON file's `line` field equals the printed line; after the run the `--dir` folder is EMPTY (the script's own folder is gone);
   - the function that formats the line, given a result with the link count answer false, a thrown measurement and "unlimited": gives `NO`, `failed (EACCES)` and `unlimited` in the right places;
   - the line never holds a quotation mark (the workflow's `grep` stops at one).
   Add the file to the `test` script of apps/desktop/package.json, in the list of `node --test` files, and change nothing else in that script.

3. The workflow .github/workflows/desktop-macos.yml, two additions and nothing else:
   - a new step directly AFTER the step named "Launch check R (the release app, run from the mounted disk image)" and before the comment of "Upload the crash reports": name `Held-copy probe (FR-887: can a file without a name be overwritten on this file system?)`, with `if: ${{ !cancelled() }}`, `continue-on-error: true`, `timeout-minutes: 10`, and `run: node apps/desktop/scripts/held-copy-probe.mjs --size-mb 2048 --dir "$RUNNER_TEMP" --out "$RUNNER_TEMP/held-copy.json"`. A comment above it says in two lines what it is for and that it can never turn the run red.
   - in the step "Sizes and checksums in the run summary", after the `telemetry:` line, in the same style: a comment line and `grep -ho 'held-copy: [^"]*' "$RUNNER_TEMP/held-copy.json" 2>/dev/null | sed 's/^/- /' || true`.
   Tests for the workflow, written first, in apps/desktop/scripts/build-macos.test.mjs inside the existing `describe("the Mac workflow …")`: the probe step exists exactly once; its block holds `continue-on-error: true` and `if: ${{ !cancelled() }}`; it comes after the "Launch check R" step and before the summary step; the summary step greps `held-copy: ` from the same file the probe writes; no other step has `continue-on-error`.
   Keep the file's indentation exactly as the neighbouring steps have it (six spaces before `- name:`). Do not touch any other workflow file.

MUTATIONS (after everything is green; one at a time; restore with `git -C <worktree> checkout -- <file>`; say for each which test caught it, by assertion): the script exits 1 when the link count answer is NO; the script leaves its folder behind; the line holds a quotation mark; the workflow step without `continue-on-error`; the summary's grep reading another file name.

RUN (each a single command in the FOREGROUND, output to a log file under /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/ with a name that starts with `FR887-`): in apps/desktop: `node --test scripts/held-copy-probe.test.mjs`, `node --test scripts/build-macos.test.mjs`, `node --test scripts/launch-check.test.mjs scripts/mac-targets.test.mjs`; at the worktree's root: `node --test scripts/build-sidecars.test.mjs`. Then ONE real run of the script as the workflow will run it, with `--size-mb 2048 --dir <a new folder of yours in the scratch folder> --out <a file there>` (it needs about 2 GB of free disk for under a minute; check `df` first, and if less than 6 GB are free use `--size-mb 512` and say so): put the printed line into your report.
Do NOT run the whole `pnpm --filter @ao/desktop test` (it does much more), no other test suite, and no build.

Standing rules of the project's owner (they bind you):
- Work ONLY in the worktree named above, on its branch. Use git -C and absolute paths; if you cd into a folder, cd back to /home/user/AlexandrineOxiana in the same command.
- One command at a time, in the foreground, at `nice -n 10`. Output to a log file, read with the Read tool, grep or tail. NEVER pipe anything into rev or head.
- Never git stash. Never push. Never touch another worktree or branch. Never edit anything under docs/. No download, no new package.
- A command that a permission check refuses is NOT tried again in another spelling or with another tool: report it and go on without it.
- The scratch folder named above is shared: your files there start with `FR887-`; remove only files you created yourself, by exact name, never with a wildcard; if a removal is refused, leave the files and say so.
- Every process you start is ended by you; at the end no process of yours is left.
- No model name of an AI assistant in any file or commit message. Plain sentences in everything you write.

COMMIT: one commit on `fr-887-mac-probe`. The message starts "FR-887: " and ends with exactly these two trailer lines:
  (the co-author trailer line is in the working copy of this brief)
  Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
At the end `git -C <worktree> status --short` is empty.

WRITE /home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR887-report.md: what you built; each new test with its first failure (the assertion's words); the mutation table; the runs with counts and log names; the real run's line; `git diff --stat f71f98b..HEAD`; anything you are unsure of (above all about the workflow's text: you cannot run it).

WHO ASKED FOR THIS: the project's owner approved round 29 and its checks on the Mac runner on 8 December 2026; the coordinator (who wrote this brief) sends you.

YOUR FINAL MESSAGE (short, plain sentences, no file dumps): the head; test counts; the real run's line; mutations not caught; what you are unsure of; whether the worktree is clean; the report's path.
