import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { HELD_SECRET_NOTE, REQUIRED_FIELDS, newId, recheckSourceFile, type AuditEvent, type SourceFile } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { IndexHandle } from "../index/db.js";
import { rebuildIndex } from "../index/rebuild.js";
import { createIndexSink } from "../index/sink.js";
import { appendJobRecords } from "../job-journal.js";
import { createAttach } from "../import/attach.js";
import { createLibrary, type Library } from "../library.js";
import { HttpClient } from "../lookup/index.js";
import { PolicyDeniedError, type Repo } from "../repo/index.js";
import { addMissingFiles, setProjectTimeZone, updateSourceRechecked } from "../repo/repo.js";
import { decryptBytes } from "../repo/io.js";
import { openTestRepo } from "../repo/testing.js";
import { destroyRaw, retentionDue } from "../retention.js";
import { WorkerClient, WorkerUnavailableError, devWorkerPython, publishSeams, startWorker } from "../worker-client.js";
import { AcknowledgementRequiredError, COOKIES_ACKNOWLEDGEMENT, plainReason, toolMissingReason } from "./errors.js";
import { createLinkCapture, type LinkCapture } from "./link-capture.js";
import { classifyUrl } from "./platforms.js";
import { stripSnapshot } from "./snapshot.js";
import { FAKE_TOOLS_DIR, startToolWorker, type ToolWorker } from "./testing.js";
import { ownTempPlace, type OwnTempPlace } from "../working-copies-testing.js";

const FAST = 2 ** 10;
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [downloader, manual_upload]
`;
const ENC_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
captureMethods: [downloader]
`;
const NO_DOWNLOADER_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [manual_upload]
`;
const RAW_DUE_GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-01-01
captureMethods: [downloader]
`;
const YT = "https://www.youtube.com/watch?v=aoTest00001&si=trackme&utm_source=share";
const YT_CONFLICT = "https://youtu.be/aoTest00002";
const IG = "https://www.instagram.com/p/CfAkEcArO01/?igsh=abcdef";
const TT = "https://www.tiktok.com/@fake.dancer/video/7000000000000000001?is_from_webapp=1";
/** A post with two videos. */
const IG_TWO = "https://www.instagram.com/reel/CrEeLmany0z/";
const TT_PHOTO = "https://www.tiktok.com/@fake.dancer/photo/7000000000000000002";
const LOGIN_SENTENCE = "This post needs a signed-in session. Try again with 'Use my browser session'.";

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let worker: ToolWorker;
let client: WorkerClient;
let capture: LinkCapture;
const savedEnv = { PATH: process.env.PATH, FAKE_TOOL_MODE: process.env.FAKE_TOOL_MODE, FAKE_ARGV_FILE: process.env.FAKE_ARGV_FILE, FAKE_FIXTURE: process.env.FAKE_FIXTURE, FAKE_REFUSED_CAPTIONS: process.env.FAKE_REFUSED_CAPTIONS };
const closers: Array<() => Promise<void> | void> = [];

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

async function auditEvents(projectFolder: string): Promise<AuditEvent[]> {
  const dir = join(lib.root, projectFolder, "audit");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  }
  return out;
}

async function project(gov = GOV, encrypted = false) {
  const { project } = await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: gov, encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false } });
  return project;
}

const fileOf = (sf: SourceFile, kind: string) => sf.assets.filter((a) => a.kind === kind);
const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
/** A source's captions: the language in the file's name, and the platform's name of the track; "by a machine" when one made it. */
const captionLangs = (sf: SourceFile) =>
  fileOf(sf, "platform-captions").map((a) => [/ - platform-captions - (\S+) - platform - modified .*\.vtt$/.exec(base(a.path))?.[1], a.derivation?.params.track, ...(a.derivation?.params.automatic ? ["by a machine"] : [])].join(" ")).sort();

