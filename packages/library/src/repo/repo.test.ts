import { createHash } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LibraryRelativePath,
  SourceFile,
  newId,
  sealEvent,
  verifyChain,
  type AuditEvent,
  type Provenance,
  type SourceDraft,
} from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decryptStream } from "../crypto/format.js";
import { KeyRing, WrongPassphraseError } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary, openLibrary, type Library } from "../library.js";
import {
  GovernanceViolationError,
  ImmutableProvenanceError,
  PolicyDeniedError,
  ProjectLockedError,
  ReadOnlyLibraryError,
  PathEscapeError,
  RecoveryPendingError,
  TornFileError,
  type IndexSink,
  type Repo,
} from "./index.js";
import { SimulatedCrash, openTestRepo, seams, type InternalOptions } from "./testing.js";
import { AnchorStore } from "./audit-store.js";
import { appendDurable } from "./io.js";
import type { RepoOptions } from "./state.js";

const FAST = 2 ** 10;
const NOW = "2026-11-09T14:30:00.000Z";

/** Unencrypted, non-identifying project. */
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
`;
/** Unencrypted project holding identifiable data without pseudonymized names. */
const IDENT_PLAIN_GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
captureMethods: [manual_upload, downloader]
`;
/** Defaults: identifiable, pseudonymized names, encryption required. */
const STRICT_GOV = `captureMethods: [manual_upload, downloader]
`;

let tmp: string;
let lib: Library;
let ring: KeyRing;
let now: Date;
let pdf: string;
let pdfBytes: Buffer;

function mkDeps(): Deps {
  return {
    clock: () => now,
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

type Opts = RepoOptions & InternalOptions;
async function repoFor(over: Opts = {}, library: Library = lib): Promise<Repo> {
  return openTestRepo(library, ring, { clock: () => now, tz: "UTC", actor: "tester", scryptN: FAST, ...over });
}

function draft(over: Partial<SourceDraft> = {}): SourceDraft {
  return {
    projectIds: [],
    type: "article-journal",
    title: { variants: [{ lang: "en", kind: "original", value: "Title of Article" }] },
    creators: [{ family: "Smith", given: "Jane", role: "author" }],
    issued: "2025",
    identifiers: {},
    caseAttributes: {},
    availability: { status: "available" },
    collectionIds: [],
    tagIds: [],
    participantIds: [],
    ...over,
  };
}

function provenance(over: Partial<Provenance> = {}): Provenance {
  return {
    captureMethod: "manual_upload",
    capturedAt: NOW,
    tool: { name: "ao", version: "0.0.0" },
    fileHashes: {},
    legal: { status: "public" },
    identifiable: false,
    ...over,
  };
}

const pdfFile = () => [{ path: pdf, role: "original" as const, handling: "copy" as const }];

async function walk(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    out.push(rel);
    if (e.isDirectory()) out.push(...(await walk(join(dir, e.name), rel)));
  }
  return out;
}
/**
 * `text` with every JSON string that is base64 of 16 characters or more (a sealed line's nonce and ciphertext, a key
 * file's salt, nonce and wrapped key) emptied. A word of a few letters turns up by chance in random base64 now and then
 * (CI #560 found "Ana" in a ciphertext), so a short word is looked for here.
 */
const withoutBase64 = (text: string) => text.replace(/"[A-Za-z0-9+/]{16,}={0,2}"/gu, '""');

async function auditEvents(projectDir: string): Promise<AuditEvent[]> {
  const dir = join(projectDir, "audit");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) {
    const text = await readFile(join(dir, f), "utf8");
    for (const line of text.split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  }
  return out;
}

async function changeLines(projectDir: string): Promise<Array<Record<string, unknown>>> {
  const dir = join(projectDir, "changes");
  const out: Array<Record<string, unknown>> = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line));
  }
  return out;
}

async function decrypt(path: string): Promise<Buffer> {
  const d = decryptStream((id) => ring.get(id));
  const parts: Buffer[] = [];
  const input = await readFile(path);
  d.on("data", (c: Buffer) => parts.push(c));
  await new Promise<void>((resolve, reject) => {
    d.on("end", resolve).on("error", reject);
    d.end(input);
  });
  return Buffer.concat(parts);
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-repo-"));
  now = new Date(NOW);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", mkDeps());
  pdf = join(tmp, "input.pdf");
  pdfBytes = Buffer.from("%PDF-1.7\nhello research\n%%EOF\n");
  await writeFile(pdf, pdfBytes);
});

afterEach(async () => {
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

describe("unencrypted project + source", () => {
  it("creates the project layout", async () => {
    const repo = await repoFor();
    const { project, recoveryCode } = await repo.createProject({
      name: "Instagram Discourse 2026",
      governanceYaml: OPEN_GOV,
      encryption: { enabled: false },
    });
    expect(recoveryCode).toBeUndefined();
    expect(project.folder).toBe("Projects/Instagram Discourse 2026");
    const dir = join(lib.root, project.folder);
    const files = await walk(dir);
    expect(files).toEqual(
      expect.arrayContaining(["project.json", "governance.yaml", "audit/0001.jsonl", "changes/2026-11.jsonl", "Sources"]),
    );
    expect(files).not.toContain("keys");
    expect(await readFile(join(dir, "governance.yaml"), "utf8")).toBe(OPEN_GOV);
    expect(verifyChain(await auditEvents(dir)).ok).toBe(true);
    expect(repo.listProjects().map((p) => p.id)).toEqual([project.id]);
  });

  it("stores a PDF under a readable folder, with source.json, audit chain and change log", async () => {
    const repo = await repoFor();
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const sf = await repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() });

    const short = /\[([0-9a-z]{4,})\]$/.exec(sf.source.folder)![1]!;
    const folder = `Projects/P/Sources/2025 Smith - Title of Article [${short}]`;
    expect(sf.source.folder).toBe(folder);
    const original = `${folder}/original/2025 Smith - Title of Article.pdf`;
    expect(sf.assets.map((a) => a.path)).toEqual([original]);
    expect((await readFile(join(lib.root, original))).equals(pdfBytes)).toBe(true);

    const onDisk = SourceFile.parse(JSON.parse(await readFile(join(lib.root, folder, "source.json"), "utf8")));
    expect(onDisk.source.id).toBe(sf.source.id);
    expect(onDisk.source.projectIds).toEqual([project.id]);
    expect(onDisk.source.provenance.fileHashes[sf.assets[0]!.id]).toBe(sf.assets[0]!.sha256);
    expect(onDisk.source.citationKey).toBe("smith2025title");

    const dir = join(lib.root, project.folder);
    const events = await auditEvents(dir);
    expect(verifyChain(events).ok).toBe(true);
    const forSource = events.filter((e) => e.entity?.id === sf.source.id);
    expect(forSource.map((e) => e.action)).toEqual(["capture", "store"]);
    expect(forSource.every((e) => e.decision?.result !== "deny")).toBe(true);

    const changes = await changeLines(dir);
    const creates = changes.filter((c) => c.op === "create").map((c) => (c.entity as { type: string; id: string }));
    expect(creates).toEqual(
      expect.arrayContaining([
        { type: "source", id: sf.source.id },
        { type: "asset", id: sf.assets[0]!.id },
      ]),
    );
    expect(await repo.getSource(project.id, sf.source.id)).toEqual(onDisk);
  });

  it("every path stored in source.json passes LibraryRelativePath", async () => {
    const repo = await repoFor();
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const sf = await repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() });
    await repo.addDerivedAsset(project.id, sf.source.id, derivedInput(sf.assets[0]!.id));
    const json = JSON.parse(await readFile(join(lib.root, sf.source.folder, "source.json"), "utf8"));
    const paths = [json.source.folder, ...json.assets.map((a: { path: string }) => a.path)];
    expect(paths).toHaveLength(3);
    for (const p of paths) {
      expect(LibraryRelativePath.safeParse(p).success, p).toBe(true);
      expect(p.startsWith("Projects/P/")).toBe(true);
    }
  });

  it("calls the index sink last, after files, change log and audit are written", async () => {
    const seen: string[] = [];
    let sourceJsonExisted = false;
    let auditLen = 0;
    const index: IndexSink = {
      indexProject: (p) => {
        seen.push(`project:${p.name}`);
      },
      indexSource: async (sf) => {
        seen.push(`source:${sf.source.id}`);
        sourceJsonExisted = (await stat(join(lib.root, sf.source.folder, "source.json")).catch(() => null)) !== null;
        auditLen = (await auditEvents(join(lib.root, "Projects/P"))).length;
      },
      removeSource: (id) => {
        seen.push(`remove:${id}`);
      },
    };
    const repo = await repoFor({ index });
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const before = (await auditEvents(join(lib.root, project.folder))).length;
    const sf = await repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() });
    expect(sourceJsonExisted).toBe(true);
    expect(auditLen).toBe(before + 2);
    await repo.deleteSource(project.id, sf.source.id);
    expect(seen).toEqual(["project:P", `source:${sf.source.id}`, `remove:${sf.source.id}`]);
  });
});

function derivedInput(parent: string) {
  return {
    fromPath: pdf,
    kind: "ocr",
    lang: "en",
    tool: "tesseract-5",
    ext: "txt",
    derivation: {
      parents: [parent],
      operation: "ocr",
      provider: "tesseract",
      ranAt: "local",
      params: {},
      at: NOW,
      triggeredBy: "tester",
    },
  };
}

