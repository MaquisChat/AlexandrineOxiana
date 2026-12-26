/**
 * PDF: Info dictionary + XMP via pdfjs-dist, text of the first 3 pages. Nothing embedded is ever
 * run or fetched: no scripting (pdfjs only runs PDF JavaScript through its separate sandbox
 * bundle, which is never loaded), `isEvalSupported: false` (pdfjs 6 no longer has an eval path;
 * kept as defence in depth), `useWorkerFetch: false` and no standard-font / wasm URLs, no font-face loading, no XFA.
 * pdf.js's character maps are read from its own package's folder on this computer (`cMaps`): older Chinese, Japanese and
 * Korean PDFs only name their fonts, and their letters are read with those maps (FR-1059). Nothing is fetched from a network.
 */
import * as fsp from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import type { Creator } from "@ao/core";
import { clean, cleanText, normalizeDate, parseName, parseNameList } from "./names.js";
import { embeddedTitle, keepCreators } from "./title-like.js";
import { LITTLE_TEXT_CHARS, pagesToLookAt, partlyScanned, visiblyDrawn } from "./pdf-scan.js";
import type { RawExtract } from "./types.js";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjs: Promise<PdfJs> | undefined;
const loadPdfJs = () => (pdfjs ??= import("pdfjs-dist/legacy/build/pdf.mjs"));

/** The folder of pdf.js's packed character maps (under Node, pdf.js reads `cMapUrl` as a path); the built service holds it too. */
const cMaps = () => `${join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "cmaps")}/`;

const TEXT_PAGES = 3;
/**
 * FR-577: pdf.js asks for the file in ranges of this size, or a multiple of it, each cut at the file's end (so the last
 * range, and the whole of a file smaller than this, is shorter). See `extractPdf` for when it asks for all of it.
 */
const RANGE_CHUNK = 64 * 1024;
/**
 * A larger PDF is not read at all (`{}`). This bounds what a damaged or crafted file can cost: read whole, it takes
 * about twice its size in memory (see `extractPdf`). Find's file check reads only files already refused above
 * 100 MB (a download, FREE_COPY_MAX_BYTES) or 200 MB (a handed-over file, LIBRARY_FILE_MAX_BYTES) before it runs.
 */
const MAX_PDF_BYTES = 512 * 1024 * 1024;

/** FR-1059: once this much of the file has been read for it, no further page is looked at for `needsOcr`. */
const LOOK_BYTES = 16 * 1024 * 1024;

/** Test seams (R47: honoured only under NODE_ENV=test): told the size of each read of the file, and each page looked at for `needsOcr`. */
export const pdfSeams: { onRead?: (bytes: number) => void; onPage?: (page: number) => void } = {};

export interface PdfOptions {
  /** `false`: the caller has no use for `needsOcr`; it is left out, and no page beyond the first three is read. */
  needsOcr?: boolean;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && clean(v) ? clean(v) : undefined);

export async function extractPdf(path: string, opts: PdfOptions = {}): Promise<RawExtract> {
  const stat = await fsp.stat(path);
  if (stat.size > MAX_PDF_BYTES) return {};
  const { getDocument, PDFDataRangeTransport } = await loadPdfJs();
  // FR-577: pdf.js reads the file by ranges, as it needs them, through this transport. For a well-formed file that is
  // the cross-reference table, the metadata and the first pages: a small part of a large file. When the cross-reference
  // cannot be used (a damaged or crafted file) pdf.js rebuilds it by scanning, and asks for the rest of the file as one
  // range: the whole file is then read into one buffer, and pdf.js copies it — about twice the file's size in memory,
  // as when the file was always read whole. MAX_PDF_BYTES bounds that. A range that cannot be read ends the document
  // (pdf.js has no way to fail a range, so its reads would otherwise wait for ever): the file counts as unreadable.
  const fh = await fsp.open(path, "r");
  const size = stat.size;
  let ended = false;
  let bytesRead = 0;
  let task: ReturnType<typeof getDocument> | undefined;
  /** Rejects when a range could not be read: what waits on pdf.js then stops waiting. */
  let failRead!: (err: unknown) => void;
  const readFailed = new Promise<never>((_, reject) => (failRead = reject));
  readFailed.catch(() => {});
  const readRange = async (begin: number, end: number): Promise<Uint8Array> => {
    const buf = Buffer.alloc(Math.max(0, end - begin));
    let at = 0;
    while (at < buf.length) {
      const got = (await fh.read(buf, at, buf.length - at, begin + at)).bytesRead;
      if (got === 0) throw new Error("the file is shorter than it was");
      at += got;
    }
    bytesRead += buf.length;
    if (pdfSeams.onRead && process.env.NODE_ENV === "test") pdfSeams.onRead(buf.length);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
  };
  class FileRangeTransport extends PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number): void {
      if (ended) return;
      readRange(begin, Math.min(end, size)).then(
        (chunk) => {
          if (ended) return;
          try {
            this.onDataRange(begin, chunk);
          } catch {
            // pdf.js no longer waits for this range.
          }
        },
        (err: unknown) => {
          ended = true;
          failRead(err);
          void task?.destroy().catch(() => {});
        },
      );
    }
  }
  let first: Uint8Array;
  try {
    first = await readRange(0, Math.min(size, RANGE_CHUNK));
  } catch {
    await fh.close().catch(() => {});
    return { readFailed: true };
  }
  const params = {
    range: new FileRangeTransport(size, first),
    rangeChunkSize: RANGE_CHUNK,
    isEvalSupported: false,
    useWorkerFetch: false,
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    cMapUrl: cMaps(),
    cMapPacked: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    useWasm: false,
    stopAtErrors: false,
    // FR-1059: no picture is ever decoded: the look for scanned pages needs only the place each one takes on its page.
    maxImageSize: 0,
    disableAutoFetch: true,
    disableStream: true,
    verbosity: 0,
  };
  task = getDocument(params as Parameters<typeof getDocument>[0]);
  const loading = task;
  try {
    return await Promise.race([readFailed, read(loading, path, opts.needsOcr === false ? undefined : () => bytesRead)]);
  } catch {
    // Not a readable PDF (damaged, truncated, or encrypted with a password), or a range of it could not be read.
    return { readFailed: true };
  } finally {
    ended = true;
    await loading.destroy().catch(() => {});
    await fh.close().catch(() => {});
  }
}

