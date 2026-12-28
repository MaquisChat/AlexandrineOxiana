import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { primary, type Creator, type Project } from "@ao/core";
import { buildPdf, buildZip } from "../../../../tests/fixtures/generate.mjs";
import { buildCalibreLibrary } from "../../tests/fixtures/refman/calibre.mjs";
import { writeCraftedJournal } from "../../tests/fixtures/sqlite/crafted-journal.mjs";
import { threadCpu } from "../../tests/thread-cpu.js";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { shutdownExtractors } from "../extract/index.js";
import { destroyRaw } from "../retention.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { createLibrary, type Library } from "../library.js";
import { HttpClient } from "../lookup/index.js";
import type { Repo } from "../repo/repo.js";
import { projectCollectionsAndTags } from "../repo/repo.js";
import { openTestRepo } from "../repo/testing.js";
import { approvedFolders, rememberApprovedFolders } from "./approved-folders.js";
import { adapterFor, createBulkImport, folderAdapter, zipAdapter, type ImportSourceAdapter, type ScanContext, type ScanItem } from "./bulk/index.js";
import { reportLabel } from "./bulk/report.js";
import { CALIBRE_FILE_NOTE, CALIBRE_REASONS, MAX_CALIBRE_DB_BYTES, calibreAdapter, copyCalibreDb } from "./calibre.js";
import { BIB_DOUBTS, BibBlocks } from "./bib-blocks.js";
import { ITEM_REASONS } from "./common.js";
import { FILE_NOTES, MAX_EXPORT_BYTES, MAX_EXPORT_RECORDS, MAX_FIELD_CHARS, bibtexAdapter, cslJsonAdapter, exportIdentity, parseBibtexEntries, risAdapter } from "./refman.js";
import { zoteroRdfAdapter } from "./zotero-rdf.js";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/refman");
const MB = 1024 * 1024;

let tmp: string;
let exp: string;
let work: string;
let ctx: ScanContext;
let pdfs: Record<string, Buffer>;

async function collect(a: ImportSourceAdapter, c: ScanContext | undefined = ctx, signal = new AbortController().signal): Promise<ScanItem[]> {
  const out: ScanItem[] = [];
  for await (const i of a.scan(signal, c)) out.push(i);
  return out;
}

const title = (i: ScanItem | undefined) => i?.referenceMetadata?.title?.variants[0]?.value;
const byTitle = (items: ScanItem[], t: string) => items.find((i) => title(i) === t);
const OKAFOR = "Feeding the City: Informal Markets in Lagos";
const OKAFOR_CREATORS = [
  { family: "Okafor", given: "Ngozi", role: "author" },
  { family: "Müller", given: "Jan", role: "author" },
];

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-refman-"));
  exp = join(tmp, "export");
  cpSync(FIX, exp, { recursive: true });
  work = join(tmp, "Lib", ".tmp", "batch-test");
  ctx = {
    workDir: async () => {
      await mkdir(work, { recursive: true, mode: 0o700 });
      return work;
    },
  };
  pdfs = {
    "files/okafor2024feeding.pdf": await buildPdf({ extra: "okafor" }),
    "files/adebayo2019markets.pdf": await buildPdf({ extra: "adebayo" }),
    "files/adebayo-notes.pdf": await buildPdf({ extra: "adebayo notes" }),
    "files/13/okafor2024feeding.pdf": await buildPdf({ extra: "okafor rdf" }),
    "files/15/adebayo2019markets.pdf": await buildPdf({ extra: "adebayo rdf" }),
  };
  for (const [rel, bytes] of Object.entries(pdfs)) {
    await mkdir(dirname(join(exp, rel)), { recursive: true });
    await writeFile(join(exp, rel), bytes);
  }
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

afterAll(async () => {
  await shutdownExtractors();
});

/**
 * Runs `fn` and returns the processor time this thread spent on it, in ms (thread-cpu.ts). Not elapsed time (FR-1103):
 * that also counts the wait for a free core, and R776 saw a parse of well under a second take 1.1 to 2.7 s from load
 * alone. A reader gone non-linear spends its time on this thread, so the limits hold as before. Not counted: the
 * reading of the file and anything else done off this thread; for that only the 30 s of vitest.config.ts remain.
 */
async function timed(fn: () => Promise<unknown>): Promise<number> {
  const spent = threadCpu();
  await fn();
  return spent();
}

async function writeExport(name: string, text: string): Promise<string> {
  const p = join(exp, name);
  await writeFile(p, text);
  return p;
}

