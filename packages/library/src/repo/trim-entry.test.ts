/**
 * FR-1137: a cut-off last line (R28) is removed at a writable opening, and its audit entry follows directly after its own
 * cut. A crash of the opening at any of its writes loses at most the entry of the one line it was between; every line not
 * yet reached is still there, and the next opening removes and records it.
 */
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { verifyChain, type AuditEvent, type Project } from "@ao/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAST, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { openLibrary, type Library } from "../library.js";
import { RecoveryPendingError } from "./errors.js";
import type { Repo } from "./repo.js";
import { SimulatedCrash, openTestRepo, seams } from "./testing.js";

/** Called before each durable cut and append of the library (this file only); it may throw, as a crash or a disk error would. */
const io = vi.hoisted(() => ({ before: undefined as undefined | ((what: "cut" | "append", path: string) => void) }));
vi.mock("./io.js", async (orig) => {
  const m = await orig<typeof import("./io.js")>();
  return {
    ...m,
    truncateDurable: async (...a: Parameters<typeof m.truncateDurable>) => {
      io.before?.("cut", a[0]);
      return m.truncateDurable(...a);
    },
    appendDurable: async (...a: Parameters<typeof m.appendDurable>) => {
      io.before?.("append", a[0]);
      return m.appendDurable(...a);
    },
  };
});

const TRIMMED = "audit.trimmed-incomplete-line";
let kit: Kit;
const libs: Library[] = [];
afterEach(async () => {
  io.before = undefined;
  seams.failAuditAppendFor = undefined;
  for (const l of libs.splice(0)) await l.close().catch(() => {});
  await kit.close().catch(() => {});
});

const clockNow = () => kit.clock.now;
async function reopen(clock = clockNow): Promise<Repo> {
  for (const l of libs.splice(0)) await l.close();
  const l = await openLibrary(kit.lib.root, {
    clock: clockNow, deviceId: "dev-A", hostname: "host-A", pid: process.pid, isPidAlive: () => true,
    appConfigDir: join(kit.tmp, "config"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {},
  });
  libs.push(l);
  return openTestRepo(l, kit.ring, { clock, tz: "UTC", actor: "tester", scryptN: FAST });
}
async function logOf(folder: string): Promise<AuditEvent[]> {
  const text = await readFile(join(kit.lib.root, folder, "audit", "0001.jsonl"), "utf8");
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as AuditEvent);
}
const removals = async (folder: string) => (await logOf(folder)).filter((e) => e.action === TRIMMED).map((e) => e.details as { file: string; bytes: number; sha256: string });

/** Leaves a cut-off last line in the file; what its removal's entry has to say. */
async function cutOff(file: string, tail: string): Promise<{ file: string; bytes: number; sha256: string }> {
  await mkdir(dirname(join(kit.lib.root, file)), { recursive: true });
  await appendFile(join(kit.lib.root, file), tail);
  return { file, bytes: tail.length, sha256: createHash("sha256").update(tail).digest("hex") };
}
const changesOf = async (folder: string) => `${folder}/changes/${(await readdir(join(kit.lib.root, folder, "changes"))).sort().at(-1)!}`;
/** Every file of `folder` ("" is the library itself) that can hold a cut-off line, each with one. */
async function cutAll(folder: string) {
  const at = folder ? `${folder}/` : "";
  return [
    await cutOff(`${at}audit/0001.jsonl`, '{"cut audit'),
    ...(folder ? [await cutOff(await changesOf(folder), '{"cut change'), await cutOff(`${at}review/pending.jsonl`, '{"cut review line'), await cutOff(`${at}jobs/journal.jsonl`, '{"cut job')] : []),
  ];
}
async function library(): Promise<{ a: Project; b: Project }> {
  kit = await makeKit("ao-fr1137-");
  const a = await makeProject(kit, undefined, false, "A1"), b = await makeProject(kit, undefined, false, "B1");
  // A refused project: the library's own log has an entry.
  await expect(kit.repo.createProject({ name: "No", governanceYaml: "identifiability:\n  containsIdentifiable: true\nencryption:\n  atRest: required\n", encryption: { enabled: false } })).rejects.toThrow();
  await kit.lib.close();
  return { a, b };
}

