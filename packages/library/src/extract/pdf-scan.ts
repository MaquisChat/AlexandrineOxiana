/**
 * Which pages of a PDF are scans (FR-1059): a page whose picture holds words that are not in the file as text. Told from
 * what pdf.js says the page draws, without decoding a picture.
 */

/** Pages looked at in one document. A longer one is looked at in part: its first and last ten pages, the others spread evenly between them. */
const LOOK_PAGES = 60;
const LOOK_ENDS = 10;

/**
 * A page with a picture over most of it and fewer letters than this is a scan with a typed line on it (a library's
 * stamp, a court's header). The stamps tried had 30 and about 70 letters; the notes that article archives print
 * ("Downloaded from ... All use subject to ...") have up to about 150. A page of prose has well over 1,000.
 */
export const LITTLE_TEXT_CHARS = 200;
/** The part of the page a picture covers from which a page with little text counts as a scan: more than most. */
const COVERS_MOST = 0.6;
/** The part of the page from which a picture on a page without any text counts: a receipt on a white page, not a mark or a logo. */
const COVERS_SOME = 0.05;
/** Lines and curves on a page without any text from which they may be letters drawn as shapes: this many numbers in their paths. */
const SHAPE_NUMBERS = 1000;

/** The pages to look at, in this order: the first ten, the last ten, then the others. */
export function pagesToLookAt(numPages: number): number[] {
  const all = Array.from({ length: numPages }, (_, i) => i + 1);
  const between = all.slice(LOOK_ENDS, -LOOK_ENDS);
  const n = Math.min(between.length, LOOK_PAGES - 2 * LOOK_ENDS);
  const spread = Array.from({ length: n }, (_, k) => between[Math.floor(((k + 0.5) * between.length) / n)]!);
  return [...all.slice(0, LOOK_ENDS), ...all.slice(LOOK_ENDS).slice(-LOOK_ENDS), ...spread];
}

export interface Drawn {
  /** The part of the page that pictures cover, 0 to 1. */
  covered: number;
  /** Text is there that nobody sees: written invisibly, or under a picture over most of the page. A recognition was here before. */
  hiddenText: boolean;
  /** Numbers in the paths of lines, curves and shapes. */
  shapeNumbers: number;
}

export function partlyScanned(d: Drawn, chars: number): boolean {
  if (chars > 0) return d.covered >= COVERS_MOST && !d.hiddenText;
  return d.covered >= COVERS_SOME || d.shapeNumbers >= SHAPE_NUMBERS;
}

type Matrix = [number, number, number, number, number, number];
type Ops = Record<"beginText" | "setTextMatrix" | "moveText" | "setLeading" | "setLeadingMoveText" | "nextLine" | "shadingFill" | "save" | "restore" | "transform" | "paintFormXObjectBegin" | "paintFormXObjectEnd" | "setTextRenderingMode" | "showText" | "constructPath", number>;

const times = (m: Matrix, n: ArrayLike<number>): Matrix => [
  m[0] * n[0]! + m[2] * n[1]!,
  m[1] * n[0]! + m[3] * n[1]!,
  m[0] * n[2]! + m[2] * n[3]!,
  m[1] * n[2]! + m[3] * n[3]!,
  m[0] * n[4]! + m[2] * n[5]! + m[4],
  m[1] * n[4]! + m[3] * n[5]! + m[5],
];

/** Whether a list of glyphs (and numbers, the gaps between them) holds more than spaces: word processors write those anywhere. */
const writesLetters = (glyphs: unknown): boolean => Array.isArray(glyphs) && glyphs.some((g: { unicode?: string } | number | null) => typeof g === "object" && g?.unicode?.trim() !== "");

/** The page is measured in this many rows and columns. */
const GRID = 40;

/**
 * What a page draws, from pdf.js's list for it. A PDF draws a picture into the square from 0,0 to 1,1, which the page
 * stretches to the picture's place first; pdf.js leaves the picture itself out of the list (`maxImageSize`) and keeps
 * the stretching. So every such square is taken for a picture: one as large as a good part of the page is stretched
 * for nothing else but a colour gradient, which stands in the list, and the small ones cover nothing.
 */
