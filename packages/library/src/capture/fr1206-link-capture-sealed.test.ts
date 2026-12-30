/**
 * FR-1206 point (5): a link capture's own folder in the library's `.tmp` holds no readable copy of an encrypted project.
 *
 * While a link is saved (the download, the captions, the store, the transcription) its files wait in
 * `<library>/.tmp/capture-<uuid>/`. Nobody had read those files, during the capture, for the bytes of the recording,
 * the picture, the platform's captions, the comments and the post's details. These tests do: at every seam inside the
 * capture every file under the library's `.tmp` is read for every marker, and every file under the library for the
 * content markers.
 *
 * The seams, all existing ones:
 *  - `publishSeams.afterFile`: after each file the worker client hands over into the capture's folder;
 *  - the `fs/promises` `rm` of a path in the capture's folder (the info file, the raw comment lists, the folder itself);
 *  - the store (`createSourcePreAuthorized`) as it is entered, all inputs still in the folder;
 *  - after the outcome;
 *  - each `fs/promises` `writeFile` into the capture's folder: the bytes given to it are read (not the files again), so a
 *    clear file that is written and at once written over sealed is seen too.
 *
 * S3 is the control: the same two runs in a plain project find every marker class in the capture's folder, so the
 * encrypted runs cannot pass through a misspelt marker or a seam that never fires.
 *
 * The limit: the downloader and the transcriber are stand-ins, the worker client is the real one. This holds what the
 * app itself hands over and writes, not what a real tool leaves in the private folder of this computer (there the
 * working copy is clear by design, decision 38 (b)); that folder lies outside the library here and is not read.
 *
 * A second limit: between two seams only `writeFile` is watched. A clear file that another call (a stream, a copy, a
 * rename) puts into the capture's folder and takes away or seals before the next seam is not seen; the worker client's
 * hand-over is looked at after each file is in place, not while it is written.
 *
 * FR-1251 point (3): the two other files the capture writes there itself, through the same `writeSnapshot`:
 * `refresh.platform-metadata.json` (a link that is already in the project, saved again as a refresh) and
 * `rest.platform-metadata.json` (a post saved in part whose missing files come). S4 and S5 are those two runs in an
 * encrypted project, S6 is their control in a plain one. What is read of the two files: the bytes given to their
 * write, and the file in place at the next removal in the capture's folder (the folder's own for the refresh, which
 * removes nothing itself; the file's own for the rest). What is still not read: these two runs do not enter
 * `createSourcePreAuthorized`, so there is no `store` seam in them and no look as the store is entered; between the
 * write and that removal only the write's own bytes are read. The setup saves before each run (the first save of the
 * link, the save in part) are not looked at here; S1 holds a first save. The post's caption is no marker: its first
 * line is the post's title, which the library keeps in paths (see `KEEPS_NAMES`); the markers of that post are a
 * tagged person and a second author, which the stripped details keep and no path holds.
 *
 * S5 takes one way through the rest of a post: asked without a refresh, the post comes whole, its details hold a place.
 * S7 and S8 take the others, and S9 is their control in a plain project: the post is still in part at the second try;
 * the rest is asked for as a refresh; the details hold no place (a post of two videos, of which the last did not come),
 * for the rest and for a refresh. That post's marker is the second line of its caption (the first is its title).
 * Still not read for: the first line of a caption, which is a title; and in S7 to S9 nothing but the two details files.
 */
import { basename, delimiter, join, relative, sep } from "node:path";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { createLibrary, type Library } from "../library.js";
import type { Repo } from "../repo/index.js";
import { decryptBytes } from "../repo/io.js";
import { openTestRepo } from "../repo/testing.js";
import { WorkerClient, publishSeams } from "../worker-client.js";
import { ownTempPlace, readable, type OwnTempPlace } from "../working-copies-testing.js";
import { createLinkCapture } from "./link-capture.js";
import { FAKE_TOOLS_DIR, startToolWorker, type ToolWorker } from "./testing.js";

