/**
 * FR-783 (R752 M4): whether a lock of a project is pending — asked and waiting for the change in progress — as a question
 * that only reads: the service asks it for every view of a wait (to leave the folder out), so it must create nothing
 * (unlike `lockStopOf`, which makes and keeps the project's lock stop).
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { importChange } from "./repo.js";
import type { RepoCore } from "./state.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-lock-pending-");
});
afterEach(async () => {
  await kit.close();
});

const coreOf = () => (kit.repo as unknown as { core: RepoCore }).core;
const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };

/** A change of `projectId` held in its write turn until `release()`. */
async function heldChange(projectId: string): Promise<{ release: () => void; done: Promise<unknown> }> {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  onTestFinished(() => release()); // let go before afterEach closes the library (R706)
  let entered!: () => void;
  const inside = new Promise<void>((r) => (entered = r));
  const done = importChange(kit.repo, projectId, STORE, async () => {
    entered();
    await gate;
  }, { op: "test.lock-pending" });
  await inside;
  return { release, done };
}

describe("FR-783: a lock's pending state, asked without creating anything", () => {
  it("a project never locked: false, and no lock stop is made", async () => {
    const p = await makeProject(kit, undefined, true, "A");
    const plain = await makeProject(kit, undefined, false, "B");
    expect(kit.repo.lockPending(p.id)).toBe(false);
    expect(kit.repo.lockPending(plain.id)).toBe(false);
    expect(coreOf().lockStops.has(p.id)).toBe(false);
    expect(coreOf().lockStops.has(plain.id)).toBe(false);
  });

  it("an encrypted project with its key: true between the lock's request and its end, false after; nothing created", async () => {
    const p = await makeProject(kit, undefined, true, "A");
    const held = await heldChange(p.id);
    const locking = kit.repo.lockProject(p.id);
    expect(kit.repo.lockPending(p.id)).toBe(true);
    held.release();
    await held.done;
    await locking;
    expect(kit.repo.lockPending(p.id)).toBe(false);
    expect(coreOf().lockStops.has(p.id)).toBe(false);
  });

  it("a project that is not encrypted: false while its lock waits (it has nothing to lock, R717)", async () => {
    const p = await makeProject(kit, undefined, false, "B");
    const held = await heldChange(p.id);
    const locking = kit.repo.lockProject(p.id).catch(() => {});
    expect(kit.repo.lockPending(p.id)).toBe(false);
    held.release();
    await held.done;
    await locking;
    expect(kit.repo.lockPending(p.id)).toBe(false);
  });
});
