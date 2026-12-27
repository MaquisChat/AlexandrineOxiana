/**
 * FR-1074 and FR-1076 (9): the browser's sign-ins stay out of the library's folder while a link is saved.
 *
 * With "Use my browser session" yt-dlp copies the browser's cookie file into its temporary folder and writes the sign-in
 * of a TikTok post into its details file; its program unpacks itself there too. So a download of ANY project, encrypted or
 * not, works in the private folder of this computer (working-copies.ts), and a details file goes into the library's folder
 * only without the sign-in; one that cannot be read (cut off while it was written) does not go there at all.
 *
 * The helper is a stand-in that writes what the real tool writes (a made-up sign-in) and holds its job. Every file under
 * the library's folder is searched for that sign-in: while the job is held, again and again until it has ended, and after
 * each way it can end. Each test has a temporary place of its own.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Transform, type Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@ao/core";
import { OPEN_GOV, PASS, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import type { LocationEnv } from "../location.js";
import { decryptBytes } from "../repo/io.js";
import { copiesInPrivateFolder, projectDataKey } from "../repo/repo.js";
import { heldHelper, ownTempPlace, readable, secondApp, type HeldHelper, type HeldHelperJob, type OwnTempPlace, type SecondApp } from "../working-copies-testing.js";
import { clearWorkingCopies, workingCopySeams } from "../working-copies.js";
import { JobInterruptedError, WorkerClient, WorkerJobError, publishSeams, type JobResult } from "../worker-client.js";
import { journalPath } from "../job-journal.js";
import { plainReason } from "./errors.js";
import { createLinkCapture } from "./link-capture.js";

const disks = vi.hoisted(() => ({
  /** The private folder lies on another disk than the library: a file cannot be renamed from one to the other. */
  apart: false,
  /** Files copied from the private folder. */
  copied: [] as string[],
  /** The library's disk is full after the first bytes of the file with this ending. */
  fullAt: undefined as string | undefined,
  /** This computer's own disk is full: no private folder can be made. */
  noFolder: false,
}));
vi.mock("../working-copies.js", async (orig) => {
  const real = await orig<typeof import("../working-copies.js")>();
  return {
    ...real,
    privateFolder: async (root: string) => {
      if (disks.noFolder) throw Object.assign(new Error("ENOSPC: no space left on device, mkdtemp"), { code: "ENOSPC" });
      return real.privateFolder(root);
    },
  };
});
vi.mock("../fs/atomic.js", async (orig) => {
  const real = await orig<typeof import("../fs/atomic.js")>();
  const outside = (path: string) => path.includes("ao-copies-");
  return {
    ...real,
    renameWithRetry: async (from: string, to: string, check?: () => void) => {
      if (disks.apart && outside(from) !== outside(to)) throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
      return real.renameWithRetry(from, to, check);
    },
    copyFileAtomic: async (src: string, dest: string, opts: Parameters<typeof real.copyFileAtomic>[2] = {}) => {
      if (outside(src)) disks.copied.push(basename(src));
      if (disks.fullAt === undefined || !src.endsWith(disks.fullAt)) return real.copyFileAtomic(src, dest, opts);
      const full = (r: Readable) =>
        r.pipe(
          new Transform({
            transform(chunk: Buffer, _enc, cb) {
              this.push(chunk.subarray(0, 8));
              cb(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }));
            },
          }),
        );
      return real.copyFileAtomic(src, dest, { ...opts, transform: full });
    },
  };
});

/** The made-up sign-in: the value of a cookie. */
const SIGN_IN = "FR1074-sessionid-Vq8Zt3Lm";
const TT = "https://www.tiktok.com/@fake.dancer/video/7300000000000000001";
const ID = "7300000000000000001";
const TITLE = "Dance number 1";

let kit: Kit;
let temp: OwnTempPlace;
let helper: HeldHelper;
let app: SecondApp | undefined;
const clients: WorkerClient[] = [];

/** What yt-dlp writes for a TikTok post with the browser's session. */
const details = () => ({
  id: ID, title: TITLE, description: TITLE, uploader: "fake.dancer", uploader_id: "990001", channel: "Fake Dancer", timestamp: 1767312000,
  webpage_url: TT, extractor: "TikTok", extractor_key: "TikTok", ext: "mp4", view_count: 12,
  cookies: `sessionid=${SIGN_IN}; Domain=.tiktok.com`,
  formats: [{ format_id: "h264", url: "https://v16.example/video.mp4", cookies: `sessionid=${SIGN_IN}; Domain=.tiktok.com`, http_headers: { Referer: TT, Cookie: `sessionid=${SIGN_IN}` } }],
});
const infoName = `${ID}.info.json`;

