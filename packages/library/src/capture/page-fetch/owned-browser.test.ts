import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it, vi, onTestFinished } from "vitest";
import { PAGE_BROWSER_VERSION, type BrowserFound } from "./locate.js";
import { startOwnedBrowser } from "./owned-browser.js";
import { startFetchProxy } from "./proxy.js";
import { checkBrowserBeforeStart } from "./verify.js";
import { pageWorkRoot } from "./work.js";

async function fixture(cleanup: (fn: () => void) => void) {
  const dir = mkdtempSync(join(tmpdir(), "owned browser "));
  const workRoot = pageWorkRoot(dir);
  cleanup(() => rmSync(dir, { recursive: true, force: true }));
  const site = createServer((req, res) => {
    if (req.url === "/attachment") {
      res.setHeader("Content-Disposition", "attachment; filename=fixture.txt");
      res.end("private attachment");
      return;
    }
    res.end('<title>fixture</title><a href="/attachment">Download</a>');
  });
  site.listen(0, "127.0.0.1");
  cleanup(() => { site.close(); site.closeAllConnections(); });
  await once(site, "listening");
  const address = site.address();
  if (!address || typeof address === "string") throw Error();
  const proxy = await startFetchProxy({
    allowLoopback: false, resolve: async () => [], testOnlyPublicLoopbackPorts: [address.port],
    maxRequests: 20, maxBytes: 1_000_000,
  });
  cleanup(() => proxy.close());
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const bin = join(dir, "private");
  const missing: BrowserFound = { executable: bin, folder: dir, version: "unknown", source: "override" };
  async function real() {
    const check = await checkBrowserBeforeStart(dir, process.env);
    if (!check.ok) throw Error(check.code);
    return check.found;
  }
  const launch = (found = missing) => startOwnedBrowser({ found, workRoot, proxy, stop: controller.signal });
  const files = () => existsSync(workRoot) ? readdirSync(workRoot) : [];
  function gone() {
    expect(files()).toEqual([]);
    const ps = execFileSync("/bin/ps", ["-Aww", "-o", "command="], { encoding: "utf8" });
    expect(ps.includes(workRoot)).toBe(false);
  }
  function shell(script: string) {
    writeFileSync(bin, "#!/bin/sh\n" + script + "\n", { mode: 0o700 });
    return launch();
  }
  return { launch, shell, controller, gone, files, real, workRoot, proxy, url: "http://127.0.0.1:" + address.port };
}

it("pre-abort never creates a profile or returns a sensitive reason", async ({ onTestFinished }) => {
  const f = await fixture(onTestFinished);
  f.controller.abort(Error("private"));
  await expect(f.launch()).rejects.toThrow(/^crashed$/);
  expect(existsSync(f.workRoot)).toBe(false);
});

it("a spawn failure cleans up without exposing the executable", async ({ onTestFinished }) => {
  const f = await fixture(onTestFinished);
  await expect(f.launch()).rejects.toThrow(/^not-executable$/);
  f.gone();
});

it("reports a shell killed during startup", async ({ onTestFinished }) => {
  const f = await fixture(onTestFinished);
  await expect(f.shell("kill -KILL $$")).rejects.toThrow(/^killed$/);
  f.gone();
});

it("scrubs malformed protocol data and kills the unresponsive child", async ({ onTestFinished }) => {
  const f = await fixture(onTestFinished);
  await expect(f.shell("printf 'private\\000' >&4; exec /bin/sleep 5")).rejects.toThrow(/^crashed$/);
  f.gone();
});

it.each([["production", "1", false], ["test", "0", false], ["test", "1", true]] as const)(
  "checks both sandbox guards (%s, %s) and interrupts a pending handshake",
  async (mode, flag, disabled) => {
    const f = await fixture(onTestFinished);
    vi.stubEnv("NODE_ENV", mode);
    vi.stubEnv("AO_TEST_PAGE_NO_SANDBOX", flag);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const pending = f.shell('printf "%s\\n" "$@" > args.tmp && /bin/mv args.tmp args; exec /bin/sleep 10');
    void pending.catch(() => {});
    const args = await vi.waitFor(() => readFileSync(join(f.workRoot, f.files()[0]!, "args"), "utf8"));
    expect(args.split("\n").includes("--no-sandbox")).toBe(disabled);
    await delay(100);
    f.controller.abort();
    f.gone();
    await expect(pending).rejects.toThrow(/^crashed$/);
  },
);

