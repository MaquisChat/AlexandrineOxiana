import { setTimeout as delay } from "node:timers/promises";
import type { CDPSession, Page, Request } from "playwright-core";
import { BROWSER_CAPTURE_LIMITS } from "../browser-capture.js";
import { COPY_PAGE, FIND_BOX, FIND_FIXED_ON_SHEET, LIFT_BOX, LOOKS_BLOCKED, PAGE_TOOLS, PLACE_FIXED_ONCE, UNFIX_ON_SHEET, WATCH_PARTS } from "./page-view.js";

const PAGE_SCROLL_MS = 10_000;
// A browser shows the text in another font after three seconds without the page's own.
const PAGE_FONTS_MS = 5_000;
// More time than that, for all that a scrolled page is still waiting for together.
const PAGE_LATE_MS = 3_000;
// How much of it may go to parts that begin to appear a little late: on the way down, and back at the top. The rest is
// for the looks themselves (WATCH_PARTS) and for pictures.
const PAGE_PARTS_MS = 1_500;
const PAGE_TOP_MS = 200;
const PAGE_PICTURE_MAX_HEIGHT_PX = 16_384;
const PAGE_PDF_MAX_PAGES = 100;
const PAGE_PDF_MAX_BYTES = 50 * 1024 * 1024;

export type RenderNote = "picture-cut" | "pdf-cut" | "looks-blocked" |
  "picture-too-large" | "pdf-too-large" | "html-too-large";

export interface RenderedPage {
  title: string;
  html?: string;
  png?: Buffer;
  pngSize?: { width: number; height: number };
  pdf?: Buffer;
  pdfPages?: number;
  notes: RenderNote[];
}

// In an isolated world the site's scripts cannot replace scrollTo, DOM getters
// or the serializer. Only numeric constants and our own offsets enter expressions.
async function isolatedWorld(session: CDPSession, stop: AbortSignal) {
  const { frameTree } = await session.send("Page.getFrameTree", {}, { signal: stop });
  const { executionContextId } = await session.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
  }, { signal: stop });
  return async (expression: string) => {
    const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
      expression, contextId: executionContextId, returnByValue: true,
    }, { signal: stop });
    if (exceptionDetails) throw new Error("page evaluation failed");
    return result.value;
  };
}

async function scroll(session: CDPSession, evaluate: (expression: string) => Promise<unknown>, stop: AbortSignal) {
  const until = performance.now() + PAGE_SCROLL_MS;
  let late = 0;
  // Parts that only stand in the window while they are shown (FR-1080) are looked at as soon as they come and before they go.
  const visit = async (most = PAGE_PARTS_MS) => {
    await evaluate("ao.look(false)");
    await delay(Math.min(120, Math.max(0, until - performance.now())), undefined, { signal: stop });
    while (await evaluate("ao.look(true)") && late < most && performance.now() < until) {
      late += 100;
      await delay(100, undefined, { signal: stop });
    }
  };
  const height = async () => (await session.send("Page.getLayoutMetrics", {}, { signal: stop })).cssContentSize.height;
  const move = (top: number) => evaluate(`window.scrollTo({left:0, top:${top}, behavior:"instant"})`);
  // The text may scroll in a box of its own (FR-1079): then that box is scrolled as well, after the window.
  const hasBox = await evaluate(FIND_BOX);
  const boxHeight = async () => Number(await evaluate("ao.fullHeight(ao.box) - ao.innerHeightOf(ao.box)")) + 800;
  const moveBox = (top: number) => evaluate(`Element.prototype.scrollTo.call(ao.box, {left:0, top:${top}, behavior:"instant"})`);
  // The viewport is 800px tall. Overlap each visit and give observers a turn.
  // Absolute targets bound the work even on pages that keep growing or snap back.
  const end = PAGE_PICTURE_MAX_HEIGHT_PX - 800;
  const through = async (height: () => Promise<number>, move: (top: number) => Promise<unknown>, step: number) => {
    let top = 0;
    let took = 0;
    while (top < end) {
      const bottom = Math.ceil(await height()) - 800;
      const start = performance.now();
      if (top >= bottom || start >= until) break;
      // When the time is enough for one more stop only, that is the end of the page.
      top = Math.min(start + 2 * took > until ? end : top + step, bottom, end);
      await move(top);
      await visit();
      took = performance.now() - start;
    }
  };
  await through(height, move, 640);
  if (hasBox) {
    await through(boxHeight, moveBox, Math.max(320, Math.floor(0.8 * Number(await evaluate("Math.min(ao.innerHeightOf(ao.box), 800)")))));
    await moveBox(0);
  }
  await move(0);
  await visit(late + PAGE_TOP_MS);
  return { until, late: late + Number(await evaluate("ao.spent")) };
}

