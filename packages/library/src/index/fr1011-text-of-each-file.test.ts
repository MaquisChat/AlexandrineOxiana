/**
 * FR-1011: a source that holds several files (a merge makes such sources) is found by the text of each of them: the
 * newest version of the text of one file does not hide the text of another. Synthetic data only.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { OPEN_GOV, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { IndexHandle } from "./db.js";
import { createIndexSink } from "./sink.js";
import { search } from "./search.js";

let kit: Kit;
let h: IndexHandle;
beforeEach(async () => {
  kit = await makeKit("ao-fr1011-index-");
  h = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(h, { root: kit.lib.root, keyRing: kit.ring }) });
});
afterEach(async () => {
  h.close();
  await kit.close();
});

for (const encrypted of [false, true]) {
  it(`the text of each file is searched, in its newest version (${encrypted ? "an encrypted" : "an open"} project)`, async () => {
    const p = await makeProject(kit, OPEN_GOV, encrypted);
    const file = async (name: string, data: string) => ({ path: await scratchFile(kit, name, data), role: "original" as const, handling: "copy" as const });
    const s = await kit.repo.createSource(
      p.id,
      { projectIds: [], type: "report", title: { variants: [{ lang: "en", kind: "original", value: "Two scans" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
      [await file("a.pdf", "%PDF-1.4 a"), await file("b.pdf", "%PDF-1.4 b")],
      { provenance: { captureMethod: "manual_upload", capturedAt: "2026-11-10T09:30:00.000Z", tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public", basis: "test basis" }, identifiable: false } },
    );
    const read = async (parent: string, text: string, at: string) =>
      kit.repo.addDerivedAsset(p.id, s.source.id, { fromPath: await scratchFile(kit, "t.txt", text), kind: "ocr-text", tool: "test", ext: "txt", derivation: { parents: [parent], operation: "ocr", provider: "test", ranAt: "local", params: {}, at, triggeredBy: "user" } });
    const first = await read(s.assets[0]!.id, "Zanzibar harbour, misread.", "2026-11-01T00:00:00.000Z");
    await read(s.assets[1]!.id, "The lighthouse ledger.", "2026-11-10T00:00:00.000Z");
    // A newer version, one that names the version it was made from as its parent.
    await read(first.id, "Zanzibar harbour, corrected.", "2026-11-05T00:00:00.000Z");
    const found = (text: string) => search(h.db, { text, projectId: p.id }).items.length;
    expect([found("Zanzibar"), found("lighthouse"), found("corrected"), found("misread")]).toEqual([1, 1, 1, 0]);
  });
}
