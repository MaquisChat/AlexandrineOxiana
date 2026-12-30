/**
 * Profile capture (Task 18): a synthetic 12-post profile enumerated by the fake tools
 * (tests/fixtures/fake-tools, FAKE_PROFILE_FILE), changed between runs.
 */
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { HELD_SECRET_NOTE, toCslItem, type AuditEvent, type SourceDraft, type SourceFile } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { search } from "../index/search.js";
import { createLibrary, type Library } from "../library.js";
import { undoBatch } from "../import/bulk/undo.js";
import { PolicyDeniedError, type Repo } from "../repo/index.js";
import { decryptBytes } from "../repo/io.js";
import { setProjectTimeZone } from "../repo/repo.js";
import { SimulatedCrash, openTestRepo, seams } from "../repo/testing.js";
import { WorkerClient, WorkerToolError } from "../worker-client.js";
import { AcknowledgementRequiredError, plainReason, toolMissingReason } from "./errors.js";
import { createLinkCapture, type CaptureOutcome, type LinkCapture } from "./link-capture.js";
import type { RunHooks } from "./profile-capture.js";
import type { ProfileEntry } from "./profile-snapshot.js";
import { FAKE_TOOLS_DIR, startToolWorker, type ToolWorker } from "./testing.js";
import { ownTempPlace, type OwnTempPlace } from "../working-copies-testing.js";

const FAST = 2 ** 10;
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [downloader]
`;
/** Identifiable, pseudonymized, encrypted (and a legal basis on record). */
const PSEUDO_GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: true
encryption:
  atRest: required
captureMethods: [downloader]
consent:
  requireLegalBasis: true
  defaultLegalBasis:
    social-media: "public task (Art. 6(1)(e))"
`;
/** Identifiable storage would need pseudonymized names, which an unencrypted project cannot honour. */
const NO_IDENTIFIABLE_GOV = `identifiability:
  containsIdentifiable: false
  pseudonymizeFileNames: true
encryption:
  atRest: optional
captureMethods: [downloader]
consent:
  requireLegalBasis: false
`;
const COMMENTS_GOV = `identifiability:
  containsIdentifiable: false
  pseudonymizeFileNames: false
encryption:
  atRest: optional
captureMethods: [downloader]
consent:
  requireLegalBasis: true
  defaultLegalBasis:
    social-media: "consent (Art. 6(1)(a))"
`;
const TT_PROFILE = "https://www.tiktok.com/@fake.dancer?lang=en&is_from_webapp=1";
const IG_PROFILE = "https://www.instagram.com/fake_photographer/?hl=en";
const T0 = 1767312000; // 2026-01-02

interface Item {
  id: string;
  caption: string;
  timestamp: number;
  /** Instagram: the name of the post's place. */
  place?: string;
  /** Instagram: pinned by the person: listed first, whatever its age. */
  pinned?: boolean;
  /** Seconds, carried on the listing's entry (whole channels, Task 3). */
  duration?: number;
  /** YouTube made an automatic caption of it, with its machine translations. */
  spoken?: boolean;
  /** TikTok: a picture post, of which the video tool gets only the music. */
  pictures?: boolean;
  /** Instagram: how many pictures it has, and the numbers of those that do not come. */
  count?: number;
  missing?: number[];
  /** Its video does not come, only its details. */
  noMedia?: boolean;
  /** The disk is full when the post's details file is to be written: only its thumbnail is there. */
  noDetails?: boolean;
  /** The fake downloader fails this item with the matching error line (any other text: `ERROR: [x] id: <text>`). */
  error?: "private" | "removed" | "network" | "disk" | (string & {});
}
interface Profile {
  platform: "tiktok" | "instagram" | "youtube";
  handle: string;
  displayName: string;
  bio: string;
  links: string[];
  avatar: string;
  followers: number;
  following: number;
  items: Item[];
  rateLimitAfter?: number;
  cutAfter?: number;
  /** Instagram: shown only to followers. */
  private?: boolean;
  /** Instagram: the one link beside the list of all (default: the first of them). */
  externalUrl?: string;
  /** Instagram's highlights: number, title, the number and time of each picture, and when the signed-in person last watched it. */
  highlights?: Array<{ id: string; title: string; pictures: Array<{ id: string; timestamp: number }>; seen?: number }>;
}

const ttId = (n: number) => `71000000000000000${String(n).padStart(2, "0")}`;
const igId = (n: number) => `CfAkEpRoF${String(n).padStart(2, "0")}`;
const item = (n: number, platform: Profile["platform"] = "tiktok"): Item => ({
  id: platform === "instagram" ? igId(n) : ttId(n),
  caption: `Dance number ${n} at the market\n#dance #market`,
  timestamp: T0 + n * 86400,
});
const synthetic = (platform: Profile["platform"] = "tiktok"): Profile => ({
  platform,
  handle: platform === "instagram" ? "fake_photographer" : "fake.dancer",
  displayName: platform === "instagram" ? "Fake Photographer" : "Fake Dancer",
  bio: "Synthetic test profile. Nothing here is real.",
  links: ["https://example.org/links?utm_source=bio&token=SECRET"],
  avatar: "https://p16.example/avatar.jpeg?x-expires=1&x-signature=SECRET",
  followers: 1200,
  following: 34,
  // newest first, as platforms list them
  items: Array.from({ length: 12 }, (_, i) => item(12 - i, platform)),
});

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let worker: ToolWorker;
let client: WorkerClient;
let capture: LinkCapture;
let waits: number[];
/** Called each time the library reads its clock. */
let onClock = () => {};
let profileFile: string;
const savedEnv = { PATH: process.env.PATH, FAKE_TOOL_MODE: process.env.FAKE_TOOL_MODE, FAKE_PROFILE_FILE: process.env.FAKE_PROFILE_FILE, FAKE_REFUSED_CAPTIONS: process.env.FAKE_REFUSED_CAPTIONS, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME };
const closers: Array<() => Promise<void> | void> = [];

function deps(): Deps {
  return {
    clock: () => (onClock(), new Date()),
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

async function setProfile(p: Profile): Promise<void> {
  await writeFile(profileFile, JSON.stringify(p));
}

async function project(gov = GOV, encrypted = false) {
  const { project } = await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: gov, encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false } });
  return project;
}

async function auditEvents(projectFolder: string): Promise<AuditEvent[]> {
  const dir = join(lib.root, projectFolder, "audit");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  }
  return out;
}

async function sources(projectId: string): Promise<SourceFile[]> {
  return Promise.all(repo.listSourceIds(projectId).map((id) => repo.getSource(projectId, id)));
}
const posts = async (projectId: string) => (await sources(projectId)).filter((sf) => sf.source.caseAttributes.genre !== "profile");
const byPost = async (projectId: string, postId: string) => (await posts(projectId)).find((sf) => sf.source.identifiers.platformPostId === postId)!;

/** Every file under a folder (relative paths), recursively. */
async function walk(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out.sort();
}

async function readMaybeEncrypted(path: string): Promise<string> {
  const raw = await readFile(path);
  return path.endsWith(".enc") ? (await decryptBytes((id) => ring.get(id), raw)).toString("utf8") : raw.toString("utf8");
}

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** The test's own temporary place: its helper jobs' working copies lie there (decision 38 b). */
let temp: OwnTempPlace;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-profile-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", tz: "UTC", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedEnv.PATH ?? ""}`;
  delete process.env.FAKE_TOOL_MODE;
  delete process.env.FAKE_REFUSED_CAPTIONS;
  delete process.env.FAKE_NO_SIGN_IN;
  profileFile = join(tmp, "profile.json");
  process.env.FAKE_PROFILE_FILE = profileFile;
  // Where the picture tool would keep its own file (FR-1033).
  process.env.XDG_CACHE_HOME = join(tmp, "cache");
  await setProfile(synthetic());
  worker = await startToolWorker();
  client = new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 });
  waits = [];
  capture = createLinkCapture({ repo, worker: client, index: handle, sleep: async (ms) => void waits.push(ms) });
});

afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  await worker.close();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  handle.close();
  await lib.close();
  ring.clear();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});

