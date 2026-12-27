/**
 * FR-848 (Ruling R906, design-FR848): a link capture's raw tool output leaves its work folder before the source is stored.
 *
 * The downloader's info JSON (request headers with cookies, signed media links), the raw comment lists (third-party
 * personal data) and the downloaded files the capture never classifies (a live replay's chat) used to stay in
 * `<library>/.tmp/capture-<uuid>/` until the very end of the capture, after its captions and its transcription (minutes),
 * and were then removed without being overwritten. Now:
 * - call A removes every info file right after the one read of the raw info;
 * - call B removes the raw comment lists and every listed file the capture puts in none of media, thumbnails or captions,
 *   right after the stripped comments are written and before the store; a path that is also an input or a caption is
 *   never handed in.
 * Both go through FR-837's helper `dropStoredCopies`: only a regular file whose real path lies inside the capture's own
 * folder, overwritten when a destruction is in progress in the project (Ruling A), otherwise unlinked; it never throws.
 *
 * The kit is the one of fr837-capture-copies.test.ts: the in-process stand-in worker with the fake downloader, a wrapper
 * of the worker client (the capture's transcription held; a download's result added to), the `fs/promises` `rm` hook,
 * `retentionSeams.betweenPlanAndChange` and `publishSeams.afterFile` (hard links taken into a folder outside the library).
 */
import { basename, delimiter, join } from "node:path";
import { link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import { shredSeams } from "../fs/shred.js";
import type { Deps } from "../deps.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { createLibrary, type Library } from "../library.js";
import type { Repo } from "../repo/index.js";
import { decryptBytes } from "../repo/io.js";
import { ProjectLockedError } from "../repo/errors.js";
import { openTestRepo } from "../repo/testing.js";
import { destroyRaw, retentionSeams } from "../retention.js";
import { WorkerClient, WorkerUnavailableError, publishSeams, type JobResult, type WorkerJob } from "../worker-client.js";
import { ownTempPlace, type OwnTempPlace } from "../working-copies-testing.js";
import { createLinkCapture, type CaptureOutcome } from "./link-capture.js";
import { FAKE_TOOLS_DIR, startToolWorker, type ToolWorker } from "./testing.js";

const fsHooks = vi.hoisted(() => ({
  /** Awaited before a removal (`fs/promises` rm) of the path it matches. */
  beforeRm: undefined as undefined | ((path: string) => Promise<void> | undefined),
  /** Called once a removal (`fs/promises` rm) of the path has ended without error (second look L-1, probe PZ2). */
  afterRm: undefined as undefined | ((path: string) => void),
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const rm = (async (path: unknown, ...rest: unknown[]) => {
    await fsHooks.beforeRm?.(String(path));
    const done = await (real.rm as (...a: unknown[]) => Promise<void>)(path, ...rest);
    fsHooks.afterRm?.(String(path));
    return done;
  }) as typeof real.rm;
  return { ...real, default: { ...real, rm }, rm };
});

const storeHooks = vi.hoisted(() => ({
  /** Called as the capture's store (`createSourcePreAuthorized`) is entered, with the draft it is given. */
  onStore: undefined as undefined | ((draft: { identifiers: { platformPostId?: string } }) => void),
}));
vi.mock("../repo/repo.js", async (orig) => {
  const real = await orig<typeof import("../repo/repo.js")>();
  return {
    ...real,
    createSourcePreAuthorized: (...args: Parameters<typeof real.createSourcePreAuthorized>) => {
      storeHooks.onStore?.(args[2]);
      return real.createSourcePreAuthorized(...args);
    },
  };
});

const FAST = 2 ** 10;
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [downloader, manual_upload]
`;
const COMMENTS_GOV = `identifiability:
  containsIdentifiable: false
  pseudonymizeFileNames: false
encryption:
  atRest: optional
captureMethods: [downloader, manual_upload]
consent:
  requireLegalBasis: true
  defaultLegalBasis:
    social-media: "consent (Art. 6(1)(a))"
`;
const YT = "https://www.youtube.com/watch?v=aoTest00001&si=trackme&utm_source=share";
const POST = "aoTest00001";
const TITLE = "Market day in Kumasi: a walk through the stalls";
const INFO_MARKERS = ["fake-secret-cookie", "sig=SECRET"];
/** A channel, not a TikTok profile: TikTok gives no comments (FR-1129). */
const YT_PROFILE = "https://www.youtube.com/@fake.dancer?si=trackme";
const YT_POST = "fakeDance01";
const COMMENT_MARKERS = ["Lovely!", "commenter_one", "FAKECOOKIE"];

let tmp: string;
/** The test's own temporary place: an encrypted project's download is there while it runs (decision 38 b). */
let temp: OwnTempPlace;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let worker: ToolWorker;
let client: WorkerClient;
const savedEnv = {
  PATH: process.env.PATH,
  FAKE_TOOL_MODE: process.env.FAKE_TOOL_MODE,
  FAKE_ARGV_FILE: process.env.FAKE_ARGV_FILE,
  FAKE_FIXTURE: process.env.FAKE_FIXTURE,
  FAKE_PROFILE_FILE: process.env.FAKE_PROFILE_FILE,
};
const releases: Array<() => void> = [];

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

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr848-capture-"));
  temp = ownTempPlace(tmp);
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", tz: "UTC", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedEnv.PATH ?? ""}`;
  delete process.env.FAKE_TOOL_MODE;
  delete process.env.FAKE_ARGV_FILE;
  delete process.env.FAKE_FIXTURE;
  delete process.env.FAKE_PROFILE_FILE;
  worker = await startToolWorker();
  client = new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 });
});
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  fsHooks.beforeRm = undefined;
  fsHooks.afterRm = undefined;
  storeHooks.onStore = undefined;
  shredSeams.failFor = undefined;
  retentionSeams.betweenPlanAndChange = undefined;
  publishSeams.afterFile = undefined;
  vi.restoreAllMocks();
  await client.close();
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

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  releases.push(open);
  return { open, opened };
}