describe("FR-1137: the removal of a cut-off line is recorded directly after it", () => {
  it("nothing goes wrong: the same entries in the same order, and the same warnings, as ever", async () => {
    const { a, b } = await library();
    const own = await cutAll("");
    const change = "changes/2026-11.jsonl";
    await cutOff(change, '{"at":');
    const inA = await cutAll(a.folder), inB = await cutAll(b.folder);
    // This computer's record of B's log is gone: that is recorded first.
    const anchors = join(kit.tmp, "config", "audit-anchors.json");
    const j = JSON.parse(await readFile(anchors, "utf8")) as { anchors: Record<string, unknown> };
    delete j.anchors[`${kit.lib.id}/${b.id}`];
    await writeFile(anchors, JSON.stringify(j));
    const before = (await readFile(join(kit.lib.root, b.folder, "audit", "0001.jsonl"), "utf8")).split("\n").length - 1;
    const r = await reopen();
    expect(r.integrityWarnings.map((w) => [w.projectId, w.kind, w.file])).toEqual([
      ...[...own.map((l) => l.file), change].map((f) => ["*", "trimmed-incomplete-audit-line", f]),
      ...inA.map((l) => [a.id, "trimmed-incomplete-audit-line", l.file]),
      ...inB.map((l) => [b.id, "trimmed-incomplete-audit-line", l.file]),
      [b.id, "anchor-missing", undefined],
    ]);
    expect(await removals("")).toEqual(own);
    expect(await removals(a.folder)).toEqual(inA);
    expect((await logOf(b.folder)).slice(before).map((e) => e.action)).toEqual(["audit.anchor-missing", ...inB.map(() => TRIMMED)]);
    expect(await removals(b.folder)).toEqual(inB);
    expect((await reopen()).integrityWarnings).toEqual([]);
  });

  it("the opening dies at any one of its writes: only the line between its cut and its entry can miss the entry", async () => {
    let ended = false;
    for (let at = 1; !ended; at++) {
      const { a, b } = await library();
      const own = await cutAll("");
      await cutOff("changes/2026-11.jsonl", '{"at":');
      const inA = await cutAll(a.folder), inB = await cutAll(b.folder);
      let n = 0;
      let last: string | undefined;
      let between: string | undefined;
      io.before = (what, path) => {
        if (++n < at) return void (last = what === "cut" ? path : undefined);
        if (n === at) between = last;
        throw new SimulatedCrash(`write ${at}`); // the process is dead: no log is written any more, whatever the opening does then
      };
      await reopen().catch((e: unknown) => expect(e).toBeInstanceOf(SimulatedCrash));
      io.before = undefined;
      ended = n < at;
      const r = await reopen();
      const lost: string[] = [];
      for (const [folder, lines] of [["", own], [a.folder, inA], [b.folder, inB]] as const) {
        const said = await removals(folder);
        expect(verifyChain(await logOf(folder)), `write ${at}`).toMatchObject({ ok: true });
        for (const l of lines) {
          const found = said.filter((s) => s.file === l.file && s.sha256 === l.sha256).length;
          expect(found, `write ${at}: ${l.file}`).toBeLessThanOrEqual(1);
          if (found === 0) lost.push(join(kit.lib.root, l.file));
        }
      }
      // The workspace change log has no audit log: its removal has never had an entry.
      expect(lost, `write ${at}`).toEqual(between === undefined || between.endsWith(join(kit.lib.root, "changes", "2026-11.jsonl")) ? [] : [between]);
      expect(r.integrityWarnings.filter((w) => !w.kind.startsWith("trimmed-")), `write ${at}`).toEqual([]);
      for (const l of libs.splice(0)) await l.close();
      await kit.close();
      if (at > 40) throw new Error("the opening never ended");
    }
  }, 60_000);

  it("the opening dies before it has cut a line of the library's own log: the line is still there, and is recorded next time", async () => {
    await library();
    const [own] = await cutAll("");
    await expect(reopen(() => { throw new SimulatedCrash("the first look at the clock"); })).rejects.toBeInstanceOf(SimulatedCrash);
    await reopen();
    expect(await removals("")).toEqual([own]);
  });

  it("a project's folder that cannot be read ends the opening: no line of an earlier project was cut without its entry", async () => {
    const { a, b } = await library();
    const inA = await cutAll(a.folder);
    const sources = join(kit.lib.root, b.folder, "Sources");
    await rm(sources, { recursive: true, force: true });
    await writeFile(sources, "a file where the folder should be");
    await expect(reopen()).rejects.toThrow();
    await rm(sources);
    await mkdir(sources);
    await reopen();
    expect(await removals(a.folder)).toEqual(inA);
  });

  it("the line of a project's audit log cannot be removed: the others stay too, for their entries could not be written", async () => {
    const { a, b } = await library();
    const inA = await cutAll(a.folder), inB = await cutAll(b.folder);
    const log = join(kit.lib.root, inA[0]!.file);
    io.before = (what, path) => {
      if (what === "cut" && path === log) throw new Error("simulated trim failure");
    };
    const r = await reopen();
    io.before = undefined;
    const said = r.integrityWarnings.filter((w) => w.projectId === a.id);
    expect(said.map((w) => [w.kind, w.file])).toEqual(inA.map((l) => ["incomplete-audit-line-pending", l.file]));
    for (const w of said) expect(w.detail).toMatch(/it could not be removed \(simulated trim failure\) and is left in place$/u);
    await expect(r.createCollection(a.id, "x")).rejects.toMatchObject({ reason: "reopen" });
    expect(await removals(b.folder)).toEqual(inB);
    await reopen();
    expect(await removals(a.folder)).toEqual(inA);
  });

  it("an entry cannot be written: no further line of that project is cut, and the next opening records them", async () => {
    const { a, b } = await library();
    const inA = await cutAll(a.folder), inB = await cutAll(b.folder);
    seams.failAuditAppendFor = a.id;
    const r = await reopen();
    seams.failAuditAppendFor = undefined;
    expect(r.integrityWarnings.filter((w) => w.projectId === a.id).map((w) => w.kind)).toEqual(["trimmed-incomplete-audit-line", ...inA.slice(1).map(() => "incomplete-audit-line-pending"), "audit-append-failed-at-open"]);
    const refused = await r.createCollection(a.id, "x").catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(RecoveryPendingError);
    expect(refused).toMatchObject({ reason: "reopen" });
    expect(await removals(b.folder)).toEqual(inB);
    const again = await reopen();
    expect(await removals(a.folder)).toEqual(inA.slice(1));
    await expect(again.createCollection(a.id, "x")).resolves.toBeDefined();
  });

  const forgetOwn = async () => {
    const anchors = join(kit.tmp, "config", "audit-anchors.json");
    const j = JSON.parse(await readFile(anchors, "utf8")) as { anchors: Record<string, unknown> };
    delete j.anchors[`${kit.lib.id}/*`];
    await writeFile(anchors, JSON.stringify(j));
  };

  it("the library's own log, this computer's record of it gone: that is recorded before the removal", async () => {
    await library();
    const own = await cutAll("");
    await forgetOwn();
    const r = await reopen();
    expect((await logOf("")).slice(-2).map((e) => e.action)).toEqual(["audit.anchor-missing", TRIMMED]);
    expect(await removals("")).toEqual(own);
    expect(r.integrityWarnings.map((w) => [w.projectId, w.kind])).toEqual([["*", "trimmed-incomplete-audit-line"], ["*", "anchor-missing"]]);
    expect((await reopen()).integrityWarnings).toEqual([]);
  });

  it("the library's own log does not verify: its line is cut and said, and no entry says so", async () => {
    await library();
    const log = join(kit.lib.root, "audit", "0001.jsonl");
    await writeFile(log, (await readFile(log, "utf8")).replace('"actor":"tester"', '"actor":"changed"'));
    await cutAll("");
    const r = await reopen();
    expect(r.integrityWarnings.map((w) => [w.projectId, w.kind])).toEqual([["*", "trimmed-incomplete-audit-line"], ["*", "chain-broken"]]);
    expect(await removals("")).toEqual([]);
    expect((await logOf("")).at(-1)).toMatchObject({ action: "audit.anchor-mismatch", details: { kind: "chain-broken" } });
  });

  it("an entry of the library's own log cannot be written: that is said", async () => {
    await library();
    await cutAll("");
    const change = "changes/2026-11.jsonl";
    await cutOff(change, '{"at":');
    const log = join(kit.lib.root, "audit", "0001.jsonl");
    io.before = (what, path) => {
      if (what === "append" && path === log) throw new Error("simulated full disk");
    };
    const r = await reopen();
    io.before = undefined;
    expect(r.integrityWarnings.map((w) => [w.projectId, w.kind])).toEqual([["*", "trimmed-incomplete-audit-line"], ["*", "trimmed-incomplete-audit-line"], ["*", "audit-append-failed-at-open"]]);
    expect(await removals("")).toEqual([]);
    // The workspace change log has no audit log, so its own cut-off line goes all the same.
    expect(await readFile(join(kit.lib.root, change), "utf8")).not.toContain('{"at":');
  });

  it("a log whose chain does not verify: its lines are cut and said, and no entry says so, as ever", async () => {
    const { a, b } = await library();
    const log = join(kit.lib.root, a.folder, "audit", "0001.jsonl");
    await writeFile(log, (await readFile(log, "utf8")).replace('"actor":"tester"', '"actor":"changed"'));
    const inA = await cutAll(a.folder), inB = await cutAll(b.folder);
    const r = await reopen();
    expect(r.integrityWarnings.filter((w) => w.projectId === a.id).map((w) => w.kind)).toEqual([...inA.map(() => "trimmed-incomplete-audit-line"), "chain-broken"]);
    expect(await removals(a.folder)).toEqual([]);
    expect((await logOf(a.folder)).at(-1)).toMatchObject({ action: "audit.anchor-mismatch", details: { kind: "chain-broken" } });
    expect(await removals(b.folder)).toEqual(inB);
  });
});
