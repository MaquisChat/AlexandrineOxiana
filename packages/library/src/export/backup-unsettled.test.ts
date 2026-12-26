/**
 * FR-1142: what an interrupted backup leaves is never forgotten: while the disk does not let it be settled, a destruction
 * does not say that everything is gone; and an archive that was cut off never gets a backup's name.
 */
import fsp, { link, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@ao/core";
import { destroyRaw, destroyRawHeld } from "../retention.js";
import { SimulatedCrash, seams } from "../repo/testing.js";
import { BACKUPS_MANIFEST, BACKUPS_STATE, BackupDiscardedError, backupFailure, backupProject, backupSeams, listBackups, unresolvedBackupsOf } from "./backup.js";
import { OPEN_GOV, PSEUDO_GOV, addSource, makeKit, makeProject, scratchFile, type Kit } from "./test-kit.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-backup-uns-");
});
afterEach(async () => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  seams.failAuditAppendFor = undefined;
  for (const k of Object.keys(backupSeams)) delete (backupSeams as Record<string, unknown>)[k];
  await kit.close();
});

const B = () => join(kit.lib.root, "Backups");
const stateFile = () => join(B(), BACKUPS_STATE);
const listFile = () => join(B(), BACKUPS_MANIFEST);
const files = async () => (await readdir(B())).filter((n) => n.startsWith("Sure - backup - modified ")).sort();
const pending = async () => Object.values((JSON.parse(await readFile(stateFile(), "utf8")) as { pending: Record<string, { tmp?: string; file?: string }> }).pending);
const logOf = (p: Project) => join(kit.lib.root, ...p.folder.split("/"), "audit", "0001.jsonl");
const clock = (time: string) => void (kit.clock.now = new Date(`2026-11-10T${time}:00.000Z`));
const recording = async (p: Project) => (await addSource(kit, p, { title: "R", files: [{ path: await scratchFile(kit, "i.mp3", "RAW interview"), role: "original", handling: "copy" }] })).assets[0]!.id;

const containing = (d: { certificate: Record<string, unknown> }) => (d.certificate.backups as { containing: string[] }).containing;

/** From now on the disk does not answer a look at a path that `on` names (at most `times`). */
function noAnswer(on: (path: string) => boolean, times = Infinity): () => void {
  const real = fsp.stat;
  const spy = vi.spyOn(fsp, "stat").mockImplementation((async (path: string, ...rest: []) => {
    if (on(String(path)) && times-- > 0) throw Object.assign(new Error("EIO: injected"), { code: "EIO", syscall: "stat" });
    return real(path, ...rest);
  }) as never);
  syncBuiltinESMExports();
  return () => {
    spy.mockRestore();
    syncBuiltinESMExports();
  };
}

/** A project with a recording and two backups, and what the record, the list and the log were while the second was made. */
async function twoBackups(sealed = false) {
  const p = await makeProject(kit, sealed ? PSEUDO_GOV : OPEN_GOV, sealed, "Sure");
  await backupProject(kit.repo, p.id);
  const raw = await recording(p);
  const list = await readFile(listFile(), "utf8");
  const logBefore = await readFile(logOf(p), "utf8");
  clock("10:30");
  let [writing, whole, logBegun] = ["", "", ""];
  backupSeams.zipChunk = async () => void (writing ||= await readFile(stateFile(), "utf8"));
  backupSeams.beforeCommit = async () => {
    whole = await readFile(stateFile(), "utf8");
    logBegun = await readFile(logOf(p), "utf8");
  };
  const { path } = await backupProject(kit.repo, p.id, { prune: false });
  delete backupSeams.zipChunk;
  delete backupSeams.beforeCommit;
  const tmp = join(B(), Object.values((JSON.parse(whole) as { pending: Record<string, { tmp: string }> }).pending)[0]!.tmp);
  return { p, raw, path, name: path.slice(B().length + 1), tmp, bytes: await readFile(path), list, writing, whole, logBefore, logBegun };
}

/** A finished backup that a crash left with its temporary name only, beside an older one; and the recording it holds. */
async function onlyTemporary() {
  const p = await makeProject(kit, OPEN_GOV, false, "Sure");
  const raw = await recording(p);
  await backupProject(kit.repo, p.id);
  clock("10:30");
  backupSeams.crashAt = "after-commit";
  await expect(backupProject(kit.repo, p.id, { prune: false })).rejects.toBeInstanceOf(SimulatedCrash);
  delete backupSeams.crashAt;
  const tmp = (await files()).find((n) => n.includes(".tmp-"))!;
  const name = tmp.replace(/\.tmp-.*$/u, "");
  await rm(join(B(), name));
  return { p, raw, tmp, name };
}