describe("captureProfile", { timeout: 120_000 }, () => {
  it("first run: 12 post sources, a profile source, a collection, one snapshot, profile.json, archive, batch and report", async () => {
    const p = await project();
    const progress: Array<[number, number]> = [];
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, (done, total) => progress.push([done, total]));
    expect(r).toMatchObject({ status: "completed", listComplete: true, created: 12, duplicates: 0, incomplete: 0, failed: 0, newlyUnavailable: 0, edited: 0 });
    expect(r.items).toHaveLength(12);
    expect(progress.at(-1)).toEqual([12, 12]);

    // the profile source
    const prof = await repo.getSource(p.id, r.profileSourceId!);
    expect(prof.source.type).toBe("social-post");
    expect(prof.source.caseAttributes).toEqual({ genre: "profile" });
    expect(prof.source.title.variants[0]!.value).toBe("Fake Dancer");
    expect(prof.source.creators).toEqual([{ literal: "Fake Dancer", role: "uploader", handle: "@fake.dancer" }]);
    expect(prof.source.identifiers).toEqual({ platform: "tiktok", url: "https://www.tiktok.com/@fake.dancer" });
    const snaps = prof.assets.filter((a) => a.kind === "profile-snapshot");
    expect(snaps).toHaveLength(1);
    expect(snaps[0]!.role).toBe("derived");

    // the collection holds the profile and every post
    const data = repo.getProject(p.id);
    expect(data).toBeDefined();
    const items = await posts(p.id);
    expect(items).toHaveLength(12);
    const collectionId = prof.source.collectionIds[0]!;
    expect(collectionId).toBeTruthy();
    for (const sf of items) {
      expect(sf.source.collectionIds).toEqual([collectionId]);
      expect(sf.source.identifiers.url).not.toContain("?");
      expect(sf.source.provenance.originalUrl).not.toContain("?");
      expect(sf.source.provenance.importBatchId).toBe(r.batchId);
    }
    expect(prof.source.provenance.importBatchId).toBe(r.batchId);

    // files: profiles/tiktok-fake.dancer/{profile.json, archive.txt, snapshots/…, reports/…}
    const dir = join(lib.root, p.folder, "profiles", "tiktok-fake.dancer");
    const files = await walk(dir);
    expect(files.filter((f) => f.startsWith("snapshots/"))).toEqual([expect.stringMatching(/^snapshots\/profile-snapshot - modified \d{4}-\d{2}-\d{2} \d{4}\.json$/)]);
    expect(files.filter((f) => f.startsWith("reports/"))).toEqual([expect.stringMatching(/^reports\/capture - modified \d{4}-\d{2}-\d{2} \d{4}\.md$/)]);
    const record = JSON.parse(await readFile(join(dir, "profile.json"), "utf8")) as Record<string, unknown>;
    expect(record).toMatchObject({ platform: "tiktok", handle: "@fake.dancer", profileSourceId: r.profileSourceId, collectionId });
    expect((record.knownPostIds as string[]).sort()).toEqual(Array.from({ length: 12 }, (_, i) => ttId(i + 1)).sort());
    expect(typeof record.firstCapturedAt).toBe("string");
    const archive = (await readFile(join(dir, "archive.txt"), "utf8")).trim().split("\n").sort();
    expect(archive).toEqual(Array.from({ length: 12 }, (_, i) => `tiktok ${ttId(i + 1)}`).sort());

    // the snapshot: all that TikTok's list says of a profile (FR-1006) — no query strings, no secrets
    const snapText = await readFile(join(dir, files.find((f) => f.startsWith("snapshots/"))!), "utf8");
    const snap = JSON.parse(snapText) as Record<string, unknown>;
    expect(snap).toEqual({ platform: "tiktok", capturedAt: expect.any(String), handle: "@fake.dancer", displayName: "Fake Dancer", links: [] });
    expect(snapText).not.toMatch(/SECRET|\?/);

    // the batch record lists every source it created
    const batchDir = join(lib.root, p.folder, "imports", "batch-0001");
    const batch = JSON.parse(await readFile(join(batchDir, "batch.json"), "utf8")) as Record<string, unknown>;
    expect(batch).toMatchObject({ id: r.batchId, projectId: p.id, number: 1, source: { kind: "profile-capture", location: "profiles/tiktok-fake.dancer" } });
    expect(batch.finishedAt).toBeTruthy();
    expect((batch.createdSourceIds as string[]).sort()).toEqual([r.profileSourceId!, ...items.map((sf) => sf.source.id)].sort());
    expect((batch.counts as Record<string, number>).created).toBe(12);
    const journal = (await readFile(join(batchDir, "journal.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(journal.filter((j) => j.outcome === "created")).toHaveLength(12);

    // the report: plain language, no URLs with queries, no absolute paths
    const report = await readFile(join(dir, files.find((f) => f.startsWith("reports/"))!), "utf8");
    expect(report).toContain("New posts saved: 12");
    expect(report).not.toMatch(/\?|\/home\/|\/tmp\/|[A-Za-z]:\\/);
    expect(report).not.toContain(lib.root);

    // one audited capture decision for the whole run, and the run itself audited
    const events = await auditEvents(p.folder);
    expect(events.filter((e) => e.action === "capture")).toHaveLength(1);
    const run = events.filter((e) => e.action === "capture.profile");
    expect(run).toHaveLength(1);
    expect(run[0]!.details).toMatchObject({ batchId: r.batchId, created: 12, newlyUnavailable: 0, status: "completed" });
    expect(JSON.stringify(run[0])).not.toContain("http");

    // the enumeration used the flat list; the work folders are gone
    const dl = worker.submitted.filter((j) => j.type === "capture.download");
    expect(dl[0]!.params).toMatchObject({ tool: "yt-dlp", flatList: true, metadataOnly: true });
    expect(dl[0]!.input).toBe("https://www.tiktok.com/@fake.dancer");
    expect(dl).toHaveLength(13);
    expect((await readdir(join(lib.root, ".tmp")).catch(() => [] as string[])).filter((n) => n.startsWith("capture-"))).toEqual([]);
  });

  it("second run: only new posts; a missing post is flagged once; when it is back the flag is cleared", async () => {
    const p = await project();
    const first = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    const prof = synthetic();
    const missing = prof.items[4]!; // post 8
    await setProfile({ ...prof, items: [item(14), item(13), ...prof.items.filter((it) => it !== missing)] });

    const second = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(second).toMatchObject({ status: "completed", listComplete: true, created: 2, duplicates: 0, newlyUnavailable: 1, profileSourceId: first.profileSourceId });
    expect(second.batchId).not.toBe(first.batchId);
    expect(await posts(p.id)).toHaveLength(14);
    const gone = await byPost(p.id, missing.id);
    expect(gone.source.availability.status).toBe("unavailable-on-platform");
    const noticed = gone.source.availability.firstNoticedAt!;
    expect(noticed).toBeTruthy();
    // the new posts carry the second batch's id
    expect((await byPost(p.id, ttId(14))).source.provenance.importBatchId).toBe(second.batchId);
    const dir = join(lib.root, p.folder, "profiles", "tiktok-fake.dancer");
    expect((await readdir(join(dir, "snapshots"))).length).toBe(2);
    const record = JSON.parse(await readFile(join(dir, "profile.json"), "utf8")) as { knownPostIds: string[] };
    expect(record.knownPostIds).toHaveLength(14);
    expect(record.knownPostIds).toContain(missing.id);

    // still missing: noticed only once
    const third = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(third).toMatchObject({ created: 0, newlyUnavailable: 0 });
    expect((await byPost(p.id, missing.id)).source.availability).toEqual({ status: "unavailable-on-platform", firstNoticedAt: noticed });

    // back on the platform: cleared
    await setProfile({ ...prof, items: [item(14), item(13), ...prof.items] });
    const fourth = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(fourth).toMatchObject({ created: 0, newlyUnavailable: 0, reappeared: 1 });
    expect((await byPost(p.id, missing.id)).source.availability).toEqual({ status: "available" });
    expect(await posts(p.id)).toHaveLength(14);
  });

  it("an edited caption adds a dated platform-metadata snapshot and a title variant; the original snapshot is unchanged", async () => {
    const p = await project();
    await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    const target = ttId(6);
    const before = await byPost(p.id, target);
    const original = before.assets.find((a) => a.kind === "platform-metadata")!;
    const originalBytes = await readFile(join(lib.root, original.path));

    const prof = synthetic();
    await setProfile({ ...prof, items: prof.items.map((it) => (it.id === target ? { ...it, caption: "Evening dance at the old market (edited)\n#dance" } : it)) });
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ created: 0, edited: 1, newlyUnavailable: 0 });

    const after = await byPost(p.id, target);
    const metas = after.assets.filter((a) => a.kind === "platform-metadata");
    expect(metas).toHaveLength(2);
    expect(sha(await readFile(join(lib.root, original.path)))).toBe(sha(originalBytes));
    expect(metas.find((a) => a.id === original.id)).toEqual(original);
    const added = metas.find((a) => a.id !== original.id)!;
    expect(added.role).toBe("original");
    expect(added.metadata?.capturedAt).toBeTruthy();
    expect(await readFile(join(lib.root, added.path), "utf8")).toContain("Evening dance at the old market (edited)");
    expect(after.source.title.variants.map((v) => v.value)).toEqual(["Dance number 6 at the market", "Evening dance at the old market (edited)"]);
    expect(after.source.title.variants[1]).toMatchObject({ kind: "original", producedBy: { by: "machine" } });
    expect(after.verification["/title"]?.status).toBe("verified");
    expect(after.source.provenance).toEqual(before.source.provenance);

    // unchanged on the next run
    expect((await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false })).edited).toBe(0);
  });

  // FR-807, decision 37 (c) (R824): an edited post's new snapshot is labelled "platform-metadata YYYY-MM-DD HHMM UTC":
  // the UTC day and time, saying so; neither the project's time zone nor the computer's enters (at 10:30 UTC on 3 December it is the 4th in Kiritimati, the 2nd in Pago Pago).
  for (const c of [
    { what: "a Pago Pago computer, the project set to Pacific/Kiritimati", at: "2026-12-03T10:30:00.000Z", tz: "Pacific/Pago_Pago", zone: "Pacific/Kiritimati", stamp: "2026-12-03 1030 UTC" },
    { what: "a Kiritimati computer, the project set to Pacific/Pago_Pago", at: "2026-12-03T10:30:00.000Z", tz: "Pacific/Kiritimati", zone: "Pacific/Pago_Pago", stamp: "2026-12-03 1030 UTC" },
    { what: "a Chicago computer at 20:00 on 3 December", at: "2026-12-04T02:00:00.000Z", tz: "America/Chicago", zone: null, stamp: "2026-12-04 0200 UTC" },
  ]) {
    it(`FR-807: ${c.what} labels an edited post's snapshot "platform-metadata ${c.stamp}"`, async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(c.at) });
      onTestFinished(() => void vi.useRealTimers());
      const r = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", tz: c.tz, index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
      const cap = createLinkCapture({ repo: r, worker: new WorkerClient({ repo: r, worker, index: { db: handle.db }, pollMs: 5 }), index: handle, sleep: async () => {} });
      const { project: p } = await r.createProject({ name: "Zone", governanceYaml: GOV, encryption: { enabled: false } });
      if (c.zone) await setProjectTimeZone(r, p.id, c.zone);
      await cap.captureProfile(p.id, TT_PROFILE, { transcribe: false });
      const target = ttId(6);
      const prof = synthetic();
      await setProfile({ ...prof, items: prof.items.map((it) => (it.id === target ? { ...it, caption: "Evening dance at the old market (edited)\n#dance" } : it)) });
      expect(await cap.captureProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ edited: 1 });
      const sf = (await Promise.all(r.listSourceIds(p.id).map((id) => r.getSource(p.id, id)))).find((x) => x.source.identifiers.platformPostId === target)!;
      const metas = sf.assets.filter((a) => a.kind === "platform-metadata");
      expect(metas).toHaveLength(2);
      // The stored instant stays the UTC text it is.
      expect(metas[1]!.metadata?.capturedAt).toBe(c.at);
      expect(metas[1]!.path.slice(metas[1]!.path.lastIndexOf("/") + 1)).toMatch(new RegExp(` - platform-metadata ${c.stamp}\\.json$`, "u"));
    });
  }

  it("FR-807: a profile run takes its instants from the repository's clock: the start, the end, a post first seen gone and an edited post's snapshot", async () => {
    const A = "2026-12-04T02:00:00.000Z"; // the real clock is elsewhere, and no fake timers bring the two together
    const B = "2026-12-06T03:15:00.000Z";
    let now = new Date(A);
    const r = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", tz: "UTC", clock: () => now, index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
    const cap = createLinkCapture({ repo: r, worker: new WorkerClient({ repo: r, worker, index: { db: handle.db }, pollMs: 5 }), index: handle, sleep: async () => {} });
    const { project: p } = await r.createProject({ name: "Clock", governanceYaml: GOV, encryption: { enabled: false } });
    const dir = join(lib.root, p.folder, "profiles", "tiktok-fake.dancer");
    const json = async (path: string) => JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    const post = async (id: string) => (await Promise.all(r.listSourceIds(p.id).map((sid) => r.getSource(p.id, sid)))).find((x) => x.source.identifiers.platformPostId === id)!;

    // The first run, at A: its start and its end.
    const first = await cap.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(first).toMatchObject({ status: "completed", created: 12 });
    expect(await json(join(lib.root, p.folder, "imports", "batch-0001", "batch.json"))).toMatchObject({ startedAt: A, finishedAt: A });
    expect((await r.getSource(p.id, first.profileSourceId!)).source.provenance.capturedAt).toBe(A);
    expect(await json(join(dir, "profile.json"))).toMatchObject({ firstCapturedAt: A, lastCapturedAt: A });
    expect(await readdir(join(dir, "snapshots"))).toEqual(["profile-snapshot - modified 2026-12-04 0200.json"]);
    expect(await readdir(join(dir, "reports"))).toEqual(["capture - modified 2026-12-04 0200.md"]);
    const report = await readFile(join(dir, "reports", "capture - modified 2026-12-04 0200.md"), "utf8");
    expect(report).toContain(`- Started: ${A}\n`);
    expect(report).toContain(`- Finished: ${A}\n`);

    // The second run, at B: one post is gone, another's caption is edited.
    now = new Date(B);
    const prof = synthetic();
    const gone = ttId(8);
    const edited = ttId(6);
    await setProfile({ ...prof, items: prof.items.filter((it) => it.id !== gone).map((it) => (it.id === edited ? { ...it, caption: "Evening dance at the old market (edited)\n#dance" } : it)) });
    expect(await cap.captureProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ status: "completed", created: 0, newlyUnavailable: 1, edited: 1 });
    expect((await post(gone)).source.availability).toEqual({ status: "unavailable-on-platform", firstNoticedAt: B });
    const metas = (await post(edited)).assets.filter((a) => a.kind === "platform-metadata");
    expect(metas).toHaveLength(2);
    expect(metas[0]!.metadata?.capturedAt).toBe(A);
    expect(metas[1]!.metadata?.capturedAt).toBe(B);
    expect(metas[1]!.path.slice(metas[1]!.path.lastIndexOf("/") + 1)).toMatch(/ - platform-metadata 2026-12-06 0315 UTC\.json$/u);
    expect(await json(join(dir, "profile.json"))).toMatchObject({ firstCapturedAt: A, lastCapturedAt: B });
    expect(await json(join(lib.root, p.folder, "imports", "batch-0002", "batch.json"))).toMatchObject({ startedAt: B, finishedAt: B });
    expect((await readdir(join(dir, "snapshots"))).sort()).toEqual(["profile-snapshot - modified 2026-12-04 0200.json", "profile-snapshot - modified 2026-12-06 0315.json"]);
    expect((await readdir(join(dir, "reports"))).sort()).toEqual(["capture - modified 2026-12-04 0200.md", "capture - modified 2026-12-06 0315.md"]);
  });

  it("FR-807: each instant of a profile run is one reading of the repository's clock, so a file's name and the record beside it agree while the clock moves", async () => {
    // A clock that is a minute further at every reading: a second reading for a name or a field would show.
    let t = Date.parse("2026-12-04T02:00:00.000Z");
    const clock = () => {
      const d = new Date(t);
      t += 60_000;
      return d;
    };
    const r = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", tz: "UTC", clock, index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
    const cap = createLinkCapture({ repo: r, worker: new WorkerClient({ repo: r, worker, index: { db: handle.db }, pollMs: 5 }), index: handle, sleep: async () => {} });
    const { project: p } = await r.createProject({ name: "Moving clock", governanceYaml: GOV, encryption: { enabled: false } });
    const dir = join(lib.root, p.folder, "profiles", "tiktok-fake.dancer");
    const json = async (path: string) => JSON.parse(await readFile(path, "utf8")) as Record<string, string>;
    const minute = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 13)}${iso.slice(14, 16)}`;

    const first = await cap.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(first).toMatchObject({ status: "completed", created: 12 });
    const batch = await json(join(lib.root, p.folder, "imports", "batch-0001", "batch.json"));
    const started = batch.startedAt!;
    const finished = batch.finishedAt!;
    expect(Date.parse(finished)).toBeGreaterThan(Date.parse(started)); // the clock did move during the run
    // The start: one reading for the record, the profile source, the profile file and the snapshot's name.
    expect((await r.getSource(p.id, first.profileSourceId!)).source.provenance.capturedAt).toBe(started);
    expect(await readdir(join(dir, "snapshots"))).toEqual([`profile-snapshot - modified ${minute(started)}.json`]);
    // The end: one reading for the record, the profile file, the report's name and the report's line.
    expect(await json(join(dir, "profile.json"))).toMatchObject({ firstCapturedAt: started, lastCapturedAt: finished });
    expect(await readdir(join(dir, "reports"))).toEqual([`capture - modified ${minute(finished)}.md`]);
    const report = await readFile(join(dir, "reports", `capture - modified ${minute(finished)}.md`), "utf8");
    expect(report).toContain(`- Started: ${started}\n`);
    expect(report).toContain(`- Finished: ${finished}\n`);

    // An edited post's snapshot: one reading for the stored instant and the file's name.
    const prof = synthetic();
    const edited = ttId(6);
    await setProfile({ ...prof, items: prof.items.map((it) => (it.id === edited ? { ...it, caption: "Evening dance at the old market (edited)\n#dance" } : it)) });
    expect(await cap.captureProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ status: "completed", edited: 1 });
    const sf = (await Promise.all(r.listSourceIds(p.id).map((sid) => r.getSource(p.id, sid)))).find((x) => x.source.identifiers.platformPostId === edited)!;
    const metas = sf.assets.filter((a) => a.kind === "platform-metadata");
    expect(metas).toHaveLength(2);
    const at = metas[1]!.metadata?.capturedAt as string;
    expect(metas[1]!.path.slice(metas[1]!.path.lastIndexOf("/") + 1).endsWith(` - platform-metadata ${minute(at)} UTC.json`)).toBe(true);
    const second = await json(join(lib.root, p.folder, "imports", "batch-0002", "batch.json"));
    expect(await json(join(dir, "profile.json"))).toMatchObject({ firstCapturedAt: started, lastCapturedAt: second.finishedAt });
    expect((await readdir(join(dir, "reports"))).sort()).toEqual([`capture - modified ${minute(finished)}.md`, `capture - modified ${minute(second.finishedAt!)}.md`]);
  });

  it("FR-106: a caption that looks edited but whose post cannot be fetched is counted as not checked, in the report and the audit", async () => {
    const p = await project();
    await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    const dir = join(lib.root, p.folder, "profiles", "tiktok-fake.dancer");
    const firstReports = (await walk(dir)).filter((f) => f.startsWith("reports/"));
    const target = ttId(6);
    const prof = synthetic();
    // The listing shows the edit; fetching the post itself is refused by the platform (429).
    await setProfile({ ...prof, rateLimitAfter: 0, items: prof.items.map((it) => (it.id === target ? { ...it, caption: "Evening dance at the old market (edited)\n#dance" } : it)) });
    process.env.FAKE_TOOL_MODE = "ratelimit";
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "completed", edited: 0, editsNotChecked: 1 });
    expect((await byPost(p.id, target)).assets.filter((a) => a.kind === "platform-metadata")).toHaveLength(1);

    const text = await readFile(join(dir, (await walk(dir)).find((f) => f.startsWith("reports/") && !firstReports.includes(f))!), "utf8");
    expect(text).toContain("- 1 possible edit could not be checked. Capture the profile again later to check it.\n");
    const runs = (await auditEvents(p.folder)).filter((e) => e.action === "capture.profile");
    expect(runs.at(-1)!.details).toMatchObject({ edited: 0, editsNotChecked: 1 });
  });

  it("R778 M2: a stored snapshot that cannot be read (not missing, not locked) leaves its possible edit not checked; the run goes on and completes", async () => {
    const p = await project();
    await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    const target = ttId(6);
    const stored = (await byPost(p.id, target)).assets.find((a) => a.kind === "platform-metadata")!;
    // Unreadable as a file (EISDIR here; a damaged sealed file, a permission or an evicted cloud file on a Mac).
    await rm(join(lib.root, stored.path));
    await mkdir(join(lib.root, stored.path));
    const prof = synthetic();
    await setProfile({ ...prof, items: prof.items.map((it) => (it.id === target ? { ...it, caption: "Evening dance at the old market (edited)\n#dance" } : it)) });
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "completed", edited: 0, editsNotChecked: 1 });
    expect((await byPost(p.id, target)).assets.filter((a) => a.kind === "platform-metadata")).toHaveLength(1);
  });

  // Task 63 item 3: the run's title edit is read, merged and written in one governed change, so an
  // edit made at the same time is kept (R26).
  it("a title edit made while a profile run records an edit is not lost: both land, each audited", async () => {
    const p = await project();
    await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    const target = ttId(6);
    const sid = (await byPost(p.id, target)).source.id;
    const prof = synthetic();
    await setProfile({ ...prof, items: prof.items.map((it) => (it.id === target ? { ...it, caption: "Evening dance at the old market (edited)\n#dance" } : it)) });
    const updatesOf = async () => (await auditEvents(p.folder)).filter((e) => e.entity?.type === "source" && e.entity.id === sid && e.action === "store");
    const before = (await updatesOf()).length;
    // The researcher adds a translated title while the run is between its read and its write.
    const add = repo.addOriginalAsset.bind(repo);
    vi.spyOn(repo, "addOriginalAsset").mockImplementation(async (...args) => {
      const cur = await repo.getSource(p.id, sid);
      await repo.updateSource(p.id, sid, { title: { variants: [...cur.source.title.variants, { lang: "de", kind: "translated", value: "Tanz Nummer 6" }] } });
      return add(...args);
    });
    expect((await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false })).edited).toBe(1);
    const values = (await byPost(p.id, target)).source.title.variants.map((v) => v.value);
    expect(values).toContain("Evening dance at the old market (edited)");
    expect(values).toContain("Tanz Nummer 6");
    // Two source updates (the researcher's and the run's), each its own governed change with its own audit entry.
    const updates = (await updatesOf()).slice(before).filter((e) => e.details?.["op"] === "source.update");
    expect(updates).toHaveLength(2);
    expect(new Set(updates.map((e) => e.details?.["txn"])).size).toBe(2);
  });

  it("a run ended while a post downloads (Task 63 fix round 2, I3): the post is not stored and the run stops there", async () => {
    const p = await project();
    let ended = false;
    const submit = client.submit.bind(client);
    vi.spyOn(client, "submit").mockImplementation(async (...args) => {
      const r = await submit(...args);
      if (String(args[1].input).includes("/video/")) ended = true;
      return r;
    });
    const err = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { cancelled: () => ended }).catch((e: unknown) => e);
    expect((err as Error).name).toBe("CaptureCancelledError");
    expect(await posts(p.id)).toHaveLength(0);
  });

  it("maxItems: 5 stops at 5 and never marks the rest unavailable; a later full run adds the rest", async () => {
    const p = await project();
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, maxItems: 5 });
    expect(r).toMatchObject({ status: "completed", created: 5, listComplete: false });
    expect(await posts(p.id)).toHaveLength(5);
    expect(worker.submitted[0]!.params).toMatchObject({ maxItems: 5 });
    const full = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(full).toMatchObject({ created: 7, newlyUnavailable: 0, listComplete: true });
    expect(await posts(p.id)).toHaveLength(12);
  });

  it("a partial enumeration (cut short by the platform) never marks posts unavailable", async () => {
    const p = await project();
    await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    process.env.FAKE_TOOL_MODE = "enumpartial";
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ listComplete: false, newlyUnavailable: 0, created: 0 });
    for (const sf of await posts(p.id)) expect(sf.source.availability.status).toBe("available");
    expect(waits).toEqual([60_000, 120_000, 240_000]);
    // cut short by an extractor error: the listed new posts are captured, nothing is marked unavailable
    waits.length = 0;
    const prof = synthetic();
    await setProfile({ ...prof, items: [item(13), ...prof.items], cutAfter: 3 });
    process.env.FAKE_TOOL_MODE = "enumbroken";
    const broken = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(broken).toMatchObject({ status: "completed", listComplete: false, created: 1, newlyUnavailable: 0 });
    expect(waits).toEqual([]);
    for (const sf of await posts(p.id)) expect(sf.source.availability.status).toBe("available");
    // date filters make the list partial too
    delete process.env.FAKE_TOOL_MODE;
    const since = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, since: "2026-01-10" });
    expect(since).toMatchObject({ listComplete: false, newlyUnavailable: 0 });
    // yt-dlp does not cut a list by date (FR-1006): the app does, by TikTok's own dates
    expect(worker.submitted.at(-1)!.params).not.toHaveProperty("dateAfter");
    for (const sf of await posts(p.id)) expect(sf.source.availability.status).toBe("available");
  });

  it("N7: a run ended during a rate-limit wait starts no more downloads", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "ratelimit";
    let ended = false;
    let submits = 0;
    let atEnd = -1;
    const submit = client.submit.bind(client);
    vi.spyOn(client, "submit").mockImplementation(async (...args) => {
      submits++;
      return submit(...args);
    });
    const c = createLinkCapture({ repo, worker: client, index: handle, sleep: async () => {
      ended = true; // the run is ended (a lock) while it waits
      atEnd = submits;
    } });
    const err = await c.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { cancelled: () => ended }).catch((e: unknown) => e);
    expect((err as Error).name).toBe("CaptureCancelledError");
    expect(atEnd).toBeGreaterThan(0);
    expect(submits).toBe(atEnd);
  });

  it("rate limited: waits 60, 120 and 240 s, then pauses; a re-run resumes without duplicates", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "ratelimit";
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(waits).toEqual([60_000, 120_000, 240_000]);
    expect(r).toMatchObject({ status: "paused-rate-limited", created: 3, failed: 0, newlyUnavailable: 0 });
    expect(r.reason).toMatch(/paused/);
    expect(await posts(p.id)).toHaveLength(3);

    delete process.env.FAKE_TOOL_MODE;
    waits.length = 0;
    const again = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(again).toMatchObject({ status: "completed", created: 9, duplicates: 0 });
    expect(waits).toEqual([]);
    const ids = (await posts(p.id)).map((sf) => sf.source.identifiers.platformPostId);
    expect(ids).toHaveLength(12);
    expect(new Set(ids).size).toBe(12);
    // the items stored before the pause were not downloaded again
    const items = worker.submitted.filter((j) => j.type === "capture.download" && !j.params.flatList);
    const first3 = synthetic().items.slice(0, 3).map((it) => it.id);
    for (const id of first3) expect(items.filter((j) => j.input.includes(id))).toHaveLength(1);
  });

  it("FR-1025: refused comments are waited for as before, never stored in part", async () => {
    const p = await project(COMMENTS_GOV);
    const url = "https://www.youtube.com/@amatest_fake";
    await setProfile({ ...synthetic("youtube"), handle: "amatest_fake", rateLimitAfter: 1 });
    process.env.FAKE_TOOL_MODE = "ratelimit-comments";
    const opts = { transcribe: false, includeComments: true, maxItems: 2 };
    expect(await capture.captureProfile(p.id, url, opts)).toMatchObject({ status: "paused-rate-limited", created: 1, failed: 0 });
    expect(waits).toEqual([60_000, 120_000, 240_000]);
    delete process.env.FAKE_TOOL_MODE;
    expect(await capture.captureProfile(p.id, url, opts)).toMatchObject({ status: "completed", created: 1 });
    for (const sf of await posts(p.id)) expect(sf.source.availability.status).toBe("available");
  });

  it("a rate-limited enumeration waits, then pauses without capturing anything", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "enumratelimit";
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(waits).toEqual([60_000, 120_000, 240_000]);
    expect(r).toMatchObject({ status: "paused-rate-limited", created: 0, listComplete: false });
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("includeComments in a project that does not allow identifiable storage: PolicyDeniedError before any download", async () => {
    const p = await project(NO_IDENTIFIABLE_GOV);
    await expect(capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, includeComments: true, legalBasis: "consent" })).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(worker.submitted).toEqual([]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    const denies = (await auditEvents(p.folder)).filter((e) => e.decision?.result === "deny");
    expect(denies.map((e) => e.action)).toEqual(["store"]);
    // without comments the same project captures
    expect((await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, maxItems: 1 })).created).toBe(1);
  });

  it("includeComments: comments are a separate, stripped platform-comments original; the posts are identifiable", async () => {
    // a YouTube channel: TikTok gives no comments (FR-1129)
    await setProfile({ ...synthetic("youtube"), items: synthetic("youtube").items.map((it) => ({ ...it, id: `aoProf${it.id.slice(-5)}` })) });
    const p = await project(COMMENTS_GOV);
    const r = await capture.captureProfile(p.id, "https://www.youtube.com/@fake.dancer", { transcribe: false, includeComments: true, maxItems: 2 });
    expect(r.created).toBe(2);
    for (const j of worker.submitted.filter((x) => x.type === "capture.download" && !x.params.flatList)) expect(j.params.includeComments).toBe(true);
    expect(worker.submitted[0]!.params.includeComments).toBeUndefined();
    for (const sf of await posts(p.id)) {
      const c = sf.assets.filter((a) => a.kind === "platform-comments");
      expect(c).toHaveLength(1);
      expect(c[0]!.role).toBe("original");
      expect(c[0]!.commentsSearchable).toBe(true);
      expect(search(handle.db, { text: "Lovely" }).items).toContainEqual(expect.objectContaining({ id: sf.source.id, matchedIn: "comment" }));
      const text = await readFile(join(lib.root, c[0]!.path), "utf8");
      expect(JSON.parse(text)).toHaveLength(2);
      expect(text).toContain("Lovely!");
      expect(text).not.toMatch(/SECRET|x-expires|signature/);
      expect(text).toContain("https://p16.example/a.jpg\"");
      const meta = await readFile(join(lib.root, sf.assets.find((a) => a.kind === "platform-metadata")!.path), "utf8");
      expect(meta).not.toContain("Lovely!");
      expect(sf.source.provenance.identifiable).toBe(true);
      expect(sf.source.provenance.legal.basis).toBe("consent (Art. 6(1)(a))");
    }
  });

  it("an encrypted, pseudonymized project: P-code folder and collection, encrypted profile files, no handle in the clear", async () => {
    const p = await project(PSEUDO_GOV, true);
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "completed", created: 12 });
    const profilesDir = join(lib.root, p.folder, "profiles");
    expect(await readdir(profilesDir)).toEqual(["tiktok-P-001"]);
    const dir = join(profilesDir, "tiktok-P-001");
    const files = await walk(dir);
    expect(files.every((f) => f.endsWith(".enc"))).toBe(true);
    expect(files).toContain("profile.json.enc");
    expect(files).toContain("archive.txt.enc");
    for (const f of [...files.map((x) => join(dir, x)), ...(await walk(join(lib.root, p.folder, "imports"))).map((x) => join(lib.root, p.folder, "imports", x))]) {
      const raw = await readFile(f);
      for (const s of ["fake.dancer", "Fake Dancer", ttId(1), "Synthetic test profile"]) expect([f, s, raw.includes(Buffer.from(s))]).toEqual([f, s, false]);
    }
    const record = JSON.parse(await readMaybeEncrypted(join(dir, "profile.json.enc"))) as { knownPostIds: string[]; handle: string };
    expect(record.knownPostIds).toHaveLength(12);
    expect(record.handle).toBe("@fake.dancer");
    const report = await readMaybeEncrypted(join(dir, files.find((f) => f.startsWith("reports/"))!));
    expect(report).toContain("P-001");
    expect(report).not.toContain("fake.dancer");
    const batch = JSON.parse(await readMaybeEncrypted(join(lib.root, p.folder, "imports", "batch-0001", "batch.json.enc"))) as { source: { location: string } };
    expect(batch.source.location).toBe("profiles/tiktok-P-001");
    const prof = await repo.getSource(p.id, r.profileSourceId!);
    expect(prof.source.folder).toContain("P-001");
    // a second run finds the same folder
    const again = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(again).toMatchObject({ created: 0, profileSourceId: r.profileSourceId });
    expect(await readdir(profilesDir)).toEqual(["tiktok-P-001"]);
  });

  describe("R437 (b): the profile is filed under the code of exactly the creator its source carries (C1 of the FR-A10 fourth review)", () => {
    /** A source by one creator, as a downloader capture with a legal basis (what PSEUDO_GOV allows). */
    const sourceBy = (projectId: string, creator: SourceDraft["creators"][number]) =>
      repo.createSource(
        projectId,
        {
          projectIds: [],
          type: "interview",
          title: { variants: [{ lang: "es", kind: "original", value: "Entrevista" }] },
          creators: [creator],
          identifiers: {},
          caseAttributes: {},
          availability: { status: "available" },
          collectionIds: [],
          tagIds: [],
          participantIds: [],
        },
        [],
        {
          provenance: {
            captureMethod: "downloader",
            capturedAt: new Date().toISOString(),
            tool: { name: "test", version: "1" },
            fileHashes: {},
            legal: { status: "consented", basis: "consent" },
            identifiable: true,
          },
        },
      );
    const codeOfProfileSource = async (projectId: string, sourceId: string) => {
      const prof = await repo.getSource(projectId, sourceId);
      const fw = await repo.getFieldwork(projectId);
      return prof.source.participantIds.map((id) => fw.participants.find((x) => x.id === id)!.code);
    };

    it("a participant named like the handle without its '@' is another person: the profile gets its own source's new code", async () => {
      const p = await project(PSEUDO_GOV, true);
      const first = await sourceBy(p.id, { role: "interviewee", literal: "fake.dancer" });
      const fw0 = await repo.getFieldwork(p.id);
      expect(first.source.participantIds.map((id) => fw0.participants.find((x) => x.id === id)!.code)).toEqual(["P-001"]);
      const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
      expect(r.status).toBe("completed");
      expect(await codeOfProfileSource(p.id, r.profileSourceId!)).toEqual(["P-002"]);
      expect(await readdir(join(lib.root, p.folder, "profiles"))).toEqual(["tiktok-P-002"]);
    });

    it("a profile whose handle is already a participant's recorded handle finds that participant", async () => {
      const p = await project(PSEUDO_GOV, true);
      await sourceBy(p.id, { role: "uploader", handle: "@fake.dancer" });
      const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
      expect(r.status).toBe("completed");
      expect(await codeOfProfileSource(p.id, r.profileSourceId!)).toEqual(["P-001"]);
      expect(await readdir(join(lib.root, p.folder, "profiles"))).toEqual(["tiktok-P-001"]);
      expect((await repo.getFieldwork(p.id)).participants).toHaveLength(1);
    });

    it("R438: the posts (handle without '@') and the profile's own source (with '@') are ONE participant; folder, collection, citation agree", async () => {
      const p = await project(PSEUDO_GOV, true);
      const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
      expect(r.status).toBe("completed");
      const fw = await repo.getFieldwork(p.id);
      expect(fw.participants.map((x) => x.code)).toEqual(["P-001"]);
      expect(await codeOfProfileSource(p.id, r.profileSourceId!)).toEqual(["P-001"]);
      expect(await readdir(join(lib.root, p.folder, "profiles"))).toEqual(["tiktok-P-001"]);
      const post = await byPost(p.id, ttId(1));
      expect(post.source.creators[0]!.handle).toBe("fake.dancer");
      expect(post.source.participantIds).toEqual([fw.participants[0]!.id]);
      expect(post.source.folder).toContain("P-001");
      expect(post.source.folder.toLowerCase()).not.toContain("fake");
      // The citation, with the project's pseudonym map as stored (this project withholds identifiable exports).
      const stored = JSON.parse(await readMaybeEncrypted(join(lib.root, p.folder, "keys", "pseudonyms.json.enc"))) as { map: Record<string, string> };
      expect(stored.map).toEqual({ "@fake.dancer": "P-001" });
      const item = toCslItem(post, { citationLanguage: "en", translatedTitles: "off", script: "original", pseudonyms: new Map(Object.entries(stored.map)) });
      expect(item.author).toEqual([{ literal: "P-001" }]);
    });
  });

  it("R42b: governance changed during the run → POLICY_CHANGED, nothing more stored, one deny audited", async () => {
    const p = await project();
    let n = 0;
    const w2 = await startToolWorker({
      beforeCapture: async () => {
        if (++n === 3) await writeFile(join(lib.root, p.folder, "governance.yaml"), GOV.replace("[downloader]", "[manual_upload]"));
      },
    });
    closers.push(() => w2.close());
    const c2 = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w2, pollMs: 5 }), index: handle, sleep: async () => {} });
    const r = await c2.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "failed", errorCode: "POLICY_CHANGED", created: 1, reason: "This project's rules changed during the capture. Posts saved before the change are kept; nothing else was saved." });
    expect(await posts(p.id)).toHaveLength(1);
    expect(w2.submitted).toHaveLength(3);
    const caps = (await auditEvents(p.folder)).filter((e) => e.action === "capture");
    expect(caps.map((e) => e.decision?.result)).toEqual(["allow", "deny"]);
  });

  it("asks for the cookie acknowledgement and the legal basis before anything else", async () => {
    const p = await project();
    await expect(capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, cookiesFromBrowser: "firefox" })).rejects.toBeInstanceOf(AcknowledgementRequiredError);
    const q = await project(PSEUDO_GOV.replace(/ {2}defaultLegalBasis:\n.*\n/, ""), true);
    const r = await capture.captureProfile(q.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "failed", errorCode: "LEGAL_BASIS_REQUIRED", created: 0 });
    expect(worker.submitted).toEqual([]);
    expect(repo.listSourceIds(q.id)).toEqual([]);
  });

  it("a profile and its posts are recorded as signed in only when the browser's sign-in was used (FR-1032)", async () => {
    const prof = synthetic("instagram");
    prof.items = prof.items.slice(0, 1);
    await setProfile(prof);
    for (const [none, access] of [["", "signed-in-session"], ["1", "public"]] as const) {
      if (none) process.env.FAKE_NO_SIGN_IN = none;
      const p = await project();
      await repo.acknowledge(p.id, "cookies");
      const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false, cookiesFromBrowser: "firefox" });
      expect(r).toMatchObject({ status: "completed", created: 1 });
      const of = await Promise.all(repo.listSourceIds(p.id).map(async (id) => (await repo.getSource(p.id, id)).source.provenance.access));
      expect(of).toEqual([access, access]);
    }
  });

  it("an Instagram profile is enumerated and captured with gallery-dl", async () => {
    await setProfile(synthetic("instagram"));
    const p = await project();
    const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "completed", created: 12, listComplete: true });
    expect(worker.submitted[0]!.params).toMatchObject({ tool: "gallery-dl", flatList: true, metadataOnly: true });
    const prof = await repo.getSource(p.id, r.profileSourceId!);
    expect(prof.source.title.variants[0]!.value).toBe("Fake Photographer");
    const record = JSON.parse(await readFile(join(lib.root, p.folder, "profiles", "fake_photographer".replace(/^/, "instagram-"), "profile.json"), "utf8")) as { knownPostIds: string[] };
    expect(record.knownPostIds).toHaveLength(12);
    expect((await posts(p.id)).every((sf) => sf.source.identifiers.platform === "instagram")).toBe(true);
  });

  it("FR-1035: listing an Instagram profile does not wait before each picture, none of which is downloaded; saving the posts does", async () => {
    const waitsFile = join(tmp, "waits.jsonl");
    process.env.FAKE_WAITS_FILE = waitsFile;
    onTestFinished(() => void delete process.env.FAKE_WAITS_FILE);
    const prof = synthetic("instagram");
    await setProfile({ ...prof, items: prof.items.slice(0, 2).map((it) => ({ ...it, count: 3 })) });
    const p = await project();
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ created: 2, listComplete: true });
    const runs = (await readFile(waitsFile, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { url: string; waits: number });
    expect(runs.map((r) => [new URL(r.url).pathname, r.waits])).toEqual([["/fake_photographer/", 0], [`/p/${igId(12)}/`, 3], [`/p/${igId(11)}/`, 3]]);
  });

  it("FR-1033: a later capture of an Instagram profile holds what the profile says then and notices a removed post; the tool keeps no file about the person", async () => {
    const before = synthetic("instagram");
    await setProfile(before);
    const p = await project();
    await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
    // The owner changes name, text, link and counts, and deletes one post.
    const gone = before.items[4]!;
    await setProfile({ ...before, displayName: "New Name", bio: "Moved to another town.", links: ["https://example.org/new"], followers: 5000, following: 700, items: before.items.filter((it) => it !== gone) });
    const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "completed", listComplete: true, created: 0, newlyUnavailable: 1 });
    expect((await byPost(p.id, gone.id)).source.availability.status).toBe("unavailable-on-platform");
    const copies = (await repo.getSource(p.id, r.profileSourceId!)).assets.filter((a) => a.kind === "profile-snapshot").sort((a, b) => a.metadata!.capturedAt!.localeCompare(b.metadata!.capturedAt!));
    expect(copies).toHaveLength(2);
    const [one, two] = await Promise.all(copies.map(async (a) => JSON.parse(await readFile(join(lib.root, a.path), "utf8")) as Record<string, unknown>));
    expect(one).toMatchObject({ displayName: "Fake Photographer", followers: 1200, following: 34, posts: 12 });
    expect(two).toMatchObject({ displayName: "New Name", bio: "Moved to another town.", links: ["https://example.org/new"], followers: 5000, following: 700, posts: 11 });
    expect(await walk(join(tmp, "cache"))).toEqual([]);
  });

  it.each([
    { what: "that hides places and is not encrypted", gov: GOV, encrypted: false, placeKept: false },
    { what: "that hides places and is encrypted", gov: GOV.replace("optional", "required"), encrypted: true, placeKept: true },
    { what: "that keeps places", gov: `${GOV}sharing:\n  locationMetadata: keep\n`, encrypted: false, placeKept: true },
  ])("FR-1034: the new details of an edited Instagram post hold its place only in a project where it was stored before ($what); what is said of the signed-in person is stored nowhere", async ({ gov, encrypted, placeKept }) => {
    const prof = synthetic("instagram");
    const items = prof.items.map((it, i) => (i === 3 ? { ...it, place: "Harbour Test Hall" } : it));
    await setProfile({ ...prof, items });
    const p = await project(gov, encrypted);
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ created: 12 });
    await setProfile({ ...prof, items: items.map((it, i) => (i === 3 ? { ...it, caption: "Another text for the same picture" } : it)) });
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ created: 0, edited: 1 });
    const sf = await byPost(p.id, items[3]!.id);
    const metas = sf.assets.filter((a) => a.kind === "platform-metadata");
    expect(metas).toHaveLength(2);
    // Sealed with its place, the new details are stored by the decision a photo with a place gets, as the first ones were.
    const placed = (await auditEvents(p.folder)).filter((e) => e.action === "store" && e.decision?.conditions?.some((c) => (c as { type?: string }).type === "location"));
    expect(placed).toHaveLength(encrypted ? 2 : 0);
    const texts = await Promise.all(metas.map((a) => readMaybeEncrypted(join(lib.root, a.path))));
    expect(texts[1]).toContain("Another text for the same picture");
    for (const t of [...texts, JSON.stringify(sf.source.provenance.platformSnapshot)]) {
      expect(t.includes("Harbour Test Hall") && t.includes("harbour-test-hall") && t.includes("900000000000099")).toBe(placeKept);
      expect(t).not.toMatch(/"liked"|friendship_status|count_saved|count_mutual/);
    }
    if (placeKept) return;
    const holding: string[] = [];
    for (const f of await walk(lib.root)) if (/Harbour Test Hall|harbour-test-hall|900000000000099/.test(await readFile(join(lib.root, f), "utf8"))) holding.push(f);
    expect(holding).toEqual([]);
  });

  it("FR-1036: the new details of an edited Instagram post of several pictures are those of its first picture, whatever the files are called", async () => {
    const prof = synthetic("instagram");
    const items = prof.items.slice(0, 3).map((it) => ({ ...it, count: 3 }));
    await setProfile({ ...prof, items });
    const p = await project();
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ created: 3 });
    await setProfile({ ...prof, items: items.map((it, i) => (i === 1 ? { ...it, caption: "Another text for the same pictures" } : it)) });
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ created: 0, edited: 1 });
    const metas = (await byPost(p.id, items[1]!.id)).assets.filter((a) => a.kind === "platform-metadata");
    const kept = await Promise.all(metas.map(async (a) => JSON.parse(await readFile(join(lib.root, a.path), "utf8")) as { num: number; description: string }));
    expect(kept.map((d) => [d.num, d.description]).sort()).toEqual([[1, "Another text for the same pictures"], [1, items[1]!.caption]].sort());
  });

  it("a YouTube channel: chosen content types list each tab once, posts are not repeated", async () => {
    await setProfile({ ...synthetic("youtube"), handle: "amatest_fake", displayName: "Ama Test Channel", items: synthetic("youtube").items.map((it) => ({ ...it, id: `aoProf${it.id.slice(-6)}` })) });
    const p = await project();
    const r = await capture.captureProfile(p.id, "https://www.youtube.com/@amatest_fake/videos?si=x", { transcribe: false, contentTypes: ["videos", "shorts"] });
    expect(r).toMatchObject({ status: "completed", created: 12, listComplete: true });
    expect(worker.submitted.filter((j) => j.params.flatList).map((j) => j.input)).toEqual([
      "https://www.youtube.com/@amatest_fake/videos",
      "https://www.youtube.com/@amatest_fake/shorts",
    ]);
    const prof = await repo.getSource(p.id, r.profileSourceId!);
    expect(prof.source.creators).toEqual([{ literal: "Ama Test Channel", role: "channel", handle: "@amatest_fake" }]);
    expect(await readdir(join(lib.root, p.folder, "profiles"))).toEqual(["youtube-amatest_fake"]);
    expect((await posts(p.id)).every((sf) => sf.source.type === "video" && sf.source.identifiers.url!.startsWith("https://www.youtube.com/watch?v=aoProf"))).toBe(true);
  });

  it("a post already captured on its own is a duplicate: counted, tracked, not re-downloaded, not part of the batch", async () => {
    const p = await project();
    const single = await capture.captureUrl(p.id, `https://www.tiktok.com/@fake.dancer/video/${ttId(3)}`, { transcribe: false });
    expect(single.status).toBe("created");
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ created: 11, duplicates: 1 });
    expect(r.items.find((o) => o.status === "duplicate")).toMatchObject({ sourceId: single.sourceId });
    expect(worker.submitted.filter((j) => j.input.includes(ttId(3)))).toHaveLength(1);
    const sf = await repo.getSource(p.id, single.sourceId!);
    expect(sf.source.provenance.importBatchId).toBeUndefined();
    const batch = JSON.parse(await readFile(join(lib.root, p.folder, "imports", "batch-0001", "batch.json"), "utf8")) as { createdSourceIds: string[] };
    expect(batch.createdSourceIds).not.toContain(single.sourceId);
    const record = JSON.parse(await readFile(join(lib.root, p.folder, "profiles", "tiktok-fake.dancer", "profile.json"), "utf8")) as { knownPostIds: string[] };
    expect(record.knownPostIds).toContain(ttId(3));
  });

  it("captureUrl hands a profile link to the profile capture", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, TT_PROFILE, { transcribe: false });
    expect(out).toMatchObject({ url: TT_PROFILE, status: "created" });
    expect((await repo.getSource(p.id, out.sourceId!)).source.caseAttributes.genre).toBe("profile");
    expect(await posts(p.id)).toHaveLength(12);
  });

  it("FR-665: a profile whose address held a secret the app does not keep: its listing's failure says so; succeeding, nothing is said", async () => {
    const p = await project();
    const SECRET = "SeCrEtVaLuE0123456789abcdefXYZ";
    const held = `https://www.tiktok.com/@fake.dancer?access_token=${SECRET}`;
    const LOGIN = plainReason("LOGIN_REQUIRED");
    process.env.FAKE_TOOL_MODE = "login";
    expect(await capture.captureProfile(p.id, held, { transcribe: false })).toMatchObject({ status: "failed", errorCode: "LOGIN_REQUIRED", heldSecret: true, reason: `${LOGIN} ${HELD_SECRET_NOTE}` });
    // Asked through a link: the outcome says it too, once.
    expect(await capture.captureUrl(p.id, held, { transcribe: false })).toMatchObject({ status: "failed", errorCode: "LOGIN_REQUIRED", heldSecret: true, reason: `${LOGIN} ${HELD_SECRET_NOTE}` });
    // A download run hands the cleaned address and the one boolean.
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, heldSecret: true })).toMatchObject({ heldSecret: true, reason: `${LOGIN} ${HELD_SECRET_NOTE}` });
    const plain = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(plain).toMatchObject({ status: "failed", reason: LOGIN });
    expect(plain).not.toHaveProperty("heldSecret");
    delete process.env.FAKE_TOOL_MODE;
    const ok = await capture.captureProfile(p.id, held, { transcribe: false });
    expect(ok.status).toBe("completed");
    expect(ok).not.toHaveProperty("heldSecret");
    expect(JSON.stringify(ok)).not.toContain(HELD_SECRET_NOTE);
    for (const e of await readdir(lib.root, { recursive: true, withFileTypes: true })) {
      if (e.isFile()) expect((await readFile(join(e.parentPath, e.name), "latin1")).includes(SECRET), e.name).toBe(false);
    }
  });

  it("rejects invalid options before anything is downloaded", async () => {
    const p = await project();
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, since: "2026-02-30" })).toMatchObject({ status: "failed", errorCode: "INVALID_OPTIONS" });
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, maxItems: 0 })).toMatchObject({ status: "failed", errorCode: "INVALID_OPTIONS" });
    expect(worker.submitted).toEqual([]);
  });
});

