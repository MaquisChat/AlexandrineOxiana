/**
 * FR-824: a researcher's edited transcript of an ENCRYPTED project never lies unsealed on the disk. The text waits in
 * `<library>/.tmp/worker-edit-<id>/` while the store runs; there it is sealed with the project's key, in the project's one
 * file format, as FR-821 seals a saved page's files, and the store takes it as already sealed. Every file under the
 * library's folder is read at a seam INSIDE the store (`repo.addDerivedAsset`, whose input file exists when it is called)
 * and after every outcome: none holds the edit's text. What is stored is unchanged: the same derived asset, and the hash
 * recorded is that of the plain text stored (the person's text with the service's marks). A locked encrypted project is
 * refused before anything is written. A plain project is pinned as it was.
 */
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Asset, AuditEvent, Project, SourceFile } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_GOV, addSource, auditEvents, makeKit, makeProject, plainOf, scratchFile, walk, type Kit } from "./export/test-kit.js";
import { PolicyDeniedError, ProjectLockedError } from "./repo/errors.js";
import { decryptBytes } from "./repo/io.js";
import { projectDataKey } from "./repo/repo.js";
import { transcriptVersions } from "./source-actions.js";
import { addTranscriptVersion, readTranscript } from "./transcript-segments.js";

/** Test seam: run once before the next sealing of the edit's text (a lock landing mid-way); other sealings pass by. */
const sealSeam: { before?: () => Promise<void> } = {};
vi.mock("./repo/io.js", async (orig) => {
  const real = await orig<typeof import("./repo/io.js")>();
  return {
    ...real,
    encryptBytes: async (...a: Parameters<typeof real.encryptBytes>) => {
      if (!Buffer.from(a[2]).includes(MARKER)) return real.encryptBytes(...a);
      const hook = sealSeam.before;
      sealSeam.before = undefined;
      await hook?.();
      return real.encryptBytes(...a);
    },
  };
});

const MARKER = "FR824-interview-words-Hq5Tz2";
const VTT = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the market.\n\nNOTE flags: outside-speech\n\n00:00:02.000 --> 00:00:04.500\nObrigado.\n";
// The edit is not ASCII (FR-824 review, M3): a byte-order mark, accented letters, CJK, an emoji and a lone surrogate, so
// the encoding of what is sealed is guarded (it must be the bytes a plain project stores for the same text).
const NON_ASCII = "café, naïve, São João; 市场很热闹; 🎉; \uD800 alone";
/** The same as stored: UTF-8 has no lone surrogate, so it is written as U+FFFD, in a plain project and an encrypted one alike. */
const NON_ASCII_STORED = NON_ASCII.replace("\uD800", "\uFFFD");
const EDIT = `\uFEFFWEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the market.\n\n00:00:02.000 --> 00:00:04.500\nShe said ${MARKER} then: ${NON_ASCII}.\n`;
const TXT = `Plain words: ${MARKER}.`;
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-transcript-sealed-");
});
afterEach(async () => {
  sealSeam.before = undefined;
  vi.restoreAllMocks();
  await kit.close();
});

/** A source with an audio original and a machine transcript (.vtt), as the existing transcript tests make one. */
async function transcribed(p: Project): Promise<{ sf: SourceFile; base: Asset }> {
  const audio = await scratchFile(kit, "talk.mp3", Buffer.alloc(64, 1));
  const sf = await addSource(kit, p, { type: "audio", title: "Talk", files: [{ path: audio, role: "original", handling: "copy" }] });
  const dir = join(kit.tmp, "out", Math.random().toString(36).slice(2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "transcript.vtt"), VTT);
  const derivation = { parents: [sf.assets[0]!.id], operation: "transcribe", provider: "faster-whisper", model: "small", ranAt: "local", params: { model: "small" }, at: "2026-11-10T09:30:00.000Z", triggeredBy: "user" };
  await kit.repo.addDerivedAsset(p.id, sf.source.id, { fromPath: join(dir, "transcript.vtt"), kind: "transcript", lang: "mul", tool: "whisper-small", ext: "vtt", derivation });
  const now = await kit.repo.getSource(p.id, sf.source.id);
  return { sf: now, base: transcriptVersions(now)[0]! };
}

/** Every file under the library's folder that holds the edit's text in the clear. */
async function clearFiles(): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(kit.lib.root)) {
    let raw: Buffer;
    try {
      raw = await readFile(join(kit.lib.root, rel));
    } catch {
      continue; // a folder, or a file gone since the walk
    }
    if (raw.includes(MARKER)) found.push(rel);
  }
  return found;
}

/** The crash test's own copy of a work folder, under a name no process holds (the next open sweeps it). */
const CRASHED = "worker-edit-crashed-fr824";

