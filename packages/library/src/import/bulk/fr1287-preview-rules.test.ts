/**
 * FR-1287: the preview ("Scan", `--dry-run`) of a Zotero Web import asks the project's rules as a start does, before
 * Zotero's server is asked anything. A start adds one step to the bare rules: an answer "allowed, on condition of
 * encryption" (or "… of pseudonymised file names") is a refusal in a project that is not encrypted. The preview did not
 * take that step, so in such a project it sent the saved key to Zotero and showed a summary of an import that cannot
 * be started. Such rules cannot be made in the app (it refuses them); a rules file changed by hand or by another
 * program has them, and a hand-written file that leaves the encryption section out has them too (the default).
 *
 * What is held here: for a Zotero Web source the preview is refused with the start's own reason, with no request and
 * no audit entry and nothing written; every refusal the rules gave before is as it was; an encrypted project and an
 * allowing one preview as before; the preview of every other kind of source is untouched (nothing leaves the computer
 * there, and the start still refuses).
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GOVERNANCE_NEEDS_ENCRYPTION_REASON, GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON } from "@ao/shared";
import type { AuditEvent, Project } from "@ao/core";
import { buildPdf } from "../../../../../tests/fixtures/generate.mjs";
import { KeyRing } from "../../crypto/keys.js";
import type { Deps } from "../../deps.js";
import { shutdownExtractors } from "../../extract/index.js";
import { IndexHandle } from "../../index/db.js";
import { createIndexSink } from "../../index/sink.js";
import { createLibrary, type Library } from "../../library.js";
import { HttpClient } from "../../lookup/index.js";
import type { Repo } from "../../repo/repo.js";
import { openTestRepo } from "../../repo/testing.js";
import { useMemorySecrets } from "../../secrets-testing.js";
import { setSecret } from "../../secrets.js";
import { ownTempPlace, type OwnTempPlace } from "../../working-copies-testing.js";
import { FakeZotero, guardNetwork } from "../../../tests/zotero/fake-zotero.js";
import { startZoteroWebImport, zoteroWebAdapter, type ZoteroWebOptions } from "../zotero-web.js";
import { BatchRefusedError, createBulkImport, folderAdapter, type BulkImport, type ImportSourceAdapter } from "./index.js";

const FAST = 2 ** 10;
const NEEDS_ENCRYPTION = "Governance requires encryption at rest, but this project is not encrypted";
const NEEDS_MAP = "Pseudonymized names need the encrypted pseudonym map, but this project is not encrypted";

/** Rules that allow a Zotero and a folder import in any project (what a project is made with here). */
const ALLOWING = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [zotero_import, manual_upload, refman_import, calibre_import, device_import]
processing:
  metadata_lookup: []
`;
/** Encryption at rest required. */
const REQUIRED = ALLOWING.replace("atRest: optional", "atRest: required");
/** As a hand-written file that says nothing of encryption: the default is "required". */
const PARTIAL = `identifiability:
  containsIdentifiable: false
captureMethods: [zotero_import, manual_upload, refman_import, calibre_import, device_import]
processing:
  metadata_lookup: []
`;
/** Identifiable data under pseudonymised file names, no legal basis asked for, encryption optional. */
const PSEUDONYMS = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: true
consent:
  requireLegalBasis: false
encryption:
  atRest: optional
captureMethods: [zotero_import, manual_upload, refman_import, calibre_import, device_import]
processing:
  metadata_lookup: []
`;
/** The same with a legal basis asked for AND recorded for a Zotero import: the bare rules have nothing else to refuse. */
const PSEUDONYMS_WITH_BASIS = PSEUDONYMS.replace("requireLegalBasis: false", 'requireLegalBasis: true\n  defaultLegalBasis:\n    zotero-import: "legitimate interest; ethics approval 2026-01"');

let tmp: string;
let temp: OwnTempPlace;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let agent: MockAgent;
let http: HttpClient;
let bulk: BulkImport;
let z: FakeZotero;
let secrets: ReturnType<typeof useMemorySecrets>;
let restoreDispatcher: () => void;
let unguard: () => void;

function deps(): Deps {
  return {
    clock: () => new Date(),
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

beforeAll(() => {
  unguard = guardNetwork();
});
afterAll(async () => {
  unguard();
  await shutdownExtractors();
});

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1287-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  agent = new MockAgent();
  agent.disableNetConnect();
  http = new HttpClient({ libraryRoot: lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 });
  bulk = createBulkImport({ repo, http, index: handle });
  z = new FakeZotero();
  secrets = useMemorySecrets();
  await setSecret("zotero-api-key", z.key);
  // The service and the command line hand no dispatcher over: the stand-in is the global one, as there.
  const previous = getGlobalDispatcher();
  setGlobalDispatcher(z.agent);
  restoreDispatcher = () => setGlobalDispatcher(previous);
  z.addItem("user:42", { itemType: "journalArticle", title: "One" });
  z.addItem("user:42", { itemType: "journalArticle", title: "Two" });
});

