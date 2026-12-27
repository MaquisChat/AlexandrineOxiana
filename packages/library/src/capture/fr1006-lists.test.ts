/**
 * The list of a channel or profile as the real yt-dlp gives it (FR-1006), with the stand-in tools; real-downloader.test.ts
 * runs the tool itself. What a list can prove, and what it cannot (R1168, ruling 4).
 */
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { SourceFile } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { createLibrary, type Library } from "../library.js";
import type { Repo } from "../repo/index.js";
import { decryptBytes } from "../repo/io.js";
import { openTestRepo } from "../repo/testing.js";
import { WorkerClient } from "../worker-client.js";
import { createLinkCapture, type LinkCapture } from "./link-capture.js";
import type { ProfileCaptureOptions } from "./profile-capture.js";
import { FAKE_TOOLS_DIR, startToolWorker, type ToolWorker } from "./testing.js";

/** Every file the library read through its one reader of a file that may be missing (FR-1161: which records a run opens). */
const reads = vi.hoisted(() => [] as string[]);
vi.mock("../repo/io.js", async (orig) => {
  const real = await orig<typeof import("../repo/io.js")>();
  return {
    ...real,
    readMaybe: (...a: Parameters<typeof real.readMaybe>) => {
      reads.push(a[0]);
      return real.readMaybe(...a);
    },
  };
});

const GOV = "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\ncaptureMethods: [downloader]\n";
/** Names of people never stand in a file name here (and so the project is encrypted). */
const CODED_GOV = `identifiability:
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
const CHANNEL = "https://www.youtube.com/@fakechannel";
const list = (id: string) => `https://www.youtube.com/playlist?list=${id}`;
const DAY = 86_400;

interface Item { id: string; caption: string; timestamp: number; listing?: "videos" | "shorts"; error?: string; dayOnly?: boolean; duration?: number }
/** Video n is one day younger than video n - 1; the newest stands first, as on YouTube. */
const video = (n: number, more: Partial<Item> = {}): Item => ({ id: `fakevid${String(n).padStart(4, "0")}`, caption: `Invented video ${n}`, timestamp: 1_767_312_000 + n * DAY, ...more });
const videos = (...ns: number[]) => ns.map((n) => video(n));
/** The place that a playlist keeps for a video that is gone. */
const gone = (n: number, word: "Deleted" | "Private") => video(n, { caption: `[${word} video]` });
const channel = (items: Item[], more: object = {}) => ({ platform: "youtube", handle: "fakechannel", displayName: "Fake Channel", bio: "Synthetic.", links: [], avatar: "https://yt.example/a.jpg?sqp=SECRET", followers: 10, following: 0, items, ...more });

/** A playlist of the same channel: a title of its own; name and handle are its maker's. */
const playlist = (id: string, title: string, items: Item[]) => channel(items, { playlist: id, title });

let tmp: string;
let lib: Library;
let handle: IndexHandle;
let repo: Repo;
let ring: KeyRing;
let worker: ToolWorker;
let capture: LinkCapture;
let project: string;
const savedEnv = { PATH: process.env.PATH, FAKE_TOOL_MODE: process.env.FAKE_TOOL_MODE, FAKE_PROFILE_FILE: process.env.FAKE_PROFILE_FILE };

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1006-"));
  ring = new KeyRing();
  const deps = { clock: () => new Date(), deviceId: "dev-A", hostname: "host-A", pid: process.pid, isPidAlive: () => true, appConfigDir: join(tmp, "config"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {} };
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps);
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", tz: "UTC", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedEnv.PATH ?? ""}`;
  delete process.env.FAKE_TOOL_MODE;
  process.env.FAKE_PROFILE_FILE = join(tmp, "profile.json");
  worker = await startToolWorker();
  capture = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 }), index: handle, sleep: async () => {} });
  project = (await repo.createProject({ name: "P", governanceYaml: GOV, encryption: { enabled: false } })).project.id;
});
afterEach(async () => {
  await worker.close();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    // A list carries signed addresses, request headers and this computer's paths: none may reach the library.
    for (const f of await files(lib.root)) {
      const text = (await readFile(f)).toString("latin1");
      for (const word of ["SECRET", "SIGNED", "FAKECOOKIE", "Referer", "requested_entries", "__files_to_move", lib.root]) expect([f.slice(lib.root.length), word, text.includes(word)]).toEqual([f.slice(lib.root.length), word, false]);
    }
  } finally {
    handle.close();
    await lib.close();
    await rm(tmp, { recursive: true, force: true });
  }
});

async function files(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) out.push(...(e.isDirectory() ? await files(join(dir, e.name)) : [join(dir, e.name)]));
  return out;
}

const site = (...profiles: object[]) => writeFile(process.env.FAKE_PROFILE_FILE!, JSON.stringify(profiles.length === 1 ? profiles[0] : profiles)); // the picture tool's stand-in reads one profile
async function run(url = CHANNEL, opts: Partial<ProfileCaptureOptions> = {}) {
  const { status, created, failed, newlyUnavailable, reappeared, listComplete, ...rest } = await capture.captureProfile(project, url, { transcribe: false, ...opts });
  return { said: { status, created, failed, newlyUnavailable, reappeared, listComplete }, ...rest };
}
const done = { status: "completed", created: 0, failed: 0, newlyUnavailable: 0, reappeared: 0, listComplete: true };
const sources = (): Promise<SourceFile[]> => Promise.all(repo.listSourceIds(project).map((id) => repo.getSource(project, id)));
/** The posts that are marked as no longer at their source. */
const marked = async () => (await sources()).filter((sf) => sf.source.availability.status === "unavailable-on-platform").map((sf) => sf.source.identifiers.platformPostId).sort();
/** The newest dated copy of the profile, or the newest report. */
async function newest(folder: string, kind: "snapshots" | "reports"): Promise<string> {
  const dir = join(lib.root, repo.getProject(project).folder, "profiles", folder, kind);
  const all = await Promise.all((await readdir(dir)).map(async (n) => ({ path: join(dir, n), at: (await stat(join(dir, n))).mtimeMs })));
  const { path } = all.sort((a, b) => b.at - a.at)[0]!;
  const raw = await readFile(path);
  return (path.endsWith(".enc") ? await decryptBytes((id) => ring.get(id), raw) : raw).toString("utf8");
}

