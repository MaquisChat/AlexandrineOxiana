/**
 * Line-sealed files and the restore of a backup (F3 fix round 1, R226 a): restore opens and seals again every
 * sealed `.jsonl` line, so it must know every purpose a line can be sealed with. The purposes are declared in
 * ONE place (`sealed-purposes.ts`), and these tests fail if one is used and not declared.
 */
import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { newId } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backupProject, restoreBackup } from "../export/backup.js";
import { OPEN_GOV, PSEUDO_GOV, addSource, makeKit, makeProject, walk, type Kit } from "../export/test-kit.js";
import type { WorkCandidate } from "../find/candidates.js";
import { appendFindEntries, readFindQueue, readFindQueueDetailed } from "../find/queue-store.js";
import type { FindEntry } from "../find/types.js";
import { encryptBytes, sealLine } from "./io.js";
import { listSchedules, pauseSchedule, projectDataKey, recordScheduleOutcome, resumeSchedule, setSchedule } from "./repo.js";
import { SchedulesNewerError, type ProfileSchedule } from "./schedules.js";
import * as purposes from "./sealed-purposes.js";
import { SEALED_LINE_PURPOSES } from "./sealed-purposes.js";
import type { RepoCore } from "./state.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-restore-sealed-");
});
afterEach(async () => {
  await kit.close();
});
const coreOf = () => (kit.repo as unknown as { core: RepoCore }).core;

const NOW = "2026-11-13T10:00:00.000Z";
const candidate: WorkCandidate = { id: "cand-1", title: "Zorblatt Grammar of Habitus", creators: [{ role: "author", family: "Quillfeather", given: "Mirabel" }], type: "book", identifiers: { doi: "10.9999/zorblatt" }, providers: ["crossref"] };
const entry = (projectId: string, extra: Partial<FindEntry> = {}): FindEntry => ({
  id: newId(),
  projectId,
  typed: "Quillfeather, Zorblatt Grammar",
  state: "record-complete",
  createdAt: NOW,
  updatedAt: NOW,
  attempts: 1,
  ...extra,
});