describe("undoing a profile run that was stopped (FR-1190)", { timeout: 120_000 }, () => {
  afterEach(() => {
    onClock = () => {};
    seams.crashAt = undefined;
  });

  /** Cuts the undo at the first change that begins once `left` sources stand, then opens the library again. */
  async function cutAt(projectId: string, batchId: string, left: number): Promise<void> {
    onClock = () => {
      if (repo.listSourceIds(projectId).length === left && !readdirSync(join(lib.root, ".tmp")).some((f) => f.startsWith("txn-"))) seams.crashAt = "before-changes";
    };
    await expect(undoBatch(repo, projectId, batchId)).rejects.toBeInstanceOf(SimulatedCrash);
    onClock = () => {};
    seams.crashAt = undefined;
    repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", tz: "UTC", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
    client = new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 });
    capture = createLinkCapture({ repo, worker: client, index: handle, sleep: async (ms) => void waits.push(ms) });
    expect(repo.listSourceIds(projectId)).toHaveLength(left);
  }
  const small = () => ({ ...synthetic(), items: [item(4), item(3), item(2), item(1)] });
  /** The posts the profile knows, by profile.json (both lists, which agree) and archive.txt. */
  async function known(folder: string, encrypted = false): Promise<string[]> {
    const dir = join(lib.root, folder, "profiles");
    const [name] = await readdir(dir);
    const end = encrypted ? ".enc" : "";
    const rec = JSON.parse(await readMaybeEncrypted(join(dir, name!, `profile.json${end}`))) as { knownPostIds: string[]; knownPosts: Record<string, unknown> };
    const archive = (await readMaybeEncrypted(join(dir, name!, `archive.txt${end}`))).split("\n").filter(Boolean).map((l) => l.split(" ")[1]!).sort();
    expect(rec.knownPostIds.slice().sort()).toEqual(archive);
    expect(Object.keys(rec.knownPosts).sort()).toEqual(archive);
    return archive;
  }

  // Five sources: the profile's own and four posts. One of them deleted, all of them but one, all of them.
  it.each([4, 1, 0])("stopped when %i sources were left, and repeated: the next run saves every post again", async (left) => {
    await setProfile(small());
    const p = await project();
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r.created).toBe(4);
    await cutAt(p.id, r.batchId!, left);
    await undoBatch(repo, p.id, r.batchId!);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await known(p.folder)).toEqual([]);
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ created: 4, duplicates: 0 });
  });

  it("the same in an encrypted project", async () => {
    await setProfile(small());
    const p = await project(GOV, true);
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    await cutAt(p.id, r.batchId!, 1);
    await undoBatch(repo, p.id, r.batchId!);
    expect(await known(p.folder, true)).toEqual([]);
  });

  it.each([
    ["open, torn", false, (whole: Buffer) => whole.subarray(0, 200)],
    ["open, with something else in it", false, () => Buffer.from('{"knownPostIds":7}')],
    ["encrypted, torn", true, (whole: Buffer) => whole.subarray(0, 60)],
  ] as const)("a damaged profile record stays as it is and does not keep the run from being undone (%s)", async (_name, encrypted, damage) => {
    await setProfile(small());
    const p = await project(GOV, encrypted);
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    const dir = join(lib.root, p.folder, "profiles");
    const end = encrypted ? ".enc" : "";
    const f = join(dir, (await readdir(dir))[0]!, `profile.json${end}`);
    const damaged = Buffer.from(damage(await readFile(f)));
    await writeFile(f, damaged);
    await undoBatch(repo, p.id, r.batchId!);
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect((await readFile(f)).equals(damaged)).toBe(true);
    expect((await readMaybeEncrypted(join(dir, (await readdir(dir))[0]!, `archive.txt${end}`))).trim()).toBe("");
  });

  it("stopped and not repeated: a post that still stands is found again as already there, and none is lost", async () => {
    await setProfile(small());
    const p = await project();
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    await cutAt(p.id, r.batchId!, 2);
    const standing = (await posts(p.id)).length;
    const again = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(again).toMatchObject({ created: 4 - standing, duplicates: standing, failed: 0 });
    expect(await posts(p.id)).toHaveLength(4);
    expect(await known(p.folder)).toHaveLength(4);
  });

  it("a post whose source the person deleted stays known, and so does one that another run saved", async () => {
    await setProfile({ ...small(), items: [item(2), item(1)] });
    const p = await project();
    await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    await setProfile(small());
    const second = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(second.created).toBe(2);
    await repo.deleteSource(p.id, (await byPost(p.id, ttId(4))).source.id);
    await cutAt(p.id, second.batchId!, 3); // all of the second run's are gone
    expect(await known(p.folder)).toEqual([ttId(1), ttId(2), ttId(4)]);
    await undoBatch(repo, p.id, second.batchId!);
    expect(await known(p.folder)).toEqual([ttId(1), ttId(2), ttId(4)]);
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ created: 1, duplicates: 0 });
  });
});

