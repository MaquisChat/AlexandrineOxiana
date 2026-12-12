import type { LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BROWSER_CAPTURE_LIMITS } from "../browser-capture.js";
import { launchArgs, runTrial, TRIAL_PAGE_URL, type BrowserFound } from "./browser.js";
import { makeWorkFolder, pageWorkRoot } from "./work.js";

let dir: string;
let root: string;
let found: BrowserFound;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "trial test "));
  root = pageWorkRoot(dir);
  found = { executable: process.env.AO_PAGE_BROWSER_BIN ?? join(dir, "shell"), version: "1", folder: dir, source: "override" };
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it("isolates the home, cache and temp directories and gives the browser no service credentials", async () => {
  const work = await makeWorkFolder(root);
  vi.stubEnv("AO_FAKE_SECRET", "private");
  const { args, env } = launchArgs(work);
  expect(TRIAL_PAGE_URL).toBe("https://example.com/");
  expect(env).toMatchObject({ HOME: work.home, TMPDIR: work.tmp });
  expect(Object.values(env).every(value => value.startsWith(work.path))).toBe(true);
  expect(args).toEqual(expect.arrayContaining([
    "--use-mock-keychain", "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--proxy-bypass-list=<-loopback>",
    "--disable-breakpad", "--disk-cache-size=1", "--js-flags=--max-old-space-size=512",
  ]));
  expect(args.join(" ")).not.toMatch(/--no-sandbox|remote-debugging-port/);
  work.removeSync();
});

it("maps a non-executable launch without disclosing its path and removes the work folder", async () => {
  found.executable = join(dir, "no execute");
  await writeFile(found.executable, "", { mode: 0o600 });
  await expect(runTrial(found, root)).rejects.toMatchObject({ code: "not-executable", message: "not-executable" });
  expect(await readdir(root)).toEqual([]);
});

it("reports a shell killed at launch", async () => {
  found.executable = join(dir, "killed");
  await writeFile(found.executable, "#!/bin/sh\nkill -KILL $$\n", { mode: 0o700 });
  await expect(runTrial(found, root)).rejects.toMatchObject({ code: "killed" });
  expect(await readdir(root)).toEqual([]);
});

it("does not start a trial after cancellation", async () => {
  await expect(runTrial(found, root, AbortSignal.abort())).rejects.toMatchObject({ code: "crashed" });
  expect(await readdir(dir)).toEqual([]);
});

it("stops a shell which does not answer during startup, even before Playwright has a context", async () => {
  const abort = new AbortController();
  found.executable = join(dir, "unresponsive");
  await writeFile(found.executable, "#!/bin/sh\nexec /bin/sleep 20\n", { mode: 0o700 });
  const result = expect(runTrial(found, root, abort.signal)).rejects.toMatchObject({ code: "crashed" });
  let pid = 0;
  try {
    await vi.waitFor(async () => {
      const [name] = await readdir(root);
      pid = Number(await readFile(join(root, name!, "browser.pid"), "utf8"));
      expect(pid).toBeGreaterThan(1);
    });
  } finally {
    abort.abort();
  }
  await result;
  expect(() => process.kill(pid, 0)).toThrow();
  expect(await readdir(root)).toEqual([]);
});

// Only a numeric ephemeral port can be supplied, and only with both test guards.
async function fixture(handler: RequestListener, signal?: AbortSignal) {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    vi.stubEnv("AO_TEST_PAGE_LOOPBACK", "1");
    vi.stubEnv("AO_TEST_PAGE_PORT", String(address.port));
    return await runTrial(found, root, signal);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

describe.skipIf(!process.env.AO_PAGE_BROWSER_BIN)("real browser with synthetic DNS and no outbound transport", () => {
  function intercept(addresses: string[]) {
    vi.stubEnv("AO_TEST_PAGE_LOOPBACK", "0");
    const unchecked = vi.fn().mockRejectedValue(Error());
    vi.stubGlobal("fetch", unchecked);
    const resolver: { lookup(host: string, opts: { all: true }): Promise<LookupAddress[]> } = dns;
    const lookup = vi.spyOn(resolver, "lookup").mockResolvedValue([{ address: "127.0.0.1", family: 4 }])
      .mockResolvedValueOnce(addresses.map(address => ({ address, family: isIP(address) })));
    const get = vi.spyOn(https, "get").mockImplementation(() => { throw Error(); });
    return { lookup, get, unchecked };
  }

  it.each([
    ["127.0.0.1"], ["10.1.2.3"], ["169.254.169.254"], ["::ffff:192.168.1.1"],
    ["fd00::1"], ["2001:db8::1"], ["192.0.2.1"], ["240.0.0.1"], ["invalid"], [undefined],
  ])("refuses the entire answer before connecting (%s)", async bad => {
    const { lookup, get, unchecked } = intercept(bad ? ["8.8.8.8", bad] : []);
    await expect(runTrial(found, root)).rejects.toMatchObject({ code: "page-not-loaded" });
    expect(lookup).toHaveBeenCalledWith("example.com", { all: true });
    expect(get).not.toHaveBeenCalled();
    expect(unchecked).not.toHaveBeenCalled();
  });

  it("pins the checked address, preserving the fixed path, Host and TLS name", async () => {
    const { lookup, get, unchecked } = intercept(["8.8.8.8"]);
    await expect(runTrial(found, root)).rejects.toMatchObject({ code: "page-not-loaded" });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]![0]).toMatchObject({
      hostname: "8.8.8.8", port: 443, path: "/", agent: false, servername: "example.com",
      rejectUnauthorized: true, headers: { Host: "example.com" }, signal: expect.any(AbortSignal),
    });
    expect(unchecked).not.toHaveBeenCalled();
  });
});

describe.skipIf(!process.env.AO_PAGE_BROWSER_BIN)("real browser on loopback", () => {
  it("refuses a document over the byte limit", async () => {
    await expect(fixture((_req, res) => res.end(Buffer.alloc(BROWSER_CAPTURE_LIMITS.htmlChars + 1))))
      .rejects.toMatchObject({ code: "page-not-loaded" });
  });

  it("renders one PDF page and a PNG, without loading any other resources", async () => {
    const requests: string[] = [];
    const result = await fixture((req, res) => {
      requests.push(req.url!);
      res.setHeader("Content-Type", "text/html");
      res.end('<h1>Trial</h1><img src="/image"><iframe src="/frame"></iframe><script>fetch("/script")</script>');
    });
    expect(requests).toEqual(["/"]);
    expect(result.pdfPages).toBe(1);
    expect(result.pdfBytes).toBeGreaterThan(100);
    expect(result.pictureWidth).toBe(1280);
    expect(result.pictureHeight).toBe(800);
    expect(Buffer.from(result.pictureBase64, "base64").subarray(1, 4).toString()).toBe("PNG");
    expect(await readdir(root)).toEqual([]);
  });

  it("does not follow redirects, even to the same host", async () => {
    const requests: string[] = [];
    await expect(fixture((req, res) => {
      requests.push(req.url!);
      res.writeHead(302, { location: "/other" }).end();
    })).rejects.toMatchObject({ code: "page-not-loaded" });
    expect(requests).toEqual(["/"]);
    expect(await readdir(root)).toEqual([]);
  });

  it("cleans up on abort while waiting for the page", async () => {
    const abort = new AbortController();
    await expect(fixture(() => abort.abort(), abort.signal)).rejects.toMatchObject({ code: "crashed" });
    expect(await readdir(root)).toEqual([]);
  });
});
