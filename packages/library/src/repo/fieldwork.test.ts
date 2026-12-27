/**
 * Fieldwork changes (R97, Task 36): governed update of participants, sessions and consent records,
 * consent withdrawal (audited; linked sources flagged for review, never deleted), and deletion of a
 * participant or session only when nothing links to it. Plus protocol approval documents (spec 6.3(9)).
 */
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCATION_NEEDS_ENCRYPTION, LOCATION_NEEDS_ENCRYPTION_UNREAD, LOCATION_REFUSAL, LOCATION_UNREAD_REFUSAL, type AuditEvent, type Provenance, type SourceDraft } from "@ao/core";
import { setExifReaderForTests } from "../extract/exif.js";
import { HALF_PLACE, damagedPhoto, placePhoto } from "../extract/place-testing.js";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { decryptStream } from "../crypto/format.js";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary, type Library } from "../library.js";
import { attachConsentDocument, reconcileConsentDocuments } from "../consent-docs.js";
import { buildCameraTiff, tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { mkdir, truncate } from "node:fs/promises";
import { openRepo } from "./repo.js";
import { addProtocolDocuments, listProtocolDocuments, protocolSeams } from "../protocol-docs.js";
import { seams } from "./seams.js";
import { FieldworkInUseError, InvalidInputError, NotFoundError, PolicyDeniedError, type Repo } from "./index.js";
import { decryptBytes, sealLine } from "./io.js";
import type { ReviewEntry } from "./review.js";
import { backupProject, restoreBackup } from "../export/backup.js";
import { decideReview } from "../import/bulk/review.js";
import { flagLateLinkedSources, reviewListIsOlder } from "./fieldwork.js";
import type { RepoCore } from "./state.js";
import { runMutation } from "./mutate.js";
import type { NewSourceInput } from "./sources.js";
import { createSourcesRefusing, projectDataKey, projectReviewEntries, setProjectTimeZone, updateSourceRechecked } from "./repo.js";
import { openTestRepo } from "./testing.js";

const FAST = 2 ** 10;
const NOW = "2026-11-09T14:30:00.000Z";
const PASS = "correct horse battery staple";

/** Unencrypted project holding identifiable data without pseudonymized names. */
const IDENT_PLAIN_GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
captureMethods: [manual_upload]
`;

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let pid: string;
let pdf: string;

function mkDeps(): Deps {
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

function draft(over: Partial<SourceDraft> = {}): SourceDraft {
  return {
    projectIds: [],
    type: "interview",
    title: { variants: [{ lang: "en", kind: "original", value: "Interview one" }] },
    creators: [],
    identifiers: {},
    caseAttributes: {},
    availability: { status: "available" },
    collectionIds: [],
    tagIds: [],
    participantIds: [],
    ...over,
  };
}

function provenance(): Provenance {
  return {
    captureMethod: "manual_upload",
    capturedAt: NOW,
    tool: { name: "ao", version: "0.0.0" },
    fileHashes: {},
    legal: { status: "consented" },
    identifiable: true,
  };
}

async function auditEvents(projectFolder: string): Promise<AuditEvent[]> {
  const dir = join(lib.root, projectFolder, "audit");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  }
  return out;
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fieldwork-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", mkDeps());
  repo = await openTestRepo(lib, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: FAST });
  pid = (await repo.createProject({ name: "Field", governanceYaml: IDENT_PLAIN_GOV, encryption: { enabled: false } })).project.id;
  pdf = join(tmp, "input.pdf");
  await writeFile(pdf, "%PDF-1.7\nconsent form\n%%EOF\n");
});

afterEach(async () => {
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

const folder = () => repo.getProject(pid).folder;

describe("fieldwork updates (R97)", () => {
  it("updates a participant's details; the code never changes (R117 C1)", async () => {
    const p = await repo.createParticipant(pid, {});
    const u = await repo.updateParticipant(pid, p.id, { details: { name: "Rosa Quispe" }, legalBasis: "consent" });
    expect(u).toMatchObject({ id: p.id, code: "P-001", details: { name: "Rosa Quispe" } });
    await expect(repo.updateParticipant(pid, p.id, { code: "P-100" })).rejects.toThrow(/cannot be changed/);
    // The same code again is not a change.
    await repo.updateParticipant(pid, p.id, { code: "P-001" });
    const cleared = await repo.updateParticipant(pid, p.id, { details: null });
    expect(cleared.details).toBeUndefined();
    expect((await repo.getFieldwork(pid)).participants.find((x) => x.id === p.id)!.code).toBe("P-001");
    await expect(repo.updateParticipant(pid, "0190f0f0-0000-7000-8000-000000000000", { details: null })).rejects.toBeInstanceOf(NotFoundError);
    const ops = (await auditEvents(folder())).map((e) => e.details?.op);
    expect(ops.filter((o) => o === "participant.update")).toHaveLength(3);
  });

  it("updates a session (date, place, participants) and checks the participants exist", async () => {
    const p = await repo.createParticipant(pid, {});
    const s = await repo.createSession(pid, { date: "2026-03-14", place: "Lima", legalBasis: "consent" });
    const u = await repo.updateSession(pid, s.id, { date: "2026-03-15", participantIds: [p.id], place: null, notes: "second visit", legalBasis: "consent" });
    expect(u).toMatchObject({ id: s.id, date: "2026-03-15", participantIds: [p.id], notes: "second visit" });
    expect(u.place).toBeUndefined();
    await expect(repo.updateSession(pid, s.id, { participantIds: ["0190f0f0-0000-7000-8000-000000000000"] })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("updates a consent record (scope, expiry, document) but not once withdrawn", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const u = await repo.updateConsent(pid, c.id, { scope: "audio and video", expires: "2027-03-14" });
    expect(u).toMatchObject({ scope: "audio and video", expires: "2027-03-14" });
    await repo.withdrawConsent(pid, c.id);
    await expect(repo.updateConsent(pid, c.id, { scope: "anything" })).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("consent documents (dropped onto a consent record)", () => {
  it("stores the document as an identifiable source linked to the participant and records its asset on the consent", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const r = await attachConsentDocument(repo, pid, c.id, pdf);
    const sf = await repo.getSource(pid, r.sourceId);
    expect(sf.source.participantIds).toEqual([p.id]);
    expect(sf.source.provenance.identifiable).toBe(true);
    expect(sf.assets.map((a) => a.id)).toContain(r.assetId);
    expect(r.consent.documentAssetId).toBe(r.assetId);
    expect((await repo.getFieldwork(pid)).consents[0]!.documentAssetId).toBe(r.assetId);
    await repo.withdrawConsent(pid, c.id);
    await expect(attachConsentDocument(repo, pid, c.id, pdf)).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("consent withdrawal (R97)", () => {
  it("marks the record withdrawn, flags every linked source for review, deletes nothing, and is audited", async () => {
    const p = await repo.createParticipant(pid, {});
    const other = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const a = await repo.createSource(pid, draft(), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    const b = await repo.createSource(pid, draft({ title: { variants: [{ lang: "en", kind: "original", value: "Other" }] } }), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    await repo.linkSourceToFieldwork(pid, a.source.id, { participantIds: [p.id] });
    await repo.linkSourceToFieldwork(pid, b.source.id, { participantIds: [other.id] });

    const r = await repo.withdrawConsent(pid, c.id, { reason: "asked by phone" });
    expect(r.consent.withdrawn).toEqual({ at: NOW, reason: "asked by phone" });
    expect(r.flaggedSourceIds).toEqual([a.source.id]);

    // Nothing deleted: both sources and their files are still there.
    expect(repo.listSourceIds(pid).sort()).toEqual([a.source.id, b.source.id].sort());
    expect((await repo.getSource(pid, a.source.id)).assets).toHaveLength(1);
    const review = (await projectReviewEntries(repo, pid)).filter((e) => e.status === "pending");
    expect(review.map((e) => e.sourceId)).toEqual([a.source.id]);
    expect(review[0]!.reasons.join(" ")).toMatch(/consent .*withdrawn/i);

    const ev = (await auditEvents(folder())).filter((e) => e.details?.op === "consent.withdraw");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.entity).toEqual({ type: "consent", id: c.id });
    expect(ev[0]!.details).toMatchObject({ flaggedSources: 1 });

    // A second withdrawal changes nothing.
    await expect(repo.withdrawConsent(pid, c.id)).rejects.toBeInstanceOf(InvalidInputError);
  });

  // FR-710, FR-807, decision 37 (c) (R824): the review's sentence dates the withdrawal by the UTC day and says "UTC";
  // neither the project's time zone nor the computer's enters (at 10:30 UTC on 3 December it is already the 4th in
  // Kiritimati and still the 2nd in Pago Pago).
  for (const c of [
    { what: "the UTC day, saying so (Pago Pago computer, Kiritimati project)", at: "2026-12-03T10:30:00.000Z", tz: "Pacific/Pago_Pago", zone: "Pacific/Kiritimati", day: "2026-12-03 UTC" },
    { what: "the UTC day, saying so (Kiritimati computer, Pago Pago project)", at: "2026-12-03T10:30:00.000Z", tz: "Pacific/Kiritimati", zone: "Pacific/Pago_Pago", day: "2026-12-03 UTC" },
    { what: "the UTC day, saying so (Chicago computer at 20:00 on 3 December)", at: "2026-12-04T02:00:00.000Z", tz: "America/Chicago", zone: null, day: "2026-12-04 UTC" },
  ]) {
    it(`FR-710: the review's sentence dates a withdrawal by ${c.what}`, async () => {
      const at = c.at;
      const t2 = await mkdtemp(join(tmpdir(), "ao-fieldwork-zone-"));
      const lib2 = await createLibrary(join(t2, "Lib"), "Lib", { ...mkDeps(), clock: () => new Date(at), appConfigDir: join(t2, "config") });
      onTestFinished(async () => {
        await lib2.close();
        await rm(t2, { recursive: true, force: true });
      });
      const r2 = await openTestRepo(lib2, ring, { clock: () => new Date(at), tz: c.tz, actor: "tester", scryptN: FAST });
      const p2 = (await r2.createProject({ name: "Field", governanceYaml: IDENT_PLAIN_GOV, encryption: { enabled: false } })).project.id;
      if (c.zone) await setProjectTimeZone(r2, p2, c.zone);
      const p = await r2.createParticipant(p2, {});
      const cr = await r2.createConsent(p2, { participantId: p.id, scope: "audio", date: "2026-03-14" });
      const s = await r2.createSource(p2, draft(), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
      await r2.linkSourceToFieldwork(p2, s.source.id, { participantIds: [p.id] });
      const withdrawn = await r2.withdrawConsent(p2, cr.id);
      // The stored instant stays the UTC text it is.
      expect(withdrawn.consent.withdrawn?.at).toBe(at);
      const review = (await projectReviewEntries(r2, p2)).filter((e) => e.status === "pending");
      expect(review).toHaveLength(1);
      expect(review[0]!.reasons.join(" ")).toContain(`was withdrawn on ${c.day}.`);
    });
  }
});