const fsHooks = vi.hoisted(() => ({
  /** Awaited before a removal (`fs/promises` rm) of the path. */
  beforeRm: undefined as undefined | ((path: string) => Promise<void> | undefined),
  /** Called before a `fs/promises` writeFile, with the path and the bytes given to it. */
  onWrite: undefined as undefined | ((path: string, data: unknown) => void),
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const rm = (async (path: unknown, ...rest: unknown[]) => {
    await fsHooks.beforeRm?.(String(path));
    return (real.rm as (...a: unknown[]) => Promise<void>)(path, ...rest);
  }) as typeof real.rm;
  const writeFile = (async (path: unknown, data: unknown, ...rest: unknown[]) => {
    if (typeof path === "string") fsHooks.onWrite?.(path, data);
    return (real.writeFile as (...a: unknown[]) => Promise<void>)(path, data, ...rest);
  }) as typeof real.writeFile;
  return { ...real, default: { ...real, rm, writeFile }, rm, writeFile };
});

const storeHooks = vi.hoisted(() => ({
  /** Awaited as the capture's store (`createSourcePreAuthorized`) is entered. */
  onStore: undefined as undefined | (() => Promise<void>),
}));
vi.mock("../repo/repo.js", async (orig) => {
  const real = await orig<typeof import("../repo/repo.js")>();
  return {
    ...real,
    createSourcePreAuthorized: async (...args: Parameters<typeof real.createSourcePreAuthorized>) => {
      await storeHooks.onStore?.();
      return real.createSourcePreAuthorized(...args);
    },
  };
});

const FAST = 2 ** 10;
/** Every seam reads every file under the library several times; on a loaded machine that takes long. */
const SLOW = 120_000;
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
const TITLE = "Market day in Kumasi: a walk through the stalls";
/** A channel, not a TikTok profile: TikTok gives no comments. */
const YT_PROFILE = "https://www.youtube.com/@fake.dancer?si=trackme";
const YT_POST = "fakeDance01";
/** A post of three pictures; with `FAKE_TOOL_MODE=missingmedia` the second does not come (a post saved in part). */
const IG = "https://www.instagram.com/p/CfAkEcArO01/?igsh=abcdef";
const IG_POST = "CfAkEcArO01";
/** In the Instagram post's stripped details and in none of its paths: the tagged person, the second author. */
const IG_WORDS = ["fake_tagged_person", "fake_second_author"] as const;
/** A post of two videos without a place; with `FAKE_TOOL_MODE=partial` the last does not come. */
const IG_TWO = "https://www.instagram.com/reel/CrEeLmany0z/";
const IG_TWO_POST = "CrEeLmany0z";
/** In that post's stripped details and in none of its paths: the second line of its caption. */
const TWO_WORDS = "second line of a synthetic caption";

/** The channel item's own words: its caption, which is its title. */
const ITEM_WORDS = "Dance number 1";
/**
 * The library's ordinary keeping of names. The channel run's project does not pseudonymize file names, so the item's
 * title is part of its folder's and files' names (`Sources/<date> Fake Dancer - Dance number 1 [..]/original/...enc`),
 * and those paths are listed in the project's manifest and in the index, in an encrypted project too. That is not
 * this point (a capture's own folder); the item's words are not read for in these files, and are everywhere else.
 */
const KEEPS_NAMES = /^(Projects\/[^/]+\/manifest\.json|library\.sqlite(-wal|-shm)?)$/u;

/** What the stand-in tools write, by class. `signIn` is taken out of every details file before it is handed over, in a plain project too. */
const MARKS = {
  media: ["fake video bytes ", "fake profile video ", "fake jpeg "],
  thumbnail: [" fake thumbnail"],
  captions: ["platform caption words"],
  /** The single link's title, the channel item's own words (its caption, which is its title), two names in the Instagram post's details, and the second line of the two videos' caption. */
  details: [TITLE, ITEM_WORDS, ...IG_WORDS, TWO_WORDS],
  comments: ["commenter_one", "commenter_two", "Where is this?", "Lovely!"],
  transcript: ["Welcome to the market."],
  /** What the channel says of itself: in the listing that a channel's capture downloads first. */
  channel: ["Synthetic test profile. Nothing here is real."],
  signIn: ["fake-secret-cookie", "FAKECOOKIE"],
} as const;
type MarkClass = keyof typeof MARKS;
const CLASSES = Object.keys(MARKS) as MarkClass[];
/** The classes read for under the whole library (the content; the sign-ins are read for under `.tmp` and, apart, everywhere). */
const CONTENT: MarkClass[] = ["media", "thumbnail", "captions", "details", "comments", "transcript", "channel"];

let tmp: string;
/** The test's own temporary place: the private folder of this computer is there, outside the library. */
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
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1206-capture-"));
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
  // The transcriber gives its text in memory when it is asked to (an encrypted project asks), else it writes its files.
  worker = await startToolWorker({ textInMemory: true });
  client = new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 });
});
afterEach(async () => {
  fsHooks.beforeRm = undefined;
  fsHooks.onWrite = undefined;
  storeHooks.onStore = undefined;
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

async function project(gov: string, encrypted: boolean) {
  const { project: p } = await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: gov, encryption: encrypted ? { enabled: true, passphrase: "pw" } : { enabled: false } });
  return p;
}

