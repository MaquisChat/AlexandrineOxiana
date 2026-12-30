/**
 * FR-1312: a Zotero sync asks the project's rules before it asks Zotero's server about the key.
 *
 * One runner (`syncZoteroLibrary`) serves the command line, "Sync now" and the automatic runs. For a link with no
 * unfinished batch of its own it used to check the saved key with Zotero (two requests, each carrying the key and the
 * account's number) and only then start the batch, whose start asks the rules. A project whose rules refuse the import
 * so sent the key to Zotero at every run, and then said that its rules do not allow the sync.
 *
 * What is held here: a refused project is refused before the key check, by the very check the batch's start makes (the
 * same outcome, the same one audited deny, no batch, no source); an allowed run asks in the order it did and audits
 * what it did; the batch's start still asks the rules itself; the resumption of the link's own batch is as it was.
 * "Requests" is always every request the stand-in saw since a mark, never a filtered list.
 *
 * NOT changed, and pinned below ("OWNER'S LINE"): a refused project whose full sync was done still asks the one cheap
 * question first, and a Zotero library that has not changed still ends "up to date" there.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@ao/core";
import { GOVERNANCE_NEEDS_ENCRYPTION_REASON, GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON } from "@ao/shared";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { shutdownExtractors } from "../extract/index.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { createLibrary, type Library } from "../library.js";
import { HttpClient } from "../lookup/index.js";
import type { Repo } from "../repo/repo.js";
import { openTestRepo } from "../repo/testing.js";
import { useMemorySecrets } from "../secrets-testing.js";
import { setSecret } from "../secrets.js";
import { FakeZotero, guardNetwork, type FakeRequest } from "../../tests/zotero/fake-zotero.js";
import { batchDirs, findBatch } from "./bulk/batch.js";
import type { BatchHandle } from "./bulk/run.js";
import { syncZoteroLibrary, type ZoteroSyncDeps } from "./zotero-sync.js";
import { readZoteroSyncHistory, readZoteroSyncSettings, runningZoteroSyncRuns, writeZoteroSyncSettings, type ZoteroSyncLink, type ZoteroSyncRun } from "./zotero-sync-settings.js";

/** Runs once the runner's early question to the rules has been answered with an allow (the seam of the stop test). */
const early = vi.hoisted(() => ({ allowed: undefined as undefined | (() => void) }));
vi.mock("./bulk/run.js", async (orig) => {
  const m = await orig<typeof import("./bulk/run.js")>();
  const real = (m as unknown as { preflightBatchRules?: (...a: unknown[]) => Promise<void> }).preflightBatchRules;
  return {
    ...m,
    ...(real
      ? {
          preflightBatchRules: async (...a: unknown[]) => {
            await real(...a);
            early.allowed?.();
          },
        }
      : {}),
  };
});

/** How often the runner set about the key check (a check begun with a stop already given sends nothing, so the requests alone cannot tell). */
const keyChecks = vi.hoisted(() => ({ n: 0 }));
vi.mock("./zotero-web-account.js", async (orig) => {
  const m = await orig<typeof import("./zotero-web-account.js")>();
  return {
    ...m,
    checkZoteroKey: (...a: Parameters<typeof m.checkZoteroKey>) => {
      keyChecks.n++;
      return m.checkZoteroKey(...a);
    },
  };
});

const FAST = 2 ** 10;
const U = "user:42";
const G = "group:9";
const KEY = "Zk3yRecognisableAbCdEf12";
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [zotero_import]
processing:
  metadata_lookup: []
`;
/** The method switched off. */
const DENY = GOV.replace("captureMethods: [zotero_import]", "captureMethods: [downloader]");
/** Identifiable data, no legal basis recorded (the default asks for one). */
const IDENTIFIABLE = "identifiability:\n  containsIdentifiable: true\n  pseudonymizeFileNames: false\nencryption:\n  atRest: optional\ncaptureMethods: [zotero_import]\n";
/** Encryption at rest required. */
const REQUIRED = GOV.replace("atRest: optional", "atRest: required");
/** Identifiable data under pseudonymised file names, no legal basis asked for, encryption optional. */
const PSEUDONYMS = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: true
consent:
  requireLegalBasis: false
encryption:
  atRest: optional
captureMethods: [zotero_import]
processing:
  metadata_lookup: []
`;
/** A rules file that cannot be parsed. */
const BROKEN = "captureMethods: [";
const T0 = Date.UTC(2027, 2, 12, 14, 32);

