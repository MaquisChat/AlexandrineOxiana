/**
 * FR-837 (Ruling R896 1c): a link capture removes the files it has just stored from its work folder at once.
 *
 * A capture downloads into `<library>/.tmp/capture-<uuid>/`; before FR-837 the whole folder stayed until the very end of
 * the capture, after the captions and the capture's own transcription (minutes for a long recording). Now the files the
 * source was stored from (`inputs[].path`: the media, the thumbnail, the stripped snapshot) are removed from the folder as
 * soon as `createSourcePreAuthorized` has returned; what is not stored yet (the captions, the transcription's output)
 * stays until it is stored, as before.
 *
 * The capture's transcription is held: its `submit` never answers until the test lets it go (it then fails as a worker
 * that is not running), through a wrapper of the worker client the capture is given. The download itself runs through the
 * in-process stand-in worker and the fake downloader, as in link-capture.test.ts.
 */
import { delimiter, join } from "node:path";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { createLibrary, type Library } from "../library.js";
import type { Repo } from "../repo/index.js";
import { openTestRepo } from "../repo/testing.js";
import { WorkerClient, WorkerUnavailableError, type WorkerJob } from "../worker-client.js";
import { createLinkCapture } from "./link-capture.js";
import { FAKE_TOOLS_DIR, startToolWorker, type ToolWorker } from "./testing.js";

const FAST = 2 ** 10;
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
captureMethods: [downloader, manual_upload]
`;
const YT = "https://www.youtube.com/watch?v=aoTest00001&si=trackme&utm_source=share";

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let handle: IndexHandle;
let worker: ToolWorker;
let client: WorkerClient;
const savedEnv = { PATH: process.env.PATH, FAKE_TOOL_MODE: process.env.FAKE_TOOL_MODE, FAKE_ARGV_FILE: process.env.FAKE_ARGV_FILE, FAKE_FIXTURE: process.env.FAKE_FIXTURE };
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
  tmp = await mkdtemp(join(tmpdir(), "ao-fr837-capture-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  handle = new IndexHandle(lib.root);
  repo = await openTestRepo(lib, ring, { scryptN: FAST, actor: "tester", index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
  process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedEnv.PATH ?? ""}`;
  delete process.env.FAKE_TOOL_MODE;
  delete process.env.FAKE_ARGV_FILE;
  delete process.env.FAKE_FIXTURE;
  worker = await startToolWorker();
  client = new WorkerClient({ repo, worker, index: { db: handle.db }, pollMs: 5 });
});
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  await client.close();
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
  return out;
}

/** The worker client the capture is given: its transcription never answers until `go` opens (then: not running). */
function heldTranscription(go: Promise<void>, reached: () => void): WorkerClient {
  return new Proxy(client, {
    get(target, key) {
      if (key === "submit") {
        return async (projectId: string, job: WorkerJob) => {
          if (job.type === "audio.transcribe") {
            reached();
            await go;
            throw new WorkerUnavailableError("the media helper is not running");
          }
          return target.submit(projectId, job);
        };
      }
      const v = Reflect.get(target, key, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

describe("FR-837 (R896 1c): a link capture's stored files leave its work folder as soon as they are stored", () => {
  it("C1. a capture held in its own transcription: no file in capture-<uuid>/ holds the bytes of a stored original (the media, the thumbnail, the snapshot); the captions are still stored afterwards, as before", async () => {
    const { project: p } = await repo.createProject({ name: "Cap", governanceYaml: GOV, encryption: { enabled: false } });
    const inTranscription = gate();
    const go = gate();
    const capture = createLinkCapture({ repo, worker: heldTranscription(go.opened, inTranscription.open), index: handle });
    const out = capture.captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" });
    await inTranscription.opened;

    const dirs = (await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("capture-"));
    expect(dirs).toHaveLength(1);
    const work = join(lib.root, ".tmp", dirs[0]!);
    const [sid] = repo.listSourceIds(p.id);
    const sf = await repo.getSource(p.id, sid!);
    const originals = sf.assets.filter((a) => a.role === "original");
    expect(originals.map((a) => a.kind).sort()).toEqual(["platform-metadata", "thumbnail", "video"]);
    const stored = await Promise.all(originals.map((a) => readFile(join(lib.root, ...a.path.split("/")))));
    const left = await walk(work);
    const copies: string[] = [];
    for (const rel of left) {
      const b = await readFile(join(work, rel));
      if (stored.some((s) => s.equals(b))) copies.push(rel);
    }
    expect(copies).toEqual([]);
    // What is not stored as an original stays (the captions file, stored by now as a derived file, among it).
    expect(left.some((f) => f.endsWith(".vtt"))).toBe(true);

    go.open();
    const r = await out;
    expect(r).toMatchObject({ status: "created", sourceId: sid });
    const after = await repo.getSource(p.id, sid!);
    expect(after.assets.filter((a) => a.kind === "platform-captions")).toHaveLength(1);
    expect((await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("capture-"))).toEqual([]);
  });
});
