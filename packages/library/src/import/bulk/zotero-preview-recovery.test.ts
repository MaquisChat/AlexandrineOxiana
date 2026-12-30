/**
 * FR-1314 (2): the preview ("Scan", `--dry-run`) of a Zotero Web import in a project that takes no change until an
 * interrupted change is settled (a change that stopped part-way and could not be undone, or an audit log that could not
 * be repaired at the opening). The start of an import is refused there before anything is asked of Zotero. The preview
 * is not refused today: it sends the saved key and the library's number to Zotero and shows a summary of an import that
 * cannot be started. Refusing it would put the recovery's sentence where a summary stands (the wizard's first step, the
 * command line), which is the owner's to decide (open decisions, G26 point 3); it is not built. The tests marked as
 * expected failures say what the repair would have to do; the first group holds what the preview does until then.
 *
 * What is held here: for a Zotero Web source the preview of such a project is refused with the error the start gives,
 * with no request, no audit entry and nothing written; what such a project's preview said before when it was refused
 * with no request (locked, the rules' refusal, rules that cannot be read) is as it was; the preview of every other kind
 * of source is untouched (nothing leaves the computer there, and the start still refuses); a project that is not held
 * previews as before.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import { RecoveryPendingError } from "../../repo/errors.js";
import { openTestRepo, seams } from "../../repo/testing.js";
import { useMemorySecrets } from "../../secrets-testing.js";
import { setSecret } from "../../secrets.js";
import { ownTempPlace, type OwnTempPlace } from "../../working-copies-testing.js";
import { FakeZotero, guardNetwork } from "../../../tests/zotero/fake-zotero.js";
import { startZoteroWebImport, zoteroWebAdapter, type ZoteroWebOptions } from "../zotero-web.js";
import { BatchRefusedError, createBulkImport, folderAdapter, type BulkImport, type ImportSourceAdapter } from "./index.js";

const FAST = 2 ** 10;
const NEEDS_ENCRYPTION = "Governance requires encryption at rest, but this project is not encrypted";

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
/** A plain refusal of the rules: Zotero imports are not among the ways this project takes material. */
const NO_ZOTERO = ALLOWING.replace("zotero_import, ", "");
/** A rules file that cannot be read. */
const BROKEN = "captureMethods: [";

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
  tmp = await mkdtemp(join(tmpdir(), "ao-zpr-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openRepo();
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

function openRepo(): Promise<Repo> {
  return openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
}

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

/** Every path under a folder, the folders too (a folder made and left empty shows here, not in `tree`). */
async function places(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        out.push(`${relative(dir, p)}/`);
        await walk(p);
      } else if (!e.name.endsWith("-shm") && !e.name.endsWith("-wal")) out.push(relative(dir, p));
    }
  };
  await walk(dir);
  return out.sort();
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

/** The message of the refusal a held project gives (repo/errors.ts), with the project's id. */
const heldMessage = (id: string) => `Project ${id} refuses changes until an interrupted change is resolved or its audit log is repaired. The library's integrity warnings say which, and what to do.`;
const LOCKED = "The project is locked. Unlock it, then try again.";
const NOT_READ = "This project's governance settings could not be read, so nothing may be imported.";
const NO_ZOTERO_REASON = "Capture method zotero_import is not enabled for this project";

