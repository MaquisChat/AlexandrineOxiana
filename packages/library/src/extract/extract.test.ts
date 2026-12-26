import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ExifTool } from "exiftool-vendored";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXTURE_DOI, FIXTURE_ISBN, OLDER_CJK, buildCjkPdf, buildMixedPdf, buildMobi, buildMultiPagePdf, buildOlderCjkPdf, buildPdf, buildZip, generateFixtures, type GeneratedFixtures, type MixedPage } from "../../../../tests/fixtures/generate.mjs";
import { docxText } from "./docx.js";
import { extractHtml } from "./html.js";
import { extractMobi } from "./mobi.js";
import { extractPdf, pdfSeams } from "./pdf.js";
import { elements } from "./scan.js";
import { MAX_TEXT_CHARS, UnsafeFileError, extractMetadata, mediaFromTags, shutdownExtractors } from "./index.js";

const DOWNLOADED = join(dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/downloaded");
const DNG = join(DOWNLOADED, "canon-eos-5d-mark-iii-14bit.dng");
const CR3 = join(DOWNLOADED, "canon-eos-r6-craw-crop.cr3");

let tmp: string;
let fx: GeneratedFixtures;
let server: Server;
let serverHits = 0;
let serverUrl: string;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-extract-"));
  fx = await generateFixtures(join(tmp, "fx"));
  server = createServer((_req, res) => {
    serverHits++;
    res.end("x");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await shutdownExtractors();
  await new Promise<void>((r) => server.close(() => r()));
  await rm(tmp, { recursive: true, force: true });
});

describe("PDF", () => {
  it("never takes issued from the Info CreationDate/ModDate or xmp:CreateDate (R54b)", async () => {
    const p = join(tmp, "dated.pdf");
    await writeFile(p, await buildPdf({ title: "Field Notes on Market Days", lines: ["Field Notes on Market Days"] }));
    const x = await extractMetadata(p, "application/pdf");
    expect(x.issued).toBeUndefined();
    expect(x.fileCreated).toBe("2021-03-04");
  });

  it("finds the DOI on page 1 and reads Info + XMP", async () => {
    const x = await extractMetadata(fx.doiPdf, "application/pdf");
    expect(x.identifiers.dois[0]).toBe(FIXTURE_DOI);
    expect(x.title).toBe("Rivers and Memory in Upland Villages");
    expect(x.creators).toEqual([
      { given: "Amara", family: "Okafor", role: "author" },
      { given: "Henrik", family: "Lindqvist", role: "author" },
    ]);
    expect(x.issued).toBe("2021-03-04");
    expect(x.language).toBe("en");
    expect(x.needsOcr).toBe(false);
    expect(x.text).toContain("Oral histories"); // page 2 is within the first 3 pages
  });

  it("flags an image-only (scanned) PDF as needing OCR", async () => {
    const x = await extractMetadata(fx.scannedPdf, "application/pdf");
    expect(x.needsOcr).toBe(true);
    expect(x.identifiers).toEqual({ dois: [], isbns: [], arxiv: [] });
  });

  it("never runs JavaScript embedded in a PDF", async () => {
    const x = await extractMetadata(fx.scriptPdf, "application/pdf");
    expect(x.title).toBe("Scripted Document");
    expect((globalThis as Record<string, unknown>).__aoPdfJsRan).toBeUndefined();
  });

  it("an unreadable PDF yields empty metadata, not a crash", async () => {
    const bad = join(tmp, "bad.pdf");
    await writeFile(bad, "%PDF-1.7\nnot really a pdf");
    const x = await extractMetadata(bad, "application/pdf");
    expect(x.identifiers).toEqual({ dois: [], isbns: [], arxiv: [] });
  });
});

/** A PDF with one page of each kind given, in this order. */
async function pdfOf(name: string, kinds: MixedPage[]): Promise<string> {
  const p = join(tmp, name);
  await writeFile(p, await buildMixedPdf(kinds));
  return p;
}

const times = (n: number, kind: MixedPage): MixedPage[] => Array.from({ length: n }, () => kind);

describe("FR-1059: whether a PDF needs text recognition is decided from all its pages", () => {
  /** The pages looked at for `needsOcr`, in their order. */
  async function looked(run: () => Promise<unknown>): Promise<number[]> {
    const pages: number[] = [];
    pdfSeams.onPage = (n) => pages.push(n);
    try {
      await run();
    } finally {
      delete pdfSeams.onPage;
    }
    return pages;
  }

  const needs = async (name: string, kinds: MixedPage[]) => (await extractMetadata(await pdfOf(name, kinds), "application/pdf")).needsOcr;

  it.each<[string, MixedPage[]]>([
    ["a typed cover sheet before scanned pages", ["typed", "scan", "scan", "scan"]],
    ["a scan before typed pages", ["scan", "typed", "typed", "typed"]],
    ["a scanned annex behind thirty typed pages", [...times(30, "typed"), "scan"]],
    ["one scanned page between typed ones", [...times(12, "typed"), "scan", ...times(12, "typed")]],
    ["black and white scans stored as fax stencils, which pdf.js cannot decode here", ["typed", "fax stencil"]],
    ["scanned pages that a joining program put into forms", ["typed", "scan in a form"]],
    ["a page whose letters are drawn as shapes", ["typed", "letters as shapes"]],
    ["scans with a library's stamp on every page", ["stamped scan", "stamped scan"]],
    ["scans with a longer typed line on every page", ["scan with a long line", "scan with a long line"]],
    ["a scan stored in strips, with a court's typed line", ["scan in strips"]],
    ["a typed line above each scan, written before it", ["typed", "heading above a scan", "heading above a scan"]],
    ["typed lines above a scan, put there by moves of the line", ["typed", "moved heading above a scan"]],
    ["a receipt scanned onto a white page", ["typed", "receipt"]],
    ["a scan that a form's own matrix stretches over the page", ["typed", "scan in a scaled form"]],
  ])("needed: %s", async (_what, kinds) => {
    expect(await needs("needed.pdf", kinds)).toBe(true);
  });

  it.each<[string, MixedPage[]]>([
    ["typed pages", times(8, "typed")],
    ["an empty page first", ["empty", "typed", "typed"]],
    ["empty pages, a page of spaces and a page with only a frame between typed ones", ["typed", "empty", "spaces", "frame", "typed", "empty"]],
    ["slides with a few words each (the recognition passes over every page that has text)", times(5, "heading")],
    ["a title page with a logo, and a page with a figure", ["logo", "typed", "figure page"]],
    ["scans a recognition has read already, its few words invisible over the picture or hidden beneath it", ["read scan", "read scan, words beneath", "read scan, words as a clip"]],
    ["a page with only a small mark on it", ["typed", "small mark"]],
    ["slides with a colour gradient over the page", times(3, "gradient")],
    ["a page with a few words and a reader's note that shows a picture", ["heading with a picture note"]],
  ])("not needed: %s", async (_what, kinds) => {
    expect(await needs("not-needed.pdf", kinds)).toBe(false);
  });

  /** `kinds` with a number where the pages of `broken` (from 1) should be: pdf.js cannot read those. */
  async function damaged(kinds: MixedPage[], broken: number[]): Promise<string> {
    const { PDFDocument, PDFNumber } = await import("pdf-lib");
    const doc = await PDFDocument.load(await buildMixedPdf(kinds));
    const refs = doc.getPages().map((page) => page.ref);
    for (const n of broken) doc.context.assign(refs[n - 1]!, PDFNumber.of(7));
    const p = join(tmp, "damaged-pages.pdf");
    await writeFile(p, await doc.save({ useObjectStreams: false }));
    return p;
  }

  it("needed: not one page can be read here (the recognition may read them)", async () => {
    expect((await extractPdf(await damaged(["scan", "scan"], [1, 2]))).needsOcr).toBe(true);
  });

  it("not needed: one page of a typed document cannot be read", async () => {
    expect((await extractPdf(await damaged(["typed", "typed", "typed", "typed"], [2]))).needsOcr).toBe(false);
  });

  it("no picture is decoded for it: pdf.js gives none back", async () => {
    const { OPS, getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const p = await pdfOf("no-pictures.pdf", ["stamped scan"]);
    const other = getDocument({ data: new Uint8Array(await readFile(p)), verbosity: 0 });
    const lists: { fnArray: number[] }[] = [];
    const proto = Object.getPrototypeOf(await (await other.promise).getPage(1)) as { getOperatorList(o?: unknown): Promise<{ fnArray: number[] }> };
    const spy = vi.spyOn(proto, "getOperatorList");
    try {
      expect((await extractPdf(p)).needsOcr).toBe(true);
      for (const r of spy.mock.results) lists.push(await (r.value as Promise<{ fnArray: number[] }>));
    } finally {
      spy.mockRestore();
      await other.destroy();
    }
    expect(lists).toHaveLength(1);
    expect(lists[0]!.fnArray).toContain(OPS.transform);
    expect(lists[0]!.fnArray).not.toContain(OPS.paintImageXObject);
  });

  it("stops at the first page that needs it", async () => {
    const p = await pdfOf("cover-then-scans.pdf", ["typed", "scan", "scan", "scan", "scan"]);
    expect((await looked(() => extractPdf(p))).length).toBeLessThan(5);
  });

  it("of a book of 1,500 pages it looks at 60: the first ten, the last ten, the others spread evenly", async () => {
    const p = join(tmp, "book.pdf");
    await writeFile(p, await buildMultiPagePdf(1500));
    const pages = await looked(async () => expect((await extractPdf(p)).needsOcr).toBe(false));
    expect(new Set(pages).size).toBe(pages.length);
    expect(pages).toHaveLength(60);
    const sorted = [...pages].sort((a, b) => a - b);
    expect(sorted.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(sorted.slice(-10)).toEqual(Array.from({ length: 10 }, (_, i) => 1491 + i));
    // No stretch of 38 pages or more is passed over.
    expect(Math.max(...sorted.slice(1).map((n, i) => n - sorted[i]!))).toBeLessThanOrEqual(38);
  }, 60_000);

  it("a caller that does not ask for it reads the first three pages only", async () => {
    const p = await pdfOf("not-asked.pdf", [...times(6, "typed"), "scan"]);
    let x: Awaited<ReturnType<typeof extractPdf>> | undefined;
    expect(await looked(async () => (x = await extractPdf(p, { needsOcr: false })))).toEqual([]);
    expect(x!.text).toContain("The archive of the town council");
    expect(x).not.toHaveProperty("needsOcr");
    expect(await extractMetadata(p, "application/pdf", { needsOcr: false })).not.toHaveProperty("needsOcr");
  });
});

describe("FR-1059: older Chinese, Japanese and Korean PDFs, whose fonts are only named", () => {
  it.each(Object.keys(OLDER_CJK))("their text is read: %s", async (kind) => {
    const p = join(tmp, "older-cjk.pdf");
    await writeFile(p, await buildOlderCjkPdf(kind));
    const x = await extractMetadata(p, "application/pdf");
    expect(x.text).toBe(OLDER_CJK[kind]!.text);
    expect(x.needsOcr).toBe(false);
  });

  it("their text is read: Japanese in Unicode, beside a line in a common font", async () => {
    const p = join(tmp, "cjk.pdf");
    await writeFile(p, await buildCjkPdf());
    expect((await extractMetadata(p, "application/pdf")).text).toContain("日本語のテキスト");
  });
});

describe("FR-577: a large PDF is not read whole", () => {
  /** Page 1 with the title, then pages carrying a large image each (the bulk of the file, beyond the first 3 pages). */
  async function bulkyPdf(): Promise<Buffer> {
    const { PDFDocument, PDFName, StandardFonts } = await import("pdf-lib");
    const doc = await PDFDocument.create({ updateMetadata: false });
    doc.setTitle("Rivers and Memory in Upland Villages");
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 1; i <= 3; i++) doc.addPage([595, 842]).drawText(`Rivers and Memory in Upland Villages, page ${i}`, { x: 50, y: 780, size: 11, font });
    for (let i = 0; i < 4; i++) {
      // 8 MiB of bytes no reader of the first pages needs (an unfiltered image, referenced by a later page only).
      const bulk = doc.context.register(doc.context.stream(Buffer.alloc(8 * 1024 * 1024, i + 1), { Type: "XObject", Subtype: "Image", Width: 2048, Height: 4096, ColorSpace: "DeviceGray", BitsPerComponent: 8 }));
      const page = doc.addPage([595, 842]);
      page.node.set(PDFName.of("Resources"), doc.context.obj({ XObject: { Im0: bulk } }));
    }
    return Buffer.from(await doc.save({ useObjectStreams: false }));
  }

  it("reads only the parts it needs (by range from the file), and still gets the title and the first pages' text", async () => {
    const p = join(tmp, "bulky.pdf");
    const bytes = await bulkyPdf();
    await writeFile(p, bytes);
    let read = 0;
    pdfSeams.onRead = (n) => (read += n);
    try {
      // As Find's file check asks: the pages beyond the first three are not looked at for `needsOcr` (FR-1059).
      const x = await extractPdf(p, { needsOcr: false });
      expect(x.title).toBe("Rivers and Memory in Upland Villages");
      expect(x.text).toContain("page 3");
    } finally {
      delete pdfSeams.onRead;
    }
    expect(bytes.length).toBeGreaterThan(32 * 1024 * 1024);
    expect(read).toBeGreaterThan(0);
    // Far less than the file: the images beyond the first pages are never read.
    expect(read).toBeLessThan(bytes.length / 8);
  });

  it("the look for pages without text ends once it has read 16 MiB (with the page it is at), whatever the pages hold", async () => {
    const p = join(tmp, "bulky-looked-at.pdf");
    const bytes = await bulkyPdf();
    await writeFile(p, bytes);
    let read = 0;
    pdfSeams.onRead = (n) => (read += n);
    try {
      expect((await extractPdf(p)).needsOcr).toBe(false);
    } finally {
      delete pdfSeams.onRead;
    }
    expect(read).toBeGreaterThan(8 * 1024 * 1024);
    expect(read).toBeLessThan((16 + 8 + 1) * 1024 * 1024);
    expect(read).toBeLessThan(bytes.length * 0.76);
  });

  it("FR-1059: first pages with large pictures on them do not use up what the look may read", async () => {
    const { PDFDocument, StandardFonts, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState } = await import("pdf-lib");
    const doc = await PDFDocument.create({ updateMetadata: false });
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 5; i++) {
      const page = doc.addPage([595, 842]);
      const picture = doc.context.register(doc.context.stream(Buffer.alloc(8 * 1024 * 1024, i + 1), { Type: "XObject", Subtype: "Image", Width: 2048, Height: 4096, ColorSpace: "DeviceGray", BitsPerComponent: 8 }));
      const name = page.node.newXObject("Im", picture);
      const typed = i < 3;
      if (typed) for (let l = 0; l < 6; l++) page.drawText("Letters, maps and minutes were kept in wooden boxes", { x: 50, y: 780 - l * 16, size: 11, font });
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(typed ? 200 : 595, 0, 0, typed ? 200 : 842, 0, 0), drawObject(name), popGraphicsState());
    }
    const p = join(tmp, "large-pictures-first.pdf");
    await writeFile(p, await doc.save({ useObjectStreams: false }));
    expect((await extractPdf(p)).needsOcr).toBe(true);
  });

  it("a file that cannot be read part-way ends as unreadable, without waiting for ever", async () => {
    const p = join(tmp, "bulky-fails.pdf");
    await writeFile(p, await bulkyPdf());
    let calls = 0;
    pdfSeams.onRead = () => {
      if (++calls > 1) throw new Error("the disk went away");
    };
    try {
      expect(await extractPdf(p)).toEqual({ readFailed: true });
    } finally {
      delete pdfSeams.onRead;
    }
  });
});

