# FR-904 — the memory guard of a page capture throws a late answer away: the repair

Implementation brief. Written 25 December 2026 UTC from a read-only study of the code at `af85a1f8` (branch
`wip/fr966-other-exports`, checkout `/home/user/wt/page`). No tests, builds or typecheck were run for it. Nothing in a
repository folder was changed. Some statements were checked with plain Node outside the repository, as said there.

Marks: **[V]** = verified, by reading the place named or by a plain Node run. **[I]** = inferred, not proven.
Paths are relative to the repository root. `fetch.ts` is `packages/library/src/capture/page-fetch/fetch.ts`. Line
numbers are those at `af85a1f8`. `fetch.ts`, `fetch-endings.test.ts` and `render.ts` are the same files on every current
branch, the joined line `wip/r1165-line` (`a2e81b3a`) included [V].

**Do not build before the owner has answered** (R1165, ruling 1). The question is in section 9.

## 1. In short

- **The fault.** While the app saves a web page, a guard asks the system program `/bin/ps` once a second how much
  memory the page browser uses. If the service's one thread is busy at that moment for longer than the guard's 900 ms,
  the answer is thrown away unread. The guard takes that for a crash and ends the capture. The person reads "The app's
  browser stopped unexpectedly while opening the page, so nothing was saved…" although nothing stopped.
- **The repair.** One function in one file: `watchMemory` (`fetch.ts:62-85`).
  1. An answer that comes late is read and used, and the next one is asked for at once.
  2. The 900 ms are counted only while the service's own thread runs.
- **What stays.** The 1.5 GB limit, one reading a second, the 900 ms, the 90 seconds, every word on screen. A reading
  that really fails still ends the capture at the first failure. No second chance.
- **What a person sees.** The false sentence no longer appears when only the app was busy. The page is saved instead.
- **Size: small.** 20 more lines in `fetch.ts` (24 become 44), one new test block, one changed line in an old test.
- **Risk: low.** Section 12.
- **A shorter repair that is not enough:** just kill `ps` at 900 ms and read what it wrote. It still fails when the
  listing does not fit into the pipe between `ps` and the service. That is likely on a Mac. Section 2.3, test T2.

## 2. What happens today

### 2.1 The guard

- It starts with the browser (`fetch.ts:274`) and asks once a second (`:65`, `:79`), one reading at a time (`:66`).
- Each reading is `cp.execFile("/bin/ps", ["-A", "-o", "pid=,ppid=,rss="], { timeout: 900, killSignal: "SIGKILL", … })`
  (`:68-69`).
- An error ends the capture as `crashed` (`:74`, `:76`). A listing that is empty, malformed or without the browser makes
  `treeBytes` throw (`:43`, `:46`, `:52`), with the same end (`:76`). More than 1.5 GB ends it as `memory` (`:75`).
- `crashed` shows sentence P63, `memory` shows P52 (`packages/shared/src/api/page-capture.ts:135`, `:125`;
  `packages/ui/src/components/PageCaptureOutcome.tsx:22-24`). [V]

### 2.2 What Node does at its 900 ms

Read in Node v22.24.0's own `execFile` [V]:

- When the limit's timer runs, Node first **closes the program's output** and then sends the kill signal. What nobody
  had read by then is lost.
- The callback runs once the program has gone and its output is closed. It hands over an error only if the program
  ended with another code than 0, or by a signal: `if (!ex && code === 0 && signal === null) callback(null, stdout, …)`.
- A `ps` that had already finished has code 0 and no signal. The kill no longer reaches it. So the callback gets **no
  error**, and only the pieces read before the hold. Mostly that is nothing.

