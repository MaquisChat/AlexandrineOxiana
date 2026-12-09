# Brief: round 29, stage S0 — four probes on this machine (no product code; you change nothing in the repository)

You run measurements for a design in a desktop research app ("amanuensis": a local-first research workbench; pnpm
monorepo, Node 22, TypeScript, with a Python 3.13 media worker). You have no earlier context; this brief and the
papers it names are your whole task. You write scripts only into a scratch folder and a report; you commit nothing.

## Why
Two designs are about to be built: (P4) each transcription runs in a helper process that the app's engine starts and
kills, so that "Lock project" ends it at once; (P0) at a lock the engine holds a job's working copies open, removes
their names and overwrites them with zeros a moment later. Each design names probes ("press points") that must be
run before building. Four of them can run here. You run them and report numbers; you do not judge the designs.

## What to read (in `/home/user/AlexandrineOxiana/docs/review/final-review/`)
- `design-FR828P4.md`, section F: PP2 and PP4 (PP1 and PP3 need a Mac and are NOT yours); A.2 for the facts they
  rest on; D.4.2 for what the helper will do (its life-line thread matters for PP2).
- `design-FR828R882.md` and `design-FR828R882-judge.md`: find the press points named PP-A to PP-E (grep for `PP-A`,
  `PP-E`). Yours: the LINUX half of PP-A, and PP-E. (PP-A's half on a Mac's file system and PP-B to PP-D need the
  build machine and are NOT yours.) Read enough around them to run them as written.
- The code to read is the checkout `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal` (branch
  `rehearsal-r28`, commit 183c299). READ ONLY: you change no file in it and run no git command that writes.
  Its Python environment `services/media-worker/.venv` (Python 3.13 with `faster_whisper`, `av`, `ctranslate2`)
  may be USED to run your scripts. Its `node_modules` may be used by `node -e` scripts (for example
  `better-sqlite3`; look at what `packages/library` uses for SQLite and use that).

## The probes
1. **PP4 first** (it gates the next building stage). As the design says: a Node script that holds the kind of SQLite
   database the library's index uses open, plus an ordinary file open, starts a Python child with three pipes that
   prints the sorted listing of `/proc/self/fd`. Expected: only 0, 1, 2 and the listing's own descriptor. Run it
   with `child_process.spawn` the way the engine starts the worker today (read `startWorker` in
   `packages/library/src/worker-client.ts` or `media-worker.ts` for the options it passes) and report every
   descriptor seen. More than the three pipes: say so plainly at the top of the report.
2. **PP-A (Linux half) and PP-E** as their designs say. Report the numbers and what each was measured on (file
   system type of the folder you used: the scratch folder and, if it differs, a folder under `/home/user`).
3. **PP2 last** (it is not a gate). It needs a real speech model, and none is cached here.
   - Try ONCE to load the smallest model with the environment above, with the download cache set to a folder of your
     own: `HF_HOME=<your scratch folder>/hf` and `WhisperModel("tiny", device="cpu", compute_type="int8")`. If the
     network refuses the download, do NOT try another way, another host or another tool: PP2 is then "not run", and
     you say what the refusal said.
   - If it loads: run PP2 as the design says (a stand-in of about 20 lines that runs the worker's `transcribe.run`,
     or `faster_whisper` directly the way `transcribe.py` calls it, in the main thread, with a life-line thread that
     calls `os._exit(70)` when its input is closed). Close the input at each stage the design names and time the
     exit, three times per stage. Include the design's control (a native call that holds the interpreter lock) to
     show the probe can see a delay. For sound, use a clip that holds speech for at least two minutes: look for one
     among the repository's test fixtures (grep for `.wav`, `.m4a`, `.mp3`, `.ogg` under `services/media-worker`,
     `e2e`, `packages/library/tests`); if the longest is short, repeat it with the `ffmpeg` on this machine. If no
     speech clip exists, say so and run the stages you can.
   - Only if `tiny` loaded AND at least 4 GB of disk stay free (`df -h /home/user`): the same once with `small`.
   - Give PP2 at most 90 minutes in all.

## Run
- Scratch folder (create it; everything you write goes there):
  `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/probes/`.
- FOREGROUND only, one command at a time, each under ten minutes (raise the tool call's own time-out); long work at
  `nice -n 10`. Output to log files in the scratch folder; read them with the Read tool, grep or tail. Never pipe
  into `rev` or `head`. Other agents run tests on this machine (4 cores): a timing that looks wrong is measured
  again, and you report both.

## Rules that bind you
- You change nothing under `/home/user/AlexandrineOxiana` except the one report file named below. No git command
  that writes. Never `git stash`. Never push.
- A command that a permission check refuses is not tried again in another spelling or with another tool: report it.
- The scratch folder is shared: remove only files you created, by exact name, never a wildcard; if a removal is
  refused, leave the files and say so. Leave your scripts and the downloaded model where they are.
- No project content is involved; do not open any library of a person. Use made-up files only.

## Report
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-S0-probes.md`: for each probe what the design
asks, exactly what you ran (script names in the scratch folder), the numbers, PASS / STOP / NOT RUN by the design's
own thresholds, and what you could not do. Start the report with a four-line summary, one line per probe.
Your final message is short: the four results in one line each, the report's path, anything uncertain. No file dumps.

The project's owner approved the change these probes belong to on 8 December. The coordinator sends you.
