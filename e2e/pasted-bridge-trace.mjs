// FR-904: a pasted-page capture that ends as "crashed" can come from eleven places in the driver, and the app
// shows one sentence for all of them. In the end-to-end tests only, this trace says which place it was.
//
// It is part of the test bridge (pasted-bridge.mjs). It is off unless the harness sets AO_TEST_PAGE_TRACE=1
// for the pasted-page service (fixtures.ts), and the harness gives its lines to a failed test.
//
// It watches; it changes nothing. Each hook calls the product's own function once, with the product's own
// arguments, and hands back what that returned or threw. Everything the trace does for itself is inside
// safely(), so a fault in the trace costs a line and never reaches the service. It starts no process. Its
// one timer runs only while a capture runs and does not keep the service alive.
//
// A line holds fixed words, whole numbers and system codes: never a path, an address, a process number,
// a message or page text.
//
// The lines, each starting "[page-trace] at=<ms since the service loaded the trace>":
//   trace-on                      the trace is in place
//   capture-start n launcher      a capture begins; launcher=missing means the page and the clean-up are out of sight
//   proxy-start end [code|name] ms, proxy-close end [code|name]
//   launch-start, launch-end end [code] ms    the browser's start; code is the launcher's own word for a failure
//   browser-spawn, browser-exit code|signal ms    the browser's process, as the service's thread hears of it; ms
//                                             is the time between the two
//   ps-start n, ps-end n result …             one memory reading (/bin/ps), see readingEnded(). A listing
//                                             that comes late, because the service's thread was held, is read whole
//                                             and used: a large ms with a held of about the same is no failure.
//                                             "result=ok listing=empty": /bin/ps ended by itself without an error and
//                                             wrote nothing. "killed=yes" before "finishing": /bin/ps had not ended
//                                             when the driver's own limit was over (900 ms, counted in three steps of
//                                             300 ms; one hold of the thread costs one step at most), and the driver
//                                             stopped it. No ps-end before "finishing": see memory-overdue below
//   page-crash, page-close                    the page's own events
//   finishing                                 the driver has begun to put the capture away. What follows is its
//                                             own doing: it kills its browser and any reading still running
//   work-removal end [code|name] ms           the removal of the run's work folder. Before "finishing" it means the
//                                             launcher put the browser away by itself: after the browser's exit, or
//                                             because it lost the pipe to it or was handed something it would not take
//   finish clean [threw]                      what the launcher's finish() answered
//   capture-end n end [detail|name] [path step] ms held-most
// "held" on a line is the longest the service's thread was held since the last line that gave it, in ms.
//
// For a capture that ended as "crashed", path is the first thing seen before "finishing" (fetch.ts in brackets):
//   memory-check   a memory reading failed, or its listing could not be used (:88), or it could not be started (:102)
//   memory-overdue a memory reading had been open for the driver's limit by the clock, and there was still no answer: a
//                  "ps-start" without a "ps-end" before "finishing". Most likely either none came two steps after the
//                  driver stopped the reading (:99, about 1500 ms after the ps-start), or stopping it threw (:100, from
//                  about 900 ms). The trace sees neither, only how long the reading was open. So two other endings that
//                  fall into such a wait have this name too: an error nobody planned for (:316), and a good capture
//                  that was discarded (:310) because its last reading could not be stopped (:109, noted at :278). And
//                  after a hold of the thread the driver's own count, which is in steps, can be behind the clock: its
//                  limit need not have been over
//   page-crash     the page's process died (:200)
//   page-closed    the page closed (:201, and :214 and :237, which need the same event)
//   browser-exit   the browser's process ended (:205)
//   proxy-start    the proxy could not start (:316)
//   cleanup        nothing before the end, but the clean-up failed. Either the capture was good and was discarded for
//                  it (:310), or an error nobody planned for had already ended the capture (:316). The trace cannot
//                  tell the two apart, so look for such an error as well. A memory-overdue ending with a failed
//                  clean-up is called cleanup too: look for a "ps-start" without a "ps-end" before "finishing"
//   unexpected     none of these. Either an error nobody planned for (:316), or the last memory reading, open for less
//                  than the limit by the clock, could not be stopped (:109, noted at :278) and a good capture was
//                  discarded for it (:310). The second is very unlikely, and possible only where a "ps-start" has no
//                  "ps-end" before "finishing"
//   unsure         the trace could not tell (no launcher link, or two captures at once)
// and step is how far the capture had come: start, proxy, launch, page, or finish for a clean-up that failed
// while the capture was being put away.
import cp from "node:child_process";
import { subscribe } from "node:diagnostics_channel";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { constants } from "node:os";