/**
 * Every edit work folder under `.tmp` now, whether an edit still holds it or not (each kit has a library of its own), so a
 * folder left behind after the edit has ended is seen; only the crash test's own copy is not counted.
 */
async function workDirs(): Promise<string[]> {
  try {
    return (await readdir(join(kit.lib.root, ".tmp"))).filter((n) => n.startsWith("worker-edit-") && n !== CRASHED);
  } catch {
    return [];
  }
}

/** The store, walked as it is called (its input file exists by then); `fail` throws there instead of storing. */
function watchStore(seen: string[][], fail?: Error) {
  const real = kit.repo.addDerivedAsset.bind(kit.repo);
  return vi.spyOn(kit.repo, "addDerivedAsset").mockImplementation(async (...a: Parameters<typeof real>) => {
    expect(await workDirs()).toHaveLength(1);
    await readFile(a[2].fromPath); // the input file is there
    seen.push(await clearFiles());
    if (fail) throw fail;
    return real(...a);
  });
}

/** The audit entries, one line each: action, the entity (the new version's id named), decision, then the details whole. */
const auditShape = (events: AuditEvent[], a: Asset) =>
  events.map((e) => `${e.action} ${e.entity ? `${e.entity.type}:${e.entity.id === a.id ? "the-version" : e.entity.id}` : "-"} ${e.decision?.result} ${JSON.stringify(e.details).replaceAll(a.id, "the-version").replace(/"txn":"[^"]+"/, '"txn":"-"')}`);

const encrypted = (gov = OPEN_GOV) => makeProject(kit, gov, true);

describe("FR-824: an encrypted project's edited transcript is sealed in the temporary folder", () => {
  it("a WebVTT edit: nothing in the clear at the store, nor after; the stored version decrypts to exactly the text stored", async () => {
    const p = await encrypted();
    const { sf, base } = await transcribed(p);
    const seen: string[][] = [];
    watchStore(seen);
    const a = await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: EDIT, format: "vtt", basedOn: base.id });
    expect(seen).toEqual([[]]);
    expect(await clearFiles()).toEqual([]);
    expect(a.encrypted).toBe(true);
    const plain = (await plainOf(kit, p, a.path)).toString("utf8");
    expect(plain).toContain(MARKER);
    expect(a.sha256).toBe(sha(plain));
    expect((await readTranscript(kit.repo, p.id, sf.source.id, a.id)).text).toBe(EDIT.replace(NON_ASCII, NON_ASCII_STORED));
    expect(await workDirs()).toEqual([]);
  });

  it("a plain-text edit: nothing in the clear at the store, nor after; it decrypts to exactly the edited text", async () => {
    const p = await encrypted();
    const { sf } = await transcribed(p);
    const seen: string[][] = [];
    watchStore(seen);
    const a = await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: TXT, format: "txt" });
    expect(seen).toEqual([[]]);
    expect(await clearFiles()).toEqual([]);
    expect((await plainOf(kit, p, a.path)).toString("utf8")).toBe(TXT);
    expect([a.sha256, a.bytes]).toEqual([sha(TXT), Buffer.byteLength(TXT)]);
    expect(await workDirs()).toEqual([]);
  });

  it("refused by the project's rules: nothing in the clear at the store, nor after, nothing left", async () => {
    const gov = OPEN_GOV.replace("containsIdentifiable: false", "containsIdentifiable: true\n  pseudonymizeFileNames: false");
    const p = await encrypted(gov);
    const audio = await scratchFile(kit, "talk.mp3", Buffer.alloc(64, 1));
    const draft = { projectIds: [p.id], type: "audio" as const, title: { variants: [{ lang: "en", kind: "original" as const, value: "Talk" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" as const }, collectionIds: [], tagIds: [], participantIds: [] };
    const provenance = { captureMethod: "manual_upload" as const, capturedAt: kit.clock.now.toISOString(), tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "consented" as const }, identifiable: true };
    const sf = await kit.repo.createSource(p.id, draft, [{ path: audio, role: "original", handling: "copy" }], { provenance });
    // The rules tightened since: an identifiable source needs a legal basis before anything more of it is stored.
    const g = await kit.repo.getGovernance(p.id);
    await kit.repo.setGovernance(p.id, g.yaml.replace("requireLegalBasis: false", "requireLegalBasis: true"), { baseSha256: g.sha256 });
    const seen: string[][] = [];
    watchStore(seen);
    await expect(addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: TXT, format: "txt" })).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(seen).toEqual([[]]);
    expect(await clearFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
  });

  it("an exception at the store: nothing in the clear at it, nor after, nothing left", async () => {
    const p = await encrypted();
    const { sf, base } = await transcribed(p);
    const seen: string[][] = [];
    watchStore(seen, new Error("the store broke"));
    await expect(addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: EDIT, format: "vtt", basedOn: base.id })).rejects.toThrow("the store broke");
    expect(seen).toEqual([[]]);
    expect(await clearFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
  });

  it("a crash at the store leaves the edit sealed in the project's format, which the next open sweeps", async () => {
    const p = await encrypted();
    const { sf, base } = await transcribed(p);
    const left = join(kit.lib.root, ".tmp", CRASHED);
    // What a crash at the store leaves is what the work folder holds then: copied under a name no process holds.
    vi.spyOn(kit.repo, "addDerivedAsset").mockImplementation(async () => {
      const [dir] = await workDirs();
      await cp(join(kit.lib.root, ".tmp", dir!), left, { recursive: true });
      throw new Error("the process died");
    });
    await expect(addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: EDIT, format: "vtt", basedOn: base.id })).rejects.toThrow("the process died");
    expect(await clearFiles()).toEqual([]);
    const k = projectDataKey(kit.repo, p.id)!;
    const names = await readdir(left);
    expect(names).toEqual(["transcript.vtt"]);
    const plain = await decryptBytes((id) => (id === k.keyId ? k.key : undefined), await readFile(join(left, names[0]!)));
    expect(plain.toString("utf8")).toContain(MARKER);
    vi.restoreAllMocks();
    await kit.reopen();
    expect((await walk(join(kit.lib.root, ".tmp"))).filter((n) => n.startsWith(CRASHED))).toEqual([]);
  });

  it("a locked encrypted project: refused before anything is written, the store not reached", async () => {
    const p = await encrypted();
    const { sf, base } = await transcribed(p);
    await kit.repo.lockProject(p.id);
    const before = await walk(kit.lib.root);
    const seen: string[][] = [];
    const store = watchStore(seen);
    await expect(addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: EDIT, format: "vtt", basedOn: base.id })).rejects.toBeInstanceOf(ProjectLockedError);
    await expect(addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: TXT, format: "txt" })).rejects.toBeInstanceOf(ProjectLockedError);
    expect(store).not.toHaveBeenCalled();
    expect(await walk(kit.lib.root)).toEqual(before);
  });

  it("a lock landing as the edit is sealed: refused as for a locked project, nothing in the clear, nothing left", async () => {
    const p = await encrypted();
    const { sf, base } = await transcribed(p);
    sealSeam.before = () => kit.repo.lockProject(p.id);
    const seen: string[][] = [];
    const store = watchStore(seen);
    await expect(addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: EDIT, format: "vtt", basedOn: base.id })).rejects.toBeInstanceOf(ProjectLockedError);
    expect(store).not.toHaveBeenCalled();
    expect(await clearFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
  });
});

