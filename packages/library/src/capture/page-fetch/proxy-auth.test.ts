import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import { launchArgs, PAGE_BROWSER_VERSION } from "./browser.js";
import { installProxyAuth } from "./proxy-auth.js";
import { startFetchProxy } from "./proxy.js";
import { makeWorkFolder, pageWorkRoot } from "./work.js";

const server = "http://127.0.0.1:43210";
const expected = { source: "Proxy", origin: server, realm: "page", scheme: "basic" };

function fixture() {
  const abort = new AbortController();
  const session = Object.assign(new EventEmitter(), {
    send: vi.fn(async (_method: string, _params: unknown) => ({})),
    detach: vi.fn(async () => {}),
  });
  const attach = vi.fn(async () => session);
  const close = vi.fn(async () => {});
  const page = { context: () => ({ newCDPSession: attach }), close } as unknown as Page;
  const proxy = { server, username: "dummy", password: "synthetic" };
  const install = () => installProxyAuth(page, proxy, abort.signal);
  const challenge = (authChallenge = expected, requestId = "one") =>
    session.emit("Fetch.authRequired", { requestId, authChallenge });
  return { install, challenge, session, close, abort, attach, proxy };
}

it("answers the original proxy once and cancels server, unknown, mismatched and repeated challenges", async () => {
  const { install, challenge, session, proxy } = fixture();
  const dispose = await install();
  expect(session.send).toHaveBeenCalledWith("Fetch.enable", { handleAuthRequests: true });
  session.emit("Fetch.requestPaused", { requestId: "one" });
  expect(session.send).toHaveBeenLastCalledWith("Fetch.continueRequest", { requestId: "one" });
  proxy.server = "http://127.0.0.1:43211";
  for (const mismatch of [
    { source: "Server" }, { source: "" }, { origin: proxy.server }, { origin: server + "/" },
    { realm: "Page" }, { scheme: "digest" },
  ]) {
    challenge({ ...expected, ...mismatch });
    expect(session.send).toHaveBeenLastCalledWith("Fetch.continueWithAuth", {
      requestId: "one", authChallengeResponse: { response: "CancelAuth" },
    });
  }
  challenge();
  expect(session.send).toHaveBeenLastCalledWith("Fetch.continueWithAuth", {
    requestId: "one", authChallengeResponse: { response: "ProvideCredentials", username: "dummy", password: "synthetic" },
  });
  for (const requestId of ["one", "two"]) {
    challenge(expected, requestId);
    expect(session.send).toHaveBeenLastCalledWith("Fetch.continueWithAuth", {
      requestId, authChallengeResponse: { response: "CancelAuth" },
    });
  }
  dispose();
});

it("stops immediately on abort, even when shutdown repeats or detach fails", async () => {
  const { install, abort, session, challenge } = fixture();
  const dispose = await install();
  session.detach.mockRejectedValueOnce(new Error("gone"));
  abort.abort();
  challenge();
  expect(session.eventNames()).toEqual([]);
  expect(session.detach).toHaveBeenCalledTimes(1);
  expect(session.send).toHaveBeenCalledTimes(1);

  dispose();
  challenge();
  expect(session.eventNames()).toEqual([]);
  expect(session.detach).toHaveBeenCalledTimes(1);
  expect(session.send).toHaveBeenCalledTimes(1);
});

it("does not attach after abort or enable a session returned after abort", async () => {
  const { install, abort, attach, session } = fixture();
  const pending = install();
  abort.abort();
  await expect(pending).rejects.toThrow();
  await expect(install()).rejects.toThrow();
  expect(attach).toHaveBeenCalledTimes(1);
  expect(session.detach).toHaveBeenCalledTimes(1);
  expect(session.send).not.toHaveBeenCalled();
});

it("rejects installation if aborted during Fetch.enable even when the command succeeds", async () => {
  const { install, abort, session, challenge } = fixture();
  session.send.mockImplementationOnce(async () => {
    abort.abort(new Error("synthetic protocol details"));
    return {};
  });

  const pending = install();
  await expect(pending).rejects.toThrow(/^proxy-auth$/);
  await expect(pending).rejects.not.toHaveProperty("cause");
  expect(session.detach).toHaveBeenCalledOnce();
  expect(session.eventNames()).toEqual([]);
  challenge();
  expect(session.send).toHaveBeenCalledOnce();
  expect(session.send).toHaveBeenCalledWith("Fetch.enable", { handleAuthRequests: true });
});

it("rejects failed installation without returning protocol details", async () => {
  const { install, session } = fixture();
  session.send.mockRejectedValueOnce(new Error("synthetic"));
  await expect(install()).rejects.toThrow(/^proxy-auth$/);
  expect(session.eventNames()).toEqual([]);
  expect(session.detach).toHaveBeenCalledOnce();
});

