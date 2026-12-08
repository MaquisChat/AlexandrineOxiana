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
import { link, mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onTestFinished } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { createLibrary, type Library } from "../library.js";
import type { Repo } from "../repo/index.js";
import { openTestRepo } from "../repo/testing.js";
import { destroyRaw, retentionSeams } from "../retention.js";
import { WorkerClient, WorkerUnavailableError, type WorkerJob } from "../worker-client.js";
import { createLinkCapture } from "./link-capture.js";
import { FAKE_TOOLS_DIR, startToolWorker, type ToolWorker } from "./testing.js";

const fsHooks = vi.hoisted(() => ({
  /** Awaited before a removal (`fs/promises` rm) of the path it matches. */
  beforeRm: undefined as undefined | ((path: string) => Promise<void> | undefined),
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const rm = (async (path: unknown, ...rest: unknown[]) => {
    await fsHooks.beforeRm?.(String(path));
    return (real.rm as (...a: unknown[]) => Promise<void>)(path, ...rest);
  }) as typeof real.rm;
  return { ...real, default: { ...real, rm }, rm };
});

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
  fsHooks.beforeRm = undefined;
  retentionSeams.betweenPlanAndChange = undefined;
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

/** The files in `work` whose bytes are those of one of the stored assets. */
async function copiesIn(work: string, assets: Array<{ path: string }>): Promise<string[]> {
  const stored = await Promise.all(assets.map((a) => readFile(join(lib.root, ...a.path.split("/")))));
  const copies: string[] = [];
  for (const rel of await walk(work)) {
    const b = await readFile(join(work, rel));
    if (stored.some((s) => s.equals(b))) copies.push(rel);
  }
  return copies;
}

describe("FR-837 (R896 1c): a link capture's stored files leave its work folder as soon as they are stored", () => {
  it("C1. a capture held in its own transcription: no file in capture-<uuid>/ holds the bytes of a stored original (the media, the thumbnail, the snapshot) nor of the stored captions (Ruling B); the source has its platform captions afterwards, as before", async () => {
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
    expect(sf.assets.filter((a) => a.kind === "platform-captions")).toHaveLength(1);
    expect(await copiesIn(work, sf.assets)).toEqual([]);

    go.open();
    const r = await out;
    expect(r).toMatchObject({ status: "created", sourceId: sid });
    const after = await repo.getSource(p.id, sid!);
    expect(after.assets.filter((a) => a.kind === "platform-captions")).toHaveLength(1);
    expect((await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("capture-"))).toEqual([]);
  });

  it("C2 (Ruling B). a capture whose transcription has been stored, held at the end (before its folder's removal): no file in capture-<uuid>/ holds the bytes of a stored transcript, caption or original", async () => {
    const { project: p } = await repo.createProject({ name: "Cap", governanceYaml: GOV, encryption: { enabled: false } });
    const atEnd = gate();
    const go = gate();
    fsHooks.beforeRm = (path) => {
      if (!/[/\\]capture-[^/\\]+$/u.test(path)) return undefined;
      atEnd.open();
      return go.opened;
    };
    const capture = createLinkCapture({ repo, worker: client, index: handle });
    const out = capture.captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" });
    await atEnd.opened;
    const [dir] = (await readdir(join(lib.root, ".tmp"))).filter((n) => n.startsWith("capture-"));
    const [sid] = repo.listSourceIds(p.id);
    const sf = await repo.getSource(p.id, sid!);
    expect(sf.assets.filter((a) => a.kind === "transcript")).toHaveLength(2);
    expect(await copiesIn(join(lib.root, ".tmp", dir!), sf.assets)).toEqual([]);
    go.open();
    expect(await out).toMatchObject({ status: "created", sourceId: sid });
  });

  it("C3 (Ruling B, 1e). a destruction in progress in the project when the captions are stored: their copy is overwritten (a hard link taken beforehand reads zeros over its full length)", async () => {
    const { project: p } = await repo.createProject({ name: "Cap", governanceYaml: GOV, encryption: { enabled: false } });
    const otherFile = join(tmp, "other.mp3");
    await writeFile(otherFile, "RAW other recording FR837-capture-other-Hz6Pq1");
    const other = await repo.createSource(
      p.id,
      {
        projectIds: [p.id],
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
    const planned = gate();
    const change = gate();
    retentionSeams.betweenPlanAndChange = async () => {
      planned.open();
      await change.opened;
    };
    let destroying: Promise<unknown> | undefined;
    let captionLink: { link: string; size: number } | undefined;
    const real = repo.addDerivedAsset.bind(repo);
    vi.spyOn(repo, "addDerivedAsset").mockImplementation(async (...a: Parameters<typeof repo.addDerivedAsset>) => {
      const input = a[2] as { fromPath: string; kind: string };
      if (input.kind === "platform-captions" && !captionLink) {
        const into = join(tmp, "links", randomUUID());
        await mkdir(into, { recursive: true });
        await link(input.fromPath, join(into, "captions"));
        captionLink = { link: join(into, "captions"), size: (await readFile(input.fromPath)).length };
        destroying = destroyRaw(repo, p.id, [other.assets[0]!.id], "tester").then(
          (v) => v,
          (e: unknown) => e,
        );
        await planned.opened;
      }
      return real(...a);
    });
    const inTranscription = gate();
    const go = gate();
    const capture = createLinkCapture({ repo, worker: heldTranscription(go.opened, inTranscription.open), index: handle });
    const out = capture.captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" });
    await inTranscription.opened;
    const b = await readFile(captionLink!.link);
    expect(b.length === captionLink!.size && b.length > 0 && b.every((x) => x === 0)).toBe(true);
    change.open();
    expect(await destroying).toMatchObject({ certificate: expect.anything() });
    go.open();
    expect(await out).toMatchObject({ status: "created" });
  });
});

describe("FR-837 (R906 2, 1f): a removal that fails does not fail the capture", () => {
  it("F2. every removal of a file in capture-<uuid>/ fails (EACCES): the capture answers exactly as when they work (created, the same kinds of files and bytes stored); nothing is left unhandled", async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown) => void unhandled.push(e);
    process.on("unhandledRejection", on);
    process.on("uncaughtException", on);
    onTestFinished(() => {
      process.off("unhandledRejection", on);
      process.off("uncaughtException", on);
    });
    const capture = createLinkCapture({ repo, worker: client, index: handle });
    const once = async (name: string) => {
      const { project: p } = await repo.createProject({ name, governanceYaml: GOV, encryption: { enabled: false } });
      // A capture that throws is an answer too (compared below, not let through).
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
    const works = await once("Works");
    let failed = 0;
    fsHooks.beforeRm = (path) => {
      // A file inside a capture's folder (not the folder itself, removed at the capture's end).
      if (!/[/\\]capture-[^/\\]+[/\\].+/u.test(path)) return undefined;
      failed++;
      return Promise.reject(Object.assign(new Error("EACCES: permission denied, rm"), { code: "EACCES" }));
    };
    const fails = await once("Fails");
    expect(failed).toBeGreaterThan(0);
    expect(fails).toEqual(works);
    expect(works.answer).toMatchObject({ status: "created", sourceId: true });
    expect(works.stored.filter((s) => s.includes("/transcript/"))).toHaveLength(2);
    expect(unhandled).toEqual([]);
  });
});
