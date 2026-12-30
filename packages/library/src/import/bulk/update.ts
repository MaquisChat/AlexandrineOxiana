/**
 * Incremental re-import (R72; package-internal): what a changed item at its source (e.g. a Zotero
 * item whose version token changed) does to the source it was imported as.
 *
 * Only fields whose current value still equals the value the previous import recorded (the newest
 * field evidence of the item's evidence kind, e.g. 'zotero') are updated: a field the user (or
 * anything else) changed since is kept and reported. A field the previous import did not record is
 * filled only if the source lacks it. Every update adds the new value as evidence of that kind, so
 * the next re-import compares with it. Provenance is never touched. The plan is recorded as a
 * MergeRecord (filled fields with their values before and after, evidence, assets, tags and
 * annotations added), so undo reverts it exactly like a merge (R61).
 *
 * Also here: ScanAnnotation → Annotation, and unique citation keys.
 */
import { isDeepStrictEqual } from "node:util";
import { Annotation, BIBLIO_FIELDS, ZOTERO_CONFLICT_CHECK, newId, primary, type Asset, type FieldEvidence, type FieldVerification, type MultiText, type SourceDraft, type SourceFile } from "@ao/core";
import { annotationHash, getAt, unedited, type FilledField } from "./merge.js";
import type { ScanAnnotation, ScanItem } from "./scan.js";

/** The fields an update may change, as JSON pointers (the ones resolution records evidence for, and the URL). */
export const UPDATABLE = [
  "/type", "/title", "/creators", "/issued", "/container", "/publisher",
  ...BIBLIO_FIELDS.map((k) => `/${k}` as const),
  "/identifiers/doi", "/identifiers/isbn", "/identifiers/issn", "/identifiers/arxiv", "/identifiers/url",
] as const;
/** Fields a source cannot be without: an update changes them but never removes them. */
const REQUIRED = new Set(["/type", "/title", "/creators"]);

const present = (v: unknown) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);
const norm = (v: unknown) => (present(v) ? v : undefined);

/** A field's value as evidence records it (titles and containers as their primary text). */
export function asEvidence(path: string, v: unknown): unknown {
  if (path === "/title" || path === "/container") return v && typeof v === "object" ? norm(primary(v as MultiText).trim()) : norm(v);
  return norm(v);
}

/** The item's reference values, per updatable field (evidence form). */
export function referenceValues(ref: Partial<SourceDraft>): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const ids = (ref.identifiers ?? {}) as Record<string, unknown>;
  const all: Record<string, unknown> = {
    "/type": ref.type,
    "/title": ref.title,
    "/creators": ref.creators,
    "/issued": ref.issued,
    "/container": ref.container,
    "/publisher": ref.publisher,
    ...Object.fromEntries(BIBLIO_FIELDS.map((k) => [`/${k}`, ref[k]])),
    "/identifiers/doi": ids.doi,
    "/identifiers/isbn": ids.isbn,
    "/identifiers/issn": ids.issn,
    "/identifiers/arxiv": ids.arxiv,
    "/identifiers/url": ids.url,
  };
  for (const p of UPDATABLE) {
    const v = asEvidence(p, all[p]);
    if (v !== undefined) out.set(p, v);
  }
  return out;
}

/** A MultiText whose original text becomes `value` (other variants kept). */
function withPrimary(cur: MultiText | undefined, value: string, fallback: MultiText | undefined): MultiText {
  if (!cur) return fallback ?? { variants: [{ lang: "und", kind: "original", value }] };
  const i = cur.variants.findIndex((v) => v.kind === "original");
  const at = i >= 0 ? i : 0;
  const variants = cur.variants.map((v, k) => (k === at ? { lang: v.lang, kind: v.kind, value } : v));
  return { variants: variants.length ? variants : [{ lang: "und", kind: "original", value }] };
}

export interface UpdatePlan {
  filled: FilledField[];
  evidence: FieldEvidence[];
  /** Fields changed since the previous import: kept. */
  kept: string[];
  /**
   * Task Z6 (with `conflicts`): fields changed at the source AND here since the previous import, to three different
   * values, both present. The value here is kept; the source's value (`value`, in evidence form) is recorded as
   * evidence (it is also in `evidence`) and the field is to be marked in conflict (see conflictVerification). Not in
   * `kept`. Without the option, such a field is in `kept`, as before.
   */
  conflicts: Array<{ path: string; value: unknown }>;
  /**
   * R236 a (with `keepCleared`: both Zotero importers): fields the source no longer has a value for that have one here: kept here, edited or
   * not; the clearing is in `evidence` as an empty value (`null`), so it is noticed once. Not emptied, not asked.
   */
  cleared: string[];
}

