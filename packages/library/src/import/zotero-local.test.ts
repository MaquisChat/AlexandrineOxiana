import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newId, type Annotation, type AuditEvent, type Project, type SourceFile } from "@ao/core";
import { buildCameraTiff, buildPdf, buildZip } from "../../../../tests/fixtures/generate.mjs";
import { NOTE_HTML, buildZoteroFixture } from "../../tests/fixtures/zotero/build-fixture.mjs";
import { recordFields, zoteroCreator } from "./zotero-common.js";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { shutdownExtractors } from "../extract/index.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { rebuildIndex } from "../index/rebuild.js";
import { search } from "../index/search.js";
import { createLibrary, type Library } from "../library.js";
import { HttpClient } from "../lookup/index.js";
import type { Repo } from "../repo/repo.js";
import { importChange, projectCollectionsAndTags, projectWarnings } from "../repo/repo.js";
import { encryptBytes } from "../repo/io.js";
import { ImmutableProvenanceError } from "../repo/errors.js";
import { annotationHash, applyMerge } from "./bulk/merge.js";
import { readJournal } from "./bulk/batch.js";
import { openTestRepo, seams } from "../repo/testing.js";
import { adapterFor, createBulkImport, type ImportSourceAdapter, type ScanContext, type ScanItem } from "./bulk/index.js";
import type { ScanAnnotation } from "./bulk/scan.js";
import { OUTSIDE_NOTE } from "./bulk/outside.js";
import { ENGINE_FILE_NOTES } from "./bulk/run.js";
import { LOCATION_REASON } from "./common.js";
import { ExifTool } from "exiftool-vendored";
import { existsSync } from "node:fs";
import { ProxyQueue } from "./proxies.js";
import { proxyStub } from "./proxy-testing.js";
import { WorkerClient } from "../worker-client.js";
import { stubWorker } from "../worker-testing.js";
import { ownTempPlace, type OwnTempPlace } from "../working-copies-testing.js";
import { FILE_NOTES, bibtexAdapter } from "./refman.js";
import { IMAGE_PLACEHOLDER, MAX_NOTE_CHARS, encodeHref, noteToMarkdown } from "./note-html.js";
import { planAnnotations } from "./bulk/update.js";
import { writeCraftedJournal } from "../../tests/fixtures/sqlite/crafted-journal.mjs";
import { RDF_REASONS } from "./zotero-rdf.js";
import { ZOTERO_NOTES, ZOTERO_REASONS, zoteroAnnotation, zoteroCopyReason, zoteroLocalAdapter } from "./zotero-local.js";

const FAST = 2 ** 10;
const DELETED_UNREADABLE = /record of sources deleted here could not be read/u;

let tmp: string;
let dataDir: string;
let linkedDir: string;
let work: string;
let ctx: ScanContext;
let fx: ReturnType<typeof buildZoteroFixture>;

const sha = async (p: string) => createHash("sha256").update(await readFile(p)).digest("hex");
const title = (i: ScanItem | undefined) => i?.referenceMetadata?.title?.variants[0]?.value;
const byKey = (items: ScanItem[], k: string) => items.find((i) => i.key === `zotero:${k}`);

async function collect(a: ImportSourceAdapter, c: ScanContext | undefined = ctx): Promise<ScanItem[]> {
  const out: ScanItem[] = [];
  for await (const i of a.scan(new AbortController().signal, c)) out.push(i);
  return out;
}

/** Changes the fixture's own zotero.sqlite the way Zotero would (as the user's program, not the importer). */
function zoteroEdit(fn: (db: Database.Database) => void): void {
  const db = new Database(fx.db);
  try {
    fn(db);
  } finally {
    db.close();
  }
}

function setTitle(db: Database.Database, itemId: number, value: string): void {
  const v = (db.prepare("SELECT max(valueID) AS m FROM itemDataValues").get() as { m: number }).m + 1;
  db.prepare("INSERT INTO itemDataValues (valueID, value) VALUES (?, ?)").run(v, value);
  db.prepare("UPDATE itemData SET valueID = ? WHERE itemID = ? AND fieldID = (SELECT fieldID FROM fields WHERE fieldName = 'title')").run(v, itemId);
}

/** The test's own temporary place: its helper jobs' working copies lie there (decision 38 b). */
let temp: OwnTempPlace;
/** The fixture with its further items (FR-1022) takes the place of the plain one. */
async function withMore(): Promise<void> {
  const files = { pdf: await readFile(fx.storagePdf), linkedPdf: await readFile(fx.linkedPdf), linkedDir };
  dataDir = join(tmp, "Zotero with more");
  fx = buildZoteroFixture(dataDir, { ...files, more: { pdf: await buildPdf({ extra: "a crowded street" }) } });
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-zotero-"));
  temp = ownTempPlace(tmp);
  dataDir = join(tmp, "Zotero");
  linkedDir = join(tmp, "Elsewhere");
  fx = buildZoteroFixture(dataDir, {
    pdf: await buildPdf({ extra: "okafor zotero" }),
    linkedPdf: await buildPdf({ extra: "adebayo linked" }),
    trashedPdf: await buildPdf({ extra: "trashed" }),
    linkedDir,
  });
  work = join(tmp, "Lib", ".tmp", "batch-test");
  ctx = {
    workDir: async () => {
      await mkdir(work, { recursive: true, mode: 0o700 });
      return work;
    },
  };
});

afterEach(async () => {
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});

afterAll(async () => {
  await shutdownExtractors();
});

describe("noteToMarkdown", () => {
  it("drops scripts, styles, iframes and event handlers; keeps links as text and URL; images become a placeholder", () => {
    const md = noteToMarkdown(NOTE_HTML);
    expect(md).toContain("# Reading notes");
    expect(md).toContain("Markets are **central**.");
    expect(md).toContain("the dataset (https://example.org/lagos)");
    expect(md).toContain(IMAGE_PLACEHOLDER);
    expect(md).toMatch(/- one\n- two/);
    for (const bad of ["alert", "script", "onclick", "javascript", "evil.example", "color:red", "data:image", "IMGKEY01", "<"]) expect(md).not.toContain(bad);
    expect(md).toContain("this."); // the javascript: link's text stays, without its URL
  });

  it("no script survives however it is written", () => {
    const inputs = [
      "<SCRIPT>alert(1)</SCRIPT>ok",
      "<script type=x>alert(1)</script >ok",
      "<scr<script>ipt>alert(1)</script>ok",
      '<svg><script>alert(1)</script></svg>ok',
      '<a href=" javascript:alert(1)">ok</a>',
      '<a href="JaVaScRiPt:alert(1)">ok</a>',
      '<a href="java&#115;cript:alert(1)">ok</a>',
      '<img src=x onerror="alert(1)">ok',
      "<p style=\"background:url(javascript:alert(1))\">ok</p>",
      "<!--<script>alert(1)</script>-->ok",
      "<math><mi xlink:href=\"javascript:alert(1)\">x</mi></math>ok",
      "<iframe srcdoc=\"<script>alert(1)</script>\"></iframe>ok",
      "<object data=\"javascript:alert(1)\"></object>ok",
      "ok<script>alert(1)", // unterminated
      "&lt;script&gt;alert(1)&lt;/script&gt;ok", // text that reads as a tag once decoded
      "&#60;img src=x onerror=alert(1)&#62;ok",
    ];
    for (const html of inputs) {
      const md = noteToMarkdown(html);
      // No tag a Markdown renderer could pass through (every "<" escaped), no script URL.
      expect(md, html).not.toMatch(/(?:^|[^\\])</u);
      expect(md, html).not.toMatch(/javascript:/iu);
      expect(md, html).toMatch(/ok/u);
    }
    // Elements that are dropped take their content with them.
    for (const html of inputs.slice(0, 4)) expect(noteToMarkdown(html), html).not.toMatch(/alert\(1\)(?!ok)|<script/iu);
  });

  it("caps a note at 1 MB", () => {
    const md = noteToMarkdown(`<p>${"word ".repeat(400_000)}</p>`);
    expect(md.length).toBeLessThanOrEqual(MAX_NOTE_CHARS);
    expect(md.endsWith("(note truncated)")).toBe(true);
  });

  it("runs in linear time on adversarial nesting", { timeout: 60_000 }, () => {
    const shapes = [
      (n: number) => "<div>".repeat(n) + "x" + "</div>".repeat(n),
      (n: number) => "<b><i>x".repeat(n),
      (n: number) => '<a href="http://x">y'.repeat(n),
      (n: number) => "<p>hello world</p>".repeat(n),
      (n: number) => "<ol>" + "<li>item".repeat(n) + "</ol>",
      (n: number) => "  ".repeat(n * 4) + "x",
      (n: number) => "<ul><li>".repeat(n) + "x",
    ];
    // Best of three runs (other test files run alongside and can stall one run).
    const time = (s: string) => {
      let best = Infinity;
      for (let k = 0; k < 3; k++) {
        const t = performance.now();
        noteToMarkdown(s);
        best = Math.min(best, performance.now() - t);
      }
      return best;
    };
    for (const shape of shapes) {
      time(shape(2_000)); // warm up
      const small = Math.max(time(shape(8_000)), 5);
      const large = time(shape(32_000));
      // 4x the input: well under the 16x a quadratic conversion would take.
      expect(large, shape(2).slice(0, 40)).toBeLessThan(small * 9 + 50);
      expect(large).toBeLessThan(5_000);
    }
  });
});

describe("zoteroAnnotation", () => {
  const row = (type: number, position: string, extra: Record<string, unknown> = {}) => ({
    key: "ANNOX001",
    type,
    authorName: "",
    text: "t",
    comment: "c",
    color: "#ffd400",
    pageLabel: "2",
    position,
    dateAdded: "2024-05-03 09:00:00",
    ...extra,
  });
  it("maps highlight, underline, note, image and ink to annotations with PDF anchors (page = pageIndex + 1)", () => {
    const rects = JSON.stringify({ pageIndex: 4, rects: [[10, 20, 30, 50]] });
    expect(zoteroAnnotation(row(1, rects), "/f.pdf")).toMatchObject({ kind: "highlight", quote: "t", body: "c", anchor: { kind: "pdf", page: 5, rects: [{ x: 10, y: 20, w: 20, h: 30 }] }, file: "/f.pdf" });
    expect(zoteroAnnotation(row(5, rects), "/f.pdf")).toMatchObject({ kind: "underline", anchor: { page: 5 } });
    expect(zoteroAnnotation(row(2, rects), "/f.pdf")).toMatchObject({ kind: "note", body: "c" });
    expect(zoteroAnnotation(row(3, rects), "/f.pdf")).toMatchObject({ kind: "image", anchor: { page: 5 } });
    const ink = zoteroAnnotation(row(4, JSON.stringify({ pageIndex: 0, width: 2, paths: [[1, 2, 5, 9, 3, 4]] })), "/f.pdf");
    expect(ink).toMatchObject({ kind: "ink", anchor: { kind: "pdf", page: 1, rects: [{ x: 1, y: 2, w: 4, h: 7 }] } });
    expect(zoteroAnnotation(row(1, rects), "/f.pdf")?.createdAt).toBe("2024-05-03T09:00:00.000Z");
  });

  it("carries a well-formed sort index and drops a malformed one silently", () => {
    const rects = JSON.stringify({ pageIndex: 4, rects: [[10, 20, 30, 50]] });
    expect(zoteroAnnotation(row(1, rects, { sortIndex: "00004|000120|00300" }), "/f.pdf")?.anchor).toMatchObject({ kind: "pdf", sortIndex: "00004|000120|00300" });
    for (const bad of ["4|1|3", "00004|000120", "x".repeat(40), "", null, undefined]) {
      const a = zoteroAnnotation(row(1, rects, { sortIndex: bad }), "/f.pdf");
      expect(a?.anchor, String(bad)).toMatchObject({ kind: "pdf", page: 5 });
      expect(a?.anchor).not.toHaveProperty("sortIndex");
    }
  });

  it("FR-1125: an EPUB highlight carries its own form of the sort index; another form is dropped silently", () => {
    const cfi = "epubcfi(/6/8!/4/2,/1:0,/1:12)";
    const place = JSON.stringify({ type: "FragmentSelector", conformsTo: "http://www.idpf.org/epub/linking/cfi/epub-cfi.html", value: cfi });
    expect(zoteroAnnotation(row(1, place, { sortIndex: "00003|00000120" }), "/b.epub")?.anchor).toEqual({ kind: "epub-cfi", cfi, sortIndex: "00003|00000120" });
    for (const bad of ["00004|000120|00300", "3|120", "00003|0000120", "00003|000000120", "00003|00000120 ", "x".repeat(40), "", null, undefined]) {
      expect(zoteroAnnotation(row(1, place, { sortIndex: bad }), "/b.epub")?.anchor, String(bad)).toEqual({ kind: "epub-cfi", cfi });
    }
    // The EPUB form on a place in a PDF is no index of that page.
    const rects = JSON.stringify({ pageIndex: 4, rects: [[10, 20, 30, 50]] });
    const onPdf = zoteroAnnotation(row(1, rects, { sortIndex: "00003|00000120" }), "/f.pdf")?.anchor;
    expect(onPdf).toMatchObject({ kind: "pdf", page: 5 });
    expect(onPdf).not.toHaveProperty("sortIndex");
  });

  describe("a comment (FR-1022)", () => {
    const rects = JSON.stringify({ pageIndex: 4, rects: [[10, 20, 30, 50]] });
    const of = (comment: string, type = 1) => zoteroAnnotation(row(type, rects, { comment, text: type === 6 ? "" : "t" }), "/f.pdf")!;

    it("keeps its lines", () => {
      expect(of("one\ntwo\n\nthree").body).toBe("one\ntwo\n\nthree");
      expect(of("one\r\ntwo\rthree").body).toBe("one\ntwo\nthree");
      expect(of("\n  one  \n\ttwo   words\u0007 \n\n").body).toBe("one\ntwo words"); // each line cleaned as the whole was
      // The quote stays one line, and as it is.
      expect(zoteroAnnotation(row(1, rects, { text: "one\ntwo <b>three</b>" }), "/f.pdf")!.quote).toBe("one two <b>three</b>");
    });

    it("does not show Zotero's four marks as text", () => {
      expect(of("<b>one</b> and <I>two</I>, H<sub>2</sub>O, the 10<sup>th</sup>").body).toBe("one and two, H2O, the 10th");
      expect(of("<b>one <i>two</i> three</b> four").body).toBe("one two three four");
      expect(of("<b>one\ntwo</b>\nthree").body).toBe("one\ntwo\nthree"); // as the reader's own toolbar stores two bold lines
      expect(of("<b></b>")).not.toHaveProperty("body");
    });

    it("keeps what somebody typed as it was typed: Zotero stores it so, and undoes nothing but its marks", () => {
      for (const typed of ["a < b && b > c", "&lt;b&gt; &amp; &nbsp;", "<em>one</em> <br> <b >two</b >", "a <b> alone", "alone </i> too", "</b>one<b>"]) expect(of(typed).body, typed).toBe(typed);
      // As the reader pairs them: a mark with the first end of its name after it, inside the run it stands in.
      expect(of("<b>one <b>two</b> three</b>").body).toBe("one <b>two three</b>");
      expect(of("<b>one <i>two</b> three</i>").body).toBe("one <i>two three</i>");
      expect(of("the tag <b> starts\nand <b>this</b> is bold").body).toBe("the tag <b> starts\nand this is bold"); // line by line, as it is shown
      // Words typed on the page itself (type 6) have no marks in Zotero, but they have lines.
      expect(of("<b>one</b>\ntwo", 6).body).toBe("<b>one</b>\ntwo");
    });

    it("reads 64 KB of marks in one pass", () => {
      for (const unit of ["<b>", "</b>", "<b>x</b>", "<b><i><sub><sup>", "<b><i>x</b>", "<b>\n"]) {
        const comment = unit.repeat(Math.floor(65_536 / unit.length));
        const t = performance.now();
        of(comment);
        expect(performance.now() - t, unit).toBeLessThan(1_000);
      }
    });

    it("says what an earlier import made of it, where that was something else", () => {
      expect(of("one\n<b>two</b>").formerBody).toBe("one <b>two</b>");
      expect(of("one two")).not.toHaveProperty("formerBody");
      expect(of("one\ntwo", 6).formerBody).toBe("one two");
    });
  });

  it("reads the position defensively: bad JSON, huge or odd values give an annotation without an anchor", () => {
    for (const p of ["{", "[]", "null", JSON.stringify({ pageIndex: -1, rects: [[1, 2, 3, 4]] }), JSON.stringify({ pageIndex: 1e12, rects: [[1, 2, 3, 4]] }), JSON.stringify({ pageIndex: 0, rects: [["a", 2, 3, 4]] }), JSON.stringify({ pageIndex: 0, rects: [] }), "x".repeat(70_000), JSON.stringify({ pageIndex: 0, rects: Array.from({ length: 5000 }, () => [1, 2, 3, 4]) })]) {
      const a = zoteroAnnotation(row(1, p), "/f.pdf");
      expect(a?.kind).toBe("highlight");
      expect(a?.anchor, p.slice(0, 30)).toBeUndefined();
    }
    expect(zoteroAnnotation(row(99, "{}"), "/f.pdf")).toBeUndefined(); // unknown kinds are skipped
  });
});

