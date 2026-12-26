/**
 * FR-840: an Instagram video captured with its comments says when Instagram has more comments than it sent (the sentence
 * the owner approved on 8 December 2026, CM6). yt-dlp asks Instagram once and gets the first part of the comments; the
 * worker keeps Instagram's own count beside them (services/media-worker/tests/test_download.py). The reel here is
 * synthetic: the fake gallery-dl lists it, the fake yt-dlp downloads it (tests/fixtures/fake-tools).
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { SourceFile } from "@ao/core";
import { DEFAULT_SPEECH_MODEL } from "@ao/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { devWorkerPython } from "../job-process.js";
import { createLibrary, type Library } from "../library.js";
import type { Repo } from "../repo/index.js";
import { decryptBytes } from "../repo/io.js";
import { openTestRepo } from "../repo/testing.js";
import { WorkerClient, startWorker } from "../worker-client.js";
import { incompleteReason, transcriptToolMissingNote } from "./errors.js";
import { createLinkCapture, type CaptureOutcome, type LinkCapture } from "./link-capture.js";
import type { ProfileCaptureOptions } from "./profile-capture.js";
import { FAKE_TOOLS_DIR, startToolWorker, type ToolWorker } from "./testing.js";

const GOV = `identifiability:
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
const SEALED_GOV = `identifiability:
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
const IG_PROFILE = "https://www.instagram.com/fake_photographer/";
const NO_COMMENTS_NOTE = "Comments cannot be saved for this kind of post, so none were saved.";
/** Written out, not built from the product's own text: the approved words. */
const saved = (s: string, n: string) => `${s} of ${n} comments were saved: Instagram sends only the first part of a post's comments.`;

interface Item {
  id: string;
  caption: string;
  timestamp: number;
  /** "reels": listed with a /reel/ address, so the video downloader fetches it. */
  listing?: "posts" | "reels";
  /** Instagram's own count (left out: Instagram gives none). */
  reportedComments?: number;
  /** The rows of Instagram's one answer. */
  comments?: unknown[];
  noMedia?: boolean;
  /** The video downloader answers with so many info files, each with the count and the comments. */
  parts?: number;
  /** The comments came with the post itself and the count is left as it is (Instagram without a sign-in). */
  countStays?: boolean;
}
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, author: `person_${i}`, author_id: `${100 + i}`, text: `comment ${i}`, timestamp: 1767312060 + i }));
let made = 0;
const reel = (it: Partial<Item>): Item => ({ id: `CrFaKe${String(++made).padStart(5, "0")}`, caption: `Reel ${made} at the market`, timestamp: 1767312000 + made * 86400, listing: "reels", ...it });

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let worker: ToolWorker;
let capture: LinkCapture;
const savedEnv = { PATH: process.env.PATH, FAKE_TOOL_MODE: process.env.FAKE_TOOL_MODE, FAKE_PROFILE_FILE: process.env.FAKE_PROFILE_FILE };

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

const setProfile = (items: Item[], platform = "instagram") =>
  writeFile(process.env.FAKE_PROFILE_FILE!, JSON.stringify({ platform, handle: "fake_photographer", displayName: "Fake Photographer", bio: "Synthetic.", links: [], avatar: "", followers: 1, following: 1, items }));

async function project(gov = GOV) {
  const encrypted = gov === SEALED_GOV;
  return (await repo.createProject({ name: `P${++made}`, governanceYaml: gov, encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false } })).project;
}

/** The outcome of each post of one profile run with comments, by post id. */
async function run(projectId: string, opts: Partial<ProfileCaptureOptions> = {}, url = IG_PROFILE): Promise<CaptureOutcome[]> {
  const r = await capture.captureProfile(projectId, url, { transcribe: false, includeComments: true, ...(url === IG_PROFILE ? { contentTypes: ["reels"] } : {}), ...opts });
  expect([r.status, r.reason]).toEqual(["completed", undefined]);
  return r.items;
}
/** One reel captured in a project of its own: what the result says. */
async function said(it: Partial<Item>, opts: Partial<ProfileCaptureOptions> = {}): Promise<string | undefined> {
  await setProfile([reel(it)]);
  const [out] = await run((await project()).id, opts);
  expect(out!.status).toBe("created");
  return out!.reason;
}