/** The pinned edit as stored: the person's text with the service's marks (the byte-order mark kept, as before). */
const STORED = `\uFEFFWEBVTT\n\nNOTE ao-segment: unchanged\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the market.\n\nNOTE ao-segment: edited\n\n00:00:02.000 --> 00:00:04.500\nShe said ${MARKER} then: ${NON_ASCII_STORED}.\n`;

/**
 * Its sha256, the hash of the bytes a PLAIN project stores for it: re-derived from the plain project's stored file when the
 * pinned edit gained its non-ASCII line (the code path of a plain project is unchanged by FR-824).
 */
const STORED_SHA = "16425a8316c4ad77b3f83783b2c1e52cbb39f3f193f85a0750d9dad3e0105262";

/** What a version is, as pinned: kind, file name, encrypted, hash, size, mime, tool-free derivation (its `at` is the wall clock). */
const shape = (a: Asset) => ({
  kind: a.kind,
  role: a.role,
  name: a.path.slice(a.path.lastIndexOf("/") + 1),
  encrypted: a.encrypted,
  sha256: a.sha256,
  bytes: a.bytes,
  mime: a.mime,
  metadata: a.metadata,
  derivation: { ...a.derivation, at: "-" },
});

describe("FR-824: what is stored is as it was (pinned on the unchanged code)", () => {
  it("an encrypted project: the same version, hash (of the plain text stored, marks included) and audit entries", async () => {
    const p = await encrypted();
    const { sf, base } = await transcribed(p);
    const n = (await auditEvents(kit, p)).length;
    const a = await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: EDIT, format: "vtt", basedOn: base.id, lang: "pt" });
    const stored = (await plainOf(kit, p, a.path)).toString("utf8");
    expect(stored).toBe(
      STORED,
    );
    expect(shape(a)).toEqual({
      kind: "transcript",
      role: "derived",
      name: "2026-11-10 Smith - Talk - transcript - pt - human-edit - modified 2026-11-10 0930.vtt.enc",
      encrypted: true,
      sha256: STORED_SHA,
      bytes: Buffer.byteLength(stored),
      mime: "text/vtt",
      metadata: { flaggedSegments: 0 },
      derivation: { parents: [sf.assets[0]!.id], operation: "human-edit", provider: "researcher", ranAt: "local", params: { basedOn: base.id, lang: "pt", segmentFlags: 1 }, at: "-", triggeredBy: "user" },
    });
    expect(a.sha256).toBe(sha(stored));
    expect(auditShape((await auditEvents(kit, p)).slice(n), a)).toEqual(['store asset:the-version allow {"op":"asset.derive","txn":"-","changes":1}']);
  });

  it("a plain project: the same version, hash and audit entries; the stored file is the plain text", async () => {
    const p = await makeProject(kit);
    const { sf, base } = await transcribed(p);
    const n = (await auditEvents(kit, p)).length;
    const a = await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: EDIT, format: "vtt", basedOn: base.id, lang: "pt" });
    const raw = await readFile(join(kit.lib.root, ...a.path.split("/")));
    expect(sha(raw)).toBe(STORED_SHA);
    expect(raw.toString("utf8")).toBe(
      STORED,
    );
    expect(shape(a)).toEqual({
      kind: "transcript",
      role: "derived",
      name: "2026-11-10 Smith - Talk - transcript - pt - human-edit - modified 2026-11-10 0930.vtt",
      encrypted: false,
      sha256: sha(raw),
      bytes: raw.length,
      mime: "text/vtt",
      metadata: { flaggedSegments: 0 },
      derivation: { parents: [sf.assets[0]!.id], operation: "human-edit", provider: "researcher", ranAt: "local", params: { basedOn: base.id, lang: "pt", segmentFlags: 1 }, at: "-", triggeredBy: "user" },
    });
    expect(auditShape((await auditEvents(kit, p)).slice(n), a)).toEqual(['store asset:the-version allow {"op":"asset.derive","txn":"-","changes":1}']);
    const t = await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: TXT, format: "txt" });
    expect([t.sha256, t.bytes, t.mime, t.encrypted]).toEqual([sha(TXT), Buffer.byteLength(TXT), "text/plain", false]);
    expect((await readFile(join(kit.lib.root, ...t.path.split("/")))).toString("utf8")).toBe(TXT);
  });

  it("text that is not ASCII: an encrypted project's stored version decrypts to exactly the bytes a plain project stores (same sha256)", async () => {
    const sealed = await encrypted();
    const plain = await makeProject(kit);
    for (const [text, format] of [
      [EDIT, "vtt"],
      [`\uFEFF${TXT} ${NON_ASCII}`, "txt"],
    ] as const) {
      const stored: Buffer[] = [];
      const hashes: string[] = [];
      for (const p of [sealed, plain]) {
        const { sf, base } = await transcribed(p);
        const a = await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text, format, ...(format === "vtt" ? { basedOn: base.id } : {}) });
        stored.push(a.encrypted ? await plainOf(kit, p, a.path) : await readFile(join(kit.lib.root, ...a.path.split("/"))));
        hashes.push(a.sha256);
      }
      expect(stored[0]!.equals(stored[1]!), format).toBe(true);
      expect([sha(stored[0]!), hashes[0]], format).toEqual([sha(stored[1]!), hashes[1]]);
    }
  });
});

