import { spawn, type ChildProcess } from "node:child_process";
import { addAbortListener } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { ConnectOverCDPTransport, Page } from "playwright-core";
import { myMoment } from "../../working-copies.js";
import { checkMac, launchArgs, TrialError, type BrowserStartFailure } from "./browser.js";
import type { BrowserFound } from "./locate.js";
import { installProxyAuth } from "./proxy-auth.js";
import type { FetchProxy } from "./proxy.js";
import { makeWorkFolderSync, type WorkFolder } from "./work.js";

export class OwnedBrowserError extends Error {
  constructor(readonly code: BrowserStartFailure) { super(code); }
}

export interface OwnedBrowser {
  page: Page;
  pid: number;
  version: string;
  exited: Promise<void>;
  /** False means cleanup failed and the capture must be discarded. */
  finish(): boolean;
}

// Keep the applicable headless and background-network defaults from playwright-core 1.65.1.
// Leave popup blocking, IPC flood protection and the sandbox enabled.
function switches(work: WorkFolder, proxy: FetchProxy) {
  const { args, env } = launchArgs(work, proxy);
  return { env, args: [
    "--headless", "--remote-debugging-pipe", "--user-data-dir=" + work.profile,
    "--disable-field-trial-config", "--disable-background-networking", "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows", "--disable-back-forward-cache", "--disable-component-update",
    "--disable-component-extensions-with-background-pages", "--no-default-browser-check", "--disable-default-apps",
    "--disable-dev-shm-usage", "--disable-extensions", "--disable-renderer-backgrounding",
    "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,MediaRouter,PaintHolding," +
      "AvoidCorsURLLoaderRestartOnRedirect,OptimizationHints,NetworkTimeServiceQuerying,AimEnabled,PreconnectToSearch",
    "--enable-features=CDPScreenshotNewSurface,SkipListAccountsWithoutGaiaCookies",
    "--force-color-profile=srgb", "--metrics-recording-only", "--no-first-run", "--password-store=basic",
    "--no-service-autorun", "--disable-search-engine-choice-screen", "--disable-sync", "--mute-audio",
    ...(process.env.NODE_ENV === "test" && process.env.AO_TEST_PAGE_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
    ...args, "about:blank",
  ] };
}

// Enough for a 50 MiB PDF in base64 plus framing. Split on bytes before decoding
// UTF-8, and concatenate only once even for a large, highly fragmented message.
const MAX_FRAME = 72 * 1024 * 1024;
// 1280 × 16,384 RGBA is 80 MiB, or 106⅔ MiB in base64. Allow room for
// PNG filters, zlib expansion, chunks and JSON before applying the storage limit.
const MAX_SCREENSHOT_FRAME = 112 * 1024 * 1024;

function pipe(input: Writable, output: Readable, finish: () => void, lost: () => void): ConnectOverCDPTransport {
  let chunks: Buffer[] = [];
  let size = 0;
  let screenshotId: number | undefined;
  const transport: ConnectOverCDPTransport = {
    send(message) {
      if (input.destroyed) {
        // Node destroys a lost pipe before it emits "close", and Playwright can write in between.
        lost();
        queueMicrotask(() => transport.onclose?.());
        return;
      }
      if ("method" in message && message.method === "Page.captureScreenshot" &&
          "id" in message && typeof message.id === "number") screenshotId = message.id;
      input.write(JSON.stringify(message) + "\0");
    },
    close: finish,
  };
  output.on("data", (data: Buffer) => {
    try {
      let offset = 0;
      while (offset < data.length && !output.destroyed) {
        const end = data.indexOf(0, offset);
        const part = data.subarray(offset, end < 0 ? data.length : end);
        size += part.length;
        const limit = screenshotId === undefined ? MAX_FRAME : MAX_SCREENSHOT_FRAME;
        if (size > limit || chunks.length >= 65_536) return finish();
        chunks.push(part);
        if (end < 0) break;
        const message = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
        if (!message || typeof message !== "object" || Array.isArray(message)) return finish();
        if (screenshotId !== undefined && message.id === screenshotId) screenshotId = undefined;
        else if (size > MAX_FRAME) return finish();
        chunks = [];
        size = 0;
        void Promise.resolve(transport.onmessage?.(message)).catch(finish);
        offset = end + 1;
      }
    } catch { finish(); }
  });
  return transport;
}

/** The caller verifies found immediately before launch and owns the proxy and whole-run deadline. */
export async function startOwnedBrowser({ found, workRoot, proxy, stop, onSpawn }: {
  found: BrowserFound; workRoot: string; proxy: FetchProxy; stop: AbortSignal; onSpawn?: (pid: number) => void;
}): Promise<OwnedBrowser> {
  let work: WorkFolder | undefined;
  let child: ChildProcess | undefined;
  let transport: ConnectOverCDPTransport | undefined;
  let dispose: (() => void) | undefined;
  let listener: ReturnType<typeof addAbortListener> | undefined;
  let finished = false;
  let cleaned = false;
  let exited: Promise<void> | undefined;
  let pipeLost = false;
  let code: BrowserStartFailure = "crashed";
  let interrupt!: () => void;
  const interrupted = new Promise<void>(resolve => { interrupt = resolve; });

  function finish(): boolean {
    if (finished) return cleaned;
    finished = true;
    let success = true;
    function attempt(action: () => void) {
      try { action(); } catch { success = false; }
    }
    attempt(() => listener?.[Symbol.dispose]());
    // A dead leader can still have live renderers in its detached group.
    if (child?.pid) {
      try { process.kill(-child.pid, "SIGKILL"); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") success = false;
      }
    }
    for (const stream of child?.stdio ?? []) attempt(() => stream?.destroy());
    attempt(() => transport?.onclose?.());
    attempt(() => dispose?.());
    attempt(() => work?.removeSync());
    cleaned = success;
    interrupt();
    return cleaned;
  }

  try {
    stop.throwIfAborted();
    if (process.platform === "darwin") await checkMac(found.executable, stop);
    const moment = await myMoment();
    stop.throwIfAborted();
    work = makeWorkFolderSync(workRoot, moment);
    const { args, env } = switches(work, proxy);
    child = spawn(found.executable, args, {
      env, cwd: work.path, detached: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    });
    child.once("error", (err: NodeJS.ErrnoException) => {
      if (["ENOENT", "EACCES", "EPERM"].includes(err.code ?? "")) code = "not-executable";
      if (err.code === "ENOEXEC" || err.errno === -86) code = "wrong-arch";
      finish();
    });
    const shell = child;
    exited = new Promise<void>(resolve => {
      shell.once("exit", (_, signal) => {
        // An exit after finish() is this code's own kill.
        if (signal === "SIGKILL" && !finished) code = "killed";
        finish();
        resolve();
      });
    });
    const [, , , input, output] = child.stdio;
    // A lost pipe only ends the start, also when Playwright then closes the transport. finish() would kill
    // the browser before its exit says whether something else did.
    function lost() {
      pipeLost = true;
      interrupt();
    }
    for (const stream of [input, output]) {
      stream?.on("error", lost);
      stream?.once("close", lost);
    }
    const pid = child.pid;
    listener = addAbortListener(stop, finish);
    stop.throwIfAborted();
    if (!pid) {
      // Node reports an unsuccessful spawn on the next tick.
      await interrupted;
      throw Error();
    }
    if (!(input instanceof Writable) || !(output instanceof Readable)) throw Error();
    writeFileSync(join(work.path, "browser.pid"), String(pid), { flag: "wx", mode: 0o600 });
    onSpawn?.(pid);
    stop.throwIfAborted();
    transport = pipe(input, output, () => { if (!pipeLost) finish(); }, lost);

    const connect = async (pipe: ConnectOverCDPTransport, artifactsDir: string, exited: Promise<void>) => {
      const { chromium } = await import("playwright-core");
      if (finished) throw Error();
      const browser = await chromium.connectOverCDP(pipe, { artifactsDir, timeout: 30_000 });
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, permissions: [],
        acceptDownloads: false, serviceWorkers: "block",
      });
      const page = await context.newPage();
      context.on("page", other => {
        if (other !== page) void other.close().catch(finish);
      });
      context.on("dialog", dialog => { void dialog.dismiss().catch(finish); });
      dispose = await installProxyAuth(page, proxy, stop);
      if (finished) { dispose(); throw Error(); }
      return { page, pid, version: browser.version(), exited, finish };
    };
    const run = await Promise.race([connect(transport, work.tmp, exited), interrupted]);
    // Node ends a lost pipe before it emits "close".
    if (!input.writable || !output.readable) lost();
    if (!run || finished || pipeLost) throw Error();
    // The start is complete. From here on a lost pipe cleans up at once.
    void interrupted.then(finish);
    return run;
  } catch (error) {
    if (error instanceof TrialError && error.code === "quarantined") code = "quarantined";
    if (error instanceof Error && error.name === "TimeoutError") code = "no-answer";
    // EOF may precede Node's exit event on a killed shell. Wait briefly for the diagnostic
    // signal, before finish() sends its own. An abort cleans up at once and ends the wait.
    if (pipeLost && !finished) {
      await Promise.race([exited, delay(100, undefined, { ref: false, signal: stop })]).catch(() => {});
    }
    const success = finish();
    throw new OwnedBrowserError(stop.aborted || !success ? "crashed" : code);
  }
}
