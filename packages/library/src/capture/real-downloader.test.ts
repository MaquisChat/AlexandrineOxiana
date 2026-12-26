/**
 * The library, the real media worker and the REAL yt-dlp, offline (FR-1006): its own program from the pinned wheel
 * (scripts/fetch-fixtures.mjs), with made-up answers in place of the sites (services/media-worker/tests/fixtures/ytdlp-offline.py).
 * All other capture tests use stand-ins; for a year they passed while no channel could be listed.
 */
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SourceFile } from "@ao/core";
import { estimateText } from "@ao/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { devWorkerPython } from "../job-process.js";
import { createLibrary, type Library } from "../library.js";
import type { Repo } from "../repo/index.js";
import { openTestRepo } from "../repo/testing.js";
import { WorkerClient, startWorker, type WorkerHandle } from "../worker-client.js";
import { estimateCapture } from "./estimate.js";
import { createLinkCapture, type LinkCapture } from "./link-capture.js";
import { span } from "./profile-capture.js";
import { FAKE_TOOLS_DIR } from "./testing.js";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const WHEEL = join(ROOT, "tests/fixtures/downloaded/yt_dlp-2026.11.23-py3-none-any.whl");
const OFFLINE = join(ROOT, "services/media-worker/tests/fixtures/ytdlp-offline.py");
const HERE = process.platform !== "win32" && existsSync(devWorkerPython()) && existsSync(WHEEL);

const GOV = "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\ncaptureMethods: [downloader]\n";
const CHANNEL = "https://www.youtube.com/@invented/videos";
const DANCER = "https://www.tiktok.com/@invented.dancer";
const video = (n: number) => ({ id: `inventedv${String(n).padStart(2, "0")}`, title: `Invented video ${n}`, date: `2026-${String(n % 12 + 1).padStart(2, "0")}-10` });
const videos = (...ns: number[]) => ns.map(video);
const channel = (list: object[], more: object = {}) => ({ channels: { invented: { name: "Invented channel", videos: list, ...more } } });
const clip = (n: number) => ({ id: `730000000000000000${n}`, text: `Clip ${n} #made`, date: `2026-12-0${n}` });
const dancer = (...ns: number[]) => ({ tiktok: { "invented.dancer": { name: "Invented Dancer", posts: ns.map(clip) } } });

let tmp: string;
let lib: Library;
let handle: IndexHandle;
let repo: Repo;
let worker: WorkerHandle;
let capture: LinkCapture;
/** The posts asked for their own date (one details request each), in this order. */
let asked: string[];

it.runIf(process.env.CI === "true")("on GitHub the real downloader and the worker are there", () => {
  expect([existsSync(WHEEL), existsSync(devWorkerPython())]).toEqual([true, true]);
});