/** The test's own temporary place: its helper jobs' working copies lie there (decision 38 b). */
let temp: OwnTempPlace;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-capture-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedEnv.PATH ?? ""}`;
  delete process.env.FAKE_TOOL_MODE;
  delete process.env.FAKE_NO_SIGN_IN;
  delete process.env.FAKE_ARGV_FILE;
  delete process.env.FAKE_FIXTURE;
  delete process.env.FAKE_REFUSED_CAPTIONS;
  worker = await startToolWorker();
  client = new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 });
  capture = createLinkCapture({ repo, worker: client, index: handle });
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

describe("classifyUrl", () => {
  const cases: Array<[string, ReturnType<typeof classifyUrl>]> = [
    ["https://www.youtube.com/watch?v=aoTest00001&si=abc&utm_source=x&feature=share", { platform: "youtube", kind: "video", canonicalUrl: "https://www.youtube.com/watch?v=aoTest00001", postId: "aoTest00001" }],
    ["https://m.youtube.com/watch?v=aoTest00001&list=PLfake123&index=2", { platform: "youtube", kind: "video", canonicalUrl: "https://www.youtube.com/watch?v=aoTest00001&list=PLfake123", postId: "aoTest00001" }],
    ["https://youtu.be/aoTest00001?si=xyz", { platform: "youtube", kind: "video", canonicalUrl: "https://www.youtube.com/watch?v=aoTest00001", postId: "aoTest00001" }],
    ["https://www.youtube.com/shorts/aoShort0001?feature=share", { platform: "youtube", kind: "short", canonicalUrl: "https://www.youtube.com/shorts/aoShort0001", postId: "aoShort0001" }],
    ["https://www.youtube.com/playlist?list=PLfake123&si=x", { platform: "youtube", kind: "playlist", canonicalUrl: "https://www.youtube.com/playlist?list=PLfake123" }],
    ["https://www.youtube.com/@amatest_fake/videos", { platform: "youtube", kind: "profile", canonicalUrl: "https://www.youtube.com/@amatest_fake", handle: "@amatest_fake" }],
    ["https://www.youtube.com/channel/UCfakeChannel000000000001", { platform: "youtube", kind: "profile", canonicalUrl: "https://www.youtube.com/channel/UCfakeChannel000000000001" }],
    ["https://www.instagram.com/p/CfAkEcArO01/?igsh=abcdef", { platform: "instagram", kind: "post", canonicalUrl: "https://www.instagram.com/p/CfAkEcArO01/", postId: "CfAkEcArO01" }],
    ["https://instagram.com/reel/CrEeL000001", { platform: "instagram", kind: "reel", canonicalUrl: "https://www.instagram.com/reel/CrEeL000001/", postId: "CrEeL000001" }],
    ["https://www.instagram.com/reels/CrEeL000001/?igsh=x", { platform: "instagram", kind: "reel", canonicalUrl: "https://www.instagram.com/reel/CrEeL000001/", postId: "CrEeL000001" }],
    ["https://www.instagram.com/stories/highlights/17900000000000001/", { platform: "instagram", kind: "story-highlight", canonicalUrl: "https://www.instagram.com/stories/highlights/17900000000000001/", postId: "17900000000000001" }],
    ["https://www.instagram.com/fake_photographer/?hl=en", { platform: "instagram", kind: "profile", canonicalUrl: "https://www.instagram.com/fake_photographer/", handle: "fake_photographer" }],
    ["https://www.tiktok.com/@fake.dancer/video/7000000000000000001?is_from_webapp=1&sender_device=pc", { platform: "tiktok", kind: "video", canonicalUrl: "https://www.tiktok.com/@fake.dancer/video/7000000000000000001", postId: "7000000000000000001", handle: "@fake.dancer" }],
    ["https://www.tiktok.com/@fake.dancer", { platform: "tiktok", kind: "profile", canonicalUrl: "https://www.tiktok.com/@fake.dancer", handle: "@fake.dancer" }],
    ["https://vm.tiktok.com/ZMfake123/", { platform: "tiktok", kind: "unknown", canonicalUrl: "https://vm.tiktok.com/ZMfake123/" }],
    ["https://example.org/page?utm_source=x&id=5&fbclid=abc#frag", { platform: "other", kind: "unknown", canonicalUrl: "https://example.org/page?id=5" }],
    ["not a url", { platform: "other", kind: "unknown", canonicalUrl: "not a url" }],
  ];
  it.each(cases)("%s", (url, expected) => {
    expect(classifyUrl(url)).toEqual(expected);
  });
});

describe("stripSnapshot", () => {
  it("drops formats, http_headers, requested_*, cookies, local paths and any cookie/token/auth/header key, recursively", () => {
    const s = stripSnapshot({
      id: "x", title: "t", formats: [], http_headers: {}, requested_formats: [], requested_downloads: [], cookies: "c",
      _filename: "/home/a/b", filepath: "/home/a/b", nested: { csrf_token: "t", Authorization: "a", ok: 1, list: [{ set_cookie: "x", keep: 2 }] },
    });
    expect(s).toEqual({ id: "x", title: "t", nested: { ok: 1, list: [{ keep: 2 }] } });
  });

  it("FR-1034: what a platform says about the signed-in person is dropped; the post's counts, the person's own counts and the channel owner's heart stay", () => {
    const s = stripSnapshot({
      audience: "besties", subscription: "subscribers", liked: true, has_liked: false, hasLiked: true, digged: true, collected: false, saved: true, viewer_has_saved: true,
      likes: 3, like_count: 4, following: 12, comment: { text: "t", is_favorited: true },
      stats: { diggCount: 10, collectCount: 5 }, author: { uniqueId: "a", relation: 2 },
      user: {
        username: "b", follower_count: 7, following_count: 8, count_followed: 9, count_saved: 0, count_mutual: 2, mutual_followers_count: 2, following: true, followed_by_viewer: true,
        profile_context_links_with_user_ids: [{ username: "c" }], friendship_status: { following: true, is_bestie: false },
      },
    });
    expect(s).toEqual({
      likes: 3, like_count: 4, following: 12, comment: { text: "t", is_favorited: true },
      stats: { diggCount: 10, collectCount: 5 }, author: { uniqueId: "a" },
      user: { username: "b", follower_count: 7, following_count: 8, count_followed: 9 },
    });
  });

  it("an address in the metadata that cannot be decoded is kept without its query; the rest is stripped as usual (R379, WB1 I4)", () => {
    const s = stripSnapshot({ uploader_url: "https://www.tiktok.com/@%ZZ?x=1", channel_url: "https://www.youtube.com/@%E0%A4%A", webpage_url: "https://www.tiktok.com/@%ZZ/video/123", title: "t" });
    expect(s).toEqual({ uploader_url: "https://www.tiktok.com/@%ZZ", channel_url: "https://www.youtube.com/@%E0%A4%A", webpage_url: "https://www.tiktok.com/@%ZZ/video/123", title: "t" });
  });
});

describe("captureUrl", () => {
  it("captures a YouTube video: media, info JSON, thumbnail, platform captions, transcript, downloader provenance, verified fields", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" });
    expect(out).toMatchObject({ url: YT, status: "created" });
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.type).toBe("video");
    expect(sf.source.title.variants).toEqual([{ lang: "en", kind: "original", value: "Market day in Kumasi: a walk through the stalls" }]);
    expect(sf.source.creators).toEqual([{ literal: "Ama Test Channel", role: "channel", handle: "@amatest_fake" }]);
    expect(sf.source.issued).toBe("2020-11-09");
    expect(sf.source.identifiers).toEqual({ platform: "youtube", platformPostId: "aoTest00001", url: "https://www.youtube.com/watch?v=aoTest00001" });

    const originals = sf.assets.filter((a) => a.role === "original");
    expect(originals.map((a) => a.kind).sort()).toEqual(["platform-metadata", "thumbnail", "video"]);
    expect(base(fileOf(sf, "video")[0]!.path)).toMatch(/\.mp4$/);
    // The author's captions, and the automatic one in the language that is spoken; no machine translation (FR-1025).
    expect(captionLangs(sf)).toEqual(["en en", "en en-orig by a machine"]);
    for (const c of fileOf(sf, "platform-captions")) expect(c.derivation).toMatchObject({ provider: "platform", parents: [fileOf(sf, "video")[0]!.id] });
    const transcripts = fileOf(sf, "transcript");
    const vtt = transcripts.find((a) => a.path.endsWith(".vtt"))!;
    const json = transcripts.find((a) => a.path.endsWith(".json"))!;
    expect(base(vtt.path)).toMatch(/ - transcript - en - whisper-tiny - modified \d{4}-\d{2}-\d{2} \d{4}\.vtt$/);
    expect(base(json.path)).toBe(base(vtt.path).replace(/\.vtt$/, ".json"));
    expect(vtt.metadata?.flaggedSegments).toBe(1);
    expect(json.metadata?.flaggedSegments).toBe(1);
    expect(vtt.derivation).toMatchObject({ operation: "transcribe", model: "tiny", ranAt: "local", parents: [fileOf(sf, "video")[0]!.id] });

    const prov = sf.source.provenance;
    expect(prov.captureMethod).toBe("downloader");
    expect(prov.tool).toEqual({ name: "yt-dlp", version: "2026.10.22" });
    expect(prov.originalUrl).toBe("https://www.youtube.com/watch?v=aoTest00001");
    for (const a of originals) expect(prov.fileHashes[a.id]).toBe(a.sha256);
    for (const f of REQUIRED_FIELDS.video) expect([f, sf.verification[f]?.status]).toEqual([f, "verified"]);
    expect(sf.fieldEvidence.find((e) => e.field === "/issued")).toMatchObject({ source: { kind: "platform-json", ref: "/timestamp" } });

    // the worker got the canonical URL, never the tracking parameters
    const dl = worker.submitted.find((j) => j.type === "capture.download")!;
    expect(dl.input).toBe("https://www.youtube.com/watch?v=aoTest00001");
    expect(dl.params).toMatchObject({ tool: "yt-dlp" });
    // exactly one audited capture decision
    expect((await auditEvents(p.folder)).filter((e) => e.action === "capture")).toHaveLength(1);
    // the work folder is gone
    expect((await readdir(join(lib.root, ".tmp")).catch(() => [] as string[])).filter((n) => n.startsWith("capture-") || n.startsWith("worker-"))).toEqual([]);
  });

  it("stores the platform snapshot without http_headers, cookies, formats or tokens", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, YT, { transcribe: false });
    const sf = await repo.getSource(p.id, out.sourceId!);
    const snap = sf.source.provenance.platformSnapshot as Record<string, unknown>;
    for (const k of ["http_headers", "cookies", "formats", "requested_formats", "requested_downloads", "requested_subtitles", "_filename", "filepath"]) expect(snap).not.toHaveProperty(k);
    expect(snap.player).toEqual({ client: "web" });
    const meta = fileOf(sf, "platform-metadata")[0]!;
    const text = await readFile(join(lib.root, meta.path), "utf8");
    expect(JSON.parse(text)).toMatchObject({ id: "aoTest00001", title: "Market day in Kumasi: a walk through the stalls" });
    for (const secret of ["fake-secret-cookie", "SECRET", "fake-visitor-token", "Bearer", "/home/someone"]) expect(text).not.toContain(secret);
    expect(JSON.stringify(sf)).not.toContain("fake-secret-cookie");
  });

  it("a second capture of the same post is a duplicate; with refreshIfExists it adds a dated snapshot", async () => {
    const p = await project();
    const first = await capture.captureUrl(p.id, YT, { transcribe: false });
    const jobs = worker.submitted.length;
    const again = await capture.captureUrl(p.id, "https://youtu.be/aoTest00001", { transcribe: false });
    expect(again).toMatchObject({ status: "duplicate", sourceId: first.sourceId });
    expect(worker.submitted.length).toBe(jobs); // known post id: nothing downloaded
    expect(repo.listSourceIds(p.id)).toHaveLength(1);

    const refreshed = await capture.captureUrl(p.id, YT, { transcribe: false, refreshIfExists: true });
    expect(refreshed).toMatchObject({ status: "refreshed", sourceId: first.sourceId });
    expect(worker.submitted.at(-1)!.params).toMatchObject({ metadataOnly: true });
    const sf = await repo.getSource(p.id, first.sourceId!);
    const snaps = fileOf(sf, "platform-metadata");
    expect(snaps).toHaveLength(2);
    expect(snaps.every((a) => a.role === "original" && typeof a.metadata?.capturedAt === "string")).toBe(true);
    expect(base(snaps[1]!.path)).toMatch(/platform-metadata \d{4}-\d{2}-\d{2} \d{4} UTC\.json$/);
    expect(fileOf(sf, "video")).toHaveLength(1);
    expect(repo.listSourceIds(p.id)).toHaveLength(1);
  });

  // FR-807, decision 37 (c) (R824): a refreshed snapshot's label is "platform-metadata YYYY-MM-DD HHMM UTC": the UTC
  // day and time, saying so; neither the project's time zone nor the computer's enters (at 10:30 UTC on 3 December it is the 4th in Kiritimati, the 2nd in Pago Pago).
  for (const c of [
    { what: "a Pago Pago computer, the project set to Pacific/Kiritimati", at: "2026-12-03T10:30:00.000Z", tz: "Pacific/Pago_Pago", zone: "Pacific/Kiritimati", stamp: "2026-12-03 1030 UTC" },
    { what: "a Kiritimati computer, the project set to Pacific/Pago_Pago", at: "2026-12-03T10:30:00.000Z", tz: "Pacific/Kiritimati", zone: "Pacific/Pago_Pago", stamp: "2026-12-03 1030 UTC" },
    { what: "a Chicago computer at 20:00 on 3 December", at: "2026-12-04T02:00:00.000Z", tz: "America/Chicago", zone: null, stamp: "2026-12-04 0200 UTC" },
  ]) {
    it(`FR-807: ${c.what} labels a refreshed snapshot "platform-metadata ${c.stamp}"`, async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(c.at) });
      onTestFinished(() => void vi.useRealTimers());
      const r = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", tz: c.tz, index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
      const cap = createLinkCapture({ repo: r, worker: new WorkerClient({ repo: r, worker, index: { db: handle.db }, pollMs: 5 }), index: handle });
      const { project: p } = await r.createProject({ name: "Zone", governanceYaml: GOV, encryption: { enabled: false } });
      if (c.zone) await setProjectTimeZone(r, p.id, c.zone);
      const first = await cap.captureUrl(p.id, YT, { transcribe: false });
      expect(await cap.captureUrl(p.id, YT, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed" });
      const snaps = fileOf(await r.getSource(p.id, first.sourceId!), "platform-metadata");
      expect(snaps).toHaveLength(2);
      // The stored instant stays the UTC text it is.
      expect(snaps[1]!.metadata?.capturedAt).toBe(c.at);
      expect(base(snaps[1]!.path)).toMatch(new RegExp(` - platform-metadata ${c.stamp}\\.json$`, "u"));
    });
  }

  it("FR-807: a capture and a refreshed snapshot take their instant and their label from the repository's clock, one reading each", async () => {
    let now = new Date("2026-12-04T02:00:00.000Z"); // the real clock is elsewhere
    const r = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", tz: "America/Chicago", clock: () => now, index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
    const cap = createLinkCapture({ repo: r, worker: new WorkerClient({ repo: r, worker, index: { db: handle.db }, pollMs: 5 }), index: handle });
    const { project: p } = await r.createProject({ name: "Clock", governanceYaml: GOV, encryption: { enabled: false } });
    const first = await cap.captureUrl(p.id, YT, { transcribe: false });
    expect((await r.getSource(p.id, first.sourceId!)).source.provenance.capturedAt).toBe("2026-12-04T02:00:00.000Z");
    now = new Date("2026-12-04T03:15:00.000Z");
    expect(await cap.captureUrl(p.id, YT, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed" });
    const snaps = fileOf(await r.getSource(p.id, first.sourceId!), "platform-metadata");
    expect(snaps[1]!.metadata?.capturedAt).toBe("2026-12-04T03:15:00.000Z");
    expect(base(snaps[1]!.path)).toMatch(/ - platform-metadata 2026-12-04 0315 UTC\.json$/u);
  });

  it("finds duplicates without an index by reading the project's sources", async () => {
    const p = await project();
    const first = await capture.captureUrl(p.id, YT, { transcribe: false });
    const noIndex = createLinkCapture({ repo, worker: client });
    expect(await noIndex.captureUrl(p.id, YT, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: first.sourceId });
  });

  it("captures an Instagram carousel with gallery-dl as one source with three image originals", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, IG, { transcribe: "project-default" });
    expect(out.status).toBe("created");
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.type).toBe("social-post");
    expect(fileOf(sf, "image")).toHaveLength(3);
    expect(fileOf(sf, "platform-metadata")).toHaveLength(1);
    expect(sf.source.provenance.tool).toEqual({ name: "gallery-dl", version: "1.30.10" });
    expect(sf.source.title.variants[0]).toEqual({ lang: "und", kind: "original", value: "Three views of the synthetic river market" });
    expect(sf.source.creators).toEqual([{ literal: "Fake Photographer", role: "uploader", handle: "fake_photographer" }]);
    expect(sf.source.identifiers).toMatchObject({ platform: "instagram", platformPostId: "CfAkEcArO01", url: "https://www.instagram.com/p/CfAkEcArO01/" });
    for (const f of REQUIRED_FIELDS["social-post"]) expect([f, sf.verification[f]?.status]).toEqual([f, "verified"]);
    expect(worker.submitted.find((j) => j.type === "capture.download")!.params).toMatchObject({ tool: "gallery-dl" });
    expect(worker.submitted.some((j) => j.type === "audio.transcribe")).toBe(false); // project default: off
  });

  it("FR-1036: the pictures of a post are stored in the order the post shows them, with the details of the first; a song comes last", async () => {
    const p = await project();
    for (const [url, song] of [[IG, false], [TT_PHOTO, true]] as const) {
      const out = await capture.captureUrl(p.id, url, { transcribe: false });
      const sf = await repo.getSource(p.id, out.sourceId!);
      const media = sf.assets.filter((a) => a.role === "original" && a.kind !== "platform-metadata");
      const texts = await Promise.all(media.map(async (a) => (await readFile(join(lib.root, a.path))).toString("latin1").replace(/^\W*(ÿØÿà )?/, "")));
      expect(texts).toEqual(["fake jpeg 1", "fake jpeg 2", "fake jpeg 3", ...(song ? ["ID3 fake song"] : [])]);
      const [meta] = fileOf(sf, "platform-metadata");
      expect(JSON.parse(await readFile(join(lib.root, meta!.path), "utf8"))).toMatchObject({ num: 1, ...(song ? { type: "image" } : { tagged_users: [{ username: "fake_tagged_person" }] }) });
      // A later look at the post keeps the details of the same picture.
      expect(await capture.captureUrl(p.id, url, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed" });
      const later = fileOf(await repo.getSource(p.id, out.sourceId!), "platform-metadata").find((a) => a.id !== meta!.id)!;
      expect(JSON.parse(await readFile(join(lib.root, later.path), "utf8"))).toMatchObject({ num: 1 });
    }
  });

  it("FR-1036: a TikTok picture post without a caption is named after its pictures, not after its song", async () => {
    process.env.FAKE_NO_CAPTION = "1";
    onTestFinished(() => void delete process.env.FAKE_NO_CAPTION);
    const p = await project();
    const out = await capture.captureUrl(p.id, TT_PHOTO, { transcribe: false });
    expect(out.status).toBe("created");
    expect((await repo.getSource(p.id, out.sourceId!)).source.title.variants[0]!.value).toBe("TikTok photo #7000000000000000002");
  });

  it("a post without a caption has its platform and number as its title, and is not in the review queue for that", async () => {
    process.env.FAKE_NO_CAPTION = "1";
    onTestFinished(() => void delete process.env.FAKE_NO_CAPTION);
    const p = await project();
    const out = await capture.captureUrl(p.id, IG, { transcribe: false });
    expect(out.status).toBe("created");
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.title.variants).toEqual([{ lang: "und", kind: "original", value: "instagram post CfAkEcArO01" }]);
    for (const f of REQUIRED_FIELDS["social-post"]) expect([f, sf.verification[f]?.status]).toEqual([f, "verified"]);
    // The platform's own details are stored as they came: no title was in them.
    expect(JSON.parse(await readFile(join(lib.root, fileOf(sf, "platform-metadata")[0]!.path), "utf8"))).not.toHaveProperty("title");
  });

  it("titles a TikTok from the caption's first line; an invalid language tag becomes und", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, TT, { transcribe: false });
    expect(out.status).toBe("created");
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.type).toBe("video");
    expect(sf.source.title.variants[0]).toEqual({ lang: "und", kind: "original", value: "Learning the river dance #fyp" });
    expect(sf.source.creators).toEqual([{ literal: "Fake Dancer", role: "uploader", handle: "fake.dancer" }]);
    for (const f of REQUIRED_FIELDS.video) expect([f, sf.verification[f]?.status]).toEqual([f, "verified"]);
  });

  it("a login wall fails with the plain-language reason and saves nothing", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "login";
    const out = await capture.captureUrl(p.id, YT, { transcribe: false });
    // The stand-in gives the platform's own words as the worker does (R674 B), cut where yt-dlp speaks.
    expect(out).toEqual({ url: YT, status: "failed", errorCode: "LOGIN_REQUIRED", reason: LOGIN_SENTENCE, platformReason: "Sign in to confirm you’re not a bot." });
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("a picture post that Instagram answers with its sign-in page needs a sign-in (FR-1029)", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "login";
    const out = await capture.captureUrl(p.id, IG, { transcribe: false });
    expect(out).toEqual({ url: IG, status: "failed", errorCode: "LOGIN_REQUIRED", reason: LOGIN_SENTENCE });
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("a TikTok picture post that is gone, needs a sign-in or is closed here says so, although the tool ends with status 0 (FR-1029)", async () => {
    const p = await project();
    const TTP = "https://www.tiktok.com/@fake.dancer/photo/7000000000000000002";
    for (const [mode, code] of [["ttgone", "NOT_FOUND_OR_REMOVED"], ["ttlogin", "LOGIN_REQUIRED"], ["ttregion", "GEO_BLOCKED"]] as const) {
      process.env.FAKE_TOOL_MODE = mode;
      expect(await capture.captureUrl(p.id, TTP, { transcribe: false })).toEqual({ url: TTP, status: "failed", errorCode: code, reason: plainReason(code) });
    }
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("a picture that Instagram gives no address for makes the post incomplete, with the plain sentence (FR-1029)", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "missingmedia";
    const out = await capture.captureUrl(p.id, IG, { transcribe: false });
    expect(out).toMatchObject({ status: "incomplete", reason: "Only part of this post was saved." });
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.availability).toMatchObject({ status: "incomplete", reason: "Only part of this post was saved." });
    expect(fileOf(sf, "image")).toHaveLength(2);
  });

  it("a disk that becomes full in the middle of a picture post keeps nothing of it (FR-1029)", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "diskfull";
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toEqual({ url: IG, status: "failed", errorCode: "DISK_FULL", reason: plainReason("DISK_FULL") });
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("video tools that are there but cannot start: the silent video is not saved, the missing tool is named (FR-1029)", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "unjoined";
    const out = await capture.captureUrl(p.id, YT, { transcribe: false });
    expect(out).toMatchObject({ status: "failed", errorCode: "TOOL_NOT_INSTALLED", tool: "ffmpeg", reason: toolMissingReason("ffmpeg") });
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("the record says 'signed in' only when the browser's sign-in was used (FR-1032)", async () => {
    const p = await project();
    await repo.acknowledge(p.id, "cookies");
    const other = await project();
    await repo.acknowledge(other.id, "cookies");
    const accessOf = async (url: string, id = p.id) => {
      const out = await capture.captureUrl(id, url, { transcribe: false, cookiesFromBrowser: "chrome" });
      expect(out.status).toBe("created");
      const { access, legal } = (await repo.getSource(id, out.sourceId!)).source.provenance;
      return [access, legal.status];
    };
    expect(await accessOf(IG)).toEqual(["signed-in-session", "unknown"]);
    expect(await accessOf(YT, other.id)).toEqual(["signed-in-session", "unknown"]);
    process.env.FAKE_NO_SIGN_IN = "1"; // the Mac refuses the password, or nobody is signed in there
    expect(await accessOf(YT)).toEqual(["public", "public"]); // YouTube itself says "public"
    expect(await accessOf("https://www.tiktok.com/@fake.dancer/photo/7000000000000000002")).toEqual(["public", "unknown"]);
  });

  it("FR-665: a link whose address held a secret the app does not keep: its fetch's failure says so; the secret is kept nowhere", async () => {
    const p = await project();
    const SECRET = "SeCrEtVaLuE0123456789abcdefXYZ";
    const held = `https://ana:hunter2pass@www.youtube.com/watch?v=aoTest00001&access_token=${SECRET}`;
    process.env.FAKE_TOOL_MODE = "login";
    const out = await capture.captureUrl(p.id, held, { transcribe: false });
    expect(out).toMatchObject({ status: "failed", errorCode: "LOGIN_REQUIRED", heldSecret: true, reason: `${LOGIN_SENTENCE} ${HELD_SECRET_NOTE}` });
    // The same in a queue of links.
    const [queued] = await capture.captureUrls(p.id, [held], { transcribe: false });
    expect(queued).toMatchObject({ status: "failed", heldSecret: true, reason: `${LOGIN_SENTENCE} ${HELD_SECRET_NOTE}` });
    // An address that held nothing secret: the failure's sentence alone.
    const plain = await capture.captureUrl(p.id, YT, { transcribe: false });
    expect(plain).toMatchObject({ status: "failed", reason: LOGIN_SENTENCE });
    expect(plain).not.toHaveProperty("heldSecret");
    // A failure that is not the fetch's (no media helper): no note.
    const noWorker = createLinkCapture({ repo, worker: { submit: () => Promise.reject(new WorkerUnavailableError("x")) } as unknown as WorkerClient });
    const down = await noWorker.captureUrl(p.id, held, { transcribe: false });
    expect(down).toMatchObject({ status: "failed", errorCode: "WORKER_UNAVAILABLE" });
    expect(down).not.toHaveProperty("heldSecret");
    // Succeeding: nothing said.
    delete process.env.FAKE_TOOL_MODE;
    const ok = await capture.captureUrl(p.id, held, { transcribe: false });
    expect(ok.status).toBe("created");
    expect(ok).not.toHaveProperty("heldSecret");
    expect(ok.reason ?? "").not.toContain(HELD_SECRET_NOTE);
    // What was removed is nowhere in the library (its journals, audit logs and sources).
    for (const e of await readdir(lib.root, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const text = await readFile(join(e.parentPath, e.name), "latin1");
      for (const bad of [SECRET, "hunter2pass"]) expect(text.includes(bad), `${e.name}: ${bad}`).toBe(false);
    }
  });

  it("FR-1025: a live stream's chat is not asked for; the author's second track of a language keeps the language and its name", async () => {
    const p = await project();
    const listed: string[][] = [];
    const submit = client.submit.bind(client);
    vi.spyOn(client, "submit").mockImplementation(async (...args) => {
      const r = await submit(...args);
      listed.push((r.meta.files as string[]).map(base).sort());
      return r;
    });
    const out = await capture.captureUrl(p.id, YT_CONFLICT, { transcribe: false });
    expect(listed).toEqual([["aoTest00002.en-nP7-2PuUl7o.vtt", "aoTest00002.en.vtt", "aoTest00002.mp4"]]);
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(captionLangs(sf)).toEqual(["en en", "en en-nP7-2PuUl7o"]);
    expect(fileOf(sf, "platform-captions").map((a) => a.derivation!.params.name).sort()).toEqual(["English", "English - Commentary"]);
  });

  it("FR-1025: a stream that is live now is not waited for: nothing is stored, with the general sentence", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "live";
    expect(await capture.captureUrl(p.id, YT, { transcribe: false })).toEqual({ url: YT, status: "failed", errorCode: "NOTHING_SAVED", reason: "The downloader finished but saved no media or platform data for this link." });
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  describe("FR-1025: a refused caption never costs the video", () => {
    it.each([
      ["the machine translations", "translated", ["en en", "en en-orig by a machine"]],
      ["the author's caption", "en", ["en en-orig by a machine"]],
      ["the automatic caption", "en-orig", ["en en"]],
      ["every caption", "translated,en,en-orig", []],
    ])("YouTube refuses %s: the video is saved, and nothing is said", async (_what, refused, langs) => {
      process.env.FAKE_REFUSED_CAPTIONS = refused;
      const p = await project();
      const out = await capture.captureUrl(p.id, YT, { transcribe: false });
      expect(out).toEqual({ url: YT, status: "created", sourceId: expect.any(String) });
      const sf = await repo.getSource(p.id, out.sourceId!);
      expect(fileOf(sf, "video")).toHaveLength(1);
      expect(captionLangs(sf)).toEqual(langs);
      expect(sf.source.availability.status).toBe("available");
    });

    it("a refresh asks for no captions, so refused ones do not stop it", async () => {
      const p = await project();
      const first = await capture.captureUrl(p.id, YT, { transcribe: false });
      process.env.FAKE_REFUSED_CAPTIONS = "translated,en,en-orig";
      expect(await capture.captureUrl(p.id, YT, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed", sourceId: first.sourceId });
      const sf = await repo.getSource(p.id, first.sourceId!);
      expect(fileOf(sf, "platform-metadata")).toHaveLength(2);
      expect(captionLangs(sf)).toEqual(["en en", "en en-orig by a machine"]);
    });
  });

  it.each(["partial", "partial-first"])("a partial download (media saved, and an error) creates an incomplete source (%s)", async (mode) => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = mode; // the second of the post's two videos is refused, or the first
    const out = await capture.captureUrl(p.id, IG_TWO, { transcribe: false });
    expect(out).toMatchObject({ status: "incomplete", errorCode: "RATE_LIMITED" });
    expect(out.reason).toMatch(/^Only part of this post was saved\./);
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.availability).toMatchObject({ status: "incomplete", reason: out.reason });
    expect(fileOf(sf, "video")).toHaveLength(1);
  });

  it("a picture post whose second picture was slowed down or cut off is not saved in part; one whose picture was refused is (FR-1029)", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "partial";
    for (const code of ["RATE_LIMITED", "NETWORK_LOST"]) {
      expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toEqual({ url: IG, status: "failed", errorCode: code, reason: plainReason(code) });
      expect(repo.listSourceIds(p.id)).toEqual([]);
      process.env.FAKE_TOOL_MODE = "partialnetwork";
    }
    process.env.FAKE_TOOL_MODE = "partialrefused";
    const out = await capture.captureUrl(p.id, IG, { transcribe: false });
    expect(out).toMatchObject({ status: "incomplete", errorCode: "EXTRACTOR_ERROR", reason: `Only part of this post was saved. ${plainReason("EXTRACTOR_ERROR")}` });
    expect(fileOf(await repo.getSource(p.id, out.sourceId!), "image")).toHaveLength(2);
  });

  it("using the browser session needs the one-time acknowledgement, which is recorded and audited", async () => {
    const p = await project();
    const argv = join(tmp, "argv.json");
    process.env.FAKE_ARGV_FILE = argv;
    const err = await capture.captureUrl(p.id, YT, { transcribe: false, cookiesFromBrowser: "firefox" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AcknowledgementRequiredError);
    expect((err as AcknowledgementRequiredError).explanation).toBe(
      "Using your browser's signed-in session lets the downloader see what you can see. Platforms may restrict or suspend accounts they detect using automated tools. This choice is recorded in the project's audit log.",
    );
    expect(COOKIES_ACKNOWLEDGEMENT).toBe((err as AcknowledgementRequiredError).explanation);
    expect(worker.submitted).toEqual([]);

    await repo.acknowledge(p.id, "cookies");
    expect(repo.getProject(p.id).captureAcknowledgements?.cookies).toMatchObject({ by: "tester" });
    const out = await capture.captureUrl(p.id, YT, { transcribe: false, cookiesFromBrowser: "firefox" });
    expect(out.status).toBe("created");
    expect(JSON.parse(await readFile(argv, "utf8"))).toEqual(expect.arrayContaining(["--cookies-from-browser", "firefox"]));
    const ack = (await auditEvents(p.folder)).filter((e) => e.details?.op === "project.acknowledge.cookies");
    expect(ack).toHaveLength(1);
    expect(ack[0]!.entity).toEqual({ type: "project", id: p.id });
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.provenance.legal.status).toBe("unknown"); // seen through a signed-in session
  });

  it("a project without the downloader capture method denies (PolicyDeniedError, audited once, nothing downloaded)", async () => {
    const p = await project(NO_DOWNLOADER_GOV);
    await expect(capture.captureUrl(p.id, YT, { transcribe: false })).rejects.toBeInstanceOf(PolicyDeniedError);
    const deny = (await auditEvents(p.folder)).filter((e) => e.decision?.result === "deny");
    expect(deny).toHaveLength(1);
    expect(deny[0]!.action).toBe("capture");
    expect(worker.submitted).toEqual([]);
  });

  it("an upload_date that disagrees with the timestamp needs review: /issued conflict, review file and index row", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, YT_CONFLICT, { transcribe: false });
    expect(out.status).toBe("needs-review");
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.verification["/issued"]!.status).toBe("conflict");
    expect(sf.source.provenance.identification?.confidence).toBeLessThanOrEqual(0.6);
    const lines = (await readFile(join(lib.root, p.folder, "review", "pending.jsonl"), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]!) as { id: string; sourceId: string; status: string; fields: Record<string, string>; reasons: string[] };
    expect(entry).toMatchObject({ sourceId: out.sourceId, status: "pending", kind: "verification", fields: { "/issued": "conflict" } });
    const rows = () => handle.db.prepare("SELECT id, source_id, kind, status FROM review_items").all();
    expect(rows()).toEqual([{ id: entry.id, source_id: out.sourceId, kind: "verification", status: "pending" }]);

    // the file is the record: a rebuild restores the row from it
    handle.db.prepare("DELETE FROM review_items").run();
    await rebuildIndex(handle, ring, lib);
    expect(rows()).toEqual([{ id: entry.id, source_id: out.sourceId, kind: "verification", status: "pending" }]);
  });

  it("an encrypted project gets encrypted files and a sealed review file; the index row has no reasons", async () => {
    const p = await project(ENC_GOV, true);
    const out = await capture.captureUrl(p.id, YT_CONFLICT, { transcribe: true, transcribeModel: "tiny" });
    expect(out.status).toBe("needs-review");
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.assets.length).toBeGreaterThan(3);
    for (const a of sf.assets) {
      expect(a.encrypted).toBe(true);
      const raw = await readFile(join(lib.root, a.path));
      expect(raw.includes(Buffer.from("aoTest00002"))).toBe(false);
      const plain = await decryptBytes((id) => ring.get(id), raw);
      expect(createHash("sha256").update(plain).digest("hex")).toBe(a.sha256);
    }
    const text = await readFile(join(lib.root, p.folder, "review", "pending.jsonl"), "utf8");
    for (const s of ["Harvest", "Ama Test", "issued", out.sourceId!]) expect(text).not.toContain(s);
    const row = handle.db.prepare("SELECT payload_json FROM review_items").get() as { payload_json: string };
    expect(JSON.parse(row.payload_json)).toEqual({ fields: { "/issued": "conflict" } });
    // locked: the sealed file cannot be read, so a rebuild keeps the row it had
    repo.lockProject(p.id);
    await rebuildIndex(handle, ring, lib);
    expect(handle.db.prepare("SELECT source_id FROM review_items").all()).toEqual([{ source_id: out.sourceId }]);
    // unlocked: rebuilt from the file
    await repo.unlockProject(p.id, "pw");
    handle.db.prepare("DELETE FROM review_items").run();
    await rebuildIndex(handle, ring, lib);
    expect(handle.db.prepare("SELECT source_id, payload_json FROM review_items").all()).toEqual([{ source_id: out.sourceId, payload_json: JSON.stringify({ fields: { "/issued": "conflict" } }) }]);
  });

  it("transcribeSource transcribes a stored source, keeps the transcript with it and leaves no work folder behind", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, YT, { transcribe: false });
    const before = await repo.getSource(p.id, out.sourceId!);
    expect(before.assets.some((a) => a.kind === "transcript")).toBe(false);
    const r = await capture.transcribeSource(p.id, out.sourceId!, { model: "small", language: "en" });
    expect(r.flaggedSegments).toBe(1);
    expect(r.files).toHaveLength(2);
    expect(r.files.every((f) => f.startsWith(`${before.source.folder}/derived/`))).toBe(true);
    const after = await repo.getSource(p.id, out.sourceId!);
    expect(after.assets.filter((a) => a.kind === "transcript")).toHaveLength(2);
    expect(worker.submitted.at(-1)).toMatchObject({ type: "audio.transcribe", params: { model: "small", language: "en" } });
    expect((await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("capture-") || n.startsWith("transcribe-"))).toEqual([]);
    await expect(capture.transcribeSource(p.id, "00000000-0000-7000-8000-000000000000")).rejects.toThrow();
  });

  it("profile and playlist links go to the profile capture (or the captureProfile given)", async () => {
    const p = await project();
    // the built-in profile capture: the fake tools have no such channel, so listing it fails plainly
    const out = await capture.captureUrl(p.id, "https://www.youtube.com/@amatest_fake", { transcribe: false });
    expect(out).toMatchObject({ status: "failed", errorCode: "EXTRACTOR_ERROR" });
    expect(worker.submitted.map((j) => [j.input, j.params.flatList])).toEqual([["https://www.youtube.com/@amatest_fake/videos", true]]);
    worker.submitted.length = 0;
    const seen: string[] = [];
    const withProfile = createLinkCapture({
      repo, worker: client, index: handle,
      captureProfile: async (_pid, url) => {
        seen.push(url);
        return { url, status: "created" };
      },
    });
    expect(await withProfile.captureUrl(p.id, "https://www.youtube.com/playlist?list=PLfake123", { transcribe: false })).toMatchObject({ status: "created" });
    expect(seen).toEqual(["https://www.youtube.com/playlist?list=PLfake123"]);
    expect(worker.submitted).toEqual([]);
  });

  it("an unsupported link fails without contacting the worker", async () => {
    const p = await project();
    expect(await capture.captureUrl(p.id, "https://example.org/video?id=1", { transcribe: false })).toMatchObject({ status: "failed", errorCode: "UNSUPPORTED_URL" });
    expect(worker.submitted).toEqual([]);
  });
});