describe("captureProfile fix round 1 (R43)", { timeout: 120_000 }, () => {
  const recordOf = async (folder: string, dir: string) =>
    JSON.parse(await readFile(join(lib.root, folder, "profiles", dir, "profile.json"), "utf8")) as {
      knownPostIds: string[];
      knownPosts: Record<string, { listing: string; previousAvailability?: unknown }>;
    };

  it("FR-1035: the maximum number of items counts posts, not their pictures, and only those within the dates; each is saved with all its pictures", async () => {
    const prof = synthetic("instagram");
    await setProfile({ ...prof, items: prof.items.map((it) => ({ ...it, count: 3 })) });
    const saved = async (projectId: string) =>
      (await posts(projectId)).map((sf) => [sf.source.identifiers.platformPostId, sf.assets.filter((a) => a.kind === "image").length]).sort((a, b) => String(b[0]).localeCompare(String(a[0])));
    const p = await project();
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false, maxItems: 5 })).toMatchObject({ status: "completed", created: 5 });
    expect(await saved(p.id)).toEqual(prof.items.slice(0, 5).map((it) => [it.id, 3]));
    // Posts 3 to 8 are of these days: the newest four of them.
    const q = await project();
    const dates = { since: "2026-01-05", until: "2026-01-10" };
    expect(await capture.captureProfile(q.id, IG_PROFILE, { transcribe: false, ...dates, maxItems: 4 })).toMatchObject({ status: "completed", created: 4 });
    expect(await saved(q.id)).toEqual([8, 7, 6, 5].map((n) => [igId(n), 3]));
    expect((await capture.listProfile(q.id, IG_PROFILE, { transcribe: false, ...dates })).entries.map((e) => [e.id, e.known]).sort()).toEqual([3, 4, 5, 6, 7, 8].map((n) => [igId(n), n > 4]));
  });

  it("FR-1035: with dates a list is read no further than its first post that is too old; an old pinned one at its head does not end it", async () => {
    const waitsFile = join(tmp, "waits.jsonl");
    process.env.FAKE_WAITS_FILE = waitsFile;
    onTestFinished(() => void delete process.env.FAKE_WAITS_FILE);
    const prof = synthetic("instagram");
    // The oldest post is pinned: listed first. Posts 12 to 9 are of these days, 8 is the first that is too old.
    await setProfile({ ...prof, items: prof.items.map((it, i) => (i === 11 ? { ...it, pinned: true } : it)) });
    const p = await project();
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false, since: "2026-01-11" })).toMatchObject({ status: "completed", created: 4, listComplete: false });
    expect((await posts(p.id)).map((sf) => sf.source.identifiers.platformPostId).sort()).toEqual([9, 10, 11, 12].map(igId));
    const list = JSON.parse((await readFile(waitsFile, "utf8")).split("\n")[0]!) as { url: string; read: number };
    expect([new URL(list.url).pathname, list.read]).toEqual(["/fake_photographer/", 6]);
  });

  it("C1: Instagram carousels with maxItems never mark posts removed", async () => {
    const prof = synthetic("instagram");
    await setProfile({ ...prof, items: prof.items.map((it) => ({ ...it, count: 3 })) });
    const p = await project();
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ created: 12, listComplete: true });
    const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false, maxItems: 5 });
    expect(r).toMatchObject({ listComplete: false, newlyUnavailable: 0 });
    for (const sf of await posts(p.id)) expect(sf.source.availability.status).toBe("available");
  });

  it("C1: a list shorter than the platform's own post count (no error) never marks posts removed", async () => {
    const p = await project();
    await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    process.env.FAKE_TOOL_MODE = "enumshort";
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "completed", listComplete: false, newlyUnavailable: 0 });
    for (const sf of await posts(p.id)) expect(sf.source.availability.status).toBe("available");
  });

  it("I1: a default run after a reels run does not flag the reels; posts are still checked", async () => {
    const prof = synthetic("instagram");
    const items = prof.items.map((it, i) => (i < 4 ? { ...it, listing: "reels" } : it));
    await setProfile({ ...prof, items });
    const p = await project();
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false, contentTypes: ["reels"] })).toMatchObject({ created: 4 });
    expect(worker.submitted[0]!.input).toBe("https://www.instagram.com/fake_photographer/reels/");
    const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ created: 8, newlyUnavailable: 0, listComplete: true });
    for (const sf of await posts(p.id)) expect(sf.source.availability.status).toBe("available");
    const rec = await recordOf(p.folder, "instagram-fake_photographer");
    expect(rec.knownPosts[items[0]!.id]).toMatchObject({ listing: "reels" });
    expect(rec.knownPosts[items[5]!.id]).toMatchObject({ listing: "posts" });
    // one post gone from the grid: flagged; the reels are not
    const gone = items[6]!;
    await setProfile({ ...prof, items: items.filter((it) => it !== gone) });
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ newlyUnavailable: 1 });
    expect((await byPost(p.id, gone.id)).source.availability.status).toBe("unavailable-on-platform");
    expect((await byPost(p.id, items[0]!.id)).source.availability.status).toBe("available");
  });

  describe("FR-1035: a list proves that a post is gone only where it would have shown it", () => {
    const REELS = { transcribe: false, contentTypes: ["reels" as const] };
    const reels = () => synthetic("instagram").items.map((it) => ({ ...it, listing: "reels" }));
    const NOT_WHOLE = "The profile was not listed completely (cut short, or limited by date, type or number), so no post was marked as no longer available.";
    const lastReport = async (folder: string) => {
      const dir = join(lib.root, folder, "profiles", "instagram-fake_photographer", "reports");
      const texts = await Promise.all((await readdir(dir)).map((f) => readFile(join(dir, f), "utf8")));
      return texts.sort((a, b) => /Finished: (.*)/.exec(a)![1]!.localeCompare(/Finished: (.*)/.exec(b)![1]!)).at(-1)!;
    };
    const gone = async (projectId: string) =>
      (await posts(projectId)).filter((sf) => sf.source.availability.status === "unavailable-on-platform").map((sf) => sf.source.identifiers.platformPostId);

    it("reels, whose number Instagram does not say: one missing between listed ones is marked, the older ones beyond the end of a list that stopped early are left", async () => {
      const prof = synthetic("instagram");
      const items = reels();
      await setProfile({ ...prof, items });
      const p = await project();
      expect(await capture.captureProfile(p.id, IG_PROFILE, REELS)).toMatchObject({ created: 12, listComplete: true });
      // The second newest is deleted, and the list stops after eight: the three oldest are not shown.
      await setProfile({ ...prof, items: items.filter((it) => it !== items[1]), cutAfter: 8 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      const r = await capture.captureProfile(p.id, IG_PROFILE, REELS);
      expect(r).toMatchObject({ status: "completed", listComplete: false, newlyUnavailable: 1 });
      expect(await gone(p.id)).toEqual([items[1]!.id]);
      // One was marked, so the report does not say that none was.
      const text = await lastReport(p.folder);
      expect(text).toContain("(newly noticed): 1");
      expect(text).not.toContain("no post was marked");
      expect(text).toContain(plainReason("LIST_INCOMPLETE"));
      // The whole list again: nothing more is missing, and nothing had to be taken back.
      delete process.env.FAKE_TOOL_MODE;
      expect(await capture.captureProfile(p.id, IG_PROFILE, REELS)).toMatchObject({ listComplete: true, newlyUnavailable: 0, reappeared: 0 });
    });

    it("a list that stops early and misses nothing it would have shown marks nothing; an old pinned reel at its head is not taken for its end", async () => {
      const prof = synthetic("instagram");
      const [newest, ...rest] = reels();
      // The oldest one is pinned, and so listed first.
      const items = [newest!, ...rest.slice(0, -1), { ...rest.at(-1)!, pinned: true }];
      await setProfile({ ...prof, items });
      const p = await project();
      expect(await capture.captureProfile(p.id, IG_PROFILE, REELS)).toMatchObject({ created: 12, listComplete: true });
      await setProfile({ ...prof, items, cutAfter: 8 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      expect(await capture.captureProfile(p.id, IG_PROFILE, REELS)).toMatchObject({ status: "completed", listComplete: false, newlyUnavailable: 0 });
      expect(await gone(p.id)).toEqual([]);
      const text = await lastReport(p.folder);
      expect(text).toContain(NOT_WHOLE);
      expect(text).not.toContain("The whole profile was listed");
    });

    it("a missing reel of the same second as the last one listed, or of an unknown time, is left as it is", async () => {
      const prof = synthetic("instagram");
      const items = reels();
      items[8]!.timestamp = items[7]!.timestamp;
      await setProfile({ ...prof, items: items.map((it, i) => (i === 3 ? { ...it, timestamp: undefined } : it)) as Item[] });
      const p = await project();
      expect(await capture.captureProfile(p.id, IG_PROFILE, REELS)).toMatchObject({ created: 12, listComplete: true });
      // The list ends between the two of the same second; the one without a time is not in it.
      await setProfile({ ...prof, items: items.filter((_, i) => i !== 3), cutAfter: 7 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      expect(await capture.captureProfile(p.id, IG_PROFILE, REELS)).toMatchObject({ status: "completed", listComplete: false, newlyUnavailable: 0 });
      expect(await gone(p.id)).toEqual([]);
    });

    it("a private profile, or one whose list comes back empty, is never taken for a whole list", async () => {
      const prof = synthetic("instagram");
      for (const none of [{ private: true }, { items: [] }]) {
        await setProfile({ ...prof, ...none });
        const p = await project();
        const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
        expect(r).toMatchObject({ status: "completed", created: 0, listComplete: false });
        const text = await lastReport(p.folder);
        expect(text).toContain(NOT_WHOLE);
        expect(text).not.toContain("The whole profile was listed");
        expect(await capture.listProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ status: "listed", entries: [], listComplete: false });
      }
      // Known posts are left as they are when the profile has become private.
      await setProfile(prof);
      const p = await project();
      expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ created: 12, listComplete: true });
      await setProfile({ ...prof, private: true });
      expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ listComplete: false, newlyUnavailable: 0 });
      expect(await gone(p.id)).toEqual([]);
    });

    it("a list that ends at a reel Instagram does not give out is not plainly finished: the report says that the list was not whole, and nothing is marked", async () => {
      const prof = synthetic("instagram");
      await setProfile({ ...prof, items: reels(), cutAfter: 4 });
      process.env.FAKE_TOOL_MODE = "enumbroken";
      const p = await project();
      expect(await capture.captureProfile(p.id, IG_PROFILE, REELS)).toMatchObject({ status: "completed", created: 4, listComplete: false, errorCode: "LIST_INCOMPLETE" });
      const text = await lastReport(p.folder);
      expect(text).toContain("- Result: The platform's list came back incomplete, so some videos could not be looked for.");
      expect(text).toContain(NOT_WHOLE);
      expect(text).not.toContain("- Result: Finished.");
    });

    it("a Resume tells a reel as gone only when one listed after it is still there; those beyond the end stay to do", async () => {
      const prof = synthetic("instagram");
      const items = reels();
      await setProfile({ ...prof, items: items.filter((it) => it !== items[2]), cutAfter: 8 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      const p = await project();
      const told: Array<[string, string, string | undefined]> = [];
      const ids = [items[2]!.id, items[5]!.id, items[10]!.id, items[11]!.id];
      const r = await capture.captureProfile(p.id, IG_PROFILE, { ...REELS, onlyIds: ids }, undefined, { hooks: { afterItem: async (e, out) => void told.push([e.id, out.status, out.errorCode]) } });
      expect(told).toEqual([
        [ids[1], "created", undefined],
        [ids[0], "failed", "NOT_FOUND_OR_REMOVED"],
      ]);
      expect(r).toMatchObject({ status: "completed", created: 1, failed: 1 });
    });

    /** A Resume of `ids`: what each was told. */
    const resumed = async (contentTypes: Array<"posts" | "reels" | "highlights">, ids: string[]) => {
      const p = await project();
      const told: Record<string, string> = {};
      const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false, contentTypes, onlyIds: ids }, undefined, { hooks: { afterItem: async (e, out) => void (told[e.id] = out.errorCode ?? out.status) } });
      expect(r.status).toBe("completed");
      return told;
    };
    const told = (ids: string[], what: string) => Object.fromEntries(ids.map((id) => [id, what]));
    const HIGHLIGHT = { id: "17900000000000031", title: "Market days", pictures: [{ id: "3100000000000000031", timestamp: T0 }] };

    it("a Resume of posts, reels and highlights looks at each list by itself: a highlight that is still there says nothing about the reels beyond the end of theirs", async () => {
      const prof = synthetic("instagram");
      const items = prof.items.map((it, i) => (i < 4 ? it : { ...it, listing: "reels" }));
      const ids = [...items.map((it) => it.id), HIGHLIGHT.id];
      // One post and one reel are deleted; the list of the reels ends after five without a word.
      await setProfile({ ...prof, items: items.filter((_, i) => i !== 1 && i !== 5), highlights: [HIGHLIGHT], cutAfter: 5 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      expect(await resumed(["posts", "reels", "highlights"], ids)).toEqual({
        ...told([0, 2, 3, 4, 6, 7, 8, 9].map((i) => ids[i]!), "created"), [HIGHLIGHT.id]: "created",
        ...told([ids[1]!, ids[5]!], "NOT_FOUND_OR_REMOVED"),
      });
    });

    it("a Resume of reels and then posts tells nothing of the reels beyond the end of theirs, though an older post is still there", async () => {
      const prof = synthetic("instagram");
      const items = prof.items.map((it, i) => (i < 8 ? { ...it, listing: "reels" } : it));
      await setProfile({ ...prof, items, cutAfter: 5 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      const ids = items.map((it) => it.id);
      expect(await resumed(["reels", "posts"], ids)).toEqual(told(ids.filter((_, i) => i < 5 || i > 7), "created"));
    });

    it("a Resume tells nothing of an old reel that was pinned when the run began, and so stands first, and is no longer", async () => {
      const prof = synthetic("instagram");
      const items = reels();
      await setProfile({ ...prof, items, cutAfter: 6 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      const ids = [items[11]!, ...items.slice(0, 11)].map((it) => it.id);
      expect(await resumed(["reels"], ids)).toEqual(told(items.slice(0, 6).map((it) => it.id), "created"));
    });

    it("a Resume of posts and reels tells nothing of a post beyond the end of a posts list that was cut, though reels of the grid before and after it are still there", async () => {
      const prof = synthetic("instagram");
      // Everything exists. 0 to 7 are in the grid, of which 5 and 7 are reels too; 8 and 9 are only reels. Instagram counts 8 posts, 5 come.
      const reel = (i: number) => ({ ...prof.items[i]!, listing: "reels" });
      await setProfile({ ...prof, items: [...prof.items.slice(0, 8), ...[5, 7, 8, 9].map(reel)], cutAfter: 5 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      const ids = prof.items.slice(0, 10).map((it) => it.id);
      expect(await resumed(["posts", "reels"], ids)).toEqual(told(ids.filter((_, i) => i !== 6), "created"));
      expect(await resumed(["reels", "posts"], [5, 7, 8, 9, 0, 1, 2, 3, 4, 6].map((i) => ids[i]!))).toEqual(told(ids.filter((_, i) => i !== 6), "created"));
    });

    it("a Resume of posts and reels tells a deleted post as gone when both lists went past its place, also when every reel is in the grid too", async () => {
      const prof = synthetic("instagram");
      const items = [...prof.items, ...[5, 9].map((i) => ({ ...prof.items[i]!, listing: "reels" }))];
      await setProfile({ ...prof, items: items.filter((it) => it.id !== prof.items[3]!.id) });
      const ids = prof.items.map((it) => it.id);
      expect(await resumed(["posts", "reels"], ids)).toEqual({ ...told(ids, "created"), [ids[3]!]: "NOT_FOUND_OR_REMOVED" });
    });

    it("a Resume of posts tells nothing of those beyond the end of a list that is shorter than Instagram's own count", async () => {
      const prof = synthetic("instagram");
      await setProfile({ ...prof, cutAfter: 5 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      const ids = prof.items.map((it) => it.id);
      expect(await resumed(["posts"], ids)).toEqual(told(ids.slice(0, 5), "created"));
    });

    it("a Resume tells nothing of a missing reel between the last post and the next listed reel: the whole list of the posts alone proves nothing about it", async () => {
      const prof = synthetic("instagram");
      const items = prof.items.map((it, i) => (i < 4 ? it : { ...it, listing: "reels" }));
      await setProfile({ ...prof, items, cutAfter: 5 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      // The oldest reel was pinned when the run began, and is no longer.
      const ids = [...items.slice(0, 4), items[11]!, ...items.slice(4, 9)].map((it) => it.id);
      expect(await resumed(["posts", "reels"], ids)).toEqual(told(ids.filter((id) => id !== items[11]!.id), "created"));
    });

    it("a Resume does not take an old reel that is pinned now, and so listed first, for proof that the list went past a missing one", async () => {
      const prof = synthetic("instagram");
      const items = reels();
      await setProfile({ ...prof, items: items.map((it, i) => (i === 11 ? { ...it, pinned: true } : it)), cutAfter: 6 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      const ids = items.map((it) => it.id);
      expect(await resumed(["reels"], ids)).toEqual(told([0, 1, 2, 3, 4, 11].map((i) => ids[i]!), "created"));
    });

    it("a Resume of posts and highlights tells nothing of a missing highlight, though the list of the posts was whole; nor of a post when only highlights are asked", async () => {
      const prof = synthetic("instagram");
      const highlights = [0, 1, 2].map((i) => ({ id: `1790000000000005${i}`, title: `Highlight ${i}`, pictures: [{ id: `310000000000000005${i}`, timestamp: T0 + i * 86400 }] }));
      const [first, second, third] = highlights.map((h) => h.id);
      const posts = prof.items.slice(0, 2);
      await setProfile({ ...prof, items: posts, highlights, cutAfter: 2 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      const ids = [...posts.map((it) => it.id), third!, first!, second!];
      expect(await resumed(["posts", "highlights"], ids)).toEqual(told(ids.filter((id) => id !== third), "created"));
      expect(await resumed(["highlights"], [posts[0]!.id, first!])).toEqual(told([first!], "created"));
    });

    it("a Resume tells nothing of a missing post when most of the posts known before are not in the list either", async () => {
      const prof = synthetic("instagram");
      await setProfile(prof);
      const p = await project();
      expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ created: 12 });
      await setProfile({ ...prof, items: prof.items.slice(0, 4) });
      const seen: string[] = [];
      const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false, onlyIds: [prof.items[0]!.id, igId(99)] }, undefined, { hooks: { afterItem: async (e) => void seen.push(e.id) } });
      expect(r).toMatchObject({ status: "completed", failed: 0, newlyUnavailable: 0 });
      expect(seen).toEqual([prof.items[0]!.id]);
    });

    it("a profile without highlights: its posts, whose number Instagram says, are still judged, in a Resume too", async () => {
      const prof = synthetic("instagram");
      await setProfile({ ...prof, items: prof.items.filter((_, i) => i !== 4) });
      const ids = prof.items.map((it) => it.id);
      expect(await resumed(["posts", "highlights"], ids)).toEqual({ ...told(ids, "created"), [ids[4]!]: "NOT_FOUND_OR_REMOVED" });
    });

    it("a missing highlight is not marked, and a Resume tells nothing of it: Instagram lists them in an order of its own, which the list does not say", async () => {
      const prof = synthetic("instagram");
      // In Instagram's order; the newest picture of the first is the oldest of all.
      const highlights = [5, 50, 40, 30].map((day, i) => ({ id: `1790000000000004${i}`, title: `Highlight ${i}`, pictures: [{ id: `310000000000000004${i}`, timestamp: T0 + day * 86400 }] }));
      await setProfile({ ...prof, highlights });
      const p = await project();
      const HIGHLIGHTS = { transcribe: false, contentTypes: ["highlights" as const] };
      expect(await capture.captureProfile(p.id, IG_PROFILE, HIGHLIGHTS)).toMatchObject({ created: 4, listComplete: true });
      await setProfile({ ...prof, highlights, cutAfter: 2 });
      process.env.FAKE_TOOL_MODE = "enumshort";
      expect(await capture.captureProfile(p.id, IG_PROFILE, HIGHLIGHTS)).toMatchObject({ status: "completed", listComplete: false, newlyUnavailable: 0 });
      expect(await gone(p.id)).toEqual([]);
      const [first, second, third, fourth] = highlights.map((h) => h.id);
      expect(await resumed(["highlights"], [second!, third!, fourth!, first!])).toEqual(told([second!, first!], "created"));
    });
  });

  describe("FR-1036: a profile's highlights", () => {
    const HIGHLIGHTS = { transcribe: false, contentTypes: ["highlights" as const] };
    const address = (id: string) => `https://www.instagram.com/stories/highlights/${id}/`;
    const WATCHED = T0 + 300 * 86400;
    const highlights = [
      { id: "17900000000000021", title: "Market days", seen: WATCHED, pictures: [{ id: "3100000000000000011", timestamp: T0 + 86400 }, { id: "3100000000000000012", timestamp: T0 + 9 * 86400 }] },
      { id: "17900000000000022", title: "River", seen: WATCHED, pictures: [{ id: "3100000000000000021", timestamp: T0 + 2 * 86400 }] },
    ];

    it("each is asked for by its own address, saved once under its own title and date, and is not in the review queue", async () => {
      await setProfile({ ...synthetic("instagram"), highlights });
      const p = await project();
      const r = await capture.captureProfile(p.id, IG_PROFILE, HIGHLIGHTS);
      expect(r).toMatchObject({ status: "completed", created: 2, failed: 0 });
      expect(worker.submitted.map((j) => j.input)).toEqual(["https://www.instagram.com/fake_photographer/highlights/", ...highlights.map((h) => address(h.id))]);
      const [one, two] = await Promise.all(highlights.map((h) => byPost(p.id, h.id)));
      expect(one!.source).toMatchObject({ title: { variants: [{ value: "Market days" }] }, issued: "2026-01-03", identifiers: { platform: "instagram", platformPostId: highlights[0]!.id, url: address(highlights[0]!.id) } });
      expect(two!.source.title.variants[0]!.value).toBe("River");
      expect(one!.assets.filter((a) => a.kind === "image")).toHaveLength(2);
      for (const sf of [one!, two!]) for (const f of ["/issued", "/identifiers/platformPostId", "/identifiers/url"]) expect([f, sf.verification[f]?.status]).toEqual([f, "verified"]);
      // When the signed-in person last watched it is stored nowhere (FR-1034).
      const holding: string[] = [];
      for (const f of await walk(join(lib.root, p.folder))) {
        const text = await readFile(join(lib.root, p.folder, f), "utf8");
        // Nor that the pictures are for close friends or subscribers only, and so that the signed-in person is one.
        for (const w of [new Date(WATCHED * 1000).toISOString().slice(0, 10), "audience", "besties", "subscribers"]) if (text.includes(w)) holding.push(`${f}: ${w}`);
      }
      expect(holding).toEqual([]);
      // Captured again, by the profile or by its own link: already there.
      expect(await capture.captureProfile(p.id, IG_PROFILE, HIGHLIGHTS)).toMatchObject({ created: 0, failed: 0, newlyUnavailable: 0 });
      expect(await capture.captureUrl(p.id, address(highlights[1]!.id), { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: two!.source.id });
      expect(await posts(p.id)).toHaveLength(2);
    });

    it("dates are asked of its newest picture, not of the day it was last watched; a Resume finds it by its number", async () => {
      await setProfile({ ...synthetic("instagram"), highlights });
      const p = await project();
      expect(await capture.captureProfile(p.id, IG_PROFILE, { ...HIGHLIGHTS, since: "2026-01-08", until: "2026-01-20" })).toMatchObject({ created: 1 });
      expect((await posts(p.id)).map((sf) => sf.source.title.variants[0]!.value)).toEqual(["Market days"]);
      const q = await project();
      expect(await capture.captureProfile(q.id, IG_PROFILE, { ...HIGHLIGHTS, onlyIds: [highlights[1]!.id] })).toMatchObject({ created: 1, failed: 0 });
      expect((await posts(q.id)).map((sf) => sf.source.identifiers.platformPostId)).toEqual([highlights[1]!.id]);
    });
  });

  it("FR-1036: the posts of an Instagram profile are saved newest first, a pinned one before them, as the profile shows them", async () => {
    const prof = synthetic("instagram");
    await setProfile({ ...prof, items: prof.items.slice(0, 5).map((it, i) => (i === 3 ? { ...it, pinned: true, count: 2 } : it)) });
    const p = await project();
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ created: 5 });
    expect(worker.submitted.slice(1).map((j) => new URL(j.input).pathname)).toEqual([9, 12, 11, 10, 8].map((n) => `/p/${igId(n)}/`));
  });

  it("FR-1036: a reel with its own sound, which is listed as a post, is saved as the reel it is; pictures and posts of several parts stay posts", async () => {
    const prof = synthetic("instagram");
    const [a, b, c, d] = prof.items;
    await setProfile({ ...prof, items: [{ ...a!, ownSound: true }, { ...b!, listing: "reels" }, c!, { ...d!, ownSound: true, count: 2 }] as Item[] });
    const p = await project();
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false, contentTypes: ["posts", "reels"] })).toMatchObject({ created: 4, failed: 0 });
    const asked = Object.fromEntries(worker.submitted.filter((j) => !j.params.flatList).map((j) => [new URL(j.input).pathname, j.params.tool]));
    expect(asked).toEqual({ [`/reel/${a!.id}/`]: "yt-dlp", [`/p/${c!.id}/`]: "gallery-dl", [`/p/${d!.id}/`]: "gallery-dl", [`/reel/${b!.id}/`]: "yt-dlp" });
    const reel = await byPost(p.id, a!.id);
    expect(reel.source.identifiers.url).toBe(`https://www.instagram.com/reel/${a!.id}/`);
    expect(reel.source.title.variants[0]!.value).toBe("Dance number 12 at the market");
    expect(reel.assets.some((x) => x.kind === "video")).toBe(true);
  });

  it("FR-1036: all links of an Instagram profile are kept, each once, also when the one apart is empty", async () => {
    const links = ["https://example.org/shop?utm_source=ig", "https://example.org/songs"];
    for (const externalUrl of ["https://example.org/shop?utm_source=bio", ""]) {
      await setProfile({ ...synthetic("instagram"), items: [item(1, "instagram")], links, externalUrl });
      const p = await project();
      const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
      const copy = (await repo.getSource(p.id, r.profileSourceId!)).assets.find((x) => x.kind === "profile-snapshot")!;
      expect((JSON.parse(await readFile(join(lib.root, copy.path), "utf8")) as { links: string[] }).links).toEqual(["https://example.org/shop", "https://example.org/songs"]);
    }
  });

  it("I1: a list that barely overlaps the known posts marks nothing (sanity guard)", async () => {
    const p = await project();
    await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    await setProfile({ ...synthetic(), items: Array.from({ length: 12 }, (_, i) => item(40 - i)) });
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ created: 12, newlyUnavailable: 0, listComplete: false });
  });

  it("I1: a bare YouTube channel is listed through its videos tab; nested tab listings count as incomplete", async () => {
    await setProfile({ ...synthetic("youtube"), handle: "amatest_fake", displayName: "Ama Test Channel", items: synthetic("youtube").items.map((it) => ({ ...it, id: `aoProf${it.id.slice(-6)}` })) });
    const p = await project();
    const r = await capture.captureProfile(p.id, "https://www.youtube.com/@amatest_fake", { transcribe: false });
    expect(r).toMatchObject({ created: 12, listComplete: true });
    expect(worker.submitted.filter((j) => j.params.flatList).map((j) => j.input)).toEqual(["https://www.youtube.com/@amatest_fake/videos"]);
    const { readEnumeration } = await import("./profile-snapshot.js");
    const nested = readEnumeration(
      [{ _type: "playlist", id: "UC1", entries: [{ _type: "url", ie_key: "YoutubeTab", url: "https://www.youtube.com/@amatest_fake/videos" }] }],
      { platform: "youtube", kind: "profile", canonicalUrl: "https://www.youtube.com/@amatest_fake", handle: "@amatest_fake" },
      "yt-dlp",
    );
    expect(nested).toMatchObject({ entries: [], nested: true });
  });

  it("a listing entry whose address cannot be decoded does not fail the others (R379, WB1 I4)", async () => {
    const { readEnumeration } = await import("./profile-snapshot.js");
    const c = { platform: "tiktok" as const, kind: "profile" as const, canonicalUrl: "https://www.tiktok.com/@fake.dancer", handle: "@fake.dancer" };
    const e = readEnumeration(
      [
        {
          _type: "playlist",
          uploader: "fake.dancer",
          webpage_url: "https://www.tiktok.com/@%ZZ",
          entries: [
            { id: "7000000000000000001", url: "https://www.tiktok.com/@fake.dancer/video/7000000000000000001" },
            { id: "7000000000000000002", url: "https://www.tiktok.com/@%ZZ/video/7000000000000000002" },
            { id: "7000000000000000003", url: "https://www.tiktok.com/@%E0%A4%A" },
          ],
        },
      ],
      c,
      "yt-dlp",
    );
    expect(e.entries.map((x) => x.id)).toEqual(["7000000000000000001", "7000000000000000002", "7000000000000000003"]);
    expect(e.entries[1]!.url).toBe("https://www.tiktok.com/@fake.dancer/video/7000000000000000002");
  });

  it("I1: an old profile.json with only knownPostIds is migrated", async () => {
    const p = await project();
    await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    const file = join(lib.root, p.folder, "profiles", "tiktok-fake.dancer", "profile.json");
    const { knownPosts: _drop, ...old } = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    await writeFile(file, JSON.stringify(old));
    const prof = synthetic();
    await setProfile({ ...prof, items: prof.items.slice(1) });
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ newlyUnavailable: 1 });
    expect(Object.keys((await recordOf(p.folder, "tiktok-fake.dancer")).knownPosts)).toHaveLength(12);
  });

  it("I2: YouTube's truncated listing descriptions are no edit; a title change fetches and stores the full metadata", async () => {
    const yt = { ...synthetic("youtube"), snippets: true, handle: "amatest_fake", displayName: "Ama Test Channel", items: synthetic("youtube").items.map((it) => ({ ...it, id: `aoProf${it.id.slice(-6)}` })) };
    await setProfile(yt);
    const p = await project();
    await capture.captureProfile(p.id, "https://www.youtube.com/@amatest_fake", { transcribe: false });
    expect((await capture.captureProfile(p.id, "https://www.youtube.com/@amatest_fake", { transcribe: false })).edited).toBe(0);
    const target = yt.items[2]!;
    await setProfile({ ...yt, items: yt.items.map((it) => (it === target ? { ...it, caption: "A new title for the market walk\n#dance #market" } : it)) });
    const before = worker.submitted.length;
    const r = await capture.captureProfile(p.id, "https://www.youtube.com/@amatest_fake", { transcribe: false });
    expect(r.edited).toBe(1);
    const fetched = worker.submitted.slice(before).filter((j) => !j.params.flatList);
    expect(fetched.map((j) => [j.input, j.params.metadataOnly])).toEqual([[`https://www.youtube.com/watch?v=${target.id}`, true]]);
    const sf = await byPost(p.id, target.id);
    const metas = sf.assets.filter((a) => a.kind === "platform-metadata");
    expect(metas).toHaveLength(2);
    const added = JSON.parse(await readFile(join(lib.root, metas[1]!.path), "utf8")) as Record<string, unknown>;
    expect(added).toMatchObject({ title: "A new title for the market walk", description: "A new title for the market walk\n#dance #market", channel: "Ama Test Channel" });
    expect(sf.source.title.variants.map((v) => v.value)).toContain("A new title for the market walk");
  });

  it("FR-1028: a run that keeps only the details stores each post's picture as its thumbnail", async () => {
    const p = await project();
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, metadataOnly: true, maxItems: 2 })).toMatchObject({ status: "completed", created: 2 });
    for (const sf of await posts(p.id)) expect(sf.assets.map((a) => a.kind).sort()).toEqual(["platform-metadata", "thumbnail"]);
  });

  it("FR-1028: a post whose details did not come has failed, although its thumbnail came; the next run takes it", async () => {
    const prof = synthetic();
    const items = prof.items.slice(0, 3);
    await setProfile({ ...prof, items: items.map((it, i) => (i === 1 ? { ...it, noDetails: true } : it)) });
    const p = await project();
    const opts = { transcribe: false, metadataOnly: true };
    expect(await capture.captureProfile(p.id, TT_PROFILE, opts)).toMatchObject({ status: "completed", created: 2, incomplete: 0, failed: 1 });
    expect((await posts(p.id)).map((sf) => sf.source.identifiers.platformPostId).sort()).toEqual([items[0]!.id, items[2]!.id].sort());
    await setProfile({ ...prof, items });
    expect(await capture.captureProfile(p.id, TT_PROFILE, opts)).toMatchObject({ created: 1, failed: 0 });
    const saved = await byPost(p.id, items[1]!.id);
    expect(saved.assets.map((a) => a.kind).sort()).toEqual(["platform-metadata", "thumbnail"]);
    expect(saved.source.availability.status).not.toBe("incomplete");
  });

  it("FR-1025: YouTube refuses the machine translations of a channel's captions: each video is saved without a wait, and an edit is still checked", async () => {
    process.env.FAKE_REFUSED_CAPTIONS = "translated";
    const url = "https://www.youtube.com/@amatest_fake";
    const items = synthetic("youtube").items.slice(0, 3).map((it, i) => ({ ...it, id: `aoProf${it.id.slice(-6)}`, spoken: i > 0 }));
    const yt = { ...synthetic("youtube"), handle: "amatest_fake", displayName: "Ama Test Channel", items };
    await setProfile(yt);
    const p = await project();
    expect(await capture.captureProfile(p.id, url, { transcribe: false })).toMatchObject({ status: "completed", created: 3, failed: 0 });
    expect(waits).toEqual([]);
    const captions = await Promise.all(items.map(async (it) => (await byPost(p.id, it.id)).assets.filter((a) => a.kind === "platform-captions").length));
    expect(captions).toEqual([0, 1, 1]);
    // the check of a known post asks for no captions
    const target = items[1]!;
    await setProfile({ ...yt, items: items.map((it) => (it === target ? { ...it, caption: "A new title for the market walk\n#dance #market" } : it)) });
    expect(await capture.captureProfile(p.id, url, { transcribe: false })).toMatchObject({ edited: 1, editsNotChecked: 0 });
  });

  it("I3: a post that comes back gets its earlier availability (incomplete) back; batch counts it as created-incomplete", async () => {
    const prof = synthetic();
    const flaky = { ...prof.items[3]!, noMedia: true };
    const items = prof.items.map((it, i) => (i === 3 ? flaky : it));
    await setProfile({ ...prof, items });
    const p = await project();
    const first = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(first).toMatchObject({ created: 11, incomplete: 1, failed: 0 });
    const batch = JSON.parse(await readFile(join(lib.root, p.folder, "imports", "batch-0001", "batch.json"), "utf8")) as {
      counts: Record<string, number>;
      countsDetail: Record<string, number>;
    };
    expect(batch.counts).toMatchObject({ created: 12, failed: 0 });
    expect(batch.countsDetail).toEqual({ createdIncomplete: 1 });
    const original = (await byPost(p.id, flaky.id)).source.availability;
    expect(original).toMatchObject({ status: "incomplete" });
    await setProfile({ ...prof, items: items.filter((it) => it !== flaky) });
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ newlyUnavailable: 1 });
    expect((await recordOf(p.folder, "tiktok-fake.dancer")).knownPosts[flaky.id]!.previousAvailability).toEqual(original);
    await setProfile({ ...prof, items });
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ reappeared: 1 });
    expect((await byPost(p.id, flaky.id)).source.availability).toEqual(original);
    expect((await recordOf(p.folder, "tiktok-fake.dancer")).knownPosts[flaky.id]!.previousAvailability).toBeUndefined();
  });

  it("I4: the batch is written first; after a crash past the profile source a re-run reuses it", async () => {
    const p = await project();
    const spy = vi.spyOn(repo, "createCollection").mockRejectedValueOnce(new Error("simulated crash"));
    await expect(capture.captureProfile(p.id, TT_PROFILE, { transcribe: false })).rejects.toThrow("simulated crash");
    spy.mockRestore();
    const b1 = JSON.parse(await readFile(join(lib.root, p.folder, "imports", "batch-0001", "batch.json"), "utf8")) as { state: string; createdSourceIds: string[]; finishedAt?: string };
    expect(b1.state).toBe("running");
    expect(b1.finishedAt).toBeUndefined();
    const profiles = () => sources(p.id).then((l) => l.filter((sf) => sf.source.caseAttributes.genre === "profile"));
    expect(await profiles()).toHaveLength(1);
    const first = (await profiles())[0]!.source.id;
    expect(b1.createdSourceIds).toEqual([first]);
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "completed", created: 12, profileSourceId: first });
    expect(await profiles()).toHaveLength(1);
    const b2 = JSON.parse(await readFile(join(lib.root, p.folder, "imports", "batch-0002", "batch.json"), "utf8")) as { state: string; createdSourceIds: string[] };
    expect(b2.state).toBe("finished");
    expect(b2.createdSourceIds).not.toContain(first);
  });

  it("minor 6: comments always need a legal basis, even when the project does not require one", async () => {
    const p = await project(`identifiability:
  containsIdentifiable: false
  pseudonymizeFileNames: false
encryption:
  atRest: optional
captureMethods: [downloader]
consent:
  requireLegalBasis: false
`);
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, includeComments: true })).toMatchObject({ status: "failed", errorCode: "LEGAL_BASIS_REQUIRED" });
    expect(worker.submitted).toEqual([]);
    // R391 c: a legal basis of invisible characters is no legal basis for the comments either.
    for (const legalBasis of ["\u200b", "\u2800", "\u0301"]) {
      expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, includeComments: true, legalBasis }), JSON.stringify(legalBasis)).toMatchObject({ status: "failed", errorCode: "LEGAL_BASIS_REQUIRED" });
    }
    expect(worker.submitted).toEqual([]);
    expect((await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, includeComments: true, maxItems: 1, legalBasis: "consent" })).created).toBe(1);
  });

  it("minor 9: TikTok handles are case-folded in folder names; the profile URL is platform-json evidence", async () => {
    const p = await project();
    const r = await capture.captureProfile(p.id, "https://www.tiktok.com/@Fake.Dancer", { transcribe: false, maxItems: 2 });
    expect(r.created).toBe(2);
    expect(await readdir(join(lib.root, p.folder, "profiles"))).toEqual(["tiktok-fake.dancer"]);
    const again = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, maxItems: 2 });
    expect(again).toMatchObject({ created: 0, profileSourceId: r.profileSourceId });
    expect(await readdir(join(lib.root, p.folder, "profiles"))).toEqual(["tiktok-fake.dancer"]);
    const prof = await repo.getSource(p.id, r.profileSourceId!);
    expect(prof.fieldEvidence.find((e) => e.field === "/identifiers/url")).toMatchObject({ source: { kind: "platform-json" } });
  });
});