describe.runIf(HERE)("the real downloader", { timeout: 240_000 }, () => {
  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "ao-real-"));
    const ring = new KeyRing();
    const deps = { clock: () => new Date(), deviceId: "dev-A", hostname: "host-A", pid: process.pid, isPidAlive: () => true, appConfigDir: join(tmp, "config"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {} };
    lib = await createLibrary(join(tmp, "Lib"), "Lib", deps);
    handle = new IndexHandle(lib.root);
    repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", tz: "UTC", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
    // The worker hands its tools no settings through the environment, so the script carries them.
    const tool = join(tmp, "yt-dlp");
    await writeFile(tool, `#!/bin/sh\nexec '${devWorkerPython()}' -I '${OFFLINE}' '${WHEEL}' '${join(tmp, "world.json")}' "$@"\n`);
    await chmod(tool, 0o755);
    // Instagram's lists come from the other downloader, which is a stand-in here.
    const lister = join(tmp, "gallery-dl");
    await writeFile(lister, `#!/bin/sh\nFAKE_PROFILE_FILE='${join(tmp, "profile.json")}' exec '${join(FAKE_TOOLS_DIR, "gallery-dl")}' "$@"\n`);
    await chmod(lister, 0o755);
    worker = await startWorker({ env: { AO_YTDLP_BIN: tool, AO_GALLERYDL_BIN: lister, AO_MODELS_DIR: join(tmp, "models"), AO_TOOLS_DIR: join(tmp, "tools") } });
    const client = new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 20 });
    const submit = client.submit.bind(client);
    asked = [];
    client.submit = (projectId, job) => {
      if (job.params?.metadataOnly && !job.params.flatList) asked.push(String(job.input).slice(-11));
      return submit(projectId, job);
    };
    capture = createLinkCapture({ repo, worker: client, index: handle, sleep: async () => {} });
  });

  afterEach(async () => {
    await worker?.stop();
    try {
      // Signed addresses, request headers and this computer's paths are in the tool's answers; none may reach the library.
      for (const f of await files(lib.root)) {
        const text = (await readFile(f)).toString("latin1");
        for (const word of ["SECRET", "Referer", "requested_entries", "__x_forwarded", "ytdlp-offline", lib.root]) expect([f.slice(lib.root.length), word, text.includes(word)]).toEqual([f.slice(lib.root.length), word, false]);
      }
    } finally {
      handle.close();
      await lib.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });

  const world = (w: object) => writeFile(join(tmp, "world.json"), JSON.stringify(w));
  const project = async () => (await repo.createProject({ name: "P", governanceYaml: GOV, encryption: { enabled: false } })).project.id;
  const run = async (projectId: string, url: string, opts: object = {}) => {
    const { status, created, newlyUnavailable, listComplete } = await capture.captureProfile(projectId, url, { transcribe: false, ...opts });
    return { status, created, newlyUnavailable, listComplete };
  };
  const posts = async (projectId: string): Promise<SourceFile[]> =>
    (await Promise.all(repo.listSourceIds(projectId).map((id) => repo.getSource(projectId, id)))).filter((sf) => sf.source.caseAttributes.genre !== "profile");
  /** Each post's id and whether it is still at its source. */
  const saved = async (projectId: string) => (await posts(projectId)).map((sf) => `${sf.source.identifiers.platformPostId} ${sf.source.availability.status}`).sort();

  it("a channel: the estimate counts its videos, the first run saves them, the next one takes only the new one and marks the one that is gone", async () => {
    const p = await project();
    await world(channel(videos(3, 2, 1)));
    const e = await estimateCapture(await capture.listProfile(p, CHANNEL, { transcribe: false }), { transcribe: false }, { freeBytes: 1e12, diskName: null });
    expect([estimateText.heading(e.kind, e.title), estimateText.count(e), estimateText.cutShort(e)]).toEqual(['Capture channel: "Invented channel"', "3 videos, about 2 minutes.", undefined]);
    expect(await run(p, CHANNEL)).toEqual({ status: "completed", created: 3, newlyUnavailable: 0, listComplete: true });
    const [first] = await posts(p);
    expect(first!.assets.map((a) => a.kind).sort()).toEqual(["platform-metadata", "thumbnail", "video"]);
    await world(channel(videos(4, 3, 1)));
    expect(await run(p, CHANNEL)).toEqual({ status: "completed", created: 1, newlyUnavailable: 1, listComplete: true });
    expect(await saved(p)).toEqual(["inventedv01 available", "inventedv02 unavailable-on-platform", "inventedv03 available", "inventedv04 available"]);
  });

  it("a playlist beside its maker's channel: each with its own videos and its own name; only a video whose place says so is gone", async () => {
    const p = await project();
    const PLAYLIST = "https://www.youtube.com/playlist?list=PLinvented01";
    const list = (gone: object) => ({ playlists: { PLinvented01: { title: "Invented playlist", owner: "invented", videos: videos(1, 2).map((v) => v.id), gone } } });
    await world({ ...channel(videos(3, 2, 1)), ...list({}) });
    expect(await run(p, PLAYLIST)).toEqual({ status: "completed", created: 2, newlyUnavailable: 0, listComplete: true });
    expect(await run(p, CHANNEL)).toEqual({ status: "completed", created: 1, newlyUnavailable: 0, listComplete: true });
    await world({ ...channel(videos(3, 2, 1)), ...list({ [video(2).id]: "[Private video]" }) });
    expect(await run(p, PLAYLIST)).toEqual({ status: "completed", created: 0, newlyUnavailable: 1, listComplete: true });
    expect(await saved(p)).toEqual(["inventedv01 available", "inventedv02 unavailable-on-platform", "inventedv03 available"]);
    const profiles = (await Promise.all(repo.listSourceIds(p).map((id) => repo.getSource(p, id)))).filter((sf) => sf.source.caseAttributes.genre === "profile");
    expect(profiles.map((sf) => sf.source.title.variants[0]!.value).sort()).toEqual(["Invented channel", "Invented playlist"]);
  });

  it("a playlist that holds a video twice is whole: the estimate does not say it was cut short, and a video that is gone is marked", async () => {
    const p = await project();
    const PLAYLIST = "https://www.youtube.com/playlist?list=PLinvented01";
    const list = (gone: object) => ({ playlists: { PLinvented01: { title: "Invented playlist", owner: "invented", videos: videos(1, 2, 1).map((v) => v.id), gone } } });
    await world({ ...channel(videos(2, 1)), ...list({}) });
    const e = await estimateCapture(await capture.listProfile(p, PLAYLIST, { transcribe: false }), { transcribe: false }, { freeBytes: 1e12, diskName: null });
    expect([estimateText.count(e), estimateText.cutShort(e)]).toEqual(["2 videos, about 1 minute.", undefined]);
    expect(await run(p, PLAYLIST)).toEqual({ status: "completed", created: 2, newlyUnavailable: 0, listComplete: true });
    await world({ ...channel(videos(2, 1)), ...list({ [video(2).id]: "[Private video]" }) });
    expect(await run(p, PLAYLIST)).toEqual({ status: "completed", created: 0, newlyUnavailable: 1, listComplete: true });
  });

  const DAY = 86_400_000;
  const aged = (from: number, more: object = {}) => (days: number, i: number) => ({ id: `inventeda0${i}`, title: `Invented video ${i}`, date: new Date(from - days * DAY).toISOString().slice(0, 10), ...more });

  it.each([
    ["a channel of nine", {}],
    ["a page with a day only", { dayOnly: true }],
  ])("Posts from on %s: four saved, one question, and none by the next run", async (_name, more) => {
    const p = await project();
    await world(channel([0, 2, 6, 13, 27, 70, 170, 700, 1400].map(aged(Date.now(), more))));
    const since = new Date(Date.now() - 20 * DAY).toISOString().slice(0, 10);
    expect(await run(p, CHANNEL, { since })).toEqual({ status: "completed", created: 4, newlyUnavailable: 0, listComplete: false });
    expect((await saved(p)).map((s) => s.slice(0, 11))).toEqual(["inventeda00", "inventeda01", "inventeda02", "inventeda03"]);
    expect(asked).toEqual(["inventeda04"]);
    expect(await run(p, CHANNEL, { since })).toEqual({ status: "completed", created: 0, newlyUnavailable: 0, listComplete: false });
    expect(asked).toEqual(["inventeda04"]);
  });

  it.each(["2026-12-25T11:59+00:00", "2026-12-25T12:01+00:00", "2026-03-20T17:00+00:00"])("nine ages of a list come as times whose span holds the true date, the tool's clock at %s", async (now) => {
    const p = await project();
    const list = [0, 2, 6, 13, 27, 58, 170, 700, 1400].map(aged(Date.parse(now)));
    await world({ ...channel(list), now });
    const { entries } = await capture.listProfile(p, CHANNEL, { transcribe: false });
    expect(entries.map((e) => [e.id, e.roughDate])).toEqual(list.map((v) => [v.id, true]));
    const outside = entries.filter((e, i) => {
      const s = span(e, Date.parse(now) / 1000)!;
      const made = Date.parse(`${list[i]!.date}T12:00:00Z`) / 1000;
      return made < s.from || made > s.to;
    });
    expect(outside.map((e) => e.id)).toEqual([]);
  });

  it("a TikTok profile: its posts are saved under the person's name", async () => {
    const p = await project();
    await world(dancer(3, 2, 1));
    expect(await run(p, DANCER)).toEqual({ status: "completed", created: 3, newlyUnavailable: 0, listComplete: true });
    const profile = (await Promise.all(repo.listSourceIds(p).map((id) => repo.getSource(p, id)))).find((sf) => sf.source.caseAttributes.genre === "profile")!;
    expect(profile.source.creators).toEqual([expect.objectContaining({ literal: "Invented Dancer", handle: "@invented.dancer" })]);
  });

  it("an Instagram reel, signed in: 15 of its 500 comments come, and the post's result says so (FR-840)", async () => {
    const gov = `${GOV.replace("encryption:", "  pseudonymizeFileNames: false\nencryption:")}consent:\n  requireLegalBasis: true\n  defaultLegalBasis:\n    social-media: "consent (Art. 6(1)(a))"\n`;
    const p = (await repo.createProject({ name: "P", governanceYaml: gov, encryption: { enabled: false } })).project.id;
    const comments = Array.from({ length: 15 }, (_, i) => ({ name: `invented_person_${i}`, text: `Invented remark ${i}` }));
    await world({ signedIn: true, reels: { CinventedR2: { number: "2929518895037011062", text: "An invented reel", date: "2026-03-03", count: 500, comments } } });
    await writeFile(join(tmp, "profile.json"), JSON.stringify({ platform: "instagram", handle: "invented", displayName: "Invented Person", bio: "", links: [], avatar: "", followers: 1, following: 1, items: [{ id: "CinventedR2", caption: "An invented reel", timestamp: Date.parse("2026-03-03T12:00:00Z") / 1000, listing: "reels" }] }));
    const { items } = await capture.captureProfile(p, "https://www.instagram.com/invented/", { transcribe: false, includeComments: true, contentTypes: ["reels"] });
    expect(items.map((o) => [o.status, o.reason])).toEqual([["created", "15 of 500 comments were saved: Instagram sends only the first part of a post's comments."]]);
    const { assets } = await repo.getSource(p, items[0]!.sourceId!);
    const stored = async (kind: string) => JSON.parse(await readFile(join(lib.root, assets.find((a) => a.kind === kind)!.path), "utf8")) as unknown;
    expect(await stored("platform-comments")).toHaveLength(15);
    expect(await stored("platform-metadata")).toMatchObject({ comment_count: 500 });
  });

  it.each([
    [429, "paused-rate-limited"],
    ["empty", "completed"],
  ])("a list that ends early (%s in place of its second page) never makes a video look removed", async (breaks, status) => {
    const p = await project();
    const many = Array.from({ length: 40 }, (_, i) => video(40 - i));
    const opts = { metadataOnly: true, onlyIds: [40, 39, 2, 1].map((n) => video(n).id) }; // two of them stand on the second page
    await world(channel(many));
    expect(await run(p, CHANNEL, opts)).toEqual({ status: "completed", created: 4, newlyUnavailable: 0, listComplete: true });
    await world(channel(many, { breaks }));
    expect(await run(p, CHANNEL, opts)).toEqual({ status, created: 0, newlyUnavailable: 0, listComplete: false });
    await world(channel(many.filter((v) => v.id !== opts.onlyIds[2])));
    expect(await run(p, CHANNEL, opts)).toEqual({ status: "completed", created: 0, newlyUnavailable: 1, listComplete: true });
  });
});

async function files(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) out.push(...(e.isDirectory() ? await files(join(dir, e.name)) : [join(dir, e.name)]));
  return out;
}
