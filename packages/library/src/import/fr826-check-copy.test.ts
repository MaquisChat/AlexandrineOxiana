/**
 * FR-826 (1), FR-1014 (1), decision 38 (b) task 4: the place in a finished viewing copy is checked on the helper's own
 * file, before it is sealed. No second readable copy is written for the check, a lock or a destruction in the middle of it
 * leaves nothing readable, and a copy with a wrong place is still refused.
 *
 * The helper is an in-process stand-in; the check itself is held or answered by the test (its rule has its own tests:
 * attach.test.ts, device.test.ts). Each test has a temporary place of its own.
 */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newId, type Asset, type Project, type SourceFile } from "@ao/core";
import { PASS, addSource, makeKit, makeProject, plainOf, scratchFile, type Kit } from "../export/test-kit.js";
import { editPendingProxies } from "../repo/repo.js";
import { destroyRaw } from "../retention.js";
import { ownTempPlace, readable, type OwnTempPlace } from "../working-copies-testing.js";
import { LOCK_CANCEL_BOUND_MS, WorkerClient, type WorkerJob } from "../worker-client.js";
import { stubWorker } from "../worker-testing.js";
import { ProxyQueue } from "./proxies.js";

const looks = vi.hoisted(() => ({
  /** Stands in for the check of a copy's place. */
  check: undefined as undefined | ((path: string) => Promise<{ ok: true } | { ok: false; reason: string }>),
}));
vi.mock("../extract/exif.js", async (orig) => {
  const real = await orig<typeof import("../extract/exif.js")>();
  return { ...real, checkProxyLocation: (path: string, mode: Parameters<typeof real.checkProxyLocation>[1]) => (looks.check ? looks.check(path) : real.checkProxyLocation(path, mode)) };
});

const IN_MARK = "FR826-picture-bytes-Tn4Wq7";
const OUT_MARK = "FR826-viewing-copy-Hd9Kc2";
const MARKS = [IN_MARK, OUT_MARK];
const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
sharing:
  locationMetadata: strip
