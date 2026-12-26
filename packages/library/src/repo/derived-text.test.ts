/**
 * Stage 2, Task 2: `addDerivedText` stores a text made in memory (a saved page's text) as a derived asset, in ONE
 * governed, audited change (`asset.derive`), its bytes written by the change itself (sealed in an encrypted project:
 * never a plain temporary file), the hash that of the plain UTF-8 bytes; crash-safe at each of the three crash points
 * (R26); the audit entry carries ids, kinds and counts only (R177).
 */
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Asset, Project, SourceFile } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAGE_TEXT_MAX_CHARS } from "../capture/page-text.js";
import { OPEN_GOV, PASS, addSource, auditEvents, makeKit, makeProject, plainOf, scratchFile, walk, type Kit } from "../export/test-kit.js";
import { DERIVED_TEXT_MAX_CHARS, type DerivedTextInput } from "./assets.js";
import { DerivedTextRefusedError, MissingParentError, ProjectLockedError } from "./errors.js";
import { SimulatedCrash, seams, type CrashPoint } from "./testing.js";

/** Ruling R847 (7): a test can make the change's own list of taken names come back empty, as if the folder were. */
const io = vi.hoisted(() => ({ blindNames: false }));
vi.mock("./io.js", async (orig) => {
  const real = await orig<typeof import("./io.js")>();
  return { ...real, takenNames: async (...a: Parameters<typeof real.takenNames>) => (io.blindNames ? new Set<string>() : real.takenNames(...a)) };
});

const TEXT = "Derivedtextqz: a page's words, café and naïve.\nA second line.";
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-derived-text-");
});
afterEach(async () => {
  seams.crashAt = undefined;
  io.blindNames = false;
  await kit.close();
});

async function withHtml(p: Project): Promise<{ sf: SourceFile; html: Asset }> {
  const file = await scratchFile(kit, "page.html", "<html><body><p>Derivedhtmlqz</p></body></html>");
  const sf = await addSource(kit, p, { type: "webpage", title: "A page", files: [{ path: file, role: "original", handling: "copy", kind: "html-snapshot", ext: "html", mime: "text/html" }] });
  return { sf, html: sf.assets.find((a) => a.kind === "html-snapshot")! };
}

const input = (parent: string, text = TEXT): DerivedTextInput => ({
  text,
  kind: "page-text",
  tool: "readability",
  derivation: { parents: [parent], operation: "page-text", provider: "ao-library", ranAt: "local", params: { method: "readability" }, at: "2026-11-10T09:30:00.000Z", triggeredBy: "capture" },
});

const derives = async (p: Project) => (await auditEvents(kit, p)).filter((e) => (e.details as { op?: string } | undefined)?.op === "asset.derive");
const textAssets = async (p: Project, id: string) => (await kit.repo.getSource(p.id, id)).assets.filter((a) => a.kind === "page-text");
async function derivedFiles(p: Project, sf: SourceFile): Promise<string[]> {
  return readdir(join(kit.lib.root, ...sf.source.folder.split("/"), "derived")).catch(() => []);
}