describe("what a list proves (R1168, ruling 4)", { timeout: 60_000 }, () => {
  it("a video missing from the middle of the list is marked; one that may lie beyond its end is left as it is, and the run says the list was not whole", async () => {
    await site(channel(videos(5, 4, 3, 2, 1)));
    expect((await run()).said).toEqual({ ...done, created: 5 });
    await site(channel(videos(5, 4, 2, 1)));
    expect((await run()).said).toEqual({ ...done, newlyUnavailable: 1 });
    expect(await marked()).toEqual([video(3).id]);
    // Back again; now the oldest two are missing: YouTube may have stopped there without a word.
    await site(channel(videos(5, 4, 3)));
    expect((await run()).said).toEqual({ ...done, reappeared: 1, listComplete: false });
    expect(await marked()).toEqual([]);
    expect(await newest("youtube-fakechannel", "reports")).toContain("The profile was not listed completely (cut short, or limited by date, type or number), so no post was marked as no longer available.");
    // One in the middle and the oldest at once: the one is marked, and the report does not deny it.
    await site(channel(videos(5, 3, 2)));
    expect((await run()).said).toEqual({ ...done, newlyUnavailable: 1 });
    expect(await marked()).toEqual([video(4).id]);
    expect(await newest("youtube-fakechannel", "reports")).toContain("The whole profile was listed, so posts missing from it were checked.");
  });

  it("the number of posts that yt-dlp counted is not kept as the profile's", async () => {
    await site(channel(videos(5, 4, 3, 2, 1), { cutAfter: 2 }));
    process.env.FAKE_TOOL_MODE = "enumbroken";
    expect((await run()).said).toEqual({ ...done, created: 2, listComplete: false });
    expect(JSON.parse(await newest("youtube-fakechannel", "snapshots"))).not.toHaveProperty("posts");
    delete process.env.FAKE_TOOL_MODE;
    expect((await run()).said).toEqual({ ...done, created: 3 });
    expect(JSON.parse(await newest("youtube-fakechannel", "snapshots"))).not.toHaveProperty("posts");
  });

  it("a list that ends on a rough date: a known post that may be older than its last one is left", async () => {
    // Shown as "2 weeks ago", the last video can be of any day of that week; its own date is not known, because it was never saved.
    const ago = (n: number, days: number, more: object = {}) => ({ ...video(n), timestamp: Date.now() / 1000 - days * DAY, ...more });
    const last = ago(1, 14.5, { error: "private" });
    await site(channel([ago(4, 2), ago(3, 5), ago(2, 13), last]));
    expect((await run()).said).toEqual({ ...done, created: 3, failed: 1 });
    await site(channel([ago(4, 2), ago(3, 5), last]));
    expect((await run()).said).toEqual({ ...done, failed: 1, listComplete: false });
    expect(await marked()).toEqual([]);
    await site(channel([ago(4, 2), ago(2, 13), last]));
    expect((await run()).said).toEqual({ ...done, failed: 1, newlyUnavailable: 1 });
    expect(await marked()).toEqual([video(3).id]);
  });

  it("a post saved with a day and no time: a day of room counts before it is marked", async () => {
    await site(channel([video(4), { ...video(3), dayOnly: true }, video(2), video(1)]));
    expect((await run()).said).toEqual({ ...done, created: 4 });
    await site(channel([video(4), video(2)]));
    expect((await run()).said).toEqual({ ...done, listComplete: false }); // one day younger than the last one: not surely
    expect(await marked()).toEqual([]);
    await site(channel([video(4), video(1)]));
    expect((await run()).said).toEqual({ ...done, newlyUnavailable: 2 });
    expect(await marked()).toEqual([video(2).id, video(3).id]);
  });

  it("a list that ends on a post with a day and no time: a post up to a day younger than that day may lie beyond the end", async () => {
    // The start of the last post's day is known, not its hour, and the day may be one of another time zone.
    const last = video(1, { dayOnly: true });
    const near = video(2, { timestamp: last.timestamp + 1.5 * DAY });
    const far = video(3, { timestamp: last.timestamp + 2.5 * DAY });
    await site(channel([video(5), far, near, last]));
    expect((await run()).said).toEqual({ ...done, created: 4 });
    await site(channel([video(5), far, last]));
    expect((await run()).said).toEqual({ ...done, listComplete: false });
    expect(await marked()).toEqual([]);
    await site(channel([video(5), last]));
    expect((await run()).said).toEqual({ ...done, newlyUnavailable: 1 });
    expect(await marked()).toEqual([far.id]);
  });

  it("an Instagram list that ends early: several images of one post are one post, so the list is not whole and the missing post is not marked", async () => {
    const shot = (n: number, count = 1) => ({ id: `CfAkEpRoF0${n}`, caption: `Photo ${n}`, timestamp: 1_767_312_000 + n * DAY, count });
    const photographer = (...items: object[]) => ({ platform: "instagram", handle: "fake_photographer", displayName: "Fake Photographer", bio: "", links: [], avatar: "https://p16.example/a.jpg", followers: 1, following: 1, items, mediaCount: 3 });
    const url = "https://www.instagram.com/fake_photographer/";
    await site(photographer(shot(3), shot(2, 2), shot(1)));
    expect((await run(url)).said).toEqual({ ...done, created: 3 });
    await site(photographer(shot(3), shot(2, 2))); // three files of two posts; Instagram says three posts
    expect((await run(url)).said).toEqual({ ...done, listComplete: false });
    expect(await marked()).toEqual([]);
  });
});