/** Runs `fn` as on a computer in this time zone; the zone the tests run in comes back after it. */
async function inZone<T>(zone: string, fn: () => Promise<T>): Promise<T> {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

/** The review's 50-entry file: entry 10 lost its closing brace, entry 40 ends with an extra one. */
const brokenFifty = () => {
  const parts: string[] = ["% Exported by a reference manager", ""];
  for (let n = 1; n <= 50; n++) {
    const end = n === 10 ? "" : n === 40 ? "}}" : "}";
    parts.push(`@article{e${n},\n  title = {Entry Number ${n}},\n  author = {Doe, Jane and Roe, Rick},\n  year = {${2000 + n}},\n  abstract = {An abstract for entry ${n}.},\n  doi = {10.5555/e.${n}}\n${end}\n`);
  }
  return parts.join("\n");
};

describe("bibtexAdapter", () => {
  it("yields every entry with titles, creators, citation keys and resolved files", async () => {
    const items = await collect(bibtexAdapter(join(exp, "sample.bib")));
    expect(items).toHaveLength(4);
    expect(items.map(title)).toEqual([OKAFOR, "Markets and Memory", "A Chapter Whose File Is Gone", "Metadata Only"]);

    const ok = items[0]!;
    expect(ok.unreadable).toBeUndefined();
    expect(ok.referenceMetadata?.creators).toEqual(OKAFOR_CREATORS);
    expect(ok.referenceMetadata?.type).toBe("article-journal");
    expect(ok.referenceMetadata?.container?.variants[0]?.value).toBe("Journal of Urban Studies"); // @string macro
    expect(ok.referenceMetadata?.issued).toBe("2024");
    expect(ok.referenceMetadata?.identifiers?.doi).toBe("10.5555/ao.urban.2024.017");
    expect(ok.referenceMetadata?.citationKey).toBe("okafor2024feeding");
    expect(ok.externalKeys).toEqual({ citekey: "okafor2024feeding" });
    expect(ok.tags).toEqual(["food systems", "Lagos"]);
    expect(ok.files).toEqual([{ path: join(exp, "files/okafor2024feeding.pdf"), mime: "application/pdf", bytes: pdfs["files/okafor2024feeding.pdf"]!.length }]);
    expect(ok.key).toContain("okafor2024feeding");

    const book = items[1]!;
    expect(book.referenceMetadata?.type).toBe("book");
    expect(book.referenceMetadata?.creators).toEqual([{ family: "Adebayo", given: "Tunde", role: "author" }]);
    expect(book.referenceMetadata?.identifiers?.isbn).toEqual(["9780262033848"]);
    expect(book.referenceMetadata?.publisher).toBe("Ibadan University Press");
    // ";"-separated Zotero/JabRef file list
    expect(book.files.map((f) => f.path)).toEqual([join(exp, "files/adebayo2019markets.pdf"), join(exp, "files/adebayo-notes.pdf")]);

    expect(items[3]!.referenceMetadata?.creators).toEqual([{ literal: "World Health Organization", role: "author" }]);
    expect(items[3]!.files).toEqual([]);
    expect(items[3]!.unreadable).toBeUndefined();
  });

  it("a missing linked file keeps the reference (metadata only) with a file note, not a crash", async () => {
    const items = await collect(bibtexAdapter(join(exp, "sample.bib")));
    const gone = items[2]!;
    expect(gone.key).toContain("doe2020missing");
    expect(gone.files).toEqual([]);
    expect(gone.unreadable).toBeUndefined();
    expect(gone.fileNotes).toEqual([FILE_NOTES.missing]);
    expect(title(gone)).toBe("A Chapter Whose File Is Gone");
    expect(gone.referenceMetadata?.citationKey).toBe("doe2020missing");
  });

  it("keys are stable across scans, unique, and differ for another export file", async () => {
    const a = (await collect(bibtexAdapter(join(exp, "sample.bib")))).map((i) => i.key);
    const b = (await collect(bibtexAdapter(join(exp, "sample.bib")))).map((i) => i.key);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(a.length);
    await mkdir(join(tmp, "other"));
    cpSync(join(exp, "sample.bib"), join(tmp, "other", "sample.bib"));
    const c = (await collect(bibtexAdapter(join(tmp, "other", "sample.bib")))).map((i) => i.key);
    expect(c.some((k) => a.includes(k))).toBe(false);
  });

  it("resolves absolute file paths, Windows-escaped JabRef paths and file: URLs; duplicate and missing keys stay unique", async () => {
    const abs = join(exp, "files/okafor2024feeding.pdf");
    const p = await writeExport(
      "abs.bib",
      [
        `@article{a1, title={Absolute}, file={${abs}}}`,
        `@article{a1, title={Same Key}, file={PDF:${abs.replaceAll(":", "\\:")}:PDF}}`,
        `@article{, title={No Key}, file={${pathToFileURL(abs).href}}}`,
        `@article{w1, title={Windows}, file={:C\\:\\\\Users\\\\x\\\\paper.pdf:PDF}}`,
      ].join("\n"),
    );
    const items = await collect(bibtexAdapter(p));
    expect(items.map(title)).toEqual(["Absolute", "Same Key", "No Key", "Windows"]);
    expect(items[0]!.files.map((f) => f.path)).toEqual([abs]);
    expect(items[1]!.files.map((f) => f.path)).toEqual([abs]);
    expect(items[2]!.files.map((f) => f.path)).toEqual([abs]);
    expect(items[3]!.unreadable).toBeUndefined();
    expect(items[3]!.fileNotes).toEqual([FILE_NOTES.missing]);
    expect(new Set(items.map((i) => i.key)).size).toBe(4);
  });

  it("an entry with one present and one missing file keeps the present one and notes the other", async () => {
    const p = await writeExport("partial.bib", "@article{p, title={Partial}, file={A:files/okafor2024feeding.pdf:PDF;B:files/nope.pdf:PDF}}");
    const [i] = await collect(bibtexAdapter(p));
    expect(i!.unreadable).toBeUndefined();
    expect(i!.files.map((f) => f.path)).toEqual([join(exp, "files/okafor2024feeding.pdf")]);
    expect(i!.fileNotes).toEqual([FILE_NOTES.missing]);
  });

  it.skipIf(process.platform === "win32")("only regular files are attached: directories and FIFOs get a file note", async () => {
    execFileSync("mkfifo", [join(exp, "files", "pipe.pdf")]);
    await symlink(join(exp, "files", "pipe.pdf"), join(exp, "files", "link-to-pipe.pdf"));
    const p = await writeExport(
      "special.bib",
      ["@misc{dir, title={Dir}, file={files}}", "@misc{fifo, title={Fifo}, file={files/pipe.pdf}}", "@misc{lnk, title={Link}, file={files/link-to-pipe.pdf}}"].join("\n"),
    );
    const items = await collect(bibtexAdapter(p));
    expect(items).toHaveLength(3);
    for (const i of items) {
      expect(i.files).toEqual([]);
      expect(i.unreadable).toBeUndefined();
      expect(i.fileNotes).toEqual([FILE_NOTES.notRegular]);
    }
  });

  it("recovers after an unterminated entry and caps every field at 64 KB", async () => {
    const long = "x".repeat(MAX_FIELD_CHARS * 3);
    const p = await writeExport("bad.bib", `@article{broken, title={Never closed\n@book{fine, title={Fine Book}, note={${long}}, abstract={${long}}}\n@misc{big, title={${long}}}\n`);
    const items = await collect(bibtexAdapter(p));
    expect(items.map((i) => i.key.split("#").pop())).toEqual(["broken", "fine", "big"]);
    expect(title(items[1])).toBe("Fine Book");
    expect(title(items[2])!.length).toBeLessThanOrEqual(MAX_FIELD_CHARS);
  });

  it("decodes LaTeX accents and commands", async () => {
    const p = await writeExport("tex.bib", "@article{t, title={Caf{\\'e} \\emph{na\\\"{i}ve} \\& {\\ss}tra{\\ss}e --- {\\o}re}, author={{\\v{S}}koda, {\\AA}sa and von Beethoven, Ludwig and Jean de la Fontaine}}");
    const [i] = await collect(bibtexAdapter(p));
    expect(title(i)).toBe("Café naïve & ßtraße — øre");
    expect(i!.referenceMetadata?.creators).toEqual([
      { family: "Škoda", given: "Åsa", role: "author" },
      { family: "von Beethoven", given: "Ludwig", role: "author" },
      { family: "de la Fontaine", given: "Jean", role: "author" },
    ]);
  });

  it("an export over 100 MB, or one that is not a file, is one unreadable item", async () => {
    const p = join(exp, "huge.bib");
    const fh = await open(p, "w");
    await fh.truncate(MAX_EXPORT_BYTES + 1); // sparse
    await fh.close();
    const items = await collect(bibtexAdapter(p));
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toMatch(/too large/);
    const dirItems = await collect(bibtexAdapter(join(exp, "files")));
    expect(dirItems).toHaveLength(1);
    expect(dirItems[0]!.unreadable).toMatch(/could not be read/);
  });
});

describe("risAdapter", () => {
  it("yields every record with titles, creators, citation keys and resolved files", async () => {
    const items = await collect(risAdapter(join(exp, "sample.ris")));
    expect(items.map(title)).toEqual([OKAFOR, "Markets and Memory", "A Chapter Whose File Is Gone"]);
    const ok = items[0]!;
    expect(ok.referenceMetadata?.creators).toEqual(OKAFOR_CREATORS);
    expect(ok.referenceMetadata?.citationKey).toBe("okafor2024feeding");
    expect(ok.externalKeys).toEqual({ citekey: "okafor2024feeding" });
    expect(ok.referenceMetadata?.identifiers?.doi).toBe("10.5555/ao.urban.2024.017");
    expect(ok.referenceMetadata?.container?.variants[0]?.value).toBe("Journal of Urban Studies");
    expect(ok.tags).toEqual(["food systems", "Lagos"]);
    expect(ok.files.map((f) => f.path)).toEqual([join(exp, "files/okafor2024feeding.pdf")]);
    expect(items[1]!.referenceMetadata?.identifiers).toMatchObject({ isbn: ["9780262033848"], url: "https://example.org/markets" });
    expect(items[1]!.files.map((f) => f.path)).toEqual([join(exp, "files/adebayo2019markets.pdf")]);
    expect(items[2]!.referenceMetadata?.type).toBe("chapter");
    expect(items[2]!.unreadable).toBeUndefined();
    expect(items[2]!.fileNotes).toEqual([FILE_NOTES.missing]);
  });

  it("reads file: URLs and continuation lines", async () => {
    const abs = join(exp, "files/okafor2024feeding.pdf");
    const p = await writeExport("u.ris", `TY  - JOUR\r\nTI  - A title that\r\n  goes on\r\nL1  - ${pathToFileURL(abs).href}\r\nL2  - https://example.org/x.pdf\r\nER  - \r\n`);
    const [i] = await collect(risAdapter(p));
    expect(title(i)).toBe("A title that goes on");
    expect(i!.files.map((f) => f.path)).toEqual([abs]);
  });

  /**
   * zotero.ris is what Zotero's own export program for RIS (RIS.js of 2026-12-07) writes for invented works. The tags of the
   * other two are those of the samples that program is tested with: Springer (the series in T2, the volume beside it) and
   * Taylor & Francis (the date in Y1, PY and DA).
   */
  describe("FR-1046: dates, series and number of pages", () => {
    const read = async (text: string) => (await collect(risAdapter(await writeExport("one.ris", text))))[0]!.referenceMetadata!;
    const dated = async (ty: string, ...lines: string[]) => (await read([`TY  - ${ty}`, "TI  - A Title", ...lines, "ER  - ", ""].join("\n"))).issued;

    it("a file by Zotero: month and day from DA beside the year in PY; a book's series and number of pages; the rest as before", async () => {
      const items = await collect(risAdapter(join(exp, "zotero.ris")));
      const of = (t: string) => byTitle(items, t)!.referenceMetadata!;
      const article = of("Night Markets of the Lagoon");
      expect(article).toMatchObject({ issued: "2024-03-05", volume: "12", issue: "3", page: "45-67", collectionTitle: "New Series" });
      expect(primary(article.container!)).toBe("Journal of Invented Cities");
      expect(of("Prices Rise at the Harbour").issued).toBe("2024-05-01");
      const book = of("Boats and Memory");
      expect(book).toMatchObject({ issued: "2019", volume: "2", edition: "2nd", collectionTitle: "Harbour Studies", numberOfPages: "310", publisherPlace: "Ibadan" });
      expect(book).not.toHaveProperty("container");
      expect(book).not.toHaveProperty("page");
      const chapter = of("A Chapter on Nets");
      expect(chapter).toMatchObject({ page: "1-20", collectionTitle: "Quay Readers" });
      expect(primary(chapter.container!)).toBe("Collected Harbour Essays");
    });

    it("the files of two publishers", async () => {
      const springer = await read("TY  - BOOK\nSN  - 9783642002304\nT1  - Law of the Quay\nT2  - Library of Harbours\nPY  - 2009\nVL  - 7\nER  - \n");
      expect(springer).toMatchObject({ issued: "2009", collectionTitle: "Library of Harbours", volume: "7" });
      expect(springer).not.toHaveProperty("container");
      const taylor = await read("TY  - JOUR\nT1  - Talking Boats\nY1  - 2014/06/01\nPY  - 2014\nDA  - 2014/06/01\nT2  - Harbour and Speech\nJO  - Harb Speech\nSP  - 99\nEP  - 105\nER  - \n");
      expect(taylor).toMatchObject({ issued: "2014-06-01", page: "99-105" });
      expect(primary(taylor.container!)).toBe("Harbour and Speech");
    });

    it("the most exact date counts only when its year is the one read before", async () => {
      expect(await dated("JOUR", "PY  - 2024", "DA  - 2023/12/30/")).toBe("2024"); // another year: online first, or looked at
      expect(await dated("JOUR", "PY  - 2024", "Y1  - 2024/03//", "DA  - 2023/12/30/")).toBe("2024-03");
      expect(await dated("JOUR", "DA  - 2024/03/05/", "Y1  - 2024/03", "PY  - 2024")).toBe("2024-03-05");
      expect(await dated("JOUR", "PY  - 2024/02/01/", "DA  - 2024/03/05/")).toBe("2024-02-01"); // as exact: the first one, as before
      expect(await dated("JOUR", "PY  - 2024", "DA  - Mar 5")).toBe("2024"); // no year of its own
      expect(await dated("JOUR", "PY  - in press", "DA  - 2024/03/05/")).toBeUndefined();
      expect(await dated("JOUR", "DA  - 2024/03/05/")).toBe("2024-03-05");
    });

    it("the fourth part of a date is a word about it; a day without its month is left out", async () => {
      expect(await dated("JOUR", "PY  - 2019/03/05/Spring")).toBe("2019-03-05");
      expect(await dated("JOUR", "PY  - 2019///Spring")).toBe("2019");
      expect(await dated("JOUR", "PY  - 2019//05/")).toBe("2019");
    });

    it("a span of months or days gives no day that nobody wrote", async () => {
      expect(await dated("JOUR", "PY  - 2024", "DA  - 2024/03-04")).toBe("2024");
      expect(await dated("JOUR", "PY  - 2024/03-04")).toBe("2024");
      expect(await dated("JOUR", "PY  - 2024", "DA  - 2024/03/04-05/")).toBe("2024-03");
      expect(await dated("JOUR", "PY  - 2024", "DA  - 2024/3/5 10:00")).toBe("2024-03-05"); // a time of day is no span
    });

    // In the field table of EndNote, kept with the program's samples, DA of these is the day it was looked at or collected.
    it("a day on which it was looked at is not its date", async () => {
      for (const ty of ["EJOUR", "EBOOK", "CASE", "DATA"]) expect(await dated(ty, "PY  - 2024", "DA  - 2024/11/30/"), ty).toBe("2024");
    });

    it("a book with T2 and T3 keeps both as before; pages of a book from one to another stay pages; an article's SP alone is its page", async () => {
      const both = await read("TY  - EBOOK\nTI  - A Book\nT2  - Second Title\nT3  - A Series\nSP  - 12-30\nER  - \n");
      expect(both).toMatchObject({ collectionTitle: "A Series", page: "12-30" });
      expect(primary(both.container!)).toBe("Second Title");
      expect(both).not.toHaveProperty("numberOfPages");
      const range = await read("TY  - BOOK\nTI  - A Book\nSP  - 12\nEP  - 30\nER  - \n");
      expect(range.page).toBe("12-30");
      expect(range).not.toHaveProperty("numberOfPages");
      expect(await read("TY  - BOOK\nTI  - A Book\nSP  - xii, 310 p.\nER  - \n")).toMatchObject({ numberOfPages: "xii, 310 p." });
      const article = await read("TY  - JOUR\nTI  - An Article\nSP  - 12\nER  - \n");
      expect(article.page).toBe("12");
      expect(article).not.toHaveProperty("numberOfPages");
    });
  });
});

describe("cslJsonAdapter", () => {
  it("yields every item with titles, creators, citation keys and resolved files", async () => {
    const items = await collect(cslJsonAdapter(join(exp, "sample.json")));
    expect(items.map(title)).toEqual([OKAFOR, "Markets and Memory", "A Chapter Whose File Is Gone"]);
    const ok = items[0]!;
    expect(ok.referenceMetadata?.creators).toEqual(OKAFOR_CREATORS);
    expect(ok.referenceMetadata?.issued).toBe("2024-03");
    expect(ok.referenceMetadata?.citationKey).toBe("okafor2024feeding");
    expect(ok.externalKeys).toEqual({ citekey: "okafor2024feeding" });
    expect(ok.tags).toEqual(["food systems", "Lagos"]);
    expect(ok.files.map((f) => f.path)).toEqual([join(exp, "files/okafor2024feeding.pdf")]);
    expect(items[1]!.referenceMetadata?.issued).toBe("2019");
    expect(items[1]!.files.map((f) => f.path)).toEqual([join(exp, "files/adebayo2019markets.pdf")]);
    expect(items[2]!.referenceMetadata?.issued).toBe("2020");
    expect(items[2]!.unreadable).toBeUndefined();
    expect(items[2]!.fileNotes).toEqual([FILE_NOTES.missing]);
  });

  it("an export that is not valid CSL-JSON is one unreadable item", async () => {
    const items = await collect(cslJsonAdapter(await writeExport("bad.json", "{ not json")));
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toMatch(/could not be read/);
  });
});

describe("zoteroRdfAdapter", () => {
  it("maps articles, books and book sections with attachments, tags and collections", async () => {
    const items = await collect(zoteroRdfAdapter(join(exp, "sample.rdf")));
    expect(items.map(title)).toEqual([OKAFOR, "Markets and Memory", "A Chapter Whose File Is Gone"]);

    const ok = items[0]!;
    expect(ok.referenceMetadata?.type).toBe("article-journal");
    expect(ok.referenceMetadata?.creators).toEqual(OKAFOR_CREATORS);
    expect(ok.referenceMetadata?.issued).toBe("2024-03");
    expect(ok.referenceMetadata?.container?.variants[0]?.value).toBe("Journal of Urban Studies");
    expect(ok.referenceMetadata?.identifiers).toMatchObject({ doi: "10.5555/ao.urban.2024.017", issn: "1234-5678" });
    expect(ok.referenceMetadata?.citationKey).toBe("okafor2024feeding");
    expect(ok.externalKeys).toMatchObject({ citekey: "okafor2024feeding" });
    expect(ok.tags).toEqual(["food systems", "Lagos"]);
    expect(ok.folderPath).toEqual(["Urban", "Food"]);
    expect(ok.files.map((f) => f.path)).toEqual([join(exp, "files/13/okafor2024feeding.pdf")]);

    const book = items[1]!;
    expect(book.referenceMetadata?.type).toBe("book");
    expect(book.referenceMetadata?.creators).toEqual([{ family: "Adebayo", given: "Tunde", role: "author" }]);
    expect(book.referenceMetadata?.publisher).toBe("Ibadan University Press");
    expect(book.referenceMetadata?.identifiers?.isbn).toEqual(["9780262033848"]);
    expect(book.folderPath).toEqual(["Urban"]);
    expect(book.files.map((f) => f.path)).toEqual([join(exp, "files/15/adebayo2019markets.pdf")]);

    const chap = items[2]!;
    expect(chap.referenceMetadata?.type).toBe("chapter");
    expect(chap.referenceMetadata?.container?.variants[0]?.value).toBe("Collected Essays");
    expect(chap.referenceMetadata?.creators).toEqual([
      { family: "Doe", given: "Jane", role: "author" },
      { family: "Roe", given: "Richard", role: "editor" },
    ]);
    expect(chap.folderPath ?? []).toEqual([]);
    expect(chap.unreadable).toBeUndefined();
    expect(chap.fileNotes).toEqual([FILE_NOTES.missing]);
    expect(new Set(items.map((i) => i.key)).size).toBe(3);
  });

  it("a stand-alone attachment is its own item", async () => {
    const text = (await readFile(join(exp, "sample.rdf"), "utf8")).replace(
      "</rdf:RDF>",
      `<z:Attachment rdf:about="#item_99"><z:itemType>attachment</z:itemType><rdf:resource rdf:resource="files/okafor2024feeding.pdf"/><dc:title>Loose PDF</dc:title></z:Attachment></rdf:RDF>`,
    );
    const items = await collect(zoteroRdfAdapter(await writeExport("loose.rdf", text)));
    expect(items.map(title)).toContain("Loose PDF");
    expect(byTitle(items, "Loose PDF")!.files.map((f) => f.path)).toEqual([join(exp, "files/okafor2024feeding.pdf")]);
  });

  /**
   * zotero-2026.rdf is what Zotero's own export program (Zotero_RDF.js of 2026-03-06, with Zotero's own RDF writer) writes for
   * invented works, unchanged: every element and namespace in it, prism and vcard with them, is Zotero's. The program of
   * 2021-01-25 writes the same file but for the place of the attached file (`earlier`).
   */
  describe("FR-1043: an export of a present-day Zotero", () => {
    const FILE = "files/13/Okafor - Märkte & Nacht.pdf";
    let present: string;
    const earlier = (rdf: string) => rdf.replace("<z:path rdf:resource=", "<rdf:resource rdf:resource=");
    beforeEach(async () => {
      present = await readFile(join(exp, "zotero-2026.rdf"), "utf8");
      await writeFile(join(exp, FILE), pdfs["files/13/okafor2024feeding.pdf"]!);
    });
    const of = async (t: string, text = present) => byTitle(await collect(zoteroRdfAdapter(await writeExport("Zotero.rdf", text))), t)!.referenceMetadata!;
    const people = (m: ScanItem["referenceMetadata"]) => m!.creators?.map((c) => `${c.family} ${c.role}`);

    it("the attached file is found under z:path, and under the name of an earlier export", async () => {
      expect(earlier(present)).not.toBe(present);
      const both = present.replace("<z:path ", '<rdf:resource rdf:resource="files/okafor2024feeding.pdf"/><z:path ');
      for (const text of [present, earlier(present), both]) {
        const item = byTitle(await collect(zoteroRdfAdapter(await writeExport("Zotero.rdf", text))), "Night Markets of the Lagoon")!;
        expect(item.files.map((f) => f.path)).toEqual([join(exp, FILE)]);
        expect(item.fileNotes).toBeUndefined();
      }
      const loose = present.replace('<link:link rdf:resource="#item_13"/>', "");
      expect(byTitle(await collect(zoteroRdfAdapter(await writeExport("Zotero.rdf", loose))), "Full Text PDF")!.files).toHaveLength(1);
    });

    it("volume, issue, pages, edition, place, series and number go where the app has them", async () => {
      const article = await of("Night Markets of the Lagoon");
      expect(article).toMatchObject({ volume: "12", issue: "3", page: "45-67", collectionTitle: "New Series", identifiers: { doi: "10.5555/ao.lagoon.2024.3", issn: "1234-5679" } });
      expect(article).not.toHaveProperty("number");
      const book = await of("Boats and Memory");
      expect(book).toMatchObject({ volume: "2", edition: "2nd", publisher: "Lagoon University Press", publisherPlace: "Ibadan", collectionTitle: "Harbour Studies", collectionNumber: "7", numberOfPages: "310" });
      for (const none of ["container", "page", "medium"]) expect(book, none).not.toHaveProperty(none); // "Hardcover" is its format
      const chapter = await of("A Chapter on Nets");
      expect(chapter).toMatchObject({ volume: "4", page: "1-20", publisherPlace: "London", collectionTitle: "Quay Readers" });
      expect(primary(chapter.container!)).toBe("Collected Harbour Essays");
      expect(chapter.identifiers?.isbn).toBeUndefined(); // its book's
      const report = await of("Report on the Quay");
      expect(report).toMatchObject({ number: "77", genre: "Working paper", publisherPlace: "Accra", collectionTitle: "Quay Papers", collectionNumber: "5" });
      expect(report).not.toHaveProperty("issue");
      expect(await of("Episode of the Quay")).toMatchObject({ number: "14", collectionTitle: "The Quay Show" });
      expect((await of("A Loom for Nets")).number).toBe("XX245");
      expect(await of("The Long Pier")).toMatchObject({ genre: "Documentary", medium: "16 mm" });
      expect(await of("A Thesis on Rope")).toMatchObject({ genre: "PhD thesis", numberOfPages: "250" });
      expect(await of("Tide Tables")).not.toHaveProperty("edition"); // the version of a program
      expect(await of("Tides Before Print")).not.toHaveProperty("number"); // its place in an archive
    });

    it("a newspaper article appeared in the newspaper, not in its section", async () => {
      const news = await of("Prices Rise at the Harbour");
      expect(primary(news.container!)).toBe("The Invented Times");
      expect(news).toMatchObject({ edition: "Late", page: "A4", identifiers: { issn: "2345-6787" } });
      // The newspaper written inside the section, as Zotero does without an ISSN; and one without a name.
      const inside = (paper: string) => present.replace('<dcterms:isPartOf rdf:resource="urn:issn:2345-6787"/>', `<dcterms:isPartOf><bib:Newspaper>${paper}</bib:Newspaper></dcterms:isPartOf>`);
      expect(primary((await of("Prices Rise at the Harbour", inside("<dc:title>The Quay Post</dc:title>"))).container!)).toBe("The Quay Post");
      expect(await of("Prices Rise at the Harbour", inside(""))).not.toHaveProperty("container");
    });

    it("every person is read, with the role the import from Zotero's folder gives", async () => {
      expect(people(await of("The Long Pier"))).toEqual(["Sarr author", "Vance contributor", "Lind contributor"]); // director, contributor, producer
      expect(people(await of("A Talk on Tides"))).toEqual(["Speaker author"]);
      expect(people(await of("Episode of the Quay"))).toEqual(["Host author", "Gast contributor"]);
      expect(people(await of("A Loom for Nets"))).toEqual(["Weaver author"]);
      expect(people(await of("Tide Tables"))).toEqual(["Coder author"]);
      expect(people(await of("Boats and Memory"))).toEqual(["Adebayo author", "Roe editor", "Klein translator"]);
      expect(people(await of("A Chapter on Nets"))).toEqual(["Doe author", "Roe editor", "Poe contributor"]);
      expect(people(await of("On the Pier"))).toEqual(["Doe interviewer", "Mensah interviewee"]);
      expect(people(await of("Hearing on the Harbour"))).toEqual(["Board author"]);
    });

    // Made by hand: Zotero itself writes lists as rdf:Seq, and a volume in one place only.
    it("people in an rdf:Bag or rdf:Alt are read as those in an rdf:Seq", async () => {
      for (const list of ["Bag", "Alt"]) {
        const text = present.replaceAll("rdf:Seq>", `rdf:${list}>`);
        expect(text).not.toBe(present);
        expect(people(await of("Boats and Memory", text)), list).toEqual(["Adebayo author", "Roe editor", "Klein translator"]);
      }
    });

    it("a work's own volume goes before that of the work it is in, whose ISBN is added", async () => {
      const book = `<bib:Book><dc:title>Quay Papers Collected</dc:title><prism:volume>9</prism:volume><dc:identifier>ISBN 9780262033848</dc:identifier></bib:Book>`;
      const item = (volume: string) => `<rdf:Description rdf:about="#item_900"><z:itemType>document</z:itemType><dc:title>A Paper of Two Volumes</dc:title>${volume}<dcterms:isPartOf>${book}</dcterms:isPartOf></rdf:Description></rdf:RDF>`;
      const read = (volume: string) => of("A Paper of Two Volumes", present.replace("</rdf:RDF>", item(volume)));
      expect(await read("<prism:volume>4</prism:volume>")).toMatchObject({ volume: "4", identifiers: { isbn: ["9780262033848"] } });
      expect((await read("")).volume).toBe("9");
    });

    it("parts that name each other, or many parts, end", async () => {
      const ring = `<bib:Part rdf:about="#a"><dcterms:isPartOf rdf:resource="#b"/></bib:Part><bib:Part rdf:about="#b"><dcterms:isPartOf rdf:resource="#a"/><dcterms:isPartOf rdf:resource="#b"/></bib:Part>`;
      const text = present.replace('<dcterms:isPartOf rdf:resource="urn:issn:2345-6787"/>', '<dcterms:isPartOf rdf:resource="#a"/>').replace("</rdf:RDF>", `${ring}</rdf:RDF>`);
      expect(await of("Prices Rise at the Harbour", text)).not.toHaveProperty("container");
    });
  });

  it("refuses a DOCTYPE or ENTITY declaration before parsing (no entity expansion)", async () => {
    const base = await readFile(join(exp, "sample.rdf"), "utf8");
    const bomb = base.replace(
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<?xml version="1.0"?>\n<!DOCTYPE rdf:RDF [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]>',
    ).replace("<dc:title>Markets and Memory</dc:title>", "<dc:title>&c;</dc:title>");
    for (const text of [bomb, base.replace("<rdf:RDF", '<!doctype rdf:RDF SYSTEM "file:///etc/passwd">\n<rdf:RDF'), base.replace("<rdf:RDF", "<!ENTITY x 'y'>\n<rdf:RDF")]) {
      const items = await collect(zoteroRdfAdapter(await writeExport("bomb.rdf", text)));
      expect(items).toHaveLength(1);
      expect(items[0]!.files).toEqual([]);
      expect(items[0]!.unreadable).toMatch(/document type or entity declaration/);
    }
  });

  it("an export that is not well-formed XML is one unreadable item", async () => {
    const items = await collect(zoteroRdfAdapter(await writeExport("bad.rdf", "<rdf:RDF><bib:Book>")));
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toMatch(/could not be read/);
  });
});

describe("calibreAdapter", () => {
  let calibre: ReturnType<typeof buildCalibreLibrary>;
  beforeEach(async () => {
    calibre = buildCalibreLibrary(join(tmp, "Calibre Library"), { pdf: pdfs["files/okafor2024feeding.pdf"]!, epub: pdfs["files/adebayo-notes.pdf"]! });
  });
  const sha = async (p: string) => createHash("sha256").update(await readFile(p)).digest("hex");

  it("joins books, authors, identifiers, tags and format files; refuses paths outside the library", async () => {
    const before = await sha(calibre.db);
    const items = await inZone("Africa/Lagos", () => collect(calibreAdapter(calibre.dir)));
    expect(items).toHaveLength(6);
    expect(items.map(title)).toEqual(["Feeding the City", "Markets and Memory", "Outside the Library", "Absolute Path", "Sneaky Name", "Lost Format"]);

    const ok = items[0]!;
    expect(ok.unreadable).toBeUndefined();
    expect(ok.referenceMetadata?.type).toBe("book");
    expect(ok.referenceMetadata?.creators).toEqual(OKAFOR_CREATORS);
    expect(ok.referenceMetadata?.issued).toBe("2024-03"); // 1 March 2024 in Lagos; Calibre's day is not kept
    expect(ok.referenceMetadata?.identifiers).toMatchObject({ isbn: ["9780262033848"], doi: "10.5555/ao.urban.2024.017" });
    expect(ok.tags).toEqual(["food systems", "Lagos"]);
    expect(ok.externalKeys).toEqual({ "calibre-book": "1", "calibre-uuid": "11111111-1111-4111-8111-111111111111" });
    expect(ok.files.map((f) => f.path).sort()).toEqual([calibre.okaforEpub, calibre.okaforPdf].sort());
    expect(ok.key).toMatch(/#book-1$/);

    expect(items[1]!.files).toEqual([]);
    expect(items[1]!.unreadable).toBeUndefined();
    expect(items[1]!.referenceMetadata?.issued).toBe("2019-01");
    expect(items[2]!.referenceMetadata?.issued).toBeUndefined(); // Calibre's "undefined" date
    for (const i of items.slice(2, 5)) {
      // Traversal: the format file is skipped with a note; the book's metadata still imports.
      expect(i.files).toEqual([]);
      expect(i.unreadable).toBeUndefined();
      expect(i.fileNotes).toEqual([CALIBRE_FILE_NOTE]);
      expect(i.referenceMetadata?.title).toBeDefined();
    }
    expect(items[5]!.unreadable).toBeUndefined();
    expect(items[5]!.fileNotes).toEqual([FILE_NOTES.missing]);

    // Original untouched; the private copy is gone.
    expect(await sha(calibre.db)).toBe(before);
    expect(await readdir(work)).toEqual([]);
    // Stable keys.
    expect((await collect(calibreAdapter(calibre.dir))).map((i) => i.key)).toEqual(items.map((i) => i.key));
  });

  describe("FR-1024 (1): the publication date is read in this computer's time zone, as Calibre reads it", () => {
    /** The date of "Markets and Memory" on a computer in this time zone, when its library holds `stored`. */
    const issuedIn = (zone: string, stored: string | null) => {
      const db = new Database(calibre.db);
      db.prepare("UPDATE books SET pubdate = ? WHERE id = 2").run(stored);
      db.close();
      return inZone(zone, async () => byTitle(await collect(calibreAdapter(calibre.dir)), "Markets and Memory")!.referenceMetadata?.issued);
    };

    // What Calibre 9.21.0 writes for the day: its midnight in that time zone, in UTC.
    it.each([
      // East of Greenwich midnight is the evening before in UTC: a month, or a year, too early in the text itself.
      ["Africa/Lagos", "1 January 2019", "2018-12-31 23:00:00+00:00", "2019-01"],
      ["Africa/Lagos", "1 March 2019", "2019-02-28 23:00:00+00:00", "2019-03"],
      ["Africa/Lagos", "15 March 2019, for a file that says only March", "2019-03-14 23:00:00+00:00", "2019-03"],
      ["Pacific/Auckland", "1 January 2019, thirteen hours ahead", "2018-12-31 11:00:00+00:00", "2019-01"],
      // From an EPUB 3 file, and from its command line, Calibre writes a day too late.
      ["Africa/Lagos", "1 January 2019 from an EPUB 3 file", "2019-01-02 00:00:00+00:00", "2019-01"],
      ["America/New_York", "1 January 2019 from an EPUB 3 file", "2019-01-02 00:00:00+00:00", "2019-01"],
      // The offset is that of the day itself: an hour in winter, two in summer time.
      ["Europe/Berlin", "1 January 2019", "2018-12-31 23:00:00+00:00", "2019-01"],
      ["Europe/Berlin", "1 April 2020, three days into summer time", "2020-03-31 22:00:00+00:00", "2020-04"],
      ["Europe/Berlin", "1 November 2020, a week after it", "2020-10-31 23:00:00+00:00", "2020-11"],
      ["America/Asuncion", "1 October 2017, when summer time began at that very midnight", "2017-10-01 04:00:00+00:00", "2017-10"],
      // West of Greenwich midnight is later on the same day in UTC.
      ["America/New_York", "1 January 2019", "2019-01-01 05:00:00+00:00", "2019-01"],
      ["America/New_York", "1 April 2019, in summer time", "2019-04-01 04:00:00+00:00", "2019-04"],
      // A file that gives its date in UTC: Calibre itself shows December 2018 there.
      ["America/New_York", "midnight UTC, still 31 December 2018 there", "2019-01-01 00:00:00+00:00", "2018-12"],
      // Calibre reads these too: another offset, and none (UTC).
      ["America/New_York", "1 January 2019, with its offset", "2019-01-01 00:00:00-05:00", "2019-01"],
      ["Africa/Lagos", "1 January 2019, without an offset", "2018-12-31 23:00:00", "2019-01"],
      ["Africa/Lagos", "1 January 2019, with a fraction of a second", "2018-12-31 23:00:00.131361+00:00", "2019-01"],
      ["Africa/Lagos", "1 January 2019, with a T before the time", "2018-12-31T23:00:00+00:00", "2019-01"],
    ])("in %s: %s", async (zone, _day, stored, month) => {
      expect(await issuedIn(zone, stored)).toBe(month);
    });

    it.each(["Africa/Lagos", "America/New_York"])("in %s: Calibre's date for \"none\" gives no date", async (zone) => {
      expect(await issuedIn(zone, "0101-01-01 00:00:00+00:00")).toBeUndefined();
      expect(await issuedIn(zone, null)).toBeUndefined();
    });

    it("a bare year stays the year, and a day without a time gives its month", async () => {
      expect(await issuedIn("America/New_York", "2001")).toBe("2001");
      expect(await issuedIn("America/New_York", "2019-03-14")).toBe("2019-03");
    });
  });

  it("FR-1024 (2): the bar that Calibre keeps for a comma is a comma again before a name is taken apart", async () => {
    const book = byTitle(await collect(calibreAdapter(calibre.dir)), "Markets and Memory")!;
    expect(book.referenceMetadata?.creators).toEqual([{ family: "Adebayo", given: "Tunde", role: "author" }]);
  });

  it("FR-1024 (2): the bar that Calibre keeps for a comma is a comma again in identifiers", async () => {
    const identifiers = async () => byTitle(await collect(calibreAdapter(calibre.dir)), "Markets and Memory")!.referenceMetadata?.identifiers;
    expect(await identifiers()).toEqual({ url: "https://example.org/markets,memory" });
    const db = new Database(calibre.db);
    const ident = db.prepare("INSERT OR REPLACE INTO identifiers (book, type, val) VALUES (2, ?, ?)");
    ident.run("doi", "10.5555/ao.2019|markets");
    ident.run("isbn", "9780306406157|9780262533058");
    // Older versions of Calibre kept the colon of an address as a bar too; Calibre reads one near the front as a colon.
    ident.run("url", "https|//example.org/markets|memory|2019");
    db.close();
    expect(await identifiers()).toEqual({
      doi: "10.5555/ao.2019,markets",
      isbn: ["9780306406157", "9780262533058"],
      url: "https://example.org/markets,memory,2019",
    });
  });

  it("FR-1024 (2): the arXiv number of a book is read", async () => {
    const db = new Database(calibre.db);
    db.exec("INSERT INTO identifiers (book, type, val) VALUES (2, 'arxiv', '2101.00001')");
    db.close();
    const book = byTitle(await collect(calibreAdapter(calibre.dir)), "Markets and Memory")!;
    expect(book.referenceMetadata?.identifiers).toMatchObject({ arxiv: "2101.00001" });
  });

  it("FR-1024 (2): a bar in a title or a tag is a bar: Calibre keeps those as they were typed", async () => {
    const db = new Database(calibre.db);
    db.exec("UPDATE books SET title = 'Markets | Memory' WHERE id = 1; UPDATE tags SET name = 'food|street' WHERE id = 1;");
    db.close();
    const [book] = await collect(calibreAdapter(calibre.dir));
    expect(title(book)).toBe("Markets | Memory");
    expect(book!.tags).toEqual(["food|street", "Lagos"]);
  });

  it('FR-1024 (3): "Unknown" as the only author, which Calibre writes for a book without one, is no author; any other name is one', async () => {
    const creators = async () => (await collect(calibreAdapter(calibre.dir))).map((i) => i.referenceMetadata?.creators);
    expect((await creators()).slice(2)).toEqual([undefined, undefined, undefined, undefined]);

    const db = new Database(calibre.db);
    // Beside another author it is what someone typed; so is any other word, or spelling.
    db.exec("INSERT INTO books_authors_link (book, author) VALUES (2, 4)");
    expect((await creators())[1]).toEqual([{ family: "Adebayo", given: "Tunde", role: "author" }, { literal: "Unknown", role: "author" }]);
    db.exec("UPDATE authors SET name = 'unknown' WHERE id = 4");
    expect((await creators())[2]).toEqual([{ literal: "unknown", role: "author" }]);
    db.exec("UPDATE authors SET name = 'Unknown Traveller' WHERE id = 4");
    expect((await creators())[2]).toEqual([{ family: "Traveller", given: "Unknown", role: "author" }]);
    db.close();
  });

  it("FR-1024 (4): the series and the book's number in it, a whole number without its \".0\"; a book in no series has neither", async () => {
    const all = async () => (await collect(calibreAdapter(calibre.dir))).map((i) => i.referenceMetadata);
    const [first, ...others] = await all();
    expect(first).toMatchObject({ collectionTitle: "Urban Histories", collectionNumber: "2" });
    for (const o of others) {
      expect(o).not.toHaveProperty("collectionTitle");
      expect(o).not.toHaveProperty("collectionNumber"); // though Calibre keeps the number 1 for each
    }
    const db = new Database(calibre.db);
    for (const [kept, number] of [[1, "1"], [1.5, "1.5"], [0, "0"], [12, "12"]] as const) {
      db.prepare("UPDATE books SET series_index = ? WHERE id = 1").run(kept);
      expect((await all())[0], String(kept)).toMatchObject({ collectionTitle: "Urban Histories", collectionNumber: number });
    }
    db.close();
  });

  it.each([
    ["the series tables", "DROP TABLE books_series_link; DROP TABLE series;", undefined],
    ["the table that links books to series", "DROP TABLE books_series_link;", undefined],
    ["the numbers in a series", "ALTER TABLE books DROP COLUMN series_index;", "Urban Histories"],
  ])("FR-1024 (4): a library without %s is read as before", async (_what, sql, series) => {
    const db = new Database(calibre.db);
    db.exec(sql);
    db.close();
    const items = await collect(calibreAdapter(calibre.dir));
    expect(items.map(title)).toEqual(["Feeding the City", "Markets and Memory", "Outside the Library", "Absolute Path", "Sneaky Name", "Lost Format"]);
    expect(items[0]!.referenceMetadata?.collectionTitle).toBe(series);
    expect(items[0]!.referenceMetadata).not.toHaveProperty("collectionNumber");
  });

  it("FR-1024 (5): the original that Calibre keeps of a converted book is left out while the converted one is there", async () => {
    const original = calibre.okaforEpub.replace(/epub$/u, "original_epub");
    const book = async () => {
      const [b] = await collect(calibreAdapter(calibre.dir));
      return { files: b!.files.map((f) => f.path), notes: b!.fileNotes };
    };
    expect(await book()).toEqual({ files: [calibre.okaforPdf, calibre.okaforEpub], notes: undefined });
    // The converted file is gone from the disk: the original is the EPUB the book still has.
    await rm(calibre.okaforEpub);
    expect(await book()).toEqual({ files: [calibre.okaforPdf, original], notes: [FILE_NOTES.missing] });
    // Or removed in Calibre itself.
    const db = new Database(calibre.db);
    db.exec("DELETE FROM data WHERE format = 'EPUB'");
    db.close();
    expect(await book()).toEqual({ files: [calibre.okaforPdf, original], notes: undefined });
  });

  it("R75 I1: a torn metadata.db is never read: the hot -journal is copied and rolled back", async () => {
    const seed = new Database(calibre.db);
    const ins = seed.prepare("INSERT INTO tags (name) VALUES (?)");
    seed.transaction(() => {
      for (let i = 0; i < 5000; i++) ins.run(`filler tag ${i} ${"x".repeat(200)}`);
    })();
    seed.close();
    const live = new Database(calibre.db);
    try {
      live.pragma("locking_mode = EXCLUSIVE");
      live.pragma("cache_size = 10");
      live.exec("BEGIN");
      live.prepare("UPDATE tags SET name = name || ' TORN'").run();
      live.prepare("UPDATE books SET title = title || ' TORN'").run();
      expect((await stat(`${calibre.db}-journal`)).size).toBeGreaterThan(0);
      const before = await sha(calibre.db);
      const items = await collect(calibreAdapter(calibre.dir));
      expect(items.map(title)).toEqual(["Feeding the City", "Markets and Memory", "Outside the Library", "Absolute Path", "Sneaky Name", "Lost Format"]);
      expect(JSON.stringify(items)).not.toContain("TORN");
      expect(await sha(calibre.db)).toBe(before);
    } finally {
      live.exec("ROLLBACK");
      live.close();
    }
  });

  it("R77 C1: a hot journal naming a super-journal is refused; the named file survives", async () => {
    const victim = join(tmp, "victim.txt");
    await writeFile(victim, "keep me");
    writeCraftedJournal(calibre.db, { victim });
    const items = await collect(calibreAdapter(calibre.dir));
    expect(items).toEqual([expect.objectContaining({ unreadable: CALIBRE_REASONS.unusual })]);
    expect(CALIBRE_REASONS.unusual).toBe("This library's database is in an unusual state; open it in Zotero (or Calibre) once and try again.");
    expect(await readFile(victim, "utf8")).toBe("keep me");
  });

  it("R75 I2: a virtual table is refused promptly whatever its SQL looks like", async () => {
    const db = new Database(calibre.db);
    db.exec("ALTER TABLE books RENAME TO books_real; CREATE /**/ VIRTUAL TABLE books USING fts5(title, path)");
    db.close();
    const t = performance.now();
    const items = await collect(calibreAdapter(calibre.dir));
    expect(performance.now() - t).toBeLessThan(5_000);
    expect(items).toEqual([expect.objectContaining({ unreadable: CALIBRE_REASONS.unreadable })]);
    expect(CALIBRE_REASONS.busy).toBe("Calibre is busy saving — try again in a moment or close Calibre.");
  });

  it("copies metadata.db into a private (0700) folder under the work folder", async () => {
    const copy = await copyCalibreDb(calibre.dir, await ctx.workDir());
    try {
      expect(dirname(copy.path).startsWith(work)).toBe(true);
      if (process.platform !== "win32") expect((await stat(dirname(copy.path))).mode & 0o777).toBe(0o700);
      expect(await sha(copy.path)).toBe(await sha(calibre.db));
    } finally {
      await copy.remove();
    }
    expect(await readdir(work)).toEqual([]);
  });

  it("deletes the copy when the scan is cancelled", async () => {
    const ac = new AbortController();
    const it = calibreAdapter(calibre.dir).scan(ac.signal, ctx)[Symbol.asyncIterator]();
    const first = await it.next();
    expect(first.done).toBe(false);
    ac.abort();
    await expect(it.next()).rejects.toThrow();
    expect(await readdir(work)).toEqual([]);
  });

  it("a missing or damaged metadata.db, or no work folder, is one unreadable item and leaves nothing behind", async () => {
    await writeFile(calibre.db, "not a database");
    const damaged = await collect(calibreAdapter(calibre.dir));
    expect(damaged).toHaveLength(1);
    expect(damaged[0]!.unreadable).toMatch(/Calibre library could not be read/);
    expect(await readdir(work)).toEqual([]);
    await rm(calibre.db);
    expect((await collect(calibreAdapter(calibre.dir)))[0]!.unreadable).toMatch(/Calibre library could not be read/);
    expect((await collect(calibreAdapter(calibre.dir), undefined))[0]!.unreadable).toMatch(/Calibre library could not be read/);
  });
});

describe("review round 1: parser budgets and edge cases (R68)", () => {
  const heapGrowth = async (fn: () => Promise<unknown>) => {
    const before = process.memoryUsage().heapUsed;
    let peak = before;
    const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed)), 5);
    try {
      await fn();
    } finally {
      clearInterval(timer);
    }
    return Math.max(peak, process.memoryUsage().heapUsed) - before;
  };

  it("C1: a @string doubling chain and repeated big macros make the file unreadable without exhausting memory", async () => {
    const chain = ['@string{a0 = "' + "x".repeat(1000) + '"}'];
    for (let i = 1; i <= 7; i++) chain.push(`@string{a${i} = a${i - 1} # a${i - 1}}`);
    chain.push("@string{big = a7 # a7 # a7 # a7 # a7 # a7 # a7 # a7}");
    for (let k = 0; k < 20_000; k++) chain.push(`@string{c${k} = big # "y"}`);
    chain.push("@article{k, title={After}}");
    const p = await writeExport("chain.bib", chain.join("\n"));
    let items: ScanItem[] = [];
    const grew = await heapGrowth(async () => {
      items = await collect(bibtexAdapter(p));
    });
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toMatch(/too large to import safely/);
    expect(grew).toBeLessThan(200 * MB);
  });

  it("C1: an entry with very many (unknown) fields expanding a big macro is skipped field by field, without exhausting memory", async () => {
    const parts = ['@string{big = "' + "x".repeat(60_000) + '"}', "@misc{k, title={Many Fields}"];
    for (let i = 0; i < 100_000; i++) parts.push(`, f${i} = big`);
    parts.push("}");
    const p = await writeExport("fields.bib", parts.join(""));
    let items: ScanItem[] = [];
    const grew = await heapGrowth(async () => {
      items = await collect(bibtexAdapter(p));
    });
    expect(items.map(title)).toEqual(["Many Fields"]);
    expect(grew).toBeLessThan(200 * MB);
  });

  it("C1: known fields expanding big macros in many entries exceed the per-file budget: unreadable", async () => {
    const parts = ['@string{big = "' + "x".repeat(60_000) + '"}'];
    for (let i = 0; i < 1000; i++) parts.push(`@misc{k${i}, title = big, note = big, abstract = big, url = big, publisher = big}`);
    const items = await collect(bibtexAdapter(await writeExport("budget.bib", parts.join("\n"))));
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toMatch(/too large to import safely/);
  });

  it("BibTeX recovery copes with a backslash before a newline and with lone CR line endings", async () => {
    const bs = await writeExport("bs.bib", "@article{a, title={Ends in a backslash \\\n@article{b, title={Next}}\n");
    expect((await collect(bibtexAdapter(bs))).map(title)).toEqual(["Ends in a backslash", "Next"]);
    const cr = await writeExport("cr.bib", "@article{a, title={Unclosed\r@article{b, title={Second}}\r@article{c,\r  title={Third}\r}\r");
    expect((await collect(bibtexAdapter(cr))).map(title)).toEqual(["Unclosed", "Second", "Third"]);
  });

  it("RIS handles lone CR line endings", async () => {
    const p = await writeExport("cr.ris", "TY  - JOUR\rTI  - First\rER  - \rTY  - BOOK\rTI  - Second\rER  - \r");
    expect((await collect(risAdapter(p))).map(title)).toEqual(["First", "Second"]);
  });

  it("decodes UTF-16 with a BOM; text that cannot be decoded, or yields no references, is unreadable", async () => {
    const bib = "@article{u, title={Ünïcode Title}}\n";
    const le = join(exp, "le.bib");
    await writeFile(le, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(bib, "utf16le")]));
    expect((await collect(bibtexAdapter(le))).map(title)).toEqual(["Ünïcode Title"]);
    const be = join(exp, "be.ris");
    const beBody = Buffer.from("TY  - JOUR\nTI  - Big Endian\nER  - \n", "utf16le").swap16();
    await writeFile(be, Buffer.concat([Buffer.from([0xfe, 0xff]), beBody]));
    expect((await collect(risAdapter(be))).map(title)).toEqual(["Big Endian"]);
    // Invalid UTF-8 in a strict format (CSL-JSON; BibTeX/RIS fall back to Windows-1252, R69).
    const bad = join(exp, "bad.json");
    await writeFile(bad, Buffer.from([0x5b, 0x7b, 0x22, 0x74, 0x22, 0x3a, 0x22, 0xc3, 0x28, 0x22, 0x7d, 0x5d]));
    const badItems = await collect(cslJsonAdapter(bad));
    expect(badItems).toHaveLength(1);
    expect(badItems[0]!.unreadable).toMatch(/not in a text encoding/);
    // UTF-16 without a BOM looks like text with NULs: no references found, never silently 0 items.
    const nobom = join(exp, "nobom.bib");
    await writeFile(nobom, Buffer.from("@article{a, title={Plain ASCII}}\n", "utf16le"));
    const none = await collect(bibtexAdapter(nobom));
    expect(none).toHaveLength(1);
    expect(none[0]!.unreadable).toMatch(/no references/);
  });

  it("R69: invalid UTF-8 BibTeX/RIS without a BOM is decoded as Windows-1252 with a note; CSL-JSON stays strict", async () => {
    const notes: string[] = [];
    const c: ScanContext = { workDir: ctx.workDir, note: (t) => notes.push(t) };
    const bib = join(exp, "latin1.bib");
    await writeFile(bib, Buffer.from("@article{m, title={Caf\u00e9 Notes}, author={M\u00fcller, Jan}}\n", "latin1"));
    const [b] = await collect(bibtexAdapter(bib), c);
    expect(b!.referenceMetadata?.creators).toEqual([{ family: "Müller", given: "Jan", role: "author" }]);
    expect(title(b)).toBe("Café Notes");
    const ris = join(exp, "cp1252.ris");
    await writeFile(ris, Buffer.concat([Buffer.from("TY  - JOUR\nTI  - Smart \x93quotes\x94 and M", "latin1"), Buffer.from([0xfc]), Buffer.from("ller\nER  - \n", "latin1")]));
    const [r] = await collect(risAdapter(ris), c);
    expect(title(r)).toBe("Smart \u201cquotes\u201d and Müller");
    expect(notes).toEqual(["decoded as Windows-1252 — check accented characters", "decoded as Windows-1252 — check accented characters"]);
    const csl = join(exp, "latin1.json");
    await writeFile(csl, Buffer.from('[{"id":"m","title":"M\u00fcller"}]', "latin1"));
    expect((await collect(cslJsonAdapter(csl), c))[0]!.unreadable).toMatch(/not in a text encoding/);
  });

  it("file fields: colon in a path, Windows backslashes in CSL, Mendeley's form, file://server and %2F", async () => {
    await writeFile(join(exp, "files", "a:b.pdf"), pdfs["files/okafor2024feeding.pdf"]!);
    const abs = join(exp, "files/okafor2024feeding.pdf");
    const bib = await writeExport(
      "colon.bib",
      [
        "@misc{colon, title={Colon}, file={files/a:b.pdf}}",
        `@misc{mendeley, title={Mendeley}, file={:${abs.slice(1)}:pdf}}`,
        "@misc{server, title={Server}, file={file://server/share/x.pdf}}",
        "@misc{enc, title={Encoded}, file={file:///tmp/a%2Fb.pdf}}",
      ].join("\n"),
    );
    const items = await collect(bibtexAdapter(bib));
    expect(items[0]!.files.map((f) => f.path)).toEqual([join(exp, "files", "a:b.pdf")]);
    expect(items[1]!.files.map((f) => f.path)).toEqual([abs]);
    expect(items[2]!.fileNotes).toEqual([FILE_NOTES.location]);
    expect(items[3]!.fileNotes).toEqual([FILE_NOTES.location]);
    const csl = await writeExport("win.json", JSON.stringify([{ id: "w", title: "Win", file: "files\\okafor2024feeding.pdf" }]));
    expect((await collect(cslJsonAdapter(csl)))[0]!.files.map((f) => f.path)).toEqual([abs]);
  });

  it("CSL file arrays respect MAX_FILES across every string", async () => {
    const files = Array.from({ length: 30 }, (_, i) => `files/m${i}a.pdf;files/m${i}b.pdf`);
    const [i] = await collect(cslJsonAdapter(await writeExport("many.json", JSON.stringify([{ id: "m", title: "Many", file: files }]))));
    expect(i!.fileNotes).toHaveLength(50);
  });

  it("RDF: a very long rdf:about is hashed into the key; LCC/DDC/UDC subjects are not tags", async () => {
    const about = `#${"x".repeat(1000)}`;
    const text = (await readFile(join(exp, "sample.rdf"), "utf8"))
      .replace('rdf:about="#item_20"', `rdf:about="${about}"`)
      .replace("<dc:subject>food systems</dc:subject>", "<dc:subject>food systems</dc:subject><dc:subject><dcterms:LCC><rdf:value>HD9000</rdf:value></dcterms:LCC></dc:subject><dc:subject><dcterms:DDC><rdf:value>338.1</rdf:value></dcterms:DDC></dc:subject><dc:subject><dcterms:UDC><rdf:value>63</rdf:value></dcterms:UDC></dc:subject>");
    const items = await collect(zoteroRdfAdapter(await writeExport("long.rdf", text)));
    expect(items[0]!.tags).toEqual(["food systems", "Lagos"]);
    const chap = byTitle(items, "A Chapter Whose File Is Gone")!;
    expect(chap.key.length).toBeLessThan(200);
    expect(chap.key).not.toContain("xxxxxxxx");
  });

  it("empty records are skipped in every format and the count is reported", async () => {
    const notes: string[] = [];
    const c: ScanContext = { workDir: ctx.workDir, note: (t) => notes.push(t) };
    const bib = await writeExport("empty.bib", "@misc{e1, note={nothing}}\n@misc{e2}\n@misc{ok, title={Kept}}\n");
    expect((await collect(bibtexAdapter(bib), c)).map(title)).toEqual(["Kept"]);
    const ris = await writeExport("empty.ris", "TY  - JOUR\nN1  - nothing\nER  - \nTY  - JOUR\nTI  - Kept\nER  - \n");
    expect((await collect(risAdapter(ris), c)).map(title)).toEqual(["Kept"]);
    const csl = await writeExport("empty.json", JSON.stringify([{ id: "e" }, { id: "k", title: "Kept" }]));
    expect((await collect(cslJsonAdapter(csl), c)).map(title)).toEqual(["Kept"]);
    const rdf = (await readFile(join(exp, "sample.rdf"), "utf8")).replace("</rdf:RDF>", '<bib:Book rdf:about="#empty"><z:itemType>book</z:itemType></bib:Book></rdf:RDF>');
    expect(await collect(zoteroRdfAdapter(await writeExport("empty.rdf", rdf)), c)).toHaveLength(3);
    expect(notes).toEqual([
      "2 references had no title, creators, identifiers or files and were skipped.",
      "1 reference had no title, creators, identifiers or files and was skipped.",
      "1 reference had no title, creators, identifiers or files and was skipped.",
      "1 reference had no title, creators, identifiers or files and was skipped.",
    ]);
  });
});