describe("addDerivedText", () => {
  it("a plain project: one derived asset whose file holds the text, hashed as its UTF-8 bytes; one audited asset.derive of ids and counts only", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const { sf, html } = await withHtml(p);
    const a = await kit.repo.addDerivedText(p.id, sf.source.id, input(html.id));
    const bytes = Buffer.from(TEXT, "utf8");
    expect(a).toMatchObject({ role: "derived", kind: "page-text", encrypted: false, sha256: sha(bytes), bytes: bytes.length, mime: "text/plain", derivation: input(html.id).derivation });
    expect(a.path).toMatch(new RegExp(`^${sf.source.folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/derived/[^/]+\\.txt$`));
    expect(await readFile(join(kit.lib.root, ...a.path.split("/")), "utf8")).toBe(TEXT);
    expect(await textAssets(p, sf.source.id)).toEqual([a]);
    const ev = await derives(p);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ action: "store", entity: { type: "asset", id: a.id }, decision: { result: "allow" } });
    // R177: ids, kinds and counts only; never the text, the file's name or the page's title.
    const raw = JSON.stringify(ev[0]);
    for (const x of ["Derivedtextqz", "café", a.path.slice(a.path.lastIndexOf("/") + 1), "A page"]) expect(raw, x).not.toContain(x);
    expect(Object.keys(ev[0]!.details as object).sort()).toEqual(["changes", "op", "txn"]);
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
  });

  it("an encrypted project: sealed on disk (.enc), decrypting to the text; the hash is that of the plain bytes; nothing plain anywhere in the library", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const { sf, html } = await withHtml(p);
    const a = await kit.repo.addDerivedText(p.id, sf.source.id, input(html.id));
    expect(a.encrypted).toBe(true);
    expect(a.path).toMatch(/\.txt\.enc$/);
    expect(a.sha256).toBe(sha(Buffer.from(TEXT, "utf8")));
    expect((await plainOf(kit, p, a.path)).toString("utf8")).toBe(TEXT);
    for (const rel of await walk(kit.lib.root)) {
      const buf = await readFile(join(kit.lib.root, rel)).catch(() => undefined);
      if (buf) expect(buf.includes("Derivedtextqz"), rel).toBe(false);
    }
    expect(JSON.stringify(await derives(p))).not.toContain("Derivedtextqz");
  });

  it("the same parent checks as every derived asset: a parent that is not the source's is refused and nothing is written", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const { sf } = await withHtml(p);
    await expect(kit.repo.addDerivedText(p.id, sf.source.id, input("01J0000000000000000000NONE"))).rejects.toBeInstanceOf(MissingParentError);
    expect(await textAssets(p, sf.source.id)).toEqual([]);
    expect(await derivedFiles(p, sf)).toEqual([]);
  });

  it("a locked project is refused before anything is written", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const { sf, html } = await withHtml(p);
    kit.repo.lockProject(p.id);
    await expect(kit.repo.addDerivedText(p.id, sf.source.id, input(html.id))).rejects.toBeInstanceOf(ProjectLockedError);
    await kit.repo.unlockProject(p.id, PASS);
    expect(await textAssets(p, sf.source.id)).toEqual([]);
    expect(await derives(p)).toEqual([]);
  });

  for (const point of ["before-changes", "before-audit", "before-marker-delete"] as CrashPoint[]) {
    it(`a crash at ${point} leaves the text or nothing once the library is opened again; a rerun leaves exactly one`, async () => {
      const p = await makeProject(kit, OPEN_GOV, true);
      const { sf, html } = await withHtml(p);
      seams.crashAt = point;
      await expect(kit.repo.addDerivedText(p.id, sf.source.id, input(html.id))).rejects.toBeInstanceOf(SimulatedCrash);
      await kit.reopen();
      if (!kit.repo.isUnlocked(p.id)) await kit.repo.unlockProject(p.id, PASS);
      const kept = await textAssets(p, sf.source.id);
      expect(kept).toHaveLength(point === "before-marker-delete" ? 1 : 0);
      expect(await derivedFiles(p, sf)).toHaveLength(kept.length);
      if (kept.length) expect((await plainOf(kit, p, kept[0]!.path)).toString("utf8")).toBe(TEXT);
      else await kit.repo.addDerivedText(p.id, sf.source.id, input(html.id));
      expect(await textAssets(p, sf.source.id)).toHaveLength(1);
      expect(await derivedFiles(p, sf)).toHaveLength(1);
      expect((await derives(p)).filter((e) => e.decision?.result === "allow")).toHaveLength(1);
      expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
    });
  }

  describe("Ruling R847 (5): an empty text, or one longer than the limit, is refused: nothing written, no audit entry", () => {
    it("the repository's limit is the page text's: 1,000,000 UTF-16 units", () => {
      expect(DERIVED_TEXT_MAX_CHARS).toBe(1_000_000);
      expect(PAGE_TEXT_MAX_CHARS).toBe(DERIVED_TEXT_MAX_CHARS);
    });

    it.each([
      ["an empty text", "", "EMPTY"],
      ["a text one unit longer than the limit (not cut)", "a".repeat(1_000_001), "TOO_LONG"],
      ["a text whose emoji ends one unit past the limit", `${"a".repeat(999_999)}😀`, "TOO_LONG"],
    ])("%s", async (_name, text, code) => {
      const p = await makeProject(kit, OPEN_GOV, true);
      const { sf, html } = await withHtml(p);
      const before = (await auditEvents(kit, p)).length;
      const err = await kit.repo.addDerivedText(p.id, sf.source.id, input(html.id, text)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DerivedTextRefusedError);
      expect((err as DerivedTextRefusedError).code).toBe(code);
      expect(await textAssets(p, sf.source.id)).toEqual([]);
      expect(await derivedFiles(p, sf)).toEqual([]);
      expect((await auditEvents(kit, p)).length).toBe(before);
    });

    it("a text of exactly the limit is stored whole", async () => {
      const p = await makeProject(kit, OPEN_GOV);
      const { sf, html } = await withHtml(p);
      const text = `${"b".repeat(999_998)}😀`;
      const a = await kit.repo.addDerivedText(p.id, sf.source.id, input(html.id, text));
      expect(await readFile(join(kit.lib.root, ...a.path.split("/")), "utf8")).toBe(text);
    });
  });

  it("Ruling R847 (7): a file already at the text's name is never overwritten, and the refusal does not name the path", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const { sf, html } = await withHtml(p);
    const first = await kit.repo.addDerivedText(p.id, sf.source.id, input(html.id));
    const firstFile = join(kit.lib.root, ...first.path.split("/"));
    // The change's list of taken names is blind to the first file: the same name is chosen again (the same minute).
    io.blindNames = true;
    const before = (await auditEvents(kit, p)).filter((e) => e.decision?.result === "allow").length;
    const err = await kit.repo.addDerivedText(p.id, sf.source.id, input(html.id, "Secondtextqz")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    expect(message).toMatch(/refusing to overwrite/);
    const folderName = sf.source.folder.slice(sf.source.folder.lastIndexOf("/") + 1);
    for (const x of [first.path, folderName, "derived/", first.path.slice(first.path.lastIndexOf("/") + 1)]) expect(message, x).not.toContain(x);
    expect(await readFile(firstFile, "utf8")).toBe(TEXT);
    expect(await textAssets(p, sf.source.id)).toEqual([first]);
    expect((await auditEvents(kit, p)).filter((e) => e.decision?.result === "allow").length).toBe(before);
  });
});
