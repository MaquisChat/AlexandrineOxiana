/**
 * Full-page screenshot: scroll the page one viewport at a time, take `tabs.captureVisibleTab` of
 * each step (at most two calls a second, the browser's limit) and stitch the frames into one PNG on
 * an OffscreenCanvas in the background.
 *
 *  - The image is at most 30,000 pixels high (longer pages are cut, and the reply says so).
 *  - Its area stays inside a budget derived from the device's memory and the canvas area limit; a
 *    larger page is scaled down rather than failing.
 *  - Bars fixed to the window are hidden after the first frame; they would repeat on every frame. Sticky headings and
 *    table heads stand at their ordinary place in the page meanwhile.
 *  - Text that scrolls in a box of its own, or that a dialog holds still, is laid out in full meanwhile (FR-1079).
 *  - A page that grows while its own pictures arrive is photographed to its end; what a page adds because it is
 *    scrolled (a feed) is not followed (FR-1086).
 *  - Everything that is changed for the picture is put back afterwards, with the scroll position, also on error.
 */
import { around, childrenOf, nameOf, shadowOf, shownElements, typeOf } from "./page-elements.js";

export const MAX_SCREENSHOT_HEIGHT = 30_000;
/** chrome.tabs.captureVisibleTab allows two calls per second. */
export const CAPTURE_INTERVAL_MS = 550;
/** Chromium's canvas area limit (16,384²). */
export const MAX_CANVAS_AREA = 268_435_456;
/** Keep the PNG well inside the service's 25 MB screenshot limit and 32 MB request limit. */
export const MAX_PNG_BYTES = 18 * 1024 * 1024;

export interface PageMetrics {
  scrollHeight: number;
  viewportHeight: number;
  viewportWidth: number;
  dpr: number;
}

export interface CapturePlan {
  /** Scroll offsets (CSS px) to capture, in order. */
  positions: number[];
  /** Height of the page area captured (CSS px). */
  cssHeight: number;
  outWidth: number;
  outHeight: number;
  /** Output pixels per device pixel (1 unless the memory budget forced a smaller image). */
  scale: number;
  truncated: boolean;
}

/** How many pixels the stitched image may have on this device (4 bytes each). */
export function memoryBudgetPixels(deviceMemoryGb: number | undefined): number {
  const gb = typeof deviceMemoryGb === "number" && deviceMemoryGb > 0 ? deviceMemoryGb : 4;
  return Math.min(MAX_CANVAS_AREA, Math.max(8_000_000, Math.floor((gb * 2 ** 30) / 64)));
}

export function planCapture(m: PageMetrics & { maxPixels: number }): CapturePlan {
  const vh = Math.max(1, Math.floor(m.viewportHeight));
  const dpr = m.dpr > 0 ? m.dpr : 1;
  const maxCss = Math.floor(MAX_SCREENSHOT_HEIGHT / dpr);
  const full = Math.max(Math.ceil(m.scrollHeight), vh);
  const cssHeight = Math.min(full, maxCss);
  const positions: number[] = [];
  const last = Math.max(0, cssHeight - vh);
  for (let y = 0; y < last; y += vh) positions.push(y);
  positions.push(last);
  let outWidth = Math.round(m.viewportWidth * dpr);
  let outHeight = Math.round(cssHeight * dpr);
  let scale = 1;
  if (outWidth * outHeight > m.maxPixels) {
    scale = Math.sqrt(m.maxPixels / (outWidth * outHeight));
    outWidth = Math.max(1, Math.floor(outWidth * scale));
    outHeight = Math.max(1, Math.floor(outHeight * scale));
  }
  return { positions, cssHeight, outWidth, outHeight, scale, truncated: full > cssHeight };
}