describe("review round 2 (R70)", () => {
  const heapGrowth = async (fn: () => Promise<unknown>) => {
    const before = process.memoryUsage().heapUsed;
    let peak = before;
    const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed)), 5);
    try {
      await fn();
    } finally {
      clearInterval(timer);
    }
    return Math.max(peak, process.memoryUsage().heapUsed) - before;
  };
  const TOO_MANY = /too many references for one import; split it into smaller files/;

  it("C-1: an export over 200,000 records is refused early, without building every record", async () => {
    const p = await writeExport("many.ris", "TY  - JOUR\nTI  - t\nER  - \n".repeat(300_000));
    let items: ScanItem[] = [];
    const t = performance.now();
    const grew = await heapGrowth(async () => {
      items = await collect(risAdapter(p));
    });
    expect(performance.now() - t).toBeLessThan(5000);
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toMatch(TOO_MANY);
    expect(grew).toBeLessThan(300 * MB);
  });

  it("C-1: the record cap applies to BibTeX, CSL-JSON and Zotero RDF too", async () => {
    const bib = await writeExport("many.bib", "@misc{k, title={t}}\n".repeat(MAX_EXPORT_RECORDS + 1));
    expect((await collect(bibtexAdapter(bib)))[0]!.unreadable).toMatch(TOO_MANY);
    const csl = await writeExport("many.json", "[" + Array.from({ length: MAX_EXPORT_RECORDS + 1 }, () => '{"title":"t"}').join(",") + "]");
    expect((await collect(cslJsonAdapter(csl)))[0]!.unreadable).toMatch(TOO_MANY);
    const csl2 = await writeExport("deep.json", '[{"title":"t","x":[' + Array.from({ length: 5_000_000 }, () => "1").join(",") + "]}]");
    expect((await collect(cslJsonAdapter(csl2)))[0]!.unreadable).toMatch(TOO_MANY);
    const H = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:bib="http://purl.org/net/biblio#">';
    const rdf = await writeExport("many.rdf", H + '<bib:Book rdf:about="#x"><dc:title>t</dc:title></bib:Book>'.repeat(MAX_EXPORT_RECORDS + 1) + "</rdf:RDF>");
    expect((await collect(zoteroRdfAdapter(rdf)))[0]!.unreadable).toMatch(TOO_MANY);
  });

  it("a UTF-8 BOM is stripped before the Windows-1252 fallback", async () => {
    const ris = join(exp, "bom.ris");
    await writeFile(ris, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("TY  - JOUR\nTI  - M", "latin1"), Buffer.from([0xfc]), Buffer.from("ller\nER  - \n", "latin1")]));
    const items = await collect(risAdapter(ris));
    expect(items.map(title)).toEqual(["Müller"]);
  });

  it("I-3: a Calibre table with a generated column is refused promptly", async () => {
    const dir = join(tmp, "Gen Calibre");
    const c = buildCalibreLibrary(dir, { pdf: pdfs["files/okafor2024feeding.pdf"]! });
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(c.db);
    db.exec("ALTER TABLE tags RENAME TO tags_old; CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT GENERATED ALWAYS AS (printf('%.*c', 200000000, 'x')) VIRTUAL, link TEXT NOT NULL DEFAULT ''); INSERT INTO tags (id) VALUES (1), (2); DROP TABLE tags_old; VACUUM;");
    db.close();
    expect((await stat(c.db)).size).toBeLessThan(128 * 1024); // small, though each generated name is 200 MB
    const t = performance.now();
    const items = await collect(calibreAdapter(c.dir));
    expect(performance.now() - t).toBeLessThan(2000);
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toMatch(/Calibre library could not be read/);
  });

  it("I-3: a virtual table in place of a required table is refused", async () => {
    const c = buildCalibreLibrary(join(tmp, "Virt Calibre"), { pdf: pdfs["files/okafor2024feeding.pdf"]! });
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(c.db);
    db.exec("DROP TABLE identifiers; CREATE VIRTUAL TABLE identifiers USING fts5(book, type, val);");
    db.close();
    const items = await collect(calibreAdapter(c.dir));
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toMatch(/Calibre library could not be read/);
  });

  it("approved folders: only absolute paths; ids like __proto__ are safe; concurrent remembers all persist", async () => {
    const cfg = join(tmp, "cfg");
    const lib1 = { id: "__proto__", appConfigDir: cfg };
    expect(await rememberApprovedFolders(lib1, ["relative/folder", join(tmp, "a")])).toBe(1);
    expect(await approvedFolders(lib1)).toEqual([join(tmp, "a")]);
    expect(await approvedFolders({ id: "constructor", appConfigDir: cfg })).toEqual([]);
    const lib2 = { id: "lib-2", appConfigDir: cfg };
    await Promise.all(Array.from({ length: 10 }, (_, i) => rememberApprovedFolders(lib2, [join(tmp, `f${i}`)])));
    expect((await approvedFolders(lib2)).sort()).toEqual(Array.from({ length: 10 }, (_, i) => join(tmp, `f${i}`)).sort());
    expect(await approvedFolders(lib1)).toEqual([join(tmp, "a")]);
  });

  it("report labels use the last @<hash># of the key (an export name cannot inject a label)", () => {
    const key = `${exportIdentity(join(exp, "x@0123456789ab#evil-name.bib"))}#okafor2024feeding`;
    expect(reportLabel(key, "00".repeat(32))).toMatch(/^okafor2024feeding \([0-9a-f]{8}\)$/);
    expect(reportLabel(key, null)).toBe("okafor2024feeding");
  });
});

