import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditEvent } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary, openLibrary, type Library } from "../library.js";
import { attentionSeams, carryOutbox, newAttentionId, readOutbox, reasonOf, writeAttention, writeOutbox, type UnrecordedAudit } from "./attention.js";
import { NotFoundError, PolicyDeniedError } from "./errors.js";
import { openRepo, projectWarnings, recordOrMark, type Repo } from "./repo.js";
import { SimulatedCrash, openTestRepo, seams } from "./testing.js";

const NOW = "2026-11-09T14:30:00.000Z";
const OPEN = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
`;

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let pid: string;
let folder: string;

function deps(): Deps {
  return {
    clock: () => new Date(NOW),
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
const open = (l: Library) => openTestRepo(l, ring, { scryptN: 2 ** 10, actor: "tester", clock: () => new Date(NOW), tz: "UTC" });
async function reopen(): Promise<Repo> {
  await lib.close();
  lib = await openLibrary(join(tmp, "Lib"), deps());
  repo = await open(lib);
  return repo;
}
async function events(): Promise<AuditEvent[]> {
  const dir = join(lib.root, folder, "audit");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  }
  return out;
}
const records = () => readdir(join(lib.root, folder, "attention")).catch(() => [] as string[]);
const unrecorded = (over: Partial<UnrecordedAudit> = {}): UnrecordedAudit => ({
  formatVersion: 1,
  id: newAttentionId(),
  kind: "audit-unrecorded",
  occurredAt: "2026-11-08T10:00:00.000Z",
  actor: "someone",
  device: "dev-B",
  action: "library.reconnect",
  details: { hint: "host-B:Lib" },
  state: "ready",
  reason: "EIO",
  ...over,
});

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-attention-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  repo = await open(lib);
  const p = (await repo.createProject({ name: "P", governanceYaml: OPEN, encryption: { enabled: false } })).project;
  pid = p.id;
  folder = p.folder;
});
afterEach(async () => {
  attentionSeams.crashAt = undefined;
  seams.failAuditAppendFor = undefined;
  seams.crashAt = undefined;
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

describe("Task 50: attention records", () => {
  it("reasonOf keeps an error code or name, never the message (which can hold paths)", () => {
    expect(reasonOf(Object.assign(new Error(`EACCES: permission denied, open '${tmp}/x'`), { code: "EACCES" }))).toBe("EACCES");
    expect(reasonOf(new TypeError(`bad ${tmp}`))).toBe("TypeError");
    expect(reasonOf("plain string")).toBe("Error");
  });

  it("recordOrMark records now when it can, and leaves no record", async () => {
    expect(await recordOrMark(repo, pid, "library.reconnect", { hint: "h" })).toBeUndefined();
    expect((await events()).at(-1)).toMatchObject({ action: "library.reconnect", decision: { result: "allow" } });
    expect(await records()).toEqual([]);
  });

  it("a recorded event is settled on open with the original actor, device and time, once", async () => {
    const rec = unrecorded();
    await writeAttention(lib.root, folder, rec);
    expect(await projectWarnings(repo, pid)).toEqual(["audit-unrecorded"]);
    const r = await reopen();
    const ev = (await events()).filter((e) => e.action === "library.reconnect");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({
      actor: "someone",
      device: "dev-B",
      at: NOW,
      decision: { result: "allow" },
      details: { hint: "host-B:Lib", attentionId: rec.id, recordedLate: { occurredAt: "2026-11-08T10:00:00.000Z", reason: "EIO", by: "dev-A" } },
    });
    expect(await projectWarnings(r, pid)).toEqual([]);
    expect(await records()).toEqual([]);
  });

  it("a record whose event is already in the log (crash before its removal) is removed without a second event", async () => {
    const rec = unrecorded();
    await writeAttention(lib.root, folder, rec);
    expect(await recordOrMark(repo, pid, "library.reconnect", { ...rec.details, attentionId: rec.id })).toBeUndefined();
    await reopen();
    expect((await events()).filter((e) => e.action === "library.reconnect")).toHaveLength(1);
    expect(await records()).toEqual([]);
  });

  it("a record that cannot be read is never removed and keeps the warning", async () => {
    await mkdir(join(lib.root, folder, "attention"), { recursive: true });
    await writeFile(join(lib.root, folder, "attention", `${newAttentionId()}.json`), "{ not json");
    const r = await reopen();
    expect(await projectWarnings(r, pid)).toEqual(["attention-unreadable"]);
    expect(await records()).toHaveLength(1);
  });

  it("an append that fails on open keeps the record and blocks the project until reopened (R28 precedent)", async () => {
    await writeAttention(lib.root, folder, unrecorded());
    seams.failAuditAppendFor = pid;
    const r = await reopen();
    expect(r.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: pid, kind: "audit-append-failed-at-open" }));
    expect(await projectWarnings(r, pid)).toEqual(["audit-unrecorded-blocked"]);
    seams.failAuditAppendFor = undefined;
    const r2 = await reopen();
    expect(await projectWarnings(r2, pid)).toEqual([]);
  });

  it("recordOrMark: a failed append marks the project; a crash before the mark leaves nothing marked (the caller's journal covers it)", async () => {
    seams.failAuditAppendFor = pid;
    const w = await recordOrMark(repo, pid, "library.reconnect", { hint: "h" });
    expect(w).toMatch(/needing attention/);
    expect(await records()).toHaveLength(1);
    seams.crashAt = "before-attention-mark";
    await expect(recordOrMark(repo, pid, "library.relink", { files: 1 })).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await records()).toHaveLength(1);
  });

  it("FR-1113: several notes of one move step, in this computer's outbox and in the project, are one entry and are counted as one", async () => {
    const note = () => unrecorded({ action: "library.move", details: { moveId: "m1" } });
    for (let i = 0; i < 2; i++) await writeOutbox(join(tmp, "config"), lib.id, pid, note());
    await writeAttention(lib.root, folder, note());
    const r = await reopen();
    expect((await events()).filter((e) => e.action === "library.move")).toHaveLength(1);
    expect(await readOutbox(join(tmp, "config"), lib.id)).toEqual([]);
    expect(await records()).toEqual([]);
    expect(r.integrityWarnings.filter((w) => w.kind === "audit-recorded-late").map((w) => w.detail)).toEqual([expect.stringMatching(/^1 action\(s\) /u)]);
  });

  it("FR-1113: notes of different moves, or of different steps of one move, each get their own entry", async () => {
    await writeOutbox(join(tmp, "config"), lib.id, pid, unrecorded({ action: "library.move", details: { moveId: "m1" } }));
    await writeAttention(lib.root, folder, unrecorded({ action: "library.move", details: { moveId: "m2" } }));
    await writeAttention(lib.root, folder, unrecorded({ action: "library.split", details: { moveId: "m1" } }));
    const r = await reopen();
    const late = (await events()).filter((e) => e.details?.recordedLate !== undefined).map((e) => `${e.action} ${String(e.details?.moveId)}`);
    expect(late.sort()).toEqual(["library.move m1", "library.move m2", "library.split m1"]);
    expect(await records()).toEqual([]);
    expect(r.integrityWarnings.filter((w) => w.kind === "audit-recorded-late").map((w) => w.detail)).toEqual([expect.stringMatching(/^3 action\(s\) /u)]);
  });

  it("FR-977: an opening made for a move leaves a folder note, an outbox entry and an outbox entry for a missing project as they are; the next ordinary opening settles them", async () => {
    const inFolder = unrecorded();
    const inOutbox = unrecorded();
    const orphan = unrecorded();
    await writeAttention(lib.root, folder, inFolder);
    await writeOutbox(join(tmp, "config"), lib.id, pid, inOutbox);
    await writeOutbox(join(tmp, "config"), lib.id, "no-such-project", orphan);
    await lib.close();
    lib = await openLibrary(join(tmp, "Lib"), deps());
    const quiet = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", clock: () => new Date(NOW), tz: "UTC", leaveAsCopied: true });
    // Before FR-977 the option did not exist, and this opening settled all three.
    expect(await records()).toEqual([`${inFolder.id}.json`]);
    expect((await readOutbox(join(tmp, "config"), lib.id)).map((e) => e.record.id).sort()).toEqual([inOutbox.id, orphan.id].sort());
    expect((await events()).some((e) => e.details?.recordedLate !== undefined)).toBe(false);
    expect(quiet.integrityWarnings.map((w) => w.kind)).not.toContain("audit-recorded-late");
    expect(await projectWarnings(quiet, pid)).toContain("audit-unrecorded");
    // The next ordinary opening settles everything, once.
    const r = await reopen();
    expect(await records()).toEqual([]);
    expect(await readOutbox(join(tmp, "config"), lib.id)).toEqual([]);
    expect((await events()).filter((e) => e.details?.attentionId === inFolder.id || e.details?.attentionId === inOutbox.id)).toHaveLength(2);
    expect(r.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: pid, kind: "audit-recorded-late" }));
  });

  it("FR-977: an opening made for a move leaves the outbox entry of a project that cannot be settled now in the outbox; the next ordinary opening takes it into the project", async () => {
    const rec = unrecorded();
    await writeOutbox(join(tmp, "config"), lib.id, pid, rec);
    // The project's audit log does not verify, so nothing can be recorded in it now.
    const seg = join(lib.root, folder, "audit", "0001.jsonl");
    const lines = (await readFile(seg, "utf8")).split("\n");
    lines[0] = lines[0]!.replace('"actor":"tester"', '"actor":"forged"');
    await writeFile(seg, lines.join("\n"));
    await lib.close();
    lib = await openLibrary(join(tmp, "Lib"), deps());
    const quiet = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", clock: () => new Date(NOW), tz: "UTC", leaveAsCopied: true });
    expect(quiet.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: pid, kind: "chain-broken" }));
    // Before FR-977 the option did not exist, and this opening moved the entry into the project's folder.
    expect((await readOutbox(join(tmp, "config"), lib.id)).map((e) => e.record.id)).toEqual([rec.id]);
    expect(await records()).toEqual([]);
    // The next ordinary opening takes it into the project, where it is shown and can be set aside.
    const r = await reopen();
    expect(await readOutbox(join(tmp, "config"), lib.id)).toEqual([]);
    expect(await records()).toEqual([`${rec.id}.json`]);
    expect(await projectWarnings(r, pid)).toEqual(["audit-unrecorded-blocked"]);
  });

  /** Every file under the library's folder except the lock, by content: to show that an opening wrote nothing there. */
  async function filesOf(root: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!e.isFile() || e.name.endsWith(".lock")) continue;
      const p = join(e.parentPath, e.name);
      out[p.slice(root.length + 1)] = (await readFile(p)).toString("base64");
    }
    return out;
  }
  /** The project's audit log no longer verifies (its first line forged), so nothing can be recorded in it now. */
  async function breakChain(): Promise<void> {
    const seg = join(lib.root, folder, "audit", "0001.jsonl");
    const lines = (await readFile(seg, "utf8")).split("\n");
    lines[0] = lines[0]!.replace('"actor":"tester"', '"actor":"forged"');
    await writeFile(seg, lines.join("\n"));
  }

  // FR-977 made one line decide whether an opening delivers. It must still hold that only a writable opening does (R154 e).
  it("FR-977: an opening of a library another computer holds delivers nothing from this computer's outbox and writes nothing in the library", async () => {
    const stuck = unrecorded();
    const orphan = unrecorded();
    await breakChain();
    // Computer B, with its own settings folder. Computer A holds the library (the handle `lib`).
    const depsB = (): Deps => ({ ...deps(), deviceId: "dev-B", hostname: "host-B", pid: process.pid + 1, appConfigDir: join(tmp, "configB") });
    await writeOutbox(join(tmp, "configB"), lib.id, pid, stuck);
    await writeOutbox(join(tmp, "configB"), lib.id, "no-such-project", orphan);
    const b = await openLibrary(join(tmp, "Lib"), depsB());
    try {
      expect([b.mode, b.readOnlyReason]).toEqual(["read-only", "locked-by-other-device"]);
      const before = await filesOf(lib.root);
      const r = await openTestRepo(b, new KeyRing(), { scryptN: 2 ** 10, actor: "tester", clock: () => new Date(NOW), tz: "UTC" });
      expect(r.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: pid, kind: "chain-broken" }));
      expect((await readOutbox(join(tmp, "configB"), lib.id)).map((e) => e.record.id).sort()).toEqual([stuck.id, orphan.id].sort());
      expect(await records()).toEqual([]);
      expect(await filesOf(lib.root)).toEqual(before);
    } finally {
      await b.close();
    }
  });

  it("FR-977: an opening that only checks (noHeal) delivers nothing from the outbox and writes nothing in the library", async () => {
    const stuck = unrecorded();
    const orphan = unrecorded();
    await breakChain();
    await writeOutbox(join(tmp, "config"), lib.id, pid, stuck);
    await writeOutbox(join(tmp, "config"), lib.id, "no-such-project", orphan);
    await lib.close();
    lib = await openLibrary(join(tmp, "Lib"), deps());
    expect(lib.mode).toBe("read-write");
    const before = await filesOf(lib.root);
    const check = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", clock: () => new Date(NOW), tz: "UTC", noHeal: true });
    expect(check.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: pid, kind: "chain-broken" }));
    expect((await readOutbox(join(tmp, "config"), lib.id)).map((e) => e.record.id).sort()).toEqual([stuck.id, orphan.id].sort());
    expect(await records()).toEqual([]);
    expect(await filesOf(lib.root)).toEqual(before);
  });

  it("FR-977: the option cannot be handed in through the public openRepo: asked for there, the opening settles a waiting note as any ordinary one does", async () => {
    const rec = unrecorded();
    await writeAttention(lib.root, folder, rec);
    await lib.close();
    lib = await openLibrary(join(tmp, "Lib"), deps());
    // The option is not in RepoOptions, so only an object made elsewhere gets it past the compiler. openRepo passes on
    // a fixed list of options, and this one is not on it.
    const asked = { actor: "tester", clock: () => new Date(NOW), tz: "UTC", leaveAsCopied: true };
    const r = await openRepo(lib, ring, asked);
    expect(await records()).toEqual([]);
    expect((await events()).filter((e) => e.details?.attentionId === rec.id)).toHaveLength(1);
    expect(r.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: pid, kind: "audit-recorded-late" }));
  });
});

describe("R154 c: a repair takes no instruction from a record on disk", () => {
  const planted = async (body: Record<string, unknown>) => {
    const id = newAttentionId();
    await mkdir(join(lib.root, folder, "attention"), { recursive: true });
    await writeFile(join(lib.root, folder, "attention", `${id}.json`), JSON.stringify({ formatVersion: 1, id, occurredAt: NOW, actor: "x", device: "dev-B", ...body }));
    return id;
  };

  it("L3: a planted permissions record naming project.json with mode 0o777 changes nothing and is never audited as restricted", async () => {
    const pj = join(lib.root, folder, "project.json");
    await chmod(pj, 0o644);
    await planted({ kind: "permissions-not-set", files: [`${folder}/project.json`], mode: 0o777, action: "library.relink" });
    const r = await reopen();
    expect((await stat(pj)).mode & 0o777).toBe(0o644);
    expect((await events()).some((e) => e.action === "library.permissions-restricted")).toBe(false);
    // Not a valid record: kept, shown, and can only be set aside.
    expect(await projectWarnings(r, pid)).toEqual(["attention-unreadable"]);
  });

  it("a permissions record names sources only; the repair applies the code's own mode, never widens, verifies and audits what it did", async () => {
    await writeFile(join(tmp, "in.pdf"), "%PDF body");
    const draft = {
      projectIds: [],
      type: "article-journal" as const,
      title: { variants: [{ lang: "en", kind: "original" as const, value: "T" }] },
      creators: [],
      issued: "2025",
      identifiers: {},
      caseAttributes: {},
      availability: { status: "available" as const },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    };
    const prov = { captureMethod: "manual_upload" as const, capturedAt: NOW, tool: { name: "ao", version: "0" }, fileHashes: {}, legal: { status: "public" as const }, identifiable: false };
    const src = await repo.createSource(pid, draft, [{ path: join(tmp, "in.pdf"), role: "original", handling: "copy" }], { provenance: prov });
    const file = join(lib.root, src.assets[0]!.path);
    await chmod(file, 0o644);
    await planted({ kind: "permissions-not-set", sourceIds: [src.source.id], action: "library.relink" });
    const r = await reopen();
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const ev = (await events()).filter((e) => e.action === "library.permissions-restricted");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ sources: 1, mode: "600", after: "library.relink" });
    expect((ev[0]!.details as { files: number }).files).toBeGreaterThanOrEqual(1);
    expect(await projectWarnings(r, pid)).toEqual([]);
  });

  it("a permissions record that carries a mode or file list is not acted on", async () => {
    await planted({ kind: "permissions-not-set", sourceIds: [], files: ["x"], mode: 0o600, action: "library.relink" });
    const r = await reopen();
    expect(await projectWarnings(r, pid)).toEqual(["attention-unreadable"]);
  });

  it("M3: an unrecorded-audit record may only name the actions this task records, and no transaction", async () => {
    await planted({ kind: "audit-unrecorded", action: "key.recovery-activated", details: { op: "x" }, state: "ready" });
    await planted({ kind: "audit-unrecorded", action: "library.reconnect", details: { txn: "deadbeef" }, state: "ready" });
    await planted({ kind: "audit-unrecorded", action: "library.reconnect", decision: { result: "deny", reason: "r" }, details: {}, state: "ready" });
    const r = await reopen();
    expect((await events()).some((e) => e.action === "key.recovery-activated" || e.details?.txn === "deadbeef" || e.action === "library.reconnect")).toBe(false);
    expect(await projectWarnings(r, pid)).toEqual(["attention-unreadable"]);
    expect(await records()).toHaveLength(3);
  });
});

describe("R154 e: the device-local outbox", () => {
  it("a crash after delivering (event appended, outbox file not yet removed) never records it twice", async () => {
    const rec = unrecorded();
    await writeOutbox(join(tmp, "config"), lib.id, pid, rec);
    expect(await projectWarnings(repo, pid)).toEqual(["audit-waiting"]);
    // The event is already in the log with this id: as if the process died right after the append.
    expect(await recordOrMark(repo, pid, "library.reconnect", { ...rec.details, attentionId: rec.id })).toBeUndefined();
    const r = await reopen();
    expect((await events()).filter((e) => e.action === "library.reconnect")).toHaveLength(1);
    expect(await readOutbox(join(tmp, "config"), lib.id)).toEqual([]);
    expect(await projectWarnings(r, pid)).toEqual([]);
  });

  it("an entry for a project that cannot take its event now moves into the project, never lost", async () => {
    await writeOutbox(join(tmp, "config"), lib.id, pid, unrecorded());
    const seg = join(lib.root, folder, "audit", "0001.jsonl");
    const lines = (await readFile(seg, "utf8")).split("\n");
    lines[0] = lines[0]!.replace('"actor":"tester"', '"actor":"forged"');
    await writeFile(seg, lines.join("\n"));
    const r = await reopen();
    expect(await readOutbox(join(tmp, "config"), lib.id)).toEqual([]);
    expect(await records()).toHaveLength(1);
    expect(await projectWarnings(r, pid)).toEqual(["audit-unrecorded-blocked"]);
  });

  it("an entry whose record is not valid is never delivered", async () => {
    await writeOutbox(join(tmp, "config"), lib.id, pid, { ...unrecorded(), action: "key.unlock" });
    await reopen();
    expect((await events()).some((e) => e.action === "key.unlock" && e.device === "dev-B")).toBe(false);
  });
});

describe("FR-1105 (4): entries carried to another library's number", () => {
  const config = () => join(tmp, "config");
  const kept = async (id: string) => (await readOutbox(config(), id)).map((e) => [e.projectId, e.record]);

  it("takes the named projects' entries only, unchanged, and leaves a file it cannot read where it is", async () => {
    const [one, two, other] = [unrecorded(), unrecorded({ state: "intent" }), unrecorded()];
    await writeOutbox(config(), "L", "p1", one);
    await writeOutbox(config(), "L", "p2", two);
    await writeOutbox(config(), "L", "p3", other);
    const torn = `${newAttentionId()}.json`;
    await writeFile(join(config(), "attention-outbox", "L", torn), "{ torn");
    await carryOutbox(config(), "L", "R", ["p1", "p2"]);
    expect(await kept("L")).toEqual([["p3", other]]);
    expect(await kept("R")).toEqual([["p1", one], ["p2", two]].sort((a, b) => ((a[1] as UnrecordedAudit).id < (b[1] as UnrecordedAudit).id ? -1 : 1)));
    expect(await readdir(join(config(), "attention-outbox", "L"))).toContain(torn);
    // Again: nothing more to do.
    await carryOutbox(config(), "L", "R", ["p1", "p2"]);
    expect(await kept("R")).toHaveLength(2);
  });

  it("does nothing between one number and itself, for no project, or when nothing waits", async () => {
    const rec = unrecorded();
    await writeOutbox(config(), "L", "p1", rec);
    await carryOutbox(config(), "L", "L", ["p1"]);
    await carryOutbox(config(), "L", "R", []);
    await carryOutbox(config(), "none", "R", ["p1"]);
    expect(await kept("L")).toEqual([["p1", rec]]);
    expect(await readdir(join(config(), "attention-outbox"))).toEqual(["L"]);
  });

  it("an entry that cannot be written at its new address stays at the old one, and the failure is told", async () => {
    const rec = unrecorded();
    await writeOutbox(config(), "L", "p1", rec);
    await writeFile(join(config(), "attention-outbox", "R"), "in the way");
    await expect(carryOutbox(config(), "L", "R", ["p1"])).rejects.toThrow();
    expect(await kept("L")).toEqual([["p1", rec]]);
  });
});

describe("R154 d: a mark that cannot be repaired can be set aside", () => {
  const unreadableMark = async () => {
    await mkdir(join(lib.root, folder, "attention"), { recursive: true });
    const name = `${newAttentionId()}.json`;
    await writeFile(join(lib.root, folder, "attention", name), "{ damaged");
    return name;
  };

  it("lists marks without paths or messages", async () => {
    const rec = unrecorded({ state: "intent" });
    await writeAttention(lib.root, folder, rec);
    const name = await unreadableMark();
    const marks = await repo.attentionMarks(pid);
    expect(marks).toEqual(
      expect.arrayContaining([
        { id: rec.id, kind: "audit-unrecorded", action: "library.reconnect", occurredAt: rec.occurredAt, actor: "someone", reason: "EIO", interrupted: true, canSetAside: true },
        { id: expect.stringMatching(/^u-[0-9a-f]{32}$/), kind: "unrecognised", name, canSetAside: true },
      ]),
    );
    expect(JSON.stringify(marks)).not.toContain(tmp);
  });

  it("with an intact project log: decided, audited there with the reason, who and the mark; then removed", async () => {
    const name = await unreadableMark();
    expect(await projectWarnings(repo, pid)).toEqual(["attention-unreadable"]);
    const id = (await repo.attentionMarks(pid))[0]!.id;
    // Refused by the policy engine itself (N7), and audited.
    await expect(repo.setAsideMark(pid, id, "  ")).rejects.toBeInstanceOf(PolicyDeniedError);
    // R391 c: invisible characters and a combining mark alone are no reason either.
    for (const r of ["\u200b", "\u0301", "\u2800"]) await expect(repo.setAsideMark(pid, id, r)).rejects.toBeInstanceOf(PolicyDeniedError);
    expect((await events()).at(-1)).toMatchObject({ action: "set-aside", decision: { result: "deny", reason: "A reason is required to set this aside" } });
    await expect(repo.setAsideMark(pid, "nope.json", "x")).rejects.toBeInstanceOf(NotFoundError);
    expect(await repo.setAsideMark(pid, id, "The disk damaged it; nothing else is missing")).toEqual({ recordedIn: "project" });
    const ev = (await events()).at(-1)!;
    expect(ev).toMatchObject({
      action: "set-aside",
      actor: "tester",
      decision: { result: "allow" },
      details: { op: "attention.set-aside", reason: "The disk damaged it; nothing else is missing", mark: { kind: "unrecognised", name, entry: "file", bytes: 9 } },
    });
    expect(await records()).toEqual([]);
    // Never deleted: moved into the set-aside area, unchanged.
    const aside = await readdir(join(lib.root, folder, "attention-set-aside"));
    expect(aside).toHaveLength(1);
    expect(await readFile(join(lib.root, folder, "attention-set-aside", aside[0]!), "utf8")).toBe("{ damaged");
    expect(await projectWarnings(repo, pid)).toEqual([]);
  });

  it("with a project log that does not verify: recorded in the library's log instead", async () => {
    const rec = unrecorded();
    await writeAttention(lib.root, folder, rec);
    const seg = join(lib.root, folder, "audit", "0001.jsonl");
    const lines = (await readFile(seg, "utf8")).split("\n");
    lines[0] = lines[0]!.replace('"actor":"tester"', '"actor":"forged"');
    await writeFile(seg, lines.join("\n"));
    const r = await reopen();
    expect(await projectWarnings(r, pid)).toEqual(["audit-unrecorded-blocked"]);
    expect(await r.setAsideMark(pid, rec.id, "Recorded on paper; the log is being investigated")).toEqual({ recordedIn: "library" });
    const lev = (await r.libraryAudit()).events.at(-1)!;
    expect(lev).toMatchObject({
      action: "set-aside",
      projectId: pid,
      actor: "tester",
      decision: { result: "allow" },
      details: { op: "attention.set-aside", reason: "Recorded on paper; the log is being investigated", mark: { kind: "audit-unrecorded", record: { id: rec.id, action: "library.reconnect" } } },
    });
    expect(await records()).toEqual([]);
    expect(await projectWarnings(r, pid)).toEqual([]);
  });

  it("a refusal by the policy engine is audited and nothing is removed", async () => {
    const name = await unreadableMark();
    const id = (await repo.attentionMarks(pid))[0]!.id;
    await writeFile(join(lib.root, folder, "governance.yaml"), "::: not yaml [");
    await expect(repo.setAsideMark(pid, id, "why")).rejects.toBeInstanceOf(PolicyDeniedError);
    expect((await events()).at(-1)).toMatchObject({ action: "set-aside", decision: { result: "deny" }, details: { op: "attention.set-aside" } });
    expect(await records()).toEqual([name]);
  });

  it("N5: no absolute path reaches the library's log when the governance file cannot be read", async () => {
    const rec = unrecorded();
    await writeAttention(lib.root, folder, rec);
    const seg = join(lib.root, folder, "audit", "0001.jsonl");
    await writeFile(seg, (await readFile(seg, "utf8")).replace('"actor":"tester"', '"actor":"forged"'));
    const r = await reopen();
    const gov = join(lib.root, folder, "governance.yaml");
    await rm(gov);
    await symlink(gov, gov); // a link to itself: ELOOP, whose message names the absolute path
    await expect(r.setAsideMark(pid, rec.id, "why")).rejects.toBeInstanceOf(PolicyDeniedError);
    const raw = await readFile(join(lib.root, "audit", "0001.jsonl"), "utf8");
    expect(raw).toContain("set-aside");
    expect(raw).not.toContain(tmp);
  });

  it("N5: no absolute path reaches a project's log in a policy refusal either", async () => {
    const gov = join(lib.root, folder, "governance.yaml");
    await rm(gov);
    await symlink(gov, gov);
    await expect(repo.setAsideMark(pid, "u-0", "why")).rejects.toThrow();
    await writeAttention(lib.root, folder, unrecorded());
    const id = (await repo.attentionMarks(pid))[0]!.id;
    await expect(repo.setAsideMark(pid, id, "why")).rejects.toBeInstanceOf(PolicyDeniedError);
    const all = JSON.stringify(await events());
    expect(all).toContain("Policy could not be evaluated");
    expect(all).not.toContain(tmp);
  });

  it("a mark waiting on this device for the library's lock is not set aside here", async () => {
    const rec = unrecorded();
    await writeOutbox(join(tmp, "config"), lib.id, pid, rec);
    expect((await repo.attentionMarks(pid)).find((m) => m.id === rec.id)).toMatchObject({ kind: "waiting", canSetAside: false });
    await expect(repo.setAsideMark(pid, rec.id, "x")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("N4: delivery is exactly once, whatever the crash", () => {
  const reconnects = async () => (await events()).filter((e) => e.action === "library.reconnect").length;
  const reopenCrashing = async (): Promise<void> => {
    await lib.close();
    lib = await openLibrary(join(tmp, "Lib"), deps());
    await expect(open(lib)).rejects.toBeInstanceOf(SimulatedCrash);
  };

  for (const at of ["before-late-append", "after-late-append"] as const) {
    it(`an outbox entry, crash ${at}: recorded exactly once`, async () => {
      await writeOutbox(join(tmp, "config"), lib.id, pid, unrecorded());
      attentionSeams.crashAt = at;
      await reopenCrashing();
      await reopen();
      expect(await reconnects()).toBe(1);
      expect(await readOutbox(join(tmp, "config"), lib.id)).toEqual([]);
      await reopen();
      expect(await reconnects()).toBe(1);
    });

    it(`a record in the project, crash ${at}: recorded exactly once`, async () => {
      await writeAttention(lib.root, folder, unrecorded());
      attentionSeams.crashAt = at;
      await reopenCrashing();
      await reopen();
      expect(await reconnects()).toBe(1);
      expect(await records()).toEqual([]);
    });
  }

  it("A7: moved into a project that could not take it, crash before the outbox copy was removed, then intact: exactly once", async () => {
    await writeOutbox(join(tmp, "config"), lib.id, pid, unrecorded());
    const seg = join(lib.root, folder, "audit", "0001.jsonl");
    const original = await readFile(seg, "utf8");
    await writeFile(seg, original.replace('"actor":"tester"', '"actor":"forged"'));
    attentionSeams.crashAt = "outbox-moved";
    await reopenCrashing();
    expect(await records()).toHaveLength(1);
    expect(await readOutbox(join(tmp, "config"), lib.id)).toHaveLength(1);
    await writeFile(seg, original);
    await reopen();
    expect(await reconnects()).toBe(1);
    expect(await records()).toEqual([]);
    expect(await readOutbox(join(tmp, "config"), lib.id)).toEqual([]);
  });

  it("the same record in both places, no crash: exactly once", async () => {
    const rec = unrecorded();
    await writeOutbox(join(tmp, "config"), lib.id, pid, rec);
    await writeAttention(lib.root, folder, rec);
    await reopen();
    expect(await reconnects()).toBe(1);
  });
});

describe("N2, N10: anything in the attention folder that is not a well-formed mark is shown once and can be set aside", () => {
  const att = () => join(lib.root, folder, "attention");

  it("a subfolder, a sync client's conflict copy, an oversized file and a link: each listed by name with an opaque id, each set aside by moving it, never deleted or followed", async () => {
    await mkdir(join(att(), "sub"), { recursive: true });
    await writeFile(join(att(), "sub", "inner.txt"), "x");
    const rec = unrecorded();
    await writeFile(join(att(), "abc 2.json"), JSON.stringify(rec));
    const big = `${newAttentionId()}.json`;
    await writeFile(join(att(), big), JSON.stringify({ ...unrecorded({ id: big.slice(0, -5) }), details: { pad: "x".repeat(70 * 1024) } }));
    await writeFile(join(tmp, "outside.txt"), "outside");
    await symlink(join(tmp, "outside.txt"), join(att(), "link"));
    const marks = await repo.attentionMarks(pid);
    expect(marks.map((m) => [m.kind, m.name, m.canSetAside]).sort()).toEqual(
      [
        ["unrecognised", "abc 2.json", true],
        ["unrecognised", big, true],
        ["unrecognised", "link", true],
        ["unrecognised", "sub", true],
      ].sort(),
    );
    for (const m of marks) expect(m.id).toMatch(/^u-[0-9a-f]{32}$/);
    expect(await projectWarnings(repo, pid)).toEqual(["attention-unreadable"]);
    for (const m of marks) expect(await repo.setAsideMark(pid, m.id, `set aside ${m.name}`)).toEqual({ recordedIn: "project" });
    expect(await readdir(att())).toEqual([]);
    expect(await projectWarnings(repo, pid)).toEqual([]);
    const aside = join(lib.root, folder, "attention-set-aside");
    expect(await readdir(aside)).toHaveLength(4);
    // The link was moved as a link (its target untouched); the folder with its content.
    const names = await readdir(aside);
    const kinds = await Promise.all(names.map(async (n) => ((await lstat(join(aside, n))).isSymbolicLink() ? "link" : (await lstat(join(aside, n))).isDirectory() ? "folder" : "file")));
    expect(kinds.sort()).toEqual(["file", "file", "folder", "link"]);
    expect(await readFile(join(tmp, "outside.txt"), "utf8")).toBe("outside");
    const evs = (await events()).filter((e) => e.action === "set-aside");
    expect(evs.map((e) => (e.details!.mark as { entry: string }).entry).sort()).toEqual(["file", "file", "folder", "link"]);
    expect(JSON.stringify(evs)).not.toContain(tmp);
  });

  it("an attention entry that is itself a file is shown and can be set aside", async () => {
    await writeFile(att(), "not a folder");
    const marks = await repo.attentionMarks(pid);
    expect(marks).toEqual([{ id: expect.stringMatching(/^u-/), kind: "unrecognised", name: "attention", canSetAside: true }]);
    await repo.setAsideMark(pid, marks[0]!.id, "a stray file");
    expect(await repo.attentionMarks(pid)).toEqual([]);
    expect(await projectWarnings(repo, pid)).toEqual([]);
  });

  it("a well-formed record set aside is moved, not deleted", async () => {
    const rec = unrecorded();
    await writeAttention(lib.root, folder, rec);
    await repo.setAsideMark(pid, rec.id, "recorded on paper");
    expect(await records()).toEqual([]);
    const aside = await readdir(join(lib.root, folder, "attention-set-aside"));
    expect(aside).toHaveLength(1);
    expect(JSON.parse(await readFile(join(lib.root, folder, "attention-set-aside", aside[0]!), "utf8")).id).toBe(rec.id);
  });
});

describe("N9: outbox leftovers", () => {
  it("R3: a project whose project.json is briefly unreadable is not taken for deleted; its event reaches its own log later", async () => {
    const rec = unrecorded();
    await writeOutbox(join(tmp, "config"), lib.id, pid, rec);
    const pj = join(lib.root, folder, "project.json");
    const body = await readFile(pj);
    await rm(pj);
    let r = await reopen();
    expect((await r.libraryAudit()).events.some((e) => e.details?.attentionId === rec.id)).toBe(false);
    expect(await readOutbox(join(tmp, "config"), lib.id)).toHaveLength(1);
    await writeFile(pj, body);
    r = await reopen();
    expect((await events()).filter((e) => e.details?.attentionId === rec.id)).toHaveLength(1);
    expect(await readOutbox(join(tmp, "config"), lib.id)).toEqual([]);
  });

  it("an entry for a project that no longer exists is recorded in the library's log, then removed (never lost)", async () => {
    const rec = unrecorded();
    await writeOutbox(join(tmp, "config"), lib.id, "0190f0f0-0000-7000-8000-00000000dead", rec);
    let r = await reopen();
    const ev = (await r.libraryAudit()).events.at(-1)!;
    expect(ev).toMatchObject({ action: "library.reconnect", projectId: "0190f0f0-0000-7000-8000-00000000dead", details: { attentionId: rec.id, projectMissing: true, recordedLate: { by: "dev-A" } } });
    expect(await readOutbox(join(tmp, "config"), lib.id)).toEqual([]);
    r = await reopen();
    expect((await r.libraryAudit()).events.filter((e) => e.details?.attentionId === rec.id)).toHaveLength(1);
  });
});

describe("R1: links where the attention folders should be are never followed and can be set aside", () => {
  it("an attention that is a link to a folder outside the project is listed and set aside as a link", async () => {
    const outside = join(tmp, "outside-dir");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "keep.txt"), "keep");
    await symlink(outside, join(lib.root, folder, "attention"));
    const marks = await repo.attentionMarks(pid);
    expect(marks).toEqual([{ id: expect.stringMatching(/^u-/), kind: "unrecognised", name: "attention", canSetAside: true }]);
    await repo.setAsideMark(pid, marks[0]!.id, "a stray link");
    expect(await repo.attentionMarks(pid)).toEqual([]);
    expect(await readdir(outside)).toEqual(["keep.txt"]);
    const aside = await readdir(join(lib.root, folder, "attention-set-aside"));
    expect((await lstat(join(lib.root, folder, "attention-set-aside", aside[0]!))).isSymbolicLink()).toBe(true);
  });

  it("a set-aside folder that is a link is listed; marks go to another real folder; the link can itself be set aside", async () => {
    const outside = join(tmp, "outside-aside");
    await mkdir(outside, { recursive: true });
    await symlink(outside, join(lib.root, folder, "attention-set-aside"));
    const rec = unrecorded();
    await writeAttention(lib.root, folder, rec);
    const marks = await repo.attentionMarks(pid);
    const link = marks.find((m) => m.kind === "unrecognised")!;
    expect(link).toMatchObject({ name: "attention-set-aside", canSetAside: true });
    await repo.setAsideMark(pid, rec.id, "recorded on paper");
    expect(await readdir(outside)).toEqual([]);
    await repo.setAsideMark(pid, link.id, "a stray link");
    expect(await repo.attentionMarks(pid)).toEqual([]);
    expect(await readdir(outside)).toEqual([]);
  });
});