describe("a playlist is captured as itself, not as its maker's channel", { timeout: 60_000 }, () => {
  const A = playlist("PLfakeCooking01", "Cooking", videos(1, 2));
  const B = playlist("PLfakeWalks0001", "Walks", videos(4, 3));
  const profiles = async () => (await sources()).filter((sf) => sf.source.caseAttributes.genre === "profile");

  it("two playlists beside their maker's channel: each keeps its own title, folder and source, and none makes another's videos look removed", async () => {
    await site(A, B, channel(videos(5, 4, 3, 2, 1)));
    const runs = [];
    for (const url of [list("PLfakeCooking01"), list("PLfakeWalks0001"), CHANNEL, list("PLfakeCooking01"), CHANNEL]) runs.push((await run(url)).said);
    expect(runs).toEqual([{ ...done, created: 2 }, { ...done, created: 2 }, { ...done, created: 1 }, done, done]);
    const maker = { literal: "Fake Channel", role: "channel", handle: "@fakechannel" };
    expect((await profiles()).map((sf) => [sf.source.title.variants[0]!.value, sf.source.creators, sf.source.identifiers.url]).sort()).toEqual([
      ["Cooking", [maker], list("PLfakeCooking01")],
      ["Fake Channel", [maker], CHANNEL],
      ["Walks", [maker], list("PLfakeWalks0001")],
    ]);
    const { folder } = repo.getProject(project);
    expect((await readdir(join(lib.root, folder, "profiles"))).sort()).toEqual(["youtube-fakechannel", "youtube-plfakecooking01", "youtube-plfakewalks0001"]);
    expect((await repo.listCollectionsAndTags(project)).collections.map((c) => c.name).sort()).toEqual(["Profile: @fakechannel", "Profile: Cooking", "Profile: Walks"]);
    // Its dated copy says whose playlist it is, and does not give the maker's handle as its own.
    const copy = JSON.parse(await newest("youtube-plfakecooking01", "snapshots")) as object;
    expect(copy).toMatchObject({ displayName: "Cooking", owner: { name: "Fake Channel", handle: "@fakechannel" } });
    expect(copy).not.toHaveProperty("handle");
    expect(await marked()).toEqual([]);
  });

  it("a video taken out of a playlist is left as it is; one whose place says deleted or private is marked, its title kept, and unmarked when it is back", async () => {
    const url = list("PLfakeCooking01");
    await site(playlist("PLfakeCooking01", "Cooking", videos(1, 2, 3, 4)));
    expect((await run(url)).said).toEqual({ ...done, created: 4 });
    await site(playlist("PLfakeCooking01", "Cooking", [gone(1, "Deleted"), gone(2, "Private"), video(3)]));
    expect(await run(url)).toMatchObject({ said: { ...done, newlyUnavailable: 2 }, edited: 0 });
    expect(await marked()).toEqual([video(1).id, video(2).id]);
    await site(playlist("PLfakeCooking01", "Cooking", [gone(1, "Deleted"), video(2), video(3)]));
    expect((await run(url)).said).toEqual({ ...done, reappeared: 1 });
    expect(await marked()).toEqual([video(1).id]);
    // All of it exchanged by its maker: nothing is taken for removed.
    await site(playlist("PLfakeCooking01", "Cooking", videos(7, 8)));
    expect((await run(url)).said).toEqual({ ...done, created: 2 });
    expect(await marked()).toEqual([video(1).id]);
  });

  it("a video that stands in it twice does not make the list look cut short", async () => {
    const url = list("PLfakeCooking01");
    await site(playlist("PLfakeCooking01", "Cooking", videos(1, 2, 1)), channel(videos(3, 2, 1))); // YouTube says three
    expect(await capture.listProfile(project, url, { transcribe: false })).toMatchObject({ status: "listed", listComplete: true, entries: [{ id: video(1).id }, { id: video(2).id }] });
    expect((await run(url)).said).toEqual({ ...done, created: 2 });
    await site(playlist("PLfakeCooking01", "Cooking", [video(1), gone(2, "Private"), video(1)]), channel(videos(3, 2, 1)));
    expect((await run(url)).said).toEqual({ ...done, newlyUnavailable: 1 });
    expect(await marked()).toEqual([video(2).id]);
    // A Resume tells of every video it was asked for: the one that no longer stands there is tried by its own address.
    const r = await run(url, { onlyIds: [video(3).id, video(1).id] });
    expect([r.said.created, r.duplicates, r.items.length]).toEqual([1, 1, 2]);
    // Repeats do not hide a real cut: YouTube says four, three places came.
    await site({ ...playlist("PLfakeCooking01", "Cooking", videos(1, 2, 1)), count: 4 });
    expect(await capture.listProfile(project, url, { transcribe: false })).toMatchObject({ listComplete: false });
  });

  it("an entry without an id is no place: the list counts as cut short", async () => {
    const url = list("PLfakeCooking01");
    await site(playlist("PLfakeCooking01", "Cooking", [video(1), video(2), video(3, { id: "" })])); // YouTube says three
    expect(await capture.listProfile(project, url, { transcribe: false })).toMatchObject({ status: "listed", listComplete: false, entries: [{ id: video(1).id }, { id: video(2).id }] });
  });

  it("a video that its maker named [Private video] is there as long as it has a length", async () => {
    const url = list("PLfakeCooking01");
    await site(playlist("PLfakeCooking01", "Cooking", [video(1), video(2, { caption: "[Private video]", duration: 42 })]));
    expect((await run(url)).said).toEqual({ ...done, created: 2 });
    expect((await run(url)).said).toEqual(done);
    expect(await marked()).toEqual([]);
  });

  it("with codes in place of names, a playlist keeps its folder, its collection and its record when its maker takes another handle, or is not named, or is named only later", async () => {
    project = (await repo.createProject({ name: "Coded", governanceYaml: CODED_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    const folders = async () => (await readdir(join(lib.root, repo.getProject(project).folder, "profiles"))).sort();
    const collections = async () => (await repo.listCollectionsAndTags(project)).collections.map((c) => c.name).sort();
    const url = list("PLfakeCooking01");
    await site(A);
    const first = await run(url);
    expect(first.said).toEqual({ ...done, created: 2 });
    const own = `youtube-P-001-${first.profileSourceId!}`;
    // The maker's new handle has no code; and a video is gone since.
    await site({ ...playlist("PLfakeCooking01", "Cooking", [gone(1, "Private"), video(2)]), handle: "newname" });
    const second = await run(url);
    expect([second.said, second.duplicates]).toEqual([{ ...done, newlyUnavailable: 1 }, 0]);
    expect(await marked()).toEqual([video(1).id]);
    await site({ ...A, makerless: true });
    const third = await run(url);
    expect([third.said, third.duplicates]).toEqual([{ ...done, reappeared: 1 }, 0]);
    expect([await folders(), await collections()]).toEqual([[own], ["Profile: P-001"]]);

    // The other way round: no maker at first, then one with a code.
    const walks = list("PLfakeWalks0001");
    await site({ ...B, makerless: true }, A);
    const nameless = await run(walks);
    expect(nameless.said).toEqual({ ...done, created: 2 });
    await site(B, A);
    const named = await run(walks);
    expect([named.said, named.duplicates]).toEqual([done, 0]);
    expect([await folders(), await collections()]).toEqual([[own, `youtube-${nameless.profileSourceId!}`].sort(), ["Profile: P-001", `Profile: ${nameless.profileSourceId!}`].sort()]);
  });

  it("with codes in place of names, a playlist whose maker takes a handle that is another participant's keeps its own maker's code, in its report too", async () => {
    project = (await repo.createProject({ name: "Coded", governanceYaml: CODED_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    const other = { handle: "othermaker", displayName: "Other Maker" };
    await site(A, { ...B, ...other });
    const first = await run(list("PLfakeCooking01"));
    const second = await run(list("PLfakeWalks0001"));
    const own = `youtube-P-001-${first.profileSourceId!}`;
    const others = `youtube-P-002-${second.profileSourceId!}`;
    expect(await newest(others, "reports")).toContain("P-002");
    await site({ ...A, ...other }, { ...B, ...other });
    const again = await run(list("PLfakeCooking01"));
    expect([again.said, again.duplicates, again.profileSourceId]).toEqual([done, 0, first.profileSourceId]);
    expect((await readdir(join(lib.root, repo.getProject(project).folder, "profiles"))).sort()).toEqual([own, others]);
    expect(await readdir(join(lib.root, repo.getProject(project).folder, "profiles", own, "reports"))).toHaveLength(2);
    const report = await newest(own, "reports");
    expect(report).toContain("P-001");
    expect(report).not.toContain("P-002");
  });

  it("with codes in place of names, a playlist whose source is there but no folder of profiles yet (its first run was stopped in between) is captured into its own folder", async () => {
    project = (await repo.createProject({ name: "Coded", governanceYaml: CODED_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    const url = list("PLfakeCooking01");
    await site(A);
    const first = await run(url);
    expect(first.said).toEqual({ ...done, created: 2 });
    const dir = join(lib.root, repo.getProject(project).folder, "profiles");
    await rm(dir, { recursive: true });
    const again = await run(url);
    expect([again.said, again.duplicates, again.profileSourceId]).toEqual([done, 2, first.profileSourceId]);
    expect(await readdir(dir)).toEqual([`youtube-P-001-${first.profileSourceId!}`]);
  });

  it("with codes in place of names, no name of a file, a folder or a collection holds the maker's name or the playlist's id; its title names only its own source, as a video's does", async () => {
    project = (await repo.createProject({ name: "Coded", governanceYaml: CODED_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id;
    await site(A, B, channel(videos(5, 4, 3, 2, 1)));
    const runs = [];
    for (const url of [list("PLfakeCooking01"), list("PLfakeWalks0001"), CHANNEL, list("PLfakeCooking01")]) runs.push((await run(url)).said.created);
    expect(runs).toEqual([2, 2, 1, 0]);
    const { folder } = repo.getProject(project);
    const byUrl = new Map((await profiles()).map((sf) => [sf.source.identifiers.url, sf.source.id]));
    expect((await readdir(join(lib.root, folder, "profiles"))).sort()).toEqual(["youtube-P-001", ...[list("PLfakeCooking01"), list("PLfakeWalks0001")].map((u) => `youtube-P-001-${byUrl.get(u)!}`).sort()]);
    expect([...new Set((await repo.listCollectionsAndTags(project)).collections.map((c) => c.name))]).toEqual(["Profile: P-001"]);
    const names = (await files(join(lib.root, folder))).map((f) => f.slice(lib.root.length)).join("\n");
    expect(names).not.toMatch(/fakechannel|fake.channel|PLfake/i);
    expect(names.split("\n").filter((n) => /cooking|walks/i.test(n) && !n.startsWith(`/${folder}/Sources/`))).toEqual([]);
  });
});

describe("the names of collections, and folders that are there already", { timeout: 60_000 }, () => {
  const collections = async () => (await repo.listCollectionsAndTags(project)).collections.map((c) => c.name).sort();
  const coded = async () => (project = (await repo.createProject({ name: "Coded", governanceYaml: CODED_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id);

  it("the playlist's title; with codes the maker's code for all three; with codes and no maker known the source's id, and never the word playlist", async () => {
    const list1 = playlist("PLfakeCooking01", "Cooking", videos(1, 2));
    const nameless = { ...playlist("PLfakeNobody001", "Nobody's", videos(6)), makerless: true };
    await site(list1, nameless, channel(videos(2, 1)));
    for (const url of [list("PLfakeCooking01"), CHANNEL, list("PLfakeNobody001")]) expect((await run(url)).said.status).toBe("completed");
    expect(await collections()).toEqual(["Profile: @fakechannel", "Profile: Cooking", "Profile: Nobody's"]);
    await coded();
    const ids: string[] = [];
    for (const url of [list("PLfakeCooking01"), CHANNEL, list("PLfakeNobody001"), list("PLfakeNobody001")]) ids.push((await run(url)).profileSourceId!);
    expect(ids[3]).toBe(ids[2]);
    expect(await collections()).toEqual(["Profile: P-001", "Profile: P-001", `Profile: ${ids[2]!}`].sort());
    const folders = await readdir(join(lib.root, repo.getProject(project).folder, "profiles"));
    expect(folders.sort()).toEqual(["youtube-P-001", `youtube-P-001-${ids[0]!}`, `youtube-${ids[2]!}`].sort());
    expect([...(await collections()), ...folders].join()).not.toMatch(/playlist/i);
  });

  it.each([false, true])("a folder that an older build wrote for a playlist under its maker's name (codes: %s): the channel gets a source of its own, the playlist finds its own again, no post is lost", async (withCodes) => {
    if (withCodes) await coded();
    const url = list("PLfakeCooking01");
    // As that build did it: the maker's name everywhere, the playlist's address, and no post, because every list was empty.
    const sf = await repo.createSource(
      project,
      {
        projectIds: [project], type: "social-post", title: { variants: [{ lang: "und", kind: "original", value: "Fake Channel" }] },
        creators: [{ literal: "Fake Channel", role: "channel", handle: "@fakechannel" }], identifiers: { platform: "youtube", url },
        caseAttributes: { genre: "profile" }, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
      },
      [],
      { provenance: { captureMethod: "downloader", capturedAt: "2026-12-01T10:00:00.000Z", originalUrl: url, tool: { name: "yt-dlp", version: "2026.11.23" }, fileHashes: {}, legal: { status: "unknown", basis: "public task" }, identifiable: withCodes } },
    );
    const old = sf.source.id;
    const code = withCodes ? "P-001" : undefined;
    const collection = await repo.createCollection(project, `Profile: ${code ?? "@fakechannel"}`);
    await repo.setMembership(project, old, { collectionIds: [collection.id] });
    const folder = `${repo.getProject(project).folder}/profiles/youtube-${code ?? "fakechannel"}`;
    const record = { platform: "youtube", handle: "@fakechannel", profileSourceId: old, collectionId: collection.id, firstCapturedAt: "2026-12-01T10:00:00.000Z", lastCapturedAt: "2026-12-01T10:00:00.000Z", knownPostIds: [], knownPosts: {} };
    await repo.mutate(project, { action: "store", store: { identifiable: withCodes, hasLocation: false, legalBasis: "public task" } }, async (tx) => {
      await tx.mkdir(folder);
      await tx.writeFile(`${folder}/profile.json${tx.encrypted ? ".enc" : ""}`, JSON.stringify(record), { encrypt: tx.encrypted });
    }, { op: "test.old-record" });

    await site(playlist("PLfakeCooking01", "Cooking", videos(1, 2)), channel(videos(5, 4, 3, 2, 1)));
    const own = await run(CHANNEL);
    expect(own.said).toEqual({ ...done, created: 5 });
    expect(own.profileSourceId).not.toBe(old);
    // Its maker has another handle by now, which has no code: the code is the one of the maker that its own source names.
    await site({ ...playlist("PLfakeCooking01", "Cooking", videos(1, 2)), handle: "newname" }, channel(videos(5, 4, 3, 2, 1)));
    const again = await run(url);
    expect([again.said, again.duplicates, again.profileSourceId]).toEqual([done, 2, old]);
    if (withCodes) {
      expect((await readdir(join(lib.root, repo.getProject(project).folder, "profiles"))).sort()).toEqual(["youtube-P-001", `youtube-P-001-${old}`]);
      expect([...new Set(await collections())]).toEqual(["Profile: P-001"]);
    }
    // From here on nothing is new to either, and neither takes the other's posts for removed.
    for (const [address, id] of [[CHANNEL, own.profileSourceId], [url, old]] as const) {
      const r = await run(address);
      expect([r.said, r.duplicates, r.profileSourceId]).toEqual([done, 0, id]);
    }
    expect(await marked()).toEqual([]);
    expect((await repo.getSource(project, old)).source.title.variants[0]!.value).toBe("Fake Channel"); // nothing is renamed
  });

  it("two addresses of one channel share the record", async () => {
    await site(channel(videos(3, 2, 1)));
    const first = await run();
    expect(first.said).toEqual({ ...done, created: 3 });
    const second = await run("https://www.youtube.com/channel/UCfakeProfile0000000001");
    expect([second.said, second.duplicates, second.profileSourceId]).toEqual([done, 0, first.profileSourceId]);
    expect(await collections()).toEqual(["Profile: @fakechannel"]);
  });
});

describe("a channel saved by its lasting address keeps its folder when its handle changes (FR-1161)", { timeout: 60_000 }, () => {
  const BY_ID = "https://www.youtube.com/channel/UCfakeProfile0000000001";
  const collections = async () => (await repo.listCollectionsAndTags(project)).collections.map((c) => c.name).sort();
  const coded = async () => (project = (await repo.createProject({ name: "Coded", governanceYaml: CODED_GOV, encryption: { enabled: true, passphrase: "pw" } })).project.id);
  const dir = () => join(lib.root, repo.getProject(project).folder, "profiles");
  const folders = async () => (await readdir(dir())).sort();
  const inside = async (folder: string, kind: "snapshots" | "reports") => (await readdir(join(dir(), folder, kind))).length;
  /** The folder's record, as it lies there (sealed in an encrypted project). */
  const recordOf = async (folder: string) => {
    const name = (await readdir(join(dir(), folder))).find((n) => n.startsWith("profile.json"))!;
    const raw = await readFile(join(dir(), folder, name));
    return JSON.parse((name.endsWith(".enc") ? await decryptBytes((id) => ring.get(id), raw) : raw).toString("utf8")) as { handle: string; profileSourceId: string; collectionId: string; lastCapturedAt: string; knownPosts: Record<string, unknown> };
  };
  const renamed = { handle: "newname" };

  it("without codes: the next run goes into the first folder, the first collection and the first record", async () => {
    await site(channel(videos(3, 2, 1)));
    const first = await run(BY_ID);
    expect(first.said).toEqual({ ...done, created: 3 });
    const title = (await repo.getSource(project, first.profileSourceId!)).source.title;
    await site(channel(videos(4, 3, 2, 1), renamed));
    const second = await run(BY_ID);
    expect([second.said, second.duplicates, second.profileSourceId]).toEqual([{ ...done, created: 1 }, 0, first.profileSourceId]);
    expect([await folders(), await collections()]).toEqual([["youtube-fakechannel"], ["Profile: @fakechannel"]]);
    const record = await recordOf("youtube-fakechannel");
    expect([Object.keys(record.knownPosts).sort(), record.profileSourceId, record.handle]).toEqual([videos(1, 2, 3, 4).map((v) => v.id), first.profileSourceId, "@newname"]);
    expect([await inside("youtube-fakechannel", "snapshots"), await inside("youtube-fakechannel", "reports")]).toEqual([2, 2]);
    expect((await repo.getSource(project, first.profileSourceId!)).source.title).toEqual(title); // nothing is renamed
  });

  it("without codes: a known video that the list no longer has is marked as gone, as in any run", async () => {
    await site(channel(videos(3, 2, 1)));
    expect((await run(BY_ID)).said).toEqual({ ...done, created: 3 });
    await site(channel(videos(4, 3, 1), renamed));
    expect((await run(BY_ID)).said).toEqual({ ...done, created: 1, newlyUnavailable: 1 });
    expect(await marked()).toEqual([video(2).id]);
  });

  it("with codes in place of names: the channel keeps its code, its folder, its collection and its record, and the run does not end for want of a code", async () => {
    await coded();
    await site(channel(videos(3, 2, 1)));
    const first = await run(BY_ID);
    expect(first.said).toEqual({ ...done, created: 3 });
    await site(channel(videos(4, 3, 2, 1), renamed));
    const second = await run(BY_ID);
    expect([second.said, second.duplicates, second.profileSourceId]).toEqual([{ ...done, created: 1 }, 0, first.profileSourceId]);
    expect([await folders(), await collections()]).toEqual([["youtube-P-001"], ["Profile: P-001"]]);
    const record = await recordOf("youtube-P-001");
    expect([Object.keys(record.knownPosts).sort(), record.profileSourceId]).toEqual([videos(1, 2, 3, 4).map((v) => v.id), first.profileSourceId]);
    expect(await inside("youtube-P-001", "reports")).toBe(2);
    const report = await newest("youtube-P-001", "reports");
    expect(report).toContain("P-001");
    expect(report).not.toMatch(/P-00[2-9]|newname|fakechannel/);
  });

  it.each([false, true])("the new handle is one that another channel of the project has (codes: %s): each channel keeps its own source, folder and collection, and no post of either is taken for gone", async (withCodes) => {
    if (withCodes) await coded();
    const [own, others] = withCodes ? ["youtube-P-001", "youtube-P-002"] : ["youtube-fakechannel", "youtube-othermaker"];
    const other = { handle: "othermaker", displayName: "Other Maker" };
    await site(channel(videos(3, 2, 1))); // the stand-in answers the lasting address with any channel: one at a time
    const first = await run(BY_ID);
    expect(first.said).toEqual({ ...done, created: 3 });
    await site(channel(videos(13, 12, 11), other));
    const second = await run("https://www.youtube.com/@othermaker");
    expect(second.said).toEqual({ ...done, created: 3 });
    expect(second.profileSourceId).not.toBe(first.profileSourceId);
    const before = [await inside(others, "snapshots"), await inside(others, "reports"), await recordOf(others)];
    await site(channel(videos(3, 2, 1), { handle: "othermaker" }));
    const again = await run(BY_ID);
    expect([again.said, again.duplicates, again.profileSourceId]).toEqual([done, 0, first.profileSourceId]);
    expect(await folders()).toEqual([own, others]);
    expect(await collections()).toEqual(withCodes ? ["Profile: P-001", "Profile: P-002"] : ["Profile: @fakechannel", "Profile: @othermaker"]);
    expect([await inside(others, "snapshots"), await inside(others, "reports"), await recordOf(others)]).toEqual(before);
    expect([await inside(own, "snapshots"), await inside(own, "reports")]).toEqual([2, 2]);
    expect(await marked()).toEqual([]);
  });

  it("with codes, the creator of the channel's own source was changed by hand and has no code: the code of today's handle is still found, as before FR-1161", async () => {
    await coded();
    await site(channel(videos(3, 2, 1)));
    const first = await run(BY_ID);
    expect(first.said).toEqual({ ...done, created: 3 });
    await repo.updateSource(project, first.profileSourceId!, { creators: [{ literal: "Fake Channel Official", role: "channel", handle: "@fakechannelofficial" }] } as never);
    await site(channel(videos(4, 3, 2, 1)));
    const second = await run(BY_ID);
    expect([second.said, second.duplicates, second.profileSourceId]).toEqual([{ ...done, created: 1 }, 0, first.profileSourceId]);
    expect([await folders(), await collections()]).toEqual([["youtube-P-001"], ["Profile: P-001"]]);
    expect(Object.keys((await recordOf("youtube-P-001")).knownPosts).sort()).toEqual(videos(1, 2, 3, 4).map((v) => v.id));
  });

  it("an address with a handle, and a playlist without codes, are not looked up by address when their record is found, and open no other folder's record", async () => {
    await site(channel(videos(13, 12, 11), { handle: "othermaker", displayName: "Other Maker" }));
    expect((await run("https://www.youtube.com/@othermaker")).said).toEqual({ ...done, created: 3 });
    const others = repo.listSourceIds(project);
    await site(channel(videos(3, 2, 1)), playlist("PLfakeCooking01", "Cooking", videos(1, 2)));
    for (const url of [CHANNEL, list("PLfakeCooking01")]) expect((await run(url)).said.status).toBe("completed");
    const got = vi.spyOn(repo, "getSource");
    try {
      for (const url of [CHANNEL, list("PLfakeCooking01")]) {
        got.mockClear();
        reads.length = 0;
        expect((await run(url)).said).toEqual(done);
        expect(got.mock.calls.length).toBeGreaterThan(0); // the seam sees the run's reads
        expect(got.mock.calls.map((a) => a[1]).filter((id) => others.includes(id))).toEqual([]);
        expect(reads.filter((p) => /youtube-othermaker[\\/]profile\.json/.test(p))).toEqual([]);
      }
    } finally {
      got.mockRestore();
    }
  });

  it("with codes, a run by the lasting address opens no other profile's record, not even when its own folder has no record", async () => {
    await coded();
    await site(channel(videos(13, 12, 11), { handle: "othermaker", displayName: "Other Maker" }));
    expect((await run("https://www.youtube.com/@othermaker")).said).toEqual({ ...done, created: 3 });
    expect(await folders()).toEqual(["youtube-P-001"]);
    await site(channel(videos(3, 2, 1)));
    const theirs = () => reads.filter((p) => /youtube-P-001[\\/]profile\.json/.test(p));
    reads.length = 0;
    const first = await run(BY_ID);
    expect(first.said).toEqual({ ...done, created: 3 });
    expect([await folders(), theirs()]).toEqual([["youtube-P-001", "youtube-P-002"], []]);
    // The channel's source is there, its folder is not: the folder is named by the code again, never searched for.
    await rm(join(dir(), "youtube-P-002"), { recursive: true });
    reads.length = 0;
    const second = await run(BY_ID);
    expect([second.said.status, second.profileSourceId]).toEqual(["completed", first.profileSourceId]);
    expect([await folders(), theirs()]).toEqual([["youtube-P-001", "youtube-P-002"], []]);
  });

  /** A second folder whose record names the same source, as a library doubled by this fault has it. */
  const double = async (folder: string, from: string, lastCapturedAt: string) => {
    const record = { ...(await recordOf(from)), lastCapturedAt };
    const rel = `${repo.getProject(project).folder}/profiles/${folder}`;
    await repo.mutate(project, { action: "store", store: { identifiable: false, hasLocation: false, legalBasis: "public task" } }, async (tx) => {
      await tx.mkdir(rel);
      await tx.writeFile(`${rel}/profile.json`, JSON.stringify(record));
    }, { op: "test.doubled-record" });
  };

  it("without codes, several folders that name the channel (a library already doubled): the one captured last is used, on a tie the first by name, and none is joined or deleted", async () => {
    await site(channel(videos(3, 2, 1)));
    const first = await run(BY_ID);
    await double("youtube-middlename", "youtube-fakechannel", "2999-01-01T00:00:00.000Z");
    await double("youtube-aaa", "youtube-fakechannel", "2000-01-01T00:00:00.000Z");
    await site(channel(videos(4, 3, 2, 1), renamed));
    const second = await run(BY_ID);
    expect([second.said, second.profileSourceId]).toEqual([{ ...done, created: 1 }, first.profileSourceId]);
    expect(await folders()).toEqual(["youtube-aaa", "youtube-fakechannel", "youtube-middlename"]);
    expect(await inside("youtube-middlename", "reports")).toBe(1);
    expect(await inside("youtube-fakechannel", "reports")).toBe(1);
    // A tie: both captured at the same moment.
    const at = (await recordOf("youtube-middlename")).lastCapturedAt;
    await double("youtube-aaa", "youtube-middlename", at);
    await site(channel(videos(4, 3, 2, 1), { handle: "thirdname" }));
    expect((await run(BY_ID)).said).toEqual(done);
    expect(await folders()).toEqual(["youtube-aaa", "youtube-fakechannel", "youtube-middlename"]);
    expect(await inside("youtube-aaa", "reports")).toBe(1);
    expect(await inside("youtube-middlename", "reports")).toBe(1);
  });

  it("a record that cannot be read in another folder names nobody: the run goes on as if it were not there", async () => {
    await site(channel(videos(3, 2, 1)));
    const first = await run(BY_ID);
    await mkdir(join(dir(), "youtube-broken"));
    await writeFile(join(dir(), "youtube-broken", "profile.json"), "{ not a record");
    await writeFile(join(dir(), "youtube-a-file"), "x");
    await site(channel(videos(3, 2, 1), renamed));
    const second = await run(BY_ID);
    expect([second.said, second.profileSourceId]).toEqual([done, first.profileSourceId]);
    expect(await inside("youtube-fakechannel", "reports")).toBe(2);
  });

  it("unchanged by FR-1161: when no folder names the channel and the folder under its new handle is another channel's, that folder's record is still taken, as before", async () => {
    await site(channel(videos(3, 2, 1)));
    const first = await run(BY_ID);
    await rm(join(dir(), "youtube-fakechannel"), { recursive: true });
    await site(channel(videos(13, 12, 11), { handle: "othermaker", displayName: "Other Maker" }));
    const second = await run("https://www.youtube.com/@othermaker");
    await site(channel(videos(3, 2, 1), { handle: "othermaker" }));
    const again = await run(BY_ID);
    expect(again.profileSourceId).toBe(second.profileSourceId);
    expect(again.profileSourceId).not.toBe(first.profileSourceId);
    expect(await folders()).toEqual(["youtube-othermaker"]);
  });

  it("a first run by the lasting address, and a run that finds its folder by the handle, open no other profile's record", async () => {
    const others = ["https://www.youtube.com/@othermaker", list("PLfakeCooking01"), list("PLfakeWalks0001")];
    const records = () => reads.filter((p) => /[\\/]profiles[\\/]/.test(p) && /profile\.json/.test(p)).map((p) => p.slice(dir().length + 1).split(/[\\/]/)[0]);
    await site(channel(videos(13, 12, 11), { handle: "othermaker", displayName: "Other Maker" }), playlist("PLfakeCooking01", "Cooking", videos(1, 2)), playlist("PLfakeWalks0001", "Walks", videos(4, 3)));
    for (const url of others) expect((await run(url)).said.status).toBe("completed");
    expect(await folders()).toHaveLength(3);
    await site(channel(videos(7, 6, 5)));
    reads.length = 0;
    expect((await run(BY_ID)).said).toEqual({ ...done, created: 3 });
    expect([...new Set(records())]).toEqual(["youtube-fakechannel"]);
    reads.length = 0;
    expect((await run(BY_ID)).said).toEqual(done);
    expect([...new Set(records())]).toEqual(["youtube-fakechannel"]);
    // Only a run that does not find its folder by the handle looks through the others.
    await site(channel(videos(7, 6, 5), renamed));
    reads.length = 0;
    expect((await run(BY_ID)).said).toEqual(done);
    expect(new Set(records()).size).toBeGreaterThan(1);
    expect(await folders()).toHaveLength(4);
  });
});

describe("a Resume and the posts that no list shows (R1168, ruling 4)", { timeout: 60_000 }, () => {
  /** The posts asked for by their own address. */
  const askedFor = () => worker.submitted.filter((j) => j.type === "capture.download" && !j.params.flatList && j.params.tool !== "gallery-dl").map((j) => /(?:v=|video\/)([\w-]+)$/.exec(j.input)?.[1]);
  const listingOf = async (folder: string, id: string) =>
    (JSON.parse(await readFile(join(lib.root, repo.getProject(project).folder, "profiles", folder, "profile.json"), "utf8")) as { knownPosts: Record<string, { listing: string }> }).knownPosts[id]?.listing;

  it("a video taken out of a playlist is tried by its own address, and saved when YouTube still has it; one that is gone is told so by its own answer; what was saved so is not marked when the lists do not show it", async () => {
    const url = list("PLfakeCooking01");
    const all = channel(videos(3, 2, 1));
    await site(playlist("PLfakeCooking01", "Cooking", videos(1)), all);
    const r = await run(url, { onlyIds: [video(9).id, video(2).id, video(1).id] });
    expect(r.said).toEqual({ ...done, created: 2, failed: 1 });
    expect(askedFor()).toEqual([video(1).id, video(9).id, video(2).id]); // after the listed ones
    expect(r.items.map((o) => o.errorCode)).toEqual([undefined, "NOT_FOUND_OR_REMOVED", undefined]);
    expect(await listingOf("youtube-plfakecooking01", video(2).id)).toBe("not-listed");
    expect((await run(url)).said).toEqual(done);
    expect(await marked()).toEqual([]);
    // Back in the playlist, it counts as one of its videos.
    await site(playlist("PLfakeCooking01", "Cooking", videos(1, 2)), all);
    expect((await run(url)).said).toEqual(done);
    expect(await listingOf("youtube-plfakecooking01", video(2).id)).toBe("playlist");
  });

  it("a video of a tab that is gone, and a TikTok post beyond a silent end, are saved when the platform still has them, and not marked by the next run", async () => {
    await site(channel([...videos(5, 4, 3, 1), video(2, { listing: "shorts" })], { tabs: ["videos"] }));
    expect((await run(CHANNEL, { contentTypes: ["videos", "shorts"], onlyIds: [video(2).id] })).said).toEqual({ ...done, created: 1 });
    expect((await run()).said).toEqual({ ...done, created: 4 });
    expect(await marked()).toEqual([]);

    const clips = [5, 4, 3, 2, 1].map((n) => ({ id: `71000000000000000${n}0`, caption: `Clip ${n}`, timestamp: 1_767_312_000 + n * DAY }));
    await site({ platform: "tiktok", handle: "fake.dancer", displayName: "Fake Dancer", items: clips, cutAfter: 2 });
    process.env.FAKE_TOOL_MODE = "enumshort"; // the list ends after two, and the tool says nothing
    const dancer = "https://www.tiktok.com/@fake.dancer";
    expect((await run(dancer, { onlyIds: [clips[3]!.id] })).said).toEqual({ ...done, created: 1 });
    expect((await run(dancer)).said).toEqual({ ...done, created: 2 });
    expect(await marked()).toEqual([]);
  });

  it("a list whose number is Instagram's own still tells a missing post as gone, without a question", async () => {
    const shots = [3, 2, 1].map((n) => ({ id: `CfAkEpRoF0${n}`, caption: `Photo ${n}`, timestamp: 1_767_312_000 + n * DAY }));
    await site({ platform: "instagram", handle: "fake_photographer", displayName: "Fake Photographer", bio: "", links: [], avatar: "https://p16.example/a.jpg", followers: 1, following: 1, items: shots });
    const r = await run("https://www.instagram.com/fake_photographer/", { onlyIds: [shots[0]!.id, "CfAkEpRoF99"] });
    expect(r.said).toEqual({ ...done, created: 1, failed: 1 });
    expect(r.items[1]).toMatchObject({ status: "failed", errorCode: "NOT_FOUND_OR_REMOVED" });
    expect(worker.submitted.filter((j) => j.input.includes("CfAkEpRoF99"))).toEqual([]);
  });
});

describe("a person's own limits (FR-1006)", { timeout: 60_000 }, () => {
  const estimate = async (url: string, opts: Partial<ProfileCaptureOptions> = {}) => {
    const l = await capture.listProfile(project, url, { transcribe: false, ...opts });
    return [l.status, l.entries.length, l.listComplete];
  };
  const DANCER = "https://www.tiktok.com/@fake.dancer";
  const dancer = { platform: "tiktok", handle: "fake.dancer", displayName: "Fake Dancer", items: [5, 4, 3, 2, 1].map((n) => ({ id: `71000000000000000${n}0`, caption: `Clip ${n}`, timestamp: 1_767_312_000 + n * DAY })), cutAfter: 2 };

  it("the estimate says that the list was cut short only when the platform cut it: not under a person's own dates or maximum", async () => {
    await site(channel(videos(5, 4, 3, 2, 1), { cutAfter: 2 }), playlist("PLfakeCooking01", "Cooking", videos(1, 2)), { ...playlist("PLfakeWalks0001", "Walks", videos(1, 2)), count: 9 }, dancer);
    expect(await estimate(CHANNEL)).toEqual(["listed", 5, true]);
    expect(await estimate(CHANNEL, { maxItems: 3 })).toEqual(["listed", 3, true]);
    expect(await estimate(list("PLfakeCooking01"), { maxItems: 1 })).toEqual(["listed", 1, true]);
    expect(await estimate(list("PLfakeWalks0001"))).toEqual(["listed", 2, false]); // YouTube says nine
    expect(await estimate(DANCER, { since: "2026-01-05", maxItems: 2 })).toEqual(["listed", 2, true]);
    process.env.FAKE_TOOL_MODE = "enumshort"; // YouTube's page stayed empty: a warning only
    expect(await estimate(CHANNEL)).toEqual(["listed", 2, false]);
    process.env.FAKE_TOOL_MODE = "enumbroken";
    expect(await estimate(CHANNEL, { maxItems: 3 })).toEqual(["listed", 2, false]);
    expect(await estimate(DANCER, { since: "2026-01-05" })).toEqual(["listed", 2, false]);
  });

  it("a TikTok profile with a date and a maximum: the maximum counts the posts within the date, so the tool is not asked to stop at it", async () => {
    await site(dancer);
    expect((await run(DANCER, { until: "2026-01-04", maxItems: 2 })).said).toEqual({ ...done, created: 2, listComplete: false }); // the two oldest of five
    expect(worker.submitted.filter((j) => j.params.flatList).map((j) => j.params.maxItems)).toEqual([undefined]);
  });
});

describe("a channel without the type of video that is asked for", { timeout: 60_000 }, () => {
  it("its other types are captured; without any of them the run fails as before", async () => {
    await site(channel([video(2, { listing: "shorts" }), video(1, { listing: "shorts" })], { tabs: ["shorts"] }));
    expect((await run(CHANNEL, { contentTypes: ["videos", "shorts"] })).said).toEqual({ ...done, created: 2 });
    const none = await run(CHANNEL, { contentTypes: ["videos"] });
    expect(none).toMatchObject({ said: { status: "failed", created: 0, listComplete: false }, errorCode: "EXTRACTOR_ERROR" });
  });
});
