/**
 * The reader's pages (Task R7): drawn lazily, at most 6 at a time, each a region "Page n of N";
 * placeholders sized from page 1 until a page's own size is known; canvases at devicePixelRatio; a
 * page without text says so; a page that leaves is cleaned up (its canvas emptied, its text layer
 * cleared, pdf.js's page.cleanup()); and on the handle's failure (A7) everything drawn is cleared,
 * every render cancelled and nothing that arrives afterwards is kept.
 *
 * The handle is a stand-in with pdf.js's shapes (pdfjs.test.ts covers real pdf.js); jsdom draws
 * nothing, so a canvas context is a stand-in too.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfOpenError, type PdfHandle } from "./pdfjs";
import { MAX_RENDERED_PAGES, PdfPages, RENDER_BUDGET_BYTES } from "./PdfPages";

const NO_TEXT = "This page has no text to select. It is probably a scanned image; you can still add a note to it.";

interface FakeOpts {
  pages: number;
  /** The text of page n (1-based); none by default (a scan). */
  text?: (n: number) => string[];
  /** Page n's size in points; A4 by default. */
  size?: (n: number) => [number, number];
  /** Holds every render until released. */
  holdRenders?: boolean;
  /** Each page's picture, decoded by a drawing (width, height in pixels), as pdf.js keeps it in page.objs. */
  picture?: [number, number];
  /** pdf.js does not let a page's pictures go (its cleanup answers false). */
  keepsPictures?: boolean;
}

function fakeHandle(o: FakeOpts) {
  const got: number[] = [];
  const cleaned: number[] = [];
  /** The pages whose text was read, once a read. */
  const textReads: number[] = [];
  const renders: Array<{ page: number; canvas: HTMLCanvasElement; viewport: { width: number; height: number; scale: number; rotation: number }; transform?: number[]; cancelled: boolean; release(): void }> = [];
  let fail: (e: PdfOpenError) => void = () => {};
  const failed = new Promise<PdfOpenError>((r) => {
    fail = r;
  });
  let dead = false;
  /** Drawings in progress now, and the most at once. */
  let drawing = 0;
  let mostAtOnce = 0;
  const workerCleanups: Array<{ keepLoadedFonts: boolean; drawing: number }> = [];
  const viewportFor = (n: number, scale: number, rotation: number) => {
    const [w, h] = o.size?.(n) ?? [595, 842];
    const turned = rotation % 180 !== 0;
    return {
      width: (turned ? h : w) * scale,
      height: (turned ? w : h) * scale,
      scale,
      rotation,
      rawDims: { pageWidth: w, pageHeight: h, pageX: 0, pageY: 0 },
      convertToViewportRectangle: (r: number[]) => r.map((v) => v * scale),
    };
  };
  const page = (n: number) => {
    const objs = new Map<string, unknown>();
    return {
    pageNumber: n,
    objs,
    rotate: 0,
    getViewport: ({ scale, rotation }: { scale: number; rotation?: number }) => viewportFor(n, scale, rotation ?? 0),
    render: (p: { canvas: HTMLCanvasElement; viewport: ReturnType<typeof viewportFor>; transform?: number[] }) => {
      let release = () => {};
      let reject: (e: Error) => void = () => {};
      const promise = new Promise<void>((res, rej) => {
        release = res;
        reject = rej;
      });
      drawing++;
      mostAtOnce = Math.max(mostAtOnce, drawing);
      const done = () => {
        drawing--;
        if (o.picture) objs.set(`img_p${n}_1`, { bitmap: {}, width: o.picture[0], height: o.picture[1] });
        release();
      };
      const entry = { page: n, canvas: p.canvas, viewport: p.viewport, ...(p.transform ? { transform: p.transform } : {}), cancelled: false, release: done };
      renders.push(entry);
      if (!o.holdRenders) queueMicrotask(done);
      return {
        promise,
        cancel: () => {
          if (!entry.cancelled) drawing--;
          entry.cancelled = true;
          // As openPdf's guard does: once the handle is dead, a call returns a rejected promise.
          if (dead) return Promise.reject(new PdfOpenError("other", "This document was closed."));
          reject(Object.assign(new Error("Rendering cancelled"), { name: "RenderingCancelledException" }));
          return undefined;
        },
      };
    },
    getTextContent: async () => (textReads.push(n), { items: (o.text?.(n) ?? []).map((str) => ({ str, dir: "ltr", transform: [10, 0, 0, 10, 50, 700], width: 100, height: 10, fontName: "f1", hasEOL: false })), styles: { f1: { fontFamily: "sans-serif", ascent: 0.8, descent: -0.2, vertical: false } }, lang: null }),
    cleanup: () => {
      cleaned.push(n);
      if (dead) return Promise.reject(new PdfOpenError("other", "This document was closed."));
      if (o.keepsPictures) return false;
      objs.clear();
      return true;
    },
    };
  };
  const handle = {
    doc: {
      numPages: o.pages,
      cleanup: async (keepLoadedFonts = false) => {
        workerCleanups.push({ keepLoadedFonts, drawing });
      },
      getPage: async (n: number) => {
        if (dead) throw new PdfOpenError("other", "This document was closed.");
        got.push(n);
        return page(n);
      },
    },
    pageCount: o.pages,
    pageLabels: null,
    failed,
    get dead() {
      return dead;
    },
    destroy: vi.fn(async () => {
      dead = true;
    }),
  } as unknown as PdfHandle;
  return {
    handle,
    got,
    textReads,
    cleaned,
    renders,
    workerCleanups,
    mostAtOnce: () => mostAtOnce,
    fail: (e: PdfOpenError) => {
      dead = true;
      fail(e);
    },
  };
}