describe("FR-1142: a destruction and an archive that cannot be settled", () => {
  it("the disk does not answer for it: the destruction stops before it changes anything, and names and removes it the next time", async () => {
    const x = await onlyTemporary();
    const answers = noAnswer((path) => path === join(B(), x.tmp));
    await expect(destroyRaw(kit.repo, x.p.id, [x.raw], "tester")).rejects.toThrow();
    answers();
    expect((await kit.repo.getSource(x.p.id, kit.repo.listSourceIds(x.p.id)[0]!)).assets[0]!.status).not.toBe("destroyed");
    const done = await destroyRaw(kit.repo, x.p.id, [x.raw], "tester");
    expect(done.status).toBe("deleted");
    expect(containing(done)).toContain(`Backups/${x.name}`);
    expect(await files()).not.toContain(x.tmp);
    expect(await files()).not.toContain(x.name);
  });

  it("another entry in the folder cannot be looked at: the interrupted backup is listed all the same, and a destruction names it", async () => {
    const x = await onlyTemporary();
    const loop = "Aaa - backup - modified 2026-01-01 0101.zip";
    await symlink(loop, join(B(), loop));
    expect((await listBackups(await kit.reopen(), x.p.id)).map((b) => b.file)).toContain(x.name);
    expect(containing(await destroyRaw(kit.repo, x.p.id, [x.raw], "tester"))).toContain(`Backups/${x.name}`);
    expect(await files()).not.toContain(x.tmp);
  });

  it.each(["name", "temporary name"])("a backup refused because raw data was destroyed meanwhile: the look at its %s fails while it is taken back; it goes at the next opening", async (which) => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    const raw = await recording(p);
    let answers = () => {};
    backupSeams.beforeCommit = async (hold) => {
      delete backupSeams.beforeCommit;
      await destroyRawHeld(kit.repo, hold, p.id, [raw], "tester");
      answers = noAnswer((path) => path.startsWith(join(B(), "Sure - ")) && path.includes(".tmp-") === (which !== "name"));
    };
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(BackupDiscardedError);
    answers();
    expect(await pending()).toHaveLength(1); // what could not go is on record
    await kit.reopen();
    expect(await files()).toEqual([]);
    expect(await pending()).toEqual([]);
  });

  it("a backup that no list names, and that is recorded as another project's: it is not this one's, although a log names it", async () => {
    const x = await twoBackups();
    await writeFile(listFile(), x.list);
    const state = JSON.parse(await readFile(stateFile(), "utf8")) as { owners: Record<string, string> };
    expect(state.owners[x.name]).toBe(x.p.id);
    expect(await unresolvedBackupsOf(kit.repo, x.p.id)).toEqual([x.name]);
    await writeFile(stateFile(), JSON.stringify({ ...state, owners: { ...state.owners, [x.name]: "another" } }));
    expect(await unresolvedBackupsOf(kit.repo, x.p.id)).toEqual([]);
  });

  it("the look at a file that a list without its project names fails: the destruction does not pass it over", async () => {
    const x = await twoBackups();
    await writeFile(listFile(), JSON.stringify({ formatVersion: 1, backups: [], unresolved: [x.name] }));
    const answers = noAnswer((path) => path === x.path);
    await expect(unresolvedBackupsOf(kit.repo, x.p.id)).rejects.toThrow("EIO");
    answers();
  });
});