describe("EPUB", () => {
  it("reads title, creators, date, language and ISBN from the OPF", async () => {
    const x = await extractMetadata(fx.epub, "application/epub+zip");
    expect(x.title).toBe("The Weaver's Almanac");
    expect(x.creators).toEqual([
      { given: "Ngozi", family: "Adebayo", role: "author" },
      { given: "Tomás", family: "Herrera", role: "author" },
    ]);
    expect(x.issued).toBe("2009-05-01");
    expect(x.language).toBe("en");
    expect(x.identifiers.isbns).toEqual([FIXTURE_ISBN]);
    expect(x.text).toContain("Looms and seasons");
    expect(x.text).not.toContain("__aoEpubJsRan");
    expect((globalThis as Record<string, unknown>).__aoEpubJsRan).toBeUndefined();
  });

  it("rejects path traversal entry names", async () => {
    await expect(extractMetadata(fx.traversalEpub, "application/epub+zip")).rejects.toMatchObject({ name: "UnsafeFileError", code: "zip-path" });
  });

  it("rejects an entry declared larger than 50 MB", async () => {
    await expect(extractMetadata(fx.oversizeEpub, "application/epub+zip")).rejects.toMatchObject({ code: "zip-entry-too-large" });
  });

  it("rejects archives with more than 10,000 entries", async () => {
    const err = await extractMetadata(fx.manyEntriesEpub, "application/epub+zip").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnsafeFileError);
    expect((err as UnsafeFileError).code).toBe("zip-too-many-entries");
  });
});