async function walk(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out.sort();
}

const tmpDir = () => join(lib.root, ".tmp");
const captureDirs = async () => (await readdir(tmpDir()).catch(() => [] as string[])).filter((n) => n.startsWith("capture-"));
async function onlyCaptureDir(): Promise<string> {
  const dirs = await captureDirs();
  expect(dirs).toHaveLength(1);
  return join(tmpDir(), dirs[0]!);
}

/** The files under `dir` (relative) whose bytes contain one of the markers. */
async function holding(dir: string, markers: string[]): Promise<string[]> {
  const hits: string[] = [];
  for (const rel of await walk(dir)) {
    const text = await readFile(join(dir, rel)).then(
      (b) => b.toString("latin1"),
      () => "",
    );
    if (markers.some((m) => text.includes(m))) hits.push(rel);
  }
  return hits;
}

/** Whether the project has a source for this post (the look-up `findExisting` falls back to). */
async function hasPost(projectId: string, postId: string): Promise<boolean> {
  for (const id of repo.listSourceIds(projectId)) {
    const sf = await repo.getSource(projectId, id).catch(() => undefined);
    if (sf?.source.identifiers.platformPostId === postId) return true;
  }
  return false;
}

/**
 * Whether a source for the post exists after a pause (review F-2): called inside an `rm` hook that holds a removal, so that
 * a store which does not wait for that removal has time to happen before the look. It looks again every 25 ms and answers
 * at once when a source appears; otherwise it answers after `ms`.
 */
async function hasPostAfterPause(projectId: string, postId: string, ms = 1000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await hasPost(projectId, postId)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return hasPost(projectId, postId);
}

/** A one-item YouTube channel for the fake downloader (its item's download, asked with comments, writes a raw comment list). */
async function oneItemProfile(): Promise<void> {
  await writeFile(
    join(tmp, "profile.json"),
    JSON.stringify({
      platform: "youtube",
      handle: "fake.dancer",
      displayName: "Fake Dancer",
      bio: "Synthetic test profile. Nothing here is real.",
      links: [],
      avatar: "https://p16.example/avatar.jpeg",
      followers: 1,
      following: 1,
      items: [{ id: YT_POST, caption: "Dance number 1", timestamp: 1767312000 }],
    }),
  );
  process.env.FAKE_PROFILE_FILE = join(tmp, "profile.json");
}
const profileOpts = (transcribe: boolean) => ({ transcribe, ...(transcribe ? { transcribeModel: "tiny" } : {}), includeComments: true, maxItems: 1 }) as const;
const isComments = (p: string) => /[/\\]capture-[^/\\]+[/\\][^/\\]+\.comments\.json$/u.test(p);
/** The meta list of a download result when it is one, without adding it. */
const listed = (meta: Record<string, unknown>, key: string): string[] => (Array.isArray(meta[key]) ? (meta[key] as string[]) : []);
/** The stored platform-comments originals of the profile's post. */
async function storedComments(projectId: string): Promise<string[]> {
  const post = (await Promise.all(repo.listSourceIds(projectId).map((id) => repo.getSource(projectId, id)))).find((sf) => sf.source.identifiers.platformPostId === YT_POST);
  const out: string[] = [];
  for (const a of post?.assets.filter((x) => x.kind === "platform-comments") ?? []) out.push(await readFile(storedPath(a), "utf8"));
  return out;
}

interface Wrap {
  /** The capture's transcription never answers until `go` opens (then: not running); `reached` is called as it is asked for. */
  held?: { go: Promise<void>; reached: () => void };
  /** Runs on a download's result before the capture sees it (the work folder is the job's output). */
  afterDownload?: (r: JobResult, work: string) => Promise<void>;
}