/** A one-item YouTube channel for the stand-in downloader (its item's download, asked with comments, writes a raw comment list). */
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
const profileOpts = { transcribe: false, includeComments: true, maxItems: 1 } as const;

/** Every file under `dir`, relative, with `/`. */
async function walk(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(dir, base), { withFileTypes: true }).catch(() => [])) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(dir, rel)));
    else out.push(rel);
  }
  return out.sort();
}

/** One look at a seam. */
interface Look {
  seam: string;
  /** The files in the capture folders at that moment, relative to their folder. */
  names: string[];
  /** `<class>: <path under .tmp>` of every file under the library's `.tmp` that holds a marker of that class in the clear. */
  inTmp: string[];
  /** `<class>: <path under the library>` of every file under the library, outside `.tmp`, that holds a content marker in the clear. */
  inLibrary: string[];
  /** Every file under the library that holds a sign-in in the clear. */
  signIns: string[];
}

/** Sets the seams and gives what they saw. */
function recorder(): { looks: Look[]; look: (seam: string) => Promise<void> } {
  const looks: Look[] = [];
  const tmpDir = join(lib.root, ".tmp");
  const look = async (seam: string): Promise<void> => {
    const names: string[] = [];
    for (const n of (await readdir(tmpDir).catch(() => [] as string[])).filter((x) => x.startsWith("capture-"))) names.push(...(await walk(join(tmpDir, n))));
    const inTmp: string[] = [];
    for (const c of CLASSES) for (const f of await readable(tmpDir, [...MARKS[c]])) inTmp.push(`${c}: ${f}`);
    const inLibrary: string[] = [];
    for (const c of CONTENT) for (const f of await readable(lib.root, [...MARKS[c]].filter((m: string) => m !== ITEM_WORDS))) if (!f.startsWith(".tmp/")) inLibrary.push(`${c}: ${f}`);
    for (const f of await readable(lib.root, [ITEM_WORDS])) if (!f.startsWith(".tmp/") && !KEEPS_NAMES.test(f)) inLibrary.push(`details: ${f}`);
    looks.push({ seam, names: names.sort(), inTmp, inLibrary, signIns: await readable(lib.root, [...MARKS.signIn]) });
  };
  const inCapture = (p: string) => /[/\\]\.tmp[/\\]capture-[^/\\]+([/\\]|$)/u.test(p);
  publishSeams.afterFile = async (dest) => {
    if (inCapture(dest)) await look(`publish ${basename(dest)}`);
  };
  fsHooks.beforeRm = async (path) => {
    if (inCapture(path)) await look(`rm ${/[/\\]capture-[^/\\]+$/u.test(path) ? "the folder" : basename(path)}`);
  };
  // The bytes given to a write into the capture's folder: read as they are, in the clear or not.
  fsHooks.onWrite = (path, data) => {
    if (!inCapture(path) || !(typeof data === "string" || data instanceof Uint8Array)) return;
    const text = typeof data === "string" ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("latin1");
    const rel = relative(tmpDir, path).split(sep).join("/");
    const inTmp = CLASSES.filter((c) => MARKS[c].some((m) => text.includes(m))).map((c) => `${c}: ${rel}`);
    looks.push({ seam: `write ${basename(path)}`, names: [], inTmp, inLibrary: [], signIns: [] });
  };
  storeHooks.onStore = () => look("store");
  return { looks, look };
}

