import { execFile, type ChildProcess } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import dns from "node:dns/promises";
import { once } from "node:events";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { BrowserContext, Page } from "playwright-core";
import { BROWSER_CAPTURE_LIMITS } from "../browser-capture.js";
import { addressAllowed } from "./address.js";
import type { BrowserFound } from "./locate.js";
import { makeWorkFolder, type WorkFolder } from "./work.js";

export { locateBrowser, PAGE_BROWSER_VERSION, type BrowserFound } from "./locate.js";

export const TRIAL_PAGE_URL = "https://example.com/";
const START_MS = 30_000;
const NAV_MS = 30_000;
const BUDGET_MS = 90_000;
export type BrowserStartFailure = "quarantined" | "killed" | "wrong-arch" | "not-executable" | "no-answer" | "crashed";
type Failure = BrowserStartFailure | "page-not-loaded" | "no-pdf" | "no-picture";

export class TrialError extends Error {
  constructor(readonly code: Failure) {
    super(code);
  }
}

export interface TrialResult {
  version: string;
  pdfBytes: number;
  pdfPages: number;
  pictureWidth: number;
  pictureHeight: number;
  pictureBase64: string;
  seconds: number;
  signature: string;
  quarantined: boolean;
}

export function launchArgs(work: WorkFolder, proxy?: { server: string; username: string; password: string }) {
  return {
    args: [
      "--use-mock-keychain", "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--proxy-bypass-list=<-loopback>",
      "--disable-breakpad", "--disk-cache-size=1", "--js-flags=--max-old-space-size=512",
      // R865: no proxy credentials in launch options or command line.
      ...(proxy ? [`--proxy-server=${proxy.server}`] : ["--no-proxy-server"]),
    ],
    env: { HOME: work.home, TMPDIR: work.tmp, XDG_CACHE_HOME: work.tmp, XDG_CONFIG_HOME: work.home },
  };
}

export async function checkMac(executable: string, signal: AbortSignal) {
  if (process.platform !== "darwin") return "not checked";
  const run = promisify(execFile);
  const options = { signal, timeout: 3_000, encoding: "utf8" as const };
  const quarantine = await run("/usr/bin/xattr", ["-p", "com.apple.quarantine", executable], options)
    .then(() => true, () => false);
  if (quarantine) throw new TrialError("quarantined");
  const signature = await run("/usr/bin/codesign", ["-dv", executable], options).catch(() => undefined);
  return signature?.stderr.match(/^(?:Authority=.+|Signature=adhoc)$/m)?.[0] ?? "not checked";
}

// Playwright exposes no child handle while starting. Node's child_process channel
// publishes before spawn, so match on the spawn event when args and PID exist.
// Playwright starts a new process group on macOS and Linux (also for the pipe).
function watchLaunch(work: WorkFolder, signal: AbortSignal) {
  let child: ChildProcess | undefined;
  let recorded = false;
  function stop() {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    try { process.kill(-child.pid, "SIGKILL"); } catch { /* already exited */ }
  }
  const launches = channel("child_process");
  function observe(message: unknown) {
    const candidate = (message as { process: ChildProcess }).process;
    candidate.once("spawn", () => {
      if (!candidate.pid || !candidate.spawnargs.includes(`--user-data-dir=${work.profile}`) ||
          !candidate.spawnargs.includes("--remote-debugging-pipe")) return;
      child = candidate;
      if (signal.aborted) return stop();
      try {
        writeFileSync(join(work.path, "browser.pid"), String(child.pid), { flag: "wx", mode: 0o600 });
        recorded = true;
      } catch {
        stop();
      }
    });
  }
  launches.subscribe(observe);
  signal.addEventListener("abort", stop, { once: true });
  return {
    endLaunch: () => launches.unsubscribe(observe),
    killed: () => recorded && child?.signalCode === "SIGKILL",
    recorded: () => recorded,
  };
}

function startFailure(error: unknown, killed: boolean): Failure {
  const message = error instanceof Error ? error.message : "";
  if (error instanceof Error && error.name === "TimeoutError") return "no-answer";
  if (killed) return "killed";
  if (/EACCES|EPERM/.test(message)) return "not-executable";
  if (/ENOEXEC|Unknown system error -86|Bad CPU type/.test(message)) return "wrong-arch";
  return "crashed";
}

function trialUrl(): string {
  if (process.env.NODE_ENV !== "test" || process.env.AO_TEST_PAGE_LOOPBACK !== "1") return TRIAL_PAGE_URL;
  const port = Number(process.env.AO_TEST_PAGE_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TrialError("page-not-loaded");
  return `http://127.0.0.1:${port}/`;
}

async function trialDocument(signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  const url = trialUrl();
  let response: IncomingMessage;
  if (url === TRIAL_PAGE_URL) {
    const { hostname, pathname } = new URL(TRIAL_PAGE_URL);
    const answers = await Promise.race([
      dns.lookup(hostname, { all: true }),
      once(signal, "abort").then(() => { throw new TrialError("page-not-loaded"); }),
    ]);
    signal.throwIfAborted();
    const first = answers[0];
    if (!first || !answers.every(({ address }) => addressAllowed(address, false))) {
      throw new TrialError("page-not-loaded");
    }
    // Connect by literal IP. Only TLS and HTTP use the original name.
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      https.get({
        hostname: first.address, port: 443, path: pathname, agent: false, signal,
        servername: hostname, rejectUnauthorized: true, headers: { Host: hostname },
      }, resolve).on("error", reject);
    });
  } else {
    // trialUrl's only alternative is the doubly guarded loopback fixture.
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      http.get(url, { agent: false, signal }, resolve).on("error", reject);
    });
  }
  try {
    if (response.statusCode !== 200) throw new TrialError("page-not-loaded");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.byteLength;
      if (size > BROWSER_CAPTURE_LIMITS.htmlChars) throw new TrialError("page-not-loaded");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally {
    response.destroy();
  }
}

