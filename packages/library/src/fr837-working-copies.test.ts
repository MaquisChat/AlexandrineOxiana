/**
 * FR-837 (Ruling R896 2, 3): the transcript edit registers itself with the destruction registry as an OCR queue item
 * does, and the sweeps overwrite what a destruction had set aside.
 *
 * Ruling 2: `addTranscriptVersion` writes the edited text into `<library>/.tmp/worker-edit-<uuid>/` and stores it. It now
 * registers that folder (`enterJob`, by the recording the version derives from) before the folder is made: during a
 * destruction of that recording it is refused (`DestructionInProgressError`); an edit a destruction cuts never stores,
 * and leaves its folder to the destruction, which overwrites it.
 *
 * Ruling 3: both sweeps of stale work folders (the writable open's, and `WorkerClient.removeStaleTemp` at every
 * `resumePending`) overwrite a folder whose name `setAsideAndHold` made before they remove it (a failed overwrite still
 * removes it); every other stale folder is removed plainly, as before. Decision 38 (b): so for both places a work folder
 * lies in, the library's `.tmp` and, for an encrypted project's helper jobs, the app's private folder.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { link, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "./export/test-kit.js";
import { isSetAsideName, queueSeams, setAsideAndHold } from "./destroy-jobs.js";
import { shredSeams } from "./fs/shred.js";
import { dropStoredCopies } from "./stored-copies.js";
import { destroyRaw, retentionSeams } from "./retention.js";
import { activeTemp, heldTemp } from "./tmp-registry.js";
import { addTranscriptVersion } from "./transcript-segments.js";
import { DestructionInProgressError, WorkerClient } from "./worker-client.js";
import { privateFolder } from "./working-copies.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

const hooks = vi.hoisted(() => ({
  /** `renameSync` fails with EPERM for a source path this matches. */
  renameFails: undefined as undefined | ((from: string) => boolean),
}));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const renameSync = ((from: unknown, to: unknown) => {
    if (hooks.renameFails?.(String(from))) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    return real.renameSync(from as string, to as string);
  }) as typeof real.renameSync;
  return { ...real, default: { ...real, renameSync }, renameSync };
});

const MARK = "FR837-working-copy-Jx4Ns8";
const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
sharing:
  locationMetadata: keep
