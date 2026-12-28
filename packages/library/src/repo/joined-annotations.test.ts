/**
 * FR-1180: joinAnnotations tells its caller which stored version of a highlight went and which stands in its place, so
 * that the write that stores the join can say so in the change log. Telling changes nothing of what it returns.
 */
import { newId, type Annotation } from "@ao/core";
import { describe, expect, it } from "vitest";
import { annotationHash } from "../import/bulk/merge.js";
import { joinAnnotations } from "./joined-annotations.js";

const SID = newId();
const AT = "2026-11-13T10:00:00.000Z";
const made = (quote: string, more: Partial<Annotation> = {}): Annotation => ({ id: newId(), sourceId: SID, kind: "highlight", anchors: [], quote, author: "tester", createdAt: AT, ...more });
/** One as an import stores it, with the hash of its content; `edit`: what a person changed since. */
const brought = (quote: string, key: string, edit: Partial<Annotation> = {}): Annotation => {
  const a = made(quote, { externalKey: key, author: "zotero-user" });
  return { ...a, externalHash: annotationHash(a), ...edit };
};
const noted = (a: Annotation, body: string, at = "2026-11-13T12:00:00.000Z"): Annotation => ({ ...a, body, modifiedAt: at, modifiedBy: "tester" });
const place = (assetId: string): Annotation["anchors"][number] => ({ kind: "pdf", id: newId(), assetId, page: 1, rects: [{ x: 1, y: 2, w: 3, h: 4 }] });

type Args = [held: Annotation[], given: Annotation[], inside: Annotation[], deletedKeys: string[], anew: boolean];
/** The join's result, checked to be the same with and without the telling, and the pairs told: [went, stands]. */
function joined(...args: Args): { out: Annotation[]; pairs: Array<[Annotation, Annotation]> } {
  const pairs: Array<[Annotation, Annotation]> = [];
  const out = joinAnnotations(...args, (went, stands) => pairs.push([went, stands]));
  expect(out).toEqual(joinAnnotations(...args));
  expect(JSON.stringify(out)).toBe(JSON.stringify(joinAnnotations(...args)));
  return { out, pairs };
}