afterEach(async () => {
  expect(z.requests.filter((r) => r.method !== "GET")).toEqual([]);
  restoreDispatcher();
  secrets.restore();
  await z.agent.close();
  await agent.close();
  handle.close();
  await lib.close();
  ring.clear();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});

const bulkDeps = () => ({ repo, http, index: handle });
const web = (): ZoteroWebOptions => ({ libraryType: "user", libraryId: "42", sleep: async () => {} });

/** A project made with allowing rules; other rules are then put on disk over them (the app would refuse to save them). */
async function project(rules: string, encrypted = false): Promise<Project> {
  const { project } = await repo.createProject({
    name: `P${Math.random().toString(36).slice(2, 7)}`,
    governanceYaml: ALLOWING,
    encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false },
  });
  if (rules !== ALLOWING) await writeFile(join(lib.root, project.folder, "governance.yaml"), rules);
  return project;
}

async function auditEvents(p: Project): Promise<AuditEvent[]> {
  const dir = join(lib.root, p.folder, "audit");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  }
  return out;
}

/** Every file under a folder: relative path → sha256 (SQLite's shared-memory index, changed by reads, left out). */
async function tree(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && !e.name.endsWith("-shm")) out.set(relative(dir, p), createHash("sha256").update(await readFile(p)).digest("hex"));
    }
  };
  await walk(dir);
  return out;
}

const refusal = async (what: Promise<unknown>): Promise<BatchRefusedError> => {
  const err = await what.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(BatchRefusedError);
  return err as BatchRefusedError;
};
const said = (e: BatchRefusedError) => ({ name: e.name, message: e.message, reason: e.reason, denied: e.denied, kind: e.kind, missingDefaultBasis: e.missingDefaultBasis });
const refusedWith = (reason: string) => ({ name: "BatchRefusedError", message: reason, reason, denied: true, kind: "denied", missingDefaultBasis: undefined });

/** A source of this kind with nothing in it, which says whether it was asked. */
function spy(kind: ImportSourceAdapter["kind"]): { adapter: ImportSourceAdapter; scans: number } {
  const s = {
    scans: 0,
    adapter: {
      kind,
      location: kind === "zotero-web" ? "user:42" : join(tmp, "Elsewhere", "source"),
      scan: async function* () {
        s.scans++;
      },
    } as ImportSourceAdapter,
  };
  return s;
}