/** The worker client the capture is given. */
function wrapped(w: Wrap): WorkerClient {
  return new Proxy(client, {
    get(target, key) {
      if (key === "submit") {
        return async (projectId: string, job: WorkerJob) => {
          if (job.type === "audio.transcribe" && w.held) {
            w.held.reached();
            await w.held.go;
            throw new WorkerUnavailableError("the media helper is not running");
          }
          const r = await target.submit(projectId, job);
          if (job.type === "capture.download" && w.afterDownload) await w.afterDownload(r, job.output);
          return r;
        };
      }
      const v = Reflect.get(target, key, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** A held capture: waits until it is held in its transcription, failing by assertion (not a time-out) if it settles first. */
async function heldCapture(start: (worker: WorkerClient) => Promise<unknown>, afterDownload?: Wrap["afterDownload"]) {
  const reached = gate();
  const go = gate();
  const out = start(wrapped({ held: { go: go.opened, reached: reached.open }, ...(afterDownload ? { afterDownload } : {}) })).then(
    (v) => ({ v }),
    (e: unknown) => ({ e }),
  );
  const state = await Promise.race([reached.opened.then(() => "held" as const), out.then((o) => o)]);
  expect(state).toBe("held");
  return {
    release: async () => {
      go.open();
      const o = await out;
      if ("e" in o) throw o.e;
      return o.v;
    },
  };
}

const listOf = (meta: Record<string, unknown>, key: string): string[] => {
  if (!Array.isArray(meta[key])) meta[key] = [];
  return meta[key] as string[];
};

async function otherSource(projectId: string) {
  const otherFile = join(tmp, `other-${randomUUID()}.mp3`);
  await writeFile(otherFile, "RAW other recording FR848-other-Qm4Vx2");
  return repo.createSource(
    projectId,
    {
      projectIds: [projectId],
      type: "interview",
      title: { variants: [{ lang: "en", kind: "original", value: "Other" }] },
      creators: [],
      identifiers: {},
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    },
    [{ path: otherFile, role: "original", handling: "copy" }],
    { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public", basis: "test basis" }, identifiable: false } },
  );
}

/** A destruction of another source of the project, planned and held before its change. */
async function holdOtherDestruction(projectId: string) {
  const other = await otherSource(projectId);
  const planned = gate();
  const change = gate();
  retentionSeams.betweenPlanAndChange = async () => {
    planned.open();
    await change.opened;
  };
  const destroying = destroyRaw(repo, projectId, [other.assets[0]!.id], "tester").then(
    (v) => v as unknown,
    (e: unknown) => e,
  );
  await planned.opened;
  return {
    release: async () => {
      change.open();
      return destroying;
    },
  };
}

/** Hard links, outside the library, to each published file the predicate matches (taken as it is published). */
function linkAtPublish(match: (dest: string) => boolean): Array<{ link: string; size: number }> {
  const links: Array<{ link: string; size: number }> = [];
  publishSeams.afterFile = async (dest) => {
    if (!match(dest)) return;
    const into = join(tmp, "links", randomUUID());
    await mkdir(into, { recursive: true });
    await link(dest, join(into, "f"));
    links.push({ link: join(into, "f"), size: (await stat(dest)).size });
  };
  return links;
}
const isInfo = (p: string) => /[/\\]capture-[^/\\]+[/\\][^/\\]+\.info\.json$/u.test(p);
async function zeros(l: { link: string; size: number }): Promise<boolean> {
  const b = await readFile(l.link);
  return b.length === l.size && b.length > 0 && b.every((x) => x === 0);
}

const storedPath = (a: { path: string }) => join(lib.root, ...a.path.split("/"));
/** The stored kinds of the captured post's source. */
async function kindsOf(projectId: string): Promise<string[]> {
  const out: string[] = [];
  for (const id of repo.listSourceIds(projectId)) {
    const sf = await repo.getSource(projectId, id);
    if (sf.source.identifiers.platformPostId === POST) for (const a of sf.assets) out.push(`${a.role}/${a.kind}`);
  }
  return out.sort();
}
async function storedMetadata(projectId: string, encrypted = false): Promise<string> {
  const [sid] = repo.listSourceIds(projectId);
  const a = (await repo.getSource(projectId, sid!)).assets.find((x) => x.kind === "platform-metadata")!;
  const raw = await readFile(storedPath(a));
  return encrypted ? (await decryptBytes((id) => ring.get(id), raw)).toString("utf8") : raw.toString("utf8");
}

async function project(gov = GOV, encrypted = false) {
  const { project: p } = await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: gov, encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false } });
  return p;
}

/** A reference run: the same capture with the plain worker, held in its transcription and then let go; the stored kinds. */
async function referenceKinds(): Promise<{ kinds: string[]; outcome: CaptureOutcome }> {
  const p = await project();
  const h = await heldCapture((w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }));
  const outcome = (await h.release()) as CaptureOutcome;
  return { kinds: await kindsOf(p.id), outcome };
}

describe("FR-848: the raw info JSON leaves the capture's folder right after its one read (call A)", () => {
  it("T1. a plain link held in its transcription: the info file was removed while no source for the post existed, and the store waited for that removal (the hook pauses before it looks); no file in the folder holds the info's secrets; the stored snapshot holds the title, not the secrets", async () => {
    const p = await project();
    const seen: boolean[] = [];
    fsHooks.beforeRm = async (path) => {
      if (/[/\\]capture-[^/\\]+[/\\]aoTest00001\.info\.json$/u.test(path)) seen.push(await hasPostAfterPause(p.id, POST));
    };
    const h = await heldCapture((w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }));
    expect(seen).toEqual([false]);
    const work = await onlyCaptureDir();
    expect((await walk(work)).filter((n) => n.endsWith(".info.json"))).toEqual([]);
    expect(await holding(work, INFO_MARKERS)).toEqual([]);
    expect(await h.release()).toMatchObject({ status: "created" });
    const meta = await storedMetadata(p.id);
    expect(meta).toContain(TITLE);
    expect(meta).not.toContain("fake-secret-cookie");
  });

  it("T2. the same in an ENCRYPTED, unlocked project: the (sealed) info file was removed while no source existed and is gone while held; the stored snapshot decrypts and holds the title", async () => {
    const p = await project(GOV, true);
    const seen: boolean[] = [];
    fsHooks.beforeRm = async (path) => {
      if (/[/\\]capture-[^/\\]+[/\\]aoTest00001\.info\.json$/u.test(path)) seen.push(await hasPost(p.id, POST));
    };
    const h = await heldCapture((w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }));
    expect(seen).toEqual([false]);
    const work = await onlyCaptureDir();
    expect((await walk(work)).filter((n) => n.endsWith(".info.json"))).toEqual([]);
    expect(await h.release()).toMatchObject({ status: "created" });
    const meta = await storedMetadata(p.id, true);
    expect(meta).toContain(TITLE);
    expect(meta).not.toContain("fake-secret-cookie");
  });

  it("T4. the FR-848 case: a capture held in its transcription, every original of the captured source destroyed; when the destruction has returned no file under .tmp is an info file or holds the info's secrets", async () => {
    const p = await project();
    const h = await heldCapture((w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }));
    const [sid] = repo.listSourceIds(p.id);
    const originals = (await repo.getSource(p.id, sid!)).assets.filter((a) => a.role === "original").map((a) => a.id);
    expect(await destroyRaw(repo, p.id, originals, "tester")).toMatchObject({ certificate: expect.anything() });
    expect((await walk(tmpDir())).filter((n) => n.endsWith(".info.json"))).toEqual([]);
    expect(await holding(tmpDir(), INFO_MARKERS)).toEqual([]);
    expect(await h.release()).toMatchObject({ status: "created", sourceId: sid });
  });

  it("T5 (Ruling A). a destruction of ANOTHER source in progress: once the info file's name has gone, a hard link to it reads zeros over its full, unchanged length", async () => {
    const p = await project();
    const d = await holdOtherDestruction(p.id);
    const links = linkAtPublish(isInfo);
    const h = await heldCapture((w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }));
    const work = await onlyCaptureDir();
    expect((await walk(work)).filter((n) => n.endsWith(".info.json"))).toEqual([]);
    expect(links).toHaveLength(1);
    expect(await zeros(links[0]!)).toBe(true);
    expect(await d.release()).toMatchObject({ certificate: expect.anything() });
    expect(await h.release()).toMatchObject({ status: "created" });
  });

  it("T6. with no destruction anywhere: once the info file's name has gone, a hard link still reads the raw bytes (no blanket overwrite)", async () => {
    const p = await project();
    const links = linkAtPublish(isInfo);
    const h = await heldCapture((w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }));
    const work = await onlyCaptureDir();
    expect((await walk(work)).filter((n) => n.endsWith(".info.json"))).toEqual([]);
    expect(links).toHaveLength(1);
    const raw = await readFile(links[0]!.link, "utf8");
    expect(raw).toContain("sig=SECRET");
    expect(raw).not.toContain("fake-secret-cookie"); // FR-1074: taken out before the file came into the library
    expect(await h.release()).toMatchObject({ status: "created" });
  });

  it("T10. a refresh of an existing source with a destruction of another source in progress: the new info file is overwritten (its hard link reads zeros over its full length); the outcome is refreshed", async () => {
    const p = await project();
    const capture = createLinkCapture({ repo, worker: client, index: handle });
    expect(await capture.captureUrl(p.id, YT, { transcribe: false })).toMatchObject({ status: "created" });
    const d = await holdOtherDestruction(p.id);
    const links = linkAtPublish(isInfo);
    expect(await capture.captureUrl(p.id, YT, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed" });
    expect(links).toHaveLength(1);
    expect(await zeros(links[0]!)).toBe(true);
    expect(await d.release()).toMatchObject({ certificate: expect.anything() });
  });

  it("T11. a second info file (sorted after the first) also leaves: neither info file is in the folder while held", async () => {
    const p = await project();
    const h = await heldCapture(
      (w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }),
      async (r, work) => {
        const extra = join(work, "aoTest00001.zextra.info.json");
        await writeFile(extra, JSON.stringify({ id: POST, http_headers: { Cookie: "SID=fake-secret-cookie" } }));
        listOf(r.meta, "infoJson").push(extra);
      },
    );
    const work = await onlyCaptureDir();
    expect((await walk(work)).filter((n) => n.endsWith(".info.json"))).toEqual([]);
    expect(await holding(work, INFO_MARKERS)).toEqual([]);
    expect(await h.release()).toMatchObject({ status: "created" });
  });

  it("T14 (review F-4, probe PF). an info file that cannot be read as JSON (still holding the cookie) leaves too: gone from the folder while held, no file there holds the cookie; the source is saved for review", async () => {
    const p = await project();
    const h = await heldCapture(
      (w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }),
      async (r) => {
        const [info] = listed(r.meta, "infoJson");
        expect(info).toMatch(/aoTest00001\.info\.json$/u);
        await writeFile(info!, 'not json {"http_headers": {"Cookie": "SID=fake-secret-cookie"');
      },
    );
    const work = await onlyCaptureDir();
    expect((await walk(work)).filter((n) => n.endsWith(".info.json"))).toEqual([]);
    expect(await holding(work, ["fake-secret-cookie"])).toEqual([]);
    const outcome = (await h.release()) as CaptureOutcome;
    expect(outcome).toMatchObject({ status: "needs-review" });
    expect(repo.listSourceIds(p.id)).toEqual([outcome.sourceId]);
  });
});