const canvases = (c: HTMLElement) => c.querySelectorAll("canvas");
const flush = () => act(async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
});

/** jsdom has no 2D context; pdf.js's text layer measures text with one. */
function stubCanvasContext() {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return { canvas: this, measureText: (t: string) => ({ width: t.length * 5, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2 }), font: "" } as unknown as CanvasRenderingContext2D;
  } as never);
}

beforeEach(() => {
  stubCanvasContext();
  Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PdfPages (Task R7)", () => {
  it("PdfPages keeps at most 6 pages rendered", async () => {
    const f = fakeHandle({ pages: 900 });
    const onPageChange = vi.fn();
    const props = { handle: f.handle, scale: 1, rotation: 0 as const, onPageChange, renderOverlay: () => null };
    const { container, rerender } = render(<PdfPages {...props} currentPage={1} />);
    await flush();
    // Every page has its region, the rendered ones and the placeholders alike.
    // Every page has its box, labelled; only the drawn ones are regions (A10).
    expect(container.querySelectorAll("[aria-label^='Page '][aria-label$=' of 900']")).toHaveLength(900);
    expect(screen.getByLabelText("Page 3 of 900")).toBeTruthy();
    expect(screen.getAllByRole("region").length).toBeLessThanOrEqual(6);
    const first = canvases(container).length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThanOrEqual(6);

    // Jumping through the document, and at each step never more than 6 canvases.
    for (const n of [2, 3, 50, 450, 451, 899, 900, 1, 900]) {
      rerender(<PdfPages {...props} currentPage={n} />);
      await flush();
      expect(canvases(container).length, `at page ${n}`).toBeLessThanOrEqual(6);
      const shown = [...container.querySelectorAll<HTMLElement>("[data-rendered]")].map((e) => Number(e.dataset.pageNumber));
      expect(shown.length).toBeLessThanOrEqual(6);
      expect(shown, `page ${n} is among the drawn ones`).toContain(n);
    }
    // Only pages near 900 hold a canvas now; page 1 and page 450 were cleaned up when they left.
    const holding = [...canvases(container)].map((c) => Number(c.closest<HTMLElement>("[data-page-number]")!.dataset.pageNumber));
    expect(holding.every((p) => p >= 894)).toBe(true);
    expect(f.cleaned).toContain(1);
    expect(f.cleaned).toContain(450);
    // Every canvas that left was emptied (its memory given back), not just detached.
    const left = f.renders.filter((r) => !r.canvas.isConnected);
    expect(left.length).toBeGreaterThan(0);
    expect(left.every((r) => r.canvas.width === 0 && r.canvas.height === 0)).toBe(true);
    // Only the pages drawn were ever asked of pdf.js, not all 900.
    expect(new Set(f.got).size).toBeLessThan(60);
  });

  it("each scanned page says it has no text, and only the pages drawn say so", async () => {
    const f = fakeHandle({ pages: 900 });
    const { container } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={900} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    const page900 = screen.getByRole("region", { name: "Page 900 of 900" });
    await waitFor(() => expect(page900.textContent).toContain(NO_TEXT));
    const notes = [...container.querySelectorAll("[data-page-number]")].filter((e) => e.textContent?.includes(NO_TEXT));
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.length).toBeLessThanOrEqual(6);
  });

  it("a page with text gets a text layer of text only, and no no-text sentence", async () => {
    const f = fakeHandle({ pages: 3, text: (n) => [`Words of page ${n}`, "<b>not markup</b>"] });
    const { container } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    const page1 = screen.getByRole("region", { name: "Page 1 of 3" });
    await waitFor(() => expect(page1.querySelector(".ao-reader-text-layer")?.textContent).toContain("Words of page 1"));
    expect(page1.textContent).not.toContain(NO_TEXT);
    // The text is text: nothing in it became an element.
    expect(page1.querySelector(".ao-reader-text-layer b")).toBeNull();
    expect(page1.querySelector(".ao-reader-text-layer")!.textContent).toContain("<b>not markup</b>");
    expect(container.querySelectorAll("script, iframe, a").length).toBe(0);
  });

  it("placeholders take page 1's size until a page's own is known; canvases are drawn at devicePixelRatio", async () => {
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    const f = fakeHandle({ pages: 40, size: (n) => (n === 1 ? [600, 800] : n === 2 ? [400, 300] : [600, 800]) });
    render(<PdfPages handle={f.handle} scale={1.5} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    const p30 = screen.getByLabelText("Page 30 of 40");
    expect(p30.style.width).toBe("900px");
    expect(p30.style.height).toBe("1200px");
    const p2 = screen.getByRole("region", { name: "Page 2 of 40" });
    await waitFor(() => expect(p2.style.width).toBe("600px"));
    expect(p2.style.height).toBe("450px");
    const r1 = f.renders.find((r) => r.page === 1)!;
    expect([r1.canvas.width, r1.canvas.height]).toEqual([1800, 2400]);
    expect(r1.transform).toEqual([2, 0, 0, 2, 0, 0]);
    expect(r1.canvas.style.width).toBe("900px");
  });

  it("rotation is a view setting: the page's box turns, the drawing is asked at the turned viewport", async () => {
    const f = fakeHandle({ pages: 2 });
    const { rerender } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    rerender(<PdfPages handle={f.handle} scale={1} rotation={90} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    const p1 = screen.getByRole("region", { name: "Page 1 of 2" });
    expect([p1.style.width, p1.style.height]).toEqual(["842px", "595px"]);
    expect(f.renders.at(-1)!.viewport.rotation).toBe(90);
  });

  it("the overlay is given each drawn page's index and viewport", async () => {
    const f = fakeHandle({ pages: 3 });
    const overlay = vi.fn((i: number, vp: { scale: number }) => <span data-testid={`overlay-${i}`}>{vp.scale}</span>);
    render(<PdfPages handle={f.handle} scale={2} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={overlay as never} />);
    await flush();
    expect(screen.getByTestId("overlay-0").textContent).toBe("2");
    expect(screen.getByRole("region", { name: "Page 1 of 3" }).contains(screen.getByTestId("overlay-0"))).toBe(true);
  });

  it("a zoom while a page is being drawn cancels that drawing; the new one replaces it", async () => {
    const f = fakeHandle({ pages: 2, holdRenders: true });
    const { container, rerender } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    const before = f.renders.filter((r) => r.page === 1);
    expect(before).toHaveLength(1);
    rerender(<PdfPages handle={f.handle} scale={2} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    expect(before[0]!.cancelled).toBe(true);
    const now = f.renders.filter((r) => r.page === 1);
    expect(now.at(-1)!.viewport.scale).toBe(2);
    // The old drawing, let go late, changes nothing: only the new canvas is on the page.
    before[0]!.release();
    await flush();
    const onPage1 = [...canvases(container)].filter((c) => c.closest("[data-page-number='1']"));
    expect(onPage1).toHaveLength(1);
    expect(onPage1[0]).toBe(now.at(-1)!.canvas);
  });

  it("on the handle's failure every drawing is cancelled, every canvas and text layer cleared, and nothing arriving later is kept (A7)", async () => {
    const f = fakeHandle({ pages: 10, holdRenders: true, text: () => ["Some words"] });
    const { container } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={(i) => <span data-testid={`overlay-${i}`} />} />);
    await flush();
    expect(canvases(container).length).toBeGreaterThan(0);
    const pending = [...f.renders];
    f.fail(new PdfOpenError("locked"));
    await flush();
    expect(pending.every((r) => r.cancelled)).toBe(true);
    expect(canvases(container).length).toBe(0);
    expect([...container.querySelectorAll(".ao-reader-text-layer")].every((t) => t.childNodes.length === 0)).toBe(true);
    expect(container.querySelectorAll("[data-testid^=overlay-]").length).toBe(0);
    // Drawings let go afterwards bring nothing back; nothing more is asked of the handle.
    const asked = f.got.length;
    for (const r of pending) r.release();
    await flush();
    expect(canvases(container).length).toBe(0);
    expect(f.got.length).toBe(asked);
  });

  it("FR-747: leaving lets go of every canvas in the same step that shows what replaces the pages, pdf.js's text-measuring one included", async () => {
    const f = fakeHandle({ pages: 3, text: (n) => [`Words of page ${n}`] });
    /** Connected canvases with a size, as the screen that replaces the pages sees them in its own commit. */
    let seenAtReplace: number | undefined;
    const Replacement = () => {
      useLayoutEffect(() => {
        seenAtReplace = [...document.querySelectorAll("canvas")].filter((c) => c.isConnected && c.width * c.height > 0).length;
      }, []);
      return <h2>Library closed</h2>;
    };
    let end: () => void = () => {};
    const Host = () => {
      const [ended, setEnded] = useState(false);
      end = () => setEnded(true);
      return ended ? <Replacement /> : <PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />;
    };
    render(<Host />);
    await flush();
    await waitFor(() => expect(document.body.textContent).toContain("Words of page 1"));
    // pdf.js's text layer measures text on a hidden canvas it puts in the page's body.
    expect(document.body.querySelectorAll(":scope > canvas").length).toBeGreaterThan(0);
    act(() => end());
    expect(seenAtReplace).toBe(0);
    expect(document.querySelectorAll("canvas").length).toBe(0);
  });

  it("leaving cancels every drawing and empties every canvas", async () => {
    const f = fakeHandle({ pages: 10, holdRenders: true });
    const { unmount } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    const pending = [...f.renders];
    expect(pending.length).toBeGreaterThan(0);
    unmount();
    expect(pending.every((r) => r.cancelled)).toBe(true);
    expect(pending.every((r) => r.canvas.width === 0 && r.canvas.height === 0)).toBe(true);
  });

  it("each drawn page's text, read once through the guarded read, is handed to onPageText; nothing after the handle failed (R8)", async () => {
    const f = fakeHandle({ pages: 10, text: (n) => [`Words of page ${n}`] });
    const onPageText = vi.fn();
    render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} onPageText={onPageText} />);
    await flush();
    await waitFor(() => expect(onPageText).toHaveBeenCalled());
    const [index, text] = onPageText.mock.calls.find((c) => c[0] === 0)!;
    expect(index).toBe(0);
    expect(text.items.map((i: { str: string }) => i.str)).toEqual(["Words of page 1"]);
    // Every page handed on was drawn, and its text was read once only (the text layer's read).
    const handed = onPageText.mock.calls.map((c) => c[0] + 1);
    for (const n of handed) expect(f.textReads.filter((r) => r === n)).toHaveLength(1);

    // After the failure, a drawing let go late hands nothing on.
    const g = fakeHandle({ pages: 10, holdRenders: true, text: (n) => [`Words of page ${n}`] });
    const late = vi.fn();
    render(<PdfPages handle={g.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} onPageText={late} />);
    await flush();
    const pending = [...g.renders];
    g.fail(new PdfOpenError("locked"));
    await flush();
    for (const r of pending) r.release();
    await flush();
    expect(late).not.toHaveBeenCalled();
  });

  it("scrolling to another page reports it", async () => {
    const f = fakeHandle({ pages: 20 });
    const onPageChange = vi.fn();
    const { container } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={onPageChange} renderOverlay={() => null} />);
    await flush();
    const scroller = container.querySelector<HTMLElement>(".ao-reader-scroll")!;
    // Page 5 starts after four pages of 842 px and their gaps.
    const top = screen.getByLabelText("Page 5 of 20").offsetTop || Number(screen.getByLabelText("Page 5 of 20").dataset.top);
    scroller.scrollTop = top + 10;
    scroller.dispatchEvent(new Event("scroll"));
    await flush();
    expect(onPageChange).toHaveBeenLastCalledWith(5);
  });
});

