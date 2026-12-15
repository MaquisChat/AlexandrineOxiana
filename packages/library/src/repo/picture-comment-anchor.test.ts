import { readFile, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { runMutation, type InternalMutateOptions, type MutateRequest } from "./mutate.js";
import type { RepoCore } from "./state.js";
import { SimulatedCrash, seams } from "./testing.js";

let kit: Kit;
let id: string;
const core = () => (kit.repo as unknown as { core: RepoCore }).core;
const key = () => core().anchorKey(id);
const anchor = async () => (await core().anchors.readAll())[key()]!;
const head = () => core().state(id).audit.head!;
const request = { action: "store", store: { identifiable: false, hasLocation: false } } as const;
const stamp = { v: 1, action: "enable", beforeSha256: "1".repeat(64), afterSha256: "2".repeat(64) };
const carry = { ...stamp, action: "carry", beforeSha256: stamp.afterSha256, afterSha256: "3".repeat(64) };

// Exercise the transaction's handoff to the anchor independently of the rules editor.
function save(pictureComments?: unknown, overrides?: InternalMutateOptions, requests: MutateRequest | MutateRequest[] = request) {
  return runMutation(core(), id, requests, async () => undefined, {
    op: "project.governance",
    entity: { type: "project", id },
    auditDetails: pictureComments === undefined ? {} : { pictureComments },
    ...overrides,
  });
}

beforeEach(async () => {
  kit = await makeKit("ao-picture-anchor-");
  id = (await makeProject(kit)).id;
});

afterEach(async () => {
  seams.crashAt = undefined;
  seams.failAuditAppendFor = undefined;
  await kit.close();
});

it("pins just the committed event's sequence and hash, advances on carry and clears on an unstamped save", async () => {
  expect(await anchor()).not.toHaveProperty("pictureComments");
  const auditDetails = vi.fn(() => ({ pictureComments: stamp, reason: "Synthetic approval" }));
  await save(undefined, { auditDetails });
  expect(auditDetails).toHaveBeenCalledTimes(1);
  const enabled = head();
  const file = JSON.parse(await readFile(core().anchors.path, "utf8"));
  expect(file.formatVersion).toBe(1);
  expect(file.anchors[key()]).toEqual({ ...enabled, at: kit.clock.now.toISOString(), pictureComments: enabled });
  await save(stamp, { op: "other" });
  expect(await anchor()).toEqual({ ...head(), at: kit.clock.now.toISOString(), pictureComments: enabled });
  await save(carry);
  expect((await anchor()).pictureComments).toEqual(head());
  await save();
  expect(await anchor()).toEqual({ ...head(), at: kit.clock.now.toISOString() });
});

it("does not promote a stale pin or rebuild a missing pin when opening a later log", async () => {
  const path = core().anchors.path;
  const original = await readFile(path);
  await save(stamp);
  const earlier = await readFile(path);
  const first = head();
  await save(carry);
  const latest = head();
  await writeFile(path, earlier);
  await kit.reopen();
  expect(await anchor()).toMatchObject({ ...latest, pictureComments: first });
  for (const contents of [original, JSON.stringify({ formatVersion: 1, anchors: {} })]) {
    await writeFile(path, contents);
    await kit.reopen();
    expect(await anchor()).toMatchObject(head());
    expect(await anchor()).not.toHaveProperty("pictureComments");
  }
});

it("leaves the prior pin alone on append failure and on recovery of an interrupted carry", async () => {
  await save(stamp);
  const first = head();
  seams.failAuditAppendFor = id;
  await expect(save(carry)).rejects.toThrow("simulated audit append failure");
  seams.failAuditAppendFor = undefined;
  expect(await anchor()).toMatchObject({ ...first, pictureComments: first });
  seams.crashAt = "before-marker-delete";
  await expect(save(carry)).rejects.toThrow(SimulatedCrash);
  await kit.reopen();
  expect(head().seq).toBeGreaterThan(first.seq);
  expect(await anchor()).toMatchObject({ ...head(), pictureComments: first });
});

it("ignores a malformed pin without breaking ordinary audit checks or another project's entry", async () => {
  const other = (await makeProject(kit)).id;
  const path = core().anchors.path;
  const file = JSON.parse(await readFile(path, "utf8"));
  for (const bad of [null, "text", { ...head(), seq: 0 }, { ...head(), seq: head().seq + 1 }, { ...head(), hash: "bad" }, { ...head(), reason: "text" }]) {
    file.anchors[key()].pictureComments = bad;
    await writeFile(path, JSON.stringify(file));
    expect(await anchor()).not.toHaveProperty("pictureComments");
    expect((await kit.repo.verifyAudit(id)).ok).toBe(true);
  }
  await save(stamp);
  expect((await core().anchors.readAll())[core().anchorKey(other)]).toEqual(file.anchors[core().anchorKey(other)]);
});

it("requires a single project store decision and a well-formed stamp", async () => {
  for (const invalid of [{ v: 2 }, { action: "other" }, { beforeSha256: "bad" }, { afterSha256: 1 }, { afterSha256: stamp.beforeSha256 }, { extra: 1 }]) {
    await save(stamp);
    expect((await anchor()).pictureComments).toEqual(head());
    await save({ ...stamp, ...invalid });
    expect(await anchor()).not.toHaveProperty("pictureComments");
  }
  await save(stamp, { entity: { type: "project", id: "different" } });
  expect(await anchor()).not.toHaveProperty("pictureComments");
  await save(stamp, undefined, { action: "view" });
  expect(await anchor()).not.toHaveProperty("pictureComments");
  await save(stamp, undefined, [request, request]);
  expect(await anchor()).not.toHaveProperty("pictureComments");
});
