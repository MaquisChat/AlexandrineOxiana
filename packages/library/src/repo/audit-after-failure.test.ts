/**
 * FR-989: a disk that fails twice in a row (the line cannot be made durable, and cannot be taken back either) can leave an
 * audit line that the app was told is not written. The next entry must follow the line that is in the file, whatever the
 * app remembers: before it, the log's end is read again.
 */
import { readFile, rename, rm, truncate as cutFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { verifyChain, type AuditEvent } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PSEUDO_GOV, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { AuditStore, type AuditInput } from "./audit-store.js";
import { LIBRARY_AUDIT_REASONS_FILE, reasonMac } from "./audit-reasons.js";
import { TornFileError } from "./errors.js";
import { appendLibraryAudit, appendLibraryAuditWithReason } from "./library-audit.js";
import { runMutation } from "./mutate.js";
import { projectDataKey } from "./repo.js";
import type { ProjectState, RepoCore } from "./state.js";

/** The failing disk: `of` is part of the path of the file whose next append fails; each fault is used up once. */
const disk = vi.hoisted(() => ({ of: "", fd: -1, cutTo: undefined as number | undefined, fsync: 0, undo: 0, open: 0 }));
const eio = () => Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
vi.mock("node:fs", async (importOriginal) => {
  const m = await importOriginal<typeof import("node:fs")>();
  return {
    ...m,
    openSync: ((...a: Parameters<typeof m.openSync>) => {
      if (disk.open > 0 && a[1] === "a" && String(a[0]).includes(disk.of)) {
        disk.open--;
        throw eio();
      }
      const fd = m.openSync(...a);
      if (disk.of && a[1] === "a" && String(a[0]).includes(disk.of)) disk.fd = fd;
      return fd;
    }) as typeof m.openSync,
    writeSync: ((...a: unknown[]) => {
      const write = m.writeSync as (...x: unknown[]) => number;
      if (a[0] !== disk.fd || disk.cutTo === undefined) return write(...a);
      const n = disk.cutTo;
      disk.cutTo = undefined;
      write(a[0], a[1], a[2], n);
      throw eio();
    }) as typeof m.writeSync,
    fsyncSync: ((fd: number) => {
      if (fd === disk.fd && disk.fsync > 0) {
        disk.fsync--;
        throw eio();
      }
      m.fsyncSync(fd);
    }) as typeof m.fsyncSync,
    closeSync: ((fd: number) => {
      if (fd === disk.fd) disk.fd = -1;
      m.closeSync(fd);
    }) as typeof m.closeSync,
  };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const m = await importOriginal<typeof import("node:fs/promises")>();
  const kept = (path: unknown) => {
    if (!disk.of || disk.undo === 0 || !String(path).includes(disk.of)) return;
    disk.undo--;
    throw eio();
  };
  return {
    ...m,
    rm: (async (...a: Parameters<typeof m.rm>) => (kept(a[0]), m.rm(...a))) as typeof m.rm,
    truncate: (async (...a: Parameters<typeof m.truncate>) => (kept(a[0]), m.truncate(...a))) as typeof m.truncate,
  };
});
const well = () => Object.assign(disk, { of: "", fd: -1, cutTo: undefined, fsync: 0, undo: 0, open: 0 });

let kit: Kit;
const core = () => (kit.repo as unknown as { core: RepoCore }).core;
const at = () => core().clock().toISOString();
const libraryLog = () => join(kit.lib.root, "audit");
const entry = (n: string): AuditInput => ({ at: at(), actor: core().actor, device: core().device, action: "store", details: { n } }) as AuditInput;
const inLibrary = (n: string) => core().serial(() => appendLibraryAudit(core(), entry(n)));
const inProject = (st: ProjectState, n: string) => core().serial(() => core().auditNow(st, { ...entry(n), projectId: st.project.id }));
const notes = (events: Array<AuditEvent | null>) => events.map((e) => (e?.details as { n?: string } | undefined)?.n).filter((n) => n !== undefined);
const verified = async (dir: string) => {
  const events = await AuditStore.read(dir);
  expect(verifyChain(events as AuditEvent[])).toMatchObject({ ok: true, count: events.length });
  return events;
};
/** The line is whole in the file, and the app is told that it was not written. */
async function failsAndStays(of: string, append: () => Promise<unknown>): Promise<void> {
  Object.assign(disk, { of, fsync: 1, undo: 1 });
  await expect(append()).rejects.toThrow("EIO");
  expect([disk.fsync, disk.undo]).toEqual([0, 0]);
  well();
}

beforeEach(async () => {
  well();
  kit = await makeKit("ao-audit-failure-");
});
afterEach(async () => {
  well();
  vi.restoreAllMocks();
  await kit.close();
});

describe("FR-989: an audit line that stayed although its append failed", () => {
  it("the library's log: the next entry follows it, whether it is the log's first line or a later one", async () => {
    await failsAndStays("0001.jsonl", () => inLibrary("a"));
    await inLibrary("b");
    expect(notes(await verified(libraryLog()))).toEqual(["a", "b"]);
    await failsAndStays("0001.jsonl", () => inLibrary("c"));
    await failsAndStays("0001.jsonl", () => inLibrary("d"));
    await inLibrary("e");
    await inLibrary("f");
    expect(notes(await verified(libraryLog()))).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("a sealed reason written next names the entry it belongs to", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true);
    const k = projectDataKey(kit.repo, p.id)!;
    await failsAndStays("0001.jsonl", () => inLibrary("a"));
    const mac = reasonMac(k.key, "why");
    const e = await core().serial(() => appendLibraryAuditWithReason(core(), { ...entry("b"), projectId: p.id, details: { n: "b", reasonMac: mac } }, k, "why"));
    const line = JSON.parse((await readFile(join(kit.lib.root, LIBRARY_AUDIT_REASONS_FILE), "utf8")).trim()) as { seq: number; hash: string };
    expect([line.seq, line.hash]).toEqual([e.seq, e.hash]);
    expect(notes(await verified(libraryLog()))).toEqual(["a", "b"]);
  });

  it("a project's log: the next entry follows it, and the anchor ends at that entry", async () => {
    const p = await makeProject(kit);
    const st = core().state(p.id);
    await failsAndStays(st.audit.dir, () => inProject(st, "a"));
    await inProject(st, "b");
    const events = await verified(st.audit.dir);
    expect(notes(events)).toEqual(["a", "b"]);
    const last = events.at(-1)!;
    expect((await core().anchors.readAll())[core().anchorKey(p.id)]).toMatchObject({ seq: last.seq, hash: last.hash });
  });

  it("a change that is undone afterwards goes back to that line, not to the one before it", async () => {
    const p = await makeProject(kit);
    const st = core().state(p.id);
    await failsAndStays(st.audit.dir, () => inProject(st, "a"));
    const request = { action: "store", store: { identifiable: false, hasLocation: false } } as const;
    await expect(
      runMutation(core(), p.id, request, async () => {
        throw new Error("no");
      }, { op: "test" }),
    ).rejects.toThrow("no");
    await inProject(st, "b");
    expect(notes(await verified(st.audit.dir))).toEqual(["a", "b"]);
  });

  it("what an opening found in an awaited log is not written a second time", async () => {
    const p = await makeProject(kit);
    const st = core().state(p.id);
    await rm(join(st.audit.dir, "0001.jsonl"));
    Object.assign(st, { logAwaited: true, logFinding: { action: "audit.anchor-mismatch", details: { n: "found" } } });
    st.audit.head = null;
    await failsAndStays(st.audit.dir, () => inProject(st, "a"));
    await inProject(st, "b");
    expect(notes(await verified(st.audit.dir))).toEqual(["found", "b"]);
  });

  it("a line that may not be taken back (the lock is lost, or cannot be asked about) is followed too", async () => {
    const s = core().libraryAudit!;
    Object.assign(disk, { of: "0001.jsonl", fsync: 1 });
    await expect(s.append(entry("a"), undefined, async () => false)).rejects.toThrow("EIO");
    Object.assign(disk, { fsync: 1 });
    await expect(s.append(entry("b"), undefined, async () => Promise.reject(new Error("not known")))).rejects.toThrow("not known");
    well();
    await inLibrary("c");
    expect(notes(await verified(libraryLog()))).toEqual(["a", "b", "c"]);
  });

  it("a line that could be taken back is not there, and the next entry has its number", async () => {
    await inLibrary("a");
    Object.assign(disk, { of: "0001.jsonl", fsync: 1 });
    await expect(inLibrary("b")).rejects.toThrow("EIO");
    well();
    expect((await inLibrary("c")).seq).toBe(2);
    expect(notes(await verified(libraryLog()))).toEqual(["a", "c"]);
  });

  it("the log's first line: taken back, or left as an empty file, the next entry is number 1", async () => {
    Object.assign(disk, { of: "0001.jsonl", fsync: 1 });
    await expect(inLibrary("a")).rejects.toThrow("EIO");
    Object.assign(disk, { cutTo: 0, undo: 1 });
    await expect(inLibrary("b")).rejects.toThrow("EIO");
    expect([disk.fsync, disk.undo, disk.cutTo]).toEqual([0, 0, undefined]);
    well();
    expect(await readFile(join(libraryLog(), "0001.jsonl"), "utf8")).toBe("");
    expect((await inLibrary("c")).seq).toBe(1);
    expect(notes(await verified(libraryLog()))).toEqual(["c"]);
  });

  it("a log that was damaged before goes on as before once the failed line is taken back or was never begun", async () => {
    const p = await makeProject(kit);
    const st = core().state(p.id);
    const library = join(libraryLog(), "0001.jsonl");
    const project = join(st.audit.dir, "0001.jsonl");
    for (const [file, append] of [[library, inLibrary], [project, (n: string) => inProject(st, n)]] as const) {
      await append("a");
      await append("b");
      await writeFile(file, (await readFile(file, "utf8")).replace('"n":"a"', '"n":"z"'));
      for (const fault of [{ fsync: 1 }, { cutTo: 40 }, { open: 1 }]) {
        const before = await readFile(file, "utf8");
        Object.assign(disk, { of: file, ...fault });
        await expect(append("lost")).rejects.toThrow("EIO");
        well();
        expect(await readFile(file, "utf8")).toBe(before);
      }
      await append("c");
      expect(notes(await AuditStore.read(join(file, "..")))).toEqual(["z", "b", "c"]);
    }
  });
});

describe("FR-989: what cannot be known is refused, never guessed", () => {
  const file = () => join(libraryLog(), "0001.jsonl");
  const refused = async (told: RegExp | typeof TornFileError) => {
    const before = await readFile(file(), "utf8").catch(() => null);
    for (let i = 0; i < 2; i++) await expect(inLibrary("next")).rejects.toThrow(told as RegExp);
    expect(await readFile(file(), "utf8").catch(() => null)).toBe(before);
  };
  const DAMAGED = /^A library record is damaged; see the library's integrity warnings\.$/;

  it("a line cut off in the middle that stayed refuses every further entry", async () => {
    await inLibrary("a");
    Object.assign(disk, { of: "0001.jsonl", cutTo: 40, undo: 1 });
    await expect(inLibrary("b")).rejects.toThrow("EIO");
    well();
    expect((await readFile(file(), "utf8")).endsWith("\n")).toBe(false);
    await refused(TornFileError);
  });

  it("a log that does not verify any more is refused", async () => {
    await inLibrary("a");
    await failsAndStays("0001.jsonl", () => inLibrary("b"));
    await writeFile(file(), (await readFile(file(), "utf8")).replace('"n":"a"', '"n":"z"'));
    await refused(DAMAGED);
  });

  it("a log that is shorter than the app knows it to be, or gone, is refused until it is back", async () => {
    await inLibrary("a");
    const one = (await readFile(file(), "utf8")).length;
    await inLibrary("b");
    await failsAndStays("0001.jsonl", () => inLibrary("c"));
    const whole = await readFile(file(), "utf8");
    await cutFile(file(), one);
    await refused(DAMAGED);
    await rename(file(), `${file()}.away`);
    await refused(DAMAGED);
    await writeFile(file(), whole);
    await inLibrary("d");
    expect(notes(await verified(libraryLog()))).toEqual(["a", "b", "c", "d"]);
  });
});

it("FR-989: the log is read again once after a failed append whose line may have stayed, and not when nothing failed, nothing was begun or the line was taken back", async () => {
  await inLibrary("a");
  const load = vi.spyOn(AuditStore, "load");
  await inLibrary("b");
  const s = core().libraryAudit!;
  await expect(s.append(entry("x"), async () => Promise.reject(new Error("stopped before the line")))).rejects.toThrow("stopped before the line");
  Object.assign(disk, { of: "0001.jsonl", fsync: 1 });
  await expect(inLibrary("y")).rejects.toThrow("EIO");
  well();
  await inLibrary("c");
  expect(load).not.toHaveBeenCalled();
  await failsAndStays("0001.jsonl", () => inLibrary("d"));
  await inLibrary("e");
  await inLibrary("f");
  expect(load).toHaveBeenCalledTimes(1);
  expect(notes(await verified(libraryLog()))).toEqual(["a", "b", "c", "d", "e", "f"]);
});