// Match the prefix up to the exempt literal so another occurrence in the same file is still checked.
const NON_PURPOSE_LITERALS = new Map([
  // The packaged executable in BUNDLE_LAYOUT.jobLauncher.
  ["resources.ts", { prefix: /^export const BUNDLE_LAYOUT = \{\r?\n  jobLauncher: /mu, literal: '"ao-job-launcher"' }],
  // The provider recorded in the captured page-text derivation.
  ["capture/browser-capture.ts", { prefix: /^[\t ]*derivation\s*:\s*\{\s*parents\s*:\s*\[\s*parent\s*\.\s*id\s*\]\s*,\s*operation\s*:\s*"page-text"\s*,\s*provider\s*:\s*(?="ao-library"\s*,\s*ranAt\s*:\s*"local")/mu, literal: '"ao-library"' }],
  // The temporary directory made by the page-text worker test seam.
  ["capture/page-text-testing.ts", { prefix: /^[\t ]*const\s+dir\s*=\s*await\s+mkdtemp\s*\(\s*join\s*\(\s*tmpdir\s*\(\s*\)\s*,\s*(?="ao-page-text-held-"\s*(?:,\s*)?\)\s*(?:,\s*)?\)\s*;)/mu, literal: '"ao-page-text-held-"' }],
]);

function* sourcePurposeCandidates(file: string, text: string) {
  const exemption = NON_PURPOSE_LITERALS.get(file.replaceAll("\\", "/"));
  const prefix = exemption?.prefix.exec(text);
  for (const match of text.matchAll(/["'`](ao-[a-z][a-z-]*)["'`]/gu)) {
    if (prefix && match.index === prefix.index + prefix[0].length && match[0] === exemption?.literal) continue;
    yield match[1]!;
  }
}

describe("the purposes of line-sealed files are declared in one place", () => {
  it("every purpose constant that is exported is in the list restore goes through, and the list holds nothing else", async () => {
    const exported = Object.entries(purposes)
      .filter(([k]) => k.startsWith("PURPOSE_"))
      .map(([, v]) => v as string);
    expect(exported.length).toBeGreaterThanOrEqual(5);
    expect([...SEALED_LINE_PURPOSES].sort()).toEqual([...exported].sort());
    expect(new Set(SEALED_LINE_PURPOSES).size).toBe(SEALED_LINE_PURPOSES.length);
    expect(SEALED_LINE_PURPOSES).toEqual(expect.arrayContaining(["ao-changes", "ao-review", "ao-import-journal", "ao-watch-register", "ao-find-queue"]));
  });

  it("every purpose a line of the project is sealed with, as written in the source, is in the list (or is on the short list of things that are not project lines)", async () => {
    const { glob } = await import("node:fs/promises");
    const root = join(import.meta.dirname, "..");
    // Not lines a restore re-seals: `ao-jobs` seals `<Project>/jobs/journal.jsonl`, a project file, but a restore
    // REMOVES `jobs/` from the copy before it rewrites any line (restore.ts, "the copy starts with no jobs", R31;
    // pinned by backup.test.ts). If a restore ever keeps `jobs/`, `ao-jobs` must be listed in sealed-purposes.ts.
    // The others are seals of other kinds, not lines of a project's files.
    const NOT_PROJECT_LINES = new Set(["ao-jobs", "ao-browser-extension", "ao-withheld", "ao-worker"]);
    const found = new Map<string, string>();
    for await (const f of glob("**/*.ts", { cwd: root })) {
      if (f.endsWith(".test.ts") || f.includes("sealed-purposes") || f.endsWith("test-kit.ts")) continue;
      const text = await readFile(join(root, f), "utf8");
      for (const purpose of sourcePurposeCandidates(f, text)) found.set(purpose, f);
    }
    const unknown = [...found].filter(([p]) => !SEALED_LINE_PURPOSES.includes(p) && !NOT_PROJECT_LINES.has(p));
    expect(unknown).toEqual([]);
  });

  it.each([
    ["capture/browser-capture.ts", '      derivation: { parents: [parent.id], operation: "page-text", provider: "ao-library", ranAt: "local" },', '\tderivation: {\n\t  parents: [parent.id],\n\t  operation: "page-text",\n\t  provider :  "ao-library",\n\t  ranAt: "local"\n\t},', "ao-library"],
    ["capture/page-text-testing.ts", '  const dir = await mkdtemp(join(tmpdir(), "ao-page-text-held-"));', '\tconst dir  = await mkdtemp(\n\t  join(tmpdir(), "ao-page-text-held-"),\n\t);', "ao-page-text-held-"],
  ])("checks purpose literals in %s across paths and formatting", (file, exemptLine, formatted, purpose) => {
    expect([...sourcePurposeCandidates(file, exemptLine)]).toEqual([]);
    expect([...sourcePurposeCandidates(file, `${exemptLine}\nsealLine(key, keyId, projectId, line, "${purpose}");`)]).toEqual([purpose]);
    expect([...sourcePurposeCandidates("another.ts", exemptLine)]).toEqual([purpose]);
    expect([...sourcePurposeCandidates(file.replaceAll("/", "\\"), exemptLine)]).toEqual([]);
    expect([...sourcePurposeCandidates(file, formatted)]).toEqual([]);
  });
});

describe("a backup of an encrypted project that holds a find queue or a watch register restores", () => {
  it("the find queue reads after the restore: entries intact, sealed under the new project id, nothing in the clear", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true, "Queued");
    const sf = await addSource(kit, p, { title: "A source" });
    const a = entry(p.id, { candidates: [candidate], sourceId: sf.source.id });
    const b = entry(p.id, { typed: "Mirabel Quillfeather", state: "choose-person" });
    await appendFindEntries(coreOf(), p.id, [a, b], "add");
    await appendFindEntries(coreOf(), p.id, [{ ...a, attempts: 2 }], "update");
    const r = await backupProject(kit.repo, p.id);
    const restored = await restoreBackup(kit.repo, r.path);
    expect(restored.projectId).not.toBe(p.id);
    const q = await readFindQueue(coreOf(), restored.projectId); // opens each line under the NEW project id
    expect([...q.keys()].sort()).toEqual([a.id, b.id].sort());
    const newSource = kit.repo.listSourceIds(restored.projectId)[0]!;
    // The entry says the new project, and the new source: what a reader of the copy needs (restore rewrites every id it knows, inside sealed lines too).
    expect(q.get(a.id)).toEqual({ ...a, attempts: 2, projectId: restored.projectId, sourceId: newSource });
    expect(q.get(b.id)).toEqual({ ...b, projectId: restored.projectId });
    expect((await readFindQueueDetailed(coreOf(), restored.projectId)).unreadableLines).toBe(0);
    const file = join(kit.lib.root, kit.repo.getProject(restored.projectId).folder, "find", "queue.jsonl");
    const raw = await readFile(file, "utf8");
    for (const w of ["Quillfeather", "Zorblatt", "Mirabel", "Habitus", "crossref"]) expect(raw).not.toContain(w);
    for (const l of raw.split("\n").filter(Boolean)) expect(Object.keys(JSON.parse(l) as object).sort()).toEqual(["alg", "ct", "keyId", "nonce", "v"]);
    // The original is as it was.
    expect((await readFindQueue(coreOf(), p.id)).get(a.id)).toMatchObject({ projectId: p.id, attempts: 2 });
  });

  it("the watch register reads after the restore", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true, "Watched");
    const sf = await addSource(kit, p, { title: "From the folder" });
    const watchId = newId();
    const e = { key: "Fieldnotes/Café Lumière.pdf", file: "Fieldnotes/Café Lumière.pdf", sourceId: sf.source.id, sha256: "a".repeat(64), size: 10, mtimeNs: "1763000000123456789", state: "in-library" as const, at: NOW };
    await kit.repo.recordWatchedFiles(p.id, watchId, [e]);
    const r = await backupProject(kit.repo, p.id);
    const restored = await restoreBackup(kit.repo, r.path);
    const reg = await kit.repo.watchRegister(restored.projectId, watchId);
    expect([...reg.values()]).toEqual([{ ...e, sourceId: kit.repo.listSourceIds(restored.projectId)[0]! }]);
    const raw = await readFile(join(kit.lib.root, kit.repo.getProject(restored.projectId).folder, "watched", `${watchId}.jsonl`), "utf8");
    expect(raw).not.toContain("Lumière");
  });

  it("a plain project with a find queue still restores (its entries say the new project)", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Plain");
    const a = entry(p.id, { candidates: [candidate] });
    await appendFindEntries(coreOf(), p.id, [a], "add");
    const r = await backupProject(kit.repo, p.id);
    const restored = await restoreBackup(kit.repo, r.path);
    expect((await readFindQueue(coreOf(), restored.projectId)).get(a.id)).toEqual({ ...a, projectId: restored.projectId });
  });

  it("a queue with a line nobody can read (a newer build's) is restored as it is, the line kept and still unreadable; a torn last line is not an error", async () => {
    for (const encrypted of [false, true]) {
      const p = await makeProject(kit, encrypted ? PSEUDO_GOV : OPEN_GOV, encrypted, encrypted ? "Junk E" : "Junk P");
      const a = entry(p.id);
      await appendFindEntries(coreOf(), p.id, [a], "add");
      const file = join(kit.lib.root, p.folder, "find", "queue.jsonl");
      await appendFile(file, "not json at all\n");
      if (encrypted) await appendFile(file, `${JSON.stringify({ v: 1, alg: "aes-256-gcm", keyId: "k", nonce: "AAAA", ct: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" })}\n`);
      await appendFile(file, '{"id":"half');
      const r = await backupProject(kit.repo, p.id);
      const restored = await restoreBackup(kit.repo, r.path);
      const d = await readFindQueueDetailed(coreOf(), restored.projectId);
      expect([...d.entries.keys()]).toEqual([a.id]);
      expect(d.unreadableLines).toBe(encrypted ? 2 : 1);
      const copy = await readFile(join(kit.lib.root, kit.repo.getProject(restored.projectId).folder, "find", "queue.jsonl"), "utf8");
      expect(copy).toContain("not json at all\n");
    }
    expect((await readdir(join(kit.lib.root, "Projects"))).length).toBe(4);
  });
});