export function visiblyDrawn(list: { fnArray: number[]; argsArray: unknown[] }, view: number[], OPS: Ops): Drawn {
  const [x0, y0, x1, y1] = [Math.min(view[0]!, view[2]!), Math.min(view[1]!, view[3]!), Math.max(view[0]!, view[2]!), Math.max(view[1]!, view[3]!)];
  const cells = new Set<number>();
  /** Where text was written so far: the start of each piece, on the page. */
  const places: { x: number; y: number }[] = [];
  /** Adds the square's cells and gives back those that are new; notes text that a picture over most of the page hides. */
  const place = (m: Matrix): number[] => {
    // Upright, or turned by a quarter: the square's outline is its box. A slightly skewed scan comes out a little larger.
    const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]];
    const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
    const cell = (v: number, from: number, to: number) => Math.min(GRID, Math.max(0, Math.round(((v - from) / (to - from)) * GRID)));
    const [left, right, low, high] = [cell(Math.min(...xs), x0, x1), cell(Math.max(...xs), x0, x1), cell(Math.min(...ys), y0, y1), cell(Math.max(...ys), y0, y1)];
    const added: number[] = [];
    for (let x = left; x < right; x++)
      for (let y = low; y < high; y++) {
        const c = y * GRID + x;
        if (!cells.has(c)) added.push(c);
        cells.add(c);
      }
    const most = Math.max(0, right - left) * Math.max(0, high - low) >= COVERS_MOST * GRID * GRID;
    if (most && places.some((p) => p.x >= Math.min(...xs) && p.x <= Math.max(...xs) && p.y >= Math.min(...ys) && p.y <= Math.max(...ys))) out.hiddenText = true;
    return added;
  };
  const out: Drawn = { covered: 0, hiddenText: false, shapeNumbers: 0 };
  /** `added`: the cells the latest stretching added. */
  let now: { m: Matrix; mode: number; added: number[] } = { m: [1, 0, 0, 1, 0, 0], mode: 0, added: [] };
  const saved: (typeof now)[] = [];
  let line: Matrix = [1, 0, 0, 1, 0, 0];
  let leading = 0;
  const moveLine = (x: number, y: number) => (line = times(line, [1, 0, 0, 1, x, y]));
  list.fnArray.forEach((fn, i) => {
    const args = (list.argsArray[i] ?? []) as unknown[];
    if (fn === OPS.save) saved.push({ ...now });
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) now = saved.pop() ?? now;
    else if (fn === OPS.transform) {
      now.m = times(now.m, args as number[]);
      now.added = place(now.m);
    } else if (fn === OPS.shadingFill) {
      for (const c of now.added) cells.delete(c);
    } else if (fn === OPS.paintFormXObjectBegin) {
      saved.push({ ...now });
      if (args[0]) now.m = times(now.m, args[0] as ArrayLike<number>);
    } else if (fn === OPS.setTextRenderingMode) now.mode = args[0] as number;
    else if (fn === OPS.beginText) line = [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.setTextMatrix) line = [...(args[0] as ArrayLike<number> & Iterable<number>)] as Matrix;
    else if (fn === OPS.setLeading) leading = args[0] as number;
    else if (fn === OPS.setLeadingMoveText) {
      leading = -(args[1] as number);
      moveLine(args[0] as number, args[1] as number);
    } else if (fn === OPS.moveText) moveLine(args[0] as number, args[1] as number);
    else if (fn === OPS.nextLine) moveLine(0, -leading);
    else if (fn === OPS.showText && writesLetters(args[0])) {
      if (now.mode === 3 || now.mode === 7) out.hiddenText = true;
      const at = times(now.m, line);
      places.push({ x: at[4], y: at[5] });
    } else if (fn === OPS.constructPath) out.shapeNumbers += ((args[1] as (ArrayLike<number> | null)[] | null)?.[0]?.length ?? 0);
  });
  out.covered = cells.size / (GRID * GRID);
  return out;
}
