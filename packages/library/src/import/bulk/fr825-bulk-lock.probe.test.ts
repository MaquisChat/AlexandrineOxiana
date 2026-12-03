/**
 * FR-825 probe (no product change), Bulk Import's lock case (FR-824 P7): a ZIP imported into an ENCRYPTED project is
 * unpacked in the clear into `<library>/.tmp/batch-<id>/`. The run is held at its first store of an item (the archive
 * is unpacked by then); the project is locked; every file under the library's folder is read when the lock has
 * answered, and again once the run has ended. These tests state what IS today; where something of the locked project
 * is still readable on disk after the lock has answered (R30, R50), the assertion carries `FR-825: this is the fault`.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { createBulkImport, zipAdapter, type BulkImport } from "./index.js";

/** Test seam: awaited once before the run's next store of items (the archive is unpacked by then). */
const storeSeam: { before?: () => Promise<void> } = {};
vi.mock("../../repo/repo.js", async (orig) => {
  const real = await orig<typeof import("../../repo/repo.js")>();
  const held = <F extends (...a: never[]) => Promise<unknown>>(fn: F) =>
    (async (...a: Parameters<F>) => {
      const hook = storeSeam.before;
      storeSeam.before = undefined;
      await hook?.();
      return fn(...a);
    }) as unknown as F;
  return { ...real, createSourceRefusing: held(real.createSourceRefusing), createSourcesRefusing: held(real.createSourcesRefusing) };
});

const FAST = 2 ** 10;
const MARK = "FR825-archive-entry-Rk5Nw1";
const ENC_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let agent: MockAgent;
let bulk: BulkImport;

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

/** Every file under the library's folder holding the archive entry's bytes in the clear. */
async function plainFiles(): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(lib.root)) {
    try {
      if ((await readFile(join(lib.root, rel))).includes(MARK)) found.push(rel.replace(UUID, "<id>"));
    } catch {
      // gone since the walk
    }
  }
  return found.sort();
}
const batchDirs = async () => (await readdir(join(lib.root, ".tmp")).catch(() => [] as string[])).filter((n) => n.startsWith("batch-"));

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr825-bulk-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  agent = new MockAgent();
  agent.disableNetConnect();
  bulk = createBulkImport({ repo, http: new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
});
afterEach(async () => {
  storeSeam.before = undefined;
  await agent.close();
  handle.close();
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});
afterAll(async () => {
  await shutdownExtractors();
});

describe("FR-825 probe, Bulk Import: a lock during a run that has unpacked an archive", () => {
  it("5. the unpacked entry lies plain in .tmp/batch-<id>/ when the lock has answered; the folder goes only when the run itself ends", async () => {
    const { project: p } = await repo.createProject({ name: "Enc", governanceYaml: ENC_GOV, encryption: { enabled: true, passphrase: "pw" } });
    const src = join(tmp, "src");
    await mkdir(src, { recursive: true });
    const pdf = Buffer.concat([await buildPdf({ title: "Field notes", lines: ["page"] }), Buffer.from(`\n% ${MARK}\n`)]);
    await writeFile(join(src, "x.zip"), buildZip([{ name: "notes.pdf", data: pdf }]));

    let reached!: () => void;
    const atStore = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    storeSeam.before = async () => {
      reached();
      await held;
    };
    const h = await bulk.startBatch(p.id, zipAdapter(join(src, "x.zip")));
    let ended = false;
    const done = h.done.finally(() => {
      ended = true;
    });
    await atStore;
    expect(await batchDirs()).toHaveLength(1);
    const during = await plainFiles();
    expect(during).toEqual([".tmp/batch-<id>/zip-1/notes.pdf"]);

    await repo.lockProject(p.id);
    expect(repo.isUnlocked(p.id)).toBe(false);
    // FR-825: this is the fault — the lock has answered and the archive's entry lies plain in the batch's work folder.
    expect(await plainFiles()).toEqual(during);
    expect(await batchDirs()).toHaveLength(1);
    expect(ended).toBe(false);

    release();
    const r = await done;
    expect(r.state).toBe("failed"); // the lock's path: ProjectLockedError, no item's failure
    expect(r.counts.failed).toBe(0);
    expect(await batchDirs()).toEqual([]);
    expect(await plainFiles()).toEqual([]);
  });
});