describe("PdfPages: memory bounded by weight as well as by number (A9, Ruling R203)", () => {
  const SCAN_600_DPI_A4: [number, number] = [4961, 7016];
  const held = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-rendered]")].map((e) => ({ page: Number(e.dataset.pageNumber), held: Number(e.dataset.heldBytes), pictures: Number(e.dataset.pictureBytes), canvas: Number(e.dataset.canvasBytes) }));
  /** A tall page area: many pages in view at once. */
  const tallArea = () => vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40_000);

  it("RENDER_BUDGET_BYTES is 256 MiB and MAX_RENDERED_PAGES is 6", () => {
    expect(RENDER_BUDGET_BYTES).toBe(268_435_456);
    expect(MAX_RENDERED_PAGES).toBe(6);
  });

  it("heavy canvases: fewer than six pages are kept drawn, never more than the budget, the current page always", async () => {
    tallArea();
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    // 3000 x 3000 points at 100% and dpr 2: each canvas at the cap, 64 MiB.
    const f = fakeHandle({ pages: 20, size: () => [3000, 3000] });
    const { container, rerender } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />);
    for (const n of [1, 10, 20]) {
      rerender(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={n} onPageChange={() => {}} renderOverlay={() => null} />);
      await flush();
      await flush();
      const h = held(container);
      expect(h.map((x) => x.page), `at page ${n}`).toContain(n);
      // Six wanted at pages 1 and 10 (in view, and the neighbours), four of them fit; at the last page only 19 and 20 are wanted.
      const fit = n === 20 ? 2 : 4;
      expect(h.length, `at page ${n}`).toBe(fit);
      expect(h.reduce((a, x) => a + x.held, 0)).toBeLessThanOrEqual(RENDER_BUDGET_BYTES);
      expect(canvases(container).length).toBe(fit);
    }
  });

  it("pages are drawn one at a time, and each lets go of its pictures once it is drawn", async () => {
    tallArea();
    const f = fakeHandle({ pages: 10, holdRenders: true, picture: SCAN_600_DPI_A4 });
    const { container } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    for (let i = 0; i < 6; i++) {
      const pending = f.renders.filter((r) => !r.cancelled);
      const open = pending.at(-1)!;
      expect(f.renders.length, "one drawing at a time").toBe(i + 1);
      open.release();
      await flush();
      // That page now holds its canvas only: its 139 MB picture was let go (page.cleanup()).
      const mine = held(container).find((x) => x.page === open.page)!;
      expect(mine.pictures).toBe(4961 * 7016 * 4);
      expect(mine.held).toBe(mine.canvas);
      expect(f.cleaned).toContain(open.page);
    }
    expect(f.mostAtOnce()).toBe(1);
    expect(held(container).reduce((a, x) => a + x.held, 0)).toBeLessThanOrEqual(RENDER_BUDGET_BYTES);
  });

  it("pictures pdf.js does not let go count against the budget: then only the current page is kept", async () => {
    tallArea();
    const f = fakeHandle({ pages: 10, picture: SCAN_600_DPI_A4, keepsPictures: true });
    const { container } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={3} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    await flush();
    await flush();
    const h = held(container);
    expect(h.reduce((a, x) => a + x.held, 0)).toBeLessThanOrEqual(RENDER_BUDGET_BYTES);
    expect(h.map((x) => x.page)).toContain(3);
    // 139 MB of picture and 2 MB of canvas a page: one page and the start of a second would be over 256 MiB.
    expect(h.length).toBe(1);
    expect(canvases(container).length).toBe(1);
  });

  it("pages that leave are cleaned up in pdf.js's worker too, once nothing is being drawn", async () => {
    const f = fakeHandle({ pages: 200 });
    const { rerender } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    expect(f.workerCleanups).toEqual([]);
    rerender(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={150} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    await flush();
    expect(f.workerCleanups.length).toBeGreaterThan(0);
    expect(f.workerCleanups.every((c) => c.drawing === 0 && c.keepLoadedFonts === true)).toBe(true);
  });
});