describe("encrypted project", () => {
  async function setup(over: Opts = {}) {
    const repo = await repoFor(over);
    const created = await repo.createProject({
      name: "Secret",
      governanceYaml: STRICT_GOV,
      encryption: { enabled: true, passphrase: "correct horse" },
    });
    return { repo, ...created, dir: join(lib.root, created.project.folder) };
  }

  it("encrypts source.json and originals and keeps a non-identifying manifest", async () => {
    const { repo, project, recoveryCode, dir } = await setup();
    expect(recoveryCode).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){7}$/);
    const keyFile = JSON.parse(await readFile(join(dir, "keys/project-key.json"), "utf8"));
    expect(Object.keys(keyFile).sort()).toEqual(["keyId", "passphrase", "recovery"]);
    expect(JSON.stringify(keyFile)).not.toContain(recoveryCode!.replace(/-/g, ""));

    const d = draft({
      title: {
        variants: [
          { lang: "en", kind: "original", value: "Title of Article" },
          { lang: "fr", kind: "translated", value: "Titre de l'article" },
        ],
      },
      container: { variants: [{ lang: "en", kind: "original", value: "Journal of Hidden Things" }] },
    });
    const sf = await repo.createSource(project.id, d, pdfFile(), { provenance: provenance() });
    const folder = join(lib.root, sf.source.folder);
    expect(await readdir(folder)).toEqual(expect.arrayContaining(["source.json.enc", "original"]));
    expect(await readdir(folder)).not.toContain("source.json");
    const asset = sf.assets[0]!;
    expect(asset.path.endsWith(".pdf.enc")).toBe(true);
    expect(asset.encrypted).toBe(true);
    expect((await decrypt(join(lib.root, asset.path))).equals(pdfBytes)).toBe(true);

    const manifestText = await readFile(join(dir, "manifest.json"), "utf8");
    const manifest = JSON.parse(manifestText);
    expect(manifest).toEqual({
      formatVersion: 1,
      sources: [{ id: sf.source.id, type: "article-journal", issuedYear: "2025", folder: sf.source.folder, files: [asset.path] }],
    });
    expect(manifestText).not.toMatch(/"title"|Titre|Hidden Things|Jane/);

    const back = SourceFile.parse(JSON.parse((await decrypt(join(folder, "source.json.enc"))).toString("utf8")));
    expect(back).toEqual(sf);
    // Change log lines carry no plaintext entity data.
    const changes = await readFile(join(dir, "changes/2026-11.jsonl"), "utf8");
    expect(changes).not.toMatch(/Title of Article|Smith/);
  });

  it("writes key files with mode 0600", async () => {
    if (process.platform === "win32") return;
    const { dir } = await setup();
    expect((await stat(join(dir, "keys/project-key.json"))).mode & 0o777).toBe(0o600);
  });

  it("pseudonymizes handles in every file and folder name", async () => {
    const { repo, project, dir } = await setup();
    const mp4 = join(tmp, "@maria.cocina reel.mp4");
    await writeFile(mp4, "video");
    const sf = await repo.createSource(
      project.id,
      draft({
        type: "social-post",
        title: { variants: [{ lang: "es", kind: "original", value: "Cocinando con @maria.cocina" }] },
        creators: [{ literal: "@maria.cocina", handle: "@maria.cocina", role: "uploader" }],
        issued: "2026-03-14",
        identifiers: { platform: "instagram" },
      }),
      [{ path: mp4, role: "original", handling: "copy" }],
      { provenance: provenance({ captureMethod: "downloader", identifiable: true, legal: { status: "consented", basis: "consent" } }) },
    );
    await repo.addDerivedAsset(project.id, sf.source.id, { ...derivedInput(sf.assets[0]!.id), fromPath: mp4 });
    // Given name alone, and a researcher (interviewer) who is not a participant.
    const interview = await repo.createSource(
      project.id,
      draft({
        type: "interview",
        title: { variants: [{ lang: "es", kind: "original", value: "Entrevista con Maria" }] },
        creators: [
          { given: "Ana", family: "Ruiz", role: "interviewer" },
          { given: "Maria", family: "Lopez", role: "interviewee" },
        ],
        issued: "2026-03-20",
      }),
      pdfFile(),
      { provenance: provenance({ identifiable: true, legal: { status: "consented", basis: "consent" } }) },
    );
    expect(interview.source.folder).toMatch(/Sources\/2026-03-20 P-002 - Entrevista con P-002 \[[0-9a-z]{4,}\]$/);
    const names = await walk(join(lib.root, "Projects"));
    expect(names.length).toBeGreaterThan(5);
    for (const n of names) expect(n.toLowerCase()).not.toContain("maria");
    expect(sf.source.folder).toMatch(/Sources\/2026-03-14 P-001 - Cocinando con P-001 \[[0-9a-z]{4,}\]$/);
    // Plaintext files under the project mention no handle either.
    for (const n of names) {
      const p = join(lib.root, "Projects", n);
      if ((await stat(p)).isDirectory() || n.endsWith(".enc")) continue;
      expect(withoutBase64(await readFile(p, "utf8")).toLowerCase(), n).not.toContain("maria");
    }
    // The pseudonym map is encrypted and maps the handle to the participant code.
    const map = JSON.parse((await decrypt(join(dir, "keys/pseudonyms.json.enc"))).toString("utf8"));
    expect(map).toEqual({ formatVersion: 1, map: { "@maria.cocina": "P-001", "Maria Lopez": "P-002" } });
    const fw = await repo.getFieldwork(project.id);
    expect(fw.participants.map((p) => p.code)).toEqual(["P-001", "P-002"]);
    expect(interview.source.participantIds).toEqual([fw.participants[1]!.id]);
    expect(sf.source.participantIds).toEqual([fw.participants[0]!.id]);
  });

  it("locks and unlocks with the passphrase or the recovery code", async () => {
    const { repo, project, recoveryCode } = await setup();
    const sf = await repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() });
    expect(repo.isUnlocked(project.id)).toBe(true);
    repo.lockProject(project.id);
    expect(repo.isUnlocked(project.id)).toBe(false);
    await expect(repo.getSource(project.id, sf.source.id)).rejects.toBeInstanceOf(ProjectLockedError);
    const before = await walk(join(lib.root, "Projects"));
    await expect(repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() })).rejects.toBeInstanceOf(
      ProjectLockedError,
    );
    expect(await walk(join(lib.root, "Projects"))).toEqual(before);

    await expect(repo.unlockProject(project.id, "wrong")).rejects.toBeInstanceOf(WrongPassphraseError);
    await repo.unlockProject(project.id, "correct horse");
    expect((await repo.getSource(project.id, sf.source.id)).source.id).toBe(sf.source.id);
    repo.lockProject(project.id);
    await repo.unlockProject(project.id, recoveryCode!.toLowerCase());
    expect(repo.isUnlocked(project.id)).toBe(true);
  });

  it("stores identifying participant details only in fieldwork.json.enc", async () => {
    const { repo, project, dir } = await setup();
    const p1 = await repo.createParticipant(project.id, { details: { name: "Rosa Quispe" }, legalBasis: "consent" });
    const p2 = await repo.createParticipant(project.id, {});
    expect([p1.code, p2.code]).toEqual(["P-001", "P-002"]);
    expect(await readFile(join(dir, "project.json"), "utf8")).not.toContain("Rosa");
    const fw = JSON.parse((await decrypt(join(dir, "fieldwork.json.enc"))).toString("utf8"));
    expect(fw.participants[p1.id]).toEqual({ name: "Rosa Quispe" });
    expect((await repo.getFieldwork(project.id)).participants[0]!.details).toEqual({ name: "Rosa Quispe" });
    // Session place/notes are identifying: governed as such and kept out of project.json.
    await expect(repo.createSession(project.id, { date: "2026-03-14", place: "Calle Ocho 12" })).rejects.toBeInstanceOf(
      PolicyDeniedError,
    );
    const s = await repo.createSession(project.id, { date: "2026-03-14", place: "Calle Ocho 12", notes: "met Rosa", legalBasis: "consent" });
    const pj = await readFile(join(dir, "project.json"), "utf8");
    expect(pj).not.toMatch(/Calle Ocho|met Rosa/);
    const fw2 = JSON.parse((await decrypt(join(dir, "fieldwork.json.enc"))).toString("utf8"));
    expect(fw2.sessions[s.id]).toEqual({ place: "Calle Ocho 12", notes: "met Rosa" });
    expect((await repo.getFieldwork(project.id)).sessions[0]).toMatchObject({ place: "Calle Ocho 12", notes: "met Rosa" });
  });
});