describe("FR-824: the temporary file's mode", () => {
  it.each([{ name: "an encrypted project" }, { name: "a plain project" }])("$name: every file in the work folder has mode 0600 when the store is called", async ({ name }) => {
    const { stat } = await import("node:fs/promises"); // imported here: the file's own import lines stay untouched
    const p = name === "a plain project" ? await makeProject(kit) : await encrypted();
    const { sf, base } = await transcribed(p);
    const modes: Array<[string, number]> = [];
    const real = kit.repo.addDerivedAsset.bind(kit.repo);
    vi.spyOn(kit.repo, "addDerivedAsset").mockImplementation(async (...a: Parameters<typeof real>) => {
      const tmp = join(kit.lib.root, ".tmp");
      for (const dir of (await readdir(tmp)).filter((n) => n.startsWith("worker-edit-"))) {
        for (const f of await readdir(join(tmp, dir))) modes.push([`${dir.slice(0, 12)}/${f}`, (await stat(join(tmp, dir, f))).mode & 0o777]);
      }
      return real(...a);
    });
    await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: EDIT, format: "vtt", basedOn: base.id });
    expect(modes.map(([f]) => f)).toEqual(["worker-edit-/transcript.vtt"]);
    expect(modes.map(([, m]) => m.toString(8))).toEqual(["600"]);
  });
});