describe("FR-1027: a TikTok profile that holds a picture post, listed as a video like every post", () => {
  const PICTURES = "7000000000000000002";
  /** Three posts; the second is the picture post that the picture tool knows (tests/fixtures/capture/tiktok-photo.json). */
  const mixed = (): Profile => {
    const [a, b, c] = synthetic().items;
    return { ...synthetic(), items: [a!, { ...b!, id: PICTURES, pictures: true }, c!] };
  };

  it("saves it with its pictures, and finds nothing new in the next run", async () => {
    await setProfile(mixed());
    const p = await project();
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ status: "completed", created: 3, failed: 0 });
    expect((await byPost(p.id, PICTURES)).assets.map((a) => a.kind).sort()).toEqual(["audio", "image", "image", "image", "platform-metadata"]);
    for (const it of [mixed().items[0]!, mixed().items[2]!]) expect((await byPost(p.id, it.id)).assets.map((a) => a.kind).sort()).toEqual(["platform-metadata", "thumbnail", "video"]);
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ status: "completed", created: 0, failed: 0, newlyUnavailable: 0 });
  });

  it("without the picture tool only that post fails, and says why; the run goes on to its end", async () => {
    await setProfile(mixed());
    const w = await startToolWorker({ missing: ["image-downloader"] });
    closers.push(() => w.close());
    const c = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle });
    const p = await project();
    const told: CaptureOutcome[] = [];
    const r = await c.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks: { afterItem: async (_e, out) => void told.push(out) } });
    expect(r).toMatchObject({ status: "completed", created: 2, failed: 1 });
    expect(told.map((o) => o.status)).toEqual(["created", "failed", "created"]);
    expect(told[1]).toMatchObject({ errorCode: "TOOL_NOT_INSTALLED", tool: "image-downloader", reason: toolMissingReason("image-downloader") });
    // Once it is there, the next run saves the post.
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ status: "completed", created: 1, failed: 0 });
  });
});

