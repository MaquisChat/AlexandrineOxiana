/**
 * FR-784 (R736 2): the job journal's sweep of what a crash during compaction left names its leftovers by the shared
 * predicate of the writer (`isTempNameOf`), so the writer's suffix and this sweep cannot drift apart.
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({ also: undefined as string | undefined }));
vi.mock("./fs/atomic.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./fs/atomic.js")>();
  // The shared predicate, widened by the test to one more name: the journal's sweep must follow it.
  return { ...actual, isTempNameOf: (name: string, destName: string) => name === shared.also || actual.isTempNameOf(name, destName) };
});

const { compactJobJournal, journalPath } = await import("./job-journal.js");

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-journal-temp-"));
});
afterEach(async () => {
  shared.also = undefined;
  await rm(tmp, { recursive: true, force: true });
});

describe("the job journal's compaction sweep uses the writer's shared name predicate (R736 2)", () => {
  it("removes exactly what isTempNameOf names as a temporary file of journal.jsonl", async () => {
    const projectRel = "Projects/P";
    const dir = dirname(journalPath(tmp, projectRel));
    await mkdir(dir, { recursive: true });
    const names = ["journal.jsonl.tmp-0123456789abcdef", "journal.jsonl.tmp-notours", "other.jsonl.tmp-0123456789abcdef"];
    for (const n of names) await writeFile(join(dir, n), "x");
    shared.also = "journal.jsonl.tmp-notours";
    await compactJobJournal(tmp, projectRel, "p", null);
    expect((await readdir(dir)).sort()).toEqual(["other.jsonl.tmp-0123456789abcdef"]);
  });
});