describe("FR-848: the raw comment lists and the unclassified downloads leave before the store (call B)", () => {
  it("T3. a profile item with comments, held in its transcription: the raw comment list was removed after its stripped form was written and before the post's source existed, and the store waited for that removal (the hook pauses before it looks); a destruction of the post's originals then leaves no raw comment under .tmp", async () => {
    await writeFile(
      join(tmp, "profile.json"),
      JSON.stringify({
        platform: "youtube",
        handle: "fake.dancer",
        displayName: "Fake Dancer",
        bio: "Synthetic test profile. Nothing here is real.",
        links: [],
        avatar: "https://p16.example/avatar.jpeg",
        followers: 1,
        following: 1,
        items: [{ id: YT_POST, caption: "Dance number 1", timestamp: 1767312000 }],
      }),
    );
    process.env.FAKE_PROFILE_FILE = join(tmp, "profile.json");
    const p = await project(COMMENTS_GOV);
    const seen: Array<{ source: boolean; stripped: boolean }> = [];
    fsHooks.beforeRm = async (path) => {
      const m = /[/\\](capture-[^/\\]+)[/\\]([^/\\]+)\.comments\.json$/u.exec(path);
      if (!m) return;
      const stripped = await lstat(join(tmpDir(), m[1]!, "comments-0.platform-comments.json")).then(
        () => true,
        () => false,
      );
      seen.push({ source: await hasPostAfterPause(p.id, m[2]!), stripped });
    };
    const h = await heldCapture((w) => createLinkCapture({ repo, worker: w, index: handle }).captureProfile(p.id, YT_PROFILE, { transcribe: true, transcribeModel: "tiny", includeComments: true, maxItems: 1 }));
    expect(seen).toEqual([{ source: false, stripped: true }]);
    for (const dir of await captureDirs()) {
      const names = await walk(join(tmpDir(), dir));
      expect(names.filter((n) => n.endsWith(".comments.json") || n.endsWith(".info.json"))).toEqual([]);
    }
    // the stored comments original, as in profile-capture.test.ts's comments test
    const post = (await Promise.all(repo.listSourceIds(p.id).map((id) => repo.getSource(p.id, id)))).find((sf) => sf.source.identifiers.platformPostId === YT_POST)!;
    const c = post.assets.filter((a) => a.kind === "platform-comments");
    expect(c).toHaveLength(1);
    const text = await readFile(storedPath(c[0]!), "utf8");
    expect(JSON.parse(text)).toHaveLength(2);
    expect(text).toContain("Lovely!");
    expect(text).not.toMatch(/SECRET|x-expires|signature/);

    const originals = post.assets.filter((a) => a.role === "original").map((a) => a.id);
    expect(await destroyRaw(repo, p.id, originals, "tester")).toMatchObject({ certificate: expect.anything() });
    expect(await holding(tmpDir(), COMMENT_MARKERS)).toEqual([]);
    expect(await h.release()).toMatchObject({ created: 1 });
  });

  it("T7. a live replay's chat listed among the downloads (classified as nothing): gone from the folder while held, no file under .tmp holds it; the stored kinds are those of the same run without it, captions included", async () => {
    const ref = await referenceKinds();
    const p = await project();
    const h = await heldCapture(
      (w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }),
      async (r, work) => {
        const chat = join(work, "aoTest00001.live_chat.json");
        await writeFile(chat, JSON.stringify([{ author: "chat_author_x", message: "hello from the replay" }]));
        listOf(r.meta, "files").push(chat);
      },
    );
    const work = await onlyCaptureDir();
    expect((await walk(work)).filter((n) => n.endsWith(".live_chat.json"))).toEqual([]);
    expect(await holding(tmpDir(), ["chat_author_x"])).toEqual([]);
    const outcome = (await h.release()) as CaptureOutcome;
    expect(outcome.status).toBe(ref.outcome.status);
    expect(await kindsOf(p.id)).toEqual(ref.kinds);
    expect(ref.kinds.filter((k) => k === "derived/platform-captions")).toHaveLength(2);
  });

  it("T8 (R906 3). a person's file outside the library, and a symbolic link in the folder leading to it, listed as info, comments and an unknown download: the person's file is untouched (bytes, inode, size, time), with and without a destruction", async () => {
    const ref = await referenceKinds();
    const personDir = join(tmp, "zperson");
    await mkdir(personDir, { recursive: true });
    const person = join(personDir, "notes.xyz");
    await writeFile(person, "PERSONAL notes of the person FR848-person-Lk8Wq3");
    const before = await stat(person);
    const bytes = await readFile(person);
    const wrap: Wrap["afterDownload"] = async (r, work) => {
      const viaLink = join(work, "zz-person-link.xyz");
      await symlink(person, viaLink);
      for (const key of ["infoJson", "comments", "files"]) listOf(r.meta, key).push(viaLink, person);
    };
    for (const destroying of [false, true]) {
      const p = await project();
      const d = destroying ? await holdOtherDestruction(p.id) : undefined;
      const h = await heldCapture((w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }), wrap);
      const work = await onlyCaptureDir();
      expect((await walk(work)).filter((n) => n.endsWith(".info.json"))).toEqual([]);
      const outcome = (await h.release()) as CaptureOutcome;
      if (d) expect(await d.release()).toMatchObject({ certificate: expect.anything() });
      const after = await stat(person);
      expect((await readFile(person)).equals(bytes)).toBe(true);
      expect({ ino: after.ino, size: after.size, mtimeMs: after.mtimeMs }).toEqual({ ino: before.ino, size: before.size, mtimeMs: before.mtimeMs });
      expect(outcome.status).toBe(ref.outcome.status);
      expect(await kindsOf(p.id)).toEqual(ref.kinds);
    }
  });

  it("T9. a published file whose name is the snapshot's (snapshot.platform-metadata.json) listed as a download: the store reads the stripped snapshot, which is never removed before it; the unclassified file beside it is gone", async () => {
    const p = await project();
    const h = await heldCapture(
      (w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }),
      async (r, work) => {
        const snap = join(work, "snapshot.platform-metadata.json");
        await writeFile(snap, "NOT-STRIPPED");
        const chat = join(work, "aoTest00001.live_chat.json");
        await writeFile(chat, JSON.stringify([{ author: "chat_author_x" }]));
        listOf(r.meta, "files").push(snap, chat);
      },
    );
    const work = await onlyCaptureDir();
    expect((await walk(work)).filter((n) => n.endsWith(".live_chat.json"))).toEqual([]);
    expect(await h.release()).toMatchObject({ status: "created" });
    const meta = await storedMetadata(p.id);
    expect(meta).toContain(TITLE);
    expect(meta).not.toContain("NOT-STRIPPED");
  });

  it("T15 (review F-1, probe PB; Ruling A on call B). a profile item with comments while a destruction of ANOTHER source is in progress: once the raw comment list's name has gone, a hard link to it reads zeros over its full, unchanged length", async () => {
    await oneItemProfile();
    const p = await project(COMMENTS_GOV);
    const d = await holdOtherDestruction(p.id);
    const links = linkAtPublish(isComments);
    const h = await heldCapture((w) => createLinkCapture({ repo, worker: w, index: handle }).captureProfile(p.id, YT_PROFILE, profileOpts(true)));
    for (const dir of await captureDirs()) expect((await walk(join(tmpDir(), dir))).filter((n) => n.endsWith(".comments.json"))).toEqual([]);
    expect(links).toHaveLength(1);
    expect(await zeros(links[0]!)).toBe(true);
    expect(await d.release()).toMatchObject({ certificate: expect.anything() });
    expect(await h.release()).toMatchObject({ created: 1 });
  });

  it("T16 (review F-1, probe PC; Ruling A on call B). an unclassified download (a live replay's chat) while a destruction of ANOTHER source is in progress: once its name has gone, a hard link to it reads zeros over its full, unchanged length", async () => {
    const p = await project();
    const d = await holdOtherDestruction(p.id);
    const links: Array<{ link: string; size: number }> = [];
    const h = await heldCapture(
      (w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }),
      async (r, work) => {
        const chat = join(work, "aoTest00001.live_chat.json");
        await writeFile(chat, JSON.stringify([{ author: "chat_author_x", message: "hello from the replay" }]));
        listOf(r.meta, "files").push(chat);
        const into = join(tmp, "links", randomUUID());
        await mkdir(into, { recursive: true });
        await link(chat, join(into, "f"));
        links.push({ link: join(into, "f"), size: (await stat(chat)).size });
      },
    );
    const work = await onlyCaptureDir();
    expect((await walk(work)).filter((n) => n.endsWith(".live_chat.json"))).toEqual([]);
    expect(links).toHaveLength(1);
    expect(await zeros(links[0]!)).toBe(true);
    expect(await d.release()).toMatchObject({ certificate: expect.anything() });
    expect(await h.release()).toMatchObject({ status: "created" });
  });

  it("T17 (review F-3, probe PD; T9's twin for comments). a download listed under the stripped comments' own name (comments-0.platform-comments.json): the store reads the stripped comments, which call B never removes before it", async () => {
    await oneItemProfile();
    const p = await project(COMMENTS_GOV);
    let collided = 0;
    const h = await heldCapture(
      (w) => createLinkCapture({ repo, worker: w, index: handle }).captureProfile(p.id, YT_PROFILE, profileOpts(true)),
      async (r, work) => {
        if (listed(r.meta, "comments").length === 0) return;
        collided++;
        const same = join(work, "comments-0.platform-comments.json");
        await writeFile(same, "RAW-COLLIDE");
        listOf(r.meta, "files").push(same);
      },
    );
    expect(collided).toBe(1);
    for (const dir of await captureDirs()) expect((await walk(join(tmpDir(), dir))).filter((n) => n.endsWith(".comments.json"))).toEqual([]);
    const stored = await storedComments(p.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toContain("Lovely!");
    expect(stored[0]).not.toContain("RAW-COLLIDE");
    expect(JSON.parse(stored[0]!)).toHaveLength(2);
    expect(await h.release()).toMatchObject({ created: 1 });
  });

  it("T18 (second look L-1 and L-2, probe PZ2; R920 QA). a profile item with comments and a live replay's chat: as the post's store is entered, the real removal of its info file, of its raw comment list and of the chat has already ended, however long the store itself takes", async () => {
    await oneItemProfile();
    const p = await project(COMMENTS_GOV);
    const ended = new Set<string>();
    fsHooks.afterRm = (path) => void ended.add(path);
    let raws: string[] = [];
    const atStore: Array<Record<string, boolean>> = [];
    storeHooks.onStore = (draft) => {
      if (draft.identifiers.platformPostId !== YT_POST) return;
      atStore.push(Object.fromEntries(raws.map((f) => [basename(f), ended.has(f)])));
    };
    const worker = wrapped({
      afterDownload: async (r, work) => {
        const comments = listed(r.meta, "comments");
        if (comments.length === 0) return;
        const chat = join(work, `${YT_POST}.live_chat.json`);
        await writeFile(chat, JSON.stringify([{ author: "chat_author_x", message: "hello from the replay" }]));
        listOf(r.meta, "files").push(chat);
        raws = await Promise.all([...listed(r.meta, "infoJson"), ...comments, chat].map((f) => realpath(f)));
      },
    });
    expect(await createLinkCapture({ repo, worker, index: handle }).captureProfile(p.id, YT_PROFILE, profileOpts(false))).toMatchObject({ created: 1 });
    expect(raws.map((f) => basename(f))).toEqual([expect.stringMatching(/\.info\.json$/u), expect.stringMatching(/\.comments\.json$/u), `${YT_POST}.live_chat.json`]);
    expect(atStore).toEqual([Object.fromEntries(raws.map((f) => [basename(f), true]))]);
  });
});