describe("fieldwork deletion only when nothing links to it", () => {
  it("refuses to delete a participant with consent records, sessions or sources; deletes an unlinked one", async () => {
    const p = await repo.createParticipant(pid, {});
    const free = await repo.createParticipant(pid, {});
    await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    await expect(repo.deleteParticipant(pid, p.id)).rejects.toBeInstanceOf(FieldworkInUseError);
    const s = await repo.createSession(pid, { date: "2026-03-14", participantIds: [free.id] });
    await expect(repo.deleteParticipant(pid, free.id)).rejects.toThrow(/session/);
    await repo.updateSession(pid, s.id, { participantIds: [] });
    const src = await repo.createSource(pid, draft(), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    await repo.linkSourceToFieldwork(pid, src.source.id, { participantIds: [free.id] });
    await expect(repo.deleteParticipant(pid, free.id)).rejects.toThrow(/source/);

    const lone = await repo.createParticipant(pid, {});
    await repo.deleteParticipant(pid, lone.id);
    expect((await repo.getFieldwork(pid)).participants.map((x) => x.id)).not.toContain(lone.id);
    expect((await auditEvents(folder())).some((e) => e.details?.op === "participant.delete" && e.entity?.id === lone.id)).toBe(true);
  });

  it("refuses to delete a session a source links to; deletes an unlinked one", async () => {
    const s = await repo.createSession(pid, { date: "2026-03-14" });
    const src = await repo.createSource(pid, draft(), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    await repo.linkSourceToFieldwork(pid, src.source.id, { sessionId: s.id });
    await expect(repo.deleteSession(pid, s.id)).rejects.toBeInstanceOf(FieldworkInUseError);
    const t = await repo.createSession(pid, { date: "2026-03-15" });
    await repo.deleteSession(pid, t.id);
    expect((await repo.getFieldwork(pid)).sessions.map((x) => x.id)).toEqual([s.id]);
  });
});

describe("protocol approval documents (spec 6.3(9), R117 I6)", () => {
  const added = (r: Awaited<ReturnType<typeof addProtocolDocuments>>) => r.filter((x) => x.outcome === "added").map((x) => x.document!.name);

  it("stores dropped documents under <Project>/protocol/, audited without names; a name in use gets a new one", async () => {
    const r = await addProtocolDocuments(repo, pid, [pdf]);
    expect(r).toEqual([{ file: "input.pdf", outcome: "added", document: { name: "input.pdf", bytes: expect.any(Number), encrypted: false } }]);
    expect(await readFile(join(lib.root, folder(), "protocol", "input.pdf"), "utf8")).toContain("consent form");
    expect(added(await addProtocolDocuments(repo, pid, [pdf]))).toEqual(["input (2).pdf"]);
    expect((await listProtocolDocuments(repo, pid)).map((d) => d.name)).toEqual(["input (2).pdf", "input.pdf"]);
    const ev = (await auditEvents(folder())).filter((e) => e.details?.op === "protocol.document");
    expect(ev).toHaveLength(2);
    expect(JSON.stringify(ev)).not.toContain("input");
  });

  it("41a M5: a project waiting on an interrupted change gives that reason, not a file or disk error", async () => {
    (repo as unknown as { core: { projects: Map<string, { recoveryPending: boolean }> } }).core.projects.get(pid)!.recoveryPending = true;
    const [r] = await addProtocolDocuments(repo, pid, [pdf]);
    expect(r).toMatchObject({ outcome: "failed" });
    expect(r!.reason).toMatch(/interrupted change/);
    expect(r!.reason).not.toMatch(/disk/);
  });

  it("two drops of the same name at the same time both succeed, under different names", async () => {
    const [a, b] = await Promise.all([addProtocolDocuments(repo, pid, [pdf]), addProtocolDocuments(repo, pid, [pdf])]);
    expect([...added(a), ...added(b)].sort()).toEqual(["input (2).pdf", "input.pdf"]);
  });

  it("encrypted projects: stored under generated names, the real name only in the sealed manifest", async () => {
    const enc = (await repo.createProject({ name: "Sealed", governanceYaml: "", encryption: { enabled: true, passphrase: PASS } })).project;
    const r = await addProtocolDocuments(repo, enc.id, [pdf]);
    expect(r[0]).toMatchObject({ outcome: "added", document: { name: "input.pdf", encrypted: true } });
    const dir = join(lib.root, enc.folder, "protocol");
    const names = await readdir(dir);
    expect(names.every((n) => n.endsWith(".enc"))).toBe(true);
    expect(names.join(" ")).not.toContain("input");
    const doc = names.find((n) => n !== "manifest.json.enc")!;
    const raw = await readFile(join(dir, doc));
    expect(raw.toString("latin1")).not.toContain("consent form");
    const d = decryptStream((id) => ring.get(id));
    const parts: Buffer[] = [];
    d.on("data", (c: Buffer) => parts.push(c));
    await new Promise<void>((res, rej) => {
      d.on("end", res).on("error", rej);
      d.end(raw);
    });
    expect(Buffer.concat(parts).toString()).toContain("consent form");
    expect((await listProtocolDocuments(repo, enc.id)).map((x) => x.name)).toEqual(["input.pdf"]);
    expect(added(await addProtocolDocuments(repo, enc.id, [pdf]))).toEqual(["input (2).pdf"]);
  });

  it("accepts PDF, Word (DOCX), OpenDocument text, plain text and images only, each at most 100 MB; one result per file", async () => {
    const txt = join(tmp, "approval.txt");
    await writeFile(txt, "Approved on 3 March 2026.\n");
    const png = join(tmp, "stamp.png");
    await writeFile(png, tinyPng());
    const exe = join(tmp, "tool.exe");
    await writeFile(exe, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0, 0, 0, 0x04, 0, 0, 0, 0xff, 0xff, 0, 0]));
    const fakeTxt = join(tmp, "binary.txt");
    await writeFile(fakeTxt, Buffer.from([0, 1, 2, 3, 0, 0, 255]));
    const big = join(tmp, "huge.pdf");
    await writeFile(big, "%PDF-1.7\n");
    await truncate(big, 100 * 1024 * 1024 + 1);
    const r = await addProtocolDocuments(repo, pid, [txt, png, exe, fakeTxt, big, tmp, join(tmp, "nope.pdf")]);
    expect(r.map((x) => [x.file, x.outcome])).toEqual([
      ["approval.txt", "added"],
      ["stamp.png", "added"],
      ["tool.exe", "failed"],
      ["binary.txt", "failed"],
      ["huge.pdf", "failed"],
      [expect.any(String), "failed"],
      ["nope.pdf", "failed"],
    ]);
    expect(r[2]!.reason).toMatch(/PDF, Word, OpenDocument, plain text or an image/);
    expect(r[4]!.reason).toMatch(/100 MB/);
    expect((await listProtocolDocuments(repo, pid)).map((d) => d.name)).toEqual(["approval.txt", "stamp.png"]);
  });
});

