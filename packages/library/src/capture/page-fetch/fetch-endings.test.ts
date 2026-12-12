import cp from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { BrowserFound } from "./locate.js";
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
      expect(opts.timeout).toBeLessThanOrEqual(1000);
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