`;
const DAY = new Date("2026-12-02T10:15:00.000Z");
const VTT = `WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nThe edited words ${MARK}\n`;

let kit: Kit;
let temp: OwnTempPlace;
const releases: Array<() => void> = [];
const closers: Array<() => Promise<void> | void> = [];

beforeEach(async () => {
  kit = await makeKit("ao-fr837-");
  temp = ownTempPlace(kit.tmp);
});
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  retentionSeams.betweenPlanAndChange = undefined;
  queueSeams.beforeStore = undefined;
  shredSeams.failFor = undefined;
  hooks.renameFails = undefined;
  vi.restoreAllMocks();
  for (const c of closers.splice(0)) await c();
  temp.restore();
  await kit.close();
});

// ---------- helpers ----------

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  releases.push(open);
  return { open, opened };
}

async function until(fn: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function walkFiles(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walkFiles(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out;
}

const tmpDir = () => join(kit.lib.root, ".tmp");
const entries = async (prefix: string) => (await readdir(tmpDir()).catch(() => [] as string[])).filter((n) => n.startsWith(prefix)).sort();

type Linked = { link: string; size: number; bytes: Buffer };
/** Hard links (outside the library) to each file now in `dir`: an overwrite in place shows through them, an unlink does not. */
async function linksTo(dir: string): Promise<Linked[]> {
  const out: Linked[] = [];
  const into = join(kit.tmp, "links", randomUUID());
  await mkdir(into, { recursive: true });
  for (const rel of await walkFiles(dir)) {
    const l = join(into, rel.split("/").join("__"));
    await link(join(dir, rel), l);
    const bytes = await readFile(l);
    out.push({ link: l, size: bytes.length, bytes });
  }
  return out;
}
/** Whether each linked file now holds only zeros, at its full length (overwritten in place). */
async function overwritten(links: Linked[]): Promise<boolean[]> {
  return Promise.all(
    links.map(async (l) => {
      const b = await readFile(l.link);
      return b.length === l.size && l.size > 0 && b.every((x) => x === 0);
    }),
  );
}
async function intact(links: Linked[]): Promise<boolean[]> {
  return Promise.all(links.map(async (l) => (await readFile(l.link)).equals(l.bytes)));
}

async function recording(p: Project): Promise<SourceFile> {
  const audio = await scratchFile(kit, "interview.mp3", `RAW interview audio bytes ${MARK}`);
  return addSource(kit, p, { type: "interview", title: "Interview", identifiable: true, files: [{ path: audio, role: "original", handling: "copy" }] });
}
const transcriptsOf = async (p: Project, sid: string) => (await kit.repo.getSource(p.id, sid)).assets.filter((a) => a.kind === "transcript");

// ---------- Ruling 2: the transcript edit ----------

describe("FR-837 (R896 2): the transcript edit registers itself like an OCR queue item", () => {
  it("T1. an edit asked for while a destruction of its recording is in progress is refused (DestructionInProgressError) before anything is written; nothing is stored", async () => {
    const p = await makeProject(kit, GOV);
    const sf = await recording(p);
    const planned = gate();
    const change = gate();
    retentionSeams.betweenPlanAndChange = async () => {
      planned.open();
      await change.opened;
    };
    kit.clock.now = DAY;
    const destroying = destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    await planned.opened;
    await expect(addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: VTT, format: "vtt" })).rejects.toBeInstanceOf(DestructionInProgressError);
    expect(await entries("worker-edit-")).toEqual([]);
    change.open();
    await destroying;
    expect(await transcriptsOf(p, sf.source.id)).toEqual([]);
  });

  it("T2. an edit cut by a destruction of its recording before its store never stores; its folder (set aside under a name the sweeps know) is overwritten: a hard link taken beforehand reads zeros over its full length when destroyRaw has returned", async () => {
    const p = await makeProject(kit, GOV);
    const sf = await recording(p);
    const store = vi.spyOn(kit.repo, "addDerivedAsset");
    const atStore = gate();
    const go = gate();
    queueSeams.beforeStore = async (kind) => {
      if (kind !== "edit") return;
      atStore.open();
      await go.opened;
    };
    const editing = addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: VTT, format: "vtt" }).then(
      (v) => v,
      (e: unknown) => e,
    );
    await atStore.opened;
    const [dir] = await entries("worker-edit-");
    const links = await linksTo(join(tmpDir(), dir!));
    expect(links).toHaveLength(1);
    kit.clock.now = DAY;
    let atChange = false;
    retentionSeams.betweenPlanAndChange = async () => {
      atChange = true;
    };
    const destroying = destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    // The destruction ends the edit (its folder set aside, its name held) before its change.
    await until(() => heldTemp.has(dir!) || atChange);
    expect(heldTemp.has(dir!)).toBe(true);
    const names = await entries("worker-edit-");
    expect(names).toHaveLength(2);
    expect(names.map(isSetAsideName)).toEqual(names.map((n) => n !== dir));
    go.open();
    await destroying;
    expect(await overwritten(links)).toEqual([true]);
    expect(await editing).toBeInstanceOf(DestructionInProgressError);
    expect(store).not.toHaveBeenCalled();
    expect(await transcriptsOf(p, sf.source.id)).toEqual([]);
    await until(async () => (await walkFiles(tmpDir())).length === 0 && !heldTemp.has(dir!));
  });

  it("T3. an edit cut while its folder cannot be moved aside (EPERM): the edit leaves the folder to the destruction, which overwrites it in place (a hard link reads zeros over its full length)", async () => {
    const p = await makeProject(kit, GOV);
    const sf = await recording(p);
    const atStore = gate();
    const go = gate();
    queueSeams.beforeStore = async (kind) => {
      if (kind !== "edit") return;
      atStore.open();
      await go.opened;
    };
    const editing = addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: VTT, format: "vtt" }).then(
      (v) => v,
      (e: unknown) => e,
    );
    await atStore.opened;
    const [dir] = await entries("worker-edit-");
    const links = await linksTo(join(tmpDir(), dir!));
    hooks.renameFails = (from) => from.endsWith(dir!);
    kit.clock.now = DAY;
    let atChange = false;
    retentionSeams.betweenPlanAndChange = async () => {
      atChange = true;
    };
    const destroying = destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    // The destruction ends the edit (its folder set aside, its name held) before its change.
    await until(() => heldTemp.has(dir!) || atChange);
    expect(heldTemp.has(dir!)).toBe(true);
    go.open();
    await destroying;
    expect(await editing).toBeInstanceOf(DestructionInProgressError);
    expect(await overwritten(links)).toEqual([true]);
    expect(await transcriptsOf(p, sf.source.id)).toEqual([]);
  });

  it("T4. an edit with a destruction of ANOTHER source in progress in the project is stored as before", async () => {
    const p = await makeProject(kit, GOV);
    const sf = await recording(p);
    const other = await recording(p);
    const planned = gate();
    const change = gate();
    retentionSeams.betweenPlanAndChange = async () => {
      planned.open();
      await change.opened;
    };
    kit.clock.now = DAY;
    const destroying = destroyRaw(kit.repo, p.id, [other.assets[0]!.id], "tester");
    await planned.opened;
    const v = await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: VTT, format: "vtt" });
    expect(v.kind).toBe("transcript");
    expect(await entries("worker-edit-")).toEqual([]);
    change.open();
    await destroying;
  });
});

describe("FR-837 (R906 5): the transcript edit, further cases", () => {
  it("E4. an edit OF an edit, while a destruction of the RECORDING (the parent both versions derive from) is held before its change: refused with DestructionInProgressError; nothing more is stored", async () => {
    const p = await makeProject(kit, GOV);
    const sf = await recording(p);
    const first = await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: VTT, format: "vtt" });
    expect(first.derivation?.parents).toEqual([sf.assets[0]!.id]);
    const planned = gate();
    const change = gate();
    retentionSeams.betweenPlanAndChange = async () => {
      planned.open();
      await change.opened;
    };
    kit.clock.now = DAY;
    const destroying = destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester").then(
      (v) => v,
      (e: unknown) => e,
    );
    await planned.opened;
    const again = await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: VTT.replace("edited", "edited again"), format: "vtt", basedOn: first.id }).then(
      (v) => v,
      (e: unknown) => e,
    );
    expect(again).toBeInstanceOf(DestructionInProgressError);
    expect((await transcriptsOf(p, sf.source.id)).map((a) => a.id)).toEqual([first.id]);
    expect(await entries("worker-edit-")).toEqual([]);
    change.open();
    expect(await destroying).toMatchObject({ certificate: expect.anything() });
  });

  it("E5. an edit whose folder is set aside by a destruction of its recording DURING its store, so that the store cannot read its file: answers DestructionInProgressError, not the store's own error", async () => {
    const p = await makeProject(kit, GOV);
    const sf = await recording(p);
    const real = kit.repo.addDerivedAsset.bind(kit.repo);
    let storeError: unknown;
    let destroying: Promise<unknown> | undefined;
    vi.spyOn(kit.repo, "addDerivedAsset").mockImplementation(async (...a: Parameters<typeof kit.repo.addDerivedAsset>) => {
      const from = (a[2] as { fromPath: string }).fromPath;
      const dir = basename(join(from, ".."));
      kit.clock.now = DAY;
      destroying = destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester").then(
        (v) => v,
        (e: unknown) => e,
      );
      // The destruction ends the edit: its folder moved aside, its name held by an empty file.
      await until(() => heldTemp.has(dir));
      try {
        return await real(...a);
      } catch (err) {
        storeError = err;
        throw err;
      }
    });
    const edit = await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: VTT, format: "vtt" }).then(
      (v) => v,
      (e: unknown) => e,
    );
    expect(storeError).toBeInstanceOf(Error);
    expect(storeError).not.toBeInstanceOf(DestructionInProgressError);
    expect(edit).toBeInstanceOf(DestructionInProgressError);
    expect(await destroying).toMatchObject({ certificate: expect.anything() });
    expect(await transcriptsOf(p, sf.source.id)).toEqual([]);
  });

  it("E3. an edit cut by a destruction that then FAILS answers DestructionInProgressError; the same edit saved again afterwards is stored", async () => {
    const p = await makeProject(kit, GOV);
    const sf = await recording(p);
    const atStore = gate();
    const go = gate();
    queueSeams.beforeStore = async (kind) => {
      if (kind !== "edit") return;
      atStore.open();
      await go.opened;
    };
    const editing = addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: VTT, format: "vtt" }).then(
      (v) => v,
      (e: unknown) => e,
    );
    await atStore.opened;
    const [dir] = await entries("worker-edit-");
    retentionSeams.betweenPlanAndChange = async () => {
      // The edit has been cut (its folder set aside, its name held) before the change; the change then fails.
      await until(() => heldTemp.has(dir!));
      throw new Error("refused for the test");
    };
    kit.clock.now = DAY;
    await expect(destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester")).rejects.toThrow("refused for the test");
    retentionSeams.betweenPlanAndChange = undefined;
    queueSeams.beforeStore = undefined;
    go.open();
    expect(await editing).toBeInstanceOf(DestructionInProgressError);
    expect(await transcriptsOf(p, sf.source.id)).toEqual([]);
    const again = await addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: VTT, format: "vtt" });
    expect(again.kind).toBe("transcript");
    expect((await transcriptsOf(p, sf.source.id)).map((a) => a.id)).toEqual([again.id]);
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets.find((a) => a.id === sf.assets[0]!.id)?.status).not.toBe("destroyed");
  });
});

// ---------- Ruling 1d, the shared helper: only a file inside the work's own folder ----------

describe("FR-837 (R896 1d): the shared helper removes only a file whose real path lies inside the work's own folder", () => {
  it("U1. a file elsewhere under .tmp, a person's file outside the library, and a symbolic link in the work folder that leads to that file: none is touched; a file of the work folder goes", async () => {
    const p = await makeProject(kit, GOV);
    const work = join(tmpDir(), `capture-${randomUUID()}`);
    const elsewhere = join(tmpDir(), `capture-${randomUUID()}`);
    await mkdir(work, { recursive: true });
    await mkdir(elsewhere, { recursive: true });
    const own = join(work, "media.mp4");
    const neighbour = join(elsewhere, "media.mp4");
    const persons = join(kit.tmp, "my-files", "interview.mp3");
    await mkdir(join(kit.tmp, "my-files"), { recursive: true });
    for (const f of [own, neighbour, persons]) await writeFile(f, `bytes of ${f} ${MARK}`);
    const viaLink = join(work, "linked.mp3");
    await symlink(persons, viaLink);
    await dropStoredCopies({ root: kit.lib.root, projectId: p.id, work, paths: [own, neighbour, persons, viaLink] });
    expect(existsSync(own)).toBe(false);
    expect(await readFile(neighbour, "utf8").catch(() => "gone")).toBe(`bytes of ${neighbour} ${MARK}`);
    expect(await readFile(persons, "utf8").catch(() => "gone")).toBe(`bytes of ${persons} ${MARK}`);
  });
});

describe("FR-837 (R906 3): the shared helper removes regular files only, in both modes", () => {
  type Mode = "plain" | "destroying";
  /** Runs `fn` with no destruction near (plain) or while a destruction of another source of the project is held before its change. */
  async function inMode(mode: Mode, p: Project, fn: () => Promise<void>): Promise<void> {
    if (mode === "plain") return fn();
    const other = await recording(p);
    const planned = gate();
    const change = gate();
    retentionSeams.betweenPlanAndChange = async () => {
      planned.open();
      await change.opened;
    };
    kit.clock.now = DAY;
    const destroying = destroyRaw(kit.repo, p.id, [other.assets[0]!.id], "tester").then(
      (v) => v,
      (e: unknown) => e,
    );
    await planned.opened;
    await fn();
    change.open();
    expect(await destroying).toMatchObject({ certificate: expect.anything() });
  }
  const file = async (path: string, text: string) => {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text);
    return { path, bytes: Buffer.from(text) };
  };
  const same = async (f: { path: string; bytes: Buffer }) => (await readFile(f.path).catch(() => null))?.equals(f.bytes) ?? false;

  for (const mode of ["plain", "destroying"] as const) {
    it(`H1 (${mode}). a directory inside the work folder handed in: nothing is removed; the other items' files in it are byte-identical`, async () => {
      const p = await makeProject(kit, GOV);
      const work = join(tmpDir(), `batch-${randomUUID()}`);
      const others = [await file(join(work, "zip-1", "a.pdf"), `item a ${MARK}`), await file(join(work, "zip-1", "b.pdf"), `item b ${MARK}`)];
      await inMode(mode, p, () => dropStoredCopies({ root: kit.lib.root, projectId: p.id, work, paths: [join(work, "zip-1")] }));
      expect(await Promise.all(others.map(same))).toEqual([true, true]);
    });

    it(`H2 (${mode}). the work folder itself handed in, as a folder and as the empty file that holds its place at a lock: untouched`, async () => {
      const p = await makeProject(kit, GOV);
      const work = join(tmpDir(), `capture-${randomUUID()}`);
      const inside = await file(join(work, "media.mp4"), `media ${MARK}`);
      const held = join(tmpDir(), `capture-${randomUUID()}`);
      await writeFile(held, "");
      await inMode(mode, p, async () => {
        await dropStoredCopies({ root: kit.lib.root, projectId: p.id, work, paths: [work] });
        await dropStoredCopies({ root: kit.lib.root, projectId: p.id, work: held, paths: [held] });
      });
      expect(await same(inside)).toBe(true);
      expect(existsSync(held)).toBe(true);
    });

    it(`H3 (${mode}). a path that runs THROUGH a symbolic link in the work folder to a person's folder outside the library: the person's file is still there, byte-identical`, async () => {
      const p = await makeProject(kit, GOV);
      const work = join(tmpDir(), `capture-${randomUUID()}`);
      await mkdir(work, { recursive: true });
      const persons = join(kit.tmp, "my-folder", randomUUID());
      const theirs = await file(join(persons, "interview.mp3"), `a person's own recording ${MARK}`);
      await symlink(persons, join(work, "link"));
      await inMode(mode, p, () => dropStoredCopies({ root: kit.lib.root, projectId: p.id, work, paths: [join(work, "link", "interview.mp3")] }));
      expect(await same(theirs)).toBe(true);
    });
  }
});

