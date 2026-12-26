import { PDFDocument } from "pdf-lib";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BROWSER_CAPTURE_LIMITS } from "../browser-capture.js";
import { renderPage } from "./render.js";

it("never touches the browser if already stopped", async () => {
  const reason = new Error("locked");
  await expect(renderPage({} as Page, AbortSignal.abort(reason))).rejects.toBe(reason);
});

describe.skipIf(!process.env.AO_PAGE_BROWSER_BIN)("offline page rendering", () => {
  let browser: Browser;
  let page: Page;
  let controller: AbortController;
  const render = () => renderPage(page, controller.signal);
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: process.env.AO_PAGE_BROWSER_BIN,
      chromiumSandbox: !(process.env.NODE_ENV === "test" && process.env.AO_TEST_PAGE_NO_SANDBOX === "1"),
      args: ["--host-resolver-rules=MAP * ~NOTFOUND", "--disable-quic", "--js-flags=--max-old-space-size=512"],
    });
  });
  beforeEach(async () => {
    controller = new AbortController();
    page = await browser.newPage({
      offline: true, acceptDownloads: false, serviceWorkers: "block", permissions: [],
      viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1,
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await page?.close();
  });
  afterAll(async () => { await browser?.close(); });

  it("captures a 200-character article as HTML, a viewport PNG and an A4 screen PDF with backgrounds", async () => {
    await page.setContent(`<!doctype html><title>Field notes</title><style>@media print {p{break-before:page}}</style>
      <body style="background:red">first<p>${"x ".repeat(97)}x</p>`);
    await page.emulateMedia({ media: "print" });
    const session = await page.context().newCDPSession(page);
    vi.spyOn(page.context(), "newCDPSession").mockResolvedValue(session);
    const send = vi.spyOn(session, "send");
    const result = await render();
    expect(result).toMatchObject({
      title: "Field notes", html: await page.content(), pngSize: { width: 1280, height: 800 }, pdfPages: 1, notes: [],
    });
    expect(result.png?.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(send).toHaveBeenCalledWith("Page.printToPDF", expect.objectContaining({
      pageRanges: "1-100", printBackground: true, transferMode: "ReturnAsStream",
    }), { signal: controller.signal });
    const pdf = await PDFDocument.load(result.pdf!);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPage(0).getWidth()).toBeCloseTo(595, -1);
    expect(pdf.getPage(0).getHeight()).toBeCloseTo(842, -1);
  });

  it("still pictures and prints a page that has taken its document element away", async () => {
    await page.setContent("<!doctype html><title>N</title><p>x");
    await page.evaluate("document.documentElement.remove()");
    expect(await render()).toMatchObject({ pngSize: { width: 1280, height: 800 }, pdfPages: 1 });
  });

  it("does not trust page overrides, hidden text or title length", async () => {
    await page.setContent(`<title>${"t".repeat(25_000)}</title><body>${"a".repeat(199)}<span hidden>hidden</span>
      <script>
        Object.defineProperty(HTMLElement.prototype, "innerText", { get: () => "x".repeat(999) });
        Object.defineProperty(Element.prototype, "outerHTML", { get: () => "fake" });
        Object.defineProperty(Document.prototype, "title", { get: () => "fake" });
      </script>`);
    const result = await render();
    expect(result.title).toBe("t".repeat(BROWSER_CAPTURE_LIMITS.fieldChars));
    expect(result.html).toContain("<span hidden=\"\">hidden</span>");
    expect(result.notes).toEqual(["looks-blocked"]);
  });

  it("scrolls lazy images into view, restores the top and clips a 40,000px page", async () => {
    await page.setContent(`<body style="margin:0;height:40000px"><div style="height:11000px"></div>
      <img width="50" height="50"><script>
      const image = document.querySelector("img");
      new IntersectionObserver(([entry]) => {
        if (entry.isIntersecting) image.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=";
      }).observe(image);
      image.onload = () => image.alt = "loaded";
      window.scrollTo = () => {};
      </script>`);
    const result = await render();
    expect(result.html).toContain('alt="loaded"');
    expect(await page.evaluate("scrollY")).toBe(0);
    expect(result.pngSize).toEqual({ width: 1280, height: 16_384 });
    expect(result.png!.readUInt32BE(20)).toBe(16_384);
    expect(result.notes).toContain("picture-cut");
  });

  it("bounds horizontal overflow and keeps an exact-height picture", async () => {
    await page.setContent('<body style="margin:0;height:16384px;width:1000000px">wall');
    const result = await render();
    expect(result.pngSize).toEqual({ width: 1280, height: 16_384 });
    expect(result.notes).not.toContain("picture-cut");
  });

  it.each([100, 101, 150])("keeps the first 100 of %i pages, warning only on actual overflow", async count => {
    await page.setContent(`<style>div+div{break-before:page}</style>${"<div>article</div>".repeat(count)}`);
    const result = await render();
    expect(result.pdfPages).toBe(100);
    expect((await PDFDocument.load(result.pdf!)).getPageCount()).toBe(100);
    expect(result.notes.includes("pdf-cut")).toBe(count > 100);
  });

  it("does not let print handlers rewrite evidence between printing and checking the page count", async () => {
    await page.setContent(`<style>div+div{break-before:page}</style>${"<div>article</div>".repeat(101)}
      <script>onafterprint = () => document.body.replaceChildren("replacement");</script>`);
    const result = await render();
    expect(result.notes).toContain("pdf-cut");
    expect(result.html).toContain("<div>article</div>");
  });

  it("holds CSS animations and transitions still through the overflow probe", async () => {
    await page.setContent(`<style>
      div{height:5px;font:4px sans-serif}
      div+div{break-before:page}
      div:first-child{width:10px;transition:width 10s linear}
      div:last-child{animation:hide 700ms linear forwards}
      @keyframes hide{to{display:none}}
      </style>${"<div>article</div>".repeat(101)}`);
    await page.evaluate(`document.body.firstElementChild.style.width = "1010px"`);
    const session = await page.context().newCDPSession(page);
    vi.spyOn(page.context(), "newCDPSession").mockResolvedValue(session);
    const send = session.send.bind(session);
    const times: number[] = [];
    vi.spyOn(session, "send").mockImplementation((async (method: string, params: { pageRanges?: string }) => {
      if (method === "Page.printToPDF") {
        if (params.pageRanges === "101") await new Promise(resolve => setTimeout(resolve, 1000));
        times.push(await page.evaluate<number>(
          "document.getAnimations().find(a => a instanceof CSSTransition).currentTime",
        ));
      }
      return send(method as "Page.getFrameTree", params);
    }) as typeof session.send);
    const result = await render();
    expect(result.pdfPages).toBe(100);
    expect(result.notes).toContain("pdf-cut");
    expect(times).toHaveLength(2);
    expect(times[1]).toBe(times[0]);
  });

  it.each(["a removed body", "an SVG root"])("captures a document with %s", async kind => {
    if (kind === "an SVG root") {
      await page.goto("data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="900"/>'));
    } else {
      await page.setContent("<body><script>document.body.remove()</script>");
    }
    page.setDefaultTimeout(1600);
    const result = await render();
    expect(result.pngSize).toEqual({ width: 1280, height: kind === "an SVG root" ? 900 : 800 });
    expect(result.pdf).toBeDefined();
    expect(result.html).toBe(await page.content());
  });

  it("counts rendered text when the body has no box of its own", async () => {
    await page.setContent(`<body style="display:contents">${"a ".repeat(120)}`);
    expect((await render()).notes).not.toContain("looks-blocked");
  });

  it.each([0, 1])("applies the character limit to serialized HTML (extra characters %i)", async extra => {
    await page.setContent("<body>text</body>");
    const padding = BROWSER_CAPTURE_LIMITS.htmlChars + extra - (await page.content()).length - 7;
    await page.evaluate(`document.body.append(document.createComment("x".repeat(${padding})));void 0`);
    const result = await render();
    expect(result.notes.includes("html-too-large")).toBe(extra > 0);
    expect(result.html?.length).toBe(extra ? undefined : BROWSER_CAPTURE_LIMITS.htmlChars);
    expect(result.png).toBeDefined();
    expect(result.pdf).toBeDefined();
  });

  // FR-1081 (1): scripts are never kept, so they do not count.
  it("keeps the HTML of a short page that carries much data in its scripts", async () => {
    await page.setContent("<body>text<script type='application/json'></script></body>");
    await page.evaluate(`document.querySelector("script").textContent = "x".repeat(${BROWSER_CAPTURE_LIMITS.htmlChars});void 0`);
    const result = await render();
    expect(result.notes).not.toContain("html-too-large");
    expect(result.html).toBe("<html><head></head><body>text</body></html>");
  });

  it.each([0, 1])("omits only a PNG above the byte limit (extra bytes %i)", async extra => {
    await page.setContent("<body>text</body>");
    const png = Buffer.alloc(BROWSER_CAPTURE_LIMITS.screenshotBytes + extra);
    (await page.screenshot()).copy(png);
    vi.spyOn(page, "screenshot").mockResolvedValue(png);
    const result = await render();
    expect(result.notes.includes("picture-too-large")).toBe(extra > 0);
    expect(result.png?.length).toBe(extra ? undefined : png.length);
    expect(result.pngSize?.width).toBe(extra ? undefined : 1280);
    expect(result.pdf).toBeDefined();
    expect(result.html).toContain("text");
  });

  it("stops reading the PDF stream on overflow and keeps the picture and HTML", async () => {
    await page.setContent("<body>text</body>");
    const session = await page.context().newCDPSession(page);
    vi.spyOn(page.context(), "newCDPSession").mockResolvedValue(session);
    const send = session.send.bind(session);
    let reads = 0;
    const chunk = Buffer.alloc(1024 * 1024).toString("base64");
    vi.spyOn(session, "send").mockImplementation((async (method: string, params: object) => {
      if (method === "IO.read") {
        reads++;
        return { data: reads <= 50 ? chunk : "AA==", base64Encoded: true, eof: reads > 54 };
      }
      return send(method as "Page.getFrameTree", params);
    }) as typeof session.send);
    const result = await render();
    expect(reads).toBe(51);
    expect(result.notes).toContain("pdf-too-large");
    expect(result.pdf).toBeUndefined();
    expect(result.pdfPages).toBeUndefined();
    expect(result.png).toBeDefined();
    expect(result.html).toContain("text");
  });

  it("propagates a crash during the picture", async () => {
    vi.spyOn(page, "screenshot").mockRejectedValue(new Error("Target crashed"));
    await expect(render()).rejects.toThrow("Target crashed");
  });

  it("stops during scrolling before taking any picture", async () => {
    await page.setContent('<body style="height:50000px">text');
    const shot = vi.spyOn(page, "screenshot");
    const reason = new Error("stopped");
    const pending = render();
    setTimeout(() => controller.abort(reason), 50);
    await expect(pending).rejects.toBe(reason);
    expect(shot).not.toHaveBeenCalled();
  });
});