it.each(["auth", "request", "disconnect"])("closes the page on %s failure after startup", async failure => {
  const { install, session, close, challenge } = fixture();
  await install();
  session.send.mockRejectedValueOnce(new Error("synthetic"));
  if (failure === "auth") challenge();
  else if (failure === "request") session.emit("Fetch.requestPaused", { requestId: "one" });
  else session.emit("close");
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(session.eventNames()).toEqual([]);
  challenge();
  expect(session.send.mock.calls.length).toBe(failure === "disconnect" ? 1 : 2);
});

describe.skipIf(!process.env.AO_PAGE_BROWSER_BIN)("R865 with the pinned browser and loopback fixtures", () => {
  it.each(["http", "https"] as const)("starts with %s and keeps proxy credentials out of both origins", async first => {
    const dir = mkdtempSync(join(tmpdir(), "ao-auth-"));
    const cleanup: Array<() => unknown> = [];
    try {
      const work = await makeWorkFolder(pageWorkRoot(dir));
      const keyFile = join(dir, "key");
      const certFile = join(dir, "cert");
      execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-x509", "-keyout", keyFile,
        "-out", certFile, "-subj", "/CN=127.0.0.1", "-days", "1"], { stdio: "ignore" });
      const cert = readFileSync(certFile);
      const key = new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" });
      const spki = createHash("sha256").update(key).digest("base64");
      const origins = { http: "", https: "" };
      const ports: number[] = [];
      const hits: string[] = [];
      let leaked = false;
      for (const scheme of ["http", "https"] as const) {
        const handle: http.RequestListener = (req, res) => {
          hits.push(scheme + req.url);
          leaked ||= req.rawHeaders.some((v, i) => i % 2 === 0 && /^(proxy-)?authorization$/i.test(v));
          if (req.url === "/redirect") {
            res.writeHead(302, { Location: origins[scheme === "http" ? "https" : "http"] + "/challenge" });
          } else if (req.url === "/challenge") {
            // Intentionally use the same realm as the proxy.
            res.writeHead(401, { "WWW-Authenticate": 'Basic realm="page"', "Content-Type": "text/html" });
          } else res.writeHead(200, { "Content-Type": "text/html" });
          res.end(`<title>Fixture ${res.statusCode}</title>`);
        };
        const origin = scheme === "http" ? http.createServer(handle) :
          https.createServer({ key: readFileSync(keyFile), cert }, handle);
        await new Promise<void>(resolve => origin.listen(0, "127.0.0.1", resolve));
        cleanup.push(() => {
          origin.closeAllConnections();
          return new Promise<void>(resolve => origin.close(() => resolve()));
        });
        const port = (origin.address() as net.AddressInfo).port;
        ports.push(port);
        origins[scheme] = scheme + "://127.0.0.1:" + port;
      }
      const proxy = await startFetchProxy({
        allowLoopback: false, maxBytes: 1_000_000, maxRequests: 100, testOnlyPublicLoopbackPorts: ports,
        resolve: async () => [],
        testOnlyConnect(ip, port) {
          if (ip !== "127.0.0.1" || !ports.includes(port)) throw new Error("unexpected destination");
          return net.connect(port, ip);
        },
      });
      cleanup.push(() => proxy.close());
      const { args, env } = launchArgs(work, proxy);
      const context = await chromium.launchPersistentContext(work.profile, {
        executablePath: process.env.AO_PAGE_BROWSER_BIN, proxy: { server: proxy.server }, env,
        chromiumSandbox: !(process.env.NODE_ENV === "test" && process.env.AO_TEST_PAGE_NO_SANDBOX === "1"),
        serviceWorkers: "block", acceptDownloads: false,
        args: [...args.filter(arg => !arg.startsWith("--proxy-server=")), "--ignore-certificate-errors-spki-list=" + spki],
      });
      cleanup.push(() => context.close());
      const page = context.pages()[0]!;
      const version = await context.newCDPSession(page);
      expect((await version.send("Browser.getVersion")).product.split("/").pop()).toBe(PAGE_BROWSER_VERSION);
      await version.detach();
      cleanup.push(await installProxyAuth(page, proxy, new AbortController().signal));
      for (const scheme of [first, first === "http" ? "https" : "http"] as const) {
        for (const path of ["/ok", "/challenge", "/redirect", "/after"]) {
          const status = path === "/challenge" || path === "/redirect" ? 401 : 200;
          const response = await page.goto(origins[scheme] + path, { timeout: 4_000 });
          expect(leaked).toBe(false);
          expect(response?.status()).toBe(status);
          expect(await page.title()).toBe("Fixture " + status);
        }
      }
      expect(proxy.stats().requests).toBeGreaterThanOrEqual(6);
      expect(hits).toHaveLength(10);
      for (const scheme of ["http", "https"]) {
        expect(hits.filter(hit => hit === scheme + "/challenge")).toHaveLength(2);
      }
    } finally {
      for (const dispose of cleanup.reverse()) await dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
