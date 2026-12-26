/**
 * Design of FR-1065, step 7 (faults 26 and 37): the source's record is read again after a long copy, and the file names it
 * holds count as taken, also while the file itself is not here.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Asset, Project, SourceFile } from "@ao/core";
import { newId } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPEN_GOV, addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import type { OriginalAssetInput } from "./assets.js";
import { importChange } from "./repo.js";

let kit: Kit;
let p: Project;
let sf: SourceFile;
let file: string;
beforeEach(async () => {
  kit = await makeKit("ao-late-small-");
});
afterEach(async () => {
  await kit.close();
});
const abs = (rel: string) => join(kit.lib.root, ...rel.split("/"));
async function setup(encrypted = false): Promise<void> {
  p = await makeProject(kit, OPEN_GOV, encrypted);
  file = await scratchFile(kit, "a.pdf", "%PDF-1.7 one");
  sf = await addSource(kit, p, { title: "Paper", files: [{ path: file, role: "original", handling: "copy" }] });
}
const original = (over: Partial<OriginalAssetInput> = {}): OriginalAssetInput => ({ fromPath: file, kind: "pdf", ext: "pdf", label: "second", ...over });
/** Runs `then` after the record was read and before the file is copied (the copy asks for `noFollow`). */
const duringCopy = (then: () => void): OriginalAssetInput => Object.defineProperty(original(), "noFollow", { enumerable: true, get: () => (then(), undefined) });

describe("a source's record that is replaced while a file is copied into it (fault 26)", () => {
  it("the file is added to the record that is there then: what it brought stays", async () => {
    await setup();
    const record = abs(`${sf.source.folder}/source.json`);
    const late = { ...sf.assets[0]!, id: newId(), path: sf.assets[0]!.path.replace(/\.pdf$/u, " - late.pdf") };
    const added = await kit.repo.addOriginalAsset(p.id, sf.source.id, duringCopy(() => {
      const j = JSON.parse(readFileSync(record, "utf8")) as SourceFile;
      j.assets.push(late);
      j.source.title.variants[0]!.value = "Paper, corrected";
      writeFileSync(record, JSON.stringify(j, null, 2));
    }));
    const now = await kit.repo.getSource(p.id, sf.source.id);
    expect(now.assets.map((a) => a.id)).toEqual([sf.assets[0]!.id, late.id, added.id]);
    expect(now.source.title.variants[0]!.value).toBe("Paper, corrected");
  });

  it("the record gives another file the very name of the copy by then: refused, and that record stays", async () => {
    await setup();
    const record = abs(`${sf.source.folder}/source.json`);
    // What the other computer adds under the same label, first as it will arrive, then taken back.
    const before = readFileSync(record, "utf8");
    const theirs = await kit.repo.addOriginalAsset(p.id, sf.source.id, original());
    const arriving = readFileSync(record, "utf8").replaceAll("second.pdf", "SECOND.pdf");
    writeFileSync(record, before);
    await rm(abs(theirs.path));
    const adding = kit.repo.addOriginalAsset(p.id, sf.source.id, duringCopy(() => writeFileSync(record, arriving)));
    await expect(adding).rejects.toThrow("This record changed while it was being saved; nothing was changed. Try again");
    expect(await readFile(record, "utf8")).toBe(arriving);
    await expect(readFile(abs(theirs.path))).rejects.toThrow("ENOENT");
    // Tried again, it gets a name of its own.
    const again = await kit.repo.addOriginalAsset(p.id, sf.source.id, original());
    expect(again.path.toLowerCase()).not.toBe(theirs.path.toLowerCase());
  });

  it("the record names another folder by then: refused, and nothing of the change stays", async () => {
    await setup();
    const record = abs(`${sf.source.folder}/source.json`);
    let laid = "";
    const adding = kit.repo.addOriginalAsset(p.id, sf.source.id, duringCopy(() => {
      const j = JSON.parse(readFileSync(record, "utf8")) as SourceFile;
      j.source.folder += " elsewhere";
      writeFileSync(record, (laid = JSON.stringify(j, null, 2)));
    }));
    await expect(adding).rejects.toThrow("This record changed while it was being saved; nothing was changed. Try again");
    expect(await readFile(record, "utf8")).toBe(laid);
  });
});

describe("a file the record names, not here now: its name is taken (fault 37)", () => {
  const same = (a: Asset, b: Asset) => a.path.toLowerCase() === b.path.toLowerCase();
  it.each([false, true])("a further original and a derived file (encrypted: %s)", async (encrypted) => {
    await setup(encrypted);
    const first = await kit.repo.addOriginalAsset(p.id, sf.source.id, original());
    await rm(abs(first.path));
    const second = await kit.repo.addOriginalAsset(p.id, sf.source.id, original());
    expect(same(first, second)).toBe(false);

    const derive = () =>
      kit.repo.addDerivedAsset(p.id, sf.source.id, {
        fromPath: file, kind: "transcript", tool: "test", ext: "txt",
        derivation: { parents: [sf.assets[0]!.id], operation: "transcript", provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
      });
    const d1 = await derive();
    await rm(abs(d1.path));
    const d2 = await derive();
    expect(same(d1, d2)).toBe(false);
  });

  it("a file an import copies in, original and derived", async () => {
    await setup();
    const store = { action: "store" as const, store: { identifiable: false, hasLocation: false } };
    const once = () =>
      importChange(kit.repo, p.id, store, async (ops) => {
        const cur = await ops.readSource(sf.source.id);
        const o = await ops.copyOriginal(cur, original());
        const d = await ops.copyDerived(cur, { ...o, kind: "transcript", role: "derived" }, { id: newId(), derivation: { parents: [cur.assets[0]!.id], operation: "transcript", provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" } });
        await ops.writeSource(cur, { ...cur, assets: [...cur.assets, o, d] });
        return [o, d] as const;
      }, { op: "import.test" });
    const [o1, d1] = await once();
    await rm(abs(o1.path));
    await rm(abs(d1.path));
    const [o2, d2] = await once();
    expect([same(o1, o2), same(d1, d2)]).toEqual([false, false]);
  });
});