describe("DOCX", () => {
  it("reads docProps/core.xml and finds identifiers in the body text", async () => {
    const x = await extractMetadata(fx.docx, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(x.title).toBe("Field Report on Market Days");
    expect(x.creators).toEqual([{ given: "Priya", family: "Raman", role: "author" }]);
    // dcterms:created is the file's date, never the publication date (R54b).
    expect(x.issued).toBeUndefined();
    expect(x.fileCreated).toBe("2020-11-02");
    expect(x.language).toBe("en-GB");
    expect(x.identifiers.dois).toEqual(["10.5555/ao.docx.7"]);
    expect(x.text).toContain("See also doi:10.5555/ao.docx.7 for the earlier survey.");
  });
});

describe("HTML", () => {
  it("prefers Highwire citation_* tags", async () => {
    const x = await extractMetadata(fx.html, "text/html");
    expect(x.title).toBe("Les marchés du dimanche & leurs publics");
    expect(x.creators).toEqual([
      { family: "Dubois", given: "Camille", role: "author" },
      { family: "Martin", given: "Louis", role: "author" },
    ]);
    expect(x.issued).toBe("2018-06-15");
    expect(x.language).toBe("fr");
    expect(x.identifiers.dois).toEqual(["10.5555/ao.html.42"]);
    expect(x.text).toContain("Un article sur les marchés.");
    expect(x.text).not.toContain("__aoHtmlJsRan");
  });

  it("falls back to Dublin Core, OpenGraph and <title>", async () => {
    const dc = join(tmp, "dc.html");
    await writeFile(dc, `<html><head><title>T</title><meta content="Dublin Title" name="DC.title"><meta name="DC.creator" content="Ana Lima"><meta name="DC.date" content="2001"><meta property="og:title" content="OG"></head></html>`);
    expect(await extractMetadata(dc, "text/html")).toMatchObject({ title: "Dublin Title", creators: [{ given: "Ana", family: "Lima", role: "author" }], issued: "2001" });
    const og = join(tmp, "og.html");
    await writeFile(og, `<html><head><title>Plain &lt;Title&gt;</title><meta property="og:title" content="Open Graph Title"></head></html>`);
    expect((await extractMetadata(og, "text/html")).title).toBe("Open Graph Title");
    const plain = join(tmp, "plain.html");
    await writeFile(plain, `<html><head><title>Plain &lt;Title&gt;</title></head><body>x</body></html>`);
    expect((await extractMetadata(plain, "text/html")).title).toBe("Plain <Title>");
  });

  it("never fetches anything the page references", async () => {
    const page = join(tmp, "refs.html");
    await writeFile(
      page,
      `<html><head><title>Refs</title><script src="${serverUrl}/a.js"></script><link rel="stylesheet" href="${serverUrl}/a.css"><meta http-equiv="refresh" content="0;url=${serverUrl}/r"></head><body><img src="${serverUrl}/a.png"><iframe src="${serverUrl}/f"></iframe></body></html>`,
    );
    await extractMetadata(page, "text/html");
    await new Promise((r) => setTimeout(r, 50));
    expect(serverHits).toBe(0);
  });

  it("caps extracted text at 20,000 characters", async () => {
    const long = join(tmp, "long.html");
    await writeFile(long, `<html><body><p>${"word ".repeat(10_000)}</p></body></html>`);
    const x = await extractMetadata(long, "text/html");
    expect(MAX_TEXT_CHARS).toBe(20_000);
    expect(x.text!.length).toBe(20_000);
  });
});

describe("MOBI", () => {
  it("reads EXTH title, author, ISBN and date", async () => {
    const x = await extractMetadata(fx.mobi, "application/x-mobipocket-ebook");
    expect(x.title).toBe("The Salt Roads");
    expect(x.creators).toEqual([{ family: "Okonkwo", given: "Ada", role: "author" }]);
    expect(x.identifiers.isbns).toEqual([FIXTURE_ISBN]);
    expect(x.issued).toBe("2015-09-01");
  });

  it("survives a corrupt EXTH block and a truncated file", async () => {
    const corrupt = await extractMetadata(fx.corruptMobi, "application/x-mobipocket-ebook");
    expect(corrupt.title).toBe("The Salt Roads");
    const truncated = await extractMetadata(fx.truncatedMobi, "application/x-mobipocket-ebook");
    expect(truncated.identifiers).toEqual({ dois: [], isbns: [], arxiv: [] });
    expect(truncated.title).toBe("salt_roads"); // only the PalmDB name survives
  });
});

describe("camera media (exiftool)", () => {
  it("reads capture time, time zone, device, lens and raw GPS", async () => {
    const x = await extractMetadata(fx.cameraTiff, "image/tiff");
    expect(x.media).toMatchObject({
      capturedAt: "2024-07-14T18:30:05-04:00",
      tzOffset: "-04:00",
      device: "Apple iPhone 15 Pro",
      lens: "iPhone 15 Pro back triple camera 6.86mm f/1.78",
      gps: { lat: 40.6892, lon: -74.0445 },
      capturedAtSource: "original",
      width: 4,
      height: 4,
    });
  });

  it.skipIf(!existsSync(DNG))("DNG (downloaded fixture): capture time and device", async () => {
    const x = await extractMetadata(DNG, "image/x-adobe-dng");
    expect(x.media?.device).toBe("Canon EOS 5D Mark III");
    expect(x.media?.capturedAt).toBe("2017-12-12T09:45:40");
    expect(x.media?.capturedAtSource).toBe("modified"); // only IFD0 DateTime: flagged, not a capture time
    expect(x.media?.tzOffset).toBeUndefined();
  });

  it.skipIf(!existsSync(CR3))("CR3 (downloaded fixture): capture time with offset, device and lens", async () => {
    const x = await extractMetadata(CR3, "image/x-canon-cr3");
    expect(x.media).toMatchObject({
      capturedAt: "2021-05-12T12:21:21.920+02:00",
      tzOffset: "+02:00",
      device: "Canon EOS R6",
      lens: "RF70-200mm F2.8 L IS USM",
      width: 3408,
      height: 2272,
    });
  });

  it("maps QuickTime tags: content identifier, duration, creation date with zone", () => {
    const m = mediaFromTags({
      Make: "Apple",
      Model: "iPhone 13",
      CreationDate: "2023-01-02T03:04:05+09:00",
      ContentIdentifier: "6F1D2A3B-0000-4C5D-8E9F-123456789ABC",
      Duration: 3.4,
      ImageWidth: 1920,
      ImageHeight: 1080,
    });
    expect(m).toEqual({
      capturedAt: "2023-01-02T03:04:05+09:00",
      capturedAtSource: "created",
      tzOffset: "+09:00",
      device: "Apple iPhone 13",
      model: "iPhone 13",
      contentIdentifier: "6F1D2A3B-0000-4C5D-8E9F-123456789ABC",
      durationSec: 3.4,
      width: 1920,
      height: 1080,
    });
  });
});

describe("capturedAtSource", () => {
  it("marks a ModifyDate fallback as 'modified'", () => {
    expect(mediaFromTags({ ModifyDate: "2019:01:02 03:04:05" })).toEqual({ capturedAt: "2019-01-02T03:04:05", capturedAtSource: "modified" });
    expect(mediaFromTags({ DateTimeOriginal: "2019:01:02 03:04:05" }).capturedAtSource).toBe("original");
    expect(mediaFromTags({ CreateDate: "2019:01:02 03:04:05" }).capturedAtSource).toBe("created");
  });
});

describe("FR-1058: the time of filming, impossible times and guessed zones", () => {
  // Every film of an iPhone holds both: CreateDate is when this file was written, CreationDate when it was filmed.
  const COPIED = "2019:11:03 18:07:30";
  const FILMED = "2018:04:06 17:26:41+01:00";

  it("a film's time and zone are those of the filming, not of the copy", () => {
    const want = { capturedAt: "2018-04-06T17:26:41+01:00", capturedAtSource: "created", tzOffset: "+01:00" };
    expect(mediaFromTags({ CreateDate: COPIED, MediaCreateDate: COPIED, ModifyDate: COPIED, CreationDate: FILMED })).toEqual(want);
    expect(mediaFromTags({ SubSecCreateDate: `${COPIED}.25`, CreateDate: COPIED, CreationDate: FILMED })).toEqual(want);
  });

  it("the time and its zone come from one and the same entry", () => {
    // The original time comes first as before: the zone of another entry is not put beside it.
    expect(mediaFromTags({ DateTimeOriginal: "2018:04:06 09:26:41", CreationDate: FILMED })).toEqual({ capturedAt: "2018-04-06T09:26:41", capturedAtSource: "original" });
    expect(mediaFromTags({ CreationDate: FILMED, OffsetTimeOriginal: "+09:00" })).toMatchObject({ capturedAt: "2018-04-06T17:26:41+01:00", tzOffset: "+01:00" });
  });

  it("a time of filming without a zone does not come before the others; photos keep their order", () => {
    expect(mediaFromTags({ CreateDate: COPIED, CreationDate: "2018:04:06 17:26:41" }).capturedAt).toBe("2019-11-03T18:07:30");
    expect(mediaFromTags({ SubSecDateTimeOriginal: "2024:07:14 18:30:05.12", DateTimeOriginal: "2024:07:14 18:30:05", CreateDate: COPIED, OffsetTimeOriginal: "-04:00" })).toEqual({
      capturedAt: "2024-07-14T18:30:05.12",
      capturedAtSource: "original",
      tzOffset: "-04:00",
    });
  });

  it("a time whose year is not between 1900 and next year is passed over for the next good one, or left out", () => {
    const next = new Date().getUTCFullYear() + 1;
    // As the reader hands on a year of five digits (a real public film says 40096).
    const far = { toISOString: () => "+040096-09-19T03:52:44.000Z", hasZone: true, inferredZone: true, tzoffsetMinutes: 0 };
    expect(mediaFromTags({ CreateDate: far as never, MediaCreateDate: "2016:11:27 10:00:00" })).toEqual({ capturedAt: "2016-11-27T10:00:00", capturedAtSource: "created" });
    expect(mediaFromTags({ CreateDate: far as never, Duration: 3 })).toEqual({ durationSec: 3 });
    for (const year of ["1899", String(next + 1), "9999"]) expect(mediaFromTags({ DateTimeOriginal: `${year}:01:02 03:04:05`, CreationDate: `${year}:01:02 03:04:05+01:00` }), year).toEqual({});
    for (const year of ["1900", String(next)]) expect(mediaFromTags({ DateTimeOriginal: `${year}:01:02 03:04:05` }).capturedAt, year).toBe(`${year}-01-02T03:04:05`);
  });

  it("a photo's entry named CreationDate does not come before its CreateDate, nor does one with a guessed zone in a film", () => {
    for (const MIMEType of ["image/jpeg", "image/heic", "image/png"]) expect(mediaFromTags({ MIMEType, CreateDate: COPIED, CreationDate: FILMED }), MIMEType).toEqual({ capturedAt: "2019-11-03T18:07:30", capturedAtSource: "created" });
    const guessed = { toISOString: () => "2018-04-06T17:26:41+01:00", hasZone: true, inferredZone: true, tzoffsetMinutes: 60 };
    expect(mediaFromTags({ MIMEType: "video/quicktime", CreateDate: COPIED, CreationDate: guessed as never })).toEqual({ capturedAt: "2019-11-03T18:07:30", capturedAtSource: "created" });
  });

  it("the zone of the camera's own clock is one that the file states", () => {
    const taken = { toISOString: () => "2024-07-14T18:30:05+02:00", hasZone: true, inferredZone: true, tzoffsetMinutes: 120 };
    for (const tzSource of ["TimeZone", "TimeZoneOffset"]) {
      expect(mediaFromTags({ MIMEType: "image/jpeg", DateTimeOriginal: taken as never, tzSource }).capturedAt, tzSource).toBe("2024-07-14T18:30:05+02:00");
      expect(mediaFromTags({ MIMEType: "image/jpeg", ModifyDate: taken as never, tzSource }).capturedAt, tzSource).toBe("2024-07-14T18:30:05+02:00");
    }
    expect(mediaFromTags({ MIMEType: "image/jpeg", DateTimeOriginal: taken as never, tzSource: "GPSLatitude/GPSLongitude" }).capturedAt).toBe("2024-07-14T18:30:05");
    // The zone of one time's own entry is stated for that time; for the time of the last change only the camera's clock is.
    for (const tzSource of ["OffsetTimeOriginal", "OffsetTimeDigitized"]) {
      expect(mediaFromTags({ MIMEType: "image/jpeg", DateTimeOriginal: taken as never, tzSource }).capturedAt, tzSource).toBe("2024-07-14T18:30:05+02:00");
      expect(mediaFromTags({ MIMEType: "image/jpeg", ModifyDate: taken as never, tzSource }).capturedAt, tzSource).toBe("2024-07-14T18:30:05");
    }
    // A photo whose only time is a CreationDate that states its zone keeps that zone.
    expect(mediaFromTags({ MIMEType: "image/heic", CreationDate: FILMED })).toMatchObject({ capturedAt: "2018-04-06T17:26:41+01:00", tzOffset: "+01:00" });
  });

  describe("read from files", () => {
    let et: ExifTool;
    beforeAll(() => {
      et = new ExifTool({ maxProcs: 1 });
    });
    afterAll(() => et.end());

    /** The made camera photo with other tags. */
    const photo = async (name: string, tags: Record<string, unknown>) => {
      const p = join(tmp, name);
      await copyFile(fx.cameraTiff, p);
      await et.write(p, { OffsetTimeOriginal: null, ...tags } as never, { writeArgs: ["-overwrite_original"] });
      return (await extractMetadata(p, "image/tiff")).media!;
    };

    it("a zone guessed from the place is left out; the local time and the place stay", async () => {
      const m = await photo("no-zone.tif", {});
      expect(m).toMatchObject({ capturedAt: "2024-07-14T18:30:05", capturedAtSource: "original", gps: { lat: 40.6892, lon: -74.0445 } });
      expect(m.tzOffset).toBeUndefined();
    });

    it("a zone guessed from a second time is left out", async () => {
      const m = await photo("second-time.tif", { "GPS:all": null, GPSDateStamp: "2024:07:14", GPSTimeStamp: "22:30:05" });
      expect(m).toMatchObject({ capturedAt: "2024-07-14T18:30:05", capturedAtSource: "original" });
      expect(m.tzOffset).toBeUndefined();
    });

    it("the zone of an original time that is passed over is not put beside the time of the last change", async () => {
      const m = await photo("changed.tif", { "GPS:all": null, DateTimeOriginal: "0001:01:01 00:00:00", CreateDate: null, ModifyDate: "2024:05:05 09:00:00", "ExifIFD:OffsetTimeOriginal": "+09:00" });
      expect(m).toMatchObject({ capturedAt: "2024-05-05T09:00:00", capturedAtSource: "modified" });
      expect(m.tzOffset).toBeUndefined();
    });

    it("a zone that the file states in an entry of its own stays", async () => {
      expect((await photo("own-zone.tif", { OffsetTimeDigitized: "+02:00" })).capturedAt).toBe("2024-07-14T18:30:05+02:00");
    });
  });
});

describe("linear-time parsing of hostile markup", () => {
  const fast = async (fn: () => Promise<unknown>) => {
    const t0 = performance.now();
    await fn();
    return performance.now() - t0;
  };

  it("HTML of 200,000 unclosed <title> tags", async () => {
    const f = join(tmp, "titles.html");
    await writeFile(f, "<title>".repeat(200_000));
    expect(await fast(() => extractMetadata(f, "text/html"))).toBeLessThan(1000);
  });

  it("HTML of unclosed <script> and <meta> tags", async () => {
    const f = join(tmp, "scripts.html");
    await writeFile(f, "<body>" + "<script><meta ".repeat(100_000));
    expect(await fast(() => extractMetadata(f, "text/html"))).toBeLessThan(1000);
  });

  it("an OPF of ~2 MB of unclosed <dc:title>", async () => {
    const f = join(tmp, "unclosed.epub");
    const opf = '<package><metadata xmlns:dc="x">' + "<dc:title>".repeat(200_000) + "</metadata></package>";
    await writeFile(
      f,
      buildZip([
        { name: "mimetype", data: "application/epub+zip", store: true },
        { name: "META-INF/container.xml", data: '<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>' },
        { name: "c.opf", data: opf },
      ]),
    );
    expect(await fast(() => extractMetadata(f, "application/epub+zip"))).toBeLessThan(1000);
  });

  it("a DOCX with an unclosed <w:p> and <w:t>", async () => {
    const f = join(tmp, "unclosed.docx");
    await writeFile(f, buildZip([{ name: "word/document.xml", data: "<w:document><w:body>" + "<w:p><w:t>x".repeat(200_000) }]));
    expect(await fast(() => extractMetadata(f, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"))).toBeLessThan(1000);
  });

  it("DOCX text extraction stops at 20,000 characters", async () => {
    const f = join(tmp, "long.docx");
    const para = `<w:p><w:r><w:t>${"y".repeat(1000)}</w:t></w:r></w:p>`;
    await writeFile(f, buildZip([{ name: "word/document.xml", data: "<w:document><w:body>" + para.repeat(5000) + "</w:body></w:document>" }]));
    const x = await extractMetadata(f, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(x.text!.length).toBeLessThanOrEqual(20_000);
    expect(x.text!.length).toBeGreaterThan(19_000);
  });
});

describe("review round 2", () => {
  const ms = async (fn: () => Promise<unknown>) => {
    const t0 = performance.now();
    await fn();
    return performance.now() - t0;
  };

  it("a repeated meta key stays linear (23,000 repeats) and values are capped", async () => {
    const f = join(tmp, "metas.html");
    await writeFile(f, "<meta name=a content=b>".repeat(23_000));
    expect(await ms(() => extractMetadata(f, "text/html"))).toBeLessThan(1000);
    const g = join(tmp, "authors.html");
    await writeFile(g, '<meta name="citation_author" content="Ana Lima">'.repeat(2_000));
    expect((await extractMetadata(g, "text/html")).creators).toHaveLength(500);
  });

  it("text survives a page with no </head> and no <body>", async () => {
    const f = join(tmp, "nohead.html");
    // A title that looks like one (R394 a: a one-letter "T" is no title any more).
    await writeFile(f, "<html><head><title>Market Days</title><p>Paragraph text here</p>");
    const x = await extractMetadata(f, "text/html");
    expect(x.title).toBe("Market Days");
    expect(x.text).toContain("Paragraph text here");
  });

  it("a stray '<' with no '>' is text, and the scan carries on (linearly)", async () => {
    const f = join(tmp, "stray.html");
    await writeFile(f, "<p>Hello</p>if a<b then c and more text");
    expect((await extractMetadata(f, "text/html")).text).toBe("Hello\nif a<b then c and more text");
    const g = join(tmp, "strays.html");
    await writeFile(g, "<body>" + "a<b ".repeat(200_000));
    expect(await ms(() => extractMetadata(g, "text/html"))).toBeLessThan(1000);
  });

  it("an unclosed element does not hide a later complete one", () => {
    expect([...elements("<dc:title>Broken<dc:title>Real</dc:title>", "title")].map((e) => e.inner)).toContain("Real");
  });

  it("DOCX text never ends in half a surrogate pair", () => {
    const t = docxText(`<w:p><w:t>${"y".repeat(19_999)}\u{1F600}${"z".repeat(10)}</w:t></w:p>`);
    expect(t.length).toBeLessThanOrEqual(20_000);
    expect(/[\uD800-\uDBFF]$/u.test(t)).toBe(false);
  });
});

describe("robustness", () => {
  it("an EPUB manifest href with a malformed %-escape is skipped, not a URIError", async () => {
    const f = join(tmp, "badhref.epub");
    const opf = '<package><metadata xmlns:dc="x"><dc:title>Bad Href</dc:title></metadata><manifest><item id="a" href="a%zz.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>';
    await writeFile(
      f,
      buildZip([
        { name: "META-INF/container.xml", data: '<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>' },
        { name: "c.opf", data: opf },
        { name: "a%zz.xhtml", data: "<html><body>x</body></html>" },
      ]),
    );
    const x = await extractMetadata(f, "application/epub+zip");
    expect(x.title).toBe("Bad Href");
  });

  it("extracted text keeps single line breaks (at most one blank line)", async () => {
    const f = join(tmp, "lines.html");
    await writeFile(f, "<html><body><p>one  \t two</p><p>three</p><br><br><br><br><p>four</p></body></html>");
    const x = await extractMetadata(f, "text/html");
    expect(x.text).toBe("one two\nthree\n\nfour");
  });
});

describe("dispatch", () => {
  it("an unsupported type yields empty identifiers", async () => {
    const f = join(tmp, "notes.bin");
    await writeFile(f, "binary");
    expect(await extractMetadata(f, "application/octet-stream")).toEqual({ identifiers: { dois: [], isbns: [], arxiv: [] } });
  });
});

describe("R394: an embedded title or author is kept only when it looks like one", () => {
  /** A PDF with the given Info Title/Author and, optionally, an XMP dc:title. */
  async function pdfWith(o: { info?: string; author?: string; xmpTitle?: string }): Promise<Buffer> {
    const { PDFDocument, PDFName, StandardFonts } = await import("pdf-lib");
    const doc = await PDFDocument.create({ updateMetadata: false });
    if (o.info) doc.setTitle(o.info);
    if (o.author) doc.setAuthor(o.author);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([595, 842]).drawText("Subsistence and persistence: agriculture in the Central Plains of China", { x: 50, y: 780, size: 11, font });
    if (o.xmpTitle) {
      const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${o.xmpTitle}</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF></x:xmpmeta>`;
      doc.catalog.set(PDFName.of("Metadata"), doc.context.register(doc.context.stream(Buffer.from(xmp, "utf8"), { Type: "Metadata", Subtype: "XML" })));
    }
    return Buffer.from(await doc.save({ useObjectStreams: false }));
  }

  it("the owner's case: an Info Title that is a production code, no XMP title → no title", async () => {
    const p = join(tmp, "r394-owner.pdf");
    await writeFile(p, await pdfWith({ info: "S0003598X20000800jra 900..915" }));
    const x = await extractMetadata(p, "application/pdf");
    expect(x.title).toBeUndefined();
    expect(x.text).toContain("Subsistence and persistence");
  });

  it("an XMP title that is junk and an Info Title that is real → the real one", async () => {
    const p = join(tmp, "r394-xmp-junk.pdf");
    await writeFile(p, await pdfWith({ xmpTitle: "JQE-2020-0041.R1", info: "Subsistence and persistence" }));
    expect((await extractMetadata(p, "application/pdf")).title).toBe("Subsistence and persistence");
  });

  it("an embedded title that is the file's own name is dropped", async () => {
    const p = join(tmp, "Field Notes Draft.pdf");
    await writeFile(p, await pdfWith({ info: "Field Notes Draft" }));
    expect((await extractMetadata(p, "application/pdf")).title).toBeUndefined();
  });

  it("stock authors are dropped; a real name is kept", async () => {
    const a = join(tmp, "r394-admin.pdf");
    await writeFile(a, await pdfWith({ info: "On Liberty", author: "Administrator" }));
    const xa = await extractMetadata(a, "application/pdf");
    expect(xa.title).toBe("On Liberty");
    expect(xa.creators).toBeUndefined();
    const b = join(tmp, "r394-maria.pdf");
    await writeFile(b, await pdfWith({ author: "Maria Lopez; Microsoft Office User" }));
    expect((await extractMetadata(b, "application/pdf")).creators).toEqual([{ given: "Maria", family: "Lopez", role: "author" }]);
  });

  it("DOCX core properties: 'Document1' by 'User' gives no title and no author", async () => {
    const f = join(tmp, "r394.docx");
    const core = `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Document1</dc:title><dc:creator>User</dc:creator></cp:coreProperties>`;
    await writeFile(f, buildZip([{ name: "docProps/core.xml", data: core }, { name: "word/document.xml", data: "<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>" }]));
    const x = await extractMetadata(f, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(x.title).toBeUndefined();
    expect(x.creators).toBeUndefined();
  });

  it("EPUB (R410 f): an OPF title 'Untitled' by 'calibre' gives no title and no author; the title as found does not reach the import", async () => {
    const f = join(tmp, "r410.epub");
    const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Untitled</dc:title><dc:creator>calibre</dc:creator></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`;
    await writeFile(
      f,
      buildZip([
        { name: "mimetype", data: "application/epub+zip", store: true },
        { name: "META-INF/container.xml", data: '<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>' },
        { name: "c.opf", data: opf },
        { name: "c1.xhtml", data: "<html><body><p>Some text of the book.</p></body></html>" },
      ]),
    );
    const x = await extractMetadata(f, "application/epub+zip");
    expect(x.title).toBeUndefined();
    expect(x.creators).toBeUndefined();
    expect(x).not.toHaveProperty("rawTitles");
  });

  it("MOBI (R410 f): an EXTH title 'Untitled' by 'calibre' gives the PalmDB name and no author", async () => {
    const f = join(tmp, "r410.mobi");
    await writeFile(f, buildMobi({ exth: [[503, "Untitled"], [100, "calibre"]], fullName: "Document1" }));
    const x = await extractMetadata(f, "application/x-mobipocket-ebook");
    expect(x.title).toBe("salt_roads");
    expect(x.creators).toBeUndefined();
    expect(x).not.toHaveProperty("rawTitles");
  });

  it("R425 a: every embedded title as found, in reading order, for the file check (PDF, MOBI, HTML)", async () => {
    const p = join(tmp, "r425.pdf");
    await writeFile(p, await pdfWith({ xmpTitle: "untitled", info: "Front Matter" }));
    expect((await extractPdf(p)).rawTitles).toEqual(["untitled", "Front Matter"]);
    const m = join(tmp, "r425.mobi");
    await writeFile(m, buildMobi({ exth: [[503, "Untitled"]], fullName: "Front Matter" }));
    expect((await extractMobi(m)).rawTitles).toEqual(["Untitled", "Front Matter", "salt_roads"]);
    const h = join(tmp, "r425.html");
    await writeFile(h, '<html><head><meta name="citation_title" content="Untitled"><title>Index</title></head><body>x</body></html>');
    expect((await extractHtml(h)).rawTitles).toEqual(["Untitled", "Index"]);
  });

  it("HTML: a <title> that is a file name is dropped", async () => {
    const f = join(tmp, "r394.html");
    await writeFile(f, "<html><head><title>chapter3.pdf</title></head><body>x</body></html>");
    expect((await extractMetadata(f, "text/html")).title).toBeUndefined();
  });
});