/** The seams that found something, as `<seam> | <class>: <file>`. */
const found = (looks: Look[], key: "inTmp" | "inLibrary" | "signIns") => looks.flatMap((l) => l[key].map((f) => `${l.seam} | ${f}`));
/** The classes found in a capture's own folder at one seam at least. */
const classesInCapture = (looks: Look[]) => CLASSES.filter((c) => looks.some((l) => l.inTmp.some((f) => f.startsWith(`${c}: capture-`))));
/** True when a seam of that kind saw a file of that name in the capture's folder. */
const saw = (looks: Look[], seam: RegExp, name: RegExp) => looks.some((l) => seam.test(l.seam) && l.names.some((n) => name.test(n)));
const seams = (looks: Look[]) => looks.map((l) => l.seam);
const leftInTmp = async () => (await readdir(join(lib.root, ".tmp")).catch(() => [] as string[])).filter((n) => n.startsWith("capture-") || n.startsWith("worker-"));

/** The stored originals of the project's post with that platform id, opened. */
async function storedOf(projectId: string, postId: string, encrypted: boolean): Promise<Array<{ kind: string; encrypted: boolean; text: string }>> {
  const out: Array<{ kind: string; encrypted: boolean; text: string }> = [];
  for (const id of repo.listSourceIds(projectId)) {
    const sf = await repo.getSource(projectId, id);
    if (sf.source.identifiers.platformPostId !== postId) continue;
    for (const a of sf.assets) {
      const raw = await readFile(join(lib.root, ...a.path.split("/")));
      out.push({ kind: a.kind, encrypted: a.encrypted === true, text: (encrypted ? await decryptBytes((k) => ring.get(k), raw) : raw).toString("latin1") });
    }
  }
  return out;
}

const link = () => createLinkCapture({ repo, worker: client, index: handle });
const linkOpts = { transcribe: true, transcribeModel: "tiny" } as const;