/** Holds the project: a change that stops part-way and whose undo fails (as repo.test.ts, R62). It then takes no change. */
async function hold(p: Project): Promise<void> {
  seams.failUndo = "created";
  try {
    await expect(
      repo.mutate(p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, async (tx) => {
        await tx.writeFile(`${p.folder}/half-written.txt`, "x");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  } finally {
    seams.failUndo = undefined;
  }
  await expect(repo.createCollection(p.id, "x")).rejects.toBeInstanceOf(RecoveryPendingError);
}

/** A held project with allowing rules; other rules are put on disk after the hold. */
async function held(rules = ALLOWING, encrypted = false): Promise<Project> {
  const p = await project(ALLOWING, encrypted);
  await hold(p);
  if (rules !== ALLOWING) await writeFile(join(lib.root, p.folder, "governance.yaml"), rules);
  return p;
}

const failure = (what: Promise<unknown>): Promise<unknown> =>
  what.then(
    () => undefined,
    (e: unknown) => e,
  );
const recovery = async (what: Promise<unknown>): Promise<RecoveryPendingError> => {
  const err = await failure(what);
  expect(err).toBeInstanceOf(RecoveryPendingError);
  return err as RecoveryPendingError;
};
const saidHeld = (e: RecoveryPendingError) => ({ name: e.name, message: e.message, projectId: e.projectId, reason: e.reason });

describe("FR-1314 (2): today, until the owner has answered G26 (3): a held project's Zotero Web preview is not refused", () => {
  // When the repair is built these turn red and are taken out; the expected failures below then lose their marks.
  it("the preview asks Zotero with the saved key and answers a summary; it audits nothing; the start is refused, asking nothing", async () => {
    const p = await held();
    const audited = (await auditEvents(p)).length;
    const s = await bulk.dryRun(p.id, zoteroWebAdapter(web()));
    expect(s.items).toBe(2);
    expect(z.requests.map((r) => r.path.replace(/\?.*$/u, ""))).toEqual(["/users/42/items", "/users/42/collections", "/users/42/settings/tagColors"]);
    const start = await recovery(startZoteroWebImport(bulkDeps(), p.id, web()));
    expect(saidHeld(start)).toEqual({ name: "RecoveryPendingError", message: heldMessage(p.id), projectId: p.id, reason: "interrupted-change" });
    expect(z.requests.length).toBe(3);
    expect((await auditEvents(p)).length).toBe(audited);
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("the preview of only what changed asks Zotero too, and so does the preview of a held, encrypted, unlocked project", async () => {
    const p = await held();
    await bulk.dryRun(p.id, zoteroWebAdapter({ ...web(), since: 1 }));
    const n = z.requests.length;
    expect(n).toBeGreaterThan(0);
    const e = await held(ALLOWING, true);
    expect((await bulk.dryRun(e.id, zoteroWebAdapter(web()))).items).toBe(2);
    expect(z.requests.length).toBe(n + 3);
  });
});

describe("FR-1314 (2): a Zotero Web preview in a project with an unfinished recovery is refused as its start is, before any request", () => {
  // Waits for the repair of FR-1314 (2): today the preview is not refused (Zotero is asked, a summary is shown).
  it.fails("no request, no audit entry, nothing written; the start gives the same refusal", async () => {
    const p = await held();
    const audited = (await auditEvents(p)).length;
    const since = async () => (await auditEvents(p)).slice(audited).map((e) => [e.action, e.decision?.result, e.decision?.reason, e.details?.op]);
    const before = await tree(lib.root);

    const preview = await recovery(bulk.dryRun(p.id, zoteroWebAdapter(web())));
    expect(saidHeld(preview)).toEqual({ name: "RecoveryPendingError", message: heldMessage(p.id), projectId: p.id, reason: "interrupted-change" });
    expect(z.requests).toEqual([]);
    expect(await since()).toEqual([]);
    expect(await tree(lib.root)).toEqual(before);

    const start = await recovery(startZoteroWebImport(bulkDeps(), p.id, web()));
    expect(saidHeld(start)).toEqual(saidHeld(preview));
    expect(z.requests).toEqual([]);
    // The start's refusal comes before the rules are asked: it writes no audit entry either.
    expect(await since()).toEqual([]);
    expect(await tree(lib.root)).toEqual(before);
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  // Waits for the repair of FR-1314 (2): today the preview is not refused (Zotero is asked, a summary is shown).
  it.fails("the source is never asked, and the refusal comes before the work of the scan is set up (no lock listener)", async () => {
    const p = await held();
    const s = spy("zotero-web");
    const added = vi.spyOn(repo.lockStopOf(p.id), "addEventListener");
    try {
      await recovery(bulk.dryRun(p.id, s.adapter));
      expect(s.scans).toBe(0);
      expect(added).not.toHaveBeenCalled();
    } finally {
      added.mockRestore();
    }
  });

  // Waits for the repair of FR-1314 (2): today the preview is not refused (Zotero is asked, a summary is shown).
  it.fails("a held project that is encrypted and unlocked is refused too, and no folder or file is made for the scan", async () => {
    const p = await held(ALLOWING, true);
    const before = await places(tmp);
    const e = await recovery(bulk.dryRun(p.id, zoteroWebAdapter(web())));
    expect(saidHeld(e)).toEqual({ name: "RecoveryPendingError", message: heldMessage(p.id), projectId: p.id, reason: "interrupted-change" });
    expect(z.requests).toEqual([]);
    expect(await places(tmp)).toEqual(before);
  });

  // Waits for the repair of FR-1314 (2): today the preview is not refused (Zotero is asked, a summary is shown).
  it.fails("the preview of only what changed since the last import is refused too, with no request", async () => {
    const p = await held();
    const e = await recovery(bulk.dryRun(p.id, zoteroWebAdapter({ ...web(), since: 1 })));
    expect(saidHeld(e)).toEqual({ name: "RecoveryPendingError", message: heldMessage(p.id), projectId: p.id, reason: "interrupted-change" });
    expect(z.requests).toEqual([]);
  });

  // Waits for the repair of FR-1314 (2): today the preview is not refused (Zotero is asked, a summary is shown).
  it.fails("a project held until the library is opened again: the refusal carries that reason, as the start's does", async () => {
    const p = await project(ALLOWING);
    // The anchor this computer keeps disagrees, so the opening appends an event to the project's log; that fails.
    const anchors = join(tmp, "config", "audit-anchors.json");
    const j = JSON.parse(await readFile(anchors, "utf8")) as { anchors: Record<string, { seq: number }> };
    j.anchors[`${lib.id}/${p.id}`]!.seq = 99;
    await writeFile(anchors, JSON.stringify(j));
    seams.failAuditAppendFor = p.id;
    try {
      repo = await openRepo();
    } finally {
      seams.failAuditAppendFor = undefined;
    }
    bulk = createBulkImport(bulkDeps());
    const preview = await recovery(bulk.dryRun(p.id, zoteroWebAdapter(web())));
    expect(saidHeld(preview)).toEqual({ name: "RecoveryPendingError", message: heldMessage(p.id), projectId: p.id, reason: "reopen" });
    const start = await recovery(startZoteroWebImport(bulkDeps(), p.id, web()));
    expect(saidHeld(start)).toEqual(saidHeld(preview));
    expect(z.requests).toEqual([]);
  });
});

describe("FR-1314 (2): what a held project's preview said before with no request is as it was", () => {
  it("held and refused by its rules: the preview says the rules' refusal, the start the recovery's; neither asks Zotero", async () => {
    for (const [rules, reason] of [
      [REQUIRED, NEEDS_ENCRYPTION],
      [NO_ZOTERO, NO_ZOTERO_REASON],
      [BROKEN, NOT_READ],
    ] as const) {
      const p = await held(rules);
      const audited = (await auditEvents(p)).length;
      const preview = await refusal(bulk.dryRun(p.id, zoteroWebAdapter(web())));
      expect(said(preview), reason).toEqual(refusedWith(reason));
      const start = await recovery(startZoteroWebImport(bulkDeps(), p.id, web()));
      expect(saidHeld(start), reason).toEqual({ name: "RecoveryPendingError", message: heldMessage(p.id), projectId: p.id, reason: "interrupted-change" });
      expect(z.requests).toEqual([]);
      expect((await auditEvents(p)).length).toBe(audited);
    }
  });

  it("held and locked: the preview is refused as locked first, with no request", async () => {
    const p = await held(ALLOWING, true);
    repo.lockProject(p.id);
    const e = await refusal(bulk.dryRun(p.id, zoteroWebAdapter(web())));
    expect([e.kind, e.denied, e.message]).toEqual(["locked", false, LOCKED]);
    expect(z.requests).toEqual([]);
  });

  it("the limit of the repair: every other kind of source previews as before in a held project, and its start is refused", async () => {
    const folder = join(tmp, "Papers");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "a.pdf"), await buildPdf({ extra: "a" }));
    const p = await held();
    const audited = (await auditEvents(p)).length;
    expect((await bulk.dryRun(p.id, folderAdapter(folder))).items).toBe(1);
    for (const kind of ["folder", "zotero-local", "zotero-rdf", "zip", "bibtex", "ris", "csl-json", "calibre", "device"] as const) {
      const other = spy(kind);
      expect((await bulk.dryRun(p.id, other.adapter)).items, kind).toBe(0);
      expect(other.scans, kind).toBe(1);
    }
    expect((await auditEvents(p)).length).toBe(audited);
    const start = await recovery(bulk.startBatch(p.id, folderAdapter(folder)));
    expect(saidHeld(start)).toEqual({ name: "RecoveryPendingError", message: heldMessage(p.id), projectId: p.id, reason: "interrupted-change" });
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(z.requests).toEqual([]);
  });

  it("a project that is not held previews as before and Zotero is asked, also beside a held one", async () => {
    await held();
    const p = await project(ALLOWING);
    const s = await bulk.dryRun(p.id, zoteroWebAdapter(web()));
    expect(s.items).toBe(2);
    expect(z.requests.map((r) => r.path.replace(/\?.*$/u, ""))).toEqual(["/users/42/items", "/users/42/collections", "/users/42/settings/tagColors"]);
    // The spy and the listener do count there.
    const sp = spy("zotero-web");
    const added = vi.spyOn(repo.lockStopOf(p.id), "addEventListener");
    expect((await bulk.dryRun(p.id, sp.adapter)).items).toBe(0);
    expect(sp.scans).toBe(1);
    expect(added).toHaveBeenCalled();
    added.mockRestore();
    // And the preview of only what changed asks Zotero in a project that is not held.
    const n = z.requests.length;
    await bulk.dryRun(p.id, zoteroWebAdapter({ ...web(), since: 1 }));
    expect(z.requests.length).toBeGreaterThan(n);
  });

  it("once the hold has ended (the library opened again, the change undone) the preview answers a summary again", async () => {
    const p = await held();
    // Previewed once while held (a summary today, a refusal once the repair is built): the hold is not remembered.
    await failure(bulk.dryRun(p.id, zoteroWebAdapter(web())));
    const n = z.requests.length;
    repo = await openRepo();
    bulk = createBulkImport(bulkDeps());
    await expect(repo.createCollection(p.id, "x")).resolves.toBeDefined();
    expect((await bulk.dryRun(p.id, zoteroWebAdapter(web()))).items).toBe(2);
    expect(z.requests.length).toBe(n + 3);
  });
});