describe.runIf(process.env.AO_PAGE_BROWSER_BIN && process.env.AO_TEST_PAGE_LOOPBACK === "1")("owned shell", () => {
  it("denies an attachment requested by the page", async ({ onTestFinished }) => {
    const f = await fixture(onTestFinished);
    const { page } = await f.launch(await f.real());
    await page.goto(f.url);
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 3000 }),
      page.getByRole("link", { name: "Download" }).click({ timeout: 3000 }),
    ]);
    expect(download.suggestedFilename()).toBe("fixture.txt");
    expect(await download.failure()).toEqual(expect.stringContaining("acceptDownloads"));
  });

  // Opt in because the browser and the CDP client both hold large buffers.
  it.runIf(process.env.AO_TEST_PAGE_LARGE_PNG === "1")(
    "keeps the page usable after receiving a full-height PNG larger than the PDF frame budget",
    async ({ onTestFinished }) => {
      const f = await fixture(onTestFinished);
      const { page } = await f.launch(await f.real());
      await page.goto(f.url);
      await page.evaluate(`
        document.body.replaceChildren();
        document.body.style.margin = "0";
        for (let i = 0; i < 32; i++) {
          const canvas = document.createElement("canvas");
          canvas.style.display = "block";
          canvas.width = 1280;
          canvas.height = 512;
          document.body.append(canvas);
          const context = canvas.getContext("2d");
          const image = context.createImageData(canvas.width, canvas.height);
          for (let offset = 0; offset < image.data.length; offset += 65536)
            crypto.getRandomValues(image.data.subarray(offset, offset + 65536));
          for (let j = 3; j < image.data.length; j += 4) image.data[j] = 255;
          context.putImageData(image, 0, 0);
        }
      `);
      const png = await page.screenshot({
        type: "png", fullPage: true, clip: { x: 0, y: 0, width: 1280, height: 16_384 },
      });
      expect(png.length).toBeGreaterThan(54 * 1024 * 1024); // >72 MiB as base64
      expect(await page.content()).toContain("<title>fixture</title>");
      expect((await page.pdf({ pageRanges: "1" })).subarray(0, 4).toString()).toBe("%PDF");
    }, 30_000,
  );

  it("records ownership before connection and tears down synchronously during startup", async ({ onTestFinished }) => {
    const f = await fixture(onTestFinished);
    f.controller.signal.addEventListener("abort", event => event.stopImmediatePropagation());
    const pending = f.launch(await f.real());
    void pending.catch(() => {});
    if (process.platform === "linux") {
      expect(f.files()).toHaveLength(1);
      const pid = readFileSync(join(f.workRoot, f.files()[0]!, "browser.pid"), "utf8");
      expect(Number(pid)).toBeGreaterThan(1);
    }
    f.controller.abort();
    f.gone();
    await expect(pending).rejects.toThrow(/^crashed$/);
    await delay(200);
    f.gone();
  });

  it("uses only the proxy and a private page, then stops synchronously and repeatedly", async ({ onTestFinished }) => {
    const f = await fixture(onTestFinished);
    const run = await f.launch(await f.real());
    const { page } = run;
    expect(run.version).toBe(PAGE_BROWSER_VERSION);
    expect(page.url()).toBe("about:blank");
    expect(page.viewportSize()).toEqual({ width: 1280, height: 800 });
    const command = execFileSync("/bin/ps", ["-ww", "-p", String(run.pid), "-o", "command="], { encoding: "utf8" });
    expect(command.includes("--remote-debugging-pipe")).toBe(true);
    expect(command.includes("--remote-debugging-port")).toBe(false);
    expect(command.includes("--proxy-server=" + f.proxy.server)).toBe(true);
    expect(command.includes(f.proxy.password)).toBe(false);
    expect((await page.goto(f.url))?.status()).toBe(200);
    expect(await page.title()).toBe("fixture");
    expect(f.proxy.stats().requests).toBeGreaterThan(0);
    f.controller.abort();
    f.gone();
    expect(run.finish()).toBe(true);
    await run.exited;
    f.gone();
  });

  it("returns a stable failure for a replaced marker without throwing during abort", async ({ onTestFinished }) => {
    const f = await fixture(onTestFinished);
    const run = await f.launch(await f.real());
    writeFileSync(join(f.workRoot, f.files()[0]!, ".ao-page-work"), "replacement");
    f.controller.abort();
    expect(run.finish()).toBe(false);
    await run.exited;
    expect(run.finish()).toBe(false);
    expect(f.files()).toHaveLength(1);
  });

  it("cleans up even if the group leader crashes first", async ({ onTestFinished }) => {
    const f = await fixture(onTestFinished);
    const run = await f.launch(await f.real());
    process.kill(run.pid, "SIGKILL");
    await run.exited;
    f.gone();
    expect(run.finish()).toBe(true);
  });
});