// FR-1136 (4): a picture among the protocol documents is looked at for a place like any other picture that comes in.
describe("FR-1136: a protocol document that holds a place", () => {
  const rules = (atRest: string, mode: string) => `${IDENT_PLAIN_GOV.replace("atRest: optional", `atRest: ${atRest}`)}sharing:\n  locationMetadata: ${mode}\n`;
  const plain = async (atRest: string, mode: string) => (await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 8)}`, governanceYaml: rules(atRest, mode), encryption: { enabled: false } })).project;
  const sealed = async () => (await repo.createProject({ name: `S${Math.random().toString(36).slice(2, 8)}`, governanceYaml: rules("optional", "strip"), encryption: { enabled: true, passphrase: PASS } })).project;
  const filesOf = (folder: string) => readdir(join(lib.root, folder, "protocol")).catch(() => []);

  let located: string;
  let half: string;
  let damaged: string;
  let png: string;
  beforeEach(async () => {
    [located, half, damaged, png] = ["located.tif", "half.tif", "damaged.tif", "plain.png"].map((n) => join(tmp, n)) as [string, string, string, string];
    await buildCameraTiff(located);
    await writeFile(half, placePhoto(HALF_PLACE));
    await writeFile(damaged, damagedPhoto(placePhoto(HALF_PLACE), "the count of its entries"));
    await writeFile(png, tinyPng());
  });

  it.each([
    ['"off"', "coarsen", LOCATION_REFUSAL, LOCATION_UNREAD_REFUSAL],
    ['"off"', "strip", LOCATION_REFUSAL, LOCATION_UNREAD_REFUSAL],
    ["optional", "strip", LOCATION_NEEDS_ENCRYPTION, LOCATION_NEEDS_ENCRYPTION_UNREAD],
  ])("encryption %s, places %s: refused with the rules' own reason and audited; the other documents come in", async (atRest, mode, found, unread) => {
    const p = await plain(atRest, mode);
    const r = await addProtocolDocuments(repo, p.id, [located, half, damaged, png, pdf]);
    expect(r.map((x) => [x.file, x.outcome, x.reason])).toEqual([
      ["located.tif", "failed", found],
      ["half.tif", "failed", unread],
      ["damaged.tif", "failed", unread],
      ["plain.png", "added", undefined],
      ["input.pdf", "added", undefined],
    ]);
    expect((await filesOf(p.folder)).sort()).toEqual(["input.pdf", "plain.png"]);
    const ev = (await auditEvents(p.folder)).filter((e) => e.details?.op === "protocol.document");
    expect(ev.map((e) => [e.action, e.decision?.result, e.entity])).toEqual(["deny", "deny", "deny", "allow", "allow"].map((d) => ["store", d, { type: "project", id: p.id }]));
    expect(JSON.stringify(ev)).not.toMatch(/located|half|damaged|plain\.png|input/u);
  });

  it("where places are kept, and in an encrypted project, they come in as before", async () => {
    for (const p of [await plain('"off"', "keep"), await sealed()]) {
      const r = await addProtocolDocuments(repo, p.id, [located, half, png, pdf]);
      expect(r.map((x) => x.outcome)).toEqual(["added", "added", "added", "added"]);
      expect((await listProtocolDocuments(repo, p.id)).map((d) => d.name)).toEqual(["half.tif", "input.pdf", "located.tif", "plain.png"]);
    }
  });

  it("the details cannot be read (the tool is not there): treated as located, as a consent form is; a PDF is not read by the tool", async () => {
    const read: string[] = [];
    setExifReaderForTests((path) => (read.push(path), Promise.reject(new Error("no tool"))));
    onTestFinished(() => setExifReaderForTests(undefined));
    const p = await plain('"off"', "strip");
    const txt = join(tmp, "approval.txt");
    await writeFile(txt, "Approved.\n");
    const r = await addProtocolDocuments(repo, p.id, [png, pdf, txt]);
    expect(r.map((x) => [x.outcome, x.reason])).toEqual([["failed", LOCATION_UNREAD_REFUSAL], ["added", undefined], ["added", undefined]]);
    expect(read).toEqual([png]);
    expect((await addProtocolDocuments(repo, (await sealed()).id, [png]))[0]!.outcome).toBe("added");
  });

  it("a lock while the details are read lets the picture go at once: the words of a locked project, nothing kept, no entry", async () => {
    const p = await sealed();
    let reached!: () => void;
    let release!: () => void;
    const reading = new Promise<void>((r) => (reached = r));
    const gate = new Promise<void>((r) => (release = r));
    setExifReaderForTests(async () => (reached(), await gate, { errors: [] }));
    onTestFinished(() => (release(), setExifReaderForTests(undefined)));
    const adding = addProtocolDocuments(repo, p.id, [png]);
    await reading;
    await repo.lockProject(p.id);
    expect(await adding).toEqual([{ file: "plain.png", outcome: "failed", reason: "The project is locked. Unlock it, then try again." }]);
    expect(await filesOf(p.folder)).toEqual([]);
    expect((await auditEvents(p.folder)).filter((e) => e.details?.op === "protocol.document")).toEqual([]);
  });
});

/** An encrypted project whose sources pseudonymize names (default rules): creators get codes in the pseudonym map. */
async function pseudonymizingProject(): Promise<string> {
  return (await repo.createProject({ name: "Sealed field", governanceYaml: "", encryption: { enabled: true, passphrase: PASS } })).project.id;
}

async function sourceBy(projectId: string, person: string, title = "Interview") {
  return repo.createSource(
    projectId,
    draft({ title: { variants: [{ lang: "en", kind: "original", value: title }] }, creators: [{ literal: person, role: "interviewee" }] }),
    [{ path: pdf, role: "original", handling: "copy" }],
    { provenance: { ...provenance(), legal: { status: "consented", basis: "consent" } } },
  );
}

describe("participant codes are immutable and never reissued (R117 C1)", () => {
  it("rename-then-reuse: Jane's code cannot be renamed away and given to Bob; Jane's sources never link to Bob", async () => {
    const enc = await pseudonymizingProject();
    const jane = await sourceBy(enc, "Jane Doe");
    const fw = await repo.getFieldwork(enc);
    const janeP = fw.participants[0]!;
    expect(janeP.code).toBe("P-001");
    expect(jane.source.participantIds).toEqual([janeP.id]);
    // The reviewer's scenario: rename Jane's participant, then give P-001 to someone else.
    await expect(repo.updateParticipant(enc, janeP.id, { code: "P-100" })).rejects.toThrow(/cannot be changed/);
    await expect(repo.createParticipant(enc, { code: "P-001" })).rejects.toThrow(/already in use/);
    const bob = await repo.createParticipant(enc, { details: { name: "Bob" }, legalBasis: "consent" });
    expect(bob.code).toBe("P-002");
    const again = await sourceBy(enc, "Jane Doe", "Second interview");
    expect(again.source.participantIds).toEqual([janeP.id]);
    expect(again.source.participantIds).not.toContain(bob.id);
  });

  it("delete-then-reissue: a deleted participant's code is retired forever; a participant in the pseudonym map cannot be deleted", async () => {
    const enc = await pseudonymizingProject();
    await sourceBy(enc, "Jane Doe");
    const janeP = (await repo.getFieldwork(enc)).participants[0]!;
    await expect(repo.deleteParticipant(enc, janeP.id)).rejects.toBeInstanceOf(FieldworkInUseError);
    await expect(repo.deleteParticipant(enc, janeP.id)).rejects.toThrow(/pseudonym/);

    const temp = await repo.createParticipant(enc, {});
    expect(temp.code).toBe("P-002");
    await repo.deleteParticipant(enc, temp.id);
    // P-002 is never given again: not automatically, not by hand.
    expect((await repo.createParticipant(enc, {})).code).toBe("P-003");
    await expect(repo.createParticipant(enc, { code: "p-002" })).rejects.toThrow(/retired|already in use/);
    // A new person named in a source gets a fresh code, not the retired one.
    const bob = await sourceBy(enc, "Bob Roe");
    const bobP = (await repo.getFieldwork(enc)).participants.find((p) => bob.source.participantIds.includes(p.id))!;
    expect(bobP.code).toBe("P-004");
  });
});

describe("FR-1181: several new sources in one change bring new people (Bulk Import stores them in groups)", () => {
  const by = (title: string, ...people: string[]): NewSourceInput => ({
    draft: draft({ title: { variants: [{ lang: "en", kind: "original", value: title }] }, creators: people.map((literal) => ({ literal, role: "interviewee" as const })) }),
    files: [{ path: pdf, role: "original", handling: "copy" }],
    opts: { provenance: { ...provenance(), legal: { status: "consented", basis: "consent" } } },
  });
  const group = (enc: string, ...items: NewSourceInput[]) => createSourcesRefusing(repo, enc, items, () => undefined);
  /** What the record on disk names, read again by a new opening, as [code, id]. */
  async function recorded(enc: string): Promise<Array<[string, string]>> {
    repo = await openTestRepo(lib, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: FAST });
    return (await repo.getFieldwork(enc)).participants.map((p) => [p.code, p.id]);
  }

  it.each([[["Jane Doe", "Bob Roe"]], [["Jane Doe", "Bob Roe", "Rosa Quispe"]]])("each source brings another new person (%j): all of them are in the record", async (people) => {
    const enc = await pseudonymizingProject();
    const known = await repo.createParticipant(enc, { details: { name: "Juan Mamani" }, legalBasis: "consent" });
    const made = await group(enc, ...people.map((p, i) => by(`Talk ${i}`, p)));
    const ids = made.map((sf) => sf.source.participantIds);
    expect(ids.map((x) => x.length)).toEqual(people.map(() => 1));
    expect(await recorded(enc)).toEqual([["P-001", known.id], ...ids.map((x, i) => [`P-00${i + 2}`, x[0]])]);
    // The details of a person the record held before are still there.
    expect((await repo.getFieldwork(enc)).participants[0]!.details).toEqual({ name: "Juan Mamani" });
  });

  it("the same new person in both sources is one person, linked to both", async () => {
    const enc = await pseudonymizingProject();
    const [a, b] = await group(enc, by("First talk", "Jane Doe"), by("Second talk", "Jane Doe"));
    expect(a!.source.participantIds).toHaveLength(1);
    expect(b!.source.participantIds).toEqual(a!.source.participantIds);
    expect(await recorded(enc)).toEqual([["P-001", a!.source.participantIds[0]]]);
  });

  it("one new person in two sources, the second with another new one", async () => {
    const enc = await pseudonymizingProject();
    const [a, b] = await group(enc, by("First talk", "Jane Doe"), by("Second talk", "Jane Doe", "Bob Roe"));
    const jane = a!.source.participantIds[0]!;
    expect(b!.source.participantIds).toEqual([jane, expect.any(String)]);
    expect(await recorded(enc)).toEqual([["P-001", jane], ["P-002", b!.source.participantIds[1]]]);
  });

  it("a group that fails leaves none of them, and the next change begins without them", async () => {
    const enc = await pseudonymizingProject();
    const broken = by("Second talk", "Bob Roe");
    broken.files = [{ path: join(tmp, "not-there.pdf"), role: "original", handling: "copy" }];
    await expect(group(enc, by("First talk", "Jane Doe"), broken)).rejects.toThrow();
    expect((await repo.getFieldwork(enc)).participants).toEqual([]);
    const later = await sourceBy(enc, "Rosa Quispe");
    expect(await recorded(enc)).toEqual([["P-001", later.source.participantIds[0]]]);
  });
});

async function pendingReviewFor(projectId: string, sourceId: string) {
  return (await projectReviewEntries(repo, projectId)).filter((e) => e.status === "pending" && e.sourceId === sourceId);
}

describe("withdrawal reaches every link (R117 I1)", () => {
  it("flags sources linked through a session that includes the participant", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const s = await repo.createSession(pid, { date: "2026-03-14", participantIds: [p.id] });
    const src = await repo.createSource(pid, draft(), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    await repo.linkSourceToFieldwork(pid, src.source.id, { sessionId: s.id });
    const r = await repo.withdrawConsent(pid, c.id);
    expect(r.flaggedSourceIds).toEqual([src.source.id]);
  });

  it("flags sources created or linked later to a withdrawn participant, directly or through a session", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const s = await repo.createSession(pid, { date: "2026-03-14", participantIds: [p.id] });
    await repo.withdrawConsent(pid, c.id);
    // Created already linked (as a capture or an import with a session/participants does).
    const direct = await repo.createSource(pid, draft({ participantIds: [p.id] }), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    expect((await pendingReviewFor(pid, direct.source.id))[0]!.reasons.join(" ")).toMatch(/P-001.*consent was withdrawn/);
    const viaSession = await repo.createSource(pid, draft({ sessionId: s.id }), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    expect(await pendingReviewFor(pid, viaSession.source.id)).toHaveLength(1);
    // Linked later.
    const later = await repo.createSource(pid, draft(), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    expect(await pendingReviewFor(pid, later.source.id)).toHaveLength(0);
    await repo.linkSourceToFieldwork(pid, later.source.id, { participantIds: [p.id] });
    expect(await pendingReviewFor(pid, later.source.id)).toHaveLength(1);
    // Nothing was refused or deleted.
    expect(repo.listSourceIds(pid)).toHaveLength(3);
  });
});

describe("FR-1067: a source that arrives after the withdrawal (a folder that a sync program fills)", () => {
  const reopen = async (keys = ring) => (repo = await openTestRepo(lib, keys, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: FAST }));
  const allFor = async (projectId: string, sourceId: string) => (await projectReviewEntries(repo, projectId)).filter((e) => e.sourceId === sourceId);
  const withdrawals = async (projectId: string) => (await auditEvents(repo.getProject(projectId).folder)).filter((e) => e.details?.op === "consent.withdraw").map((e) => ({ entity: e.entity?.id, action: e.action, result: e.decision?.result, flagged: e.details!.flaggedSources, late: e.details!.late }));
  const path = (rel: string) => join(lib.root, ...rel.split("/"));

  /** A participant with a consent, one source linked directly and one through a session; `late`: the folders that are not here when the consent is withdrawn. */
  async function withdrawnWhileAway(projectId: string, reason?: string) {
    const p = await repo.createParticipant(projectId, {});
    const c = await repo.createConsent(projectId, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const s = await repo.createSession(projectId, { date: "2026-03-14", participantIds: [p.id] });
    const file = [{ path: pdf, role: "original" as const, handling: "copy" as const }];
    const prov = { provenance: { ...provenance(), legal: { status: "consented" as const, basis: "consent" } } };
    const here = await repo.createSource(projectId, draft({ participantIds: [p.id] }), file, prov);
    const direct = await repo.createSource(projectId, draft({ participantIds: [p.id] }), file, prov);
    const viaSession = await repo.createSource(projectId, draft({ sessionId: s.id }), file, prov);
    const other = await repo.createSource(projectId, draft(), file, prov);
    const late = [direct, viaSession].map((x) => x.source);
    return { p, c, here: here.source.id, other: other.source.id, late, reason };
  }

  it("not encrypted: put up for review at the next opening with the words of the withdrawal, audited, and once only: not after it was decided, not at a later opening", async () => {
    const { c, here, other, late } = await withdrawnWhileAway(pid);
    for (const [i, s] of late.entries()) await rename(path(s.folder), join(tmp, `away-${i}`));
    await reopen();
    expect((await repo.withdrawConsent(pid, c.id, { reason: "asked by phone" })).flaggedSourceIds).toEqual([here]);
    const words = (await allFor(pid, here))[0]!.reasons;
    expect(await withdrawals(pid)).toHaveLength(1);
    for (const [i, s] of late.entries()) await rename(join(tmp, `away-${i}`), path(s.folder));
    await reopen();
    for (const s of late) {
      expect(await allFor(pid, s.id)).toEqual([expect.objectContaining({ status: "pending", kind: "verification", cause: { kind: "consent-withdrawal", consentIds: [c.id] }, fields: {}, reasons: words })]);
    }
    expect(await allFor(pid, other)).toEqual([]);
    expect(await allFor(pid, here)).toHaveLength(1);
    expect(await withdrawals(pid)).toEqual([
      { entity: c.id, action: "store", result: "allow", flagged: 1, late: undefined },
      { entity: c.id, action: "store", result: "allow", flagged: 2, late: true },
    ]);
    expect((await repo.verifyAudit(pid)).ok).toBe(true);
    // Decided: never asked again.
    await repo.reviewedAfterWithdrawal(pid, (await allFor(pid, late[0]!.id))[0]!.id, "kept with their consent");
    const list = await readFile(path(`${folder()}/review/pending.jsonl`), "utf8");
    await reopen();
    expect(await readFile(path(`${folder()}/review/pending.jsonl`), "utf8")).toBe(list);
    expect(await withdrawals(pid)).toHaveLength(2);
  });

  it("encrypted: at the unlock", async () => {
    const enc = await pseudonymizingProject();
    const { c, here, late } = await withdrawnWhileAway(enc);
    const flagged = await repo.withdrawConsent(enc, c.id, { reason: "asked by phone" });
    expect(flagged.flaggedSourceIds.sort()).toEqual([here, ...late.map((s) => s.id)].sort());
    // Two more that this computer had not yet when it withdrew: the list of sources names them, their folders are not here.
    const second = await repo.createConsent(enc, { participantId: c.participantId, scope: "photos", date: "2026-03-14" });
    const manifest = path(`${repo.getProject(enc).folder}/manifest.json`);
    const whole = await readFile(manifest, "utf8");
    const j = JSON.parse(whole) as { sources: Array<{ id: string }> };
    await writeFile(manifest, JSON.stringify({ ...j, sources: j.sources.filter((s) => !late.some((l) => l.id === s.id)) }));
    await reopen();
    expect((await repo.withdrawConsent(enc, second.id, { reason: "photos too" })).flaggedSourceIds).toEqual([here]);
    await writeFile(manifest, whole);
    ring.clear();
    await reopen();
    await repo.unlockProject(enc, PASS);
    const words = (await allFor(enc, here)).map((e) => e.reasons);
    expect(words[1]![0]).toContain("photos too");
    for (const s of late) expect((await allFor(enc, s.id)).map((e) => e.reasons)).toEqual(words);
    expect((await withdrawals(enc)).at(-1)).toMatchObject({ entity: second.id, flagged: 2, late: true });
    expect(JSON.stringify(await auditEvents(repo.getProject(enc).folder))).not.toContain("photos too");
  });

  it("two computers that do it make the same entry; one whose review list or log has not arrived does nothing until it has", async () => {
    const { c, late } = await withdrawnWhileAway(pid);
    await rename(path(late[0]!.folder), join(tmp, "away"));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    await rename(join(tmp, "away"), path(late[0]!.folder));
    const list = path(`${folder()}/review/pending.jsonl`);
    const audit = path(`${folder()}/audit`);
    const before = { list: await readFile(list, "utf8"), log: await readFile(join(audit, "0001.jsonl"), "utf8") };
    // The review list is not here: it is not begun anew.
    await rm(list);
    await reopen();
    await expect(readFile(list)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(audit, "0001.jsonl"), "utf8")).toBe(before.log);
    await writeFile(list, before.list);
    await reopen();
    const one = await allFor(pid, late[0]!.id);
    expect(one).toHaveLength(1);
    // The other computer, from the same files.
    await writeFile(list, before.list);
    await writeFile(join(audit, "0001.jsonl"), before.log);
    await rm(join(tmp, "config"), { recursive: true, force: true });
    await reopen();
    const two = await allFor(pid, late[0]!.id);
    expect(two.map((e) => e.id)).toEqual(one.map((e) => e.id));
    // The log older than the withdrawal.
    await writeFile(list, before.list);
    await writeFile(join(audit, "0001.jsonl"), before.log.split("\n").filter((l) => !l.includes('"consent.withdraw"')).map((l) => `${l}\n`).join("").replace(/\n+$/u, "\n"));
    await rm(join(tmp, "config"), { recursive: true, force: true });
    await reopen();
    expect(await allFor(pid, late[0]!.id)).toEqual([]);
  });

  it("a project without a withdrawn consent, or with every source put up: no entry in the log at an opening", async () => {
    const { c, late } = await withdrawnWhileAway(pid);
    const lines = async () => (await auditEvents(folder())).length;
    const before = await lines();
    await reopen();
    expect(await lines()).toBe(before);
    // One that arrives with a record that cannot be read is left alone.
    await rename(path(late[0]!.folder), join(tmp, "away"));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    await rename(join(tmp, "away"), path(late[0]!.folder));
    await writeFile(path(`${late[0]!.folder}/source.json`), JSON.stringify({ source: { id: late[0]!.id } }));
    await reopen();
    await reopen();
    expect(await lines()).toBe(before + 1);
  });

  it("a crash in the middle: nothing half done, and the next opening does it", async () => {
    const { c, late } = await withdrawnWhileAway(pid);
    await rename(path(late[0]!.folder), join(tmp, "away"));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    await rename(join(tmp, "away"), path(late[0]!.folder));
    seams.crashAt = "before-audit";
    await reopen();
    expect(seams.crashAt).toBeUndefined();
    await reopen();
    expect(await allFor(pid, late[0]!.id)).toHaveLength(1);
    expect(await withdrawals(pid)).toHaveLength(2);
    expect((await repo.verifyAudit(pid)).ok).toBe(true);
  });

  const listPath = () => path(`${folder()}/review/pending.jsonl`);
  const logText = () => readFile(path(`${folder()}/audit/0001.jsonl`), "utf8");
  const absent = () => expect(readFile(listPath())).rejects.toMatchObject({ code: "ENOENT" });
  const linkedTo = (ids: Partial<SourceDraft>) => repo.createSource(pid, draft(ids), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
  const consentOf = async () => {
    const p = await repo.createParticipant(pid, {});
    return { p, c: await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" }) };
  };

  it("a withdrawal that found no source: the late one begins the list, dated by the day of the withdrawal, not of the opening", async () => {
    const { p, c } = await consentOf();
    const s = (await linkedTo({ participantIds: [p.id] })).source;
    await rename(path(s.folder), join(tmp, "away"));
    await reopen();
    expect((await repo.withdrawConsent(pid, c.id)).flaggedSourceIds).toEqual([]);
    await absent();
    await rename(join(tmp, "away"), path(s.folder));
    repo = await openTestRepo(lib, ring, { clock: () => new Date("2026-11-20T14:30:00.000Z"), tz: "UTC", actor: "tester", scryptN: FAST });
    const [e, ...more] = await allFor(pid, s.id);
    expect(more).toEqual([]);
    expect(e!.createdAt).toBe("2026-11-20T14:30:00.000Z");
    expect(e!.reasons[0]).toContain("was withdrawn on 2026-11-09");
  });

  it.each(["directly", "through a session", "by adding the person to the session"])("a source linked after the withdrawal (%s) and decided: while the review list is missing or older, nothing is begun or asked again", async (how) => {
    const { p, c } = await consentOf();
    const session = await repo.createSession(pid, { date: "2026-03-14", participantIds: how === "through a session" ? [p.id] : [] });
    const late = (await linkedTo({ participantIds: [p.id] })).source;
    await rename(path(late.folder), join(tmp, "away"));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    const other = await linkedTo({});
    await repo.updateSource(pid, other.source.id, { participantIds: [p.id] });
    const older = await readFile(listPath(), "utf8");
    const s = (await linkedTo(how === "directly" ? { participantIds: [p.id] } : { sessionId: session.id })).source;
    if (how.startsWith("by")) await repo.updateSession(pid, session.id, { participantIds: [p.id] });
    await repo.reviewedAfterWithdrawal(pid, (await allFor(pid, s.id))[0]!.id, "kept with their consent");
    const whole = await readFile(listPath(), "utf8");
    const log = await logText();
    await rm(listPath());
    await reopen();
    await absent();
    await writeFile(listPath(), older);
    await reopen();
    expect(await readFile(listPath(), "utf8")).toBe(older);
    // Nor for another source that is late in truth: the list is not here in full.
    await rename(join(tmp, "away"), path(late.folder));
    await reopen();
    expect(await readFile(listPath(), "utf8")).toBe(older);
    expect(await logText()).toBe(log);
    // The whole list is here: only the late one is put up.
    await writeFile(listPath(), whole);
    await reopen();
    expect((await allFor(pid, s.id)).map((e) => e.status)).toEqual(["resolved"]);
    expect((await allFor(pid, late.id)).map((e) => e.status)).toEqual(["pending"]);
    expect((await readFile(listPath(), "utf8")).startsWith(whole)).toBe(true);
  });

  it("a missing review list is not begun when the log or a record shows that one was there, for whatever reason", async () => {
    const { p, c } = await consentOf();
    const s = (await linkedTo({ participantIds: [p.id] })).source;
    await rename(path(s.folder), join(tmp, "away"));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    const second = await consentOf();
    const theirs = (await linkedTo({ participantIds: [second.p.id] })).source;
    await repo.withdrawConsent(pid, second.c.id);
    await repo.deleteSource(pid, theirs.id);
    await rm(listPath());
    await rename(join(tmp, "away"), path(s.folder));
    const log = await logText();
    await reopen();
    await absent();
    expect(await logText()).toBe(log);
  });

  it.each(["of the withdrawal", "of an import item", "of a file held for a check"])("the review list is older by a decision (%s) that the log names: an opening adds nothing to it; once the whole list is here, the late source is put up", async (what) => {
    const { c, here, late } = await withdrawnWhileAway(pid);
    await rename(path(late[0]!.folder), join(tmp, "away"));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    const item = await repo.createSource(pid, draft(), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance(), reviewItem: { kind: "import", fields: {}, reasons: ["Check the title."] } });
    const older = await readFile(listPath(), "utf8");
    if (what === "of the withdrawal") await repo.reviewedAfterWithdrawal(pid, (await allFor(pid, here))[0]!.id, "kept with their consent");
    else if (what === "of an import item") await decideReview(repo, pid, (await allFor(pid, item.source.id))[0]!.id, { action: "accept" });
    else {
      // As "Not this file" logs it.
      const e = (await allFor(pid, item.source.id))[0]!;
      await runMutation((repo as unknown as { core: RepoCore }).core, pid, { action: "store", store: { identifiable: false, hasLocation: false } }, (tx) => tx.appendLine(`${folder()}/review/pending.jsonl`, JSON.stringify({ ...e, status: "resolved", decision: "file-discarded" })), {
        op: "project.find.held-discard",
        entity: { type: "source", id: item.source.id },
        auditDetails: () => ({ reviewEntry: e.id }),
      });
    }
    const whole = await readFile(listPath(), "utf8");
    const log = await logText();
    await writeFile(listPath(), older);
    await rename(join(tmp, "away"), path(late[0]!.folder));
    await reopen();
    expect(await readFile(listPath(), "utf8")).toBe(older);
    expect(await logText()).toBe(log);
    await writeFile(listPath(), whole);
    await reopen();
    expect((await readFile(listPath(), "utf8")).startsWith(whole)).toBe(true);
    expect(await allFor(pid, late[0]!.id)).toHaveLength(1);
  });

  it.each(["put on the list", "settled by an edit"])("the review list is older than a conflict that was %s, which only the log's entry of the source's change says: an opening adds nothing to it", async (what) => {
    const { c, late } = await withdrawnWhileAway(pid);
    await rename(path(late[0]!.folder), join(tmp, "away"));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    const settled = what.startsWith("settled");
    const fields = { "/publisher": "conflict" };
    const s = await repo.createSource(pid, draft({ publisher: "Rivers Press" }), [], {
      provenance: provenance(),
      verification: { "/publisher": { status: "conflict", checks: ["sources-agree"], reason: "Two publishers." } },
      ...(settled ? { reviewItem: { fields, reasons: ["Two publishers."], cause: { kind: "capture-conflict" as const } } } : {}),
    });
    const older = await readFile(listPath(), "utf8");
    if (settled) await repo.updateSource(pid, s.source.id, { publisher: "" });
    else await updateSourceRechecked(repo, pid, s.source.id, {}, { fieldEvidence: (cur) => cur.fieldEvidence, verification: (next) => next.verification });
    expect((await auditEvents(folder())).at(-1)!.details).toMatchObject({ op: "source.update", [settled ? "reviewResolved" : "reviewQueued"]: expect.anything() });
    const whole = await readFile(listPath(), "utf8");
    expect(whole).not.toBe(older);
    const log = await logText();
    await writeFile(listPath(), older);
    await rename(join(tmp, "away"), path(late[0]!.folder));
    await reopen();
    expect(await readFile(listPath(), "utf8")).toBe(older);
    expect(await logText()).toBe(log);
    await writeFile(listPath(), whole);
    await reopen();
    expect(await allFor(pid, late[0]!.id)).toHaveLength(1);
  });

  it("the journal of a profile's capture names a source whose entry is that of its capture: one not on the list holds the opening back, one that is does not", async () => {
    const { c, late } = await withdrawnWhileAway(pid);
    await rename(path(late[0]!.folder), join(tmp, "away"));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    const older = await readFile(listPath(), "utf8");
    // As a profile's capture leaves it: the entry has no batch and is no import's; the journal's line names the source.
    const post = await repo.createSource(pid, draft(), [], { provenance: provenance(), reviewItem: { fields: { "/title": "unverified" }, reasons: ["Check the title."], cause: { kind: "capture-conflict" } } });
    await mkdir(path(`${folder()}/imports/batch-0001`), { recursive: true });
    await writeFile(path(`${folder()}/imports/batch-0001/journal.jsonl`), `${JSON.stringify({ key: "post-1", outcome: "needs-review", sourceId: post.source.id })}\n`);
    const whole = await readFile(listPath(), "utf8");
    const entry = (over: object) => `${JSON.stringify({ id: "w", projectId: pid, sourceId: post.source.id, kind: "verification", status: "pending", createdAt: NOW, fields: {}, reasons: [], ...over })}\n`;
    // An entry that a withdrawal made for the post says nothing of the capture's; one of before R176 has no cause, and no fields.
    const ofWithdrawal = [entry({ cause: { kind: "consent-withdrawal", consentIds: ["another"] } }), entry({})];
    await rename(join(tmp, "away"), path(late[0]!.folder));
    for (const text of [older, ...ofWithdrawal.map((e) => older + e)]) {
      await writeFile(listPath(), text);
      await reopen();
      expect(await readFile(listPath(), "utf8")).toBe(text);
    }
    // The capture's own entry, as it is now and as it was before R176: fields, and no cause.
    const log = path(`${folder()}/audit/0001.jsonl`);
    const logBefore = await readFile(log, "utf8");
    for (const text of [older + entry({ fields: { "/title": "unverified" } }), whole]) {
      await writeFile(listPath(), text);
      await writeFile(log, logBefore); // it names no entry yet that this list lacks
      await reopen();
      expect(await allFor(pid, late[0]!.id)).toHaveLength(1);
    }
  });

  it("a library that is not open for writing is left alone, without an error", async () => {
    const { c, late } = await withdrawnWhileAway(pid);
    await rename(path(late[0]!.folder), join(tmp, "away"));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    await rename(join(tmp, "away"), path(late[0]!.folder));
    const list = await readFile(listPath(), "utf8");
    const log = await logText();
    const readOnly = await openTestRepo({ ...lib, mode: "read-only", readOnlyReason: "locked-by-other-device" }, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: FAST });
    const core = (readOnly as unknown as { core: RepoCore }).core;
    expect(core.state(pid).sources.has(late[0]!.id)).toBe(true);
    await expect(flagLateLinkedSources(core, pid)).resolves.toBeUndefined();
    expect(await readFile(listPath(), "utf8")).toBe(list);
    expect(await logText()).toBe(log);
    // Open for writing, the same source is put up.
    await reopen();
    expect(await allFor(pid, late[0]!.id)).toHaveLength(1);
  });

  it("a restored copy, whose log names the entries by the ids they had in the original: a source that is late there is put up", async () => {
    const { c, here, late } = await withdrawnWhileAway(pid);
    await repo.withdrawConsent(pid, c.id);
    await repo.reviewedAfterWithdrawal(pid, (await allFor(pid, here))[0]!.id, "kept with their consent");
    await repo.createConsent(pid, { participantId: c.participantId, scope: "photos", date: "2026-03-14" });
    const copy = (await restoreBackup(repo, (await backupProject(repo, pid)).path)).projectId;
    const second = (await repo.getFieldwork(copy)).consents.find((x) => x.scope === "photos")!;
    const ids = repo.listSourceIds(copy);
    const s = (await Promise.all(ids.map((id) => repo.getSource(copy, id)))).find((x) => x.source.participantIds.length)!.source;
    expect(late).toHaveLength(2);
    await rename(path(s.folder), join(tmp, "away"));
    await reopen();
    expect((await repo.withdrawConsent(copy, second.id)).flaggedSourceIds).toHaveLength(2);
    await rename(join(tmp, "away"), path(s.folder));
    await reopen();
    expect((await allFor(copy, s.id)).filter((e) => (e.cause as { consentIds: string[] }).consentIds.includes(second.id))).toHaveLength(1);
  });

  it("what of the log says that the list is older: each form an entry or a decision is named in, not a refused one, nothing from before a restore", () => {
    const ev = (details: Record<string, unknown>, more: object = {}) => ({ action: "store", decision: { result: "allow" }, entity: { type: "source", id: "s" }, details, ...more }) as unknown as AuditEvent;
    const entry = (status: string, kind = "verification") => ({ id: "e", sourceId: "s", kind, status }) as ReviewEntry;
    const named = [{ op: "review.lookup-again", reviewEntry: "e" }, { op: "source.update", reviewQueued: [{ entry: "e", fields: ["/title"] }] }, { op: "project.find.hold", reviewQueued: ["e"] }];
    const decided = [
      { op: "review.withdrawal-reviewed", reviewEntry: "e" },
      { op: "project.find.held-attach", reviewEntry: "e" },
      { op: "project.find.held-discard", reviewEntry: "e" },
      { op: "source.update", reviewResolved: { entries: ["e"], by: "edit" } },
      { op: "project.find.remove", reviewResolved: ["e"] },
    ];
    for (const d of [...named, ...decided]) {
      expect(reviewListIsOlder([], [ev(d)]), JSON.stringify(d)).toBe(true);
      expect(reviewListIsOlder([entry("pending")], [ev(d)]), JSON.stringify(d)).toBe(decided.includes(d as never));
      expect(reviewListIsOlder([entry("resolved")], [ev(d)]), JSON.stringify(d)).toBe(false);
      expect(reviewListIsOlder([], [ev(d, { decision: { result: "deny", reason: "no" } })]), JSON.stringify(d)).toBe(false);
      expect(reviewListIsOlder([], [ev(d), ev({ op: "project.restore" }, { action: "project.restored" })]), JSON.stringify(d)).toBe(false);
    }
    const item = ev({ op: "review.decide" });
    expect(reviewListIsOlder([entry("pending", "import"), { ...entry("resolved"), id: "f" }], [item])).toBe(true);
    expect(reviewListIsOlder([entry("resolved", "import")], [item])).toBe(false);
  });

  it.each([false, true])("a missing review list is not begun when an import's journal says that it put an item up for review (encrypted: %s)", async (encrypted) => {
    const id = encrypted ? await pseudonymizingProject() : pid;
    const p = await repo.createParticipant(id, {});
    const c = await repo.createConsent(id, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const s = (await repo.createSource(id, draft({ participantIds: [p.id] }), [{ path: pdf, role: "original", handling: "copy" }], { provenance: { ...provenance(), legal: { status: "consented", basis: "consent" } } })).source;
    const of = (rel: string) => path(`${repo.getProject(id).folder}/${rel}`);
    // Not here yet: its folder, or in an encrypted project the list of sources that names it.
    const manifest = encrypted ? await readFile(of("manifest.json"), "utf8") : "";
    if (encrypted) await writeFile(of("manifest.json"), JSON.stringify({ ...(JSON.parse(manifest) as object), sources: [] }));
    else await rename(path(s.folder), join(tmp, "away"));
    await reopen();
    expect((await repo.withdrawConsent(id, c.id)).flaggedSourceIds).toEqual([]);
    const k = projectDataKey(repo, id);
    const line = (outcome: string) => [`${outcome}-1`, `${outcome}-2`].map((key) => JSON.stringify({ key, outcome })).map((j) => `${k ? sealLine(k.key, k.keyId, id, j, "ao-import-journal") : j}\n`).join("");
    await mkdir(of("imports/batch-0001"), { recursive: true });
    await writeFile(of("imports/batch-0001/journal.jsonl"), line("created") + line("needs-review"));
    if (encrypted) await writeFile(of("manifest.json"), manifest);
    else await rename(join(tmp, "away"), path(s.folder));
    await reopen();
    await expect(readFile(of("review/pending.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
    // An import that put nothing up says nothing of a list.
    await writeFile(of("imports/batch-0001/journal.jsonl"), line("created"));
    await reopen();
    expect(await allFor(id, s.id)).toHaveLength(1);
  });

  it("a person added to a session after the withdrawal, one of its two sources not here: put up when it comes", async () => {
    const { p, c } = await consentOf();
    const session = await repo.createSession(pid, { date: "2026-03-14" });
    const [here, away] = [(await linkedTo({ sessionId: session.id })).source, (await linkedTo({ sessionId: session.id })).source];
    await repo.withdrawConsent(pid, c.id);
    await rename(path(away.folder), join(tmp, "away"));
    await reopen();
    await repo.updateSession(pid, session.id, { participantIds: [p.id] });
    expect(await allFor(pid, here.id)).toHaveLength(1);
    await rename(join(tmp, "away"), path(away.folder));
    await reopen();
    expect(await allFor(pid, away.id)).toHaveLength(1);
    expect(await allFor(pid, here.id)).toHaveLength(1);
  });

  it("a session linked before the withdrawal and changed after it, its sources not here: the change is no new link, and they are put up when they come", async () => {
    const { p, c } = await consentOf();
    const [stays, other] = [await repo.createParticipant(pid, {}), await repo.createParticipant(pid, {})];
    const session = await repo.createSession(pid, { date: "2026-03-14", participantIds: [p.id, stays.id] });
    const away = [(await linkedTo({ sessionId: session.id })).source, (await linkedTo({ sessionId: session.id })).source];
    for (const [i, s] of away.entries()) await rename(path(s.folder), join(tmp, `away-${i}`));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    await repo.updateSession(pid, session.id, { date: "2026-03-15", participantIds: [p.id, stays.id, other.id] });
    for (const [i, s] of away.entries()) await rename(join(tmp, `away-${i}`), path(s.folder));
    await reopen();
    for (const s of away) expect(await allFor(pid, s.id)).toHaveLength(1);
  });

  it("a missing review list is not begun when a record holds a conflict, which is always listed there", async () => {
    const { p, c } = await consentOf();
    const s = (await linkedTo({ participantIds: [p.id] })).source;
    const conflicting = (await linkedTo({})).source;
    await rename(path(s.folder), join(tmp, "away"));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    const rec = path(`${conflicting.folder}/source.json`);
    const j = JSON.parse(await readFile(rec, "utf8")) as { verification: Record<string, unknown> };
    const before = JSON.stringify(j);
    j.verification["/publisher"] = { status: "conflict", reason: "two publishers" };
    await writeFile(rec, JSON.stringify(j));
    await rename(join(tmp, "away"), path(s.folder));
    await reopen();
    await absent();
    await writeFile(rec, before);
    await reopen();
    expect(await allFor(pid, s.id)).toHaveLength(1);
  });

  it.each([false, true])("a decided entry counts, and one from before causes were recorded (cause taken out: %s): only what came later is put up", async (old) => {
    const { c, here, late } = await withdrawnWhileAway(pid);
    for (const [i, s] of late.entries()) await rename(path(s.folder), join(tmp, `away-${i}`));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    await repo.reviewedAfterWithdrawal(pid, (await allFor(pid, here))[0]!.id, "kept with their consent");
    if (old) {
      const lines = (await readFile(listPath(), "utf8")).trimEnd().split("\n").map((l) => ({ ...(JSON.parse(l) as object), cause: undefined }));
      await writeFile(listPath(), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    }
    await rename(join(tmp, "away-0"), path(late[0]!.folder));
    await reopen();
    expect((await allFor(pid, here)).map((e) => e.status)).toEqual(["resolved"]);
    expect(await allFor(pid, late[0]!.id)).toHaveLength(1);
    expect((await withdrawals(pid)).map((w) => w.flagged)).toEqual([1, 1]);
  });

  it("rules that refuse the change: no entry in the log at any opening; two looks at once, once they allow it, put up one entry", async () => {
    const { c, late } = await withdrawnWhileAway(pid);
    await rename(path(late[0]!.folder), join(tmp, "away"));
    await reopen();
    await repo.withdrawConsent(pid, c.id);
    await rename(join(tmp, "away"), path(late[0]!.folder));
    const rules = path(`${folder()}/governance.yaml`);
    const readable = await readFile(rules, "utf8");
    await writeFile(rules, "identifiability: [");
    const log = await logText();
    for (let i = 0; i < 3; i++) await reopen();
    expect(await logText()).toBe(log);
    expect(await allFor(pid, late[0]!.id)).toEqual([]);
    await writeFile(rules, readable);
    const lines = (await readFile(listPath(), "utf8")).split("\n").length;
    const core = (repo as unknown as { core: RepoCore }).core;
    await Promise.all([flagLateLinkedSources(core, pid), flagLateLinkedSources(core, pid)]);
    expect((await readFile(listPath(), "utf8")).split("\n")).toHaveLength(lines + 1);
    expect(await withdrawals(pid)).toHaveLength(2);
  });
});

describe("FR-1065: the sealed details of people the project's record does not name yet (a folder that a sync program fills)", () => {
  const reopen = async () => (repo = await openTestRepo(lib, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: FAST }));
  const at = (enc: string, name: string) => join(lib.root, repo.getProject(enc).folder, name);
  /** The ids that have an entry in the sealed file, as it is on disk. */
  async function sealedIds(enc: string): Promise<{ participants: string[]; sessions: string[]; consents: string[] }> {
    const k = projectDataKey(repo, enc)!;
    const j = JSON.parse((await decryptBytes((id) => (id === k.keyId ? k.key : undefined), await readFile(at(enc, "fieldwork.json.enc")))).toString("utf8")) as Record<string, Record<string, unknown>>;
    const ids = (key: string) => Object.keys(j[key] ?? {}).sort();
    return { participants: ids("participants"), sessions: ids("sessions"), consents: ids("consents") };
  }

  it("the older record is here, the newer sealed file too: a tag made then drops no one's details, place, notes or reason, and all are shown once the record is here", async () => {
    const enc = await pseudonymizingProject();
    const first = await repo.createParticipant(enc, { details: { name: "Rosa Quispe" }, legalBasis: "consent" });
    const c = await repo.createConsent(enc, { participantId: first.id, scope: "audio", date: "2026-03-14" });
    const older = await readFile(at(enc, "project.json"));
    const second = await repo.createParticipant(enc, { details: { name: "Juan Mamani" }, legalBasis: "consent" });
    const s = await repo.createSession(enc, { date: "2026-03-14", place: "Lima", notes: "By the harbour", legalBasis: "consent" });
    await repo.withdrawConsent(enc, c.id, { reason: "asked by phone" });
    const newer = await readFile(at(enc, "project.json"));
    const shown = await repo.getFieldwork(enc);
    await writeFile(at(enc, "project.json"), older);
    await reopen();
    expect((await repo.getFieldwork(enc)).participants.map((p) => p.details)).toEqual([{ name: "Rosa Quispe" }]);
    await repo.createTag(enc, "harbour");
    // What the record does name is written as it is: a change of the details, and their removal.
    await repo.updateParticipant(enc, first.id, { details: { name: "Rosa Q." }, legalBasis: "consent" });
    expect(await sealedIds(enc)).toEqual({ participants: [first.id, second.id].sort(), sessions: [s.id], consents: [c.id] });
    await writeFile(at(enc, "project.json"), newer);
    await reopen();
    const now = await repo.getFieldwork(enc);
    expect(now).toEqual({ ...shown, participants: shown.participants.map((p) => (p.id === first.id ? { ...p, details: { name: "Rosa Q." } } : p)) });
    expect(now.consents[0]!.withdrawn!.reason).toBe("asked by phone");
    await repo.updateParticipant(enc, second.id, { details: null });
    expect((await sealedIds(enc)).participants).toEqual([first.id]);
  });

  it("a deletion takes the entry of the one it names, also when a crash cut the first try", async () => {
    const enc = await pseudonymizingProject();
    const mk = (name: string) => repo.createParticipant(enc, { details: { name }, legalBasis: "consent" });
    const [stays, goes] = [await mk("Rosa Quispe"), await mk("Juan Mamani")];
    const s = await repo.createSession(enc, { date: "2026-03-14", place: "Lima", legalBasis: "consent" });
    const all = { participants: [stays.id, goes.id].sort(), sessions: [s.id], consents: [] };
    for (const point of ["before-changes", "before-audit"] as const) {
      seams.crashAt = point;
      await expect(repo.deleteParticipant(enc, goes.id)).rejects.toThrow();
      await reopen();
      expect(await sealedIds(enc)).toEqual(all);
      expect((await repo.getFieldwork(enc)).participants).toHaveLength(2);
      seams.crashAt = point;
      await expect(repo.deleteSession(enc, s.id)).rejects.toThrow();
      await reopen();
      expect(await sealedIds(enc)).toEqual(all);
    }
    // Committed, then the crash: deleted, and it stays so.
    seams.crashAt = "before-marker-delete";
    await expect(repo.deleteParticipant(enc, goes.id)).rejects.toThrow();
    await reopen();
    await repo.deleteSession(enc, s.id);
    await repo.createTag(enc, "harbour");
    await reopen();
    expect(await sealedIds(enc)).toEqual({ participants: [stays.id], sessions: [], consents: [] });
    expect((await repo.getFieldwork(enc)).participants.map((p) => p.id)).toEqual([stays.id]);
  });

  it("the newer record and log are here, the sealed file still the old one: the next change drops the deleted ones, and only them", async () => {
    const enc = await pseudonymizingProject();
    const mk = (name: string) => repo.createParticipant(enc, { details: { name }, legalBasis: "consent" });
    const [stays, goes] = [await mk("Rosa Quispe"), await mk("Juan Mamani")];
    const s = await repo.createSession(enc, { date: "2026-03-14", place: "Lima", legalBasis: "consent" });
    const older = await readFile(at(enc, "project.json"));
    const unnamed = await mk("Ana Flores");
    const sealed = await readFile(at(enc, "fieldwork.json.enc"));
    await repo.deleteParticipant(enc, goes.id);
    await repo.deleteSession(enc, s.id);
    // The record names neither the deleted ones nor the newest person; the log names the deletions only.
    const rec = JSON.parse(await readFile(at(enc, "project.json"), "utf8")) as { participants: Array<{ id: string }> };
    expect(older.toString("utf8")).not.toContain(unnamed.id);
    await writeFile(at(enc, "project.json"), JSON.stringify({ ...rec, participants: rec.participants.filter((p) => p.id !== unnamed.id) }));
    await writeFile(at(enc, "fieldwork.json.enc"), sealed);
    await reopen();
    await repo.createTag(enc, "harbour");
    expect(await sealedIds(enc)).toEqual({ participants: [stays.id, unnamed.id].sort(), sessions: [], consents: [] });
  });

  it("a deletion that the rules refused is none: the details of a person the record does not name yet stay", async () => {
    const enc = await pseudonymizingProject();
    const older = await readFile(at(enc, "project.json"));
    const p = await repo.createParticipant(enc, { details: { name: "Rosa Quispe" }, legalBasis: "consent" });
    const rules = await readFile(at(enc, "governance.yaml"));
    await writeFile(at(enc, "governance.yaml"), "identifiability: [");
    await reopen();
    await expect(repo.deleteParticipant(enc, p.id)).rejects.toBeInstanceOf(PolicyDeniedError);
    expect((await auditEvents(repo.getProject(enc).folder)).filter((e) => e.details?.op === "participant.delete")).toEqual([expect.objectContaining({ entity: { type: "participant", id: p.id }, decision: expect.objectContaining({ result: "deny" }) })]);
    await writeFile(at(enc, "governance.yaml"), rules);
    await writeFile(at(enc, "project.json"), older);
    await reopen();
    await repo.createTag(enc, "harbour");
    expect((await sealedIds(enc)).participants).toEqual([p.id]);
  });
});

/** Writes an import batch record the way Bulk Import does (unencrypted project). */
async function batchRecord(projectId: string, n: number, state: string, fieldwork: { sessionId?: string; participantIds?: string[] }) {
  const dir = join(lib.root, repo.getProject(projectId).folder, "imports", `batch-${String(n).padStart(4, "0")}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "batch.json"), JSON.stringify({ id: `b${n}`, projectId, number: n, state, fieldwork }));
}

