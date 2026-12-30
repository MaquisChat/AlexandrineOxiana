/** R2: the hash of an imported annotation, and what a re-import does with one the researcher changed, deleted or never changed. */
import { describe, expect, it } from "vitest";
import { Annotation, newId, type SourceFile } from "@ao/core";
import type { ScanAnnotation } from "./scan.js";
import { annotationHash, unedited } from "./merge.js";
import { planAnnotations, planBackfill, toAnnotation, withSortIndex } from "./update.js";

const SORT = "00000|000100|00200";
const ASSET = { id: newId(), sha256: "a".repeat(64) } as never;
const SOURCE_ID = newId();

const highlight = (over: Partial<ScanAnnotation> = {}): ScanAnnotation => ({
  key: "zotero:ANNO0001",
  kind: "highlight",
  quote: "informal markets",
  body: "key claim",
  color: "#ffd400",
  pageLabel: "1",
  author: "Researcher",
  createdAt: "2024-05-03T09:00:00.000Z",
  file: "a.pdf",
  anchor: { kind: "pdf", page: 1, rects: [{ x: 10, y: 20, w: 100, h: 20 }], sortIndex: SORT },
  ...over,
});
const make = (a: ScanAnnotation) => toAnnotation(a, SOURCE_ID, "importer", () => ASSET);
const fileWith = (annotations: Annotation[], extra: Partial<SourceFile> = {}) => ({ annotations, ...extra }) as unknown as SourceFile;

/** What an earlier version of the import stored: no sort index on the anchor (and the hash it computed then). */
const storedBefore = (): Annotation => {
  const scanned = highlight({ anchor: { kind: "pdf", page: 1, rects: [{ x: 10, y: 20, w: 100, h: 20 }] } });
  return make(scanned);
};

describe("annotationHash", () => {
  it("annotationHash of an imported annotation is unchanged by the new optional fields", () => {
    const base = { kind: "highlight" as const, body: "key claim", quote: "informal markets", color: "#ffd400", pageLabel: "1" };
    const anchor = { kind: "pdf" as const, id: "0192f3a0-7b1c-7c3e-8a41-5d2e9f0a1b22", assetId: "0192f3a0-7b1c-7c3e-8a41-5d2e9f0a1b11", page: 1, rects: [{ x: 10, y: 20, w: 100, h: 20 }] };
    const plain = annotationHash({ ...base, anchors: [anchor] });
    // The sort index and the anchor's id are not content; a name that is absent adds nothing.
    expect(annotationHash({ ...base, anchors: [{ ...anchor, id: "other", sortIndex: SORT }] })).toBe(plain);
    expect(annotationHash({ ...base, colorName: undefined, anchors: [anchor] } as never)).toBe(plain);
    // A colour chosen here is content.
    expect(annotationHash({ ...base, colorName: "green", anchors: [anchor] } as never)).not.toBe(plain);
  });

  it("an annotation hashed before this change is still unedited", () => {
    // Frozen from the code as it was before this task (anchor key order as a stored annotation has it).
    const stored = {
      kind: "highlight" as const,
      body: "key claim",
      quote: "informal markets",
      color: "#ffd400",
      pageLabel: "1",
      anchors: [{ kind: "pdf" as const, id: "0192f3a0-7b1c-7c3e-8a41-5d2e9f0a1b22", assetId: "0192f3a0-7b1c-7c3e-8a41-5d2e9f0a1b11", page: 1, rects: [{ x: 10, y: 20, w: 100, h: 20 }] }],
    };
    expect(annotationHash(stored)).toBe("7b0846cd0f0a11ecf9fa641d75a39b164842a8a4c4060a8c5f2da67388842e2f");
    expect(annotationHash({ kind: "note", pageLabel: "3", body: "n", anchors: [] })).toBe("83da344ffc4faef269db7eff09ba4d4785de99314f1a9db51d89464b02a3f1ed");
    const ann = Annotation.parse({ id: newId(), sourceId: SOURCE_ID, ...stored, externalKey: "zotero:K", externalHash: "7b0846cd0f0a11ecf9fa641d75a39b164842a8a4c4060a8c5f2da67388842e2f", author: "a", createdAt: "2024-05-03T09:00:00.000Z" });
    expect(unedited(ann)).toBe(true);
    // Back-filling its sort index does not make it look edited.
    const filled = { ...ann, anchors: ann.anchors.map((x) => (x.kind === "pdf" ? { ...x, sortIndex: SORT } : x)) };
    expect(unedited(filled)).toBe(true);
  });
});

