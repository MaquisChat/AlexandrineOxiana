/**
 * FR-831 (the lock half; Ruling R928, design FR831-856 C.1): Bulk Import's dry scan (the wizard's preview) unpacks an
 * archive into `<library>/.tmp/batch-dry-<id>/` in the clear. At the lock of an ENCRYPTED project that folder is removed
 * inside `lockProject` itself (the lock stop's listener), an empty file holds its place until no unpacking into it is in
 * flight, nothing makes the folder again afterwards, and the dry scan answers with the locked refusal, never a summary:
 * as FR-825 does for the real run's `batch-<id>`. A project that is not encrypted is not touched.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import { buildPdf, buildZip } from "../../../../../tests/fixtures/generate.mjs";
import { KeyRing } from "../../crypto/keys.js";
import type { Deps } from "../../deps.js";
import { shutdownExtractors } from "../../extract/index.js";
import { IndexHandle } from "../../index/db.js";
import { createIndexSink } from "../../index/sink.js";
import { createLibrary, type Library } from "../../library.js";
import { HttpClient } from "../../lookup/index.js";
import type { Repo } from "../../repo/repo.js";
import { openTestRepo } from "../../repo/testing.js";
import { ownTempPlace, type OwnTempPlace } from "../../working-copies-testing.js";
import { BatchRefusedError, createBulkImport, folderAdapter, zipAdapter, type BulkImport, type ImportSourceAdapter, type ScanItem } from "./index.js";
import { bulkSpaceSeams } from "./space.js";
import { activeTemp, heldTemp, isStaleWorkDir } from "../../tmp-registry.js";

/** Test seam: told each time a held place is released (FR-825, R852 7). */
const releaseSeam = vi.hoisted(() => ({ on: undefined as undefined | ((path: string) => void) }));
vi.mock("../../tmp-registry.js", async (orig) => {
  const real = await orig<typeof import("../../tmp-registry.js")>();
  return {
    ...real,
    releasePlace: (path: string) => {
      real.releasePlace(path);
      releaseSeam.on?.(path);
    },
  };
});

/** A pass-through `node:fs/promises` with seams before a removal, before and after a folder is made, and before a file is read. */
const fsHooks = vi.hoisted(() => ({
  beforeRm: undefined as undefined | ((path: string) => Promise<void>),
  afterMkdir: undefined as undefined | ((path: string) => void),
  beforeMkdir: undefined as undefined | ((path: string) => void),
  beforeReadFile: undefined as undefined | ((path: string) => Promise<void>),
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const rm = (async (path: unknown, ...rest: unknown[]) => {
    await fsHooks.beforeRm?.(String(path));
    return (real.rm as (...a: unknown[]) => Promise<void>)(path, ...rest);
  }) as typeof real.rm;
  const mkdir = (async (path: unknown, ...rest: unknown[]) => {
    fsHooks.beforeMkdir?.(String(path));
    const out = await (real.mkdir as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
    fsHooks.afterMkdir?.(String(path));
    return out;
  }) as typeof real.mkdir;
  const readFile = (async (path: unknown, ...rest: unknown[]) => {
    if (typeof path === "string") await fsHooks.beforeReadFile?.(path);
    return (real.readFile as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
  }) as typeof real.readFile;
  const over = { rm, mkdir, readFile };
  return { ...real, default: { ...real, ...over }, ...over };
});
/** A pass-through `node:fs` whose `rmSync` tells a seam once it has removed (R928 Part 4: a write landing in a gap). */
const syncHooks = vi.hoisted(() => ({ afterRmSync: undefined as undefined | ((path: string) => void) }));
vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const rmSync = ((path: unknown, ...rest: unknown[]) => {
    (real.rmSync as (...a: unknown[]) => void)(path, ...rest);
    syncHooks.afterRmSync?.(String(path));
  }) as typeof real.rmSync;
  return { ...real, default: { ...real, rmSync }, rmSync };
});

const FAST = 2 ** 10;
const LOCKED_REFUSAL = "The project is locked. Unlock it, then try again.";
const PLAIN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;
const ENC_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;
const MARK = "FR831-dry-entry-Qm7Zt4";

let tmp: string;
/** FR-826: the test's own temporary place; the app's private folder, where an encrypted project's work folders lie, is made in it. */
let temp: OwnTempPlace;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let agent: MockAgent;
let bulk: BulkImport;
const releases: Array<() => void> = [];

function deps(): Deps {
  return {
    clock: () => new Date(),
    deviceId: "dev-A",
    hostname: "host-A",
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(tmp, "config"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  };
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  releases.push(open);
  return { open, opened };
}

async function walk(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out;
}
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Every file under the library's folder holding the entry's bytes in the clear. */
async function plainFiles(): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(lib.root)) {
    try {
      if ((await readFile(join(lib.root, rel))).includes(MARK)) found.push(rel.replace(UUID, "<id>"));
    } catch {
      // gone since the walk
    }
  }
  // FR-826: and under the app's private folder, where an encrypted project's work folders lie ("<private>/...").
  for (const rel of await walk(temp.copies())) {
    try {
      if ((await readFile(join(temp.copies(), rel))).includes(MARK)) found.push(`<private>/${rel.replace(UUID, "<id>")}`);
    } catch {
      // gone since the walk
    }
  }
  return found.sort();
}
/** The entries of a folder, none when it is not there. */
const entriesOf = async (dir: string) => readdir(dir).catch(() => [] as string[]);
/** Every `batch-dry-*` entry, in the library's `.tmp` and in the private folder (a folder, or the empty file that holds a removed folder's place). */
const dryDirs = async () => [...(await entriesOf(join(lib.root, ".tmp"))), ...(await entriesOf(temp.copies()))].filter((n) => n.startsWith("batch-dry-"));
const dryNames = (set: Set<string>) => [...set].filter((n) => n.startsWith("batch-dry-"));
/** The place of `<private folder>/<name>` (FR-826): an empty regular file (held), a folder, or nothing. Nothing may lie at `.tmp/<name>`. */
async function placeOf(name: string): Promise<"held" | "folder" | "none" | "other"> {
  expect(await stat(join(lib.root, ".tmp", name)).catch(() => undefined)).toBeUndefined();
  const st = await stat(join(temp.copies(), name)).catch(() => undefined);
  if (!st) return "none";
  if (st.isDirectory()) return "folder";
  return st.isFile() && st.size === 0 ? "held" : "other";
}

