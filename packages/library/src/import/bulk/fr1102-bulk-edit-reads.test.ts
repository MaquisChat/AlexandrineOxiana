/**
 * FR-1102: changing many entries of the review queue at once reads the queue once, not once (or twice) for each entry.
 * Everything else a bulk edit does is as it was: all entries are checked before anything is written, each source has
 * its own governed and audited change, and a conflict that no entry lists is still queued. Synthetic data only.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { newId, recheckSourceFile, type FieldEvidence, type Project, type SourceDraft, type SourceFile } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_GOV, auditEvents, makeKit, makeProject, type Kit } from "../../export/test-kit.js";
import { NotFoundError, ProjectLockedError } from "../../repo/errors.js";
import { importChange, projectReviewEntries } from "../../repo/repo.js";
import type { ReviewInput } from "../../repo/review.js";
import { bulkEditReview, decideReview } from "./review.js";
import { BatchRefusedError } from "./run.js";

/** The readings of the review queue's file this process makes, counted while `queue.on`; every call passes through unchanged. */
const queue = vi.hoisted(() => ({ on: false, reads: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const out: Record<string, unknown> = { ...real };
  for (const name of ["open", "readFile"] as const) {
    const fn = real[name] as (...a: unknown[]) => unknown;
    out[name] = (...a: unknown[]) => {
      if (queue.on && /[\\/]review[\\/]pending\.jsonl/u.test(String(a[0]))) queue.reads++;
      return fn(...a);
    };
  }
  return { ...out, default: out };
});

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-fr1102-");
});
afterEach(async () => {
  queue.on = false;
  await kit.close();
});

