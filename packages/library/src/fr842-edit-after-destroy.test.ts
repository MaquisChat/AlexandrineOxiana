/**
 * FR-842 (decision 40 a, R935 7): a kept transcript can still be edited and saved as a new version after its recording
 * was destroyed. The store's rule is unchanged (R92 I4): nothing new may name a destroyed file as its parent. An edit of a
 * kept version whose own parents include a destroyed file names the version edited instead, so the store has nothing to
 * refuse. Everything else made from destroyed raw data (a transcription, a scan reading, a viewing copy, a page's text,
 * captions) stays refused exactly as before; so does an edit of a version that is itself destroyed, a locked project,
 * and an inherited parent that is missing from the record (not destroyed).
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Asset, AuditEvent, Project, SourceFile } from "@ao/core";
import { addSource, auditEvents, makeKit, makeProject, plainOf, scratchFile, walk, type Kit } from "./export/test-kit.js";
import { goesWithDestroyed } from "./repo/destroy.js";
import { DestroyedParentError, MissingParentError, NotFoundError, ProjectLockedError, ProxyRecordRefusedError } from "./repo/errors.js";
import { addOcrAsset, addProxyAsset } from "./repo/repo.js";
import { destroyRaw, retentionDue, retentionSeams, type DestroyOptions } from "./retention.js";
import { transcriptVersions } from "./source-actions.js";
import { addTranscriptVersion, readTranscript } from "./transcript-segments.js";
import { storeTranscript } from "./transcript-store.js";
import { DestructionInProgressError, type JobResult } from "./worker-client.js";

const MARK = "FR842-kept-words-Vb7Qm3";
const GOV = (encrypted: boolean) => `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: ${encrypted ? "required" : "optional"}
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
sharing:
  locationMetadata: keep
`;
const DAY = new Date("2026-12-02T10:15:00.000Z");
const LATER = new Date("2026-12-02T11:40:00.000Z");
const MACHINE_VTT = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the harbour.\n";
const EDIT = `WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the harbour, ${MARK}.\n`;
const TXT = `Plain words: ${MARK}.`;

let kit: Kit;
const releases: Array<() => void> = [];
beforeEach(async () => {
  kit = await makeKit("ao-fr842-");
});
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  retentionSeams.betweenPlanAndChange = undefined;
  vi.restoreAllMocks();
  await kit.close();
});

// ---------- helpers ----------

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  releases.push(open);
  return { open, opened };
}

const plainProject = () => makeProject(kit, GOV(false));
const sealedProject = () => makeProject(kit, GOV(true), true);

/** A finished transcription's output, as a worker writes it for a plain project; `json: false` leaves the segments file out. */
async function job(json = true): Promise<JobResult> {
  const dir = join(kit.tmp, `out-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "transcript.vtt"), MACHINE_VTT);
  const files = [join(dir, "transcript.vtt")];
  if (json) {
    await writeFile(join(dir, "segments.json"), JSON.stringify([{ start: 0, end: 2, text: "Welcome to the harbour.", lang: "en", flags: [] }]));
    files.push(join(dir, "segments.json"));
  }
  return { id: randomUUID(), type: "audio.transcribe", output: dir, files, meta: { model: "small", detectedLanguages: ["en"], flaggedCount: 0 }, encrypted: false };
}

interface Kept {
  sf: SourceFile;
  /** The recordings, in order. */
  rec: Asset[];
  /** The machine transcript of the first recording (its WebVTT) and its segments file. */
  M: Asset;
  J: Asset;
}

/** A source with `n` invented recordings; the first is transcribed by a machine run BEFORE anything is destroyed. */
async function kept(p: Project, n = 1): Promise<Kept> {
  const files = [];
  for (let i = 0; i < n; i++) files.push({ path: await scratchFile(kit, `interview-${i + 1}.mp3`, `RAW interview audio ${i + 1}`), role: "original" as const, handling: "copy" as const });
  const made = await addSource(kit, p, { type: "interview", title: "Interview", identifiable: true, files });
  await storeTranscript(kit.repo, p.id, made.source.id, made.assets[0]!, await job(), { model: "small" }, "tester");
  const sf = await kit.repo.getSource(p.id, made.source.id);
  const versions = transcriptVersions(sf);
  return { sf, rec: made.assets, M: versions.find((a) => a.mime !== "application/json")!, J: versions.find((a) => a.mime === "application/json")! };
}

async function destroy(p: Project, ids: string[], opts: DestroyOptions = {}, at = DAY) {
  kit.clock.now = at;
  return destroyRaw(kit.repo, p.id, ids, "tester", opts);
}

const assetsOf = async (p: Project, sid: string) => (await kit.repo.getSource(p.id, sid)).assets;
const pick = (assets: Asset[], ids: string[]) => ids.map((id) => assets.find((a) => a.id === id));
const versionIds = async (p: Project, sid: string) => transcriptVersions(await kit.repo.getSource(p.id, sid)).map((a) => a.id);
const workDirs = async () => (await readdir(join(kit.lib.root, ".tmp")).catch(() => [] as string[])).filter((n) => n.startsWith("worker-edit-"));
const certIds = (r: { original: Record<string, unknown> }) => ((r.original.assets as Array<{ assetId: string }>) ?? []).map((a) => a.assetId).sort();

/** A derived record stored directly at the store (any kind), from an invented file. */
async function direct(p: Project, sid: string, o: { kind: string; ext: string; parents: string[]; operation: string; tool?: string; params?: Record<string, unknown>; body?: string }) {
  const f = await scratchFile(kit, `d.${o.ext}`, o.body ?? (o.ext === "vtt" ? MACHINE_VTT : "invented derived text"));
  return kit.repo.addDerivedAsset(p.id, sid, {
    fromPath: f,
    kind: o.kind,
    tool: o.tool ?? "test",
    ext: o.ext,
    derivation: { parents: o.parents, operation: o.operation, provider: "test", ranAt: "local", params: o.params ?? {}, at: new Date().toISOString(), triggeredBy: "tester" },
  });
}

/** A record shaped like a person's edit of `basedOn`, naming `parents`. */
const editShaped = (p: Project, sid: string, basedOn: string, parents: string[]) =>
  direct(p, sid, { kind: "transcript", ext: "vtt", parents, operation: "human-edit", tool: "human-edit", params: { basedOn }, body: EDIT });

/** The audit entries, one line each: action, the entity (the new version's id named), decision, then the details whole. */
const auditShape = (events: AuditEvent[], a: Asset) =>
  events.map((e) => `${e.action} ${e.entity ? `${e.entity.type}:${e.entity.id === a.id ? "the-version" : e.entity.id}` : "-"} ${e.decision?.result} ${JSON.stringify(e.details).replaceAll(a.id, "the-version").replace(/"txn":"[^"]+"/, '"txn":"-"')}`);

/** Every file under the library's folder that holds the edit's words in the clear. */
async function clearFiles(): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(kit.lib.root)) {
    let raw: Buffer;
    try {
      raw = await readFile(join(kit.lib.root, rel));
    } catch {
      continue;
    }
    if (raw.includes(MARK)) found.push(rel);
  }
  return found;
}

/** The store, walked as it is called (its input file exists by then). */
function watchStore(seen: string[][]) {
  const real = kit.repo.addDerivedAsset.bind(kit.repo);
  return vi.spyOn(kit.repo, "addDerivedAsset").mockImplementation(async (...a: Parameters<typeof real>) => {
    seen.push(await clearFiles());
    return real(...a);
  });
}

const edit = (p: Project, sid: string, basedOn: string | undefined, format: "vtt" | "txt" = "vtt") =>
  addTranscriptVersion(kit.repo, p.id, sid, { text: format === "vtt" ? EDIT : TXT, format, ...(basedOn ? { basedOn } : {}) });
const settle = <T>(x: Promise<T>) => x.then((v) => v, (e: unknown) => e);

// ---------- the allowed edit ----------

describe("FR-842: a kept transcript can be edited after its recording was destroyed", () => {
  it("L1. after the recording is destroyed and its transcript kept, an edit of the kept transcript is stored and names the kept version as its parent (timed text and plain text)", async () => {
    const p = await plainProject();
    const { sf, rec, M, J } = await kept(p);
    await destroy(p, [rec[0]!.id]);
    const before = pick(await assetsOf(p, sf.source.id), [rec[0]!.id, M.id, J.id]);
    expect(before[0]?.status).toBe("destroyed");
    for (const format of ["vtt", "txt"] as const) {
      const v = await edit(p, sf.source.id, M.id, format);
      expect(v.derivation, format).toMatchObject({ parents: [M.id], operation: "human-edit", provider: "researcher", params: { basedOn: M.id } });
      expect(v.derivation?.parents, format).toEqual([M.id]);
      expect(JSON.stringify({ parents: v.derivation?.parents, params: v.derivation?.params }), format).not.toContain(rec[0]!.id);
      const read = await readTranscript(kit.repo, p.id, sf.source.id, v.id);
      expect(read.origin, format).toBe("human-edit");
      expect(read.text, format).toContain(MARK);
    }
    expect(pick(await assetsOf(p, sf.source.id), [rec[0]!.id, M.id, J.id])).toEqual(before);
    expect(await workDirs()).toEqual([]);
  });

  it("L2. a second edit on top of the first is stored and names the same kept version; an edit of a version edited before the destruction names that earlier edit", async () => {
    const p = await plainProject();
    const { sf, rec, M } = await kept(p);
    const E0 = await edit(p, sf.source.id, M.id);
    expect(E0.derivation?.parents).toEqual([rec[0]!.id]);
    await destroy(p, [rec[0]!.id]);
    const E1 = await edit(p, sf.source.id, M.id);
    expect(E1.derivation?.parents).toEqual([M.id]);
    const E2 = await edit(p, sf.source.id, E1.id);
    expect([E2.derivation?.parents, E2.derivation?.params.basedOn]).toEqual([[M.id], E1.id]);
    const E3 = await edit(p, sf.source.id, E0.id, "txt");
    expect([E3.derivation?.parents, E3.derivation?.params.basedOn]).toEqual([[E0.id], E0.id]);
    expect((await assetsOf(p, sf.source.id)).find((a) => a.id === E0.id)?.derivation?.parents).toEqual([rec[0]!.id]);
  });

  it("L3. the audit log gains one entry for the edit, the same as for any edit, with ids only; the destruction's own records are untouched", async () => {
    const p = await plainProject();
    const { sf, rec, M } = await kept(p);
    const r = await destroy(p, [rec[0]!.id]);
    const cert = await readFile(r.certificatePath);
    const earlier = await auditEvents(kit, p);
    const v = await edit(p, sf.source.id, M.id);
    const now = await auditEvents(kit, p);
    expect(auditShape(now.slice(earlier.length), v)).toEqual(['store asset:the-version allow {"op":"asset.derive","txn":"-","changes":1}']);
    expect(now.slice(0, earlier.length)).toEqual(earlier);
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
    const dir = join(kit.lib.root, kit.repo.getProject(p.id).folder, "audit");
    for (const f of await readdir(dir)) expect([f, (await readFile(join(dir, f))).includes(MARK)]).toEqual([f, false]);
    expect((await readFile(r.certificatePath)).equals(cert)).toBe(true);
    expect(await retentionDue(kit.repo, p.id, kit.clock.now)).toEqual([]);
  });

  it("L4. in an encrypted project the edit after the destruction is stored sealed, and nothing under the library holds its words in the clear, at the store or after", async () => {
    const p = await sealedProject();
    const { sf, rec, M } = await kept(p);
    await destroy(p, [rec[0]!.id]);
    const seen: string[][] = [];
    watchStore(seen);
    const v = await edit(p, sf.source.id, M.id);
    expect(v.encrypted).toBe(true);
    expect(v.path).toMatch(/\.vtt\.enc$/);
    expect(v.derivation?.parents).toEqual([M.id]);
    expect((await plainOf(kit, p, v.path)).toString("utf8")).toContain(MARK);
    expect(seen).toEqual([[]]);
    expect(await clearFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
  });

  it("L5. another recording of the same source is still there: the edit of the destroyed one's transcript is stored all the same and names the kept version", async () => {
    const p = await plainProject();
    const { sf, rec, M } = await kept(p, 2);
    await destroy(p, [rec[0]!.id]);
    const v = await edit(p, sf.source.id, M.id);
    expect(v.derivation?.parents).toEqual([M.id]);
  });

  it("L6. a kept version made from two files, one of them destroyed: its edit names the kept version only; a later destruction of the other file with the texts takes the version and its edit together", async () => {
    const p = await plainProject();
    const { sf, rec } = await kept(p, 2);
    const B = await direct(p, sf.source.id, { kind: "transcript", ext: "vtt", parents: [rec[0]!.id, rec[1]!.id], operation: "transcribe" });
    await destroy(p, [rec[0]!.id]);
    const E = await edit(p, sf.source.id, B.id);
    expect(E.derivation?.parents).toEqual([B.id]);
    expect(goesWithDestroyed(await assetsOf(p, sf.source.id), new Set([rec[1]!.id]), true).has(E.id)).toBe(true);
    const r = await destroy(p, [rec[1]!.id], { includeDerived: true }, LATER);
    const after = await assetsOf(p, sf.source.id);
    expect(pick(after, [B.id, E.id]).map((a) => a?.status)).toEqual(["destroyed", "destroyed"]);
    expect(certIds(r)).toEqual([rec[1]!.id, B.id, E.id].sort());
  });

  it("L6b. a kept version made from two files, the second of them destroyed: its edit names the kept version only", async () => {
    const p = await plainProject();
    const { sf, rec } = await kept(p, 2);
    const B = await direct(p, sf.source.id, { kind: "transcript", ext: "vtt", parents: [rec[0]!.id, rec[1]!.id], operation: "transcribe" });
    await destroy(p, [rec[1]!.id]);
    const E = await edit(p, sf.source.id, B.id);
    expect(E.derivation?.parents).toEqual([B.id]);
  });

  it("L18. a source with two recordings, one destroyed: an edit of a version made from the recording still there names that recording", async () => {
    const p = await plainProject();
    const { sf, rec } = await kept(p, 2);
    const B2 = await direct(p, sf.source.id, { kind: "transcript", ext: "vtt", parents: [rec[1]!.id], operation: "transcribe" });
    await destroy(p, [rec[0]!.id]);
    const E = await edit(p, sf.source.id, B2.id);
    expect(E.derivation?.parents).toEqual([rec[1]!.id]);
  });

  it("L7. while a destruction that takes the version edited is in progress, the edit is refused and nothing is written", async () => {
    const p = await plainProject();
    const { sf, rec, M, J } = await kept(p, 2);
    const B = await direct(p, sf.source.id, { kind: "transcript", ext: "vtt", parents: [rec[0]!.id, rec[1]!.id], operation: "transcribe" });
    await destroy(p, [rec[0]!.id]);
    const planned = gate();
    const change = gate();
    retentionSeams.betweenPlanAndChange = async () => {
      planned.open();
      await change.opened;
    };
    const destroying = settle(destroy(p, [rec[1]!.id], { includeDerived: true }, LATER));
    await planned.opened;
    const refused = await settle(edit(p, sf.source.id, B.id));
    expect(refused).toBeInstanceOf(DestructionInProgressError);
    expect(await workDirs()).toEqual([]);
    change.open();
    expect(await destroying).toMatchObject({ certificate: expect.anything() });
    expect((await assetsOf(p, sf.source.id)).find((a) => a.id === B.id)?.status).toBe("destroyed");
    // M and its segments file derive from the first recording only, so they stay; nothing else is live.
    expect((await versionIds(p, sf.source.id)).sort()).toEqual([M.id, J.id].sort());
  });

  it("L15. a kept transcript and its edit after the destruction stay kept when another recording of the source is later destroyed with its texts", async () => {
    const p = await plainProject();
    const { sf, rec, M } = await kept(p, 2);
    await destroy(p, [rec[0]!.id]);
    const E = await edit(p, sf.source.id, M.id);
    const r = await destroy(p, [rec[1]!.id], { includeDerived: true }, LATER);
    const after = await assetsOf(p, sf.source.id);
    expect(pick(after, [M.id, E.id]).map((a) => a?.status ?? "live")).toEqual(["live", "live"]);
    expect(certIds(r)).toEqual([rec[1]!.id]);
  });
});

// ---------- what stays refused ----------

describe("FR-842: everything else made from destroyed raw data stays refused", () => {
  it("L8. a machine transcription that finishes after the recording was destroyed is not stored (both files, and the timed text alone)", async () => {
    const p = await plainProject();
    const { sf, rec } = await kept(p);
    await destroy(p, [rec[0]!.id]);
    const versions = await versionIds(p, sf.source.id);
    const events = (await auditEvents(kit, p)).length;
    const recording = (await assetsOf(p, sf.source.id))[0]!;
    for (const json of [true, false]) {
      await expect(storeTranscript(kit.repo, p.id, sf.source.id, recording, await job(json), { model: "small" }, "tester")).rejects.toBeInstanceOf(DestroyedParentError);
    }
    expect(await versionIds(p, sf.source.id)).toEqual(versions);
    expect((await auditEvents(kit, p)).length).toBe(events);
  });

  it("L9. a scan reading and a viewing copy that finish after their file was destroyed are not recorded", async () => {
    const p = await plainProject();
    const { sf, rec } = await kept(p);
    await destroy(p, [rec[0]!.id]);
    const before = await assetsOf(p, sf.source.id);
    const input = async (kind: string, ext: string) => ({
      fromPath: await scratchFile(kit, `x.${ext}`, "invented derived bytes"),
      kind,
      tool: "test",
      ext,
      derivation: { parents: [rec[0]!.id], operation: kind === "proxy" ? "audio.proxy" : "ocr", provider: "test", ranAt: "local", params: {}, at: new Date().toISOString(), triggeredBy: "tester" },
    });
    await expect(addOcrAsset(kit.repo, p.id, sf.source.id, await input("ocr-text", "txt"), "pending-ocr-1")).rejects.toBeInstanceOf(DestroyedParentError);
    const proxy = await settle(addProxyAsset(kit.repo, p.id, sf.source.id, await input("proxy", "mp3"), "pending-proxy-1", "keep"));
    expect(proxy).toBeInstanceOf(ProxyRecordRefusedError);
    expect((proxy as ProxyRecordRefusedError).code).toBe("ORIGINAL_GONE");
    expect(await assetsOf(p, sf.source.id)).toEqual(before);
  });

  it("L10. a saved page's text, platform captions and every other kind that names a destroyed file are refused; nothing stored, no audit entry", async () => {
    const p = await plainProject();
    const { sf, rec } = await kept(p);
    await destroy(p, [rec[0]!.id]);
    const before = await assetsOf(p, sf.source.id);
    const events = (await auditEvents(kit, p)).length;
    const derivation = (operation: string) => ({ parents: [rec[0]!.id], operation, provider: "test", ranAt: "local", params: {}, at: new Date().toISOString(), triggeredBy: "tester" });
    await expect(kit.repo.addDerivedText(p.id, sf.source.id, { text: "invented page words", kind: "page-text", tool: "readability", derivation: derivation("page-text") })).rejects.toBeInstanceOf(DestroyedParentError);
    for (const [kind, ext] of [["platform-captions", "vtt"], ["ocr-text", "txt"], ["proxy", "mp3"]] as const) {
      await expect(direct(p, sf.source.id, { kind, ext, parents: [rec[0]!.id], operation: kind }), kind).rejects.toBeInstanceOf(DestroyedParentError);
    }
    expect(await assetsOf(p, sf.source.id)).toEqual(before);
    expect((await auditEvents(kit, p)).length).toBe(events);
  });

  it("L11. a record shaped like a person's edit of the kept transcript that names the destroyed recording is refused by the store", async () => {
    const p = await plainProject();
    const { sf, rec, M } = await kept(p);
    await destroy(p, [rec[0]!.id]);
    const before = await assetsOf(p, sf.source.id);
    await expect(editShaped(p, sf.source.id, M.id, [rec[0]!.id])).rejects.toBeInstanceOf(DestroyedParentError);
    await expect(editShaped(p, sf.source.id, M.id, [rec[0]!.id, M.id])).rejects.toBeInstanceOf(DestroyedParentError);
    expect(await assetsOf(p, sf.source.id)).toEqual(before);
  });

  it("L12. the edit of a version whose own file was destroyed stays refused, and so does an edit that names something that is not a kept transcript of this source", async () => {
    // (a) and (b): the texts destroyed with the recording.
    const p = await plainProject();
    const gone = await kept(p);
    await destroy(p, [gone.rec[0]!.id], { includeDerived: true });
    expect((await assetsOf(p, gone.sf.source.id)).find((a) => a.id === gone.M.id)?.status).toBe("destroyed");
    const store = vi.spyOn(kit.repo, "addDerivedAsset");
    const files = await walk(kit.lib.root);
    for (const format of ["vtt", "txt"] as const) {
      await expect(edit(p, gone.sf.source.id, gone.M.id, format), format).rejects.toBeInstanceOf(NotFoundError);
    }
    expect(store).not.toHaveBeenCalled();
    expect(await walk(kit.lib.root)).toEqual(files);
    store.mockRestore();
    await expect(editShaped(p, gone.sf.source.id, gone.M.id, [gone.M.id])).rejects.toBeInstanceOf(DestroyedParentError);

    // (c): texts kept; the version named is the recording, a kept scan reading, or a version of another source.
    const k = await kept(p);
    const scan = await direct(p, k.sf.source.id, { kind: "ocr-text", ext: "txt", parents: [k.rec[0]!.id], operation: "ocr" });
    const other = await kept(p);
    await destroy(p, [k.rec[0]!.id], {}, LATER);
    const spy = vi.spyOn(kit.repo, "addDerivedAsset");
    const now = await walk(kit.lib.root);
    for (const id of [k.rec[0]!.id, scan.id, other.M.id]) {
      for (const format of ["vtt", "txt"] as const) {
        await expect(edit(p, k.sf.source.id, id, format), `${format} ${id === scan.id ? "scan" : id === other.M.id ? "other" : "recording"}`).rejects.toBeInstanceOf(NotFoundError);
      }
    }
    expect(spy).not.toHaveBeenCalled();
    expect(await walk(kit.lib.root)).toEqual(now);
  });

  it("L13. locked: the edit after the destruction is refused before anything is written", async () => {
    const p = await sealedProject();
    const { sf, rec, M } = await kept(p);
    await destroy(p, [rec[0]!.id]);
    await kit.repo.lockProject(p.id);
    const seen: string[][] = [];
    const store = watchStore(seen);
    const before = await walk(kit.lib.root);
    for (const format of ["vtt", "txt"] as const) {
      await expect(edit(p, sf.source.id, M.id, format), format).rejects.toBeInstanceOf(ProjectLockedError);
    }
    expect(store).not.toHaveBeenCalled();
    expect(await walk(kit.lib.root)).toEqual(before);
  });

  it("L16. a version whose inherited parent is missing from the record (not destroyed) is still refused: MissingParentError, nothing stored", async () => {
    const p = await plainProject();
    const made = await addSource(kit, p, { type: "interview", title: "Interview", files: [{ path: await scratchFile(kit, "a.mp3", "RAW audio a"), role: "original", handling: "copy" }, { path: await scratchFile(kit, "b.mp3", "RAW audio b"), role: "original", handling: "copy" }] });
    const [X] = made.assets;
    const B = await direct(p, made.source.id, { kind: "transcript", ext: "vtt", parents: [X!.id], operation: "transcribe" });
    // The test's own governed write takes X out of the record (as an import's undo can, R85 I1).
    const sf = await kit.repo.getSource(p.id, made.source.id);
    const { annotationCount: _c, annotationsSha256: _s, ...rest } = sf;
    const without = { ...rest, annotations: [], assets: sf.assets.filter((a) => a.id !== X!.id) };
    await kit.repo.mutate(p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, (tx) => tx.writeFile(`${sf.source.folder}/source.json`, JSON.stringify(without, null, 2)));
    const left = await assetsOf(p, made.source.id);
    expect(left.some((a) => a.id === X!.id)).toBe(false);
    expect(transcriptVersions(await kit.repo.getSource(p.id, made.source.id)).map((a) => a.id)).toEqual([B.id]);
    for (const format of ["vtt", "txt"] as const) {
      await expect(edit(p, made.source.id, B.id, format), format).rejects.toBeInstanceOf(MissingParentError);
    }
    expect(await assetsOf(p, made.source.id)).toEqual(left);
    expect(await workDirs()).toEqual([]);
  });
});

// ---------- as before ----------

describe("FR-842: what does not change", () => {
  it("L14. while the recording is there an edit names the recording, and an edit of a version without a parent names that version", async () => {
    const p = await plainProject();
    const { sf, rec, M } = await kept(p);
    expect((await edit(p, sf.source.id, M.id)).derivation?.parents).toEqual([rec[0]!.id]);
    const bare = await addSource(kit, p, { type: "interview", title: "Notes" });
    const V = await edit(p, bare.source.id, undefined, "txt");
    expect(V.derivation?.parents).toEqual([]);
    expect((await edit(p, bare.source.id, V.id)).derivation?.parents).toEqual([V.id]);
  });

  it("L17. a save without a version named, after the destruction, keeps today's parents: none when no recording is left, else the first live recording", async () => {
    // Today's behaviour, pinned until it is ruled on (critique correction 1, Q1): not changed by FR-842.
    // This pins today's behaviour of a known fault (the false parent [R2]), to be listed as its own item.
    const p = await plainProject();
    const one = await kept(p);
    await destroy(p, [one.rec[0]!.id]);
    expect((await edit(p, one.sf.source.id, undefined)).derivation?.parents).toEqual([]);
    const two = await kept(p, 2);
    await destroy(p, [two.rec[0]!.id], {}, LATER);
    for (const format of ["vtt", "txt"] as const) {
      expect((await edit(p, two.sf.source.id, undefined, format)).derivation?.parents, format).toEqual([two.rec[1]!.id]);
    }
  });
});