/** The tool's temporary folder beside its output (the helper's `.work-<job>`), with the browser's cookie file; then the details file and the video. */
async function writeAsTool(job: HeldHelperJob, info: string = JSON.stringify(details())): Promise<void> {
  const cookies = join(dirname(job.body.output), ".work-1", "yt-dlp-x");
  await mkdir(cookies, { recursive: true });
  await writeFile(join(cookies, "temporary.sqlite"), `SQLite format 3 .bank.example sessionid ${SIGN_IN}`);
  await mkdir(job.body.output, { recursive: true });
  await writeFile(join(job.body.output, infoName), info);
  await writeFile(join(job.body.output, `${ID}.mp4`), "\0\0\0\x18ftypmp42 made-up video bytes");
}
const metaOf = (job: HeldHelperJob, more: object = {}) => ({
  files: [join(job.body.output, `${ID}.mp4`)], infoJson: [join(job.body.output, infoName)], comments: [], tool: "yt-dlp", toolVersion: "2026.11.23", partial: false, ...more,
});
const done = (job: HeldHelperJob, more: object = {}) => ({ status: "done", result: { output: job.body.output, meta: metaOf(job, more) } });

async function start(write = writeAsTool as (job: HeldHelperJob) => Promise<void>, end: (job: HeldHelperJob) => Record<string, unknown> = (j) => done(j)) {
  helper = await heldHelper("", { write, end });
}
function client(): WorkerClient {
  const c = new WorkerClient({ repo: kit.repo, worker: helper.endpoint, pollMs: 5 });
  clients.push(c);
  return c;
}

beforeEach(async () => {
  kit = await makeKit("ao-fr1074-");
  temp = ownTempPlace(kit.tmp);
  await start();
});
afterEach(async () => {
  disks.apart = false;
  disks.copied = [];
  disks.fullAt = undefined;
  disks.noFolder = false;
  publishSeams.afterFile = undefined;
  workingCopySeams.locationEnv = undefined;
  await app?.kill();
  app = undefined;
  for (const c of clients.splice(0)) await c.close();
  await helper.close();
  temp.restore();
  await kit.close();
});

const inLibrary = () => readable(kit.lib.root, [SIGN_IN]);
const inPrivate = () => readable(temp.dir, [SIGN_IN]);
/** What is left of helper jobs and captures, in both places. */
const work = async () => (await Promise.all([join(kit.lib.root, ".tmp"), temp.copies()].map((d) => readdir(d).catch(() => [] as string[])))).flat().filter((n) => /^(worker|capture)-/.test(n));
/** Nothing of the sign-in in either place, and no work folder. */
const nothingLeft = async () => expect({ library: await inLibrary(), private: await inPrivate(), work: await work() }).toEqual({ library: [], private: [], work: [] });