describe("guarded delete covers unfinished imports (R117 I2)", () => {
  it("refuses to delete a session or participant an unfinished import links new sources to; a finished one does not count", async () => {
    const p = await repo.createParticipant(pid, {});
    const s = await repo.createSession(pid, { date: "2026-03-14" });
    await batchRecord(pid, 1, "paused", { sessionId: s.id, participantIds: [p.id] });
    await expect(repo.deleteSession(pid, s.id)).rejects.toThrow(/unfinished import/);
    await expect(repo.deleteParticipant(pid, p.id)).rejects.toThrow(/unfinished import/);
    await batchRecord(pid, 1, "finished", { sessionId: s.id, participantIds: [p.id] });
    await repo.deleteSession(pid, s.id);
    await repo.deleteParticipant(pid, p.id);
  });
});

describe("a consent's document is set only by attaching the form (R117 I3)", () => {
  it("PATCH refuses documentAssetId; detaching needs a reason and is audited", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    await expect(repo.updateConsent(pid, c.id, { documentAssetId: "0190f0f0-0000-7000-8000-0000000000aa" } as never)).rejects.toThrow(/attaching the signed form/);
    const r = await attachConsentDocument(repo, pid, c.id, pdf);
    await expect(repo.updateConsent(pid, c.id, { documentAssetId: null })).rejects.toThrow(/needs a reason/);
    const d = await repo.updateConsent(pid, c.id, { documentAssetId: null, detachReason: "wrong participant's form" });
    expect(d.documentAssetId).toBeUndefined();
    const ev = (await auditEvents(folder())).filter((e) => e.details?.op === "consent.document-detach");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ reason: "wrong participant's form" });
    // The form's source itself is kept.
    expect(repo.listSourceIds(pid)).toContain(r.sourceId);
  });

  it("R463 M2: detaching a form that is no longer attached changes nothing and is not audited as a detach", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    await attachConsentDocument(repo, pid, c.id, pdf);
    await repo.updateConsent(pid, c.id, { documentAssetId: null, detachReason: "wrong participant's form" });
    const detaches = async () => (await auditEvents(folder())).filter((e) => e.details?.op === "consent.document-detach").length;
    const before = await detaches();
    // Detached meanwhile (from another window): asked again from a screen that still showed it attached.
    await expect(repo.updateConsent(pid, c.id, { documentAssetId: null, detachReason: "asked again" })).rejects.toThrow("That form was no longer attached. Nothing was changed.");
    expect(await detaches()).toBe(before);
    // Never attached at all: the same.
    const never = await repo.createConsent(pid, { participantId: p.id, scope: "video", date: "2026-03-15" });
    await expect(repo.updateConsent(pid, never.id, { documentAssetId: null, detachReason: "nothing there" })).rejects.toThrow("That form was no longer attached. Nothing was changed.");
    expect(await detaches()).toBe(before);
  });
});