const KEY_CHECK = ["/keys/current", "/users/42/groups?limit=100&start=0"];
const CHEAP = "/users/42/items/top?limit=1&format=keys";

let tmp: string;
let config: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let z: FakeZotero;
let secrets: { restore(): void };

const deps = (): Deps => ({
  clock: () => new Date(),
  deviceId: "dev-A",
  hostname: "host-A",
  pid: process.pid,
  isPidAlive: () => true,
  appConfigDir: join(tmp, "config"),
  settleMs: 0,
  setInterval: () => ({}),
  clearInterval: () => {},
});

let unguard: () => void;
beforeAll(() => {
  unguard = guardNetwork();
});
afterAll(async () => {
  unguard();
  await shutdownExtractors();
});

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-zrules-"));
  config = join(tmp, "config");
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Library"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  z = new FakeZotero({ key: KEY });
  z.addGroup(9, "Reading group");
  secrets = useMemorySecrets();
  await setSecret("zotero-api-key", z.key);
});
afterEach(async () => {
  early.allowed = undefined;
  keyChecks.n = 0;
  expect(z.requests.filter((r) => r.method !== "GET")).toEqual([]);
  runningZoteroSyncRuns.clear();
  handle.close();
  await lib.close();
  ring.clear();
  await z.agent.close();
  secrets.restore();
  await rm(tmp, { recursive: true, force: true });
});

const syncDeps = (extra: Partial<ZoteroSyncDeps> = {}): ZoteroSyncDeps => ({
  repo,
  http: new HttpClient({ libraryRoot: lib.root, dispatcher: z.agent, sleep: async () => {}, maxRetries: 0 }),
  index: handle,
  appConfigDir: config,
  libraryId: lib.id,
  dispatcher: z.agent,
  sleep: async () => {},
  now: () => T0,
  ...extra,
});

/** A project made with `made` (allowing by default); `onDisk` is then written over its rules file (the app would refuse to save such rules). */
async function project(o: { encrypted?: boolean; made?: string; onDisk?: string } = {}): Promise<Project> {
  const name = `P${Math.random().toString(36).slice(2, 7)}`;
  const { project: p } = await repo.createProject({ name, governanceYaml: o.made ?? GOV, encryption: o.encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false } });
  if (o.onDisk !== undefined) await writeFile(join(lib.root, p.folder, "governance.yaml"), o.onDisk);
  return p;
}

const linkOf = (p: Project, ref = U, extra: Partial<ZoteroSyncLink> = {}): ZoteroSyncLink => ({ ref, projectId: p.id, fullDone: false, options: { structure: "collections", duplicates: "merge" }, ...extra });
async function linked(...links: ZoteroSyncLink[]): Promise<ZoteroSyncLink> {
  await writeZoteroSyncSettings(config, lib.id, { automatic: true, everyMinutes: 60, links });
  return links[0]!;
}
const stored = async (ref = U) => (await readZoteroSyncSettings(config, lib.id)).links.find((l) => l.ref === ref)!;
const sync = (link: ZoteroSyncLink, o: { signal?: AbortSignal } = {}, extra: Partial<ZoteroSyncDeps> = {}): Promise<ZoteroSyncRun> =>
  syncZoteroLibrary(syncDeps(extra), link, { trigger: "manual", signal: o.signal ?? new AbortController().signal });
const history = () => readZoteroSyncHistory(config, lib.id);
const articles = (n: number, ref = U) => {
  for (let i = 0; i < n; i++) z.addItem(ref, { itemType: "journalArticle", title: `Article ${i} ${Math.random()}`, creators: [{ creatorType: "author", firstName: "Ada", lastName: `Writer${i}` }], date: "2020", publicationTitle: "Journal" });
};
const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
async function setGov(p: Project, yaml: string): Promise<void> {
  await repo.setGovernance(p.id, yaml, { baseSha256: sha(await repo.getGovernanceText(p.id)), reason: "test: the rules changed" });
}

