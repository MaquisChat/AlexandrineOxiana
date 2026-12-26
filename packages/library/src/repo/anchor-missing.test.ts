/**
 * R82 (1): a missing anchor must not hide tampering. A log holding events written by this device,
 * with no anchor for the project, is 'anchor-missing'; a log with no events is never valid.
 */
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary, openLibrary, type Library } from "../library.js";
import { backupIfDue, listBackups } from "../export/backup.js";
import { newAttentionId, readOutbox, writeOutbox } from "./attention.js";
import { appendLibraryAudit } from "./library-audit.js";
import { PolicyDeniedError } from "./errors.js";
import { runMutation } from "./mutate.js";
import { onProjectOpened } from "./repo.js";
import type { RepoCore } from "./state.js";
import { openTestRepo, seams } from "./testing.js";

const FAST = 2 ** 10;
const PASS = "correct horse battery staple";
/** The projects whose opening hooks ran. */
const hooked: string[] = [];
onProjectOpened(async (_repo, id) => void hooked.push(id));

let tmp: string;
let ring: KeyRing;

const deps = (deviceId = "dev-A"): Deps => ({
  clock: () => new Date(),
  deviceId,
  hostname: "host",
  pid: process.pid,
  isPidAlive: () => true,
  appConfigDir: join(tmp, `config-${deviceId}`),
  settleMs: 0,
  setInterval: () => ({}),
  clearInterval: () => {},
});

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-anchor-"));
  ring = new KeyRing();
});
afterEach(async () => {
  seams.crashAt = undefined;
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

async function setup(encrypted = false): Promise<{ root: string; projectId: string; folder: string }> {
  const lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  const repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "t" });
  const { project } = await repo.createProject({ name: "P", governanceYaml: "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\n", encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } });
  await repo.createCollection(project.id, "A");
  await repo.createCollection(project.id, "B");
  await lib.close();
  return { root: lib.root, projectId: project.id, folder: project.folder };
}

async function open(root: string, deviceId = "dev-A", noHeal = false): Promise<{ lib: Library; repo: Awaited<ReturnType<typeof openTestRepo>> }> {
  const lib = await openLibrary(root, deps(deviceId));
  const repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "t", ...(noHeal ? { noHeal: true } : {}) });
  return { lib, repo };
}

async function segments(root: string, folder: string): Promise<string[]> {
  const d = join(root, folder, "audit");
  return (await readdir(d)).sort().map((f) => join(d, f));
}

describe("missing anchor (R82)", () => {
  it("truncated log + deleted anchors: verify fails; a normal open warns and audits anchor-missing; verify then reports it", async () => {
    const { root, projectId, folder } = await setup();
    const [seg] = await segments(root, folder);
    const lines = (await readFile(seg!, "utf8")).split("\n").filter(Boolean);
    await writeFile(seg!, `${lines.slice(0, -1).join("\n")}\n`);
    await rm(join(tmp, "config-dev-A", "audit-anchors.json"));

    let o = await open(root, "dev-A", true);
    let r = await o.repo.verifyAudit(projectId);
    expect(r).toMatchObject({ ok: false, anchored: false, problem: { kind: "anchor-missing" } });
    await o.lib.close();

    o = await open(root);
    expect(o.repo.integrityWarnings).toEqual(expect.arrayContaining([expect.objectContaining({ projectId, kind: "anchor-missing" })]));
    await o.lib.close();
    const audit = await readFile((await segments(root, folder)).at(-1)!, "utf8");
    expect(audit).toContain('"action":"audit.anchor-missing"');

    o = await open(root, "dev-A", true);
    r = await o.repo.verifyAudit(projectId);
    expect(r.ok).toBe(false);
    expect(r.anchored).toBe(true);
    expect(r.alteredAt).toHaveLength(1);
    await o.lib.close();
  });

  it("an empty log is never valid, anchored or not", async () => {
    const { root, projectId, folder } = await setup();
    for (const f of await segments(root, folder)) await writeFile(f, "");
    await rm(join(tmp, "config-dev-A", "audit-anchors.json"));
    const o = await open(root, "dev-A", true);
    expect(await o.repo.verifyAudit(projectId)).toMatchObject({ ok: false, events: 0, problem: { kind: "empty" } });
    await o.lib.close();
  });

  it("a log this device never wrote to, with no anchor here: unverified, not a problem", async () => {
    const { root, projectId } = await setup();
    const o = await open(root, "dev-B", true);
    expect(await o.repo.verifyAudit(projectId)).toMatchObject({ ok: true, anchored: false });
    expect(o.repo.integrityWarnings).toEqual([]);
    await o.lib.close();
  });
});