describe("review round 1: Calibre reads (R68 I1)", () => {
  let calibre: ReturnType<typeof buildCalibreLibrary>;
  beforeEach(async () => {
    calibre = buildCalibreLibrary(join(tmp, "Calibre Library"), { pdf: pdfs["files/okafor2024feeding.pdf"]! });
  });

  it("a view in place of a table (e.g. a recursive CTE named books) is refused promptly", async () => {
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(calibre.db);
    db.exec("ALTER TABLE books RENAME TO books_real; CREATE VIEW books AS WITH RECURSIVE r(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM r) SELECT id, 'x' AS title, '' AS path, NULL AS pubdate, NULL AS uuid FROM r;");
    db.close();
    const t = performance.now();
    const items = await collect(calibreAdapter(calibre.dir));
    expect(performance.now() - t).toBeLessThan(2000);
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toMatch(/Calibre library could not be read/);
    expect(await readdir(work)).toEqual([]);
  });

  it("a metadata.db over 1 GB is refused before it is copied", async () => {
    const fh = await open(calibre.db, "r+");
    await fh.truncate(MAX_CALIBRE_DB_BYTES + 1); // sparse
    await fh.close();
    const items = await collect(calibreAdapter(calibre.dir));
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toMatch(/too large/);
    expect(await readdir(work)).toEqual([]);
  });
});

describe("adversarial inputs: linear parsing (1 MB each, < 1 s)", () => {
  const N = MB;
  const LIMIT = 1000;
  const bib: Record<string, string> = {
    "open braces": `@article{k, title={${"{".repeat(N)}}}`,
    "closed braces": `@article{k, title={${"{a}".repeat(N / 3)}}}`,
    "at signs": "@".repeat(N),
    "unterminated entries": "@a{".repeat(N / 3),
    "unterminated entries on lines": "@a{k, t={\n".repeat(N / 10),
    "accents": `@article{k, title={${'\\"'.repeat(N / 2)}}}`,
    "commands": `@article{k, title={${"\\emph{".repeat(N / 7)}}}`,
    "names": `@article{k, author={${"a and ".repeat(N / 6)}}}`,
    "commas in a name": `@article{k, author={${",".repeat(N)}}}`,
    "concatenation": `@article{k, title=${"a # ".repeat(N / 4)}"x"}`,
    "quotes": `@article{k, title="${"{".repeat(N)}"}`,
    "file separators": `@article{k, file={${";:\\".repeat(N / 3)}}}`,
    "string macros": "@string{a = b}".repeat(N / 14) + "@article{k, title=a}",
    "many entries": "@misc{k, title={x}}\n".repeat(N / 20),
    "spaces": `@article{k, title={${" ".repeat(N)}x}}`,
  };
  /**
   * R776: "unterminated entries" failed from load alone (1.1 to 2.2 s of elapsed time at a load of 12 on 4 cores). It
   * guards that the scan of an entry that is never closed does not go back over the rest of the file for each "@a{": on
   * these 350 000 openings that would take minutes, so 5 s still catches it. The 5 s were chosen for elapsed time on a
   * busy shared machine; they are kept as they were and are now this thread's processor time (FR-1103, `timed`).
   */
  const BIB_LIMIT: Record<string, number> = { "unterminated entries": 5000 };
  /**
   * R776: these four guard against work that grows faster than the input, also work quadratic in the NUMBER of records
   * with a cheap step. A wall-clock bound fails on a busy machine, so each measures a ratio of processor time instead:
   * n records and 4n records from the same generator, each parse timed alone by this thread's own processor time
   * (thread-cpu.ts, best of three). Linear work gives about 4; work quadratic in the records about 16. Sizes stay under
   * the export's limits (200 000 records; 500 000 RDF elements).
   *
   * The limit is 8, but Zotero RDF has its own (FR-931): each of its items costs so much by itself that a cheap search
   * through all earlier items for every item stays near 8. Ten runs without that fault gave 3.50 to 4.13 and ten with it
   * 7.08 to 8.20, five of each while four more threads were busy; other runs gave up to 4.32 without and down to 6.64
   * with it. 5.5 lies between.
   */
  const RATIO: Record<string, { ext: string; adapter: (p: string) => ImportSourceAdapter; make: (n: number) => string; n?: number; below?: number; unreadable?: true }> = {
    // Entries that never close make the export unreadable as a whole: both files give no record, and are still parsed through.
    "BibTeX: unterminated entries on lines": { ext: "bib", adapter: bibtexAdapter, make: (n) => "@a{k, t={\n".repeat(n), unreadable: true },
    "BibTeX: many entries": { ext: "bib", adapter: bibtexAdapter, make: (n) => "@misc{k, title={x}}\n".repeat(n) },
    "RIS: many records": { ext: "ris", adapter: risAdapter, make: (n) => "TY  - JOUR\nTI  - x\nER  - \n".repeat(n) },
    // FR-1043: every article names one journal, and the journal has as many children as there are articles.
    "Zotero RDF: one journal of many articles": {
      ext: "rdf",
      adapter: zoteroRdfAdapter,
      make: (n) => `${H.replace(">", ' xmlns:dcterms="http://purl.org/dc/terms/">')}<bib:Journal rdf:about="#j">${"<dc:identifier/>".repeat(n)}</bib:Journal>${'<bib:Article><dc:title>t</dc:title><dcterms:isPartOf rdf:resource="#j"/></bib:Article>'.repeat(n)}</rdf:RDF>`,
      n: 5_000,
    },
    "Zotero RDF: many items": { ext: "rdf", adapter: zoteroRdfAdapter, make: (n) => H + '<bib:Book rdf:about="#x"><dc:title>t</dc:title></bib:Book>'.repeat(n) + "</rdf:RDF>", n: 50_000, below: 5.5 },
  };
  /** The best of three processor times of one parse, in ms: this thread's own, which does all but read the file (FR-931). */
  const cpuOf = async (adapter: (p: string) => ImportSourceAdapter, p: string) => {
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3; i++) {
      const spent = threadCpu();
      await collect(adapter(p));
      best = Math.min(best, spent());
    }
    return best;
  };
  /** The ratio test of one of the four: 40 000 records against 160 000 (RDF, whose items cost more each: 50 000 against 200 000). */
  const linearByRatio = async (name: string) => {
    const r = RATIO[name]!;
    const n0 = r.n ?? 40_000;
    const small = await writeExport(`ratio-n.${r.ext}`, r.make(n0));
    const large = await writeExport(`ratio-4n.${r.ext}`, r.make(4 * n0));
    // Both are read whole, never refused at a limit (a refusal would make the ratio meaningless).
    const counted = (await collect(r.adapter(small))).length;
    if (!r.unreadable) expect(counted, `${name}: records read of n`).toBeGreaterThan(0);
    expect((await collect(r.adapter(large))).length, `${name}: records read of 4n`).toBe(4 * counted);
    const n = await cpuOf(r.adapter, small);
    const n4 = await cpuOf(r.adapter, large);
    expect(n, `${name}: the smaller parse is long enough to measure`).toBeGreaterThan(20);
    console.log(`R776 ratio ${name}: ${(n4 / n).toFixed(2)} (n ${Math.round(n)} ms, 4n ${Math.round(n4)} ms)`);
    expect(n4 / n, `${name}: processor time of 4n records against n`).toBeLessThan(r.below ?? 8);
  };
  for (const [name, text] of Object.entries(bib)) {
    it(`BibTeX: ${name}`, async () => {
      if (RATIO[`BibTeX: ${name}`]) return linearByRatio(`BibTeX: ${name}`);
      const p = await writeExport("adv.bib", text);
      expect(await timed(() => collect(bibtexAdapter(p)))).toBeLessThan(BIB_LIMIT[name] ?? LIMIT);
    }, RATIO[`BibTeX: ${name}`] ? 180_000 : undefined);
  }
  const ris: Record<string, string> = {
    "one long line": `TY  - JOUR\nTI  - ${"x".repeat(N)}\nER  - \n`,
    "many authors": "TY  - JOUR\n" + "AU  - Doe, J.\n".repeat(N / 14) + "ER  - \n",
    "continuations": "TY  - JOUR\nTI  - x\n" + "  more\n".repeat(N / 7) + "ER  - \n",
    "many records": "TY  - JOUR\nTI  - x\nER  - \n".repeat(N / 25),
    "dashes": `TY  - JOUR\nTI  - ${"  - ".repeat(N / 4)}\nER  - \n`,
    "no newlines": "TY  - ".repeat(N / 6),
    "commas in a name": `TY  - JOUR\nAU  - ${",".repeat(N)}\nER  - \n`,
  };
  for (const [name, text] of Object.entries(ris)) {
    it(`RIS: ${name}`, async () => {
      if (RATIO[`RIS: ${name}`]) return linearByRatio(`RIS: ${name}`);
      const p = await writeExport("adv.ris", text);
      expect(await timed(() => collect(risAdapter(p)))).toBeLessThan(LIMIT);
    }, RATIO[`RIS: ${name}`] ? 180_000 : undefined);
  }
  const csl: Record<string, string> = {
    "deep nesting": "[".repeat(N),
    "long title": JSON.stringify([{ id: "k", title: "x".repeat(N) }]),
    "many items": JSON.stringify(Array.from({ length: N / 40 }, (_, i) => ({ id: `k${i}`, title: "t" }))),
    "many authors": JSON.stringify([{ id: "k", title: "t", author: Array.from({ length: N / 20 }, () => ({ family: "D" })) }]),
    "file separators": JSON.stringify([{ id: "k", title: "t", file: ";:\\".repeat(N / 3) }]),
  };
  for (const [name, text] of Object.entries(csl)) {
    it(`CSL-JSON: ${name}`, async () => {
      const p = await writeExport("adv.json", text);
      expect(await timed(() => collect(cslJsonAdapter(p)))).toBeLessThan(LIMIT);
    });
  }
  const H = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:bib="http://purl.org/net/biblio#">';
  const rdf: Record<string, string> = {
    "one journal of many articles": "", // by its ratio alone
    "less-than signs": H + "<".repeat(N) + "</rdf:RDF>",
    "unclosed start tags": H + "<a".repeat(N / 2),
    "deep nesting": H + "<a>".repeat(N / 3) + "</rdf:RDF>",
    "deep nesting, closed": H + "<a>".repeat(N / 8) + "</a>".repeat(N / 8) + "</rdf:RDF>",
    "unclosed comments": H + "<!--".repeat(N / 4),
    "unclosed attribute values": H + '<a b="'.repeat(N / 6),
    "many attributes": H + "<a " + Array.from({ length: N / 8 }, (_, i) => `a${i}="1"`).join(" ") + "/></rdf:RDF>",
    "many items": H + '<bib:Book rdf:about="#x"><dc:title>t</dc:title></bib:Book>'.repeat(N / 60) + "</rdf:RDF>",
    "entity references": H + "<dc:title>" + "&amp;".repeat(N / 5) + "</dc:title></rdf:RDF>",
    "long text": H + "<dc:title>" + "x".repeat(N) + "</dc:title></rdf:RDF>",
  };
  for (const [name, text] of Object.entries(rdf)) {
    it(`Zotero RDF: ${name}`, async () => {
      if (RATIO[`Zotero RDF: ${name}`]) return linearByRatio(`Zotero RDF: ${name}`);
      const p = await writeExport("adv.rdf", text);
      expect(await timed(() => collect(zoteroRdfAdapter(p)))).toBeLessThan(LIMIT);
    }, RATIO[`Zotero RDF: ${name}`] ? 180_000 : undefined);
  }
});

describe("FR-624: lines inside a @comment that look like entries are counted for the report", () => {
  const run = (src: string) => {
    const notes: string[] = [];
    const keys = [...parseBibtexEntries(src, (t) => notes.push(t))].map((e) => e.key);
    return { keys, notes };
  };

  it("an unclosed @comment closed later by a stray '}': the entries between are not imported, and the line counts them", () => {
    const r = run("@article{a, title={A}}\n@comment{ never closed\n@article{b, title={B}}\n  @book(c, title={C})\n}\n@article{d, title={D}}\n");
    expect(r.keys).toEqual(["a", "d"]);
    expect(r.notes).toEqual(["2 lines inside a @comment look like entries; they were not imported."]);
  });

  it("one such line: the singular sentence; across two comments the count is summed", () => {
    expect(run("@comment{\n@misc{x, title={X}}\n}\n@article{a, title={A}}\n").notes).toEqual(["1 line inside a @comment looks like an entry; it was not imported."]);
    expect(run("@comment{\n@misc{x, title={X}}\n}\n@comment{\n@misc{y, title={Y}}\n@misc{z, title={Z}}\n}\n").notes).toEqual([
      "3 lines inside a @comment look like entries; they were not imported.",
    ]);
  });

  it("a @comment holding no entry-like line adds nothing: free text, @comment, @string and @preamble lines, an '@' mid-line", () => {
    expect(run("@comment{ jabref-meta: databaseType:biblatex; }\n@article{a, title={A}}\n").notes).toEqual([]);
    expect(run("@comment{\nnotes on @article{x} here\n@comment{inner}\n@string{s = {S}}\n@preamble{ \"p\" }\n@jdoe wrote back\n}\n@article{a, title={A}}\n").notes).toEqual([]);
    expect(run("@article{a, title={A}}\n@book{b, title={B}}\n").notes).toEqual([]);
  });

  it("entries after an unclosed @comment that is cut at the next entry are imported, and counted nowhere", () => {
    const r = run("@comment{ never closed\n@article{a, title={A}}\n@article{b, title={B}}\n");
    expect(r.keys).toEqual(["a", "b"]);
    expect(r.notes).toEqual([]);
  });
});