On a free thread this cannot happen: a finished `ps` is read within milliseconds and the timer is cleared. After a hold,
Node runs the timers that are due before it looks at the pipes. The exception is a hold that begins inside a timer's own
callback: then the pipe is read first and the listing comes whole [V: plain Node, and the builder's test].

### 2.3 The shapes a late reading can take

All [V] in plain Node: the product's own `watchMemory` read from `fetch.ts`, real `execFile`, stand-ins for `ps`, a hold
of 1,100 ms begun right after the reading was asked for.

| While the thread was held | Node hands over today | The guard today | After the repair |
|---|---|---|---|
| `ps` finished, nothing read yet | no error, **empty** listing | `crashed`, falsely | whole listing, used |
| `ps` finished, first part already read | no error, listing **cut** there | counts only that part; a helper above the limit is missed | whole listing, used |
| `ps` cannot finish: its output is full and waits to be read | **an error** (`killed: true`, `SIGKILL`), empty | `crashed`, falsely | `ps` gets the rest of its time; whole listing, used |
| hold begun inside a timer's callback | whole listing, only late | used | the same |
| `ps` really hangs | an error (`killed: true`, `SIGKILL`) | `crashed` | the same (timing: section 5) |
| `ps` fails by itself (exit 1) | an error (`code: 1`, `killed: true`) | `crashed` | the same |
| `ps` cannot be started | an error (`ENOENT`, `EACCES`), at once | `crashed` at once | the same |

- With the real `/bin/ps` and everything scaled down (limit 60 ms, 400 holds of 80 ms begun at mixed moments): today 206
  of 400 readings came back empty with no error. With the repair 400 of 400 came back whole [V].
- **The third row matters for a Mac.** Node gives a child process a socket pair, not a plain pipe [V here; libuv's guide
  says the same: https://docs.libuv.org/en/v1.x/guide/processes.html]. On this machine it takes about 110 kB while
  nobody reads [V]. On a Mac it is probably 8 kB (one public reading of the system's source gives 8,192 bytes:
  https://hiboma.hatenadiary.jp/entry/2022/04/01/111436; not checked on a Mac [I]). A listing has 18 or 19 bytes per
  process, so about 430 processes would fill it, and a Mac in normal use may well have more [I]. There `ps`
  waits for the service, the service is busy, and today's fault takes the shape of an error, not of an empty listing.
  With a stand-in of 600 processes and an 8 kB buffer: today `crashed`; with a plain kill at 900 ms also `crashed`; with
  this repair the capture goes on [V].

### 2.4 What holds the thread

- In the tests: the first load and first use of the PDF page counter (`render.ts:89-91`, called at `:156`), once per
  service start, near the end of the first capture. In the two sightings the thread was held for 934 and 1,011 ms of a
  reading that took 956 and 1,033 ms [V: `/tmp/claude-0/s/034442023933/scratchpad/r1163/fr904/starved-real-3.log`].
- **That second belongs to the way the tests start the service.** They run it from source (`e2e/fixtures.ts:321`,
  `apps/library-service/scripts/dev.mjs`). The same step, same files, one single hold each time [V, measured here]:
  1,120, 1,140 and 1,451 ms from source, and 140 to 151 ms in plain Node, as the app ships it
  (`apps/library-service/scripts/build.mjs:83`, `:92`; `apps/desktop/src-tauri/src/service.rs:116`). In the shipped app
  this step alone would need a computer about six times slower or busier than this one [I].
- **Any other hold of 0.9 s does the same.** One is on the list: a search with six common words in densely annotated
  data holds the service for about 1 s (FR-305). Reading the largest allowed picture from the browser held it for up to
  0.3 s here [V].
- Every slow reading in the builder's logs (300 ms and more) was slow because the thread was held, the near miss of
  877 ms included (`held=855`), apart from those a test or a reviewer slowed on purpose. A `ps` that was slow by itself
  was never seen [V].

### 2.5 Who can meet it

- Any person who saves a web page by its address in the desktop app, on a Mac (arm64) or Linux (x64). The one caller of
  `fetchPage` outside tests is the route `apps/library-service/src/routes/page-capture.ts:129` [V].
- **Today nobody outside our tests.** The newest numbered build is 30 (`8bf98e77`). Neither it nor `main` (`efcf0944`)
  holds this code [V: git].
- It needs a capture, a reading under way at the moment a hold begins, and a hold of 0.9 s or more. A reading takes 10 to
  25 ms on a quiet machine [V: the builder's traces] and took 113 to 122 ms in the middle case of the coordinator's
  loaded loop (R1157) [V]. So only a small part of all long holds hits a reading [I].
- In the tests held to three processors: 3 of 80 runs (2 of 40 with the trace, 1 of 40 without). 0 of 46 on one [V].
- Nothing already saved is harmed. A second try works. The sentence wrongly hints that the page is too heavy.

## 3. What the guard protects, and what must stay true

1. **A browser above 1.5 GB is stopped within a bounded time.** The accepted plan
   (`docs/superpowers/plans/2026-12-03-paste-an-address.md`, "Limits (exact)"): "`PAGE_MAX_RSS_BYTES = 1_536 * 1024 *
   1024` (the browser's whole process tree, read each second)". R1061: "It samples process-tree RSS once per second
   against 1.5 GiB." The owner sees the number in P52: "more memory than the app allows (1.5 GB)". [V]
2. **It fails closed.** Where `ps` cannot be started, fails, hangs, prints something else or does not list the browser,
   the capture ends, after one reading (`fetch.ts:74`, `:76`, `:78`; pinned for a malformed listing at
   `fetch-endings.test.ts:113-128`). [V]
3. **Nothing about processes is logged or handed on.** Only the word `crashed` or `memory` leaves the function. R1059 (2)
   sets the same rule for the clean-up's list: "Process-list failures are reported without the `ps` output." [V]
4. **Nothing may throw out of a timer or a child's callback.** The service has no handler for such an error, so it would
   stop whole [V: search]. (`docs/handoff/briefs/plans-r1163/FR-904.md`, M1, on `work`.)
5. **`end` and `finish` stay synchronous** (`fetch.ts:247-261`), so that the work folder is gone before a lock returns
   (R840; the plan's Task 4).
6. **At most one `ps` at a time**, about once a second.
7. **The house has met this before.** R758 (3): "A busy thread is not a silent folder"
   (`packages/library/src/fs/library-folder-watch.ts:10-13`). This is the same rule for the memory guard.

## 4. The repair

Replace `watchMemory` (`fetch.ts:62-85`) with this. Nothing else in the product changes.

<!-- block: product -->
```ts
const PS_EVERY_MS = 1_000;
const PS_LIMIT_MS = 900;
const PS_STEP_MS = 100;

function watchMemory(pid: number, end: End) {
  let pending: cp.ChildProcess | undefined;
  let limit: NodeJS.Timeout | undefined;
  let done = false;
  function read() {
    if (pending || done) return;
    const asked = performance.now();
    let left = PS_LIMIT_MS;
    try {
      // Not execFile's own `timeout` (FR-904): at that limit Node closes the output unread. A ps that had
      // finished while this thread was held then came back empty, or cut short, and without an error.
      const ps = pending = cp.execFile("/bin/ps", ["-A", "-o", "pid=,ppid=,rss="], {
        killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8",
      }, (error, listing) => {
        clearInterval(limit);
        pending = undefined;
        if (done) return;
        try {
          if (error) throw error;
          if (treeBytes(pid, listing) > PAGE_MAX_RSS_BYTES) end("memory");
        } catch { end("crashed"); }
        // A late listing tells how things were when ps ran, so the next one is asked for at once.
        if (performance.now() - asked >= PS_EVERY_MS) read();
      });
      // No step passes while this thread is held. So a ps that only waits for its output to be read keeps its
      // time, and killing one that has already finished loses nothing it wrote.
      limit = setInterval(() => {
        left -= PS_STEP_MS;
        try { if (left === 0) ps.kill("SIGKILL"); } catch { end("crashed"); }
      }, PS_STEP_MS);
    } catch { end("crashed"); }
  }
  const timer = setInterval(read, PS_EVERY_MS);
  return () => {
    done = true;
    clearInterval(timer);
    clearInterval(limit);
    pending?.kill("SIGKILL");
  };
}
```

Why each part is there:

- **No `timeout` option.** It is what throws the answer away. Node's `signal` option is no way out either: after a hold it
  reports an error and an empty listing for a `ps` that had already finished [V: plain Node].
- **An own limit that only kills.** The output is no longer closed early, so "no error" now always means: `ps` ended by
  itself with 0 and everything it wrote was read. A `ps` that is still running is killed, Node reports an error, the capture ends.
- **Steps of 100 ms.** One timer of 900 ms would run straight after a long hold, before Node reads the pipe, and would
  kill a `ps` that only waits to be read (section 2.3, third row). An interval does not catch up on missed steps. One
  hold costs one step at most.
- **`read()` after a late answer.** The listing is as old as the hold was long. The second that fell due in the hold was
  skipped (`pending` was still set), so without this line the next reading would come up to a second later. After
  `end(...)` the call does nothing: `end` stops this guard before it returns (`fetch.ts:252`, `:257-261`), so `done` is
  set.
- **`catch` around the kill.** `ChildProcess.kill` can throw [V: Node's code]. Until now Node's own limit caught that.
- **`killSignal` and `maxBuffer` stay.** Node still uses them when a listing passes 4 MB.
- **Keep calling `cp.execFile(...)` on the module object with the callback last.** The test-only trace hooks it there
  (`e2e/pasted-bridge-trace.mjs:222-246`, `:505` on `wip/fr904-bridge-trace`), and so does the existing test.

If the coordinator wants it smaller still: the line with `read()` and the one with `asked` can go. The longest time in
section 5 stays the same. After a late answer the next reading then comes up to a second later.

## 5. The longest time a browser can go unmeasured

Counted from the moment `ps` looked at the browser to the moment the next reading counts, or the capture has ended.
H is the whole time the service's thread was held in between. Nothing on that thread can measure or stop anything during
H, whatever is built here.

| Way | Longest time | Note |
|---|---|---|
| (d) leave it: today | 1.9 s + H | 1 s to the next reading, 0.9 s for its answer |
| **(e) this brief** | **1.9 s + H, the same** | after a late answer it is asked again at once: 0.9 s + H |
| (a) end only after two bad readings in a row | 2.8 s + H | each failed reading gets a second one of 0.9 s |
| (b) load the page counter earlier | 1.9 s + H | H is smaller for this one cause only |
| (c) both | 2.8 s + H | |

One honest difference inside the same bound: when `ps` **really hangs and** the service is busy at the same time, the
capture ends later than today, because held time no longer counts against `ps`. In my runs, counted from the guard's
start: 2.9 s instead of 2.1 s with one hold of 1.1 s, and 3.7 s instead of 2.2 s with the thread held again and again for
150 ms [V]. With a free thread it is 1.9 s both ways [V].

The whole capture is still bounded by its 90 seconds (`fetch.ts:237`).

## 6. Other ways, and why not

- **(a) A late reading is no reading: ask again, end only after a second bad one in a row.** It would cure the cases seen.
  But it throws away a complete and correct answer, even one that shows the browser above the limit. Every real failure
  gets a second chance, so the guard may be blind for 0.9 s longer. Two busy moments in a row still give the false
  sentence [V: plain Node]. It changes the pinned answer for a malformed listing, unless it is held to late ones only.
  It is also the kind of change the first plan kept for the owner: going on after a **failed** reading. This brief never
  does that. It can be added later if a `ps` that is slow by itself is ever seen.
- **(b) Load the page counter before the browser starts, or count pages off the thread.** It takes away one hold, not the
  fault. In the shipped app that hold is only about 0.15 s, so it would mostly mend the tests and hide the fault there.
  With the counter loaded first, ten runs on three processors still had holds of 300 to 447 ms [V: the builder's report]. Every
  capture that fails early would load it for nothing. Off the thread it needs a worker of its own in the shipped bundle.
- **(c) Both.** More code, a longer blind time, nothing gained over this brief.
- **(d) Leave it.** The false sentence stays possible for people and keeps failing about 1 in 27 test runs on a busy
  machine. Each one costs an investigation, and a cut listing can hide a browser above the limit.
- **(f) Only kill `ps` at 900 ms and read what it wrote.** Not enough: section 2.3, third row.
- **(g) Treat an empty listing as no reading.** It would let the guard pass on a machine where `ps` prints nothing. And it
  misses the shape with an error.
- **(h) A longer limit.** Changes a limit and only moves the border.
- **(i) Ask `ps` synchronously** (`execFileSync`). No hold can come in between, but it stops the whole service for as long
  as `ps` takes, every second.
- **(j) A guard outside the service's thread.** The only way to measure during a hold. A new process or worker, large, and
  not needed for this fault.

## 7. Tests first

All in `packages/library/src/capture/page-fetch/fetch-endings.test.ts`, outside the group that needs a real browser. They
need no browser, no network and no busy computer: the test holds the service's thread itself.

How they work: the browser's start is replaced (as `fetch.test.ts:119` does it), and `cp.execFile` hands **the product's
own options and callback** to the real `execFile` with `/bin/sh` in place of `/bin/ps`. So Node's real behaviour at the
product's own limit is what is tested.

Add `import * as owner from "./owned-browser.js";` and put this before the group "live browser endings" (`:76`):

<!-- block: tests -->
```ts
// FR-904. Only the browser's start and the program behind /bin/ps are replaced. The watch, its limit and Node's
// execFile are real. The test holds the service's thread itself, so no busy computer is needed.
describe("the memory watch", () => {
  const PID = 4242;
  const LIMIT_KB = 1_536 * 1024;
  const HOLD_MS = 1_100;
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const hold = () => { Atomics.wait(cell, 0, 0, HOLD_MS); };
  const browserAt = (kb: number) => `sleep 0.05; echo ${PID} 1 ${kb}`;

  type Asked = (child: cp.ChildProcess, reading: number) => void;
  const holdFirst: Asked = (_, reading) => { if (reading === 1) setImmediate(hold); };

  function withoutBrowser() {
    vi.spyOn(proxy, "startFetchProxy").mockResolvedValue({ close() {} } as unknown as proxy.FetchProxy);
    vi.spyOn(owner, "startOwnedBrowser").mockImplementation(({ onSpawn }) => {
      onSpawn!(PID);
      return new Promise(() => {});
    });
  }

  /** A capture whose readings run `script` (none: no such program). `asked` hears of each reading just asked for. */
  async function watch(script: string, asked: Asked = () => {}) {
    const { fetchPage } = await import("./fetch.js");
    const { options, controller } = setup();
    withoutBrowser();
    const real = cp.execFile;
    const times: number[] = [];
    const answers: { error: cp.ExecFileException | null; listing: string }[] = [];
    const children: cp.ChildProcess[] = [];
    const waiting = new Map<number, () => void>();
    vi.spyOn(cp, "execFile").mockImplementation(((_file: string, _args: string[], opts: cp.ExecFileOptions,
      cb: (error: cp.ExecFileException | null, listing: string) => void) => {
      const reading = times.push(performance.now());
      const child = real(script ? "/bin/sh" : "/nonexistent/ps", ["-c", script], opts, (error, listing) => {
        answers.push({ error, listing: String(listing) });
        cb(error, String(listing));
      });
      children.push(child);
      waiting.get(reading)?.();
      asked(child, reading);
      return child;
    }) as unknown as typeof cp.execFile);
    const result: Promise<string> = fetchPage("http://127.0.0.1/", options).then(() => "unexpected", error => error.end);
    /** What comes first: the capture's end, or the reading with this number. */
    const endOrReading = (reading: number) => Promise.race([
      result, new Promise<string>(resolve => { waiting.set(reading, () => resolve("reading " + reading)); }),
    ]);
    return { result, controller, times, answers, children, endOrReading };
  }

  // T1
  it("uses an answer that was ready while the service was busy, and asks again at once", async () => {
    const w = await watch(browserAt(1000), holdFirst);
    expect({ next: await w.endOrReading(2), answer: w.answers[0] })
      .toEqual({ next: "reading 2", answer: { error: null, listing: `${PID} 1 1000\n` } });
    expect(w.times[1]! - w.times[0]!).toBeLessThan(HOLD_MS + 700);
    expect(vi.mocked(cp.execFile).mock.calls[0]!.slice(0, 2)).toEqual(["/bin/ps", ["-A", "-o", "pid=,ppid=,rss="]]);
    w.controller.abort("stopped");
    expect(await w.result).toBe("stopped");
  });

  // T2. Written line by line, far fewer than 5,000 lines fit while nobody reads.
  it("gives a ps that only waits to be read the rest of its time", async () => {
    const w = await watch(
      `i=0; while [ $i -lt 5000 ]; do echo $((5000000 + i)) 1 10; i=$((i + 1)); done; echo ${PID} 1 1000`, holdFirst);
    expect({ next: await w.endOrReading(2), error: w.answers[0]!.error, lines: w.answers[0]!.listing.split("\n").length - 1 })
      .toEqual({ next: "reading 2", error: null, lines: 5001 });
  });

  // T3
  it("counts a helper listed while the service was busy", async () => {
    const w = await watch(`echo ${PID} 1 1000; sleep 0.1; echo 7 ${PID} ${LIMIT_KB}`,
      (child, reading) => { if (reading === 1) child.stdout!.once("data", hold); });
    expect({ next: await w.endOrReading(2), listing: w.answers[0]!.listing })
      .toEqual({ next: "memory", listing: `${PID} 1 1000\n7 ${PID} ${LIMIT_KB}\n` });
  });

  // T4
  it("stops a browser that a late answer shows above the limit", async () => {
    const w = await watch(browserAt(LIMIT_KB + 1), holdFirst);
    expect(await w.endOrReading(2)).toBe("memory");
    expect(w.times).toHaveLength(1);
  });

  // T5
  it("goes on when the service is busy at every reading", async () => {
    const w = await watch(browserAt(1000), (_, reading) => { if (reading < 4) setImmediate(hold); });
    expect(await w.endOrReading(4)).toBe("reading 4");
  });

  // T6
  it.each([
    { service: "free", asked: () => {}, held: 0 },
    { service: "busy", asked: holdFirst, held: HOLD_MS },
  ])("ends the capture when ps hangs, with the service $service", async ({ asked, held }) => {
    const w = await watch("exec sleep 30", asked);
    expect(await w.endOrReading(2)).toBe("crashed");
    const took = performance.now() - w.times[0]!;
    expect(took).toBeGreaterThan(850);
    expect(took).toBeLessThan(900 + held + 900);
    expect(w.children[0]!.signalCode).toBe("SIGKILL");
  });

  // T7
  it.each([
    { how: "cannot be started", script: "" },
    { how: "fails", script: `echo ${PID} 1 1000; exit 1` },
    { how: "prints nothing", script: ":" },
    { how: "prints something else", script: `echo ${PID} 1 0.5` },
    { how: "does not list the browser", script: "echo 1 0 5" },
  ])("ends the capture after one reading when ps $how", async ({ script }) => {
    const w = await watch(script);
    expect(await w.endOrReading(2)).toBe("crashed");
    expect(w.times).toHaveLength(1);
  });

  /** The watch in fake time, with its first reading just asked for. `answer` hands a listing to the last one. */
  async function inFakeTime(kill: () => void) {
    const { fetchPage } = await import("./fetch.js");
    const { options, controller } = setup();
    withoutBrowser();
    const ask = vi.spyOn(cp, "execFile").mockImplementation((() => ({ kill })) as unknown as typeof cp.execFile);
    const answer = (listing: string) =>
      (ask.mock.calls.at(-1)!.at(-1) as unknown as (error: null, listing: string) => void)(null, listing);
    vi.useFakeTimers();
    const result: Promise<string> = fetchPage("http://127.0.0.1/", options).then(() => "unexpected", error => error.end);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(ask).toHaveBeenCalledTimes(1);
    return { result, controller, ask, answer };
  }

  // T8
  it("asks once a second, kills ps at its limit and leaves no timer behind", async () => {
    const kill = vi.fn();
    const { result, controller, ask, answer } = await inFakeTime(kill);
    await vi.advanceTimersByTimeAsync(10);
    answer(`${PID} 1 1000\n`);
    expect(vi.getTimerCount()).toBe(2); // the 90 seconds, and the watch's second
    await vi.advanceTimersByTimeAsync(989);
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1 + 899);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(kill.mock.calls).toEqual([["SIGKILL"]]);
    controller.abort("stopped");
    expect(await result).toBe("stopped");
    expect(vi.getTimerCount()).toBe(0);
  });

  // T9. A throw that leaves a timer would stop the whole service.
  it("ends the capture when stopping ps throws", async () => {
    const { result } = await inFakeTime(() => { throw Error("kill"); });
    await vi.advanceTimersByTimeAsync(900);
    expect(await result).toBe("crashed");
    expect(vi.getTimerCount()).toBe(0);
  });
});
```

### 7.1 What these tests did when tried

Both blocks were taken out of this file and run with plain Node, outside the repository [V]. The product's whole
`fetch.ts` was read from the checkout with only its types removed, and small stand-ins took the place of the few Vitest
functions used here. **They have not been run under Vitest and not been typechecked.** That is the builder's first step.

With today's code 7 fail and 7 pass. With the repair all 14 pass, in about 23 seconds.

| Test | Today | What it shows today |
|---|---|---|
| T1 answer was ready | **fails** | `{"next":"crashed","answer":{"error":null,"listing":""}}`: the fault itself, no error and nothing read |
| T2 `ps` waits to be read | **fails** | `next: "crashed"`, error `killed: true` with `SIGKILL` or `SIGPIPE` |
| T3 cut listing | **fails** | `next: "reading 2"`, one line only: the helper above the limit was not seen |
| T4 late and above the limit | **fails** | `"crashed"` instead of `"memory"` |
| T5 busy at every reading | **fails** | `"crashed"` instead of `"reading 4"` |
| T6 `ps` hangs (2), T7 `ps` fails (5) | pass | they hold what must stay |
| T8, T9 the limit's own work | fail | for a plain reason: today's limit lives in Node's `execFile`, which these two replace |

T1 is the one that fails for the right reason: its message shows the empty listing with no error.

Under Vitest T9 will take 30 seconds to fail on today's code: that is the library's limit for one test
(`packages/library/vitest.config.ts:9`). The longest test on the repaired code takes 4.3 seconds.

### 7.2 The one existing test that changes

`fetch-endings.test.ts:119` says `expect(opts.timeout).toBeLessThanOrEqual(1000)`. It becomes
`expect(opts.timeout).toBeUndefined()`. The rest of that test stays as it is: a malformed listing still ends the capture
after exactly one reading, and exactly 1.5 GB is still allowed (`:121-126`). It needs the real browser (section 10).

Mind this: the checks at `:117-120` stand inside the stand-in, and the driver's own `catch` swallows a check that fails
there and ends the capture as `crashed`. So on the repaired code with the old line, the row "valid" goes red and the row
"malformed" stays green for the wrong reason. Watch the row "valid".

### 7.3 Faults to plant

Each was planted in the block of section 4 and run against the tests above, in plain Node [V]. All 16 were caught. The
reviewers should repeat them under Vitest.

| Planted fault | Caught by |
|---|---|
| `timeout: 900` put back | T1, T2, T3, T4, T5 |
| other options for `ps` | T1 |
| one timer of 900 ms in place of the steps | T2 only |
| no `read()` after a late answer | T1 (its time) |
| a late answer is dropped and asked again | T3, T4, T6 |
| no limit at all | T6, T8, T9 |
| the limit twice as long | T6, T8, T9 |
| an empty listing is ignored | T7 |
| an error is ignored | T6, T7 |
| two bad readings in a row needed | T6, T7 |
| a second `ps` while one still runs | T1, T2, T3, T4, T6 |
| asked again after every answer, not only a late one | T8 |
| the limit's timer not cleared by an answer | T8 |
| the limit's timer not cleared by a stop | T8, T9 |
| no `catch` around the kill | T9 |
| the stop kills before it clears its timers | T9 |

## 8. The end-to-end runs that show the fault gone

Both need the test-only trace (`wip/fr904-bridge-trace`, `1951d7b8` when this was written). Use a throw-away worktree with
the repair and the trace joined. Neither run has been done for this brief.

### 8.1 The sure one: hold the thread on purpose

Two scratch edits, never committed:

1. `e2e/pasted-bridge-trace.mjs:238`, in place of `return Reflect.apply(real, this, passed);`:

   ```js
   const child = Reflect.apply(real, this, passed);
   if (reading.n === 1) setImmediate(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_100));
   return child;
   ```

2. `e2e/fixtures.ts:643`: `if (logs.length)` in place of the longer condition, so that a passing test gives its trace too.

Run it once with `fetch.ts` as it is at `af85a1f8`, once with the repair:

```sh
/home/user/bin/aotest <log> pnpm e2e -- --app-only paste-page.spec.ts -g "short 403" --project chromium \
  --trace off --repeat-each 5
```

A passing test's trace is not on the screen. Playwright's report has it (`reports/playwright-app.json`). This prints
them all [V: tried on the builder's report]:

```sh
node -e 'const walk = o => { if (!o || typeof o !== "object") return;
  if (o.name === "page-trace" && o.body) console.log(Buffer.from(o.body, "base64").toString() + "\n---");
  Object.values(o).forEach(walk); };
  walk(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")));' reports/playwright-app.json
```

- **Which runs count:** those whose trace has `ps-end n=1` before `finishing`. A capture that ends before its first
  reading, or just as it begins, does not count. In the builder's 20 runs on a free computer every capture had a reading.
- **Today's code:** each run that counts must fail with P63, `listing=empty` and `path=memory-check`.
- **With the repair:** all 5 pass. Each run that counts shows `ps-end n=1 result=ok ms=<1100 or more> … whole=yes
  listing=ok held=<about 1100>`, and later `capture-end n=1 end=ok`. That line is the proof: the same late reading, now
  used.

No other time limit of a capture is shorter than 5 seconds (`fetch.ts:11-13`, `proxy.ts:20-26`, `render.ts:5`), so a hold
of 1.1 seconds meets only the guard [V by reading].

### 8.2 The one the fault was found with

No scratch edits. The builder's own command, three times. Each run took 6.4 to 6.6 minutes; the helper stops one after
ten.

```sh
/home/user/bin/aotest <log> taskset -c 0-2 pnpm e2e -- --app-only paste-page.spec.ts -g "short 403" \
  --project chromium --trace off --repeat-each 40
```

Before: 3 of 80 failed. If nothing had changed, 40 clean runs would still come by luck about once in five times, 80 about
once in twenty, 120 about once in a hundred. So 3 × 40 clean runs are needed, and even they prove less than 8.1.

### 8.3 When the trace and the repair are joined

- `e2e/pasted-bridge.test.mjs:970` says "word for word as the driver asks for it", with `timeout: 900` at `:973` and
  `:996`. Bring both copies in line with the new call. The test of a held reading (`:986`) should then expect a whole
  listing that comes late.
- The trace's legend (`e2e/pasted-bridge-trace.mjs:22-26`) explains `listing=empty` by Node throwing the listing away.
  After the repair that can no longer happen in the driver. One sentence there is enough.

## 9. What a person sees, and the question for the owner

1. **When only the app itself was busy.** Today: P63, "The app's browser stopped unexpectedly while opening the page, so
   nothing was saved. Try again; if it happens again, the page may be too heavy for it.", and no page. After: the page is
   saved, with the usual sentences. An existing sentence appears at fewer moments.
2. **When the browser really was above 1.5 GB at such a moment.** Today P63, or nothing at all when the listing was cut.
   After: P52, "The page used more memory than the app allows (1.5 GB), so it was stopped and nothing was saved." That is
   the approved sentence for this case, at a moment where today the wrong one stands. Rare.
3. **When `ps` hangs while the app is busy.** P63 as today, but later, by up to the time the app was busy (0.8 and 1.5 s
   in my runs).

No new or changed words. No new refusal. No changed limit. Nothing changes in the extension, the command-line tool or the
form of the API's answers.

**The owner decides:** yes. R1165 (ruling 1) puts this repair before the owner, because it touches a protective check.

Ready to paste (1 is this brief, 2 is way (a) of section 6, 3 is way (d)):

> When you save a web page by its address, the app opens the page in its own small browser. Once a second a guard checks
> how much memory that browser uses, and stops it above 1.5 GB. If the app itself is busy for about a second just then, it
> throws the guard's answer away unread and tells you: "The app's browser stopped unexpectedly while opening the page, so
> nothing was saved." Nothing had stopped, and a second try works. We saw it in 3 of 80 test runs on a busy computer. In
> the app itself it is probably rarer. May we mend it?
>
> 1. Yes: read the answer even when it comes late. Recommended. The page is then saved and the false message goes. The
>    limit stays 1.5 GB, the check stays once a second, and a check that really fails still ends the saving. No new words.
>    Two rare cases change. If the browser really was above the limit just then, you read the message about memory that
>    the app already has, not the false one. And if the check itself hangs while the app is busy, the saving ends a second
>    or so later than now.
>
> 2. Yes, but in another way: let one failed check pass, and stop only after two in a row. This helps in most cases too.
>    But a browser that uses too much memory could run almost a second longer, and two busy moments in a row would still
>    show the false message.
>
> 3. Leave it as it is. The false message stays possible now and then. A second try works.

## 10. Order of work

Only after the owner's answer and the coordinator's word. Common rules: `docs/handoff/briefs/COMMON.md` on `work`.

1. Own worktree and branch from the current line (`wip/r1165-line`, or what has taken its place).
2. Put in the import and the tests of section 7. Run
   `/home/user/bin/aotest <log> pnpm exec vitest run packages/library/src/capture/page-fetch/fetch-endings.test.ts`.
   Expect the seven failures of 7.1. Keep the log: the message of T1 is the proof.
3. Put in the block of section 4. The same run passes. The group with the real browser is skipped there.
4. The same file with the real browser, before and after the change of `:119` (what to expect: 7.2):

   ```sh
   AO_PAGE_BROWSER_BIN=/opt/pw-browsers/headless_shell_as_downloaded/chrome-headless-shell \
   AO_TEST_PAGE_LOOPBACK=1 AO_TEST_PAGE_NO_SANDBOX=1 \
   /home/user/bin/aotest <log> pnpm exec vitest run packages/library/src/capture/page-fetch/fetch-endings.test.ts
   ```

   Run it on the unchanged code too, to know what fails on this machine anyway. The browser here is older than the pinned
   one, and a version check in `owned-browser.test.ts` fails for that reason alone.
5. Neighbours, one file at a time: `fetch.test.ts`, `fetch-boundary.test.ts`, `owned-browser.test.ts`,
   `browser-death.test.ts` in the same folder; `packages/library/src/capture/page-capture.test.ts`;
   `page-captures.test.ts`, `page-captures-browser.test.ts` and `page-capture-routes.test.ts` in
   `apps/library-service/src`.
6. `pnpm --filter @ao/library run typecheck`, `pnpm -r typecheck` once at the end, `git diff --check`.
7. One commit, for instance `fix(library): a page capture uses a memory reading that comes late (FR-904)`, with the
   session's own trailers. No model names anywhere.
8. The runs of section 8.
9. Two fresh reviews, because it is a protective check, with the faults of 7.3.

**Work in flight.** `fetch.ts` and `fetch-endings.test.ts` are touched by no current branch [V]. FR-980 changes
`owned-browser.ts` and its test, not these two.

## 11. Not part of this repair

- **An older gap that stays.** A `ps` that cannot even be killed (stuck inside the system) never answers. `pending` stays
  set (`fetch.ts:66`), so there is no further reading until the 90 seconds end [V by reading; today the same]. Whether it
  ever happens is not known [I]. One more line would close it: end the capture when a step passes after the kill. The
  coordinator may add it or list it.
- **The same trait of Node in three other places.** They start a program with `timeout` and take "no error" for "a whole
  answer": `packages/library/src/location.ts:186` (5 s; an empty list of disks already counts as "not known", `:227`; a
  cut one could miss a disk), `packages/library/src/import/watch-local.ts:91` (15 s, `:58`; Mac only; a file without a
  line counts as "unknown"), `packages/library/src/capture/disk.ts:38` (a disk's name is left out). They need a hold of
  several seconds. Never seen. One line on the list is enough [V by reading; the effects I]. A fourth,
  `page-fetch/browser.ts:59`, uses only the exit code in the app, so nothing changes there.
- **Loading the page counter earlier.** Not needed. It may still be worth it for the speed of the tests.

## 12. Risks

- **Weakening the guard.** Held off by T4, T6, T7, the pinned test and section 5: the longest blind time is the same. Only
  when `ps` hangs and the service is busy at once does the capture end later than today, inside the same bound.
- **An error that escapes a timer** stops the service. Everything new that can throw is wrapped. T9.
- **A timer left behind.** T8, T9.
- **Tests that depend on time.** The bounds are wide: 1.8 s where 1.1 s is normal; 1.8 and 2.9 s where 0.9 and 1.9 s are
  normal. They held here with a load of 5 on four processors [V: plain Node]. GitHub's machines are not tried.
- **Longer tests.** About 23 seconds more in one file.

## 13. What could not be established

- Nothing here was run under Vitest, typechecked or built. The end-to-end runs of section 8 were not done.
- Nothing was run on a Mac: how much its pipe takes, how many processes it lists, how long the page counter's first load
  takes in the installed app. The repair does not depend on these numbers. How often a person would meet the fault does.
- Whether CI #628 or the case of 14 December took this path. The times fit; no more can be shown.
- How often the service's thread is held for 0.9 s in real use.

## 14. For the records

1. **The rate is 3 of 80, not 3 of 120.** The order for this brief said "3 of 120 runs on three busy processors". R1165 and
   the list entry have it right: 2 of 40 with the trace, 1 of 40 without. The 46 runs on one processor all passed. The
   third sighting **with a trace** came from a scratch copy of the test on one processor [V: the builder's report, logs].
2. **The 0.9 to 1.3 seconds are the test service's, not the app's.** R1165 and the list entry read as if the app's first
   capture after a start held the thread that long. From source, as the tests run it, yes. As shipped, the same step took
   0.14 to 0.15 s here. The fault in the guard is the same. The exposure of a person's first capture is smaller than the
   records say.
3. **On a Mac the fault probably looks different in a trace:** `result=error killed=yes signal=SIGKILL` with a large
   `held`, not `result=ok listing=empty` (section 2.3).

## Corrections from the check

Checked by another reader on 25 December 2026 UTC, read-only, at `af85a1f8`. No tests, builds or typecheck were run. "Run"
means plain Node v22.24.0 outside the repository, with the product's own functions read from the checkout and stand-ins for
`ps`. Marks and H as above.

### C1. In short

- The cause is right and the repair cures it. Both were reproduced [V].
- **One promise is not true for the code as written:** that the browser never goes unmeasured for longer than today
  (sections 4, 5 and 12; R1166 repeats it). It can be up to 2.8 s + H. That is as long as way (a), which section 6 turns
  down for this very reason. C3, points 1 and 2.
- Two things are not said. Every hold during a reading now makes it longer (point 3). A guarantee of Node's own limit is
  lost (point 4).
- Three small changes put this right: C4. Two more tests: C5.
- The question for the owner leaves things out. A better one: C6.
- **Advice: build it in the form of C4, after the owner's yes to C6.** The size is still small.

### C2. What holds

- **Today's behaviour** (2.2, 2.3) [V: Node's `lib/child_process.js`, and runs]. v22.24.0, which the brief read, and
  v22.23.4, which the Mac app ships (`apps/desktop/macos/pins.json`), have the same text there.
- **The long hold belongs to the start from source** (2.4). In plain Node, with the app's memory setting
  (`service.rs:116`), the counter's first load was one hold of 114 to 131 ms [V: run].
- **3 of 80, and 0 of 46** [V: the builder's logs]. Build 30 and `main` do not hold `fetch.ts` [V: git].
- **Where `/bin/ps` cannot be run**, the capture still ends at once, after one reading [V: run].
- **The tests** of section 7, with my own stand-ins for Vitest [V: run]. Today's code: 7 fail, 7 pass, T1 with the message
  given. The brief's code: 14 pass. No busy computer is needed.
- **Only `fetch-endings.test.ts:119` breaks** among today's tests [V: search]. What 7.2 says about the rows "valid" and
  "malformed" is right.
- **A harder try** [V: run]. 250 readings for each form, all times a tenth, and in 7 of 10 readings one to three holds at
  random moments. False ends: today 67, the brief 0, the form of C4 0.

### C3. What is wrong or missing

1. **The longest time is not the same** (section 5, the table). After a late answer the next reading is asked for between
   two beats of the one-second timer. If that reading is slow too, a second falls due while it runs and is skipped. It took
   less than a second itself, so `if (performance.now() - asked >= PS_EVERY_MS) read();` does not ask again. The next
   question waits up to a second more. Run: asked at 1.0, 2.1 and 4.0 s, **2.76 s unmeasured with nothing held in that
   time** [V]. By hand the most is 2.8 s + H. It needs a `ps` that is slow by itself twice in a row, which was never seen.
   But the promise has to be true, and the cure is simple: remember that a second fell due. Same run with it: 1.77 s [V].
2. **"Smaller still" at the end of section 4 is wrong.** Without that line a run gave 2.89 s unmeasured with 0.53 s held.
   Section 5 would allow 2.43 s [V]. Do not take the line out.
3. **H is not the same H.** Today one hold at most makes a reading longer: the one under way when the 900 ms run out. With
   nine steps every hold does, up to nine. A computer that is short of memory stutters, and just then the guard is needed.
   Seconds from the guard's start to the end of the capture, with a `ps` that hangs [V: runs]:

   | The service is held | Today | Nine steps of 100 ms | Three steps of 300 ms |
   |---|---|---|---|
   | not at all | 1.9 | 1.9 | 1.9 |
   | once for 1.1 s | 2.1 | 2.9 | 2.7 |
   | 12 times for 150 ms | 2.1 | 2.7 | 2.2 |
   | 12 times for 300 ms | 2.2 | 4.3 | 2.5 |
   | 9 times for 700 ms | 3.1 | **7.3** | 4.5 |

   So "a second or so later" in the question is too small. I would take three steps. Their price: three long holds in a row
   still end the capture falsely if the listing needs more than three fillings of the pipe [V: run]. On a Mac that would be
   about 1,300 processes [I]. With nine steps it takes nine holds. **This is a judgement.** With 100 ms kept, sections 5
   and 9 must say what it costs.
4. **A guarantee is lost.** At its limit Node also closes the output. So today an answer always comes once `ps` is gone. The
   new limit only kills. If something else keeps the output open, no answer comes. Run, output kept open for 4 s: today the
   capture ends 0.9 s after the question, with the brief 4.0 s after it [V]. `/bin/ps` starts no other program, so this is
   theory [I]. The gap in section 11, a `ps` that cannot be killed, is of the same kind. One line closes both: end the
   capture two steps after the kill. One step, as section 11 has it, is too tight: after a hold it could pass before Node
   has read the end of a complete listing [I]. **A person can see this line** (C6).
5. **Section 5 is too kind to today's code.** Today a cut listing counts as a good reading. In a run a helper process above
   the limit stayed unseen for 4.34 s with 0.6 s held, so for 3.74 s + H. With the repair it was 1.87 s + H [V]. Here the
   repair makes the guard stronger. The owner should know that.
6. **Against way (a)** (section 6). "It throws away a complete answer" weighs little: asking again takes about 25 ms, and
   the new answer is fresher. What counts is the longer time unmeasured, and the false message after two busy moments.
7. **Small points.**
   - Section 2.3, third row: in my run Node named `SIGPIPE`, not `SIGKILL` [V]. The row for T2 in 7.1 has both.
   - Sections 1 and 9: not "the page is saved" but "the saving goes on". It can still end in any usual way.
   - Section 3 (1): the accepted plan is on the branch `work` only (its lines 20 and 268), not at `af85a1f8` [V].
   - Section 8.3: the trace's branch is being changed. In its work folder the two copies now stand at
     `e2e/pasted-bridge.test.mjs:1062` and `:1078`. A third `timeout: 900` at `:182` only tests that a call is passed on.
     It can stay [V].

### C4. The repair in the corrected form

In place of the block in section 4. 50 lines, six more than there. Not typechecked.

<!-- block: product, corrected -->
```ts
const PS_EVERY_MS = 1_000;
const PS_LIMIT_MS = 900;
const PS_STEP_MS = 300;

function watchMemory(pid: number, end: End) {
  let pending: cp.ChildProcess | undefined;
  let limit: NodeJS.Timeout | undefined;
  let due = false;
  let done = false;
  function read() {
    due = true;
    if (pending || done) return;
    due = false;
    let left = PS_LIMIT_MS;
    try {
      // Not execFile's own `timeout` (FR-904): at that limit Node closes the output unread. A ps that had
      // finished while this thread was held then came back empty, or cut short, and without an error.
      const ps = pending = cp.execFile("/bin/ps", ["-A", "-o", "pid=,ppid=,rss="], {
        killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8",
      }, (error, listing) => {
        clearInterval(limit);
        pending = undefined;
        if (done) return;
        try {
          if (error) throw error;
          if (treeBytes(pid, listing) > PAGE_MAX_RSS_BYTES) end("memory");
        } catch { end("crashed"); }
        // A second that fell due while ps ran was skipped, so ask now.
        if (due) read();
      });
      // One hold of this thread costs one step at most. So a ps that only waits for its output to be read keeps
      // the rest of its time, and killing one that has already finished loses nothing it wrote.
      limit = setInterval(() => {
        left -= PS_STEP_MS;
        try {
          if (left === 0) ps.kill("SIGKILL");
          // No answer two steps after that: ps cannot be stopped, or something else keeps its output open.
          if (left === -2 * PS_STEP_MS) end("crashed");
        } catch { end("crashed"); }
      }, PS_STEP_MS);
    } catch { end("crashed"); }
  }
  const timer = setInterval(read, PS_EVERY_MS);
  return () => {
    done = true;
    clearInterval(timer);
    clearInterval(limit);
    pending?.kill("SIGKILL");
  };
}
```

What differs from section 4:

- `due` takes the place of `asked` (points 1 and 2). There are never more readings than seconds.
- Three steps in place of nine (point 3).
- The line with `end("crashed")` inside the limit (point 4).

The longest time, as in section 5:

| Code | Longest time |
|---|---|
| today | 1.9 s + H. For a helper process 3.8 s + H when one listing comes cut. No end before the 90 s if `ps` cannot be killed |
| section 4 | 2.8 s + H, and H counts every hold during a reading. No end before the 90 s if `ps` cannot be killed |
| this form | 1.9 s + H, and H counts every hold during a reading. 2.5 s + H if `ps` cannot be killed |

### C5. Two more tests

They go at the end of the block in section 7, after T9. T1 to T9 stay as they are. The change of `:119` (7.2) stays too.

<!-- block: tests, added -->
```ts
  // T10. A second that falls due while ps runs is not lost, also when it happens twice in a row.
  it("asks at once when a second fell due while ps was running", async () => {
    const { controller, result, ask, answer } = await inFakeTime(() => {});
    await vi.advanceTimersByTimeAsync(1_050); // a second fell due 50 ms ago
    answer(`${PID} 1 1000\n`);
    expect(ask).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(960); // and another 10 ms ago, while the second reading ran
    answer(`${PID} 1 1000\n`);
    expect(ask).toHaveBeenCalledTimes(3);
    controller.abort("stopped");
    expect(await result).toBe("stopped");
    expect(vi.getTimerCount()).toBe(0);
  });

  // T11. Node's own limit closed the output, so an answer always came. The watch now has to end by itself.
  it("ends the capture when no answer comes even after ps was stopped", async () => {
    const { result } = await inFakeTime(() => {});
    await vi.advanceTimersByTimeAsync(1_499);
    expect(await Promise.race([result, "pending"])).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe("crashed");
    expect(vi.getTimerCount()).toBe(0);
  });
```

With the form of C4 all 16 tests pass, in 22 s. T10 and T11 fail with today's code and with the code of section 4 [V: run].
With steps of 100 ms T11 needs 1,099 in place of 1,499.

Ten faults were planted in the form of C4 and run against T2 and T8 to T11. All were caught [V: run].

| Planted fault | Caught by |
|---|---|
| no `read()` for a second that fell due | T10 |
| the flag is never put down | T8 |
| the flag is put up only when nothing runs | T10 |
| no end of its own | T11 |
| its own end already at the kill | T8, T10, T11 |
| its own end one step after the kill | T11 |
| one step of 900 ms | T2, T11 |
| an answer does not clear the limit | T8, T10 |
| asked again after every answer | T8 |
| no kill at the limit | T8, T9 |

### C6. What a person sees, and a better question

The list in section 9 stands, with these changes:

- Its point 1: the saving goes on.
- Its point 2 has two halves. P52 comes in place of P63. **And P52 can now stop a page that today may be saved,** because the
  listing came cut. The brief says it in section 9, but not in the question.
- Its point 3: P63 comes later by up to all the time the app was busy during the check, not by about a second.
- **New, only with the line of C3 point 4:** P63 within about 2.5 s where today the capture goes on without a guard until it
  ends or its 90 s are over. If the owner is not to be asked this, leave out that line, T11 and the third point below.

Also missing in the question: no build has this function yet, the end of the message ("the page may be too heavy for it"),
and that the guard can miss a browser above the limit today. A second try "usually" works.

> When you save a web page by its address, the app opens the page in its own small browser. Once a second a guard asks the
> computer how much memory that browser uses, and ends the saving above 1.5 GB. If the app itself is busy for about a second
> at that moment, the guard throws the answer away unread and takes that for a crash. You then read: "The app's browser
> stopped unexpectedly while opening the page, so nothing was saved. Try again; if it happens again, the page may be too
> heavy for it." In truth nothing had stopped. A second try usually works. We saw it in 3 of 80 test runs on a busy
> computer. In the app itself it should be rarer. No build you have contains this function yet. May we mend it?
>
> 1. **Yes: read the answer even when it comes late.** Recommended. The saving then goes on. The limit stays 1.5 GB, the
>    check stays once a second, and a check that fails still ends the saving. No new words. In three rare cases you would see
>    something else than today:
>    - The browser really was above the limit just then. The saving ends with the message about memory that the app already
>      has. Today you read the false message, or the guard does not notice and the page may be saved.
>    - The check hangs while the app is busy. The saving ends later than today, by up to as long as the app was busy.
>    - The check never answers. The saving ends within about three seconds, with the message above. Today it goes on without
>      a guard, for up to 90 seconds.
>
> 2. **Yes, but in another way:** let one failed check pass, and end the saving only after two in a row. This helps in most
>    cases too. But a browser that uses too much memory could run about a second longer, and two busy moments in a row would
>    still show the false message.
>
> 3. **Leave it as it is.** The false message stays possible now and then, and in rare cases the guard does not notice a
>    browser above the limit.

### C7. What the check could not establish

- Nothing was run under Vitest, typechecked, built or run end to end. By reading, nothing speaks against either block. The
  recipe in 8.1 was only read. Its line numbers fit [V].
- Nothing was run on a Mac.
- How often the service is held for 0.9 s in real use, and whether a real `ps` is ever slow by itself, hangs or cannot be
  stopped.
- The 0.3 s for the largest picture (2.4) was not measured again.

### C8. For the records

1. R1166 says that with this plan "the browser never goes unmeasured for longer than today". That is true for C4, not for
   section 4.
2. R1166 also says that the plan "stays within the question asked". I could not see that question. The three points under
   the first answer in C6 go beyond the false message. I would not count an earlier yes for them [I].
3. The copy on `work` (`docs/handoff/briefs/plans-r1163/FR-904-repair.md`) does not have this section yet.