describe("planAnnotations", () => {
  it("planAnnotations keeps a recoloured imported highlight", () => {
    const ex = storedBefore();
    const recoloured = { ...ex, colorName: "green" as const };
    // Zotero changed the quote in the meantime: the researcher's colour wins, nothing is overwritten, and it is reported as kept.
    const plan = planAnnotations(fileWith([recoloured]), [highlight({ quote: "informal markets in Lagos" })], make);
    expect(plan.updated).toEqual([]);
    expect(plan.added).toEqual([]);
    expect(plan.kept).toEqual(["zotero:ANNO0001"]);
    // And when Zotero did not change it, nothing happens at all.
    const same = planAnnotations(fileWith([recoloured]), [highlight()], make);
    expect(same).toMatchObject({ updated: [], added: [], kept: [], backfilled: [] });
  });

  it("planAnnotations keeps an imported highlight given a note here", () => {
    const ex = storedBefore();
    const noted = { ...ex, body: "my own note" };
    const plan = planAnnotations(fileWith([noted]), [highlight({ body: "key claim, revised" })], make);
    expect(plan.updated).toEqual([]);
    expect(plan.kept).toEqual(["zotero:ANNO0001"]);
  });

  it("planAnnotations does not re-add a deleted imported highlight", () => {
    const plan = planAnnotations(fileWith([], { deletedAnnotationKeys: ["zotero:ANNO0001"] }), [highlight(), highlight({ key: "zotero:ANNO0002" })], make);
    expect(plan.added.map((a) => a.externalKey)).toEqual(["zotero:ANNO0002"]);
    expect(plan.deletedHere).toBe(1);
  });

  it("a re-import back-fills the sort index of an unchanged imported annotation and reports no change", () => {
    const ex = storedBefore();
    expect(ex.anchors[0]).not.toHaveProperty("sortIndex");
    const plan = planAnnotations(fileWith([ex]), [highlight()], make);
    expect(plan.updated).toEqual([]);
    expect(plan.kept).toEqual([]);
    expect(plan.added).toEqual([]);
    expect(plan.backfilled).toHaveLength(1);
    const { before, after } = plan.backfilled[0]!;
    expect(before).toBe(ex);
    expect(after.id).toBe(ex.id);
    expect(after.anchors[0]).toMatchObject({ id: ex.anchors[0]!.id, sortIndex: SORT });
    expect(after.externalHash).toBe(ex.externalHash);
    expect(after.modifiedAt).toBeUndefined();
    expect(unedited(after)).toBe(true);
  });

  it("a re-import never back-fills an annotation the researcher changed", () => {
    const ex = storedBefore();
    for (const changed of [{ ...ex, colorName: "green" as const }, { ...ex, body: "mine" }]) {
      const plan = planAnnotations(fileWith([changed]), [highlight()], make);
      expect(plan.backfilled).toEqual([]);
      expect(plan.updated).toEqual([]);
    }
    // One deleted here is not brought back to be back-filled either.
    const gone = planAnnotations(fileWith([], { deletedAnnotationKeys: ["zotero:ANNO0001"] }), [highlight()], make);
    expect(gone.backfilled).toEqual([]);
    expect(gone.added).toEqual([]);
  });

  it("an annotation that already has a sort index is left alone", () => {
    const ex = make(highlight());
    expect(ex.anchors[0]).toMatchObject({ sortIndex: SORT });
    const plan = planAnnotations(fileWith([ex]), [highlight({ anchor: { kind: "pdf", page: 1, rects: [{ x: 10, y: 20, w: 100, h: 20 }], sortIndex: "00000|000999|00001" } })], make);
    expect(plan).toMatchObject({ updated: [], backfilled: [], kept: [] });
  });

  it("FR-1022: a comment an earlier import stored in one line, marks and all, has not changed at the source", () => {
    const now = highlight({ body: "key\nclaim", formerBody: "key <b>claim</b>" });
    const ex = { ...storedBefore(), body: "key <b>claim</b>" };
    ex.externalHash = annotationHash(ex);
    // Still as it was imported: it stays, and gains its sort index like any other, with its item changed in Zotero or not.
    const plan = planAnnotations(fileWith([ex]), [now], make);
    expect(plan).toMatchObject({ added: [], updated: [], kept: [], backfilled: [{ before: ex, after: { body: "key <b>claim</b>" } }] });
    expect(planBackfill(fileWith([ex], { source: { id: SOURCE_ID } } as never), [now])).toMatchObject([{ before: ex, after: { body: "key <b>claim</b>", anchors: [{ sortIndex: SORT }] } }]);
    // Edited here: kept, with nothing to report.
    expect(planAnnotations(fileWith([{ ...ex, body: "mine" }]), [now], make)).toMatchObject({ updated: [], kept: [], backfilled: [] });
    // Something else of it changed in Zotero: that comes in, and the comment stays as it was stored.
    const recoloured = planAnnotations(fileWith([ex]), [{ ...now, color: "#5fb236" }], make).updated[0]!.after;
    expect(recoloured).toMatchObject({ color: "#5fb236", body: "key <b>claim</b>" });
    expect(recoloured.externalHash).toBe(annotationHash(recoloured)); // as imported, not as edited here
    // Changed in Zotero: it comes in as it reads now.
    const changed = planAnnotations(fileWith([ex]), [highlight({ body: "key\nclaims", formerBody: "key <b>claims</b>" })], make);
    expect(changed.updated.map((u) => u.after.body)).toEqual(["key\nclaims"]);
  });

  it("FR-1022: a comment edited here into its former one-line form is not reported while Zotero's is the one last imported", () => {
    const now = highlight({ body: "first point\nsecond point", formerBody: "first point second point" });
    const joined = { ...make(now), body: "first point second point" };
    expect(planAnnotations(fileWith([joined]), [now], make)).toMatchObject({ added: [], updated: [], kept: [], backfilled: [] });
    // Changed in Zotero as well: kept here, and reported.
    const changed = highlight({ body: "first point\nthird point", formerBody: "first point third point" });
    expect(planAnnotations(fileWith([joined]), [changed], make)).toMatchObject({ updated: [], kept: ["zotero:ANNO0001"] });
  });

  it("a changed-at-source, unedited annotation is still updated, now with its new sort index", () => {
    const ex = storedBefore();
    const plan = planAnnotations(fileWith([ex]), [highlight({ quote: "informal markets in Lagos" })], make);
    expect(plan.backfilled).toEqual([]);
    expect(plan.updated).toHaveLength(1);
    expect(plan.updated[0]!.after.anchors[0]).toMatchObject({ sortIndex: SORT });
  });
});

