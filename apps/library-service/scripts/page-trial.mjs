#!/usr/bin/env node
// Stage 3 trial, removed in T7. Mac CI: --app "$APP_DEBUG" uses all three helpers
// from the app. Linux: --service <built folder> requires NODE_ENV=test,
// AO_TEST_PAGE_LOOPBACK=1 and a verified AO_PAGE_BROWSER_BIN. No worker or download.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { normaliseText } from "../../../scripts/notices/licence-texts.mjs";

const PIN = "158.0.8127.107";
const mac = process.platform === "darwin";
let stage = "setup";
let errorCode;

class DownloadUnavailable extends Error {}

function check(ok) {
  if (!ok) throw new Error(stage);
}

function checkPackage(service) {
  stage = "checking Playwright and notices";
  const dir = join(service, "node_modules", "playwright-core");
  const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const texts = readFileSync(join(service, "licences", "THIRD-PARTY-LICENCES.txt"), "utf8");
  for (const file of ["LICENSE", "NOTICE", "ThirdPartyNotices.txt", "lib/serverRegistry.js.LICENSE", "lib/utilsBundle.js.LICENSE", "lib/webp_codec.LICENSE"]) {
    const original = readFileSync(join(dir, file), "utf8");
    check(original.trim() && texts.includes(normaliseText(original)));
    check(readFileSync(join(service, "licences", "npm", `playwright-core@${version}`, file), "utf8") === original);
  }
}

async function exercise(request) {
  if (mac) {
    stage = "installing the pinned browser";
    let { job } = await request("/tools/page-browser/install", "POST");
    const path = `/tools/jobs/${encodeURIComponent(job.jobId)}`;
    while (job.status === "running") {
      await delay(500);
      ({ job } = await request(path));
    }
    // Only this worker download failure is non-blocking. Certificate, checksum,
    // unpack, self-check and browser errors must still fail the workflow.
    if (job.status === "failed" && job.error?.code === "TOOL_DOWNLOAD_FAILED") throw new DownloadUnavailable();
    errorCode = job.error?.code;
    check(job.status === "done" && job.result?.installed?.includes("page-browser"));
  }
  stage = "running the fixed page trial";
  const path = "/tools/page-browser/trial";
  const { trialId } = await request(path, "POST", "{}");
  check(trialId);
  let status;
  do {
    await delay(250);
    status = await request(path);
  } while (status.running);
  errorCode = status.error?.code;
  check(status.trialId === trialId && status.result && !status.error);
  stage = "checking the PDF and picture";
  const result = status.result;
  check(result.version === PIN && result.quarantined === false);
  check(Number.isSafeInteger(result.pdfBytes) && result.pdfBytes > 0 && result.pdfPages === 1);
  const png = Buffer.from(result.pictureBase64, "base64");
  check(png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a");
  check(result.pictureWidth === 1280 && result.pictureHeight > 0);
  check(png.readUInt32BE(16) === result.pictureWidth && png.readUInt32BE(20) === result.pictureHeight);
  return result;
}

async function runService(node, service, env) {
  stage = "starting the built service";
  const token = randomBytes(32).toString("hex");
  const child = spawn(node, ["--max-old-space-size=512", "service.mjs"], { cwd: service, env, stdio: ["pipe", "pipe", "ignore"] });
  const closed = new Promise(resolveClose => child.once("close", resolveClose));
  const stop = new AbortController();
  child.on("error", () => stop.abort());
  child.stdin.on("error", () => stop.abort());
  child.on("exit", () => stop.abort());
  const lines = createInterface({ input: child.stdout });
  const deadline = setTimeout(() => stop.abort(), 6 * 60_000);
  try {
    const ready = new Promise((resolvePort, reject) => {
      stop.signal.addEventListener("abort", () => reject(new Error(stage)), { once: true });
      lines.on("line", line => {
        const match = /^AO_SERVICE_READY port=(\d+)$/.exec(line);
        if (match) resolvePort(Number(match[1]));
      });
    });
    child.stdin.write(token + "\n");
    const port = await ready;
    const result = await exercise(async (path, method = "GET", body) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method, body, redirect: "error", signal: stop.signal,
        headers: { authorization: `Bearer ${token}`, origin: "tauri://localhost", ...(body && { "content-type": "application/json" }) },
      });
      const data = await response.json();
      if (!response.ok) errorCode = data.error?.code;
      check(response.ok);
      return data;
    });
    stage = "checking cleanup";
    check(readdirSync(join(env.AO_CONFIG_DIR, "page-work")).length === 0);
    return result;
  } finally {
    clearTimeout(deadline);
    child.stdin.end();
    const force = setTimeout(() => child.kill("SIGKILL"), 20_000);
    const code = await closed;
    clearTimeout(force);
    check(code === 0);
  }
}