describe("consent forms follow attach's rules (R117 I4)", () => {
  it("accepts a PDF or an image only, at most 100 MB, never a folder", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const txt = join(tmp, "notes.txt");
    await writeFile(txt, "I agree");
    await expect(attachConsentDocument(repo, pid, c.id, txt)).rejects.toThrow(/not a PDF or an image/);
    const big = join(tmp, "big.pdf");
    await writeFile(big, "%PDF-1.7\n");
    await truncate(big, 100 * 1024 * 1024 + 1);
    await expect(attachConsentDocument(repo, pid, c.id, big)).rejects.toThrow(/larger than 100 MB/);
    await expect(attachConsentDocument(repo, pid, c.id, tmp)).rejects.toThrow(/not a file/);
    const png = join(tmp, "form.png");
    await writeFile(png, tinyPng());
    const r = await attachConsentDocument(repo, pid, c.id, png);
    expect((await repo.getSource(pid, r.sourceId)).assets[0]!.mime).toBe("image/png");
    expect(repo.listSourceIds(pid)).toHaveLength(1);
  });

  it("refuses a photo with GPS in a project that coarsens locations but is not encrypted", async () => {
    const coarse = (await repo.createProject({ name: "Coarse", governanceYaml: IDENT_PLAIN_GOV + "sharing:\n  locationMetadata: coarsen\n", encryption: { enabled: false } })).project.id;
    const p = await repo.createParticipant(coarse, {});
    const c = await repo.createConsent(coarse, { participantId: p.id, scope: "photos", date: "2026-03-14" });
    const tif = join(tmp, "IMG_0001.tif");
    await buildCameraTiff(tif);
    await expect(attachConsentDocument(repo, coarse, c.id, tif)).rejects.toThrow(/[Ll]ocation/);
    expect(repo.listSourceIds(coarse)).toEqual([]);
    expect((await repo.getFieldwork(coarse)).consents[0]!.documentAssetId).toBeUndefined();
  });

  it("FR-787: encryption off and locations coarsened: a photo whose details could not be read is refused in words that say so", async () => {
    const off = (await repo.createProject({ name: "Off", governanceYaml: IDENT_PLAIN_GOV.replace("atRest: optional", 'atRest: "off"') + "sharing:\n  locationMetadata: coarsen\n", encryption: { enabled: false } })).project.id;
    const p = await repo.createParticipant(off, {});
    const c = await repo.createConsent(off, { participantId: p.id, scope: "photos", date: "2026-03-14" });
    const tif = join(tmp, "IMG_0002.tif");
    await buildCameraTiff(tif);
    await expect(attachConsentDocument(repo, off, c.id, tif)).rejects.toThrow(LOCATION_REFUSAL);
    setExifReaderForTests(() => Promise.reject(new Error("exiftool timed out")));
    onTestFinished(() => setExifReaderForTests(undefined));
    const png = join(tmp, "form.png");
    await writeFile(png, tinyPng());
    await expect(attachConsentDocument(repo, off, c.id, png)).rejects.toThrow(LOCATION_UNREAD_REFUSAL);
    expect(repo.listSourceIds(off)).toEqual([]);
  });

  it("FR-1106: a photo of the form whose place is there but cannot be read is refused in the same words, and stored where places are kept", async () => {
    const make = async (name: string, mode: string) => {
      const id = (await repo.createProject({ name, governanceYaml: `${IDENT_PLAIN_GOV.replace("atRest: optional", 'atRest: "off"')}sharing:\n  locationMetadata: ${mode}\n`, encryption: { enabled: false } })).project.id;
      const p = await repo.createParticipant(id, {});
      return { id, consent: await repo.createConsent(id, { participantId: p.id, scope: "photos", date: "2026-03-14" }) };
    };
    const tif = join(tmp, "half.tif");
    await writeFile(tif, placePhoto(HALF_PLACE));
    for (const mode of ["coarsen", "strip"]) {
      const { id, consent } = await make(`Half ${mode}`, mode);
      await expect(attachConsentDocument(repo, id, consent.id, tif)).rejects.toThrow(LOCATION_UNREAD_REFUSAL);
      expect(repo.listSourceIds(id)).toEqual([]);
    }
    const { id, consent } = await make("Half keep", "keep");
    await attachConsentDocument(repo, id, consent.id, tif);
    expect(repo.listSourceIds(id)).toHaveLength(1);
  });
});

