import { afterEach, describe, expect, it, vi } from "vitest";
import { CAPTURE_INTERVAL_MS, MAX_SCREENSHOT_HEIGHT, bytesToBase64, captureFullPage, createCaptureLimiter, memoryBudgetPixels, planCapture, waitForSlot } from "./screenshot.js";

describe("planCapture", () => {
  it("covers the whole page in viewport steps, the last one flush with the bottom", () => {
    const p = planCapture({ scrollHeight: 2500, viewportHeight: 720, viewportWidth: 1280, dpr: 1, maxPixels: 1e9 });
    expect(p.positions).toEqual([0, 720, 1440, 1780]);
    expect(p.cssHeight).toBe(2500);
    expect(p.truncated).toBe(false);
    expect(p.scale).toBe(1);
    expect(p.outWidth).toBe(1280);
    expect(p.outHeight).toBe(2500);
  });

  it("takes a single frame for a page that fits the viewport", () => {
    const p = planCapture({ scrollHeight: 500, viewportHeight: 720, viewportWidth: 1280, dpr: 1, maxPixels: 1e9 });
    expect(p.positions).toEqual([0]);
    expect(p.cssHeight).toBe(720);
  });

  it("caps the image at 30,000 pixels high and says it was cut", () => {
    const p = planCapture({ scrollHeight: 100_000, viewportHeight: 1000, viewportWidth: 1000, dpr: 1, maxPixels: 1e12 });
    expect(MAX_SCREENSHOT_HEIGHT).toBe(30_000);
    expect(p.cssHeight).toBe(30_000);
    expect(p.outHeight).toBe(30_000);
    expect(p.truncated).toBe(true);
    expect(p.positions.at(-1)).toBe(29_000);
    expect(p.positions).toHaveLength(30);
  });

  it("counts the cap in device pixels on high-density screens", () => {
    const p = planCapture({ scrollHeight: 100_000, viewportHeight: 800, viewportWidth: 600, dpr: 2, maxPixels: 1e12 });
    expect(p.cssHeight).toBe(15_000);
    expect(p.outHeight).toBe(30_000);
    expect(p.outWidth).toBe(1200);
  });

  it("scales the image down to stay inside the memory budget", () => {
    const p = planCapture({ scrollHeight: 20_000, viewportHeight: 1000, viewportWidth: 2000, dpr: 1, maxPixels: 10_000_000 });
    expect(p.outWidth * p.outHeight).toBeLessThanOrEqual(10_000_000);
    expect(p.scale).toBeLessThan(1);
    expect(p.truncated).toBe(false);
    expect(p.cssHeight).toBe(20_000);
  });
});

describe("memoryBudgetPixels", () => {
  it("stays under the canvas area limit and follows device memory", () => {
    expect(memoryBudgetPixels(undefined)).toBeLessThanOrEqual(268_435_456);
    expect(memoryBudgetPixels(1)).toBeLessThan(memoryBudgetPixels(8));
    expect(memoryBudgetPixels(64)).toBeLessThanOrEqual(268_435_456);
  });
});

describe("waitForSlot (captureVisibleTab allows two calls a second)", () => {
  it("spaces calls at least CAPTURE_INTERVAL_MS apart", async () => {
    expect(CAPTURE_INTERVAL_MS).toBeGreaterThanOrEqual(500);
    let now = 1000;
    const slept: number[] = [];
    const sleep = async (ms: number) => {
      slept.push(ms);
      now += ms;
    };
    const clock = () => now;
    const last = await waitForSlot(undefined, clock, sleep);
    expect(slept).toEqual([]);
    now += 100;
    const next = await waitForSlot(last, clock, sleep);
    expect(slept).toEqual([CAPTURE_INTERVAL_MS - 100]);
    expect(next - last).toBeGreaterThanOrEqual(CAPTURE_INTERVAL_MS);
  });
});

describe("createCaptureLimiter (one limiter for every capture the background runs)", () => {
  it("spaces concurrent callers CAPTURE_INTERVAL_MS apart, in order", async () => {
    let now = 0;
    const sleep = async (ms: number) => {
      now += ms;
    };
    const slot = createCaptureLimiter(() => now, sleep);
    const times: number[] = [];
    await Promise.all([1, 2, 3, 4].map(() => slot().then(() => times.push(now))));
    expect(times).toEqual([0, CAPTURE_INTERVAL_MS, 2 * CAPTURE_INTERVAL_MS, 3 * CAPTURE_INTERVAL_MS]);
  });

  it("does not wait when the last capture was long enough ago", async () => {
    let now = 0;
    const slot = createCaptureLimiter(
      () => now,
      async (ms) => {
        now += ms;
      },
    );
    await slot();
    now += 2000;
    await slot();
    expect(now).toBe(2000);
  });
});

describe("bytesToBase64", () => {
  it("encodes large buffers without blowing the stack", () => {
    const bytes = new Uint8Array(300_000).map((_, i) => i % 256);
    const b64 = bytesToBase64(bytes);
    expect(Buffer.from(b64, "base64").equals(Buffer.from(bytes))).toBe(true);
    expect(b64).toMatch(/^[A-Za-z0-9+/]*={0,2}$/);
  });
});

describe("captureFullPage on a page whose height changes (FR-1086)", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A page 700 pixels high in the window; its height at each frame comes from `heights`. */
  const capture = async (first: number, heights: (frame: number, y: number) => number) => {
    class Canvas {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {}
      getContext = () => ({ drawImage: () => {} });
      convertToBlob = async () => ({ arrayBuffer: async () => new ArrayBuffer(4) });
    }
    vi.stubGlobal("OffscreenCanvas", Canvas);
    vi.stubGlobal("createImageBitmap", async () => ({ width: 1000, height: 700, close: () => {} }));
    const asked: number[] = [];
    const shot = await captureFullPage({
      page: {
        metrics: async () => ({ scrollHeight: first, viewportHeight: 700, viewportWidth: 1000, dpr: 1 }),
        scrollTo: async (y) => {
          asked.push(y);
          const height = heights(asked.length, y);
          return { y: Math.min(y, Math.max(0, height - 700)), height };
        },
        hideFixed: async () => {},
        restore: async () => {},
      },
      captureVisible: async () => "data:image/png;base64,AAAA",
      slot: async () => {},
    });
    return { asked, height: shot.height, truncated: shot.truncated };
  };

  it("goes on to the end that the page has reached", async () => {
    expect(await capture(1500, (frame) => (frame < 3 ? 1500 : 2900))).toEqual({ asked: [0, 700, 800, 1400, 2100, 2200], height: 2900, truncated: false });
  });

  it("ends, and stays within the longest picture, however the page grows", async () => {
    const endless = await capture(1500, (_, y) => y + 5000);
    expect(endless).toMatchObject({ height: 30_000, truncated: true });
    expect(endless.asked.length).toBe(43);
    // A page that grows by a few pixels each time does not hold the tab for thousands of frames.
    expect((await capture(1500, (frame) => 1500 + 5 * frame)).asked.length).toBe(43);
  });

  it("leaves off an end that the page no longer has", async () => {
    expect((await capture(3000, () => 1500)).height).toBe(1500);
  });
});