async function main() {
  const [, , mode, folder] = process.argv;
  check(process.argv.length === 4 && folder);
  if (mac) check(mode === "--app" && process.arch === "arm64");
  else check(process.platform === "linux" && mode === "--service" && process.env.NODE_ENV === "test" &&
    process.env.AO_TEST_PAGE_LOOPBACK === "1" && isAbsolute(process.env.AO_PAGE_BROWSER_BIN ?? ""));
  const resources = resolve(folder, "Contents", "Resources");
  const service = mac ? join(resources, "library-service") : resolve(folder);
  checkPackage(service);
  const root = mkdtempSync(join(realpathSync(tmpdir()), "ao-page-trial-"));
  let fixture;
  try {
    const env = {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: root, TMPDIR: root,
      AO_CONFIG_DIR: join(root, "config"), AO_TOOLS_DIR: join(root, "tools"), AO_MODELS_DIR: join(root, "models"),
    };
    for (const dir of [env.AO_CONFIG_DIR, env.AO_TOOLS_DIR, env.AO_MODELS_DIR]) mkdirSync(dir, { mode: 0o700 });
    if (mac) {
      env.AO_WORKER_BIN = join(resources, "ao-worker", "ao-worker");
    } else {
      stage = "serving the loopback fixture";
      let hits = 0;
      fixture = createServer((req, res) => {
        if (req.method !== "GET" || req.url !== "/") return res.writeHead(404).end();
        hits++;
        res.end("<!doctype html><title>Trial</title><h1>Local fixture</h1>");
      });
      fixture.listen(0, "127.0.0.1");
      await once(fixture, "listening");
      Object.assign(env, {
        NODE_ENV: "test", AO_NO_WORKER: "1", AO_PAGE_BROWSER_BIN: process.env.AO_PAGE_BROWSER_BIN,
        AO_TEST_PAGE_LOOPBACK: "1", AO_TEST_PAGE_PORT: String(fixture.address().port),
        AO_TEST_PAGE_NO_SANDBOX: process.env.AO_TEST_PAGE_NO_SANDBOX === "1" ? "1" : "0",
      });
      const result = await runService(process.execPath, service, env);
      check(hits === 1);
      return result;
    }
    return await runService(join(resources, "node", "node"), service, env);
  } finally {
    fixture?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

let summary;
try {
  const result = await main();
  const signature = /^(Authority=[\w .(),:-]+|Signature=adhoc)$/.test(result.signature) ? result.signature : "not checked";
  summary = `passed, browser ${PIN}, 1-page PDF (${result.pdfBytes} bytes), PNG ${result.pictureWidth}×${result.pictureHeight}, signature ${signature}, no quarantine`;
} catch (error) {
  if (error instanceof DownloadUnavailable) {
    summary = "skipped, the worker could not download the browser (TOOL_DOWNLOAD_FAILED)";
  } else {
    summary = `failed while ${stage}` + (/^[a-zA-Z_-]{1,64}$/.test(errorCode ?? "") ? ` (${errorCode})` : "");
    process.exitCode = 1;
  }
}
console.log(`Page browser trial: ${summary}`);
if (mac && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Page browser trial\n\n${summary}\n`);