async function stored(sf: SourceFile, kind: string): Promise<string> {
  const a = sf.assets.find((x) => x.kind === kind)!;
  const raw = await readFile(join(lib.root, a.path));
  return a.encrypted ? (await decryptBytes((id) => ring.get(id), raw)).toString("utf8") : raw.toString("utf8");
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr840-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", tz: "UTC", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedEnv.PATH ?? ""}`;
  delete process.env.FAKE_TOOL_MODE;
  process.env.FAKE_PROFILE_FILE = join(tmp, "profile.json");
  worker = await startToolWorker({ missing: [`speech-${DEFAULT_SPEECH_MODEL}`] });
  capture = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 }), index: handle, sleep: async () => {} });
});
afterEach(async () => {
  await worker.close();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  handle.close();
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-840: an Instagram video whose comments were saved in part", { timeout: 30_000 }, () => {
  it("says how many of how many, in the approved words; both numbers are kept where they always were", async () => {
    await setProfile([reel({ reportedComments: 500, comments: rows(15) })]);
    const p = await project();
    const [out] = await run(p.id);
    expect(out).toEqual({ url: expect.stringContaining("/reel/"), sourceId: expect.any(String), status: "created", reason: saved("15", "500") });
    const sf = await repo.getSource(p.id, out!.sourceId!);
    expect(JSON.parse(await stored(sf, "platform-comments"))).toHaveLength(15);
    const meta = await stored(sf, "platform-metadata");
    expect(JSON.parse(meta)).toMatchObject({ comment_count: 500 });
    expect(sf.source.provenance.platformSnapshot).toMatchObject({ comment_count: 500 });
    expect(meta + JSON.stringify(sf)).not.toContain("ao_reported"); // the worker's own name for the count is stored nowhere
    // one listing, one download: nothing is asked of Instagram a second time
    expect(worker.submitted.map((j) => [j.params.tool, j.params.includeComments])).toEqual([["gallery-dl", undefined], ["yt-dlp", true]]);
  });

  it("numbers have a thousands separator; one comment is said with the approved words too", async () => {
    expect(await said({ reportedComments: 12345, comments: rows(1200) })).toBe(saved("1,200", "12,345"));
    expect(await said({ reportedComments: 5, comments: rows(1) })).toBe(saved("1", "5"));
  });

  it("nothing is said when the numbers do not carry it", async () => {
    expect(await said({ reportedComments: 3, comments: rows(3) })).toBeUndefined(); // all came
    expect(await said({ reportedComments: 2, comments: rows(3) })).toBeUndefined(); // more came than were counted
    expect(await said({ comments: rows(3) })).toBeUndefined(); // Instagram gave no count: the downloader's own stands there
    expect(await said({ comments: rows(3), countStays: true })).toBeUndefined(); // no number at all (no sign-in)
    expect(await said({ reportedComments: 500, comments: [] })).toBeUndefined(); // none came: no "first part"
    expect(await said({ reportedComments: 0, comments: [] })).toBeUndefined();
    expect(await said({ reportedComments: 500, comments: rows(15), parts: 2 })).toBeUndefined(); // not one answer's numbers
    expect(await said({ reportedComments: 500, comments: rows(15), parts: 1 })).toBeUndefined(); // two info files, one list
  });

  it("counts the comments the app can read; when Instagram sent them all, nothing is said although one cannot be read", async () => {
    // A row without text, and one whose text is a path of this computer (never stored), are in no list of the app.
    const unreadable = [...rows(2), { id: "x", author: "person_x", text: null }, { id: "y", author: "person_y", text: join(tmpdir(), "x") }];
    expect(await said({ reportedComments: 40, comments: unreadable })).toBe(saved("2", "40"));
    expect(await said({ reportedComments: 4, comments: unreadable })).toBeUndefined();
  });

  it("only when this run asked for the comments and fetched them: not without the choice, not on a single link, not for a post already in the project", async () => {
    expect(await said({ reportedComments: 500, comments: rows(15) }, { includeComments: false })).toBeUndefined();
    const post = reel({ reportedComments: 500, comments: rows(15) });
    const link = `https://www.instagram.com/reel/${post.id}/`;
    await setProfile([post]);
    const p = await project();
    const alone = await capture.captureUrl(p.id, link, { transcribe: false });
    expect(alone).toEqual({ url: link, sourceId: expect.any(String), status: "created" });
    expect(await run(p.id)).toEqual([{ url: link, sourceId: alone.sourceId, status: "duplicate" }]);
    expect(await capture.captureUrl(p.id, link, { transcribe: false, refreshIfExists: true })).toEqual({ url: link, sourceId: alone.sourceId, status: "refreshed" });
    expect(worker.submitted.filter((j) => j.params.includeComments)).toEqual([]);
  });

  it("a run without media says it too, once: the next run leaves the post out", async () => {
    await setProfile([reel({ reportedComments: 500, comments: rows(15) })]);
    const p = await project();
    expect((await run(p.id, { metadataOnly: true })).map((o) => o.reason)).toEqual([saved("15", "500")]);
    expect(await run(p.id, { metadataOnly: true })).toEqual([]);
  });

  it("stands after the reason of a post saved in part, and before the note about its transcript", async () => {
    await setProfile([reel({ reportedComments: 500, comments: rows(15), noMedia: true })]);
    expect((await run((await project()).id))[0]).toMatchObject({ status: "incomplete", reason: `${incompleteReason("NO_MEDIA")} ${saved("15", "500")}` });
    expect(await said({ reportedComments: 500, comments: rows(15) }, { transcribe: true })).toBe(`${saved("15", "500")} ${transcriptToolMissingNote(`speech-${DEFAULT_SPEECH_MODEL}`)}`);
  });

  it("without a sign-in the comments come with the post: the same sentence", async () => {
    expect(await said({ reportedComments: 500, comments: rows(12), countStays: true })).toBe(saved("12", "500"));
  });

  it("only for the video downloader and only for Instagram: a picture post keeps its own sentence, another platform says nothing", async () => {
    await setProfile([reel({ listing: "posts", reportedComments: 500 }), reel({ reportedComments: 500, comments: rows(15) })]);
    expect((await run((await project()).id, { contentTypes: ["posts", "reels"] })).map((o) => o.reason)).toEqual([NO_COMMENTS_NOTE, saved("15", "500")]);
    const elsewhere = { listing: undefined, reportedComments: 500, comments: rows(15) };
    await setProfile([reel({ ...elsewhere, countStays: true }), reel(elsewhere)], "youtube");
    expect((await run((await project()).id, {}, "https://www.youtube.com/@fake_photographer")).map((o) => [o.status, o.reason])).toEqual([["created", undefined], ["created", undefined]]);
    await setProfile([reel({ id: "7100000000000000001", ...elsewhere })], "tiktok"); // a count, and no comments at all
    expect((await run((await project()).id, {}, "https://www.tiktok.com/@fake_photographer")).map((o) => [o.status, o.reason])).toEqual([["created", undefined]]);
  });

  it("an encrypted project: the same sentence, the comments sealed", async () => {
    await setProfile([reel({ reportedComments: 500, comments: rows(15) })]);
    const p = await project(SEALED_GOV);
    const [out] = await run(p.id);
    expect(out!.reason).toBe(saved("15", "500"));
    const sf = await repo.getSource(p.id, out!.sourceId!);
    expect(sf.assets.find((a) => a.kind === "platform-comments")!.encrypted).toBe(true);
    expect(JSON.parse(await stored(sf, "platform-comments"))).toHaveLength(15);
    expect(await readdir(join(lib.root, ".tmp"))).toEqual([]);
  });

  it.skipIf(!existsSync(devWorkerPython()) || process.platform === "win32")("with the real Python worker: it hands Instagram's own count over beside the comments", async () => {
    const bin = join(tmp, "bin");
    await mkdir(bin);
    for (const tool of ["yt-dlp", "gallery-dl"]) {
      // The worker gives its tools a small environment of its own, so the fakes get their profile from a wrapper.
      await writeFile(join(bin, tool), `#!/bin/sh\nFAKE_PROFILE_FILE="${process.env.FAKE_PROFILE_FILE}" exec "${join(FAKE_TOOLS_DIR, tool)}" "$@"\n`, { mode: 0o755 });
    }
    const w = await startWorker({ env: { AO_YTDLP_BIN: join(bin, "yt-dlp"), AO_GALLERYDL_BIN: join(bin, "gallery-dl"), AO_MODELS_DIR: join(tmp, "models"), AO_TOOLS_DIR: join(tmp, "tools") } });
    try {
      capture = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker: w, index: { db: handle.db }, pollMs: 20 }), index: handle });
      await setProfile([reel({ comments: rows(15) }), reel({ reportedComments: 500, comments: rows(15) })]); // the newest is captured first
      const p = await project();
      const outs = await run(p.id, { metadataOnly: true });
      expect(outs.map((o) => [o.status, o.reason])).toEqual([["created", saved("15", "500")], ["created", undefined]]);
      const meta = await stored(await repo.getSource(p.id, outs[0]!.sourceId!), "platform-metadata");
      expect(JSON.parse(meta)).toMatchObject({ comment_count: 500 });
      expect(meta).not.toContain("ao_reported");
    } finally {
      await w.stop();
    }
  });
});