/** Task Z6: the reason a field changed in Zotero and here is in conflict (Accept 1; no value in it). */
export const ZOTERO_CONFLICT_REASON = "Zotero now has a different value; you changed it here.";

/**
 * Task Z6: the verification entry of a field changed in Zotero and here (Accept 1): in conflict, Zotero's value as
 * the one value given against it, the record's own value as `current`.
 */
export function conflictVerification(cur: SourceFile, c: { path: string; value: unknown }, source: FieldEvidence["source"]): FieldVerification {
  const here = getAt(cur.source, c.path);
  return { status: "conflict", checks: [ZOTERO_CONFLICT_CHECK], reason: ZOTERO_CONFLICT_REASON, values: [{ value: c.value, source }], ...(here !== undefined ? { current: here } : {}) };
}

/**
 * What an update changes on `cur` (see the module comment). `kind` is the evidence kind the
 * previous import recorded its values under; `source` the evidence source for the new ones.
 *
 * How "changed here" and "what the last import brought" are known, for every kind of field: the last import's value
 * is the NEWEST field evidence of the source's kind (`prev`, in evidence form: a title or container as its primary
 * text, trimmed; creators, dates, identifiers and plain strings as stored; an empty value as absent). The value here
 * is the source's own value in the same form (`now`). Changed at the source: `next` differs from `prev`. Changed
 * here: `now` differs from `prev` (a field the researcher cleared is `now` absent; one the researcher only confirmed
 * without changing it is `now` equal to `prev`, so not changed here). Lists are compared whole (deep equality).
 * Task Z6 (`opts.conflicts`): changed on both sides to different values, both present → `conflicts`; the same value
 * on both sides is no conflict (the value is recorded as evidence only); the researcher cleared it here → `kept`, as
 * before (the existing confirm cannot record an empty value, so such an entry could not be settled as the researcher
 * chose); the source cleared it while it has a value here (edited or not) → `cleared` (`opts.keepCleared`, R236 a: kept here, noted once,
 * counted; never emptied).
 */
export function planUpdate(cur: SourceFile, ref: NonNullable<ScanItem["referenceMetadata"]>, source: FieldEvidence["source"], at: string, opts: { conflicts?: boolean; keepCleared?: boolean } = {}): UpdatePlan {
  const next = referenceValues(ref);
  const plan: UpdatePlan = { filled: [], evidence: [], kept: [], conflicts: [], cleared: [] };
  const s = cur.source;
  for (const path of UPDATABLE) {
    /** What the source said last (empty when it last cleared the field), and the last value it had (R236 a). */
    let seen: unknown;
    let lastValue: unknown;
    let recorded = false;
    for (const e of cur.fieldEvidence) {
      if (e.field === path && e.source.kind === source.kind) {
        seen = norm(e.value);
        if (seen !== undefined) lastValue = seen;
        recorded = true;
      }
    }
    // "What the last import brought", for telling a change here: with `keepCleared`, the last
    // VALUE the source gave (a clearing noted since is not a value here's field can have kept); otherwise, as before.
    const prev = opts.keepCleared ? lastValue : seen;
    const nv = next.get(path);
    if (recorded && isDeepStrictEqual(nv, seen)) continue; // unchanged at the source (a clearing noticed once)
    // FR-1022: nor is it changed there when only this app reads the same people otherwise now.
    if (recorded && path === "/creators" && ref.formerCreators && isDeepStrictEqual(ref.formerCreators, seen)) continue;
    const now = asEvidence(path, getAt(s, path));
    // R236 a (Zotero Web): the source no longer has a value that this field has here: the value here stays, edited or
    // not; the clearing is recorded as the source's evidence (an empty value), so it is noticed once, and counted.
    if (opts.keepCleared && recorded && nv === undefined && now !== undefined) {
      plan.cleared.push(path);
      plan.evidence.push({ field: path, value: null, source, at });
      continue;
    }
    const evidence = nv === undefined ? [] : [{ field: path, value: nv, source, at }];
    if (isDeepStrictEqual(now, nv)) {
      // Already the new value: only record it (so the next re-import compares with it).
      if (nv !== undefined && !isDeepStrictEqual(prev, nv)) plan.evidence.push(...evidence);
      continue;
    }
    const mayChange = recorded ? isDeepStrictEqual(now, prev) : now === undefined;
    if (!mayChange) {
      // Z6: changed here AND at the source, to different values, both present: the value here is kept, the source's
      // recorded beside it as evidence (so the same value never asks again: it is then `prev`), the field in conflict.
      if (opts.conflicts && recorded && now !== undefined && nv !== undefined) {
        plan.conflicts.push({ path, value: nv });
        plan.evidence.push(...evidence);
        continue;
      }
      // Changed since the previous import (by the user or another step): kept. A field the previous
      // import never recorded is not the import's to change, and not reported.
      if (recorded) plan.kept.push(path);
      continue;
    }
    if (nv === undefined && REQUIRED.has(path)) continue;
    const before = getAt(s, path);
    let after: unknown = nv;
    if (path === "/title") after = withPrimary(s.title, nv as string, ref.title);
    else if (path === "/container") after = withPrimary(s.container, nv as string, ref.container);
    plan.filled.push({ path, ...(before !== undefined ? { before } : {}), after });
    plan.evidence.push(...evidence);
  }
  return plan;
}