// ---------- Ruling 3: the sweeps ----------

const KINDS = ["worker-", "worker-ocr-", "worker-proxy-", "worker-edit-", "worker-sealed-"] as const;

describe("FR-837 (R896 3): the names setAsideAndHold makes", () => {
  it("N1. a set-aside folder of a worker job, an OCR item, a viewing-copy item, a transcript edit and a job's sealed result (decision 38 b) matches; the plain work folder of each kind, and other work folders, do not", async () => {
    const dir = join(kit.tmp, "names");
    await mkdir(dir, { recursive: true });
    for (const kind of KINDS) {
      const plain = join(dir, `${kind}${randomUUID()}`);
      await mkdir(plain);
      const aside = setAsideAndHold(plain);
      try {
        expect(aside).toBeDefined();
        expect(aside).not.toBe(plain);
        expect([kind, isSetAsideName(basename(aside!))]).toEqual([kind, true]);
        expect([kind, isSetAsideName(basename(plain))]).toEqual([kind, false]);
      } finally {
        heldTemp.delete(basename(plain));
        activeTemp.delete(basename(aside ?? plain));
      }
    }
    for (const n of [`worker-export-${randomUUID()}`, `capture-${randomUUID()}`, `batch-${randomUUID()}`, `find-${randomUUID()}`, `trash-${randomUUID()}-0a1b2c`, `worker-${randomUUID()}.tmp`]) {
      expect([n, isSetAsideName(n)]).toEqual([n, false]);
    }
  });
});