describe("through the Bulk Import engine", () => {
  const FAST = 2 ** 10;
  const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [refman_import, zotero_import, calibre_import, manual_upload]
processing:
  metadata_lookup: []
`;
  let lib: Library;
  let ring: KeyRing;
  let repo: Repo;
  let handle: IndexHandle;
  let agent: MockAgent;

  const deps = (): Deps => ({
    clock: () => new Date(),
    deviceId: "dev-A",
    hostname: "host-A",
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(tmp, "config"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  });

  beforeEach(async () => {
    ring = new KeyRing();
    lib = await createLibrary(join(tmp, "Library"), "Lib", deps());
    handle = new IndexHandle(lib.root);
    repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
    agent = new MockAgent();
    agent.disableNetConnect();
  });
  afterEach(async () => {
    await agent.close();
    handle.close();
    await lib.close();
    ring.clear();
  });

  const project = async (): Promise<Project> =>
    (await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: GOV, encryption: { enabled: false } })).project;
  const bulkImport = () => createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });

  it("FR-A21 (R392): the dry run's items are the run's total (BibTeX, RIS, CSL-JSON, Calibre)", async () => {
    const calibre = buildCalibreLibrary(join(tmp, "Calibre Library"), { pdf: pdfs["files/okafor2024feeding.pdf"]!, epub: pdfs["files/adebayo-notes.pdf"]! });
    const sources: Array<() => ImportSourceAdapter> = [
      () => bibtexAdapter(join(exp, "sample.bib")),
      () => risAdapter(join(exp, "sample.ris")),
      () => cslJsonAdapter(join(exp, "sample.json")),
      () => calibreAdapter(calibre.dir),
    ];
    for (const make of sources) {
      const p = await project();
      const bulk = bulkImport();
      const dry = await bulk.dryRun(p.id, make());
      const h = await bulk.startBatch(p.id, make());
      const totals: Array<number | undefined> = [];
      for await (const e of h.progress) if (e.done > 0) totals.push(e.total);
      await h.done;
      expect(totals.length).toBeGreaterThan(0);
      expect(totals.every((t) => t === dry.items)).toBe(true);
    }
  });

  it("a BibTeX export creates sources with refman_import provenance, citation keys, tags and files", async () => {
    const p = await project();
    const bulk = bulkImport();
    const bibPath = join(exp, "sample.bib");
    const h = await bulk.startBatch(p.id, bibtexAdapter(bibPath));
    const r = await h.done;
    expect(r.state).toBe("finished");
    expect(r.counts.items).toBe(4);
    expect(r.counts.failed).toBe(0); // the entry whose file is missing is imported metadata-only
    expect(r.counts.created + r.counts.needsReview).toBe(4);

    const sfs = await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)));
    const ok = sfs.find((sf) => sf.source.citationKey === "okafor2024feeding")!;
    expect(ok).toBeDefined();
    expect(ok.source.provenance.captureMethod).toBe("refman_import");
    expect(ok.source.provenance.externalKeys?.citekey).toBe("okafor2024feeding");
    const itemKey = ok.source.provenance.externalKeys?.["import-item"];
    expect(itemKey).toMatch(/^[0-9a-f]{64}$/);
    expect(ok.source.creators.map((c) => c.family)).toEqual(["Okafor", "Müller"]);
    expect(ok.source.identifiers.doi).toBe("10.5555/ao.urban.2024.017");
    expect(ok.assets).toHaveLength(1);
    const { tags } = await projectCollectionsAndTags(repo, p.id);
    expect(tags.filter((t) => ok.source.tagIds.includes(t.id)).map((t) => t.name).sort()).toEqual(["Lagos", "food systems"]);
    const book = sfs.find((sf) => sf.source.citationKey === "adebayo2019markets")!;
    expect(book.assets).toHaveLength(2);
    expect(sfs.find((sf) => sf.source.citationKey === "who2021report")!.assets).toHaveLength(0);
    const gone = sfs.find((sf) => sf.source.citationKey === "doe2020missing")!;
    expect(gone.assets).toHaveLength(0);
    expect(gone.source.creators.map((c) => c.family)).toEqual(["Doe"]);

    // The report lists the missing file per item, never its path.
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.fileNotes).toEqual([{ item: expect.stringContaining("doe2020missing"), note: "attached file not found" }]);
    expect(JSON.stringify(report)).not.toContain("missing.pdf");
    expect(JSON.stringify(report)).not.toContain(exp);
    const md = await readFile(join(lib.root, p.folder, "imports", "batch-0001", "report.md"), "utf8");
    expect(md).toMatch(/doe2020missing.*: attached file not found/);

    // The item key (export path + citation key) never reaches the library in clear.
    const sourceJson = await readFile(join(lib.root, ok.source.folder, "source.json"), "utf8");
    expect(sourceJson).not.toContain(exp);
    expect(sourceJson).not.toContain("sample.bib");

    // Resume finds the adapter from the record.
    expect(adapterFor("bibtex", bibPath)?.kind).toBe("bibtex");
  });

  it("an identifiable project stores RIS under 'refman-import' and Zotero RDF under 'zotero-import' (zotero_import provenance)", async () => {
    const gdpr = async () =>
      (await repo.createProject({
        name: `GDPR${Math.random().toString(36).slice(2, 7)}`,
        governanceYaml: `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
consent:
  requireLegalBasis: true
  defaultLegalBasis:
    refman-import: "legitimate interest; bibliographic records"
    zotero-import: "legitimate interest; Zotero library"
encryption:
  atRest: optional
captureMethods: [refman_import, zotero_import]
processing:
  metadata_lookup: []
`,
        encryption: { enabled: false },
      })).project;
    const bulk = bulkImport();
    for (const adapter of [risAdapter(join(exp, "sample.ris")), zoteroRdfAdapter(join(exp, "sample.rdf"))]) {
      const p = await gdpr();
      const r = await (await bulk.startBatch(p.id, adapter)).done;
      expect(r.state).toBe("finished");
      expect(r.counts.failed).toBe(0); // the missing file: metadata only
      const sfs = await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)));
      expect(sfs).toHaveLength(3);
      const rdf = adapter.kind === "zotero-rdf";
      for (const sf of sfs) {
        expect(sf.source.provenance.captureMethod).toBe(rdf ? "zotero_import" : "refman_import");
        expect(sf.source.provenance.legal.basis).toBe(rdf ? "legitimate interest; Zotero library" : "legitimate interest; bibliographic records");
      }
      if (adapter.kind === "zotero-rdf") {
        // RDF collections arrive through the engine as nested collections.
        const { collections } = await projectCollectionsAndTags(repo, p.id);
        const urban = collections.find((c) => c.name === "Urban" && !c.parentId);
        expect(urban).toBeDefined();
        expect(collections.find((c) => c.name === "Food")?.parentId).toBe(urban!.id);
      }
    }
  });

  it("FR-1043: a file that a present-day Zotero export names outside its folder is not taken without approval", async () => {
    const outside = join(tmp, "elsewhere", "x.pdf");
    await mkdir(dirname(outside), { recursive: true });
    await writeFile(outside, await buildPdf({ extra: "elsewhere" }));
    const text = await readFile(join(exp, "zotero-2026.rdf"), "utf8");
    const bulk = bulkImport();
    for (const place of ["../elsewhere/x.pdf", outside, pathToFileURL(outside).href]) {
      const rdf = await writeExport("out.rdf", text.replace(/<z:path rdf:resource="[^"]*"/u, `<z:path rdf:resource="${place}"`));
      const p = await project();
      expect((await bulk.dryRun(p.id, zoteroRdfAdapter(rdf))).outsideFiles.map((f) => f.file), place).toEqual([await realpath(outside)]);
      const h = await bulk.startBatch(p.id, zoteroRdfAdapter(rdf));
      expect((await h.done).counts, place).toMatchObject({ items: 14, failed: 0 });
      const sfs = await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)));
      expect(sfs.flatMap((sf) => sf.assets), place).toEqual([]);
      expect((await bulk.batchReport(p.id, h.batchId)).fileNotes.map((n) => n.note), place).toEqual(["attached file is outside the export's folder and was not approved"]);
    }
    const address = await writeExport("web.rdf", text.replace(/<z:path rdf:resource="[^"]*"/u, '<z:path rdf:resource="https://example.org/x.pdf"'));
    expect((await collect(zoteroRdfAdapter(address))).flatMap((i) => i.files)).toEqual([]);
  });

  describe("FR-1043, FR-1046: a second import of the same file", () => {
    /** The works with an attached file, a DOI or an ISBN: those a second import surely knows again. */
    const KNOWN = ["Boats and Memory", "Night Markets of the Lagoon"];
    beforeEach(async () => {
      await writeFile(join(exp, "files/13/Okafor - Märkte & Nacht.pdf"), pdfs["files/13/okafor2024feeding.pdf"]!);
    });
    const sources = async (p: Project) => new Map((await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)))).map((sf) => [sf.source.id, sf] as const));
    const known = async (p: Project) => [...(await sources(p)).values()].filter((sf) => KNOWN.includes(primary(sf.source.title)));
    /** `adapter`, its items read by `was` as this app read them before. */
    const readBefore = (adapter: ImportSourceAdapter, was: (i: ScanItem) => ScanItem): ImportSourceAdapter => ({
      ...adapter,
      async *scan(signal, c) {
        for await (const { formerFamily: _family, ...i } of adapter.scan(signal, c)) yield was(i);
      },
    });

    for (const [kind, adapter] of [["RDF", () => zoteroRdfAdapter(join(exp, "zotero-2026.rdf"))], ["RIS", () => risAdapter(join(exp, "zotero.ris"))]] as const) {
      it(`${kind}: the same sources are met, and nothing of them changes, a correction by hand neither`, async () => {
        const p = await project();
        const bulk = bulkImport();
        await (await bulk.startBatch(p.id, adapter())).done;
        const book = (await known(p)).find((sf) => primary(sf.source.title) === "Boats and Memory")!;
        await repo.updateSource(p.id, book.source.id, { collectionTitle: "Harbour Studies, new edition", volume: "3", creators: [{ family: "Adebayo", given: "T.", role: "author" }] });
        const before = await known(p);
        expect(before).toHaveLength(2);
        const { counts } = await (await bulk.startBatch(p.id, adapter())).done;
        expect(counts.failed).toBe(0);
        const after = await known(p);
        const what = (sf: (typeof after)[number]) => {
          const { modifiedAt: _at, ...rest } = sf.source as typeof sf.source & { modifiedAt?: string };
          return { source: rest, assets: sf.assets, annotations: sf.annotations };
        };
        expect(after.map(what)).toEqual(before.map(what));
      });
    }

    it("RDF: works that came in as they were read before are met as before; what they lacked is added, what they have stays", async () => {
      const first = readBefore(zoteroRdfAdapter(join(exp, "zotero-2026.rdf")), (i) => {
        const { volume: _v, issue: _i, page: _p, edition: _e, publisherPlace: _pl, collectionTitle: _c, collectionNumber: _n, numberOfPages: _np, genre: _g, medium: _m, number: _no, creators, ...ref } = i.referenceMetadata!;
        const t = title(i);
        const old = t === "The Long Pier" ? creators!.filter((c) => c.family === "Vance") : t === "Boats and Memory" ? creators!.filter((c) => c.family !== "Roe") : creators;
        return { ...i, files: [], referenceMetadata: { ...ref, ...(old ? { creators: old } : {}), ...(t === "Prices Rise at the Harbour" ? { container: { variants: [{ lang: "und", kind: "original", value: "Opinion" }] } } : {}) } };
      });
      const p = await project();
      const bulk = bulkImport();
      await (await bulk.startBatch(p.id, first)).done;
      const before = await sources(p);
      const h = await bulk.startBatch(p.id, zoteroRdfAdapter(join(exp, "zotero-2026.rdf")));
      expect((await h.done).counts).toMatchObject({ merged: 2, failed: 0 });
      const after = await sources(p);
      const named = (t: string) => [...before.values()].filter((sf) => primary(sf.source.title) === t).map((sf) => after.get(sf.source.id)!)[0]!;
      expect(named("Night Markets of the Lagoon")).toMatchObject({ source: { volume: "12", issue: "3", page: "45-67" }, assets: [expect.anything()] });
      const book = named("Boats and Memory").source;
      expect(book).toMatchObject({ edition: "2nd", publisherPlace: "Ibadan" });
      expect(book.creators.map((c) => c.family)).toEqual(["Adebayo", "Klein"]);
      // A film known by its contributor alone, whose director comes first now, is still told as a likely duplicate.
      const likely = (await bulk.listReview(p.id, h.batchId)).flatMap((e) => (e.duplicateOf ? [primary(before.get(e.duplicateOf.sourceId)!.source.title)] : []));
      expect(likely).toEqual(expect.arrayContaining(["The Long Pier", "Prices Rise at the Harbour", "A Thesis on Rope"]));
      expect(primary(named("Prices Rise at the Harbour").source.container!)).toBe("Opinion"); // what is there is never overwritten
    });
  });

  it("a Calibre library creates sources with calibre_import provenance", async () => {
    const calibre = buildCalibreLibrary(join(tmp, "Calibre Library"), { pdf: pdfs["files/okafor2024feeding.pdf"]! });
    const p = await project();
    const h = await bulkImport().startBatch(p.id, calibreAdapter(calibre.dir));
    const r = await h.done;
    expect(r.counts.items).toBe(6);
    expect(r.counts.failed).toBe(0);
    const sfs = await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)));
    expect(sfs).toHaveLength(6);
    // The traversal books import metadata-only; nothing outside the library was read.
    const outside = sfs.find((sf) => sf.source.title.variants[0]?.value === "Outside the Library")!;
    expect(outside.assets).toHaveLength(0);
    expect(outside.source.creators).toEqual([]); // FR-1024 (3): never the author "Unknown"
    const inSeries = sfs.find((sf) => sf.source.title.variants[0]?.value === "Feeding the City")!;
    expect(inSeries.source).toMatchObject({ collectionTitle: "Urban Histories", collectionNumber: "2" }); // FR-1024 (4)
    const report = await bulkImport().batchReport(p.id, h.batchId);
    expect(report.fileNotes.filter((n) => n.note === "attached file is outside the Calibre library")).toHaveLength(3);
    expect(report.fileNotes.filter((n) => n.note === "attached file not found")).toHaveLength(1);
    expect(sfs.every((sf) => sf.source.provenance.captureMethod === "calibre_import")).toBe(true);
    expect(await readdir(join(lib.root, ".tmp")).then((ns) => ns.filter((n) => n.startsWith("batch-")))).toEqual([]);
  });

  it("FR-1024: books that came in with the date and the author as they were read before are met by a second import as before, and stay as they are", async () => {
    const calibre = buildCalibreLibrary(join(tmp, "Calibre Library"), { pdf: pdfs["files/okafor2024feeding.pdf"]! });
    // Beside a book with a file (1) and one with neither a file nor a DOI or ISBN (2), one that only its ISBN names.
    const db = new Database(calibre.db);
    db.exec(`INSERT INTO books (id, title, pubdate, path) VALUES (7, 'Harbour Songs', '2018-12-31 23:00:00+00:00', 'Tunde Adebayo/Harbour Songs (7)');
      INSERT INTO books_authors_link (book, author) VALUES (7, 3); INSERT INTO identifiers (book, type, val) VALUES (7, 'isbn', '9780306406157');
      INSERT INTO books (id, title, pubdate, path) VALUES (8, 'Tide Tables of the Coast', '2015-06-09 23:00:00+00:00', 'Unknown/Tide Tables of the Coast (8)');
      INSERT INTO books_authors_link (book, author) VALUES (8, 4);`);
    db.close();
    /** The same library as the import read it before: the first ten characters of the date; the names as Calibre keeps them. */
    const early: Record<string, string> = { "Feeding the City": "2024-02-29", "Markets and Memory": "2018-12-31", "Harbour Songs": "2018-12-31", "Tide Tables of the Coast": "2015-06-09" };
    const barred: Creator[] = [{ given: "Adebayo|", family: "Tunde", role: "author" }];
    const names: Record<string, Creator[]> = { "Markets and Memory": barred, "Harbour Songs": barred, "Tide Tables of the Coast": [{ literal: "Unknown", role: "author" }] };
    const readBefore = (): ImportSourceAdapter => {
      const now = calibreAdapter(calibre.dir);
      return {
        ...now,
        async *scan(signal, c) {
          for await (const { knownFiles: _files, formerFamily: _family, ...i } of now.scan(signal, c)) {
            const issued = early[title(i) ?? ""];
            const creators = names[title(i) ?? ""];
            yield { ...i, referenceMetadata: { ...i.referenceMetadata, ...(issued ? { issued } : {}), ...(creators ? { creators } : {}) } };
          }
        },
      };
    };
    const bulk = bulkImport();
    const dated = async (p: Project) => {
      const sfs = await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)));
      return new Map(sfs.filter((sf) => sf.source.issued).map((sf) => [sf.source.id, `${primary(sf.source.title)} ${sf.source.issued}`]));
    };
    /** Imports the library twice, first with `first`; what the second import did, and the dates of the first one's sources after it. */
    const twice = async (first: ImportSourceAdapter) => {
      const p = await project();
      await (await bulk.startBatch(p.id, first)).done;
      const before = await dated(p);
      const h = await bulk.startBatch(p.id, calibreAdapter(calibre.dir));
      const { counts } = await h.done;
      const after = await dated(p);
      const likely = (await bulk.listReview(p.id, h.batchId)).flatMap((e) => (e.duplicateOf ? [`${before.get(e.duplicateOf.sourceId)}: ${e.duplicateOf.reason}`] : []));
      return { counts, likely, kept: [...before.keys()].map((id) => after.get(id)).sort(), added: [...after].filter(([id]) => !before.has(id)).map(([, d]) => d) };
    };
    await inZone("Africa/Lagos", async () => {
      const old = await twice(readBefore());
      expect(old.counts).toMatchObject({ items: 8, duplicates: 1, merged: 1, updated: 0, conflicts: 0, failed: 0 }); // the file, the ISBN
      expect(old.kept).toEqual(["Feeding the City 2024-02-29", "Harbour Songs 2018-12-31", "Markets and Memory 2018-12-31", "Tide Tables of the Coast 2015-06-09"]);
      // Both are still told as likely duplicates, though the first author's name is another one now, or none.
      expect(old.likely).toEqual(["Markets and Memory 2018-12-31: fuzzy", "Tide Tables of the Coast 2015-06-09: fuzzy"]);
      expect(old.added).toEqual(["Markets and Memory 2019-01", "Tide Tables of the Coast 2015-06"]);
      // The same as for a library that came in as it is read today; only a book without an author is compared with none.
      const today = await twice(calibreAdapter(calibre.dir));
      expect(today.kept).toEqual(["Feeding the City 2024-03", "Harbour Songs 2019-01", "Markets and Memory 2019-01", "Tide Tables of the Coast 2015-06"]);
      expect(today.counts).toEqual(old.counts);
      expect(today.likely).toEqual(["Markets and Memory 2019-01: fuzzy"]);
    });
  });

  it("FR-1024 (5): a book converted after it came in is known by the original that Calibre keeps, which is never stored", async () => {
    const calibre = buildCalibreLibrary(join(tmp, "Calibre Library"), { pdf: pdfs["files/okafor2024feeding.pdf"]! });
    const db = new Database(calibre.db);
    db.exec(`DELETE FROM books WHERE id <> 6; UPDATE books SET title = 'Harbour Songs', path = 'x/Harbour Songs (6)';
      DELETE FROM data; INSERT INTO data (book, format, uncompressed_size, name) VALUES (6, 'EPUB', 1, 'Harbour Songs');`);
    const epub = join(calibre.dir, "x", "Harbour Songs (6)", "Harbour Songs.epub");
    const original = epub.replace(/epub$/u, "original_epub");
    await mkdir(dirname(epub), { recursive: true });
    await writeFile(epub, pdfs["files/13/okafor2024feeding.pdf"]!);
    const p = await project();
    const bulk = bulkImport();
    const again = async () => {
      const dry = await bulk.dryRun(p.id, calibreAdapter(calibre.dir));
      const h = await bulk.startBatch(p.id, calibreAdapter(calibre.dir));
      const { counts } = await h.done;
      const files = await Promise.all(repo.listSourceIds(p.id).map(async (id) => (await repo.getSource(p.id, id)).assets.length));
      return { dry: [dry.alreadyImported, dry.totalBytes], duplicates: counts.duplicates, failed: counts.failed, files, notes: (await bulk.batchReport(p.id, h.batchId)).fileNotes };
    };
    expect(await again()).toEqual({ dry: [0, pdfs["files/13/okafor2024feeding.pdf"]!.length], duplicates: 0, failed: 0, files: [1], notes: [] });

    // Calibre converts it: the file from before is the original now, and a new one has its place.
    await writeFile(original, await readFile(epub));
    await writeFile(epub, pdfs["files/15/adebayo2019markets.pdf"]!);
    db.exec("INSERT INTO data (book, format, uncompressed_size, name) VALUES (6, 'ORIGINAL_EPUB', 1, 'Harbour Songs')");
    expect(await again()).toEqual({ dry: [1, 0], duplicates: 1, failed: 0, files: [1], notes: [] });

    // An original no source holds says nothing: the book comes in, with the converted file alone.
    await writeFile(original, pdfs["files/15/adebayo2019markets.pdf"]!.subarray(0, 400));
    db.close();
    const came = await again();
    expect(came).toMatchObject({ dry: [0, pdfs["files/15/adebayo2019markets.pdf"]!.length], duplicates: 0, failed: 0, notes: [] });
    expect(came.files).toEqual([1, 1]);

    // One whose file is gone, while Calibre still names it, says nothing either: no failure, no note.
    await rm(original);
    await writeFile(epub, pdfs["files/adebayo-notes.pdf"]!);
    expect(await again()).toEqual({ dry: [0, pdfs["files/adebayo-notes.pdf"]!.length], duplicates: 0, failed: 0, files: [1, 1, 1], notes: [] });
  });

  describe("FR-1024 (5): a book that came in already converted is known by its original later on", () => {
    const [A, B, C] = ["files/13/okafor2024feeding.pdf", "files/15/adebayo2019markets.pdf", "files/okafor2024feeding.pdf"] as const;
    /** A library with one book, converted (B, its original A), and its first import. `again` imports it once more, after a preview. */
    const cameIn = async (isbn?: string) => {
      const calibre = buildCalibreLibrary(join(tmp, "Calibre Library"), { pdf: pdfs[C]! });
      const db = new Database(calibre.db);
      db.exec(`DELETE FROM books WHERE id <> 6; UPDATE books SET title = 'Harbour Songs', path = 'x/Harbour Songs (6)', pubdate = '2019-06-01 00:00:00+00:00';
        UPDATE books_authors_link SET author = 1 WHERE book = 6;
        DELETE FROM data; INSERT INTO data (book, format, uncompressed_size, name) VALUES (6, 'ORIGINAL_EPUB', 1, 'Harbour Songs'), (6, 'EPUB', 1, 'Harbour Songs');`);
      if (isbn) db.prepare("INSERT INTO identifiers (book, type, val) VALUES (6, 'isbn', ?)").run(isbn);
      const epub = join(calibre.dir, "x", "Harbour Songs (6)", "Harbour Songs.epub");
      const original = epub.replace(/epub$/u, "original_epub");
      await mkdir(dirname(epub), { recursive: true });
      await writeFile(original, pdfs[A]!);
      await writeFile(epub, pdfs[B]!);
      const p = await project();
      const bulk = bulkImport();
      const first = await bulk.startBatch(p.id, calibreAdapter(calibre.dir));
      await first.done;
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
      const again = async () => {
        const dry = await bulk.dryRun(p.id, calibreAdapter(calibre.dir));
        const h = await bulk.startBatch(p.id, calibreAdapter(calibre.dir));
        const { counts } = await h.done;
        return { known: dry.alreadyImported, bytes: dry.totalBytes, duplicates: counts.duplicates, failed: counts.failed, sources: repo.listSourceIds(p.id).length, batchId: h.batchId };
      };
      /** "Restore the original" in Calibre: the file from before has its place again, and is kept no more. */
      const restore = async () => {
        await writeFile(epub, pdfs[A]!);
        await rm(original);
        db.exec("DELETE FROM data WHERE format = 'ORIGINAL_EPUB'");
      };
      return { p, bulk, first, again, restore, epub, db };
    };

    it("after the original was restored in Calibre", async () => {
      const { again, restore, db, p } = await cameIn();
      await restore();
      db.close();
      expect(await again()).toMatchObject({ known: 1, bytes: 0, duplicates: 1, failed: 0, sources: 1 });
      // Only for this program: the same file from a folder is not in the project, and comes in.
      const folder = join(tmp, "Papers");
      await mkdir(folder);
      await writeFile(join(folder, "songs.pdf"), pdfs[A]!);
      await (await bulkImport().startBatch(p.id, folderAdapter(folder))).done;
      expect(repo.listSourceIds(p.id)).toHaveLength(2);
    });

    it("after it was converted again", async () => {
      const { again, epub, db } = await cameIn();
      db.close();
      await writeFile(epub, pdfs[C]!);
      expect(await again()).toMatchObject({ known: 1, bytes: 0, duplicates: 1, failed: 0, sources: 1 });
    });

    it("not when the import was undone, nor when the source's file was destroyed here", async () => {
      const undone = await cameIn();
      await undone.restore();
      undone.db.close();
      await undone.bulk.undoBatch(undone.p.id, undone.first.batchId);
      expect(repo.listSourceIds(undone.p.id)).toHaveLength(0);
      expect(await undone.again()).toMatchObject({ known: 0, duplicates: 0, failed: 0, sources: 1 });
      await rm(join(tmp, "Calibre Library"), { recursive: true });

      const gone = await cameIn();
      await gone.restore();
      gone.db.close();
      const [id] = repo.listSourceIds(gone.p.id);
      await destroyRaw(repo, gone.p.id, (await repo.getSource(gone.p.id, id!)).assets.map((a) => a.id), "tester");
      expect(await gone.again()).toMatchObject({ known: 0, duplicates: 0, failed: 0, sources: 2 });
    });

    it("not when the source was deleted here", async () => {
      const { again, restore, db, p } = await cameIn();
      await restore();
      db.close();
      await repo.deleteSource(p.id, repo.listSourceIds(p.id)[0]!);
      expect(await again()).toMatchObject({ known: 0, duplicates: 0, failed: 0, sources: 1 });
    });

    it("after the import itself merged it into a source that was there, as long as that import is not undone", async () => {
      const { again, epub, db, p, bulk } = await cameIn("9780306406157");
      // Another file and another original of the same book.
      const original = epub.replace(/epub$/u, "original_epub");
      await writeFile(original, pdfs["files/adebayo-notes.pdf"]!);
      await writeFile(epub, pdfs[C]!);
      const merging = await bulk.startBatch(p.id, calibreAdapter(join(tmp, "Calibre Library")), { duplicates: "merge" });
      expect((await merging.done).counts.merged).toBe(1);
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
      await writeFile(epub, pdfs["files/adebayo-notes.pdf"]!);
      await rm(original);
      db.exec("DELETE FROM data WHERE format = 'ORIGINAL_EPUB'");
      db.close();
      expect(await again()).toMatchObject({ known: 1, duplicates: 1, failed: 0, sources: 1 });
      await bulk.undoBatch(p.id, merging.batchId);
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
      expect(await again()).toMatchObject({ known: 0, failed: 0 }); // by its number still a duplicate, but not by the file
    });

    it("after the source was merged into another one in the review", async () => {
      const { again, restore, epub, db, p, bulk } = await cameIn();
      // Another file and another original: a second source, a likely duplicate of the first, merged into it.
      const original = epub.replace(/epub$/u, "original_epub");
      await writeFile(original, pdfs["files/adebayo-notes.pdf"]!);
      await writeFile(epub, pdfs[C]!);
      const [first] = repo.listSourceIds(p.id);
      const second = await again();
      expect(second).toMatchObject({ duplicates: 0, sources: 2 });
      const [entry] = await bulk.listReview(p.id, second.batchId);
      await bulk.decideReview(p.id, entry!.id, { action: "merge", sourceId: first! });
      expect(repo.listSourceIds(p.id)).toEqual([first]);
      await restore();
      await writeFile(epub, pdfs["files/adebayo-notes.pdf"]!);
      db.close();
      expect(await again()).toMatchObject({ known: 1, duplicates: 1, failed: 0, sources: 1 });
    });
  });

  it("FR-1024 (5): a file that only says which item this is is read under the rules of an item's own files, and passed by when it cannot be read", async () => {
    const p = await project();
    const held = join(tmp, "Elsewhere");
    await mkdir(held);
    await writeFile(join(held, "held.pdf"), pdfs["files/okafor2024feeding.pdf"]!);
    await (await bulkImport().startBatch(p.id, folderAdapter(held))).done;
    const [sf] = await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)));
    /** A new item beside `known`, in a source with these roots: how it came out. */
    let n = 0;
    const withKnown = async (known: string, roots?: string[]) => {
      const file = join(exp, `item-${++n}.pdf`);
      await writeFile(file, await buildPdf({ extra: `item ${n}` }));
      const adapter: ImportSourceAdapter = {
        kind: "calibre",
        location: exp,
        ...(roots ? { roots } : {}),
        async *scan() {
          yield { key: `item-${n}`, files: [{ path: file, mime: "application/pdf", bytes: 1 }], knownFiles: [known], referenceMetadata: { title: { variants: [{ lang: "und", kind: "original", value: `Item ${n}` }] } } };
        },
      };
      const known1 = (await bulkImport().dryRun(p.id, adapter)).alreadyImported;
      const { counts } = await (await bulkImport().startBatch(p.id, adapter)).done;
      return [known1, counts.duplicates, counts.failed];
    };
    expect(await withKnown(join(held, "held.pdf"), [exp, held])).toEqual([1, 1, 0]);
    expect(await withKnown(join(held, "held.pdf"), [exp])).toEqual([0, 0, 0]); // outside the approved folders
    expect(await withKnown(join(lib.root, ...sf!.assets[0]!.path.split("/")))).toEqual([0, 0, 0]); // in the library's own folder
    // On Linux a regular file whose first byte cannot be read (EIO); elsewhere it is missing.
    expect(await withKnown("/proc/self/mem")).toEqual([0, 0, 0]);
  });

  it("R69: a Latin-1 .bib imports with the right names, and the Windows-1252 note is in the dry run and the report", async () => {
    const bib = join(exp, "latin1.bib");
    await writeFile(bib, Buffer.from("@article{mueller2020, title={Caf\u00e9 Society}, author={M\u00fcller, Jan}, year={2020}}\n", "latin1"));
    const p = await project();
    const bulk = bulkImport();
    const NOTE = "decoded as Windows-1252 — check accented characters";
    expect((await bulk.dryRun(p.id, bibtexAdapter(bib))).notes).toEqual([NOTE]);
    const h = await bulk.startBatch(p.id, bibtexAdapter(bib));
    expect((await h.done).counts.failed).toBe(0);
    const [sf] = await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)));
    expect(sf!.source.creators).toEqual([{ family: "Müller", given: "Jan", role: "author" }]);
    expect(sf!.source.title.variants[0]?.value).toBe("Café Society");
    expect((await bulk.batchReport(p.id, h.batchId)).notes).toContain(NOTE);
  });

  it("I2: an unsupported or vanished file is dropped with a note; the rest of the item imports", async () => {
    await writeFile(join(exp, "files", "snapshot.html"), "<html><body>Snapshot</body></html>");
    const p = await project();
    const bulk = bulkImport();
    const bib = await writeExport("snap.bib", "@article{snap, title={With Snapshot}, author={Doe, J.}, file={PDF:files/okafor2024feeding.pdf:application/pdf;Snapshot:files/snapshot.html:text/html}}");
    const vanished: ImportSourceAdapter = {
      kind: "bibtex",
      location: join(exp, "gone.bib"),
      roots: [exp],
      async *scan() {
        yield { key: "gone.bib@000000000000#gone", files: [{ path: join(exp, "files", "vanished.pdf"), mime: "application/pdf", bytes: 10 }], referenceMetadata: { title: { variants: [{ lang: "und", kind: "original", value: "Vanished File" }] }, citationKey: "gone" } };
      },
    };
    const h1 = await bulk.startBatch(p.id, bibtexAdapter(bib));
    expect((await h1.done).counts.failed).toBe(0);
    const h2 = await bulk.startBatch(p.id, vanished);
    expect((await h2.done).counts.failed).toBe(0);
    const sfs = await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)));
    const snap = sfs.find((sf) => sf.source.citationKey === "snap")!;
    expect(snap.assets.map((a) => a.mime)).toEqual(["application/pdf"]);
    expect(sfs.find((sf) => sf.source.citationKey === "gone")!.assets).toEqual([]);
    expect((await bulk.batchReport(p.id, h1.batchId)).fileNotes.map((n) => n.note)).toEqual(["attached file type not supported"]);
    expect((await bulk.batchReport(p.id, h2.batchId)).fileNotes.map((n) => n.note)).toEqual(["attached file no longer present"]);
  });

  it("two references linking the same file: the second imports metadata-only with a note", async () => {
    const p = await project();
    const bulk = bulkImport();
    const bib = await writeExport(
      "same.bib",
      "@article{first, title={First Reference}, author={Doe, J.}, file={files/okafor2024feeding.pdf}}\n@article{second, title={Second Reference}, author={Roe, R.}, file={files/okafor2024feeding.pdf}}\n",
    );
    const h = await bulk.startBatch(p.id, bibtexAdapter(bib));
    const r = await h.done;
    expect(r.counts.created + r.counts.needsReview).toBe(2);
    const sfs = await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)));
    expect(sfs.find((sf) => sf.source.citationKey === "first")!.assets).toHaveLength(1);
    expect(sfs.find((sf) => sf.source.citationKey === "second")!.assets).toHaveLength(0);
    expect((await bulk.batchReport(p.id, h.batchId)).fileNotes).toEqual([{ item: expect.stringMatching(/^second \([0-9a-f]{8}\)$/), note: "same file as another item in this batch" }]);
  });

  it("FR-624: entries swallowed by an unclosed @comment (closed later by a stray '}') are a line in the dry run and the report", async () => {
    const p = await project();
    const bulk = bulkImport();
    const bib = await writeExport("comment.bib", "@article{a, title={Kept One}}\n@comment{ old entries, never closed\n@article{b, title={Lost B}}\n@book{c, title={Lost C}}\n}\n@article{d, title={Kept Two}}\n");
    const NOTE = "2 lines inside a @comment look like entries; they were not imported.";
    const dry = await bulk.dryRun(p.id, bibtexAdapter(bib));
    expect(dry.items).toBe(2);
    expect(dry.notes).toEqual([NOTE]);
    const h = await bulk.startBatch(p.id, bibtexAdapter(bib));
    await h.done;
    expect((await bulk.batchReport(p.id, h.batchId)).notes).toContain(NOTE);
  });

  it("R766 (M4): an export whose only entries are inside a @comment: the unreadable reason is followed by the @comment line, in the dry run and the report", async () => {
    const p = await project();
    const bulk = bulkImport();
    const bib = await writeExport("only-comment.bib", "@comment{ old entries\n@article{b, title={Lost B}}\n@book{c, title={Lost C}}\n}\n");
    const REASON =
      "The export file contains no references that could be read, so nothing was imported from it. 2 lines inside a @comment look like entries; they were not imported.";
    const dry = await bulk.dryRun(p.id, bibtexAdapter(bib));
    expect(dry.unreadable.map((u) => u.reason)).toEqual([REASON]);
    expect(dry.notes).toEqual([]);
    const h = await bulk.startBatch(p.id, bibtexAdapter(bib));
    await h.done;
    expect((await bulk.batchReport(p.id, h.batchId)).failures.map((f) => f.reason)).toEqual([REASON]);
    // One such line: the singular form.
    const one = await writeExport("only-comment-one.bib", "@comment{\n@misc{x, title={X}}\n}\n");
    expect((await bulk.dryRun(p.id, bibtexAdapter(one))).unreadable.map((u) => u.reason)).toEqual([
      "The export file contains no references that could be read, so nothing was imported from it. 1 line inside a @comment looks like an entry; it was not imported.",
    ]);
  });

  it("report labels are the citation key (or 'item N') with an 8-hex HMAC; skipped empty records are a report note", async () => {
    const p = await project();
    const bulk = bulkImport();
    const bib = await writeExport("labels.bib", "@misc{, title={No Key}, file={files/nope.pdf}}\n@misc{e, note={empty}}\n@misc{keyed, title={Keyed}, file={files/nope2.pdf}}\n");
    const dry = await bulk.dryRun(p.id, bibtexAdapter(bib));
    expect(dry.notes).toEqual(["1 reference had no title, creators, identifiers or files and was skipped."]);
    const h = await bulk.startBatch(p.id, bibtexAdapter(bib));
    await h.done;
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.fileNotes.map((n) => n.item)).toEqual([expect.stringMatching(/^item 1 \([0-9a-f]{8}\)$/), expect.stringMatching(/^keyed \([0-9a-f]{8}\)$/)]);
    expect(report.notes).toContain("1 reference had no title, creators, identifiers or files and was skipped.");
    const json = await readFile(join(lib.root, p.folder, "imports", "batch-0001", "report.json"), "utf8");
    const md = await readFile(join(lib.root, p.folder, "imports", "batch-0001", "report.md"), "utf8");
    for (const t of [json, md]) {
      expect(t).not.toContain("labels.bib");
      expect(t).not.toMatch(/@[0-9a-f]{12}#/);
    }
  });

  it.skipIf(process.platform === "win32")("I-1: a ZIP import works when the library's path goes through a symlink", async () => {
    const realParent = join(tmp, "real-parent");
    await mkdir(realParent);
    await symlink(realParent, join(tmp, "link-parent"));
    const lib2 = await createLibrary(join(tmp, "link-parent", "Lib2"), "Lib2", deps());
    const handle2 = new IndexHandle(lib2.root);
    const ring2 = new KeyRing();
    const repo2 = await openTestRepo(lib2, ring2, { scryptN: FAST, actor: "tester", index: createIndexSink(handle2, { root: lib2.root, keyRing: ring2 }) });
    try {
      const p = (await repo2.createProject({ name: "Z", governanceYaml: GOV, encryption: { enabled: false } })).project;
      const zip = join(tmp, "papers.zip");
      await writeFile(zip, buildZip([{ name: "a.pdf", data: await buildPdf({ extra: "zip a" }) }, { name: "b.pdf", data: await buildPdf({ extra: "zip b" }) }]));
      const bulk2 = createBulkImport({ repo: repo2, http: new HttpClient({ libraryRoot: lib2.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle2 });
      expect((await bulk2.dryRun(p.id, zipAdapter(zip))).outsideFiles).toEqual([]);
      const r = await (await bulk2.startBatch(p.id, zipAdapter(zip))).done;
      expect(r.counts.failed).toBe(0);
      expect(repo2.listSourceIds(p.id)).toHaveLength(2);
    } finally {
      handle2.close();
      await lib2.close();
      ring2.clear();
    }
  });

  it.skipIf(process.platform === "win32")("I-2: a file swapped for a link to an outside file after its check is not stored", async () => {
    const scanned = join(tmp, "Swap");
    await mkdir(scanned);
    const f0 = join(scanned, "f0.pdf");
    await writeFile(f0, await buildPdf({ extra: "f0" }));
    await writeFile(join(scanned, "f1.pdf"), await buildPdf({ extra: "f1" }));
    const secretDir = join(tmp, "secret");
    await mkdir(secretDir);
    const secretBytes = await buildPdf({ extra: "SECRET" });
    await writeFile(join(secretDir, "s.pdf"), secretBytes);
    const secretSha = createHash("sha256").update(secretBytes).digest("hex");
    const inner = folderAdapter(scanned);
    const probe: ImportSourceAdapter = {
      ...inner,
      async *scan(signal, c) {
        let i = 0;
        for await (const it of inner.scan(signal, c)) {
          yield it;
          if (i++ === 0) {
            await rm(f0);
            await symlink(join(secretDir, "s.pdf"), f0);
          }
        }
      },
    };
    const p = await project();
    const bulk = bulkImport();
    const h = await bulk.startBatch(p.id, probe);
    const r = await h.done;
    const sfs = await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)));
    expect(sfs.flatMap((sf) => sf.assets.map((a) => a.sha256))).not.toContain(secretSha);
    expect(r.counts.failed).toBe(1);
    expect((await bulk.batchReport(p.id, h.batchId)).failures.map((f) => f.reason)).toEqual([expect.stringMatching(/changed during the import/)]);
  });

  describe("R67: files outside the expected folders need approval", () => {
    let outside: string;
    let outsidePdf: string;
    let bib: string;
    beforeEach(async () => {
      outside = join(tmp, "outside");
      await mkdir(outside, { recursive: true });
      outsidePdf = join(outside, "x.pdf");
      await writeFile(outsidePdf, await buildPdf({ extra: "outside" }));
      bib = await writeExport("out.bib", "@article{outref, title={Outside Reference}, author={Doe, J.}, file={../outside/x.pdf}}\n");
    });
    const sourceOf = async (p: Project, key: string) =>
      (await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)))).find((sf) => sf.source.citationKey === key)!;

    it("dryRun lists the file with its folder", async () => {
      const p = await project();
      const s = await bulkImport().dryRun(p.id, bibtexAdapter(bib));
      // Dry-run labels have no HMAC tag (there is no batch secret yet; R70).
      expect(s.outsideFiles).toEqual([{ item: "outref", folder: await realpath(outside), file: await realpath(outsidePdf) }]);
    });

    it("without approval the item imports metadata-only with a note", async () => {
      const p = await project();
      const bulk = bulkImport();
      const h = await bulk.startBatch(p.id, bibtexAdapter(bib));
      expect((await h.done).counts.failed).toBe(0);
      expect((await sourceOf(p, "outref")).assets).toEqual([]);
      expect((await bulk.batchReport(p.id, h.batchId)).fileNotes.map((n) => n.note)).toEqual(["attached file is outside the export's folder and was not approved"]);
    });

    it("an approved folder or file is attached; the batch record keeps no plaintext path", async () => {
      const p = await project();
      const bulk = bulkImport();
      const h = await bulk.startBatch(p.id, bibtexAdapter(bib), { approveOutside: { folders: [outside] } });
      await h.done;
      expect((await sourceOf(p, "outref")).assets).toHaveLength(1);
      const batchJson = await readFile(join(lib.root, p.folder, "imports", "batch-0001", "batch.json"), "utf8");
      expect(batchJson).not.toContain(outside);
      expect(batchJson).not.toContain("approveOutside");
      const p2 = await project();
      await (await bulk.startBatch(p2.id, bibtexAdapter(bib), { approveOutside: { files: [outsidePdf] } })).done;
      expect((await sourceOf(p2, "outref")).assets).toHaveLength(1);
    });

    it("rememberFolders adds the folder to the library's approved folders (audited); later batches attach without asking", async () => {
      const p = await project();
      const bulk = bulkImport();
      await (await bulk.startBatch(p.id, bibtexAdapter(bib), { approveOutside: { rememberFolders: [outside] } })).done;
      expect(await approvedFolders(lib)).toEqual([await realpath(outside)]);
      const p2 = await project();
      expect((await bulk.dryRun(p2.id, bibtexAdapter(bib))).outsideFiles).toEqual([]);
      await (await bulk.startBatch(p2.id, bibtexAdapter(bib))).done;
      expect((await sourceOf(p2, "outref")).assets).toHaveLength(1);
      const audit = (await readdir(join(lib.root, p.folder, "audit"))).map((f) => join(lib.root, p.folder, "audit", f));
      const lines = (await Promise.all(audit.map((f) => readFile(f, "utf8")))).join("\n");
      expect(lines).toContain("import.approve-folders");
      expect(lines).not.toContain(outside);
    });

    it.skipIf(process.platform === "win32")("a symlink inside the export's folder pointing outside is treated as outside", async () => {
      await symlink(outsidePdf, join(exp, "files", "link.pdf"));
      const linkBib = await writeExport("link.bib", "@article{linkref, title={Linked Reference}, author={Doe, J.}, file={files/link.pdf}}\n");
      const p = await project();
      const bulk = bulkImport();
      expect((await bulk.dryRun(p.id, bibtexAdapter(linkBib))).outsideFiles).toEqual([{ item: expect.stringContaining("linkref"), folder: await realpath(outside), file: await realpath(outsidePdf) }]);
      await (await bulk.startBatch(p.id, bibtexAdapter(linkBib))).done;
      expect((await sourceOf(p, "linkref")).assets).toEqual([]);
    });

    it.skipIf(process.platform === "win32")("a symlink inside a scanned folder pointing outside is listed, and attached only when approved", async () => {
      const scanned = join(tmp, "Scanned");
      await mkdir(scanned);
      await writeFile(join(scanned, "inside.pdf"), await buildPdf({ extra: "inside" }));
      await symlink(outsidePdf, join(scanned, "link.pdf"));
      const p = await project();
      const bulk = bulkImport();
      expect((await bulk.dryRun(p.id, folderAdapter(scanned))).outsideFiles).toEqual([{ item: "link.pdf", folder: await realpath(outside), file: await realpath(outsidePdf) }]);
      const r = await (await bulk.startBatch(p.id, folderAdapter(scanned))).done;
      expect(r.counts.failed).toBe(1);
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
      const p2 = await project();
      const r2 = await (await bulk.startBatch(p2.id, folderAdapter(scanned), { approveOutside: { folders: [outside] } })).done;
      expect(r2.counts.failed).toBe(0);
      expect(repo.listSourceIds(p2.id)).toHaveLength(2);
    });
  });

  it("a merge adds the item's missing tags, and undo takes them off again (a tag still in use is kept)", async () => {
    const p = await project();
    const bulk = bulkImport();
    // Batch 1: the article without keywords, and another source tagged "Lagos".
    const first = await writeExport(
      "first.bib",
      [
        "@article{okafor2024feeding, title={Feeding the City: Informal Markets in Lagos}, author={Okafor, Ngozi}, year={2024}, doi={10.5555/ao.urban.2024.017}}",
        "@misc{other2020, title={Another Study}, author={Roe, R.}, year={2020}, keywords={Lagos}}",
      ].join("\n"),
    );
    const b1 = await (await bulk.startBatch(p.id, bibtexAdapter(first))).done;
    expect(b1.counts.failed).toBe(0);
    const okId = (await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)))).find((sf) => sf.source.citationKey === "okafor2024feeding")!.source.id;
    const otherId = repo.listSourceIds(p.id).find((id) => id !== okId)!;
    expect((await repo.getSource(p.id, okId)).source.tagIds).toEqual([]);

    // Batch 2: the full export, merged: "food systems" (new) and "Lagos" (existing) are added to the article.
    const h2 = await bulk.startBatch(p.id, bibtexAdapter(join(exp, "sample.bib")), { duplicates: "merge" });
    const b2 = await h2.done;
    expect(b2.counts.merged).toBe(1);
    const tagName = async (ids: string[]) => {
      const { tags } = await projectCollectionsAndTags(repo, p.id);
      return ids.map((id) => tags.find((t) => t.id === id)?.name).sort();
    };
    expect(await tagName((await repo.getSource(p.id, okId)).source.tagIds)).toEqual(["Lagos", "food systems"]);
    const foodId = (await projectCollectionsAndTags(repo, p.id)).tags.find((t) => t.name === "food systems")!.id;

    // The user puts the batch's new tag on a source outside batch 2: undo must keep that tag.
    await repo.setMembership(p.id, otherId, { tagIds: [...(await repo.getSource(p.id, otherId)).source.tagIds, foodId] });

    const u = await bulk.undoBatch(p.id, h2.batchId);
    expect(u.revertedMerges).toBe(1);
    expect((await repo.getSource(p.id, okId)).source.tagIds).toEqual([]);
    const { tags } = await projectCollectionsAndTags(repo, p.id);
    expect(tags.map((t) => t.name).sort()).toEqual(["Lagos", "food systems"]);
    expect(u.kept).toContainEqual(expect.objectContaining({ kind: "tag", id: foodId }));
  });

  it("R362 g: a record the BibTeX recovery cut waits in the review queue with the doubt; a whole one does not", async () => {
    const p = await project();
    const bulk = bulkImport();
    const bib = await writeExport(
      "cut.bib",
      "@article{whole, title={Whole Record}, abstract={A thread.\n@someuser replied to the thread\nand more.}, year={2021}}\n" +
        "@article{broken, title={Broken Record}, abstract={never closed\n@article{after, title={After Record}, year={2022}}\n",
    );
    const h = await bulk.startBatch(p.id, bibtexAdapter(bib));
    const r = await h.done;
    expect(r.state).toBe("finished");
    expect(r.counts.items).toBe(3);
    const report = await bulk.batchReport(p.id, h.batchId);
    const withDoubt = report.pendingReview.filter((e) => e.reasons.includes(BIB_DOUBTS.cut));
    expect(withDoubt).toHaveLength(1);
    const sf = await repo.getSource(p.id, withDoubt[0]!.sourceId!);
    expect(primary(sf.source.title)).toBe("Broken Record");
    expect(report.pendingReview.flatMap((e) => e.reasons)).not.toContain(BIB_DOUBTS.eof);
  });

  it("R366 a: the 50-entry file with one closing brace missing and one extra later imports 50 records; the broken one waits for review with the cut's doubt", async () => {
    const p = await project();
    const bulk = bulkImport();
    const h = await bulk.startBatch(p.id, bibtexAdapter(await writeExport("fifty-broken.bib", brokenFifty())));
    const r = await h.done;
    expect(r.counts.items).toBe(50);
    expect(r.counts.created + r.counts.needsReview).toBe(50);
    expect(repo.listSourceIds(p.id)).toHaveLength(50);
    const report = await bulk.batchReport(p.id, h.batchId);
    const cut = report.pendingReview.filter((e) => e.reasons.includes(BIB_DOUBTS.cut));
    expect(cut).toHaveLength(1);
    const sf = await repo.getSource(p.id, cut[0]!.sourceId!);
    expect(primary(sf.source.title)).toBe("Entry Number 10");
    expect(sf.source.identifiers?.doi).toBe("10.5555/e.10");
  });

  it("R366 h: a COMPLETE record (title, creators, year) with a doubt waits for review; the same record whole does not", async () => {
    const p = await project();
    const bulk = bulkImport();
    const complete = (k: string, t: string, y: number) => `@article{${k},\n  title = {${t}},\n  author = {Doe, Jane and Roe, Rick},\n  journal = {Journal of Threads},\n  year = {${y}}`;
    const src = `${complete("whole", "A Whole Record", 2020)}\n}\n${complete("broken", "A Broken Record", 2021)}\n\n${complete("after", "An After Record", 2022)}\n}\n`;
    const h = await bulk.startBatch(p.id, bibtexAdapter(await writeExport("complete.bib", src)));
    const r = await h.done;
    expect(r.counts.items).toBe(3);
    const report = await bulk.batchReport(p.id, h.batchId);
    const titles = await Promise.all(report.pendingReview.map(async (e) => primary((await repo.getSource(p.id, e.sourceId!)).source.title)));
    expect(titles).toEqual(["A Broken Record"]);
    expect(report.pendingReview[0]!.reasons).toEqual([BIB_DOUBTS.cut]);
  });

  describe("R366 b: a record with a BibTeX doubt is never merged into an existing source", () => {
    const cleanX = "@article{x, title={Clean X}, author={Doe, Jane}, doi={10.5555/x}, year={2020}}\n";
    const cutX = "@article{x, title={Clean X}, doi={10.5555/x}, journal={Journal of X, volume={3}\n@article{y, title={Y}}\n";

    for (const [way, options] of [["merge", { duplicates: "merge" as const }], ["the default (merge, as the command line's)", {}], ["keep-both", { duplicates: "keep-both" as const }]] as const) {
      it(`${way}: the existing source is untouched; a new record waits for review with the doubt`, async () => {
        const p = await project();
        const bulk = bulkImport();
        await (await bulk.startBatch(p.id, bibtexAdapter(await writeExport("clean.bib", cleanX)))).done;
        const [xId] = repo.listSourceIds(p.id);
        const before = await repo.getSource(p.id, xId!);
        const h = await bulk.startBatch(p.id, bibtexAdapter(await writeExport("cut-dup.bib", cutX)), options);
        const r = await h.done;
        expect(r.counts).toMatchObject({ items: 2, merged: 0, duplicates: 0, failed: 0 });
        expect(r.counts.created + r.counts.needsReview).toBe(2);
        expect(r.counts.needsReview).toBeGreaterThanOrEqual(1);
        const after = await repo.getSource(p.id, xId!);
        expect(after.source).toEqual(before.source);
        expect(after.assets).toEqual(before.assets);
        expect(repo.listSourceIds(p.id)).toHaveLength(3);
        const report = await bulk.batchReport(p.id, h.batchId);
        const entry = report.pendingReview.find((e) => e.reasons.includes(BIB_DOUBTS.cut));
        expect(entry?.sourceId).toBeDefined();
        expect(entry!.sourceId).not.toBe(xId);
        expect(primary((await repo.getSource(p.id, entry!.sourceId!)).source.title)).toBe("Clean X");
        if (way !== "keep-both") expect(entry!.reasons).toContain(ITEM_REASONS.likelyDuplicate);
      });
    }

    it("skip: skipped as before; the existing source is untouched", async () => {
      const p = await project();
      const bulk = bulkImport();
      await (await bulk.startBatch(p.id, bibtexAdapter(await writeExport("clean.bib", cleanX)))).done;
      const [xId] = repo.listSourceIds(p.id);
      const before = await repo.getSource(p.id, xId!);
      const r = await (await bulk.startBatch(p.id, bibtexAdapter(await writeExport("cut-dup.bib", cutX)), { duplicates: "skip" })).done;
      expect(r.counts).toMatchObject({ items: 2, merged: 0, duplicates: 1 });
      expect((await repo.getSource(p.id, xId!)).source).toEqual(before.source);
      expect(repo.listSourceIds(p.id)).toHaveLength(2);
    });

    it("a clean record with the same DOI is still merged (the rule is only for doubted records)", async () => {
      const p = await project();
      const bulk = bulkImport();
      await (await bulk.startBatch(p.id, bibtexAdapter(await writeExport("clean.bib", cleanX)))).done;
      const r = await (await bulk.startBatch(p.id, bibtexAdapter(await writeExport("clean2.bib", "@article{x, title={Clean X}, doi={10.5555/x}, journal={Journal of X}}\n")))).done;
      expect(r.counts.merged).toBe(1);
      expect(repo.listSourceIds(p.id)).toHaveLength(1);
    });
  });
});

describe("review round 2 (R82): tables never reach Object.prototype", () => {
  it("\\constructor{}, @constructor{…} and CSL type constructor read as plain text / other", async () => {
    const { latexToText, parseBibtexEntries, bibFields, cslFields, risFields } = await import("./refman.js");
    expect(latexToText("a \\constructor{} b \\__proto__ c \\toString{x}")).toBe("a  b __proto__ c x"); // \\_ is an escaped underscore: text
    const [e] = [...parseBibtexEntries("@constructor{k, title = {T}}\n")];
    expect(bibFields(e!).type).toBe("other");
    expect(cslFields({ type: "constructor", title: "T" }).type).toBe("other");
    expect(risFields(new Map([["TY", ["CONSTRUCTOR"]], ["TI", ["T"]]])).type).toBe("other");
    expect(risFields(new Map([["TY", ["__proto__"]]])).type).toBe("other");
  });
});

describe("R362 g: a line beginning with @ inside a field's value", () => {
  const entries = (src: string) => [...parseBibtexEntries(src)];
  const later = "  keywords = {social media, replies},\n  doi = {10.5555/ao.thread.2021},\n  url = {https://example.org/thread},\n  file = {files/okafor2024feeding.pdf}\n}\n";

  it("belongs to the value when the entry closes properly after it (braces): every later field is kept, no doubt", async () => {
    const src = `@article{k1,\n  title = {Replies in a thread\n@someuser replied to the thread\nand the end},\n  abstract = {We read replies.\n@someuser replied to the thread\n@other_user then wrote back.},\n${later}`;
    const [e, ...rest] = entries(src);
    expect(rest).toEqual([]);
    expect(e!.fields.get("title")).toBe("Replies in a thread\n@someuser replied to the thread\nand the end");
    expect([...e!.fields.keys()]).toEqual(["title", "keywords", "doi", "url", "file"]);
    expect(e!.doubt).toBeUndefined();
    const [i] = await collect(bibtexAdapter(await writeExport("at.bib", src)));
    expect(i!.referenceMetadata?.identifiers).toMatchObject({ doi: "10.5555/ao.thread.2021", url: "https://example.org/thread" });
    expect(i!.tags).toEqual(["social media", "replies"]);
    expect(i!.files).toHaveLength(1);
    expect(i!.doubts).toBeUndefined();
  });

  it("belongs to the value when the entry closes properly after it (quotes): every later field is kept, no doubt", async () => {
    const src = `@article{k2,\n  title = "Replies\n@someuser replied to the thread",\n  abstract = "We read replies.\n  @someuser replied to the thread\nThe end.",\n${later}`;
    const [e, ...rest] = entries(src);
    expect(rest).toEqual([]);
    expect(e!.fields.get("title")).toBe("Replies\n@someuser replied to the thread");
    expect([...e!.fields.keys()]).toEqual(["title", "keywords", "doi", "url", "file"]);
    expect(e!.doubt).toBeUndefined();
    const [i] = await collect(bibtexAdapter(await writeExport("atq.bib", src)));
    expect(i!.referenceMetadata?.identifiers?.doi).toBe("10.5555/ao.thread.2021");
    expect(i!.doubts).toBeUndefined();
  });

  it("a citation pasted inside a balanced value is part of it: the entry is kept whole and is not split", async () => {
    const src = `@article{k3,\n  title = {Citing},\n  abstract = {As in\n@article{smith2020, title={Pasted}, year={2020}}\nwe find more.},\n${later}@book{k4, title={Next Book}}\n`;
    const es = entries(src);
    expect(es.map((x) => x.key)).toEqual(["k3", "k4"]);
    expect([...es[0]!.fields.keys()]).toEqual(["title", "keywords", "doi", "url", "file"]);
    expect(es[0]!.fields.get("title")).toBe("Citing");
    expect(es[1]!.fields.get("title")).toBe("Next Book");
    expect(es[1]!.doubt).toBeUndefined();
    // Not silent either way: had a closing brace been lost there, other entries would be inside this one.
    expect(es[0]!.doubt).toBe(BIB_DOUBTS.innerEntry);
  });

  it("an entry that is truly not closed is cut at the next entry as before: the first carries the doubt, the second is whole", async () => {
    const src = "@article{a,\n  title = {First},\n  abstract = {opens\n@someuser replied\n},\n  year = {2020},\n\n@article{b, title={Second}, year={2021}, doi={10.5555/b}}\n";
    const es = entries(src);
    expect(es.map((x) => x.key)).toEqual(["a", "b"]);
    // The line "@someuser replied" is no entry: the cut is at "@article{b", so the year before it is kept.
    expect(es[0]!.fields.get("year")).toBe("2020");
    expect(es[0]!.doubt).toBe(BIB_DOUBTS.cut);
    expect([...es[1]!.fields.keys()]).toEqual(["title", "year", "doi"]);
    expect(es[1]!.doubt).toBeUndefined();
    const items = await collect(bibtexAdapter(await writeExport("unclosed.bib", src)));
    expect(items.map(title)).toEqual(["First", "Second"]);
    expect(items[0]!.doubts).toEqual([BIB_DOUBTS.cut]);
    expect(items[1]!.doubts).toBeUndefined();
    expect(items[1]!.referenceMetadata?.identifiers?.doi).toBe("10.5555/b");
  });

  it("an unclosed last entry runs to the end of the file and carries the doubt", async () => {
    const src = "@article{ok, title={Fine}}\n@article{last,\n  title = {Last One},\n  year = {2019},\n  abstract = {cut off\n@someuser said";
    const es = entries(src);
    expect(es.map((x) => x.key)).toEqual(["ok", "last"]);
    expect(es[0]!.doubt).toBeUndefined();
    expect(es[1]!.fields.get("year")).toBe("2019");
    expect(es[1]!.doubt).toBe(BIB_DOUBTS.eof);
    const items = await collect(bibtexAdapter(await writeExport("eof.bib", src)));
    expect(items[1]!.doubts).toEqual([BIB_DOUBTS.eof]);
  });

  it("a real-looking 50-entry file with three such abstracts imports 50 records with the right fields", async () => {
    const parts: string[] = ["% Exported by a reference manager", "@comment{jabref-meta: databaseType:biblatex;}", ""];
    for (let n = 1; n <= 50; n++) {
      const abstract = n % 17 === 0 || n === 50 ? `{Replies to a post.\n@user${n} replied to the thread\n@user${n + 1} wrote: {quoted} text.\nEnd.}` : `{An abstract for entry ${n}.}`;
      parts.push(
        `@article{e${n},\n  title = {Entry Number ${n}},\n  author = {Doe, Jane and Roe, Rick},\n  journal = {Journal of Threads},\n  year = {${2000 + n}},\n  abstract = ${abstract},\n  keywords = {threads, entry ${n}},\n  doi = {10.5555/e.${n}},\n  url = {https://example.org/e/${n}},\n  pages = {1--${n}}\n}\n`,
      );
    }
    const src = parts.join("\n");
    expect(src.match(/\n@user/gu)).toHaveLength(6);
    const items = await collect(bibtexAdapter(await writeExport("fifty.bib", src)));
    expect(items).toHaveLength(50);
    for (const [k, i] of items.entries()) {
      const n = k + 1;
      expect(title(i)).toBe(`Entry Number ${n}`);
      expect(i.referenceMetadata?.creators).toHaveLength(2);
      expect(i.referenceMetadata?.issued).toBe(String(2000 + n));
      expect(i.referenceMetadata?.container?.variants[0]?.value).toBe("Journal of Threads");
      expect(i.referenceMetadata?.identifiers).toMatchObject({ doi: `10.5555/e.${n}`, url: `https://example.org/e/${n}` });
      expect(i.tags).toEqual(["threads", `entry ${n}`]);
      expect(i.referenceMetadata?.page).toBe(`1–${n}`);
      expect(i.doubts).toBeUndefined();
    }
  });

  describe("R366 c: a line begins an entry only as '@type{key,'", () => {
    const lines = ["@jdoe (2021) wrote back", "@jdoe {at} the meeting"];
    const shapes = (line: string) => ({
      braces: `@article{k,\n  title = {Replies},\n  abstract = {We read.\n${line}\nEnd.},\n  doi = {10.5555/k},\n  year = {2021}\n}\n@book{n, title={Next}}\n`,
      quotes: `@article{k,\n  title = {Replies},\n  abstract = "We read.\n${line}\nEnd.",\n  doi = {10.5555/k},\n  year = {2021}\n}\n@book{n, title={Next}}\n`,
      parens: `@article(k,\n  title = {Replies},\n  abstract = {We read.\n${line}\nEnd.},\n  doi = {10.5555/k},\n  year = {2021}\n)\n@book{n, title={Next}}\n`,
      parensQuoted: `@article(k,\n  title = {Replies},\n  abstract = "We read.\n${line}\nEnd.",\n  doi = {10.5555/k},\n  year = {2021}\n)\n@book{n, title={Next}}\n`,
    });
    for (const line of lines) {
      for (const [shape, src] of Object.entries(shapes(line))) {
        it(`"${line}" in ${shape}: no doubt, no cut, every field, no spurious record`, async () => {
          const es = entries(src);
          expect(es.map((x) => x.key)).toEqual(["k", "n"]);
          expect([...es[0]!.fields.keys()]).toEqual(["title", "doi", "year"]);
          expect(es[0]!.doubt).toBeUndefined();
          const items = await collect(bibtexAdapter(await writeExport("strict.bib", src)));
          expect(items.map(title)).toEqual(["Replies", "Next"]);
          expect(items[0]!.referenceMetadata?.identifiers?.doi).toBe("10.5555/k");
          expect(items[0]!.doubts).toBeUndefined();
        });
      }
    }

    it('"@article { smith2020 ," still begins an entry: it cuts an unclosed entry; @comment{ and @string{x = lines end one too', () => {
      for (const next of ["@article { smith2020 ,\n  title={Smith}}", "@comment{jabref-meta: x}\n@article{smith2020, title={Smith}}", '@string{x = "y"}\n@article{smith2020, title={Smith}}']) {
        const es = entries(`@article{a, title={A}, abstract={never closed\n${next}\n`);
        expect(es.map((x) => x.key)).toEqual(["a", "smith2020"]);
        expect(es[0]!.doubt).toBe(BIB_DOUBTS.cut);
        expect(es[1]!.fields.get("title")).toBe("Smith");
      }
    });
  });

  describe("R366 a: an entry line between an entry's fields ends that entry", () => {
    it("the 50-entry file with one closing brace missing and one extra later gives 50 records; the broken one is cut, with its own fields only", async () => {
      const src = brokenFifty();
      const es = entries(src);
      expect(es.map((x) => x.key)).toEqual(Array.from({ length: 50 }, (_, k) => `e${k + 1}`));
      expect(es[9]!.doubt).toBe(BIB_DOUBTS.cut);
      expect(es.filter((x) => x.doubt).map((x) => x.key)).toEqual(["e10"]);
      const items = await collect(bibtexAdapter(await writeExport("fifty-broken.bib", src)));
      expect(items).toHaveLength(50);
      for (const [k, i] of items.entries()) {
        const n = k + 1;
        expect(title(i)).toBe(`Entry Number ${n}`);
        expect(i.referenceMetadata?.issued).toBe(String(2000 + n));
        expect(i.referenceMetadata?.identifiers?.doi).toBe(`10.5555/e.${n}`);
        expect(i.doubts).toEqual(n === 10 ? [BIB_DOUBTS.cut] : undefined);
      }
    });

    it("missingThenExtra: a, b and c, b's DOI on b (not on a)", () => {
      const src = "@article{a, title={A}, year={2001}\n@article{b, title={B}, doi={10.5555/b}, year={2002}}}\n@article{c, title={C}, year={2003}}\n";
      const es = entries(src);
      expect(es.map((x) => x.key)).toEqual(["a", "b", "c"]);
      expect([...es[0]!.fields.entries()]).toEqual([["title", "A"], ["year", "2001"]]);
      expect(es[0]!.doubt).toBe(BIB_DOUBTS.cut);
      expect(es[1]!.fields.get("doi")).toBe("10.5555/b");
      expect(es[1]!.doubt).toBeUndefined();
      expect(es[2]!.doubt).toBeUndefined();
    });

    it("a citation pasted inside a balanced value (braces or quotes) still keeps its record whole, with the third doubt", () => {
      for (const abstract of ["{As in\n@article{smith2020, title={Pasted}, year={2020}}\nwe find more.}", '"As in\n@article{smith2020, title={Pasted}, year={2020}}\nwe find more."']) {
        const es = entries(`@article{k3,\n  title = {Citing},\n  abstract = ${abstract},\n  doi = {10.5555/k3},\n  year = {2021}\n}\n@book{k4, title={Next Book}}\n`);
        expect(es.map((x) => x.key)).toEqual(["k3", "k4"]);
        expect([...es[0]!.fields.keys()]).toEqual(["title", "doi", "year"]);
        expect(es[0]!.doubt).toBe(BIB_DOUBTS.innerEntry);
        expect(es[1]!.doubt).toBeUndefined();
      }
    });
  });

  describe("R366 d: in an entry delimited by parentheses, a ')' inside a value does not close it", () => {
    it("every field is kept", async () => {
      for (const abstract of ["{We ask 1) why and 2) how.}", '"We ask 1) why and 2) how."']) {
        const src = `@article(a, title={T}, abstract=${abstract}, doi={10.5555/a}, year={2001})\n@book{n, title={Next}}\n`;
        const es = entries(src);
        expect(es.map((x) => x.key)).toEqual(["a", "n"]);
        expect([...es[0]!.fields.entries()]).toEqual([["title", "T"], ["doi", "10.5555/a"], ["year", "2001"]]);
        expect(es[0]!.doubt).toBeUndefined();
        const items = await collect(bibtexAdapter(await writeExport("paren.bib", src)));
        expect(items.map(title)).toEqual(["T", "Next"]);
        expect(items[0]!.doubts).toBeUndefined();
      }
    });
  });

  describe("R366 g, h: what is tracked is bounded, and closed inner openers are forgotten", () => {
    it("a one-entry file with over a million 'a@b{c}' inside a note is read, not refused as too many references", async () => {
      const src = `@article{k, title={T}, note={${"a@b{c} ".repeat(1_100_000)}}, doi={10.5555/k}, year={2020}}\n`;
      const es = entries(src);
      expect(es.map((x) => x.key)).toEqual(["k"]);
      expect(es[0]!.fields.get("doi")).toBe("10.5555/k");
      // Openers by parentheses, which never close, inside a value: not tracked either.
      const paren = entries(`@article{k, title={T}, note={${"x@c(".repeat(2_100_000)}}, doi={10.5555/k}}\n`);
      expect(paren.map((x) => x.key)).toEqual(["k"]);
    });

    it("a file nesting more unclosed entries than any export can hold is refused as too many references (the bound on tracked blocks)", () => {
      const src = "@a{k, t={\n".repeat(5 * MAX_EXPORT_RECORDS + 1);
      expect(() => parseBibtexEntries(src).next()).toThrow(expect.objectContaining({ reason: expect.stringMatching(/too many references/) }));
    });
  });

  describe("R366 e: text after an entry's closing brace", () => {
    it("an unmatched '}' inside a quoted value closes the entry with text after it: the record carries the doubt", async () => {
      const src = '@article{a, title="a } c", doi={10.5555/a}, year={2020}}\n@book{n, title={Next}}\n';
      const es = entries(src);
      expect(es.map((x) => x.key)).toEqual(["a", "n"]);
      expect(es[0]!.doubt).toBe(BIB_DOUBTS.textAfter);
      expect(BIB_DOUBTS.textAfter).toBe("There is text after this BibTeX entry's closing brace that belongs to no entry; some of the entry's fields may be incomplete.");
      expect(es[1]!.doubt).toBeUndefined();
      const items = await collect(bibtexAdapter(await writeExport("after.bib", src)));
      expect(items[0]!.doubts).toEqual([BIB_DOUBTS.textAfter]);
      expect(items[1]!.doubts).toBeUndefined();
    });

    it("% comment lines, blank lines and an extra '}' between entries give none; nor does the sample export", async () => {
      const src = "@article{a, title={A}}\n\n% a comment, with words = {x}\n  % another\n@article{b, title={B}}}\n\n@article{c, title={C}} % trailing\n@article{d, title={D}}";
      const es = entries(src);
      expect(es.map((x) => x.key)).toEqual(["a", "b", "c", "d"]);
      expect(es.map((x) => x.doubt)).toEqual([undefined, undefined, undefined, undefined]);
      const items = await collect(bibtexAdapter(join(exp, "sample.bib")));
      expect(items).toHaveLength(4);
      expect(items.map((i) => i.doubts)).toEqual([undefined, undefined, undefined, undefined]);
    });
  });

  describe("R374 b: free text between entries is not a doubt; the remains of an entry's fields are", () => {
    /** The doubt the scanner gives the first entry of `src` (its "{" is the first one). */
    const scanDoubt = (src: string) => {
      const b = new BibBlocks(src).block(src.indexOf("{"));
      return b.state === "closed" && b.textAfter ? BIB_DOUBTS.textAfter : undefined;
    };
    const NOTES = "@article{a, title={One}, year={2020}}\n\n==== Chapter 2 ====\nSome notes the exporter wrote here.\n\n@book{b, title={Two}, year={2021}}\n";

    it("section headers and notes between entries give no doubt, through both readers", async () => {
      const es = entries(NOTES);
      expect(es.map((x) => x.key)).toEqual(["a", "b"]);
      expect(es.map((x) => x.doubt)).toEqual([undefined, undefined]);
      expect(es[0]!.fields.get("year")).toBe("2020");
      expect(es[1]!.fields.get("year")).toBe("2021");
      const items = await collect(bibtexAdapter(await writeExport("notes.bib", NOTES)));
      expect(items).toHaveLength(2);
      expect(items.map((i) => i.doubts)).toEqual([undefined, undefined]);
    });

    it("a prose line with a comma and an equals sign in the middle is not an assignment", () => {
      const src = "@article{a, title={One}}\nSorted by year, descending. ==== 2020 ====\n@book{b, title={Two}}\n";
      expect(entries(src).map((x) => x.doubt)).toEqual([undefined, undefined]);
      expect(scanDoubt(src)).toBeUndefined();
    });

    it("the remains of an entry closed early are a doubt, through both readers", async () => {
      const src = '@article{a, title="a } c", year=2020}\n@book{n, title={Next}}\n';
      expect(scanDoubt(src)).toBe(BIB_DOUBTS.textAfter);
      expect(entries(src)[0]!.doubt).toBe(BIB_DOUBTS.textAfter);
      const items = await collect(bibtexAdapter(await writeExport("early.bib", src)));
      expect(items[0]!.doubts).toEqual([BIB_DOUBTS.textAfter]);
    });

    it("remains over two lines, remains ending with a comma, and remains ending with a brace after text are doubts", () => {
      expect(scanDoubt('@article{a, title="a } c",\ndoi = {10.1/x}}\n')).toBe(BIB_DOUBTS.textAfter);
      expect(scanDoubt('@article{a, title="a } c",\n')).toBe(BIB_DOUBTS.textAfter);
      expect(scanDoubt('@article{a, title="a } c",')).toBe(BIB_DOUBTS.textAfter);
      expect(scanDoubt("@article{a, title={A}}\nmore text}\n@book{b}")).toBe(BIB_DOUBTS.textAfter);
      expect(scanDoubt("@article{a, title={A}} doi = 10\n")).toBe(BIB_DOUBTS.textAfter);
      expect(scanDoubt('@article{a, title={A}} x = "y"\n')).toBe(BIB_DOUBTS.textAfter);
    });

    it("an extra brace alone, comments, blank lines and a trailing comment give none", () => {
      expect(scanDoubt("@article{a, title={A}}\n}\n@book{b}")).toBeUndefined();
      expect(scanDoubt("@article{a, title={A}}}  \n  }\n")).toBeUndefined();
      expect(scanDoubt("@article{a, title={A}}\n% a comment, with = {braces}\n  % another, = {x}\n@book{b}")).toBeUndefined();
      expect(scanDoubt("@article{a, title={A}}\n\n   \n\n@book{b}")).toBeUndefined();
      expect(scanDoubt("@article{a, title={A}} % note, = {x}\n@book{b}")).toBeUndefined();
      expect(scanDoubt("@article{a, title={A}} % note")).toBeUndefined();
    });

    it("a 2 MB line of prose after an entry is read in well under a second", () => {
      for (const line of ["word ".repeat(400_000), "= ".repeat(1_000_000), "a ".repeat(1_000_000) + "=", "}".repeat(2_000_000), "x}".repeat(1_000_000)]) {
        const src = `@article{a, title={A}}\n${line}\n@book{b}`;
        // This thread's processor time, not elapsed time (FR-1103): the scan is synchronous, and load does not stretch it.
        const spent = threadCpu();
        scanDoubt(src);
        expect(spent()).toBeLessThan(1000);
      }
    });
  });

  describe("R374 c: a block resolved inside another open block is forgotten", () => {
    it("a one-entry text with many closed pasted blocks in its value is one closed entry, not refused, with a small bound", () => {
      const src = `@article{k, note={\n${"@a{p,}\n".repeat(100)}}, year={2020}}\n`;
      const open = src.indexOf("{");
      const r = new BibBlocks(src, 10).block(open);
      expect(r.state).toBe("closed");
      expect(r.end).toBe(src.length - 1);
    });
  });

  it("R366 f: the doubts of an unclosed entry say that its fields may also hold text from what followed it", () => {
    expect(BIB_DOUBTS.cut).toBe('The BibTeX entry was not closed, so it was cut at a line beginning with "@"; its fields may be incomplete or hold text from what followed it.');
    expect(BIB_DOUBTS.eof).toBe("The BibTeX entry was not closed before the end of the file; its fields may be incomplete or hold text from what followed it.");
  });

  // A generous bound (R366 h): quadratic work on these 1 MB files takes minutes. It was chosen for elapsed time, of which a
  // loaded machine needs a few seconds at most; it is kept and is now this thread's processor time (FR-1103, `timed`).
  it("stays linear with many '@' lines, pasted entries and unclosed entries (1 MB each, < 5 s)", async () => {
    const LIMIT = 5000;
    const inside = await writeExport("lin1.bib", `@article{k, title={T}, abstract={${"\n@someuser replied".repeat(MB / 18)}}, doi={10.5555/x}}`);
    expect(await timed(() => collect(bibtexAdapter(inside)))).toBeLessThan(LIMIT);
    const pasted = await writeExport("lin2.bib", `@article{k, title={T}, abstract={${"\n@article{p, title={x}}".repeat(MB / 23)}}, doi={10.5555/x}}`);
    expect(await timed(() => collect(bibtexAdapter(pasted)))).toBeLessThan(LIMIT);
    const unclosed = await writeExport("lin3.bib", "@article{k, title={T}, abstract={x\n@someuser\n".repeat(MB / 44));
    expect(await timed(() => collect(bibtexAdapter(unclosed)))).toBeLessThan(LIMIT);
    // Unclosed entries nested in each other's values, and one unclosed entry around many closed ones (each read on its own).
    const nested = await writeExport("lin4.bib", "@a{k, t={\n".repeat(MB / 10));
    expect(await timed(() => collect(bibtexAdapter(nested)))).toBeLessThan(LIMIT);
    const around = await writeExport("lin5.bib", `@article{k, title={x\n${"@misc{m, title={M}}\n".repeat(MB / 20)}`);
    expect(await timed(() => collect(bibtexAdapter(around)))).toBeLessThan(LIMIT);
  });
});