/**
 * A scanned annotation as stored: its anchor points into the asset its file became, or, for a file that was
 * not downloaded again (Z4: `assetSha256`), into the asset `assetBySha` finds by that hash (none: no anchor;
 * never a guess).
 */
export function toAnnotation(
  a: ScanAnnotation,
  sourceId: string,
  actor: string,
  assetFor: (file: string) => Asset | undefined,
  assetBySha?: (sha256: string) => Asset | undefined,
): Annotation {
  const asset = a.file ? assetFor(a.file) : a.assetSha256 && assetBySha ? assetBySha(a.assetSha256) : undefined;
  const anchors =
    asset && a.anchor
      ? [a.anchor.kind === "pdf" ? { kind: "pdf" as const, id: newId(), assetId: asset.id, page: a.anchor.page, rects: a.anchor.rects, ...(a.anchor.sortIndex ? { sortIndex: a.anchor.sortIndex } : {}) } : { kind: "epub-cfi" as const, id: newId(), assetId: asset.id, cfi: a.anchor.cfi, ...(a.anchor.sortIndex ? { sortIndex: a.anchor.sortIndex } : {}) }]
      : [];
  // A page number with no asset to anchor in is kept as the label.
  const pageLabel = a.pageLabel ?? (a.anchor?.kind === "pdf" && !anchors.length ? String(a.anchor.page) : undefined);
  const content = {
    kind: a.kind,
    anchors,
    ...(a.body ? { body: a.body } : {}),
    ...(a.quote ? { quote: a.quote } : {}),
    ...(a.color ? { color: a.color } : {}),
    ...(pageLabel ? { pageLabel: pageLabel.slice(0, 64) } : {}),
  };
  return Annotation.parse({
    id: newId(),
    sourceId,
    ...content,
    externalKey: a.key.slice(0, 256),
    externalHash: annotationHash(content),
    // D22: the author Zotero gave, or none. Never the actor (this computer's account name in the app): an
    // annotation's author is library data, and a local account name does not belong there. `actor` is kept in
    // the signature for callers; it no longer fills a missing author.
    ...(a.author ? { author: a.author } : {}),
    createdAt: a.createdAt ?? new Date().toISOString(),
  });
}

/** Per source (R74 I4): at most this many annotations, and this much of their text in all. */
export const MAX_SOURCE_ANNOTATIONS = 10_000;
export const MAX_SOURCE_ANNOTATION_TEXT = 16 * 1024 * 1024;

const textOf = (a: { body?: string; quote?: string }) => (a.body?.length ?? 0) + (a.quote?.length ?? 0);