describe("a project's log that is not here, in a library several computers use (R1176, changes R82)", () => {
  /** Computer A's library: the project of `setup`, and one more whose log shows computer B that another one is there. */
  async function late(encrypted = false): Promise<{ root: string; projectId: string; folder: string; away: string }> {
    const s = await setup(encrypted);
    const o = await open(s.root);
    await o.repo.createProject({ name: "Other", governanceYaml: "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\n", encryption: { enabled: false } });
    await o.lib.close();
    const away = join(tmp, "not-arrived");
    await rename(join(s.root, s.folder, "audit"), away);
    return { ...s, away };
  }

  it("an opening writes no entry of its own, warns each time, and the log that arrives is whole", async () => {
    const { root, projectId, folder, away } = await late();
    const dir = join(root, folder, "audit");
    // A cut-off line elsewhere in the project is tidied up, also without its entry.
    const changes = join(root, folder, "changes");
    const log = join(changes, (await readdir(changes))[0]!);
    const whole = await readFile(log, "utf8");
    await writeFile(log, `${whole}{"id":"cut`);
    for (let i = 0; i < 2; i++) {
      const o = await open(root, "dev-B");
      expect(o.repo.integrityWarnings.filter((w) => w.projectId === projectId).map((w) => w.kind)).toEqual(i === 0 ? ["trimmed-incomplete-audit-line", "empty"] : ["empty"]);
      expect(await readdir(dir).catch(() => [])).toEqual([]);
      expect(await backupIfDue(o.repo, projectId, new Date())).toBeNull();
      expect(await listBackups(o.repo, projectId)).toEqual([]);
      await o.lib.close();
      expect(await readFile(log, "utf8")).toBe(whole);
    }
    await rm(dir, { recursive: true, force: true });
    await rename(away, dir);
    const o = await open(root, "dev-B");
    expect(o.repo.integrityWarnings).toEqual([]);
    await o.repo.createTag(projectId, "harbour");
    expect(await o.repo.verifyAudit(projectId)).toMatchObject({ ok: true, events: 4 });
    await o.lib.close();
  });

  it("a change by the person writes as before, and so does the backup after it", async () => {
    const { root, projectId, folder } = await late();
    const o = await open(root, "dev-B");
    await o.repo.createTag(projectId, "harbour");
    expect(await segments(root, folder)).toHaveLength(1);
    expect(await backupIfDue(o.repo, projectId, new Date())).not.toBeNull();
    await o.lib.close();
  });

  it.each([
    ["a change", false],
    ["an unlock", true],
    ["a refused change", false],
  ])("%s that begins the log: what the opening found stands before it, once, and the check of the log goes on saying so", async (what, encrypted) => {
    const { root, projectId, folder } = await late(encrypted);
    ring.clear();
    let o = await open(root, "dev-B");
    if (what === "an unlock") await o.repo.unlockProject(projectId, PASS);
    else if (what === "a refused change") {
      const { core } = o.repo as unknown as { core: RepoCore };
      await expect(runMutation(core, projectId, { action: "store", store: { identifiable: true, hasLocation: false } }, async () => {})).rejects.toBeInstanceOf(PolicyDeniedError);
    } else await o.repo.createTag(projectId, "harbour");
    if (!encrypted) await o.repo.createTag(projectId, "boat");
    await o.lib.close();
    const log = (await readFile((await segments(root, folder))[0]!, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { action: string; details?: object; decision?: { result: string } });
    expect(log[0]).toMatchObject({ action: "audit.anchor-mismatch" });
    expect(log[0]!.details).toEqual({ kind: "empty", detail: "the audit log is empty; the audit log changed outside the app" });
    expect(log.filter((e) => e.action.startsWith("audit."))).toHaveLength(1);
    expect(log[1]).toMatchObject(what === "an unlock" ? { action: "key.unlock" } : { decision: { result: what === "a change" ? "allow" : "deny" } });
    ring.clear();
    o = await open(root, "dev-B");
    expect(await o.repo.verifyAudit(projectId)).toMatchObject({ ok: false, events: log.length, alteredAt: [expect.any(String)] });
    await o.lib.close();
  });

  it.each(["fails", "is cut off by a crash"])("the first change %s: what the opening found stands before it all the same, once, and changes go on", async (what) => {
    const { root, projectId, folder } = await late();
    const crash = what !== "fails";
    let o = await open(root, "dev-B");
    const { core } = o.repo as unknown as { core: RepoCore };
    if (crash) seams.crashAt = "before-audit";
    const first = runMutation(core, projectId, { action: "store", store: { identifiable: false, hasLocation: false } }, async (tx) => {
      await tx.writeFile(`${folder}/half.txt`, "x");
      if (!crash) throw new Error("disk full");
    });
    await expect(first).rejects.toThrow(crash ? "simulated crash at before-audit" : "disk full");
    seams.crashAt = undefined;
    if (crash) {
      await o.lib.close();
      o = await open(root, "dev-B");
      expect(o.repo.integrityWarnings.map((w) => w.kind)).toEqual(["rolled-back-incomplete-write"]);
    }
    expect(await readdir(join(root, folder))).not.toContain("half.txt");
    await o.repo.createTag(projectId, "harbour");
    await o.lib.close();
    const files = await segments(root, folder);
    expect(files).toHaveLength(1);
    const log = (await readFile(files[0]!, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { seq: number; action: string });
    expect(log.map((e) => [e.seq, e.action])).toEqual([[1, "audit.anchor-mismatch"], [2, "store"]]);
    if (crash) return; // its warning is kept
    o = await open(root, "dev-B");
    expect(o.repo.integrityWarnings).toEqual([]);
    await o.lib.close();
  });

  it("no opening hook runs for it, and none is left out for another project", async () => {
    const { root, projectId } = await late();
    hooked.length = 0;
    const o = await open(root, "dev-B");
    expect(hooked).toEqual(o.repo.listProjects().map((p) => p.id).filter((id) => id !== projectId));
    expect(hooked).toHaveLength(1);
    await o.lib.close();
  });

  it("a note of this computer that waits for it is delivered only once the log is here", async () => {
    const { root, projectId, folder, away } = await late();
    const id = newAttentionId();
    const config = join(tmp, "config-dev-B");
    const peek = await openLibrary(root, deps("dev-B"));
    const libraryId = peek.id;
    await peek.close();
    await writeOutbox(config, libraryId, projectId, { formatVersion: 1, kind: "audit-unrecorded", id, action: "library.reconnect", details: { hint: "host-B:Lib" }, occurredAt: new Date().toISOString(), actor: "t", device: "dev-B", state: "ready", reason: "EIO" });
    await (await open(root, "dev-B")).lib.close();
    expect(await readdir(join(root, folder, "audit")).catch(() => [])).toEqual([]);
    expect((await readOutbox(config, libraryId)).map((e) => e.record.id)).toEqual([id]);
    await rename(away, join(root, folder, "audit"));
    await (await open(root, "dev-B")).lib.close();
    expect(await readOutbox(config, libraryId)).toEqual([]);
  });

  it("the other computer stands in the library's own log only: no entry either", async () => {
    const { root, folder } = await setup();
    const a = await open(root);
    const { core } = a.repo as unknown as { core: RepoCore };
    await appendLibraryAudit(core, { at: new Date().toISOString(), actor: "t", device: "dev-A", action: "store", details: {} });
    await a.lib.close();
    await rm(join(root, folder, "audit"), { recursive: true });
    const b = await open(root, "dev-B");
    expect(b.repo.integrityWarnings.map((w) => w.kind)).toEqual(["empty"]);
    await b.lib.close();
    expect(await readdir(join(root, folder, "audit")).catch(() => [])).toEqual([]);
  });

  it("this computer has a record of the log: recorded as before", async () => {
    const { root, folder } = await late();
    const b = await open(root, "dev-B");
    await b.repo.createTag(b.repo.listProjects().find((p) => p.name === "Other")!.id, "harbour"); // computer A knows of B
    await b.lib.close();
    await (await open(root)).lib.close(); // computer A
    expect(await readFile((await segments(root, folder))[0]!, "utf8")).toContain('"action":"audit.anchor-mismatch"');
  });

  it("one computer whose record of the logs is lost: recorded as before", async () => {
    const { root, folder } = await late();
    await rm(join(tmp, "config-dev-A", "audit-anchors.json"));
    await (await open(root)).lib.close();
    expect(await readFile((await segments(root, folder))[0]!, "utf8")).toContain('"kind":"empty"');
  });
});