describe("zoteroLocalAdapter scan", () => {
  it("yields the user library's items (trash, deleted parents and other libraries skipped) with metadata, keys, files, notes and annotations", async () => {
    const before = { db: await sha(fx.db), bbt: await sha(fx.bbtDb!) };
    const adapter = zoteroLocalAdapter(dataDir);
    expect(adapter.kind).toBe("zotero-local");
    expect(adapter.roots).toEqual([join(dataDir, "storage")]);
    const items = await collect(adapter);
    expect(items.map((i) => i.key).sort()).toEqual(["zotero:AAAA1111", "zotero:BBBB2222", "zotero:CCCC3333", "zotero:DDDD4444", "zotero:EEEE5555"]);
    expect(items.every((i) => !i.unreadable)).toBe(true);

    const a = byKey(items, "AAAA1111")!;
    expect(title(a)).toBe("Feeding the City: Informal Markets in Lagos");
    expect(a.referenceMetadata).toMatchObject({
      type: "article-journal",
      issued: "2024-03",
      creators: [
        { family: "Okafor", given: "Ngozi", role: "author" },
        { family: "Müller", given: "Jan", role: "author" },
      ],
      identifiers: { doi: "10.5555/ao.urban.2024.017" },
      citationKey: "okaforFeedingCity2024", // Better BibTeX
    });
    expect(a.referenceMetadata?.container?.variants[0]?.value).toBe("Journal of Urban Studies");
    expect(a.referenceSource).toMatchObject({ kind: "zotero" });
    expect(a.folderPath).toEqual(["Urban", "Food"]);
    expect(a.tags?.sort()).toEqual(["Lagos", "food systems"]);
    expect(a.tagColors).toEqual({ "food systems": "#FF6666" });
    expect(a.externalKeys).toMatchObject({
      zoteroKey: "AAAA1111",
      zoteroVersion: "5",
      libraryId: "1",
      related: "BBBB2222",
      zoteroDateAdded: "2024-05-01T10:00:00.000Z",
      zoteroDateModified: "2024-05-02T11:00:00.000Z",
      citekey: "okaforFeedingCity2024",
    });
    expect(a.version?.id).toBe("1/AAAA1111");
    expect(a.files.map((f) => f.path)).toEqual([fx.storagePdf]); // the trashed attachment is left out
    const anns = a.annotations ?? [];
    const hl = anns.find((x) => x.key === "zotero:ANNO0001")!;
    expect(hl).toMatchObject({ kind: "highlight", quote: "informal markets", body: "key claim", file: fx.storagePdf, anchor: { kind: "pdf", page: 1, rects: [{ x: 100.5, y: 200, w: 199.5, h: 15.25 }] } });
    expect(anns.find((x) => x.key === "zotero:ANNO0002")).toMatchObject({ kind: "note", body: "check the numbers", anchor: { page: 3 } });
    const note = anns.find((x) => x.key === "zotero:NOTE0001")!;
    expect(note.kind).toBe("note");
    expect(note.anchor).toBeUndefined();
    expect(note.body).toContain("the dataset (https://example.org/lagos)");
    expect(note.body).not.toMatch(/alert|script/u);

    const b = byKey(items, "BBBB2222")!;
    expect(b.referenceMetadata).toMatchObject({ type: "book", citationKey: "adebayo2019markets", publisher: "MIT Press", identifiers: { isbn: ["9780262033848"] } });
    // R87: bibliographic detail from Zotero's own fields.
    expect(a.referenceMetadata).toMatchObject({ volume: "61", issue: "4", page: "777-799" });
    expect(b.referenceMetadata).toMatchObject({ edition: "2", publisherPlace: "Cambridge, MA", collectionTitle: "Urban Histories", collectionNumber: "12", numberOfPages: "312" });
    expect(b.folderPath).toEqual(["Urban"]);
    expect(b.files).toEqual([expect.objectContaining({ path: fx.linkedPdf, link: true })]);

    const c = byKey(items, "CCCC3333")!;
    expect(c.referenceMetadata?.creators).toEqual([{ literal: "World Health Organization", role: "author" }]);
    expect(c.referenceMetadata?.type).toBe("report");
    expect(c.referenceMetadata?.issued).toBe("2021-06-15");
    expect(c.referenceMetadata?.citationKey).toBeUndefined(); // generated when stored
    const d = byKey(items, "DDDD4444")!;
    expect(d.referenceMetadata?.type).toBe("chapter");
    expect(d.referenceMetadata?.creators).toEqual([
      { family: "Doe", given: "Jane", role: "author" },
      { family: "Roe", given: "Rita", role: "editor" },
    ]);
    expect(d.referenceMetadata?.container?.variants[0]?.value).toBe("Urban Informality");

    // Opened only as a copy: the originals are byte-identical and the copy is gone.
    expect(await sha(fx.db)).toBe(before.db);
    expect(await sha(fx.bbtDb!)).toBe(before.bbt);
    expect(await readdir(work)).toEqual([]);
    // Stable keys; resume finds the adapter.
    expect((await collect(zoteroLocalAdapter(dataDir))).map((i) => i.key)).toEqual(items.map((i) => i.key));
    expect(adapterFor("zotero-local", dataDir)?.kind).toBe("zotero-local");
  });

  it("the fixture's highlight keeps sort index 00000|000100|00200", async () => {
    const items = await collect(zoteroLocalAdapter(dataDir));
    const anns = byKey(items, "AAAA1111")!.annotations ?? [];
    expect(anns.find((x) => x.key === "zotero:ANNO0001")?.anchor).toEqual({ kind: "pdf", page: 1, rects: [{ x: 100.5, y: 200, w: 199.5, h: 15.25 }], sortIndex: "00000|000100|00200" });
    expect(anns.find((x) => x.key === "zotero:ANNO0002")?.anchor).toMatchObject({ page: 3, sortIndex: "00002|000050|00060" });
  });

  it("without Better BibTeX, a Citation Key line in Extra still wins; another library can be chosen", async () => {
    await rm(fx.bbtDb!);
    const items = await collect(zoteroLocalAdapter(dataDir));
    expect(byKey(items, "AAAA1111")!.referenceMetadata?.citationKey).toBeUndefined();
    expect(byKey(items, "BBBB2222")!.referenceMetadata?.citationKey).toBe("adebayo2019markets");
    const group = await collect(zoteroLocalAdapter(dataDir, { libraryId: 2 }));
    expect(group.map((i) => i.key)).toEqual(["zotero:GGGG7777"]);
  });

  it("reads a consistent copy while Zotero is running (database and its -wal copied together)", async () => {
    // Zotero keeps a connection open; a change sits in the -wal, not yet in zotero.sqlite.
    const live = new Database(fx.db);
    try {
      live.pragma("journal_mode = WAL");
      live.pragma("wal_autocheckpoint = 0");
      setTitle(live, 3, "Water Access, Revised");
      const wal = `${fx.db}-wal`;
      expect((await stat(wal)).size).toBeGreaterThan(0);
      const before = { db: await sha(fx.db), wal: await sha(wal) };
      const items = await collect(zoteroLocalAdapter(dataDir));
      expect(title(byKey(items, "CCCC3333"))).toBe("Water Access, Revised");
      expect(await sha(fx.db)).toBe(before.db);
      expect(await sha(wal)).toBe(before.wal);
      expect(await readdir(work)).toEqual([]);
    } finally {
      live.close();
    }
  });

  it("refuses a database whose required tables are views or have generated columns", async () => {
    zoteroEdit((db) => {
      db.exec("ALTER TABLE items RENAME TO items_real; CREATE VIEW items AS SELECT * FROM items_real");
    });
    let items = await collect(zoteroLocalAdapter(dataDir));
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toBe(ZOTERO_REASONS.unreadable);

    await rm(dataDir, { recursive: true, force: true });
    fx = buildZoteroFixture(dataDir, { pdf: await buildPdf({ extra: "a" }), linkedPdf: await buildPdf({ extra: "b" }), linkedDir });
    zoteroEdit((db) => {
      db.exec(
        "ALTER TABLE itemDataValues RENAME TO v_old; CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, raw, value TEXT GENERATED ALWAYS AS (printf('%.*c', 100000000, 'x')) VIRTUAL)",
      );
    });
    items = await collect(zoteroLocalAdapter(dataDir));
    expect(items).toHaveLength(1);
    expect(items[0]!.unreadable).toBe(ZOTERO_REASONS.unreadable);
    expect(await readdir(work)).toEqual([]);
  });

  it("refuses a data folder whose databases are over the size cap", async () => {
    const items = await collect(zoteroLocalAdapter(dataDir, { maxCopyBytes: 1024 }));
    expect(items).toEqual([expect.objectContaining({ unreadable: ZOTERO_REASONS.tooLarge })]);
    expect(await readdir(work)).toEqual([]);
  });

  it("a folder without zotero.sqlite is one unreadable item", async () => {
    const items = await collect(zoteroLocalAdapter(join(tmp, "nowhere")));
    expect(items).toEqual([expect.objectContaining({ unreadable: ZOTERO_REASONS.unreadable })]);
  });
});