/** Takes annotations while the source stays within the caps (given what it already has, or its count and text); counts the rest. */
export function capAnnotations<T extends { body?: string; quote?: string }>(
  have: Array<{ body?: string; quote?: string }> | { count: number; chars: number },
  list: T[],
): { kept: T[]; dropped: number } {
  let count = Array.isArray(have) ? have.length : have.count;
  let chars = Array.isArray(have) ? have.reduce((n, a) => n + textOf(a), 0) : have.chars;
  const kept: T[] = [];
  for (const a of list) {
    const t = textOf(a);
    if (count + 1 > MAX_SOURCE_ANNOTATIONS || chars + t > MAX_SOURCE_ANNOTATION_TEXT) continue;
    count++;
    chars += t;
    kept.push(a);
  }
  return { kept, dropped: list.length - kept.length };
}

export interface AnnotationPlan {
  added: Annotation[];
  updated: Array<{ before: Annotation; after: Annotation }>;
  /**
   * Annotations imported before Zotero's sort index was kept, unchanged since: they gain it (R195). Not a
   * change to report, nor an edit (the hash ignores it), but written and recorded so undo puts it back.
   */
  backfilled: Array<{ before: Annotation; after: Annotation }>;
  /** External keys of annotations changed at the source but edited here: kept. */
  kept: string[];
  dropped: number;
  /** Annotations the researcher deleted here that the source still has: not added again. */
  deletedHere: number;
}

/**
 * `ex` with the sort index of `next`'s anchors where it has none: a PDF anchor from a PDF anchor on the same page, an
 * EPUB anchor from an EPUB anchor at the same place (FR-1125), never across kinds; undefined when there is nothing to add.
 */
export function withSortIndex(ex: Annotation, next: Annotation): Annotation | undefined {
  if (ex.anchors.length !== next.anchors.length) return undefined;
  let any = false;
  const anchors = ex.anchors.map((x, i) => {
    const n = next.anchors[i]!;
    if (x.kind === "pdf" && n.kind === "pdf" && !x.sortIndex && n.sortIndex && x.page === n.page) {
      any = true;
      return { ...x, sortIndex: n.sortIndex };
    }
    if (x.kind === "epub-cfi" && n.kind === "epub-cfi" && !x.sortIndex && n.sortIndex && x.cfi === n.cfi) {
      any = true;
      return { ...x, sortIndex: n.sortIndex };
    }
    return x;
  });
  return any ? { ...ex, anchors } : undefined;
}

/**
 * FR-1022: the annotation as scanned (`next`, made from `s`), for comparing with the stored `ex`. A comment that Zotero still
 * has as an import before FR-1022 read it (in one line, marks and all) counts as that import read it: it has not changed at
 * its source, and it stays as stored when something else of the annotation did.
 */
function asStored(ex: Annotation, next: Annotation, s: ScanAnnotation): Annotation {
  // Still the comment last imported: unchanged, whatever was made of it here.
  if (s.formerBody === undefined || ex.externalHash === next.externalHash) return next;
  const former = { ...next, body: s.formerBody };
  const externalHash = annotationHash(former);
  return ex.body === s.formerBody || ex.externalHash === externalHash ? { ...former, externalHash } : next;
}

/**
 * A re-import's annotations (R75): new ones (by external key) are added within the caps; one
 * changed at the source is updated while it is still as last imported (its content hash), and kept
 * (reported) when it was edited here since.
 */
