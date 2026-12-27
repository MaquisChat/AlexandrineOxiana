// node --test e2e/pasted-bridge.test.mjs
// No browser, service or network. Each test runs in this test file's own process.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";

const origin = "http://127.0.0.1:42231";
const env = { NODE_ENV: "test", AO_TEST_PAGE_PORT: "42231", AO_TEST_PAGE_LOOPBACK: "1" };
Object.assign(process.env, env);
// Only the harness turns the trace on (FR-904). In this process the bridge runs without it.
delete process.env.AO_TEST_PAGE_TRACE;
// Match scripts/dev.mjs: Node preloads the bridge before tsx registers.
const bridge = await import("./pasted-bridge.mjs");
const { register } = await import("tsx/esm/api");
register();

test("preload refuses to start outside the explicit test fixture", async () => {
  for (const change of [
    { NODE_ENV: "production" }, { NODE_ENV: undefined }, { AO_TEST_PAGE_LOOPBACK: undefined },
    ...[undefined, "", "443", "42231.0", "42231\n", "1e4", "0", "-1", "65536"].map(AO_TEST_PAGE_PORT => ({ AO_TEST_PAGE_PORT })),
  ]) {
    const probe = spawnSync(process.execPath, ["--import", "./e2e/pasted-bridge.mjs", "--eval", ""], {
      env: { ...env, ...change }, encoding: "utf8",
    });
    assert.equal(probe.status, 1);
    assert.match(probe.stderr, /Invalid pasted page fixture/);
  }
});

test("the two imports link without registerHooks on earlier Node 22 releases", () => {
  for (const tsxFirst of [false, true]) {
    const probe = spawnSync(process.execPath, ["--input-type=module", "--eval", `
      import assert from "node:assert/strict";
      import Module, { syncBuiltinESMExports } from "node:module";
      Module.registerHooks = undefined;
      syncBuiltinESMExports();

      const registerTsx = async () => { (await import("tsx/esm/api")).register(); };
      if (${tsxFirst}) await registerTsx();
      const bridge = await import("./e2e/pasted-bridge.mjs");
      if (!${tsxFirst}) await registerTsx();
      await import("./packages/library/src/capture/page-fetch/fetch.ts");
      assert.throws(() => bridge.checkFixture("${origin}/article"), /not linked/);
      await import("./apps/library-service/src/routes/page-capture.ts");
      bridge.checkFixture("${origin}/article");
    `], { env, encoding: "utf8" });
    assert.equal(probe.status, 0, probe.stderr);
  }
});

test("the bridge is restricted to the page route and the driver's own proxy import", async () => {
  assert.throws(() => bridge.checkFixture(origin + "/article"), /not linked/);
  await import("../apps/library-service/src/routes/page-capture.ts");
  const fixture = await import("./pasted-bridge-library.mjs");
  const library = await import("../packages/library/src/index.ts");
  assert.notEqual(fixture.fetchPage, library.fetchPage);
  assert.notEqual(fixture.checkBrowserBeforeStart, library.checkBrowserBeforeStart);
  assert.equal(fixture.capturePastedPage, library.capturePastedPage);
  assert.equal(fixture.preflightPastedPage, library.preflightPastedPage);
  assert.equal(fixture.PageFetchEnded, library.PageFetchEnded);
  bridge.checkFixture(origin + "/article");
  // Without the trace (FR-904) the driver keeps its own launcher import.
  assert.equal(bridge.trace.on, false);
  assert.equal(bridge.launcherLinked(), false);
});

test("only the exact article origin is accepted before starting the real driver", async () => {
  await import("../apps/library-service/src/routes/page-capture.ts");
  const fixture = await import("./pasted-bridge-library.mjs");
  for (const url of [
    "https://127.0.0.1:42231/", "http://127.0.0.1:42232/", "http://127.0.0.1/", "http://127.1:42231/",
    "http://localhost:42231/", "http://127.0.0.2:42231/", "http://fixture.invalid:42231/",
    origin + "@fixture.invalid/", "http://name@127.0.0.1:42231/", "invalid",
  ]) {
    await assert.rejects(fixture.fetchPage(url, {}), /Invalid pasted page address/);
  }
});

test("subrequests cannot resolve a host or dial another IP or port, including normal web ports", async () => {
  const { proxyOptions } = bridge;
  const calls = [];
  const options = proxyOptions({ maxRequests: 2000, maxBytes: 123, allowLoopback: true }, (...args) => calls.push(args));
  assert.equal(options.allowLoopback, false);
  assert.deepEqual(options.testOnlyPublicLoopbackPorts, [42231]);
  assert.equal(options.maxRequests, 2000);
  assert.equal(options.maxBytes, 123);
  assert.deepEqual(await options.resolve("fixture.invalid"), []);
  for (const [ip, port] of [["127.0.0.1", 80], ["127.0.0.1", 42232], ["127.0.0.2", 42231], ["::1", 42231], ["192.0.2.1", 443]]) {
    assert.throws(() => options.testOnlyConnect(ip, port), /Outside pasted page fixture/);
  }
  options.testOnlyConnect("127.0.0.1", 42231);
  assert.deepEqual(calls, [[42231, "127.0.0.1"]]);
});

test("ordinary app fixtures keep their launch, even with the page variables in the environment", async () => {
  const { pastedService } = await import("./fixtures.ts");
  assert.deepEqual(pastedService(undefined), {});
  for (const bad of ["42231", NaN, 0, 80, 1.2, 65536]) {
    assert.throws(() => pastedService(bad), /Invalid pasted page port/);
  }
  const active = pastedService(42231);
  assert.deepEqual(active.command, [process.execPath, "--max-old-space-size=512", "--import", new URL("./pasted-bridge.mjs", import.meta.url).href, "scripts/dev.mjs"]);
  assert.equal(active.env.AO_TEST_PAGE_LOOPBACK, "1");
  assert.equal(active.env.AO_TEST_PAGE_PORT, "42231");
  assert.equal(active.env.AO_TEST_PAGE_NO_SANDBOX, process.platform === "linux" ? "1" : undefined);
  assert.equal(active.env.AO_PAGE_BROWSER_BIN, undefined);
  // FR-904: the harness, and nothing else, turns the trace on.
  assert.equal(active.env.AO_TEST_PAGE_TRACE, "1");
});

test("the service uses the runner's browser cache after changing directories", async (t) => {
  const { pastedService } = await import("./fixtures.ts");
  const original = process.env;
  t.after(() => { process.env = original; });
  const base = resolve("runner");
  for (const [cwd, path, expected] of [
    [base, "cache", resolve(base, "cache")],
    [undefined, "cache", resolve("cache")],
    [base, "0", "0"],
    [base, resolve("cache"), resolve("cache")],
    [base, undefined, undefined],
  ]) {
    process.env = { ...original, INIT_CWD: cwd, PLAYWRIGHT_BROWSERS_PATH: path };
    assert.equal(pastedService(42231).env.PLAYWRIGHT_BROWSERS_PATH, expected);
    assert.deepEqual(pastedService(undefined), {});
  }
});

// ---------------------------------------------------------------------------------------------------------------
// FR-904: the trace that says which path ended a capture as "crashed". Test bridge only, no product code.
// ---------------------------------------------------------------------------------------------------------------

/** All a line of the trace may hold: fixed words, whole numbers and system codes. */
const TRACE_LINE = /^\[page-trace\] at=\d+ [a-z]+(?:-[a-z]+)*(?: [a-z]+(?:-[a-z]+)*=(?:\d+|[A-Za-z][A-Za-z0-9_-]{0,47}))*\n$/;
/** Planted in errors, paths, listings, command lines and folder names. None of it may reach a line. */
const PLANTED = ["private-marker", "/home/private", "example.invalid", "secret-token"];
const WORK = "/home/private/config/page-work/4242-0f8fad5b-d9cb-469f-a165-70867728950e";
const BROWSER_ARGS = ["/home/private/chrome-headless-shell", "--headless", "--remote-debugging-pipe", `--user-data-dir=${WORK}/profile`, "about:blank"];
const withoutTime = text => text.replace(/^\[page-trace\] at=\d+ /, "").replace(/\n$/, "");
const fieldOf = (line, name) => Number(new RegExp(` ${name}=(\\d+)(?: |$)`).exec(line)?.[1]);
/** The library's PageFetchEnded as the trace meets it: by name, with its ending and, for a failed start, its detail. */
const ended = (end, detail) => Object.assign(new Error(end), { name: "PageFetchEnded", end, ...(detail ? { detail } : {}) });
const killedReading = () => Object.assign(new Error("Command failed: /bin/ps -A private-marker"),
  { killed: true, signal: "SIGKILL", code: null, cmd: "/bin/ps -A private-marker" });

function checkLines(written) {
  for (const text of written) {
    assert.match(text, TRACE_LINE);
    for (const planted of PLANTED) assert.equal(text.toLowerCase().includes(planted), false, text);
  }
}