const encrypted = async (name = "Enc") => (await repo.createProject({ name, governanceYaml: ENC_GOV, encryption: { enabled: true, passphrase: "pw" } })).project;
const plain = async () => (await repo.createProject({ name: "Plain", governanceYaml: PLAIN_GOV, encryption: { enabled: false } })).project;
const markedPdf = async () => Buffer.concat([await buildPdf({ title: "Field notes", lines: ["page"] }), Buffer.from(`\n% ${MARK}\n`)]);

/** The locked refusal of a dry scan (R708 I1). */
async function expectLocked(p: Promise<unknown>): Promise<void> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(BatchRefusedError);
  expect((err as BatchRefusedError).kind).toBe("locked");
  expect((err as BatchRefusedError).reason).toBe(LOCKED_REFUSAL);
}

/**
 * A hand-made archive-like adapter: unpacks one entry (`zip-1/notes.pdf`, holding MARK) into its work folder, yields it,
 * then waits on `held` before it ends (`reached` opens once the engine has taken the item and asks for the next).
 */
function entryAdapter(label: string, pdf: Buffer) {
  const reached = gate();
  const held = gate();
  const adapter: ImportSourceAdapter = {
    kind: "zip",
    location: `synthetic-fr831-${label}.zip`,
    async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
      const work = await ctx!.workDir();
      const d = join(work, "zip-1");
      await mkdir(d, { recursive: true });
      const path = join(d, "notes.pdf");
      await writeFile(path, pdf);
      yield { key: `synthetic-fr831-${label}.zip!/notes.pdf`, files: [{ path, mime: "application/pdf", bytes: pdf.length }] };
      reached.open();
      await held.opened;
    },
  };
  return { adapter, reached, held };
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr831-dry-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  agent = new MockAgent();
  agent.disableNetConnect();
  bulk = createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
});
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  releaseSeam.on = undefined;
  fsHooks.beforeRm = undefined;
  fsHooks.afterMkdir = undefined;
  fsHooks.beforeMkdir = undefined;
  fsHooks.beforeReadFile = undefined;
  syncHooks.afterRmSync = undefined;
  delete bulkSpaceSeams.freeSpace;
  vi.restoreAllMocks();
  await agent.close();
  handle.close();
  await lib.close();
  ring.clear();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});
afterAll(async () => {
  await shutdownExtractors();
});