describe("governance", () => {
  it("denied capture throws PolicyDeniedError, writes nothing but a deny audit event", async () => {
    const repo = await repoFor();
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const dir = join(lib.root, project.folder);
    const before = await walk(dir);
    const err = await repo
      .createSource(project.id, draft(), pdfFile(), { provenance: provenance({ captureMethod: "downloader" }) })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PolicyDeniedError);
    expect((err as PolicyDeniedError).reason).toMatch(/downloader is not enabled/);
    expect(await readdir(join(dir, "Sources"))).toEqual([]);
    expect(await walk(dir)).toEqual(before);
    const events = await auditEvents(dir);
    expect(verifyChain(events).ok).toBe(true);
    const last = events[events.length - 1]!;
    expect(last.action).toBe("capture");
    expect(last.decision).toMatchObject({ result: "deny", reason: expect.stringMatching(/downloader/) });
  });

  it("passes the researcher's time zone to the policy engine (R17)", async () => {
    const gov = `${OPEN_GOV}protocol:
  number: "IRB-1"
  expires: "2026-11-09"
`;
    now = new Date("2026-11-10T03:00:00.000Z"); // still 9 Nov in Los Angeles
    const la = await repoFor({ tz: "America/Los_Angeles" });
    const { project } = await la.createProject({ name: "P", governanceYaml: gov, encryption: { enabled: false } });
    await expect(la.createSource(project.id, draft(), pdfFile(), { provenance: provenance() })).resolves.toBeDefined();
    const utc = await repoFor({ tz: "UTC" });
    await expect(utc.createSource(project.id, draft(), pdfFile(), { provenance: provenance() })).rejects.toThrow(
      /Protocol expired on 2026-11-09/,
    );
  });

  it("fails closed when governance.yaml is edited to need encryption, or becomes invalid", async () => {
    const repo = await repoFor();
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const dir = join(lib.root, project.folder);
    await writeFile(join(dir, "governance.yaml"), "identifiability:\n  containsIdentifiable: false\n");
    await expect(repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() })).rejects.toThrow(
      /requires encryption at rest/,
    );
    await writeFile(join(dir, "governance.yaml"), "nonsense: [");
    await expect(repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() })).rejects.toThrow(
      /Policy could not be evaluated/,
    );
    expect(await readdir(join(dir, "Sources"))).toEqual([]);
    const denies = (await auditEvents(dir)).filter((e) => e.decision?.result === "deny");
    expect(denies.map((e) => e.action)).toEqual(["store", "capture"]);
  });

  it("refuses an identifiable, pseudonymized project without encryption", async () => {
    const repo = await repoFor();
    await expect(
      repo.createProject({
        name: "P",
        governanceYaml: "encryption:\n  atRest: optional\n",
        encryption: { enabled: false },
      }),
    ).rejects.toThrow(GovernanceViolationError);
    await expect(
      repo.createProject({ name: "Q", governanceYaml: "identifiability:\n  containsIdentifiable: false\n", encryption: { enabled: false } }),
    ).rejects.toThrow(/encryption/i);
    expect(await readdir(join(lib.root, "Projects"))).toEqual([]);
  });

  it("writes unencrypted identifiable files with mode 0600", async () => {
    if (process.platform === "win32") return;
    const repo = await repoFor();
    const { project } = await repo.createProject({ name: "P", governanceYaml: IDENT_PLAIN_GOV, encryption: { enabled: false } });
    const sf = await repo.createSource(project.id, draft(), pdfFile(), {
      provenance: provenance({ identifiable: true, legal: { status: "consented", basis: "consent" } }),
    });
    expect((await stat(join(lib.root, sf.assets[0]!.path))).mode & 0o777).toBe(0o600);
    expect((await stat(join(lib.root, sf.source.folder, "source.json"))).mode & 0o777).toBe(0o600);
    const d = await repo.addDerivedAsset(project.id, sf.source.id, derivedInput(sf.assets[0]!.id));
    expect((await stat(join(lib.root, d.path))).mode & 0o777).toBe(0o600);
    expect((await stat(join(lib.root, project.folder, "changes/2026-11.jsonl"))).mode & 0o777).toBe(0o600);
    // Sessions with a place make project.json identifying (0600).
    expect((await stat(join(lib.root, project.folder, "project.json"))).mode & 0o777).not.toBe(0o600);
    await repo.createSession(project.id, { date: "2026-03-14", place: "Lima", legalBasis: "consent" });
    expect((await stat(join(lib.root, project.folder, "project.json"))).mode & 0o777).toBe(0o600);
  });

  it("writes every unencrypted change log 0600, even without identifiable data (R19)", async () => {
    if (process.platform === "win32") return;
    const repo = await repoFor();
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const changes = join(lib.root, project.folder, "changes/2026-11.jsonl");
    expect((await stat(changes)).mode & 0o777).toBe(0o600);
    await repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() });
    expect((await stat(changes)).mode & 0o777).toBe(0o600);
    now = new Date("2026-12-01T10:00:00.000Z"); // a new month file, created by a mutation
    await repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() });
    expect((await stat(join(lib.root, project.folder, "changes/2026-12.jsonl"))).mode & 0o777).toBe(0o600);
    await repo.createTag("workspace", "x");
    expect((await stat(join(lib.root, "changes/2026-12.jsonl"))).mode & 0o777).toBe(0o600);
  });
});

describe("sources", () => {
  let repo: Repo;
  let pid: string;
  beforeEach(async () => {
    repo = await repoFor();
    pid = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
  });

  it("updateSource rejects provenance changes and applies other edits with change entries", async () => {
    const sf = await repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() });
    const changed = { ...sf.source.provenance, capturedAt: "2026-01-01T00:00:00.000Z" };
    await expect(repo.updateSource(pid, sf.source.id, { provenance: changed })).rejects.toBeInstanceOf(ImmutableProvenanceError);
    // Same provenance (deep-equal copy) is fine.
    now = new Date("2026-11-09T15:00:00.000Z");
    const up = await repo.updateSource(pid, sf.source.id, {
      provenance: structuredClone(sf.source.provenance),
      publisher: "Acme Press",
    });
    expect(up.source.publisher).toBe("Acme Press");
    expect(up.source.modifiedAt).toBe("2026-11-09T15:00:00.000Z");
    expect(up.source.provenance).toEqual(sf.source.provenance);
    const changes = await changeLines(join(lib.root, "Projects/P"));
    expect(changes.some((c) => c.op === "update" && c.field === "/publisher" && c.value === "Acme Press")).toBe(true);
  });

  it("recheckSource saves a changed verification (governed, change-logged) and skips an unchanged one", async () => {
    const sf = await repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() });
    const file = join(lib.root, sf.source.folder, "source.json");
    const stale = JSON.parse(await readFile(file, "utf8"));
    stale.verification = { "/bogus": { status: "conflict", checks: [], reason: "stale" } };
    await writeFile(file, JSON.stringify(stale, null, 2));
    expect(Object.keys((await repo.getSource(pid, sf.source.id)).verification)).toEqual(["/bogus"]);

    now = new Date("2026-11-09T16:00:00.000Z");
    const saved = await repo.recheckSource(pid, sf.source.id);
    expect(saved.verification["/bogus"]).toBeUndefined();
    expect(saved.source.modifiedAt).toBe("2026-11-09T16:00:00.000Z");
    const onDisk = JSON.parse(await readFile(file, "utf8"));
    expect(onDisk.verification["/bogus"]).toBeUndefined();
    expect(Object.keys(onDisk.verification)).toEqual(Object.keys(saved.verification));
    expect((await auditEvents(join(lib.root, "Projects/P"))).map((e) => e.action)).toContain("store"); expect((await changeLines(join(lib.root, "Projects/P"))).some((c) => (c.entity as { type: string }).type === "source" && c.op === "update")).toBe(true);

    now = new Date("2026-11-09T17:00:00.000Z");
    const again = await repo.recheckSource(pid, sf.source.id);
    expect(again.source.modifiedAt).toBe("2026-11-09T16:00:00.000Z"); // unchanged: not written
  });

  it("two derived assets in the same minute never overwrite each other", async () => {
    const sf = await repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() });
    const a = await repo.addDerivedAsset(pid, sf.source.id, derivedInput(sf.assets[0]!.id));
    const firstBytes = await readFile(join(lib.root, a.path));
    await writeFile(pdf, "second version");
    const b = await repo.addDerivedAsset(pid, sf.source.id, derivedInput(sf.assets[0]!.id));
    expect(a.path).toBe(
      `${sf.source.folder}/derived/2025 Smith - Title of Article - ocr - en - tesseract-5 - modified 2026-11-09 1430.txt`,
    );
    expect(b.path).toBe(
      `${sf.source.folder}/derived/2025 Smith - Title of Article - ocr - en - tesseract-5 - modified 2026-11-09 1430 (2).txt`,
    );
    expect((await readFile(join(lib.root, a.path))).equals(firstBytes)).toBe(true);
    expect(await readFile(join(lib.root, b.path), "utf8")).toBe("second version");
    const back = await repo.getSource(pid, sf.source.id);
    expect(back.assets.map((x) => x.id)).toEqual([sf.assets[0]!.id, a.id, b.id]);
  });

  it("deleteSource removes the folder and logs a delete", async () => {
    const sf = await repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() });
    await repo.deleteSource(pid, sf.source.id);
    expect(await readdir(join(lib.root, "Projects/P/Sources"))).toEqual([]);
    expect(await readdir(join(lib.root, ".tmp"))).toEqual([]);
    const changes = await changeLines(join(lib.root, "Projects/P"));
    expect(changes.some((c) => c.op === "delete" && (c.entity as { id: string }).id === sf.source.id)).toBe(true);
    await expect(repo.getSource(pid, sf.source.id)).rejects.toThrow(/not found/);
  });

  it("rolls back every file when the change log append fails", async () => {
    const dir = join(lib.root, "Projects/P");
    const sf = await repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() });
    const sourcesBefore = await readdir(join(dir, "Sources"));
    const sourceJsonBefore = await readFile(join(lib.root, sf.source.folder, "source.json"), "utf8");
    const auditBefore = (await auditEvents(dir)).length;
    // Make the month's change log unappendable.
    await rm(join(dir, "changes/2026-11.jsonl"));
    await mkdir(join(dir, "changes/2026-11.jsonl"));

    await expect(repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).rejects.toThrow();
    expect(await readdir(join(dir, "Sources"))).toEqual(sourcesBefore);
    await expect(repo.addDerivedAsset(pid, sf.source.id, derivedInput(sf.assets[0]!.id))).rejects.toThrow();
    expect(await readdir(join(lib.root, sf.source.folder))).toEqual(["original", "source.json"]);
    expect(await readFile(join(lib.root, sf.source.folder, "source.json"), "utf8")).toBe(sourceJsonBefore);
    await expect(repo.deleteSource(pid, sf.source.id)).rejects.toThrow();
    expect(await readFile(join(lib.root, sf.source.folder, "source.json"), "utf8")).toBe(sourceJsonBefore);
    expect(await readdir(join(lib.root, ".tmp"))).toEqual([]);

    const events = await auditEvents(dir);
    expect(events).toHaveLength(auditBefore);
    expect(verifyChain(events).ok).toBe(true);
    // Repairing the change log lets the next mutation through.
    await rm(join(dir, "changes/2026-11.jsonl"), { recursive: true });
    await expect(repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).resolves.toBeDefined();
  });

  it("removes already-appended audit and change lines when a later audit append fails", async () => {
    // Two events per segment: project.create is #1, the source's capture #2 (0001), its store #3 (0002).
    const r = await repoFor({ auditSegmentSize: 2 });
    const { project } = await r.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const dir = join(lib.root, project.folder);
    await mkdir(join(dir, "audit/0002.jsonl"));
    const changesBefore = await readFile(join(dir, "changes/2026-11.jsonl"), "utf8");
    await expect(r.createSource(project.id, draft(), pdfFile(), { provenance: provenance() })).rejects.toThrow();
    expect(await readdir(join(dir, "Sources"))).toEqual([]);
    expect(await readFile(join(dir, "changes/2026-11.jsonl"), "utf8")).toBe(changesBefore);
    await rm(join(dir, "audit/0002.jsonl"), { recursive: true });
    const events = await auditEvents(dir);
    expect(events).toHaveLength(1);
    // An opening for checking only finds nothing to report, and takes nothing over (FR-967): `r` goes on.
    expect((await repoFor({ auditSegmentSize: 2, noHeal: true })).integrityWarnings).toEqual([]);
    await expect(r.createSource(project.id, draft(), pdfFile(), { provenance: provenance() })).resolves.toBeDefined();
    expect(verifyChain(await auditEvents(dir)).ok).toBe(true);
    // A full opening takes the place of `r`, so it comes after the last change through `r`.
    expect((await repoFor({ auditSegmentSize: 2 })).integrityWarnings).toEqual([]);
  });

  it("read-only library: createSource throws ReadOnlyLibraryError and writes nothing", async () => {
    const ro: Library = { ...lib, mode: "read-only", readOnlyReason: "locked-by-other-device" };
    const roRepo = await repoFor({}, ro);
    const before = await walk(lib.root);
    const anchorsBefore = await readFile(join(tmp, "config/audit-anchors.json"), "utf8");
    await expect(roRepo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).rejects.toBeInstanceOf(
      ReadOnlyLibraryError,
    );
    await expect(
      roRepo.createProject({ name: "X", governanceYaml: OPEN_GOV, encryption: { enabled: false } }),
    ).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    // A denied method would also be refused before policy evaluation (no deny event).
    await expect(
      roRepo.createSource(pid, draft(), pdfFile(), { provenance: provenance({ captureMethod: "downloader" }) }),
    ).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    expect(await walk(lib.root)).toEqual(before);
    expect(await readFile(join(tmp, "config/audit-anchors.json"), "utf8")).toBe(anchorsBefore);
  });
});