describe("PdfPages: only the pages drawn are regions (A10, Ruling R205)", () => {
  it("a drawn page is a region, any other page box a group with the same label, and the roles follow the view", async () => {
    const f = fakeHandle({ pages: 40 });
    const { rerender } = render(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={1} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    const regions = () => screen.getAllByRole("region").map((e) => e.getAttribute("aria-label"));
    const drawnPages = () => [...document.querySelectorAll<HTMLElement>("[data-rendered]")].map((e) => `Page ${e.dataset.pageNumber} of 40`);
    expect(regions().sort()).toEqual(drawnPages().sort());
    expect(regions()).toContain("Page 1 of 40");
    expect(screen.getByLabelText("Page 30 of 40").getAttribute("role")).toBe("group");
    expect(screen.getAllByRole("group", { name: /^Page \d+ of 40$/ }).length).toBe(40 - regions().length);
    rerender(<PdfPages handle={f.handle} scale={1} rotation={0} currentPage={30} onPageChange={() => {}} renderOverlay={() => null} />);
    await flush();
    expect(screen.getByLabelText("Page 30 of 40").getAttribute("role")).toBe("region");
    expect(screen.getByLabelText("Page 1 of 40").getAttribute("role")).toBe("group");
    expect(regions().sort()).toEqual(drawnPages().sort());
    // Focusable whatever its role.
    expect(screen.getByLabelText("Page 1 of 40").tabIndex).toBe(-1);
  });
});