export function planAnnotations(sf: SourceFile, scanned: ScanAnnotation[], make: (a: ScanAnnotation) => Annotation): AnnotationPlan {
  const byKey = new Map(sf.annotations.filter((a) => a.externalKey).map((a) => [a.externalKey!, a]));
  const plan: AnnotationPlan = { added: [], updated: [], backfilled: [], kept: [], dropped: 0, deletedHere: 0 };
  const deleted = new Set(sf.deletedAnnotationKeys ?? []);
  const fresh: Annotation[] = [];
  const seen = new Set<string>();
  for (const s of scanned) {
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    const ex = byKey.get(s.key);
    if (!ex && deleted.has(s.key.slice(0, 256))) {
      plan.deletedHere++; // the researcher deleted it here: not brought back
      continue;
    }
    let next = make(s);
    if (ex && (s.fileMissing || (s.assetSha256 && s.anchor)) && !next.anchors.length && ex.anchors.length) {
      // Z4: the stored file it is anchored in is not among the source's assets (removed here, or a hash that
      // matches none), or (FR-1044) its file is not in Zotero's folder now. No asset is guessed: the one stored
      // here keeps the anchors it has, and only what Zotero says of its content is compared.
      // (The page is a label only when there is no anchor: with the anchors kept, only Zotero's own label stays.)
      const { pageLabel: _page, ...rest } = next;
      const base: Annotation = s.pageLabel ? { ...rest, pageLabel: s.pageLabel.slice(0, 64) } : rest;
      const anchors = ex.anchors;
      next = { ...base, anchors, externalHash: annotationHash({ ...base, anchors }) };
    }
    if (!ex) {
      fresh.push(next);
      continue;
    }
    next = asStored(ex, next, s);
    if (ex.externalHash === next.externalHash) {
      // Unchanged at the source. One imported before the sort index was kept, and not changed here, gains it.
      if (ex.externalHash && unedited(ex)) {
        const after = withSortIndex(ex, next);
        if (after) plan.backfilled.push({ before: ex, after });
      }
      continue;
    }
    if (!unedited(ex)) {
      plan.kept.push(s.key);
      continue;
    }
    // The stored author is kept as it is (one stored before D22 was fixed may hold the old fallback): the author
    // is not content (annotationHash leaves it out), so it is neither Zotero's change nor the researcher's.
    const { author: _a, ...rest } = next;
    plan.updated.push({ before: ex, after: { ...rest, id: ex.id, ...(ex.author !== undefined ? { author: ex.author } : {}), createdAt: ex.createdAt } });
  }
  // Updates may grow the text too: within the 16 MB cap, in order; the rest is left as it is (counted).
  let chars = sf.annotations.reduce((n, a) => n + textOf(a), 0);
  const updates: AnnotationPlan["updated"] = [];
  for (const u of plan.updated) {
    const grown = chars - textOf(u.before) + textOf(u.after);
    if (grown > MAX_SOURCE_ANNOTATION_TEXT) {
      plan.dropped++;
      continue;
    }
    chars = grown;
    updates.push(u);
  }
  plan.updated = updates;
  const capped = capAnnotations({ count: sf.annotations.length, chars }, fresh);
  plan.added = capped.kept;
  plan.dropped += capped.dropped;
  return plan;
}

/**
 * The sort-index back-fills alone (R196), for an item Zotero did not change: no files are read or hashed.
 * Only an annotation that has no index yet, is as last imported and whose scanned content (anchored in the
 * asset it is already anchored in) hashes the same is touched; a source with none costs one pass over its list.
 * A place in a PDF and a place in an EPUB alike (FR-1125): the index goes to the stored anchor of the scanned one's kind.
 */
export function planBackfill(sf: SourceFile, scanned: ScanAnnotation[]): Array<{ before: Annotation; after: Annotation }> {
  const out: Array<{ before: Annotation; after: Annotation }> = [];
  const byKey = new Map<string, Annotation>();
  for (const a of sf.annotations) {
    if (a.externalKey && a.externalHash && a.anchors.some((x) => (x.kind === "pdf" || x.kind === "epub-cfi") && !x.sortIndex)) byKey.set(a.externalKey, a);
  }
  if (!byKey.size) return out;
  const seen = new Set<string>();
  for (const s of scanned) {
    const ex = byKey.get(s.key);
    if (!ex || seen.has(s.key) || !s.anchor?.sortIndex) continue;
    seen.add(s.key);
    const kind = s.anchor.kind;
    const home = ex.anchors.find((x) => x.kind === kind);
    if (!home || !unedited(ex)) continue;
    const inHome = () => ({ id: home.assetId }) as Asset;
    const next = asStored(ex, toAnnotation(s, sf.source.id, "", inHome, inHome), s);
    if (next.externalHash !== ex.externalHash) continue;
    const after = withSortIndex(ex, next);
    if (after) out.push({ before: ex, after });
  }
  return out;
}

/** `key`, or `key` + a, b, … z, aa, ab … — the first one not in `taken` (then taken). */
export function uniqueKey(taken: Set<string>, key: string): string {
  let out = key;
  for (let n = 0; taken.has(out); n++) out = key + suffix(n);
  taken.add(out);
  return out;
}

function suffix(n: number): string {
  let s = "";
  let k = n;
  do {
    s = String.fromCharCode(97 + (k % 26)) + s;
    k = Math.floor(k / 26) - 1;
  } while (k >= 0);
  return s;
}