describe("FR-831, Bulk Import's dry scan at a lock", () => {
  it("D1. a lock while the dry scan holds an unpacked entry: gone and held when lockProject has returned; the answer is the locked refusal; nothing left after", async () => {
    const p = await encrypted();
    const a = entryAdapter("d1", await markedPdf());
    const dry = bulk.dryRun(p.id, a.adapter);
    dry.catch(() => {});
    await a.reached.opened;
    const [name] = await dryDirs();
    expect(name).toMatch(/^batch-dry-/u);
    expect(await placeOf(name!)).toBe("folder");
    expect(await plainFiles()).toEqual(["<private>/batch-dry-<id>/zip-1/notes.pdf"]);

    const locking = repo.lockProject(p.id);
    // Inside lockProject itself: the folder is gone, an empty file holds its place, the name is held and no longer active.
    expect(await placeOf(name!)).toBe("held");
    expect(heldTemp.has(name!)).toBe(true);
    expect(activeTemp.has(name!)).toBe(false);
    expect(await plainFiles()).toEqual([]);
    await locking;

    a.held.open();
    await expectLocked(dry);
    expect(await dryDirs()).toEqual([]);
    expect(heldTemp.has(name!)).toBe(false);
    expect(await plainFiles()).toEqual([]);
  });

  it("D2. a lock while the unpacking is in flight: the place stays held after the answer until the unpacking has answered, then is freed", async () => {
    const p = await encrypted();
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "b.zip"), buildZip([{ name: "notes.pdf", data: await markedPdf() }]));
    // The unpacking of b.zip is held before it writes its first entry (its room check on the dry folder).
    const inFlight = gate();
    const letGo = gate();
    let held = false;
    bulkSpaceSeams.freeSpace = async (dir) => {
      if (!held && basename(dir).startsWith("batch-dry-")) {
        held = true;
        inFlight.open();
        await letGo.opened;
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const dry = bulk.dryRun(p.id, folderAdapter(src));
    dry.catch(() => {});
    await inFlight.opened;
    const [name] = await dryDirs();
    expect(await placeOf(name!)).toBe("folder");
    const locking = repo.lockProject(p.id);
    expect(await placeOf(name!)).toBe("held");
    await locking;
    await expectLocked(dry);
    // The unpacking given up has not answered: the place stays held (every sweep skips it).
    expect(await placeOf(name!)).toBe("held");
    expect(heldTemp.has(name!)).toBe(true);
    expect(isStaleWorkDir(name!)).toBe(false);
    const released = new Promise<string>((res) => (releaseSeam.on = res));
    letGo.open();
    expect(basename(await released)).toBe(name);
    expect(await placeOf(name!)).toBe("none");
    expect(heldTemp.has(name!)).toBe(false);
    expect(await dryDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });

  it("D2b (R928 second look S-1, probe PR11). a lock while the unpacking is in flight: at the dry scan's end the empty file that already holds the place is left as it is, not held a second time, so no late write can land in it", async () => {
    const p = await encrypted();
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "b.zip"), buildZip([{ name: "notes.pdf", data: await markedPdf() }]));
    // As D2: the unpacking of b.zip is held before it writes its first entry (its room check on the dry folder).
    const inFlight = gate();
    const letGo = gate();
    let held = false;
    bulkSpaceSeams.freeSpace = async (dir) => {
      if (!held && basename(dir).startsWith("batch-dry-")) {
        held = true;
        inFlight.open();
        await letGo.opened;
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const dry = bulk.dryRun(p.id, folderAdapter(src));
    dry.catch(() => {});
    await inFlight.opened;
    const [name] = await dryDirs();
    await repo.lockProject(p.id);
    expect(await placeOf(name!)).toBe("held");
    // As P2: from here on, the held place removed again (its empty file) lets the extraction's `mkdir -p` and its write
    // land before the empty file is written again (the thread pool's gap), simulated here.
    let landed = false;
    syncHooks.afterRmSync = (path) => {
      if (landed || basename(path) !== name) return;
      landed = true;
      mkdirSync(join(path, "zip-9"), { recursive: true });
      writeFileSync(join(path, "zip-9", "notes.pdf"), `late ${MARK}`);
    };
    await expectLocked(dry);
    syncHooks.afterRmSync = undefined; // (the release's own removal below is not such a gap)
    expect(landed).toBe(false);
    expect(await placeOf(name!)).toBe("held");
    expect(await plainFiles()).toEqual([]);
    const released = new Promise<string>((res) => (releaseSeam.on = res));
    letGo.open();
    expect(basename(await released)).toBe(name);
    expect(await placeOf(name!)).toBe("none");
    expect(await plainFiles()).toEqual([]);
  });

  it("D3. a lock during the policy step: the scan is never asked; nothing made or held", async () => {
    const p = await encrypted();
    const govPath = join(lib.root, p.folder, "governance.yaml");
    const reached = gate();
    const letGo = gate();
    let holding = true;
    fsHooks.beforeReadFile = async (path) => {
      if (!holding || path !== govPath) return;
      holding = false;
      reached.open();
      await letGo.opened;
    };
    let asked = 0;
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr831-d3.zip",
      scan(): AsyncGenerator<ScanItem> {
        asked++;
        return (async function* () {
          yield { key: "synthetic:d3", files: [] };
        })();
      },
    };
    const dry = bulk.dryRun(p.id, adapter);
    dry.catch(() => {});
    await reached.opened;
    await repo.lockProject(p.id);
    letGo.open();
    await expectLocked(dry);
    expect(asked).toBe(0);
    expect(await dryDirs()).toEqual([]);
    expect(dryNames(heldTemp)).toEqual([]);
    expect(dryNames(activeTemp)).toEqual([]);
  });

  it("D3b. after the lock, workDir makes nothing", async () => {
    const p = await encrypted();
    const reached = gate();
    const held = gate();
    let lockedYet = false;
    const madeAfterLock: string[] = [];
    fsHooks.afterMkdir = (path) => {
      if (lockedYet && basename(path).startsWith("batch-dry-")) madeAfterLock.push(path);
    };
    let call: "resolved" | "rejected" | undefined;
    let activeAfterCall: string[] | undefined;
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr831-d3b.zip",
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        yield { key: "synthetic:d3b", files: [] };
        reached.open();
        await held.opened;
        // (an adapter that does not look at its signal)
        call = await ctx!.workDir().then(
          () => "resolved" as const,
          () => "rejected" as const,
        );
        activeAfterCall = dryNames(activeTemp);
      },
    };
    const dry = bulk.dryRun(p.id, adapter);
    dry.catch(() => {});
    await reached.opened;
    lockedYet = true;
    await repo.lockProject(p.id);
    held.open();
    await expectLocked(dry);
    expect(call).toBe("rejected");
    expect(madeAfterLock).toEqual([]);
    expect(activeAfterCall).toEqual([]);
    expect(await dryDirs()).toEqual([]);
  });

  it("D4. a plain project: a lock call leaves the dry folder and the dry scan answers its summary", async () => {
    const p = await plain();
    const a = entryAdapter("d4", await markedPdf());
    const dry = bulk.dryRun(p.id, a.adapter);
    await a.reached.opened;
    await repo.lockProject(p.id).catch(() => {});
    // Its lock stop never ends: the entry is still there while the scan is held.
    expect(await plainFiles()).toEqual([".tmp/batch-dry-<id>/zip-1/notes.pdf"]);
    a.held.open();
    const summary = await dry;
    expect(summary.items).toBe(1);
    expect(await dryDirs()).toEqual([]);
    expect(dryNames(heldTemp)).toEqual([]);
  });

  it("D5. a dry scan that ended before any lock leaves no listener", async () => {
    const p = await encrypted();
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "x.zip"), buildZip([{ name: "notes.pdf", data: await buildPdf({ title: "Field notes", lines: ["page"] }) }]));
    const summary = await bulk.dryRun(p.id, zipAdapter(join(src, "x.zip")));
    expect(summary.items).toBe(1);
    expect(await dryDirs()).toEqual([]);
    await repo.lockProject(p.id);
    expect(await dryDirs()).toEqual([]);
    expect(dryNames(heldTemp)).toEqual([]);
  });

  it("D6. two dry scans of one project and one of another, locked: each place held and freed by its own end", async () => {
    const pp = await encrypted("P");
    const q = await encrypted("Q");
    const pdf = await markedPdf();
    const a1 = entryAdapter("p1", pdf);
    const a2 = entryAdapter("p2", pdf);
    const b = entryAdapter("q1", pdf);
    const d1 = bulk.dryRun(pp.id, a1.adapter);
    d1.catch(() => {});
    await a1.reached.opened;
    const n1 = (await dryDirs())[0]!;
    const d2 = bulk.dryRun(pp.id, a2.adapter);
    d2.catch(() => {});
    await a2.reached.opened;
    const n2 = (await dryDirs()).find((n) => n !== n1)!;
    const dq = bulk.dryRun(q.id, b.adapter);
    dq.catch(() => {});
    await b.reached.opened;
    const nq = (await dryDirs()).find((n) => n !== n1 && n !== n2)!;

    const locking = repo.lockProject(pp.id);
    expect(await placeOf(n1)).toBe("held");
    expect(await placeOf(n2)).toBe("held");
    expect(await placeOf(nq)).toBe("folder");
    await locking;
    a1.held.open();
    a2.held.open();
    b.held.open();
    await expectLocked(d1);
    await expectLocked(d2);
    expect((await dq).items).toBe(1);
    expect(await dryDirs()).toEqual([]);
    expect(dryNames(heldTemp)).toEqual([]);
  });

  it("D7. a lock during the dry scan's own last removal: nothing plain once lockProject has returned; the answer is the locked refusal", async () => {
    const p = await encrypted();
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr831-d7.zip",
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        const work = await ctx!.workDir();
        // A copy the adapter makes at the root of its work folder and never removes.
        await writeFile(join(work, "copy.bin"), `copy ${MARK}`);
        yield { key: "synthetic:d7", files: [] };
      },
    };
    const atRm = gate();
    const letGo = gate();
    let name: string | undefined;
    fsHooks.beforeRm = async (path) => {
      if (name !== undefined || !basename(path).startsWith("batch-dry-")) return;
      name = basename(path);
      atRm.open();
      await letGo.opened;
    };
    const dry = bulk.dryRun(p.id, adapter);
    dry.catch(() => {});
    await atRm.opened;
    expect(await plainFiles()).toEqual(["<private>/batch-dry-<id>/copy.bin"]);
    const locking = repo.lockProject(p.id);
    expect(await plainFiles()).toEqual([]);
    expect(await placeOf(name!)).toBe("held");
    await locking;
    letGo.open();
    await expectLocked(dry);
    expect(await dryDirs()).toEqual([]);
    expect(heldTemp.has(name!)).toBe(false);
  });

  it("D8. a mkdir of the dry folder that lands inside the lock's removal: no folder after workDir answers", async () => {
    const p = await encrypted();
    let name: string | undefined;
    let locking: Promise<void> | undefined;
    fsHooks.afterMkdir = (path) => {
      if (name !== undefined || !basename(path).startsWith("batch-dry-")) return;
      name = basename(path);
      // The lock runs here (its stop's listeners synchronously: the place is held), then the thread pool's mkdir lands
      // in the gap between the removal and the empty file: a folder stands at the path.
      locking = repo.lockProject(p.id);
      rmSync(path, { recursive: true, force: true });
      mkdirSync(path);
    };
    let call: "resolved" | "rejected" | undefined;
    let place: string | undefined;
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr831-d8.zip",
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        call = await ctx!.workDir().then(
          () => "resolved" as const,
          () => "rejected" as const,
        );
        place = await placeOf(name!);
        yield { key: "synthetic:d8", files: [] };
      },
    };
    const dry = bulk.dryRun(p.id, adapter);
    dry.catch(() => {});
    await expectLocked(dry);
    await locking;
    expect(call).toBe("rejected");
    expect(place).toBe("held");
    expect(await dryDirs()).toEqual([]);
    expect(heldTemp.has(name!)).toBe(false);
  });

  it("Q4b (R928 fix rulings Part 4, Q4, the dry scan). an unpacking given up is still in flight and a lock lands during the dry scan's own last removal: after the answer the place is the empty file, and it is released when the unpacking answers", async () => {
    const p = await encrypted();
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "b.zip"), buildZip([{ name: "notes.pdf", data: await markedPdf() }]));
    const inFlight = gate();
    const unpackGo = gate();
    let heldUnpack = false;
    bulkSpaceSeams.freeSpace = async (dir) => {
      if (!heldUnpack && basename(dir).startsWith("batch-dry-")) {
        heldUnpack = true;
        inFlight.open();
        await unpackGo.opened;
      }
      return Number.MAX_SAFE_INTEGER;
    };
    // An adapter over the folder adapter that gives up its own scan while b.zip is being unpacked, then ends: the dry
    // scan reaches its end with that unpacking still in flight.
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr831-q4b.zip",
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        const own = new AbortController();
        const inner = folderAdapter(src).scan(own.signal, ctx)[Symbol.asyncIterator]();
        const first = inner.next();
        await inFlight.opened;
        own.abort();
        await first.catch(() => undefined);
      },
    };
    const atRm = gate();
    const rmGo = gate();
    let name: string | undefined;
    fsHooks.beforeRm = async (path) => {
      if (name !== undefined || !/[/\\]ao-copies-[^/\\]+[/\\]batch-dry-[^/\\]+$/u.test(path)) return;
      name = basename(path);
      atRm.open();
      await rmGo.opened;
    };
    const late: string[] = [];
    let locked = false;
    fsHooks.afterMkdir = (path) => {
      if (locked && name !== undefined && path.includes(name)) late.push(path);
    };
    const dry = bulk.dryRun(p.id, adapter);
    dry.catch(() => {});
    await atRm.opened;
    locked = true;
    await repo.lockProject(p.id);
    rmGo.open();
    await expectLocked(dry);
    // The dry scan has ended; the unpacking given up has not answered: the place is the empty file, and held.
    expect(heldTemp.has(name!)).toBe(true);
    expect(await placeOf(name!)).toBe("held");
    expect(await plainFiles()).toEqual([]);
    const released = new Promise<string>((res) => (releaseSeam.on = res));
    unpackGo.open();
    expect(basename(await released)).toBe(name);
    expect(late).toEqual([]);
    expect(await placeOf(name!)).toBe("none");
    expect(heldTemp.has(name!)).toBe(false);
    expect(await dryDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });
});

