# FR-887 report: the held-copy probe

Worktree .claude/worktrees/kg-1b, branch fr-887-mac-probe, base f71f98b, one commit 18baf33 ("FR-887: held-copy probe on the Mac runner"). Nothing pushed. Worktree clean.

## What was built
- apps/desktop/scripts/held-copy-probe.mjs: stand-alone script, plain node: modules. Exports formatLine, runProbe, parseArgs, codeOf; runs when started as a program. Options --size-mb (2048), --dir, --out. One mkdtemp folder, removed in a finally by its exact path. Measures (a) link count after unlink plus async zeroing and read-back through the second descriptor, with a 5 ms timer for the largest pause; (b) job-a (one large copy, 20 files of 1 KB); (c) job-b (500 files); (d) open-file limit of a child of a Node process started at ulimit 256 ("not measured" on Windows). Each measurement is wrapped, so a throw becomes `failed (<code>)` and the rest still run. Exit 0 whenever the line was printed; 1 only if it could not be.
- apps/desktop/scripts/held-copy-probe.test.mjs: 4 tests; added to the `test` script in apps/desktop/package.json (only that file name added).
- .github/workflows/desktop-macos.yml: the probe step directly after "Launch check R" (two-line comment, `if: ${{ !cancelled() }}`, `continue-on-error: true`, `timeout-minutes: 10`, the run line from the brief), and the summary grep after the `telemetry:` line.
- apps/desktop/scripts/build-macos.test.mjs: a nested describe "the held-copy probe (FR-887)" with 5 tests inside the existing Mac workflow describe.

## New tests and first failures (all by assertion)
Probe tests, first run against a stub exporting formatLine that returns an empty string and does nothing (log FR887-probe-red.log): pass 1, fail 3. The failures were assertion errors in "writes the line in the agreed form", "writes NO ... failed (code) ... unlimited", and "prints the line ... exits 0 ..." (no `held-copy:` line in stdout). The quotation-mark test passed against the stub because an empty string has none; it is proved by mutation 3.
Workflow tests, before the workflow edit (FR887-wf-red.log): pass 36, fail 5, each an AssertionError: exactly one probe step (expected 1, actual 0); continue-on-error and `if` present; comes after Launch check R and before the summary; the summary greps the same file; the only step with continue-on-error.

## Mutations (restored with git checkout after each)
| Mutation | Caught by |
|---|---|
| Exit 1 when link count answer is not yes (made to trigger by comparing nlink to 5n) | "prints the line ... exits 0": `1 !== 0` (FR887-mut1.log) |
| The script leaves its folder behind (the final rmSync removed) | same test, "the script's own folder is gone" (FR887-mut2.log) |
| The line holds a quotation mark (the final quote-strip removed, and a quote put in the text) | 4 failures: all three formatLine tests and the program test (FR887-mut3.log); the quote test is among them. A first attempt that only changed the error template did not take effect because the final strip hid it; the test was not at fault. |
| Workflow step without continue-on-error | "can never turn the run red" and "is the only step with continue-on-error" (FR887-mut4.log) |
| Summary grep reads another file name | "is read into the summary from the same file the probe writes" (FR887-mut5.log) |

None escaped.

## Runs (logs in the scratch folder r29)
- apps/desktop `node --test scripts/held-copy-probe.test.mjs`: pass 4, fail 0 (FR887-probe-green.log)
- apps/desktop `node --test scripts/build-macos.test.mjs`: pass 41, fail 0 (FR887-wf-green.log)
- apps/desktop `node --test scripts/launch-check.test.mjs scripts/mac-targets.test.mjs`: pass 76, fail 0 (FR887-others.log)
- root `node --test scripts/build-sidecars.test.mjs`: pass 14, fail 0 (FR887-sidecars.log)

## The real run
Only 5.4 to 5.7 GB were free (under 6 GB), so `--size-mb 512` was used, not 2048. Exit 0; the temporary folder was empty afterwards. Line (Linux, FR887-real.log):

held-copy: link count 0 after the name went: yes; zeros read back: yes; zeroing 512 MB took 388 ms, largest pause 277 ms; a lock's own part: 3 ms (512 MB and 20 files), 19 ms (500 files); open files for a Node process started at 256: 256

On Linux the child reports 256 because Node there does not raise the soft limit; the Mac figure is what the check is for.

## git diff --stat f71f98b..HEAD
```
 .github/workflows/desktop-macos.yml           |  10 +
 apps/desktop/package.json                     |   2 +-
 apps/desktop/scripts/build-macos.test.mjs     |  36 ++++
 apps/desktop/scripts/held-copy-probe.mjs      | 276 ++++++++++++++++++++++++++
 apps/desktop/scripts/held-copy-probe.test.mjs |  77 +++++++
 5 files changed, 400 insertions(+), 1 deletion(-)
```

## Unsure
- The workflow cannot be run here. The tests pin its text, not GitHub's behaviour. In particular, I assume `continue-on-error: true` keeps the run green and `$RUNNER_TEMP` is set for a step's `run`. The summary grep depends on the JSON holding the line on one line with no quotation mark (the line has an apostrophe in "lock's", fine in JSON, no backslash).
- On a Mac the zeroing of 2 GB through async fs.write and the timeout of 10 minutes were not tried; Mac disk speed is unknown. The 64-descriptor, large-copy timings need the Mac to mean anything.
- (b) opens the files and removes the folder while they are open, which fails on Windows; that would show as `failed (<code>)`, not a crash.
- No brief-listed command was refused.

## Corrections (second commit, after the coordinator's reading of 18baf33)
1. The step's name held a colon and a space, which made the workflow invalid YAML (the brief's own fault). New name: `Held-copy probe (FR-887, can a file without a name be overwritten on this file system?)`, changed in the workflow and the tests. New test first, in the Mac workflow describe: no unquoted `name:` value holds ": " or " #" or ends with a colon. It failed by assertion on the old name (it printed the probe's step line; log FR887-c-red.log) and passes for every other name in the file. With the old name put back, it fails again (FR887-c-mut.log, "not ok 8"). The YAML check printed: `['build', 'extension', 'plan']`.
2. The zeros are now synced with the asynchronous `fsync`, awaited. The real run now shows "largest pause 6 ms" (was 277 ms), zeroing 512 MB in 359 ms.
3. Measurement (d) uses `ulimit -S -n 256` and the inner Node program prints `process.report.getReport().userLimits.open_files.soft`. The real run shows 20000 on this machine.
Counts: held-copy-probe.test.mjs 4 pass; build-macos.test.mjs 42 pass (was 41, plus the name test); launch-check and mac-targets 76 pass; all 0 fail. Real run line (512 MB, 5.7 GB free): `held-copy: link count 0 after the name went: yes; zeros read back: yes; zeroing 512 MB took 359 ms, largest pause 6 ms; a lock's own part: 2 ms (512 MB and 20 files), 17 ms (500 files); open files for a Node process started at 256: 20000`