describe("a missing tool (Task 48a, R126)", () => {
  it("a profile run without the video downloader fails naming it, with a sentence that says how to get it", async () => {
    const w = await startToolWorker({ missing: ["video-downloader"] });
    closers.push(() => w.close());
    const c = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle });
    const p = await project();
    const r = await c.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "failed", errorCode: "TOOL_NOT_INSTALLED", tool: "video-downloader", reason: toolMissingReason("video-downloader") });
  });
});

describe("run hooks (whole channels, Task 3)", { timeout: 120_000 }, () => {
  const batchOf = async (folder: string) =>
    JSON.parse(await readFile(join(lib.root, folder, "imports", "batch-0001", "batch.json"), "utf8")) as { state: string; counts: Record<string, number> };
  const reportsOf = async (folder: string) => (await walk(join(lib.root, folder, "profiles", "tiktok-fake.dancer"))).filter((f) => f.startsWith("reports/"));
  const itemDownloads = () => worker.submitted.filter((j) => j.type === "capture.download" && !j.params.flatList);
  const idOfUrl = (u: string) => /\/video\/(\d+)/.exec(u)?.[1];

  it("onListed gets the fresh entries with their lengths before any download", async () => {
    const prof = synthetic();
    prof.items[0]!.duration = 3600;
    prof.items[1]!.duration = 0; // not a length
    await setProfile(prof);
    const p = await project();
    let seen: { fresh: Array<ProfileEntry & { listing: string }>; title: string; downloadsBefore: number } | undefined;
    const hooks: RunHooks = {
      onListed: async (fresh, meta) => {
        seen = { fresh, title: meta.title, downloadsBefore: itemDownloads().length };
      },
    };
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks });
    expect(r).toMatchObject({ status: "completed", created: 12 });
    expect(seen!.downloadsBefore).toBe(0);
    expect(seen!.title).toBe("Fake Dancer");
    expect(seen!.fresh.map((e) => e.id)).toEqual(prof.items.map((it) => it.id));
    expect(seen!.fresh.map((e) => e.listing)).toEqual(prof.items.map(() => "videos"));
    expect(seen!.fresh[0]!.durationSec).toBe(3600);
    expect(seen!.fresh[1]!.durationSec).toBeUndefined();
    expect(seen!.fresh[2]!.durationSec).toBeUndefined();
  });

  it("beforeItem pause, stop and pause-disk end the run with that status and write its batch as paused", async () => {
    const cases = [
      ["pause", "paused", plainReason("RUN_PAUSED")],
      ["stop", "stopped", plainReason("RUN_STOPPED")],
      ["pause-disk", "paused-disk", plainReason("DISK_NEARLY_FULL")],
    ] as const;
    for (const [answer, status, reason] of cases) {
      const p = await project();
      const asked: string[] = [];
      const hooks: RunHooks = {
        beforeItem: async (e) => {
          asked.push(e.id);
          return asked.length <= 2 ? "go" : answer;
        },
      };
      const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks });
      expect([answer, r.status, r.reason, r.created, r.failed, r.newlyUnavailable, r.items.length]).toEqual([answer, status, reason, 2, 0, 0, 2]);
      expect(asked).toHaveLength(3);
      expect(await posts(p.id)).toHaveLength(2);
      const batch = await batchOf(p.folder);
      expect([answer, batch.state, batch.counts.created]).toEqual([answer, "paused", 2]);
      const reports = await reportsOf(p.folder);
      expect(reports).toHaveLength(1);
      const text = await readFile(join(lib.root, p.folder, "profiles", "tiktok-fake.dancer", reports[0]!), "utf8");
      expect(text).toContain(`- Result: ${reason}`);
      const audit = (await auditEvents(p.folder)).filter((e) => e.action === "capture.profile");
      expect(audit.at(-1)?.details).toMatchObject({ status });
    }
  });

  it("afterItem is told each final outcome and never a video put back", async () => {
    const prof = synthetic();
    prof.items[1]!.error = "private";
    await setProfile({ ...prof, rateLimitAfter: 3 });
    process.env.FAKE_TOOL_MODE = "ratelimit";
    const p = await project();
    const told: CaptureOutcome[] = [];
    const progress: CaptureOutcome[] = [];
    const hooks: RunHooks = { afterItem: async (_e, out) => void told.push(out), wait: async () => "pause" };
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, (_d, _t, o) => progress.push(o), { hooks });
    expect(r.status).toBe("paused");
    expect(told.map((o) => [idOfUrl(o.url), o.status, o.errorCode])).toEqual([
      [prof.items[0]!.id, "created", undefined],
      [prof.items[1]!.id, "failed", "LOGIN_REQUIRED"], // how TikTok answers for a private video
      [prof.items[2]!.id, "created", undefined],
    ]);
    expect(progress).toEqual(told);
    expect(r.items).toEqual(told);
    expect(r).toMatchObject({ created: 2, failed: 1 });
  });

  it("with hooks.wait a slow-down waits on the growing schedule and pauses after 12 hours", async () => {
    process.env.FAKE_TOOL_MODE = "ratelimit";
    const p = await project();
    const asked: Array<[number, string]> = [];
    const hooks: RunHooks = { wait: async (ms, why) => (asked.push([ms, why]), "go") };
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks });
    expect(asked.map(([ms]) => ms / 1000)).toEqual([60, 120, 240, 900, 1_800, 3_600, 7_200, 7_200, 7_200, 7_200, 7_200, 480]);
    expect(new Set(asked.map(([, why]) => why))).toEqual(new Set(["rate-limited"]));
    expect(r).toMatchObject({ status: "paused-rate-limited", reason: plainReason("RATE_LIMITED_GAVE_UP"), created: 3, failed: 0 });
    expect(waits).toEqual([]); // every wait went through the hook
    // the slowed video was tried once, then once after each wait
    const slowed = synthetic().items[3]!.id;
    expect(itemDownloads().filter((j) => j.input.includes(slowed))).toHaveLength(13);
    expect(r.items.map((o) => idOfUrl(o.url))).not.toContain(slowed);
    expect((await batchOf(p.folder)).state).toBe("paused");
  });

  it("a wait answered \"pause\" ends the run paused and the slowed video stays not reported", async () => {
    process.env.FAKE_TOOL_MODE = "ratelimit";
    for (const [answer, status, reason] of [["pause", "paused", plainReason("RUN_PAUSED")], ["stop", "stopped", plainReason("RUN_STOPPED")]] as const) {
      const p = await project();
      const told: string[] = [];
      const hooks: RunHooks = { wait: async () => answer, afterItem: async (e) => void told.push(e.id) };
      const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks });
      expect([r.status, r.reason, r.created, r.failed]).toEqual([status, reason, 3, 0]);
      const slowed = synthetic().items[3]!.id;
      expect(told).toEqual(synthetic().items.slice(0, 3).map((it) => it.id));
      expect(r.items.map((o) => idOfUrl(o.url))).not.toContain(slowed);
      expect((await batchOf(p.folder)).state).toBe("paused");
    }
  });

  it("without hooks the old 60, 120, 240 waits and pause stay", async () => {
    process.env.FAKE_TOOL_MODE = "ratelimit";
    const p = await project();
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(waits).toEqual([60_000, 120_000, 240_000]);
    expect(r).toMatchObject({ status: "paused-rate-limited", reason: plainReason("RATE_LIMITED_PAUSED"), created: 3, failed: 0 });
    // hooks without a wait keep the old waits too
    waits.length = 0;
    const q = await project();
    const told: string[] = [];
    const r2 = await capture.captureProfile(q.id, TT_PROFILE, { transcribe: false }, undefined, { hooks: { afterItem: async (e) => void told.push(e.id) } });
    expect(waits).toEqual([60_000, 120_000, 240_000]);
    expect(r2).toMatchObject({ status: "paused-rate-limited", reason: plainReason("RATE_LIMITED_PAUSED"), created: 3 });
    expect(told).toHaveLength(3);
  });

  it("a second lost connection in a row waits instead of failing the next video", async () => {
    const prof = synthetic();
    prof.items[1]!.error = "network";
    prof.items[2]!.error = "cut"; // lost in the middle of the file (FR-1029)
    await setProfile(prof);
    const p = await project();
    const told: CaptureOutcome[] = [];
    const asked: Array<[number, string]> = [];
    const hooks: RunHooks = {
      afterItem: async (_e, out) => void told.push(out),
      wait: async (ms, why) => {
        asked.push([ms, why]);
        // the connection is back by the time the wait ends
        const back = structuredClone(prof);
        delete back.items[2]!.error;
        await setProfile(back);
        return "go";
      },
    };
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks });
    expect(asked).toEqual([[60_000, "connection"]]);
    expect(told[1]).toMatchObject({ status: "failed", errorCode: "NETWORK_LOST", reason: "The connection was lost three times." });
    expect(told[2]).toMatchObject({ status: "created" });
    expect(idOfUrl(told[2]!.url)).toBe(prof.items[2]!.id);
    expect(told.filter((o) => idOfUrl(o.url) === prof.items[2]!.id)).toHaveLength(1);
    expect(r).toMatchObject({ status: "completed", created: 11, failed: 1 });
  });

  it("a full disk during a download pauses on the disk and reports nothing for that video", async () => {
    const prof = synthetic();
    prof.items[2]!.error = "disk";
    await setProfile(prof);
    const p = await project();
    const told: string[] = [];
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks: { afterItem: async (e) => void told.push(e.id) } });
    expect(r).toMatchObject({ status: "paused-disk", errorCode: "DISK_FULL", reason: plainReason("DISK_FULL"), created: 2, failed: 0 });
    expect(told).toEqual(prof.items.slice(0, 2).map((it) => it.id));
    expect(r.items).toHaveLength(2);
    expect((await posts(p.id)).map((sf) => sf.source.identifiers.platformPostId)).not.toContain(prof.items[2]!.id);
    expect((await batchOf(p.folder)).state).toBe("paused");
  });

  it("a missing tool pauses the run and names the tool", async () => {
    const p = await project();
    const missingFor = synthetic().items[1]!.id;
    const submit = client.submit.bind(client);
    vi.spyOn(client, "submit").mockImplementation(async (...args) => {
      if (args[1].input.includes(missingFor) && !args[1].params?.flatList) throw new WorkerToolError("TOOL_NOT_INSTALLED", "ffmpeg is not installed", "ffmpeg");
      return submit(...args);
    });
    const told: string[] = [];
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks: { afterItem: async (e) => void told.push(e.id) } });
    expect(r).toMatchObject({ status: "paused-tool", tool: "ffmpeg", errorCode: "TOOL_NOT_INSTALLED", reason: toolMissingReason("ffmpeg"), created: 1, failed: 0 });
    expect(told).toEqual([synthetic().items[0]!.id]);
    expect((await batchOf(p.folder)).state).toBe("paused");
  });

  it("onlyIds captures only those ids, in that order", async () => {
    const prof = synthetic();
    const p = await project();
    const only = [prof.items[5]!.id, prof.items[2]!.id, prof.items[9]!.id];
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, onlyIds: only });
    expect(r.items.map((o) => idOfUrl(o.url))).toEqual(only);
    expect(itemDownloads().map((j) => idOfUrl(j.input))).toEqual(only);
    expect(r).toMatchObject({ status: "completed", created: 3, listComplete: true });
    // not a filter for removed detection: a known post missing from the list is still noticed
    const gone = prof.items[5]!.id;
    await setProfile({ ...prof, items: prof.items.filter((it) => it.id !== gone) });
    const again = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, onlyIds: [prof.items[0]!.id] });
    expect(again).toMatchObject({ status: "completed", created: 1, newlyUnavailable: 1, listComplete: true });
    expect((await byPost(p.id, gone)).source.availability.status).toBe("unavailable-on-platform");
  });

  it("a Resume reports every id it was given: a known one as a duplicate, one no longer listed is asked for by its own address, and failed with that answer (R674 A, FR-1006)", async () => {
    const prof = synthetic();
    const p = await project();
    expect(await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, maxItems: 2 })).toMatchObject({ status: "completed", created: 2 });
    const known = prof.items[0]!.id;
    const fresh = prof.items[5]!.id;
    const gone = ttId(99); // not in the listing, and not on the platform
    const asked: string[] = [];
    const told: Array<[string, ProfileEntry, CaptureOutcome]> = [];
    const before = itemDownloads().length;
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, onlyIds: [known, fresh, gone] }, undefined, {
      hooks: {
        beforeItem: async (e) => (asked.push(e.id), "go"),
        afterItem: async (e, out) => void told.push([e.id, e, out]),
      },
    });
    expect(asked).toEqual([known, fresh, gone]);
    expect(told.map(([id, , o]) => [id, o.status, o.errorCode])).toEqual([
      [known, "duplicate", undefined],
      [fresh, "created", undefined],
      [gone, "failed", "EXTRACTOR_ERROR"], // what the real downloader makes of TikTok's answer
    ]);
    expect(told[2]![1].id).toBe(gone);
    expect(told[2]![2].reason).toBe(plainReason("EXTRACTOR_ERROR"));
    // TikTok's list proves nothing (R1168, ruling 4): the platform was asked about the post itself, after the listed ones
    expect(itemDownloads().slice(before).map((j) => idOfUrl(j.input))).toEqual([fresh, gone]);
    expect(r).toMatchObject({ status: "completed", created: 1, duplicates: 1, failed: 1 });
  });

  it("a Resume takes an id the listing still has even when its date now lies outside the run's dates (R677)", async () => {
    const prof = synthetic();
    const p = await project();
    // guard: without onlyIds the date filter works as before (items 6 to 12 are on or after 2026-01-08)
    const first = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, since: "2026-01-08" });
    expect(first).toMatchObject({ status: "completed", created: 7, listComplete: false });
    const old = item(3).id; // dated 2026-01-05: before the run's dates
    const asked: string[] = [];
    const told: Array<[string, string]> = [];
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, since: "2026-01-08", maxItems: 1, onlyIds: [old, prof.items[0]!.id] }, undefined, {
      hooks: {
        beforeItem: async (e) => (asked.push(e.id), "go"),
        afterItem: async (e, out) => void told.push([e.id, out.status]),
      },
    });
    expect(asked).toEqual([old, prof.items[0]!.id]);
    expect(told).toEqual([
      [old, "created"],
      [prof.items[0]!.id, "duplicate"],
    ]);
    expect(itemDownloads().map((j) => idOfUrl(j.input))).toContain(old);
    expect(r).toMatchObject({ status: "completed", created: 1, duplicates: 1, failed: 0 });
    // the downloader is asked for the whole listing: with a date it cannot cut (FR-1006), and with onlyIds
    const listings = worker.submitted.filter((j) => j.params.flatList).map((j) => [j.params.dateAfter, j.params.maxItems]);
    expect(listings).toEqual([
      [undefined, undefined],
      [undefined, undefined],
    ]);
  });

  it("a Resume whose listing did not come back whole tells nothing of the ids past the cut (R678)", async () => {
    const prof = synthetic();
    await setProfile({ ...prof, cutAfter: 7 });
    process.env.FAKE_TOOL_MODE = "enumbroken";
    const p = await project();
    const before = prof.items[2]!.id;
    const past = prof.items[9]!.id;
    const asked: string[] = [];
    const told: Array<[string, string, string | undefined]> = [];
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, onlyIds: [before, past] }, undefined, {
      hooks: {
        beforeItem: async (e) => (asked.push(e.id), "go"),
        afterItem: async (e, out) => void told.push([e.id, out.status, out.errorCode]),
      },
    });
    expect(asked).toEqual([before]);
    expect(told).toEqual([[before, "created", undefined]]);
    expect(r).toMatchObject({ status: "completed", created: 1, failed: 0, listComplete: false });
    expect(r.items).toHaveLength(1);
    // guard: with a whole listing, an id that is really gone is still told failed (the R674 A test above)
  });

  it("a Resume after a failed journal write tells the stored post again, as a duplicate (R674 A)", async () => {
    const prof = synthetic();
    const p = await project();
    let n = 0;
    await expect(
      capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, {
        hooks: {
          afterItem: async () => {
            if (++n === 2) throw new Error("the journal could not be written");
          },
        },
      }),
    ).rejects.toThrow("the journal could not be written");
    expect(await posts(p.id)).toHaveLength(2);
    const told: Array<[string, string]> = [];
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, onlyIds: [prof.items[0]!.id, prof.items[1]!.id] }, undefined, {
      hooks: { afterItem: async (e, out) => void told.push([e.id, out.status]) },
    });
    expect(told).toEqual([
      [prof.items[0]!.id, "duplicate"],
      [prof.items[1]!.id, "duplicate"],
    ]);
    expect(r).toMatchObject({ status: "completed", created: 0, duplicates: 2 });
  });

  it("resume researcher audits capture.profile.resume once and asks the rules again", async () => {
    const p = await project();
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, maxItems: 2, resume: "researcher" });
    expect(r).toMatchObject({ status: "completed", created: 2 });
    const allows = (await auditEvents(p.folder)).filter((e) => e.action === "capture" && e.decision?.result === "allow");
    expect(allows.map((e) => e.details)).toEqual([expect.objectContaining({ op: "capture.profile.resume", resume: true, platform: "tiktok" })]);

    const c = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, maxItems: 3, resume: "continue" });
    expect(c.created).toBe(1);
    const allows2 = (await auditEvents(p.folder)).filter((e) => e.action === "capture" && e.decision?.result === "allow");
    expect(allows2.at(-1)?.details).toMatchObject({ op: "capture.profile.continue", continued: true });
    expect(allows2.at(-1)?.details).not.toHaveProperty("resume");

    // the rules changed meanwhile: the press is refused, audited, and nothing is asked of the platform
    await writeFile(join(lib.root, p.folder, "governance.yaml"), GOV.replace("[downloader]", "[manual_upload]"));
    const before = worker.submitted.length;
    await expect(capture.captureProfile(p.id, TT_PROFILE, { transcribe: false, resume: "researcher" })).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(worker.submitted.length).toBe(before);
    const caps = (await auditEvents(p.folder)).filter((e) => e.action === "capture");
    expect(caps.at(-1)?.decision?.result).toBe("deny");
    expect(await posts(p.id)).toHaveLength(3);
  });

  it("a single link captured while a run waits goes ahead before the wait ends", async () => {
    process.env.FAKE_TOOL_MODE = "ratelimit";
    const p = await project();
    let release: (a: "go" | "pause" | "stop") => void = () => {};
    let waiting: () => void = () => {};
    const entered = new Promise<void>((r) => (waiting = r));
    const held = new Promise<"go" | "pause" | "stop">((r) => (release = r));
    onTestFinished(() => release("stop"));
    const run = capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, {
      hooks: {
        wait: async () => {
          waiting();
          return held;
        },
      },
    });
    await entered;
    const single = await capture.captureUrl(p.id, "https://www.tiktok.com/@fake.dancer/video/7000000000000000001", { transcribe: false });
    expect(single).toMatchObject({ status: "created" });
    release("stop");
    expect(await run).toMatchObject({ status: "stopped", created: 3 });
  });

  it("the 12 hours start again after a successful video (R674 D2)", async () => {
    const prof = synthetic();
    prof.items[1]!.error = "ratelimit";
    prof.items[3]!.error = "ratelimit";
    await setProfile(prof);
    const p = await project();
    const asked: number[] = [];
    const hooks: RunHooks = {
      wait: async (ms) => {
        asked.push(ms / 1000);
        // the first slow-down lifts just before the 12 hours run out, the second after four waits
        if (asked.length === 11) delete prof.items[1]!.error;
        if (asked.length === 15) delete prof.items[3]!.error;
        await setProfile(prof);
        return "go";
      },
    };
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks });
    expect(asked).toEqual([60, 120, 240, 900, 1_800, 3_600, 7_200, 7_200, 7_200, 7_200, 7_200, 60, 120, 240, 900]);
    expect(r).toMatchObject({ status: "completed", created: 12, failed: 0 });
  });

  it("a run without hooks treats lost connections and a full disk as ordinary failures (R674 D3)", async () => {
    const prof = synthetic();
    prof.items[1]!.error = "network";
    prof.items[2]!.error = "network";
    prof.items[3]!.error = "disk";
    await setProfile(prof);
    const p = await project();
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "completed", created: 9, failed: 3 });
    expect(waits).toEqual([]);
    expect(r.items.filter((o) => o.status === "failed").map((o) => [idOfUrl(o.url), o.errorCode])).toEqual([
      [prof.items[1]!.id, "NETWORK_LOST"],
      [prof.items[2]!.id, "NETWORK_LOST"],
      [prof.items[3]!.id, "DISK_FULL"],
    ]);
  });

  it("12 hours of lost connections end the run failed, the video in hand put back (R674 D1)", async () => {
    const prof = synthetic();
    prof.items[1]!.error = "network";
    prof.items[2]!.error = "network";
    await setProfile(prof);
    const p = await project();
    const told: string[] = [];
    const asked: string[] = [];
    const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, {
      hooks: { afterItem: async (e) => void told.push(e.id), wait: async (_ms, why) => (asked.push(why), "go") },
    });
    expect(asked).toEqual(Array.from({ length: 12 }, () => "connection"));
    expect(r).toMatchObject({ status: "failed", errorCode: "NETWORK_LOST", reason: "The connection stayed lost for 12 hours, so the capture was paused.", created: 1, failed: 1 });
    expect(plainReason("NETWORK_LOST_GAVE_UP")).toBe("The connection stayed lost for 12 hours, so the capture was paused.");
    expect(told).toEqual([prof.items[0]!.id, prof.items[1]!.id]);
    expect((await batchOf(p.folder)).state).toBe("failed");
    const reports = await reportsOf(p.folder);
    const text = await readFile(join(lib.root, p.folder, "profiles", "tiktok-fake.dancer", reports[0]!), "utf8");
    expect(text).toContain("- Result: The connection stayed lost for 12 hours, so the capture was paused.\n");
  });

  describe("the listing with hooks (R674 C1)", () => {
    it("a slowed-down listing waits on the growing schedule, then lists (guard)", async () => {
      process.env.FAKE_TOOL_MODE = "enumratelimit";
      const p = await project();
      const asked: Array<[number, string]> = [];
      const hooks: RunHooks = {
        wait: async (ms, why) => {
          asked.push([ms, why]);
          if (asked.length === 2) delete process.env.FAKE_TOOL_MODE;
          return "go";
        },
      };
      const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks });
      expect(asked).toEqual([
        [60_000, "rate-limited"],
        [120_000, "rate-limited"],
      ]);
      expect(r).toMatchObject({ status: "completed", created: 12 });
      expect(waits).toEqual([]);
    });

    it("a listing that lost its connection waits from the first, then lists", async () => {
      process.env.FAKE_TOOL_MODE = "enumnetwork";
      const p = await project();
      const asked: Array<[number, string]> = [];
      const hooks: RunHooks = {
        wait: async (ms, why) => {
          asked.push([ms, why]);
          delete process.env.FAKE_TOOL_MODE;
          return "go";
        },
      };
      const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks });
      expect(asked).toEqual([[60_000, "connection"]]);
      expect(r).toMatchObject({ status: "completed", created: 12 });
    });

    it("an Instagram profile whose own page is slowed down or not reached waits too, then lists (FR-1029)", async () => {
      // the picture tool ends there with a fault of its own; the cause stands before it
      await setProfile(synthetic("instagram"));
      for (const [mode, why] of [["pageratelimit", "rate-limited"], ["pagenetwork", "connection"]] as const) {
        process.env.FAKE_TOOL_MODE = mode;
        const p = await project();
        const asked: Array<[number, string]> = [];
        const hooks: RunHooks = {
          wait: async (ms, w) => {
            asked.push([ms, w]);
            delete process.env.FAKE_TOOL_MODE;
            return "go";
          },
        };
        const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false }, undefined, { hooks });
        expect([mode, asked]).toEqual([mode, [[60_000, why]]]);
        expect(r).toMatchObject({ status: "completed", created: 12 });
      }
    });

    it("a wait at the listing answered pause or stop ends the run so, with no batch and no report file (C3)", async () => {
      process.env.FAKE_TOOL_MODE = "enumnetwork";
      for (const [answer, status] of [["pause", "paused"], ["stop", "stopped"]] as const) {
        const p = await project();
        const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks: { wait: async () => answer } });
        expect([r.status, r.created, r.listComplete]).toEqual([status, 0, false]);
        expect(await walk(join(lib.root, p.folder, "imports"))).toEqual([]);
        expect(await walk(join(lib.root, p.folder, "profiles"))).toEqual([]);
      }
    });

    it("12 hours of lost connections at the listing end the run failed (D1)", async () => {
      process.env.FAKE_TOOL_MODE = "enumnetwork";
      const p = await project();
      const asked: string[] = [];
      const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks: { wait: async (_ms, why) => (asked.push(why), "go") } });
      expect(asked).toHaveLength(12);
      expect(r).toMatchObject({ status: "failed", errorCode: "NETWORK_LOST", reason: plainReason("NETWORK_LOST_GAVE_UP"), created: 0 });
    });

    it("a missing tool at the listing pauses the run and names the tool; a full disk pauses on the disk", async () => {
      const submit = client.submit.bind(client);
      let fail: Error = new WorkerToolError("TOOL_NOT_INSTALLED", "the video downloader is not installed", "video-downloader");
      vi.spyOn(client, "submit").mockImplementation(async (...args) => {
        if (args[1].params?.flatList) throw fail;
        return submit(...args);
      });
      const p = await project();
      const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks: { afterItem: async () => {} } });
      expect(r).toMatchObject({ status: "paused-tool", errorCode: "TOOL_NOT_INSTALLED", tool: "video-downloader", reason: toolMissingReason("video-downloader"), created: 0 });
      const { WorkerJobError } = await import("../worker-client.js");
      fail = new WorkerJobError("DISK_FULL", "no space");
      const d = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks: { afterItem: async () => {} } });
      expect(d).toMatchObject({ status: "paused-disk", errorCode: "DISK_FULL", reason: plainReason("DISK_FULL"), created: 0 });
    });

    it("without hooks a listing that fails fails the run as before (guard)", async () => {
      process.env.FAKE_TOOL_MODE = "enumnetwork";
      const p = await project();
      const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false });
      expect(r).toMatchObject({ status: "failed", errorCode: "NETWORK_LOST", reason: plainReason("NETWORK_LOST"), created: 0, listComplete: false });
      expect(waits).toEqual([]);
    });
  });

  it("only a completed run claims that missing posts were checked (R674 C2)", async () => {
    const CHECKED = "The whole profile was listed, so posts missing from it were checked.";
    const NOT_FINISHED = "The whole profile was listed, but the capture did not finish, so posts missing from it were not checked.";
    for (const [answer, status] of [["pause", "paused"], ["stop", "stopped"]] as const) {
      const p = await project();
      const r = await capture.captureProfile(p.id, TT_PROFILE, { transcribe: false }, undefined, { hooks: { beforeItem: async () => answer } });
      expect([r.status, r.listComplete]).toEqual([status, false]);
      const text = await readFile(join(lib.root, p.folder, "profiles", "tiktok-fake.dancer", (await reportsOf(p.folder))[0]!), "utf8");
      expect(text).not.toContain(CHECKED);
      expect(text).toContain(NOT_FINISHED);
      const audit = (await auditEvents(p.folder)).filter((e) => e.action === "capture.profile");
      expect(audit.at(-1)?.details).toMatchObject({ status, listComplete: false });
    }
    // a completed run still says so; a limited one says neither
    const q = await project();
    expect(await capture.captureProfile(q.id, TT_PROFILE, { transcribe: false }, undefined, { hooks: {} })).toMatchObject({ status: "completed", listComplete: true });
    const done = await readFile(join(lib.root, q.folder, "profiles", "tiktok-fake.dancer", (await reportsOf(q.folder))[0]!), "utf8");
    expect(done).toContain(CHECKED);
    expect((await auditEvents(q.folder)).filter((e) => e.action === "capture.profile").at(-1)?.details).toMatchObject({ status: "completed", listComplete: true });
    const l = await project();
    await capture.captureProfile(l.id, TT_PROFILE, { transcribe: false, maxItems: 2 }, undefined, { hooks: { beforeItem: async () => "pause" } });
    const limited = await readFile(join(lib.root, l.folder, "profiles", "tiktok-fake.dancer", (await reportsOf(l.folder))[0]!), "utf8");
    expect(limited).not.toContain(CHECKED);
    expect(limited).not.toContain(NOT_FINISHED);
  });

  it("listProfile lists once, with the lengths and what the project already has, and stores nothing", async () => {
    const prof = synthetic();
    prof.items[0]!.duration = 125;
    await setProfile(prof);
    const p = await project();
    await capture.captureUrl(p.id, `https://www.tiktok.com/@fake.dancer/video/${prof.items[1]!.id}`, { transcribe: false });
    const sourcesBefore = repo.listSourceIds(p.id).length;
    const before = worker.submitted.length;
    const l = await capture.listProfile(p.id, TT_PROFILE, { transcribe: false });
    expect(l).toMatchObject({ status: "listed", platform: "tiktok", kind: "profile", title: "Fake Dancer", listComplete: true });
    expect(l.entries.map((e) => e.id)).toEqual(prof.items.map((it) => it.id));
    expect(l.entries.map((e) => e.known)).toEqual(prof.items.map((_, i) => i === 1));
    expect(l.entries[0]!.durationSec).toBe(125);
    expect(worker.submitted.slice(before).map((j) => j.params.flatList)).toEqual([true]);
    expect(repo.listSourceIds(p.id)).toHaveLength(sourcesBefore);

    // the person's own maximum is no list that TikTok cut short (FR-1006); a slowed-down listing waits for nothing
    const limited = await capture.listProfile(p.id, TT_PROFILE, { transcribe: false, maxItems: 3 });
    expect(limited).toMatchObject({ status: "listed", listComplete: true });
    expect(limited.entries).toHaveLength(3);
    process.env.FAKE_TOOL_MODE = "enumratelimit";
    expect(await capture.listProfile(p.id, TT_PROFILE, { transcribe: false })).toMatchObject({ status: "rate-limited", entries: [] });
    expect(waits).toEqual([]);
  });
});