// FR-845: a signed form always identifies a person, so a project that asks for a legal basis and has no default one refuses
// it, whatever the project says it holds. The refusal says inside the program that only the default is missing. Its words
// and its audit entry are as before.
describe("FR-845: a signed form refused only for want of a default legal basis carries that mark", () => {
  const NO_BASIS = "Record a legal basis for identifiable data before storing it";
  const USUAL = "consent:\n  requireLegalBasis: true\n";
  const PLAIN = `${USUAL}identifiability:\n  pseudonymizeFileNames: false\nencryption:\n  atRest: optional\n`;

  async function consentIn(yaml: string, encrypted: boolean) {
    const id = (await repo.createProject({ name: `C${Math.random().toString(36).slice(2, 7)}`, governanceYaml: yaml, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } })).project.id;
    const p = await repo.createParticipant(id, {});
    const c = await repo.createConsent(id, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    return { id, consent: c.id };
  }
  const denies = async (id: string) =>
    (await auditEvents(repo.getProject(id).folder)).filter((e) => e.decision?.result === "deny").map((e) => [e.action, e.decision?.reason, e.details?.op]);
  async function refusal(id: string, consent: string, path: string, opts?: { legalBasis?: string }): Promise<PolicyDeniedError> {
    const err = await attachConsentDocument(repo, id, consent, path, opts).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PolicyDeniedError);
    return err as PolicyDeniedError;
  }

  for (const [what, yaml, encrypted] of [
    ["a usual project", USUAL, true],
    ["a project without identifiable information", `${USUAL}identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\n`, true],
  ] as const) {
    it(`${what}: the engine's sentence and one refused "store" entry, as before, with the mark; with a default set the form comes in`, async () => {
      const { id, consent } = await consentIn(yaml, encrypted);
      const e = await refusal(id, consent, pdf);
      expect({ name: e.name, message: e.message, reason: e.reason, action: e.action }).toEqual({ name: "PolicyDeniedError", message: NO_BASIS, reason: NO_BASIS, action: "store" });
      expect(e.missingDefaultBasis).toBe("manual-upload");
      expect(await denies(id)).toEqual([["store", NO_BASIS, "source.create"]]);
      expect(repo.listSourceIds(id)).toEqual([]);
      await writeFile(join(lib.root, repo.getProject(id).folder, "governance.yaml"), yaml.replace("requireLegalBasis: true", 'requireLegalBasis: true\n  defaultLegalBasis: { manual-upload: "consent" }'));
      const r = await attachConsentDocument(repo, id, consent, pdf);
      expect((await repo.getSource(id, r.sourceId)).source.provenance.legal.basis).toBe("consent");
    });
  }

  it("no mark for a refusal the default would not lift: a missing protocol number, a photo's location, a basis given with the form", async () => {
    const irb = await consentIn(`profiles: [irb]\n${USUAL}`, true);
    const e = await refusal(irb.id, irb.consent, pdf);
    expect([e.reason, e.action, e.missingDefaultBasis]).toEqual(["An approved protocol number is required before capture", "capture", undefined]);

    const plain = await consentIn(PLAIN, false);
    const tif = join(tmp, "IMG_0845.tif");
    await buildCameraTiff(tif);
    const photo = await refusal(plain.id, plain.consent, tif);
    expect([photo.reason, photo.missingDefaultBasis]).toEqual([NO_BASIS, undefined]);
    const given = await refusal(plain.id, plain.consent, tif, { legalBasis: "consent" });
    expect([given.reason, given.missingDefaultBasis]).toEqual([LOCATION_NEEDS_ENCRYPTION, undefined]);
    // A blank basis given with the form is refused as none, and the default would not take its place.
    const blank = await refusal(plain.id, plain.consent, pdf, { legalBasis: "\u200b" });
    expect([blank.reason, blank.missingDefaultBasis]).toEqual([NO_BASIS, undefined]);
    // The same project, a form without a location: the default is all that is missing.
    expect((await refusal(plain.id, plain.consent, pdf)).missingDefaultBasis).toBe("manual-upload");
  });
});