/** The driver's endings (fetch.ts FetchEnd) and the launcher's failures (browser.ts BrowserStartFailure). */
const FETCH_ENDS = new Set(["private-address", "port", "no-answer", "budget", "memory", "download", "crashed",
  "start-failed", "stopped", "locked", "closed"]);
const START_FAILURES = new Set(["quarantined", "killed", "wrong-arch", "not-executable", "no-answer", "crashed"]);
const ERROR_NAMES = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "EvalError", "URIError",
  "AggregateError", "AbortError", "TimeoutError", "SystemError", "PageFetchEnded", "TargetClosedError"]);
const WORD = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
/** A code of the system's or of Node's: ENOTEMPTY, EAGAIN, E2BIG, ERR_FS_EISDIR. */
const CODE = /^E[A-Z0-9][A-Z0-9_]{1,46}$/;
/** One run's work folder, as work.ts names it: page-work/<service pid>-<uuid>. */
const RUN = "[\\\\/]page-work[\\\\/][1-9]\\d{0,9}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const RUN_FOLDER = new RegExp(RUN + "$");
/** The folder, or an entry right inside it: work.ts takes these one by one before the folder (FR-999). */
const RUN_PART = new RegExp(RUN + "(?:[\\\\/][^\\\\/]+)?$");
const RUN_PROFILE = new RegExp("^--user-data-dir=.*" + RUN + "[\\\\/]profile$");
/** The step of the measure of how long the service's thread was held. */
const STEP_MS = 20;
/** The driver's limit for a memory reading is 900 ms (fetch.ts PS_LIMIT_MS). Its timers may count from a little before the ps-start. */
const OVERDUE_MS = 850;

/** The trace never throws into the service: its own failure costs it a line. */
function safely(work) {
  try {
    return work();
  } catch {
    return undefined;
  }
}

function read(value, key) {
  return safely(() => value[key]);
}

function nameOf(error) {
  const name = read(error, "name");
  return typeof name === "string" && ERROR_NAMES.has(name) ? name : "other";
}

/** A failure by the system's code where it has one, else by the kind of error. */
function failureOf(error) {
  const code = read(error, "code");
  return typeof code === "string" && CODE.test(code) ? [["code", code]] : [["name", nameOf(error)]];
}

function signalOf(signal) {
  if (signal === null || signal === undefined) return "none";
  return typeof signal === "string" && Object.hasOwn(constants.signals, signal) ? signal : "other";
}

/** An exit status, or the code Node puts on a failed start. Node gives null for a helper it had to kill. */
function codeOf(code) {
  if (code === null || code === undefined) return "none";
  if (typeof code === "number") return Number.isInteger(code) && code >= 0 && code <= 255 ? code : "other";
  return typeof code === "string" && CODE.test(code) ? code : "other";
}

/** Keeps what the product or Node may look for on the function: its name, and execFile's promise form. */
function like(real, wrapped) {
  safely(() => {
    for (const key of Reflect.ownKeys(real)) {
      if (key !== "prototype") Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(real, key));
    }
  });
  return wrapped;
}

/**
 * The trace over the parts it is given: `write` takes a finished line, `now` is a clock in milliseconds and
 * `linked` says whether the driver's launcher import goes through the trace.
 */