async function until(fn: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
const isHeld = () => until(() => (helper.jobs[0]?.polls ?? 0) > 1);

/** Searches the library again and again until it is stopped, and after each file a job hands over. */
function watchLibrary() {
  const met = new Set<string>();
  const look = async () => {
    for (const f of await inLibrary()) met.add(f);
  };
  publishSeams.afterFile = look;
  let on = true;
  const ended = (async () => {
    while (on) {
      await look();
      await new Promise((r) => setTimeout(r, 2));
    }
  })();
  return async () => {
    on = false;
    await ended;
    await look();
    return [...met];
  };
}

const settled = <T>(p: Promise<T>): Promise<T | Error> => p.catch((e: unknown) => e as Error);
/** A download as the capture asks for one. */
const download = (c: WorkerClient, p: Project, signal?: AbortSignal) =>
  settled(c.submit(p.id, { type: "capture.download", input: TT, output: join(kit.lib.root, ".tmp", `capture-${randomUUID()}`), params: { tool: "yt-dlp", cookiesFromBrowser: "firefox" }, ...(signal ? { signal } : {}) }));
const capture = (c: WorkerClient) => createLinkCapture({ repo: kit.repo, worker: c });
const storedDetails = async (p: Project) => {
  const [id] = kit.repo.listSourceIds(p.id);
  const a = (await kit.repo.getSource(p.id, id!)).assets.find((x) => x.kind === "platform-metadata")!;
  return readFile(join(kit.lib.root, ...a.path.split("/")), "utf8");
};

describe("FR-1074: while a link is saved into a project that is not encrypted, no file under the library's folder holds the browser's sign-in", () => {
  it("held, then finished: the tool works in the private folder, its details come over without the sign-in, the post is stored as before, and both places are empty", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const looked = watchLibrary();
    const out = capture(client()).captureUrl(p.id, TT, { transcribe: false });
    await isHeld();
    expect(await inLibrary()).toEqual([]);
    expect(await inPrivate()).toHaveLength(2); // the cookie file and the details file
    expect(helper.jobs[0]!.body.output.startsWith(`${temp.copies()}/worker-`)).toBe(true);
    helper.jobs[0]!.released = true;
    expect(await out).toMatchObject({ status: "created" });
    expect(await looked()).toEqual([]);
    const stored = JSON.parse(await storedDetails(p)) as Record<string, unknown>;
    expect(stored).toMatchObject({ id: ID, title: TITLE, view_count: 12 });
    await nothingLeft();
    // No screen says that there is a private copy: that notice is for encrypted projects.
    expect(await copiesInPrivateFolder(kit.repo, p.id)).toBe(false);
  });

  it("cancelled: nothing is left in either place", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const looked = watchLibrary();
    const stop = new AbortController();
    const out = download(client(), p, stop.signal);
    await isHeld();
    stop.abort();
    expect(await out).toMatchObject({ code: "CANCELLED" });
    expect(await looked()).toEqual([]);
    await nothingLeft();
  });

  it("the library is closed in the middle: nothing is left in either place", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const looked = watchLibrary();
    const c = client();
    const stop = new AbortController();
    const out = download(c, p, stop.signal);
    await isHeld();
    stop.abort(new JobInterruptedError());
    await c.close();
    expect(await out).toBeInstanceOf(Error);
    expect(await looked()).toEqual([]);
    await nothingLeft();
  });

  it("the tool fails: the error keeps its code, and nothing is left in either place", async () => {
    await helper.close();
    await start(writeAsTool, () => ({ status: "failed", error: { code: "DISK_FULL", message: "yt-dlp failed (DISK_FULL)" } }));
    const p = await makeProject(kit, OPEN_GOV);
    const looked = watchLibrary();
    const out = capture(client()).captureUrl(p.id, TT, { transcribe: false });
    await isHeld();
    helper.jobs[0]!.released = true;
    expect(await out).toMatchObject({ status: "failed", errorCode: "DISK_FULL" });
    expect(await looked()).toEqual([]);
    await nothingLeft();
  });

  it("a partial result with a details file cut off in the middle, and one yt-dlp had not yet given its name: neither reaches the library; the video is stored", async () => {
    const whole = JSON.stringify(details());
    const cut = whole.slice(0, whole.indexOf(SIGN_IN) + SIGN_IN.length);
    await helper.close();
    await start(
      async (job) => {
        await writeAsTool(job, cut);
        await writeFile(join(job.body.output, `${infoName}.k3x9.tmp`), whole);
        await writeFile(join(job.body.output, `${infoName}.p7q1.tmp`), cut);
      },
      (job) => done(job, { partial: true, errorCode: "RATE_LIMITED" }),
    );
    const p = await makeProject(kit, OPEN_GOV);
    const looked = watchLibrary();
    const out = capture(client()).captureUrl(p.id, TT, { transcribe: false });
    await isHeld();
    helper.jobs[0]!.released = true;
    expect((await out).sourceId).toBeDefined();
    expect(await looked()).toEqual([]);
    const assets = (await kit.repo.getSource(p.id, kit.repo.listSourceIds(p.id)[0]!)).assets;
    expect(assets.some((a) => a.path.endsWith(".mp4"))).toBe(true);
    await nothingLeft();
    // Nor is the file that stayed behind named among what the download handed over.
    const again = download(client(), p);
    await until(() => helper.jobs.length === 2);
    helper.jobs[1]!.released = true;
    const r = (await again) as JobResult;
    expect(r.meta.infoJson).toEqual([]);
    expect(r.files).toEqual([join(r.output, `${ID}.mp4`)]);
  });

  it("the app is killed in the middle: nothing in the library, and the private folder goes at the next start", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    await kit.lib.close();
    app = await secondApp({ scratch: kit.tmp, temporary: temp.dir, root: kit.lib.root, project: p.id, link: TT, hostname: "host-A", helper });
    expect(await inLibrary()).toEqual([]);
    expect(await inPrivate()).toHaveLength(2);
    await app.kill();
    expect(await inLibrary()).toEqual([]);
    expect(await clearWorkingCopies()).toEqual({ removed: 1, left: 0 });
    expect(await inPrivate()).toEqual([]);
  }, 120_000);
});