describe("FR-1142: an older log, record and list beside an archive", () => {
  it.each(["comes later", "never comes"])("an archive that was cut off never gets a backup's name; the log that knows it %s", async (log) => {
    const x = await twoBackups();
    await rm(x.path);
    await writeFile(x.tmp, x.bytes.subarray(0, x.bytes.length - 400));
    await writeFile(stateFile(), x.writing);
    await writeFile(listFile(), x.list);
    await writeFile(logOf(x.p), x.logBefore);
    await kit.reopen();
    if (log === "comes later") {
      await writeFile(logOf(x.p), x.logBegun);
      await kit.reopen();
    }
    expect(await files()).toHaveLength(1);
    expect(await pending()).toEqual([]);
    clock("12:00");
    expect((await destroyRaw(kit.repo, x.p.id, [x.raw], "tester")).status).not.toBe("unknown-pending");
  });

  it.each([
    ["the log ends before it was finished", "whole"],
    ["the log ends before it was finished", "writing"],
    ["one old line of the log cannot be read, and the log does not know it", "whole"],
    ["one old line of the log cannot be read, and the log does not know it", "writing"],
  ] as const)("a finished backup under its own name stays: %s (record: %s)", async (which, record) => {
    const x = await twoBackups();
    await writeFile(stateFile(), x[record]);
    await writeFile(listFile(), x.list);
    const lines = x.logBefore.split("\n");
    await writeFile(logOf(x.p), which.startsWith("the log") ? x.logBegun : [lines[0], "{ damaged", ...lines.slice(2)].join("\n"));
    const again = await kit.reopen();
    expect(await readFile(x.path)).toEqual(x.bytes);
    expect(await pending()).toMatchObject([{ file: x.name }]);
    expect(await unresolvedBackupsOf(again, x.p.id)).toEqual([x.name]);
    expect(await backupFailure(again, x.p.id)).toBeUndefined();
  });

  it("one old line of the log cannot be read, and the log does not know it: with only its temporary name it is given its name and stays", async () => {
    const x = await twoBackups();
    await rename(x.path, x.tmp);
    await writeFile(stateFile(), x.whole);
    await writeFile(listFile(), x.list);
    const lines = x.logBefore.split("\n");
    await writeFile(logOf(x.p), [lines[0], "{ damaged", ...lines.slice(2)].join("\n"));
    await kit.reopen();
    expect(await readFile(x.path)).toEqual(x.bytes);
  });

  it("a backup refused at its commit, where its file has its own name alone: it goes, as the log says", async () => {
    const x = await twoBackups();
    await writeFile(stateFile(), x.whole);
    await writeFile(listFile(), x.list);
    const id = Object.keys((JSON.parse(x.whole) as { pending: object }).pending)[0]!;
    const last = JSON.parse(x.logBegun.trimEnd().split("\n").at(-1)!) as object;
    await writeFile(logOf(x.p), `${x.logBegun}${JSON.stringify({ ...last, action: "backup.discarded", details: { op: "backup.create", backupId: id, file: x.name, at: "commit" } })}\n`);
    await kit.reopen();
    expect(await files()).not.toContain(x.name);
    expect(await pending()).toEqual([]);
  });

  it("an unfinished archive that has a second name elsewhere loses only its own: the bytes there are not overwritten", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    backupSeams.crashAt = "after-zip";
    await expect(backupProject(kit.repo, p.id)).rejects.toBeInstanceOf(SimulatedCrash);
    delete backupSeams.crashAt;
    const elsewhere = join(kit.tmp, "second name");
    await link(join(B(), (await files())[0]!), elsewhere);
    const bytes = await readFile(elsewhere);
    await kit.reopen();
    expect(await files()).toEqual([]);
    expect((await readFile(elsewhere)).equals(bytes)).toBe(true);
  });

  it.each(["loops", "is never answered for by the disk"])("an entry of nobody's or of another project that %s, in a list made anew: it stops no destruction of this one", async (how) => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    const other = await makeProject(kit, OPEN_GOV, false, "Other");
    const raw = await recording(p);
    await backupProject(kit.repo, p.id);
    const theirs = (await backupProject(kit.repo, other.id)).path;
    const loop = "Zzz - backup - modified 2026-01-01 0101.zip";
    if (how === "loops") await symlink(loop, join(B(), loop));
    else {
      await writeFile(theirs, "damaged");
      noAnswer((path) => path === theirs);
    }
    await rm(listFile());
    await kit.reopen();
    await listBackups(kit.repo, p.id);
    expect((JSON.parse(await readFile(listFile(), "utf8")) as { unresolved: string[] }).unresolved).toHaveLength(1);
    expect((await destroyRaw(kit.repo, p.id, [raw], "tester")).status).toBe("deleted");
  });

  it.each(["gone", "another file"])("the list names a backup whose file is %s, and its temporary file was cut off: that is removed, and stops no destruction", async (how) => {
    const x = await twoBackups();
    if (how === "gone") await rm(x.path);
    else await writeFile(x.path, "other");
    await writeFile(x.tmp, x.bytes.subarray(0, x.bytes.length - 400));
    await writeFile(stateFile(), x.whole);
    await kit.reopen();
    expect(await files()).not.toContain(x.tmp.slice(B().length + 1));
    expect((await destroyRaw(kit.repo, x.p.id, [x.raw], "tester")).status).toBe(how === "gone" ? "none" : "deleted"); // the older backup is from before the recording
  });

  it("the list names a sealed backup whose file is gone, and its temporary file has its full length and is damaged: it may be all that is left, and stays", async () => {
    const x = await twoBackups(true);
    await rm(x.path);
    const damaged = Buffer.from(x.bytes);
    damaged.fill(0, damaged.length - 120, damaged.length - 100);
    await writeFile(x.tmp, damaged);
    await writeFile(stateFile(), x.whole);
    await kit.reopen();
    await listBackups(kit.repo, x.p.id);
    expect(await readFile(x.tmp)).toEqual(damaged);
    expect(await pending()).toHaveLength(1);
  });

  it("a sealed file of the project that the disk does not give, and that nothing but its name tells: a destruction does not pass it over", async () => {
    const x = await twoBackups(true);
    const state = JSON.parse(await readFile(stateFile(), "utf8")) as { owners: Record<string, string> };
    delete state.owners[x.name];
    await writeFile(stateFile(), JSON.stringify(state));
    await writeFile(listFile(), JSON.stringify({ formatVersion: 1, backups: [], unresolved: [x.name] }));
    const real = fsp.open;
    vi.spyOn(fsp, "open").mockImplementation((async (path: string, ...rest: []) => {
      if (String(path) === x.path) throw Object.assign(new Error("EIO: injected"), { code: "EIO", syscall: "open" });
      return real(path, ...rest);
    }) as never);
    syncBuiltinESMExports();
    expect(await unresolvedBackupsOf(kit.repo, x.p.id)).toContain(x.name);
  });

  it("a destruction that cannot go on for an interrupted backup names its file", async () => {
    const x = await twoBackups();
    await rm(x.path);
    // Whole, and not the listed one.
    const another = await readFile(join(B(), (await files())[0]!));
    await writeFile(x.tmp, another);
    await writeFile(stateFile(), x.whole);
    await kit.reopen();
    await expect(destroyRaw(kit.repo, x.p.id, [x.raw], "tester")).rejects.toThrow(x.tmp.slice(B().length + 1));
    expect(await readFile(x.tmp)).toEqual(another);
  });

  it.each(["after-zip", "before-commit"] as const)("a drive without hard links: what a crash (%s) leaves of an unfinished backup goes at the next opening", async (point) => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    await backupProject(kit.repo, p.id);
    const before = await files();
    vi.spyOn(fsp, "link").mockRejectedValue(Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP", syscall: "link" }));
    syncBuiltinESMExports();
    clock("10:30");
    backupSeams.crashAt = point;
    await expect(backupProject(kit.repo, p.id, { prune: false })).rejects.toBeInstanceOf(SimulatedCrash);
    delete backupSeams.crashAt;
    await kit.reopen();
    expect(await files()).toEqual(before);
    expect(await pending()).toEqual([]);
  });

  it.each([1, 2, 3, 4, 5])("a finished backup beside an older record, list and log: %s looks at it that the disk does not answer remove nothing", async (times) => {
    const x = await twoBackups();
    await writeFile(stateFile(), x.whole);
    await writeFile(listFile(), x.list);
    await writeFile(logOf(x.p), x.logBegun);
    const answers = noAnswer((path) => path === x.path, times);
    await kit.reopen();
    await listBackups(kit.repo, x.p.id).catch(() => {});
    answers();
    await kit.reopen();
    expect(await readFile(x.path)).toEqual(x.bytes);
  });

  it("another caller is settling an interrupted backup: a destruction waits for it, and names and removes it", async () => {
    const x = await twoBackups();
    await rename(x.path, x.tmp); // finished by the log
    await writeFile(stateFile(), x.whole);
    await writeFile(listFile(), x.list);
    const real = fsp.link;
    let [go, came] = [() => {}, () => {}];
    const gate = new Promise<void>((r) => (go = r));
    const reached = new Promise<void>((r) => (came = r));
    let named = 0;
    vi.spyOn(fsp, "link").mockImplementation(async (a, b) => {
      if (String(a) === x.tmp) {
        named++;
        came();
        await gate;
      }
      return real(a, b);
    });
    syncBuiltinESMExports();
    const listing = listBackups(kit.repo, x.p.id);
    await reached;
    const destruction = destroyRaw(kit.repo, x.p.id, [x.raw], "tester");
    const early = await Promise.race([destruction, new Promise((r) => setTimeout(() => r("waits"), 500))]);
    go();
    await listing;
    expect(early).toBe("waits");
    expect(named).toBe(1); // settled once, not by both
    expect(containing(await destruction)).toContain(`Backups/${x.name}`);
    expect(await files()).not.toContain(x.name);
  });

  it("the audit entry could not be written and the archive could not be taken back: it goes at the next opening", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Sure");
    let answers = () => {};
    backupSeams.beforeCommit = async () => {
      delete backupSeams.beforeCommit;
      answers = noAnswer((path) => path.startsWith(join(B(), "Sure - ")) && !path.includes(".tmp-"));
      seams.failAuditAppendFor = p.id;
    };
    await expect(backupProject(kit.repo, p.id)).rejects.toThrow();
    seams.failAuditAppendFor = undefined;
    answers();
    expect(await pending()).toHaveLength(1);
    await kit.reopen();
    expect(await files()).toEqual([]);
    expect(await pending()).toEqual([]);
  });
});