describe("collections, tags, fieldwork", () => {
  let repo: Repo;
  let pid: string;
  beforeEach(async () => {
    repo = await repoFor();
    pid = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
  });

  it("creates nested collections, prevents cycles, and deleting removes membership only", async () => {
    const a = await repo.createCollection(pid, "Theory");
    const b = await repo.createCollection(pid, "Methods", a.id);
    const c = await repo.createCollection(pid, "Interviews", b.id);
    await expect(repo.moveCollection(pid, a.id, c.id)).rejects.toThrow(/cycle/);
    await expect(repo.createCollection(pid, "x", newId())).rejects.toThrow(/not found/);
    await repo.moveCollection(pid, c.id, null);
    const sf = await repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() });
    const tag = await repo.createTag(pid, "important", "#ff0000");
    const wtag = await repo.createTag("workspace", "to-read");
    await repo.setMembership(pid, sf.source.id, { collectionIds: [b.id, c.id], tagIds: [tag.id, wtag.id] });
    await expect(repo.setMembership(pid, sf.source.id, { tagIds: [newId()] })).rejects.toThrow(/not found/);

    await repo.deleteCollection(pid, b.id);
    const back = await repo.getSource(pid, sf.source.id);
    expect(back.source.collectionIds).toEqual([c.id]);
    expect(back.source.tagIds).toEqual([tag.id, wtag.id]);
    const pj = JSON.parse(await readFile(join(lib.root, "Projects/P/project.json"), "utf8"));
    expect(pj.collections.map((x: { name: string }) => x.name).sort()).toEqual(["Interviews", "Theory"]);
    expect(pj.tags).toEqual([{ id: tag.id, scope: pid, name: "important", color: "#ff0000" }]);
    const ws = JSON.parse(await readFile(join(lib.root, "tags.json"), "utf8"));
    expect(ws.tags).toEqual([{ id: wtag.id, scope: "workspace", name: "to-read" }]);
  });

  it("creates participants, sessions and consent, and links sources", async () => {
    // Session place/notes are identifying, so use a project governed for identifiable data.
    pid = (await repo.createProject({ name: "Field", governanceYaml: IDENT_PLAIN_GOV, encryption: { enabled: false } })).project.id;
    const p = await repo.createParticipant(pid, {});
    const q = await repo.createParticipant(pid, { code: "P-010" });
    const r = await repo.createParticipant(pid, {});
    expect([p.code, q.code, r.code]).toEqual(["P-001", "P-010", "P-011"]);
    await expect(repo.createParticipant(pid, { code: "P-010" })).rejects.toThrow(/already/);
    const s = await repo.createSession(pid, { date: "2026-03-14", place: "Lima", participantIds: [p.id], legalBasis: "consent" });
    const c = await repo.createConsent(pid, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    const sf = await repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() });
    const linked = await repo.linkSourceToFieldwork(pid, sf.source.id, { participantIds: [p.id], sessionId: s.id });
    expect(linked.source.participantIds).toEqual([p.id]);
    expect(linked.source.sessionId).toBe(s.id);
    const fw = await repo.getFieldwork(pid);
    expect(fw.participants.find((x) => x.id === p.id)!.consentIds).toEqual([c.id]);
    expect(fw.sessions).toEqual([s]);
    expect(fw.consents).toEqual([c]);
  });
});

describe("external audit anchor (R12)", () => {
  async function seeded() {
    const repo = await repoFor();
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    await repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() });
    const dir = join(lib.root, project.folder);
    const file = join(dir, "audit/0001.jsonl");
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    return { project, dir, file, lines };
  }

  it("records the head outside the library and stays quiet on a clean reopen", async () => {
    const { project, dir } = await seeded();
    const anchors = JSON.parse(await readFile(join(tmp, "config/audit-anchors.json"), "utf8"));
    const events = await auditEvents(dir);
    const head = events[events.length - 1]!;
    expect(anchors.anchors[`${lib.id}/${project.id}`]).toMatchObject({ seq: head.seq, hash: head.hash });
    const again = await repoFor();
    expect(again.integrityWarnings).toEqual([]);
  });

  it("flags a tampered audit file as chain-broken and audits the mismatch", async () => {
    const { project, dir, file, lines } = await seeded();
    const ev = JSON.parse(lines[1]!);
    ev.actor = "mallory";
    lines[1] = JSON.stringify(ev);
    await writeFile(file, `${lines.join("\n")}\n`);
    const again = await repoFor();
    expect(again.integrityWarnings).toEqual([{ projectId: project.id, kind: "chain-broken", detail: expect.any(String) }]);
    const events = await auditEvents(dir);
    expect(events[events.length - 1]!.action).toBe("audit.anchor-mismatch");
  });

  it("flags a rewritten (re-hashed) tail as head-mismatch", async () => {
    const { project, file, lines, dir } = await seeded();
    const evs = lines.map((l) => JSON.parse(l) as AuditEvent);
    const last = evs[evs.length - 1]!;
    const prev = evs[evs.length - 2]!;
    const { seq: _s, hash: _h, prevHash: _p, ...body } = last;
    const forged = sealEvent({ ...body, actor: "mallory" }, { seq: prev.seq, hash: prev.hash });
    lines[lines.length - 1] = JSON.stringify(forged);
    await writeFile(file, `${lines.join("\n")}\n`);
    expect(verifyChain(await auditEvents(dir)).ok).toBe(true);
    const again = await repoFor();
    expect(again.integrityWarnings.map((w) => [w.projectId, w.kind])).toEqual([[project.id, "head-mismatch"]]);
    const events = await auditEvents(dir);
    expect(events[events.length - 1]!.action).toBe("audit.anchor-mismatch");
    expect(verifyChain(events).ok).toBe(true);
  });

  it("flags a truncated audit log", async () => {
    const { project, file, lines } = await seeded();
    await writeFile(file, `${lines.slice(0, -1).join("\n")}\n`);
    const again = await repoFor();
    expect(again.integrityWarnings.map((w) => [w.projectId, w.kind])).toEqual([[project.id, "truncated"]]);
  });

  it("rotates audit segments", async () => {
    const repo = await repoFor({ auditSegmentSize: 3 });
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    await repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() });
    await repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() });
    const dir = join(lib.root, project.folder);
    expect((await readdir(join(dir, "audit"))).sort()).toEqual(["0001.jsonl", "0002.jsonl"]);
    expect(verifyChain(await auditEvents(dir)).ok).toBe(true);
    const again = await repoFor({ auditSegmentSize: 3 });
    expect(again.integrityWarnings).toEqual([]);
  });
});

