/**
 * "Posts from", "Posts until" and the maximum for YouTube, whose lists carry no exact dates (FR-1006), with the stand-in tools:
 * which posts are asked for their own date, how often, and what a refused question does. A question is one details request
 * (metadata only) of one post. The search itself: date-limits.test.ts; the real tool: real-downloader.test.ts.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { createLibrary, type Library } from "../library.js";
import { PolicyDeniedError, type Repo } from "../repo/index.js";
import { openTestRepo } from "../repo/testing.js";
import { WorkerClient, WorkerJobError, WorkerUnavailableError } from "../worker-client.js";
import { DOWNLOAD_GAP_MS, createDownloadRuns, type RunControl } from "./download-run.js";
import { CaptureCancelledError, plainReason } from "./errors.js";
import { createLinkCapture, type LinkCapture } from "./link-capture.js";
import type { ProfileCaptureOptions, RunHooks } from "./profile-capture.js";
import { FAKE_TOOLS_DIR, startToolWorker, type SubmittedJob, type ToolWorker } from "./testing.js";

const GOV = "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\ncaptureMethods: [downloader]\n";
const CHANNEL = "https://www.youtube.com/@fakechannel";
const PLAYLIST = "https://www.youtube.com/playlist?list=PLfakeCooking01";
const DAY = 86_400;

interface Item { id: string; caption: string; timestamp: number; listing?: "videos" | "shorts"; error?: string; dayOnly?: boolean; duration?: number }
let now: number;
const dayAgo = (n: number) => new Date((now - n * DAY) * 1000).toISOString().slice(0, 10);
const id = (n: number) => `fakevid${String(n).padStart(4, "0")}`;
const aged = (n: number, age: number, more: Partial<Item> = {}): Item => ({ id: id(n), caption: `Invented video ${n}`, timestamp: Math.floor(now - age * DAY), duration: 42, ...more });
/** Nine videos from today to almost four years ago; the first four are less than 20 days old. */
const nine = (more: Partial<Item> = {}) => [0, 2.5, 6.9, 13, 27, 70, 170, 700, 1400].map((age, i) => aged(i, age, more));
/** Short n was made n days ago, in the first second of that day (UTC): at any time of today a limit of n days takes it in. YouTube says no date of a Short. */
const shorts = (n: number, more: (n: number) => Partial<Item> = () => ({})) =>
  Array.from({ length: n }, (_, i) => aged(i, i, { timestamp: Date.parse(dayAgo(i)) / 1000, listing: "shorts", duration: undefined, ...more(i) }));
const channel = (items: Item[], more: object = {}) => ({ platform: "youtube", handle: "fakechannel", displayName: "Fake Channel", bio: "Synthetic.", links: [], avatar: "https://yt.example/a.jpg", followers: 10, following: 0, items, ...more });
const playlist = (items: Item[]) => channel(items, { playlist: "PLfakeCooking01", title: "Cooking" });

let tmp: string;
let lib: Library;
let handle: IndexHandle;
let repo: Repo;
let ring: KeyRing;
let worker: ToolWorker;
let capture: LinkCapture;
let project: string;
let waits: number[];
/** Told each question before the tool runs, with its number (from 1). */
let atQuestion: ((n: number, id: string) => unknown) | undefined;
const savedEnv = { PATH: process.env.PATH, FAKE_TOOL_MODE: process.env.FAKE_TOOL_MODE, FAKE_PROFILE_FILE: process.env.FAKE_PROFILE_FILE };

const isQuestion = (j: SubmittedJob) => j.params.metadataOnly === true && !j.params.flatList && j.params.tool === "yt-dlp";
const idOf = (url: string) => /(?:[?&]v=|\/shorts\/|\/video\/)([\w-]+)/.exec(url)?.[1] ?? "";
const lists = () => worker.submitted.filter((j) => j.params.flatList);
const questions = () => worker.submitted.filter(isQuestion).map((j) => idOf(j.input));
const downloads = () => worker.submitted.filter((j) => !j.params.metadataOnly).map((j) => idOf(j.input));

