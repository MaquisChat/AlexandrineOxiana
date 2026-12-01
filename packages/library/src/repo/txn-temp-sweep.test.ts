/**
 * FR-784: a change killed in the middle of a copy into a folder that already existed (an existing source's `original/`)
 * leaves the copy's temporary file `<name>.tmp-<16 hex>` beside its destination. The marker names that destination
 * before the copy starts (R26), so the roll-back of the marker removes the temporary files of the destinations it names,
 * and the open's sweep of `.tmp/` removes the temporary files of the marker's own copies once the marker is gone. No walk
 * of the library: only the folders the marker names are read. What the sweep may remove is exactly a regular file whose
 * name is a destination's name followed by the writer's suffix; a neighbour, a folder and a symbolic link stay.
 *
 * The kill is the marker's own crash seam: a SimulatedCrash (the change is not rolled back, "as if the process died"),
 * thrown at the seam of a held copy (`sourceTest.before("copy")`), where the temporary file exists.
 */
import { mkdir, mkdtemp, readFile, readdir, lstat, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Provenance, SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { sourceTest } from "../fs/source-stop.js";
import { createLibrary, openLibrary, type Library } from "../library.js";
import type { Repo } from "./index.js";
import { SimulatedCrash, openTestRepo, seams } from "./testing.js";
import type { TxnMarker } from "./txn.js";

const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
`;
const NOW = "2026-11-11T10:00:00.000Z";
const PDF = "%PDF-1.7\nfirst\n%%EOF\n";
const SECOND = "%PDF-1.7\nsecond\n%%EOF\n";
const TITLE = "Interview with Amira Haddad";
const PASS = "pw-fr784";
const TEMP = /\.tmp-[0-9a-f]+$/u;

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;

const mkDeps = (): Deps => ({
  clock: () => new Date(NOW),
  deviceId: "dev-A",
  hostname: "host-A",
  pid: process.pid,
  isPidAlive: () => true,
  appConfigDir: join(tmp, "config"),
  settleMs: 0,
  setInterval: () => ({}),
  clearInterval: () => {},
});
const repoFor = (l: Library = lib): Promise<Repo> => openTestRepo(l, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10 });
const draft = (title: string): SourceDraft => ({
  projectIds: [],
  type: "article-journal",
  title: { variants: [{ lang: "en", kind: "original", value: title }] },
  creators: [],
  identifiers: {},
  caseAttributes: {},
  availability: { status: "available" },
  collectionIds: [],
  tagIds: [],
  participantIds: [],
});
const provenance = (): Provenance => ({ captureMethod: "manual_upload", capturedAt: NOW, tool: { name: "ao", version: "0" }, fileHashes: {}, legal: { status: "public" }, identifiable: false });

const markerNames = async () => (await readdir(join(lib.root, ".tmp")).catch(() => [] as string[])).filter((n) => /^txn-.*\.json$/u.test(n));
const readMarker = async (): Promise<TxnMarker> => {
  const names = await markerNames();
  expect(names).toHaveLength(1);
  return JSON.parse(await readFile(join(lib.root, ".tmp", names[0]!), "utf8")) as TxnMarker;
};
const reopen = async (fresh = false) => {
  await lib.close();
  if (fresh) ring = new KeyRing(); // a new process: every encrypted project is locked
  lib = await openLibrary(lib.root, mkDeps());
  repo = await repoFor();
};

/** Every entry under `dir` (not following links), library-relative, sorted. */
async function walk(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  for (const name of await readdir(dir)) {
    const rel = base ? `${base}/${name}` : name;
    out.push(rel);
    const st = await lstat(join(dir, name));
    if (st.isDirectory()) out.push(...(await walk(join(dir, name), rel)));
  }
  return out.sort();
}
const temps = async () => (await walk(lib.root)).filter((p) => TEMP.test(p));

interface Setup {
  pid: string;
  sid: string;
  /** Library-relative `original/` folder of the source. */
  originals: string;
  firstName: string;
}

async function projectWithSource(encrypted: boolean): Promise<Setup> {
  const pdf = join(tmp, "in.pdf");
  await writeFile(pdf, PDF);
  const pid = (
    await repo.createProject({ name: encrypted ? "Sealed" : "P", governanceYaml: OPEN_GOV, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } })
  ).project.id;
  const sf = await repo.createSource(pid, draft(TITLE), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
  const first = sf.assets[0]!.path;
  return { pid, sid: sf.source.id, originals: first.slice(0, first.lastIndexOf("/")), firstName: first.slice(first.lastIndexOf("/") + 1) };
}

/** The process is killed while copying `kill` (a seam path), in a change adding a second original to the source. */
async function killedDuringCopyOf(s: Setup, kill: (second: string) => string): Promise<void> {
  const second = join(tmp, "second.pdf");
  await writeFile(second, SECOND);
  const at = kill(second);
  sourceTest.before = async (step, path) => {
    if (step === "copy" && path === at) throw new SimulatedCrash("the process was killed in the middle of a copy");
  };
  try {
    await expect(repo.addOriginalAsset(s.pid, s.sid, { fromPath: second, kind: "document", ext: "pdf", label: "second" })).rejects.toBeInstanceOf(SimulatedCrash);
  } finally {
    sourceTest.before = undefined;
  }
}

/** The second original's destination as the marker names it, and the temporary file the kill left beside it. */
async function leftover(s: Setup): Promise<{ dest: string; temp: string }> {
  const m = await readMarker();
  const lines = m.entries.filter((e) => e.kind === "created" && e.path.startsWith(`${s.originals}/`));
  // The copy's line was written before the copy started; no completion line: the copy never finished.
  expect(lines).toHaveLength(1);
  const dest = (lines[0] as { path: string }).path;
  const name = dest.slice(dest.lastIndexOf("/") + 1);
  const inFolder = await readdir(join(lib.root, s.originals));
  const t = inFolder.filter((n) => n.startsWith(`${name}.tmp-`));
  expect(t).toHaveLength(1);
  expect(t[0]).toMatch(/\.tmp-[0-9a-f]{16}$/u);
  expect(inFolder).not.toContain(name);
  return { dest, temp: `${s.originals}/${t[0]!}` };
}

const rolledBack = () => repo.integrityWarnings.filter((w) => w.kind === "rolled-back-incomplete-write");

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr784-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", mkDeps());
  repo = await repoFor();
});
afterEach(async () => {
  sourceTest.before = undefined;
  seams.crashAt = undefined;
  seams.failLook = undefined;
  vi.restoreAllMocks();
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-784: the temporary file of a copy killed in an existing folder is removed when its change is rolled back", () => {
  it("a second original copied into the source's existing original/ folder, killed mid-copy: the reopen rolls the change back and no .tmp- file is left anywhere in the library", async () => {
    const s = await projectWithSource(false);
    await killedDuringCopyOf(s, (second) => second);
    const { temp } = await leftover(s);
    expect(await temps()).toEqual([temp]);
    await reopen();
    // The marker's roll-back, as today.
    expect(await markerNames()).toEqual([]);
    expect(rolledBack().map((w) => w.detail.startsWith("a change interrupted before it was audited was rolled back"))).toEqual([true]);
    expect((await repo.getSource(s.pid, s.sid)).assets).toHaveLength(1);
    // And the leftover is gone: the library holds no temporary file.
    expect(await temps()).toEqual([]);
    expect(await readdir(join(lib.root, s.originals))).toEqual([s.firstName]);
  });

  it("only the leftover goes: a neighbour of another name, a look-alike with a shorter suffix, a folder and a symbolic link with the leftover's pattern stay, and what the link points to is untouched", async () => {
    const s = await projectWithSource(false);
    await killedDuringCopyOf(s, (second) => second);
    const { dest, temp } = await leftover(s);
    const name = dest.slice(dest.lastIndexOf("/") + 1);
    const dir = join(lib.root, s.originals);
    const neighbour = `${s.firstName}.tmp-0123456789abcdef`;
    const short = `${name}.tmp-0123abcd`;
    const folder = `${name}.tmp-1111111111111111`;
    const link = `${name}.tmp-2222222222222222`;
    const outside = join(tmp, "outside.txt");
    await writeFile(outside, "not the library's");
    await writeFile(join(dir, neighbour), "a neighbour");
    await writeFile(join(dir, short), "a look-alike");
    await mkdir(join(dir, folder));
    await writeFile(join(dir, folder, "inside.txt"), "kept");
    await symlink(outside, join(dir, link));
    await reopen();
    expect(await markerNames()).toEqual([]);
    expect((await readdir(dir)).sort()).toEqual([s.firstName, neighbour, short, folder, link].sort());
    expect(await readdir(dir)).not.toContain(temp.slice(temp.lastIndexOf("/") + 1));
    expect(await readFile(join(dir, neighbour), "utf8")).toBe("a neighbour");
    expect(await readFile(join(dir, folder, "inside.txt"), "utf8")).toBe("kept");
    expect((await lstat(join(dir, link))).isSymbolicLink()).toBe(true);
    expect(await readFile(outside, "utf8")).toBe("not the library's");
  });

  it("killed while the change copied source.json aside (its backup in .tmp/): the reopen rolls back, and the backup's temporary file and a marker's temporary file go with the marker", async () => {
    const s = await projectWithSource(false);
    const sourceJson = join(lib.root, (await repo.getSource(s.pid, s.sid)).source.folder, "source.json");
    await killedDuringCopyOf(s, () => sourceJson);
    const m = await readMarker();
    const scratch = (await readdir(join(lib.root, ".tmp"))).filter((n) => TEMP.test(n));
    expect(scratch).toHaveLength(1);
    expect(scratch[0]).toMatch(new RegExp(`^txn-${m.txn}\\.orig-0\\.tmp-[0-9a-f]{16}$`, "u"));
    // A marker's own temporary file, as a kill during its rewrite leaves it.
    await writeFile(join(lib.root, ".tmp", `txn-${m.txn}.json.tmp-abcdefabcdefabcd`), "{}");
    await reopen();
    expect(await markerNames()).toEqual([]);
    expect(rolledBack()).toHaveLength(1);
    expect((await repo.getSource(s.pid, s.sid)).assets).toHaveLength(1);
    expect(await temps()).toEqual([]);
  });

  it("an encrypted project locked at the open: the sweep happens with its roll-back at the open, and nothing said names the file", async () => {
    const s = await projectWithSource(true);
    await killedDuringCopyOf(s, (second) => second);
    const { dest, temp } = await leftover(s);
    const said: string[] = [];
    for (const k of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void said.push(a.map(String).join(" ")));
    }
    await reopen(true);
    expect(repo.isUnlocked(s.pid)).toBe(false);
    expect(await markerNames()).toEqual([]);
    expect(rolledBack()).toHaveLength(1);
    expect(await temps()).toEqual([]);
    const name = dest.slice(dest.lastIndexOf("/") + 1);
    const tempName = temp.slice(temp.lastIndexOf("/") + 1);
    const words = [...said, JSON.stringify(repo.integrityWarnings)].join("\n");
    for (const x of [name, tempName, TITLE]) expect(words).not.toContain(x);
  });

  it("a library opened read-only: no sweep, nothing written; the next writable open sweeps", async () => {
    const s = await projectWithSource(false);
    await killedDuringCopyOf(s, (second) => second);
    const { temp } = await leftover(s);
    await lib.close();
    lib = await openLibrary(lib.root, mkDeps());
    const before = await walk(join(lib.root, "Projects"));
    const ro = await repoFor({ ...lib, mode: "read-only", readOnlyReason: "locked-by-other-device" });
    expect(ro.integrityWarnings.map((w) => w.kind)).toContain("incomplete-write-pending");
    expect(await markerNames()).toHaveLength(1);
    expect(await temps()).toEqual([temp]);
    expect(await walk(join(lib.root, "Projects"))).toEqual(before);
    repo = await repoFor();
    expect(await markerNames()).toEqual([]);
    expect(await temps()).toEqual([]);
  });

  it("a second open after the sweep has nothing to do and no error", async () => {
    const s = await projectWithSource(false);
    await killedDuringCopyOf(s, (second) => second);
    await leftover(s);
    await reopen();
    expect(await temps()).toEqual([]);
    const after = await walk(join(lib.root, "Projects"));
    await reopen();
    expect(await markerNames()).toEqual([]);
    expect(await temps()).toEqual([]);
    expect(await walk(join(lib.root, "Projects"))).toEqual(after);
    expect((await repo.getSource(s.pid, s.sid)).assets).toHaveLength(1);
  });

  it("a leftover that cannot be removed does not hold the roll-back up (R743): the change is rolled back completely, the project takes a new change, the leftover stays and nothing names it", async () => {
    const s = await projectWithSource(false);
    await killedDuringCopyOf(s, (second) => second);
    const { temp } = await leftover(s);
    const said: string[] = [];
    for (const k of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void said.push(a.map(String).join(" ")));
    }
    seams.failLook = temp;
    await reopen();
    // Rolled back as at ed9d4b6: the marker is gone, the warning is the plain "rolled back" one, with no failed step.
    expect(await markerNames()).toEqual([]);
    const w = rolledBack();
    expect(w.map((x) => x.detail.startsWith("a change interrupted before it was audited was rolled back"))).toEqual([true]);
    expect(w[0]!.rollback).toBeUndefined();
    expect(w[0]!.causes).toBeUndefined();
    expect(repo.integrityWarnings.map((x) => x.kind)).toEqual(["rolled-back-incomplete-write"]);
    expect(await repo.pendingWrites()).toEqual([]);
    expect([...said, JSON.stringify(repo.integrityWarnings)].join("\n")).not.toContain(temp.slice(temp.lastIndexOf("/") + 1));
    expect(await temps()).toEqual([temp]);
    // The project takes a new change.
    const third = join(tmp, "third.pdf");
    await writeFile(third, "%PDF-1.7\nthird\n%%EOF\n");
    await repo.addOriginalAsset(s.pid, s.sid, { fromPath: third, kind: "document", ext: "pdf", label: "third" });
    expect((await repo.getSource(s.pid, s.sid)).assets).toHaveLength(2);
    expect(await temps()).toEqual([temp]);
  });

  it("a leftover kept by a roll-back that could not remove it goes at the next roll-back that names the same destination (R743)", async () => {
    const s = await projectWithSource(false);
    await killedDuringCopyOf(s, (second) => second);
    const { temp } = await leftover(s);
    const markerName = (await markerNames())[0]!;
    const markerText = await readFile(join(lib.root, ".tmp", markerName), "utf8");
    seams.failLook = temp;
    await reopen();
    expect(await markerNames()).toEqual([]);
    expect(await temps()).toEqual([temp]);
    seams.failLook = undefined;
    // The same unfinished change found again (as a second copy of its marker would bring it back): its roll-back names
    // the destination again, and this time the leftover can go.
    await writeFile(join(lib.root, ".tmp", markerName), markerText);
    await reopen();
    expect(await markerNames()).toEqual([]);
    expect(await temps()).toEqual([]);
    expect((await repo.getSource(s.pid, s.sid)).assets).toHaveLength(1);
  });
});

/** R736 (1): the leftovers of the library root's fixed names, written outside any governed change. */
describe("FR-784 (R736 1): the temporary leftovers of the library root's fixed names are swept at a writable open", () => {
  const swept = ["tags.json.tmp-0000000000000000", "recovery-warnings.json.tmp-1111111111111111", "library.json.tmp-2222222222222222"];
  // `.lock` is not swept: its writer may be live while the open runs (this process's heartbeat, another process taking
  // the lock). Nor is a look-alike, or a name of another file.
  const kept = [".lock.tmp-3333333333333333", "tags.json.tmp-0123abcd", "other.json.tmp-0123456789abcdef"];
  const plant = async () => {
    for (const n of [...swept, ...kept]) await writeFile(join(lib.root, n), "left by a kill");
  };
  const rootNames = async () => (await readdir(lib.root)).sort();

  it("a writable open removes the leftovers of tags.json, recovery-warnings.json and library.json; a leftover of .lock and every other name stay", async () => {
    await plant();
    await reopen();
    const names = await rootNames();
    for (const n of swept) expect(names).not.toContain(n);
    for (const n of kept) expect(names).toContain(n);
    expect(repo.integrityWarnings).toEqual([]);
  });

  it("a read-only open removes nothing; the next writable open does", async () => {
    await plant();
    await lib.close();
    lib = await openLibrary(lib.root, mkDeps());
    const before = await rootNames();
    for (const n of swept) expect(before).toContain(n);
    await repoFor({ ...lib, mode: "read-only", readOnlyReason: "locked-by-other-device" });
    expect(await rootNames()).toEqual(before);
    repo = await repoFor();
    const after = await rootNames();
    for (const n of swept) expect(after).not.toContain(n);
  });

  it("a leftover that cannot be removed does not fail the open and is said nowhere (as the open's other leftovers); the next open removes it", async () => {
    await plant();
    seams.failLook = swept[0];
    await reopen();
    const names = await rootNames();
    expect(names).toContain(swept[0]);
    for (const n of swept.slice(1)) expect(names).not.toContain(n);
    expect(repo.integrityWarnings).toEqual([]);
    seams.failLook = undefined;
    await reopen();
    expect(await rootNames()).not.toContain(swept[0]);
  });
});