/** Waits until the next captureVisibleTab call is allowed; returns the time of that call. */
export async function waitForSlot(lastAt: number | undefined, clock: () => number = Date.now, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<number> {
  if (lastAt !== undefined) {
    const wait = lastAt + CAPTURE_INTERVAL_MS - clock();
    if (wait > 0) await sleep(wait);
  }
  return clock();
}

/**
 * One limiter shared by every capture the background runs (R112): callers queue in order, and each
 * call to `slot()` returns when the next captureVisibleTab call is allowed.
 */
export function createCaptureLimiter(clock: () => number = Date.now, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): () => Promise<void> {
  let last: number | undefined;
  let queue: Promise<void> = Promise.resolve();
  return () => {
    const turn = queue.then(async () => {
      last = await waitForSlot(last, clock, sleep);
    });
    queue = turn.catch(() => {});
    return turn;
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ---- in the page (run by the content script) ----

/** How long the capture waits for pictures on their way in the window: at one place, and in all. */
const PICTURES_WAIT_STEP_MS = 2000;
const PICTURES_WAIT_MS = 10_000;

/** Where the page stands after a scroll step, and its height then (CSS px). */
export interface ScrolledTo {
  y: number;
  height: number;
}

const heightOf = (el: Element): number => el.getBoundingClientRect().height;
const PICTURE = /^(?:img|picture|video|iframe|embed|object)$/;
const lettersIn = (node: Node): number => (Reflect.get(Node.prototype, "textContent", node) as string).replace(/\s+/g, "").length;
/** The letters of the text directly in `el`. */
const ownLetters = (el: Element): number => Array.from(childrenOf(el)).reduce((sum, node) => sum + (typeOf(node) === 3 ? (node.nodeValue ?? "").replace(/\s+/g, "").length : 0), 0);
/** A picture (or frame) by itself, or in a wrapper that holds no words but a figure's caption. */
const isPicture = (el: Element): boolean => PICTURE.test(nameOf(el)) || (!!el.querySelector("img, video, iframe, embed, object") && (nameOf(el) === "figure" || !lettersIn(el)));

/** One element's own style before and after the capture's changes, to put it back exactly. */
interface Changed {
  el: Element;
  style: CSSStyleDeclaration;
  /** The attribute as it was written, letter by letter; null where there was none. */
  attribute: string | null;
  before: string;
  after: string;
  /** The page itself changed the style between two changes of the capture. */
  touched?: true;
  /** What each value was, and what the capture made of it. */
  values: Array<{ name: string; value: string; priority: string; ours: string; oursPriority: string }>;
}

/** Whether a value is still the capture's own: the page has not replaced or removed it since. */
const stillOurs = (style: CSSStyleDeclaration, v: Changed["values"][number]): boolean =>
  style.getPropertyValue(v.name) === v.ours && style.getPropertyPriority(v.name) === v.oursPriority;

/** Page-side steps of a screenshot; one instance per capture. */
export class PageScroller {
  private readonly startX: number;
  private readonly startY: number;
  private readonly root: HTMLElement;
  private readonly body: HTMLElement | null;
  private readonly changed = new Map<Element, Changed>();
  /** Where the boxes inside the page were scrolled to, and what stood at the top of each, how far down. */
  private scrolled: Array<{ el: Element; left: number; top: number; seen?: { el: Element; top: number; text: string } }> = [];
  private firstHeight = 0;
  /** The place in the page (NaN: not shown), the height and the element around it, at the start, of all that stood in the page then. */
  private readonly atStart = new Map<Element, { top: number; height: number; place: Element | null }>();
  private waitLeft = PICTURES_WAIT_MS;
  private boxLifted = false;
  /** What a lifted box is passed over: how far the text has moved down since the first frame (see hold). */
  private passedOver = 0;
  /** Where the window was scrolled to for this frame. */
  private placed = 0;
  /** The text in the window, and where it stands in the page. */
  private lastSeen: Array<{ node: Node; text: string | null; top: number }> = [];
  private moves: MutationObserver | undefined;
  private sizes: ResizeObserver | undefined;
  private over = false;

  constructor(private readonly win: Window) {
    this.startX = win.scrollX;
    this.startY = win.scrollY;
    this.root = win.document.documentElement;
    this.body = win.document.body;
    try {
      // Nothing of a scroll bar in the picture, and no stops but those the capture asks for (FR-1086).
      this.put(this.root, { "scroll-behavior": "auto", "overflow-anchor": "none", "scroll-snap-type": "none", "scrollbar-width": "none" });
      if (this.body && !/^(?:none)?$/.test(this.css(this.body).scrollSnapType)) this.put(this.body, { "scroll-snap-type": "none" });
      this.liftBox();
      this.unstick();
      for (const el of shownElements(this.root)) this.atStart.set(el, { top: el.getClientRects().length ? this.topOf(el) : NaN, height: heightOf(el), place: this.boxAround(el) });
      this.firstHeight = this.fullHeight();
    } catch (e) {
      this.restore();
      throw e;
    }
  }

  metrics(): PageMetrics {
    return {
      scrollHeight: this.fullHeight(),
      viewportHeight: this.win.innerHeight,
      viewportWidth: this.win.innerWidth,
      dpr: this.win.devicePixelRatio || 1,
    };
  }

  private topOf(el: Element): number {
    return el.getBoundingClientRect().top + this.win.scrollY;
  }

  /** The nearest element around `el` that has a box of its own (a wrapper with `display: contents`, or a slot, has none). */
  private boxAround(el: Element): Element | null {
    let at = around(el);
    while (at && this.css(at).display === "contents") at = around(at);
    return at;
  }

  private fullHeight(): number {
    return Math.max(this.root.scrollHeight, this.body?.scrollHeight ?? 0);
  }

  /**
   * Scrolls to `y` and waits for the page to paint, and for the pictures that are on their way in the window; returns
   * where the page actually is, and the height of the page now (see ownHeight), both without what was passed over.
   */
  async scrollTo(y: number): Promise<ScrolledTo> {
    if (this.boxLifted) this.hold();
    if (y <= 0) [this.passedOver, this.lastSeen] = [0, []];
    this.win.scrollTo({ left: 0, top: y + this.passedOver, behavior: "instant" });
    this.placed = this.win.scrollY;
    await this.painted();
    if (this.boxLifted) this.lastSeen = this.textInWindow();
    await new Promise((r) => setTimeout(r, 60));
    if (this.picturesUnderWay()) {
      const from = Date.now();
      const longest = Math.min(PICTURES_WAIT_STEP_MS, this.waitLeft);
      while (Date.now() - from < longest && this.picturesUnderWay()) await new Promise((r) => setTimeout(r, 50));
      this.waitLeft -= Date.now() - from;
      await this.painted();
    }
    // The page was put back while this step waited (a hidden tab paints nothing): it is not changed again.
    if (this.over) throw new Error("No screenshot in progress.");
    this.unstick(); // what the page has added since
    if (this.boxLifted) {
      const was = this.win.scrollY;
      this.hold();
      if (this.win.scrollY !== was) await this.painted();
      this.lastSeen = this.textInWindow();
    }
    return { y: this.win.scrollY - this.passedOver, height: this.ownHeight() - this.passedOver };
  }

  /** The text in the window now, from top to bottom: that of the column which takes most of it, without small labels. */
  private textInWindow(): PageScroller["lastSeen"] {
    const found: Array<PageScroller["lastSeen"][number] & { left: number; right: number; height: number }> = [];
    const known: Parameters<PageScroller["showsThrough"]>[1] = new Map();
    for (const el of shownElements(this.root)) {
      const nodes = Array.from(childrenOf(el)).filter((node) => typeOf(node) === 3 && node.nodeValue?.trim());
      if (!nodes.length || !el.checkVisibility({ visibilityProperty: true })) continue;
      const { left, right } = el.getBoundingClientRect();
      for (const node of nodes) {
        const { top, bottom } = this.placeOf(node);
        const seen = bottom > 0 && top < this.win.innerHeight && this.showsThrough(el, known);
        if (!seen) continue;
        const height = Math.min(bottom, seen.bottom) - Math.max(top, seen.top);
        if (height > 0) found.push({ node, text: node.nodeValue, top: top + this.win.scrollY, left, right, height });
      }
    }
    const crosses = (one: { left: number; right: number }) => found.filter(({ left, right }) => left < one.right && right > one.left);
    const area = (all: typeof found) => all.reduce((sum, { left, right, height }) => sum + (right - left) * height, 0);
    // A column is all that stands above or below its widest piece.
    let column: typeof found = [];
    let most = 0;
    for (const one of new Map(found.map((each) => [`${each.left} ${each.right}`, each])).values()) {
      const all = crosses(one).filter(({ left, right }) => right - left <= one.right - one.left && 2 * (right - left) >= one.right - one.left);
      if (area(all) > most) [column, most] = [all, area(all)];
    }
    return column.sort((a, b) => a.top - b.top);
  }

  /**
   * Between which lines of the window the text of `el` can be seen: what is around it can cut it off. Null for text that
   * does not go with the page: what is fixed to the window, and what stands in a small box that scrolls by itself.
   */
  private showsThrough(el: Element, known: Map<Element, { top: number; bottom: number } | null>): { top: number; bottom: number } | null {
    const before = known.get(el);
    if (before !== undefined) return before;
    const outer = around(el);
    let seen = outer ? this.showsThrough(outer, known) : { top: 0, bottom: this.win.innerHeight };
    if (seen && el !== this.root && el !== this.body) {
      const s = this.css(el);
      if (s.position === "fixed" && !this.heldByPart(el)) seen = null;
      else if (/^(?:auto|scroll)$/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1) seen = null;
      else if (s.overflowY !== "visible") {
        const { top, bottom } = el.getBoundingClientRect();
        seen = { top: Math.max(seen.top, top), bottom: Math.min(seen.bottom, bottom) };
      }
    }
    known.set(el, seen);
    return seen;
  }

  private placeOf(node: Node): DOMRect {
    const range = this.win.document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  }

  /**
   * In a box laid out in full, the mark by which a chat knows that its top is in view stays in view, so it can load
   * message after message above the text. The text at the top of a frame keeps its place in the window: what is put above
   * it is passed over. The page's own scrolling, to a message that has just come, is taken back. Called before the browser
   * paints, so no frame shows the text elsewhere. The browser's own way to do so (`overflow-anchor`) follows whatever
   * stands first in the page, such as a list beside the text.
   * A list that has drawn its rows anew has nothing left to go by, and is not followed.
   */
  private readonly hold = (): void => {
    if (this.over) return;
    const moves: number[] = [];
    for (const { node, text, top } of this.lastSeen) {
      const place = node.isConnected && node.nodeValue === text && this.placeOf(node);
      if (!place || !place.height) continue;
      const by = Math.round(place.top + this.win.scrollY - top);
      moves.push(by);
      // Text that moves by itself (a headline that slides) takes nothing with it: the next piece has not moved as far.
      if (!by || Math.abs(by - moves.at(-2)!) <= 1) break;
    }
    // Where the next ones moved on further than the first, something has grown between them and it.
    const [first = 0, last = 0] = [moves[0], moves.at(-1)];
    const grown = first * last > 0 && Math.abs(last) >= Math.abs(first);
    const by = !grown && (!last || Math.abs(last - moves.at(-2)!) <= 1) ? last : first;
    if (Math.abs(by) >= 1) {
      for (const seen of this.lastSeen) seen.top += by;
      this.passedOver += by;
      this.placed += by;
    }
    if (Math.abs(this.win.scrollY - this.placed) >= 1) this.win.scrollTo({ left: 0, top: this.placed, behavior: "instant" });
  };

  private painted(): Promise<void> {
    return new Promise((r) => this.win.requestAnimationFrame(() => this.win.requestAnimationFrame(() => r())));
  }

  private picturesUnderWay(): boolean {
    return shownElements(this.root).some((el) => {
      if (nameOf(el) !== "img" || (el as HTMLImageElement).complete) return false;
      const r = el.getBoundingClientRect();
      return r.bottom >= 0 && r.top <= this.win.innerHeight && el.checkVisibility();
    });
  }

  /**
   * Hides what is fixed to the window (after the first frame, so it appears once, where the reader saw it). What is
   * fixed to a part of the page only (one that is moved or turned, for example) scrolls with the page and stays.
   */
  hideFixed(): void {
    const fixed = shownElements(this.root).filter((el) => el !== this.body && this.css(el).position === "fixed" && !this.heldByPart(el));
    for (const el of fixed) this.put(el, { visibility: "hidden" });
    // The browser takes the focus from what is hidden. The field the person is in is made clear as glass instead.
    let focused = this.win.document.activeElement;
    for (let inner = focused; inner; inner = shadowOf(inner)?.activeElement ?? null) focused = inner;
    for (let at = focused; at; at = around(at)) {
      if (!fixed.includes(at)) continue;
      // A dialog that has the focus itself is hidden with the shade behind it.
      if (!focused!.matches(":modal, :popover-open")) this.put(focused!, { visibility: "visible", opacity: "0" });
      return;
    }
  }

  /**
   * Sticky elements (day headings, table heads, bars) get their ordinary place in the page, so that each appears once,
   * where it belongs. One in a small scrolling box is left alone: it sticks to that box, which stays as it is.
   */
  private unstick(): void {
    const sticky = shownElements(this.root).filter((el) => this.css(el).position === "sticky" && this.scrollsWithWindow(el));
    // `relative` without offsets: what is placed inside such a heading keeps its place.
    for (const el of sticky) this.put(el, { position: "relative", top: "auto", right: "auto", bottom: "auto", left: "auto" });
  }

  /**
   * The one box that scrolls most of the page's text while the window stands still (FR-1079). Small scrolling boxes
   * (code, a chat, a list) are none. `overflow: hidden` counts for the body only: there a dialog holds the page still;
   * elsewhere it hides what the reader does not see either.
   */
  private textBox(all: Element[]): Element | undefined {
    const { root, body, win } = this;
    const held = body && this.css(body);
    // The body's own overflow is the window's, unless the document element has one too.
    const bodyScrolls = held && this.css(root).overflowY !== "visible" && !/^(?:visible|clip)$/.test(held.overflowY);
    const boxes = all.filter((el) => {
      if (el === root || nameOf(el) === "textarea") return false;
      if (el === body && held?.position === "fixed") return Math.max(heightOf(el), el.scrollHeight) > win.innerHeight + 1;
      // A dialog can hold still what is around the text instead of the body.
      if (heightOf(el) > win.innerHeight + 1 && this.css(el).position === "fixed") return true;
      if (el.scrollHeight <= el.clientHeight + 1) return false;
      if (el === body) return bodyScrolls;
      return el.clientHeight >= win.innerHeight / 2 && el.clientWidth >= win.innerWidth / 4 && /^(?:auto|scroll)$/.test(this.css(el).overflowY);
    });
    if (!boxes.length) return undefined;
    const amount = new Map<Element, number>();
    // From the last element to the first: each has the sum of all within it before it is added to the one around it.
    for (let i = all.length - 1; i >= 0; i--) {
      const el = all[i]!;
      let own = 0;
      if (!/^(?:script|style|noscript|template|title|textarea)$/.test(nameOf(el))) {
        own = ownLetters(el);
      }
      const sum = (amount.get(el) ?? 0) + (own && el.checkVisibility({ visibilityProperty: true }) ? own : 0);
      amount.set(el, sum);
      const outer = around(el);
      if (outer) amount.set(outer, (amount.get(outer) ?? 0) + sum);
    }
    // At most one box, or several inside each other, can hold more than half. The innermost of them scrolls the text.
    return boxes.filter((el) => amount.get(el)! > amount.get(root)! / 2).at(-1);
  }

  /** Lets that box, and all around it, grow to the height of the text. Everything else keeps its size. */
  private liftBox(): void {
    const all = shownElements(this.root);
    const box = this.textBox(all);
    if (!box) return;
    this.scrolled = all.filter((el) => el !== this.root && (el.scrollTop || el.scrollLeft)).map((el) => ({ el, left: el.scrollLeft, top: el.scrollTop, seen: this.seenFirst(all, el) }));
    const lifted = new Set<Element>();
    for (let at: Element | null = box; at; at = around(at)) lifted.add(at);
    // Measured first, changed afterwards.
    const changes: Array<[Element, Record<string, string>]> = [];
    for (const el of all) {
      if (lifted.has(el) || !el.clientHeight || el.scrollHeight <= el.clientHeight + 1 || !/^(?:auto|scroll)$/.test(this.css(el).overflowY)) continue;
      const { height } = this.css(el);
      changes.push([el, { height, "min-height": height, "max-height": height }]);
    }
    for (const el of lifted) {
      const s = this.css(el);
      const outer = around(el);
      const row = outer && this.css(outer);
      const values: Record<string, string> = { height: "auto", "max-height": "none" };
      if (s.contain !== "none") values.contain = "none";
      if (s.containerType === "size") values["container-type"] = "inline-size";
      if (el === this.root || el === this.body) {
        if (s.position === "fixed") values.position = "static";
      } else if (s.position === "fixed" || s.position === "absolute") {
        const above = s.position === "fixed" && parseFloat(s.top) < 0; // held still where the reader was
        Object.assign(values, { position: "absolute", top: above ? "0px" : s.top, bottom: "auto" });
      } else if (s.position === "relative" && s.top) values.top = s.top;
      // Moved by a part of its own height (centred by -50 %), it would move further up as it grows: moved as far as before.
      if (s.transform && s.transform !== "none") Object.assign(values, { transform: s.transform, "transform-origin": s.transformOrigin });
      const [x, y, z = ""] = s.translate?.match(/calc\([^)]*\)|\S+/g) ?? [];
      if (y?.includes("%")) values.translate = `${x} ${y.replace(/(-?[\d.]+)%/g, (_, n: string) => `${(Number(n) * heightOf(el)) / 100}px`)} ${z}`;
      // Wide things stay cut at the box's sides, as they were.
      if (el !== this.root && s.overflowY !== "visible") Object.assign(values, { "overflow-x": "clip", "overflow-y": "visible" });
      if (row && /flex$/.test(row.display) && row.flexDirection.startsWith("column")) Object.assign(values, { "flex-grow": "0", "flex-shrink": "0", "flex-basis": "auto" });
      if (/grid$/.test(s.display)) values["grid-template-rows"] = s.gridTemplateRows.replace(/[\d.]+px/g, "minmax($&, auto)");
      changes.push([el, values]);
    }
    for (const [el, values] of changes) this.put(el, values);
    this.boxLifted = true;
    this.moves = new MutationObserver(this.hold);
    this.moves.observe(box, { childList: true, subtree: true, characterData: true });
    this.sizes = new ResizeObserver(this.hold);
    this.sizes.observe(box);
    this.win.addEventListener("scroll", this.hold);
  }

  /** What stands first in a scrolled box as the reader sees it, to find the place again if the page puts more above it. */
  private seenFirst(all: Element[], box: Element): { el: Element; top: number; text: string } | undefined {
    const edge = box.getBoundingClientRect().top;
    for (let i = all.indexOf(box) + 1; i < all.length; i++) {
      const el = all[i]!;
      const r = el.getBoundingClientRect();
      if (!r.height || r.top < edge) continue;
      let at: Element | null = el;
      while (at && at !== box && !/^(?:sticky|fixed)$/.test(this.css(at).position)) at = around(at);
      if (at === box) return { el, top: r.top - edge, text: Reflect.get(Node.prototype, "textContent", el) as string };
      if (!at) return undefined;
    }
    return undefined;
  }

  /**
   * How far down most of the text that stood in the lifted box at the start has moved since: a chat loads its earlier
   * messages when the top of its box comes into view, as it does in the picture. The picture becomes longer by as much,
   * so that the text that stood there is still in it to its end.
   */
  private pushedDown(): number {
    if (!this.boxLifted) return 0;
    const moved: Array<{ by: number; letters: number }> = [];
    let all = 0;
    for (const [el, { top }] of this.atStart) {
      if (Number.isNaN(top) || !el.isConnected || !el.checkVisibility({ visibilityProperty: true })) continue;
      const letters = ownLetters(el);
      if (letters) moved.push({ by: this.topOf(el) - top, letters });
      all += letters;
    }
    let sum = 0;
    for (const { by, letters } of moved.sort((a, b) => a.by - b.by)) if ((sum += letters) > all / 2) return Math.max(0, by);
    return 0;
  }

  /**
   * The height of the page now, as far as it grew by pictures (and frames) of its own that have arrived since the start:
   * by those that stood in it then, and by those that were put into it, one at a place or one for each element that they
   * replace. What else makes a page longer while it is scrolled is new content that the scrolling asked for, such as a
   * feed's next entries; it does not count, so the picture of a feed ends where its page ended. In a lifted box the
   * text can also be pushed down (see pushedDown).
   */
  private ownHeight(): number {
    const now = this.fullHeight();
    if (now <= this.firstHeight) return now;
    let grown = 0;
    const within = new Map<Element, Element[]>();
    const added = new Set<Element>();
    const places = new Map<Element, Element[]>();
    for (const el of shownElements(this.root)) {
      const place = this.boxAround(el);
      if (place && !within.get(place)?.push(el)) within.set(place, [el]);
      const before = this.atStart.get(el);
      if (before) {
        if (PICTURE.test(nameOf(el)) && nameOf(el) !== "picture") grown += Math.max(0, heightOf(el) - before.height);
      } else if (place && this.atStart.has(place)) {
        const picture = nameOf(place) === "picture" ? place : el;
        added.add(picture);
        places.set(this.boxAround(picture)!, []);
      }
    }
    if (places.size) for (const [el, { place }] of this.atStart) if (place) places.get(place)?.push(el);
    for (const [place, stood] of places) grown += this.grownWithin(place, within.get(place)!, stood, added);
    return Math.min(now, this.firstHeight + Math.ceil(grown + this.pushedDown()));
  }

  /**
   * By how much the pictures among `added` have moved apart what stood around them in `place`: `now` is what stands in it,
   * `stood` what stood in it at the start.
   */
  private grownWithin(place: Element, now: Element[], stood: Element[], added: Set<Element>): number {
    const start = (el: Element) => this.atStart.get(el)!;
    let grown = 0;
    let above: Element | undefined;
    let between: Element[] = [];
    for (const el of [...now, undefined]) {
      if (el && !el.getClientRects().length) continue;
      if (el && added.has(el)) {
        between.push(el);
        continue;
      }
      if (el && Number.isNaN(start(el).top)) continue;
      if (between.length && between.every(isPicture)) {
        const gone = stood.slice(above ? stood.indexOf(above) + 1 : 0, el ? stood.indexOf(el) : undefined).filter((e) => !now.includes(e)).length;
        if (between.length <= Math.max(1, gone)) {
          const gap = (top: (of: Element) => number, height: (of: Element) => number) =>
            (el ? top(el) : top(place) + height(place)) - (above ? top(above) + height(above) : top(place));
          const more = gap((of) => this.topOf(of), heightOf) - gap((of) => start(of).top, (of) => start(of).height);
          if (more > 0) grown += more;
        }
      }
      between = [];
      above = el;
    }
    return grown;
  }

  restore(): void {
    this.over = true;
    this.moves?.disconnect();
    this.sizes?.disconnect();
    this.win.removeEventListener("scroll", this.hold);
    const all = [...this.changed.values()];
    const untouched = all.filter((c) => !c.touched && c.style.cssText === c.after);
    // Only the capture's own values are taken back: what the page has replaced or removed since stays so.
    const takeBack = (transitions: boolean): void => {
      for (const { style, values } of all) {
        for (const v of values) {
          if ((v.name === "transition-property") !== transitions || !stillOurs(style, v)) continue;
          if (v.value) style.setProperty(v.name, v.value, v.priority);
          else style.removeProperty(v.name);
        }
      }
    };
    takeBack(false);
    void this.root.offsetHeight; // laid out once before the page's transitions are back, or they would run now
    takeBack(true);
    for (const c of untouched) {
      c.style.cssText = c.before;
      if (c.attribute === null || c.el.getAttribute("style") === c.attribute) continue;
      // The browser writes the attribute in its own way; a page's rule can look for the page's.
      c.el.setAttribute("style", c.attribute);
      if (c.style.cssText !== c.before) c.style.cssText = c.before;
    }
    // Read first: Chromium does not remove an attribute that it has not written out yet.
    for (const c of all) if (c.attribute === null && c.el.getAttribute("style") === "") c.el.removeAttribute("style");
    this.changed.clear();
    this.atStart.clear();
    for (const { el, left, top, seen } of this.scrolled) {
      el.scrollTo({ left, top, behavior: "instant" });
      // Where the page has put more above it meanwhile, the reader still stands at the same text.
      const moved = seen?.el.isConnected && Reflect.get(Node.prototype, "textContent", seen.el) === seen.text ? seen.el.getBoundingClientRect().top - el.getBoundingClientRect().top - seen.top : 0;
      if (Math.abs(moved) >= 1) el.scrollTo({ left, top: el.scrollTop + moved, behavior: "instant" });
    }
    this.scrolled = [];
    this.win.scrollTo({ left: this.startX, top: this.startY, behavior: "instant" });
  }

  private css(el: Element): CSSStyleDeclaration {
    return this.win.getComputedStyle(el);
  }

  /** Style values that win over the page's own rules, its animations and its transitions; noted for restore(). */
  private put(el: Element, values: Record<string, string>): void {
    const type = [HTMLElement, SVGElement].find((t) => el instanceof t);
    if (!type) return;
    const style = Reflect.get(type.prototype, "style", el) as CSSStyleDeclaration;
    let c = this.changed.get(el);
    if (!c) this.changed.set(el, (c = { el, style, attribute: el.getAttribute("style"), before: style.cssText, after: "", values: [] }));
    else if (style.cssText !== c.after) c.touched = true;
    for (const [name, value] of Object.entries({ "transition-property": "none", ...values })) {
      let v = c.values.find((known) => known.name === name);
      const first = !v;
      if (!v) c.values.push((v = { name, value: "", priority: "", ours: "", oursPriority: "" }));
      // Noted once; and again where the page has written its own over the capture's.
      if (first || !stillOurs(style, v)) Object.assign(v, { value: style.getPropertyValue(name), priority: style.getPropertyPriority(name) });
      style.setProperty(name, value, "important");
      v.ours = style.getPropertyValue(name);
      v.oursPriority = style.getPropertyPriority(name);
    }
    c.after = style.cssText;
  }

  /** Whether a part of the page around `el` holds fixed elements to itself instead of to the window. */
  private heldByPart(el: Element): boolean {
    if (el.matches(":modal, :popover-open")) return false; // shown above the page, whatever stands around it
    for (let at = around(el); at; at = around(at)) {
      const s = this.css(at);
      if (
        [s.transform, s.translate, s.rotate, s.scale, s.perspective].some((v) => v && v !== "none") ||
        (at !== this.root && [s.filter, s.backdropFilter].some((v) => v && v !== "none")) ||
        /transform|translate|rotate|scale|perspective|filter/.test(s.willChange) ||
        /layout|paint|strict|content/.test(s.contain)
      )
        return true;
    }
    return false;
  }

  /** Whether `el` scrolls with the window: no box around it scrolls, or cuts off, by itself. */
  private scrollsWithWindow(el: Element): boolean {
    const free = (at: Element) => [this.css(at).overflowX, this.css(at).overflowY].every((v) => v === "visible" || v === "clip");
    for (let at = around(el); at && at !== this.root; at = around(at)) {
      // The body's own overflow is the window's, unless the document element has one too.
      if (at === this.body && free(this.root)) continue;
      if (!free(at)) return false;
    }
    return true;
  }
}

// ---- in the background ----

export interface ScreenshotDeps {
  /** Runs the page-side steps in the tab. */
  page: {
    metrics(): Promise<PageMetrics>;
    scrollTo(y: number): Promise<ScrolledTo>;
    hideFixed(): Promise<void>;
    restore(): Promise<void>;
  };
  /** tabs.captureVisibleTab as a PNG data: URL. */
  captureVisible(): Promise<string>;
  /** Waits for the shared captureVisibleTab rate limit (createCaptureLimiter). */
  slot(): Promise<void>;
  deviceMemoryGb?: number;
}

export interface Screenshot {
  png: Uint8Array;
  width: number;
  height: number;
  truncated: boolean;
  scaled: boolean;
}

async function encode(canvas: OffscreenCanvas): Promise<Uint8Array> {
  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
}

/** A canvas of another size with `from` drawn over its whole width, at the top. */
function redrawn(from: OffscreenCanvas, outWidth: number, outHeight: number): OffscreenCanvas {
  const to = new OffscreenCanvas(outWidth, outHeight);
  to.getContext("2d")!.drawImage(from, 0, 0, outWidth, Math.round((from.height * outWidth) / from.width));
  return to;
}

export async function captureFullPage(deps: ScreenshotDeps): Promise<Screenshot> {
  try {
    const m = await deps.page.metrics();
    const maxPixels = memoryBudgetPixels(deps.deviceMemoryGb);
    let plan = planCapture({ ...m, maxPixels });
    let canvas = new OffscreenCanvas(plan.outWidth, plan.outHeight);
    if (!canvas.getContext("2d")) throw new Error("This browser cannot draw the screenshot.");
    // However the page grows: no more frames than the longest picture needs.
    const mostFrames = planCapture({ ...m, scrollHeight: Number.MAX_SAFE_INTEGER, maxPixels }).positions.length;
    let height = m.scrollHeight;
    let drawnTo = 0;
    let next: number | undefined = 0;
    for (let i = 0; next !== undefined && i < mostFrames; i++) {
      const at = await deps.page.scrollTo(next);
      if (i > 0) await deps.page.hideFixed();
      await deps.slot();
      const dataUrl = await deps.captureVisible();
      const bmp = await createImageBitmap(new Blob([base64ToBytes(dataUrl.slice(dataUrl.indexOf(",") + 1)) as BlobPart], { type: "image/png" }));
      try {
        if (at.height > height) {
          // The page grew while its pictures arrived: the picture grows with it.
          height = at.height;
          plan = planCapture({ ...m, scrollHeight: height, maxPixels });
          if (plan.outHeight !== canvas.height || plan.outWidth !== canvas.width) canvas = redrawn(canvas, plan.outWidth, plan.outHeight);
        }
        const g = canvas.getContext("2d")!;
        g.drawImage(bmp, 0, Math.round((at.y * plan.outWidth) / m.viewportWidth), plan.outWidth, Math.round((bmp.height * plan.outWidth) / bmp.width));
      } finally {
        bmp.close();
      }
      drawnTo = Math.max(drawnTo, at.y + m.viewportHeight);
      const last: number = next;
      next = plan.positions.find((y) => y > last);
    }
    // The end that no frame reached (the page became shorter, or the frames ran out) is left off, not kept as a blank.
    if (drawnTo < plan.cssHeight - 1) {
      const cut = new OffscreenCanvas(canvas.width, Math.max(1, Math.round((drawnTo * plan.outWidth) / m.viewportWidth)));
      cut.getContext("2d")!.drawImage(canvas, 0, 0);
      canvas = cut;
    }
    let png = await encode(canvas);
    let scaled = plan.scale < 1;
    // Too big for the service: shrink until it fits.
    for (let tries = 0; png.length > MAX_PNG_BYTES && tries < 5; tries++) {
      const smaller = new OffscreenCanvas(Math.max(1, Math.floor(canvas.width * 0.7)), Math.max(1, Math.floor(canvas.height * 0.7)));
      smaller.getContext("2d")!.drawImage(canvas, 0, 0, smaller.width, smaller.height);
      canvas = smaller;
      png = await encode(canvas);
      scaled = true;
    }
    if (png.length > MAX_PNG_BYTES) throw new Error("The screenshot is too large to send.");
    return { png, width: canvas.width, height: canvas.height, truncated: plan.truncated, scaled };
  } finally {
    await deps.page.restore();
  }
}