describe("restore says what it copied unread (R226 / F3 round 2, M10)", () => {
  const foreign = (projectId: string, purpose: string) => sealLine(randomBytes(32), "foreign-key", projectId, JSON.stringify({ any: "thing" }), purpose);
  const regEntry = (sourceId: string) => ({ key: "a.pdf", file: "a.pdf", sourceId, sha256: "a".repeat(64), size: 10, mtimeNs: "1763000000123456789", state: "in-library" as const, at: NOW });

  it("a result with nothing unread says zero in both kinds", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true, "Clean");
    await appendFindEntries(coreOf(), p.id, [entry(p.id)], "add");
    const r = await backupProject(kit.repo, p.id);
    expect((await restoreBackup(kit.repo, r.path)).linesCopiedUnread).toEqual({ findQueue: 0, watchRegister: 0 });
  });

  for (const encrypted of [false, true]) {
    it(`find queue lines restore cannot open are copied verbatim and counted; a torn last piece is not a line (${encrypted ? "sealed" : "plain"})`, async () => {
      const p = await makeProject(kit, encrypted ? PSEUDO_GOV : OPEN_GOV, encrypted, encrypted ? "QU E" : "QU P");
      const a = entry(p.id);
      await appendFindEntries(coreOf(), p.id, [a], "add");
      const file = join(kit.lib.root, p.folder, "find", "queue.jsonl");
      const bad = encrypted ? [foreign(p.id, "ao-find-queue"), foreign(p.id, "ao-find-queue"), "not json"] : ["not json", "{also not"];
      await appendFile(file, bad.map((l) => `${l}\n`).join(""));
      await appendFile(file, '{"id":"half');
      const r = await backupProject(kit.repo, p.id);
      const restored = await restoreBackup(kit.repo, r.path);
      expect(restored.linesCopiedUnread).toEqual({ findQueue: bad.length, watchRegister: 0 });
      const copy = (await readFile(join(kit.lib.root, kit.repo.getProject(restored.projectId).folder, "find", "queue.jsonl"), "utf8")).split("\n");
      for (const l of bad) expect(copy).toContain(l);
      expect([...(await readFindQueue(coreOf(), restored.projectId)).keys()]).toEqual([a.id]);
    });

    it(`a watch register is treated as the queue is: lines restore cannot open are copied verbatim and counted, and a file ALL of whose lines fail still restores (${encrypted ? "sealed" : "plain"})`, async () => {
      const p = await makeProject(kit, encrypted ? PSEUDO_GOV : OPEN_GOV, encrypted, encrypted ? "WR E" : "WR P");
      const sf = await addSource(kit, p, { title: "From the folder" });
      const w1 = newId();
      const w2 = newId();
      await kit.repo.recordWatchedFiles(p.id, w1, [regEntry(sf.source.id)]);
      const bad1 = encrypted ? [foreign(p.id, "ao-watch-register")] : ["not json"];
      await appendFile(join(kit.lib.root, p.folder, "watched", `${w1}.jsonl`), bad1.map((l) => `${l}\n`).join(""));
      // A second register in which EVERY line fails to open (the project's key opens everything else).
      const bad2 = encrypted ? [foreign(p.id, "ao-watch-register"), foreign(p.id, "ao-watch-register")] : ["x", "{y", "[z"];
      await writeFile(join(kit.lib.root, p.folder, "watched", `${w2}.jsonl`), bad2.map((l) => `${l}\n`).join(""), { mode: 0o600 });
      const r = await backupProject(kit.repo, p.id);
      const restored = await restoreBackup(kit.repo, r.path);
      expect(restored.linesCopiedUnread).toEqual({ findQueue: 0, watchRegister: bad1.length + bad2.length });
      const dir = join(kit.lib.root, kit.repo.getProject(restored.projectId).folder, "watched");
      const copy2 = (await readFile(join(dir, `${w2}.jsonl`), "utf8")).split("\n").filter(Boolean);
      expect(copy2).toEqual(bad2);
      expect((await readFile(join(dir, `${w1}.jsonl`), "utf8")).split("\n")).toEqual(expect.arrayContaining(bad1));
      expect([...(await kit.repo.watchRegister(restored.projectId, w1)).keys()]).toEqual(["a.pdf"]);
      await mkdir(dir, { recursive: true });
    });
  }

  it("every other sealed file stays strict: an unreadable sealed line in the review queue still refuses the restore", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true, "Strict");
    await mkdir(join(kit.lib.root, p.folder, "review"), { recursive: true });
    await writeFile(join(kit.lib.root, p.folder, "review", "pending.jsonl"), `${foreign(p.id, "ao-review")}\n`, { mode: 0o600 });
    const r = await backupProject(kit.repo, p.id);
    await expect(restoreBackup(kit.repo, r.path)).rejects.toThrow(/cannot be read/u);
  });
});