/** Marks now; `paths()` is then EVERY request the stand-in saw since, `audited()` every audit event of the project since (oldest first). */
async function mark(p: Project) {
  const n = z.requests.length;
  const total = (await repo.readAudit(p.id, { limit: 1 })).total;
  return {
    paths: () => z.requests.slice(n).map((r) => r.path),
    audited: async () => {
      const { events, total: now } = await repo.readAudit(p.id, { limit: 1000 });
      return events
        .reverse()
        .slice(events.length - (now - total))
        .map((e) => [e.action, e.decision?.result, e.decision?.reason, (e.details as { op?: string } | undefined)?.op]);
    },
  };
}

/** A refused run as it is kept: one finished record, failed / rules-denied, no batch, no note; no batch folder, no source. */
async function expectRefused(p: Project, r: ZoteroSyncRun, records = 1): Promise<void> {
  expect(r).toMatchObject({ outcome: "failed", reason: "rules-denied", trigger: "manual", projectId: p.id });
  expect(r.batchId).toBeUndefined();
  expect(r.note).toBeUndefined();
  expect(r.backoffUntil).toBeUndefined();
  expect(r.counts).toBeUndefined();
  expect(r.finishedAt).toEqual(expect.any(String));
  const h = (await history()).filter((x) => x.projectId === p.id);
  expect(h).toHaveLength(records);
  expect(h[0]).toEqual(r);
  expect(await batchDirs(repo, p.id)).toHaveLength(0);
  expect(repo.listSourceIds(p.id)).toEqual([]);
}

const stopAt = (ctl: AbortController, n: number) => (_p: string, h: BatchHandle) => {
  void (async () => {
    for await (const pr of h.progress) if (pr.done >= n) return ctl.abort();
  })();
};