/** The two places of the work folders, and how each is found: the library's `.tmp`, the app's private folder (decision 38 b). */
const places: Array<[string, () => Promise<string>]> = [
  ["", async () => tmpDir()],
  [", in the private folder", () => privateFolder(kit.lib.root)],
];

/** Leaves in `place` (none in use) a set-aside folder of each kind and a plain stale `worker-<uuid>`, each holding a file. */
async function leftovers(place: string) {
  const aside: Linked[] = [];
  const asideNames: string[] = [];
  for (const kind of KINDS) {
    const name = `${kind}${randomUUID()}-${randomUUID()}`;
    await mkdir(join(place, name, "in"), { recursive: true });
    await writeFile(join(place, name, "in", "input.mp3"), `decrypted input ${MARK} ${kind}`);
    asideNames.push(name);
    aside.push(...(await linksTo(join(place, name))));
  }
  const plainName = `worker-${randomUUID()}`;
  await mkdir(join(place, plainName, "out"), { recursive: true });
  await writeFile(join(place, plainName, "out", "transcript.vtt"), `WEBVTT interrupted ${MARK}`);
  const plain = await linksTo(join(place, plainName));
  return { aside, asideNames, plain, plainName };
}

const sweeps: Array<[string, () => Promise<unknown>]> = [
  ["the writable open's sweep", () => kit.reopen()],
  [
    "WorkerClient.removeStaleTemp (resumePending)",
    async () => {
      const c = new WorkerClient({ repo: kit.repo, worker: { baseUrl: "http://127.0.0.1:9", token: "stub-token-0123456789" }, pollMs: 10 });
      closers.push(() => c.close());
      return c.resumePending();
    },
  ],
];
/** Each sweep, for each of the two places. */
const swept = () => sweeps.flatMap(([label, sweep]) => places.map(([where, find]) => [label, sweep, where, find] as const));

