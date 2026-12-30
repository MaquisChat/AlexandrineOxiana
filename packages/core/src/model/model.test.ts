import { describe, expect, it } from "vitest";
import {
  Anchor,
  Annotation,
  Asset,
  ImportBatch,
  ImportOptions,
  LibraryRelativePath,
  LinkedRelativePath,
  BIBLIO_FIELDS,
  EPUB_SORT_INDEX_PATTERN,
  SORT_INDEX_PATTERN,
  Source,
  SourceDraft,
  SourceFile,
  Tag,
  dateRuleZone,
  inLang,
  newId,
  primary,
  timeZoneName,
  Project,
  WatchedFolderOptions,
} from "../index.js";

describe("project time zone (Task 58, R93)", () => {
  it("accepts IANA zone names, in their usual spelling (aliases as written)", () => {
    expect(timeZoneName("Europe/Berlin")).toBe("Europe/Berlin");
    expect(timeZoneName("europe/berlin")).toBe("Europe/Berlin");
    expect(timeZoneName("UTC")).toBe("UTC");
    expect(timeZoneName("America/Argentina/Buenos_Aires")).toBe("America/Argentina/Buenos_Aires");
    expect(timeZoneName("Pacific/Kiritimati")).toBe("Pacific/Kiritimati");
  });
  it("refuses anything that is not a zone name: unknown zones, offsets, padding, paths, overlong text", () => {
    for (const bad of ["", "Mars/Olympus", "+05:00", "-0300", "Europe/Berlin\n", " Europe/Berlin", "../etc/passwd", "Europe//Berlin", "x".repeat(65), "Europe/Berlin; x", "Local", "\u0000"]) {
      expect(timeZoneName(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });
  it("refuses legacy and offset-style zones (Etc/GMT+2 means UTC-2) and stores a wrongly cased alias in the runtime's spelling (M4)", () => {
    for (const bad of ["Etc/GMT+2", "Etc/GMT-5", "GMT+2", "SystemV/AST4", "EST", "CET", "EST5EDT", "Etc/UTC"]) expect(timeZoneName(bad), bad).toBeUndefined();
    expect(timeZoneName("America/Argentina/buenos_aires")).toBe(timeZoneName("America/Buenos_Aires"));
    expect(timeZoneName("utc")).toBe("UTC");
  });
});

describe("the zone of a project's date rules (Task 58, R160 as amended)", () => {
  it("a set zone governs protocol and retention dates; unset, protocol dates use the computer's zone and retention UTC", () => {
    expect(dateRuleZone({ timeZone: "Asia/Tokyo" }, "protocol", "Europe/Paris")).toBe("Asia/Tokyo");
    expect(dateRuleZone({ timeZone: "Asia/Tokyo" }, "retention", "Europe/Paris")).toBe("Asia/Tokyo");
    expect(dateRuleZone({}, "protocol", "Europe/Paris")).toBe("Europe/Paris");
    expect(dateRuleZone({}, "retention", "Europe/Paris")).toBe("UTC");
    // A stored value that names no zone counts as unset.
    expect(dateRuleZone({ timeZone: "Mars/Olympus" }, "protocol", "Europe/Paris")).toBe("Europe/Paris");
    expect(dateRuleZone({ timeZone: "Mars/Olympus" }, "retention", "Europe/Paris")).toBe("UTC");
    // No computer zone given: this runtime's.
    expect(dateRuleZone({}, "protocol", undefined)).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

const now = "2026-11-09T10:00:00.000Z";

function fixture() {
  const sourceId = newId();
  const assetId = newId();
  return {
    formatVersion: 1,
    source: {
      id: sourceId,
      projectIds: [newId()],
      type: "social-post",
      title: {
        variants: [
          { lang: "es", kind: "original", value: "Mi barrio de noche" },
          {
            lang: "en",
            kind: "translated",
            value: "My neighborhood at night",
            producedBy: { by: "machine", tool: "nllb", at: now },
          },
        ],
      },
      creators: [{ literal: "@barrio", role: "uploader", handle: "@barrio" }],
      issued: "2026-02-28",
      identifiers: { platform: "instagram", platformPostId: "C123", url: "https://example.org/p/C123" },
      caseAttributes: {},
      provenance: {
        captureMethod: "downloader",
        capturedAt: now,
        tool: { name: "yt-dlp", version: "1.0" },
        fileHashes: { [assetId]: "a".repeat(64) },
        legal: { status: "public" },
        identifiable: false,
      },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
      createdAt: now,
      createdBy: "me",
      modifiedAt: now,
      modifiedBy: "me",
      folder: "sources/2026/reel",
      citationKey: "barrio2026",
    },
    assets: [
      {
        id: assetId,
        sourceId,
        role: "original",
        kind: "video",
        path: "sources/2026/reel/reel.mp4",
        encrypted: false,
        sha256: "a".repeat(64),
        bytes: 10,
        mime: "video/mp4",
      },
    ],
    annotations: [],
  };
}

describe("Availability: gone from Zotero (Task Z5, R206 2)", () => {
  it("an availability with zotero parses, and one without still does", () => {
    const f = fixture();
    const at = "2027-03-12T10:00:00.000Z";
    const marked = { status: "unavailable-on-platform" as const, zotero: "deleted" as const, firstNoticedAt: at };
    expect(Source.parse({ ...f.source, availability: marked }).availability).toEqual(marked);
    expect(Source.parse({ ...f.source, availability: { ...marked, zotero: "bin" } }).availability.zotero).toBe("bin");
    // Written before this task: no zotero field, and nothing else requires one.
    expect(Source.parse({ ...f.source, availability: { status: "unavailable-on-platform", firstNoticedAt: at } }).availability).toEqual({ status: "unavailable-on-platform", firstNoticedAt: at });
    expect(SourceFile.parse(f).source.availability).toEqual({ status: "available" });
    expect(Source.safeParse({ ...f.source, availability: { ...marked, zotero: "trash" } }).success).toBe(false);
  });
});

describe("Annotation author (D22)", () => {
  it("an annotation may have no author; one with an author keeps it", () => {
    const base = { id: newId(), sourceId: newId(), kind: "highlight" as const, anchors: [], createdAt: "2027-03-12T10:00:00.000Z" };
    expect(Annotation.parse(base)).not.toHaveProperty("author");
    expect(Annotation.parse({ ...base, author: "Ngozi Okafor" }).author).toBe("Ngozi Okafor");
  });
});

describe("SourceFile", () => {
  it("parses a Spanish reel and applies defaults", () => {
    const sf = SourceFile.parse(fixture());
    expect(primary(sf.source.title)).toBe("Mi barrio de noche");
    expect(inLang(sf.source.title, "en")).toBe("My neighborhood at night");
    expect(inLang(sf.source.title, "fr")).toBeUndefined();
    expect(sf.source.availability).toEqual({ status: "available" });
    expect(sf.fieldEvidence).toEqual([]);
    expect(sf.verification).toEqual({});
  });

  it("accepts the optional bibliographic fields (R87), and sources without them", () => {
    const f = fixture();
    expect(Source.parse(f.source).volume).toBeUndefined();
    const biblio = {
      volume: "42", issue: "2", page: "115–134", edition: "2nd", numberOfPages: "312", publisherPlace: "London",
      collectionTitle: "Studies in Food", collectionNumber: "7", genre: "Video", medium: "Online video", number: "WP-17",
    };
    const parsed = Source.parse({ ...f.source, ...biblio });
    expect(Object.fromEntries(BIBLIO_FIELDS.map((k) => [k, parsed[k]]))).toEqual(biblio);
    expect(Source.safeParse({ ...f.source, volume: 42 }).success).toBe(false);
    expect(Source.safeParse({ ...f.source, page: "x".repeat(1001) }).success).toBe(false);
  });

  it("primary falls back to first variant", () => {
    expect(primary({ variants: [{ lang: "en", kind: "translated", value: "x" }] })).toBe("x");
  });

  it("rejects bad issued dates", () => {
    for (const issued of ["2026-13-01", "2026-02-30", "26", "2026-1-1"]) {
      const f = fixture();
      (f.source as Record<string, unknown>).issued = issued;
      expect(Source.safeParse(f.source).success, issued).toBe(false);
    }
    for (const issued of ["2026", "2026-02", "2024-02-29"]) {
      const f = fixture();
      (f.source as Record<string, unknown>).issued = issued;
      expect(Source.safeParse(f.source).success, issued).toBe(true);
    }
  });

  it("accepts platform identifier and rejects bad ids/timestamps", () => {
    const f = fixture();
    expect(Source.parse(f.source).identifiers.platform).toBe("instagram");
    expect(Source.safeParse({ ...f.source, id: "nope" }).success).toBe(false);
    expect(Source.safeParse({ ...f.source, createdAt: "yesterday" }).success).toBe(false);
  });

  it("accepts browser_capture and downloader capture methods", () => {
    const f = fixture();
    const p = { ...f.source.provenance, captureMethod: "browser_capture" };
    expect(Source.safeParse({ ...f.source, provenance: p }).success).toBe(true);
  });
});

describe("LinkedRelativePath (R24)", () => {
  it("allows leading .. segments only", () => {
    for (const p of ["../Papers/x.pdf", "../../a/b.pdf", "a/b.pdf"]) expect(LinkedRelativePath.safeParse(p).success, p).toBe(true);
    for (const p of ["..", "../..", "a/../b", "../a/../b", "/abs", "C:/x", "a\\b", "", "./a", "../a//b"]) expect(LinkedRelativePath.safeParse(p).success, p).toBe(false);
  });
  it("a linked asset's path may point outside the library; an unlinked one may not", () => {
    const base = fixture().assets[0]!;
    const linked = { ...base, path: "../P/x.pdf", encrypted: false, linked: { absolutePath: "/home/u/P/x.pdf", libraryRelativePath: "../P/x.pdf" } };
    expect(Asset.safeParse(linked).success).toBe(true);
    expect(Asset.safeParse({ ...linked, path: "other.pdf" }).success).toBe(false);
    expect(Asset.safeParse({ ...base, path: "../P/x.pdf" }).success).toBe(false);
  });
});

describe("Asset.acquired: how a file was got (Find and acquire F11, plan ruling 6)", () => {
  const base = () => ({ ...fixture().assets[0]! });
  const acquired = {
    method: "free_copy",
    via: "service",
    service: "arxiv",
    address: "https://arxiv.org/pdf/2101.00001",
    at: "2026-11-14T10:00:00.000Z",
    tool: { name: "find-and-acquire", version: "0.1.0" },
    access: "public",
    check: { result: "match", by: "doi" },
  };
  it("is kept on an asset, with the check that let it in", () => {
    expect(Asset.parse({ ...base(), acquired }).acquired).toEqual(acquired);
    const accepted = { result: "accepted-after-mismatch", why: "other-doi" };
    expect(Asset.parse({ ...base(), acquired: { ...acquired, check: accepted } }).acquired?.check).toEqual(accepted);
  });
  it("refuses an unknown method, way, service or access, and an address over 2,000 characters", () => {
    for (const bad of [{ method: "browser_capture" }, { via: "email" }, { service: "scihub" }, { access: "private" }, { address: `https://arxiv.org/${"x".repeat(2000)}` }, { check: { result: "match", by: "guess" } }]) {
      expect(Asset.safeParse({ ...base(), acquired: { ...acquired, ...bad } }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

// FR-846 B: a destroyed file's line may be hidden from its source's list; the record keeps when (absent: listed).
describe("Asset.hiddenFromListAt (FR-846 B)", () => {
  const destroyed = () => ({ ...fixture().assets[0]!, status: "destroyed", destroyedAt: "2026-12-07T12:00:00.000Z" });
  it("is kept on an asset when it is a time, and absent is fine", () => {
    expect(Asset.parse({ ...destroyed(), hiddenFromListAt: "2026-12-08T09:00:00.000Z" }).hiddenFromListAt).toBe("2026-12-08T09:00:00.000Z");
    const plain = Asset.parse(destroyed());
    expect(plain).not.toHaveProperty("hiddenFromListAt");
  });
  it("refuses a value that is not a time", () => {
    for (const bad of ["yesterday", "", 5, true, { at: "2026-12-08T09:00:00.000Z" }]) {
      expect(Asset.safeParse({ ...destroyed(), hiddenFromListAt: bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it("a source file keeps it through a parse (written by the library, read back)", () => {
    const f = fixture();
    const sf = SourceFile.parse({ ...f, assets: [{ ...destroyed(), hiddenFromListAt: "2026-12-08T09:00:00.000Z" }] });
    expect(sf.assets[0]!.hiddenFromListAt).toBe("2026-12-08T09:00:00.000Z");
  });
});

// FR-013: what the schema holds today about a derived file's making; no rule ties `role` to `derivation`.
describe("Asset.derivation: how a derived file was made (FR-013)", () => {
  const base = () => ({ ...fixture().assets[0]!, role: "derived", kind: "transcript" });
  const d = () => ({
    parents: [newId()],
    operation: "transcribe",
    provider: "ao-media",
    ranAt: "local",
    params: { job: newId(), lang: "es", nested: { beam: 5, words: ["a", "b"] }, count: 3 },
    at: "2026-11-09T10:00:00.000Z",
    triggeredBy: "me",
  });
  it("is kept through a parse, with its params untouched; the model name is optional", () => {
    const made = d();
    expect(Asset.parse({ ...base(), derivation: made }).derivation).toEqual(made);
    expect(Asset.parse({ ...base(), derivation: made }).derivation).not.toHaveProperty("model");
    expect(Asset.parse({ ...base(), derivation: { ...made, model: "m-1" } }).derivation).toEqual({ ...made, model: "m-1" });
    expect(Asset.parse({ ...base(), derivation: { ...made, parents: [] } }).derivation?.parents).toEqual([]);
    expect(Asset.parse({ ...base(), derivation: { ...made, params: {} } }).derivation?.params).toEqual({});
    const without = Asset.parse(base());
    expect(without.derivation).toBeUndefined();
    expect(without).not.toHaveProperty("derivation");
  });
  it("takes an empty operation, provider or trigger, and a vendor's id for where it ran", () => {
    // No lower bound on these strings and no closed list for ranAt: a file written so must still be read.
    for (const loose of [{ operation: "" }, { provider: "" }, { triggeredBy: "" }, { ranAt: "vendor-x" }, { ranAt: "" }]) {
      const made = { ...d(), ...loose };
      const r = Asset.safeParse({ ...base(), derivation: made });
      expect(r.success, JSON.stringify(loose)).toBe(true);
      if (r.success) expect(r.data.derivation, JSON.stringify(loose)).toEqual(made);
    }
  });
  it("needs every field but the model name", () => {
    for (const key of ["parents", "operation", "provider", "ranAt", "params", "at", "triggeredBy"] as const) {
      const lacking: Record<string, unknown> = d();
      delete lacking[key];
      expect(Asset.safeParse({ ...base(), derivation: lacking }).success, key).toBe(false);
    }
  });
  it("refuses fields of the wrong shape", () => {
    const wrong = [
      { parents: ["not-an-id"] },
      { parents: "x" },
      { at: "yesterday" },
      { at: "2026-11-09T10:00:00+01:00" },
      { params: "x" },
      { params: null },
      { params: [1] },
      { model: 5 },
      { operation: 5 },
    ];
    for (const bad of wrong) {
      expect(Asset.safeParse({ ...base(), derivation: { ...d(), ...bad } }).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it("drops a key it does not know, and does not refuse the asset for it", () => {
    const made = d();
    expect(Asset.parse({ ...base(), derivation: { ...made, extra: 1 } }).derivation).toEqual(made);
  });
});

describe("Asset.sha256 (FR-013)", () => {
  const base = () => ({ ...fixture().assets[0]! });
  it("is 64 lowercase hex digits, and nothing else", () => {
    expect(Asset.parse({ ...base(), sha256: "0123456789abcdef".repeat(4) }).sha256).toBe("0123456789abcdef".repeat(4));
    for (const bad of ["A".repeat(64), "a".repeat(63), "a".repeat(65), "g".repeat(64), ""]) {
      expect(Asset.safeParse({ ...base(), sha256: bad }).success, bad).toBe(false);
    }
  });
});

describe("LibraryRelativePath", () => {
  it("rejects unsafe paths", () => {
    for (const p of ["/etc/x", "a\\b", "a/../b", "..", "C:/x", "c:x", ""]) {
      expect(LibraryRelativePath.safeParse(p).success, p).toBe(false);
    }
    for (const p of ["a/b.txt", "a..b/c", "sources/2026/x"]) {
      expect(LibraryRelativePath.safeParse(p).success, p).toBe(true);
    }
  });

  it("is enforced on Asset.path and Source.folder", () => {
    const f = fixture();
    for (const bad of ["/abs.mp4", "a\\b.mp4", "../x.mp4"]) {
      expect(Asset.safeParse({ ...f.assets[0], path: bad }).success, bad).toBe(false);
    }
    expect(Source.safeParse({ ...f.source, folder: "/abs" }).success).toBe(false);
  });
});

describe("Anchor / Annotation", () => {
  it("parses each anchor kind", () => {
    const base = { id: newId(), sourceId: newId(), kind: "highlight", author: "me", createdAt: now };
    const anchors = [
      { id: newId(), kind: "text-range", assetId: newId(), start: 0, end: 5, quote: "hello", prefix: "", suffix: "" },
      { id: newId(), kind: "pdf", assetId: newId(), page: 1, rects: [{ x: 0, y: 0, w: 1, h: 1 }] },
      { id: newId(), kind: "epub-cfi", assetId: newId(), cfi: "epubcfi(/6/4)" },
      { id: newId(), kind: "time-range", assetId: newId(), startMs: 0, endMs: 1000 },
      { id: newId(), kind: "image-region", assetId: newId(), shape: "rect", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
      { id: newId(), kind: "transcript-segment", assetId: newId(), segmentIds: ["s1"] },
    ];
    for (const a of anchors) {
      expect(Annotation.safeParse({ ...base, anchors: [a] }).success, a.kind).toBe(true);
    }
    expect(Annotation.safeParse({ ...base, anchors: [{ kind: "bogus" }] }).success).toBe(false);
  });

  it("a pdf anchor takes a Zotero sort index and refuses a malformed one", () => {
    const base = { id: newId(), assetId: newId(), kind: "pdf", page: 2, rects: [{ x: 0, y: 0, w: 1, h: 1 }] };
    expect(Anchor.parse(base)).not.toHaveProperty("sortIndex");
    expect(Anchor.parse({ ...base, sortIndex: "00001|000123|00456" })).toMatchObject({ sortIndex: "00001|000123|00456" });
    for (const bad of ["", "1|2|3", "00001|000123|0045", "00001-000123-00456", "00001|000123|00456 ", "0000a|000123|00456"]) {
      expect(Anchor.safeParse({ ...base, sortIndex: bad }).success, bad).toBe(false);
    }
  });

  it("an epub-cfi anchor takes Zotero's EPUB sort index and refuses a malformed one (FR-1125)", () => {
    const base = { id: newId(), assetId: newId(), kind: "epub-cfi", cfi: "epubcfi(/6/8!/4/2,/1:0,/1:12)" };
    expect(Anchor.parse(base)).not.toHaveProperty("sortIndex");
    expect(Anchor.parse({ ...base, sortIndex: "00001|00000123" })).toEqual({ ...base, sortIndex: "00001|00000123" });
    for (const bad of ["", "1|2", "00001|000123|00456", "00001|0000123", "00001|000000123", "00001|00000123 ", "0000a|00000123"]) {
      expect(Anchor.safeParse({ ...base, sortIndex: bad }).success, bad).toBe(false);
    }
    // And a pdf anchor does not take the EPUB form.
    const pdf = { id: newId(), assetId: newId(), kind: "pdf", page: 2, rects: [{ x: 0, y: 0, w: 1, h: 1 }] };
    expect(Anchor.safeParse({ ...pdf, sortIndex: "00001|00000123" }).success).toBe(false);
  });

  it("the stored anchors take exactly what the two exported patterns take", () => {
    const pdf = { id: newId(), assetId: newId(), kind: "pdf", page: 2, rects: [{ x: 0, y: 0, w: 1, h: 1 }] };
    const epub = { id: newId(), assetId: newId(), kind: "epub-cfi", cfi: "epubcfi(/6/8)" };
    const samples = ["", "00001|000123|00456", "00001|00000123", "00001|0000123", "00001|000000123", "000001|00000123", "0001|00000123", "00001|000123|0045", "00001|000123|004567", "00001|00000123\n", " 00001|00000123", "00001|000123|00456\n", "0000a|00000123", "00001|00000123|", "00001-00000123", "٠٠٠٠١|00000123"];
    for (const s of samples) {
      expect(Anchor.safeParse({ ...pdf, sortIndex: s }).success, `pdf ${JSON.stringify(s)}`).toBe(SORT_INDEX_PATTERN.test(s));
      expect(Anchor.safeParse({ ...epub, sortIndex: s }).success, `epub ${JSON.stringify(s)}`).toBe(EPUB_SORT_INDEX_PATTERN.test(s));
    }
    expect(samples.filter((s) => SORT_INDEX_PATTERN.test(s))).toEqual(["00001|000123|00456"]);
    expect(samples.filter((s) => EPUB_SORT_INDEX_PATTERN.test(s))).toEqual(["00001|00000123"]);
  });

  it("an annotation takes colorName, modifiedAt and modifiedBy; a source file takes deletedAnnotationKeys", () => {
    const a = { id: newId(), sourceId: newId(), kind: "highlight", anchors: [], author: "me", createdAt: now };
    expect(Annotation.parse(a)).not.toHaveProperty("colorName");
    expect(Annotation.parse({ ...a, colorName: "blue", modifiedAt: now, modifiedBy: "me" })).toMatchObject({
      colorName: "blue",
      modifiedAt: now,
      modifiedBy: "me",
    });
    expect(Annotation.safeParse({ ...a, colorName: "teal" }).success).toBe(false);
    expect(Annotation.safeParse({ ...a, modifiedAt: "yesterday" }).success).toBe(false);
    const f = fixture();
    expect(SourceFile.parse(f)).not.toHaveProperty("deletedAnnotationKeys");
    expect(SourceFile.parse({ ...f, deletedAnnotationKeys: ["zotero:ABCD2345"] }).deletedAnnotationKeys).toEqual(["zotero:ABCD2345"]);
    expect(SourceFile.safeParse({ ...f, deletedAnnotationKeys: ["x".repeat(257)] }).success).toBe(false);
    expect(SourceFile.safeParse({ ...f, deletedAnnotationKeys: Array.from({ length: 10_001 }, (_, i) => `k${i}`) }).success).toBe(false);
  });

  it("requires anchor id and lets a translation anchor reference the original", () => {
    const orig = { id: newId(), kind: "text-range", assetId: newId(), start: 0, end: 5, quote: "hola" };
    const tr = { id: newId(), kind: "text-range", assetId: newId(), start: 0, end: 4, quote: "hi", originalAnchorId: orig.id };
    expect(Anchor.parse(tr).originalAnchorId).toBe(orig.id);
    const { id: _omit, ...noId } = orig;
    expect(Anchor.safeParse(noId).success).toBe(false);
  });

  it("rejects inverted ranges and bad shapes", () => {
    const a = newId();
    const mk = (o: object) => Anchor.safeParse({ id: newId(), assetId: a, ...o }).success;
    expect(mk({ kind: "text-range", start: 5, end: 1, quote: "x" })).toBe(false);
    expect(mk({ kind: "text-range", start: 3, end: 3, quote: "" })).toBe(true);
    expect(mk({ kind: "time-range", startMs: 10, endMs: 5 })).toBe(false);
    expect(mk({ kind: "time-range", startMs: 5, endMs: 5 })).toBe(true);
    expect(mk({ kind: "pdf", page: 1, rects: [] })).toBe(false);
    const p = (x: number) => ({ x, y: x });
    expect(mk({ kind: "image-region", shape: "rect", points: [p(0)] })).toBe(false);
    expect(mk({ kind: "image-region", shape: "rect", points: [p(0), p(1), p(2)] })).toBe(false);
    expect(mk({ kind: "image-region", shape: "rect", points: [p(0), p(1)] })).toBe(true);
    expect(mk({ kind: "image-region", shape: "polygon", points: [p(0), p(1)] })).toBe(false);
    expect(mk({ kind: "image-region", shape: "polygon", points: [p(0), p(1), p(2)] })).toBe(true);
  });
});

describe("Tag.scope (FR-013)", () => {
  const t = () => ({ id: newId(), name: "método" });
  it("is the workspace or a project's id", () => {
    const inWorkspace = { ...t(), scope: "workspace" };
    expect(Tag.parse(inWorkspace)).toEqual(inWorkspace);
    const inProject = { ...t(), scope: newId() };
    expect(Tag.parse(inProject)).toEqual(inProject);
    const coloured = { ...inProject, color: "#aa0000" };
    expect(Tag.parse(coloured)).toEqual(coloured);
  });
  it("refuses any other scope, and a tag without one", () => {
    for (const bad of ["Workspace", "project", "", " workspace", newId().toUpperCase(), "123e4567-e89b-42d3-a456-426614174000", 5, null]) {
      expect(Tag.safeParse({ ...t(), scope: bad }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(Tag.safeParse(t()).success).toBe(false);
  });
  it("refuses an empty name and an id that is not one", () => {
    expect(Tag.safeParse({ ...t(), scope: "workspace", name: "" }).success).toBe(false);
    expect(Tag.safeParse({ ...t(), scope: "workspace", id: "not-an-id" }).success).toBe(false);
  });
});

describe("SourceDraft: a source before the library has filed it (FR-013)", () => {
  const FILED = ["id", "folder", "createdAt", "createdBy", "modifiedAt", "modifiedBy", "provenance"] as const;
  const draft = () => {
    const whole: Record<string, unknown> = { ...fixture().source };
    for (const key of [...FILED, "citationKey"]) delete whole[key];
    return whole;
  };
  it("parses without what the library assigns, and keeps what the importer gave", () => {
    const whole = fixture().source;
    const parsed = SourceDraft.parse(draft());
    expect(parsed.type).toBe(whole.type);
    expect(parsed.title).toEqual(whole.title);
    expect(parsed.identifiers).toEqual(whole.identifiers);
    expect(parsed.availability).toEqual({ status: "available" });
    for (const key of [...FILED, "citationKey"]) expect(parsed, key).not.toHaveProperty(key);
  });
  it("drops each field the library assigns when a draft still carries it", () => {
    const whole: Record<string, unknown> = fixture().source;
    for (const key of FILED) {
      const r = SourceDraft.safeParse({ ...draft(), [key]: whole[key] });
      expect(r.success, key).toBe(true);
      if (r.success) expect(r.data, key).not.toHaveProperty(key);
    }
  });
  it("keeps a citation key when the draft has one, and does not need one", () => {
    const none = SourceDraft.safeParse(draft());
    expect(none.success).toBe(true);
    if (none.success) expect(none.data).not.toHaveProperty("citationKey");
    expect(SourceDraft.parse({ ...draft(), citationKey: "barrio2026" }).citationKey).toBe("barrio2026");
    expect(SourceDraft.safeParse({ ...draft(), citationKey: 5 }).success).toBe(false);
  });
  it("still needs what a source needs: a type and a title", () => {
    for (const key of ["type", "title"]) {
      const lacking = draft();
      delete lacking[key];
      expect(SourceDraft.safeParse(lacking).success, key).toBe(false);
    }
  });
});

describe("ImportOptions / ImportBatch", () => {
  it("defaults", () => {
    expect(ImportOptions.parse({})).toEqual({
      fileHandling: "copy",
      linkedFiles: "link",
      includeDeleted: false,
      resetDeletedRecords: false,
      structure: "collections",
      duplicates: "merge",
      ocr: true,
      transcribe: false,
      autoAcceptThreshold: 0.9,
      fileNamePatterns: [],
    });
  });

  it("autoAcceptThreshold lies between 0 and 1, ends included (FR-013)", () => {
    for (const ok of [0, 1, 0.5]) expect(ImportOptions.parse({ autoAcceptThreshold: ok }).autoAcceptThreshold).toBe(ok);
    for (const bad of [-0.01, 1.01, "0.9", Number.NaN]) {
      expect(ImportOptions.safeParse({ autoAcceptThreshold: bad }).success, String(bad)).toBe(false);
    }
  });

  it("accepts profile-capture source kind", () => {
    const b = {
      id: newId(),
      projectId: newId(),
      number: 1,
      source: { kind: "profile-capture", location: "https://instagram.com/x" },
      options: {},
      startedAt: now,
      counts: { created: 0, merged: 0, skipped: 0, failed: 0, needsReview: 0 },
    };
    expect(ImportBatch.parse(b).options.ocr).toBe(true);
  });
});

describe("watched folder options (cloud-drive folders, Task W3)", () => {
  it("watched folder options take a collection id", () => {
    const id = newId();
    expect(WatchedFolderOptions.parse({ collectionId: id })).toEqual({ recursive: false, collectionId: id });
    expect(() => WatchedFolderOptions.parse({ collectionId: "not an id" })).toThrow();
  });

  it("an old project.json without collectionId parses", () => {
    const old = {
      id: newId(),
      name: "Old",
      folder: "Projects/Old",
      createdAt: "2026-01-01T00:00:00.000Z",
      targetLanguages: [],
      encryption: { enabled: false },
      watchedFolders: [{ id: newId(), options: { label: "Inbox", recursive: true }, createdAt: "2026-01-01T00:00:00.000Z" }],
    };
    const p = Project.parse(old);
    expect(p.watchedFolders![0]!.options).toEqual({ label: "Inbox", recursive: true });
    expect(p.watchedFolders![0]!.options.collectionId).toBeUndefined();
  });
});