describe("FR-1312: a refused project is refused before Zotero is asked about the key", () => {
  it("T1: the method is not allowed, first sync: rules-denied with NO request, one audited deny, nothing made; the link is left without a batch hint", async () => {
    const p = await project({ made: DENY });
    articles(3);
    await linked(linkOf(p));
    const m = await mark(p);
    const r = await sync(await stored());
    await expectRefused(p, r);
    expect(await m.audited()).toEqual([["capture", "deny", "Capture method zotero_import is not enabled for this project", "import.batch"]]);
    expect((await stored()).paused).toBeUndefined();
    // What FR-1312 changed (everything above is as the code before it answered): nothing was asked of Zotero, and the
    // stored link does not say that a batch may exist (none was made).
    expect(m.paths()).toEqual([]);
    expect((await stored()).unfinished).toBeUndefined();
  });

  for (const [what, o, ref, deny] of [
    ["identifiable data with no legal basis, encrypted project", { encrypted: true, onDisk: IDENTIFIABLE }, U, ["store", "deny", "Record a legal basis for identifiable data before storing it", "import.batch"]],
    ["encryption at rest required, project not encrypted (a group's link)", { onDisk: REQUIRED }, G, ["store", "deny", GOVERNANCE_NEEDS_ENCRYPTION_REASON, "import.batch"]],
    ["pseudonymised file names, project not encrypted", { onDisk: PSEUDONYMS }, U, ["store", "deny", GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON, "import.batch"]],
    ["a rules file that cannot be read", { onDisk: BROKEN }, U, ["capture", "deny", "Policy could not be evaluated", "import.batch"]],
  ] as const) {
    it(`T2: ${what}: rules-denied with NO request and the same one audited deny`, async () => {
      const p = await project(o);
      articles(2, ref);
      await linked(linkOf(p, ref));
      const m = await mark(p);
      const r = await sync(await stored(ref));
      await expectRefused(p, r);
      expect(r.ref).toBe(ref);
      expect(await m.audited()).toEqual([deny]);
      expect((await stored(ref)).paused).toBeUndefined();
      // What FR-1312 changed (the rest is as the code before it answered): nothing was asked of Zotero.
      expect(m.paths()).toEqual([]);
    });
  }

  it("T5: a full sync was done, then the rules refuse and Zotero's library changed: rules-denied after the one cheap question only", async () => {
    const p = await project();
    articles(2);
    expect((await sync(await linked(linkOf(p)))).outcome).toBe("finished");
    expect((await stored()).fullDone).toBe(true);
    await setGov(p, DENY);
    articles(1);
    const sources = repo.listSourceIds(p.id).length;
    const m = await mark(p);
    const r = await sync(await stored());
    expect(r).toMatchObject({ outcome: "failed", reason: "rules-denied" });
    expect(r.batchId).toBeUndefined();
    expect(await m.audited()).toEqual([["capture", "deny", "Capture method zotero_import is not enabled for this project", "import.batch"]]);
    expect(repo.listSourceIds(p.id)).toHaveLength(sources);
    expect(await batchDirs(repo, p.id)).toHaveLength(1);
    expect((await stored()).fullDone).toBe(true);
    // What FR-1312 changed: the key check's two requests no longer follow the cheap question.
    expect(m.paths()).toEqual([CHEAP]);
  });

  it("T7: after a refusal the rules are put back: the next sync finishes", async () => {
    const p = await project({ made: DENY });
    articles(3);
    await linked(linkOf(p));
    expect((await sync(await stored())).reason).toBe("rules-denied");
    const asked = z.requests.length;
    await setGov(p, GOV);
    const r = await sync(await stored());
    expect(r).toMatchObject({ outcome: "finished", batchId: expect.any(String) });
    expect(repo.listSourceIds(p.id)).toHaveLength(3);
    expect((await stored()).fullDone).toBe(true);
    expect((await stored()).unfinished).toBeUndefined();
    expect(asked).toBe(0);
  });

  it("T7: a stop that lands while the rules are asked ends the run stopped, and nothing is asked of Zotero", async () => {
    const p = await project();
    articles(2);
    await linked(linkOf(p));
    const ctl = new AbortController();
    early.allowed = () => ctl.abort();
    const r = await sync(await stored(), { signal: ctl.signal });
    expect(r).toMatchObject({ outcome: "stopped", reason: "stopped-by-you" });
    expect(z.requests).toEqual([]);
    // The run ended at the stop: the key check was not even begun.
    expect(keyChecks.n).toBe(0);
    expect(await batchDirs(repo, p.id)).toHaveLength(0);
    expect((await stored()).unfinished).toBeUndefined();
  });

  it("T8: two troubles at once, the rules refuse AND Zotero refuses the key: the rules are said, nothing is asked, no link is paused", async () => {
    // Before FR-1312 this run asked Zotero first: it ended failed / key-refused after one request (/keys/current,
    // answered 403), BOTH links of the library were paused ("key-refused"), and no audit event was written (the rules
    // were never asked). Now the rules are asked first, so the run cannot know of the key: it says rules-denied, as
    // this project did before as soon as the key was in order, with the audited deny of every refused run.
    const p = await project({ made: DENY });
    const other = await project();
    articles(2);
    await linked(linkOf(p), linkOf(other, G));
    z.revokeKey();
    const m = await mark(p);
    const r = await sync(await stored());
    expect.soft(m.paths()).toEqual([]);
    expect.soft((await stored()).paused).toBeUndefined();
    expect.soft((await stored(G)).paused).toBeUndefined();
    expect.soft(await m.audited()).toEqual([["capture", "deny", "Capture method zotero_import is not enabled for this project", "import.batch"]]);
    await expectRefused(p, r);
  });
});

