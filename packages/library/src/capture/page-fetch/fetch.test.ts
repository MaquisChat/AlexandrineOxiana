import { once, type EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as owner from "./owned-browser.js";
import * as proxy from "./proxy.js";
import { checkBrowserBeforeStart } from "./verify.js";
import { pageWorkRoot } from "./work.js";

const article = "<title>Article</title>" + "example ".repeat(40);
describe.skipIf(!process.env.AO_PAGE_BROWSER_BIN || process.env.AO_TEST_PAGE_LOOPBACK !== "1")("one page", () => {
  const site = createServer((req, res) => {
    const path = req.url!;
    if (path === "/disconnect" || path === "/502" && req.headers["sec-fetch-dest"] === "image") return req.socket.destroy();
    if (path === "/first") return res.writeHead(302, { location: "/next" }).end();
    if (path === "/next") return res.writeHead(307, { location: "/article#here" }).end();
    if (path === "/frame-download") return res.end(article + '<iframe src="/download"></iframe>');
    if (path === "/download") return res.writeHead(200, { "Content-Disposition": "attachment" }).end("payload");
    if (path === "/slow") return;
    if (path === "/big") return res.end(article + '<img src="/asset">');
    if (path === "/asset") return res.end(Buffer.alloc(256 * 1024));
    if (path === "/image-port") return res.end(article + '<img src="http://127.0.0.1:25/">');
    if (path === "/image-fails") return res.end(article + '<img src="/disconnect">');
    if (path === "/port") return res.writeHead(302, { location: "http://127.0.0.1:25/" }).end();
    if (path === "/hash") return res.end(article + '<script>setTimeout(()=>history.replaceState(null,"","#sec"),50)</script>');
    if (path === "/rewrite") return res.end(article + '<script>setTimeout(()=>history.replaceState(null,"","/article"),50)</script>');
    if (path === "/reload") return res.end(article + '<script>setTimeout(()=>location.reload(),50)</script>');
    if (path === "/private") return res.writeHead(302, { location: "http://192.0.2.1/" }).end();
    if (path === "/stuck") return res.end(article + '<img src="/slow">');
    if (path === "/replacement") return res.end(article + '<script>setTimeout(()=>location="/article",50)</script>');
    if (path === "/blank") return res.end(article + '<script>setTimeout(()=>location="about:blank",50)</script>');
    if (path === "/window") return res.end(article + '<script>open("/next")</script>');
    if (path === "/late-window") return res.end(article + '<script>addEventListener("load",()=>setTimeout(()=>open("/next"),50))</script>');
    if (path === "/401") res.setHeader("WWW-Authenticate", 'Basic realm="origin"');
    if (/^\/\d+$/.test(path)) res.statusCode = Number(path.slice(1));
    res.setHeader("Content-Type", "text/html");
    res.end(article + (path === "/502" ? '<img src="/502">' : ""));
  });
  let base: string, dir: string;
  const controller = () => new AbortController().signal;
  async function run(path: string) {
    const { fetchPage } = await import("./fetch.js");
    const check = await checkBrowserBeforeStart(dir, process.env);
    if (!check.ok) throw Error(check.code);
    return fetchPage(base + path, { workRoot: pageWorkRoot(dir), allowLoopback: true, found: check.found, stop: controller() });
  }
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "one page "));
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    const addr = site.address();
    if (!addr || typeof addr === "string") throw Error();
    base = "http://127.0.0.1:" + addr.port;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    site.close();
    site.closeAllConnections();
    await once(site, "close");
    try { expect(readdirSync(pageWorkRoot(dir))).toEqual([]); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("follows the main redirect chain and returns all three renditions", async () => {
    const start = vi.spyOn(proxy, "startFetchProxy");
    const page = await run("/first");
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ maxBytes: 100 * 1024 * 1024, maxRequests: 2000 }));
    expect(page).toMatchObject({
      requestedUrl: base + "/first", finalUrl: base + "/article#here", redirects: 2, status: 200,
      title: "Article", pdfPages: 1, pngSize: { width: 1280, height: 800 }, notes: [],
    });
    expect(page.browserVersion).toMatch(/^\d+\./);
    expect(page.html).toContain("example ");
    expect(page.png?.length).toBeGreaterThan(0);
    expect(page.pdf?.length).toBeGreaterThan(0);
  });

  it.each([401, 403, 404, 429, 451, 502])("saves an origin's %i", async status => {
    const result = await run("/" + status);
    expect(result.status).toBe(status);
    expect(result.notes).toContain("error-status");
    expect(result.notes.includes("looks-blocked")).toBe([401, 403, 429, 451].includes(status));
    expect(result.title).toBe("Article");
  });

  it.each(["/image-port", "/image-fails"])("reports only a blocked image port (%s)", async path => {
    const page = await run(path);
    expect(page.notes.includes("parts-refused")).toBe(path === "/image-port");
  });

  it("keeps the article when its iframe attempts a download", async () => {
    const page = await run("/frame-download");
    expect(page).toMatchObject({ finalUrl: base + "/frame-download", title: "Article", status: 200 });
  });

  it("keeps a same-document fragment change during settling", async () => {
    const page = await run("/hash");
    expect(page).toMatchObject({ requestedUrl: base + "/hash", finalUrl: base + "/hash#sec",
      title: "Article", redirects: 0, status: 200, notes: [] });
  });

  // R1170 changed R1061 (2): a page may rewrite its own address and lead to further documents while it opens.
  it.each([["/rewrite", "/rewrite", 0], ["/replacement", "/article", 1]])("saves %s, which moves while it opens", async (path, final, redirects) => {
    expect(await run(path)).toMatchObject({ finalUrl: base + final, title: "Article", status: 200, redirects, notes: [] });
  });

  // FR-1182: the browser asks for the window's address before Playwright knows the window's page.
  it.each(["/window", "/late-window"])("saves %s, which opens a second window with an address", async path => {
    expect(await run(path)).toMatchObject({ finalUrl: base + path, title: "Article", status: 200, redirects: 0, notes: [] });
  });

  // "/reload" loads itself again without end.
  it.each([["/port", "port"], ["/reload", "no-answer"],
    ["/download", "download"], ["/disconnect", "no-answer"],
    ["/blank", "no-answer"], ["/private", "private-address"]])("rejects %s", async (path, end) => {
    await expect(run(path)).rejects.toMatchObject({ name: "PageFetchEnded", end, message: end });
  });

  it("saves the current document when the proxy cuts the byte stream", async () => {
    const start = proxy.startFetchProxy;
    vi.spyOn(proxy, "startFetchProxy").mockImplementation(o => start({ ...o, maxBytes: 32 * 1024 }));
    const result = await run("/big");
    expect(result.notes).toContain("data-limit");
    expect(result.title).toBe("Article");
  });

  it.each<[string, object]>([
    ["parts", { isNavigationRequest: () => false }],
    ["windows that have no page yet", { isNavigationRequest: () => true, frame() { throw Error("Frame is not available"); } }],
  ])("counts requests within tunnels independently of the proxy's CONNECT count: %s", async (_, kind) => {
    const start = owner.startOwnedBrowser;
    const close = vi.fn();
    vi.spyOn(owner, "startOwnedBrowser").mockImplementation(async options => {
      const browser = await start(options);
      const realClose = options.proxy.close;
      options.proxy.close = () => { realClose(); close(); };
      const wait = browser.page.waitForLoadState.bind(browser.page);
      vi.spyOn(browser.page, "waitForLoadState").mockImplementation(async (state, opts) => {
        expect(opts?.timeout).toBe(5000);
        await wait(state, opts);
        const context = browser.page.context() as unknown as EventEmitter;
        const request = { ...kind, url: () => "https://example.invalid/" };
        for (let i = 0; i < 1999; i++) context.emit("request", request);
        expect(close).not.toHaveBeenCalled();
        context.emit("request", request);
        expect(close).toHaveBeenCalledOnce();
      });
      return browser;
    });
    expect((await run("/article")).notes).toContain("data-limit");
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(["/slow", "/stuck"])("distinguishes no response from a committed document at load timeout (%s)", async path => {
    const start = owner.startOwnedBrowser;
    vi.spyOn(owner, "startOwnedBrowser").mockImplementation(async options => {
      const browser = await start(options);
      const goto = browser.page.goto.bind(browser.page);
      vi.spyOn(browser.page, "goto").mockImplementation((url, opts) => {
        expect(opts).toMatchObject({ waitUntil: "load", timeout: 30_000 });
        return goto(url, { ...opts, timeout: 1200 });
      });
      return browser;
    });
    if (path === "/slow") {
      await expect(run(path)).rejects.toMatchObject({ end: "no-answer" });
      return;
    }
    const result = await run(path);
    expect(result.notes).toContain("still-loading");
    expect(result.status).toBe(200);
  });

  it("discards even a rendered result if cleanup failed", async () => {
    const start = owner.startOwnedBrowser;
    vi.spyOn(owner, "startOwnedBrowser").mockImplementation(async options => {
      const browser = await start(options);
      const finish = browser.finish;
      browser.finish = () => { finish(); return false; };
      return browser;
    });
    await expect(run("/article")).rejects.toMatchObject({ end: "crashed" });
  });
});