// Pictures that a page fetches only when a reader comes to them (FR-1080). The scroll begins to load them and passes on
// before they have arrived. Count what is on its way from now on.
function watchPictures(page: Page) {
  const underway = new Set<Request>();
  let last = 0;
  const begun = (request: Request) => { if (request.resourceType() === "image") underway.add(request); };
  const ended = (request: Request) => { if (underway.delete(request)) last = performance.now(); };
  page.on("request", begun).on("requestfinished", ended).on("requestfailed", ended);
  return {
    // As long as pictures keep arriving, the scroll's own time may be used up. One that never comes costs `late` at most.
    async arrive(until: number, late: number, stop: AbortSignal) {
      const from = performance.now();
      const more = () => performance.now() < Math.min(Math.max(from, last) + late, Math.max(from, until) + late);
      // A page often shows a picture only once it has it, and may then ask for it a second time: wait for a short quiet.
      while ((underway.size || performance.now() < last + 300) && more()) await delay(50, undefined, { signal: stop });
    },
    done() { page.off("request", begun).off("requestfinished", ended).off("requestfailed", ended); },
  };
}

/** Whether every font asked for so far has arrived or failed. Waits only a little for one that does neither. */
async function fontsSettled(evaluate: (expression: string) => Promise<unknown>, stop: AbortSignal) {
  const until = performance.now() + PAGE_FONTS_MS;
  while (await evaluate('Reflect.get(Document.prototype, "fonts", document).status') === "loading") {
    if (performance.now() >= until) return false;
    await delay(100, undefined, { signal: stop });
  }
  return true;
}

// page.pdf() buffers the entire result. Read Chromium's print stream in
// bounded chunks instead. Use the same zero margins as Playwright's A4.
async function print(session: CDPSession, pageRanges: string, stop: AbortSignal) {
  const { stream } = await session.send("Page.printToPDF", {
    paperWidth: 210 / 25.4, paperHeight: 297 / 25.4,
    marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0,
    printBackground: true, pageRanges, transferMode: "ReturnAsStream",
  }, { signal: stop });
  if (!stream) throw new Error("missing PDF stream");
  return stream;
}

async function readPdf(session: CDPSession, stop: AbortSignal) {
  const handle = await print(session, `1-${PAGE_PDF_MAX_PAGES}`, stop);
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { data, base64Encoded, eof } = await session.send("IO.read", {
        handle, size: 1024 * 1024,
      }, { signal: stop });
      const bytes = Buffer.from(data, base64Encoded ? "base64" : "utf8");
      size += bytes.length;
      if (size > PAGE_PDF_MAX_BYTES) return undefined;
      chunks.push(bytes);
      if (eof) return Buffer.concat(chunks, size);
    }
  } finally {
    await session.send("IO.close", { handle }, { signal: stop });
  }
}

async function countPages(pdf: Buffer) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(pdf), useWorkerFetch: false, disableFontFace: true, useWasm: false });
  try {
    const { numPages } = await task.promise;
    if (!numPages || numPages > PAGE_PDF_MAX_PAGES) throw new Error("invalid PDF page count");
    return numPages;
  } finally {
    await task.destroy();
  }
}

// Chromium silently clamps the range to the document. At exactly 100
// returned pages, request only page 101 to distinguish an exact fit.
async function hasMorePages(session: CDPSession, stop: AbortSignal) {
  let handle: string;
  try {
    handle = await print(session, String(PAGE_PDF_MAX_PAGES + 1), stop);
  } catch (error) {
    if (error instanceof Error && error.message.includes("Page range exceeds page count")) return false;
    throw error;
  }
  await session.send("IO.close", { handle }, { signal: stop });
  return true;
}