beforeEach(async () => {
  now = Date.now() / 1000;
  waits = [];
  atQuestion = undefined;
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1006d-"));
  ring = new KeyRing();
  const deps = { clock: () => new Date(), deviceId: "dev-A", hostname: "host-A", pid: process.pid, isPidAlive: () => true, appConfigDir: join(tmp, "config"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {} };
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps);
  handle = new IndexHandle(lib.root);
  process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedEnv.PATH ?? ""}`;
  delete process.env.FAKE_TOOL_MODE;
  process.env.FAKE_PROFILE_FILE = join(tmp, "profile.json");
  worker = await startToolWorker({ beforeCapture: async (j) => void (isQuestion(j) && (await atQuestion?.(questions().length, idOf(j.input)))) });
  await open();
  project = (await repo.createProject({ name: "P", governanceYaml: GOV, encryption: { enabled: false } })).project.id;
});
afterEach(async () => {
  await worker.close();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  handle.close();
  await lib.close();
  await rm(tmp, { recursive: true, force: true });
});

async function open() {
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", tz: "UTC", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  capture = createLinkCapture({ repo, worker: new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 }), index: handle, sleep: async (ms) => void waits.push(ms) });
}
const site = (profile: object) => writeFile(process.env.FAKE_PROFILE_FILE!, JSON.stringify(profile));
const run = (url: string, opts: Partial<ProfileCaptureOptions>, control?: { listStop?: AbortSignal; hooks?: RunHooks }) => capture.captureProfile(project, url, { transcribe: false, ...opts }, undefined, control);
const estimate = async (url: string, opts: Partial<ProfileCaptureOptions>) => {
  const l = await capture.listProfile(project, url, { transcribe: false, ...opts });
  return { status: l.status, count: l.entries.length, errorCode: l.errorCode };
};
const saved = async () => (await Promise.all(repo.listSourceIds(project).map((s) => repo.getSource(project, s)))).map((sf) => sf.source.identifiers.platformPostId).filter((x) => x !== undefined).sort();
const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => id(from + i));
const downloadRuns = () => createDownloadRuns({ repo, worker: new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 }), index: handle, sleep: async (ms) => void waits.push(ms), freeBytes: async () => 1e13 });
const never = new AbortController().signal;
/** A run's control; `asked` is a Pause that comes when the posts are in the run, after the questions about their dates. */
const control = (asked?: "pause"): RunControl => {
  let listed = false;
  return { requested: () => (listed ? asked : undefined), requestedSignal: never, cancelled: () => false, signal: never, halt: () => false, haltSignal: never, onChange: (r) => void (listed = r.total > 0) };
};
/** A run's control with a Pause that comes while question `at` is answered. */
const pauseAt = (at: number): RunControl => ({ ...control(), requested: () => (questions().length >= at ? "pause" : undefined) });
/** Short n of a playlist, `bad` ones without a readable date. */
const undated = (n: number, bad: number[], error = "removed") => playlist(shorts(n, (i) => (bad.includes(i) ? { error } : {})));
const problems = async () => (await downloadRuns().problems(project, "run-1")).problems.map((p) => idOf(p.url));
const SHORTS = { contentTypes: ["shorts" as const] };

describe("which posts are asked for their own date", { timeout: 60_000 }, () => {
  it("yt-dlp is not asked to cut a list by date; the picture tool is, as before", async () => {
    await site(channel(nine()));
    await run(CHANNEL, { since: dayAgo(20), until: dayAgo(1), maxItems: 2 });
    expect(lists().map((j) => [j.params.dateAfter, j.params.dateBefore, j.params.maxItems])).toEqual([[undefined, undefined, undefined]]);
    expect(await saved()).toEqual([id(1), id(2)]);
    await site({ platform: "instagram", handle: "fake_photographer", displayName: "Fake Photographer", bio: "", links: [], avatar: "https://p16.example/a.jpg", followers: 1, following: 1, items: [{ id: "CfAkEpRoF01", caption: "Photo", timestamp: Math.floor(now - 3 * DAY) }] });
    const before = worker.submitted.length;
    await run("https://www.instagram.com/fake_photographer/", { since: dayAgo(20), until: dayAgo(1), maxItems: 2 });
    const { dateAfter, dateBefore, maxItems } = worker.submitted[before]!.params;
    expect([dateAfter, dateBefore, maxItems]).toEqual([dayAgo(20).replaceAll("-", ""), dayAgo(1).replaceAll("-", ""), 2]);
  });

  it("Posts from, videos: those surely inside are saved without a question, the place of the limit costs at most three, nothing older is asked or saved", async () => {
    await site(channel(nine()));
    expect(await run(CHANNEL, { since: dayAgo(20) })).toMatchObject({ status: "completed", created: 4, failed: 0, listComplete: false });
    expect(await saved()).toEqual(ids(0, 4));
    expect(questions().length).toBeLessThanOrEqual(3);
    expect(questions().filter((q) => ids(0, 4).includes(q) || ids(7, 9).includes(q))).toEqual([]);
    expect(downloads()).toEqual(ids(0, 4));
  });

  it("Posts from, Shorts: the run asks no post again that the estimate asked; the next run asks none", async () => {
    await site(channel(shorts(60)));
    const opts = { ...SHORTS, since: dayAgo(8) };
    expect(await estimate(CHANNEL, opts)).toEqual({ status: "listed", count: 9, errorCode: undefined });
    const first = questions();
    expect(first.length).toBeLessThanOrEqual(12);
    expect(await run(CHANNEL, opts)).toMatchObject({ status: "completed", created: 9, failed: 0 });
    expect(await saved()).toEqual(ids(0, 9));
    expect(new Set(questions()).size).toBe(questions().length);
    const before = questions().length;
    expect(await run(CHANNEL, opts)).toMatchObject({ status: "completed", created: 0, failed: 0 });
    expect(questions().length).toBe(before);
  });

  it("a playlist and a TikTok profile are read to their end, and TikTok's dates need no question", async () => {
    // As its maker put them: old ones first, and one inside at the very end.
    await site(playlist([aged(1, 400), aged(2, 3), aged(3, 500), aged(4, 600), aged(5, 700), aged(6, 5)]));
    expect(await run(PLAYLIST, { since: dayAgo(20) })).toMatchObject({ status: "completed", created: 2 });
    expect(await saved()).toEqual([id(2), id(6)]);
    expect(questions()).toEqual([]);
    await site({ platform: "tiktok", handle: "fake.dancer", displayName: "Fake Dancer", items: [300, 2, 200, 4].map((age, i) => ({ id: `710000000000000000${i}`, caption: `Clip ${i}`, timestamp: Math.floor(now - age * DAY) })) });
    expect(await run("https://www.tiktok.com/@fake.dancer", { since: dayAgo(20) })).toMatchObject({ status: "completed", created: 2 });
    expect(questions()).toEqual([]);
  });

  it("a playlist has no order: each Short of it is asked, and none is lost behind an old one", async () => {
    await site(playlist([400, 500, 3, 600, 700, 5].map((age, i) => aged(i, age, { listing: "shorts", duration: undefined }))));
    expect(await run(PLAYLIST, { since: dayAgo(20) })).toMatchObject({ status: "completed", created: 2, failed: 0 });
    expect(await saved()).toEqual([id(2), id(5)]);
  });

  it("an estimate asks at most 60 questions, asks none of the posts between the limits, and never counts more than the maximum", async () => {
    await site(playlist(shorts(100)));
    expect(await estimate(PLAYLIST, { since: dayAgo(200) })).toMatchObject({ status: "listed", count: 100 });
    expect(questions().length).toBe(60);
    let before = questions().length;
    await site(channel(shorts(60)));
    project = (await repo.createProject({ name: "Q", governanceYaml: GOV, encryption: { enabled: false } })).project.id;
    expect(await estimate(CHANNEL, { ...SHORTS, since: dayAgo(30) })).toMatchObject({ status: "listed", count: 31 });
    expect(questions().length - before).toBeLessThanOrEqual(15);
    before = questions().length;
    await site(playlist(shorts(14, (n) => (n < 3 ? { error: "removed" } : {}))));
    project = (await repo.createProject({ name: "R", governanceYaml: GOV, encryption: { enabled: false } })).project.id;
    expect(await estimate(PLAYLIST, { since: dayAgo(100), maxItems: 5 })).toMatchObject({ status: "listed", count: 5 });
    expect(questions().length - before).toBe(8);
    // Three refusals in a row as the last questions: no post is asked again beyond the 60.
    before = questions().length;
    await site(playlist(shorts(80, (n) => (n >= 57 && n < 60 ? { error: "Sign in to confirm your age" } : {}))));
    project = (await repo.createProject({ name: "S", governanceYaml: GOV, encryption: { enabled: false } })).project.id;
    expect(await estimate(PLAYLIST, { since: dayAgo(200) })).toMatchObject({ status: "listed", count: 80 });
    expect(questions().length - before).toBe(60);
  });

  it("a question uses the person's browser session, and two runs on one platform never ask at the same time", async () => {
    await repo.acknowledge(project, "cookies");
    await site(playlist(shorts(6)));
    atQuestion = () => new Promise((r) => setTimeout(r, 20));
    const other = (await repo.createProject({ name: "Q", governanceYaml: GOV, encryption: { enabled: false } })).project.id;
    const both = [
      run(PLAYLIST, { since: dayAgo(100), cookiesFromBrowser: "firefox" }),
      capture.captureProfile(other, PLAYLIST, { transcribe: false, since: dayAgo(100) }),
    ];
    for (const r of await Promise.all(both)) expect(r).toMatchObject({ status: "completed", created: 6 });
    expect(worker.maxConcurrent).toBe(1);
    const asked = worker.submitted.filter(isQuestion).map((j) => j.params.cookiesFromBrowser);
    expect([asked.filter((x) => x === "firefox").length, asked.filter((x) => x === undefined).length]).toEqual([6, 6]);
  });

  it("a Resume asks nothing", async () => {
    await site(channel(shorts(6)));
    expect(await run(CHANNEL, { ...SHORTS, since: dayAgo(2), onlyIds: [id(1), id(5)], resume: "researcher" })).toMatchObject({ status: "completed", created: 2 });
    expect(questions()).toEqual([]);
  });

  it("a post with a day but no time is saved, and the next run does not ask it again", async () => {
    await site(channel(shorts(30, () => ({ dayOnly: true }))));
    const opts = { ...SHORTS, since: dayAgo(5) };
    expect(await run(CHANNEL, opts)).toMatchObject({ status: "completed", created: 6, failed: 0 });
    expect(await saved()).toEqual(ids(0, 6));
    // Another opening of the library: no answer is in memory, the stored posts say their day themselves.
    await open();
    const before = questions().length;
    expect(await run(CHANNEL, opts)).toMatchObject({ status: "completed", created: 0, failed: 0 });
    expect(questions().slice(before).filter((q) => ids(0, 6).includes(q))).toEqual([]);
  });
});

describe("a question without an answer", { timeout: 60_000 }, () => {
  it("a post whose own date cannot be read is told as failed with that reason, nothing of it is downloaded, and the next run judges it again", async () => {
    await site(channel(shorts(30, (n) => (n === 2 ? { error: "removed" } : {}))));
    const opts = { ...SHORTS, since: dayAgo(5), maxItems: 3 };
    const r = await run(CHANNEL, opts);
    expect(r).toMatchObject({ status: "completed", created: 3, failed: 1 });
    expect(r.items.filter((i) => i.status === "failed")).toEqual([{ url: `https://www.youtube.com/shorts/${id(2)}`, status: "failed", errorCode: "NOT_FOUND_OR_REMOVED", reason: plainReason("NOT_FOUND_OR_REMOVED") }]);
    expect(await saved()).toEqual([id(0), id(1), id(3)]); // it does not use up the maximum
    expect(downloads()).not.toContain(id(2));
    await site(channel(shorts(30)));
    expect(await run(CHANNEL, opts)).toMatchObject({ status: "completed", created: 1, failed: 0 });
    expect(await saved()).toEqual(ids(0, 4));
  });

  it("a playlist's post without a readable date is told as failed, also between old ones", async () => {
    await site(playlist([aged(1, 400), aged(2, 3, { listing: "shorts", error: "removed" }), aged(3, 500)]));
    const r = await run(PLAYLIST, { since: dayAgo(20) });
    expect(r).toMatchObject({ status: "completed", created: 0, failed: 1 });
    expect(r.items.map((i) => [idOf(i.url), i.errorCode])).toEqual([[id(2), "NOT_FOUND_OR_REMOVED"]]);
  });

  it("many posts refused for reasons of their own do not end a run when others answered before: at the estimate, or when they were saved", async () => {
    const list = (more: Partial<Item> = {}) => playlist(shorts(24, (n) => (n % 2 ? { error: "Sign in to confirm your age" } : n === 0 ? more : {})));
    const opts = { since: dayAgo(100) };
    await site(list());
    expect(await estimate(PLAYLIST, opts)).toMatchObject({ status: "listed", count: 24 });
    expect(await run(PLAYLIST, opts)).toMatchObject({ status: "completed", created: 12, failed: 12 });
    expect(await run(PLAYLIST, opts)).toMatchObject({ status: "completed", created: 0, failed: 12 });
    await open(); // no answer in memory: the saved posts tell
    expect(await run(PLAYLIST, opts)).toMatchObject({ status: "completed", created: 0, failed: 12 });
    await open();
    await site(list({ error: "removed" })); // the one that is asked again is gone: an answer too
    expect(await run(PLAYLIST, opts)).toMatchObject({ status: "completed", created: 0, failed: 12 });
  });

  it.each(["WORKER_UNAVAILABLE", "DISK_FULL", "TOOL_NOT_INSTALLED"])("%s at a question ends the run with that reason: nothing stored, nothing more asked", async (code) => {
    await site(playlist(shorts(14)));
    const client = new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 });
    const submit = client.submit.bind(client);
    let asked = 0;
    client.submit = async (p, job) => {
      if (job.params?.metadataOnly === true && !job.params.flatList && ++asked === 3) throw code === "WORKER_UNAVAILABLE" ? new WorkerUnavailableError("gone") : new WorkerJobError(code, "refused");
      return submit(p, job);
    };
    const c = createLinkCapture({ repo, worker: client, index: handle, sleep: async () => {} });
    expect(await c.captureProfile(project, PLAYLIST, { transcribe: false, since: dayAgo(100) })).toMatchObject({ status: "failed", created: 0, errorCode: code, reason: plainReason(code) });
    expect(asked).toBe(3);
    expect(repo.listSourceIds(project)).toEqual([]);
  });

  it("a run that is ended, or whose project's rules change, while dates are asked: no further question, nothing stored", async () => {
    await site(playlist(shorts(14)));
    let ended = false;
    atQuestion = (n) => void (n === 3 && (ended = true));
    await expect(capture.captureProfile(project, PLAYLIST, { transcribe: false, since: dayAgo(100) }, undefined, { cancelled: () => ended })).rejects.toBeInstanceOf(CaptureCancelledError);
    expect(questions().length).toBe(3);
    const rules = join(lib.root, repo.getProject(project).folder, "governance.yaml");
    atQuestion = (n) => (n === 5 ? writeFile(rules, GOV.replace("[downloader]", "[manual_upload]")) : undefined);
    expect(await run(PLAYLIST, { since: dayAgo(100) })).toMatchObject({ status: "failed", created: 0, errorCode: "POLICY_CHANGED", reason: plainReason("POLICY_CHANGED_RUN") });
    expect(questions().length).toBe(5);
    await writeFile(rules, GOV);
    atQuestion = (n) => (n === 7 ? writeFile(rules, GOV.replace("[downloader]", "[manual_upload]")) : undefined);
    await expect(estimate(PLAYLIST, { since: dayAgo(100) })).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(questions().length).toBe(7);
    expect(repo.listSourceIds(project)).toEqual([]);
  });

  it.each(["after it was told as failed", "after a Pause before it was told"])("Resume downloads, %s: a post without a readable date is asked again; outside the dates it is not saved and leaves the run, inside it is saved", async (when) => {
    const paused = when.includes("Pause");
    const ctl = control();
    const client = new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 });
    const runs = createDownloadRuns({ repo, worker: client, index: handle, sleep: async () => {}, freeBytes: async () => 1e13 });
    const silent = (some: number[]) => site(channel(shorts(30, (n) => (some.includes(n) ? { error: "Unable to extract something" } : {}))));
    await silent([3, 6]);
    const first = await runs.start(project, "run-1", CHANNEL, { ...SHORTS, since: dayAgo(5), transcribe: false }, control(paused ? "pause" : undefined));
    expect(first).toMatchObject(paused ? { state: "paused", total: 7, done: 0 } : { state: "finished", total: 7, done: 5, failed: 2 });
    // Still no date, though a download would work: told as failed again, not saved on a guess.
    const submit = client.submit.bind(client);
    client.submit = async (p, job) => {
      await silent(job.params?.metadataOnly === true && !job.params.flatList ? [3, 6] : []);
      return submit(p, job);
    };
    expect(await runs.resume(project, "run-1", "researcher", ctl)).toMatchObject({ state: "finished", total: 7, done: 5, failed: 2 });
    expect(await saved()).toEqual(ids(0, 6).filter((x) => x !== id(3)));
    expect(downloads().filter((d) => d === id(3) || d === id(6))).toEqual([]);
    client.submit = submit;
    await silent([]);
    await open(); // nothing in memory: the run itself knows whose date is missing
    const before = questions().length;
    const again = createDownloadRuns({ repo, worker: client, index: handle, sleep: async () => {}, freeBytes: async () => 1e13 });
    expect(await again.resume(project, "run-1", "researcher", ctl)).toMatchObject({ state: "finished", total: 6, done: 6, failed: 0, notCompleted: 0 });
    expect(questions().slice(before).sort()).toEqual([id(3), id(6)]);
    expect(await saved()).toEqual(ids(0, 6));
    expect((await again.problems(project, "run-1")).problems).toEqual([]);
  });

  it.each(["in the same opening", "after the library was opened again"])("Resume downloads %s: many posts refused for reasons of their own do not end it, the others are saved", async (when) => {
    await site(playlist(shorts(24, (n) => (n % 2 ? { error: "Sign in to confirm your age" } : {}))));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(100), transcribe: false }, control("pause"))).toMatchObject({ state: "paused", total: 24, done: 0 });
    if (when.includes("again")) await open();
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 24, done: 12, failed: 12 });
    expect(await saved()).toEqual(ids(0, 24).filter((_, n) => n % 2 === 0));
  });

  it("Resume downloads under a maximum that is reached: the posts whose date could not be read leave the run, none is asked or saved", async () => {
    await site(undated(30, [0, 1, 2, 3, 4, 5]));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(100), maxItems: 3, transcribe: false }, control())).toMatchObject({ state: "finished", total: 9, done: 3, failed: 6 });
    await site(undated(30, []));
    const before = questions().length;
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 3, done: 3, failed: 0, notCompleted: 0 });
    expect(questions().length).toBe(before);
    expect(await saved()).toEqual(ids(6, 9));
    expect(await problems()).toEqual([]);
  });

  it("Resume downloads under a maximum: the posts whose date can be read now fill what it leaves free, in the order of the list; the others leave the run", async () => {
    await site(undated(8, [1, 3, 5, 6]));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(100), maxItems: 6, transcribe: false }, control())).toMatchObject({ state: "finished", total: 8, done: 4, failed: 4 });
    await site(undated(8, []));
    await open(); // the run itself knows how many the maximum leaves free
    const before = questions().length;
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 6, done: 6, failed: 0 });
    expect(questions().slice(before)).toEqual([id(1), id(3)]);
    expect(await saved()).toEqual([id(0), id(1), id(2), id(3), id(4), id(7)]);
    expect(downloads().filter((d) => d === id(5) || d === id(6))).toEqual([]);
  });

  it("Resume downloads under a maximum: a post still without a date stands beside it, and those an earlier Resume saved count", async () => {
    await site(undated(6, [0, 1, 2]));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(100), maxItems: 4, transcribe: false }, control())).toMatchObject({ state: "finished", total: 6, done: 3, failed: 3 });
    await site(undated(6, [0]));
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 5, done: 4, failed: 1 });
    expect(await problems()).toEqual([id(0)]);
    await site(undated(6, []));
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 4, done: 4, failed: 0 });
    expect(await saved()).toEqual([id(1), id(3), id(4), id(5)]);
  });

  it("Resume downloads under a maximum: the posts that the project had before the run count too", async () => {
    await site(undated(8, []));
    expect(await run(PLAYLIST, { since: dayAgo(100), maxItems: 2 })).toMatchObject({ status: "completed", created: 2 });
    await site(undated(8, [2, 3]));
    await open();
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(100), maxItems: 3, transcribe: false }, control())).toMatchObject({ state: "finished", total: 3, done: 1, failed: 2 });
    await site(undated(8, []));
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 1, done: 1, failed: 0 });
    expect(await saved()).toEqual([id(0), id(1), id(4)]);
  });

  it("Resume downloads under a maximum: a post that the list no longer shows keeps its place in the order", async () => {
    await site(undated(5, [0, 1, 2]));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(100), maxItems: 4, transcribe: false }, control())).toMatchObject({ state: "finished", total: 5, done: 2, failed: 3 });
    await site([playlist(shorts(5).filter((x) => x.id !== id(0) && x.id !== id(2))), channel(shorts(5))]);
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 4, done: 4, failed: 0 });
    expect(await saved()).toEqual([id(0), id(1), id(3), id(4)]);
  });

  it("Resume downloads under a maximum: many posts still without a date all stay, told as failed", async () => {
    await site(undated(30, Array.from({ length: 25 }, (_, i) => i + 5)));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(100), maxItems: 25, transcribe: false }, control())).toMatchObject({ state: "finished", total: 30, done: 5, failed: 25 });
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 30, done: 5, failed: 25 });
  });

  it("Resume downloads under Posts until: a post that proves to be newer is not saved and leaves the run, an older one is saved", async () => {
    await site(undated(12, [2, 8]));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { until: dayAgo(5), transcribe: false }, control())).toMatchObject({ state: "finished", total: 8, done: 6, failed: 2 });
    await site(undated(12, []));
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 7, done: 7, failed: 0 });
    expect(downloads()).not.toContain(id(2));
    expect(await saved()).toEqual(ids(5, 12));
  });

  it.each([
    ["429", "limited", { state: "paused-rate-limited" }],
    ["a lost connection", "network", { state: "failed", reason: plainReason("NETWORK_LOST_GAVE_UP") }],
  ])("%s at a question of a Resume: it waits and then ends with that reason, nothing is told of any post, and the next Resume finishes", async (_name, error, end) => {
    await site(undated(12, [4, 9]));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(100), transcribe: false }, control())).toMatchObject({ state: "finished", total: 12, done: 10, failed: 2 });
    await site(undated(12, [4, 9], error));
    waits.length = 0;
    const before = questions().length;
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ ...end, total: 12, done: 10, failed: 2 });
    expect(waits.reduce((a, b) => a + b, 0)).toBe(12 * 3600 * 1000);
    expect(new Set(questions().slice(before))).toEqual(new Set([id(4)]));
    expect(await problems()).toEqual([id(4), id(9)]);
    await site(undated(12, []));
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 12, done: 12, failed: 0 });
    expect(await saved()).toEqual(ids(0, 12));
  });

  it("a Pause while dates are asked takes effect before the next question; Resume downloads asks only the others and finishes", async () => {
    await site(undated(14, []));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(100), transcribe: false }, pauseAt(3))).toMatchObject({ state: "paused", total: 0, done: 0, reason: plainReason("RUN_PAUSED") });
    expect(questions()).toEqual(ids(0, 3));
    expect(repo.listSourceIds(project)).toEqual([]);
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 14, done: 14, failed: 0 });
    expect(questions()).toEqual(ids(0, 14));
    expect(await saved()).toEqual(ids(0, 14));
  });

  it("a Pause while a Resume asks dates takes effect before the next question too; the run stays as it was, and the next Resume goes on", async () => {
    await site(undated(8, [1, 3, 5, 7]));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(100), transcribe: false }, control())).toMatchObject({ state: "finished", total: 8, done: 4, failed: 4 });
    await site(undated(8, []));
    const before = questions().length;
    expect(await downloadRuns().resume(project, "run-1", "researcher", pauseAt(before + 2))).toMatchObject({ state: "paused", total: 8, done: 4, failed: 4 });
    expect(questions().slice(before)).toEqual([id(1), id(3)]);
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 8, done: 8, failed: 0 });
    expect(questions().slice(before)).toEqual([id(1), id(3), id(5), id(7)]);
  });

  it("no wait between two downloads follows a post that is only told as failed for want of a date", async () => {
    await site(undated(7, [1, 2, 4]));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(100), transcribe: false }, control())).toMatchObject({ state: "finished", total: 7, done: 4, failed: 3 });
    // After videos 0, 3 and 5, each time before the next post; none after 1, 2 and 4.
    expect(waits).toEqual([DOWNLOAD_GAP_MS, DOWNLOAD_GAP_MS, DOWNLOAD_GAP_MS]);
  });

  it("Resume downloads: a post without a readable date that the list no longer shows is asked by its own address; outside the dates it is not saved and leaves the run", async () => {
    const all = (bad: boolean) => shorts(12, (n) => (n === 9 && bad ? { error: "Unable to extract something" } : {}));
    await site(playlist(all(true)));
    expect(await downloadRuns().start(project, "run-1", PLAYLIST, { since: dayAgo(5), transcribe: false }, control())).toMatchObject({ state: "finished", total: 7, done: 6, failed: 1 });
    // Out of the playlist, still on its maker's channel.
    await site([playlist(all(false).filter((x) => x.id !== id(9))), channel(all(false))]);
    const before = questions().length;
    expect(await downloadRuns().resume(project, "run-1", "researcher", control())).toMatchObject({ state: "finished", total: 6, done: 6, failed: 0 });
    expect(questions().slice(before)).toEqual([id(9)]);
    expect(downloads()).not.toContain(id(9));
    expect(await saved()).toEqual(ids(0, 6));
  });

  it("429 or a lost connection at a question: nothing stored, the run pauses or fails with that reason, the estimate says it", async () => {
    const opts = { ...SHORTS, since: dayAgo(5) };
    await site(channel(shorts(30, () => ({ error: "limited" }))));
    expect(await estimate(CHANNEL, opts)).toEqual({ status: "rate-limited", count: 0, errorCode: "RATE_LIMITED" });
    expect(await run(CHANNEL, opts)).toMatchObject({ status: "paused-rate-limited", created: 0, reason: plainReason("RATE_LIMITED_PAUSED") });
    expect(waits).toEqual([60_000, 120_000, 240_000]);
    await site(channel(shorts(30, () => ({ error: "network" }))));
    expect(await estimate(CHANNEL, opts)).toEqual({ status: "failed", count: 0, errorCode: "NETWORK_LOST" });
    expect(await run(CHANNEL, opts)).toMatchObject({ status: "failed", created: 0, errorCode: "NETWORK_LOST", reason: plainReason("NETWORK_LOST") });
    expect(repo.listSourceIds(project)).toEqual([]);
  });

  it("the limit falls in the middle of the questions: one list request, no question twice but the refused one, and the run still finishes", async () => {
    // Questions 8, 9 and 12 are refused: a wait, a longer one, and after an answer the shortest again.
    atQuestion = (n) => site(channel(shorts(60, () => ([8, 9, 12].includes(n) ? { error: "limited" } : {}))));
    await site(channel(shorts(60)));
    expect(await run(CHANNEL, { ...SHORTS, since: dayAgo(12) })).toMatchObject({ status: "completed", created: 13, failed: 0 });
    expect(await saved()).toEqual(ids(0, 13));
    expect(waits).toEqual([60_000, 120_000, 60_000]);
    expect(lists().length).toBe(1);
    const q = questions();
    expect([q[8], q[9], q[12]]).toEqual([q[7], q[7], q[11]]); // the refused ones, asked again
    expect(new Set(q).size).toBe(q.length - 3);
  });

  it("a run that paused goes on where it stopped", async () => {
    const opts = { ...SHORTS, since: dayAgo(12) };
    atQuestion = (n) => site(channel(shorts(60, () => (n >= 8 ? { error: "limited" } : {}))));
    await site(channel(shorts(60)));
    expect(await run(CHANNEL, opts)).toMatchObject({ status: "paused-rate-limited", created: 0 });
    const answered = questions().slice(0, 7);
    expect(new Set(questions()).size).toBe(8);
    atQuestion = undefined;
    await site(channel(shorts(60)));
    const before = questions().length;
    expect(await run(CHANNEL, opts)).toMatchObject({ status: "completed", created: 13, failed: 0 });
    expect(questions().slice(before).filter((q) => answered.includes(q))).toEqual([]);
  });

  it("three refusals in a row: a post that answered is asked again; it answers, the questions go on; it does not, they end; ten from the start end them", async () => {
    const opts = { since: dayAgo(100) };
    const other = { error: "Sign in to confirm you're not a bot" };
    // A playlist of Shorts: no date in the list and no order, so each is asked in turn.
    await site(playlist(shorts(14, (n) => (n >= 1 && n <= 4 ? other : {}))));
    expect(await run(PLAYLIST, opts)).toMatchObject({ status: "completed", created: 10, failed: 4 });
    expect(questions().slice(0, 7)).toEqual([id(0), id(1), id(2), id(3), id(0), id(4), id(5)]);

    let before = questions().length;
    project = (await repo.createProject({ name: "Q", governanceYaml: GOV, encryption: { enabled: false } })).project.id;
    atQuestion = (n) => site(playlist(shorts(14, () => (n > before + 1 ? other : {}))));
    expect(await run(PLAYLIST, opts)).toMatchObject({ status: "failed", created: 0, errorCode: "LOGIN_REQUIRED" });
    expect(questions().slice(before)).toEqual([id(0), id(1), id(2), id(3), id(0)]);

    before = questions().length;
    project = (await repo.createProject({ name: "R", governanceYaml: GOV, encryption: { enabled: false } })).project.id;
    atQuestion = undefined;
    await site(playlist(shorts(14, () => ({ error: "Unable to extract something" }))));
    expect(await run(PLAYLIST, opts)).toMatchObject({ status: "failed", created: 0, errorCode: "EXTRACTOR_ERROR" });
    expect(questions().slice(before)).toEqual(ids(0, 10));
    expect(repo.listSourceIds(project)).toEqual([]);
  });

  it("a Stop while dates are asked ends the run as stopped, nothing stored", async () => {
    const stop = new AbortController();
    atQuestion = (n) => void (n === 3 && stop.abort());
    await site(channel(shorts(60)));
    expect(await run(CHANNEL, { ...SHORTS, since: dayAgo(12) }, { listStop: stop.signal })).toMatchObject({ status: "stopped", created: 0, reason: plainReason("RUN_STOPPED") });
    expect(questions().length).toBe(3);
    expect(repo.listSourceIds(project)).toEqual([]);
  });
});