describe("an EPUB highlight's sort index (FR-1125)", () => {
  const ESORT = "00003|00000120";
  const CFI = "epubcfi(/6/8!/4/2,/1:0,/1:12)";
  const BOOK = { id: newId(), sha256: "b".repeat(64) } as never;
  const inBook = (over: Partial<ScanAnnotation> = {}): ScanAnnotation => ({
    key: "zotero:EPUB0001",
    kind: "highlight",
    quote: "a crowded street",
    color: "#ffd400",
    createdAt: "2024-05-03T09:00:00.000Z",
    file: "b.epub",
    anchor: { kind: "epub-cfi", cfi: CFI, sortIndex: ESORT },
    ...over,
  });
  const makeIn = (a: ScanAnnotation) => toAnnotation(a, SOURCE_ID, "importer", (file) => (file === "b.epub" ? BOOK : ASSET));
  const before = () => makeIn(inBook({ anchor: { kind: "epub-cfi", cfi: CFI } }));
  const source = (annotations: Annotation[]) => fileWith(annotations, { source: { id: SOURCE_ID } } as never);

  it("is stored with the anchor, and only when there is one", () => {
    const stored = makeIn(inBook());
    expect(stored.anchors).toEqual([{ kind: "epub-cfi", id: stored.anchors[0]!.id, assetId: (BOOK as { id: string }).id, cfi: CFI, sortIndex: ESORT }]);
    expect(Object.keys(before().anchors[0]!)).not.toContain("sortIndex"); // no key with the value undefined
  });

  it("is not content: the hash is the same with and without it", () => {
    expect(makeIn(inBook()).externalHash).toBe(before().externalHash);
    expect(unedited({ ...before(), anchors: makeIn(inBook()).anchors })).toBe(true);
  });

  it("a re-import back-fills an unchanged, unedited one and reports no change", () => {
    const ex = before();
    const plan = planAnnotations(fileWith([ex]), [inBook()], makeIn);
    expect(plan).toMatchObject({ added: [], updated: [], kept: [] });
    expect(plan.backfilled).toEqual([{ before: ex, after: { ...ex, anchors: [{ ...ex.anchors[0]!, sortIndex: ESORT }] } }]);
    expect(planBackfill(source([ex]), [inBook()])).toEqual(plan.backfilled);
  });

  it("not one edited here, nor one whose place differs, nor one that has an index already", () => {
    const ex = before();
    for (const changed of [{ ...ex, colorName: "green" as const }, { ...ex, body: "mine" }]) {
      expect(planAnnotations(fileWith([changed]), [inBook()], makeIn)).toMatchObject({ backfilled: [], updated: [] });
      expect(planBackfill(source([changed]), [inBook()])).toEqual([]);
    }
    // Another place in the book is a change at the source: it comes in as an update, not as a back-fill.
    const moved = inBook({ anchor: { kind: "epub-cfi", cfi: "epubcfi(/6/10!/4/2,/1:0,/1:12)", sortIndex: "00004|00000001" } });
    const plan = planAnnotations(fileWith([ex]), [moved], makeIn);
    expect(plan.backfilled).toEqual([]);
    expect(plan.updated.map((u) => u.after.anchors[0])).toMatchObject([{ cfi: "epubcfi(/6/10!/4/2,/1:0,/1:12)", sortIndex: "00004|00000001" }]);
    expect(planBackfill(source([ex]), [moved])).toEqual([]);
    // A newer index is not written.
    const has = makeIn(inBook());
    const newer = inBook({ anchor: { kind: "epub-cfi", cfi: CFI, sortIndex: "00003|00000999" } });
    expect(planAnnotations(fileWith([has]), [newer], makeIn)).toMatchObject({ updated: [], backfilled: [], kept: [] });
    expect(planBackfill(source([has]), [newer])).toEqual([]);
    // Nothing scanned to give: nothing.
    expect(planBackfill(source([ex]), [inBook({ anchor: { kind: "epub-cfi", cfi: CFI } })])).toEqual([]);
  });

  it("the index goes only to an anchor of its own kind, at the same place", () => {
    const ex = before();
    const [home] = ex.anchors;
    const next = (anchor: object) => ({ ...ex, anchors: [{ ...home!, ...anchor }] }) as Annotation;
    expect(withSortIndex(ex, next({ sortIndex: ESORT }))?.anchors[0]).toMatchObject({ cfi: CFI, sortIndex: ESORT });
    expect(withSortIndex(ex, next({ cfi: "epubcfi(/6/10!/4/2,/1:0,/1:12)", sortIndex: ESORT }))).toBeUndefined();
    expect(withSortIndex(ex, next({}))).toBeUndefined();
    expect(withSortIndex(next({ sortIndex: "00001|00000001" }), next({ sortIndex: ESORT }))).toBeUndefined();
    // Never across kinds, either way.
    const page = storedBefore();
    expect(withSortIndex(ex, { ...ex, anchors: [{ ...page.anchors[0]!, sortIndex: SORT }] } as Annotation)).toBeUndefined();
    expect(withSortIndex(page, { ...page, anchors: [{ ...home!, sortIndex: ESORT }] } as Annotation)).toBeUndefined();
  });

  it("a source with a PDF and an EPUB annotation back-fills each into its own anchor", () => {
    const [page, book] = [storedBefore(), before()];
    const want = [
      { before: page, after: { ...page, anchors: [{ ...page.anchors[0]!, sortIndex: SORT }] } },
      { before: book, after: { ...book, anchors: [{ ...book.anchors[0]!, sortIndex: ESORT }] } },
    ];
    expect(planBackfill(source([page, book]), [highlight(), inBook()])).toEqual(want);
    expect(planAnnotations(fileWith([page, book]), [highlight(), inBook()], makeIn).backfilled).toEqual(want);
    // Each of them alone, with the other already filled.
    expect(planBackfill(source([want[0]!.after, book]), [highlight(), inBook()])).toEqual([want[1]]);
    expect(planBackfill(source([page, want[1]!.after]), [highlight(), inBook()])).toEqual([want[0]]);
    // The asset is the one the stored anchor is in, not a guess.
    expect((planBackfill(source([page, book]), [highlight(), inBook()])[1]!.after.anchors[0] as { assetId: string }).assetId).toBe((BOOK as { id: string }).id);
  });
});