describe("a restored copy's scheduled checks come back paused (T2 review, coordinator's ruling 5)", () => {
  const IG = "https://www.instagram.com/fake.dancer/";
  const TT = "https://www.tiktok.com/@someone.else";
  const NEEDLES = ["instagram.com", "fake.dancer", "tiktok.com", "someone.else", "Fake Dancer Studio Title", "Public task basis-QX"];
  const scheduleFile = (projectId: string, encrypted: boolean) =>
    join(kit.lib.root, kit.repo.getProject(projectId).folder, encrypted ? "schedules.json.enc" : "schedules.json");

  for (const encrypted of [false, true]) {
    it(`after a backup and a restore, every schedule of the copy is paused with no resume instant; the original's are unchanged (${encrypted ? "sealed" : "plain"})`, async () => {
      const p = await makeProject(kit, OPEN_GOV, encrypted, encrypted ? "Sched E" : "Sched P");
      const a = await setSchedule(kit.repo, p.id, { url: IG, every: "weekly", options: { since: "2026-01-01" }, title: "Fake Dancer Studio Title", legalBasis: "Public task basis-QX" });
      await recordScheduleOutcome(kit.repo, p.id, a.id, { kind: "refused", at: NOW, reason: "Protocol expired" }, { trigger: "scheduled" });
      const b = await setSchedule(kit.repo, p.id, { url: TT, every: "daily", options: {} });
      await pauseSchedule(kit.repo, p.id, b.id);
      await resumeSchedule(kit.repo, p.id, b.id);
      const original = await listSchedules(kit.repo, p.id);
      expect(original.map((x) => [x.paused, x.resumedAt !== undefined])).toEqual([
        [false, false],
        [false, true],
      ]);
      const r = await backupProject(kit.repo, p.id);
      const restored = await restoreBackup(kit.repo, r.path);
      const copy = await listSchedules(kit.repo, restored.projectId);
      const paused = original.map((x) => {
        const c: ProfileSchedule = { ...x, paused: true };
        delete c.resumedAt;
        return c;
      });
      expect(copy).toEqual(paused);
      expect(copy.every((x) => !("resumedAt" in x))).toBe(true);
      expect(await listSchedules(kit.repo, p.id)).toEqual(original);
      if (encrypted) {
        // Nothing of a schedule in the clear anywhere under the library.
        for (const f of await walk(kit.lib.root)) {
          const raw = await readFile(join(kit.lib.root, f)).catch(() => null);
          if (raw) for (const t of NEEDLES) expect(raw.includes(Buffer.from(t)), `${t} in ${f}`).toBe(false);
        }
        expect((await readdir(join(kit.lib.root, kit.repo.getProject(restored.projectId).folder))).filter((n) => n.startsWith("schedules"))).toEqual(["schedules.json.enc"]);
      }
    });

    it(`a schedules file the read refuses (unreadable, newer, not decryptable) is restored byte for byte, and reads in the copy as it did (${encrypted ? "sealed" : "plain"})`, async () => {
      const bodies: Array<[string, string, (e: unknown) => void]> = [
        ["unreadable", "{ not json", (e) => expect((e as Error).message).toBe("The scheduled checks of this project could not be read")],
        ["newer", JSON.stringify({ formatVersion: 2, schedules: [{ id: "x", url: IG, paused: false, future: true }] }), (e) => expect(e).toBeInstanceOf(SchedulesNewerError)],
      ];
      if (encrypted) bodies.push(["sealed under another key", "", (e) => expect((e as Error).message).toBe("The scheduled checks of this project could not be read")]);
      for (const [what, body, check] of bodies) {
        const p = await makeProject(kit, OPEN_GOV, encrypted, `${encrypted ? "Bad E" : "Bad P"} ${what}`);
        await setSchedule(kit.repo, p.id, { url: IG, every: "weekly", options: {} });
        const k = projectDataKey(kit.repo, p.id);
        const bytes =
          what === "sealed under another key" ? await encryptBytes(randomBytes(32), k!.keyId, JSON.stringify({ formatVersion: 1, schedules: [] })) : k ? await encryptBytes(k.key, k.keyId, body) : Buffer.from(body);
        await writeFile(scheduleFile(p.id, encrypted), bytes, { mode: 0o600 });
        const r = await backupProject(kit.repo, p.id);
        const restored = await restoreBackup(kit.repo, r.path);
        expect(await readFile(scheduleFile(restored.projectId, encrypted)), what).toEqual(Buffer.from(bytes));
        check(await listSchedules(kit.repo, restored.projectId).catch((e: unknown) => e));
      }
    });
  }
});