describe("FR-1074: what a download hands over", () => {
  it("a details file without a sign-in comes over byte for byte; from one with it only the sign-in is taken, at every depth; words that only name one stay", async () => {
    const plain = '{ "id": "a",  "media_id": 3012345678901234567, "note": "cookies and http_headers" }\n';
    const comments = JSON.stringify([{ id: "c1", text: "I like cookies" }]);
    await helper.close();
    await start(
      async (job) => {
        await writeAsTool(job, JSON.stringify({ ...details(), entries: [{ id: "x", cookies: SIGN_IN, title: "kept" }], Cookie: SIGN_IN, _http_headers: { "X-Session": SIGN_IN } }));
        await writeFile(join(job.body.output, "picture.jpg.json"), plain);
        await writeFile(join(job.body.output, "second.jpg.json"), JSON.stringify({ id: "b", cookies: { sessionid: SIGN_IN } }));
        await writeFile(join(job.body.output, `${ID}.comments.json`), comments);
      },
      (job) => done(job),
    );
    const p = await makeProject(kit, OPEN_GOV);
    const out = download(client(), p);
    await isHeld();
    helper.jobs[0]!.released = true;
    const r = (await out) as JobResult;
    const read = (name: string) => readFile(join(r.output, name), "utf8");
    expect(await read("picture.jpg.json")).toBe(plain);
    expect(await read(`${ID}.comments.json`)).toBe(comments);
    expect(JSON.parse(await read("second.jpg.json"))).toEqual({ id: "b" });
    const { cookies: _c, formats, ...rest } = details();
    expect(JSON.parse(await read(infoName))).toEqual({ ...rest, formats: formats.map(({ cookies: _x, http_headers: _h, ...f }) => f), entries: [{ id: "x", title: "kept" }] });
  });

  it("from an encrypted project too: what is under the seal has no sign-in", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const out = download(client(), p);
    await isHeld();
    helper.jobs[0]!.released = true;
    const r = (await out) as JobResult;
    expect(r.encrypted).toBe(true);
    const [sealed] = r.meta.infoJson as string[];
    const text = (await decryptBytes(() => projectDataKey(kit.repo, p.id)!.key, await readFile(sealed!))).toString("utf8");
    expect(JSON.parse(text)).toMatchObject({ id: ID, title: TITLE });
    expect(text).not.toContain(SIGN_IN);
  });

  it("the private folder on another disk: the files are copied over whole, without the sign-in", async () => {
    disks.apart = true;
    const p = await makeProject(kit, OPEN_GOV);
    const looked = watchLibrary();
    const out = capture(client()).captureUrl(p.id, TT, { transcribe: false });
    await isHeld();
    helper.jobs[0]!.released = true;
    expect(await out).toMatchObject({ status: "created" });
    expect(disks.copied.sort()).toEqual([infoName, `${ID}.mp4`].sort());
    expect(await looked()).toEqual([]);
    await nothingLeft();
  });

  for (const encrypted of [false, true]) {
    it(`the library's disk is full in the middle of the video (${encrypted ? "an encrypted project" : "the private folder on another disk"}): told as the helper's own full disk; no half file is met under its name, nothing is stored and nothing is left`, async () => {
      disks.apart = true;
      disks.fullAt = ".mp4";
      const p = await makeProject(kit, OPEN_GOV, encrypted);
      const out = capture(client()).captureUrls(p.id, [TT], { transcribe: false });
      await isHeld();
      const met: string[] = [];
      publishSeams.afterFile = async (dest) => void met.push(basename(dest));
      helper.jobs[0]!.released = true;
      expect(await out).toEqual([{ url: TT, status: "failed", errorCode: "DISK_FULL", reason: plainReason("DISK_FULL") }]);
      expect(met).toEqual([infoName]);
      expect(kit.repo.listSourceIds(p.id)).toEqual([]);
      if (!encrypted) expect(await readFile(journalPath(kit.lib.root, p.folder), "utf8")).toContain('"DISK_FULL"');
      await nothingLeft();
    });
  }

  it("this computer's own disk is full when the private folder is to be made: told as a full disk, and the helper is never asked", async () => {
    disks.noFolder = true;
    const p = await makeProject(kit, OPEN_GOV);
    expect(await capture(client()).captureUrls(p.id, [TT], { transcribe: false })).toEqual([{ url: TT, status: "failed", errorCode: "DISK_FULL", reason: plainReason("DISK_FULL") }]);
    expect(helper.jobs).toEqual([]);
    await nothingLeft();
  });

  it("the library's disk is full in the middle of a profile's first video: the run pauses on the disk and asks for no other video", async () => {
    disks.apart = true;
    disks.fullAt = ".mp4";
    const profile = "https://www.tiktok.com/@fake.dancer";
    const list = { _type: "playlist", id: "990001", title: "fake.dancer", webpage_url: profile, extractor_key: "TikTokUser", entries: [ID, "7300000000000000002"].map((id) => ({ _type: "url", id, url: `${profile}/video/${id}`, title: TITLE, timestamp: 1767312000 })) };
    await helper.close();
    await start(async (job) => {
      if (job.body.params.flatList) {
        await mkdir(job.body.output, { recursive: true });
        await writeFile(join(job.body.output, infoName), JSON.stringify(list)); // a list has no video
      } else await writeAsTool(job);
      job.released = true;
    });
    const p = await makeProject(kit, OPEN_GOV);
    const r = await capture(client()).captureProfile(p.id, profile, { transcribe: false }, undefined, { hooks: { afterItem: async () => {} } });
    expect(r).toMatchObject({ status: "paused-disk", errorCode: "DISK_FULL", reason: plainReason("DISK_FULL"), created: 0, failed: 0 });
    expect(helper.jobs.filter((j) => !j.body.params.flatList)).toHaveLength(1);
    expect(await inLibrary()).toEqual([]);
  });
});