describe("FR-1180: joinAnnotations tells which stored version went", () => {
  it("nothing where the file, the record and the caller hold the same, or where each holds its own", () => {
    const [x, y, z] = [made("quokka"), made("wombat"), brought("numbat", "zotero:NUMBAT01")];
    expect(joined([x, z], [x, z], [x, z], [], false).pairs).toEqual([]);
    expect(joined([x], [y], [y], [], true)).toEqual({ out: [x, y], pairs: [] });
    expect(joined([x], [y], [], [], false)).toEqual({ out: [x, y], pairs: [] });
  });

  it("a record from before, the same id: the file's stands where nothing was changed here, and the record's went", () => {
    const s = made("quokka");
    const a = noted(s, "from the other computer");
    expect(joined([a], [s], [s], [], false)).toEqual({ out: [a], pairs: [[s, a]] });
  });

  it("a record from before that holds what the file holds: a change made here is the caller's own, and is not told", () => {
    const s = made("quokka");
    const m = noted(s, "made here");
    expect(joined([s], [m], [s], [], false)).toEqual({ out: [m], pairs: [] });
    // Also beside one more that only the file holds.
    const more = made("wombat");
    expect(joined([s, more], [m], [s], [], false)).toEqual({ out: [m, more], pairs: [] });
  });

  it("a record from before, the file's differs from it and a person changed it here: only the file's went", () => {
    const s = brought("wombat", "zotero:WOMBAT01");
    const a = noted(s, "from the other computer", "2026-11-12T10:00:00.000Z");
    const m = noted(s, "made here");
    expect(joined([a], [m], [s], [], false)).toEqual({ out: [m], pairs: [[a, m]] });
    // Under another id: the file's goes with its id.
    const b = { ...a, id: newId() };
    expect(joined([b], [m], [s], [], false)).toEqual({ out: [m], pairs: [[b, m]] });
  });

  it("a record from before, an import's change here does not stand: the stored one went, not the import's new wording", () => {
    const s = brought("wombat", "zotero:WOMBAT01");
    const next = { ...s, quote: "wombat, changed in Zotero" };
    const m = { ...next, externalHash: annotationHash(next) };
    for (const id of [s.id, newId()]) {
      const a = { ...noted(s, "from the other computer", "2026-11-12T10:00:00.000Z"), id };
      expect(joined([a], [m], [s], [], false)).toEqual({ out: [a], pairs: [[s, a]] });
    }
  });

  it("a record from before, the same key under another id and nothing changed here: the record's is dropped, and told", () => {
    const s = brought("wombat", "zotero:WOMBAT01");
    const a = { ...brought("wombat", "zotero:WOMBAT01"), body: "from the other computer" };
    const first = made("quokka");
    expect(joined([first, a], [s], [s], [], false)).toEqual({ out: [first, a], pairs: [[s, a]] });
    // One that was never stored is dropped too, and not told.
    expect(joined([first, a], [s], [], [], false)).toEqual({ out: [first, a], pairs: [] });
  });

  it("a dropped one is told with the file's one in whose place it stood, also where an earlier one now carries its key", () => {
    const [a1, a2] = [brought("quokka", "zotero:K1"), brought("wombat", "zotero:K2", { body: "from the other computer" })];
    // Changed here, and now under the second one's key; the record stored it as the file has it.
    const m = { ...noted(a1, "made here"), externalKey: "zotero:K2" };
    const g = brought("wombat", "zotero:K2");
    expect(joined([a1, a2], [m, g], [a1, g], [], false)).toEqual({ out: [m, a2], pairs: [[g, a2]] });
  });

  it("a list begun anew, the file's stands: the new list's went", () => {
    const a = brought("old", "zotero:K1", { body: "mine", modifiedAt: "2026-11-01T10:00:00.000Z", modifiedBy: "tester" });
    const m = brought("new", "zotero:K1");
    expect(joined([a], [m], [m], [], true)).toEqual({ out: [a], pairs: [[m, a]] });
  });

  it("a list begun anew, the new list's stands under the file's id and with the file's other places: both stored versions went", () => {
    const [here, there] = [newId(), newId()];
    const a = brought("old", "zotero:K1", { anchors: [place(there)] });
    const m = { ...brought("new", "zotero:K1", { anchors: [place(here)] }), body: "mine", modifiedAt: "2026-11-14T10:00:00.000Z", modifiedBy: "tester" };
    const { out, pairs } = joined([a], [m], [m], [], true);
    expect(out).toEqual([{ ...m, id: a.id, anchors: [...m.anchors, ...a.anchors] }]);
    expect(pairs).toEqual([[a, out[0]], [m, out[0]]]);
  });

  it("a list begun anew, a caller's new one that was never stored stands: only the file's went", () => {
    const a = brought("old", "zotero:K1");
    const m = brought("new", "zotero:K1", { createdAt: "2026-11-13T11:00:00.000Z" });
    const { out, pairs } = joined([a], [m], [], [], true);
    expect(out).toEqual([{ ...m, id: a.id }]);
    expect(pairs).toEqual([[a, out[0]]]);
    // And where the file's stands, nothing went that was stored.
    const kept = brought("old", "zotero:K2", { body: "mine", modifiedAt: AT, modifiedBy: "tester" });
    expect(joined([kept], [brought("new", "zotero:K2")], [], [], true)).toEqual({ out: [kept], pairs: [] });
  });

  it("a list begun anew, the caller changed the stored one and the file's stands: the stored one went, not the caller's", () => {
    const a = brought("old", "zotero:K1", { body: "mine", modifiedAt: "2026-11-12T10:00:00.000Z", modifiedBy: "tester" });
    const s = brought("new", "zotero:K1");
    const next = { ...s, quote: "newer" };
    const m = { ...next, externalHash: annotationHash(next) };
    expect(joined([a], [m], [s], [], true)).toEqual({ out: [a], pairs: [[s, a]] });
  });

  it("a list begun anew that holds two under one key: one is the partner, the other is dropped, and both are told", () => {
    const a = brought("old", "zotero:K1", { body: "mine", modifiedAt: AT, modifiedBy: "tester" });
    const [m1, m2] = [brought("new, first", "zotero:K1"), brought("new, second", "zotero:K1")];
    const { out, pairs } = joined([a], [m1, m2], [m1, m2], [], true);
    expect(out).toEqual([a]);
    expect(pairs).toEqual([[m2, a], [m1, a]]);
  });

  it("one the caller removed, and one whose key was deleted, leave without being told", () => {
    const [x, y] = [made("quokka"), brought("wombat", "zotero:WOMBAT01")];
    expect(joined([x, y], [], [x], ["zotero:WOMBAT01"], false)).toEqual({ out: [], pairs: [] });
    const twin = brought("wombat", "zotero:WOMBAT01");
    expect(joined([y], [], [], ["zotero:WOMBAT01"], true)).toEqual({ out: [], pairs: [] });
    expect(joined([y], [twin], [twin], [], true).pairs).toHaveLength(1);
  });
});