// ---------- Ruling R928 Part 4 Q4: three findings in FR-825's real run, each shown by a probe before its mend ----------

/** Every `batch-*` entry of a real run (not a dry scan's), in the library's `.tmp` and in the private folder. */
const runDirs = async () => [...(await entriesOf(join(lib.root, ".tmp"))), ...(await entriesOf(temp.copies()))].filter((n) => n.startsWith("batch-") && !n.startsWith("batch-dry-"));
/** A real run's work folder (FR-826: `<private folder>/batch-<id>` for an encrypted project), not the batch's record folder (`imports/batch-0001`). */
const isRunDir = (path: string) => /[/\\]ao-copies-[^/\\]+[/\\]batch-(?!dry-)[^/\\]+$/u.test(path);

describe("FR-825's real run at a lock (Ruling R928 Part 4 Q4)", () => {
  it("P3 (design H point 3). a mkdir of the run's work folder that lands inside the lock's removal: no folder after workDir answers", async () => {
    const p = await encrypted();
    let name: string | undefined;
    let locking: Promise<void> | undefined;
    fsHooks.afterMkdir = (path) => {
      if (name !== undefined || !isRunDir(path)) return;
      name = basename(path);
      // As D8: the lock runs here (the run's listener holds the place), then the thread pool's mkdir lands in the gap.
      locking = repo.lockProject(p.id);
      rmSync(path, { recursive: true, force: true });
      mkdirSync(path);
    };
    let call: "resolved" | "rejected" | undefined;
    let place: string | undefined;
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr825-p3.zip",
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        call = await ctx!.workDir().then(
          () => "resolved" as const,
          () => "rejected" as const,
        );
        place = await placeOf(name!);
        yield { key: "synthetic:p3", files: [] };
      },
    };
    const h = await bulk.startBatch(p.id, adapter);
    const r = await h.done;
    await locking;
    expect(name).toMatch(/^batch-/u);
    expect(call).toBe("rejected");
    expect(place).toBe("held");
    expect(r.state).toBe("failed");
    expect(await runDirs()).toEqual([]);
    expect(heldTemp.has(name!)).toBe(false);
  });

  it("P2 (design H point 2). a run cut by a lock while an archive is being unpacked: at the run's end the held place is not removed again, so no late write can land in it", async () => {
    const p = await encrypted();
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "b.zip"), buildZip([{ name: "notes.pdf", data: await markedPdf() }]));
    // The unpacking of b.zip is held before it writes its first entry (its room check), as FR-825's 5c.
    const inFlight = gate();
    const letGo = gate();
    let held = false;
    bulkSpaceSeams.freeSpace = async (dir) => {
      if (!held && /^batch-(?!dry-)/u.test(basename(dir))) {
        held = true;
        inFlight.open();
        await letGo.opened;
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const h = await bulk.startBatch(p.id, folderAdapter(src));
    await inFlight.opened;
    const [name] = await runDirs();
    expect(await placeOf(name!)).toBe("folder");
    await repo.lockProject(p.id);
    expect(await placeOf(name!)).toBe("held");
    // From here on, the held place removed again (its empty file) lets the extraction's `mkdir -p` and its write land
    // before the empty file is written again (the thread pool's gap), simulated here.
    let landed = false;
    syncHooks.afterRmSync = (path) => {
      if (landed || basename(path) !== name) return;
      landed = true;
      mkdirSync(join(path, "zip-9"), { recursive: true });
      writeFileSync(join(path, "zip-9", "notes.pdf"), `late ${MARK}`);
    };
    const r = await h.done;
    syncHooks.afterRmSync = undefined; // (the release's own removal below is not such a gap)
    expect(r.state).toBe("failed");
    // Long after the lock answered: still the empty file, nothing in the clear.
    expect(await placeOf(name!)).toBe("held");
    expect(await plainFiles()).toEqual([]);
    expect(heldTemp.has(name!)).toBe(true);
    const released = new Promise<string>((res) => (releaseSeam.on = res));
    letGo.open();
    expect(basename(await released)).toBe(name);
    expect(await placeOf(name!)).toBe("none");
    expect(heldTemp.has(name!)).toBe(false);
    expect(await runDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });

  it("P4 (design H point 4). a lock during the run's own last removal of its work folder: nothing plain once lockProject has returned", async () => {
    const p = await encrypted();
    let written = false;
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr825-p4.zip",
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        const work = await ctx!.workDir();
        // A copy the adapter makes at the root of the work folder and never removes (as D7).
        await writeFile(join(work, "copy.bin"), `copy ${MARK}`);
        written = true;
        yield { key: "synthetic:p4", files: [] };
      },
    };
    const atRm = gate();
    const letGo = gate();
    let name: string | undefined;
    fsHooks.beforeRm = async (path) => {
      if (!written || name !== undefined || !isRunDir(path)) return;
      name = basename(path);
      atRm.open();
      await letGo.opened;
    };
    const h = await bulk.startBatch(p.id, adapter);
    await atRm.opened;
    expect(await plainFiles()).toEqual(["<private>/batch-<id>/copy.bin"]);
    const locking = repo.lockProject(p.id);
    expect(await plainFiles()).toEqual([]);
    expect(await placeOf(name!)).toBe("held");
    await locking;
    letGo.open();
    await h.done;
    expect(await runDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });

  it("P4b (R928 fix rulings Part 4, F-1). a lock during the run's own last removal: once the run has ended, nothing lies at the path and its name is no longer held", async () => {
    const p = await encrypted();
    let written = false;
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr825-p4b.zip",
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        const work = await ctx!.workDir();
        await writeFile(join(work, "copy.bin"), `copy ${MARK}`);
        written = true;
        yield { key: "synthetic:p4b", files: [] };
      },
    };
    const atRm = gate();
    const letGo = gate();
    let name: string | undefined;
    fsHooks.beforeRm = async (path) => {
      if (!written || name !== undefined || !isRunDir(path)) return;
      name = basename(path);
      atRm.open();
      await letGo.opened;
    };
    const h = await bulk.startBatch(p.id, adapter);
    await atRm.opened;
    // The lock lands while the run's own removal of its work folder is under way: the listener holds the place, and
    // the removal under way then takes the empty file with it.
    await repo.lockProject(p.id);
    letGo.open();
    await h.done;
    expect(await placeOf(name!)).toBe("none");
    expect(heldTemp.has(name!)).toBe(false);
    expect(isStaleWorkDir(name!)).toBe(true);
    expect(await runDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });

  it("P4c (R928 fix rulings Part 4, F-4). a lock during a SUSPENDED run's own last removal: nothing plain once lockProject has returned; after the run's end nothing lies at the path and its name is no longer held", async () => {
    const p = await encrypted();
    const reached = gate();
    const go = gate();
    let written = false;
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr825-p4c.zip",
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        const work = await ctx!.workDir();
        await writeFile(join(work, "copy.bin"), `copy ${MARK}`);
        written = true;
        yield { key: "synthetic:p4c-a", files: [] };
        reached.open();
        await go.opened;
        yield { key: "synthetic:p4c-b", files: [] };
        yield { key: "synthetic:p4c-c", files: [] };
      },
    };
    const atRm = gate();
    const letGo = gate();
    let name: string | undefined;
    fsHooks.beforeRm = async (path) => {
      if (!written || name !== undefined || !isRunDir(path)) return;
      name = basename(path);
      atRm.open();
      await letGo.opened;
    };
    const h = await bulk.startBatch(p.id, adapter);
    await reached.opened;
    const suspended = h.suspend();
    go.open();
    await atRm.opened;
    expect(await plainFiles()).toEqual(["<private>/batch-<id>/copy.bin"]);
    const locking = repo.lockProject(p.id);
    expect(await plainFiles()).toEqual([]);
    await locking;
    letGo.open();
    const r = await suspended;
    expect(r.state).toBe("paused");
    expect(await plainFiles()).toEqual([]);
    expect(await placeOf(name!)).toBe("none");
    expect(heldTemp.has(name!)).toBe(false);
  });

  it("F6 (R928 fix rulings Part 4, F-6 / Q3, a probe kept). a lock between ensureWorkDir's removal and its mkdir: the mkdir fails under the lock's empty file and the batch stops on that error, not on the lock (today's behaviour)", async () => {
    // TODAY'S BEHAVIOUR, pinned on purpose (Ruling R928 fix rulings Part 4, F-6 / Q3 (b)): the real run's ensureWorkDir does
    // not turn a failed mkdir into the lock's reason (the dry scan's C.1.4b does), so the batch stops with the mkdir's own
    // error (EEXIST) and its "stopped" note, not the lock's note. The coordinator lists this with FR-831; when that entry
    // is mended, this test changes with it.
    const p = await encrypted();
    let name: string | undefined;
    let locking: Promise<void> | undefined;
    fsHooks.beforeMkdir = (path) => {
      if (name !== undefined || !isRunDir(path)) return;
      name = basename(path);
      // The lock lands after ensureWorkDir's removal and before its mkdir: the listener writes the empty file there.
      locking = repo.lockProject(p.id);
    };
    let call: unknown;
    const adapter: ImportSourceAdapter = {
      kind: "zip",
      location: "synthetic-fr825-f6.zip",
      async *scan(_signal, ctx): AsyncGenerator<ScanItem> {
        // As the archive adapters: the work folder's refusal ends the scan.
        await ctx!.workDir().catch((e: unknown) => {
          call = e;
          throw e;
        });
        yield { key: "synthetic:f6", files: [] };
      },
    };
    const debug: string[] = [];
    const withDebug = createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle, debug: (n) => void debug.push(n) });
    const h = await withDebug.startBatch(p.id, adapter);
    const r = await h.done;
    await locking;
    expect(name).toMatch(/^batch-/u);
    // The mkdir met the lock's empty file: its own error, not the lock's.
    expect((call as { code?: string }).code).toBe("EEXIST");
    expect((call as object).constructor.name).toBe("Error");
    expect(r.state).toBe("failed");
    expect(r.counts.items).toBe(0);
    // The batch stopped on that error (its "stopped" note), not on the lock (whose note would come with ProjectLockedError).
    const stopped = debug.filter((d) => d.startsWith("bulk import stopped:"));
    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toContain("code=EEXIST");
    expect(stopped[0]).not.toContain("ProjectLockedError");
    // Nothing at the path, the name no longer held; the record could not be saved under the lock.
    expect(await placeOf(name!)).toBe("none");
    expect(heldTemp.has(name!)).toBe(false);
    expect(await plainFiles()).toEqual([]);
    await repo.unlockProject(p.id, "pw");
    const rep = await bulk.batchReport(p.id, h.batchId);
    expect(rep.state).toBe("interrupted");
    expect(rep.notes).toEqual([]);
  });

  it("Q4a (R928 fix rulings Part 4, Q4). a cancel leaves an unpacking in flight and a lock lands during the run's own last removal: after the run's end the place is the empty file, and it is released when the unpacking answers", async () => {
    const p = await encrypted();
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "b.zip"), buildZip([{ name: "notes.pdf", data: await markedPdf() }]));
    // The unpacking of b.zip is held before it writes its first entry (its room check), as FR-825's 5c.
    const inFlight = gate();
    const unpackGo = gate();
    let heldUnpack = false;
    bulkSpaceSeams.freeSpace = async (dir) => {
      if (!heldUnpack && /^batch-(?!dry-)/u.test(basename(dir))) {
        heldUnpack = true;
        inFlight.open();
        await unpackGo.opened;
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const h = await bulk.startBatch(p.id, folderAdapter(src));
    await inFlight.opened;
    const [name] = await runDirs();
    expect(await placeOf(name!)).toBe("folder");
    // The run's own removal of its work folder (cleanup, after the cancel) is held; the lock lands during it.
    const atRm = gate();
    const rmGo = gate();
    let seenRm = false;
    fsHooks.beforeRm = async (path) => {
      if (seenRm || basename(path) !== name || !isRunDir(path)) return;
      seenRm = true;
      atRm.open();
      await rmGo.opened;
    };
    const late: string[] = [];
    let locked = false;
    fsHooks.afterMkdir = (path) => {
      if (locked && path.includes(name!)) late.push(path);
    };
    h.cancel();
    await atRm.opened;
    locked = true;
    await repo.lockProject(p.id);
    rmGo.open();
    await h.done;
    // cleanup() has ended; the unpacking given up has not answered: the place is the empty file, and held.
    expect(heldTemp.has(name!)).toBe(true);
    expect(await placeOf(name!)).toBe("held");
    expect(await plainFiles()).toEqual([]);
    const released = new Promise<string>((res) => (releaseSeam.on = res));
    unpackGo.open();
    expect(basename(await released)).toBe(name);
    expect(late).toEqual([]);
    expect(await placeOf(name!)).toBe("none");
    expect(heldTemp.has(name!)).toBe(false);
    expect(await runDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });
});