describe("FR-1287: a Zotero Web preview in a project that cannot meet its rules is refused as its start is, before any request", () => {
  for (const [what, rules, constant, literal] of [
    ["encryption at rest required", REQUIRED, GOVERNANCE_NEEDS_ENCRYPTION_REASON, NEEDS_ENCRYPTION],
    ["a rules file that leaves the encryption section out (the default: required)", PARTIAL, GOVERNANCE_NEEDS_ENCRYPTION_REASON, NEEDS_ENCRYPTION],
    ["identifiable data under pseudonymised file names", PSEUDONYMS, GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON, NEEDS_MAP],
    ["identifiable data under pseudonymised file names, with the legal basis asked for and recorded", PSEUDONYMS_WITH_BASIS, GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON, NEEDS_MAP],
  ] as const) {
    it(`${what}, project not encrypted: no request, no audit entry, nothing written; the start says the same`, async () => {
      expect(constant).toBe(literal);
      const p = await project(rules);
      const audited = (await auditEvents(p)).length;
      const since = async () => (await auditEvents(p)).slice(audited).map((e) => [e.action, e.decision?.result, e.decision?.reason, e.details?.op]);
      const before = await tree(lib.root);

      const preview = await refusal(bulk.dryRun(p.id, zoteroWebAdapter(web())));
      expect(said(preview)).toEqual(refusedWith(literal));
      expect(z.requests).toEqual([]);
      expect(await since()).toEqual([]);
      expect(await tree(lib.root)).toEqual(before);

      const start = await refusal(startZoteroWebImport(bulkDeps(), p.id, web()));
      expect(said(start)).toEqual(said(preview));
      expect(z.requests).toEqual([]);
      expect(await since()).toEqual([["store", "deny", literal, "import.batch"]]);
      expect(repo.listSourceIds(p.id)).toEqual([]);
    });
  }

  it("the source is never asked: the scan of a Zotero Web source is not begun", async () => {
    for (const rules of [REQUIRED, PSEUDONYMS]) {
      const p = await project(rules);
      const s = spy("zotero-web");
      await refusal(bulk.dryRun(p.id, s.adapter));
      expect(s.scans).toBe(0);
    }
    // The spy does count: an allowing project's preview asks it once.
    const s = spy("zotero-web");
    expect((await bulk.dryRun((await project(ALLOWING)).id, s.adapter)).items).toBe(0);
    expect(s.scans).toBe(1);
  });

  it("the refusal comes before the work of the scan is set up: no lock listener is added for the refused preview", async () => {
    for (const rules of [REQUIRED, PSEUDONYMS_WITH_BASIS]) {
      const p = await project(rules);
      const added = vi.spyOn(repo.lockStopOf(p.id), "addEventListener");
      await refusal(bulk.dryRun(p.id, zoteroWebAdapter(web())));
      expect(added).not.toHaveBeenCalled();
      added.mockRestore();
    }
    // The spy does count: an allowing project's preview adds its listener.
    const p = await project(ALLOWING);
    const added = vi.spyOn(repo.lockStopOf(p.id), "addEventListener");
    expect((await bulk.dryRun(p.id, zoteroWebAdapter(web()))).items).toBe(2);
    expect(added).toHaveBeenCalled();
    added.mockRestore();
  });

  it("the same rules in an encrypted project: the preview answers a summary and Zotero was asked", async () => {
    for (const rules of [REQUIRED, PARTIAL, PSEUDONYMS]) {
      const p = await project(rules, true);
      const n = z.requests.length;
      const s = await bulk.dryRun(p.id, zoteroWebAdapter(web()));
      expect(s.items).toBe(2);
      expect(z.requests.length).toBeGreaterThan(n);
    }
  });

  it("an allowing project previews and Zotero was asked", async () => {
    const p = await project(ALLOWING);
    const s = await bulk.dryRun(p.id, zoteroWebAdapter(web()));
    expect(s.items).toBe(2);
    expect(z.requests.map((r) => r.path.replace(/\?.*$/u, ""))).toEqual(["/users/42/items", "/users/42/collections", "/users/42/settings/tagColors"]);
    expect(z.requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("the refusals the rules gave before are as they were: no request, and today's reasons", async () => {
    const identifiable = "identifiability:\n  containsIdentifiable: true\n  pseudonymizeFileNames: false\nencryption:\n  atRest: optional\ncaptureMethods: [zotero_import]\n";
    for (const [rules, encrypted, reason, basis] of [
      [identifiable, true, "Record a legal basis for identifiable data before storing it", "zotero-import"],
      [`profiles: [irb]\n${ALLOWING}`, false, "An approved protocol number is required before capture", undefined],
      [ALLOWING.replace("zotero_import, ", ""), false, "Capture method zotero_import is not enabled for this project", undefined],
      ["captureMethods: [", false, "This project's governance settings could not be read, so nothing may be imported.", undefined],
    ] as const) {
      const p = await project(rules, encrypted);
      const audited = (await auditEvents(p)).length;
      const preview = await refusal(bulk.dryRun(p.id, zoteroWebAdapter(web())));
      expect(said(preview)).toEqual({ ...refusedWith(reason), missingDefaultBasis: basis });
      expect(z.requests).toEqual([]);
      expect((await auditEvents(p)).length).toBe(audited);
    }
  });

  it("a project with no rules file at all is as it was: the default rules ask for a legal basis, with no request", async () => {
    for (const encrypted of [false, true]) {
      const p = await project(ALLOWING, encrypted);
      await rm(join(lib.root, p.folder, "governance.yaml"));
      const audited = (await auditEvents(p)).length;
      const preview = await refusal(bulk.dryRun(p.id, zoteroWebAdapter(web())));
      expect(said(preview)).toEqual(refusedWith("Record a legal basis for identifiable data before storing it"));
      expect((await auditEvents(p)).length).toBe(audited);
      const start = await refusal(startZoteroWebImport(bulkDeps(), p.id, web()));
      expect(start.message).toBe("Policy could not be evaluated");
      expect(z.requests).toEqual([]);
    }
  });

  it("the limit of the repair: every other kind of source previews as before in such a project, and its start is refused", async () => {
    const folder = join(tmp, "Papers");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "a.pdf"), await buildPdf({ extra: "a" }));
    for (const [rules, reason] of [
      [REQUIRED, NEEDS_ENCRYPTION],
      [PSEUDONYMS, NEEDS_MAP],
    ] as const) {
      const p = await project(rules);
      const audited = (await auditEvents(p)).length;
      const s = await bulk.dryRun(p.id, folderAdapter(folder));
      expect(s.items).toBe(1);
      for (const kind of ["zotero-local", "zotero-rdf", "zip", "bibtex", "ris", "csl-json", "calibre", "device"] as const) {
        const other = spy(kind);
        expect((await bulk.dryRun(p.id, other.adapter)).items, kind).toBe(0);
        expect(other.scans, kind).toBe(1);
      }
      expect((await auditEvents(p)).length).toBe(audited);
      expect(said(await refusal(bulk.startBatch(p.id, folderAdapter(folder))))).toEqual(refusedWith(reason));
      expect(repo.listSourceIds(p.id)).toEqual([]);
    }
    expect(z.requests).toEqual([]);
  });

  it("a locked project is refused as locked first, as before", async () => {
    const p = await project(REQUIRED, true);
    repo.lockProject(p.id);
    const e = await refusal(bulk.dryRun(p.id, zoteroWebAdapter(web())));
    expect([e.kind, e.denied, e.message]).toEqual(["locked", false, "The project is locked. Unlock it, then try again."]);
    expect(z.requests).toEqual([]);
  });
});
