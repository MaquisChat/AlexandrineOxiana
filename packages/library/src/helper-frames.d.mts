export const INPUT_LIMIT: number;
export const OUTPUT_LIMIT: number;
export const STRIP_OUTPUT_LIMIT: number;
/** UTF-16 units. A longer cleaner reply stays as bytes in the parent. */
export const STRIP_STRING_LIMIT: number;
/** UTF-16 units one BoundedHtml slice may read. */
export const STRIP_SLICE_LIMIT: number;

/** UTF-16 units of the longest saved page a page helper takes (Guard A). */
export const PAGE_INPUT_UNITS: number;
/** UTF-16 units of the longest text it answers with. */
export const PAGE_OUTPUT_UNITS: number;

export type Kind = "cite" | "strip" | "page";

export interface Frame {
  id: number;
  op: string;
  body?: string;
}

export interface BoundedHtml {
  readonly length: number;
  /** Read [start, end) in UTF-16 units. Both bounds are required and at most STRIP_SLICE_LIMIT units may be read. */
  readonly slice: (start: number, end: number) => string;
}

export interface BoundedStripFrame {
  id: number;
  op: string;
  body?: string | BoundedHtml;
}

export interface Body {
  encoding: "json" | "l1" | "u16";
  length: number;
  chunks(): Iterable<Uint8Array>;
}

/** Notify on the first byte. Check wire constraints before accept, and call accept before any body allocation. */
export function readFrames(
  stream: NodeJS.ReadableStream,
  kind: Kind,
  accept: (id: number, op: string, n: number, encoding: Body["encoding"] | "none") => boolean,
  onFrame: (frame: Frame) => void,
  onHeaderStart?: () => void,
): Promise<void>;

/** Parent-side strip reader. Only HTML replies above stringLimit UTF-16 units use BoundedHtml. */
export function readBoundedStripFrames(
  stream: NodeJS.ReadableStream,
  stringLimit: number,
  accept: Parameters<typeof readFrames>[2],
  onFrame: (frame: BoundedStripFrame) => void,
  onHeaderStart?: () => void,
): Promise<void>;

/** The caller serializes frames and must retire the stream on rejection.
 * Report a write error synchronously to distinguish it from later cancellation. */
export function writeFrame(
  stream: NodeJS.WritableStream, kind: Kind, id: number, op: string, body?: Body, onWriteError?: () => void,
): Promise<void>;

export function needsUtf16(text: string): boolean;
export function outputBody(text: string): Body;
export function stripInputBody(text: string): Body;
export function stripOutputBody(text: string): Body;
/** The post an isolated caption belongs to. Throws unless it is letters, digits, "_" and "-". */
export function pagePostBody(postId: string): Body;
/** A saved page, of at most PAGE_INPUT_UNITS. */
export function pageInputBody(html: string): Body;
/** A page's text, of 1 to PAGE_OUTPUT_UNITS. */
export function pageOutputBody(text: string): Body;
