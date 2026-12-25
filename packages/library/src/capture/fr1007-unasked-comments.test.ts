/**
 * FR-1007: for a reel (nobody signed in) yt-dlp sends people's comments whether they were asked for or not. They are stored
 * only when asked for. The worker takes them out; here a worker that leaves them in stands behind the library's own lock.
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { createLibrary, type Library } from "../library.js";
import type { Repo } from "../repo/index.js";
import { openTestRepo } from "../repo/testing.js";
import { WorkerClient } from "../worker-client.js";
import { createLinkCapture, type LinkCapture } from "./link-capture.js";
import { stripSnapshot } from "./snapshot.js";
import { FAKE_TOOLS_DIR, startToolWorker, type ToolWorker } from "./testing.js";

const GOV = `identifiability:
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
const ID = "CfAkEReEl01";
const REEL = `https://www.instagram.com/reel/${ID}/`;
const PROFILE = "https://www.instagram.com/fake_photographer/";
const CAPTION = "A made-up reel at the harbour";
const COMMENTS = [
  { id: "101", author: "invented_commenter_one", author_id: "901", text: "An invented first remark", timestamp: 1_767_312_060 },
  { id: "102", author: "invented_commenter_two", author_id: "902", text: "An invented second remark", timestamp: 1_767_312_120 },
];
const PRIVATE_WORDS = ["invented_commenter", "invented first remark", "invented second remark"];

let tmp: string;
let lib: Library;
let handle: IndexHandle;
let repo: Repo;
let worker: ToolWorker;
let client: WorkerClient;
let project: string;
const savedEnv = { PATH: process.env.PATH, FAKE_TOOL_MODE: process.env.FAKE_TOOL_MODE, FAKE_PROFILE_FILE: process.env.FAKE_PROFILE_FILE };

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1007-"));
  const ring = new KeyRing();
  const deps = { clock: () => new Date(), deviceId: "dev-A", hostname: "host-A", pid: process.pid, isPidAlive: () => true, appConfigDir: join(tmp, "config"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {} };
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps);
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester", tz: "UTC", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedEnv.PATH ?? ""}`;
  delete process.env.FAKE_TOOL_MODE;
  process.env.FAKE_PROFILE_FILE = join(tmp, "profile.json");
  await listed(CAPTION);
  worker = await startToolWorker();
  client = new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 });
  project = (await repo.createProject({ name: "P", governanceYaml: GOV, encryption: { enabled: false } })).project.id;
});
afterEach(async () => {
  await client.close();
  await worker.close();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  handle.close();
  await lib.close();
  await rm(tmp, { recursive: true, force: true });
});

/** The profile that shows the reel, with this caption. */
const listed = (caption: string) =>
  writeFile(
    process.env.FAKE_PROFILE_FILE!,
    JSON.stringify({ platform: "instagram", handle: "fake_photographer", displayName: "Fake Photographer", bio: "", links: [], avatar: "https://scontent.example/a.jpg", followers: 1, following: 1, items: [{ id: ID, caption, timestamp: 1_767_312_000 }] }),
  );

async function files(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) out.push(...(e.isDirectory() ? await files(join(dir, e.name)) : [join(dir, e.name)]));
  return out;
}
/** The files of the library, the change log and the records among them, that hold a commenter's name or words. */
async function holding(): Promise<string[]> {
  const out: string[] = [];
  for (const f of await files(lib.root)) {
    const text = (await readFile(f)).toString("latin1");
    if (PRIVATE_WORDS.some((w) => text.includes(w))) out.push(f.slice(lib.root.length + 1));
  }
  return out;
}
const reel = async () => {
  const all = await Promise.all(repo.listSourceIds(project).map((id) => repo.getSource(project, id)));
  return all.find((sf) => sf.source.identifiers.platformPostId === ID)!;
};
const stored = (path: string) => readFile(join(lib.root, ...path.split("/")), "utf8");

/** The list names the reel by its own address, as Instagram does; with `details`, every details file is changed by it. */
function captureWith(details?: (info: Record<string, unknown>) => Record<string, unknown>): LinkCapture {
  const changed: WorkerClient = Object.create(client) as WorkerClient;
  changed.submit = async (...args) => {
    const r = await client.submit(...args);
    for (const f of (Array.isArray(r.meta.infoJson) ? r.meta.infoJson : []) as string[]) {
      const info = JSON.parse(await readFile(f, "utf8")) as Record<string, unknown>;
      if (f.endsWith(".info.json")) {
        if (details) await writeFile(f, JSON.stringify(details(info)));
      } else await writeFile(f, JSON.stringify({ ...info, post_url: REEL }));
    }
    return r;
  };
  return createLinkCapture({ repo, worker: changed, index: handle, sleep: async () => {} });
}

it("a reel by its link, by Refresh existing and by the edit check: no stored file, no record and no line of the change log holds a commenter", async () => {
  let caption = CAPTION;
  const capture = captureWith((info) => ({ ...info, description: caption, comments: COMMENTS, parts: [{ comments: COMMENTS }] }));
  expect(await capture.captureUrl(project, REEL, { transcribe: false })).toMatchObject({ status: "created" });
  expect(await holding()).toEqual([]);
  expect(await capture.captureUrl(project, REEL, { transcribe: false, refreshIfExists: true })).toMatchObject({ status: "refreshed" });
  expect(await holding()).toEqual([]);
  expect(await capture.captureProfile(project, PROFILE, { transcribe: false })).toMatchObject({ status: "completed", duplicates: 1 });
  caption = "A made-up reel at the harbour, now with other words";
  await listed(caption);
  expect(await capture.captureProfile(project, PROFILE, { transcribe: false })).toMatchObject({ status: "completed", edited: 1, editsNotChecked: 0 });
  expect(await holding()).toEqual([]);
  const details = (await reel()).assets.filter((a) => a.kind === "platform-metadata");
  expect(details).toHaveLength(3);
  for (const a of details) expect(JSON.parse(await stored(a.path))).toMatchObject({ id: ID, comment_count: 500 });
});

it("a count named comments stays", () => {
  expect(stripSnapshot({ comments: 500, stats: { comments: 3 }, parts: [{ comments: COMMENTS, likes: 2 }] })).toEqual({ comments: 500, stats: { comments: 3 }, parts: [{ likes: 2 }] });
});

it("comments asked for arrive whole", async () => {
  const report = await captureWith().captureProfile(project, PROFILE, { transcribe: false, includeComments: true });
  expect(report).toMatchObject({ status: "completed", created: 1 });
  const { assets } = await reel();
  const [comments, ...more] = assets.filter((a) => a.kind === "platform-comments");
  expect(more).toEqual([]);
  expect(JSON.parse(await stored(comments!.path))).toEqual(COMMENTS);
  const [details] = assets.filter((a) => a.kind === "platform-metadata");
  expect(JSON.parse(await stored(details!.path))).toMatchObject({ comment_count: 500 });
  expect(await stored(details!.path)).not.toContain("invented_commenter");
});