describe("FR-837 (R896 3): the sweeps overwrite what a destruction had set aside", () => {
  for (const [label, sweep, where, find] of swept()) {
    it(`S1 (${label}${where}). each set-aside folder is overwritten before it is removed (hard links read zeros over their full length); a plain stale worker folder is removed plainly (its hard link still reads its bytes)`, async () => {
      const place = await find();
      const left = await leftovers(place);
      expect(left.aside).toHaveLength(KINDS.length);
      await sweep();
      expect(await overwritten(left.aside)).toEqual(left.aside.map(() => true));
      expect(await intact(left.plain)).toEqual([true]);
      expect(await readdir(place)).toEqual([]);
    });

    it(`S2 (${label}${where}). an overwrite that fails: the set-aside folder is still removed`, async () => {
      const place = await find();
      const left = await leftovers(place);
      shredSeams.failFor = (p) => left.asideNames.some((n) => p.includes(n));
      await sweep();
      expect(await readdir(place)).toEqual([]);
    });
  }
});

describe("FR-837 (R906 7): a sweep's overwrite of a set-aside folder carries on past a failure and never follows a link", () => {
  for (const [label, sweep, where, find] of swept()) {
    it(`S3 (${label}${where}). a set-aside folder with partA and partB, the overwrite of the first one tried made to fail: the other still reads zeros over its full length (a hard link taken beforehand), and the folder is gone`, async () => {
      const place = await find();
      const name = `worker-${randomUUID()}-${randomUUID()}`;
      const dir = join(place, name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "partA"), `decrypted part A ${MARK}`);
      await writeFile(join(dir, "partB"), `decrypted part B ${MARK} and some more bytes`);
      const links = await linksTo(dir);
      expect(links).toHaveLength(2);
      let failed: string | undefined;
      shredSeams.failFor = (path) => {
        if (!path.includes(name)) return false;
        failed ??= path;
        return path === failed;
      };
      await sweep();
      expect(failed).toBeDefined();
      const other = links.filter((l) => !l.link.endsWith(basename(failed!)));
      expect(other).toHaveLength(1);
      expect(await overwritten(other)).toEqual([true]);
      expect(await readdir(place)).toEqual([]);
    });

    it(`S4 (${label}${where}). a set-aside folder holding a symbolic link to a person's file, and a symbolic link WITH a set-aside name to a person's folder: only the links go; the person's files are byte-identical`, async () => {
      const place = await find();
      const persons = join(kit.tmp, "my-files", randomUUID());
      await mkdir(persons, { recursive: true });
      const theirFile = join(persons, "notes.txt");
      const theirs = `a person's own notes ${MARK}`;
      await writeFile(theirFile, theirs);
      const dir = join(place, `worker-ocr-${randomUUID()}-${randomUUID()}`);
      await mkdir(dir, { recursive: true });
      await symlink(theirFile, join(dir, "linked.txt"));
      await symlink(persons, join(place, `worker-edit-${randomUUID()}-${randomUUID()}`));
      await sweep();
      expect(await readdir(place)).toEqual([]);
      expect(await readdir(persons)).toEqual(["notes.txt"]);
      expect(await readFile(theirFile, "utf8")).toBe(theirs);
    });
  }
});

describe("FR-837 (R910 3): a sweep's overwrite of a set-aside folder is finished before the folder is removed", () => {
  for (const [label, sweep, where, find] of swept()) {
    it(`S5 (${label}${where}). a set-aside folder holding 48 files in two levels: when the sweep has returned, every file reads zeros over its full length (hard links taken beforehand), and the folder is gone`, async () => {
      const place = await find();
      const dir = join(place, `worker-proxy-${randomUUID()}-${randomUUID()}`);
      for (const sub of ["in", join("in", "parts")]) {
        await mkdir(join(dir, sub), { recursive: true });
        for (let i = 0; i < 24; i++) await writeFile(join(dir, sub, `part-${i}.bin`), Buffer.alloc(16 * 1024 + i, `decrypted ${MARK} ${sub} ${i} `));
      }
      const links = await linksTo(dir);
      expect(links).toHaveLength(48);
      await sweep();
      expect(await overwritten(links)).toEqual(links.map(() => true));
      expect(await readdir(place)).toEqual([]);
    });
  }
});