/**
 * The metadata and the first pages' text of the document `task` opens (`path`: the file's, for its name). `bytesRead` says
 * how much of the file has been read so far; without it `needsOcr` is left out.
 */
async function read(task: ReturnType<PdfJs["getDocument"]>, path: string, bytesRead?: () => number): Promise<RawExtract> {
  {
    const doc = await task.promise;
    const out: RawExtract = {};
    const { info, metadata } = await doc.getMetadata().catch(() => ({ info: {} as Record<string, unknown>, metadata: null }));
    const inf = (info ?? {}) as Record<string, unknown>;

    // R394 a: the XMP title, else the Info Title, whichever first looks like a title.
    const name = basename(path);
    const xmpTitle = str(metadata?.get("dc:title"));
    const infoTitle = str(inf.Title);
    const title = embeddedTitle(xmpTitle, name) ?? embeddedTitle(infoTitle, name);
    if (title) out.title = title;
    const rawTitles = [xmpTitle, infoTitle].filter((t): t is string => !!t);
    if (rawTitles.length) out.rawTitles = rawTitles;

    const xmpCreators = metadata?.get("dc:creator");
    let creators: Creator[] = [];
    // R394 b: stock names ("Administrator", "LaTeX with hyperref") are no authors; the Info Author is read when XMP names none.
    if (Array.isArray(xmpCreators)) creators = keepCreators(xmpCreators.map((c) => (typeof c === "string" ? parseName(c) : undefined)).filter((c): c is Creator => !!c));
    else if (str(xmpCreators)) creators = keepCreators(parseNameList(str(xmpCreators)!));
    if (!creators.length && str(inf.Author)) creators = keepCreators(parseNameList(str(inf.Author)!));
    if (creators.length) out.creators = creators;

    // Publication dates only (R54b): the Info CreationDate/ModDate and xmp:CreateDate are the
    // file's own dates, kept apart as `fileCreated` and never used as `issued`.
    const firstStr = (v: unknown) => str(Array.isArray(v) ? v[0] : v);
    const issued = normalizeDate(
      firstStr(metadata?.get("prism:publicationdate")) ??
        firstStr(metadata?.get("prism:publicationDate")) ??
        firstStr(metadata?.get("prism:coverdate")) ??
        firstStr(metadata?.get("prism:coverDate")) ??
        firstStr(metadata?.get("dc:date")),
    );
    if (issued) out.issued = issued;
    const fileCreated = normalizeDate(firstStr(metadata?.get("xmp:createdate")) ?? str(inf.CreationDate));
    if (fileCreated) out.fileCreated = fileCreated;
    const lang = str(metadata?.get("dc:language")) ?? str(inf.Language);
    if (lang) out.language = lang;

    const doi = str(metadata?.get("prism:doi")) ?? str(metadata?.get("prism:DOI"));
    if (doi) out.ids = { dois: [doi] };

    const pages: string[] = [];
    for (let i = 1; i <= Math.min(TEXT_PAGES, doc.numPages); i++) {
      try {
        const page = await doc.getPage(i);
        const tc = await page.getTextContent();
        pages.push(
          tc.items
            .map((it) => ("str" in it ? it.str + (it.hasEOL ? "\n" : " ") : ""))
            .join("")
            .replace(/[ \t]+/gu, " ")
            .trim(),
        );
        page.cleanup();
      } catch {
        pages.push("");
      }
    }
    const text = cleanText(pages.join("\n\n"));
    if (text) out.text = text;
    if (bytesRead) out.needsOcr = await needsOcr(doc, bytesRead);
    return out;
  }
}

/**
 * FR-1059: whether a page of the document is a scan whose words are not in it as text. Decided from its pages, not from
 * the first alone; ends at the first such page.
 */
async function needsOcr(doc: Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>, bytesRead: () => number): Promise<boolean> {
  const { OPS } = await loadPdfJs();
  const before = bytesRead();
  let unread = 0;
  let seen = 0;
  for (const i of pagesToLookAt(doc.numPages)) {
    if (bytesRead() - before >= LOOK_BYTES) break;
    seen++;
    if (pdfSeams.onPage && process.env.NODE_ENV === "test") pdfSeams.onPage(i);
    try {
      const page = await doc.getPage(i);
      try {
        const { items } = await page.getTextContent();
        const chars = items.reduce((n, it) => n + ("str" in it ? it.str.replace(/\s+/gu, "").length : 0), 0);
        if (chars >= LITTLE_TEXT_CHARS) continue;
        // 0: the annotations (a form's fields, a reader's notes) are no part of the page's own picture.
        if (partlyScanned(visiblyDrawn(await page.getOperatorList({ annotationMode: 0 }), page.view, OPS), chars)) return true;
      } finally {
        page.cleanup();
      }
    } catch {
      unread++;
    }
  }
  // Not one page could be read here: the recognition reads the pages in another way, and may.
  return unread > 0 && unread === seen;
}
