import cp from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { BrowserFound } from "./locate.js";
import * as owner from "./owned-browser.js";
import * as proxy from "./proxy.js";
import { checkBrowserBeforeStart } from "./verify.js";
import { pageWorkRoot } from "./work.js";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "end page "));
  const workRoot = pageWorkRoot(dir);
  const found: BrowserFound = { executable: join(dir, "secret"), source: "override", version: "unknown", folder: dir };
  const controller = new AbortController();
  onTestFinished(() => { controller.abort(); rmSync(dir, { recursive: true, force: true }); });
  const options = { found, workRoot, allowLoopback: true, stop: controller.signal };
  return { dir, options, controller };
}

it("a stopped request never starts a listener", async () => {
  const { fetchPage } = await import("./fetch.js");
  const { options, controller } = setup();
  controller.abort("locked");
  const start = vi.spyOn(proxy, "startFetchProxy");
  await expect(fetchPage("https://example.invalid", options)).rejects.toMatchObject({ end: "locked" });
  expect(start).not.toHaveBeenCalled();
});

it.each(["file:///secret", "http://name:secret@127.0.0.1/", "data:text/html,secret", "secret"])("rejects unsafe input %s", async url => {
  const { fetchPage } = await import("./fetch.js");
  const { options } = setup();
  const start = vi.spyOn(proxy, "startFetchProxy");
  await expect(fetchPage(url, options)).rejects.toMatchObject({ end: "no-answer", message: "no-answer" });
  expect(start).not.toHaveBeenCalled();
});

it("a failed launch closes the real proxy and exposes only its code", async () => {
  const { fetchPage } = await import("./fetch.js");
  const { options } = setup();
  const start = proxy.startFetchProxy;
  const closed = vi.fn();
  vi.spyOn(proxy, "startFetchProxy").mockImplementation(async o => {
    const p = await start(o);
    return { ...p, close() { p.close(); closed(); } };
  });
  await expect(fetchPage("http://127.0.0.1/", options)).rejects.toMatchObject({
    end: "start-failed", detail: "not-executable", message: "start-failed",
  });
  expect(closed).toHaveBeenCalledOnce();
  expect(readdirSync(options.workRoot)).toEqual([]);
});

it("the single 90 second budget includes listen, and a late proxy is closed", async () => {
  const { fetchPage } = await import("./fetch.js");
  const { options } = setup();
  const close = vi.fn();
  let ready!: (p: proxy.FetchProxy) => void;
  vi.spyOn(proxy, "startFetchProxy").mockImplementation(() => new Promise(resolve => { ready = resolve; }));
  vi.useFakeTimers();
  const result = fetchPage("http://127.0.0.1/", options).catch(error => error.end);
  await vi.advanceTimersByTimeAsync(89999);
  expect(await Promise.race([result, "pending"])).toBe("pending");
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toBe("budget");
  ready({ close } as unknown as proxy.FetchProxy);
  await Promise.resolve();
  expect(close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

// FR-904. The watch is real in all of these; the starts of the proxy and the browser are replaced. T1 to T7 replace
// only the program behind /bin/ps: Node's execFile and the time are real, and where the service has to be busy the
// test holds its thread itself, so no busy computer is needed. T8 to T12 run in fake time with a stand-in for execFile.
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
    expect(kill.mock.calls).toEqual([["SIGKILL"], ["SIGKILL"]]); // the stop kills a reading that is under way
    expect(vi.getTimerCount()).toBe(0);
  });

  // T9. A throw that leaves a timer would stop the whole service.
  it("ends the capture when stopping ps throws", async () => {
    const { result } = await inFakeTime(() => { throw Error("kill"); });
    await vi.advanceTimersByTimeAsync(900);
    expect(await result).toBe("crashed");
    expect(vi.getTimerCount()).toBe(0);
  });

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

  // T12. Node throws at once for some start errors, such as too little memory.
  it("ends the capture when asking for ps throws", async () => {
    const { fetchPage } = await import("./fetch.js");
    const { options } = setup();
    withoutBrowser();
    const ask = vi.spyOn(cp, "execFile").mockImplementation(() => { throw Error("spawn"); });
    vi.useFakeTimers();
    const result: Promise<string> = fetchPage("http://127.0.0.1/", options).then(() => "unexpected", error => error.end);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await result).toBe("crashed");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe.skipIf(!process.env.AO_PAGE_BROWSER_BIN || process.env.AO_TEST_PAGE_LOOPBACK !== "1")("live browser endings", () => {
  async function stuck() {
    const { fetchPage } = await import("./fetch.js");
    const { options, dir, controller } = setup();
    const check = await checkBrowserBeforeStart(dir, process.env);
    if (!check.ok) throw Error(check.code);
    const site = createServer();
    site.listen(0, "127.0.0.1");
    onTestFinished(() => { site.close(); site.closeAllConnections(); });
    await once(site, "listening");
    const addr = site.address();
    if (!addr || typeof addr === "string") throw Error();
    const loading = once(site, "request");
    const result = fetchPage("http://127.0.0.1:" + addr.port, { ...options, found: check.found })
      .then(() => "unexpected", error => error.end);
    await Promise.race([loading, result]);
    const files = () => readdirSync(options.workRoot);
    const pid = Number(readFileSync(join(options.workRoot, files()[0]!, "browser.pid"), "utf8"));
    return { controller, result, files, pid };
  }

  it.each(["stopped", "locked", "closed"])("removes work synchronously on %s", async why => {
    const { controller, result, files } = await stuck();
    const start = performance.now();
    controller.abort(why);
    expect(files()).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(await result).toBe(why);
  });

  it("discards a crashed browser", async () => {
    const { result, files, pid } = await stuck();
    process.kill(pid, "SIGKILL");
    expect(await result).toBe("crashed");
    expect(files()).toEqual([]);
  });

  it.each(["valid", "malformed"])("counts grandchildren, handles kernel PID 0 and ignores unrelated rss (%s)", async format => {
    const { result, files, pid } = await stuck();
    const sample = vi.spyOn(cp, "execFile").mockImplementation(((file: string, args: string[], opts: cp.ExecFileOptions,
      cb: (err: null, stdout: string) => void) => {
      expect(file).toBe("/bin/ps");
      expect(args).toEqual(["-A", "-o", "pid=,ppid=,rss="]);
      expect(opts.timeout).toBeUndefined();
      expect(opts.maxBuffer).toBeGreaterThan(0);
      const extra = sample.mock.calls.length === 1 ? 0 : 1;
      queueMicrotask(() => cb(null, format === "malformed" ? `${pid} 1 0.5` : `0 0 0\n3 2 ${524288 + extra}\n2 ${pid} 524288\n${pid} 1 524288\n5 1 9999999`));
      return { kill() {} };
    }) as unknown as typeof cp.execFile);
    expect(await result).toBe(format === "malformed" ? "crashed" : "memory");
    expect(sample).toHaveBeenCalledTimes(format === "malformed" ? 1 : 2);
    expect(files()).toEqual([]);
  });
});