const BATCH = "01919999-0000-7000-8000-00000000c001";
const title = (value: string) => ({ variants: [{ lang: "en", kind: "original" as const, value }] });
const draft = (name: string, extra: Partial<SourceDraft> = {}): SourceDraft => ({
  projectIds: [],
  type: "webpage",
  title: title(name),
  creators: [],
  identifiers: {},
  caseAttributes: {},
  availability: { status: "available" },
  collectionIds: [],
  tagIds: [],
  participantIds: [],
  ...extra,
});
const provenance = () => ({ captureMethod: "manual_upload" as const, capturedAt: kit.clock.now.toISOString(), tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public" as const, basis: "test basis" }, identifiable: false });

const add = (p: Project, name: string, kind: NonNullable<ReviewInput["kind"]> = "import"): Promise<SourceFile> =>
  kit.repo.createSource(p.id, draft(name), [], { provenance: provenance(), reviewItem: { kind, ...(kind === "import" ? { batchId: BATCH } : {}), fields: {}, reasons: ["Its data are uncertain."] } });
const itemOf = async (p: Project, sourceId: string) => (await projectReviewEntries(kit.repo, p.id)).find((e) => e.sourceId === sourceId)!.id;

/** A project with `n` items that wait, and the readings of the queue a change of all of them makes. */
async function readsFor(n: number, encrypted: boolean): Promise<number> {
  const p = await makeProject(kit, OPEN_GOV, encrypted);
  const sources: SourceFile[] = [];
  for (let i = 0; i < n; i++) sources.push(await add(p, `Item ${i}`));
  const items = (await projectReviewEntries(kit.repo, p.id)).map((e) => e.id);
  expect(items).toHaveLength(n);
  queue.reads = 0;
  queue.on = true;
  await bulkEditReview(kit.repo, p.id, items, { type: "report" });
  queue.on = false;
  for (const s of sources) expect((await kit.repo.getSource(p.id, s.source.id)).source.type).toBe("report");
  return queue.reads;
}

describe("a bulk edit of the review queue (FR-1102)", () => {
  it.each([false, true])("reads the queue once, for any number of entries (encrypted: %s)", async (encrypted) => {
    expect([await readsFor(5, encrypted), await readsFor(40, encrypted)]).toEqual([1, 1]);
  });

  it("one entry that cannot be edited stops it before anything is written, with the reason of that entry", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const good = [await add(p, "One"), await add(p, "Two")];
    const done = await add(p, "Decided");
    const other = await add(p, "Of a capture", "verification");
    const [a, b, decided, verification] = await Promise.all([...good, done, other].map((s) => itemOf(p, s.source.id)));
    await decideReview(kit.repo, p.id, decided!, { action: "accept" });
    const before = await Promise.all(good.map((s) => kit.repo.getSource(p.id, s.source.id)));
    const audit = (await auditEvents(kit, p)).length;
    const missing = newId();
    const refused = (id: string) => bulkEditReview(kit.repo, p.id, [a!, id, b!], { type: "report" }).then(() => undefined, (e: unknown) => e as Error & { kind?: string });
    const none = await refused(missing);
    expect(none).toBeInstanceOf(NotFoundError);
    expect(none!.message).toBe(new NotFoundError("Review item", missing).message);
    const finished = await refused(decided!);
    expect(finished).toBeInstanceOf(BatchRefusedError);
    expect(finished).toMatchObject({ message: "This item has already been reviewed.", kind: "finished" });
    const wrongKind = await refused(verification!);
    expect(wrongKind).toBeInstanceOf(BatchRefusedError);
    expect(wrongKind!.message).toBe("This review entry is not an import item; it is reviewed with the source's verification.");
    // A decided entry of another kind: what is said is still that it is not an import item.
    const file = join(kit.lib.root, p.folder, "review", "pending.jsonl");
    const lines = (await readFile(file, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { id: string; status: string });
    await writeFile(file, lines.map((l) => `${JSON.stringify(l.id === verification ? { ...l, status: "resolved" } : l)}\n`).join(""));
    expect((await projectReviewEntries(kit.repo, p.id)).find((e) => e.id === verification)!.status).toBe("resolved");
    expect((await refused(verification!))!.message).toBe(wrongKind!.message);
    // The entries are looked at before the collection is.
    await expect(bulkEditReview(kit.repo, p.id, [a!, missing], { collectionId: newId() })).rejects.toThrow(none!.message);
    expect(await Promise.all(good.map((s) => kit.repo.getSource(p.id, s.source.id)))).toEqual(before);
    expect(await auditEvents(kit, p)).toHaveLength(audit);
  });

  it("every chosen source gets the type, the tag and the collection, in one audited change of its own", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const tag = (await kit.repo.createTag(p.id, "field")).id;
    const collection = (await kit.repo.createCollection(p.id, "Markets")).id;
    const sources = [await add(p, "One"), await add(p, "Two"), await add(p, "Three")];
    const items: string[] = [];
    for (const s of sources) items.push(await itemOf(p, s.source.id));
    await bulkEditReview(kit.repo, p.id, items, { type: "report", tagIds: [tag], collectionId: collection });
    for (const s of sources) expect((await kit.repo.getSource(p.id, s.source.id)).source).toMatchObject({ type: "report", tagIds: [tag], collectionIds: [collection] });
    const edits = (await auditEvents(kit, p)).filter((e) => e.details?.op === "review.bulk-edit");
    expect(edits.map((e) => e.entity?.id)).toEqual(sources.map((s) => s.source.id));
    expect((await projectReviewEntries(kit.repo, p.id)).map((e) => e.status)).toEqual(["pending", "pending", "pending"]);
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
  });

  it("a conflict that no entry lists is still queued by the change of its source", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const s = await add(p, "Rivers and Memory");
    const item = await itemOf(p, s.source.id);
    const at = kit.clock.now.toISOString();
    const evidence: FieldEvidence[] = [
      { field: "/title", value: "Rivers and Memory", source: { kind: "page-dom" }, at },
      { field: "/title", value: "Rivers and Memories", source: { kind: "platform-json" }, at },
    ];
    // As an older build could leave it: the conflict in the source's record, and in no entry.
    const file = join(kit.lib.root, ...s.source.folder.split("/"), "source.json");
    const raw = JSON.parse(await readFile(file, "utf8")) as SourceFile;
    const next = recheckSourceFile({ ...(await kit.repo.getSource(p.id, s.source.id)), fieldEvidence: evidence }, {});
    expect(next.verification["/title"]?.status).toBe("conflict");
    await writeFile(file, JSON.stringify({ ...raw, fieldEvidence: evidence, verification: next.verification }));
    await bulkEditReview(kit.repo, p.id, [item], { type: "report" });
    const pending = (await projectReviewEntries(kit.repo, p.id)).filter((e) => e.sourceId === s.source.id && e.status === "pending");
    expect(pending.map((e) => [e.kind, e.cause?.kind, e.fields])).toEqual([["import", undefined, {}], ["verification", "capture-conflict", { "/title": "conflict" }]]);
  });

  it("a source without a conflict is written without a look at the queue; one with a conflict looks", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const s = await add(p, "Alone");
    const write = async (status?: "unverified" | "conflict") => {
      queue.reads = 0;
      queue.on = true;
      await importChange(kit.repo, p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, async (ops) => {
        const cur = await ops.readSource(s.source.id);
        await ops.writeSource(cur, { ...cur, verification: status ? { "/title": { status, reason: "As a check found it.", checks: [] } } : cur.verification });
        await ops.keepConflictsListed(s.source.id);
      }, { op: "source.update", entity: { type: "source", id: s.source.id } });
      queue.on = false;
      return queue.reads;
    };
    await write("unverified"); // a new report: the source's entries are looked at again
    expect(await write()).toBe(0);
    expect(await write("conflict")).toBeGreaterThan(0);
  });

  it("a locked project is refused as before", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const s = await add(p, "One");
    const item = await itemOf(p, s.source.id);
    await kit.repo.lockProject(p.id);
    await expect(bulkEditReview(kit.repo, p.id, [item], { type: "report" })).rejects.toBeInstanceOf(ProjectLockedError);
  });
});
