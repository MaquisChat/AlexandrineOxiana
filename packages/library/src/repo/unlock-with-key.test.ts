/**
 * R796 (ruling 16): an unlock by a key the service carried over the reopen of a library whose folder was gone. It is the
 * unlock from the point where the passphrase has given the key — the same lock counting (R435 a, R443 a), the same add,
 * the same `key.unlock` audit entry and index reload — with the passphrase's check replaced by a check of the key against
 * the project as it is on disk NOW: its key file and `project.json` name the key's id, and the key opens the project's
 * first sealed change line. Anything else is refused and the project stays locked. The caller's buffer is neither
 * zeroed nor kept (the ring stores its own copy).
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auditEvents, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { ProjectLockedError } from "./errors.js";
import { CarriedKeyDoesNotFitError } from "./projects.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-unlock-key-");
});
afterEach(async () => {
  await kit.close();
});

async function sealed(name?: string) {
  const p = await makeProject(kit, undefined, true, name);
  const keyId = p.encryption.keyId!;
  const carried = Buffer.from(kit.ring.get(keyId)!);
  return { p, keyId, carried };
}
const unlocksOf = async (pid: string) => (await auditEvents(kit, kit.repo.getProject(pid))).filter((e) => e.action === "key.unlock").length;
const keyFile = (pid: string) => join(kit.lib.root, kit.repo.getProject(pid).folder, "keys", "project-key.json");

describe("unlockProjectWithKey (R796 ruling 16)", () => {
  it("a key that fits: unlocked, audited as an unlock, the ring holds its own copy; the caller's buffer is untouched", async () => {
    const { p, keyId, carried } = await sealed();
    const before = Buffer.from(carried);
    await kit.repo.lockProject(p.id);
    expect(kit.repo.isUnlocked(p.id)).toBe(false);
    const unlocks = await unlocksOf(p.id);
    await kit.repo.unlockProjectWithKey(p.id, keyId, carried);
    expect(kit.repo.isUnlocked(p.id)).toBe(true);
    expect(kit.ring.get(keyId)).not.toBe(carried);
    expect(Buffer.from(kit.ring.get(keyId)!).equals(before)).toBe(true);
    expect(carried.equals(before)).toBe(true);
    expect(await unlocksOf(p.id)).toBe(unlocks + 1);
  });

  it("R801 (ruling 30, keys review M2): the key.unlock entry of an unlock by a carried key says that no passphrase was entered", async () => {
    const { p, keyId, carried } = await sealed();
    await kit.repo.lockProject(p.id);
    await kit.repo.unlockProjectWithKey(p.id, keyId, carried);
    const unlocks = (await auditEvents(kit, kit.repo.getProject(p.id))).filter((e) => e.action === "key.unlock");
    expect(unlocks.at(-1)!.details).toEqual({ keyCarriedOverReopen: true });
  });

  it("after the library's repository is opened again (the reopen), the carried key unlocks it there", async () => {
    const { p, keyId, carried } = await sealed();
    kit.ring.clear();
    await kit.reopen();
    expect(kit.repo.isUnlocked(p.id)).toBe(false);
    await kit.repo.unlockProjectWithKey(p.id, keyId, carried);
    expect(kit.repo.isUnlocked(p.id)).toBe(true);
  });

  it("a key file that now names another key: refused, the project stays locked, no key added", async () => {
    const a = await sealed("A");
    const b = await sealed("B");
    await kit.repo.lockProject(b.p.id);
    await writeFile(keyFile(b.p.id), await readFile(keyFile(a.p.id)));
    await expect(kit.repo.unlockProjectWithKey(b.p.id, b.keyId, b.carried)).rejects.toBeInstanceOf(CarriedKeyDoesNotFitError);
    expect(kit.repo.isUnlocked(b.p.id)).toBe(false);
    expect(kit.ring.has(b.keyId)).toBe(false);
    // Nor does the other project's key, carried under its own id, fit the project.
    await expect(kit.repo.unlockProjectWithKey(b.p.id, a.keyId, a.carried)).rejects.toBeInstanceOf(CarriedKeyDoesNotFitError);
    expect(kit.repo.isUnlocked(b.p.id)).toBe(false);
  });

  it("the right key id with other bytes: refused by the sealed line's tag; locked", async () => {
    const { p, keyId } = await sealed();
    await kit.repo.lockProject(p.id);
    const unlocks = await unlocksOf(p.id);
    await expect(kit.repo.unlockProjectWithKey(p.id, keyId, randomBytes(32))).rejects.toBeInstanceOf(CarriedKeyDoesNotFitError);
    expect(kit.repo.isUnlocked(p.id)).toBe(false);
    expect(kit.ring.has(keyId)).toBe(false);
    expect(await unlocksOf(p.id)).toBe(unlocks);
  });

  it("a wiped (all-zero) key is refused", async () => {
    const { p, keyId, carried } = await sealed();
    await kit.repo.lockProject(p.id);
    carried.fill(0);
    await expect(kit.repo.unlockProjectWithKey(p.id, keyId, carried)).rejects.toBeInstanceOf(CarriedKeyDoesNotFitError);
    expect(kit.repo.isUnlocked(p.id)).toBe(false);
  });

  it("a lock asked while it runs overtakes it (R435 a): locked, answered as locked", async () => {
    const { p, keyId, carried } = await sealed();
    await kit.repo.lockProject(p.id);
    const unlocking = kit.repo.unlockProjectWithKey(p.id, keyId, carried);
    const locking = kit.repo.lockProject(p.id);
    await expect(unlocking).rejects.toBeInstanceOf(ProjectLockedError);
    await locking;
    expect(kit.repo.isUnlocked(p.id)).toBe(false);
    expect(kit.ring.has(keyId)).toBe(false);
  });
});