export function makeTrace({
  write = text => { fs.writeSync(2, text); }, now = () => performance.now(), linked = () => false,
} = {}) {
  const zero = safely(now) ?? 0;
  const whole = ms => Math.max(0, Math.round(ms));
  const since = from => whole(now() - from);

  /** The only way to a line. A value that is not a whole number or one plain word is written as "other". */
  function say(what, fields = []) {
    safely(() => {
      let line = `[page-trace] at=${since(zero)} ${what}`;
      for (const [name, value] of fields) {
        const plain = typeof value === "number" ? Number.isSafeInteger(value) && value >= 0 : typeof value === "string" && WORD.test(value);
        line += ` ${name}=${plain ? value : "other"}`;
      }
      write(line + "\n");
    });
  }

  // How long the service's own thread was held: a timer due every STEP_MS says how late it was let in.
  // (Node's own delay monitor loses a hold that begins just after it is reset.) The timer runs only while
  // a capture runs.
  let timer;
  let last = 0;
  let longest = 0;
  let most = 0;
  const late = at => Math.max(0, at - last - STEP_MS);
  /** The longest hold since the last line that gave one, counting a hold still going on. */
  function held() {
    if (timer === undefined) return [];
    const at = now();
    const hold = Math.max(longest, late(at));
    most = Math.max(most, hold);
    longest = 0;
    last = at;
    return [["held", whole(hold)]];
  }

  // One capture's story. The driver ends a capture as "crashed" from several places; the first thing seen
  // before the capture's own stop is its cause, and whatever comes after the stop follows from it.
  let story;
  let active = 0;
  let mixed = false;
  let captures = 0;
  let readings = 0;
  let browserPid;

  function cause(mine, kind) {
    if (mine && mine === story && !mine.finishing && !mine.cause) mine.cause = { kind, step: mine.step };
  }
  /** A failed clean-up discards the capture at its end. Its step is the one in which it failed. */
  function untidy(mine) {
    if (mine && mine === story && !mine.cleanup) mine.cleanup = mine.finishing ? "finish" : mine.step;
  }
  function step(mine, name) {
    if (mine && mine === story) mine.step = name;
  }

  function answered(reading) {
    if (reading.mine?.reading === reading) reading.mine.reading = undefined;
  }

  /** What the driver's own check of the listing (fetch.ts treeBytes) will make of it. */
  function listingOf(listing) {
    const text = listing.trim();
    if (text === "") return { lines: 0, kind: "empty" };
    const rows = text.split("\n");
    const seen = new Set();
    for (const row of rows) {
      const cells = row.trim().split(/\s+/);
      if (cells.length !== 3 || cells.some(cell => !/^\d+$/.test(cell)) || !cells.map(Number).every(Number.isSafeInteger)) {
        return { lines: rows.length, kind: "malformed" };
      }
      const pid = Number(cells[0]);
      if (seen.has(pid)) return { lines: rows.length, kind: "twice" };
      seen.add(pid);
    }
    return { lines: rows.length, kind: browserPid !== undefined && !seen.has(browserPid) ? "browser-not-listed" : "ok" };
  }

  function readingEnded(reading, error, listing) {
    answered(reading);
    const fields = [["n", reading.n]];
    let failed = Boolean(error);
    if (error) {
      fields.push(["result", "error"], ["killed", read(error, "killed") === true ? "yes" : "no"],
        ["signal", signalOf(read(error, "signal"))], ["code", codeOf(read(error, "code"))]);
    } else {
      fields.push(["result", "ok"]);
    }
    fields.push(["ms", since(reading.from)]);
    if (typeof listing === "string") {
      const { lines, kind } = listingOf(listing);
      fields.push(["size", listing.length], ["lines", lines], ["whole", listing.endsWith("\n") ? "yes" : "no"]);
      if (!error) {
        fields.push(["listing", kind]);
        failed = kind !== "ok";
      }
    } else if (!error) {
      fields.push(["listing", "other"]);
      failed = true;
    }
    say("ps-end", [...fields, ...held()]);
    if (failed) cause(reading.mine, "memory-check");
  }

  /** The driver's memory reading: cp.execFile("/bin/ps", …, callback). Any other call goes straight through. */
  function wrapExecFile(real) {
    return like(real, function execFile(...args) {
      const reading = safely(() => {
        if (args[0] !== "/bin/ps" || typeof args.at(-1) !== "function") return undefined;
        const from = now();
        const n = ++readings;
        say("ps-start", [["n", n], ...held()]);
        const started = { n, from, mine: story };
        if (story) story.reading = started;
        return started;
      });
      if (!reading) return Reflect.apply(real, this, args);
      const answer = args.at(-1);
      const passed = [...args.slice(0, -1), function (...got) {
        safely(() => readingEnded(reading, got[0], got[1]));
        return Reflect.apply(answer, this, got);
      }];
      try {
        return Reflect.apply(real, this, passed);
      } catch (error) {
        safely(() => {
          answered(reading);
          say("ps-end", [["n", reading.n], ["result", "not-started"], ...failureOf(error), ["ms", since(reading.from)]]);
          cause(reading.mine, "memory-check");
        });
        throw error;
      }
    });
  }

  /** The launcher's removal of a run's work folder (work.ts); of an entry in it, only a refusal is told. Any other goes straight through. */
  function wrapRmSync(real) {
    return like(real, function rmSync(...args) {
      const from = safely(() => typeof args[0] === "string" && RUN_PART.test(args[0]) ? now() : undefined);
      if (from === undefined) return Reflect.apply(real, this, args);
      let result;
      try {
        result = Reflect.apply(real, this, args);
      } catch (error) {
        safely(() => {
          untidy(story);
          say("work-removal", [["end", "failed"], ...failureOf(error), ["ms", since(from)]]);
        });
        throw error;
      }
      if (RUN_FOLDER.test(args[0])) safely(() => say("work-removal", [["end", "ok"], ["ms", since(from)]]));
      return result;
    });
  }

  /**
   * For Node's "child_process" channel, which tells of each child before it starts. The page browser is known
   * by the launcher's own switches. No "error" listener is added: a failed start must stay the launcher's.
   */
  function onProcess(message) {
    safely(() => {
      const child = message.process;
      let from;
      let mine;
      child.once("spawn", () => safely(() => {
        const args = child.spawnargs;
        if (!Array.isArray(args) || !args.includes("--remote-debugging-pipe") ||
            !args.some(arg => typeof arg === "string" && RUN_PROFILE.test(arg))) return;
        from = now();
        mine = story;
        browserPid = Number.isSafeInteger(child.pid) ? child.pid : undefined;
        say("browser-spawn");
      }));
      child.once("exit", (code, signal) => safely(() => {
        if (from === undefined) return;
        if (browserPid === child.pid) browserPid = undefined;
        say("browser-exit", [signal === null || signal === undefined ? ["code", codeOf(code)] : ["signal", signalOf(signal)], ["ms", since(from)]]);
        cause(mine, "browser-exit");
      }));
    });
  }

  /** Lets `seen` watch how a promise of the product's ends. The product keeps the promise itself. */
  function watch(promise, seen) {
    return safely(() => {
      promise.then(value => { safely(() => seen(false, value)); }, error => { safely(() => seen(true, error)); });
      return true;
    }) === true;
  }

  /** Around the driver's start of its proxy (pasted-bridge.mjs startFetchProxy). */
  function proxy(start) {
    const mine = story;
    const from = safely(now) ?? 0;
    safely(() => step(mine, "proxy"));
    const failed = error => {
      say("proxy-start", [["end", "failed"], ...failureOf(error), ["ms", since(from)]]);
      cause(mine, "proxy-start");
    };
    let promise;
    try {
      promise = start();
    } catch (error) {
      safely(() => failed(error));
      throw error;
    }
    watch(promise, (threw, value) => {
      if (threw) return failed(value);
      say("proxy-start", [["end", "ok"], ["ms", since(from)]]);
      const close = value.close;
      if (typeof close !== "function") return undefined;
      value.close = function (...args) {
        let result;
        try {
          result = Reflect.apply(close, this, args);
        } catch (error) {
          safely(() => {
            untidy(mine);
            say("proxy-close", [["end", "failed"], ...failureOf(error)]);
          });
          throw error;
        }
        safely(() => say("proxy-close", [["end", "ok"]]));
        return result;
      };
      return undefined;
    });
    return promise;
  }

  /** Around the driver's start of the browser (pasted-bridge-launcher.mjs startOwnedBrowser). */
  function launch(start, options) {
    const mine = story;
    const from = safely(now) ?? 0;
    safely(() => {
      say("launch-start");
      step(mine, "launch");
    });
    // The driver's first act in finishing is to fire this signal, and this listener is on it before the
    // launcher's own: whatever the trace sees after it is the capture being put away.
    safely(() => {
      const finishing = () => safely(() => {
        if (mine) mine.finishing = true;
        say("finishing");
        if (mine?.reading && since(mine.reading.from) >= OVERDUE_MS) mine.overdue = mine.step;
      });
      if (options.stop.aborted) finishing();
      else options.stop.addEventListener("abort", finishing, { once: true });
    });
    const failed = error => {
      const code = read(error, "code");
      say("launch-end", [["end", "failed"], ["code", typeof code === "string" && START_FAILURES.has(code) ? code : "other"],
        ["ms", since(from)], ...held()]);
    };
    let promise;
    try {
      promise = start();
    } catch (error) {
      safely(() => failed(error));
      throw error;
    }
    watch(promise, (threw, value) => {
      if (threw) return failed(value);
      say("launch-end", [["end", "ok"], ["ms", since(from)], ...held()]);
      step(mine, "page");
      // The driver adds its own listeners after this, so each line is written before the driver acts on the event.
      safely(() => value.page.on("crash", () => safely(() => {
        say("page-crash");
        cause(mine, "page-crash");
      })));
      safely(() => value.page.on("close", () => safely(() => {
        say("page-close");
        cause(mine, "page-closed");
      })));
      const finish = value.finish;
      if (typeof finish !== "function") return undefined;
      value.finish = function (...args) {
        let clean;
        try {
          clean = Reflect.apply(finish, this, args);
        } catch (error) {
          safely(() => {
            untidy(mine);
            say("finish", [["clean", "no"], ["threw", nameOf(error)]]);
          });
          throw error;
        }
        safely(() => {
          if (!clean) untidy(mine);
          say("finish", [["clean", clean ? "yes" : "no"]]);
        });
        return clean;
      };
      return undefined;
    });
    return promise;
  }

  /** Where a capture that ended as "crashed" came from. */
  function pathOf(record) {
    if (mixed) return [["path", "unsure"]];
    const told = record.mine;
    // Without the launcher link the page, the clean-up and the capture's own stop are out of sight.
    if (!record.linked) return [["path", "unsure"], ["step", told.step]];
    if (told.cause) return [["path", told.cause.kind], ["step", told.cause.step]];
    if (told.cleanup) return [["path", "cleanup"], ["step", told.cleanup]];
    if (told.overdue) return [["path", "memory-overdue"], ["step", told.overdue]];
    return [["path", "unexpected"], ["step", told.step]];
  }

  function captureEnded(record, fields) {
    try {
      const pending = timer === undefined ? 0 : late(now());
      say("capture-end", [["n", record.n], ...fields(), ["ms", since(record.from)], ["held-most", whole(Math.max(most, pending))]]);
    } finally {
      if (--active === 0) {
        clearInterval(timer);
        timer = undefined;
        story = undefined;
        mixed = false;
      }
    }
  }

  /** Around one whole capture (pasted-bridge-library.mjs fetchPage). */
  function capture(run) {
    const record = safely(() => {
      const from = now();
      const mine = { step: "start", finishing: false, cause: undefined, cleanup: undefined, reading: undefined, overdue: undefined };
      const isLinked = safely(linked) === true;
      if (active === 0) {
        story = mine;
        last = from;
        longest = 0;
        most = 0;
        timer = setInterval(() => safely(() => {
          const at = now();
          longest = Math.max(longest, late(at));
          most = Math.max(most, longest);
          last = at;
        }), STEP_MS);
        timer.unref();
      } else {
        // Two captures at once: these hooks cannot tell whose event is whose.
        mixed = true;
      }
      active++;
      const n = ++captures;
      say("capture-start", [["n", n], ["launcher", isLinked ? "linked" : "missing"]]);
      return { n, from, mine: story, linked: isLinked };
    });
    const ended = (threw, value) => captureEnded(record, () => {
      if (!threw) return [["end", "ok"]];
      if (read(value, "name") !== "PageFetchEnded") return [["end", "threw"], ["name", nameOf(value)]];
      const end = read(value, "end");
      if (typeof end !== "string" || !FETCH_ENDS.has(end)) return [["end", "other"]];
      if (end === "crashed") return [["end", end], ...pathOf(record)];
      if (end !== "start-failed") return [["end", end]];
      const detail = read(value, "detail");
      return [["end", end], ["detail", typeof detail === "string" && START_FAILURES.has(detail) ? detail : "other"]];
    });
    let promise;
    try {
      promise = run();
    } catch (error) {
      if (record) safely(() => ended(true, error));
      throw error;
    }
    if (record && !watch(promise, ended)) safely(() => captureEnded(record, () => [["end", "unseen"]]));
    return promise;
  }

  return { on: true, say, wrapExecFile, wrapRmSync, onProcess, proxy, launch, capture };
}

/** With the trace off the bridge calls the product directly. */
const idle = Object.freeze({ on: false, proxy: start => start(), launch: start => start(), capture: run => run() });

/**
 * The preload's one call. With `on` it puts the trace over the three things the driver reaches through Node:
 * the memory reading, the removal of the work folder and the browser's process. Without it nothing is touched.
 */
export function startTrace({ on, linked }) {
  if (!on) return idle;
  try {
    const trace = makeTrace({ linked });
    safely(() => {
      // work.ts imports rmSync by name: a named import follows the module's object only after this call. The
      // driver calls execFile on the module's object, so that one is put in afterwards and named imports keep
      // Node's own function.
      fs.rmSync = trace.wrapRmSync(fs.rmSync);
      syncBuiltinESMExports();
    });
    safely(() => { cp.execFile = trace.wrapExecFile(cp.execFile); });
    safely(() => subscribe("child_process", trace.onProcess));
    trace.say("trace-on");
    return trace;
  } catch {
    return idle;
  }
}