describe("FR-1312: what is as it was", () => {
  it("T3: the resumption of the link's own batch is refused with no request, the batch kept; it resumes once the rules allow", async () => {
    const p = await project();
    articles(24);
    const ctl = new AbortController();
    const stopped = await sync(await linked(linkOf(p)), { signal: ctl.signal }, { onBatch: stopAt(ctl, 2) });
    expect(stopped).toMatchObject({ outcome: "stopped", batchId: expect.any(String) });
    await setGov(p, DENY);
    const m = await mark(p);
    const r = await sync(await stored());
    expect(r).toMatchObject({ outcome: "failed", reason: "rules-denied", batchId: stopped.batchId });
    expect(m.paths()).toEqual([]);
    expect(await m.audited()).toEqual([["capture", "deny", "Capture method zotero_import is not enabled for this project", "import.batch"]]);
    expect((await findBatch(repo, p.id, stopped.batchId!))?.state).toBe("paused");
    await setGov(p, GOV);
    const again = await sync(await stored());
    expect(again).toMatchObject({ outcome: "finished", batchId: stopped.batchId });
    expect(repo.listSourceIds(p.id)).toHaveLength(24);
  });

  it("T4: an allowing project: the key check, then the items, as before; the early question adds no audit event", async () => {
    const p = await project();
    articles(2);
    await linked(linkOf(p));
    const m = await mark(p);
    const r = await sync(await stored());
    expect(r).toMatchObject({ outcome: "finished", batchId: expect.any(String) });
    const paths = m.paths();
    expect(paths.slice(0, 2)).toEqual(KEY_CHECK);
    expect(paths.length).toBeGreaterThan(2);
    expect(paths.slice(2).every((x) => x.startsWith("/users/42/") && !x.includes("/groups"))).toBe(true);
    expect(paths.filter((x) => x === "/keys/current")).toHaveLength(1);
    // The run's audit events, as the code before FR-1312 wrote them (no decision of the start's check among them).
    expect((await m.audited()).map(([action, result, , op]) => [action, result, op])).toEqual(ALLOWED_RUN_AUDIT);
    expect((await stored()).fullDone).toBe(true);
    expect((await stored()).unfinished).toBeUndefined();
  });

  it("T6, OWNER'S LINE (rules before the cheap question too? not decided): a full sync was done, the rules now refuse, Zotero's library is unchanged: up to date after ONE request, no audit event", async () => {
    // Putting the rules above the cheap question would make this run say the rules sentence (exit 2) where it says
    // "up to date" (exit 0) today. That needs the owner's yes; until then this is what happens, and this test holds it.
    const p = await project();
    articles(2);
    expect((await sync(await linked(linkOf(p)))).outcome).toBe("finished");
    await setGov(p, DENY);
    const m = await mark(p);
    const r = await sync(await stored());
    expect(r.outcome).toBe("up-to-date");
    expect(r.reason).toBeUndefined();
    expect(m.paths()).toEqual([CHEAP]);
    expect(await m.audited()).toEqual([]);
  });

  it("T7: a signal aborted before the run: stopped, no request", async () => {
    const p = await project({ made: DENY });
    await linked(linkOf(p));
    const ctl = new AbortController();
    ctl.abort();
    const m = await mark(p);
    const r = await sync(await stored(), { signal: ctl.signal });
    expect(r).toMatchObject({ outcome: "stopped", reason: "stopped-by-you" });
    expect(m.paths()).toEqual([]);
    expect(await m.audited()).toEqual([]);
  });

  it("T7: a locked encrypted project: failed / project-locked, no request", async () => {
    const p = await project({ encrypted: true });
    articles(1);
    repo.lockProject(p.id);
    const r = await sync(await linked(linkOf(p)));
    expect(r).toMatchObject({ outcome: "failed", reason: "project-locked" });
    expect(z.requests).toEqual([]);
  });

  it("T9: the rules allow when the runner asks and refuse when the batch starts: the start's own check refuses, after the key check's two requests", async () => {
    const p = await project();
    articles(2);
    await linked(linkOf(p));
    const file = join(lib.root, p.folder, "governance.yaml");
    const orig = z.serve.bind(z);
    // The rules change while Zotero answers the first question of the key check.
    z.serve = (req: FakeRequest, host) => {
      if (req.path === "/keys/current") writeFileSync(file, DENY);
      return orig(req, host);
    };
    const m = await mark(p);
    const r = await sync(await stored());
    z.serve = orig;
    await expectRefused(p, r);
    expect(m.paths()).toEqual(KEY_CHECK);
    expect(await m.audited()).toEqual([["capture", "deny", "Capture method zotero_import is not enabled for this project", "import.batch"]]);
  });
});

/** T4: `[action, decision, op]` of every audit event of an allowed first sync of two articles, read on the code before FR-1312. */
const ALLOWED_RUN_AUDIT = [
  ["store", "allow", "import.batch.save"],
  ["capture", "allow", "source.create"],
  ["store", "allow", "source.create"],
  ["capture", "allow", "source.create"],
  ["store", "allow", "source.create"],
  ["store", "allow", "import.batch.save"],
  ["store", "allow", "import.report"],
  ["import.batch", "allow", undefined],
  ["store", "allow", "import.batch.save"],
  ["store", "allow", "project.import-settings.zotero-web"],
];
