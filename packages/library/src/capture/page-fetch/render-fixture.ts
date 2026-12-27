import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll } from "vitest";
import { renderPage, type RenderedPage } from "./render.js";

export const noBrowser = !process.env.AO_PAGE_BROWSER_BIN;

/** `count` paragraphs of made-up text; each begins with its own "line-N". */
export const lines = (count: number) =>
  Array.from({ length: count }, (_, i) => `<p>line-${i + 1} ${"reed marsh water ".repeat(14)}</p>`).join("");

export interface Seen extends RenderedPage {
  /** Full-page picture taken just before the app's own work on the page. */
  before: Buffer;
  ms: number;
}

/** A real browser and a server of its own on this machine. "/" is the page; other paths come from `answer`. */
export function realBrowser() {
  let browser: Browser;
  let site: Server;
  let html = "";
  let answer: RequestListener = (_, res) => { res.writeHead(404).end(); };
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: process.env.AO_PAGE_BROWSER_BIN,
      chromiumSandbox: !(process.env.NODE_ENV === "test" && process.env.AO_TEST_PAGE_NO_SANDBOX === "1"),
    });
    site = createServer((req, res) => {
      if (req.url !== "/") return answer(req, res);
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
    });
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
  });
  afterAll(async () => {
    await browser?.close();
    site?.close();
    site?.closeAllConnections();
  });
  const open = () => browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  async function see(markup: string, o: { answer?: RequestListener; then?: (page: Page) => Promise<unknown>; noBefore?: boolean } = {}): Promise<Seen> {
    html = markup.startsWith("<!") ? markup : "<!doctype html><title>Marsh</title>" + markup;
    if (o.answer) answer = o.answer;
    const page = await open();
    try {
      await page.goto(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`, { waitUntil: "load" });
      await o.then?.(page);
      // With thousands of parts in motion this browser cannot always take the picture of the untouched page.
      const before = o.noBefore ? Buffer.alloc(0) : await page.screenshot({ fullPage: true })
        .catch(() => page.screenshot({ fullPage: true })); // on a busy machine this browser sometimes fails once
      const start = performance.now();
      const result = await renderPage(page, new AbortController().signal);
      return { ...result, before, ms: performance.now() - start };
    } finally {
      await page.close();
    }
  }

  /** The colours of a picture at the given points, as "r,g,b". */
  async function colours(png: Buffer, points: [number, number][]): Promise<string[]> {
    const page = await open();
    try {
      return await page.evaluate<string[]>(`(async () => {
        const image = new Image();
        image.src = "data:image/png;base64,${png.toString("base64")}";
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(image, 0, 0);
        return ${JSON.stringify(points)}.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3).join());
      })()`);
    } finally {
      await page.close();
    }
  }
  return { see, colours, port: () => (site.address() as AddressInfo).port };
}

/** The text of each page of a PDF, and the colours it is filled with. `top` is the distance from the top of the sheet in the page's own pixels (96 to an inch). */
export async function pdfPages(pdf: Buffer | undefined) {
  const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(pdf!), useWorkerFetch: false, disableFontFace: true, useWasm: false });
  try {
    const document = await task.promise;
    const pages = [];
    for (let n = 1; n <= document.numPages; n++) {
      const page = await document.getPage(n);
      const height = page.getViewport({ scale: 1 }).height;
      const items = (await page.getTextContent()).items.flatMap((item) => "str" in item && item.str.trim()
        ? [{ text: item.str, top: (height - item.transform[5]) / 0.75, left: item.transform[4] / 0.75, width: item.width / 0.75, size: Math.abs(item.transform[3]) / 0.75 }] : []);
      const { fnArray, argsArray } = await page.getOperatorList();
      const fills = fnArray.flatMap((fn, i) => fn === OPS.setFillRGBColor ? [String(argsArray[i])] : []);
      pages.push({ items, text: items.map((item) => item.text).join(" "), drawn: fnArray.length, fills });
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/** The numbers of the PDF's pages that hold `word`, one for each time it stands there. */
export const pagesWith = (pages: { text: string }[], word: string) =>
  pages.flatMap((page, i) => Array<number>(page.text.split(word).length - 1).fill(i + 1));