describe("a consent form stays linked to its consent (R117 I5)", () => {
  it("a crash between storing the form and linking it, then a retry, leaves exactly one source, linked", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    // Step 1 happened (the form's source exists, carrying the consent's id), step 2 did not.
    const orphan = await repo.createSource(pid, draft({ participantIds: [p.id] }), [{ path: pdf, role: "original", handling: "copy" }], {
      provenance: { ...provenance(), externalKeys: { consentId: c.id } },
    });
    const r = await attachConsentDocument(repo, pid, c.id, pdf);
    expect(r.sourceId).toBe(orphan.source.id);
    expect(repo.listSourceIds(pid)).toEqual([orphan.source.id]);
    expect((await repo.getFieldwork(pid)).consents[0]!.documentAssetId).toBe(orphan.assets[0]!.id);
  });

  it("the reconciler links an orphaned form when the library is opened again", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const orphan = await repo.createSource(pid, draft({ participantIds: [p.id] }), [{ path: pdf, role: "original", handling: "copy" }], {
      provenance: { ...provenance(), externalKeys: { consentId: c.id } },
    });
    expect(await reconcileConsentDocuments(repo, pid)).toBe(1);
    expect((await repo.getFieldwork(pid)).consents[0]!.documentAssetId).toBe(orphan.assets[0]!.id);
    expect(await reconcileConsentDocuments(repo, pid)).toBe(0);
  });

  it("runs the reconciler on open", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const orphan = await repo.createSource(pid, draft({ participantIds: [p.id] }), [{ path: pdf, role: "original", handling: "copy" }], {
      provenance: { ...provenance(), externalKeys: { consentId: c.id } },
    });
    const again = await openRepo(lib, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester" });
    expect((await again.getFieldwork(pid)).consents[0]!.documentAssetId).toBe(orphan.assets[0]!.id);
  });
});