describe("R75: adapter review round 1", () => {
  it("I1: a torn copy is never read: the hot -journal is copied and rolled back (exclusive locking, spilled cache)", async () => {
    zoteroEdit((db) => {
      const ins = db.prepare("INSERT INTO itemDataValues (valueID, value) VALUES (?, ?)");
      db.transaction(() => {
        for (let i = 0; i < 5000; i++) ins.run(1000 + i, `filler value ${i} ${"x".repeat(200)}`);
      })();
    });
    const live = new Database(fx.db);
    try {
      live.pragma("locking_mode = EXCLUSIVE");
      live.pragma("cache_size = 10");
      live.exec("BEGIN");
      live.prepare("UPDATE itemDataValues SET value = value || ' TORN'").run(); // spills pages into zotero.sqlite
      expect((await stat(`${fx.db}-journal`)).size).toBeGreaterThan(0);
      const before = { db: await sha(fx.db), journal: await sha(`${fx.db}-journal`) };
      const items = await collect(zoteroLocalAdapter(dataDir));
      expect(items.every((i) => !i.unreadable)).toBe(true);
      expect(items.map(title).sort()).toEqual(["Feeding the City: Informal Markets in Lagos", "Markets and Memory", "Street Food and the State", "Street Vendors in Accra", "Water Access in Peri-Urban Areas"]);
      expect(JSON.stringify(items)).not.toContain("TORN");
      expect(await sha(fx.db)).toBe(before.db);
      expect(await sha(`${fx.db}-journal`)).toBe(before.journal);
      expect(await readdir(work)).toEqual([]);
    } finally {
      live.exec("ROLLBACK");
      live.close();
    }
  });

  it("I2: a virtual table is refused promptly whatever its SQL looks like", async () => {
    zoteroEdit((db) => db.exec("ALTER TABLE items RENAME TO items_real; CREATE /**/ VIRTUAL TABLE items USING fts5(key)"));
    const t = performance.now();
    const items = await collect(zoteroLocalAdapter(dataDir));
    expect(performance.now() - t).toBeLessThan(5_000);
    expect(items).toEqual([expect.objectContaining({ unreadable: ZOTERO_REASONS.unreadable })]);
  });

  it("I3: note link URLs cannot inject Markdown links or images", () => {
    const inputs = [
      '<a href="https://example.org/a)[x](javascript:alert(1))">t</a>',
      '<a href="https://example.org/b ![i](https://evil.example/p.png)">t</a>',
      '<a href="https://example.org/c*_<x>`!">t</a>',
    ];
    for (const html of inputs) {
      const md = noteToMarkdown(html);
      expect(md, html).not.toMatch(/\]\(|!\[/u);
      expect(md, html).toMatch(/^t \(https:\/\/example\.org\/[^\s()[\]<>*_!`]+\)$/u);
    }
    expect(noteToMarkdown(inputs[0]!)).toBe("t (https://example.org/a%29%5Bx%5D%28javascript:alert%281%29%29)");
  });

  it("links nested deeper than the kept depth keep their URL", () => {
    const md = noteToMarkdown("<div>".repeat(40) + '<a href="https://deep.example/x">deep</a> after');
    expect(md).toContain("deep (https://deep.example/x)");
    expect(md).toContain("after");
  });

  it("1 MB floods of '<', nested lists and table cells convert in under 2 s", { timeout: 60_000 }, () => {
    const MB1 = 1024 * 1024;
    for (const unit of ["<", "<ul><li>", "<td>x", "<tr><td>", "<li>", "<li>x", "<ul><li>x", "<p>x", "<b>x</b> "]) {
      const n = Math.floor(MB1 / unit.length);
      const html = unit.repeat(n);
      noteToMarkdown(html.slice(0, 10_000)); // warm up
      const t = performance.now();
      const md = noteToMarkdown(html);
      expect(performance.now() - t, unit).toBeLessThan(2_000);
      // Past the element cap the tags go but every bit of text stays.
      if (unit.includes("x")) expect(md.split("x").length - 1, unit).toBe(n);
    }
  });

  it("integer columns holding text are not trusted; an undated '0000' date falls back to its text", async () => {
    zoteroEdit((db) => {
      db.prepare("UPDATE items SET version = 'not a number' WHERE itemID = 2").run();
      const v = (db.prepare("SELECT max(valueID) AS m FROM itemDataValues").get() as { m: number }).m + 1;
      db.prepare("INSERT INTO itemDataValues (valueID, value) VALUES (?, '0000-00-00 Spring 2020')").run(v);
      db.prepare("UPDATE itemData SET valueID = ? WHERE itemID = 3 AND fieldID = (SELECT fieldID FROM fields WHERE fieldName = 'date')").run(v);
    });
    const items = await collect(zoteroLocalAdapter(dataDir));
    expect(byKey(items, "BBBB2222")!.externalKeys?.zoteroVersion).toBe("0");
    expect(byKey(items, "CCCC3333")!.referenceMetadata?.issued).toBe("2020");
  });

  it("citation keys: Zotero's own field, then BBT, then Extra (Citation Key or legacy bibtex:), else none", async () => {
    zoteroEdit((db) => {
      const own = (db.prepare("SELECT fieldID AS id FROM fields WHERE fieldName = 'citationKey'").get() as { id: number }).id;
      db.prepare("INSERT INTO itemDataValues (valueID, value) VALUES (900, 'whoWater2021'), (901, 'okaforNative'), (902, 'Citation Key: extraLoses'), (903, 'bibtex: doeVendors2020')").run();
      db.prepare("INSERT INTO itemData (itemID, fieldID, valueID) VALUES (3, ?, 900), (1, ?, 901)").run(own, own);
      db.prepare("INSERT INTO itemData (itemID, fieldID, valueID) VALUES (3, (SELECT fieldID FROM fields WHERE fieldName = 'extra'), 902), (5, (SELECT fieldID FROM fields WHERE fieldName = 'extra'), 903)").run();
    });
    const items = await collect(zoteroLocalAdapter(dataDir));
    expect(byKey(items, "AAAA1111")!.referenceMetadata?.citationKey).toBe("okaforNative"); // native field over BBT (FR-1022)
    expect(byKey(items, "CCCC3333")!.referenceMetadata?.citationKey).toBe("whoWater2021"); // native field over Extra
    expect(byKey(items, "EEEE5555")!.referenceMetadata?.citationKey).toBe("doeVendors2020"); // legacy bibtex: line
    expect(byKey(items, "DDDD4444")!.referenceMetadata?.citationKey).toBeUndefined();
  });

  it("a legacy (Loki) Better BibTeX store gives the scan note; a changed BBT key changes the version token", async () => {
    const notes: string[] = [];
    const before = await collect(zoteroLocalAdapter(dataDir));
    const b = new Database(fx.bbtDb!);
    b.prepare("UPDATE citationkey SET citationKey = 'okafor2024new' WHERE itemKey = 'AAAA1111'").run();
    b.close();
    const after = await collect(zoteroLocalAdapter(dataDir));
    expect(byKey(after, "AAAA1111")!.version!.version).not.toBe(byKey(before, "AAAA1111")!.version!.version);
    expect(byKey(after, "BBBB2222")!.version!.version).toBe(byKey(before, "BBBB2222")!.version!.version);
    await rm(fx.bbtDb!);
    const loki = new Database(fx.bbtDb!);
    loki.exec(`CREATE TABLE "better-bibtex" (name TEXT PRIMARY KEY NOT NULL, data TEXT NOT NULL); INSERT INTO "better-bibtex" VALUES ('better-bibtex.citekey', '{}')`);
    loki.close();
    await collect(zoteroLocalAdapter(dataDir), { ...ctx, note: (t) => notes.push(t) });
    expect(notes).toContain(ZOTERO_NOTES.bbt);
  });

  it("the copy honours the abort signal and checks free space first; a Windows lock error asks to close Zotero", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect((async () => {
      for await (const _ of zoteroLocalAdapter(dataDir).scan(ac.signal, ctx)) void _;
    })()).rejects.toThrow(/abort/iu);
    expect(await readdir(work)).toEqual([]);
    const items = await collect(zoteroLocalAdapter(dataDir, { freeSpace: async () => 1024 }));
    expect(items).toEqual([expect.objectContaining({ unreadable: ZOTERO_REASONS.noSpace })]);
    expect(zoteroCopyReason(Object.assign(new Error("busy"), { code: "EBUSY" }))).toBe(ZOTERO_REASONS.locked);
    expect(zoteroCopyReason(Object.assign(new Error("x"), { code: "ENOENT" }))).toBe(ZOTERO_REASONS.unreadable);
    expect(ZOTERO_REASONS.busy).toBe("Zotero is busy saving — try again in a moment or close Zotero.");
  });
});

describe("R77: review round 2 (adapter)", () => {
  const UNUSUAL = "This library's database is in an unusual state; open it in Zotero (or Calibre) once and try again.";

  it("C1: a hot journal naming a super-journal is refused before any read-write open; the named file survives", async () => {
    const victim = join(tmp, "victim.txt");
    await writeFile(victim, "keep me");
    writeCraftedJournal(fx.db, { victim });
    const items = await collect(zoteroLocalAdapter(dataDir));
    expect(items).toEqual([expect.objectContaining({ unreadable: UNUSUAL })]);
    expect(ZOTERO_REASONS.unusual).toBe(UNUSUAL);
    expect(await readFile(victim, "utf8")).toBe("keep me");
    expect(await readdir(work)).toEqual([]);
  });

  it("C1: journal headers with an invalid page size or sector size are refused", async () => {
    for (const bad of [{ pageSize: 1000 }, { sectorSize: 100 }, { sectorSize: 1 << 20 }]) {
      writeCraftedJournal(fx.db, bad);
      expect(await collect(zoteroLocalAdapter(dataDir)), JSON.stringify(bad)).toEqual([expect.objectContaining({ unreadable: UNUSUAL })]);
    }
  });

  it("encodeHref encodes non-ASCII as UTF-8 (U+2028, U+00A0)", () => {
    expect(encodeHref("https://example.org/a\u2028b\u00a0c")).toBe("https://example.org/a%E2%80%A8b%C2%A0c");
    expect(noteToMarkdown('<a href="https://example.org/a\u2028b">t</a>')).toBe("t (https://example.org/a%E2%80%A8b)");
  });

  it("images count toward the element cap: a 1 MB <img> flood converts in under 1 s, past the cap as text", () => {
    const html = "<img>".repeat(Math.floor((1024 * 1024) / 5));
    noteToMarkdown(html.slice(0, 5000));
    const t = performance.now();
    const md = noteToMarkdown(html);
    expect(performance.now() - t).toBeLessThan(1_000);
    // The first 20,000 as elements, the rest as text, until the 1 MB output cap.
    expect(md.split("image").length - 1).toBeGreaterThan(100_000);
    expect(md.length).toBeLessThanOrEqual(MAX_NOTE_CHARS);
  });

  it("the update path keeps a source within 16 MB of annotation text", () => {
    const sf = { annotations: [{ id: "x", sourceId: "s", kind: "note", anchors: [], body: "a".repeat(10 * 1024 * 1024), externalKey: "zotero:K1", author: "a", createdAt: new Date().toISOString() }] } as unknown as SourceFile;
    sf.annotations[0]!.externalHash = undefined;
    const big = (key: string, n: number) => ({ key, kind: "note" as const, body: "b".repeat(n) });
    const make = (a: ScanAnnotation): Annotation => ({ id: `id-${a.key}`, sourceId: "s", kind: a.kind, anchors: [], body: a.body ?? "", externalKey: a.key, externalHash: `h-${a.key}-${a.body?.length ?? 0}`, author: "a", createdAt: new Date().toISOString() });
    // Growing the existing note past the cap, and a new one past it: both left out and counted.
    const plan = planAnnotations(sf, [big("zotero:K1", 17 * 1024 * 1024), big("zotero:K2", 7 * 1024 * 1024)], make);
    expect(plan.updated).toEqual([]);
    expect(plan.added).toEqual([]);
    expect(plan.dropped).toBe(2);
    // Within the cap both go through.
    const ok = planAnnotations(sf, [big("zotero:K1", 12 * 1024 * 1024), big("zotero:K2", 3 * 1024 * 1024)], make);
    expect(ok.updated).toHaveLength(1);
    expect(ok.added).toHaveLength(1);
  });
});

describe("FR-1022: what Zotero holds and the app has a place for", () => {
  const meta = (items: ScanItem[], k: string) => byKey(items, k)!.referenceMetadata!;

  it("the citation key Zotero itself holds counts before the one in an old Better BibTeX file; where it holds none, all is as before", async () => {
    await withMore();
    const items = await collect(zoteroLocalAdapter(dataDir));
    const c = byKey(items, "CASE2222")!;
    const s = byKey(items, "STATUTE2")!; // a key of Zotero's own and no other
    // The version tokens are the ones an import before FR-1022 recorded (frozen from that code): no item is read again for this.
    expect([c.version, s.version]).toEqual([{ id: "1/CASE2222", version: "v1-2b7c3c1a1234a9a5" }, { id: "1/STATUTE2", version: "v1-b67b7face78b799e" }]);
    expect(c.referenceMetadata?.citationKey).toBe("okaforIsland1998"); // not okafor_island_old
    expect(c.externalKeys?.citekey).toBe("okaforIsland1998");
    expect(s.referenceMetadata?.citationKey).toBe("streetTrading2003");
    expect(meta(items, "AAAA1111").citationKey).toBe("okaforFeedingCity2024"); // Better BibTeX's file
    expect(meta(items, "BBBB2222").citationKey).toBe("adebayo2019markets"); // the line in Extra
    expect(meta(items, "CCCC3333").citationKey).toBeUndefined(); // generated when stored
  });

  it("a case, a statute and a patent bring the date their type keeps under a name of its own", async () => {
    await withMore();
    const items = await collect(zoteroLocalAdapter(dataDir));
    expect(meta(items, "CASE2222").issued).toBe("1998-02-24"); // dateDecided
    expect(meta(items, "STATUTE2").issued).toBe("2003-07"); // dateEnacted
    expect(meta(items, "PATENT22").issued).toBe("2005-11-08"); // issueDate, not the date it was filed
    expect(meta(items, "BILL2222").issued).toBe("2011-03-02"); // "date", as before
    expect(recordFields("patent", new Map([["issueDate", "2005"], ["date", "2004"]]), [], []).fields.issued).toBe("2004"); // "date" counts first
  });

  it("the first role of an item type is its author, whatever Zotero calls it", async () => {
    await withMore();
    const items = await collect(zoteroLocalAdapter(dataDir));
    expect(meta(items, "VIDEO222").creators).toEqual([
      { family: "Nwosu", given: "Ada", role: "author" }, // "creator"
      { family: "Obi", given: "Femi", role: "contributor" },
    ]);
    expect(meta(items, "RADIO222").creators).toEqual([{ literal: "Radio Lagos", role: "author" }]); // "creator"
    expect(meta(items, "HEARING2").creators).toEqual([{ literal: "Committee on Urban Affairs", role: "author" }]); // "contributor", the only role a hearing has
    expect(meta(items, "CASE2222").creators).toEqual([{ family: "Ade", given: "Tayo", role: "contributor" }]); // "counsel", which the app does not know
    // Every first role in Zotero's schema (version 48), each with a type it is the first of. An interviewee keeps the
    // role of that name, which a citation gives as the author.
    const firsts = {
      artist: "artwork", performer: "audioRecording", sponsor: "bill", author: "journalArticle", programmer: "computerProgram", director: "film",
      contributor: "hearing", interviewee: "interview", cartographer: "map", inventor: "patent", podcaster: "podcast", presenter: "presentation", creator: "videoRecording",
    };
    for (const [role, type] of Object.entries(firsts)) {
      const { fields } = recordFields(type, new Map(), [zoteroCreator("Ada", "Nwosu", false, role)!], []);
      expect(fields.creators, role).toEqual([{ family: "Nwosu", given: "Ada", role: role === "interviewee" ? "interviewee" : "author" }]);
      // What an import before FR-1022 made of these people goes with them, where that was something else (planUpdate).
      if (role === "creator" || role === "contributor") expect(fields.formerCreators, role).toEqual([{ family: "Nwosu", given: "Ada", role: "contributor" }]);
      else expect(fields, role).not.toHaveProperty("formerCreators");
    }
  });

  it("the number an item type keeps under a name of its own comes along, and the date of access", async () => {
    await withMore();
    const items = await collect(zoteroLocalAdapter(dataDir));
    const numbers = ["CASE2222", "STATUTE2", "PATENT22", "BILL2222", "HEARING2", "RADIO222", "PODCAST2", "STANDRD2"].map((k) => meta(items, k).number);
    expect(numbers).toEqual(["LD/417/97", "12-2003", "NG 2005/117", "HB 42", "7-12", "12", "7", "NIS 123:2015"]);
    expect(recordFields("report", new Map([["number", "7"], ["reportNumber", "WHO/2021/3"]]), [], []).fields.number).toBe("WHO/2021/3"); // a report's own counts first
    expect(meta(items, "WEBPAGE2").accessed).toBe("2023-02-01T09:30:00.000Z");
    expect(meta(items, "ARTICLE2").accessed).toBe("2022-11-05T00:00:00.000Z"); // a day without its time
    expect(meta(items, "CASE2222")).not.toHaveProperty("accessed");
    const accessed = (v: string) => recordFields("webpage", new Map([["accessDate", v]]), [], []).fields.accessed;
    expect(accessed("2021-07-01T10:11:12Z")).toBe("2021-07-01T10:11:12.000Z"); // as Zotero's server writes it
    // Less than a day, or no day at all: nothing is made up.
    for (const v of ["2021-07", "2021", "2021-02-30", "2021-07-01 25:00:00", "2021-07-01T10:11:12+02:00", "yesterday"]) expect(accessed(v), v).toBeUndefined();
  });

  it("in a group library a highlight or comment without a name of its own has the name of the member who made it", async () => {
    await withMore();
    const names = async (libraryId?: number) =>
      Object.fromEntries((await collect(zoteroLocalAdapter(dataDir, libraryId ? { libraryId } : {}))).flatMap((i) => i.annotations ?? []).map((a) => [a.key.slice("zotero:".length), a.author]));
    // GRPANN33 has a name of its own; GRPANN55 was written by another program, GRPANN66 by nobody Zotero recorded: as in Zotero, no name.
    expect(await names(2)).toEqual({ GRPANN22: "Ada Nwosu", GRPANN33: "Fieldwork Desk", GRPANN44: "femi_o", GRPANN55: undefined, GRPANN66: undefined });
    // A person's own library: no name, whatever the table held.
    zoteroEdit((db) => db.prepare("INSERT INTO groupItems (itemID, createdByUserID) VALUES (113, 501)").run());
    expect((await names()).ANNOMMM2).toBeUndefined();
    // A file without the table is read as before.
    zoteroEdit((db) => db.exec("DROP TABLE groupItems"));
    expect(await names(2)).toEqual({ GRPANN22: undefined, GRPANN33: "Fieldwork Desk", GRPANN44: undefined, GRPANN55: undefined, GRPANN66: undefined });
  });
});

describe("FR-1044: a file that has not arrived in Zotero's folder", () => {
  it("shows in the version token of its item; an item whose files are all there keeps the token it had", async () => {
    const tokens = async () => Object.fromEntries((await collect(zoteroLocalAdapter(dataDir))).map((i) => [i.externalKeys!.zoteroKey!, i.version!.version]));
    // Frozen from the code before FR-1044: a library that came in then is not offered as changed as a whole.
    const before = {
      AAAA1111: "v5-f8231b1bac3b3b4d",
      BBBB2222: "v3-b08a9bcc47d0d712",
      CCCC3333: "v1-b51db532682a12ef",
      DDDD4444: "v1-a1a99c5d163953f9",
      EEEE5555: "v1-b75e0a8f7f328f94",
    };
    expect(await tokens()).toEqual(before);
    await rm(fx.storagePdf);
    const without = await tokens();
    expect(without.AAAA1111).not.toBe(before.AAAA1111);
    expect({ ...without, AAAA1111: before.AAAA1111 }).toEqual(before);
    expect(await tokens()).toEqual(without); // the same as long as nothing arrives
    await rm(fx.linkedPdf); // a linked file, e.g. on a drive that is not connected
    expect((await tokens()).BBBB2222).not.toBe(before.BBBB2222);
  });
});

describe("Zotero RDF wording (R71)", () => {
  it("the too-many message points to the direct Zotero import", () => {
    expect(RDF_REASONS.tooMany).toMatch(/split it into smaller files, or import directly from Zotero/u);
  });
});

describe("Zotero local import through the engine", () => {
  const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
consent:
  requireLegalBasis: true
  defaultLegalBasis:
    zotero-import: "legitimate interest; Zotero library"
encryption:
  atRest: optional
captureMethods: [zotero_import]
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

  const project = async (encrypted = false): Promise<Project> =>
    (
      await repo.createProject({
        name: `P${Math.random().toString(36).slice(2, 7)}`,
        governanceYaml: GOV,
        encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false },
      })
    ).project;
  const bulkImport = () => createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
  const sources = async (p: Project): Promise<SourceFile[]> => Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)));
  const byZoteroKey = (sfs: SourceFile[], k: string) => sfs.find((sf) => sf.source.provenance.externalKeys?.zoteroKey === k)!;
  const titleOf = (sf: SourceFile) => sf.source.title.variants[0]?.value;
  const approve = () => ({ approveOutside: { folders: [linkedDir] } });

  it("imports 5 items with nested collections, citation keys, tag colours, annotations and notes; the linked file needs approval (R67)", async () => {
    const p = await project();
    const bulk = bulkImport();
    const before = await sha(fx.db);

    // Dry run: the linked PDF outside the data folder is listed for approval.
    const dry = await bulk.dryRun(p.id, zoteroLocalAdapter(dataDir));
    expect(dry.items).toBe(5);
    expect(dry.outsideFiles).toEqual([{ item: "zotero:BBBB2222", folder: await realpath(linkedDir), file: expect.stringMatching(new RegExp(`^${(await realpath(linkedDir)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\\\/][^\\\\/]+$`)) }]);

    // Not approved: the item imports without it, with the note.
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir));
    const r = await h.done;
    expect(r.state).toBe("finished");
    expect(r.counts.failed).toBe(0);
    expect(r.counts.created + r.counts.needsReview).toBe(5);
    const sfs = await sources(p);
    expect(sfs).toHaveLength(5);

    const a = byZoteroKey(sfs, "AAAA1111");
    expect(a.source.provenance.captureMethod).toBe("zotero_import");
    expect(a.source.provenance.legal.basis).toBe("legitimate interest; Zotero library");
    expect(a.source.provenance.externalKeys).toMatchObject({ zoteroKey: "AAAA1111", zoteroVersion: "5", libraryId: "1", related: "BBBB2222", zoteroDateAdded: "2024-05-01T10:00:00.000Z" });
    expect(a.source.provenance.externalKeys?.["import-item"]).toMatch(/^[0-9a-f]{64}$/); // R63: never the key itself
    expect(a.source.citationKey).toBe("okaforFeedingCity2024");
    expect(byZoteroKey(sfs, "BBBB2222").source.citationKey).toBe("adebayo2019markets");
    expect(byZoteroKey(sfs, "CCCC3333").source.citationKey).toBe("worldhealthorganization2021water");
    expect([byZoteroKey(sfs, "DDDD4444").source.citationKey, byZoteroKey(sfs, "EEEE5555").source.citationKey].sort()).toEqual(["doe2020street", "doe2020streeta"]);
    expect(a.fieldEvidence.some((e) => e.field === "/title" && e.source.kind === "zotero")).toBe(true);

    // Collections Urban > Food; tags with the Zotero colour.
    const { collections, tags } = await projectCollectionsAndTags(repo, p.id);
    const urban = collections.find((c) => c.name === "Urban" && !c.parentId)!;
    const food = collections.find((c) => c.name === "Food")!;
    expect(food.parentId).toBe(urban.id);
    expect(a.source.collectionIds).toEqual([food.id]);
    expect(byZoteroKey(sfs, "BBBB2222").source.collectionIds).toEqual([urban.id]);
    expect(tags.find((t) => t.name === "food systems")?.color).toBe("#FF6666");
    expect(tags.filter((t) => a.source.tagIds.includes(t.id)).map((t) => t.name).sort()).toEqual(["Lagos", "food systems"]);

    // Annotations anchored in the PDF asset, with page numbers; the note as Markdown.
    expect(a.assets).toHaveLength(1);
    const pdf = a.assets[0]!;
    const hl = a.annotations.find((x) => x.externalKey === "zotero:ANNO0001")!;
    expect(hl).toMatchObject({ kind: "highlight", quote: "informal markets", body: "key claim", sourceId: a.source.id });
    expect(hl.anchors).toEqual([expect.objectContaining({ kind: "pdf", assetId: pdf.id, page: 1 })]);
    expect(a.annotations.find((x) => x.externalKey === "zotero:ANNO0002")!.anchors[0]).toMatchObject({ kind: "pdf", page: 3, assetId: pdf.id });
    const note = a.annotations.find((x) => x.externalKey === "zotero:NOTE0001")!;
    expect(note.kind).toBe("note");
    expect(note.body).toContain("the dataset (https://example.org/lagos)");

    // The linked file was not approved: metadata only, with the note.
    expect(byZoteroKey(sfs, "BBBB2222").assets).toEqual([]);
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.fileNotes).toEqual([{ item: "zotero:BBBB2222", note: OUTSIDE_NOTE }]);
    expect(JSON.stringify(report)).not.toContain(linkedDir);
    expect(await sha(fx.db)).toBe(before);
  });

  it("D22: an annotation without an author in Zotero has none here; one with an author keeps it", async () => {
    zoteroEdit((db) => db.prepare("UPDATE itemAnnotations SET authorName = 'Ngozi Okafor' WHERE itemID = 10").run());
    const p = await project();
    await (await bulkImport().startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const a = byZoteroKey(await sources(p), "AAAA1111");
    const by = (k: string) => a.annotations.find((x) => x.externalKey === `zotero:${k}`)!;
    expect(by("ANNO0001")).not.toHaveProperty("author");
    expect(by("ANNO0002").author).toBe("Ngozi Okafor");
    expect(by("NOTE0001")).not.toHaveProperty("author");
    // The repository's actor (the computer's account name in the app) is nowhere in the annotations.
    expect(await readFile(join(lib.root, a.source.folder, "annotations.json"), "utf8")).not.toContain("tester");
  });

  it("an approved linked file is linked in place", async () => {
    const p = await project();
    const r = await (await bulkImport().startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(r.counts.failed).toBe(0);
    const b = byZoteroKey(await sources(p), "BBBB2222");
    expect(b.assets).toHaveLength(1);
    expect(b.assets[0]!.linked?.absolutePath).toBe(await realpath(fx.linkedPdf));
    // Stored attachments are still copied.
    expect(byZoteroKey(await sources(p), "AAAA1111").assets[0]!.linked).toBeUndefined();
  });

  it("R394: three items whose PDFs carry junk embedded titles are created, not sent to review for their titles", async () => {
    // The stored PDF, the linked PDF, and a third stored PDF given to item 3 (the report): each with a title that is no title.
    await writeFile(fx.storagePdf, await buildPdf({ title: "S0003598X20000800jra 900..915", extra: "junk one" }));
    await writeFile(fx.linkedPdf, await buildPdf({ title: "JQE-2020-0041.R1", author: "Administrator", extra: "junk two" }));
    const third = join(dataDir, "storage", "ATTPDF02", "vendors.pdf");
    await mkdir(join(dataDir, "storage", "ATTPDF02"), { recursive: true });
    await writeFile(third, await buildPdf({ title: "Microsoft PowerPoint - lecture 4", extra: "junk three" }));
    zoteroEdit((db) => {
      const attType = (db.prepare("SELECT itemTypeID AS t FROM itemTypes WHERE typeName = 'attachment'").get() as { t: number }).t;
      db.prepare("INSERT INTO items (itemID, itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key, version) VALUES (19, ?, '2024-05-01 10:00:00', '2024-05-02 11:00:00', '2024-05-02 11:00:00', 1, 'ATTPDF02', 1)").run(attType);
      db.prepare("INSERT INTO itemAttachments (itemID, parentItemID, linkMode, contentType, path) VALUES (19, 3, 0, 'application/pdf', 'storage:vendors.pdf')").run();
    });
    const p = await project();
    const r = await (await bulkImport().startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(r.counts.failed).toBe(0);
    const sfs = await sources(p);
    for (const [key, title] of [
      ["AAAA1111", "Feeding the City: Informal Markets in Lagos"],
      ["BBBB2222", "Markets and Memory"],
      ["CCCC3333", "Water Access in Peri-Urban Areas"],
    ] as const) {
      const sf = byZoteroKey(sfs, key);
      expect(sf.assets).toHaveLength(1);
      expect(titleOf(sf)).toBe(title);
      expect(sf.verification["/title"]?.status).not.toBe("conflict");
      expect(sf.fieldEvidence.filter((e) => e.field === "/title").map((e) => e.source.kind)).toEqual(["zotero"]);
    }
    // Created, not waiting for review (the journal's outcome per item).
    const outcomes = Object.fromEntries((await readJournal(repo, p.id, "imports/batch-0001")).map((e) => [e.key, e.outcome]));
    expect([outcomes["zotero:AAAA1111"], outcomes["zotero:BBBB2222"], outcomes["zotero:CCCC3333"]]).toEqual(["created", "created", "created"]);
  });

  it("R136: the dry run counts the linked attachments the scan found (approved or not)", async () => {
    const p = await project();
    const dry = await bulkImport().dryRun(p.id, zoteroLocalAdapter(dataDir));
    expect(dry.linkedFiles).toBe(1);
  });

  it("R136: the engine's default links an approved linked file; the report counts the files copied and left as links", async () => {
    const p = await project();
    const bulk = bulkImport();
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await h.done;
    const all = (await sources(p)).flatMap((sf) => sf.assets.filter((a) => a.role === "original"));
    const linked = all.filter((a) => a.linked).length;
    expect(linked).toBe(1);
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.files).toEqual({ copied: all.length - 1, linked: 1 });
    const md = await readFile(join(lib.root, repo.getProject(p.id).folder, "imports", "batch-0001", "report.md"), "utf8");
    expect(md).toContain(`- Files copied into the library: ${all.length - 1}`);
    expect(md).toContain("- Files left as links: 1");
  });

  it("R136: with linkedFiles \"copy\" an approved linked file is copied in like any other file", async () => {
    const p = await project();
    const bulk = bulkImport();
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), { ...approve(), linkedFiles: "copy" });
    const r = await h.done;
    expect(r.counts.failed).toBe(0);
    const b = byZoteroKey(await sources(p), "BBBB2222");
    expect(b.assets).toHaveLength(1);
    expect(b.assets[0]!.linked).toBeUndefined();
    expect(await readFile(join(lib.root, b.assets[0]!.path))).toEqual(await readFile(fx.linkedPdf));
    const all = (await sources(p)).flatMap((sf) => sf.assets.filter((a) => a.role === "original"));
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.files).toEqual({ copied: all.length, linked: 0 });
    // Copying was asked for: no note that it was copied because of the project's rules.
    expect(report.fileNotes).toEqual([]);
  });

  it("re-import: unchanged items are skipped; a version bump updates the changed title and creates nothing", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const firstIds = repo.listSourceIds(p.id).sort();

    const again = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(again.counts).toMatchObject({ created: 0, needsReview: 0, failed: 0, unchanged: 5, updated: 0 });

    zoteroEdit((db) => {
      setTitle(db, 4, "Street Food and the State, Second Edition");
      db.prepare("UPDATE items SET version = 7, clientDateModified = '2024-06-01 08:00:00' WHERE itemID = 4").run();
    });
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    const r = await h.done;
    expect(r.counts).toMatchObject({ created: 0, needsReview: 0, failed: 0, updated: 1, unchanged: 4 });
    expect(repo.listSourceIds(p.id).sort()).toEqual(firstIds);
    const d = byZoteroKey(await sources(p), "DDDD4444");
    expect(titleOf(d)).toBe("Street Food and the State, Second Edition");
    expect(d.source.provenance.externalKeys?.zoteroVersion).toBe("1"); // provenance is never touched
    expect(d.fieldEvidence.filter((e) => e.field === "/title" && e.source.kind === "zotero").map((e) => e.value)).toContain("Street Food and the State, Second Edition");
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.counts).toMatchObject({ updated: 1, unchanged: 4 });

    // Nothing more to do after that.
    expect((await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done).counts).toMatchObject({ updated: 0, unchanged: 5, created: 0 });
  });

  it("R87: volume, issue and pages are stored with Zotero evidence, verified, and a re-import updates a changed volume", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const a = byZoteroKey(await sources(p), "AAAA1111");
    expect(a.source).toMatchObject({ volume: "61", issue: "4", page: "777-799" });
    expect(a.fieldEvidence.filter((e) => e.field === "/volume").map((e) => [e.value, e.source.kind])).toEqual([["61", "zotero"]]);
    expect(a.verification["/volume"]?.status).toBe("single-source");
    const b = byZoteroKey(await sources(p), "BBBB2222");
    expect(b.source).toMatchObject({ edition: "2", publisherPlace: "Cambridge, MA", collectionTitle: "Urban Histories", collectionNumber: "12", numberOfPages: "312" });

    zoteroEdit((db) => {
      const v = (db.prepare("SELECT max(valueID) AS m FROM itemDataValues").get() as { m: number }).m + 1;
      db.prepare("INSERT INTO itemDataValues (valueID, value) VALUES (?, '62')").run(v);
      db.prepare("UPDATE itemData SET valueID = ? WHERE itemID = 1 AND fieldID = (SELECT fieldID FROM fields WHERE fieldName = 'volume')").run(v);
      db.prepare("UPDATE items SET version = 9, clientDateModified = '2024-06-01 08:00:00' WHERE itemID = 1").run();
    });
    const r = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(r.counts).toMatchObject({ updated: 1, created: 0 });
    expect(byZoteroKey(await sources(p), "AAAA1111").source.volume).toBe("62");
  });

  it("R236 (a), fix round 2: a field cleared in Zotero's database is kept here and counted once; the next re-import counts nothing", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(byZoteroKey(await sources(p), "AAAA1111").source.volume).toBe("61");
    zoteroEdit((db) => {
      db.prepare("DELETE FROM itemData WHERE itemID = 1 AND fieldID = (SELECT fieldID FROM fields WHERE fieldName = 'volume')").run();
      db.prepare("UPDATE items SET version = 9, clientDateModified = '2024-06-01 08:00:00' WHERE itemID = 1").run();
    });
    const r = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(r.counts).toMatchObject({ clearedInZoteroKept: 1, conflicts: 0, created: 0 });
    expect(byZoteroKey(await sources(p), "AAAA1111").source.volume).toBe("61");
    zoteroEdit((db) => {
      db.prepare("UPDATE items SET version = 10, clientDateModified = '2024-06-02 08:00:00' WHERE itemID = 1").run();
    });
    const again = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(again.counts).toMatchObject({ clearedInZoteroKept: 0 });
    expect(byZoteroKey(await sources(p), "AAAA1111").source.volume).toBe("61");
  });

  it("re-import keeps a field the user edited, lists it in the report, and adds new annotations", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const a0 = byZoteroKey(await sources(p), "AAAA1111");
    await repo.updateSource(p.id, a0.source.id, { title: { variants: [{ lang: "en", kind: "original", value: "My Own Title" }] } });

    zoteroEdit((db) => {
      setTitle(db, 1, "Feeding the City (Zotero edit)");
      db.prepare("UPDATE items SET version = 6, clientDateModified = '2024-06-01 08:00:00' WHERE itemID = 1").run();
      db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (20, 1, 1, 'ANNO0003', 6, '2024-06-01 08:00:00', '2024-06-01 08:00:00', '2024-06-01 08:00:00')").run();
      db.prepare(
        "INSERT INTO itemAnnotations (itemID, parentItemID, type, authorName, text, comment, color, pageLabel, sortIndex, position, isExternal) VALUES (20, 7, 1, '', 'new highlight', '', '#ffd400', '2', '00001|000001|00001', ?, 0)",
      ).run(JSON.stringify({ pageIndex: 1, rects: [[1, 2, 3, 4]] }));
    });
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    const r = await h.done;
    expect(r.counts).toMatchObject({ created: 0, updated: 1 });
    const a = byZoteroKey(await sources(p), "AAAA1111");
    expect(titleOf(a)).toBe("My Own Title");
    expect(a.annotations.find((x) => x.externalKey === "zotero:ANNO0003")?.anchors[0]).toMatchObject({ page: 2, assetId: a.assets[0]!.id });
    expect(a.annotations.filter((x) => x.externalKey === "zotero:ANNO0001")).toHaveLength(1); // not added twice
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.keptFields).toEqual([{ item: "zotero:AAAA1111", fields: ["/title"] }]);
    expect(await readFile(join(lib.root, p.folder, "imports", "batch-0002", "report.md"), "utf8")).toMatch(/zotero:AAAA1111: \/title/u);
  });

  /** One governed change to the source's annotations, the way the reader's operations will make it. */
  const changeAnnotations = async (p: Project, sourceId: string, fn: (sf: SourceFile) => SourceFile) =>
    importChange(repo, p.id, { action: "store", store: { identifiable: true, hasLocation: false, legalBasis: "legitimate interest; Zotero library" } }, async (ops) => {
      const cur = await ops.readSource(sourceId);
      await ops.writeSource(cur, fn(cur));
    }, { op: "test.change-annotations" });
  const bumpZotero = (version: number) =>
    zoteroEdit((db) => db.prepare("UPDATE items SET version = ?, clientDateModified = '2024-06-01 08:00:00' WHERE itemID = 1").run(version));

  it("a re-import back-fills the sort index of an unchanged imported annotation and reports no change", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const a0 = byZoteroKey(await sources(p), "AAAA1111");
    const hl0 = a0.annotations.find((x) => x.externalKey === "zotero:ANNO0001")!;
    expect(hl0.anchors[0]).toMatchObject({ sortIndex: "00000|000100|00200" }); // a fresh import keeps it
    // As stored before this plan: no sort index on the anchor (the hash was computed without it).
    await changeAnnotations(p, a0.source.id, (sf) => ({
      ...sf,
      annotations: sf.annotations.map((a) => ({ ...a, anchors: a.anchors.map((x) => (x.kind === "pdf" ? { id: x.id, kind: x.kind, assetId: x.assetId, page: x.page, rects: x.rects } : x)) })),
    }));
    const old = byZoteroKey(await sources(p), "AAAA1111").annotations.find((x) => x.externalKey === "zotero:ANNO0001")!;
    expect(old.anchors[0]).not.toHaveProperty("sortIndex");
    bumpZotero(6);
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    const r = await h.done;
    expect(r.counts).toMatchObject({ updated: 0, created: 0, failed: 0 });
    const a1 = byZoteroKey(await sources(p), "AAAA1111");
    const hl1 = a1.annotations.find((x) => x.externalKey === "zotero:ANNO0001")!;
    expect(hl1.anchors[0]).toMatchObject({ sortIndex: "00000|000100|00200" });
    expect(a1.annotations.find((x) => x.externalKey === "zotero:ANNO0002")!.anchors[0]).toMatchObject({ sortIndex: "00002|000050|00060" });
    expect(hl1.externalHash).toBe(old.externalHash);
    expect(hl1.modifiedAt).toBeUndefined();
    expect(hl1.id).toBe(old.id);
    expect((await bulk.batchReport(p.id, h.batchId)).keptFields).toEqual([]);
    // The import's own undo takes back exactly what this run wrote.
    await bulk.undoBatch(p.id, h.batchId);
    const a2 = byZoteroKey(await sources(p), "AAAA1111");
    expect(a2.annotations.find((x) => x.externalKey === "zotero:ANNO0001")!.anchors[0]).not.toHaveProperty("sortIndex");
    expect(a2.annotations).toHaveLength(a0.annotations.length);
  });

  /** The stored annotations as an older import left them: no sort index on any anchor (their hashes are unchanged by that). */
  const stripSortIndexes = (p: Project, sourceId: string) =>
    changeAnnotations(p, sourceId, (sf) => ({
      ...sf,
      annotations: sf.annotations.map((a) => ({ ...a, anchors: a.anchors.map((x) => (x.kind === "pdf" ? { id: x.id, kind: x.kind, assetId: x.assetId, page: x.page, rects: x.rects } : x)) })),
    }));
  const withIndex = (sf: SourceFile) => sf.annotations.filter((a) => a.anchors.some((x) => x.kind === "pdf" && x.sortIndex)).length;
  const fileStamps = async (sf: SourceFile) => {
    const folder = join(lib.root, sf.source.folder);
    return [(await stat(join(folder, "source.json"))).mtimeMs, (await stat(join(folder, "annotations.json"))).mtimeMs];
  };

  it("R196 (a): a re-import with Zotero untouched back-fills the sort index once, without marking the source modified; undo restores it", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const a0 = byZoteroKey(await sources(p), "AAAA1111");
    await stripSortIndexes(p, a0.source.id);
    const before = byZoteroKey(await sources(p), "AAAA1111");
    expect(withIndex(before)).toBe(0);

    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve()); // Zotero untouched
    const r = await h.done;
    expect(r.counts).toMatchObject({ updated: 0, created: 0, failed: 0, unchanged: 5 });
    const a1 = byZoteroKey(await sources(p), "AAAA1111");
    expect(withIndex(a1)).toBe(2);
    expect(a1.source.modifiedAt).toBe(before.source.modifiedAt);
    expect(a1.source.modifiedBy).toBe(before.source.modifiedBy);
    expect(a1.annotations.map((a) => a.externalHash)).toEqual(before.annotations.map((a) => a.externalHash));
    expect((await bulk.batchReport(p.id, h.batchId)).keptFields).toEqual([]);

    // A second re-import writes nothing for it.
    const stamps = await fileStamps(a1);
    await new Promise((res) => setTimeout(res, 30));
    const r2 = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(r2.counts).toMatchObject({ updated: 0, unchanged: 5 });
    expect(await fileStamps(a1)).toEqual(stamps);

    // The run's own undo puts the earlier state back exactly, and does not stamp the source either.
    await bulk.undoBatch(p.id, h.batchId);
    const a2 = byZoteroKey(await sources(p), "AAAA1111");
    expect(withIndex(a2)).toBe(0);
    expect(a2.source.modifiedAt).toBe(before.source.modifiedAt);
    expect(a2.annotations).toEqual(before.annotations);
  });

  /** FR-1125: AAAA1111 gets a second file in Zotero, a small synthetic EPUB, with two highlights made out of the order of the book. */
  const EPUB_PLACES = { EPUBAN01: { cfi: "epubcfi(/6/4!/4/4,/1:0,/1:14)", index: "00001|00000040", added: "2024-05-04 09:00:00" }, EPUBAN02: { cfi: "epubcfi(/6/4!/4/2,/1:0,/1:9)", index: "00001|00000007", added: "2024-05-04 09:05:00" } };
  const addEpub = async (parentItemId = 1) => {
    await mkdir(join(dataDir, "storage", "ATTEPUB1"), { recursive: true });
    const book = buildZip([
      { name: "mimetype", data: "application/epub+zip", store: true },
      { name: "META-INF/container.xml", data: '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' },
      { name: "content.opf", data: '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:00000000-0000-4000-8000-000000001125</dc:identifier><dc:title>A Synthetic Book</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>' },
      { name: "c1.xhtml", data: '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><p>A market at dawn.</p><p>The traders arrive early.</p></body></html>' },
    ]);
    await writeFile(join(dataDir, "storage", "ATTEPUB1", "book.epub"), book);
    zoteroEdit((db) => {
      const item = db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (?, (SELECT itemTypeID FROM itemTypes WHERE typeName = ?), 1, ?, 1, ?, ?, ?)");
      item.run(60, "attachment", "ATTEPUB1", "2024-05-01 10:00:00", "2024-05-01 10:00:00", "2024-05-01 10:00:00");
      db.prepare("INSERT INTO itemAttachments (itemID, parentItemID, linkMode, contentType, path) VALUES (60, ?, 0, 'application/epub+zip', 'storage:book.epub')").run(parentItemId);
      let id = 61;
      for (const [key, v] of Object.entries(EPUB_PLACES)) {
        item.run(id, "annotation", key, v.added, v.added, v.added);
        db.prepare(
          "INSERT INTO itemAnnotations (itemID, parentItemID, type, authorName, text, comment, color, pageLabel, sortIndex, position, isExternal) VALUES (?, 60, 1, '', ?, '', '#ffd400', '', ?, ?, 0)",
        ).run(id++, `words of ${key}`, v.index, JSON.stringify({ type: "FragmentSelector", conformsTo: "http://www.idpf.org/epub/linking/cfi/epub-cfi.html", value: v.cfi }));
      }
    });
  };
  /** The EPUB anchors as an import before FR-1125 stored them: the place alone. The PDF anchors are left as they are. */
  const stripEpubIndexes = (p: Project, sourceId: string) =>
    changeAnnotations(p, sourceId, (sf) => ({
      ...sf,
      annotations: sf.annotations.map((a) => ({ ...a, anchors: a.anchors.map((x) => (x.kind === "epub-cfi" ? { id: x.id, kind: x.kind, assetId: x.assetId, cfi: x.cfi } : x)) })),
    }));
  const epubIndexes = (sf: SourceFile) =>
    Object.fromEntries(sf.annotations.flatMap((a) => a.anchors.flatMap((x) => (x.kind === "epub-cfi" ? [[a.externalKey, x.sortIndex ?? null] as const] : []))));

  it("FR-1125: an EPUB highlight keeps Zotero's index; a re-import with Zotero untouched gives it to one imported before, once, without marking the source modified; undo restores it", async () => {
    await addEpub();
    const p = await project();
    const bulk = bulkImport();
    const first = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(first.counts).toMatchObject({ failed: 0 });
    const a0 = byZoteroKey(await sources(p), "AAAA1111");
    const bookAsset = a0.assets.find((x) => x.path.endsWith(".epub"))!;
    expect(bookAsset).toBeDefined();
    // A fresh import stores the place and the index, in the book's own file.
    const filled = { "zotero:EPUBAN01": "00001|00000040", "zotero:EPUBAN02": "00001|00000007" };
    expect(epubIndexes(a0)).toEqual(filled);
    const stored = a0.annotations.find((x) => x.externalKey === "zotero:EPUBAN02")!;
    expect(stored.anchors).toEqual([{ kind: "epub-cfi", id: stored.anchors[0]!.id, assetId: bookAsset.id, cfi: EPUB_PLACES.EPUBAN02.cfi, sortIndex: "00001|00000007" }]);

    await stripEpubIndexes(p, a0.source.id);
    const before = byZoteroKey(await sources(p), "AAAA1111");
    expect(epubIndexes(before)).toEqual({ "zotero:EPUBAN01": null, "zotero:EPUBAN02": null });
    expect(withIndex(before)).toBe(2); // the PDF's own are untouched: only the book's are to fill
    const sourceEvents = async () => (await auditEvents(p)).filter((e) => e.entity?.id === a0.source.id).length;
    const eventsBefore = await sourceEvents();

    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve()); // Zotero untouched
    const r = await h.done;
    expect(r.counts).toMatchObject({ updated: 0, created: 0, failed: 0, unchanged: 5 });
    const a1 = byZoteroKey(await sources(p), "AAAA1111");
    expect(epubIndexes(a1)).toEqual(filled);
    expect(a1.source.modifiedAt).toBe(before.source.modifiedAt);
    expect(a1.source.modifiedBy).toBe(before.source.modifiedBy);
    expect(a1.annotations.map((a) => a.externalHash)).toEqual(before.annotations.map((a) => a.externalHash));
    expect(a1.annotations.map((a) => [a.id, a.modifiedAt])).toEqual(before.annotations.map((a) => [a.id, undefined]));
    expect((await bulk.batchReport(p.id, h.batchId)).keptFields).toEqual([]);
    // One change of this source: one audit event, one journal line that undo reads.
    expect(await sourceEvents()).toBe(eventsBefore + 1);
    const journal = (await readJournal(repo, p.id, "imports/batch-0002")).filter((e) => e.mergedInto === a0.source.id && e.merge?.updatedAnnotations?.length);
    expect(journal).toHaveLength(1);
    expect(journal[0]!.merge!.updatedAnnotations!.map((u) => u.after.externalKey).sort()).toEqual(["zotero:EPUBAN01", "zotero:EPUBAN02"]);

    // A second re-import writes nothing for it.
    const stamps = await fileStamps(a1);
    await new Promise((res) => setTimeout(res, 30));
    const r2 = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(r2.counts).toMatchObject({ updated: 0, unchanged: 5 });
    expect(await fileStamps(a1)).toEqual(stamps);

    // The run's own undo puts the earlier anchors back exactly, and does not stamp the source either.
    await bulk.undoBatch(p.id, h.batchId);
    const a2 = byZoteroKey(await sources(p), "AAAA1111");
    expect(epubIndexes(a2)).toEqual({ "zotero:EPUBAN01": null, "zotero:EPUBAN02": null });
    expect(a2.source.modifiedAt).toBe(before.source.modifiedAt);
    expect(a2.source.modifiedBy).toBe(before.source.modifiedBy);
    expect(a2.annotations).toEqual(before.annotations);
  });

  it("FR-1125: an item whose only highlights are in an EPUB book is given the index too", async () => {
    await addEpub(3); // CCCC3333 has no other file and no other highlight
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const c0 = byZoteroKey(await sources(p), "CCCC3333");
    expect(c0.annotations.map((a) => a.anchors.map((x) => x.kind))).toEqual([["epub-cfi"], ["epub-cfi"]]);
    await stripEpubIndexes(p, c0.source.id);
    const before = byZoteroKey(await sources(p), "CCCC3333");
    const r = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done; // Zotero untouched
    expect(r.counts).toMatchObject({ updated: 0, created: 0, failed: 0, unchanged: 5 });
    const c1 = byZoteroKey(await sources(p), "CCCC3333");
    expect(epubIndexes(c1)).toEqual({ "zotero:EPUBAN01": "00001|00000040", "zotero:EPUBAN02": "00001|00000007" });
    expect(c1.source.modifiedAt).toBe(before.source.modifiedAt);
  });

  it("FR-1125: an EPUB highlight edited here is not given the index, and stays as edited", async () => {
    await addEpub();
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const a0 = byZoteroKey(await sources(p), "AAAA1111");
    await stripEpubIndexes(p, a0.source.id);
    await changeAnnotations(p, a0.source.id, (sf) => ({ ...sf, annotations: sf.annotations.map((a) => (a.externalKey === "zotero:EPUBAN01" ? { ...a, colorName: "green" as const } : a)) }));
    const r = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(r.counts).toMatchObject({ updated: 0, failed: 0, unchanged: 5 });
    const a1 = byZoteroKey(await sources(p), "AAAA1111");
    expect(epubIndexes(a1)).toEqual({ "zotero:EPUBAN01": null, "zotero:EPUBAN02": "00001|00000007" });
    expect(a1.annotations.find((x) => x.externalKey === "zotero:EPUBAN01")).toMatchObject({ colorName: "green" });
  });

  // The crash is armed from inside the back-fill's own governed change (when it makes its snapshot folder), so
  // it only passes if the annotations, the journal line and the audit event are all written by that one change.
  for (const point of ["before-changes", "before-audit", "before-marker-delete"] as const) {
    it(`R196 (a): a crash inside the back-fill's change (${point}) leaves file, audit and journal in agreement; the next run completes it`, async () => {
      const p = await project();
      const bulk = bulkImport();
      await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
      const a0 = byZoteroKey(await sources(p), "AAAA1111");
      await stripSortIndexes(p, a0.source.id);
      const sourceEvents = async () => (await auditEvents(p)).filter((e) => e.entity?.id === a0.source.id).length;
      const eventsBefore = await sourceEvents();
      let fired = false;
      seams.beforeMkdir = async (abs) => {
        if (fired || !abs.includes("snapshots")) return;
        fired = true;
        seams.crashAt = point;
        seams.failAuditAppendFor = p.id; // the run cannot carry on in-process after the "crash"
      };
      try {
        await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
      } catch {
        // the process "died" at the crash point
      } finally {
        seams.beforeMkdir = undefined;
        seams.crashAt = undefined;
        seams.failAuditAppendFor = undefined;
      }
      expect(fired).toBe(true);
      repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
      const after = byZoteroKey(await sources(p), "AAAA1111");
      expect(after.annotations).toHaveLength(3); // whole
      const filled = withIndex(after);
      expect([0, 2]).toContain(filled); // all of it or none of it
      const journal = (await readJournal(repo, p.id, "imports/batch-0002")).filter((e) => e.mergedInto === a0.source.id && e.merge?.updatedAnnotations?.length);
      expect(journal).toHaveLength(filled ? 1 : 0);
      expect(await sourceEvents()).toBe(eventsBefore + (filled ? 1 : 0));
      if (point !== "before-marker-delete") expect(filled).toBe(0); // before the commit point: rolled back
      const r = await (await bulkImport().startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
      expect(r.counts.failed).toBe(0);
      expect(withIndex(byZoteroKey(await sources(p), "AAAA1111"))).toBe(2);
    });
  }

  it("a re-import keeps what the researcher changed (even when Zotero changed it too) and does not bring back what was deleted", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const a0 = byZoteroKey(await sources(p), "AAAA1111");
    const when = "2026-11-13T09:00:00.000Z";
    await changeAnnotations(p, a0.source.id, (sf) => ({
      ...sf,
      annotations: sf.annotations
        .filter((a) => a.externalKey !== "zotero:ANNO0002")
        .map((a) => (a.externalKey === "zotero:ANNO0001" ? { ...a, colorName: "green" as const, modifiedAt: when, modifiedBy: "tester" } : a)),
      deletedAnnotationKeys: ["zotero:ANNO0002"],
    }));
    zoteroEdit((db) => {
      db.prepare("UPDATE itemAnnotations SET comment = 'key claim, revised in Zotero' WHERE itemID = 9").run();
      db.prepare("UPDATE items SET version = 6, clientDateModified = '2024-06-01 08:00:00' WHERE itemID = 1").run();
    });
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await h.done;
    const a1 = byZoteroKey(await sources(p), "AAAA1111");
    const hl = a1.annotations.find((x) => x.externalKey === "zotero:ANNO0001")!;
    expect(hl).toMatchObject({ colorName: "green", body: "key claim", modifiedAt: when });
    expect(a1.annotations.some((x) => x.externalKey === "zotero:ANNO0002")).toBe(false);
    expect(a1.deletedAnnotationKeys).toEqual(["zotero:ANNO0002"]);
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.keptFields).toEqual([{ item: "zotero:AAAA1111", fields: ["highlight on page 1 (changed here, kept)"] }]);
    expect(report.annotationsDeletedHere).toBe(1);
    expect(await readFile(join(lib.root, p.folder, "imports", "batch-0002", "report.md"), "utf8")).toMatch(/- Annotations deleted here — not re-imported: 1/u);
  });

  it("FR-1022: what an item type keeps under names of its own is stored with the source", async () => {
    await withMore();
    const p = await project();
    const r = await (await bulkImport().startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(r.counts).toMatchObject({ items: 16, failed: 0 });
    const sfs = await sources(p);
    expect(byZoteroKey(sfs, "CASE2222").source).toMatchObject({ citationKey: "okaforIsland1998", issued: "1998-02-24", number: "LD/417/97" });
    expect(byZoteroKey(sfs, "HEARING2").source).toMatchObject({ creators: [{ literal: "Committee on Urban Affairs", role: "author" }], issued: "2012-05", number: "7-12" });
    expect(byZoteroKey(sfs, "WEBPAGE2").source.accessed).toBe("2023-02-01T09:30:00.000Z");
    expect(byZoteroKey(sfs, "AAAA1111").source).not.toHaveProperty("accessed");
  });

  /** An item changed in Zotero: `fn` makes the change; its version and times say so. */
  const zoteroChange = (itemId: number, version: number, fn: (db: Database.Database) => void) =>
    zoteroEdit((db) => {
      fn(db);
      db.prepare("UPDATE items SET version = ?, clientDateModified = ? WHERE itemID = ?").run(version, `2024-06-0${version} 08:00:00`, itemId);
    });

  it("FR-1022: a comment is stored with its lines and without Zotero's marks; one an earlier import stored stays until it changes in Zotero", async () => {
    await withMore();
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const first = byZoteroKey(await sources(p), "ARTICLE2");
    expect(first.annotations.map((a) => a.body)).toEqual(["Compare Chapter 2:\n\nprices < 500 naira & rising\nAsk\nTunde about the H2O seller, 10th stall"]);
    // As an import before FR-1022 stored it: in one line, marks and all.
    const former = "Compare <i>Chapter 2</i>: prices < 500 naira & rising <b>Ask Tunde</b> about the H<sub>2</sub>O seller, 10<sup>th</sup> stall";
    await changeAnnotations(p, first.source.id, (sf) => ({ ...sf, annotations: sf.annotations.map((a) => ({ ...a, body: former, externalHash: annotationHash({ ...a, body: former }) })) }));
    zoteroChange(111, 2, (db) => setTitle(db, 111, "Notes on a Crowded Street, revised"));
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    expect((await h.done).counts).toMatchObject({ created: 0, updated: 1 });
    const second = byZoteroKey(await sources(p), "ARTICLE2");
    expect(titleOf(second)).toBe("Notes on a Crowded Street, revised");
    expect(second.annotations.map((a) => a.body)).toEqual([former]);
    // The comment itself changed in Zotero: it comes in as it reads there.
    zoteroChange(113, 3, (db) => db.prepare("UPDATE itemAnnotations SET comment = ? WHERE itemID = 113").run("Compare <i>Chapter 3</i>:\nprices"));
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(byZoteroKey(await sources(p), "ARTICLE2").annotations.map((a) => a.body)).toEqual(["Compare Chapter 3:\nprices"]);
  });

  it("FR-1022: people an earlier import read as contributors stay as they are until they change in Zotero", async () => {
    await withMore();
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const first = byZoteroKey(await sources(p), "VIDEO222");
    // As an import before FR-1022 stored them, on the source and in Zotero's evidence.
    const former = first.source.creators.map((c) => ({ ...c, role: "contributor" as const }));
    await changeAnnotations(p, first.source.id, (sf) => ({
      ...sf,
      source: { ...sf.source, creators: former },
      fieldEvidence: sf.fieldEvidence.map((e) => (e.field === "/creators" ? { ...e, value: former } : e)),
    }));
    zoteroChange(106, 2, (db) => setTitle(db, 106, "Lagos at Dawn, restored"));
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    expect((await h.done).counts).toMatchObject({ created: 0, updated: 1 });
    const second = byZoteroKey(await sources(p), "VIDEO222");
    expect(titleOf(second)).toBe("Lagos at Dawn, restored");
    expect(second.source.creators).toEqual(former);
    expect((await bulk.batchReport(p.id, h.batchId)).keptFields).toEqual([]);
    // One of them taken off in Zotero: the list comes in, as it is read now.
    zoteroChange(106, 3, (db) => db.prepare("DELETE FROM itemCreators WHERE itemID = 106 AND orderIndex = 1").run());
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(byZoteroKey(await sources(p), "VIDEO222").source.creators).toEqual([{ family: "Nwosu", given: "Ada", role: "author" }]);
  });

  it("FR-1044: a PDF that was missing at the first import comes in once it has arrived, and its highlights get their places", async () => {
    const p = await project();
    const bulk = bulkImport();
    const run = async () => {
      const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
      return { id: h.batchId, counts: (await h.done).counts };
    };
    const pdf = await readFile(fx.storagePdf);
    await rm(fx.storagePdf);
    const first = await run();
    expect((await bulk.batchReport(p.id, first.id)).fileNotes).toEqual([{ item: "zotero:AAAA1111", note: FILE_NOTES.missing }]);
    const a0 = byZoteroKey(await sources(p), "AAAA1111");
    expect(a0.assets).toEqual([]);
    expect(a0.annotations.flatMap((a) => a.anchors)).toEqual([]);
    // Still missing: nothing to do.
    expect((await run()).counts).toMatchObject({ created: 0, updated: 0, unchanged: 5, failed: 0 });

    // It arrives as Zotero brings it: three columns of the attachment change, and neither a time nor a version of any item.
    await mkdir(dirname(fx.storagePdf), { recursive: true });
    await writeFile(fx.storagePdf, pdf);
    zoteroEdit((db) => db.prepare("UPDATE itemAttachments SET syncState = 2, storageModTime = 1717228800000, storageHash = ? WHERE itemID = 7").run(createHash("md5").update(pdf).digest("hex")));
    expect((await run()).counts).toMatchObject({ created: 0, updated: 1, unchanged: 4, failed: 0 });
    const a1 = byZoteroKey(await sources(p), "AAAA1111");
    expect(a1.source.id).toBe(a0.source.id);
    expect(a1.assets).toHaveLength(1);
    const places = (k: string) => a1.annotations.find((x) => x.externalKey === `zotero:${k}`)!.anchors;
    expect(places("ANNO0001")).toEqual([expect.objectContaining({ kind: "pdf", assetId: a1.assets[0]!.id, page: 1 })]);
    expect(places("ANNO0002")).toEqual([expect.objectContaining({ kind: "pdf", assetId: a1.assets[0]!.id, page: 3 })]);
    expect((await run()).counts).toMatchObject({ created: 0, updated: 0, unchanged: 5, failed: 0 });
  });

  it("FR-1044: of two missing PDFs, the second comes in when it arrives, and the first when it arrives later", async () => {
    zoteroEdit((db) => {
      const item = db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (?, (SELECT itemTypeID FROM itemTypes WHERE typeName = 'attachment'), 1, ?, 1, '2024-05-01 10:00:00', '2024-05-01 10:00:00', '2024-05-01 10:00:00')");
      const att = db.prepare("INSERT INTO itemAttachments (itemID, parentItemID, linkMode, contentType, path) VALUES (?, 3, 0, 'application/pdf', ?)");
      for (const [id, key, path] of [[40, "TWOPDF01", "storage:first.pdf"], [41, "TWOPDF02", "storage:second.pdf"]] as const) {
        item.run(id, key);
        att.run(id, path);
      }
    });
    const p = await project();
    const bulk = bulkImport();
    const run = async () => (await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done).counts;
    await run();
    expect(byZoteroKey(await sources(p), "CCCC3333").assets).toEqual([]);
    expect(await run()).toMatchObject({ created: 0, updated: 0, unchanged: 5, failed: 0 });
    await mkdir(join(dataDir, "storage", "TWOPDF02"), { recursive: true });
    await writeFile(join(dataDir, "storage", "TWOPDF02", "second.pdf"), await buildPdf({ extra: "second of two" }));
    expect(await run()).toMatchObject({ created: 0, updated: 1, unchanged: 4, failed: 0 });
    expect(byZoteroKey(await sources(p), "CCCC3333").assets).toHaveLength(1);
    // One file is there and one still missing: nothing to do, until that one arrives too.
    expect(await run()).toMatchObject({ created: 0, updated: 0, unchanged: 5, failed: 0 });
    // The other one goes at the same time: one is missing before and after, but not the same.
    await rm(join(dataDir, "storage", "TWOPDF02", "second.pdf"));
    await mkdir(join(dataDir, "storage", "TWOPDF01"), { recursive: true });
    await writeFile(join(dataDir, "storage", "TWOPDF01", "first.pdf"), await buildPdf({ extra: "first of two" }));
    expect(await run()).toMatchObject({ created: 0, updated: 1, unchanged: 4, failed: 0 });
    expect(byZoteroKey(await sources(p), "CCCC3333").assets).toHaveLength(2);
  });

  it("FR-1044: a file that is no longer in Zotero's folder takes nothing away here, also when its item changed in Zotero", async () => {
    const p = await project();
    const bulk = bulkImport();
    const run = async () => (await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done).counts;
    await run();
    const a0 = byZoteroKey(await sources(p), "AAAA1111");
    expect(a0.annotations.filter((a) => a.anchors.length)).toHaveLength(2);
    await rm(fx.storagePdf);
    expect(await run()).toMatchObject({ created: 0, updated: 0, unchanged: 5, failed: 0 });
    zoteroEdit((db) => {
      setTitle(db, 1, "Feeding the City, revised");
      db.prepare("UPDATE items SET version = 6, clientDateModified = '2024-06-01 08:00:00' WHERE itemID = 1").run();
    });
    expect(await run()).toMatchObject({ created: 0, updated: 1, unchanged: 4, failed: 0 });
    const a1 = byZoteroKey(await sources(p), "AAAA1111");
    expect(titleOf(a1)).toBe("Feeding the City, revised");
    expect(a1.assets).toEqual(a0.assets);
    expect(a1.annotations).toEqual(a0.annotations); // the highlights keep their places
  });

  const DELETED_NOTE = /^1 item you deleted here was not re-imported/u;
  const DEFERRED_NOTE =
    "Not imported from Zotero: 1 standalone note, 1 attachment note, 1 linked URL, 1 image embedded in a note, 1 linked file relative to Zotero's base folder (not given).";

  it("dry run and report count the kinds that are not imported (no paths)", async () => {
    const p = await project();
    const bulk = bulkImport();
    expect((await bulk.dryRun(p.id, zoteroLocalAdapter(dataDir))).notes).toContain(DEFERRED_NOTE);
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await h.done;
    expect((await bulk.batchReport(p.id, h.batchId)).notes).toContain(DEFERRED_NOTE);
  });

  it("FR-132 (R474 M5): the note that what was taken away in Zotero stays here is said only where it can matter: a dry run once items came in before, a run that took an item changed in Zotero", async () => {
    const p = await project();
    const bulk = bulkImport();
    const said = (notes: string[]) => notes.includes(ZOTERO_NOTES.removalsKept("zotero-local"));
    expect(ZOTERO_NOTES.removalsKept("zotero-local")).toBe(
      "When an item comes in from Zotero again, what was taken away there is not taken away here: a tag taken off, an annotation deleted or a collection the item was taken out of stays as it is here. An item put into another collection in Zotero is not put into it here.",
    );
    // A first import: no item can come in again.
    expect(said((await bulk.dryRun(p.id, zoteroLocalAdapter(dataDir))).notes)).toBe(false);
    const first = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await first.done;
    expect(said((await bulk.batchReport(p.id, first.batchId)).notes)).toBe(false);
    expect(said((await bulk.dryRun(p.id, zoteroLocalAdapter(dataDir))).notes)).toBe(true);
    // Nothing changed in Zotero: nothing there could have been taken away.
    const same = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await same.done;
    expect(said((await bulk.batchReport(p.id, same.batchId)).notes)).toBe(false);
    zoteroEdit((db) => db.prepare("UPDATE items SET version = 9, clientDateModified = '2024-06-01 08:00:00' WHERE itemID = 1").run());
    const again = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await again.done;
    expect(said((await bulk.batchReport(p.id, again.batchId)).notes)).toBe(true);
    expect(await readFile(join(lib.root, p.folder, "imports", "batch-0003", "report.md"), "utf8")).toContain(`- ${ZOTERO_NOTES.removalsKept("zotero-local")}`);
  });

  it("R73: a source deleted here is not re-imported (report note); includeDeleted brings it back and clears the tombstone", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const c = byZoteroKey(await sources(p), "CCCC3333");
    await repo.deleteSource(p.id, c.source.id);
    // The tombstone holds an HMAC, never the key.
    const tomb = await readFile(join(lib.root, p.folder, "imports", "deleted-items.json"), "utf8");
    expect(tomb).not.toContain("CCCC3333");
    expect(JSON.parse(tomb).zotero).toHaveLength(1);

    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    expect((await h.done).counts).toMatchObject({ created: 0, needsReview: 0, unchanged: 4, deletedHere: 1 });
    expect(repo.listSourceIds(p.id)).toHaveLength(4);
    expect((await bulk.batchReport(p.id, h.batchId)).notes.some((n) => DELETED_NOTE.test(n))).toBe(true);

    const back = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), { ...approve(), includeDeleted: true })).done;
    expect(back.counts.created + back.counts.needsReview).toBe(1);
    expect(byZoteroKey(await sources(p), "CCCC3333")).toBeDefined();
    expect(JSON.parse(await readFile(join(lib.root, p.folder, "imports", "deleted-items.json"), "utf8")).zotero).toEqual([]);
    expect((await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done).counts).toMatchObject({ unchanged: 5, created: 0 });
  });

  it("R73: undoing a batch is not a deletion: its items import again", async () => {
    const p = await project();
    const bulk = bulkImport();
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await h.done;
    expect((await bulk.undoBatch(p.id, h.batchId)).removedSources).toBe(5);
    const again = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(again.counts.created + again.counts.needsReview).toBe(5);
    expect(repo.listSourceIds(p.id)).toHaveLength(5);
  });

  it("R73: in an encrypted project the tombstone file is sealed", async () => {
    const p = await project(true);
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    await repo.deleteSource(p.id, byZoteroKey(await sources(p), "CCCC3333").source.id);
    const dir = join(lib.root, p.folder, "imports");
    expect(await readdir(dir)).toContain("deleted-items.json.enc");
    expect(await readdir(dir)).not.toContain("deleted-items.json");
    const raw = (await readFile(join(dir, "deleted-items.json.enc"))).toString("latin1");
    expect(raw).not.toContain("zotero");
    expect(raw).not.toContain("CCCC3333");
    const r = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(r.counts).toMatchObject({ created: 0, needsReview: 0, unchanged: 4 });
  });

  // ---- R74 (engine review round 1) ----
  const locGov = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
sharing:
  locationMetadata: coarsen
captureMethods: [zotero_import]
processing:
  metadata_lookup: []
`;
  const auditEvents = async (p: Project): Promise<AuditEvent[]> => {
    const dir = join(lib.root, p.folder, "audit");
    const out: AuditEvent[] = [];
    for (const f of (await readdir(dir)).sort()) {
      for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
    }
    return out;
  };
  const projectWith = async (gov: string, encrypted: boolean): Promise<Project> =>
    (await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: gov, encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false } }))
      .project;
  const bumpItem = (db: Database.Database, id: number, at: string) => db.prepare("UPDATE items SET clientDateModified = ? WHERE itemID = ?").run(at, id);
  /** Edits an annotation the way the app would (one governed change). */
  const editAnnotation = async (p: Project, sourceId: string, externalKey: string, body: string) =>
    importChange(repo, p.id, { action: "store", store: { identifiable: true, hasLocation: false, legalBasis: "legitimate interest; Zotero library" } }, async (ops) => {
      const cur = await ops.readSource(sourceId);
      await ops.writeSource(cur, { ...cur, annotations: cur.annotations.map((a) => (a.externalKey === externalKey ? { ...a, body } : a)) });
    }, { op: "test.edit-annotation" });

  it("R74 I1 / R83: a located file added in Zotero after the first import is added on re-run with a coarsened proxy pending (coarsen, encrypted)", async () => {
    const p = await projectWith(locGov, true);
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    await mkdir(join(dataDir, "storage", "TIFFKEY1"), { recursive: true });
    await buildCameraTiff(join(dataDir, "storage", "TIFFKEY1", "photo.tif"));
    zoteroEdit((db) => {
      db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (30, 2, 1, 'TIFFKEY1', 1, '2024-07-01 08:00:00', '2024-07-01 08:00:00', '2024-07-01 08:00:00')").run();
      db.prepare("INSERT INTO itemAttachments (itemID, parentItemID, linkMode, contentType, path) VALUES (30, 3, 0, 'image/tiff', 'storage:photo.tif')").run();
    });
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    const r = await h.done;
    expect(r.counts.failed).toBe(0);
    expect(r.counts.updated).toBe(1);
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.failures).toEqual([]);
    expect(report.notes).toContain(LOCATION_REASON);
    const sf = byZoteroKey(await sources(p), "CCCC3333");
    const photo = sf.assets.find((a) => a.kind === "image")!;
    expect(photo.encrypted).toBe(true);
    expect(sf.pendingProxies?.map((j) => [j.type, j.location, j.assetId])).toEqual([["image.proxy", "coarsen", photo.id]]);
    const store = (await auditEvents(p)).filter((e) => e.action === "store" && e.entity?.id === sf.source.id).pop()!;
    expect(store.decision?.conditions).toContainEqual({ type: "location", mode: "coarsen" });
  });

  it("R85 I1: undoing the re-run that added a located photo also removes its viewing proxy and pending jobs", async () => {
    const et = new ExifTool({ maxProcs: 1 });
    const closers: Array<() => Promise<void> | void> = [];
    try {
      const w = await stubWorker(proxyStub(et), { closers, pollsUntilDone: 1 });
      const proxies = new ProxyQueue({ repo, worker: new WorkerClient({ repo, worker: w, pollMs: 5 }) });
      const p = await projectWith(locGov, true);
      const bulk = createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle, proxies });
      await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
      await mkdir(join(dataDir, "storage", "TIFFKEY1"), { recursive: true });
      await buildCameraTiff(join(dataDir, "storage", "TIFFKEY1", "photo.tif"));
      zoteroEdit((db) => {
        db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (30, 2, 1, 'TIFFKEY1', 1, '2024-07-01 08:00:00', '2024-07-01 08:00:00', '2024-07-01 08:00:00')").run();
        db.prepare("INSERT INTO itemAttachments (itemID, parentItemID, linkMode, contentType, path) VALUES (30, 3, 0, 'image/tiff', 'storage:photo.tif')").run();
      });
      const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
      expect((await h.done).counts.updated).toBe(1);
      await proxies.idle();
      const withProxy = byZoteroKey(await sources(p), "CCCC3333");
      const proxy = withProxy.assets.find((a) => a.kind === "proxy")!;
      expect(proxy).toBeDefined();
      expect(existsSync(join(lib.root, ...proxy.path.split("/")))).toBe(true);
      await bulk.undoBatch(p.id, h.batchId);
      const after = byZoteroKey(await sources(p), "CCCC3333");
      expect(after.assets.filter((a) => a.kind === "image" || a.kind === "proxy")).toEqual([]);
      expect(after.pendingProxies ?? []).toEqual([]);
      expect(existsSync(join(lib.root, ...proxy.path.split("/")))).toBe(false);
    } finally {
      for (const c of closers) await c();
      await et.end();
    }
  });

  it("R85 I1: a pending proxy whose original was removed by undo is dropped, never recorded", async () => {
    const p = await projectWith(locGov, true);
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    await mkdir(join(dataDir, "storage", "TIFFKEY1"), { recursive: true });
    await buildCameraTiff(join(dataDir, "storage", "TIFFKEY1", "photo.tif"));
    zoteroEdit((db) => {
      db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (30, 2, 1, 'TIFFKEY1', 1, '2024-07-01 08:00:00', '2024-07-01 08:00:00', '2024-07-01 08:00:00')").run();
      db.prepare("INSERT INTO itemAttachments (itemID, parentItemID, linkMode, contentType, path) VALUES (30, 3, 0, 'image/tiff', 'storage:photo.tif')").run();
    });
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await h.done;
    expect(byZoteroKey(await sources(p), "CCCC3333").pendingProxies).toHaveLength(1);
    await bulk.undoBatch(p.id, h.batchId);
    expect(byZoteroKey(await sources(p), "CCCC3333").pendingProxies ?? []).toEqual([]);
  });

  it("R74 I2: an unreadable (truncated) deletion record fails closed until reset; the reset is audited", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    await repo.deleteSource(p.id, byZoteroKey(await sources(p), "CCCC3333").source.id);
    const file = join(lib.root, p.folder, "imports", "deleted-items.json");
    await writeFile(file, (await readFile(file)).subarray(0, 10));
    // A re-import refuses even before any other deletion.
    await expect(bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).rejects.toThrow(DELETED_UNREADABLE);
    // A deletion moves the unreadable file aside, raises the warning and starts a new record.
    await repo.deleteSource(p.id, byZoteroKey(await sources(p), "DDDD4444").source.id);
    expect((await readdir(join(lib.root, p.folder, "imports"))).some((n) => n.startsWith("deleted-items.unreadable-"))).toBe(true);
    expect(await projectWarnings(repo, p.id)).toContain("deleted-records-unreadable");
    await expect(bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).rejects.toThrow(DELETED_UNREADABLE);
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), { ...approve(), resetDeletedRecords: true });
    const r = await h.done;
    expect(await projectWarnings(repo, p.id)).not.toContain("deleted-records-unreadable");
    // The record of DDDD4444 (written after the reset point) stands; CCCC3333's was lost and it comes back.
    expect(r.counts).toMatchObject({ created: 1, deletedHere: 1 });
    const events = (await readdir(join(lib.root, p.folder, "audit"))).length;
    expect(events).toBeGreaterThan(0);
    const audit = (await Promise.all((await readdir(join(lib.root, p.folder, "audit"))).map((f) => readFile(join(lib.root, p.folder, "audit", f), "utf8")))).join("\n");
    expect(audit).toContain("import.reset-deleted-records");
  });

  it("R74 I2: a sealed deletion record with the wrong key id fails closed", async () => {
    const p = await project(true);
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    await repo.deleteSource(p.id, byZoteroKey(await sources(p), "CCCC3333").source.id);
    const file = join(lib.root, p.folder, "imports", "deleted-items.json.enc");
    await writeFile(file, await encryptBytes(new Uint8Array(32).fill(7), randomUUID(), JSON.stringify({ secret: "0".repeat(64), zotero: [] })));
    await expect(bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).rejects.toThrow(DELETED_UNREADABLE);
    const r = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), { ...approve(), resetDeletedRecords: true })).done;
    expect(r.counts.created).toBe(1);
  });

  it("R74 I3: undoing an includeDeleted batch puts the deletion records back", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    await repo.deleteSource(p.id, byZoteroKey(await sources(p), "CCCC3333").source.id);
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), { ...approve(), includeDeleted: true });
    expect((await h.done).counts.created).toBe(1);
    await bulk.undoBatch(p.id, h.batchId);
    expect(repo.listSourceIds(p.id)).toHaveLength(4);
    const again = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(again.counts).toMatchObject({ created: 0, needsReview: 0, deletedHere: 1 });
  });

  it("FR-1185: undoing an includeDeleted batch puts back every deletion that was recorded, not only one", async () => {
    const p = await project();
    const bulk = bulkImport();
    const h1 = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), { ...approve(), autoAcceptThreshold: 1 });
    await h1.done;
    const c = byZoteroKey(await sources(p), "CCCC3333");
    // Recorded once by the review's skip, once more by hand.
    await bulk.decideReview(p.id, (await bulk.listReview(p.id, h1.batchId)).find((e) => e.sourceId === c.source.id)!.id, { action: "skip" });
    const { importBatchId: _b, ...provenance } = c.source.provenance;
    const again = await repo.createSource(p.id, { ...c.source, id: undefined } as never, [], { provenance });
    await repo.deleteSource(p.id, again.source.id);
    const list = async () => Object.values((JSON.parse(await readFile(join(lib.root, p.folder, "imports", "deleted-items.json"), "utf8")) as { counts: Record<string, number> }).counts);
    expect(await list()).toEqual([2]);
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), { ...approve(), includeDeleted: true });
    await h.done;
    expect(await list()).toEqual([]);
    await bulk.undoBatch(p.id, h.batchId);
    expect(await list()).toEqual([2]);
    // The import with the skip undone too: the deletion by hand still holds.
    await bulk.undoBatch(p.id, h1.batchId);
    expect(await list()).toEqual([1]);
  });

  it("R74 I3: undoing a batch takes back the deletion records its review skip and merge decisions wrote", async () => {
    const p = await project();
    const bulk = bulkImport();
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), { ...approve(), autoAcceptThreshold: 1 });
    expect((await h.done).counts.needsReview).toBe(5);
    const review = await bulk.listReview(p.id, h.batchId);
    const sid = (k: string) => byZoteroKey(sourcesNow, k).source.id;
    let sourcesNow = await sources(p);
    const entryFor = (k: string) => review.find((e) => e.sourceId === sid(k))!;
    await bulk.decideReview(p.id, entryFor("CCCC3333").id, { action: "skip" });
    sourcesNow = await sources(p);
    await bulk.decideReview(p.id, entryFor("DDDD4444").id, { action: "merge", sourceId: sid("EEEE5555") });
    expect(JSON.parse(await readFile(join(lib.root, p.folder, "imports", "deleted-items.json"), "utf8")).zotero).toHaveLength(2);
    await bulk.undoBatch(p.id, h.batchId);
    expect(JSON.parse(await readFile(join(lib.root, p.folder, "imports", "deleted-items.json"), "utf8")).zotero).toEqual([]);
    const again = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(again.counts.created + again.counts.needsReview).toBe(5);
  });

  it("R74 I4: annotations live in annotations.json (count in source.json), capped per source; an unrelated edit does not rewrite them", async () => {
    zoteroEdit((db) => {
      const item = db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (?, 1, 1, ?, 1, '2024-05-03 09:00:00', '2024-05-03 09:00:00', '2024-05-03 09:00:00')");
      const ann = db.prepare("INSERT INTO itemAnnotations (itemID, parentItemID, type, authorName, text, comment, color, pageLabel, sortIndex, position, isExternal) VALUES (?, 7, 1, '', ?, '', '#ffd400', '1', '00000|000000|00000', ?, 0)");
      db.transaction(() => {
        for (let i = 0; i < 10_050; i++) {
          item.run(1000 + i, `H${String(i).padStart(7, "0")}`);
          ann.run(1000 + i, `highlight ${i}`, JSON.stringify({ pageIndex: 0, rects: [[1, 2, 3, 4]] }));
        }
      })();
    });
    const p = await project();
    const bulk = bulkImport();
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await h.done;
    const a = byZoteroKey(await sources(p), "AAAA1111");
    expect(a.annotations).toHaveLength(10_000);
    const folder = join(lib.root, a.source.folder);
    const sourceJson = JSON.parse(await readFile(join(folder, "source.json"), "utf8"));
    expect(sourceJson.annotations).toEqual([]);
    expect(sourceJson.annotationCount).toBe(10_000);
    const annFile = join(folder, "annotations.json");
    expect(JSON.parse(await readFile(annFile, "utf8"))).toHaveLength(10_000);
    expect((await bulk.batchReport(p.id, h.batchId)).notes).toContain("53 annotations over the per-source limit (10,000 annotations or 16 MB of text) were not imported.");
    const mtime = (await stat(annFile)).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    await repo.updateSource(p.id, a.source.id, { title: { variants: [{ lang: "en", kind: "original", value: "Renamed" }] } });
    expect((await stat(annFile)).mtimeMs).toBe(mtime);
    expect((await repo.getSource(p.id, a.source.id)).annotations).toHaveLength(10_000);
  }, 120_000);

  it("R74 I4: annotations still inside an older source.json move to annotations.json on the next write", async () => {
    const p = await project();
    await (await bulkImport().startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const a = byZoteroKey(await sources(p), "AAAA1111");
    const folder = join(lib.root, a.source.folder);
    const old = JSON.parse(await readFile(join(folder, "source.json"), "utf8"));
    const anns = JSON.parse(await readFile(join(folder, "annotations.json"), "utf8"));
    delete old.annotationCount;
    delete old.annotationsSha256;
    await writeFile(join(folder, "source.json"), JSON.stringify({ ...old, annotations: anns }));
    await rm(join(folder, "annotations.json"));
    expect((await repo.getSource(p.id, a.source.id)).annotations).toHaveLength(3);
    await repo.updateSource(p.id, a.source.id, { publisher: "Somebody" });
    expect(JSON.parse(await readFile(join(folder, "source.json"), "utf8")).annotations).toEqual([]);
    expect(JSON.parse(await readFile(join(folder, "annotations.json"), "utf8"))).toHaveLength(3);
  });

  it("R74 M1: deleting a source logs its annotations' removal in the change log", async () => {
    const p = await project();
    await (await bulkImport().startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const a = byZoteroKey(await sources(p), "AAAA1111");
    await repo.deleteSource(p.id, a.source.id);
    const dir = join(lib.root, p.folder, "changes");
    const lines = (await Promise.all((await readdir(dir)).map((f) => readFile(join(dir, f), "utf8")))).join("\n").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const removed = lines.filter((c) => c.entity.type === "annotation" && c.op === "delete").map((c) => c.entity.id).sort();
    expect(removed).toEqual(a.annotations.map((x) => x.id).sort());
  });

  it("re-import updates an imported note still as Zotero left it; one edited here is kept and reported", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    zoteroEdit((db) => {
      db.prepare("UPDATE itemNotes SET note = '<p>Revised reading notes</p>' WHERE itemID = 8").run();
      bumpItem(db, 8, "2024-07-02 08:00:00");
      db.prepare("UPDATE itemAnnotations SET comment = 'key claim, revised' WHERE itemID = 9").run();
      bumpItem(db, 9, "2024-07-02 08:00:00");
    });
    const a0 = byZoteroKey(await sources(p), "AAAA1111");
    await editAnnotation(p, a0.source.id, "zotero:ANNO0001", "my own comment");
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    expect((await h.done).counts.updated).toBe(1);
    const a = byZoteroKey(await sources(p), "AAAA1111");
    expect(a.annotations.find((x) => x.externalKey === "zotero:NOTE0001")?.body).toBe("Revised reading notes");
    expect(a.annotations.find((x) => x.externalKey === "zotero:ANNO0001")?.body).toBe("my own comment");
    expect((await bulk.batchReport(p.id, h.batchId)).keptFields).toEqual([{ item: "zotero:AAAA1111", fields: ["highlight on page 1 (changed here, kept)"] }]);
    // Undo puts the note back as it was.
    await bulk.undoBatch(p.id, h.batchId);
    expect(byZoteroKey(await sources(p), "AAAA1111").annotations.find((x) => x.externalKey === "zotero:NOTE0001")?.body).toContain("Reading notes");
  });

  // ---- Task 58: the text of imported annotations is searchable (R74) ----
  const find = (p: Project, text: string) => search(handle.db, { projectId: p.id, text });

  it("Task 58: a search finds a source by its imported annotations' text, comment and notes; a re-import's change and each undo follow", async () => {
    const p = await project();
    const bulk = bulkImport();
    const first = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await first.done;
    const a = byZoteroKey(await sources(p), "AAAA1111");
    const viaAnnotation = [expect.objectContaining({ id: a.source.id, matchedIn: "annotation" })];
    expect(find(p, "claim").items).toEqual(viaAnnotation); // ANNO0001's comment
    expect(find(p, "check the numbers").items).toEqual(viaAnnotation); // ANNO0002's comment
    expect(find(p, "dataset").items).toEqual(viaAnnotation); // the child note
    expect(find(p, "informal").items.find((i) => i.id === a.source.id)).not.toHaveProperty("matchedIn"); // in the title too

    // Zotero's comment changes; the re-import updates the annotation and the index.
    zoteroEdit((db) => {
      db.prepare("UPDATE itemAnnotations SET comment = 'key assertion' WHERE itemID = 9").run();
      bumpItem(db, 9, "2024-07-02 08:00:00");
    });
    const second = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    expect((await second.done).counts.updated).toBe(1);
    expect(find(p, "assertion").items).toEqual(viaAnnotation);
    expect(find(p, "claim").total).toBe(0);

    // Undo the update: the comment, and the index, are as before.
    await bulk.undoBatch(p.id, second.batchId);
    expect(find(p, "claim").items).toEqual(viaAnnotation);
    expect(find(p, "assertion").total).toBe(0);
    // Undo the import: nothing of it is found.
    await bulk.undoBatch(p.id, first.batchId);
    expect(find(p, "claim").total).toBe(0);
    expect(find(p, "dataset").total).toBe(0);
  });

  it("Task 58: an encrypted project's imported annotations are searchable while it is unlocked only", async () => {
    const p = await project(true);
    await (await bulkImport().startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const a = byZoteroKey(await sources(p), "AAAA1111");
    expect(find(p, "numbers").items).toEqual([expect.objectContaining({ id: a.source.id, matchedIn: "annotation" })]);
    repo.lockProject(p.id);
    expect(find(p, "numbers").total).toBe(0);
    expect(handle.db.prepare("SELECT COUNT(*) AS n FROM main.source_text WHERE project_id = ?").get(p.id)).toEqual({ n: 0 });
    await repo.unlockProject(p.id, "pw");
    expect(find(p, "numbers").items).toEqual([expect.objectContaining({ id: a.source.id, matchedIn: "annotation" })]);
  });

  it("Task 58: a source holding the cap's worth of annotations (10,000, ~16 MB of text) imports, edits, rebuilds and searches in reasonable time; its first 2 MB are searchable", async () => {
    const filler = (i: number, n: number) => {
      const words = ["market", "vendor", "street", "policy", "memory", "kitchen", "harvest", "ledger", "rumour", "ration"];
      let s = "";
      for (let j = 0; s.length < n; j++) s += `${words[(i + j) % 10]}${(i * 31 + j) % 9973} `;
      return s.slice(0, n);
    };
    zoteroEdit((db) => {
      const item = db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (?, 1, 1, ?, 1, '2024-05-03 09:00:00', '2024-05-03 09:00:00', '2024-05-03 09:00:00')");
      const ann = db.prepare("INSERT INTO itemAnnotations (itemID, parentItemID, type, authorName, text, comment, color, pageLabel, sortIndex, position, isExternal) VALUES (?, 7, 1, '', ?, ?, '#ffd400', '1', '00000|000000|00000', ?, 0)");
      db.transaction(() => {
        for (let i = 0; i < 9_998; i++) {
          item.run(1000 + i, `H${String(i).padStart(7, "0")}`);
          ann.run(1000 + i, `okapi${i} ${filler(i, 780)}`, `comment${i} ${filler(i + 1, 780)}`, JSON.stringify({ pageIndex: 0, rects: [[1, 2, 3, 4]] }));
        }
      })();
    });
    const p = await project();
    const bulk = bulkImport();
    const times: Record<string, number> = {};
    let t = performance.now();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    times.import = performance.now() - t;
    const a = byZoteroKey(await sources(p), "AAAA1111");
    expect(a.annotations).toHaveLength(10_000);
    const chars = a.annotations.reduce((n, x) => n + (x.quote?.length ?? 0) + (x.body?.length ?? 0), 0);
    expect(chars).toBeGreaterThan(15_000_000);
    t = performance.now();
    const hit = find(p, "okapi1000 comment1000");
    times.search = performance.now() - t;
    // The first 2 MB are searchable (R161 b), and the source says only part of them is.
    expect(hit.items).toEqual([expect.objectContaining({ id: a.source.id, matchedIn: "annotation", annotationsPartial: true })]);
    expect(find(p, "okapi9997").total).toBe(0);
    t = performance.now();
    await repo.updateSource(p.id, a.source.id, { title: { variants: [{ lang: "en", kind: "original", value: "Renamed" }] } });
    times.edit = performance.now() - t;
    expect(find(p, "okapi1000").total).toBe(1);
    const row = () =>
      handle.db
        .prepare("SELECT c.seq, c.sha256, a.annotations, a.annotation_bigrams FROM main.annotation_chunks c JOIN main.annotation_text a ON a.rowid = c.fts_rowid WHERE c.source_id = ? ORDER BY c.seq")
        .all(a.source.id);
    const before = row();
    t = performance.now();
    await rebuildIndex(handle, ring, lib);
    times.rebuild = performance.now() - t;
    expect(row()).toEqual(before);
    expect(find(p, "okapi0 comment0").items).toEqual([expect.objectContaining({ id: a.source.id, matchedIn: "annotation" })]);
    expect(find(p, "renamed").items).toEqual([expect.objectContaining({ id: a.source.id })]);
    console.log(`Task 58 cap test (ms): ${JSON.stringify(Object.fromEntries(Object.entries(times).map(([k, v]) => [k, Math.round(v)])))}`);
    // Generous ceilings for a loaded shared machine; the times are reported above.
    expect(times.edit).toBeLessThan(15_000);
    expect(times.rebuild).toBeLessThan(30_000);
    expect(times.search).toBeLessThan(5_000);
  }, 300_000);

  it("R74 M3: undo keeps an annotation the user edited after the update added it, and says so", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    zoteroEdit((db) => {
      db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (21, 3, 1, 'NOTE0002', 1, '2024-06-02 08:00:00', '2024-06-02 08:00:00', '2024-06-02 08:00:00')").run();
      db.prepare("INSERT INTO itemNotes (itemID, parentItemID, note, title) VALUES (21, 1, '<p>second thoughts</p>', 'second')").run();
    });
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await h.done;
    const a = byZoteroKey(await sources(p), "AAAA1111");
    await editAnnotation(p, a.source.id, "zotero:NOTE0002", "second thoughts, edited");
    const u = await bulk.undoBatch(p.id, h.batchId);
    expect(byZoteroKey(await sources(p), "AAAA1111").annotations.find((x) => x.externalKey === "zotero:NOTE0002")?.body).toBe("second thoughts, edited");
    expect(u.kept).toContainEqual(expect.objectContaining({ kind: "annotation", sourceId: a.source.id }));
  });

  it("R74 M4: a source deleted while a run is going is not brought back by that run", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const inner = zoteroLocalAdapter(dataDir);
    const c = byZoteroKey(await sources(p), "CCCC3333").source.id;
    const adapter: ImportSourceAdapter = {
      ...inner,
      async *scan(signal, sctx) {
        for await (const item of inner.scan(signal, sctx)) {
          if (item.key === "zotero:CCCC3333") await repo.deleteSource(p.id, c);
          yield item;
        }
      },
    };
    const r = await (await bulk.startBatch(p.id, adapter, approve())).done;
    expect(r.counts).toMatchObject({ created: 0, needsReview: 0, deletedHere: 1 });
  });

  it("R74 M5: a Zotero item merged into another source is remembered there; deleting that source keeps it deleted", async () => {
    const p = await projectWith(GOV.replace("captureMethods: [zotero_import]", "captureMethods: [zotero_import, refman_import]").replace('zotero-import: "legitimate interest; Zotero library"', 'zotero-import: "legitimate interest; Zotero library"\n    refman-import: "legitimate interest; references"'), false);
    const bulk = bulkImport();
    const bib = join(tmp, "own.bib");
    await writeFile(bib, "@article{mine, title={Feeding the City: Informal Markets in Lagos}, author={Okafor, Ngozi}, year={2024}, doi={10.5555/ao.urban.2024.017}}\n");
    await (await bulk.startBatch(p.id, bibtexAdapter(bib))).done;
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    expect((await h.done).counts.merged).toBe(1);
    const mine = (await sources(p)).find((sf) => sf.source.citationKey === "mine")!;
    // R76: kept on the source file, never in provenance.
    expect(mine.mergedExternalKeys).toEqual({ zotero: ["AAAA1111"] });
    expect(mine.source.provenance.externalKeys?.zoteroMergedKeys).toBeUndefined();
    await repo.deleteSource(p.id, mine.source.id);
    const r = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(r.counts).toMatchObject({ created: 0, needsReview: 0, deletedHere: 1 });
  });

  it("R76: undoing the merge takes the merged Zotero key off again", async () => {
    const p = await projectWith(GOV.replace("captureMethods: [zotero_import]", "captureMethods: [zotero_import, refman_import]").replace('zotero-import: "legitimate interest; Zotero library"', 'zotero-import: "legitimate interest; Zotero library"\n    refman-import: "legitimate interest; references"'), false);
    const bulk = bulkImport();
    const bib = join(tmp, "own.bib");
    await writeFile(bib, "@article{mine, title={Feeding the City: Informal Markets in Lagos}, author={Okafor, Ngozi}, year={2024}, doi={10.5555/ao.urban.2024.017}}\n");
    await (await bulk.startBatch(p.id, bibtexAdapter(bib))).done;
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    await h.done;
    await bulk.undoBatch(p.id, h.batchId);
    const mine = (await sources(p)).find((sf) => sf.source.citationKey === "mine")!;
    expect(mine.mergedExternalKeys?.zotero ?? []).toEqual([]);
  });

  it("R76: provenance cannot be changed after creation, through a merge or any import change", async () => {
    const p = await project();
    await (await bulkImport().startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const a = byZoteroKey(await sources(p), "AAAA1111");
    const before = await readFile(join(lib.root, a.source.folder, "source.json"), "utf8");
    const req = { action: "store" as const, store: { identifiable: true, hasLocation: false, legalBasis: "legitimate interest; Zotero library" } };
    // Through a merge (applyMerge's result, provenance altered on the way).
    await expect(
      importChange(repo, p.id, req, async (ops) => {
        const cur = await ops.readSource(a.source.id);
        const merged = applyMerge(cur, [], [], [], ops.tx.at, ops.tx.actor, [], ["ZZZZ9999"]);
        const next = { ...merged.next, source: { ...merged.next.source, provenance: { ...merged.next.source.provenance, externalKeys: { ...merged.next.source.provenance.externalKeys, zoteroMergedKeys: "ZZZZ9999" } } } };
        await ops.writeSource(cur, next);
      }, { op: "test.merge" }),
    ).rejects.toBeInstanceOf(ImmutableProvenanceError);
    // Through any import change writing the source.
    for (const change of [
      (p0: SourceFile["source"]["provenance"]) => ({ ...p0, captureMethod: "manual_upload" as const }),
      (p0: SourceFile["source"]["provenance"]) => ({ ...p0, importBatchId: undefined }),
      (p0: SourceFile["source"]["provenance"]) => ({ ...p0, fileHashes: {} }),
    ]) {
      await expect(
        importChange(repo, p.id, req, async (ops) => {
          const cur = await ops.readSource(a.source.id);
          await ops.writeSource(cur, { ...cur, source: { ...cur.source, provenance: change(cur.source.provenance) } });
        }, { op: "test.tamper" }),
      ).rejects.toBeInstanceOf(ImmutableProvenanceError);
    }
    expect(await readFile(join(lib.root, a.source.folder, "source.json"), "utf8")).toBe(before);
    // Ordinary writes still work.
    await repo.updateSource(p.id, a.source.id, { publisher: "Still fine" });
  });

  it("explicit citation keys are never changed; ones already used in the project are reported", async () => {
    zoteroEdit((db) => {
      db.prepare("INSERT INTO itemDataValues (valueID, value) VALUES (950, 'Citation Key: adebayo2019markets')").run();
      db.prepare("INSERT INTO itemData (itemID, fieldID, valueID) VALUES (14, (SELECT fieldID FROM fields WHERE fieldName = 'extra'), 950)").run();
    });
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir, { libraryId: 2 }));
    await h.done;
    expect((await sources(p)).filter((sf) => sf.source.citationKey === "adebayo2019markets")).toHaveLength(2);
    expect((await bulk.batchReport(p.id, h.batchId)).notes).toContain('The citation key "adebayo2019markets" from Zotero is also used by another source in this project.');
  });

  it("FR-A21 (R392): the run's total is the dry run's items, carried by every progress event", async () => {
    const p = await project();
    const bulk = bulkImport();
    const dry = await bulk.dryRun(p.id, zoteroLocalAdapter(dataDir));
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    const totals: Array<number | undefined> = [];
    for await (const e of h.progress) if (e.done > 0) totals.push(e.total);
    await h.done;
    expect(totals.length).toBeGreaterThan(0);
    expect(totals.every((t) => t === dry.items)).toBe(true);
  });

  // ---- R77 (review round 2) ----
  it("R77 C1: the import reports the refusal of a crafted journal", async () => {
    const victim = join(tmp, "victim.txt");
    await writeFile(victim, "keep me");
    writeCraftedJournal(fx.db, { victim });
    const p = await project();
    const bulk = bulkImport();
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    expect((await h.done).counts.failed).toBe(1);
    expect((await bulk.batchReport(p.id, h.batchId)).failures[0]?.reason).toBe(ZOTERO_REASONS.unusual);
    expect(await readFile(victim, "utf8")).toBe("keep me");
  });

  it("R77 #3: undo keeps a review-merge deletion record that a later deletion also made", async () => {
    const p = await project();
    const bulk = bulkImport();
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), { ...approve(), autoAcceptThreshold: 1 });
    await h.done;
    const review = await bulk.listReview(p.id, h.batchId);
    const all = await sources(p);
    const d = byZoteroKey(all, "DDDD4444").source.id;
    const e = byZoteroKey(all, "EEEE5555").source.id;
    await bulk.decideReview(p.id, review.find((x) => x.sourceId === d)!.id, { action: "merge", sourceId: e });
    await repo.deleteSource(p.id, e); // the user deletes the target, which carries DDDD4444 too
    await bulk.undoBatch(p.id, h.batchId);
    const r = await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    expect(r.counts).toMatchObject({ deletedHere: 2 });
    expect(r.counts.created + r.counts.needsReview).toBe(3);
  });

  describe("R77 #4: annotation files are read tolerantly", () => {
    const setup = async () => {
      const p = await project();
      const bulk = bulkImport();
      const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
      await h.done;
      const a = byZoteroKey(await sources(p), "AAAA1111");
      return { p, bulk, h, a, file: join(lib.root, a.source.folder, "annotations.json") };
    };
    const warned = (kind: string) => repo.integrityWarnings.some((w) => w.kind === kind);

    it("a missing file: no annotations, a warning; get, delete and undo still work", async () => {
      const { p, bulk, h, a, file } = await setup();
      await rm(file);
      expect((await repo.getSource(p.id, a.source.id)).annotations).toEqual([]);
      expect(warned("annotations-unreadable")).toBe(true);
      expect((await bulk.undoBatch(p.id, h.batchId)).removedSources).toBe(5);
    });

    it("a corrupt file: no annotations, a warning; the next write sets it aside instead of losing it", async () => {
      const { p, a, file } = await setup();
      await writeFile(file, "[{ not json");
      expect((await repo.getSource(p.id, a.source.id)).annotations).toEqual([]);
      expect(warned("annotations-unreadable")).toBe(true);
      await repo.updateSource(p.id, a.source.id, { publisher: "Someone" });
      const names = await readdir(join(lib.root, a.source.folder));
      expect(names.some((n) => n.startsWith("annotations.unreadable-"))).toBe(true);
      await repo.deleteSource(p.id, a.source.id);
    });

    it("a hash mismatch is read, with a warning", async () => {
      const { p, a, file } = await setup();
      const anns = JSON.parse(await readFile(file, "utf8"));
      anns[0].body = "changed outside the app";
      await writeFile(file, JSON.stringify(anns));
      expect((await repo.getSource(p.id, a.source.id)).annotations[0]?.body).toBe("changed outside the app");
      expect(warned("annotations-hash-mismatch")).toBe(true);
    });

    it("skipping the rewrite compares with the file on disk, not the hash the caller brought", async () => {
      const { p, a, file } = await setup();
      const req = { action: "store" as const, store: { identifiable: true, hasLocation: false, legalBasis: "legitimate interest; Zotero library" } };
      await importChange(repo, p.id, req, async (ops) => {
        const cur = await ops.readSource(a.source.id);
        await writeFile(file, "[]"); // the file changes after it was read
        await ops.writeSource(cur, { ...cur, source: { ...cur.source, publisher: "X" } });
      }, { op: "test.write" });
      expect(JSON.parse(await readFile(file, "utf8"))).toHaveLength(3);
    });
  });

  describe("FR-1005: an import and its undo while a source's highlights cannot be read (their file is away)", () => {
    /** The first import, then a new title and a new note in Zotero for item 1, which has three highlights and notes here. */
    const setup = async (encrypted = false, more = true) => {
      const p = await project(encrypted);
      const bulk = bulkImport();
      const run = async () => {
        const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
        return { id: h.batchId, counts: (await h.done).counts };
      };
      await run();
      const folder = join(lib.root, byZoteroKey(await sources(p), "AAAA1111").source.folder);
      const [file, aside] = [join(folder, `annotations.json${encrypted ? ".enc" : ""}`), join(tmp, "not-arrived-yet.json")];
      if (more) zoteroEdit((db) => {
        setTitle(db, 1, "Renamed in Zotero");
        db.prepare("UPDATE items SET version = 9, clientDateModified = '2024-06-02 08:00:00' WHERE itemID = 1").run();
        db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (21, 3, 1, 'NOTE0002', 1, '2024-06-02 08:00:00', '2024-06-02 08:00:00', '2024-06-02 08:00:00')").run();
        db.prepare("INSERT INTO itemNotes (itemID, parentItemID, note, title) VALUES (21, 1, '<p>second thoughts</p>', 'second')").run();
      });
      const a = async () => byZoteroKey(await sources(p), "AAAA1111");
      return { p, bulk, run, a, file, record: () => readFile(join(folder, "source.json"), "utf8"), away: () => rename(file, aside), back: () => rename(aside, file) };
    };
    const keys = (sf: SourceFile) => sf.annotations.map((x) => x.externalKey).sort();
    const OLDER = ["zotero:ANNO0001", "zotero:ANNO0002", "zotero:NOTE0001"];

    it("the item that brings a new note fails and changes nothing; once the file is back, the next import adds it to the older ones", async () => {
      const { run, a, record, away, back } = await setup();
      const before = await record();
      await away();
      expect((await run()).counts).toMatchObject({ failed: 1, updated: 0 });
      expect(await record()).toBe(before);
      await back();
      expect((await run()).counts).toMatchObject({ failed: 0, updated: 1 });
      expect(titleOf(await a())).toBe("Renamed in Zotero");
      expect(keys(await a())).toEqual([...OLDER, "zotero:NOTE0002"]);
    });

    it("an undo is refused and changes nothing, so it can be asked for again; once the file is back it takes back the title and the new note", async () => {
      const { p, bulk, run, a, record, away, back } = await setup();
      const { id } = await run();
      expect(keys(await a())).toEqual([...OLDER, "zotero:NOTE0002"]);
      await away();
      const before = await record();
      await expect(bulk.undoBatch(p.id, id)).rejects.toMatchObject({ name: "AnnotationsUnreadableError" });
      expect(await record()).toBe(before);
      await back();
      expect(await bulk.undoBatch(p.id, id)).toMatchObject({ revertedMerges: 1, kept: [] });
      expect(titleOf(await a())).not.toBe("Renamed in Zotero");
      expect(keys(await a())).toEqual(OLDER);
    });

    it("an import that updated two sources, the highlights of the one updated first away: the undo is refused and neither is changed", async () => {
      const { p, bulk, run, a, record, away } = await setup();
      zoteroEdit((db) => {
        setTitle(db, 5, "Also renamed in Zotero");
        db.prepare("UPDATE items SET version = 9, clientDateModified = '2024-06-02 08:00:00' WHERE itemID = 5").run();
      });
      const { id, counts } = await run();
      expect(counts).toMatchObject({ updated: 2 });
      expect(keys(await a())).toEqual([...OLDER, "zotero:NOTE0002"]);
      const other = join(lib.root, byZoteroKey(await sources(p), "EEEE5555").source.folder, "source.json");
      const before = [await record(), await readFile(other, "utf8")];
      await away();
      await expect(bulk.undoBatch(p.id, id)).rejects.toMatchObject({ name: "AnnotationsUnreadableError" });
      expect([await record(), await readFile(other, "utf8")]).toEqual(before);
    });

    it("the file goes away after the undo's first look: the undo is still refused, and the source is not changed", async () => {
      const { p, bulk, run, a, record, away, back } = await setup();
      const { id } = await run();
      const sid = (await a()).source.id;
      const before = await record();
      const read = repo.getSource.bind(repo);
      let n = 0;
      const spy = vi.spyOn(repo, "getSource").mockImplementation(async (projectId, sourceId) => {
        const sf = await read(projectId, sourceId);
        if (sourceId === sid && ++n === 2) await away(); // read before anything is taken back, and before its own change
        return sf;
      });
      try {
        await expect(bulk.undoBatch(p.id, id)).rejects.toMatchObject({ name: "AnnotationsUnreadableError" });
      } finally {
        spy.mockRestore();
      }
      expect(await record()).toBe(before);
      await back();
      expect(await bulk.undoBatch(p.id, id)).toMatchObject({ revertedMerges: 1, kept: [] });
      expect(keys(await a())).toEqual(OLDER);
    });

    it("the older highlights' file is damaged: the item that brings a new note is imported and the file kept; an undo takes that note back; the good copy is joined", async () => {
      const { p, bulk, run, a, file } = await setup();
      const good = await readFile(file);
      await writeFile(file, "[{ not json");
      const first = await run();
      expect(first.counts).toMatchObject({ failed: 0, updated: 1 });
      const dir = join(file, "..");
      const [aside] = (await readdir(dir)).filter((n) => n.startsWith("annotations.unreadable-"));
      expect(await readFile(join(dir, aside!), "utf8")).toBe("[{ not json");
      expect(keys(await a())).toEqual([...OLDER, "zotero:NOTE0002"]);
      expect(await bulk.undoBatch(p.id, first.id)).toMatchObject({ revertedMerges: 1, kept: [] });
      expect(keys(await a())).toEqual([]);
      expect((await run()).counts).toMatchObject({ failed: 0, updated: 1 });
      await writeFile(file, good);
      expect(keys(await a())).toEqual([...OLDER, "zotero:NOTE0002"]);
      await repo.updateSource(p.id, (await a()).source.id, { publisher: "Someone" });
      expect(keys(await a())).toEqual([...OLDER, "zotero:NOTE0002"]);
      expect((JSON.parse(await readFile(file, "utf8")) as unknown[])).toHaveLength(4);
    });

    describe.each([["a plain project", false], ["an encrypted project", true]] as const)("%s: the damaged file's good copy is joined to what a newer import brought meanwhile", (_kind, encrypted) => {
      it.each([["a change", true], ["no change", false]] as const)("%s before that import's undo: the older highlights stay under their own ids, only the new note goes", async (_what, write) => {
        const { p, bulk, run, a, file } = await setup(encrypted);
        const was = (await a()).annotations;
        const good = await readFile(file);
        await writeFile(file, "[{ not json");
        const { id } = await run();
        await writeFile(file, good);
        expect(keys(await a())).toEqual([...OLDER, "zotero:NOTE0002"]);
        if (write) await repo.updateSource(p.id, (await a()).source.id, { publisher: "Someone" });
        expect(await bulk.undoBatch(p.id, id)).toMatchObject({ revertedMerges: 1, kept: [] });
        const now = await a();
        expect(titleOf(now)).not.toBe("Renamed in Zotero");
        expect(now.annotations.map((x) => [x.id, x.externalKey, x.body, x.quote])).toEqual(was.map((x) => [x.id, x.externalKey, x.body, x.quote]));
      });

      it.each([["a change", true], ["no change", false]] as const)("%s before the undo of an import that brought a newer comment only: the highlight stays, and the undo does not say it took anything back", async (_what, write) => {
        const { p, bulk, run, a, file } = await setup(encrypted, false);
        const was = (await a()).annotations;
        const good = await readFile(file);
        await writeFile(file, "[{ not json");
        zoteroEdit((db) => {
          db.prepare("UPDATE itemAnnotations SET comment = 'changed in Zotero' WHERE itemID = (SELECT itemID FROM items WHERE key = 'ANNO0001')").run();
          db.prepare("UPDATE items SET version = 9, clientDateModified = '2024-06-02 08:00:00' WHERE itemID = 1").run();
        });
        const { id, counts } = await run();
        expect(counts).toMatchObject({ failed: 0, updated: 1 });
        await writeFile(file, good);
        if (write) await repo.updateSource(p.id, (await a()).source.id, { publisher: "Someone" });
        const undone = await bulk.undoBatch(p.id, id);
        expect(undone).toMatchObject({ revertedMerges: 0, reverted: { merged: 0, updated: 0 } });
        const now = await a();
        expect(now.annotations.map((x) => x.id)).toEqual(was.map((x) => x.id));
        expect(now.annotations.find((x) => x.externalKey === "zotero:ANNO0001")!.body).toBe("changed in Zotero");
      });

      it.each([["a change", true], ["no change", false]] as const)("%s between the join and a person's note taken off again: the undo of the newer import leaves the older highlight", async (_what, write) => {
        const { p, bulk, run, a, file } = await setup(encrypted);
        const was = (await a()).annotations.map((x) => x.id);
        const sid = (await a()).source.id;
        const of = async () => (await a()).annotations.find((x) => x.externalKey === "zotero:ANNO0001")!;
        const before = (await of()).body ?? "";
        const good = await readFile(file);
        await writeFile(file, "[{ not json");
        const { id } = await run();
        await repo.updateAnnotation(p.id, sid, (await of()).id, { body: "for a moment" });
        await writeFile(file, good);
        if (write) await repo.updateSource(p.id, sid, { publisher: "Someone" });
        expect((await of()).body).toBe("for a moment");
        await repo.updateAnnotation(p.id, sid, (await of()).id, { body: before });
        await bulk.undoBatch(p.id, id);
        expect((await a()).annotations.map((x) => x.id)).toEqual(was);
      });

      it.each([["is no longer in Zotero's folder", "gone"], ["was saved again with other bytes", "other"]] as const)("the PDF %s at the newer import: the older highlights keep their place in the first one, also after the undo, and still follow Zotero", async (_what, how) => {
        const { p, bulk, run, a, file } = await setup(encrypted);
        const before = await a();
        const places = (sf: SourceFile, asset?: string) => sf.annotations.filter((x) => x.externalKey?.includes("ANNO")).map((x) => [x.externalKey, x.anchors.filter((y) => !asset || y.assetId === asset).map((y) => y.assetId)]);
        const first = before.annotations.find((x) => x.anchors.length)!.anchors[0]!.assetId;
        const was = places(before);
        const pdf = join(dataDir, "storage", "ATTPDF01", "okafor.pdf");
        const bytes = await readFile(pdf);
        const good = await readFile(file);
        await writeFile(file, "[{ not json");
        if (how === "gone") await rm(pdf);
        else await writeFile(pdf, Buffer.concat([bytes, Buffer.from("\n% saved again\n")]));
        const { id } = await run();
        await writeFile(file, good);
        expect(places(await a(), first)).toEqual(was);
        await repo.updateSource(p.id, before.source.id, { publisher: "Someone" });
        expect(places(await a(), first)).toEqual(was);
        await bulk.undoBatch(p.id, id);
        expect(places(await a())).toEqual(was);
        await writeFile(pdf, bytes);
        zoteroEdit((db) => {
          db.prepare("UPDATE itemAnnotations SET comment = 'later words' WHERE itemID = (SELECT itemID FROM items WHERE key = 'ANNO0001')").run();
          db.prepare("UPDATE items SET version = 99, clientDateModified = '2024-06-03 08:00:00' WHERE itemID = 1").run();
        });
        expect((await run()).counts).toMatchObject({ failed: 0 });
        expect((await a()).annotations.find((x) => x.externalKey === "zotero:ANNO0001")!.body).toBe("later words");
        expect(places(await a(), first)).toEqual(was);
      });

      it("a person's note in the good copy stays though its bare twin was deleted meanwhile; a twin nobody had changed stays deleted", async () => {
        const { p, run, a, file } = await setup(encrypted);
        const of = async (key: string) => (await a()).annotations.find((x) => x.externalKey === key);
        const sid = (await a()).source.id;
        await repo.updateAnnotation(p.id, sid, (await of("zotero:ANNO0001"))!.id, { body: "MY LONG NOTE" });
        const good = await readFile(file);
        await writeFile(file, "[{ not json");
        await run();
        for (const key of ["zotero:ANNO0001", "zotero:ANNO0002"]) await repo.deleteAnnotation(p.id, sid, (await of(key))!.id);
        await writeFile(file, good);
        const want = async () => {
          expect(keys(await a())).toEqual(["zotero:ANNO0001", "zotero:NOTE0001", "zotero:NOTE0002"]);
          expect((await of("zotero:ANNO0001"))!.body).toBe("MY LONG NOTE");
        };
        await want();
        await repo.updateSource(p.id, sid, { publisher: "Someone" });
        await want();
        expect((await run()).counts).toMatchObject({ failed: 0 });
        await want();
      });

      it.each([["one", 1], ["every one", 4]] as const)("%s of those an import brought into the new list deleted by hand: its undo is not refused", async (_what, n) => {
        const { p, bulk, run, a, file } = await setup(encrypted);
        await writeFile(file, "[{ not json");
        const { id } = await run();
        const sf = await a();
        expect(sf.annotations).toHaveLength(4);
        for (const x of sf.annotations.slice(0, n)) await repo.deleteAnnotation(p.id, sf.source.id, x.id);
        expect(await bulk.undoBatch(p.id, id)).toMatchObject({ revertedMerges: 1, kept: [] });
        expect(keys(await a())).toEqual([]);
        expect(titleOf(await a())).not.toBe("Renamed in Zotero");
      });

      it("one of those an import brought was deleted by hand before the file was damaged, another is only in the damaged file: its undo is refused", async () => {
        const { p, bulk, run, a, file } = await setup(encrypted);
        zoteroEdit((db) => {
          db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (22, 3, 1, 'NOTE0003', 1, '2024-06-02 08:00:00', '2024-06-02 08:00:00', '2024-06-02 08:00:00')").run();
          db.prepare("INSERT INTO itemNotes (itemID, parentItemID, note, title) VALUES (22, 1, '<p>third thoughts</p>', 'third')").run();
        });
        const { id } = await run();
        const sf = await a();
        await repo.deleteAnnotation(p.id, sf.source.id, sf.annotations.find((x) => x.externalKey === "zotero:NOTE0002")!.id);
        await writeFile(file, "[{ not json");
        await repo.updateSource(p.id, sf.source.id, { publisher: "Someone" });
        await expect(bulk.undoBatch(p.id, id)).rejects.toMatchObject({ name: "AnnotationsUnreadableError" });
      });
    });

    it.each([["the missing order only, same ids", true, false], ["the missing order only, other ids", false, false], ["a changed comment, same ids", true, true], ["a changed comment, other ids", false, true]] as const)(
      "a record from before beside a newer file with a person's note: after an import that brings %s the note is still there", async (_what, same, comment) => {
        const { a, file, run, record } = await setup();
        const rec = JSON.parse(await record()) as SourceFile;
        const held = JSON.parse(await readFile(file, "utf8")) as SourceFile["annotations"];
        const inside = held.map((x) => ({ ...x, anchors: x.anchors.map((y) => { const { sortIndex: _s, ...rest } = y as typeof y & { sortIndex?: string }; return rest; }) }));
        const { annotationCount: _c, annotationsSha256: _h, ...rest } = rec;
        await writeFile(join(file, "..", "source.json"), JSON.stringify({ ...rest, annotations: inside }));
        const NOTE = "my own note, other computer";
        await writeFile(file, JSON.stringify(inside.map((x) => ({
          ...x, ...(same ? {} : { id: newId() }),
          ...(x.externalKey === "zotero:ANNO0001" ? { body: NOTE, modifiedAt: "2026-11-12T10:00:00.000Z", modifiedBy: "someone" } : {}),
        }))));
        if (comment) zoteroEdit((db) => {
          db.prepare("UPDATE itemAnnotations SET comment = 'changed in Zotero' WHERE itemID = (SELECT itemID FROM items WHERE key = 'ANNO0001')").run();
        });
        expect((await run()).counts).toMatchObject({ failed: 0, updated: 1 });
        const now = await a();
        expect(now.annotations.filter((x) => x.externalKey === "zotero:ANNO0001").map((x) => x.body)).toEqual([NOTE]);
        expect(keys(now)).toEqual([...OLDER, "zotero:NOTE0002"]);
      });

    it("a copy merged into a source of the same import, whose highlights' file is gone: the undo removes the whole import", async () => {
      const p = await project();
      const bulk = bulkImport();
      zoteroEdit((db) => {
        const cols = (db.prepare("PRAGMA table_info(items)").all() as Array<{ name: string }>).map((c) => c.name);
        const row = db.prepare("SELECT * FROM items WHERE itemID = 1").get() as Record<string, unknown>;
        db.prepare(`INSERT INTO items (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => (c === "itemID" ? 40 : c === "key" ? "COPY0001" : row[c])));
        db.prepare("INSERT INTO itemData (itemID, fieldID, valueID) SELECT 40, fieldID, valueID FROM itemData WHERE itemID = 1").run();
        db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (41, 3, 1, 'NOTE0009', 1, '2024-06-02 08:00:00', '2024-06-02 08:00:00', '2024-06-02 08:00:00')").run();
        db.prepare("INSERT INTO itemNotes (itemID, parentItemID, note, title) VALUES (41, 40, '<p>note on the copy</p>', 'second')").run();
      });
      const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
      expect((await h.done).counts).toMatchObject({ merged: 1 });
      const target = (await sources(p)).find((x) => x.annotations.some((y) => y.externalKey === "zotero:NOTE0009"))!;
      await rm(join(lib.root, target.source.folder, "annotations.json"));
      await bulk.undoBatch(p.id, h.batchId);
      expect(await sources(p)).toEqual([]);
    });

    it("an undo that can read them removes what it added, down to the last one: the count and the file go", async () => {
      const p = await project();
      const bulk = bulkImport();
      await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
      zoteroEdit((db) => {
        db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (21, 3, 1, 'NOTE0002', 1, '2024-06-02 08:00:00', '2024-06-02 08:00:00', '2024-06-02 08:00:00')").run();
        db.prepare("INSERT INTO itemNotes (itemID, parentItemID, note, title) VALUES (21, 5, '<p>second thoughts</p>', 'second')").run();
      });
      const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
      await h.done;
      const e = byZoteroKey(await sources(p), "EEEE5555");
      expect(keys(e)).toEqual(["zotero:NOTE0002"]);
      const folder = join(lib.root, e.source.folder);
      expect(await readdir(folder)).toContain("annotations.json");
      await bulk.undoBatch(p.id, h.batchId);
      expect(await readdir(folder)).not.toContain("annotations.json");
      const stored = JSON.parse(await readFile(join(folder, "source.json"), "utf8"));
      expect(stored).not.toHaveProperty("annotationCount");
      expect(stored).not.toHaveProperty("annotationsSha256");
    });
  });

  it("undo of an incremental update reverts the update (and its new annotation) like a merge", async () => {
    const p = await project();
    const bulk = bulkImport();
    await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done;
    zoteroEdit((db) => {
      setTitle(db, 5, "Street Vendors in Accra and Kumasi");
      db.prepare("UPDATE items SET version = 9, clientDateModified = '2024-06-02 08:00:00' WHERE itemID = 5").run();
      // A new note on item 1 (its parent's version is unchanged; the token still changes).
      db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (21, 3, 1, 'NOTE0002', 1, '2024-06-02 08:00:00', '2024-06-02 08:00:00', '2024-06-02 08:00:00')").run();
      db.prepare("INSERT INTO itemNotes (itemID, parentItemID, note, title) VALUES (21, 1, '<p>second thoughts</p>', 'second')").run();
    });
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    expect((await h.done).counts).toMatchObject({ updated: 2 });
    expect(byZoteroKey(await sources(p), "AAAA1111").annotations.find((x) => x.externalKey === "zotero:NOTE0002")?.body).toBe("second thoughts");
    const e = byZoteroKey(await sources(p), "EEEE5555");
    expect(titleOf(e)).toBe("Street Vendors in Accra and Kumasi");

    const u = await bulk.undoBatch(p.id, h.batchId);
    expect(u.removedSources).toBe(0);
    expect(u.revertedMerges).toBe(2);
    const back = byZoteroKey(await sources(p), "EEEE5555");
    expect(titleOf(back)).toBe("Street Vendors in Accra");
    expect(back.fieldEvidence.some((x) => x.value === "Street Vendors in Accra and Kumasi")).toBe(false);
    expect(byZoteroKey(await sources(p), "AAAA1111").annotations.map((x) => x.externalKey).sort()).toEqual(["zotero:ANNO0001", "zotero:ANNO0002", "zotero:NOTE0001"]);
    expect(repo.listSourceIds(p.id)).toHaveLength(5);
    // The undone batch no longer counts: the next run applies the changes again.
    expect((await (await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve())).done).counts).toMatchObject({ updated: 2, created: 0 });
  });

  it("encrypted project: annotations and notes are sealed; the approved linked file is copied with a note", async () => {
    const p = await project(true);
    const bulk = bulkImport();
    const h = await bulk.startBatch(p.id, zoteroLocalAdapter(dataDir), approve());
    const r = await h.done;
    expect(r.counts.failed).toBe(0);
    const sfs = await sources(p);
    const a = byZoteroKey(sfs, "AAAA1111");
    expect(a.annotations.map((x) => x.externalKey).sort()).toEqual(["zotero:ANNO0001", "zotero:ANNO0002", "zotero:NOTE0001"]);
    const b = byZoteroKey(sfs, "BBBB2222");
    expect(b.assets).toHaveLength(1);
    expect(b.assets[0]!.linked).toBeUndefined();
    expect(b.assets[0]!.encrypted).toBe(true);
    const report = await bulk.batchReport(p.id, h.batchId);
    expect(report.fileNotes).toEqual([{ item: "zotero:BBBB2222", note: ENGINE_FILE_NOTES.linkedCopied }]);
    expect(report.files.linked).toBe(0);
    // Nothing of the notes or annotations in plaintext anywhere in the project.
    const walk = async (d: string): Promise<string[]> => {
      const out: string[] = [];
      for (const e of await readdir(d, { withFileTypes: true })) {
        const q = join(d, e.name);
        if (e.isDirectory()) out.push(...(await walk(q)));
        else out.push(q);
      }
      return out;
    };
    for (const f of await walk(join(lib.root, p.folder))) {
      const text = (await readFile(f)).toString("latin1");
      for (const secret of ["check the numbers", "informal markets", "Reading notes", "example.org/lagos"]) expect(text, f).not.toContain(secret);
    }
  });

  it("notes over 1 MB are cut", async () => {
    zoteroEdit((db) => {
      db.prepare("UPDATE itemNotes SET note = ? WHERE itemID = 8").run(`<p>${"long ".repeat(400_000)}</p>`);
    });
    const items = await collect(zoteroLocalAdapter(dataDir));
    const note = byKey(items, "AAAA1111")!.annotations!.find((x) => x.key === "zotero:NOTE0001")!;
    expect(note.body!.length).toBeLessThanOrEqual(MAX_NOTE_CHARS);
    expect(note.body!.endsWith("(note truncated)")).toBe(true);
  });
});

