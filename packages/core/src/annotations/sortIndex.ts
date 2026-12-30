import type { Annotation } from "../model/annotation.js";
import type { PdfAnchor } from "../model/anchor.js";

/** The form of a Zotero sort index: "PPPPP|OOOOOO|TTTTT". */
export const SORT_INDEX_PATTERN = /^\d{5}\|\d{6}\|\d{5}$/;
/** The form of Zotero's sort index in an EPUB book: "SSSSS|OOOOOOOO" (the section of the book, then the offset in it). */
export const EPUB_SORT_INDEX_PATTERN = /^\d{5}\|\d{8}$/;

const clampInt = (n: number, max: number) => (Number.isFinite(n) ? Math.min(max, Math.max(0, Math.floor(n))) : n === Infinity ? max : 0);
const pad = (n: number, digits: number) => String(n).padStart(digits, "0");

/** Zotero's sort index, "PPPPP|OOOOOO|TTTTT" (page index from 0, character offset, distance from the page top); each part is clamped to its digits. */
export function pdfSortIndex(pageIndex: number, charOffset: number, top: number): string {
  return `${pad(clampInt(pageIndex, 99_999), 5)}|${pad(clampInt(charOffset, 999_999), 6)}|${pad(clampInt(top, 99_999), 5)}`;
}

interface Entry<T> {
  item: T;
  /** Earliest page of a pdf anchor; Infinity when it has none. */
  page: number;
  anchor?: PdfAnchor;
  /** Without a pdf anchor: the book (asset) of its epub-cfi anchors and the smallest of their stored indexes, when all are in one book and each has one. */
  book?: { assetId: string; sortIndex: string };
  top: number;
  left: number;
  time: number;
}

function bookOf(item: Annotation): Entry<Annotation>["book"] {
  let assetId: string | undefined;
  let sortIndex: string | undefined;
  for (const x of item.anchors) {
    if (x.kind !== "epub-cfi") continue;
    if (!x.sortIndex || (assetId !== undefined && x.assetId !== assetId)) return undefined;
    assetId = x.assetId;
    if (sortIndex === undefined || x.sortIndex < sortIndex) sortIndex = x.sortIndex;
  }
  return assetId !== undefined && sortIndex !== undefined ? { assetId, sortIndex } : undefined;
}

function entryOf<T extends Annotation>(item: T): Entry<T> {
  let anchor: PdfAnchor | undefined;
  for (const x of item.anchors) if (x.kind === "pdf" && (!anchor || x.page < anchor.page)) anchor = x;
  let top = -Infinity;
  let left = Infinity;
  if (anchor) {
    for (const r of anchor.rects) {
      if (r.y + r.h > top) top = r.y + r.h;
      if (r.x < left) left = r.x;
    }
  }
  const time = Date.parse(item.createdAt);
  return { item, page: anchor ? anchor.page : Infinity, anchor, book: anchor ? undefined : bookOf(item), top, left, time: Number.isNaN(time) ? 0 : time };
}

const cmp = (a: number | string, b: number | string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A copy of `list` in reading order. By page first (the earliest page of an annotation's pdf
 * anchors; annotations with no pdf anchor come last). Within a page: by stored `sortIndex` if EVERY
 * annotation of that page has one, otherwise the whole page geometrically (the highest rectangle
 * edge first, then the leftmost), never the two rules mixed (R195, A1). The annotations with no pdf
 * anchor: by the stored `sortIndex` of their epub-cfi anchors (the smallest of an annotation's) if
 * EVERY one of them has such anchors, each with an index, and all of them in one file (asset);
 * otherwise all of them by creation time, never the two mixed, and never the indexes of two books
 * compared (FR-1125). Ties go to creation time, then id, so the order is total and stable.
 */
export function sortAnnotations<T extends Annotation>(list: readonly T[]): T[] {
  const entries = list.map(entryOf);
  const allStored = new Map<number, boolean>();
  for (const e of entries) allStored.set(e.page, (allStored.get(e.page) ?? true) && !!e.anchor?.sortIndex);
  let book: string | undefined;
  let oneBook = true;
  for (const e of entries) {
    if (e.anchor) continue;
    if (!e.book || (book !== undefined && e.book.assetId !== book)) oneBook = false;
    else book = e.book.assetId;
  }
  return entries
    .sort((a, b) => {
      if (a.page !== b.page) return cmp(a.page, b.page);
      if (a.anchor && b.anchor) {
        const c = allStored.get(a.page) ? cmp(a.anchor.sortIndex!, b.anchor.sortIndex!) : cmp(b.top, a.top) || cmp(a.left, b.left);
        if (c) return c;
      } else if (oneBook && a.book && b.book) {
        const c = cmp(a.book.sortIndex, b.book.sortIndex);
        if (c) return c;
      }
      return cmp(a.time, b.time) || cmp(a.item.createdAt, b.item.createdAt) || cmp(a.item.id, b.item.id);
    })
    .map((e) => e.item);
}