/** A trace that keeps its lines, with a clock the test moves (`now: undefined` gives the real clock). */
async function tracing(options = {}) {
  const { makeTrace } = await import("./pasted-bridge-trace.mjs");
  const clock = { t: 5000 };
  const written = [];
  const trace = makeTrace({ now: () => clock.t, linked: () => true, write: text => written.push(text), ...options });
  /** The lines so far without their time, each checked against the rule above. */
  const said = () => {
    checkLines(written);
    return written.map(withoutTime);
  };
  return { trace, clock, said };
}

test("a memory reading says how it ended and how long it took, and the product's own call is untouched", async () => {
  const { trace, clock, said } = await tracing();
  const calls = [];
  const child = { kill() {} };
  const custom = () => {};
  const real = function (...args) {
    calls.push({ self: this, args });
    return child;
  };
  real[Symbol.for("nodejs.util.promisify.custom")] = custom;
  const execFile = trace.wrapExecFile(real);
  assert.equal(execFile[Symbol.for("nodejs.util.promisify.custom")], custom);
  const args = ["-A", "-o", "pid=,ppid=,rss="];
  const options = { killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8" };
  const self = {};
  const answers = [];
  const answered = function (...got) {
    answers.push({ self: this, got });
    return "the product's own answer";
  };
  /** One reading: the product gets the real child back, and its callback gets exactly what Node gave. */
  function reading(error, listing, ms) {
    assert.equal(execFile.call(self, "/bin/ps", args, options, answered), child);
    const call = calls.at(-1);
    assert.equal(call.self, self);
    assert.equal(call.args.length, 4);
    assert.equal(call.args[0], "/bin/ps");
    assert.equal(call.args[1], args);
    assert.equal(call.args[2], options);
    clock.t += ms;
    const receiver = {};
    assert.equal(call.args[3].call(receiver, error, listing, ""), "the product's own answer");
    assert.equal(answers.at(-1).self, receiver);
    assert.equal(answers.at(-1).got.length, 3);
    assert.equal(answers.at(-1).got[0], error);
    assert.equal(answers.at(-1).got[1], listing);
    return listing.length;
  }

  const whole = reading(null, "    1     0  9000\n 4242     1 52000\n 4250  4242 81000\n", 119);
  reading(killedReading(), "", 903);
  reading(Object.assign(new Error("Command failed: /bin/ps"), { killed: false, signal: null, code: 1 }), "", 15);
  reading(Object.assign(new Error("spawn /bin/ps EAGAIN"), { code: "EAGAIN", errno: -11, syscall: "spawn /bin/ps", path: "/bin/ps" }), "", 1);
  reading(null, "", 951);
  const cut = reading(null, "    1     0  9000\n 4242     1 52", 951);
  reading(null, " 4242 1 x\n", 20);
  reading(null, " 7 1 100\n 7 1 100\n", 20);
  // Once the trace has seen the browser start, it knows which process the listing must hold.
  const browser = Object.assign(new EventEmitter(), { spawnargs: BROWSER_ARGS, pid: 4242 });
  trace.onProcess({ process: browser });
  browser.emit("spawn");
  reading(null, " 7 1 100\n", 20);
  reading(null, " 4242 1 100\n", 20);
  // A reading that could not even start: the same error comes out.
  const refused = Object.assign(new Error("spawn /bin/ps ENOMEM private-marker"), { code: "ENOMEM" });
  const failing = trace.wrapExecFile(() => {
    throw refused;
  });
  assert.throws(() => failing("/bin/ps", args, options, answered), error => error === refused);
  // Anything that is not a reading goes straight through: the caller's own callback, and no line.
  assert.equal(execFile.call(self, "/usr/bin/xattr", args, options, answered), child);
  assert.equal(calls.at(-1).args[3], answered);
  assert.equal(execFile.call(self, "/bin/ps", args, options), child);
  assert.deepEqual(calls.at(-1).args, ["/bin/ps", args, options]);

  assert.deepEqual(said(), [
    "ps-start n=1", `ps-end n=1 result=ok ms=119 size=${whole} lines=3 whole=yes listing=ok`,
    "ps-start n=2", "ps-end n=2 result=error killed=yes signal=SIGKILL code=none ms=903 size=0 lines=0 whole=no",
    "ps-start n=3", "ps-end n=3 result=error killed=no signal=none code=1 ms=15 size=0 lines=0 whole=no",
    "ps-start n=4", "ps-end n=4 result=error killed=no signal=none code=EAGAIN ms=1 size=0 lines=0 whole=no",
    "ps-start n=5", "ps-end n=5 result=ok ms=951 size=0 lines=0 whole=no listing=empty",
    "ps-start n=6", `ps-end n=6 result=ok ms=951 size=${cut} lines=2 whole=no listing=ok`,
    "ps-start n=7", "ps-end n=7 result=ok ms=20 size=10 lines=1 whole=yes listing=malformed",
    "ps-start n=8", "ps-end n=8 result=ok ms=20 size=18 lines=2 whole=yes listing=twice",
    "browser-spawn",
    "ps-start n=9", "ps-end n=9 result=ok ms=20 size=9 lines=1 whole=yes listing=browser-not-listed",
    "ps-start n=10", "ps-end n=10 result=ok ms=20 size=12 lines=1 whole=yes listing=ok",
    "ps-start n=11", "ps-end n=11 result=not-started code=ENOMEM ms=0",
  ]);
});

test("the browser's exit says its signal or its exit code", async () => {
  const { trace, clock, said } = await tracing();
  function started(args) {
    const child = Object.assign(new EventEmitter(), { spawnargs: args, pid: 4242 });
    trace.onProcess({ process: child });
    return child;
  }
  const killed = started(BROWSER_ARGS);
  killed.emit("spawn");
  clock.t += 1239;
  killed.emit("exit", null, "SIGKILL");
  const left = started(BROWSER_ARGS);
  left.emit("spawn");
  clock.t += 7;
  left.emit("exit", 3, null);
  // Not the page browser: the memory reading itself, a helper, or a browser that never started.
  const reading = started(["/bin/ps", "-A", "-o", "pid=,ppid=,rss="]);
  reading.emit("spawn");
  reading.emit("exit", 0, null);
  const helper = started(["/home/private/node", "--user-data-dir=/home/private", "private-marker"]);
  helper.emit("spawn");
  helper.emit("exit", null, "SIGTERM");
  started(BROWSER_ARGS).emit("exit", 1, null);
  assert.deepEqual(said(), ["browser-spawn", "browser-exit signal=SIGKILL ms=1239", "browser-spawn", "browser-exit code=3 ms=7"]);
  // A failed start is told by an "error" event. With a listener of the trace's it would no longer stop anything.
  for (const child of [killed, left, reading, helper]) assert.equal(child.listenerCount("error"), 0);
});

test("a failed removal of the work folder says the system's code, and the same error comes out", async () => {
  const { trace, clock, said } = await tracing();
  const calls = [];
  let outcome = () => undefined;
  const rmSync = trace.wrapRmSync(function (...args) {
    calls.push({ self: this, args });
    clock.t += 3;
    return outcome();
  });
  const options = { recursive: true };
  const self = {};
  assert.equal(rmSync.call(self, WORK, options), undefined);
  const refused = Object.assign(new Error(`ENOTEMPTY: directory not empty, rmdir '${WORK}/profile'`),
    { code: "ENOTEMPTY", errno: -39, syscall: "rmdir", path: `${WORK}/profile` });
  outcome = () => {
    throw refused;
  };
  assert.throws(() => rmSync.call(self, WORK, options), error => error === refused);
  // work.ts takes the folder's entries one by one first: a refusal there is the removal's failure too.
  assert.throws(() => rmSync.call(self, `${WORK}/profile`, options), error => error === refused);
  assert.throws(() => rmSync.call(self, `${WORK}/profile/Default`, options), error => error === refused);
  // Any other removal is not the trace's business: no line, the same arguments, the same answer.
  outcome = () => "kept";
  const other = Buffer.from(WORK);
  assert.equal(rmSync.call(self, "/home/private/config/page-work", options), "kept");
  assert.equal(rmSync.call(self, `${WORK}/profile`, options), "kept");
  assert.equal(rmSync.call(self, other), "kept");
  assert.deepEqual(said(), ["work-removal end=ok ms=3", "work-removal end=failed code=ENOTEMPTY ms=3", "work-removal end=failed code=ENOTEMPTY ms=3"]);
  assert.equal(calls.every(call => call.self === self), true);
  assert.deepEqual(calls.map(call => call.args), [
    [WORK, options], [WORK, options], [`${WORK}/profile`, options], [`${WORK}/profile/Default`, options], ["/home/private/config/page-work", options], [`${WORK}/profile`, options], [other],
  ]);
});

test("a failed start or close of the proxy is said, and the proxy's own promise and errors pass through", async () => {
  const { trace, clock, said } = await tracing();
  const inUse = Object.assign(new Error("listen EADDRINUSE: address already in use 127.0.0.1:42231 private-marker"), { code: "EADDRINUSE" });
  const failing = Promise.reject(inUse);
  assert.equal(trace.proxy(() => failing), failing);
  await assert.rejects(failing, error => error === inUse);

  const proxy = { server: "http://127.0.0.1:42231", username: "secret-token", password: "secret-token", close: () => "closed" };
  const starting = Promise.resolve(proxy);
  assert.equal(trace.proxy(() => {
    clock.t += 4;
    return starting;
  }), starting);
  assert.equal(await starting, proxy);
  assert.equal(proxy.close(), "closed");

  const broken = new Error("private-marker");
  const stuck = { close() { throw broken; } };
  await trace.proxy(() => Promise.resolve(stuck));
  assert.throws(() => stuck.close(), error => error === broken);
  // A start that throws at once, before there is a promise.
  assert.throws(() => trace.proxy(() => {
    throw broken;
  }), error => error === broken);
  assert.deepEqual(said(), [
    "proxy-start end=failed code=EADDRINUSE ms=0",
    "proxy-start end=ok ms=4",
    "proxy-close end=ok",
    "proxy-start end=ok ms=0",
    "proxy-close end=failed name=Error",
    "proxy-start end=failed name=Error ms=0",
  ]);
});

test("the page's crash and close events and what finish() returned are said, before the product hears of them", async () => {
  const { trace, clock, said } = await tracing();
  const page = new EventEmitter();
  let clean = false;
  const browser = { page, pid: 4242, version: "1", finish: () => clean };
  const stop = new AbortController();
  const starting = Promise.resolve(browser);
  assert.equal(trace.launch(() => {
    clock.t += 444;
    return starting;
  }, { stop: stop.signal }), starting);
  assert.equal(await starting, browser);
  // fetch.ts adds its own listeners after the launcher has answered: the trace's line is written first.
  const heard = [];
  page.on("crash", () => heard.push(said().at(-1)));
  page.on("close", () => heard.push(said().at(-1)));
  page.emit("crash");
  page.emit("close");
  assert.deepEqual(heard, ["page-crash", "page-close"]);
  assert.equal(browser.finish(), false);
  clean = true;
  assert.equal(browser.finish(), true);
  const broken = new Error("private-marker");
  const thrower = { page: new EventEmitter(), finish() { throw broken; } };
  await trace.launch(() => Promise.resolve(thrower), { stop: stop.signal });
  assert.throws(() => thrower.finish(), error => error === broken);
  stop.abort();

  // A launcher that fails: its own error comes out, and only its fixed word is said.
  const refused = Object.assign(new Error("killed"), { code: "killed" });
  const failing = Promise.reject(refused);
  assert.equal(trace.launch(() => failing, { stop: new AbortController().signal }), failing);
  await assert.rejects(failing, error => error === refused);
  assert.throws(() => trace.launch(() => {
    throw broken;
  }, {}), error => error === broken);
  assert.deepEqual(said(), [
    "launch-start", "launch-end end=ok ms=444", "page-crash", "page-close", "finish clean=no", "finish clean=yes",
    "launch-start", "launch-end end=ok ms=0", "finish clean=no threw=Error",
    "finishing", "finishing",
    "launch-start", "launch-end end=failed code=killed ms=0",
    "launch-start", "launch-end end=failed code=other ms=0",
  ]);
});

test("a line says how long the service's own thread was held", async () => {
  const { trace, said } = await tracing({ now: undefined });
  let answer;
  const execFile = trace.wrapExecFile((file, args, options, callback) => {
    answer = callback;
    return {};
  });
  let finish;
  const running = trace.capture(() => new Promise(resolve => {
    finish = resolve;
  }));
  await new Promise(resolve => setTimeout(resolve, 50));
  execFile("/bin/ps", [], {}, () => {});
  const from = performance.now();
  while (performance.now() - from < 300) { /* hold this thread, as a busy service would */ }
  answer(null, "");
  finish({});
  await running;
  const lines = said();
  assert.match(lines[1], /^ps-start n=1 held=\d+$/);
  assert.match(lines[2], /^ps-end n=1 result=ok ms=\d+ size=0 lines=0 whole=no listing=empty held=\d+$/);
  assert.match(lines[3], /^capture-end n=1 end=ok ms=\d+ held-most=\d+$/);
  // The hold is said to within the 20 ms step of the measure.
  assert.ok(fieldOf(lines[2], "held") >= 250 && fieldOf(lines[2], "ms") >= 300, lines[2]);
  assert.ok(fieldOf(lines[3], "held-most") >= fieldOf(lines[2], "held"), lines[3]);
  // Outside a capture nothing is measured.
  execFile("/bin/ps", [], {}, () => {});
  answer(null, "");
  assert.equal(said()[4], "ps-start n=2");
  assert.match(said()[5], /^ps-end n=2 result=ok ms=\d+ size=0 lines=0 whole=no listing=empty$/);
  assert.equal(said().length, 6);
});

test("a hold is told once, the next capture starts from nothing, and the measure's timer ends with its capture", async () => {
  const clock = { t: 5000 };
  let looks = 0;
  const { trace, said } = await tracing({ now: () => {
    looks++;
    return clock.t;
  } });
  const execFile = trace.wrapExecFile((file, args, options, callback) => {
    callback(null, " 1 0 100\n", "");
    return {};
  });
  let finish;
  const opens = () => trace.capture(() => new Promise(resolve => {
    finish = resolve;
  }));
  /** Long enough for the measure's own timer to come, which is due every 20 ms. */
  const pause = () => new Promise(resolve => setTimeout(resolve, 100));
  /** The timers that keep a process from ending by itself. */
  const keeping = () => process.getActiveResourcesInfo().filter(kind => kind === "Timeout").length;

  const before = keeping();
  const first = opens();
  const during = keeping();
  // Held for 300 ms beyond the step and let in again, then one reading, then a shorter hold that no line tells.
  clock.t += 320;
  await pause();
  execFile("/bin/ps", [], {}, () => {});
  clock.t += 120;
  await pause();
  finish({});
  await first;
  assert.equal(during, before, "the measure's timer would keep the service from ending by itself");
  // Between two captures nobody looks at the clock.
  const seen = looks;
  clock.t += 10_000;
  await pause();
  assert.equal(looks, seen, "the measure's timer is still running after its capture");

  const second = opens();
  execFile("/bin/ps", [], {}, () => {});
  finish({});
  await second;
  assert.deepEqual(said(), [
    "capture-start n=1 launcher=linked",
    "ps-start n=1 held=300",
    "ps-end n=1 result=ok ms=0 size=9 lines=1 whole=yes listing=ok held=0",
    "capture-end n=1 end=ok ms=440 held-most=300",
    "capture-start n=2 launcher=linked",
    "ps-start n=2 held=0",
    "ps-end n=2 result=ok ms=0 size=9 lines=1 whole=yes listing=ok held=0",
    "capture-end n=2 end=ok ms=0 held-most=0",
  ]);
});

test("time that passes on time is no hold, and a hold counts once whoever sees it first: a line, the timer alone, or the capture's end", async () => {
  const { trace, clock, said } = await tracing();
  const execFile = trace.wrapExecFile((file, args, options, callback) => {
    callback(null, " 1 0 100\n", "");
    return {};
  });
  let finish;
  const opens = () => trace.capture(() => new Promise(resolve => {
    finish = resolve;
  }));
  /** Long enough for the measure's own timer to come, which is due every 20 ms. */
  const pause = () => new Promise(resolve => setTimeout(resolve, 100));

  const first = opens();
  // Time that passes while the timer is let in when it is due is no hold, however much of it passes.
  clock.t += 20;
  await pause();
  clock.t += 20;
  await pause();
  execFile("/bin/ps", [], {}, () => {});
  // Held for 300 ms beyond the step, and a reading in the same turn of the thread: the timer has not been let in yet, so
  // the line that starts the reading is the first to see the hold. The line that ends the reading must not tell it
  // again, and neither must the next reading, once the timer has come. The capture's last line counts it.
  clock.t += 320;
  execFile("/bin/ps", [], {}, () => {});
  await pause();
  execFile("/bin/ps", [], {}, () => {});
  finish({});
  await first;

  // A hold that no line tells: the timer alone sees it, and the capture's last line still counts it.
  const second = opens();
  clock.t += 520;
  await pause();
  finish({});
  await second;

  // A hold still going on when the capture ends, in the same turn: no timer came and no line told it.
  const third = opens();
  clock.t += 720;
  finish({});
  await third;

  assert.deepEqual(said(), [
    "capture-start n=1 launcher=linked",
    "ps-start n=1 held=0",
    "ps-end n=1 result=ok ms=0 size=9 lines=1 whole=yes listing=ok held=0",
    "ps-start n=2 held=300",
    "ps-end n=2 result=ok ms=0 size=9 lines=1 whole=yes listing=ok held=0",
    "ps-start n=3 held=0",
    "ps-end n=3 result=ok ms=0 size=9 lines=1 whole=yes listing=ok held=0",
    "capture-end n=1 end=ok ms=360 held-most=300",
    "capture-start n=2 launcher=linked",
    "capture-end n=2 end=ok ms=520 held-most=500",
    "capture-start n=3 launcher=linked",
    "capture-end n=3 end=ok ms=720 held-most=700",
  ]);
});

/** One capture, played to the trace in the order in which the product's own calls and events come. */
async function capture(options) {
  const { trace, clock, said } = await tracing(options);
  const page = new EventEmitter();
  const child = Object.assign(new EventEmitter(), { spawnargs: BROWSER_ARGS, pid: 4242 });
  const stop = new AbortController();
  let closing;
  const proxy = { close() { if (closing) throw closing; } };
  let clean = true;
  const browser = { page, finish: () => clean };
  let removing;
  const rmSync = trace.wrapRmSync(() => {
    if (removing) throw removing;
  });
  let answer;
  let refusing;
  const execFile = trace.wrapExecFile((file, args, options, callback) => {
    if (refusing) throw refusing;
    answer = callback;
    return {};
  });
  let settle;
  const running = trace.capture(() => new Promise((resolve, reject) => {
    settle = { resolve, reject };
  }));
  let launched;
  let launching;
  return {
    said,
    passes(ms) { clock.t += ms; },
    proxyStarts: () => trace.proxy(() => Promise.resolve(proxy)),
    proxyFails: () => trace.proxy(() => Promise.reject(Object.assign(new Error("listen private-marker"), { code: "EADDRINUSE" }))).catch(() => {}),
    spawns() {
      launching = trace.launch(() => new Promise(resolve => {
        launched = resolve;
      }), { stop: stop.signal });
      trace.onProcess({ process: child });
      child.emit("spawn");
    },
    launches() {
      launched(browser);
      return launching;
    },
    startsReading: () => execFile("/bin/ps", [], {}, () => {}),
    answers: () => answer(null, " 4242 1 100\n", ""),
    reads(error, listing = " 4242 1 100\n") {
      execFile("/bin/ps", [], {}, () => {});
      answer(error, listing, "");
    },
    cannotRead(error) {
      refusing = error;
      try {
        execFile("/bin/ps", [], {}, () => {});
      } catch {
        // fetch.ts ends the capture for it.
      }
    },
    crashes: () => page.emit("crash"),
    closes: () => page.emit("close"),
    exits: (code, signal) => child.emit("exit", code, signal),
    /** fetch.ts finish(): its own stop signal fires first, then the launcher and the proxy are closed. */
    stops: () => stop.abort(),
    removes(error) {
      removing = error;
      try {
        rmSync(WORK, { recursive: true });
      } catch {
        // The launcher keeps the failure to itself; finish() answers false.
      }
    },
    finishes(value = true) {
      clean = value;
      browser.finish();
    },
    closesProxy(error) {
      closing = error;
      try {
        proxy.close();
      } catch {
        // fetch.ts keeps the failure to itself; the capture is discarded at its end.
      }
    },
    async ends(end, detail) {
      if (end) settle.reject(end instanceof Error ? end : ended(end, detail));
      else settle.resolve({});
      await running.catch(() => {});
      return said().findLast(line => line.startsWith("capture-end"));
    },
  };
}

test("the capture's last line names the path that ended it as crashed", async () => {
  const opened = async () => {
    const stage = await capture();
    await stage.proxyStarts();
    stage.spawns();
    await stage.launches();
    return stage;
  };
  const closed = stage => {
    stage.stops();
    stage.finishes();
    stage.closesProxy();
    return stage.ends("crashed");
  };
  const paths = {
    "a reading that the driver had to stop": async () => {
      const stage = await opened();
      stage.reads(killedReading());
      return ["memory-check", "page", await closed(stage)];
    },
    "a reading with no error and an empty listing": async () => {
      const stage = await opened();
      stage.reads(null, "");
      return ["memory-check", "page", await closed(stage)];
    },
    // The driver's own check of a listing (fetch.ts treeBytes) throws for each of the next four, and the driver ends the
    // capture for it just as it does for a reading that failed. (The driver asks for text, so the real reading never
    // gives the fourth.)
    "a reading whose listing does not hold the browser": async () => {
      const stage = await opened();
      stage.reads(null, " 7 1 100\n");
      return ["memory-check", "page", await closed(stage)];
    },
    "a reading whose listing holds a process twice": async () => {
      const stage = await opened();
      stage.reads(null, " 4242 1 100\n 4242 1 100\n");
      return ["memory-check", "page", await closed(stage)];
    },
    "a reading whose listing has a row that is not three numbers": async () => {
      const stage = await opened();
      stage.reads(null, " 4242 1 x\n");
      return ["memory-check", "page", await closed(stage)];
    },
    "a reading whose listing is not text": async () => {
      const stage = await opened();
      stage.reads(null, Buffer.from(" 4242 1 100\n"));
      return ["memory-check", "page", await closed(stage)];
    },
    "a reading that could not even be started": async () => {
      const stage = await opened();
      stage.cannotRead(Object.assign(new Error("spawn /bin/ps EAGAIN private-marker"), { code: "EAGAIN" }));
      return ["memory-check", "page", await closed(stage)];
    },
    "a reading that failed while the browser was still starting": async () => {
      const stage = await capture();
      await stage.proxyStarts();
      stage.spawns();
      stage.reads(killedReading());
      stage.stops();
      return ["memory-check", "launch", await stage.ends("crashed")];
    },
    "the page's own process died": async () => {
      const stage = await opened();
      stage.crashes();
      return ["page-crash", "page", await closed(stage)];
    },
    "the page closed": async () => {
      const stage = await opened();
      stage.closes();
      return ["page-closed", "page", await closed(stage)];
    },
    "the browser's process ended, and the page closed after it": async () => {
      const stage = await opened();
      stage.exits(null, "SIGKILL");
      stage.closes();
      return ["browser-exit", "page", await closed(stage)];
    },
    "a good capture whose work folder could not be removed": async () => {
      const stage = await opened();
      stage.reads(null);
      stage.stops();
      stage.removes(Object.assign(new Error(`ENOTEMPTY: directory not empty, rmdir '${WORK}'`), { code: "ENOTEMPTY", path: WORK }));
      stage.finishes(false);
      stage.closesProxy();
      return ["cleanup", "finish", await stage.ends("crashed")];
    },
    // The driver ends this one at the error itself, but the hooks see only the failed removal (the trace's legend says so).
    "an error nobody planned for, and then a work folder that could not be removed": async () => {
      const stage = await opened();
      stage.stops();
      stage.removes(Object.assign(new Error(`ENOTEMPTY: directory not empty, rmdir '${WORK}'`), { code: "ENOTEMPTY", path: WORK }));
      stage.finishes(false);
      stage.closesProxy();
      return ["cleanup", "finish", await stage.ends("crashed")];
    },
    "a good capture whose launcher could not tidy up": async () => {
      const stage = await opened();
      stage.stops();
      stage.finishes(false);
      stage.closesProxy();
      return ["cleanup", "finish", await stage.ends("crashed")];
    },
    "a good capture whose proxy could not be closed": async () => {
      const stage = await opened();
      stage.stops();
      stage.finishes();
      stage.closesProxy(new Error("private-marker"));
      return ["cleanup", "finish", await stage.ends("crashed")];
    },
    "a proxy that could not be closed in the middle of the capture": async () => {
      const stage = await opened();
      stage.closesProxy(new Error("private-marker"));
      return ["cleanup", "page", await closed(stage)];
    },
    "an error nobody planned for while the page was open": async () => {
      const stage = await opened();
      stage.reads(null);
      return ["unexpected", "page", await closed(stage)];
    },
    // The driver's kill of the reading threw, so it discards the capture. No hook sees that (the trace's legend says so).
    "a good capture whose last reading could not be stopped": async () => {
      const stage = await opened();
      stage.startsReading();
      return ["unexpected", "page", await closed(stage)];
    },
    "a proxy that could not start": async () => {
      const stage = await capture();
      await stage.proxyFails();
      return ["proxy-start", "proxy", await stage.ends("crashed")];
    },
    "an error nobody planned for before the browser was asked for": async () => {
      const stage = await capture();
      await stage.proxyStarts();
      return ["unexpected", "proxy", await stage.ends("crashed")];
    },
    "what follows the capture's own stop is not its cause": async () => {
      const stage = await opened();
      stage.stops();
      stage.closes();
      stage.exits(null, "SIGKILL");
      stage.reads(killedReading());
      stage.finishes();
      stage.closesProxy();
      return ["unexpected", "page", await stage.ends("crashed")];
    },
    "the first of several": async () => {
      const stage = await opened();
      stage.crashes();
      stage.closes();
      stage.exits(null, "SIGKILL");
      stage.reads(killedReading());
      stage.stops();
      stage.finishes(false);
      return ["page-crash", "page", await stage.ends("crashed")];
    },
  };
  for (const [name, play] of Object.entries(paths)) {
    const [path, step, line] = await play();
    assert.equal(line, `capture-end n=1 end=crashed path=${path} step=${step} ms=0 held-most=0`, name);
  }

  // Any other ending carries no path. A failed start carries the launcher's own word.
  const other = async (end, detail) => {
    const stage = await opened();
    stage.reads(null);
    stage.stops();
    stage.finishes();
    stage.closesProxy();
    return stage.ends(end, detail);
  };
  assert.equal(await other(), "capture-end n=1 end=ok ms=0 held-most=0");
  assert.equal(await other("stopped"), "capture-end n=1 end=stopped ms=0 held-most=0");
  assert.equal(await other("memory"), "capture-end n=1 end=memory ms=0 held-most=0");
  assert.equal(await other("start-failed", "killed"), "capture-end n=1 end=start-failed detail=killed ms=0 held-most=0");
  assert.equal(await other(new TypeError("private-marker")), "capture-end n=1 end=threw name=TypeError ms=0 held-most=0");

  // Without the launcher link the page and the clean-up are out of sight: the trace does not guess.
  const unlinked = await capture({ linked: () => false });
  await unlinked.proxyStarts();
  assert.equal(await unlinked.ends("crashed"), "capture-end n=1 end=crashed path=unsure step=proxy ms=0 held-most=0");
  assert.equal(unlinked.said()[0], "capture-start n=1 launcher=missing");
  // Two captures at once cannot be told apart by these hooks: neither is given a path.
  const { trace, said } = await tracing();
  const fail = [];
  const both = [0, 1].map(() => trace.capture(() => new Promise((resolve, reject) => fail.push(reject))));
  for (const reject of fail) reject(ended("crashed"));
  await Promise.allSettled(both);
  assert.deepEqual(said(), [
    "capture-start n=1 launcher=linked", "capture-start n=2 launcher=linked",
    "capture-end n=1 end=crashed path=unsure ms=0 held-most=0", "capture-end n=2 end=crashed path=unsure ms=0 held-most=0",
  ]);
  // Once both have ended, the next capture is alone again and is given its path.
  await trace.capture(() => Promise.reject(ended("crashed"))).catch(() => {});
  assert.deepEqual(said().slice(4), [
    "capture-start n=3 launcher=linked", "capture-end n=3 end=crashed path=unexpected step=start ms=0 held-most=0",
  ]);
});

test("a reading still without an answer when the driver's limit for it is over is named, unless something seen explains the ending", async () => {
  const play = async (work, end = "crashed") => {
    const stage = await capture();
    await stage.proxyStarts();
    stage.spawns();
    await stage.launches();
    stage.startsReading();
    await work(stage);
    stage.closesProxy();
    return (await stage.ends(end)).replace(/ ms=.*$/, "");
  };
  const waits = (ms, clean = true) => stage => {
    stage.passes(ms);
    stage.stops();
    stage.finishes(clean);
  };
  // No answer two steps after the driver stopped it, and a stop at the limit that threw.
  assert.equal(await play(waits(1500)), "capture-end n=1 end=crashed path=memory-overdue step=page");
  assert.equal(await play(waits(900)), "capture-end n=1 end=crashed path=memory-overdue step=page");
  // Within its limit an open reading says nothing, and neither does one that was answered late or after the end.
  assert.equal(await play(waits(600)), "capture-end n=1 end=crashed path=unexpected step=page");
  assert.equal(await play(waits(800)), "capture-end n=1 end=crashed path=unexpected step=page");
  assert.equal(await play(stage => {
    stage.passes(1100);
    stage.answers();
    waits(1000)(stage);
  }), "capture-end n=1 end=crashed path=unexpected step=page");
  // The time counts from the open reading's own start, not from an earlier reading's or the capture's.
  assert.equal(await play(stage => {
    stage.passes(700);
    stage.answers();
    stage.passes(300);
    stage.startsReading();
    waits(600)(stage);
  }), "capture-end n=1 end=crashed path=unexpected step=page");
  // Every reading of a capture is watched, not only its first.
  assert.equal(await play(stage => {
    stage.passes(700);
    stage.answers();
    stage.passes(300);
    stage.startsReading();
    waits(1500)(stage);
  }), "capture-end n=1 end=crashed path=memory-overdue step=page");
  assert.equal(await play(stage => {
    waits(600)(stage);
    stage.passes(1000);
  }), "capture-end n=1 end=crashed path=unexpected step=page");
  // An answer that comes while the capture is put away changes nothing.
  assert.equal(await play(stage => {
    waits(1500)(stage);
    stage.answers();
  }), "capture-end n=1 end=crashed path=memory-overdue step=page");
  assert.equal(await play(stage => {
    waits(600)(stage);
    stage.passes(1000);
    stage.answers();
  }), "capture-end n=1 end=crashed path=unexpected step=page");
  // What was seen comes first.
  assert.equal(await play(stage => {
    stage.passes(1500);
    stage.crashes();
    waits(0)(stage);
  }), "capture-end n=1 end=crashed path=page-crash step=page");
  assert.equal(await play(waits(1500, false)), "capture-end n=1 end=crashed path=cleanup step=finish");
  assert.equal(await play(waits(1500), "stopped"), "capture-end n=1 end=stopped");
});

test("a whole capture reads in order, and the promise the product awaits is the product's own", async () => {
  const stage = await capture();
  await stage.proxyStarts();
  stage.spawns();
  await stage.launches();
  stage.reads(null);
  stage.stops();
  stage.removes();
  stage.finishes();
  stage.closesProxy();
  await stage.ends();
  stage.closes();
  stage.exits(null, "SIGKILL");
  stage.reads(killedReading(), "");
  assert.deepEqual(stage.said(), [
    "capture-start n=1 launcher=linked",
    "proxy-start end=ok ms=0",
    "launch-start",
    "browser-spawn",
    "launch-end end=ok ms=0 held=0",
    "ps-start n=1 held=0",
    "ps-end n=1 result=ok ms=0 size=12 lines=1 whole=yes listing=ok held=0",
    "finishing",
    "work-removal end=ok ms=0",
    "finish clean=yes",
    "proxy-close end=ok",
    "capture-end n=1 end=ok ms=0 held-most=0",
    "page-close",
    "browser-exit signal=SIGKILL ms=0",
    "ps-start n=2",
    "ps-end n=2 result=error killed=yes signal=SIGKILL code=none ms=0 size=0 lines=0 whole=no",
  ]);

  const { trace } = await tracing();
  const answer = { title: "private-marker" };
  const own = Promise.resolve(answer);
  assert.equal(trace.capture(() => own), own);
  assert.equal(await own, answer);
  const failure = ended("crashed");
  const failing = Promise.reject(failure);
  assert.equal(trace.capture(() => failing), failing);
  await assert.rejects(failing, error => error === failure);
  assert.throws(() => trace.capture(() => {
    throw failure;
  }), error => error === failure);
});

test("planted private text never reaches a line", async () => {
  const { trace, said } = await tracing();
  const planted = fields => Object.assign(new Error("private-marker https://example.invalid/secret-token /home/private/x"), fields);
  const execFile = trace.wrapExecFile((file, args, options, callback) => {
    callback(planted({ killed: "private-marker", signal: "SIGprivate-marker", code: "private-marker" }), "private-marker secret-token\n", "");
    callback(planted({ killed: 1, signal: "SIG/home/private", code: "E/home/private" }), Buffer.from("private-marker"), "");
    callback(planted({ signal: "SIGKILL private-marker", code: 256 }), undefined, "");
    callback(null, "private-marker secret-token example.invalid\n", "");
    callback(null, Buffer.from("private-marker"), "");
    return {};
  });
  execFile("/bin/ps", ["/home/private"], { cwd: "/home/private" }, () => {});
  assert.throws(() => trace.wrapExecFile(() => {
    throw planted({ code: "example.invalid", name: "secret-token" });
  })("/bin/ps", [], {}, () => {}));

  const child = Object.assign(new EventEmitter(), { spawnargs: BROWSER_ARGS, pid: 4242 });
  trace.onProcess({ process: child });
  child.emit("spawn");
  child.emit("exit", "private-marker", "SIGprivate-marker");
  const second = Object.assign(new EventEmitter(), { spawnargs: BROWSER_ARGS, pid: 4242 });
  trace.onProcess({ process: second });
  second.emit("spawn");
  second.emit("exit", 1000, null);

  assert.throws(() => trace.wrapRmSync(() => {
    throw planted({ code: "private-marker", name: "/home/private", path: WORK });
  })(WORK, { recursive: true }));

  await trace.proxy(() => Promise.reject("private-marker")).catch(() => {});
  const proxy = { server: "http://example.invalid:8080", username: "secret-token", password: "secret-token", close() { throw planted({ code: "ENOENT: /home/private" }); } };
  await trace.proxy(() => Promise.resolve(proxy));
  assert.throws(() => proxy.close());

  await trace.launch(() => Promise.reject(planted({ code: "private-marker" })), { stop: new AbortController().signal }).catch(() => {});
  const browser = { page: new EventEmitter(), finish() { throw planted({ name: "private-marker" }); } };
  await trace.launch(() => Promise.resolve(browser), { stop: new AbortController().signal });
  assert.throws(() => browser.finish());

  for (const failure of [
    ended("private-marker"), ended("start-failed", "private-marker"), planted({ name: "secret-token" }), "private-marker",
    planted({ name: "PageFetchEnded", end: { toString: () => "private-marker" } }),
  ]) await trace.capture(() => Promise.reject(failure)).catch(() => {});

  // The hooks check their values first. The line itself is the last door: it takes a whole number or one plain word.
  trace.say("made-up", [
    ["folder", "/home/private"], ["words", "private-marker secret-token"], ["address", "example.invalid"], ["thing", { toString: () => "secret-token" }],
    ["none", undefined], ["part", 1.5], ["below", -1], ["count", 7], ["word", "page-crash"],
  ]);

  assert.deepEqual(said(), [
    "ps-start n=1",
    "ps-end n=1 result=error killed=no signal=other code=other ms=0 size=28 lines=1 whole=yes",
    "ps-end n=1 result=error killed=no signal=other code=other ms=0",
    "ps-end n=1 result=error killed=no signal=other code=other ms=0",
    "ps-end n=1 result=ok ms=0 size=44 lines=1 whole=yes listing=malformed",
    "ps-end n=1 result=ok ms=0 listing=other",
    "ps-start n=2",
    "ps-end n=2 result=not-started name=other ms=0",
    "browser-spawn", "browser-exit signal=other ms=0",
    "browser-spawn", "browser-exit code=other ms=0",
    "work-removal end=failed name=other ms=0",
    "proxy-start end=failed name=other ms=0",
    "proxy-start end=ok ms=0", "proxy-close end=failed name=Error",
    "launch-start", "launch-end end=failed code=other ms=0",
    "launch-start", "launch-end end=ok ms=0", "finish clean=no threw=other",
    "capture-start n=1 launcher=linked", "capture-end n=1 end=other ms=0 held-most=0",
    "capture-start n=2 launcher=linked", "capture-end n=2 end=start-failed detail=other ms=0 held-most=0",
    "capture-start n=3 launcher=linked", "capture-end n=3 end=threw name=other ms=0 held-most=0",
    "capture-start n=4 launcher=linked", "capture-end n=4 end=threw name=other ms=0 held-most=0",
    "capture-start n=5 launcher=linked", "capture-end n=5 end=other ms=0 held-most=0",
    "made-up folder=other words=other address=other thing=other none=other part=other below=other count=7 word=page-crash",
  ]);
});

test("a hook whose own work throws does not throw outward, and the product's call still gives its own answer", async () => {
  const { makeTrace } = await import("./pasted-bridge-trace.mjs");
  const boom = () => {
    throw new Error("the trace's own failure");
  };
  /** An object on which every property the trace might read or set throws. */
  const thorny = () => {
    const value = {};
    for (const key of ["close", "finish", "page", "on", "name", "code", "end", "detail", "killed", "signal", "pid", "spawnargs", "once",
      "process", "stop", "aborted", "addEventListener", "length"]) {
      Object.defineProperty(value, key, { get: boom, set: boom, enumerable: true });
    }
    return value;
  };
  const thrownBy = work => {
    try {
      work();
    } catch (error) {
      return error;
    }
    return "nothing was thrown";
  };
  const unhandled = [];
  const note = reason => unhandled.push(reason);
  process.on("unhandledRejection", note);
  try {
    /** Every hook, with odd values, over a trace whose own parts fail as `parts` says. */
    const pass = async parts => {
      const trace = makeTrace({ write: () => {}, linked: () => true, ...parts });

      // The memory reading.
      const child = {};
      let answer;
      const execFile = trace.wrapExecFile((...args) => {
        answer = args.at(-1);
        return child;
      });
      const product = (...got) => got.length;
      for (const [error, listing] of [[null, " 1 1 1\n"], [thorny(), thorny()], [thorny(), " 1 1 1\n"], [null, thorny()], [undefined, undefined]]) {
        assert.equal(execFile("/bin/ps", [], {}, product), child);
        assert.equal(answer(error, listing, ""), 3);
      }
      for (const failure of [new Error("refused"), thorny(), undefined]) {
        assert.equal(thrownBy(() => trace.wrapExecFile(() => {
          throw failure;
        })("/bin/ps", [], {}, product)), failure);
      }
      assert.equal(trace.wrapExecFile(() => child)(thorny(), thorny(), thorny(), product), child);

      // The work folder.
      assert.equal(trace.wrapRmSync(() => "removed")(WORK, thorny()), "removed");
      assert.equal(trace.wrapRmSync(() => "removed")(thorny()), "removed");
      for (const failure of [new Error("refused"), thorny(), undefined]) {
        assert.equal(thrownBy(() => trace.wrapRmSync(() => {
          throw failure;
        })(WORK, { recursive: true })), failure);
      }

      // The browser's process. An emitter passes a listener's error on to whoever emitted the event.
      for (const message of [undefined, null, {}, thorny(), { process: thorny() }, { process: { once: boom } }]) trace.onProcess(message);
      const odd = Object.defineProperty(new EventEmitter(), "spawnargs", { get: boom });
      trace.onProcess({ process: odd });
      odd.emit("spawn");
      odd.emit("exit", 0, null);
      const browser = Object.assign(new EventEmitter(), { spawnargs: BROWSER_ARGS, pid: thorny() });
      trace.onProcess({ process: browser });
      browser.emit("spawn");
      browser.emit("exit", thorny(), thorny());

      // The proxy.
      for (const proxy of [undefined, null, 5, Object.freeze({ close: () => "closed" }), thorny()]) {
        const starting = Promise.resolve(proxy);
        assert.equal(trace.proxy(() => starting), starting);
        assert.equal(await starting, proxy);
      }
      const frozen = Object.freeze({ close: () => "closed" });
      await trace.proxy(() => Promise.resolve(frozen));
      assert.equal(frozen.close(), "closed");
      const failed = thorny();
      const failing = Promise.reject(failed);
      assert.equal(trace.proxy(() => failing), failing);
      assert.equal(await failing.catch(error => error), failed);
      // Not a promise at all, or one whose then() fails: it is handed back as it came.
      const broken = Promise.resolve(1);
      broken.then = boom;
      for (const value of [7, undefined, { get then() { return boom(); } }, broken]) {
        assert.equal(trace.proxy(() => value), value);
        assert.equal(trace.launch(() => value, {}), value);
        assert.equal(trace.capture(() => value), value);
      }

      // The launcher, the page and the capture's own stop.
      const deaf = { page: { on: boom }, finish: () => true };
      for (const owned of [undefined, null, 5, Object.freeze({ page: new EventEmitter(), finish: () => true }), deaf, thorny()]) {
        const starting = Promise.resolve(owned);
        for (const options of [undefined, null, {}, thorny(), { stop: thorny() }, { stop: { aborted: false, addEventListener: boom } }]) {
          assert.equal(trace.launch(() => starting, options), starting);
        }
        assert.equal(await starting, owned);
      }
      assert.equal(deaf.finish(), true);
      const refused = thorny();
      const refusing = Promise.reject(refused);
      assert.equal(trace.launch(() => refusing, thorny()), refusing);
      assert.equal(await refusing.catch(error => error), refused);
      // A start that throws at once, before there is a promise.
      for (const start of [trace.proxy, trace.launch]) {
        for (const failure of [new Error("refused"), thorny(), undefined]) {
          assert.equal(thrownBy(() => start(() => {
            throw failure;
          }, {})), failure);
        }
      }

      // The capture.
      for (const failure of [thorny(), undefined, ended("crashed")]) {
        const ending = Promise.reject(failure);
        assert.equal(trace.capture(() => ending), ending);
        assert.equal(await ending.catch(error => error), failure);
        assert.equal(thrownBy(() => trace.capture(() => {
          throw failure;
        })), failure);
      }
      const page2 = thorny();
      const saved = Promise.resolve(page2);
      assert.equal(trace.capture(() => saved), saved);
      assert.equal(await saved, page2);
    };
    for (const parts of [{}, { write: boom }, { now: boom }, { linked: boom }, { write: boom, now: boom, linked: boom }]) await pass(parts);
    // With a clock that never works most hooks give up before they begin. So the clock fails from its second look on, then
    // from its third, and so on, until it lasts a whole pass: each place that looks at it is once the first to fail.
    for (let works = 1, failed = true; failed; works++) {
      let looks = 0;
      failed = false;
      await pass({ now: () => {
        if (++looks > works) {
          failed = true;
          boom();
        }
        return looks;
      } });
    }

    // The measure's timer looks at the clock too. An error of its own would be nobody's to catch, and the service would stop.
    let broken = false;
    let failures = 0;
    const timed = makeTrace({ write: () => {}, linked: () => true, now: () => {
      if (!broken) return 0;
      failures++;
      return boom();
    } });
    let finish;
    const running = timed.capture(() => new Promise(resolve => {
      finish = resolve;
    }));
    broken = true;
    await new Promise(resolve => setTimeout(resolve, 100));
    const came = failures;
    finish({});
    await running;
    assert.ok(came > 0, "the timer did not come");
    await new Promise(resolve => setImmediate(resolve));
  } finally {
    process.off("unhandledRejection", note);
  }
  assert.deepEqual(unhandled, []);
});

test("the launcher is linked only with the trace on, and only for the driver's own import", async () => {
  const hooks = await import("./pasted-bridge-hooks.mjs");
  const here = name => new URL(name, import.meta.url).href;
  const driver = here("../packages/library/src/capture/page-fetch/fetch.ts");
  const route = here("../apps/library-service/src/routes/page-capture.ts");
  const next = (specifier, context) => ({ url: "next:" + specifier, parent: context.parentURL });
  for (const tracing of [false, true]) {
    const links = new Uint8Array(new SharedArrayBuffer(3));
    hooks.initialize({ links, tracing });
    // Nobody but the driver gets the stand-in: not the stand-in itself (it imports the real launcher), not a test.
    for (const parentURL of [route, here("./pasted-bridge-launcher.mjs"), here("../packages/library/src/capture/page-fetch/render.ts"),
      here("../packages/library/src/capture/page-fetch/owned-browser.test.ts"), undefined]) {
      for (const specifier of ["./owned-browser.js", "./owned-browser.ts", "../packages/library/src/capture/page-fetch/owned-browser.ts"]) {
        assert.deepEqual(await hooks.resolve(specifier, { parentURL }, next), { url: "next:" + specifier, parent: parentURL });
      }
    }
    for (const specifier of ["./render.js", "./owned-browser.mjs", "./owned-browser", "owned-browser.js", "./browser.js"]) {
      assert.deepEqual(await hooks.resolve(specifier, { parentURL: driver }, next), { url: "next:" + specifier, parent: driver });
    }
    assert.deepEqual([...links], [0, 0, 0]);
    // tsx may already have remapped the driver's .js import to .ts.
    for (const specifier of ["./owned-browser.js", "./owned-browser.ts"]) {
      assert.deepEqual(await hooks.resolve(specifier, { parentURL: driver }, next), tracing ?
        { url: here("./pasted-bridge-launcher.mjs"), shortCircuit: true } : { url: "next:" + specifier, parent: driver });
      assert.deepEqual([...links], [0, 0, tracing ? 1 : 0]);
    }
    // The two links the fixture has always needed are as they were.
    assert.deepEqual(await hooks.resolve("@ao/library", { parentURL: route }, next), { url: here("./pasted-bridge-library.mjs"), shortCircuit: true });
    assert.deepEqual(await hooks.resolve("./proxy.js", { parentURL: driver }, next), { url: here("./pasted-bridge.mjs"), shortCircuit: true });
    assert.deepEqual([...links], [1, 1, tracing ? 1 : 0]);
  }
});

test("a failed test is given the trace's lines, each capture's ending first", async () => {
  const { pageTraceOf } = await import("./fixtures.ts");
  assert.equal(pageTraceOf([]), "");
  // Only what the service's trace wrote on its error stream counts.
  assert.equal(pageTraceOf([["AO_SERVICE_READY port=1", "[stderr] a warning", "[page-trace] at=1 trace-on", "[stderr]  [page-trace] at=1 trace-on"], []]), "");
  const first = [
    "[page-trace] at=0 trace-on",
    "[page-trace] at=2100 capture-start n=1 launcher=linked",
    "[page-trace] at=3200 ps-end n=1 result=ok ms=951 size=0 lines=0 whole=no listing=empty held=930",
    "[page-trace] at=3210 capture-end n=1 end=crashed path=memory-check step=page ms=1110 held-most=930",
    "[page-trace] at=3215 browser-exit signal=SIGKILL ms=1100",
  ];
  const second = [
    "[page-trace] at=0 trace-on",
    "[page-trace] at=1500 capture-start n=1 launcher=linked",
    "[page-trace] at=4000 capture-end n=1 end=ok ms=2500 held-most=41",
  ];
  const logs = [
    ["AO_SERVICE_READY port=1", ...first.slice(0, 2).map(line => "[stderr] " + line), "[stderr] a warning", ...first.slice(2).map(line => "[stderr] " + line)],
    ["AO_SERVICE_READY port=2"],
    second.map(line => "[stderr] " + line),
  ];
  assert.equal(pageTraceOf(logs), [
    first[3], second[2], "", ...first, "--- the service was restarted ---", ...second,
  ].join("\n"));
  assert.equal(pageTraceOf([logs[0]]), [first[3], "", ...first].join("\n"));
  // A service that never took a capture still shows that the trace was on.
  assert.equal(pageTraceOf([["[stderr] " + first[0]]]), first[0]);
});

// The trace as the service has it: the preload with the harness's variable, the real modules and the real system.
const traced = { ...env, AO_TEST_PAGE_TRACE: "1" };
function probe(script, variables = traced) {
  const result = spawnSync(process.execPath, ["--import", "./e2e/pasted-bridge.mjs", "--input-type=module", "--eval", script],
    { env: variables, encoding: "utf8", timeout: 120_000 });
  assert.equal(result.status, 0, `status ${result.status}, signal ${result.signal}\n${result.stderr}`);
  const written = result.stderr.split("\n").filter(line => line.startsWith("[page-trace] ")).map(line => line + "\n");
  checkLines(written);
  // Times, sizes and counts differ from run to run; everything else is fixed.
  const lines = written.map(withoutTime).map(line => line.replace(/\b(ms|held|held-most|size|lines)=\d+/g, "$1=N"));
  return { ...result, written: written.map(withoutTime), lines };
}

test("the service's own memory reading is traced, and other programs are started as before", () => {
  const { lines, stdout } = probe(`
    import cp, { execFile } from "node:child_process";
    import { promisify } from "node:util";
    // The reading, word for word as the driver asks for it.
    const listing = await new Promise((resolve, reject) => {
      cp.execFile("/bin/ps", ["-A", "-o", "pid=,ppid=,rss="], {
        killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8",
      }, (error, out) => error ? reject(error) : resolve(out));
    });
    console.log("LISTED " + listing.includes(String(process.pid)));
    // Only a call on the module's object is watched, which is how the driver makes it: a named import keeps Node's own.
    console.log("NAMED " + (execFile === cp.execFile));
    const run = promisify(execFile);
    console.log("PLAIN " + (await run(process.execPath, ["--version"])).stdout.trim());
    console.log("DEFAULT " + (await promisify(cp.execFile)(process.execPath, ["--version"])).stdout.trim());
    console.log("SYNC " + cp.execFileSync("/bin/ps", ["-o", "pid=", "-p", String(process.pid)], { encoding: "utf8" }).trim());
  `);
  assert.deepEqual(lines, ["trace-on", "ps-start n=1", "ps-end n=1 result=ok ms=N size=N lines=N whole=yes listing=ok"]);
  assert.match(stdout, new RegExp(`^LISTED true\nNAMED false\nPLAIN ${process.version}\nDEFAULT ${process.version}\nSYNC \\d+\n$`));
});

test("a reading taken while the service's thread is held shows the hold, and its late listing whole", () => {
  const { lines, written, stdout } = probe(`
    import cp from "node:child_process";
    const bridge = await import("./e2e/pasted-bridge.mjs");
    let finish;
    const capture = bridge.trace.capture(() => new Promise(resolve => { finish = resolve; }));
    const reading = await new Promise(resolve => {
      // The driver starts its reading from a timer, and gives Node no time limit for it.
      setTimeout(() => {
        cp.execFile("/bin/ps", ["-A", "-o", "pid=,ppid=,rss="], {
          killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8",
        }, (error, listing) => resolve({ failed: Boolean(error), listed: listing.includes(String(process.pid)) }));
        // Hold this thread for longer than the driver's own limit, as a busy service would, in work that follows
        // the timers. (Under a time limit of Node's own the listing was thrown away unread here.)
        setImmediate(() => {
          const from = performance.now();
          while (performance.now() - from < 1500) { /* held */ }
        });
      }, 100);
    });
    finish({});
    await capture;
    console.log("READING " + JSON.stringify(reading));
  `);
  assert.equal(lines.length, 5, lines.join("\n"));
  assert.deepEqual(lines.slice(0, 3), ["trace-on", "capture-start n=1 launcher=missing", "ps-start n=1 held=N"]);
  assert.equal(lines[3], "ps-end n=1 result=ok ms=N size=N lines=N whole=yes listing=ok held=N");
  assert.equal(stdout, 'READING {"failed":false,"listed":true}\n');
  assert.equal(lines[4], "capture-end n=1 end=ok ms=N held-most=N");
  assert.ok(fieldOf(written[3], "ms") >= 1500 && fieldOf(written[3], "held") >= 1400, written[3]);
  assert.ok(fieldOf(written[4], "held-most") >= fieldOf(written[3], "held"), written[4]);
});

test("the real work folder's removal is traced, and a refusal keeps the system's code", () => {
  const { lines, stdout } = probe(`
    import fs, { mkdtempSync, realpathSync, rmSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    (await import("tsx/esm/api")).register();
    const { makeWorkFolder, pageWorkRoot } = await import("./packages/library/src/capture/page-fetch/work.ts");
    const config = realpathSync(mkdtempSync(join(tmpdir(), "ao-page-trace-")));
    try {
      const root = pageWorkRoot(config);
      (await makeWorkFolder(root)).removeSync();
      const work = await makeWorkFolder(root);
      // Without "recursive" the system refuses a folder: the caller gets the system's own error.
      let refusal;
      try { fs.rmSync(work.path); } catch (error) { refusal = error; }
      console.log("REFUSED " + refusal.code + " " + fs.existsSync(work.path));
      work.removeSync();
      console.log("REMOVED " + !fs.existsSync(work.path));
    } finally {
      rmSync(config, { recursive: true });
    }
    console.log("TIDY " + !fs.existsSync(config));
  `);
  assert.deepEqual(lines, ["trace-on", "work-removal end=ok ms=N", "work-removal end=failed code=ERR_FS_EISDIR ms=N", "work-removal end=ok ms=N"]);
  assert.equal(stdout, "REFUSED ERR_FS_EISDIR true\nREMOVED true\nTIDY true\n");
});

test("the real proxy's start and close are traced, and a refused start keeps its own error", () => {
  const { lines, stdout } = probe(`
    (await import("tsx/esm/api")).register();
    const bridge = await import("./e2e/pasted-bridge.mjs");
    const proxy = await bridge.startFetchProxy({ maxRequests: 10, maxBytes: 1000 });
    console.log("STARTED " + /^http:\\/\\/127\\.0\\.0\\.1:\\d+$/.test(proxy.server));
    proxy.close();
    await bridge.startFetchProxy({}).then(() => console.log("STARTED"), error => console.log("REFUSED " + error.name + " " + error.message));
  `);
  assert.deepEqual(lines, ["trace-on", "proxy-start end=ok ms=N", "proxy-close end=ok", "proxy-start end=failed name=TypeError ms=N"]);
  assert.match(stdout, /^STARTED true\nREFUSED TypeError max(?:Bytes|Requests) must be a positive safe integer\n$/);
});

test("the real driver and launcher are traced from a capture's start to its end", () => {
  const { lines, stdout } = probe(`
    import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    (await import("tsx/esm/api")).register();
    const bridge = await import("./e2e/pasted-bridge.mjs");
    await import("./apps/library-service/src/routes/page-capture.ts");
    const fixture = await import("./e2e/pasted-bridge-library.mjs");
    const { pageWorkRoot } = await import("./packages/library/src/capture/page-fetch/work.ts");
    console.log("LINKED " + bridge.trace.on + " " + bridge.launcherLinked());
    const config = realpathSync(mkdtempSync(join(tmpdir(), "ao-page-trace-")));
    try {
      const capture = async (script, stop = new AbortController().signal) => {
        const executable = join(config, "chrome-headless-shell");
        writeFileSync(executable, "#!/bin/sh\\n" + script + "\\n");
        chmodSync(executable, 0o700);
        const found = { executable, version: "0", folder: config, source: "managed" };
        try {
          await fixture.fetchPage("${origin}/article", { found, workRoot: pageWorkRoot(config), stop });
          console.log("SAVED");
        } catch (error) {
          console.log("ENDED " + (error instanceof fixture.PageFetchEnded) + " " + error.end + " " + error.detail);
        }
        // Let a late exit be told before the next capture starts.
        await new Promise(resolve => setTimeout(resolve, 300));
      };
      await capture("exit 0", AbortSignal.abort("locked"));
      // A browser the system kills as it starts, and one that leaves by itself.
      await capture("kill -KILL $$");
      await capture("exit 3");
      // One that stays a moment without a word, so that the driver's first memory reading falls into its start.
      await capture("exec /bin/sleep 1.5");
      // One that the caller stops while it is still starting: it runs, so the launcher is listening for the stop too.
      const runs = join(config, "runs");
      const stop = new AbortController();
      let over = false;
      const stopped = capture("echo > '" + runs + "'; exec /bin/sleep 30", stop.signal).then(() => { over = true; });
      while (!over && !existsSync(runs)) await new Promise(resolve => setTimeout(resolve, 20));
      stop.abort();
      await stopped;
    } finally {
      rmSync(config, { recursive: true });
    }
  `);
  // The launcher waits a moment for the signal of a browser whose pipe ended first; on a starved machine it gives up.
  const said = /^LINKED true true\nENDED true locked undefined\nENDED true start-failed (killed|crashed)\n(?:ENDED true start-failed crashed\n){2}ENDED true stopped undefined\n$/.exec(stdout);
  assert.ok(said, stdout);
  const starts = lines.map((line, index) => line.startsWith("capture-start") ? index : -1).filter(index => index >= 0);
  assert.equal(starts.length, 5, lines.join("\n"));
  assert.deepEqual(lines.slice(0, starts[1]), ["trace-on", "capture-start n=1 launcher=linked", "capture-end n=1 end=locked ms=N held-most=N"]);
  const failed = (n, exit, detail) => [
    `capture-start n=${n} launcher=linked`, "proxy-start end=ok ms=N", "launch-start", "browser-spawn", `browser-exit ${exit} ms=N`,
    "work-removal end=ok ms=N", `launch-end end=failed code=${detail} ms=N held=N`, "finishing", "proxy-close end=ok",
    `capture-end n=${n} end=start-failed detail=${detail} ms=N held-most=N`,
  ];
  const endings = [failed(2, "signal=SIGKILL", said[1]), failed(3, "code=3", "crashed"), failed(4, "code=0", "crashed")];
  for (const [index, expected] of endings.entries()) {
    const [from, to] = [starts[index + 1], starts[index + 2]];
    // A reading falls into the capture only when the machine took a second over the browser's start.
    const told = lines.slice(from, to).filter(line => !line.startsWith("ps-"));
    assert.deepEqual([...told].sort(), [...expected].sort(), told.join("\n"));
    assert.deepEqual(told.slice(0, 4), expected.slice(0, 4), told.join("\n"));
    // The pipe's end can reach the launcher before the exit does: only what must follow what is held.
    const order = names => names.map(name => told.findIndex(line => line.startsWith(name)));
    for (const chain of [["browser-spawn", "browser-exit"], ["work-removal", "launch-end", "finishing", "proxy-close", "capture-end"]]) {
      assert.deepEqual(order(chain), [...order(chain)].sort((a, b) => a - b), told.join("\n"));
    }
  }
  // The driver's own reading, asked for the way fetch.ts asks for it, is seen while the browser that stays is watched.
  const watched = lines.slice(starts[3], starts[4]);
  const reading = watched.findIndex(line => /^ps-start n=\d+ held=N$/.test(line));
  assert.ok(reading > watched.indexOf("browser-spawn") && reading < watched.findIndex(line => line.startsWith("capture-end")), watched.join("\n"));
  // The trace hears the driver's stop before the launcher does. Otherwise the launcher's own tidying would read as the
  // browser lost by itself, and a removal that fails at the end as one in the middle of the capture.
  const halted = lines.slice(starts[4]);
  const stops = ["browser-spawn", "finishing", "work-removal end=ok", "proxy-close end=ok", "capture-end n=5 end=stopped"]
    .map(name => halted.findIndex(line => line.startsWith(name)));
  assert.ok(stops.every((at, index) => at > (stops[index - 1] ?? 0)), halted.join("\n"));
});

test("the real driver's endings for a reading that gives no answer, or cannot be stopped, are named", () => {
  const { lines, stdout } = probe(`
    import cp from "node:child_process";
    import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    (await import("tsx/esm/api")).register();
    const bridge = await import("./e2e/pasted-bridge.mjs");
    await import("./apps/library-service/src/routes/page-capture.ts");
    const fixture = await import("./e2e/pasted-bridge-library.mjs");
    const { pageWorkRoot } = await import("./packages/library/src/capture/page-fetch/work.ts");
    const config = realpathSync(mkdtempSync(join(tmpdir(), "ao-page-trace-")));
    try {
      const executable = join(config, "chrome-headless-shell");
      writeFileSync(executable, "#!/bin/sh\\nexec /bin/sleep 30\\n");
      chmodSync(executable, 0o700);
      const found = { executable, version: "0", folder: config, source: "managed" };
      for (const kill of [() => true, () => { throw new Error("private-marker"); }]) {
        // In place of /bin/ps: a reading that never answers.
        cp.execFile = bridge.trace.wrapExecFile(() => ({ kill }));
        await fixture.fetchPage("${origin}/article", { found, workRoot: pageWorkRoot(config), stop: new AbortController().signal })
          .then(() => console.log("SAVED"), error => console.log("ENDED " + error.end));
      }
    } finally {
      rmSync(config, { recursive: true });
    }
  `);
  assert.equal(stdout, "ENDED crashed\nENDED crashed\n");
  assert.deepEqual(lines.filter(line => /^(?:ps-|capture-end)/.test(line)), [1, 2].flatMap(n => [
    `ps-start n=${n} held=N`, `capture-end n=${n} end=crashed path=memory-overdue step=launch ms=N held-most=N`,
  ]));
});

test("without the harness's variable nothing is traced and nothing is put in the service's way", () => {
  for (const value of [undefined, "", "0", "true", "1 "]) {
    const { lines, stdout, stderr } = probe(`
      import cp, { execFile } from "node:child_process";
      import { channel } from "node:diagnostics_channel";
      (await import("tsx/esm/api")).register();
      const bridge = await import("./e2e/pasted-bridge.mjs");
      await import("./packages/library/src/capture/page-fetch/fetch.ts");
      const proxy = await bridge.startFetchProxy({ maxRequests: 10, maxBytes: 1000 });
      proxy.close();
      await new Promise((resolve, reject) => cp.execFile("/bin/ps", ["-A", "-o", "pid=,ppid=,rss="], error => error ? reject(error) : resolve()));
      console.log([bridge.trace.on, bridge.launcherLinked(), cp.execFile === execFile, channel("child_process").hasSubscribers].join(" "));
    `, { ...env, ...(value === undefined ? {} : { AO_TEST_PAGE_TRACE: value }) });
    assert.deepEqual(lines, []);
    assert.equal(stderr.includes("page-trace"), false, stderr);
    assert.equal(stdout, "false false true false\n");
  }
});