describe("FR-A21 (R392): a reference file and a Calibre library tell their totals", () => {
  async function scanWithTotal(a: ImportSourceAdapter): Promise<{ items: ScanItem[]; told: Array<{ n: number; after: number }> }> {
    const items: ScanItem[] = [];
    const told: Array<{ n: number; after: number }> = [];
    for await (const i of a.scan(new AbortController().signal, { ...ctx, total: (n) => told.push({ n, after: items.length }) })) items.push(i);
    return { items, told };
  }

  it("BibTeX, RIS, CSL-JSON and Zotero RDF: the records, told once the file is read, before the first item", async () => {
    for (const a of [bibtexAdapter(join(exp, "sample.bib")), risAdapter(join(exp, "sample.ris")), cslJsonAdapter(join(exp, "sample.json")), zoteroRdfAdapter(join(exp, "sample.rdf"))]) {
      const { items, told } = await scanWithTotal(a);
      expect(items.length).toBeGreaterThan(0);
      expect(told).toEqual([{ n: items.length, after: 0 }]);
    }
  });

  it("an empty record the scan passes by lowers the total to the items it yields", async () => {
    const text = `${await readFile(join(exp, "sample.json"), "utf8")}`.replace(/^\s*\[/u, '[{"id": "empty", "type": "book"},');
    const { items, told } = await scanWithTotal(cslJsonAdapter(await writeExport("with-empty.json", text)));
    expect(told[0]).toEqual({ n: items.length + 1, after: 0 });
    expect(told.at(-1)!.n).toBe(items.length);
  });

  it("Calibre: the books, told before the first", async () => {
    const calibre = buildCalibreLibrary(join(tmp, "Calibre Library"), { pdf: pdfs["files/okafor2024feeding.pdf"]!, epub: pdfs["files/adebayo-notes.pdf"]! });
    const { items, told } = await scanWithTotal(calibreAdapter(calibre.dir));
    expect(items).toHaveLength(6);
    expect(told[0]).toEqual({ n: 6, after: 0 });
    expect(told.at(-1)!.n).toBe(6);
  });
});