describe("crash recovery (write-ahead marker)", () => {
  let repo: Repo;
  let pid: string;
  let dir: string;
  beforeEach(async () => {
    repo = await repoFor();
    pid = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
    dir = join(lib.root, "Projects/P");
  });
  afterEach(() => {
    seams.crashAt = undefined;
  });

  const markers = async () => (await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("txn-"));

  it("rolls back a create interrupted after the change log, before the audit append", async () => {
    const changesBefore = await readFile(join(dir, "changes/2026-11.jsonl"), "utf8");
    const auditBefore = await auditEvents(dir);
    seams.crashAt = "before-audit";
    await expect(repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).rejects.toBeInstanceOf(SimulatedCrash);
    // The "dead" process left unaudited data live, plus its marker.
    expect(await readdir(join(dir, "Sources"))).toHaveLength(1);
    expect(await markers()).toHaveLength(1);

    const again = await repoFor();
    // FR-729: the warning is kept with the library until dismissed (its id); R527: its record is not in .tmp.
    expect(again.integrityWarnings).toEqual([{ projectId: pid, kind: "rolled-back-incomplete-write", detail: expect.any(String), keptId: expect.any(String) }]);
    expect(await readdir(join(dir, "Sources"))).toEqual([]);
    expect(again.listSourceIds(pid)).toEqual([]);
    expect(await readFile(join(dir, "changes/2026-11.jsonl"), "utf8")).toBe(changesBefore);
    expect(await auditEvents(dir)).toEqual(auditBefore);
    expect(await readdir(join(lib.root, ".tmp"))).toEqual([]);
  });

  it("truncates a partially appended audit (between the capture and store events)", async () => {
    const auditBefore = await auditEvents(dir);
    seams.crashAt = "between-audit";
    await expect(repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await auditEvents(dir)).toHaveLength(auditBefore.length + 1);
    const again = await repoFor();
    expect(again.integrityWarnings.map((w) => w.kind)).toEqual(["rolled-back-incomplete-write"]);
    const events = await auditEvents(dir);
    expect(events).toEqual(auditBefore);
    expect(verifyChain(events).ok).toBe(true);
    expect(await readdir(join(dir, "Sources"))).toEqual([]);
  });

  it("R62(1): append, trash, append again to the same file, then a crash: recovery restores the original", async () => {
    const rel = "Projects/P/notes/log.jsonl";
    await mkdir(join(lib.root, "Projects/P/notes"));
    await writeFile(join(lib.root, rel), "pre\n");
    seams.crashAt = "before-changes";
    await expect(
      repo.mutate(pid, { action: "store", store: { identifiable: false, hasLocation: false } }, async (tx) => {
        await tx.appendLine(rel, "one");
        await tx.trash(rel);
        await tx.appendLine(rel, "two");
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await readFile(join(lib.root, rel), "utf8")).toBe("two\n");
    const again = await repoFor();
    expect(again.integrityWarnings.map((w) => w.kind)).toEqual(["rolled-back-incomplete-write"]);
    expect(await readFile(join(lib.root, rel), "utf8")).toBe("pre\n");
  });

  it("R62: a folder someone else creates between the check and the mkdir is not journaled as new (not removed by recovery)", async () => {
    const theirs = join(lib.root, "Projects/P/theirs");
    seams.beforeMkdir = async (abs) => {
      seams.beforeMkdir = undefined;
      await mkdir(theirs);
      await writeFile(join(theirs, "keep.txt"), "mine");
      void abs;
    };
    seams.crashAt = "before-changes";
    await expect(
      repo.mutate(pid, { action: "store", store: { identifiable: false, hasLocation: false } }, async (tx) => {
        await tx.mkdir("Projects/P/theirs/sub");
        await tx.writeFile("Projects/P/theirs/sub/ours.txt", "ours");
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    await repoFor();
    expect(await readFile(join(theirs, "keep.txt"), "utf8")).toBe("mine");
    expect(await readdir(theirs)).toEqual(["keep.txt"]);
  });

  it("R62: a failing 'created' undo step keeps the marker and blocks writes until the next open", async () => {
    const rel = "Projects/P/created-outside-new-folder.txt";
    seams.failUndo = "created";
    try {
      await expect(
        repo.mutate(pid, { action: "store", store: { identifiable: false, hasLocation: false } }, async (tx) => {
          await tx.writeFile(rel, "x");
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
    } finally {
      seams.failUndo = undefined;
    }
    expect(await markers()).toHaveLength(1);
    await expect(repo.createCollection(pid, "x")).rejects.toBeInstanceOf(RecoveryPendingError);
    const again = await repoFor();
    expect(again.integrityWarnings.map((w) => w.kind)).toEqual(["rolled-back-incomplete-write"]);
    expect(await readdir(join(lib.root, "Projects/P"))).not.toContain("created-outside-new-folder.txt");
    expect(await markers()).toEqual([]);
  });

  it("restores replaced and trashed files of interrupted updates and deletes", async () => {
    const sf = await repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() });
    const jsonPath = join(lib.root, sf.source.folder, "source.json");
    const before = await readFile(jsonPath, "utf8");
    seams.crashAt = "before-audit";
    await expect(repo.updateSource(pid, sf.source.id, { publisher: "X" })).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await readFile(jsonPath, "utf8")).not.toBe(before);
    await repoFor();
    expect(await readFile(jsonPath, "utf8")).toBe(before);

    const r2 = await repoFor();
    seams.crashAt = "before-changes";
    await expect(r2.deleteSource(pid, sf.source.id)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await readdir(join(dir, "Sources"))).toEqual([]);
    const r3 = await repoFor();
    // FR-729: the first opening's warning is kept until dismissed, beside this opening's.
    expect(r3.integrityWarnings.map((w) => w.kind)).toEqual(["rolled-back-incomplete-write", "rolled-back-incomplete-write"]);
    expect(await readFile(jsonPath, "utf8")).toBe(before);
    expect((await r3.getSource(pid, sf.source.id)).source.id).toBe(sf.source.id);
    expect(await readdir(join(lib.root, ".tmp"))).toEqual([]);
  });

  it("keeps a committed change whose marker was not yet deleted", async () => {
    seams.crashAt = "before-marker-delete";
    await expect(repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).rejects.toBeInstanceOf(SimulatedCrash);
    const again = await repoFor();
    expect(again.integrityWarnings).toEqual([]);
    expect(again.listSourceIds(pid)).toHaveLength(1);
    expect(await markers()).toEqual([]);
    const allows = (await auditEvents(dir)).filter((e) => (e.details as { txn?: string }).txn);
    expect(allows.map((e) => e.action)).toEqual(["capture", "store"]);
    expect(new Set(allows.map((e) => (e.details as { txn: string }).txn)).size).toBe(1);
  });
});

describe("anchors file corruption (R12)", () => {
  it("warns, keeps the corrupt file aside and re-records the anchors", async () => {
    const repo = await repoFor();
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const path = join(tmp, "config/audit-anchors.json");
    await writeFile(path, "{ not json");
    const again = await repoFor();
    // R82: the lost anchor of a log this device wrote is reported and audited, never re-recorded silently.
    expect(again.integrityWarnings).toEqual([
      { projectId: "*", kind: "anchors-unreadable", detail: expect.any(String) },
      { projectId: project.id, kind: "anchor-missing", detail: expect.any(String) },
    ]);
    const aside = (await readdir(join(tmp, "config"))).filter((n) => n.startsWith("audit-anchors.json.corrupt-"));
    expect(aside).toHaveLength(1);
    expect(await readFile(join(tmp, "config", aside[0]!), "utf8")).toBe("{ not json");
    const fresh = JSON.parse(await readFile(path, "utf8"));
    expect(fresh.anchors[`${lib.id}/${project.id}`].seq).toBe(2); // after the audit.anchor-missing event
  });

  it("never overwrites an unparseable or wrong-shape anchors file", async () => {
    const store = AnchorStore.forConfigDir(join(tmp, "config2"));
    await mkdir(join(tmp, "config2"));
    for (const bad of ["garbage", JSON.stringify({ formatVersion: 1, anchors: { k: { seq: "x" } } })]) {
      await writeFile(store.path, bad);
      await expect(store.set("k", { seq: 1, hash: "a".repeat(64) }, NOW)).rejects.toThrow(/anchors/);
      expect(await readFile(store.path, "utf8")).toBe(bad);
    }
  });
});

describe("recovery safety (fix round 2)", () => {
  let repo: Repo;
  let pid: string;
  let dir: string;
  beforeEach(async () => {
    repo = await repoFor();
    pid = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
    dir = join(lib.root, "Projects/P");
  });
  afterEach(() => {
    seams.crashAt = undefined;
    seams.failUndo = undefined;
  });

  const tmpNames = async () => (await readdir(join(lib.root, ".tmp"))).sort();
  async function plantMarker(over: Record<string, unknown>, entries: unknown[]): Promise<string> {
    const txn = newId();
    const m = { formatVersion: 1, txn, projectId: pid, projectFolder: "Projects/P", auditEvents: 2, auditSeqBefore: 1, entries, ...over };
    await writeFile(join(lib.root, ".tmp", `txn-${txn}.json`), JSON.stringify(m));
    return txn;
  }
  const kinds = (r: Repo) => r.integrityWarnings.map((w) => w.kind);

  it("N1: never acts on a marker whose paths escape the library, its project or .tmp", async () => {
    const outside = join(tmp, "outside.txt");
    await writeFile(outside, "keep");
    const q = (await repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project;
    const qJson = join(lib.root, q.folder, "project.json");
    const qBefore = await readFile(qJson, "utf8");
    const pJsonBefore = await readFile(join(dir, "project.json"), "utf8");
    const govBefore = await readFile(join(dir, "governance.yaml"), "utf8");
    await plantMarker({}, [{ kind: "created", path: "Projects/P/../../../outside.txt" }]);
    await plantMarker({}, [{ kind: "created", path: `${q.folder}/project.json` }]);
    await plantMarker({ projectFolder: q.folder.replace("Q", "../Q") }, [{ kind: "created", path: `${q.folder}/project.json` }]);
    await plantMarker({}, [{ kind: "replaced", path: "Projects/P/project.json", backup: "Projects/P/governance.yaml", mode: 0o644 }]);
    await plantMarker({}, [{ kind: "trashed", from: "Projects/P/Sources", to: "../elsewhere" }]);
    const before = await tmpNames();

    const again = await repoFor();
    expect(kinds(again)).toEqual(Array(5).fill("invalid-txn-marker"));
    expect(await readFile(outside, "utf8")).toBe("keep");
    expect(await readFile(qJson, "utf8")).toBe(qBefore);
    expect(await readFile(join(dir, "project.json"), "utf8")).toBe(pJsonBefore);
    expect(await readFile(join(dir, "governance.yaml"), "utf8")).toBe(govBefore);
    expect(await tmpNames()).toEqual(before); // markers kept
  });

  it("N2: backups of 0600 files are 0600", async () => {
    if (process.platform === "win32") return;
    const r = await repoFor();
    const p2 = (await r.createProject({ name: "I", governanceYaml: IDENT_PLAIN_GOV, encryption: { enabled: false } })).project.id;
    const sf = await r.createSource(p2, draft(), pdfFile(), {
      provenance: provenance({ identifiable: true, legal: { status: "consented", basis: "consent" } }),
    });
    seams.crashAt = "before-audit";
    await expect(r.updateSource(p2, sf.source.id, { publisher: "X" })).rejects.toBeInstanceOf(SimulatedCrash);
    const backups = (await tmpNames()).filter((n) => /\.orig-\d+$/.test(n));
    expect(backups).toHaveLength(1);
    expect((await stat(join(lib.root, ".tmp", backups[0]!))).mode & 0o777).toBe(0o600);
  });

  it("N3: a read-only open reports pending markers and touches nothing", async () => {
    seams.crashAt = "before-audit";
    await expect(repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).rejects.toBeInstanceOf(SimulatedCrash);
    const before = await walk(lib.root);
    const ro: Library = { ...lib, mode: "read-only", readOnlyReason: "locked-by-other-device" };
    const roRepo = await repoFor({}, ro);
    expect(roRepo.integrityWarnings).toEqual([{ projectId: "*", kind: "incomplete-write-pending", detail: expect.any(String) }]);
    expect(await walk(lib.root)).toEqual(before);
    // Read-write recovery still works afterwards.
    expect(kinds(await repoFor())).toEqual(["rolled-back-incomplete-write"]);
  });

  it("N4: keeps the marker and blocks writes when an in-process undo step fails", async () => {
    await rm(join(dir, "changes/2026-11.jsonl"));
    await mkdir(join(dir, "changes/2026-11.jsonl"));
    // The new source's folder is the step whose undo fails (files inside a folder the change
    // created are removed with it and have no step of their own).
    seams.failUndo = "dir";
    await expect(repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).rejects.toThrow();
    expect((await tmpNames()).filter((n) => n.endsWith(".json"))).toHaveLength(1);
    await expect(repo.createCollection(pid, "x")).rejects.toBeInstanceOf(RecoveryPendingError);
    seams.failUndo = undefined;
    await rm(join(dir, "changes/2026-11.jsonl"), { recursive: true });

    const again = await repoFor();
    expect(kinds(again)).toEqual(["rolled-back-incomplete-write"]);
    expect(await readdir(join(dir, "Sources"))).toEqual([]);
    // R527: the record of the warning kept until dismissed is at the library's root, not in .tmp.
    expect(await tmpNames()).toEqual([]);
    await expect(again.createCollection(pid, "x")).resolves.toBeDefined();
  });

  it("N5: keeps backups of an unreadable marker, reports it, and removes orphan backups", async () => {
    const txn = newId();
    await writeFile(join(lib.root, ".tmp", `txn-${txn}.json`), "{ torn");
    await writeFile(join(lib.root, ".tmp", `txn-${txn}.orig-0`), "original bytes");
    const orphan = newId();
    await writeFile(join(lib.root, ".tmp", `txn-${orphan}.orig-0`), "stale");
    const again = await repoFor();
    expect(again.integrityWarnings).toEqual([{ projectId: "*", kind: "invalid-txn-marker", detail: expect.any(String) }]);
    expect(await tmpNames()).toEqual([`txn-${txn}.json`, `txn-${txn}.orig-0`].sort());
  });

  it("does not roll back when the audit chain does not verify", async () => {
    seams.crashAt = "before-audit";
    await expect(repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).rejects.toBeInstanceOf(SimulatedCrash);
    const file = join(dir, "audit/0001.jsonl");
    const ev = JSON.parse((await readFile(file, "utf8")).trim());
    ev.actor = "mallory";
    await writeFile(file, `${JSON.stringify(ev)}\n`);
    const again = await repoFor();
    expect(kinds(again)).toContain("txn-recovery-skipped-audit-unverifiable");
    expect(kinds(again)).not.toContain("rolled-back-incomplete-write");
    expect(await readdir(join(dir, "Sources"))).toHaveLength(1);
    expect((await tmpNames()).filter((n) => n.startsWith("txn-"))).toHaveLength(1);
  });

  it("does not roll back when the anchor is past the transaction's start", async () => {
    seams.crashAt = "before-audit";
    await expect(repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).rejects.toBeInstanceOf(SimulatedCrash);
    const path = join(tmp, "config/audit-anchors.json");
    const j = JSON.parse(await readFile(path, "utf8"));
    j.anchors[`${lib.id}/${pid}`] = { seq: 2, hash: "f".repeat(64), at: NOW };
    await writeFile(path, JSON.stringify(j));
    const again = await repoFor();
    expect(kinds(again)).toContain("txn-recovery-skipped-audit-unverifiable");
    expect(await readdir(join(dir, "Sources"))).toHaveLength(1);
    expect((await tmpNames()).filter((n) => n.startsWith("txn-"))).toHaveLength(1);
  });
});

describe("recovery safety (fix round 3)", () => {
  const posix = process.platform !== "win32";
  let repo: Repo;
  let pid: string;
  let dir: string;
  let headSeq: number;
  beforeEach(async () => {
    repo = await repoFor();
    pid = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
    dir = join(lib.root, "Projects/P");
    headSeq = (await auditEvents(dir)).length;
  });
  afterEach(() => {
    seams.crashAt = undefined;
  });

  async function plant(entries: (txn: string) => unknown[], over: Record<string, unknown> = {}): Promise<string> {
    const txn = newId();
    const m = { formatVersion: 1, txn, projectId: pid, projectFolder: "Projects/P", auditEvents: 1, auditSeqBefore: headSeq, entries: entries(txn), ...over };
    await writeFile(join(lib.root, ".tmp", `txn-${txn}.json`), JSON.stringify(m));
    return txn;
  }
  const kinds = (r: Repo) => r.integrityWarnings.map((w) => w.kind);

  it.runIf(posix)("1: never follows a symlinked folder out of the project during recovery", async () => {
    const outside = join(tmp, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "keep.txt"), "keep");
    await symlink(outside, join(dir, "Sources/evil"));
    await plant(() => [{ kind: "dir", path: "Projects/P/Sources/evil" }]);
    await plant(() => [{ kind: "created", path: "Projects/P/Sources/evil/keep.txt" }]);
    await plant((txn) => {
      return [{ kind: "replaced", path: "Projects/P/Sources/evil/keep.txt", backup: `.tmp/txn-${txn}.orig-0`, mode: 0o644 }];
    });
    const markers = (await readdir(join(lib.root, ".tmp"))).filter((n) => n.endsWith(".json"));
    for (const n of markers) await writeFile(join(lib.root, ".tmp", n.replace(".json", ".orig-0")), "evil");
    const again = await repoFor();
    expect(kinds(again)).toEqual(["invalid-txn-marker", "invalid-txn-marker", "invalid-txn-marker"]);
    expect(await readdir(outside)).toEqual(["keep.txt"]);
    expect(await readFile(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });

  it.runIf(posix)("1: normal writes through a symlinked folder throw PathEscapeError", async () => {
    const outside = join(tmp, "outside");
    await mkdir(outside);
    await rm(join(dir, "Sources"), { recursive: true });
    await symlink(outside, join(dir, "Sources"));
    await expect(repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).rejects.toBeInstanceOf(PathEscapeError);
    expect(await readdir(outside)).toEqual([]);
    expect((await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("txn-"))).toEqual([]);
  });

  it("2: a torn audit line from a crash is rolled back, and the chain verifies again", async () => {
    const before = await auditEvents(dir);
    seams.crashAt = "torn-audit";
    await expect(repo.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).rejects.toBeInstanceOf(SimulatedCrash);
    const raw = await readFile(join(dir, "audit/0001.jsonl"), "utf8");
    expect(raw.endsWith("\n")).toBe(false);
    await expect(appendDurable(join(dir, "audit/0001.jsonl"), "x\n")).rejects.toBeInstanceOf(TornFileError);
    const again = await repoFor();
    expect(kinds(again)).toEqual(["rolled-back-incomplete-write"]);
    const events = await auditEvents(dir);
    expect(events).toEqual(before);
    expect(verifyChain(events).ok).toBe(true);
    expect(await readdir(join(dir, "Sources"))).toEqual([]);
    await expect(again.createSource(pid, draft(), pdfFile(), { provenance: provenance() })).resolves.toBeDefined();
  });

  it("3: cross-checks project id, audit count, and this transaction's backup and trash names", async () => {
    const q = (await repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project;
    const pj = join(dir, "project.json");
    const pjBefore = await readFile(pj, "utf8");
    await plant(() => [{ kind: "created", path: "Projects/P/project.json" }], { projectId: q.id });
    await plant(() => [{ kind: "created", path: "Projects/P/project.json" }], { auditEvents: 0 });
    await plant(() => [{ kind: "replaced", path: "Projects/P/project.json", backup: `.tmp/txn-${newId()}.orig-0`, mode: 0o644 }]);
    await plant(() => [{ kind: "trashed", from: "Projects/P/Sources", to: ".tmp/trash-0123abcd" }]);
    const again = await repoFor();
    expect(kinds(again)).toEqual(Array(4).fill("invalid-txn-marker"));
    expect(await readFile(pj, "utf8")).toBe(pjBefore);
    expect(await readdir(join(dir, "Sources"))).toEqual([]);
  });

  it("4: a project with an unresolved marker refuses writes and appends no audit events", async () => {
    await plant(() => [{ kind: "created", path: "Projects/Q/elsewhere" }]);
    // Also make the anchor disagree, so an anchor-mismatch would normally be audited.
    const path = join(tmp, "config/audit-anchors.json");
    const j = JSON.parse(await readFile(path, "utf8"));
    j.anchors[`${lib.id}/${pid}`].seq = 99;
    await writeFile(path, JSON.stringify(j));
    const anchorsBefore = await readFile(path, "utf8");
    const auditBefore = await auditEvents(dir);
    const again = await repoFor();
    expect(kinds(again).sort()).toEqual(["invalid-txn-marker", "truncated"]);
    expect(await auditEvents(dir)).toEqual(auditBefore);
    expect(await readFile(path, "utf8")).toBe(anchorsBefore);
    await expect(again.createCollection(pid, "x")).rejects.toBeInstanceOf(RecoveryPendingError);
  });

  it("4: unlockProject refuses (and audits nothing) while recovery is pending", async () => {
    const enc = (await repo.createProject({ name: "E", governanceYaml: STRICT_GOV, encryption: { enabled: true, passphrase: "pw" } }))
      .project;
    const txn = newId();
    const m = { formatVersion: 1, txn, projectId: enc.id, projectFolder: "Projects/E", auditEvents: 1, auditSeqBefore: 1, entries: [{ kind: "created", path: "Projects/P/x" }] };
    await writeFile(join(lib.root, ".tmp", `txn-${txn}.json`), JSON.stringify(m));
    const before = await auditEvents(join(lib.root, "Projects/E"));
    const again = await repoFor();
    again.lockProject(enc.id);
    await expect(again.unlockProject(enc.id, "pw")).rejects.toBeInstanceOf(RecoveryPendingError);
    expect(again.isUnlocked(enc.id)).toBe(false);
    expect(await auditEvents(join(lib.root, "Projects/E"))).toEqual(before);
  });
});

describe("incomplete audit and change-log lines (fix round 4, R28)", () => {
  const posix = process.platform !== "win32";
  let repo: Repo;
  let pid: string;
  let dir: string;
  let seg: string;
  beforeEach(async () => {
    repo = await repoFor();
    pid = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
    dir = join(lib.root, "Projects/P");
    seg = join(dir, "audit/0001.jsonl");
  });
  afterEach(() => {
    seams.crashAt = undefined;
    seams.failAuditAppendFor = undefined;
  });

  const kinds = (r: Repo) => r.integrityWarnings.map((w) => w.kind);
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const denied = (r: Repo, id = pid) =>
    r.createSource(id, draft(), pdfFile(), { provenance: provenance({ captureMethod: "downloader" }) });
  /** A deny event (no transaction, no marker) whose line is cut off by a crash. Returns the torn bytes. */
  async function tornDeny(): Promise<{ clean: Buffer; torn: Buffer }> {
    const clean = await readFile(seg);
    seams.crashAt = "torn-audit";
    await expect(denied(repo)).rejects.toBeInstanceOf(SimulatedCrash);
    const after = await readFile(seg);
    expect(after.subarray(0, clean.length).equals(clean)).toBe(true);
    const torn = after.subarray(clean.length);
    expect(torn.length).toBeGreaterThan(0);
    expect(torn.includes(0x0a)).toBe(false);
    expect((await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("txn-"))).toEqual([]);
    return { clean, torn };
  }
  async function plantInvalid(over: Record<string, unknown> = {}): Promise<void> {
    const txn = newId();
    const m = {
      formatVersion: 1,
      txn,
      projectId: pid,
      projectFolder: "Projects/P",
      auditEvents: 1,
      auditSeqBefore: 1,
      entries: [{ kind: "created", path: "Projects/Elsewhere/x" }],
      ...over,
    };
    await writeFile(join(lib.root, ".tmp", `txn-${txn}.json`), JSON.stringify(m));
  }

  it("trims a deny line torn by a crash: the library reopens, the trim is audited, later denies are audited", async () => {
    const { clean, torn } = await tornDeny();
    const eventsBefore = await auditEvents(dir).catch(() => null);
    expect(eventsBefore).toBeNull(); // the torn line does not parse
    const again = await repoFor();
    expect(again.integrityWarnings).toEqual([
      { projectId: pid, kind: "trimmed-incomplete-audit-line", file: "Projects/P/audit/0001.jsonl", bytes: torn.length, detail: expect.any(String) },
    ]);
    const raw = await readFile(seg);
    expect(raw.subarray(0, clean.length).equals(clean)).toBe(true);
    const events = await auditEvents(dir);
    expect(verifyChain(events).ok).toBe(true);
    const last = events[events.length - 1]!;
    expect(last.action).toBe("audit.trimmed-incomplete-line");
    expect(last.details).toEqual({ file: "Projects/P/audit/0001.jsonl", bytes: torn.length, sha256: sha(torn) });
    // The anchor follows the trim event, so the next open is quiet.
    await expect(denied(again)).rejects.toBeInstanceOf(PolicyDeniedError);
    const later = await auditEvents(dir);
    expect(later).toHaveLength(events.length + 1);
    expect(later[later.length - 1]!.decision).toMatchObject({ result: "deny" });
    expect(verifyChain(later).ok).toBe(true);
    expect(kinds(await repoFor())).toEqual([]);
  });

  it("trims a torn change-log line the same way", async () => {
    const log = join(dir, "changes/2026-11.jsonl");
    const clean = await readFile(log);
    const torn = Buffer.from('{"at":"2026-11-09T14:30:00.000Z","op":"cre');
    await appendFile(log, torn);
    const again = await repoFor();
    expect(again.integrityWarnings).toEqual([
      { projectId: pid, kind: "trimmed-incomplete-audit-line", file: "Projects/P/changes/2026-11.jsonl", bytes: torn.length, detail: expect.any(String) },
    ]);
    expect((await readFile(log)).equals(clean)).toBe(true);
    const events = await auditEvents(dir);
    expect(verifyChain(events).ok).toBe(true);
    expect(events[events.length - 1]).toMatchObject({
      action: "audit.trimmed-incomplete-line",
      details: { file: "Projects/P/changes/2026-11.jsonl", bytes: torn.length, sha256: sha(torn) },
    });
    await expect(again.createCollection(pid, "x")).resolves.toBeDefined();
    expect((await changeLines(dir)).length).toBeGreaterThan(0);
  });

  it("trims the workspace change log too (no project, so a warning only)", async () => {
    await repo.createTag("workspace", "t1");
    const log = join(lib.root, "changes/2026-11.jsonl");
    const clean = await readFile(log);
    await appendFile(log, '{"at":');
    const again = await repoFor();
    expect(again.integrityWarnings).toEqual([
      { projectId: "*", kind: "trimmed-incomplete-audit-line", file: "changes/2026-11.jsonl", bytes: 6, detail: expect.any(String) },
    ]);
    expect((await readFile(log)).equals(clean)).toBe(true);
    await expect(again.createTag("workspace", "t2")).resolves.toBeDefined();
  });

  it("a read-only open never trims: files are unchanged and the torn line is reported as pending", async () => {
    const { torn } = await tornDeny();
    const bytes = await readFile(seg);
    const tree = await walk(lib.root);
    const anchorsBefore = await readFile(join(tmp, "config/audit-anchors.json"), "utf8");
    const ro: Library = { ...lib, mode: "read-only", readOnlyReason: "locked-by-other-device" };
    const roRepo = await repoFor({}, ro);
    expect(roRepo.integrityWarnings).toEqual([
      { projectId: pid, kind: "incomplete-audit-line-pending", file: "Projects/P/audit/0001.jsonl", bytes: torn.length, detail: expect.any(String) },
    ]);
    expect((await readFile(seg)).equals(bytes)).toBe(true);
    expect(await walk(lib.root)).toEqual(tree);
    expect(await readFile(join(tmp, "config/audit-anchors.json"), "utf8")).toBe(anchorsBefore);
    // A later read-write open trims it.
    expect(kinds(await repoFor())).toEqual(["trimmed-incomplete-audit-line"]);
  });

  it("leaves a torn line alone while the project has an unresolved marker (in-memory warning only)", async () => {
    await tornDeny();
    await plantInvalid();
    const bytes = await readFile(seg);
    const anchorsBefore = await readFile(join(tmp, "config/audit-anchors.json"), "utf8");
    const again = await repoFor();
    expect(kinds(again).sort()).toEqual(["incomplete-audit-line-pending", "invalid-txn-marker"]);
    expect((await readFile(seg)).equals(bytes)).toBe(true);
    expect(await readFile(join(tmp, "config/audit-anchors.json"), "utf8")).toBe(anchorsBefore);
    await expect(again.createCollection(pid, "x")).rejects.toBeInstanceOf(RecoveryPendingError);
    expect((await readFile(seg)).equals(bytes)).toBe(true);
  });

  it("trims nothing while an unreadable marker (which could belong to any project) is unresolved", async () => {
    await tornDeny();
    await writeFile(join(lib.root, ".tmp", `txn-${newId()}.json`), "{ torn");
    const bytes = await readFile(seg);
    const again = await repoFor();
    expect(kinds(again).sort()).toEqual(["incomplete-audit-line-pending", "invalid-txn-marker"]);
    expect((await readFile(seg)).equals(bytes)).toBe(true);
    await expect(again.createCollection(pid, "x")).rejects.toBeInstanceOf(RecoveryPendingError);
  });

  it("an audit append that fails during open blocks only that project, not the library", async () => {
    const q = (await repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project;
    // Make P's anchor disagree, so opening appends an anchor-mismatch event to P.
    const path = join(tmp, "config/audit-anchors.json");
    const j = JSON.parse(await readFile(path, "utf8"));
    j.anchors[`${lib.id}/${pid}`].seq = 99;
    await writeFile(path, JSON.stringify(j));
    const auditBefore = await readFile(seg);
    seams.failAuditAppendFor = pid;
    const again = await repoFor();
    seams.failAuditAppendFor = undefined;
    expect(again.integrityWarnings).toEqual([
      { projectId: pid, kind: "truncated", detail: expect.any(String) },
      { projectId: pid, kind: "audit-append-failed-at-open", detail: expect.stringMatching(/simulated/) },
    ]);
    expect((await readFile(seg)).equals(auditBefore)).toBe(true);
    await expect(again.createCollection(q.id, "x")).resolves.toBeDefined();
    await expect(again.createCollection(pid, "x")).rejects.toBeInstanceOf(RecoveryPendingError);
    // R528 M3, R530: held until the library is opened again (the service then says so, and points to its warning).
    await expect(again.createCollection(pid, "x")).rejects.toMatchObject({ reason: "reopen" });
    await expect(denied(again)).rejects.toBeInstanceOf(RecoveryPendingError);
  });

  it.runIf(posix)("a symlinked audit folder never receives a deny event (PathEscapeError)", async () => {
    const outside = join(tmp, "outside-audit");
    await rename(join(dir, "audit"), outside);
    await symlink(outside, join(dir, "audit"));
    const before = await readFile(join(outside, "0001.jsonl"));
    await expect(denied(repo)).rejects.toBeInstanceOf(PathEscapeError);
    expect(await readdir(outside)).toEqual(["0001.jsonl"]);
    expect((await readFile(join(outside, "0001.jsonl"))).equals(before)).toBe(true);
  });

  it("an invalid marker blocks both the project it names and the project at its folder", async () => {
    const q = (await repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project;
    const r = (await repo.createProject({ name: "R", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project;
    await plantInvalid({ projectId: q.id, entries: [{ kind: "created", path: "Projects/P/project.json" }] });
    const pj = await readFile(join(dir, "project.json"), "utf8");
    const again = await repoFor();
    expect(kinds(again)).toEqual(["invalid-txn-marker"]);
    expect(await readFile(join(dir, "project.json"), "utf8")).toBe(pj);
    await expect(again.createCollection(pid, "x")).rejects.toBeInstanceOf(RecoveryPendingError);
    await expect(again.createCollection(q.id, "x")).rejects.toBeInstanceOf(RecoveryPendingError);
    await expect(again.createCollection(r.id, "x")).resolves.toBeDefined();
  });

  it("TornFileError no longer promises that reopening recovers", () => {
    expect(new TornFileError("/x/audit/0001.jsonl").message).not.toMatch(/reopen the library to recover/);
  });
});

describe("FR-638: a source's folder the Finder would hide", () => {
  it("a source titled \".hidden\", or by a creator \".NET\": its folder begins with the date (always there), so the Finder shows it", async () => {
    const repo = await repoFor();
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const dated = await repo.createSource(project.id, draft({ title: { variants: [{ lang: "en", kind: "original", value: ".hidden" }] }, creators: [{ family: ".NET", role: "author" }] }), pdfFile(), { provenance: provenance() });
    expect(dated.source.folder.split("/").pop()).toMatch(/^2025 \.NET - \.hidden \[[0-9a-z]{4,}\]$/u);
    const undated = await repo.createSource(project.id, draft({ issued: undefined, title: { variants: [{ lang: "en", kind: "original", value: ".hidden" }] } }), pdfFile(), { provenance: provenance() });
    expect(undated.source.folder.split("/").pop()).toMatch(/^2026-11-09 Smith - \.hidden \[[0-9a-z]{4,}\]$/u);
    for (const sf of [dated, undated]) for (const a of sf.assets) expect(a.path.split("/").pop()).not.toMatch(/^\./u);
  });

  it("a library made before, with a source folder that begins with a dot, opens and works unchanged; the folder is not renamed", async () => {
    let repo = await repoFor();
    const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    const made = await repo.createSource(project.id, draft(), pdfFile(), { provenance: provenance() });
    // As an earlier version named it: the folder begins with a dot.
    const old = made.source.folder;
    const dotted = old.replace(/[^/]+$/u, (n) => `.${n}`);
    await rename(join(lib.root, old), join(lib.root, dotted));
    const json = join(lib.root, dotted, "source.json");
    await writeFile(json, (await readFile(json, "utf8")).split(old).join(dotted));
    await lib.close();
    lib = await openLibrary(join(tmp, "Lib"), mkDeps());
    repo = await repoFor();
    const sf = await repo.getSource(project.id, made.source.id);
    expect(sf.source.folder).toBe(dotted);
    const changed = await repo.updateSource(project.id, made.source.id, { title: { variants: [{ lang: "en", kind: "original", value: "A new title" }] } } as never);
    expect(changed.source.folder).toBe(dotted);
    expect((await readFile(join(lib.root, sf.assets[0]!.path))).equals(pdfBytes)).toBe(true);
    expect(await stat(join(lib.root, dotted, "source.json"))).toBeTruthy();
  });
});