describe("FR-848 (ruling 1f): a removal that fails, a lock during the removal", () => {
  it("T12. a single link (whose only raw list is its info file): every removal of an info file in capture-<uuid>/ fails (EACCES): the capture answers and stores exactly as when they work; nothing is left unhandled; the folder is gone afterwards", async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown) => void unhandled.push(e);
    process.on("unhandledRejection", on);
    process.on("uncaughtException", on);
    onTestFinished(() => {
      process.off("unhandledRejection", on);
      process.off("uncaughtException", on);
    });
    const capture = createLinkCapture({ repo, worker: client, index: handle });
    const once = async () => {
      const p = await project();
      const r: Record<string, unknown> = await capture.captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }).then(
        (v) => ({ ...v }),
        (e: unknown) => ({ threw: String(e) }),
      );
      const ids = repo.listSourceIds(p.id);
      const assets = ids.length ? (await repo.getSource(p.id, ids[0]!)).assets : [];
      return {
        answer: { ...r, ...("sourceId" in r ? { sourceId: r.sourceId === ids[0] } : {}) },
        sources: ids.length,
        stored: assets.map((a) => `${a.role}/${a.kind}/${a.sha256}`).sort(),
      };
    };
    const works = await once();
    let failed = 0;
    fsHooks.beforeRm = (path) => {
      if (!/[/\\]capture-[^/\\]+[/\\][^/\\]+\.(?:info|comments)\.json$/u.test(path)) return undefined;
      failed++;
      return Promise.reject(Object.assign(new Error("EACCES: permission denied, rm"), { code: "EACCES" }));
    };
    const fails = await once();
    expect(failed).toBeGreaterThan(0);
    expect(fails).toEqual(works);
    expect(works.answer).toMatchObject({ status: "created", sourceId: true });
    expect(unhandled).toEqual([]);
    expect(await captureDirs()).toEqual([]);
  });

  it("T12b (review F-5). two info files where only the first one's removal fails (EACCES): the second still leaves (gone while held, the first still there); the capture is created", async () => {
    const p = await project();
    let failed = 0;
    fsHooks.beforeRm = (path) => {
      if (!/[/\\]capture-[^/\\]+[/\\]aoTest00001\.info\.json$/u.test(path)) return undefined;
      failed++;
      return Promise.reject(Object.assign(new Error("EACCES: permission denied, rm"), { code: "EACCES" }));
    };
    const h = await heldCapture(
      (w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }),
      async (r, work) => {
        const extra = join(work, "aoTest00001.zextra.info.json");
        await writeFile(extra, JSON.stringify({ id: POST, http_headers: { Cookie: "SID=fake-secret-cookie" } }));
        listOf(r.meta, "infoJson").push(extra);
      },
    );
    expect(failed).toBe(1);
    const work = await onlyCaptureDir();
    expect((await walk(work)).filter((n) => n.endsWith(".info.json"))).toEqual(["aoTest00001.info.json"]);
    expect(await h.release()).toMatchObject({ status: "created" });
    expect(await captureDirs()).toEqual([]);
  });

  it("T12d (second look L-3; R920 QB). T12b during a destruction of ANOTHER source: the first info file's overwrite fails and its plain removal fails too; the second info file is still overwritten (its hard link reads zeros over its full length) and gone while held; the capture is created", async () => {
    const p = await project();
    const d = await holdOtherDestruction(p.id);
    const first = /[/\\]capture-[^/\\]+[/\\]aoTest00001\.info\.json$/u;
    let overwriteFailed = 0;
    let removalFailed = 0;
    shredSeams.failFor = (path) => {
      if (!first.test(path)) return false;
      overwriteFailed++;
      return true;
    };
    fsHooks.beforeRm = (path) => {
      if (!first.test(path)) return undefined;
      removalFailed++;
      return Promise.reject(Object.assign(new Error("EACCES: permission denied, rm"), { code: "EACCES" }));
    };
    const links: Array<{ link: string; size: number }> = [];
    const h = await heldCapture(
      (w) => createLinkCapture({ repo, worker: w, index: handle }).captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" }),
      async (r, work) => {
        const extra = join(work, "aoTest00001.zextra.info.json");
        await writeFile(extra, JSON.stringify({ id: POST, http_headers: { Cookie: "SID=fake-secret-cookie" } }));
        listOf(r.meta, "infoJson").push(extra);
        const into = join(tmp, "links", randomUUID());
        await mkdir(into, { recursive: true });
        await link(extra, join(into, "f"));
        links.push({ link: join(into, "f"), size: (await stat(extra)).size });
      },
    );
    expect(overwriteFailed).toBeGreaterThan(0);
    expect(removalFailed).toBe(1);
    const work = await onlyCaptureDir();
    expect((await walk(work)).filter((n) => n.endsWith(".info.json"))).toEqual(["aoTest00001.info.json"]);
    expect(links).toHaveLength(1);
    expect(await zeros(links[0]!)).toBe(true);
    expect(await d.release()).toMatchObject({ certificate: expect.anything() });
    expect(await h.release()).toMatchObject({ status: "created" });
    expect(await captureDirs()).toEqual([]);
  });

  it("T12c (review F-6). a profile item with comments: every removal of a raw comment list in capture-<uuid>/ fails (EACCES): the item is still created with its stripped comments stored; nothing is left unhandled; no capture folder remains", async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown) => void unhandled.push(e);
    process.on("unhandledRejection", on);
    process.on("uncaughtException", on);
    onTestFinished(() => {
      process.off("unhandledRejection", on);
      process.off("uncaughtException", on);
    });
    await oneItemProfile();
    const p = await project(COMMENTS_GOV);
    let failed = 0;
    fsHooks.beforeRm = (path) => {
      if (!isComments(path)) return undefined;
      failed++;
      return Promise.reject(Object.assign(new Error("EACCES: permission denied, rm"), { code: "EACCES" }));
    };
    const r = await createLinkCapture({ repo, worker: client, index: handle }).captureProfile(p.id, YT_PROFILE, profileOpts(false));
    expect(failed).toBe(1);
    expect(r).toMatchObject({ created: 1 });
    const stored = await storedComments(p.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toContain("Lovely!");
    expect(stored[0]).not.toMatch(/SECRET|x-expires|signature/);
    expect(unhandled).toEqual([]);
    expect(await captureDirs()).toEqual([]);
  });

  it("T13. ENCRYPTED: the project is locked as the info file is being removed: the removal still goes through (no key needed), the capture ends with the project's locked error (as a lock anywhere in this window does), nothing is left unhandled, no capture folder remains", async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown) => void unhandled.push(e);
    process.on("unhandledRejection", on);
    process.on("uncaughtException", on);
    onTestFinished(() => {
      process.off("unhandledRejection", on);
      process.off("uncaughtException", on);
    });
    const p = await project(GOV, true);
    let locked = 0;
    const infoAtEnd: boolean[] = [];
    let infoPath = "";
    fsHooks.beforeRm = async (path) => {
      if (/[/\\]capture-[^/\\]+[/\\]aoTest00001\.info\.json$/u.test(path)) {
        locked++;
        infoPath = path;
        await repo.lockProject(p.id);
        return;
      }
      if (/[/\\]capture-[^/\\]+$/u.test(path) && infoPath) {
        infoAtEnd.push(
          await lstat(infoPath).then(
            () => true,
            () => false,
          ),
        );
      }
    };
    const capture = createLinkCapture({ repo, worker: client, index: handle });
    const settled = await capture.captureUrl(p.id, YT, { transcribe: false }).then(
      (v) => ({ v }),
      (e: unknown) => ({ e }),
    );
    expect(settled).toEqual({ e: expect.any(ProjectLockedError) });
    expect(locked).toBe(1);
    expect(infoAtEnd).toEqual([false]);
    expect(unhandled).toEqual([]);
    expect(await captureDirs()).toEqual([]);
  });
});