// Chromium's resolver is deliberately disabled. route.continue would also
// follow redirects outside route interception. Supply only the fixed document,
// without forwarding browser headers, cookies, redirect responses or response headers.
async function openTrial(context: BrowserContext, page: Page, signal: AbortSignal) {
  const url = trialUrl();
  let requested = false;
  await context.route("**/*", async route => {
    const request = route.request();
    if (requested || request.url() !== url || !request.isNavigationRequest() ||
        request.frame() !== page.mainFrame() || request.method() !== "GET") return route.abort();
    requested = true;
    try {
      const body = await trialDocument(signal);
      await route.fulfill({
        body, contentType: "text/html; charset=utf-8",
        headers: { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'" },
      });
    } catch {
      await route.abort().catch(() => {});
    }
  });
  const response = await page.goto(url, { waitUntil: "load", timeout: NAV_MS });
  if (!response?.ok() || page.url() !== url) throw new TrialError("page-not-loaded");
}

async function countPages(pdf: Buffer) {
  if (!pdf.length || pdf.length > 50 * 1024 * 1024) throw new TrialError("no-pdf");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(pdf), useWorkerFetch: false, disableFontFace: true, useWasm: false });
  try {
    const { numPages } = await task.promise;
    if (!numPages || numPages > 100) throw new TrialError("no-pdf");
    return numPages;
  } finally {
    await task.destroy();
  }
}

export async function runTrial(found: BrowserFound, root: string, signal?: AbortSignal): Promise<TrialResult> {
  const start = performance.now();
  const done = new AbortController();
  const budget = AbortSignal.timeout(BUDGET_MS);
  const stop = AbortSignal.any(signal ? [signal, budget, done.signal] : [budget, done.signal]);
  let work: WorkFolder | undefined;
  let context: BrowserContext | undefined;
  let stage: Failure = "crashed";
  try {
    stop.throwIfAborted();
    const signature = await checkMac(found.executable, stop);
    const { chromium } = await import("playwright-core");
    work = await makeWorkFolder(root);
    stop.throwIfAborted();
    const monitor = watchLaunch(work, stop);
    try {
      context = await chromium.launchPersistentContext(work.profile, {
        ...launchArgs(work), executablePath: found.executable, timeout: START_MS, headless: true,
        chromiumSandbox: !(process.env.NODE_ENV === "test" && process.env.AO_TEST_PAGE_NO_SANDBOX === "1"),
        artifactsDir: work.tmp, downloadsPath: work.tmp, acceptDownloads: false, serviceWorkers: "block",
        javaScriptEnabled: false, offline: true, permissions: [], viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1,
        handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      });
    } catch (error) {
      throw new TrialError(startFailure(error, monitor.killed()));
    } finally {
      monitor.endLaunch();
    }
    stop.throwIfAborted();
    if (!monitor.recorded()) throw new TrialError("crashed");
    const page = context.pages()[0] ?? await context.newPage();
    page.once("crash", () => done.abort());
    context.once("close", () => done.abort());
    stage = "page-not-loaded";
    await openTrial(context, page, stop);
    stage = "no-pdf";
    await page.emulateMedia({ media: "screen" });
    const pdf = await page.pdf({ format: "A4", printBackground: true });
    const pdfPages = await countPages(pdf);
    stop.throwIfAborted();
    stage = "no-picture";
    const png = await page.screenshot({ type: "png", fullPage: true, clip: { x: 0, y: 0, width: 1280, height: 16_384 } });
    if (png.length > BROWSER_CAPTURE_LIMITS.screenshotBytes ||
        !png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw new TrialError(stage);
    const pictureWidth = png.readUInt32BE(16);
    const pictureHeight = png.readUInt32BE(20);
    if (!pictureWidth || !pictureHeight) throw new TrialError(stage);
    stop.throwIfAborted();
    return {
      version: context.browser()?.version() ?? found.version, signature, quarantined: false,
      pdfBytes: pdf.length, pdfPages, pictureWidth, pictureHeight, pictureBase64: png.toString("base64"),
      seconds: Math.round((performance.now() - start) / 100) / 10,
    };
  } catch (error) {
    if (stop.aborted) throw new TrialError("crashed");
    throw error instanceof TrialError ? error : new TrialError(stage);
  } finally {
    done.abort();
    await context?.close().catch(() => {});
    try { work?.removeSync(); } catch { throw new TrialError("crashed"); }
  }
}