export async function renderPage(page: Page, stop: AbortSignal): Promise<RenderedPage> {
  stop.throwIfAborted();
  const session = await page.context().newCDPSession(page);
  const result: RenderedPage = { title: "", notes: [] };
  const pictures = watchPictures(page);
  try {
    await page.emulateMedia({ media: "screen" });
    const evaluate = await isolatedWorld(session, stop);
    await evaluate(PAGE_TOOLS);
    await evaluate(WATCH_PARTS);
    const { until, late } = await scroll(session, evaluate, stop);
    await pictures.arrive(until, Math.max(0, PAGE_LATE_MS - late), stop);
    // Freeze site handlers after lazy loading. A beforeprint or afterprint
    // rewrite could otherwise change the page count or the archived DOM.
    await session.send("Emulation.setScriptExecutionDisabled", { value: true }, { signal: stop });
    // CSS animations and transitions can still change layout with scripts
    // disabled. Hold the document timeline through both print calls.
    await session.send("Animation.setPlaybackRate", { playbackRate: 0 }, { signal: stop });
    // Match page.content()'s doctype + root, but check the serialized length
    // before crossing the pipe. Avoid named elements shadowing Document fields.
    // Take it before the page is made ready for the picture and the print: it stays as the page was.
    await evaluate(COPY_PAGE);
    const snapshot = await evaluate(`(() => {
      const field = key => Reflect.get(Document.prototype, key, document);
      const root = field("documentElement");
      const doctype = field("doctype");
      const prefix = doctype ? new XMLSerializer().serializeToString(doctype) : "";
      const markup = root ? ao.copy().outerHTML : "";
      return {
        title: field("title").slice(0, ${BROWSER_CAPTURE_LIMITS.fieldChars}),
        blocked: ${LOOKS_BLOCKED},
        html: prefix.length + markup.length > ${BROWSER_CAPTURE_LIMITS.htmlChars} ? null : prefix + markup
      };
    })()`);
    stop.throwIfAborted();
    result.title = snapshot.title;
    if (snapshot.blocked) result.notes.push("looks-blocked");
    if (snapshot.html === null) result.notes.push("html-too-large");
    else result.html = snapshot.html;

    await evaluate("ao.finish()");
    await evaluate(FIND_BOX);
    await evaluate(LIFT_BOX);
    const { cssContentSize: { height } } = await session.send("Page.getLayoutMetrics", {}, { signal: stop });
    const clip = { x: 0, y: 0, width: 1280, height: Math.min(Math.ceil(height), PAGE_PICTURE_MAX_HEIGHT_PX) };
    // Playwright waits for a body when measuring a full-page screenshot.
    // SVG documents and pages that removed their body have none.
    const hasBody = await evaluate('!!Reflect.get(Document.prototype, "body", document)');
    // It also waits, up to its own time limit, for fonts that may never arrive.
    const png = hasBody && await fontsSettled(evaluate, stop)
      ? await page.screenshot({ type: "png", fullPage: true, clip, signal: stop })
      : Buffer.from((await session.send("Page.captureScreenshot", {
          format: "png", captureBeyondViewport: true, clip: { ...clip, scale: 1 },
        }, { signal: stop })).data, "base64");
    stop.throwIfAborted();
    if (png.length > BROWSER_CAPTURE_LIMITS.screenshotBytes) {
      result.notes.push("picture-too-large");
    } else {
      if (!png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw new Error("invalid PNG");
      const width = png.readUInt32BE(16);
      const pixels = png.readUInt32BE(20);
      if (!width || width > 1280 || !pixels || pixels > PAGE_PICTURE_MAX_HEIGHT_PX) throw new Error("invalid PNG size");
      result.png = png;
      result.pngSize = { width, height: pixels };
      if (height > PAGE_PICTURE_MAX_HEIGHT_PX) result.notes.push("picture-cut");
    }

    await evaluate(PLACE_FIXED_ONCE);
    // The width of the sheet (210 mm), for this one look.
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 794, height: 1123 });
    const fixedOnSheet = await evaluate(FIND_FIXED_ON_SHEET);
    await page.setViewportSize(size);
    if (fixedOnSheet) await evaluate(UNFIX_ON_SHEET);
    const pdf = await readPdf(session, stop);
    stop.throwIfAborted();
    if (pdf) {
      result.pdf = pdf;
      result.pdfPages = await countPages(pdf);
      stop.throwIfAborted();
      if (result.pdfPages === PAGE_PDF_MAX_PAGES && await hasMorePages(session, stop)) result.notes.push("pdf-cut");
    } else {
      result.notes.push("pdf-too-large");
    }

    return result;
  } finally {
    pictures.done();
    await session.detach().catch(() => {});
    stop.throwIfAborted();
  }
}
