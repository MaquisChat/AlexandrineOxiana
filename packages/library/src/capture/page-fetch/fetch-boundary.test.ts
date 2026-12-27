import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fetchPage, PageFetchEnded } from "./fetch.js";
import * as proxy from "./proxy.js";
import { checkBrowserBeforeStart } from "./verify.js";
import { pageWorkRoot } from "./work.js";

afterEach(() => { vi.restoreAllMocks(); });

async function origin(handler: RequestListener) {
  let connections = 0;
  const server = createServer(handler);
  // Count TCP accepts, including CONNECT tunnels or upgrades that never produce HTTP requests.
  server.on("connection", () => { connections++; });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => { server.close(); server.closeAllConnections(); });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  return { port: address.port, url: "http://127.0.0.1:" + address.port, connections: () => connections };
}

async function canary() {
  return origin((_req, res) => res.end("unexpected"));
}

async function connectAndClose(port: number) {
  const socket = connect(port, "127.0.0.1");
  socket.end();
  await once(socket, "close");
}

async function expectNoBrowserConnections(target: Awaited<ReturnType<typeof canary>>) {
  expect(target.connections()).toBe(0);
  // A connection made just before fetch settled may still be queued for accept.
  // Wait for the same listener to accept and close our sentinel. It must be the only one.
  await connectAndClose(target.port);
  expect(target.connections()).toBe(1);
}

it("counts a direct connection even when no HTTP request is sent", async () => {
  const target = await canary();
  await connectAndClose(target.port);
  expect(target.connections()).toBe(1);
});

async function fixture(part: "redirect" | "image" | "fetch" | "frame" | "WebSocket" | "window", privateAddress: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "ao-boundary-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const check = await checkBrowserBeforeStart(dir, process.env);
  if (!check.ok) throw Error(check.code);
  const target = await canary();
  const url = target.url + "/restricted?token=canary-secret";
  const markup = {
    image: `<img src="${url}">`,
    fetch: `<script>fetch("${url}").catch(() => {})</script>`,
    frame: `<iframe src="${url}"></iframe>`,
    window: `<script>open("${url}")</script>`,
    WebSocket: `<script>window.socket = new WebSocket("${url.replace("http:", "ws:")}")</script>`,
  };
  const site = await origin((_req, res) => {
    if (part === "redirect") {
      res.writeHead(302, { Location: url }).end();
    } else {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><title>Article</title><p>${"article ".repeat(40)}</p>${markup[part]}`);
    }
  });

  let filter: proxy.FetchProxy | undefined;
  if (privateAddress) {
    // Permit both ports but treat only the article as public. The port test uses the driver unchanged.
    const start = proxy.startFetchProxy;
    vi.spyOn(proxy, "startFetchProxy").mockImplementation(async (options) => {
      filter = await start({
        ...options, allowLoopback: false, resolve: async () => [],
        testOnlyPublicLoopbackPorts: [site.port], testOnlyExtraPorts: [target.port],
      });
      return filter;
    });
  }
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const run = () => fetchPage(site.url + "/article?token=source-secret", {
    found: check.found, workRoot: pageWorkRoot(dir), allowLoopback: true, stop: controller.signal,
  });
  return { site, target, run, refused: () => filter?.stats().refused };
}

describe.skipIf(!process.env.AO_PAGE_BROWSER_BIN || process.env.AO_TEST_PAGE_LOOPBACK !== "1")("Chromium through the filtering proxy", () => {
  it.each(["private-address", "port"] as const)("ends a redirect with %s and no address in the error", async (end) => {
    const f = await fixture("redirect", end === "private-address");
    const error = await f.run().catch((reason: unknown) => reason);
    expect(f.site.connections()).toBeGreaterThan(0);
    await expectNoBrowserConnections(f.target);
    expect(error).toBeInstanceOf(PageFetchEnded);
    expect(error).toMatchObject({ end });
    if (end === "private-address") expect(f.refused()).toContainEqual({ reason: end, mainFrame: true });
    expect([String(error), JSON.stringify(error), (error as Error).stack].join(" "))
      .not.toMatch(/127\.0\.0\.1|source-secret|canary-secret/);
  });

  it.each(["image", "fetch", "frame", "WebSocket", "window"] as const)("refuses a private %s and keeps the article", async (part) => {
    const f = await fixture(part, true);
    const page = await f.run();
    await expectNoBrowserConnections(f.target);
    expect(f.refused()).toContainEqual({ reason: "private-address", mainFrame: false });
    expect(page).toMatchObject({ status: 200, title: "Article", notes: ["parts-refused"] });
  });
});
