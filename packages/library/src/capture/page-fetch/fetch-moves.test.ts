import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fetchPage } from "./fetch.js";
import * as owner from "./owned-browser.js";
import * as proxy from "./proxy.js";
import { checkBrowserBeforeStart } from "./verify.js";
import { pageWorkRoot } from "./work.js";

// What real pages do while they open (FR-1077, R1170).
const words = "example ".repeat(40);
type Answer = (res: ServerResponse, req: IncomingMessage) => unknown;
const html = (title: string, more = "", headers = {}): Answer => res =>
  res.writeHead(200, { "Content-Type": "text/html", ...headers }).end(`<!doctype html><title>${title}</title><p>${words}</p>${more}`);
const script = (code: string) => `<script>${code}</script>`;
const loaded = (code: string, ms: number) => script(`addEventListener("load",()=>setTimeout(()=>{${code}},${ms}))`);

/** Serves the pages by path and opens the first of them. */
async function visit(pages: Record<string, Answer>, first = Object.keys(pages)[0]!, maxHeaderSize?: number) {
  const dir = mkdtempSync(join(tmpdir(), "moving page "));
  const seen: string[] = [];
  const site = createServer({ maxHeaderSize }, (req, res) => {
    seen.push(req.url!);
    const answer = pages[req.url!];
    if (answer) answer(res, req); else res.writeHead(404).end();
  });
  site.listen(0, "127.0.0.1");
  onTestFinished(() => {
    site.close();
    site.closeAllConnections();
    try { expect(readdirSync(pageWorkRoot(dir))).toEqual([]); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  await once(site, "listening");
  const at = site.address();
  if (!at || typeof at === "string") throw Error();
  const base = "http://127.0.0.1:" + at.port;
  const check = await checkBrowserBeforeStart(dir, process.env);
  if (!check.ok) throw Error(check.code);
  const run = () => fetchPage(base + first, {
    found: check.found, workRoot: pageWorkRoot(dir), allowLoopback: true, stop: new AbortController().signal,
  });
  return { base, port: at.port, seen, run };
}

/** Lets the first document take 28 of the 30 seconds that all documents have to load. */
function slowFirstDocument() {
  const start = owner.startOwnedBrowser;
  vi.spyOn(owner, "startOwnedBrowser").mockImplementation(async options => {
    const browser = await start(options);
    const goto = browser.page.goto.bind(browser.page);
    vi.spyOn(browser.page, "goto").mockImplementation(async (url, opts) => {
      const response = await goto(url, opts);
      const now = performance.now.bind(performance);
      vi.spyOn(performance, "now").mockImplementation(() => now() + 28_000);
      return response;
    });
    return browser;
  });
}

afterEach(() => { vi.restoreAllMocks(); });

describe.skipIf(!process.env.AO_PAGE_BROWSER_BIN || process.env.AO_TEST_PAGE_LOOPBACK !== "1")("a page that moves while it opens", () => {
  // R1170: the first is the shape of Wikipedia's view of a redirect title.
  it.each([
    ["a redirect title", "/wiki/UK", 'history.replaceState(history.state,"","/wiki/United_Kingdom#History")'],
    ["campaign words", "/net/http?utm_source=letter", 'const u=new URL(location);u.searchParams.delete("utm_source");history.replaceState(null,"",u)'],
    ["a router", "/start", 'setTimeout(()=>history.pushState({},"","/start/first"),200)'],
    ["an address that follows the text", "/long", 'document.body.style.height="4000px";onscroll=()=>history.replaceState(null,"","/long/"+Math.round(scrollY))'],
  ])("keeps the address that answered when the page rewrites it: %s", async (_, path, code) => {
    const { base, seen, run } = await visit({ [path]: html("Article", script(code)) });
    const page = await run();
    expect(page).toMatchObject({ finalUrl: base + path, title: "Article", status: 200, redirects: 0, notes: [] });
    expect(page.png && page.pdf && page.html).toBeTruthy();
    expect(seen.filter(url => url !== "/favicon.ico")).toEqual([path]);
  });

  it.each<[string, Answer]>([
    ["meta refresh", res => res.setHeader("Content-Type", "text/html").end('<meta http-equiv="refresh" content="0;url=/next">Moving')],
    ["Refresh header", res => res.writeHead(200, { "Content-Type": "text/html", Refresh: "0; url=/next" }).end("Moving")],
    ["location.replace", html("Moving", script('location.replace("/next")'))],
    ["location.assign after loading", html("Moving", loaded('location.assign("/next")', 200))],
    ["meta refresh after two seconds", html("Moving", '<meta http-equiv="refresh" content="2; URL=\'/next\'">')],
    ["Refresh header after one second", html("Moving", "", { Refresh: "1;url=/next" })],
  ])("saves the document that a page leads to: %s", async (_, moving) => {
    const { base, run } = await visit({
      "/moving": moving,
      "/next": res => res.writeHead(302, { Location: "/article" }).end(),
      "/article": res => { res.statusCode = 404; res.setHeader("Content-Type", "text/html"); res.end(`<title>Article</title>${words}`); },
    });
    const page = await run();
    expect(page).toMatchObject({
      requestedUrl: base + "/moving", finalUrl: base + "/article", title: "Article", status: 404, redirects: 2, notes: ["error-status"],
    });
    expect(page.html).not.toContain("Moving");
  });

  it("follows a cookie check that loads the page once more", async () => {
    const { base, run } = await visit({ "/article": (res, req) => (req.headers.cookie
      ? html("Article") : html("Checking", script('document.cookie="seen=1";location.reload()')))(res, req) });
    expect(await run()).toMatchObject({ finalUrl: base + "/article", title: "Article", redirects: 1, notes: [] });
  });

  it("waits for no refresh of more than ten seconds, and only once for a page that keeps refreshing itself", async () => {
    const late = await visit({ "/late": html("Late", '<meta http-equiv="refresh" content="11;url=/next">'), "/next": html("Next") });
    const start = performance.now();
    expect(await late.run()).toMatchObject({ title: "Late", redirects: 0 });
    expect(performance.now() - start).toBeLessThan(9_000);
    const board = await visit({ "/board": html("Board", '<meta http-equiv="refresh" content="2">') });
    expect(await board.run()).toMatchObject({ title: "Board", finalUrl: board.base + "/board", redirects: 1, notes: [] });
  });

  it("waits for a refresh of exactly ten seconds", async () => {
    const { run } = await visit({ "/moving": html("Moving", '<meta http-equiv="refresh" content="10;url=/next">'), "/next": html("Next") });
    expect(await run()).toMatchObject({ title: "Next", redirects: 1, notes: [] });
  });

  it("waits for no refresh after the fifth further document", async () => {
    const { run } = await visit(Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(n =>
      ["/" + n, html("Step " + n, `<meta http-equiv="refresh" content="1;url=/${n + 1}">`)])));
    expect(await run()).toMatchObject({ title: "Step 6", redirects: 5, notes: [] });
  });

  it("follows five further documents and ends at the sixth", async () => {
    const steps = Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => ["/" + n, html("Step " + n, script(`location.replace("/${n + 1}")`))]));
    const last = { "/7": html("End") };
    const five = await visit({ ...steps, ...last }, "/2");
    expect(await five.run()).toMatchObject({ title: "End", redirects: 5 });
    const six = await visit({ ...steps, ...last }, "/1");
    await expect(six.run()).rejects.toMatchObject({ end: "no-answer" });
  });

  it.each([
    ["http://192.0.2.1/", "private-address"], ["https://192.0.2.1/", "private-address"], ["http://127.0.0.1:25/", "port"],
    ["/closed", "no-answer"], ["about:blank", "no-answer"], ["https://www.youtube.com./watch?v=abc", "platform"],
  ])("refuses a further document as it would the first: %s", async (target, end) => {
    const { run } = await visit({ "/moving": html("Moving", loaded(`location="${target}"`, 50)), "/closed": res => res.destroy() });
    await expect(run()).rejects.toMatchObject({ name: "PageFetchEnded", end });
  });

  it("ends for a platform by the address that answered, also behind a redirect", async () => {
    const start = proxy.startFetchProxy;
    const { port, run } = await visit({
      "/moving": html("Moving", loaded('location="/out"', 50)),
      "/out": res => res.writeHead(302, { Location: `http://www.youtube.com:${port}/watch?v=abc` }).end(),
      "/watch?v=abc": html("Video"),
    });
    vi.spyOn(proxy, "startFetchProxy").mockImplementation(o => start({ ...o, resolve: async () => ["127.0.0.1"] }));
    await expect(run()).rejects.toMatchObject({ end: "platform" });
  });

  it("shares the 30 seconds to load among all documents", async () => {
    const { run } = await visit({ "/moving": html("Moving", loaded('location="/never"', 50)), "/never": () => {} });
    slowFirstDocument();
    await expect(run()).rejects.toMatchObject({ end: "no-answer" });
  });

  it("gives a further document that never finishes loading only the rest of the 30 seconds", async () => {
    const { run } = await visit({ "/moving": html("Moving", loaded('location="/next"', 50)), "/next": html("Next", '<img src="/never">'), "/never": () => {} });
    slowFirstDocument();
    const start = Date.now();
    expect(await run()).toMatchObject({ title: "Next", notes: ["still-loading"] });
    expect(Date.now() - start).toBeLessThan(18_000);
  });

  it("says that the page was still loading when the 30 seconds end before its refresh", async () => {
    const { run } = await visit({ "/moving": html("Moving", '<meta http-equiv="refresh" content="8;url=/next">'), "/next": html("Next") });
    slowFirstDocument();
    expect(await run()).toMatchObject({ title: "Moving", redirects: 0, notes: ["still-loading"] });
  });

  it("waits for the parts of a further document", async () => {
    // Slower than the quiet that is waited for after loading, up to five seconds for each of the two.
    const { run } = await visit({
      "/moving": html("Moving", loaded('location="/next"', 50)), "/next": html("Half", `<img src="/slow" onload="document.title='Whole'">`),
      "/slow": res => setTimeout(() => res.writeHead(200, { "Content-Type": "image/svg+xml" }).end('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), 12_000),
    });
    expect(await run()).toMatchObject({ title: "Whole", notes: [] });
  });

  it("gives the saved page no note about the parts of the page before it", async () => {
    const refused = (then: string) => `<img src="http://127.0.0.1:25/" onerror="this.onerror=()=>{${then}};this.src='http://192.168.1.1/a.png'">`;
    const { run } = await visit({ "/moving": html("Moving", refused("location='/next'")), "/next": html("Next") });
    expect(await run()).toMatchObject({ title: "Next", notes: [] });
    const own = await visit({ "/moving": html("Moving", loaded('location="/next"', 50)), "/next": html("Next", '<img src="http://192.168.1.1/a.png">') });
    expect(await own.run()).toMatchObject({ title: "Next", notes: ["parts-refused"] });
  });

  it.each([
    ["a download", 'location="/file"'], ["a link to write a mail", 'location="mailto:someone@example.org"'],
    ["another scheme", 'location="exampleapp://open"'], ["an answer without a page", 'location="/nothing"'],
    ["an address that leads to another scheme", 'location="/app"'], ["an address that leads to a mail", 'location="/mail"'],
  ])("keeps the page when it opens %s after loading", async (_, code) => {
    const { base, run } = await visit({
      "/article": html("Article", loaded(code, 100)),
      "/file": res => res.writeHead(200, { "Content-Disposition": "attachment" }).end("payload"),
      "/nothing": res => res.writeHead(204).end(),
      "/app": res => res.writeHead(302, { Location: "exampleapp://open" }).end(),
      "/mail": res => res.writeHead(302, { Location: "mailto:someone@example.org" }).end(),
    });
    const start = performance.now();
    expect(await run()).toMatchObject({ finalUrl: base + "/article", title: "Article", status: 200, redirects: 0, notes: [] });
    expect(performance.now() - start).toBeLessThan(15_000);
  });

  // The browser then never says that the page has loaded.
  const early = (code: string) => script(`addEventListener("DOMContentLoaded",()=>{${code}})`);
  it.each([
    ["a download", 'location="/file"', 2_000], ["a link to write a mail", 'location="mailto:someone@example.org"', 2_000],
    ["an answer without a page", 'location="/nothing"', 2_000], ["an address that leads to another scheme", 'location="/app"', 2_000],
    // Slower than the quiet that is waited for after loading, up to five seconds.
    ["another scheme", 'location="exampleapp://open"', 8_000],
  ])("keeps the page, with its parts, when it opens %s before they have loaded", async (_, code, slow) => {
    const { base, run } = await visit({
      "/article": html("Half", `${early(code)}<img src="/slow" onload="document.title='Whole'">`),
      "/slow": res => setTimeout(() => res.writeHead(200, { "Content-Type": "image/svg+xml" }).end('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), slow),
      "/file": res => res.writeHead(200, { "Content-Disposition": "attachment" }).end("payload"),
      "/nothing": res => res.writeHead(204).end(),
      "/app": res => res.writeHead(302, { Location: "exampleapp://open" }).end(),
    });
    const start = performance.now();
    expect(await run()).toMatchObject({ finalUrl: base + "/article", title: "Whole", status: 200, redirects: 0, notes: [] });
    expect(performance.now() - start).toBeLessThan(15_000);
  });

  it("keeps the page when the news that it opens another scheme comes before that of its arrival", async () => {
    const { base, run } = await visit({ "/article": html("Article", early('location="exampleapp://open"')) });
    const start = owner.startOwnedBrowser;
    vi.spyOn(owner, "startOwnedBrowser").mockImplementation(async options => {
      const browser = await start(options);
      const context = browser.page.context();
      const connect = context.newCDPSession.bind(context);
      vi.spyOn(context, "newCDPSession").mockImplementation(async page => {
        const session = await connect(page);
        const on = session.on.bind(session) as (event: string, listener: (news: unknown) => void) => typeof session;
        vi.spyOn(session, "on").mockImplementation(((event: string, listener: (news: unknown) => void) =>
          on(event, event === "Page.frameNavigated" ? news => { setTimeout(listener, 1_000, news); } : listener)) as never);
        return session;
      });
      return browser;
    });
    const begin = performance.now();
    expect(await run()).toMatchObject({ finalUrl: base + "/article", title: "Article", redirects: 0, notes: [] });
    expect(performance.now() - begin).toBeLessThan(15_000);
  });

  it("does not pass a page off as whole when the browser stopped reading it", async () => {
    // This browser reads no further than the script, whether or not anything can open the address.
    const { run } = await visit({ "/article": html("Article", script('location="mailto:someone@example.org"') + "<p>The end</p>") });
    const start = owner.startOwnedBrowser;
    vi.spyOn(owner, "startOwnedBrowser").mockImplementation(async options => {
      const browser = await start(options);
      const goto = browser.page.goto.bind(browser.page);
      vi.spyOn(browser.page, "goto").mockImplementation((url, opts) => goto(url, { ...opts, timeout: 4_000 }));
      return browser;
    });
    const page = await run();
    expect(page).toMatchObject({ title: "Article", notes: ["still-loading"] });
    expect(page.html).not.toContain("The end");
  });

  it("holds back a document that begins once the picture has begun", async () => {
    const { base, seen, run } = await visit({
      "/long": html("Long", '<div style="height:4000px"></div>' + script('onscroll=()=>{onscroll=null;location="/next"}')), "/next": html("Next"),
    });
    const page = await run();
    expect(page).toMatchObject({ finalUrl: base + "/long", title: "Long", redirects: 0, notes: [] });
    expect(page.png && page.pdf && page.html).toBeTruthy();
    expect(seen).not.toContain("/next");
  });

  it("ends when an empty document replaces the page during the picture", async () => {
    const { run } = await visit({ "/long": html("Long", '<div style="height:4000px"></div>' + script('onscroll=()=>{location="about:blank"}')) });
    await expect(run()).rejects.toMatchObject({ end: "no-answer" });
  });
  it.each(["image/png", "image/svg+xml", "video/mp4", "Audio/MPEG"])("ends as for a file when the answer is %s", async type => {
    const file = type === "image/svg+xml" ? '<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9"/></svg>'
      : Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const { run } = await visit({ "/file": res => res.writeHead(200, { "Content-Type": type }).end(file) });
    await expect(run()).rejects.toMatchObject({ end: "download" });
  });

  it("saves a page that only shows a picture", async () => {
    const { run } = await visit({ "/page": html("Page", '<img src="/dot">'), "/dot": res => res.writeHead(200, { "Content-Type": "image/svg+xml" }).end("<svg/>") });
    expect(await run()).toMatchObject({ title: "Page" });
  });
  it("takes the picture without a letter file that never arrives, in letters that are there", async () => {
    // Each source is waited for in turn. The font is first needed below the first screen, so the page has loaded by then.
    const { seen, run } = await visit({
      "/article": html("Article", `<style>@font-face{font-family:A;src:url(/a.woff2) format("woff2"),url(/a.woff) format("woff")}</style>
        <div style="height:3000px"></div><p id="low">${words}</p>` +
        script('new IntersectionObserver(e=>{if(e[0].isIntersecting)low.style.fontFamily="A"}).observe(low)')),
      "/a.woff2": () => {},
      "/a.woff": () => {},
    });
    const start = performance.now();
    const page = await run();
    expect(seen).toContain("/a.woff2");
    expect(page).toMatchObject({ title: "Article", status: 200, notes: [] });
    expect(page.png && page.pdf && page.html).toBeTruthy();
    expect(page.pngSize!.height).toBeGreaterThan(3000);
    expect(performance.now() - start).toBeLessThan(25_000);
  }, 60_000);
  it("opens a plain http page whose answer has 17 KB of cookies", async () => {
    const cookies = Array.from({ length: 24 }, (_, i) => `c${i}=${"x".repeat(720)}`);
    const { run } = await visit({ "/article": html("Article", "", { "Set-Cookie": cookies }) });
    expect(await run()).toMatchObject({ title: "Article", status: 200 });
  });

  // FR-1190: the browser sends the cookies back in every later request to the site, in one line of over 17 KB.
  const manyCookies = Array.from({ length: 24 }, (_, i) => `c${i}=${"x".repeat(720)}`);

  it("follows a page with 17 KB of cookies that leads on, and sends the cookies along (FR-1190)", async () => {
    const sent: number[] = [];
    const { base, run } = await visit({
      "/article": res => res.writeHead(302, { Location: "/next", "Set-Cookie": manyCookies }).end(),
      "/next": (res, req) => { sent.push(req.headers.cookie?.length ?? 0); html("Next")(res, req); },
    }, "/article", 64 * 1024);
    expect(await run()).toMatchObject({ finalUrl: base + "/next", title: "Next", status: 200, redirects: 1, notes: [] });
    expect(sent[0]).toBeGreaterThan(17_000);
  });

  it("follows a cookie check with 17 KB of cookies that loads the page once more (FR-1190)", async () => {
    const sent: number[] = [];
    const { base, run } = await visit({ "/article": (res, req) => {
      sent.push(req.headers.cookie?.length ?? 0);
      (req.headers.cookie ? html("Article") : html("Checking", script("location.reload()"), { "Set-Cookie": manyCookies }))(res, req);
    } }, "/article", 64 * 1024);
    expect(await run()).toMatchObject({ finalUrl: base + "/article", title: "Article", status: 200, redirects: 1, notes: [] });
    expect(sent[0]).toBe(0);
    expect(sent[1]).toBeGreaterThan(17_000);
  });

  it("saves the site's own refusal of 17 KB of cookies as the site showed it (FR-1190)", async () => {
    // This site reads 16 KB of a request's head, as Node does, and answers a longer one with 431 itself, without a text.
    const { base, seen, run } = await visit({
      "/article": res => res.writeHead(302, { Location: "/next", "Set-Cookie": manyCookies }).end(), "/next": html("Next"),
    });
    expect(await run()).toMatchObject({ finalUrl: base + "/next", title: "", status: 431, redirects: 1, notes: ["error-status", "looks-blocked"] });
    expect(seen).not.toContain("/next");
  });

  it("saves no refusal of the proxy as the site's page: over 256 KB of cookies on a page that leads on (FR-1077, FR-1190)", async () => {
    const { seen, run } = await visit({
      "/article": html("Article", script('for(let i=0;i<80;i++)document.cookie="c"+i+"="+"x".repeat(4000);location.assign("/next")')),
      "/next": html("Next"),
    }, "/article", 1024 * 1024);
    // The browser sends the cookies back, which is more than the proxy reads of a request.
    await expect(run()).rejects.toMatchObject({ end: "no-answer" });
    expect(seen).not.toContain("/next");
  });
});