describe("R88 minor: Zotero genre, type and format fields", () => {
  it("genre and the item-type 'type' fields map to genre, recording formats to medium, reportNumber to number", () => {
    const f = (type: string, fields: Record<string, string>) => recordFields(type, new Map(Object.entries({ title: "T", ...fields })), [], []).fields;
    expect(f("videoRecording", { genre: "Documentary", videoRecordingFormat: "MP4" })).toMatchObject({ genre: "Documentary", medium: "MP4" });
    expect(f("thesis", { thesisType: "PhD thesis" })).toMatchObject({ genre: "PhD thesis" });
    expect(f("report", { reportType: "Working paper", reportNumber: "WP-17" })).toMatchObject({ genre: "Working paper", number: "WP-17" });
    expect(f("audioRecording", { audioRecordingFormat: "Cassette" })).toMatchObject({ medium: "Cassette" });
    expect(f("interview", { interviewMedium: "Telephone" })).toMatchObject({ medium: "Telephone" });
    expect(f("artwork", { artworkMedium: "Oil on canvas" })).toMatchObject({ medium: "Oil on canvas" });
  });
});


describe("FR-A21 (R392): Zotero local tells its total before its first item", () => {
  /** The scan's items, and the totals it told (with how many items had been yielded when each was told). */
  async function scanWithTotal(a: ImportSourceAdapter): Promise<{ items: ScanItem[]; told: Array<{ n: number; after: number }> }> {
    const items: ScanItem[] = [];
    const told: Array<{ n: number; after: number }> = [];
    const c: ScanContext = { ...ctx, total: (n) => told.push({ n, after: items.length }) };
    for await (const i of a.scan(new AbortController().signal, c)) items.push(i);
    return { items, told };
  }

  it("the personal library (deleted items, child notes and attachments present): the total is the items the scan yields", async () => {
    const { items, told } = await scanWithTotal(zoteroLocalAdapter(dataDir));
    expect(items).toHaveLength(5);
    expect(told).toEqual([{ n: 5, after: 0 }]);
  });

  it("#library=N: the chosen library's items only", async () => {
    const { items, told } = await scanWithTotal(zoteroLocalAdapter(`${dataDir}#library=2`));
    expect(items).toHaveLength(1);
    expect(told).toEqual([{ n: 1, after: 0 }]);
  });

  it("an empty standalone attachment the scan passes by: the total told is corrected to what the scan yields", async () => {
    zoteroEdit((db) => {
      db.prepare("INSERT INTO items (itemID, itemTypeID, libraryID, key, version, dateAdded, dateModified, clientDateModified) VALUES (31, 2, 1, 'EMPTYAT1', 1, '2024-07-01 08:00:00', '2024-07-01 08:00:00', '2024-07-01 08:00:00')").run();
      db.prepare("INSERT INTO itemAttachments (itemID, parentItemID, linkMode, contentType, path) VALUES (31, NULL, 0, 'application/pdf', 'storage:missing.pdf')").run();
    });
    const { items, told } = await scanWithTotal(zoteroLocalAdapter(dataDir));
    expect(items).toHaveLength(5);
    expect(told[0]).toEqual({ n: 6, after: 0 });
    expect(told.at(-1)!.n).toBe(5);
  });
});