/** What the write seam read in the clear, as `<class>: <file name>`. */
const clearWrites = (looks: Look[]) => looks.filter((l) => l.seam.startsWith("write ")).flatMap((l) => l.inTmp.map((f) => `${f.split(":")[0]}: ${basename(f)}`));
/** What the looks at seams of that name found in the clear in a capture's own folder, as `<class>: <file name>`. */
const clearAt = (looks: Look[], seam: string) => looks.filter((l) => l.seam === seam).flatMap((l) => l.inTmp.filter((f) => /^[a-zA-Z]+: capture-[^/]+\//u.test(f)).map((f) => `${f.split(":")[0]}: ${basename(f)}`));
/** The Instagram post saved in part (its second picture does not come); afterwards the tool brings the whole post. */
async function savedInPart(projectId: string): Promise<void> {
  process.env.FAKE_TOOL_MODE = "missingmedia";
  expect(await link().captureUrl(projectId, IG, { transcribe: false })).toMatchObject({ status: "incomplete" });
  delete process.env.FAKE_TOOL_MODE;
}
/** The post of two videos saved in part (its last video does not come); afterwards the tool brings the whole post. */
async function twoInPart(projectId: string): Promise<void> {
  process.env.FAKE_TOOL_MODE = "partial";
  expect(await link().captureUrl(projectId, IG_TWO, { transcribe: false })).toMatchObject({ status: "incomplete" });
  delete process.env.FAKE_TOOL_MODE;
}
/** One save with fresh seams: the looks belong to it alone. What became of it is given, not thrown, so that what was readable is said first. */
async function watched(projectId: string, url: string, opts: { refreshIfExists?: boolean } = {}): Promise<{ looks: Look[]; out: unknown }> {
  const { looks, look } = recorder();
  const out = await link().captureUrl(projectId, url, { transcribe: false, ...opts }).catch((err: unknown) => err);
  await look("end");
  return { looks, out };
}
const REST = "rest.platform-metadata.json";
const REFRESH = "refresh.platform-metadata.json";
/** In an encrypted project: nothing readable at any seam of that save; the details file was written, and lay in the capture's folder at that removal. */
function expectSealed(looks: Look[], file: string, removal: string): void {
  expect(found(looks, "inTmp")).toEqual([]);
  expect(found(looks, "inLibrary")).toEqual([]);
  expect(found(looks, "signIns")).toEqual([]);
  const all = seams(looks);
  expect(all).toContain(`write ${file}`);
  expect(all).toContain(removal);
  expect(all).not.toContain("store");
  expect(all.at(-1)).toBe("end");
  expect(looks.some((l) => l.seam === removal && l.names.includes(file))).toBe(true);
}
/** In a plain project: the details file was read in the clear as it was written and as it lay in the capture's folder at that removal. */
function expectClear(looks: Look[], file: string, removal: string): void {
  expect(clearWrites(looks)).toContain(`details: ${file}`);
  expect(clearAt(looks, removal)).toContain(`details: ${file}`);
  expect(found(looks, "signIns")).toEqual([]);
  expect(seams(looks)).not.toContain("store");
}

describe("FR-1206 (5): a link capture's own folder and an encrypted project", () => {
  it("S1. one link with its transcription into an ENCRYPTED, unlocked project: at every seam no file under the library's .tmp holds a marker, no file under the library holds content; the seams saw the recording, the picture, a caption, the info file, the stripped details and the transcript; the stored originals decrypt to the markers", async () => {
    const p = await project(GOV, true);
    const { looks, look } = recorder();
    // What was readable is said first, whatever became of the capture: a capture that fails over a clear file is a leak too.
    const out = await link().captureUrl(p.id, YT, linkOpts).catch((err: unknown) => err);
    await look("end");
    expect(found(looks, "inTmp")).toEqual([]);
    expect(found(looks, "inLibrary")).toEqual([]);
    expect(found(looks, "signIns")).toEqual([]);
    expect(out).toMatchObject({ status: "created" });
    expect(await leftInTmp()).toEqual([]);

    // The seams were met, and the files were there to be read.
    const all = seams(looks);
    expect(all).toContain("publish aoTest00001.mp4");
    expect(all).toContain("publish aoTest00001.info.json");
    expect(all.some((s) => /^publish aoTest00001\..+\.vtt$/u.test(s))).toBe(true);
    expect(all).toContain("publish transcript.vtt");
    expect(all).toContain("publish segments.json");
    expect(all).toContain("rm aoTest00001.info.json");
    expect(all).toContain("store");
    expect(all).toContain("rm the folder");
    expect(all.at(-1)).toBe("end");
    expect(saw(looks, /^store$/u, /^aoTest00001\.mp4$/u)).toBe(true);
    expect(saw(looks, /^store$/u, /^aoTest00001\.(jpg|jpeg|webp|png)$/u)).toBe(true);
    expect(saw(looks, /^store$/u, /^aoTest00001\..+\.vtt$/u)).toBe(true);
    expect(saw(looks, /^store$/u, /^snapshot\.platform-metadata\.json$/u)).toBe(true);
    expect(saw(looks, /^rm aoTest00001\.info\.json$/u, /^aoTest00001\.info\.json$/u)).toBe(true);
    expect(saw(looks, /^publish (transcript\.vtt|segments\.json)$/u, /^transcript\//u)).toBe(true);

    // The markers are the right ones: each class is in its own stored original, sealed.
    const stored = await storedOf(p.id, "aoTest00001", true);
    expect(stored.every((a) => a.encrypted)).toBe(true);
    const holding = (marks: readonly string[]) => stored.filter((a) => marks.some((m) => a.text.includes(m))).map((a) => a.kind).sort();
    expect(holding(MARKS.media)).toHaveLength(1);
    expect(holding(MARKS.thumbnail)).toHaveLength(1);
    expect(holding(MARKS.captions).length).toBeGreaterThan(0);
    expect(holding(MARKS.details)).toContain("platform-metadata");
    expect(all).toContain("write snapshot.platform-metadata.json");
    expect(holding(MARKS.transcript)).toEqual(["transcript", "transcript"]);
    expect(holding(MARKS.signIn)).toEqual([]);
  }, SLOW);

  it("S2. a one-item channel with comments into an ENCRYPTED, unlocked project: at every seam nothing readable; the seams saw the raw comment list and the stripped comments; the stored comments decrypt to the commenters' words", async () => {
    await oneItemProfile();
    const p = await project(COMMENTS_GOV, true);
    const { looks, look } = recorder();
    const out = await link().captureProfile(p.id, YT_PROFILE, profileOpts).catch((err: unknown) => err);
    await look("end");
    expect(found(looks, "inTmp")).toEqual([]);
    expect(found(looks, "inLibrary")).toEqual([]);
    expect(found(looks, "signIns")).toEqual([]);
    expect(out).toMatchObject({ created: 1 });
    expect(await leftInTmp()).toEqual([]);

    const all = seams(looks);
    expect(all).toContain(`publish ${YT_POST}.mp4`);
    expect(all).toContain(`publish ${YT_POST}.comments.json`);
    expect(all).toContain(`rm ${YT_POST}.comments.json`);
    expect(all).toContain("store");
    expect(all.at(-1)).toBe("end");
    // As the raw list is removed the stripped comments and the stripped details have just been written beside it.
    const atRemoval = new RegExp(`^rm ${YT_POST}\\.comments\\.json$`, "u");
    expect(saw(looks, atRemoval, new RegExp(`^${YT_POST}\\.comments\\.json$`, "u"))).toBe(true);
    expect(saw(looks, atRemoval, /^comments-0\.platform-comments\.json$/u)).toBe(true);
    expect(saw(looks, atRemoval, /^snapshot\.platform-metadata\.json$/u)).toBe(true);
    expect(saw(looks, /^store$/u, /^comments-0\.platform-comments\.json$/u)).toBe(true);
    // The two files the capture writes itself were given to the write seam.
    expect(all).toContain("write snapshot.platform-metadata.json");
    expect(all).toContain("write comments-0.platform-comments.json");

    const stored = await storedOf(p.id, YT_POST, true);
    expect(stored.every((a) => a.encrypted)).toBe(true);
    const comments = stored.filter((a) => a.kind === "platform-comments");
    expect(comments).toHaveLength(1);
    expect(comments[0]!.text).toContain("Lovely!");
    expect(comments[0]!.text).toContain("Where is this?");
    expect(stored.filter((a) => a.text.includes("fake profile video "))).toHaveLength(1);
    // The item's own words are the right marker: its stored details hold them.
    expect(stored.filter((a) => a.kind === "platform-metadata" && a.text.includes(ITEM_WORDS))).toHaveLength(1);
  }, SLOW);

  it("S3. the control: the same two runs into a PLAIN project find every marker class in the capture's own folder at one seam at least, and the sign-ins nowhere under the library", async () => {
    const plain = await project(COMMENTS_GOV, false);
    const one = recorder();
    expect(await link().captureUrl(plain.id, YT, linkOpts)).toMatchObject({ status: "created" });
    await one.look("end");
    expect(classesInCapture(one.looks)).toEqual(["media", "thumbnail", "captions", "details", "transcript"]);
    expect(found(one.looks, "signIns")).toEqual([]);
    // The same seams as in S1 were met.
    expect(seams(one.looks)).toEqual(expect.arrayContaining(["publish aoTest00001.mp4", "publish aoTest00001.info.json", "rm aoTest00001.info.json", "store", "publish transcript.vtt", "rm the folder", "end"]));

    await oneItemProfile();
    const two = recorder();
    expect(await link().captureProfile(plain.id, YT_PROFILE, profileOpts)).toMatchObject({ created: 1 });
    await two.look("end");
    expect(classesInCapture(two.looks)).toEqual(["media", "thumbnail", "details", "comments", "channel"]);
    // The write seam reads the stripped details and comments in the clear as they are written.
    const writes = two.looks.filter((l) => l.seam.startsWith("write ")).flatMap((l) => l.inTmp.map((f) => `${f.split(":")[0]}: ${basename(f)}`));
    expect(writes).toEqual(expect.arrayContaining(["details: snapshot.platform-metadata.json", "comments: comments-0.platform-comments.json"]));
    expect(found(two.looks, "signIns")).toEqual([]);
    // Each of the two files that hold comments is read in the clear: the raw list and the stripped one.
    const commentFiles = new Set(two.looks.flatMap((l) => l.inTmp.filter((f) => f.startsWith("comments: capture-")).map((f) => basename(f))));
    expect([...commentFiles].sort()).toEqual([`${YT_POST}.comments.json`, "comments-0.platform-comments.json"].sort());
    expect(seams(two.looks)).toEqual(expect.arrayContaining([`publish ${YT_POST}.comments.json`, `rm ${YT_POST}.comments.json`, "store", "end"]));
    expect(await leftInTmp()).toEqual([]);
  }, SLOW);

  it("S4. FR-1251 (3): a refresh of a saved link in an ENCRYPTED, unlocked project: the details written for the refresh are sealed as they are written and as they lie in the capture's folder; nothing readable at any seam; both stored details decrypt to the title", async () => {
    const p = await project(GOV, true);
    expect(await link().captureUrl(p.id, YT, { transcribe: false })).toMatchObject({ status: "created" });
    // From here on: the looks belong to the refresh alone.
    const { looks, look } = recorder();
    const out = await link().captureUrl(p.id, YT, { transcribe: false, refreshIfExists: true }).catch((err: unknown) => err);
    await look("end");
    expect(found(looks, "inTmp")).toEqual([]);
    expect(found(looks, "inLibrary")).toEqual([]);
    expect(found(looks, "signIns")).toEqual([]);
    expect(out).toMatchObject({ status: "refreshed" });
    expect(await leftInTmp()).toEqual([]);

    // The seams were met, and the file was there to be read: a refresh removes nothing itself, the folder goes at the end.
    const all = seams(looks);
    expect(all).toContain("write refresh.platform-metadata.json");
    expect(all).toContain("rm the folder");
    expect(all).not.toContain("store");
    expect(all.at(-1)).toBe("end");
    expect(saw(looks, /^rm the folder$/u, /^refresh\.platform-metadata\.json$/u)).toBe(true);

    // The marker is the right one: the details of the first save and of the refresh, both sealed, both hold the title.
    const stored = await storedOf(p.id, "aoTest00001", true);
    expect(stored.every((a) => a.encrypted)).toBe(true);
    const details = stored.filter((a) => a.kind === "platform-metadata");
    expect(details).toHaveLength(2);
    expect(details.every((a) => a.text.includes(TITLE))).toBe(true);
  }, SLOW);

  it("S5. FR-1251 (3): the rest of a post saved in part, in an ENCRYPTED, unlocked project: the details written for the rest are sealed as they are written and as they lie in the capture's folder until their removal; nothing readable at any seam; the five stored originals decrypt to the pictures and the post's names", async () => {
    const p = await project(GOV, true);
    await savedInPart(p.id);
    // From here on: the looks belong to the completion alone.
    const { looks, look } = recorder();
    const out = await link().captureUrl(p.id, IG, { transcribe: false }).catch((err: unknown) => err);
    await look("end");
    expect(found(looks, "inTmp")).toEqual([]);
    expect(found(looks, "inLibrary")).toEqual([]);
    expect(found(looks, "signIns")).toEqual([]);
    expect(out).toMatchObject({ status: "refreshed" });
    expect(await leftInTmp()).toEqual([]);

    // The seams were met, and the file was there to be read: it is removed, by its name, once it is stored.
    const all = seams(looks);
    expect(all).toContain("write rest.platform-metadata.json");
    expect(all).toContain("rm rest.platform-metadata.json");
    expect(all).toContain("rm the folder");
    expect(all).not.toContain("store");
    expect(all.at(-1)).toBe("end");
    expect(saw(looks, /^rm rest\.platform-metadata\.json$/u, /^rest\.platform-metadata\.json$/u)).toBe(true);

    // The markers are the right ones: three pictures and the details of both times, all sealed.
    const stored = await storedOf(p.id, IG_POST, true);
    expect(stored).toHaveLength(5);
    expect(stored.every((a) => a.encrypted)).toBe(true);
    expect(stored.filter((a) => a.text.includes("fake jpeg "))).toHaveLength(3);
    const details = stored.filter((a) => a.kind === "platform-metadata");
    expect(details).toHaveLength(2);
    for (const w of IG_WORDS) expect(details.every((a) => a.text.includes(w))).toBe(true);
  }, SLOW);

  it("S6. FR-1251 (3), the control: the same two runs into a PLAIN project read each of the two details files in the clear, as it is written and as it lies in the capture's own folder, and the sign-ins nowhere under the library", async () => {
    const plain = await project(GOV, false);
    expect(await link().captureUrl(plain.id, YT, { transcribe: false })).toMatchObject({ status: "created" });
    const one = recorder();
    expect(await link().captureUrl(plain.id, YT, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed" });
    await one.look("end");
    expect(clearWrites(one.looks)).toContain("details: refresh.platform-metadata.json");
    expect(clearAt(one.looks, "rm the folder")).toContain("details: refresh.platform-metadata.json");
    expect(found(one.looks, "signIns")).toEqual([]);
    expect(seams(one.looks)).not.toContain("store");

    await savedInPart(plain.id);
    const two = recorder();
    expect(await link().captureUrl(plain.id, IG, { transcribe: false })).toMatchObject({ status: "refreshed" });
    await two.look("end");
    expect(clearWrites(two.looks)).toContain("details: rest.platform-metadata.json");
    expect(clearAt(two.looks, "rm rest.platform-metadata.json")).toContain("details: rest.platform-metadata.json");
    // The pictures' marker is the right one too: the picture that came now lay in the capture's folder.
    expect(classesInCapture(two.looks)).toEqual(expect.arrayContaining(["media", "details"]));
    expect(found(two.looks, "signIns")).toEqual([]);
    expect(seams(two.looks)).not.toContain("store");
    // Each of the post's two names is in the stored details of both times: the markers are spelt as the details hold them.
    const details = (await storedOf(plain.id, IG_POST, false)).filter((a) => a.kind === "platform-metadata");
    expect(details).toHaveLength(2);
    for (const w of IG_WORDS) expect(details.every((a) => a.text.includes(w))).toBe(true);
    expect(await leftInTmp()).toEqual([]);
  }, SLOW);

  it("S7. FR-1251 (3): in an ENCRYPTED, unlocked project the details written for the rest are sealed too when the post is still in part at the second try, and when the rest is asked for as a refresh", async () => {
    const p = await project(GOV, true);
    await savedInPart(p.id);
    process.env.FAKE_TOOL_MODE = "missingmedia";
    const still = await watched(p.id, IG);
    delete process.env.FAKE_TOOL_MODE;
    expectSealed(still.looks, REST, `rm ${REST}`);
    expect(still.out).toMatchObject({ status: "incomplete" });

    const whole = await watched(p.id, IG, { refreshIfExists: true });
    expectSealed(whole.looks, REST, `rm ${REST}`);
    expect(whole.out).toMatchObject({ status: "refreshed" });
    expect(await leftInTmp()).toEqual([]);

    const stored = await storedOf(p.id, IG_POST, true);
    expect(stored.every((a) => a.encrypted)).toBe(true);
    expect(stored.filter((a) => a.text.includes("fake jpeg "))).toHaveLength(3);
    const details = stored.filter((a) => a.kind === "platform-metadata");
    expect(details.length).toBeGreaterThanOrEqual(2);
    for (const w of IG_WORDS) expect(details.every((a) => a.text.includes(w))).toBe(true);
  }, SLOW);

  it("S8. FR-1251 (3): in an ENCRYPTED, unlocked project the details of a post without a place are sealed too, written for the rest and written for a refresh", async () => {
    const p = await project(GOV, true);
    await twoInPart(p.id);
    const rest = await watched(p.id, IG_TWO);
    expectSealed(rest.looks, REST, `rm ${REST}`);
    expect(rest.out).toMatchObject({ status: "refreshed" });

    const again = await watched(p.id, IG_TWO, { refreshIfExists: true });
    expectSealed(again.looks, REFRESH, "rm the folder");
    expect(again.out).toMatchObject({ status: "refreshed" });
    expect(await leftInTmp()).toEqual([]);

    // The marker is the right one: the details of the three times, all sealed, hold it.
    const stored = await storedOf(p.id, IG_TWO_POST, true);
    expect(stored.every((a) => a.encrypted)).toBe(true);
    const details = stored.filter((a) => a.kind === "platform-metadata");
    expect(details).toHaveLength(3);
    expect(details.every((a) => a.text.includes(TWO_WORDS))).toBe(true);
  }, SLOW);

  it("S9. FR-1251 (3), the control of S7 and S8: the same four runs into a PLAIN project read each details file in the clear, as it is written and as it lies in the capture's own folder", async () => {
    const plain = await project(GOV, false);
    await savedInPart(plain.id);
    process.env.FAKE_TOOL_MODE = "missingmedia";
    const still = await watched(plain.id, IG);
    delete process.env.FAKE_TOOL_MODE;
    expect(still.out).toMatchObject({ status: "incomplete" });
    expectClear(still.looks, REST, `rm ${REST}`);
    const whole = await watched(plain.id, IG, { refreshIfExists: true });
    expect(whole.out).toMatchObject({ status: "refreshed" });
    expectClear(whole.looks, REST, `rm ${REST}`);

    await twoInPart(plain.id);
    const rest = await watched(plain.id, IG_TWO);
    expect(rest.out).toMatchObject({ status: "refreshed" });
    expectClear(rest.looks, REST, `rm ${REST}`);
    const again = await watched(plain.id, IG_TWO, { refreshIfExists: true });
    expect(again.out).toMatchObject({ status: "refreshed" });
    expectClear(again.looks, REFRESH, "rm the folder");
    expect(await leftInTmp()).toEqual([]);
  }, SLOW);
});