`;

let kit: Kit;
let temp: OwnTempPlace;
const closers: Array<() => Promise<void> | void> = [];

beforeEach(async () => {
  kit = await makeKit("ao-fr826-");
  temp = ownTempPlace(kit.tmp);
});
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  looks.check = undefined;
  temp.restore();
  await kit.close();
});

const inLibrary = () => readable(kit.lib.root, MARKS);
const inPrivate = () => readable(temp.dir, MARKS);
const work = async () => (await Promise.all([join(kit.lib.root, ".tmp"), temp.copies()].map((d) => readdir(d).catch(() => [] as string[])))).flat().filter((n) => n.startsWith("worker-"));

async function photo(encrypted: boolean): Promise<{ p: Project; sf: SourceFile; original: Asset }> {
  const p = await makeProject(kit, GOV, encrypted);
  const sf = await addSource(kit, p, { type: "image", title: "Photo", identifiable: true, files: [{ path: await scratchFile(kit, "photo.jpg", `RAW ${IN_MARK}`), role: "original", handling: "copy" }] });
  const original = sf.assets[0]!;
  await editPendingProxies(kit.repo, p.id, sf.source.id, () => [{ id: newId(), type: "image.proxy", assetId: original.id, location: "strip", queuedAt: "2026-11-10T09:30:00.000Z" }]);
  return { p, sf, original };
}
async function client(): Promise<WorkerClient> {
  const worker = await stubWorker(
    async (job) => {
      await mkdir(dirname(job.body.output), { recursive: true });
      await writeFile(job.body.output, `jpeg ${OUT_MARK}`);
      return { status: "done", result: { output: job.body.output, meta: {} } };
    },
    { closers },
  );
  const c = new WorkerClient({ repo: kit.repo, worker, pollMs: 5 });
  closers.push(() => c.close());
  return c;
}
function queue(worker: WorkerClient): ProxyQueue {
  const q = new ProxyQueue({ repo: kit.repo, worker, attempts: 1 });
  closers.push(() => q.dispose());
  return q;
}
const copies = async (p: Project, sf: SourceFile) => (await kit.repo.getSource(p.id, sf.source.id)).assets.filter((a) => a.role === "derived");

/** Holds the check; `reached` resolves with the file it was given. */
function heldCheck() {
  let go!: () => void;
  const goes = new Promise<void>((r) => (go = r));
  closers.push(go);
  const reached = new Promise<string>((r) => {
    looks.check = async (path) => {
      r(path);
      await goes;
      return { ok: true };
    };
  });
  return { go, reached };
}

describe("FR-826 (1): the check of a viewing copy's place writes no second copy", () => {
  it("an encrypted project: while the check runs, the library holds no readable byte of the picture or of its viewing copy; the check reads the helper's own file, and the copy is stored sealed", async () => {
    const { p, sf } = await photo(true);
    const check = heldCheck();
    const q = queue(await client());
    const result = q.resumePending(p.id);
    const path = await check.reached;
    expect(await inLibrary()).toEqual([]);
    expect(await readFile(path, "utf8")).toBe(`jpeg ${OUT_MARK}`);
    expect(path.startsWith(`${temp.copies()}/worker-`)).toBe(true);
    expect(await inPrivate()).toHaveLength(2); // the picture the helper read, and its result: no third
    check.go();
    expect((await result).map((r) => r.ok)).toEqual([true]);
    const [stored] = await copies(p, sf);
    expect(stored!.encrypted).toBe(true);
    expect((await plainOf(kit, p, stored!.path)).toString("utf8")).toBe(`jpeg ${OUT_MARK}`);
    expect([await inLibrary(), await inPrivate(), await work()]).toEqual([[], [], []]);
  });

  it("a lock in the middle of the check: when it has answered nothing readable is left in either place; the item ends without waiting for the check, and is made after the unlock", async () => {
    const { p, sf } = await photo(true);
    const check = heldCheck();
    const q = queue(await client());
    const result = q.resumePending(p.id);
    await check.reached;
    await kit.repo.lockProject(p.id);
    expect([await inLibrary(), await inPrivate()]).toEqual([[], []]);
    // The check is still held.
    const late = new Promise<string>((r) => setTimeout(() => r("still waiting"), LOCK_CANCEL_BOUND_MS + 3_000));
    expect(await Promise.race([result, late])).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
    check.go();
    expect(await work()).toEqual([]);
    await kit.repo.unlockProject(p.id, PASS);
    expect(await copies(p, sf)).toEqual([]);
    looks.check = async () => ({ ok: true });
    expect((await q.resumePending(p.id)).map((r) => r.ok)).toEqual([true]);
    expect(await copies(p, sf)).toHaveLength(1);
  });

  for (const encrypted of [true, false])
    it(`the picture is destroyed in the middle of the check (${encrypted ? "encrypted" : "not encrypted"}): nothing of it or of its viewing copy is left in either place, and nothing is stored`, async () => {
      const { p, sf, original } = await photo(encrypted);
      const check = heldCheck();
      const q = queue(await client());
      const result = q.resumePending(p.id);
      await check.reached;
      kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
      await destroyRaw(kit.repo, p.id, [original.id], "tester");
      expect([await inLibrary(), await inPrivate()]).toEqual([[], []]);
      check.go();
      expect(await result).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
      expect(await copies(p, sf)).toEqual([]);
      expect(await work()).toEqual([]);
    });

  for (const encrypted of [true, false])
    it(`a copy with a wrong place (${encrypted ? "encrypted" : "not encrypted"}) is refused as before and not stored`, async () => {
      const { p, sf } = await photo(encrypted);
      looks.check = async () => ({ ok: false, reason: "the copy still has location tags" });
      const q = queue(await client());
      expect(await q.resumePending(p.id)).toEqual([expect.objectContaining({ ok: false, code: "LOCATION_MISMATCH" })]);
      expect(await copies(p, sf)).toEqual([]);
      expect((await kit.repo.getSource(p.id, sf.source.id)).pendingProxies?.[0]?.failed?.code).toBe("LOCATION_MISMATCH");
      expect([await inPrivate(), await work()]).toEqual([[], []]);
    });

  it("a copy that nobody looked at is not stored", async () => {
    const { p, sf } = await photo(true);
    looks.check = async () => ({ ok: true });
    const c = await client();
    const unseen = Object.create(c) as WorkerClient;
    unseen.submit = (projectId, { check: _check, ...job }: WorkerJob) => c.submit(projectId, job);
    expect((await queue(unseen).resumePending(p.id)).map((r) => r.ok)).toEqual([false]);
    expect(await copies(p, sf)).toEqual([]);
  });

  it("a project that is not encrypted works where it did: the check reads the copy in the library's work folder, no private folder is made, and the copy is stored", async () => {
    const { p, sf } = await photo(false);
    const check = heldCheck();
    const q = queue(await client());
    const result = q.resumePending(p.id);
    expect((await check.reached).startsWith(join(kit.lib.root, ".tmp", "worker-"))).toBe(true);
    expect(await readdir(temp.dir)).toEqual([]);
    check.go();
    expect((await result).map((r) => r.ok)).toEqual([true]);
    expect(await copies(p, sf)).toHaveLength(1);
    expect(await work()).toEqual([]);
  });
});