describe("a detached form stays detached (R119 I-a, I-b)", () => {
  it("attach, detach with a reason, reconcile: nothing is re-linked", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const r = await attachConsentDocument(repo, pid, c.id, pdf);
    const d = await repo.updateConsent(pid, c.id, { documentAssetId: null, detachReason: "the wrong participant's form" });
    expect(d.detachedAssetIds).toEqual([r.assetId]);
    expect(await reconcileConsentDocuments(repo, pid)).toBe(0);
    expect((await repo.getFieldwork(pid)).consents[0]!.documentAssetId).toBeUndefined();
    // Reopening runs the reconciler too.
    const again = await openRepo(lib, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester" });
    expect((await again.getFieldwork(pid)).consents[0]!.documentAssetId).toBeUndefined();
  });

  it("attaching the detached file again needs an explicit re-attach, which is audited", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const r = await attachConsentDocument(repo, pid, c.id, pdf);
    await repo.updateConsent(pid, c.id, { documentAssetId: null, detachReason: "scanned upside down" });
    await expect(attachConsentDocument(repo, pid, c.id, pdf)).rejects.toThrow(/detached.*re-attach/i);
    const back = await attachConsentDocument(repo, pid, c.id, pdf, { reattach: true });
    expect(back.assetId).toBe(r.assetId);
    expect(back.consent.documentAssetId).toBe(r.assetId);
    expect(back.consent.detachedAssetIds ?? []).toEqual([]);
    expect((await auditEvents(folder())).some((e) => e.details?.op === "consent.document-reattach")).toBe(true);
  });

  it("attaching a different form while one is attached is refused", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    await attachConsentDocument(repo, pid, c.id, pdf);
    const other = join(tmp, "other.png");
    await writeFile(other, tinyPng());
    await expect(attachConsentDocument(repo, pid, c.id, other)).rejects.toThrow(/Detach the current form first, and give a reason/);
    expect(repo.listSourceIds(pid)).toHaveLength(1);
  });
});

describe("updateSource and fieldwork links (R119)", () => {
  it("checks the participants and session exist, and flags links to a withdrawn participant", async () => {
    const p = await repo.createParticipant(pid, {});
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    await repo.withdrawConsent(pid, c.id);
    const src = await repo.createSource(pid, draft(), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    await expect(repo.updateSource(pid, src.source.id, { participantIds: ["0190f0f0-0000-7000-8000-000000000000"] })).rejects.toBeInstanceOf(NotFoundError);
    await expect(repo.updateSource(pid, src.source.id, { sessionId: "0190f0f0-0000-7000-8000-000000000000" })).rejects.toBeInstanceOf(NotFoundError);
    await repo.updateSource(pid, src.source.id, { participantIds: [p.id] });
    expect(await pendingReviewFor(pid, src.source.id)).toHaveLength(1);
  });
});

describe("protocol documents: limits and failures (R119)", () => {
  afterEach(() => {
    protocolSeams.copyMaxBytes = undefined;
    seams.failAuditAppendFor = undefined;
  });

  it("enforces the byte cap on what was actually copied (a file that grew after the check); nothing is kept", async () => {
    protocolSeams.copyMaxBytes = 8; // as if the file had grown past the cap after it was checked
    const r = await addProtocolDocuments(repo, pid, [pdf]);
    expect(r).toEqual([{ file: "input.pdf", outcome: "failed", reason: expect.stringMatching(/larger than 100 MB/) }]);
    expect(await listProtocolDocuments(repo, pid)).toEqual([]);
  });

  it("a damaged names list gives a plain error and an integrity warning, and is never overwritten", async () => {
    const enc = (await repo.createProject({ name: "Sealed", governanceYaml: "", encryption: { enabled: true, passphrase: PASS } })).project;
    await addProtocolDocuments(repo, enc.id, [pdf]);
    const manifest = join(lib.root, enc.folder, "protocol", "manifest.json.enc");
    await writeFile(manifest, "garbage");
    await expect(listProtocolDocuments(repo, enc.id)).rejects.toThrow(/names of the protocol documents cannot be read/);
    expect(repo.integrityWarnings.some((w) => w.projectId === enc.id && w.kind === "protocol-manifest-unreadable")).toBe(true);
    const r = await addProtocolDocuments(repo, enc.id, [pdf]);
    expect(r[0]).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/names of the protocol documents cannot be read/) });
    expect(await readFile(manifest, "utf8")).toBe("garbage");
  });

  it("an error while copying one file still gives a result for every file", async () => {
    const txt = join(tmp, "approval.txt");
    await writeFile(txt, "Approved.\n");
    seams.failAuditAppendFor = pid;
    const r = await addProtocolDocuments(repo, pid, [pdf, join(tmp, "missing.pdf"), txt]);
    expect(r.map((x) => [x.file, x.outcome])).toEqual([["input.pdf", "failed"], ["missing.pdf", "failed"], ["approval.txt", "failed"]]);
    expect(r[0]!.reason).toMatch(/could not be copied/);
  });
});