describe("FR-1072: a post that was saved in part is completed by a later run of its profile", { timeout: 120_000 }, () => {
  /** Three posts of three pictures each; of the second, these do not come. */
  const three = (missing: number[] = []): Profile => ({ ...synthetic("instagram"), items: [12, 11, 10].map((n) => ({ ...item(n, "instagram"), count: 3, ...(n === 11 && missing.length ? { missing } : {}) })) });
  const PART = igId(11);
  const withNew = (prof: Profile): Profile => ({ ...prof, items: [item(13, "instagram"), ...prof.items] });
  const pictures = async (sf: SourceFile) =>
    Promise.all(sf.assets.filter((a) => a.kind === "image").map(async (a) => {
      const raw = await readFile(join(lib.root, a.path));
      return (a.encrypted ? await decryptBytes((id) => ring.get(id), raw) : raw).toString("latin1").slice(-1);
    }));
  const asked = () => worker.submitted.filter((j) => !j.params.flatList).map((j) => /\/(?:p|video)\/([\w-]+)/.exec(j.input)?.[1]);
  const batchFile = async (folder: string, n: number, name: string) => readFile(join(lib.root, folder, "imports", `batch-000${n}`, name), "utf8");
  /** The first run: the post is saved in part. */
  async function first(missing = [2]) {
    await setProfile(three(missing));
    const p = await project();
    const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "completed", created: 2, incomplete: 1 });
    const sf = await byPost(p.id, PART);
    expect(sf.source.availability.status).toBe("incomplete");
    worker.submitted.length = 0;
    return { p, r, sf };
  }

  it("the missing picture comes into its source, in its place; it is no new post, and undoing that run leaves it", async () => {
    const { p, r: before, sf } = await first();
    await setProfile(withNew(three()));
    const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "completed", created: 1, duplicates: 1, incomplete: 0, failed: 0, edited: 0 });
    expect(asked()).toEqual([igId(13), PART]);
    expect(r.items.map((o) => [o.status, o.sourceId])).toEqual([["created", expect.any(String)], ["refreshed", sf.source.id]]);
    const whole = await byPost(p.id, PART);
    expect(whole.source.id).toBe(sf.source.id);
    expect(whole.source.availability).toEqual({ status: "available" });
    expect(await pictures(whole)).toEqual(["1", "2", "3"]);
    expect(whole.source.provenance.importBatchId).toBe(before.batchId);
    const batch = JSON.parse(await batchFile(p.folder, 2, "batch.json")) as { counts: Record<string, number>; countsDetail: unknown; createdSourceIds: string[] };
    expect(batch).toMatchObject({ counts: { created: 1, skipped: 1, failed: 0 }, countsDetail: { createdIncomplete: 0 }, createdSourceIds: [r.items[0]!.sourceId] });

    const u = await undoBatch(repo, p.id, r.batchId!);
    expect(u.removedSources).toBe(1);
    expect(await byPost(p.id, igId(13))).toBeUndefined();
    expect(await byPost(p.id, PART)).toEqual(whole);
    // Whole now: a later run asks for the undone post only.
    worker.submitted.length = 0;
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ created: 1, incomplete: 0 });
    expect(asked()).toEqual([igId(13)]);
  });

  it("still in part: told as such, not as a new post; what came is kept; undoing that run leaves the source", async () => {
    const { p, sf } = await first([2, 3]);
    await setProfile(three([2]));
    const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "completed", created: 0, duplicates: 0, incomplete: 1, failed: 0 });
    expect(r.items).toMatchObject([{ status: "incomplete", sourceId: sf.source.id }]);
    const now = await byPost(p.id, PART);
    expect(await pictures(now)).toEqual(["1", "3"]);
    expect(now.source.availability).toEqual(sf.source.availability);
    expect(JSON.parse(await batchFile(p.folder, 2, "batch.json"))).toMatchObject({ counts: { created: 0 }, countsDetail: { createdIncomplete: 0 }, createdSourceIds: [] });
    expect((await undoBatch(repo, p.id, r.batchId!)).removedSources).toBe(0);
    expect(await byPost(p.id, PART)).toEqual(now);
  });

  it("a picture that the person put on the source stands in for none of the post's: the missing one comes", async () => {
    const { p, sf } = await first();
    const mine = join(tmp, "mine.jpg");
    await writeFile(mine, "fake my photo M");
    await repo.addOriginalAsset(p.id, sf.source.id, { fromPath: mine, kind: "image", ext: "jpg", label: "image added" });
    await setProfile(three());
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ duplicates: 1, incomplete: 0 });
    expect(await pictures(await byPost(p.id, PART))).toEqual(["1", "2", "3", "M"]);
  });

  it.each([
    ["before its turn", igId(13), 0],
    ["while it downloads", PART, 0],
    ["while the run waits after a slow-down", PART, 1],
  ])("the person deletes its source %s: it does not come back, and is no failure", async (_when, at, slow) => {
    const { p, sf } = await first();
    await setProfile(withNew(three()));
    if (slow) await setProfile({ ...withNew(three()), rateLimitAfter: 1 });
    const w = await startToolWorker({ beforeCapture: async (j) => void (!slow && j.input.includes(at) && (await repo.deleteSource(p.id, sf.source.id))) });
    closers.push(() => w.close());
    if (slow) process.env.FAKE_TOOL_MODE = "ratelimit";
    const c = createLinkCapture({
      repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle,
      sleep: async () => {
        if (!repo.listSourceIds(p.id).includes(sf.source.id)) return;
        delete process.env.FAKE_TOOL_MODE;
        await repo.deleteSource(p.id, sf.source.id);
      },
    });
    const progress: Array<[number, number]> = [];
    const r = await c.captureProfile(p.id, IG_PROFILE, { transcribe: false }, (done, total) => progress.push([done, total]));
    expect(r).toMatchObject({ status: "completed", created: 1, duplicates: 0, incomplete: 0, failed: 0 });
    expect(r.items.map((o) => o.status)).toEqual(["created"]);
    expect(progress).toEqual([[1, 2]]);
    expect(await byPost(p.id, PART)).toBeUndefined();
    // Nor by a later run, as for every post that was deleted.
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ created: 0 });
    expect(await byPost(p.id, PART)).toBeUndefined();
  });

  it("the person deletes a source while its edited caption is asked for: the run goes on, for a post in part and for a whole one", async () => {
    for (const id of [PART, igId(12)]) {
      const { p } = await first();
      const sid = (await byPost(p.id, id)).source.id;
      const prof = withNew(three());
      await setProfile({ ...prof, items: prof.items.map((it) => (it.id === id ? { ...it, caption: "Now at the river" } : it)) });
      let deleted = 0;
      const w = await startToolWorker({ beforeCapture: async (j) => void (j.input.includes(id) && !deleted++ && (await repo.deleteSource(p.id, sid))) });
      closers.push(() => w.close());
      const c = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle, sleep: async () => {} });
      expect(await c.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ status: "completed", created: 1, incomplete: 0, failed: 0, edited: 0 });
      expect(deleted).toBeGreaterThan(0);
      expect(await byPost(p.id, id)).toBeUndefined();
    }
  });

  it("slowed down before it comes: the run pauses, the source stays as it was, and the next run completes it", async () => {
    const { p, sf } = await first();
    await setProfile({ ...three(), rateLimitAfter: 0 });
    process.env.FAKE_TOOL_MODE = "ratelimit";
    const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ status: "paused-rate-limited", created: 0, incomplete: 0 });
    expect(waits).toEqual([60_000, 120_000, 240_000]);
    expect(await byPost(p.id, PART)).toEqual(sf);
    delete process.env.FAKE_TOOL_MODE;
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ status: "completed", created: 0, duplicates: 1 });
    expect(await pictures(await byPost(p.id, PART))).toEqual(["1", "2", "3"]);
  });

  it("a run that keeps only the details asks for no missing file; so does one whose post is gone", async () => {
    const { p, sf } = await first();
    await setProfile(three());
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false, metadataOnly: true })).toMatchObject({ status: "completed", created: 0, duplicates: 0, incomplete: 0 });
    expect(await byPost(p.id, PART)).toEqual(sf);
    await setProfile({ ...three(), items: three().items.filter((it) => it.id !== PART) });
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ newlyUnavailable: 1 });
    expect(asked()).toEqual([]);
    // Listed again: first its mark comes back, and the run after that completes it.
    await setProfile(three());
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ reappeared: 1 });
    expect((await byPost(p.id, PART)).source.availability).toEqual(sf.source.availability);
    await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
    expect(await pictures(await byPost(p.id, PART))).toEqual(["1", "2", "3"]);
  });

  it("a caption edited since is recorded as for every known post, and the post is completed", async () => {
    const { p } = await first();
    const prof = three();
    await setProfile({ ...prof, items: prof.items.map((it) => (it.id === PART ? { ...it, caption: "Now at the river" } : it)) });
    expect(await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false })).toMatchObject({ edited: 1, duplicates: 1, created: 0 });
    const sf = await byPost(p.id, PART);
    expect(sf.source.title.variants.map((v) => v.value)).toEqual([expect.stringContaining("Dance number 11"), "Now at the river"]);
    expect(await pictures(sf)).toEqual(["1", "2", "3"]);
  });

  it("saved in part by its own link before: completed by the profile's first run, and not part of its batch", async () => {
    await setProfile(three([2]));
    const p = await project();
    const single = await capture.captureUrl(p.id, `https://www.instagram.com/p/${PART}/`, { transcribe: false });
    expect(single.status).toBe("incomplete");
    await setProfile(three());
    const r = await capture.captureProfile(p.id, IG_PROFILE, { transcribe: false });
    expect(r).toMatchObject({ created: 2, duplicates: 1, incomplete: 0 });
    expect((await undoBatch(repo, p.id, r.batchId!)).removedSources).toBe(3); // the profile and the two new posts
    expect(await pictures(await repo.getSource(p.id, single.sourceId!))).toEqual(["1", "2", "3"]);
  });
});
