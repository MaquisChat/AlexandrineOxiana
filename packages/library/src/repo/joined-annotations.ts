/**
 * FR-1005: joining the annotations in a source's own file with those that stand in its record (source.json): both the
 * repository and the search index read a source through this, so that they give the same.
 */
import * as fsp from "node:fs/promises";
import type { Annotation } from "@ao/core";
import { annotationHash, unedited } from "../import/bulk/merge.js";
import { deepEqual } from "./io.js";

/** A damaged annotations file set aside under its own name (see writeSourceFile), as long as no readable one took its place. */
export const SET_ASIDE = /^annotations\.unreadable-([\dTZ-]+)\.json(\.enc)?$/u;

/** The names of those in a source's folder. */
export async function setAsideFiles(dir: string): Promise<string[]> {
  try {
    return (await fsp.readdir(dir)).filter((n) => SET_ASIDE.test(n));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/** Whether a person made or changed it: its content is not what an import stored, or a change of it is recorded. */
const edited = (a: Annotation): boolean => a.modifiedAt !== undefined || !unedited(a);
const lastChanged = (a: Annotation): number => Date.parse(a.modifiedAt ?? a.createdAt);

/**
 * The annotations the file holds and, after them, those of `given` it does not hold. `inside`: those the stored record
 * itself holds, which the caller did read: one it left out is gone. `deletedKeys`: imported ones the record says were
 * deleted. For one that both have, by its id:
 *  - one a person changed here just now stands;
 *  - else, where only one of the two is a person's, that one;
 *  - else `given`'s, but with a record from before (`anew` false) the file's when it was not changed here.
 * The same for one imported on both sides (the same key, another id): with a record from before only one that was changed
 * here is compared, any other is as the file has it.
 * `anew`: the record's list was begun while the file was set aside, so neither is the later state of the other; of two
 * persons' versions, or two imports', the newer one stands. It keeps the id the file has for it, also with a person's
 * change (which may be taken back later), so that an undo of that import does not remove what an earlier one had brought,
 * and the places that only the file's has, each in another file of the source. One in the file that a person changed also stays though
 * its key is among `deletedKeys`: the one deleted from the new list was another, which did not show that change.
 * `went` (FR-1180) is told each version that was stored, in the file or in the record, and in whose place another version
 * of the same one now stands, with that one; it changes nothing of what is returned.
 */
export function joinAnnotations(
  held: Annotation[],
  given: Annotation[],
  inside: Annotation[],
  deletedKeys: string[],
  anew: boolean,
  went?: (went: Annotation, stands: Annotation) => void,
): Annotation[] {
  const mine = new Map(given.map((a) => [a.id, a]));
  const was = new Map(inside.map((a) => [a.id, a]));
  const ids = new Set(held.map((a) => a.id));
  const deleted = new Set(deletedKeys);
  const stay = held.filter((a) => mine.has(a.id) || !(was.has(a.id) || (a.externalKey !== undefined && deleted.has(a.externalKey) && !(anew && edited(a)))));
  const keys = new Set(stay.map((a) => a.externalKey));
  const sameKey = new Map(
    given.filter((a) => a.externalKey !== undefined && !ids.has(a.id) && (anew || (was.has(a.id) && !deepEqual(a, was.get(a.id))))).map((a) => [a.externalKey, a]),
  );
  const stands = (a: Annotation, m: Annotation): Annotation => {
    const before = was.get(m.id);
    const changed = before !== undefined && !deepEqual(m, before);
    if (changed && (m.modifiedAt !== before.modifiedAt || !unedited(m))) return m;
    if (before && !changed && !anew) return a;
    if (edited(m) !== edited(a)) return edited(a) ? a : m;
    return anew && lastChanged(a) > lastChanged(m) ? a : m;
  };
  const partners = new Set<Annotation>();
  const now = (a: Annotation): Annotation => {
    const m = mine.get(a.id) ?? (a.externalKey !== undefined ? sameKey.get(a.externalKey) : undefined);
    if (!m) return a;
    partners.add(m);
    const one = stands(a, m);
    let r = one;
    if (anew && one === m && m.id !== a.id) {
      const places = a.anchors.filter((x) => !m.anchors.some((y) => y.assetId === x.assetId));
      const both = { ...m, id: a.id, anchors: [...m.anchors, ...places] };
      r = places.length && m.externalHash && unedited(m) ? { ...both, externalHash: annotationHash(both) } : both;
    }
    if (went) {
      // The file's version, unless the record stored the very same: then the step from it is the caller's own change.
      const same = was.get(a.id);
      if (!deepEqual(a, r) && !(same !== undefined && deepEqual(a, same))) went(a, r);
      // The record's version: as stored where the file's stands, else only what the join itself changed of it.
      const s = was.get(m.id);
      if (s !== undefined && one === m && r !== m) went(m, r);
      else if (s !== undefined && one === a && !deepEqual(s, r)) went(s, r);
    }
    return r;
  };
  const out = stay.map(now);
  const rest = given.filter((g) => {
    if (ids.has(g.id)) return false;
    if (g.externalKey === undefined || !keys.has(g.externalKey)) return true;
    // Dropped for the file's one under its key: told, where the record stored it and it was not that one's partner.
    const s = was.get(g.id);
    const r = out[stay.findIndex((a) => a.externalKey === g.externalKey)];
    if (went && s !== undefined && r !== undefined && !partners.has(g) && !deepEqual(s, r)) went(s, r);
    return false;
  });
  return [...out, ...rest];
}