describe("FR-1074: where a download works", () => {
  it("an encrypted project, locked in the middle: when the lock has answered, neither place holds the sign-in", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const looked = watchLibrary();
    const out = download(client(), p);
    await isHeld();
    expect(await inPrivate()).toHaveLength(2);
    await kit.repo.lockProject(p.id);
    expect([await inLibrary(), await inPrivate()]).toEqual([[], []]);
    expect(await out).toBeInstanceOf(Error);
    expect(await looked()).toEqual([]);
    await kit.repo.unlockProject(p.id, PASS);
    await nothingLeft();
  });

  it("no private folder can be made (the temporary place lies in the library): the download fails, the helper is never asked, and nothing is written in the library", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const inside = join(kit.lib.root, "Inbox");
    await mkdir(inside);
    process.env.TMPDIR = inside;
    const stop = new AbortController();
    const out = download(client(), p, stop.signal);
    void until(() => helper.jobs.length > 0).then(() => stop.abort(), () => {}); // asked after all: not held for ever
    const err = (await out) as WorkerJobError;
    expect({ code: err.code, message: err.message }).toEqual({ code: "FAILED", message: "the job failed" });
    expect(helper.jobs).toEqual([]);
    expect(await readdir(inside)).toEqual([]);
    expect(await work()).toEqual([]);
  });

  it("the rules leave out this computer and the library is on a drive: in the library's folder, as before; the sign-in is gone with the job, and never in what it hands over", async () => {
    workingCopySeams.locationEnv = { homeDir: "/home/person", platform: "linux", mountsKnown: true, mounts: [{ path: "/", removable: true, network: false }] } as LocationEnv;
    const p = await makeProject(kit, `${OPEN_GOV}residency:\n  allowed: [removable]\n`);
    const out = download(client(), p);
    await isHeld();
    expect(helper.jobs[0]!.body.output.startsWith(join(kit.lib.root, ".tmp", "worker-"))).toBe(true);
    expect(existsSync(temp.copies())).toBe(false);
    helper.jobs[0]!.released = true;
    expect(await out).not.toBeInstanceOf(Error);
    expect(await inLibrary()).toEqual([]);
  });
});