describe("FR-1026: one link, one post", () => {
  it("a link to one video of a list saves that one video, and a refresh asks for it alone", async () => {
    const p = await project();
    const url = "https://www.youtube.com/watch?v=aoTest00001&list=PLfake123&index=2";
    const out = await capture.captureUrl(p.id, url, { transcribe: false });
    expect(out).toMatchObject({ status: "created" });
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(fileOf(sf, "video")).toHaveLength(1);
    expect(sf.source.title.variants[0]!.value).toBe("Market day in Kumasi: a walk through the stalls");
    expect(sf.source.identifiers.platformPostId).toBe("aoTest00001");
    expect(await capture.captureUrl(p.id, url, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed", sourceId: out.sourceId });
    const kept = fileOf(await repo.getSource(p.id, out.sourceId!), "platform-metadata");
    expect(JSON.parse(await readFile(join(lib.root, kept[1]!.path), "utf8"))).toMatchObject({ id: "aoTest00001" });
  });

  it("a TikTok short link that leads to a whole profile is no post: refused, and none of its videos is downloaded", async () => {
    process.env.FAKE_FIXTURE = "profile";
    const p = await project();
    const listed: unknown[] = [];
    const submit = client.submit.bind(client);
    vi.spyOn(client, "submit").mockImplementation(async (...args) => {
      const r = await submit(...args);
      listed.push(r.meta.files);
      return r;
    });
    const url = "https://vm.tiktok.com/ZMfake789/";
    expect(await capture.captureUrl(p.id, url, { transcribe: false })).toEqual({
      url, status: "failed", errorCode: "UNSUPPORTED_URL", reason: "This link is not a YouTube, Instagram or TikTok post, so the downloader cannot capture it.",
    });
    expect(listed).toEqual([[]]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("a story that is a picture is asked of the picture tool, by the same address; a story that is a video is not", async () => {
    const story = "https://www.instagram.com/stories/fake.photographer/3100000000000000001/";
    const asked = () => worker.submitted.map((j) => [j.params.tool, j.input]);
    const p = await project();
    const out = await capture.captureUrl(p.id, story, { transcribe: false });
    expect(out).toMatchObject({ sourceId: expect.any(String) });
    expect(asked()).toEqual([["yt-dlp", story], ["gallery-dl", story]]);
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.provenance).toMatchObject({ originalUrl: story, tool: { name: "gallery-dl" } });
    expect(fileOf(sf, "image")).toHaveLength(1);
    worker.submitted.length = 0;
    process.env.FAKE_FIXTURE = "instagram-reel.info.json";
    const video = "https://www.instagram.com/stories/fake.photographer/3100000000000000002/";
    expect(await capture.captureUrl(p.id, video, { transcribe: false })).toMatchObject({ status: "created" });
    expect(asked()).toEqual([["yt-dlp", video]]);
  });

  it("a video story that an earlier version stored under its number in letters is a duplicate", async () => {
    process.env.FAKE_FIXTURE = "instagram-reel.info.json";
    const p = await project();
    const url = "https://www.instagram.com/stories/fake.photographer/3100000000000000001/";
    const { sourceId } = await capture.captureUrl(p.id, url, { transcribe: false });
    await repo.updateSource(p.id, sourceId!, { identifiers: { platform: "instagram", platformPostId: "CsFaZNTtgAB", url } });
    expect(await capture.captureUrl(p.id, url, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId });
  });

  it.each([["its own address first", 0], ["the shared link first", 1]])("a video story by its own address and shared out of a highlight is one source (%s)", async (_, first) => {
    process.env.FAKE_FIXTURE = "instagram-reel.info.json";
    const links = ["https://www.instagram.com/stories/fake.photographer/3100000000000000001/", "https://www.instagram.com/s/aGlnaGxpZ2h0OjE3OTAwMDAwMDAwMDAwMDAy?story_media_id=3100000000000000001"];
    const p = await project();
    const out = await capture.captureUrl(p.id, links[first]!, { transcribe: false });
    expect(out).toMatchObject({ sourceId: expect.any(String) });
    expect(await capture.captureUrl(p.id, links[1 - first]!, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: out.sourceId });
    expect(worker.submitted.map((j) => j.params.tool)).toEqual(first ? ["gallery-dl", "yt-dlp"] : ["yt-dlp", "gallery-dl"]);
  });

  it.each([
    ["by the person", (n: string) => `https://www.instagram.com/stories/fake.photographer/${n}/`],
    ["shared out of one highlight", (n: string) => `https://www.instagram.com/s/aGlnaGxpZ2h0OjE3OTAwMDAwMDAwMDAwMDAy?story_media_id=${n}`],
  ])("two picture stories of one person are two sources, each with its own number and day (%s); the same link again is a duplicate, or refreshes it", async (_, linkOf) => {
    const p = await project();
    const numbers = ["3100000000000000001", "3100000000000000002"];
    const days = ["2020-11-01", "2020-11-02"];
    const ids: string[] = [];
    for (const [i, n] of numbers.entries()) {
      const out = await capture.captureUrl(p.id, linkOf(n), { transcribe: false });
      expect(out).toMatchObject({ sourceId: expect.any(String) });
      expect(out.status).not.toBe("duplicate");
      const sf = await repo.getSource(p.id, out.sourceId!);
      expect(sf.source.identifiers).toEqual({ platform: "instagram", platformPostId: n, url: linkOf(n) });
      expect([sf.verification["/identifiers/platformPostId"]?.status, sf.verification["/identifiers/url"]?.status]).toEqual(["verified", "verified"]);
      expect(sf.fieldEvidence.find((e) => e.field === "/identifiers/platformPostId")).toMatchObject({ value: n, source: { ref: "/media_id" } });
      // Not the day of the whole that the story is taken from.
      expect([sf.source.issued, sf.verification["/issued"]?.status]).toEqual([days[i], "verified"]);
      expect(sf.fieldEvidence.filter((e) => e.field === "/issued")).toMatchObject([{ value: days[i], source: { ref: "/date" } }]);
      ids.push(out.sourceId!);
    }
    expect(new Set(ids).size).toBe(2);
    for (const [i, n] of numbers.entries()) {
      expect(await capture.captureUrl(p.id, linkOf(n), { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: ids[i] });
      expect(await capture.captureUrl(p.id, linkOf(n), { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed", sourceId: ids[i] });
    }
  });

  it("a highlight that holds a story of the project is a source of its own, and so is a second highlight; the same highlight again is a duplicate", async () => {
    const p = await project();
    const links = ["https://www.instagram.com/stories/fake.photographer/3100000000000000001/", "https://www.instagram.com/stories/highlights/17900000000000001/", "https://www.instagram.com/stories/highlights/17900000000000002/"];
    const ids: Array<string | undefined> = [];
    for (const url of links) ids.push((await capture.captureUrl(p.id, url, { transcribe: false })).sourceId);
    expect(new Set(ids).size).toBe(3);
    expect([...repo.listSourceIds(p.id)].sort()).toEqual([...ids].sort());
    for (const [i, url] of links.entries()) expect(await capture.captureUrl(p.id, url, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: ids[i] });
  });

  it.each([
    "https://www.youtube.com/results?search_query=market+dance", "https://www.youtube.com/feed/trending", "https://www.youtube.com/hashtag/market", "https://www.youtube.com/",
    "https://www.tiktok.com/tag/market", "https://www.instagram.com/explore/tags/market/", "https://www.instagram.com/reels/audio/123456/", "https://www.instagram.com/stories/fake.photographer/",
  ])("%s holds many people's posts: refused, and the platform is asked nothing", async (url) => {
    const p = await project();
    expect(await capture.captureUrl(p.id, url, { transcribe: false })).toEqual({
      url, status: "failed", errorCode: "UNSUPPORTED_URL", reason: "This link is not a YouTube, Instagram or TikTok post, so the downloader cannot capture it.",
    });
    expect(worker.submitted).toEqual([]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });
});

describe("FR-1027: TikTok", () => {
  /** A picture post by the address that TikTok's own lists give every post, and by its own. */
  const [AS_VIDEO, AS_PHOTO] = ["video", "photo"].map((x) => `https://www.tiktok.com/@fake.dancer/${x}/7000000000000000002`) as [string, string];
  const SHORT = "https://vm.tiktok.com/ZMfake456/";
  const asked = () => worker.submitted.filter((j) => j.type === "capture.download").map((j) => [j.params.tool, j.input, ...(j.params.metadataOnly ? ["details only"] : [])]);
  const bytesOf = async (sf: SourceFile, kind: string) => Promise.all(fileOf(sf, kind).map(async (a) => (await readFile(join(lib.root, a.path))).toString("latin1")));
  const picturesSaved = async (projectId: string, id: string, given: string) => {
    const sf = await repo.getSource(projectId, id);
    expect(sf.source).toMatchObject({ type: "social-post", identifiers: { platform: "tiktok", platformPostId: "7000000000000000002", url: AS_PHOTO }, provenance: { originalUrl: given, tool: { name: "gallery-dl" } } });
    expect(sf.source.title.variants[0]!.value).toBe("Market colours in three photos #market");
    // The song comes from the picture tool, beside the pictures (FR-1036).
    expect(sf.assets.map((a) => a.kind).filter((k) => k !== "transcript").sort()).toEqual(["audio", "image", "image", "image", "platform-metadata"]);
  };

  it.each([undefined, "best", "1080p", "720p", "audio", "ready"] as const)("a video keeps its own sound, not the song beside it (quality %s), and its thumbnail", async (quality) => {
    const p = await project();
    const out = await capture.captureUrl(p.id, TT, { transcribe: false, ...(quality ? { quality } : {}) });
    expect(out.status).toBe("created");
    const sf = await repo.getSource(p.id, out.sourceId!);
    const [sound, ...more] = await bytesOf(sf, quality === "audio" ? "audio" : "video");
    expect(sound).toMatch(/ with its own sound$/);
    expect(more).toEqual([]);
    expect(fileOf(sf, "thumbnail").map((a) => a.path.slice(a.path.lastIndexOf(".")))).toEqual([".jpg"]);
  });

  it("a picture post behind a /video/ address is saved with its pictures; its own address is then the same post", async () => {
    const p = await project();
    // The song and the thumbnail of the first answer are gone before the picture tool runs.
    const left: string[][] = [];
    const first: string[] = [];
    const submit = client.submit.bind(client);
    vi.spyOn(client, "submit").mockImplementation(async (projectId, job) => {
      if (job.params?.tool === "gallery-dl" && !job.params.metadataOnly) left.push(first.filter((f) => existsSync(f)));
      const r = await submit(projectId, job);
      if (job.params?.tool === "yt-dlp") first.push(...(r.meta.files as string[]));
      return r;
    });
    const out = await capture.captureUrl(p.id, AS_VIDEO, { transcribe: true, quality: "1080p" });
    expect([first.length, left]).toEqual([2, [[]]]);
    expect(out).toEqual({ url: AS_VIDEO, status: "created", sourceId: expect.any(String) });
    expect(asked()).toEqual([["yt-dlp", AS_VIDEO], ["gallery-dl", AS_PHOTO]]);
    await picturesSaved(p.id, out.sourceId!, AS_VIDEO);
    expect((await auditEvents(p.folder)).filter((e) => e.action === "capture")).toHaveLength(1);
    for (const url of [AS_PHOTO, AS_VIDEO]) expect(await capture.captureUrl(p.id, url, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: out.sourceId });
    expect(asked()).toHaveLength(2);
    expect(await capture.captureUrl(p.id, AS_VIDEO, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed", sourceId: out.sourceId });
  });

  it("who asks for the sound alone gets the sound", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, AS_VIDEO, { transcribe: false, quality: "audio" });
    expect(out.status).toBe("created");
    expect(asked()).toEqual([["yt-dlp", AS_VIDEO]]);
    expect(await bytesOf(await repo.getSource(p.id, out.sourceId!), "audio")).toEqual([expect.stringMatching(/ with the song$/)]);
  });

  it("a short link that leads to a picture post saves it; the same link again is a duplicate, or refreshes it", async () => {
    const p = await project();
    process.env.FAKE_FIXTURE = "tiktok-pictures.info.json";
    const out = await capture.captureUrl(p.id, SHORT, { transcribe: false });
    expect(out).toEqual({ url: SHORT, status: "created", sourceId: expect.any(String) });
    expect(asked()).toEqual([["yt-dlp", SHORT], ["gallery-dl", AS_PHOTO]]);
    await picturesSaved(p.id, out.sourceId!, SHORT);
    expect((await auditEvents(p.folder)).filter((e) => e.action === "capture")).toHaveLength(1);
    worker.submitted.length = 0;
    expect(await capture.captureUrl(p.id, SHORT, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: out.sourceId });
    expect(asked()).toEqual([["yt-dlp", SHORT]]);
    worker.submitted.length = 0;
    expect(await capture.captureUrl(p.id, SHORT, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed", sourceId: out.sourceId });
    expect(asked()).toEqual([["yt-dlp", SHORT], ["gallery-dl", AS_PHOTO, "details only"]]);
  });

  it.each([[AS_VIDEO], [SHORT]])("the picture tool is missing: %s says so and stores nothing, so that it can be saved later", async (url) => {
    const p = await project();
    process.env.FAKE_FIXTURE = "tiktok-pictures.info.json";
    const w = await startToolWorker({ missing: ["image-downloader"] });
    closers.push(() => w.close());
    const c = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle });
    expect(await c.captureUrl(p.id, url, { transcribe: false })).toEqual({ url, status: "failed", errorCode: "TOOL_NOT_INSTALLED", tool: "image-downloader", reason: toolMissingReason("image-downloader") });
    expect(repo.listSourceIds(p.id)).toEqual([]);
    expect(await capture.captureUrl(p.id, url, { transcribe: false })).toMatchObject({ status: "created" });
  });

  it("ended while the video tool ran: the picture tool is not asked", async () => {
    const p = await project();
    let ended = false;
    const submit = client.submit.bind(client);
    vi.spyOn(client, "submit").mockImplementation(async (...args) => submit(...args).finally(() => (ended = true)));
    expect(await capture.captureUrls(p.id, [AS_VIDEO], { transcribe: false }, () => {}, { cancelled: () => ended })).toMatchObject([{ status: "failed", errorCode: "CANCELLED" }]);
    expect(asked()).toEqual([["yt-dlp", AS_VIDEO]]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });
});

describe("FR-1031: Instagram's share links", () => {
  const asked = () => worker.submitted.map((j) => [j.params.tool, j.input]);

  it.each([
    ["https://www.instagram.com/share/reel/BALfake123X", "yt-dlp", "instagram-reel.info.json", "https://www.instagram.com/reel/CrEeLsolo0z/"],
    ["https://www.instagram.com/share/p/BACfake12QV/", "gallery-dl", "instagram-carousel.json", "https://www.instagram.com/p/CfAkEcArO01/"],
    ["https://www.instagram.com/share/BAfakecode12", "gallery-dl", "instagram-carousel.json", "https://www.instagram.com/p/CfAkEcArO01/"],
  ])("%s goes unchanged to the tool that follows it (%s); the post's own number is known after the download", async (link, tool, fixture, post) => {
    process.env.FAKE_FIXTURE = fixture;
    const p = await project();
    const out = await capture.captureUrl(p.id, `${link}?igsh=abcdef`, { transcribe: false });
    expect(out).toMatchObject({ status: "created" });
    expect(asked()).toEqual([[tool, link]]);
    const { source } = await repo.getSource(p.id, out.sourceId!);
    expect(source).toMatchObject({ type: "social-post", identifiers: { platform: "instagram", platformPostId: post.split("/").at(-2), url: post }, provenance: { originalUrl: link } });
    // The post by its own address is the same one, and so is the share link once the tool has followed it.
    for (const again of [post, link]) expect(await capture.captureUrl(p.id, again, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: out.sourceId });
    expect(asked()).toEqual([[tool, link], [tool, link]]);
  });

  it("a shared highlight goes unchanged to the picture tool, the one that reads it", async () => {
    const p = await project();
    const link = "https://www.instagram.com/s/aGlnaGxpZ2h0OjE3OTAwMDAwMDAwMDAwMDAy?story_media_id=3100000000000000001";
    expect(await capture.captureUrl(p.id, `${link}&igsh=abcdef`, { transcribe: false })).toMatchObject({ sourceId: expect.any(String) });
    expect(asked()).toEqual([["gallery-dl", link]]);
  });
});

describe("FR-1030: what is stored of a post", () => {
  const verified = (sf: SourceFile) => Object.fromEntries(Object.entries(sf.verification).map(([field, v]) => [field, v.status]));

  it("a reel's author is stored by the name of the account, not by its number, and the check agrees, also with the page", async () => {
    const p = await project();
    const url = "https://www.instagram.com/reel/CrEeLsolo0z/";
    const out = await capture.captureUrl(p.id, url, { transcribe: false });
    expect(out).toEqual({ url, status: "created", sourceId: expect.any(String) });
    const sf = await repo.getSource(p.id, out.sourceId!);
    // This person gave no name beside the account's.
    expect(sf.source.creators).toEqual([{ role: "uploader", handle: "fake.walker" }]);
    expect(sf.verification["/creators"]).toMatchObject({ status: "verified", checks: ["platform-handle"] });
    for (const a of sf.assets) expect(a.path).not.toContain("100000003");
    // What the browser extension reads on the post's page is the account's name too.
    await updateSourceRechecked(repo, p.id, out.sourceId!, {}, {
      fieldEvidence: (cur) => [...cur.fieldEvidence, { field: "/creators", value: [{ handle: "fake.walker", role: "author" }], source: { kind: "page-dom", provider: "browser-extension" }, at: "2026-12-25T06:00:00.000Z" }],
      verification: (next) => recheckSourceFile(next, {}).verification,
    });
    expect((await repo.getSource(p.id, out.sourceId!)).verification["/creators"]!.status).toBe("verified");
  });

  it("of a post with several videos the post's own details are read, not a part's; the same link is then a duplicate, or refreshes it", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, IG_TWO, { transcribe: false });
    expect(out).toEqual({ url: IG_TWO, status: "created", sourceId: expect.any(String) });
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.identifiers).toMatchObject({ platformPostId: "CrEeLmany0z", url: IG_TWO });
    expect(sf.source.creators).toEqual([{ literal: "Fake Filmer", role: "uploader", handle: "fake.filmer" }]);
    expect(new Set(Object.values(verified(sf)))).toEqual(new Set(["verified"]));
    expect(fileOf(sf, "video")).toHaveLength(2);
    expect(await capture.captureUrl(p.id, IG_TWO, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: out.sourceId });
    expect(await capture.captureUrl(p.id, IG_TWO, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed", sourceId: out.sourceId });
    const saved = await Promise.all(fileOf(await repo.getSource(p.id, out.sourceId!), "platform-metadata").map(async (a) => (JSON.parse(await readFile(join(lib.root, a.path), "utf8")) as { id: string }).id));
    expect(saved).toEqual(["CrEeLmany0z", "CrEeLmany0z"]);
  });

  it("a share link to a post with several videos is stored as that post, not as its first video", async () => {
    process.env.FAKE_FIXTURE = "instagram-two-videos.info.json";
    const p = await project();
    const out = await capture.captureUrl(p.id, "https://www.instagram.com/share/reel/BALfake123X", { transcribe: false });
    expect(out).toMatchObject({ status: "created" });
    expect((await repo.getSource(p.id, out.sourceId!)).source.identifiers).toMatchObject({ platformPostId: "CrEeLmany0z", url: IG_TWO });
    expect(await capture.captureUrl(p.id, IG_TWO, { transcribe: false })).toEqual({ url: IG_TWO, status: "duplicate", sourceId: out.sourceId });
  });

  it("of a post with several details files a caption's name is read from those of its own video", async () => {
    // No reader of the tool gives such a post captions today; the files are put beside its answer here.
    const p = await project();
    const submit = client.submit.bind(client);
    vi.spyOn(client, "submit").mockImplementation(async (projectId, job) => {
      const r = await submit(projectId, job);
      const info = (r.meta.infoJson as string[]).find((f) => f.endsWith("CrEeLmany01.info.json"))!;
      await writeFile(info, JSON.stringify({ ...(JSON.parse(await readFile(info, "utf8")) as object), subtitles: { en: [{ ext: "vtt", name: "For the hard of hearing" }] } }));
      const file = info.replace(/info\.json$/, "en.vtt");
      await writeFile(file, "WEBVTT\n\n00:00.000 --> 00:01.000\nmade-up words\n");
      (r.meta.files as string[]).push(file);
      return r;
    });
    const out = await capture.captureUrl(p.id, IG_TWO, { transcribe: false });
    const [caption] = fileOf(await repo.getSource(p.id, out.sourceId!), "platform-captions");
    expect(caption!.derivation?.params).toMatchObject({ track: "en", name: "For the hard of hearing" });
  });

  it("a private reel's long link names more than the post's id: the same link is then a duplicate, or refreshes it; so is the short one", async () => {
    const p = await project();
    const long = "https://www.instagram.com/reel/CrEeLsolo0zAbCdEfGhIjKlMnOpQrStUvWxYz12/";
    const out = await capture.captureUrl(p.id, long, { transcribe: false });
    expect(out).toMatchObject({ status: "created" });
    expect((await repo.getSource(p.id, out.sourceId!)).source.identifiers.platformPostId).toBe("CrEeLsolo0z");
    for (const url of [long, "https://www.instagram.com/reel/CrEeLsolo0z/"]) expect(await capture.captureUrl(p.id, url, { transcribe: false })).toEqual({ url, status: "duplicate", sourceId: out.sourceId });
    expect(await capture.captureUrl(p.id, long, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed", sourceId: out.sourceId });
    expect(repo.listSourceIds(p.id)).toEqual([out.sourceId]);
  });

  it("a paid film whose trailer is in the project already is not stored as a second source of the trailer", async () => {
    process.env.FAKE_FIXTURE = "youtube-video.info.json";
    const p = await project();
    const trailer = await capture.captureUrl(p.id, YT, { transcribe: false });
    const film = "https://www.youtube.com/watch?v=aoPaidFilm1";
    expect(await capture.captureUrl(p.id, film, { transcribe: false })).toEqual({ url: film, status: "duplicate", sourceId: trailer.sourceId });
  });

  it("the height that each saved video really has is stored beside the quality that was asked for", async () => {
    const p = await project();
    const facts = async (url: string, quality?: "1080p" | "audio") => {
      const out = await capture.captureUrl(p.id, url, { transcribe: false, ...(quality ? { quality } : {}) });
      return (await repo.getSource(p.id, out.sourceId!)).assets.filter((a) => a.kind !== "platform-metadata" && a.metadata).map((a) => [a.kind, a.metadata]);
    };
    expect(await facts(YT, "1080p")).toEqual([["video", { requestedQuality: "1080p", savedHeight: 360 }]]); // only the small file was offered
    expect(await facts(IG_TWO)).toEqual([["video", { savedHeight: 1280 }], ["video", { savedHeight: 900 }]]);
    expect(await facts(TT, "audio")).toEqual([["audio", { requestedQuality: "audio" }]]);
  });

  it("YouTube answers with another video (a film that must be paid: its trailer): kept under the id that was asked for, and marked for review", async () => {
    process.env.FAKE_FIXTURE = "youtube-video.info.json";
    const film = "https://www.youtube.com/watch?v=aoPaidFilm1";
    const p = await project();
    const out = await capture.captureUrl(p.id, film, { transcribe: false });
    expect(out).toMatchObject({ status: "needs-review", sourceId: expect.any(String) });
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.identifiers).toMatchObject({ platformPostId: "aoPaidFilm1", url: film });
    const [entry] = (await readFile(join(lib.root, p.folder, "review", "pending.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { fields: Record<string, string>; reasons: string[] });
    expect(entry!.fields).toEqual({ "/identifiers/platformPostId": "conflict", "/identifiers/url": "conflict" });
    expect(entry!.reasons).toEqual([
      'The post ID "aoPaidFilm1" does not match the ID recorded when the post was captured ("aoTest00001").',
      'The link does not contain the post ID recorded when the post was captured ("aoTest00001").',
    ]);
    // What the platform said stands beside it.
    const said = Object.fromEntries(sf.fieldEvidence.filter((e) => e.field.startsWith("/identifiers/")).map((e) => [e.field, e.value]));
    expect(said).toEqual({ "/identifiers/platformPostId": "aoTest00001", "/identifiers/url": "https://www.youtube.com/watch?v=aoTest00001" });
    worker.submitted.length = 0;
    expect(await capture.captureUrl(p.id, film, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: out.sourceId });
    expect(worker.submitted).toEqual([]);
  });
});

describe("plain-language reasons", () => {
  it("never contain URLs, paths, cookies or tokens", () => {
    for (const code of ["LOGIN_REQUIRED", "RATE_LIMITED", "NOT_FOUND_OR_REMOVED", "GEO_BLOCKED", "PRIVATE", "EXTRACTOR_ERROR", "WORKER_UNAVAILABLE", "SOMETHING_ELSE"]) {
      const r = plainReason(code);
      expect(r.length).toBeGreaterThan(10);
      expect(r).not.toMatch(/:\/\/|[\\/]home|cookie=|token/i);
    }
    expect(plainReason("LOGIN_REQUIRED")).toBe(LOGIN_SENTENCE);
  });
  it("a removed post fails with its reason", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "notfound";
    const out = await capture.captureUrl(p.id, YT, { transcribe: false });
    expect(out).toMatchObject({ status: "failed", errorCode: "NOT_FOUND_OR_REMOVED", reason: plainReason("NOT_FOUND_OR_REMOVED") });
  });
});

describe("captureUrls", () => {
  it("captures one link at a time, reporting each outcome", async () => {
    const p = await project();
    const progress: Array<[number, number, string]> = [];
    const outs = await capture.captureUrls(p.id, [YT, IG, YT, TT], { transcribe: false }, (done, total, o) => progress.push([done, total, o.status]));
    expect(outs.map((o) => o.status)).toEqual(["created", "created", "duplicate", "created"]);
    expect(progress).toEqual([[1, 4, "created"], [2, 4, "created"], [3, 4, "duplicate"], [4, 4, "created"]]);
    expect(worker.maxConcurrent).toBe(1);
  });
  it("turns a policy deny into a failed outcome per link and asks for the acknowledgement before starting", async () => {
    const p = await project(NO_DOWNLOADER_GOV);
    const outs = await capture.captureUrls(p.id, [YT], { transcribe: false }, () => {});
    expect(outs).toEqual([{ url: YT, status: "failed", errorCode: "POLICY_DENIED", reason: "Capture method downloader is not enabled for this project" }]);
    const q = await project();
    await expect(capture.captureUrls(q.id, [YT, IG], { transcribe: false, cookiesFromBrowser: "chrome" }, () => {})).rejects.toBeInstanceOf(AcknowledgementRequiredError);
    expect(worker.submitted).toEqual([]);
  });
});

describe("a queue ended while its download runs (Task 63 fix round 2, I3)", () => {
  it("the late result is discarded, nothing is stored, and the next links are not tried", async () => {
    const p = await project();
    let ended = false;
    const submit = client.submit.bind(client);
    vi.spyOn(client, "submit").mockImplementation(async (...args) => {
      const r = await submit(...args);
      ended = true; // the queue is ended (a lock) while this download was running
      return r;
    });
    const outs = await capture.captureUrls(p.id, [YT, IG], { transcribe: false }, () => {}, { cancelled: () => ended });
    expect(outs).toEqual([{ url: YT, status: "failed", errorCode: "CANCELLED", reason: expect.any(String) }]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });
});

describe("with the real Python media worker", () => {
  const venv = devWorkerPython();
  it.skipIf(!existsSync(venv))("captures through the worker's own yt-dlp handling (fake yt-dlp on PATH)", async () => {
    const bin = join(tmp, "bin");
    await mkdir(bin);
    const wrap = async (mode: string) => {
      await writeFile(join(bin, "yt-dlp"), `#!/bin/sh\nFAKE_TOOL_MODE=${mode} exec "${join(FAKE_TOOLS_DIR, "yt-dlp")}" "$@"\n`);
      await chmod(join(bin, "yt-dlp"), 0o755);
    };
    await wrap("ok");
    // The better qualities need the video tools: a fake ffmpeg first on PATH, so the worker finds one
    // on any machine (the fake yt-dlp never calls it).
    await writeFile(join(bin, "ffmpeg"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "ffmpeg"), 0o755);
    const w = await startWorker({ env: { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`, AO_MODELS_DIR: join(tmp, "models"), AO_TOOLS_DIR: join(tmp, "tools") } });
    closers.push(() => w.stop());
    const real = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 20 }), index: handle });
    const p = await project();
    const out = await real.captureUrl(p.id, YT, { transcribe: false, quality: "720p" });
    expect(out.status).toBe("created");
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.provenance.tool).toEqual({ name: "yt-dlp", version: "2026.10.22" });
    expect(captionLangs(sf)).toEqual(["en en", "en en-orig by a machine"]);
    await wrap("login");
    expect(await real.captureUrl(p.id, YT_CONFLICT, { transcribe: false })).toMatchObject({ status: "failed", errorCode: "LOGIN_REQUIRED", reason: LOGIN_SENTENCE });
  }, 60_000);
});

describe("fix round 1", () => {
  const GDPR_GOV = (basis?: string) => `profiles: [gdpr]
identifiability:
  containsIdentifiable: true
encryption:
  atRest: required
captureMethods: [downloader]
${basis ? `consent:\n  defaultLegalBasis:\n    social-media: "${basis}"\n` : ""}`;
  const SECRETS = ["sig=", "si=", "expire=", "ip=", "oh=", "oe=", "signature", "x-expires", "_nc_", "FAKECOOKIE", "tt_chain_token", "/home/someone", "googlevideo"];
  const noSecrets = (label: string, text: string) => {
    for (const s of SECRETS) expect([label, s, text.includes(s)]).toEqual([label, s, false]);
  };
  const plainText = async (sf: SourceFile, kind: string) => {
    const a = fileOf(sf, kind)[0]!;
    const raw = await readFile(join(lib.root, a.path));
    return a.encrypted ? (await decryptBytes((id) => ring.get(id), raw)).toString("utf8") : raw.toString("utf8");
  };
  const captureEvents = async (folder: string) => (await auditEvents(folder)).filter((e) => e.action === "capture");

  it("C1: signed, expiring and tracking URLs and local paths never reach the stored snapshot or provenance (yt-dlp and gallery-dl)", async () => {
    const p = await project();
    for (const url of [YT, TT, IG, TT_PHOTO]) {
      const out = await capture.captureUrl(p.id, url, { transcribe: false });
      expect([url, out.status]).toEqual([url, "created"]);
      const sf = await repo.getSource(p.id, out.sourceId!);
      noSecrets(`${url} file`, await plainText(sf, "platform-metadata"));
      noSecrets(`${url} provenance`, JSON.stringify(sf.source.provenance));
      noSecrets(`${url} source.json`, JSON.stringify(sf));
    }
    const yt = await repo.getSource(p.id, (await capture.captureUrl(p.id, YT, { transcribe: false })).sourceId!);
    const snap = yt.source.provenance.platformSnapshot as Record<string, unknown>;
    expect(snap).not.toHaveProperty("original_url"); // the tool itself leaves it out
    expect(snap.webpage_url).toBe("https://www.youtube.com/watch?v=aoTest00001");
    expect(snap.uploader_url).toBe("https://www.youtube.com/@amatest_fake");
    for (const k of ["url", "manifest_url", "fragment_base_url", "fragments", "subtitles", "automatic_captions", "thumbnail", "thumbnails", "download_dir"]) expect(snap).not.toHaveProperty(k);
    expect(snap.chapters).toEqual([{ title: "Intro", start_time: 0, end_time: 10 }]);
  });

  it("I4: the key rule drops secrets by word and keeps author, authors, authority and header_image", () => {
    const s = stripSnapshot({
      author: { uniqueId: "a", nickname: "A" }, authors: ["x"], authority: "y", header_image: "z.jpg", headerImage: "h",
      sessionId: 1, session_id: 2, apikey: 3, xsrf_token: 4, csrfToken: 5, "Set-Cookie": 6, passwd: 7, client_secret: 8, sig: 9, bearer: 10,
      headers: {}, _http_headers: {}, HTTP_HEADERS: {}, authorization: 11, AuthToken: 12,
      page: "https://example.org/a/b?token=1#x", local: "/tmp/ao/x.mp4", list: ["/home/u/a", "keep"],
    });
    expect(s).toEqual({
      author: { uniqueId: "a", nickname: "A" }, authors: ["x"], authority: "y", header_image: "z.jpg", headerImage: "h",
      page: "https://example.org/a/b", list: ["keep"],
    });
  });

  it("R42a: drops api/access/private/secret + key pairs, credential(s) and jwt, but keeps a bare key and extractor_key", () => {
    const s = stripSnapshot({
      accesskey: 16, privatekey: 17, secretkey: 18, AccessKey: 19,
      api_key: 1, apiKey: 2, "X-Api-Key": 3, access_key: 4, AccessKeyId: 5, private_key: 6, privateKey: 7, secret_key: 8, SecretKey: 9,
      credential: 10, credentials: 11, aws_credentials: 12, jwt: 13, jwtToken: 14, id_jwt: 15,
      key: "k", extractor_key: "Youtube", keywords: ["a"], monkey: "m", access: "public", private: false, api: "v2", key_frames: 3,
      nested: [{ apiKeyName: "x", ok: 1 }],
    });
    expect(s).toEqual({
      key: "k", extractor_key: "Youtube", keywords: ["a"], monkey: "m", access: "public", private: false, api: "v2", key_frames: 3,
      nested: [{ ok: 1 }],
    });
  });

  it("I4: a TikTok photo post (gallery-dl, author{uniqueId,nickname}) gets a verified creator and keeps the author object", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, TT_PHOTO, { transcribe: false });
    expect(out.status).toBe("created");
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.type).toBe("social-post");
    expect(sf.source.provenance.tool.name).toBe("gallery-dl");
    expect(fileOf(sf, "image")).toHaveLength(3);
    expect(sf.source.creators).toEqual([{ literal: "Fake Dancer", role: "uploader", handle: "fake.dancer" }]);
    expect(sf.source.title.variants[0]!.value).toBe("Market colours in three photos #market");
    for (const f of REQUIRED_FIELDS["social-post"]) expect([f, sf.verification[f]?.status]).toEqual([f, "verified"]);
    expect((sf.source.provenance.platformSnapshot as { author?: unknown }).author).toMatchObject({ uniqueId: "fake.dancer", nickname: "Fake Dancer" });
  });

  it("a legal basis of invisible characters is no legal basis: LEGAL_BASIS_REQUIRED, not POLICY_DENIED (R391 c)", async () => {
    const p = await project(GDPR_GOV(), true);
    for (const legalBasis of ["\u200b", "\u2800", "\u0301"]) {
      const out = await capture.captureUrl(p.id, YT, { transcribe: false, legalBasis });
      expect(out, JSON.stringify(legalBasis)).toMatchObject({ status: "failed", errorCode: "LEGAL_BASIS_REQUIRED" });
    }
    expect(worker.submitted).toEqual([]);
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("I1: an identifiable GDPR project without a legal basis fails plainly before downloading; with the project default or an override it captures", async () => {
    const p = await project(GDPR_GOV(), true);
    const out = await capture.captureUrl(p.id, YT, { transcribe: false });
    expect(out).toEqual({ url: YT, status: "failed", errorCode: "LEGAL_BASIS_REQUIRED", reason: "Record a legal basis for this project's social-media data, then try again." });
    expect(worker.submitted).toEqual([]);
    expect(repo.listSourceIds(p.id)).toEqual([]);

    const q = await project(GDPR_GOV("public task (Art. 6(1)(e))"), true);
    const ok = await capture.captureUrl(q.id, YT, { transcribe: false });
    expect(ok.status).toBe("created");
    const sf = await repo.getSource(q.id, ok.sourceId!);
    expect(sf.source.provenance.legal).toEqual({ status: "public", basis: "public task (Art. 6(1)(e))" });
    expect(sf.source.provenance.identifiable).toBe(true);
    expect(sf.assets.every((a) => a.encrypted)).toBe(true);

    const over = await capture.captureUrl(p.id, TT, { transcribe: false, legalBasis: "consent (Art. 6(1)(a))" });
    expect(over.status).toBe("created");
    expect((await repo.getSource(p.id, over.sourceId!)).source.provenance.legal.basis).toBe("consent (Art. 6(1)(a))");
  });

  it("I2: every capture path leaves exactly one audited capture decision (created, duplicate, refreshed, short-link duplicate, failed)", async () => {
    const p = await project();
    let before = 0;
    const once = async (url: string, opts: Parameters<LinkCapture["captureUrl"]>[2], status: string) => {
      const out = await capture.captureUrl(p.id, url, opts);
      expect([url, out.status]).toEqual([url, status]);
      const evs = await captureEvents(p.folder);
      expect([status, evs.length - before]).toEqual([status, 1]);
      before = evs.length;
      const last = evs.at(-1)!;
      expect(last.decision?.result).toBe("allow");
      expect(last.details).toMatchObject({ platform: url.includes("tiktok") ? "tiktok" : "youtube", cookies: false });
      expect(JSON.stringify(last)).not.toContain("http");
    };
    await once(TT, { transcribe: false }, "created");
    await once(TT, { transcribe: false }, "duplicate");
    await once(TT, { transcribe: false, refreshIfExists: true }, "refreshed");
    process.env.FAKE_FIXTURE = "tiktok-video.info.json";
    await once("https://vm.tiktok.com/ZMfake123/", { transcribe: false }, "duplicate");
    delete process.env.FAKE_FIXTURE;
    process.env.FAKE_TOOL_MODE = "login";
    await once(YT, { transcribe: false }, "failed");
  });

  it("I2 per path (FR-101): needs review, incomplete (partial and no media) and a missing legal basis each leave exactly one audited capture decision", async () => {
    const p = await project();
    let before = 0;
    const once = async (projectId: string, folder: string, url: string, status: string, errorCode?: string) => {
      const out = await capture.captureUrl(projectId, url, { transcribe: false });
      expect([url, out.status, out.errorCode]).toEqual([url, status, errorCode]);
      const evs = await captureEvents(folder);
      expect([status, errorCode, evs.length - before]).toEqual([status, errorCode, 1]);
      before = evs.length;
      const last = evs.at(-1)!;
      expect(last.decision?.result).toBe("allow");
      expect(last.details).toMatchObject({ op: "capture.link", platform: url === IG_TWO ? "instagram" : "youtube", cookies: false });
      return out;
    };
    // Needs review: the source is stored with its review entry; still one capture decision.
    const review = await once(p.id, p.folder, YT_CONFLICT, "needs-review");
    expect((await repo.getSource(p.id, review.sourceId!)).verification["/issued"]!.status).toBe("conflict");
    // Incomplete: media saved, then an error.
    process.env.FAKE_TOOL_MODE = "partial";
    const partial = await once(p.id, p.folder, IG_TWO, "incomplete", "RATE_LIMITED");
    expect((await repo.getSource(p.id, partial.sourceId!)).source.availability.status).toBe("incomplete");
    // Incomplete: the post's data without any media file.
    process.env.FAKE_TOOL_MODE = "infoonly";
    const noMedia = await once(p.id, p.folder, YT, "incomplete", "NO_MEDIA");
    expect((await repo.getSource(p.id, noMedia.sourceId!)).source.availability.status).toBe("incomplete");
    delete process.env.FAKE_TOOL_MODE;
    // A missing legal basis: the capture decision (allowed) is audited once, the store's refusal once, and nothing is
    // downloaded or stored.
    const q = await project(GDPR_GOV(), true);
    before = 0;
    const submitted = worker.submitted.length;
    await once(q.id, q.folder, YT, "failed", "LEGAL_BASIS_REQUIRED");
    const denies = (await auditEvents(q.folder)).filter((e) => e.decision?.result === "deny");
    expect(denies.map((e) => [e.action, e.details?.op])).toEqual([["store", "capture.link"]]);
    expect(worker.submitted.length).toBe(submitted);
    expect(repo.listSourceIds(q.id)).toEqual([]);
  });

  it("I3: capture jobs are never resumed, leftovers are swept, and the work folder is private", async () => {
    const p = await project();
    // a capture.download job left running by a crash (its journal record, R31; the row was never written)
    const at = new Date().toISOString();
    await appendJobRecords(lib.root, p.folder, null, [
      { v: 1, id: "j-old", projectId: p.id, kind: "capture.download", status: "running", createdAt: at, updatedAt: at,
        job: { type: "capture.download", input: YT, output: join(lib.root, ".tmp", "capture-old"), params: {} } },
    ]);
    const stale = join(lib.root, ".tmp", "capture-old");
    await mkdir(stale, { recursive: true });
    await writeFile(join(stale, "aoTest00001.info.json"), '{"http_headers":{"Cookie":"SID=x"}}');
    const res = await client.resumePending();
    expect(res).toHaveLength(1);
    expect((res[0]!.error as { code?: string }).code).toBe("INTERRUPTED");
    expect(handle.db.prepare("SELECT status FROM jobs WHERE id = 'j-old'").get()).toEqual({ status: "failed" });
    expect(worker.submitted).toEqual([]);
    expect(existsSync(stale)).toBe(false);

    // leftovers are also removed when the library is opened
    await mkdir(join(lib.root, ".tmp", "capture-crashed"), { recursive: true });
    await mkdir(join(lib.root, ".tmp", "worker-crashed"), { recursive: true });
    // This opening takes the earlier repository's place (FR-967): what follows goes through it.
    repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
    expect(existsSync(join(lib.root, ".tmp", "capture-crashed"))).toBe(false);
    expect(existsSync(join(lib.root, ".tmp", "worker-crashed"))).toBe(false);

    // the work folder exists (0700) while the download runs, and is gone afterwards
    const modes: number[] = [];
    const w2 = await startToolWorker({
      beforeCapture: async () => {
        for (const n of await readdir(join(lib.root, ".tmp"))) if (n.startsWith("capture-")) modes.push((await stat(join(lib.root, ".tmp", n))).mode & 0o777);
      },
    });
    closers.push(() => w2.close());
    const c2 = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w2, pollMs: 5 }), index: handle });
    expect((await c2.captureUrl(p.id, YT, { transcribe: false })).status).toBe("created");
    if (process.platform !== "win32") expect(modes).toEqual([0o700]);
    expect((await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("capture-"))).toEqual([]);
  });

  it("I5/M3: storing captions or the transcript can fail after the source exists; the outcome says what was saved", async () => {
    const p = await project();
    const spy = vi.spyOn(repo, "addDerivedAsset").mockRejectedValue(new Error("disk full"));
    // The transcript's two files are stored in one change (FR-393): that store fails too.
    const spyBoth = vi.spyOn(repo, "addDerivedAssets").mockRejectedValue(new Error("disk full"));
    const out = await capture.captureUrl(p.id, YT_CONFLICT, { transcribe: true, transcribeModel: "tiny" });
    spy.mockRestore();
    spyBoth.mockRestore();
    expect(out.status).toBe("needs-review");
    expect(out.reason).toContain("Some details could not be confirmed, so the source is in the review queue.");
    expect(out.reason).toContain("The source was saved, but some captions could not be stored.");
    expect(out.reason).toContain("The source was saved, but the transcript could not be stored.");
    expect(repo.listSourceIds(p.id)).toEqual([out.sourceId]);
    const spy2 = vi.spyOn(repo, "addDerivedAsset").mockRejectedValue(new Error("disk full"));
    const [o] = await capture.captureUrls(p.id, [YT], { transcribe: false }, () => {});
    spy2.mockRestore();
    expect(o).toMatchObject({ status: "created", reason: "The source was saved, but some captions could not be stored." });
  });

  it("I6: a miss in a stale index falls back to reading the sources", async () => {
    const p = await project();
    const first = await capture.captureUrl(p.id, YT, { transcribe: false });
    // content out of date while ids are present, and the recorded stamp no longer matches
    handle.db.prepare("UPDATE sources SET platform_post_id = NULL").run();
    handle.db.prepare("UPDATE meta SET value = '{}' WHERE key = 'projectStamps'").run();
    expect(await capture.captureUrl(p.id, YT, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: first.sourceId });
    // rows missing entirely
    handle.db.prepare("DELETE FROM sources").run();
    expect(await capture.captureUrl(p.id, YT, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: first.sourceId });
    expect(worker.submitted.filter((j) => j.type === "capture.download")).toHaveLength(1);
  });

  it("FR-1239 (3): an index with no recorded project stamps is not current: a miss in it falls back to reading the sources", async () => {
    const p = await project();
    const first = await capture.captureUrl(p.id, YT, { transcribe: false });
    // The source keeps its row (so "every source has a row" would hold) but the row no longer names the post, and the
    // index has never been stamped: the miss must not be final, or the post is taken as new and downloaded again.
    handle.db.prepare("UPDATE sources SET platform_post_id = NULL").run();
    handle.db.prepare("DELETE FROM meta WHERE key = 'projectStamps'").run();
    expect(handle.db.prepare("SELECT 1 FROM meta WHERE key = 'projectStamps'").get()).toBeUndefined();
    expect(handle.db.prepare("SELECT id FROM v_sources WHERE project_id = ? AND locked = 0").all(p.id)).toEqual([{ id: first.sourceId }]);
    const reads = vi.spyOn(repo, "getSource");
    expect(await capture.captureUrl(p.id, YT, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: first.sourceId });
    expect(reads.mock.calls.some(([, id]) => id === first.sourceId)).toBe(true); // the files answered
    reads.mockRestore();
    expect(repo.listSourceIds(p.id)).toEqual([first.sourceId]);
    expect(worker.submitted.filter((j) => j.type === "capture.download")).toHaveLength(1);
  });

  /**
   * The set-up of the FR-1108 (5) tests: a second library with a project "Guard" and one beside it, an index whose sink
   * records what a lookup would see at each write, and a capture over both.
   */
  async function guardSetUp(encrypted: boolean) {
    const lib2 = await createLibrary(join(tmp, "Lib2"), "Lib2", deps());
    const handle2 = new IndexHandle(lib2.root);
    closers.push(async () => {
      handle2.close();
      await lib2.close();
    });
    const inner = createIndexSink(handle2, { root: lib2.root, keyRing: ring });
    // What a lookup would see at each write of the post's index row: is the source among the repository's ids, and has
    // it a row? The first write recorded need not be the creating change's own (a capture writes the row again in later
    // changes): what is held is "no row before the repository knows the source".
    const seen: Array<{ id: string; known: boolean; rowBefore: boolean; rowAfter: boolean }> = [];
    // FR-1239 (3): and at the end of each governed change in the project: how many sources the repository knows, and
    // how many of them have a row.
    const ends: Array<{ known: number; rows: number }> = [];
    let ids: () => string[] = () => [];
    let guarded = "";
    const keep = { rows: false };
    const row = (id: string) => handle2.db.prepare("SELECT 1 FROM v_sources WHERE id = ?").get(id) !== undefined;
    const sink: typeof inner = {
      ...inner,
      async indexSource(sf, text) {
        const id = sf.source.id;
        const at = { id, known: ids().includes(id), rowBefore: row(id) };
        await inner.indexSource(sf, text);
        if (sf.source.identifiers.platformPostId) seen.push({ ...at, rowAfter: row(id) });
      },
      removeSource: (id) => (keep.rows ? Promise.resolve() : inner.removeSource(id)),
      forChange: (id, stamps) => {
        const view = inner.forChange!.call(sink, id, stamps);
        const finish = view.finish;
        return Object.assign(view, {
          finish(ok: boolean) {
            if (id === guarded) ends.push({ known: ids().length, rows: ids().filter(row).length });
            return finish.call(view, ok);
          },
        });
      },
    };
    const repo2 = await openTestRepo(lib2, ring, { scryptN: FAST, actor: "tester", index: sink });
    const mk = async (name: string) => (await repo2.createProject({ name, governanceYaml: encrypted ? ENC_GOV : GOV, encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false } })).project;
    const p = await mk("Guard");
    const other = await mk("Beside");
    const c = createLinkCapture({ repo: repo2, worker: new WorkerClient({ repo: repo2, worker, index: { db: handle2.db }, pollMs: 5 }), index: handle2 });
    const downloads = () => worker.submitted.filter((j) => j.type === "capture.download").length;
    ids = () => repo2.listSourceIds(p.id);
    guarded = p.id;
    return { handle2, inner, seen, ends, keep, row, repo2, p, other, c, downloads };
  }

  for (const encrypted of [false, true]) {
    it(`FR-1108 (5): the repository knows a new post before the index has its row (${encrypted ? "encrypted, unlocked" : "plain"} project)`, async () => {
      // A guard of an order, not of a fault: `findExisting` takes the ids from the repository and the rows from the index
      // in one step, so it must never meet a row whose source the repository does not know yet.
      const { handle2, inner, seen, ends, keep, row, repo2, p, other, c, downloads } = await guardSetUp(encrypted);
      const out = await c.captureUrl(p.id, YT, { transcribe: false });
      expect(out.status).toBe("created");
      expect(seen[0]).toEqual({ id: out.sourceId, known: true, rowBefore: false, rowAfter: true });
      for (const s of seen) expect(s).toMatchObject({ id: out.sourceId, known: true, rowAfter: true });
      // FR-1239 (3): and the other way round, the creating change's own row: no change in the project ends with a source
      // the repository knows and the index has no row of (a lookup after it would read the files, or take the post as new).
      expect(ends.some((e) => e.known === 1)).toBe(true);
      for (const e of ends) expect(e.rows).toBe(e.known);
      // and once the change is over the index alone answers: a second capture is a duplicate, with no download
      expect(await c.captureUrl(p.id, YT, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: out.sourceId });
      expect(downloads()).toBe(1);
      // a source without its row, while the recorded stamp is the files' stamp: the miss is not final, the files answer
      handle2.db.prepare("DELETE FROM main.sources WHERE id = ?").run(out.sourceId);
      handle2.db.prepare("DELETE FROM temp.t_sources WHERE id = ?").run(out.sourceId);
      expect(row(out.sourceId!)).toBe(false);
      expect(await c.captureUrl(p.id, YT, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: out.sourceId });
      expect(downloads()).toBe(1);
      await inner.indexSource(await repo2.getSource(p.id, out.sourceId!));
      expect(row(out.sourceId!)).toBe(true);
      // the post belongs to its project only: beside it, the same link is a new source
      const beside = await c.captureUrl(other.id, YT, { transcribe: false });
      expect(beside.status).toBe("created");
      expect(beside.sourceId).not.toBe(out.sourceId);
      expect(downloads()).toBe(2);
      // a removed source whose row stayed behind is not the post: the repository's ids drop the row, the link is new again
      keep.rows = true;
      await repo2.deleteSource(p.id, out.sourceId!);
      keep.rows = false;
      expect(row(out.sourceId!)).toBe(true);
      const again = await c.captureUrl(p.id, YT, { transcribe: false });
      expect(again.status).toBe("created");
      expect(again.sourceId).not.toBe(out.sourceId);
      expect(downloads()).toBe(3);
    });

    it(`FR-1239 (3): with the index current, a lookup reads no source file${encrypted ? "; a source without its in-memory row is not counted as indexed" : ""} (${encrypted ? "encrypted, unlocked" : "plain"} project)`, async () => {
      const { handle2, inner, repo2, p, c, downloads } = await guardSetUp(encrypted);
      const out = await c.captureUrl(p.id, YT, { transcribe: false });
      expect(out.status).toBe("created");
      const reads = vi.spyOn(repo2, "getSource");
      const readsOfFirst = () => reads.mock.calls.filter(([, id]) => id === out.sourceId).length;
      if (encrypted) {
        // The project's in-memory rows dropped by hand while its key stays in the ring: the state of an unlock whose
        // reload has not yet loaded the source. Its row on disk is a manifest row (no post id, locked), and the recorded
        // stamp is still the files' stamp: only the filter `locked = 0` keeps the miss from being final.
        inner.purgeProject!(p.id);
        expect(repo2.isUnlocked(p.id)).toBe(true);
        expect(handle2.db.prepare("SELECT locked FROM v_sources WHERE id = ?").get(out.sourceId)).toEqual({ locked: 1 });
        const set = handle2.db.prepare("UPDATE main.projects SET locked = ? WHERE id = ?");
        // FR-1239 (2): the project's own row says nothing here; the answer is the same with its column at 1 and at 0.
        for (const locked of [0, 1, 0]) {
          expect(set.run(locked, p.id).changes).toBe(1);
          expect(await c.captureUrl(p.id, YT, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: out.sourceId });
          expect(repo2.listSourceIds(p.id)).toEqual([out.sourceId]);
          expect(downloads()).toBe(1);
        }
        expect(readsOfFirst()).toBeGreaterThan(0); // the files answered
        await inner.indexSource(await repo2.getSource(p.id, out.sourceId!));
        expect(handle2.db.prepare("SELECT locked FROM v_sources WHERE id = ?").get(out.sourceId)).toEqual({ locked: 0 });
        reads.mockClear();
      }
      // Speed, held as a count: another link's lookup misses in a current index, and that miss is final.
      const second = await c.captureUrl(p.id, YT_CONFLICT, { transcribe: false });
      expect(second.status).toBe("needs-review"); // that link's own nature
      expect(second.sourceId).not.toBe(out.sourceId);
      expect(readsOfFirst()).toBe(0);
      // and the repeat of the first link is answered by the index's hit: the one read left is not the lookup's, it is
      // the question whether the post was saved only in part (FR-1072).
      reads.mockClear();
      expect(await c.captureUrl(p.id, YT, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: out.sourceId });
      expect(readsOfFirst()).toBe(1);
      expect(downloads()).toBe(2);
    });
  }

  it("I7/M5: 'public' only for a post the platform marks public, seen without a session; access is recorded", async () => {
    const p = await project();
    const pub = await repo.getSource(p.id, (await capture.captureUrl(p.id, YT, { transcribe: false })).sourceId!);
    expect(pub.source.provenance.legal.status).toBe("public");
    expect(pub.source.provenance.access).toBe("public");
    const unlisted = await repo.getSource(p.id, (await capture.captureUrl(p.id, YT_CONFLICT, { transcribe: false })).sourceId!);
    expect(unlisted.source.provenance.legal.status).toBe("unknown");
    const ig = await repo.getSource(p.id, (await capture.captureUrl(p.id, IG, { transcribe: false })).sourceId!);
    expect(ig.source.provenance.legal.status).toBe("unknown"); // gallery-dl gives no availability
    await repo.acknowledge(p.id, "cookies");
    const signed = await repo.getSource(p.id, (await capture.captureUrl(p.id, TT, { transcribe: false, cookiesFromBrowser: "brave" })).sourceId!);
    expect(signed.source.provenance.legal.status).toBe("unknown");
    expect(signed.source.provenance.access).toBe("signed-in-session");
    expect(JSON.stringify(signed.source.provenance)).not.toContain("brave");
  });

  it("M1: the acknowledgement is asked before a profile link is handed on", async () => {
    const p = await project();
    let called = false;
    const c = createLinkCapture({ repo, worker: client, captureProfile: async (_p, url) => ((called = true), { url, status: "created" }) });
    await expect(c.captureUrl(p.id, "https://www.instagram.com/fake_photographer/", { transcribe: false, cookiesFromBrowser: "chrome" })).rejects.toBeInstanceOf(AcknowledgementRequiredError);
    expect(called).toBe(false);
  });

  it("M2: the post's data without any media file is an incomplete source", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "infoonly";
    const out = await capture.captureUrl(p.id, YT, { transcribe: true });
    expect(out).toMatchObject({ status: "incomplete", errorCode: "NO_MEDIA" });
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.source.availability.status).toBe("incomplete");
    expect(sf.assets.map((a) => a.kind)).toEqual(["thumbnail", "platform-metadata"]);
  });

  // FR-839: a destruction with its texts follows the file that each text says it was made from, so subtitles must name one.
  describe("FR-839: the origin of subtitles saved without a recording", () => {
    /** The post's data and its subtitles come back, with no recording (and, when asked, with a comments file). */
    async function withoutRecording(o: { comments?: boolean } = {}) {
      const p = await project();
      process.env.FAKE_TOOL_MODE = "infoonly";
      const w = await startToolWorker({
        beforeCapture: async (job) => {
          await mkdir(job.output, { recursive: true });
          await writeFile(join(job.output, "aoTest00001.en.vtt"), "WEBVTT\n\n00:00.000 --> 00:01.000\nplatform caption words\n");
          if (o.comments) await writeFile(join(job.output, "aoTest00001.comments.json"), JSON.stringify([{ id: "c1", author: "commenter_one", text: "Lovely!" }]));
        },
      });
      closers.push(() => w.close());
      const c = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle });
      const out = await c.captureUrl(p.id, YT, { transcribe: false });
      expect(out).toMatchObject({ status: "incomplete", errorCode: "NO_MEDIA" });
      return { p, sf: await repo.getSource(p.id, out.sourceId!) };
    }

    it.each([
      ["takes them along with the option", true],
      ["keeps them without it", false],
    ] as const)("only the platform's data file was saved with them: they name it, and its destruction %s", async (_what, includeDerived) => {
      const { p, sf } = await withoutRecording();
      expect(sf.assets.map((a) => [a.role, a.kind])).toEqual([["original", "thumbnail"], ["original", "platform-metadata"], ["derived", "platform-captions"]]);
      const data = fileOf(sf, "platform-metadata")[0]!;
      const captions = fileOf(sf, "platform-captions")[0]!;
      expect(captions.derivation).toEqual({ parents: [data.id], operation: "platform-captions", provider: "platform", ranAt: "youtube", params: { tool: "yt-dlp", track: "en", name: "English" }, at: expect.any(String), triggeredBy: "capture" });
      const { certificate } = await destroyRaw(repo, p.id, [data.id], "tester", { includeDerived });
      expect((certificate.assets as Array<{ assetId: string }>).map((a) => a.assetId)).toEqual(includeDerived ? [data.id, captions.id] : [data.id]);
      const after = await repo.getSource(p.id, sf.source.id);
      expect(after.assets.map((a) => [a.kind, a.status, existsSync(join(lib.root, a.path))])).toEqual([
        ["thumbnail", undefined, true],
        ["platform-metadata", "destroyed", false],
        ["platform-captions", includeDerived ? "destroyed" : undefined, !includeDerived],
      ]);
    });

    it.each([["an open project", false], ["an encrypted one", true]] as const)("nothing else was saved with them (FR-1166), in %s: they are kept as the raw files of the source, are on the list of raw data that is due, and go with it", async (_what, encrypted) => {
      const p = await project(RAW_DUE_GOV, encrypted);
      process.env.FAKE_TOOL_MODE = "live"; // the tool ends well and brings nothing more
      const w = await startToolWorker({
        beforeCapture: async (job) => {
          await mkdir(job.output, { recursive: true });
          for (const t of ["en", "de"]) await writeFile(join(job.output, `aoTest00001.${t}.vtt`), `WEBVTT\n\n00:00.000 --> 00:01.000\ncaption words ${t}\n`);
        },
      });
      closers.push(() => w.close());
      const c = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle });
      const out = await c.captureUrl(p.id, YT, { transcribe: false });
      expect(out).toMatchObject({ status: "incomplete" });
      const sf = await repo.getSource(p.id, out.sourceId!);
      expect(sf.assets.map((a) => [a.role, a.kind, / - platform-captions - (\S+)\.vtt(\.enc)?$/.exec(base(a.path))?.[1]])).toEqual([["original", "platform-captions", "de"], ["original", "platform-captions", "en"]]);
      const ids = sf.assets.map((a) => a.id);
      expect(Object.keys(sf.source.provenance.fileHashes).sort()).toEqual([...ids].sort());
      expect(sf.assets.every((a) => a.encrypted === encrypted)).toBe(true);
      // Sealed once: opened with the project's key, each holds its words.
      const words = async (a: (typeof sf.assets)[number]) => {
        const raw = await readFile(join(lib.root, a.path));
        return (encrypted ? await decryptBytes((id) => ring.get(id), raw) : raw).toString("utf8");
      };
      expect(await Promise.all(sf.assets.map(words))).toEqual(["de", "en"].map((t) => `WEBVTT\n\n00:00.000 --> 00:01.000\ncaption words ${t}\n`));
      expect(await retentionDue(repo, p.id, new Date("2099-01-01T00:00:00Z"))).toEqual([{ sourceId: sf.source.id, assetIds: ids }]);
      await destroyRaw(repo, p.id, ids, "tester");
      expect(sf.assets.some((a) => existsSync(join(lib.root, a.path)))).toBe(false);
      expect((await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("capture-"))).toEqual([]);
    });

    it("a comments file was saved with them too: they name that, as before", async () => {
      const { sf } = await withoutRecording({ comments: true });
      expect(sf.assets.map((a) => a.kind).sort()).toEqual(["platform-captions", "platform-comments", "platform-metadata", "thumbnail"]);
      expect(fileOf(sf, "platform-captions")[0]!.derivation?.parents).toEqual([fileOf(sf, "platform-comments")[0]!.id]);
    });
  });

  it("R42b: governance changed during the download → POLICY_CHANGED, nothing stored, one deny audited after the one allow", async () => {
    const p = await project();
    const w2 = await startToolWorker({
      beforeCapture: async () => {
        await writeFile(join(lib.root, p.folder, "governance.yaml"), NO_DOWNLOADER_GOV);
      },
    });
    closers.push(() => w2.close());
    const c2 = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w2, pollMs: 5 }), index: handle });
    const out = await c2.captureUrl(p.id, YT, { transcribe: false });
    expect(out).toEqual({
      url: YT,
      status: "failed",
      errorCode: "POLICY_CHANGED",
      reason: "This project's rules changed during the download, so nothing was saved.",
    });
    expect(repo.listSourceIds(p.id)).toEqual([]);
    const evs = await captureEvents(p.folder);
    expect(evs.map((e) => e.decision?.result)).toEqual(["allow", "deny"]);
    expect((await auditEvents(p.folder)).filter((e) => e.action === "store" && e.details?.op !== "project.create")).toEqual([]);
    expect((await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("capture-"))).toEqual([]);
  });

  it("R42b: an expired protocol mid-download also stops a refresh before the new snapshot is stored", async () => {
    const p = await project();
    const first = await capture.captureUrl(p.id, YT, { transcribe: false });
    const before = (await repo.getSource(p.id, first.sourceId!)).assets.length;
    const w2 = await startToolWorker({
      beforeCapture: async () => {
        await writeFile(join(lib.root, p.folder, "governance.yaml"), `${GOV}protocol:\n  number: "X-1"\n  expires: "2020-01-01"\n`);
      },
    });
    closers.push(() => w2.close());
    const c2 = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w2, pollMs: 5 }), index: handle });
    const out = await c2.captureUrl(p.id, YT, { transcribe: false, refreshIfExists: true });
    expect(out).toMatchObject({ status: "failed", errorCode: "POLICY_CHANGED" });
    expect((await repo.getSource(p.id, first.sourceId!)).assets.length).toBe(before);
  });
});

describe("R116: one per-platform lane per library", () => {
  it("two link captures (two queues) on the same library never download from one platform at the same time", async () => {
    const p = await project();
    const inFlight = new Map<string, number>();
    const overlaps: string[] = [];
    let downloads = 0;
    const fake = {
      async submit(_pid: string, job: { type: string; input: string }) {
        const platform = classifyUrl(job.input).platform;
        const n = (inFlight.get(platform) ?? 0) + 1;
        inFlight.set(platform, n);
        if (n > 1) overlaps.push(platform);
        downloads++;
        await new Promise((r) => setTimeout(r, 5));
        inFlight.set(platform, n - 1);
        const { WorkerJobError } = await import("../worker-client.js");
        throw new WorkerJobError("TOOL_FAILED", "the tool failed");
      },
    } as unknown as WorkerClient;
    const a = createLinkCapture({ repo, worker: fake, index: handle });
    const b = createLinkCapture({ repo, worker: fake, index: handle });
    const urls = (k: string) => Array.from({ length: 4 }, (_, i) => `https://www.youtube.com/watch?v=aoLane${k}000${i}`);
    await Promise.all([a.captureUrls(p.id, urls("A"), { transcribe: false }), b.captureUrls(p.id, urls("B"), { transcribe: false })]);
    expect(downloads).toBe(8);
    expect(overlaps).toEqual([]);
  });
});

describe("a missing tool (Task 48a, R126)", () => {
  it("FR-1025: without the video tools a video that has no ready-made file is not saved as a silent picture and a sound; the tool is named", async () => {
    process.env.FAKE_TOOL_MODE = "noready";
    const w = await startToolWorker({ ffmpeg: false });
    closers.push(() => w.close());
    const p = await project();
    const c = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle });
    expect(await c.captureUrl(p.id, YT, { transcribe: false })).toEqual({ url: YT, status: "failed", errorCode: "TOOL_NOT_INSTALLED", tool: "ffmpeg", reason: toolMissingReason("ffmpeg") });
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  async function withMissing(...missing: string[]): Promise<LinkCapture> {
    const w = await startToolWorker({ missing });
    closers.push(() => w.close());
    return createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle });
  }

  it("a video link without the video downloader names it and says how to get it; nothing is saved", async () => {
    const p = await project();
    const out = await (await withMissing("video-downloader")).captureUrl(p.id, YT, { transcribe: false });
    expect(out).toEqual({ url: YT, status: "failed", errorCode: "TOOL_NOT_INSTALLED", tool: "video-downloader", reason: toolMissingReason("video-downloader") });
    expect(out.reason).toMatch(/video downloader is not installed/i);
    expect(out.reason).toMatch(/the Optional tools screen/);
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("a photo post without the image downloader names it", async () => {
    const p = await project();
    const out = await (await withMissing("image-downloader")).captureUrl(p.id, IG, { transcribe: false });
    expect(out).toMatchObject({ status: "failed", errorCode: "TOOL_NOT_INSTALLED", tool: "image-downloader" });
    expect(out.reason).toMatch(/image downloader is not installed/i);
  });

  it("a capture whose speech model is missing saves the source and names the model in its note", async () => {
    const p = await project();
    const out = await (await withMissing("speech-small")).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "small" });
    expect(out.status).toBe("created");
    expect(out.tool).toBe("speech-small");
    expect(out.reason).toMatch(/small speech model is not installed/i);
    expect(out.reason).toMatch(/the Optional tools screen/);
  });

  it("the plain reason for the code is no longer the generic one, and names no path or address", () => {
    expect(plainReason("TOOL_NOT_INSTALLED")).not.toBe(plainReason("SOMETHING_ELSE"));
    expect(plainReason("TOOL_NOT_INSTALLED")).toMatch(/the Optional tools screen/);
    for (const t of ["video-downloader", "image-downloader", "speech-tiny", "speech-large-v3", "ffmpeg", "ocr", "unknown-thing"]) {
      expect(toolMissingReason(t)).toMatch(/not installed/);
      expect(toolMissingReason(t)).not.toMatch(/:\/\/|[\\/]home/);
    }
    expect(toolMissingReason("speech-large-v3")).toMatch(/large-v3 speech model/);
  });
});

describe("the default speech model (R158)", () => {
  it("a capture that transcribes without naming a model asks for the shared default", async () => {
    const { DEFAULT_SPEECH_MODEL } = await import("@ao/shared");
    const p = await project();
    const out = await capture.captureUrl(p.id, YT, { transcribe: true });
    expect(out.status).toBe("created");
    const job = worker.submitted.find((j) => j.type === "audio.transcribe");
    expect(job?.params.model).toBe(DEFAULT_SPEECH_MODEL);
    expect(DEFAULT_SPEECH_MODEL).toBe("medium");
  });
});

describe("the speech model names in sentences (R158)", () => {
  it("every shared speech model is named, and nothing else is taken for one", async () => {
    const { SPEECH_MODELS } = await import("@ao/shared");
    for (const m of SPEECH_MODELS) expect(toolMissingReason(`speech-${m}`)).toMatch(new RegExp(`^The ${m} speech model is not installed`));
    expect(toolMissingReason("speech-huge")).toMatch(/^A tool this needs/);
  });

  it("the sentences carry no list of model names of their own", async () => {
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(new URL("./errors.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/large-v3|\btiny\b/);
  });
});

describe("the requested quality and the platform's reason (whole channels, Task 3)", () => {
  it("the requested quality is passed to the worker and recorded on the stored recording", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, YT, { transcribe: false, quality: "audio" });
    expect(out).toMatchObject({ status: "created" });
    const job = worker.submitted.find((j) => j.type === "capture.download");
    expect(job?.params.quality).toBe("audio");
    const sf = await repo.getSource(p.id, out.sourceId!);
    const media = sf.assets.filter((a) => a.role === "original" && (a.kind === "audio" || a.kind === "video"));
    expect(media.map((a) => [a.kind, a.path.endsWith(".m4a")])).toEqual([["audio", true]]);
    expect(media[0]!.metadata).toMatchObject({ requestedQuality: "audio" });
    // Only the recording carries it: the thumbnail and the platform's data do not.
    for (const a of sf.assets.filter((x) => x.kind !== "audio")) expect(a.metadata?.requestedQuality).toBeUndefined();

    // Without a requested quality nothing is recorded.
    const plain = await capture.captureUrl(p.id, YT_CONFLICT, { transcribe: false });
    const sf2 = await repo.getSource(p.id, plain.sourceId!);
    for (const a of sf2.assets) expect(a.metadata?.requestedQuality).toBeUndefined();
  });

  it("a worker failure's platform reason is carried on the outcome", async () => {
    const p = await project();
    const { WorkerJobError } = await import("../worker-client.js");
    vi.spyOn(client, "submit").mockRejectedValue(new WorkerJobError("NOT_FOUND_OR_REMOVED", "the post was not found", undefined, "Video unavailable."));
    const out = await capture.captureUrl(p.id, YT, { transcribe: false });
    expect(out).toEqual({ url: YT, status: "failed", errorCode: "NOT_FOUND_OR_REMOVED", reason: plainReason("NOT_FOUND_OR_REMOVED"), platformReason: "Video unavailable." });
  });
});

describe("FR-825 point 4: a link capture's transcription in an encrypted project", () => {
  it("takes its text in memory: nothing of the transcript plain under the library at any sealed file or after; the transcript stored; nothing left of its copies", async () => {
    const w = await startToolWorker({ textInMemory: true });
    closers.push(() => w.close());
    const c = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle });
    const p = await project(ENC_GOV, true);
    const words = "Welcome to the market.";
    const walkAll = async (dir: string): Promise<string[]> => {
      const out: string[] = [];
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const f = join(dir, e.name);
        if (e.isDirectory()) out.push(...(await walkAll(f)));
        else out.push(f);
      }
      return out;
    };
    const plainUnder = async () => {
      const found: string[] = [];
      for (const f of await walkAll(lib.root)) if ((await readFile(f).catch(() => Buffer.alloc(0))).includes(words)) found.push(f.slice(lib.root.length + 1));
      return found;
    };
    const atSeams: string[][] = [];
    publishSeams.afterFile = async (dest) => {
      if (dest.endsWith("transcript.vtt") || dest.endsWith("segments.json")) atSeams.push(await plainUnder());
    };
    onTestFinished(() => {
      publishSeams.afterFile = undefined;
    });
    const out = await c.captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" });
    const asked = w.submitted.filter((j) => j.type === "audio.transcribe");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.params.returnText).toBe(true);
    expect(atSeams).toEqual([[], []]);
    expect(await plainUnder()).toEqual([]);
    const sf = await repo.getSource(p.id, out.sourceId!);
    const transcript = sf.assets.filter((a) => a.kind === "transcript");
    expect(transcript).toHaveLength(2);
    for (const a of transcript) {
      expect(a.encrypted).toBe(true);
      const plain = await decryptBytes((id) => ring.get(id), await readFile(join(lib.root, a.path)));
      expect(plain.toString("utf8")).toContain(words);
    }
    // The work folders are gone with what was sealed into them (dropStoredCopies, then the capture's own end).
    expect((await readdir(join(lib.root, ".tmp")).catch(() => [] as string[])).filter((n) => n.startsWith("capture-") || n.startsWith("worker-"))).toEqual([]);
  });
});

describe("FR-1034: the signed-in person and the place of a post", () => {
  /** What the made-up posts say of their place: its name, its number, its short name, its address. */
  const PLACE: Record<string, string[]> = {
    [IG]: ["Riverside Market Hall", "900000000000077", "riverside-market-hall", "location_"],
    [TT_PHOTO]: ["Riverside Dance Hall", "900000000000088", "Example Quay", "locationCreated"],
    [YT]: ["KUMASI TEST MARKET"],
  };
  const hiding = (mode: string) => `${GOV}sharing:\n  locationMetadata: ${mode}\n`;
  const details = async (sf: SourceFile): Promise<Array<Record<string, unknown>>> => {
    const out = [];
    for (const a of fileOf(sf, "platform-metadata")) {
      const raw = await readFile(join(lib.root, a.path));
      out.push(JSON.parse((a.encrypted ? await decryptBytes((id) => ring.get(id), raw) : raw).toString("utf8")) as Record<string, unknown>);
    }
    return out;
  };
  /** Every file of the library (as it lies on the disk) that holds one of the words. */
  const holding = async (words: string[]): Promise<string[]> => {
    const out: string[] = [];
    for (const e of await readdir(lib.root, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const text = await readFile(join(e.parentPath, e.name), "utf8");
      for (const w of words) if (text.includes(w)) out.push(`${e.name}: ${w}`);
    }
    return out;
  };
  const placedStores = async (folder: string) =>
    (await auditEvents(folder)).filter((e) => e.action === "store" && e.decision?.conditions?.some((c) => (c as { type?: string }).type === "location"));

  it("whether the signed-in person liked or saved a post, or knows its author, is stored nowhere; the post's counts are", async () => {
    const p = await project();
    const words = ['"liked"', '"digged"', '"collected"', '"relation"'];
    const stored: Array<Record<string, unknown>> = [];
    for (const url of [IG, TT_PHOTO]) {
      const out = await capture.captureUrl(p.id, url, { transcribe: false });
      expect([url, out.status]).toEqual([url, "created"]);
      const sf = await repo.getSource(p.id, out.sourceId!);
      stored.push((await details(sf))[0]!, sf.source.provenance.platformSnapshot as Record<string, unknown>);
    }
    expect(await holding(words)).toEqual([]);
    for (const ig of stored.slice(0, 2)) expect(ig).toMatchObject({ likes: 42, tags: ["#markets", "#rivers"] });
    for (const tt of stored.slice(2)) expect(tt).toMatchObject({ stats: { diggCount: 10, collectCount: 5 }, author: { uniqueId: "fake.dancer" } });
  });

  it.each(["coarsen", "strip"])("a project that hides places (%s) and is not encrypted stores the post without its place: no file of the library holds it, and nothing else is missing", async (mode) => {
    const p = await project(hiding(mode));
    for (const url of [IG, TT_PHOTO, YT]) {
      const out = await capture.captureUrl(p.id, url, { transcribe: false });
      // Saved as before: not refused, and no word about it.
      expect([url, out.status, out.reason]).toEqual([url, "created", undefined]);
      const again = await capture.captureUrl(p.id, url, { transcribe: false, refreshIfExists: true });
      expect([url, again.status, again.reason]).toEqual([url, "refreshed", undefined]);
      expect(await details(await repo.getSource(p.id, out.sourceId!))).toHaveLength(2);
    }
    expect(await holding(Object.values(PLACE).flat())).toEqual([]);
    expect(await placedStores(p.folder)).toEqual([]);
    const of = async (platform: string) => {
      for (const id of repo.listSourceIds(p.id)) {
        const sf = await repo.getSource(p.id, id);
        if (sf.source.identifiers.platform === platform) return details(sf);
      }
      return [];
    };
    for (const d of await of("instagram")) {
      expect(d).toMatchObject({ post_shortcode: "CfAkEcArO01", likes: 42, coauthors: [{ username: "fake_second_author" }], tagged_users: [{ username: "fake_tagged_person" }] });
    }
    for (const d of await of("tiktok")) expect(d).toMatchObject({ id: "7000000000000000002", desc: expect.stringContaining("Market colours"), author: { nickname: "Fake Dancer" } });
    for (const d of await of("youtube")) expect(d).toMatchObject({ id: "aoTest00001", duration: 61, tags: expect.any(Array) });
  });

  it("an encrypted project stores the place sealed, by the decision a photo with a place gets", async () => {
    const p = await project(ENC_GOV, true);
    for (const url of [IG, TT_PHOTO, YT]) {
      const before = (await placedStores(p.folder)).length;
      const out = await capture.captureUrl(p.id, url, { transcribe: false });
      expect([url, out.status, out.reason]).toEqual([url, "created", undefined]);
      expect([url, (await placedStores(p.folder)).slice(before).map((e) => [e.decision?.result, e.decision?.conditions])]).toEqual([
        url, [["allow_with_conditions", [{ type: "encrypt" }, { type: "location", mode: "coarsen" }]]],
      ]);
      const again = await capture.captureUrl(p.id, url, { transcribe: false, refreshIfExists: true });
      expect([url, again.status]).toEqual([url, "refreshed"]);
      expect([url, (await placedStores(p.folder)).length - before]).toEqual([url, 2]);
      const sf = await repo.getSource(p.id, out.sourceId!);
      for (const d of [...(await details(sf)), sf.source.provenance.platformSnapshot]) for (const w of PLACE[url]!) expect([url, w, JSON.stringify(d).includes(w)]).toEqual([url, w, true]);
    }
    expect(await holding(Object.values(PLACE).flat())).toEqual([]); // sealed
  });

  it('with the rule "keep" the place is stored as before, in a project that is not encrypted too', async () => {
    const p = await project(hiding("keep"));
    for (const url of [IG, TT_PHOTO, YT]) {
      const out = await capture.captureUrl(p.id, url, { transcribe: false });
      expect([url, out.status]).toEqual([url, "created"]);
      const sf = await repo.getSource(p.id, out.sourceId!);
      for (const d of [...(await details(sf)), sf.source.provenance.platformSnapshot]) for (const w of PLACE[url]!) expect([url, w, JSON.stringify(d).includes(w)]).toEqual([url, w, true]);
    }
    expect(await placedStores(p.folder)).toEqual([]);
  });

  it("a place that is there but empty is no place: the details are stored as they are", async () => {
    const { hasPlace, withoutPlace } = await import("./snapshot.js");
    const none = { location: null, location_name: "", poi: {}, user: { city_name: "", zip: "" }, images: [{ width: 1 }] };
    expect(hasPlace(none)).toBe(false);
    expect(hasPlace({ user: { posts: [{ contentLocation: { address: "x" } }] } })).toBe(true);
    expect(withoutPlace({ id: 1, location_id: 5, user: { username: "a", latitude: 0, longitude: 1.5 }, list: [{ locationCreated: "GB", ok: true }], description: "At the location of the market" }))
      .toEqual({ id: 1, user: { username: "a" }, list: [{ ok: true }], description: "At the location of the market" });
  });
});

describe("FR-1072, FR-1120: a post that was saved in part is completed when it is asked for again", () => {
  const MARK = { status: "incomplete", reason: "Only part of this post was saved." };
  const [AS_VIDEO, AS_PHOTO] = ["video", "photo"].map((x) => `https://www.tiktok.com/@fake.dancer/${x}/7000000000000000002`) as [string, string];
  const downloads = () => worker.submitted.filter((j) => j.type === "capture.download").map((j) => [j.params.tool, j.input]);
  const textOf = async (a: SourceFile["assets"][number]) => {
    const raw = await readFile(join(lib.root, a.path));
    return (a.encrypted ? await decryptBytes((id) => ring.get(id), raw) : raw).toString("latin1");
  };
  /** What stands in the source, in its order: the pictures and sounds by their words, anything else by its kind. */
  const held = async (sf: SourceFile) =>
    Promise.all(sf.assets.map(async (a) => (a.status === "destroyed" ? `destroyed ${a.kind}` : ["image", "audio", "video"].includes(a.kind) ? (await textOf(a)).replace(/^.*?(fake|ID3 )/s, "$1") : a.kind)));
  /** An Instagram post of three pictures of which the second did not come. */
  async function inPart(gov = GOV, encrypted = false) {
    const p = await project(gov, encrypted);
    process.env.FAKE_TOOL_MODE = "missingmedia";
    const out = await capture.captureUrl(p.id, IG, { transcribe: false });
    delete process.env.FAKE_TOOL_MODE;
    expect(out).toMatchObject({ status: "incomplete" });
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(await held(sf)).toEqual(["fake jpeg 1", "fake jpeg 3", "platform-metadata"]);
    worker.submitted.length = 0;
    return { p, id: out.sourceId!, sf };
  }
  /** A capture whose download is preceded by `meanwhile`. */
  async function during(meanwhile: () => Promise<unknown>) {
    const w = await startToolWorker({ beforeCapture: async () => void (await meanwhile()) });
    closers.push(() => w.close());
    return createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle });
  }

  it.each([["an open project", false, false], ["an encrypted one", true, false], ["asked as a refresh", false, true]] as const)(
    "the missing picture comes into the same source, in its place, with the details of today; the mark goes; the whole post is then not downloaded again (%s)",
    async (_what, encrypted, refreshIfExists) => {
      const { p, id, sf } = await inPart(encrypted ? ENC_GOV : GOV, encrypted);
      expect(await capture.captureUrl(p.id, IG, { transcribe: false, refreshIfExists })).toEqual({ url: IG, status: "refreshed", sourceId: id });
      expect(repo.listSourceIds(p.id)).toEqual([id]);
      const now = await repo.getSource(p.id, id);
      expect(await held(now)).toEqual(["fake jpeg 1", "fake jpeg 2", "fake jpeg 3", "platform-metadata", "platform-metadata"]);
      expect(now.source.availability).toEqual({ status: "available" });
      // The files that were there are the same ones, and each new file is where its record says, sealed as the project asks.
      for (const a of sf.assets) expect(now.assets).toContainEqual(a);
      expect(now.assets.every((a) => a.role === "original" && a.encrypted === encrypted && existsSync(join(lib.root, a.path)))).toBe(true);
      expect(new Set(now.assets.map((a) => a.path)).size).toBe(5);
      expect(base(now.assets[4]!.path)).toMatch(/platform-metadata \d{4}-\d{2}-\d{2} \d{4} UTC\.json(\.enc)?$/);
      expect(now.source.provenance).toEqual(sf.source.provenance);
      expect(downloads()).toHaveLength(1);
      expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: id });
      expect(downloads()).toHaveLength(1);
      // One decision for each time it was asked for, and the files in one audited change.
      const events = await auditEvents(p.folder);
      expect(events.filter((e) => e.action === "capture")).toHaveLength(3);
      expect(events.filter((e) => e.details?.op === "asset.add-original")).toHaveLength(1);
      expect((await repo.verifyAudit(p.id)).ok).toBe(true);
      expect((await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("capture-"))).toEqual([]);
    },
  );

  it("still in part: nothing is stored twice, the mark stays as it was, and it is asked for again next time", async () => {
    const { p, id, sf } = await inPart();
    process.env.FAKE_TOOL_MODE = "missingmedia";
    for (const n of [1, 2]) {
      expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "incomplete", sourceId: id, reason: MARK.reason });
      expect(downloads()).toHaveLength(n);
      const now = await repo.getSource(p.id, id);
      expect((await held(now)).filter((k) => k !== "platform-metadata")).toEqual(["fake jpeg 1", "fake jpeg 3"]);
      expect(now.source.availability).toEqual(sf.source.availability);
    }
  });

  it("a part of what is missing comes: it is kept, and the mark stays until the rest is there", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "partial"; // the second of two videos is refused, then the first
    const first = await capture.captureUrl(p.id, IG_TWO, { transcribe: false });
    const [one] = await held(await repo.getSource(p.id, first.sourceId!));
    process.env.FAKE_TOOL_MODE = "partial-first";
    expect(await capture.captureUrl(p.id, IG_TWO, { transcribe: false })).toMatchObject({ status: "incomplete", errorCode: "RATE_LIMITED", sourceId: first.sourceId });
    const sf = await repo.getSource(p.id, first.sourceId!);
    expect(sf.source.availability.status).toBe("incomplete");
    const both = await held(sf);
    expect(both.filter((k) => k.startsWith("fake"))).toEqual([one, expect.not.stringMatching(new RegExp(`^${one}$`))]);
    delete process.env.FAKE_TOOL_MODE;
    // Asked with another quality now: the parts that are there are not fetched in a second form.
    expect(await capture.captureUrl(p.id, IG_TWO, { transcribe: false, quality: "audio" })).toMatchObject({ status: "refreshed" });
    const whole = await repo.getSource(p.id, first.sourceId!);
    expect((await held(whole)).filter((k) => k.startsWith("fake"))).toEqual(both.filter((k) => k.startsWith("fake")));
    expect(whole.source.availability).toEqual({ status: "available" });
  });

  it.each([
    ["RATE_LIMITED", "partial"],
    ["NETWORK_LOST", "partialnetwork"],
    ["LOGIN_REQUIRED", "login"],
    ["NOT_FOUND_OR_REMOVED", "notfound"],
  ])("refused with %s: the source stays exactly as it was, and is completed later", async (code, mode) => {
    const { p, id, sf } = await inPart();
    process.env.FAKE_TOOL_MODE = mode;
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toEqual({ url: IG, status: "failed", errorCode: code, reason: plainReason(code) });
    expect(await repo.getSource(p.id, id)).toEqual(sf);
    delete process.env.FAKE_TOOL_MODE;
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed", sourceId: id });
  });

  it("what a person did with the source stays, also what they did while it downloaded", async () => {
    const { p, id } = await inPart();
    const col = await repo.createCollection(p.id, "Rivers");
    await repo.updateSource(p.id, id, { title: { variants: [{ lang: "en", kind: "original", value: "My own title" }] }, issued: "2019-05-04" });
    const c = await during(() => repo.setMembership(p.id, id, { collectionIds: [col.id] }));
    const before = await repo.getSource(p.id, id);
    expect(await c.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed", sourceId: id });
    const { source, ...rest } = await repo.getSource(p.id, id);
    expect(source).toEqual({ ...before.source, collectionIds: [col.id], availability: { status: "available" }, modifiedAt: source.modifiedAt });
    expect(rest).toMatchObject({ fieldEvidence: before.fieldEvidence, verification: before.verification });
    expect(rest.assets).toHaveLength(5);
  });

  it("deleted while it downloaded: it does not come back", async () => {
    const { p, id } = await inPart();
    const c = await during(() => repo.deleteSource(p.id, id));
    expect(await c.captureUrl(p.id, IG, { transcribe: false })).toEqual({ url: IG, status: "failed", errorCode: "CAPTURE_FAILED", reason: plainReason("CAPTURE_FAILED") });
    expect(repo.listSourceIds(p.id)).toEqual([]);
  });

  it("the rules changed, or the capture ended, while it downloaded: nothing is stored", async () => {
    const { p, id, sf } = await inPart();
    let ended = false;
    const c = await during(async () => (ended = true));
    expect(await c.captureUrls(p.id, [IG], { transcribe: false }, undefined, { cancelled: () => ended })).toMatchObject([{ status: "failed", errorCode: "CANCELLED" }]);
    const strict = await during(() => writeFile(join(lib.root, p.folder, "governance.yaml"), NO_DOWNLOADER_GOV));
    expect(await strict.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "failed", errorCode: "POLICY_CHANGED" });
    expect(await repo.getSource(p.id, id)).toEqual(sf);
  });

  it("a file that was destroyed does not come back; the others are completed, and the post is then whole", async () => {
    const { p, id, sf } = await inPart();
    await destroyRaw(repo, p.id, [sf.assets[0]!.id], "tester");
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed", sourceId: id });
    const now = await repo.getSource(p.id, id);
    expect(await held(now)).toEqual(["destroyed image", "fake jpeg 2", "fake jpeg 3", "platform-metadata", "platform-metadata"]);
    // A whole post of which one file is destroyed is not asked for again.
    await destroyRaw(repo, p.id, [now.assets[1]!.id], "tester");
    worker.submitted.length = 0;
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "duplicate" });
    expect(downloads()).toEqual([]);
  });

  it("a destroyed file that the platform now gives in other bytes cannot be told from the missing one: neither is stored", async () => {
    const { p, id, sf } = await inPart();
    await destroyRaw(repo, p.id, [sf.assets[0]!.id], "tester");
    const file = join(lib.root, sf.source.folder, "source.json");
    // As if the platform had given the first picture in another form when it was saved.
    const record = JSON.parse(await readFile(file, "utf8")) as { assets: Array<{ sha256: string }>; source: { provenance: { fileHashes: Record<string, string> } } };
    record.assets[0]!.sha256 = record.source.provenance.fileHashes[sf.assets[0]!.id] = "0".repeat(64);
    await writeFile(file, JSON.stringify(record));
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "incomplete", reason: MARK.reason, sourceId: id });
    const now = await repo.getSource(p.id, id);
    expect((await held(now)).filter((k) => k !== "platform-metadata")).toEqual(["destroyed image", "fake jpeg 3"]);
    expect(now.source.availability).toMatchObject(MARK);
  });

  it("every saved file was destroyed: nothing of the post is fetched again", async () => {
    const { p, id, sf } = await inPart();
    await destroyRaw(repo, p.id, sf.assets.map((a) => a.id), "tester");
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: id });
    expect(downloads()).toEqual([]);
  });

  it("asked for twice at once, by two queues: one set of files", async () => {
    const { p, id } = await inPart();
    const other = createLinkCapture({ repo, worker: client, index: handle });
    const got = await Promise.all([capture.captureUrl(p.id, IG, { transcribe: false }), other.captureUrl(p.id, IG, { transcribe: false })]);
    expect(got.map((o) => [o.status, o.sourceId])).toEqual([["refreshed", id], ["duplicate", id]]);
    expect(await held(await repo.getSource(p.id, id))).toEqual(["fake jpeg 1", "fake jpeg 2", "fake jpeg 3", "platform-metadata", "platform-metadata"]);
  });

  it("completed meanwhile by another way: the change reads the source itself and adds no file twice", async () => {
    const { p, id } = await inPart();
    // Another repository's lane is not this one's: here the same capture is made inside the download.
    let once = true;
    const c = await during(async () => {
      if (!once) return;
      once = false;
      const { work, file } = { work: await mkdtemp(join(tmp, "side-")), file: "two.jpg" };
      await writeFile(join(work, file), Buffer.from("\xff\xd8\xff\xe0 fake jpeg 2", "latin1"));
      await repo.addOriginalAsset(p.id, id, { fromPath: join(work, file), kind: "image", ext: "jpg", label: "two" });
    });
    expect(await c.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed" });
    expect((await held(await repo.getSource(p.id, id))).filter((k) => k !== "platform-metadata").sort()).toEqual(["fake jpeg 1", "fake jpeg 2", "fake jpeg 3"]);
  });

  it.each([["none of them there yet", false], ["one of them there already", true]])("the video of a post of which only the details came is added with its subtitles (%s), and transcribed when that is asked", async (_what, subtitle) => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "infoonly";
    const w = await startToolWorker({
      beforeCapture: async (job) => {
        await mkdir(job.output, { recursive: true });
        if (subtitle) await writeFile(join(job.output, "aoTest00001.en.vtt"), "WEBVTT\n\n00:00.000 --> 00:01.000\nplatform caption words\n");
      },
    });
    closers.push(() => w.close());
    const c = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle });
    const out = await c.captureUrl(p.id, YT, { transcribe: false });
    expect(out).toMatchObject({ status: "incomplete", errorCode: "NO_MEDIA" });
    expect(fileOf(await repo.getSource(p.id, out.sourceId!), "platform-captions")).toHaveLength(subtitle ? 1 : 0);
    delete process.env.FAKE_TOOL_MODE;
    expect(await capture.captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" })).toEqual({ url: YT, status: "refreshed", sourceId: out.sourceId });
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.assets.filter((a) => a.role === "original").map((a) => a.kind)).toEqual(["video", "thumbnail", "platform-metadata", "platform-metadata"]);
    expect(fileOf(sf, "platform-captions").map((a) => a.derivation?.params.track).sort()).toEqual(["en", "en-orig"]); // each once
    expect(fileOf(sf, "transcript").map((a) => a.derivation?.parents)).toEqual([[sf.assets[0]!.id], [sf.assets[0]!.id]]);
    expect(sf.source.availability).toEqual({ status: "available" });
  });

  it("the place of the post follows the project's rule in the new details too", async () => {
    const { p, id } = await inPart(`${GOV}sharing:\n  locationMetadata: strip\n`);
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed" });
    for (const a of fileOf(await repo.getSource(p.id, id), "platform-metadata")) expect(await textOf(a)).not.toMatch(/location_(id|name|slug)/);
  });

  /** The person drops files of their own on the source, as the app does it. */
  async function drop(pid: string, id: string, files: Record<string, string>) {
    const dir = await mkdtemp(join(tmp, "desk-"));
    const paths = await Promise.all(Object.entries(files).map(async ([name, text]) => (await writeFile(join(dir, name), Buffer.from(text, "latin1")), join(dir, name))));
    const got = await createAttach({ repo, http: new HttpClient({ libraryRoot: lib.root }) }).attachFiles(pid, paths, { toSourceId: id });
    expect(got.map((o) => o.outcome)).toEqual(paths.map(() => "attached"));
  }
  /** As if the platform had given these files in other bytes when they were saved: the record holds another hash. */
  async function otherBytes(sf: SourceFile, which: (a: SourceFile["assets"][number], i: number) => boolean) {
    const file = join(lib.root, sf.source.folder, "source.json");
    const record = JSON.parse(await readFile(file, "utf8")) as SourceFile;
    for (const [i, a] of record.assets.entries()) {
      if (!which(a, i)) continue;
      a.sha256 = createHash("sha256").update(`${a.sha256} before`).digest("hex");
      if (record.source.provenance.fileHashes[a.id]) record.source.provenance.fileHashes[a.id] = a.sha256;
    }
    await writeFile(file, JSON.stringify(record));
  }
  const mediaOf = async (sf: SourceFile) => (await held(sf)).filter((k) => !/^(thumbnail|platform-metadata)$/.test(k));

  it.each([1, 2])("pictures that the person dropped on the source (%s) stand in for none of the post's: the missing one comes, then the mark goes", async (n) => {
    const { p, id } = await inPart();
    const mine = Array.from({ length: n }, (_, i) => `fake my photo ${i}`);
    await drop(p.id, id, Object.fromEntries(mine.map((t, i) => [`mine ${i}.jpg`, `\xff\xd8\xff\xe0 ${t}`])));
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed", sourceId: id });
    const now = await repo.getSource(p.id, id);
    expect(await mediaOf(now)).toEqual(["fake jpeg 1", "fake jpeg 2", "fake jpeg 3", ...mine]);
    expect(now.source.availability).toEqual({ status: "available" });
  });

  it("a dropped picture that was destroyed since says nothing of the post either", async () => {
    const { p, id } = await inPart();
    await drop(p.id, id, { "mine.jpg": "\xff\xd8\xff\xe0 fake my photo" });
    await destroyRaw(repo, p.id, [(await repo.getSource(p.id, id)).assets.at(-1)!.id], "tester");
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed", sourceId: id });
    expect(await mediaOf(await repo.getSource(p.id, id))).toEqual(["fake jpeg 1", "fake jpeg 2", "fake jpeg 3", "destroyed image"]);
  });

  it("a recording that the person dropped on a picture post is not its song: the song comes too", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "partialrefused"; // the second picture and the song do not come
    const out = await capture.captureUrl(p.id, TT_PHOTO, { transcribe: false });
    expect(out.status).toBe("incomplete");
    await drop(p.id, out.sourceId!, { "mine.mp3": `ID3\x04\x00\x00\x00\x00\x00\x00\xff\xfb\x90\x00${"\x00".repeat(400)} my own words` });
    delete process.env.FAKE_TOOL_MODE;
    expect(await capture.captureUrl(p.id, TT_PHOTO, { transcribe: false })).toMatchObject({ status: "refreshed" });
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(fileOf(sf, "image")).toHaveLength(3);
    expect((await Promise.all(fileOf(sf, "audio").map(textOf))).map((t) => (t.includes("my own words") ? "mine" : t))).toEqual(["ID3 fake song", "mine"]);
  });

  it("a source that holds as many pictures as came, of which one is not among them: the platform's new one is stored, once", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, IG, { transcribe: false });
    await repo.updateSource(p.id, out.sourceId!, { availability: { status: "incomplete" } });
    await otherBytes(await repo.getSource(p.id, out.sourceId!), (a, i) => a.kind === "image" && i === 1);
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed" });
    expect(await mediaOf(await repo.getSource(p.id, out.sourceId!))).toEqual(["fake jpeg 1", "fake jpeg 2", "fake jpeg 2", "fake jpeg 3"]);
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "duplicate" });
  });

  it("every file of the post was destroyed and only a dropped picture is left: nothing of the post is fetched again", async () => {
    const { p, id, sf } = await inPart();
    await drop(p.id, id, { "mine.jpg": "\xff\xd8\xff\xe0 fake my photo" });
    await destroyRaw(repo, p.id, sf.assets.map((a) => a.id), "tester");
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: id });
    expect(downloads()).toEqual([]);
  });

  it("the only video of a post that comes whole is the one that is there, also in other bytes: not stored a second time", async () => {
    const p = await project();
    const out = await capture.captureUrl(p.id, YT, { transcribe: false });
    await repo.updateSource(p.id, out.sourceId!, { availability: { status: "incomplete" } });
    await otherBytes(await repo.getSource(p.id, out.sourceId!), () => true);
    expect(await capture.captureUrl(p.id, YT, { transcribe: false })).toMatchObject({ status: "refreshed" });
    const sf = await repo.getSource(p.id, out.sourceId!);
    expect(sf.assets.filter((a) => a.role === "original").map((a) => a.kind).sort()).toEqual(["platform-metadata", "platform-metadata", "thumbnail", "video"]);
    expect(sf.source.availability).toEqual({ status: "available" });
  });

  it("a post that never comes whole and whose pictures come in other bytes each time does not grow without end", async () => {
    const { p, id } = await inPart();
    process.env.FAKE_TOOL_MODE = "missingmedia";
    const counts: number[] = [];
    for (let n = 0; n < 4; n++) {
      await otherBytes(await repo.getSource(p.id, id), (a) => a.kind === "image");
      expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "incomplete", sourceId: id });
      counts.push(fileOf(await repo.getSource(p.id, id), "image").length);
    }
    expect(counts).toEqual([4, 4, 4, 4]);
    delete process.env.FAKE_TOOL_MODE;
    // Nothing is lost by it: when the post comes whole, the missing one is stored.
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed" });
    expect(await mediaOf(await repo.getSource(p.id, id))).toContain("fake jpeg 2");
  });

  it("FR-1194: nor does one of which one picture comes in the same bytes each time and another never does", async () => {
    const { p, id } = await inPart();
    process.env.FAKE_TOOL_MODE = "missingmedia";
    const counts: number[] = [];
    for (let n = 0; n < 4; n++) {
      const sf = await repo.getSource(p.id, id);
      const thirds = new Set((await Promise.all(fileOf(sf, "image").map(async (a) => ((await textOf(a)).endsWith("fake jpeg 3") ? [a.id] : [])))).flat());
      await otherBytes(sf, (a) => thirds.has(a.id));
      expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "incomplete", sourceId: id });
      counts.push(fileOf(await repo.getSource(p.id, id), "image").length);
    }
    expect(counts).toEqual([3, 4, 4, 4]);
    delete process.env.FAKE_TOOL_MODE;
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed" });
    const now = await repo.getSource(p.id, id);
    expect(await mediaOf(now)).toContain("fake jpeg 2");
    expect(now.source.availability).toEqual({ status: "available" });
  });

  it("FR-1194: a post that comes piece by piece gets each new picture once: those of an earlier piece that came again do not count against it", async () => {
    const p = await project();
    process.env.FAKE_TOOL_MODE = "partial";
    const { sourceId } = await capture.captureUrl(p.id, IG_TWO, { transcribe: false });
    delete process.env.FAKE_TOOL_MODE;
    const work = await mkdtemp(join(tmp, "side-"));
    await writeFile(join(work, "details.json"), "{}");
    const come = async (ns: number[], whole = false) => {
      const files = await Promise.all(ns.map(async (n) => (await writeFile(join(work, `${n}.jpg`), `fake picture ${n}`), { path: join(work, `${n}.jpg`), kind: "image", ext: "jpg" })));
      const { added } = await addMissingFiles(repo, p.id, sourceId!, { files, details: { fromPath: join(work, "details.json"), kind: "platform-metadata", ext: "json", label: "x" }, hasLocation: false, whole, keepDetails: false });
      return added.length;
    };
    const got = [await come([1]), await come([1, 2]), await come([1, 2, 3]), await come([2, 3, 4]), await come([2, 3, 4])];
    expect(got).toEqual([1, 1, 1, 1, 0]);
    // Alone, a fifth counts against the four that did not come; of a post that comes whole everything new is stored.
    expect([await come([5]), await come([5], true), await come([5], true)]).toEqual([0, 1, 0]);
    const pictures = await Promise.all(fileOf(await repo.getSource(p.id, sourceId!), "image").map(textOf));
    expect(pictures.sort()).toEqual(["fake picture 1", "fake picture 2", "fake picture 3", "fake picture 4", "fake picture 5"]);
  });

  it("another computer's record that arrives while the files are copied and holds the very file already: refused, and that record stays", async () => {
    const { p, id, sf } = await inPart();
    const record = join(lib.root, sf.source.folder, "source.json");
    const work = await mkdtemp(join(tmp, "side-"));
    await writeFile(join(work, "two.jpg"), "fake jpeg 2");
    await writeFile(join(work, "details.json"), "{}");
    let laid = "";
    const file = Object.defineProperty({ path: join(work, "two.jpg"), kind: "image" } as { path: string; kind: string; ext: string }, "ext", {
      enumerable: true,
      get: () => {
        const j = JSON.parse(readFileSync(record, "utf8")) as SourceFile;
        j.assets.push({ ...sf.assets[0]!, id: newId(), path: `${sf.source.folder}/original/theirs.jpg`, sha256: createHash("sha256").update("fake jpeg 2").digest("hex") });
        writeFileSync(record, (laid ||= JSON.stringify(j, null, 2)));
        return "jpg";
      },
    });
    const adding = addMissingFiles(repo, p.id, id, { files: [file], details: { fromPath: join(work, "details.json"), kind: "platform-metadata", ext: "json", label: "x" }, hasLocation: false, whole: true, keepDetails: false });
    await expect(adding).rejects.toThrow("This record changed while it was being saved; nothing was changed. Try again");
    expect(await readFile(record, "utf8")).toBe(laid);
    expect(await readdir(join(lib.root, sf.source.folder, "original"))).toHaveLength(3);
  });

  it.skipIf(process.platform === "win32")("files of people who can be identified are added readable for this user only, as the first ones", async () => {
    const { p, id } = await inPart(RAW_DUE_GOV.replace("rawDataDestroyAfter: 2026-01-01", "rawDataDestroyAfter: null"));
    expect(await capture.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed" });
    const { source, assets } = await repo.getSource(p.id, id);
    expect(source.provenance.identifiable).toBe(true);
    expect(assets).toHaveLength(5);
    for (const a of assets) expect([a.kind, ((await stat(join(lib.root, a.path))).mode & 0o777).toString(8)]).toEqual([a.kind, "600"]);
  });

  it("the place of a post is stored by the decision that a photo with a place gets, asked with the rule of that moment", async () => {
    const PLACED = /location_(id|name|slug)/;
    const located = async (folder: string) => (await auditEvents(folder)).filter((e) => e.action === "store" && e.decision?.conditions?.some((c) => (c as { type?: string }).type === "location")).length;
    const sealed = await inPart(ENC_GOV, true);
    const before = await located(sealed.p.folder);
    expect(await capture.captureUrl(sealed.p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed" });
    expect((await located(sealed.p.folder)) - before).toBe(1);
    expect(await textOf(fileOf(await repo.getSource(sealed.p.id, sealed.id), "platform-metadata")[1]!)).toMatch(PLACED);

    // The rule changes after the download was read, just before the files are stored.
    const { p, id } = await inPart(`${GOV}sharing:\n  locationMetadata: keep\n`);
    let came = false;
    const c = await during(async () => (came = true));
    const read = repo.getSource.bind(repo);
    vi.spyOn(repo, "getSource").mockImplementation(async (...args) => {
      const sf = await read(...args);
      if (came) await writeFile(join(lib.root, p.folder, "governance.yaml"), `${GOV}sharing:\n  locationMetadata: strip\n`);
      return sf;
    });
    onTestFinished(() => void vi.restoreAllMocks());
    expect(await c.captureUrl(p.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed" });
    const [then, now] = await Promise.all(fileOf(await read(p.id, id), "platform-metadata").map(textOf));
    expect([PLACED.test(then!), PLACED.test(now!)]).toEqual([true, false]);
  });

  it("a short link, whose post is known only after the download, completes it too", async () => {
    const { p, id } = await inPart();
    process.env.FAKE_FIXTURE = "instagram-carousel.json";
    const url = "https://www.instagram.com/share/p/BACfake12QV/";
    expect(await capture.captureUrl(p.id, url, { transcribe: false })).toEqual({ url, status: "refreshed", sourceId: id });
    expect(repo.listSourceIds(p.id)).toEqual([id]);
    expect(await mediaOf(await repo.getSource(p.id, id))).toEqual(["fake jpeg 1", "fake jpeg 2", "fake jpeg 3"]);
    expect(downloads()).toHaveLength(1);
  });

  describe("FR-1120: a TikTok picture post of which only the sound was saved", () => {
    /** As an earlier version stored it: the song under the post's /video/ address, no mark, and nobody asked for the sound alone. */
    async function songOnly(asked?: "audio") {
      const p = await project();
      const out = await capture.captureUrl(p.id, AS_VIDEO, { transcribe: false, quality: "audio" });
      const sf = await repo.getSource(p.id, out.sourceId!);
      if (!asked) {
        const file = join(lib.root, sf.source.folder, "source.json");
        const record = JSON.parse(await readFile(file, "utf8")) as SourceFile;
        for (const a of record.assets) if (a.metadata) delete a.metadata.requestedQuality;
        await writeFile(file, JSON.stringify(record));
      }
      expect(sf.source.availability).toEqual({ status: "available" });
      worker.submitted.length = 0;
      return { p, id: out.sourceId! };
    }

    it.each([[AS_VIDEO], [AS_PHOTO]])("its pictures come into the same source, before the song, which is not stored twice (%s)", async (url) => {
      const { p, id } = await songOnly();
      expect(await capture.captureUrl(p.id, url, { transcribe: false })).toEqual({ url, status: "refreshed", sourceId: id });
      expect(downloads()).toEqual([["gallery-dl", AS_PHOTO]]);
      const sf = await repo.getSource(p.id, id);
      expect((await held(sf)).filter((k) => !/^(thumbnail|platform-metadata)$/.test(k))).toEqual(["fake jpeg 1", "fake jpeg 2", "fake jpeg 3", expect.stringMatching(/ with the song$/)]);
      expect(sf.source.availability).toEqual({ status: "available" });
      expect(await capture.captureUrl(p.id, url, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: id });
      expect(downloads()).toHaveLength(1);
    });

    it("a picture that the person dropped on it is none of the post's: its pictures come", async () => {
      const { p, id } = await songOnly();
      await drop(p.id, id, { "mine.jpg": "\xff\xd8\xff\xe0 fake my photo" });
      expect(await capture.captureUrl(p.id, AS_PHOTO, { transcribe: false })).toMatchObject({ status: "refreshed", sourceId: id });
      expect(fileOf(await repo.getSource(p.id, id), "image")).toHaveLength(4);
    });

    it("one picture is still missing: the source is marked as saved in part from then on", async () => {
      const { p, id } = await songOnly();
      process.env.FAKE_TOOL_MODE = "partialrefused";
      expect(await capture.captureUrl(p.id, AS_PHOTO, { transcribe: false })).toMatchObject({ status: "incomplete", errorCode: "EXTRACTOR_ERROR", sourceId: id });
      expect((await repo.getSource(p.id, id)).source.availability).toMatchObject({ status: "incomplete", reason: `Only part of this post was saved. ${plainReason("EXTRACTOR_ERROR")}` });
      delete process.env.FAKE_TOOL_MODE;
      // Also by the address that the video tool reads: the pictures are asked of the tool that brought the others.
      expect(await capture.captureUrl(p.id, AS_VIDEO, { transcribe: false, quality: "audio" })).toMatchObject({ status: "refreshed", sourceId: id });
      const sf = await repo.getSource(p.id, id);
      expect(fileOf(sf, "image")).toHaveLength(3);
      expect(fileOf(sf, "audio")).toHaveLength(1);
      expect(sf.source.availability).toEqual({ status: "available" });
    });

    it("whoever asked for the sound alone has it: the post is there, by either address; so is a video's own sound", async () => {
      const { p, id } = await songOnly("audio");
      for (const url of [AS_VIDEO, AS_PHOTO]) expect(await capture.captureUrl(p.id, url, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: id });
      const sound = await capture.captureUrl(p.id, TT, { transcribe: false, quality: "audio" });
      expect(sound.status).toBe("created");
      worker.submitted.length = 0;
      expect(await capture.captureUrl(p.id, TT, { transcribe: false })).toMatchObject({ status: "duplicate", sourceId: sound.sourceId });
      expect(downloads()).toEqual([]);
    });

    it("asked for the sound alone now: it is there", async () => {
      const { p, id } = await songOnly();
      expect(await capture.captureUrl(p.id, AS_VIDEO, { transcribe: false, quality: "audio" })).toMatchObject({ status: "duplicate", sourceId: id });
    });

    it("the picture tool is missing: said so, and the song stays as it is", async () => {
      const { p, id } = await songOnly();
      const before = await repo.getSource(p.id, id);
      const w = await startToolWorker({ missing: ["image-downloader"] });
      closers.push(() => w.close());
      const c = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 5 }), index: handle });
      expect(await c.captureUrl(p.id, AS_VIDEO, { transcribe: false })).toMatchObject({ status: "failed", errorCode: "TOOL_NOT_INSTALLED", tool: "image-downloader" });
      expect(await repo.getSource(p.id, id)).toEqual(before);
    });
  });
});
