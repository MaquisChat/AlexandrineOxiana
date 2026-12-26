/**
 * Decision 38 (b), task 1, through the service: the unencrypted working copies a crash left behind go at the next start,
 * whatever has become of the library; the start does not wait for it, an opening of a library for writing does; and the
 * screens are told where a project's copies lie, for their notice.
 *
 * The app that crashes is a real second process, killed in the middle of a transcription of an ENCRYPTED project
 * (packages/library/src/working-copies-testing.ts). Every test has a temporary place of its own.
 */
import { rename } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkerClient, deviceDeps } from "@ao/library";
import type { Project, SourceFile } from "@ao/core";
import { PASS, addSource, makeKit, makeProject, scratchFile, type Kit } from "../../../packages/library/src/export/test-kit.js";
import { workingCopySeams } from "../../../packages/library/src/working-copies.js";
import { heldHelper, ownTempPlace, readable, secondApp, type HeldHelper, type OwnTempPlace, type SecondApp } from "../../../packages/library/src/working-copies-testing.js";
import { createService, type LibraryService, type ServiceOptions, type WorkerProvider } from "./server.js";
import { workerClientFor } from "./state.js";

const fsHooks = vi.hoisted(() => ({
  /** A removal (`fs/promises` rm) of a path it matches is refused (EPERM). */
  refuse: undefined as undefined | ((path: string) => boolean),
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const rm = (async (path: unknown, ...rest: unknown[]) => {
    if (fsHooks.refuse?.(String(path))) throw Object.assign(new Error(`EPERM: operation not permitted, unlink '${String(path)}'`), { code: "EPERM", path: String(path) });
    return (real.rm as (...a: unknown[]) => Promise<void>)(path, ...rest);
  }) as typeof real.rm;
  return { ...real, default: { ...real, rm }, rm };
});

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const GOV = (residency = "") => `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2020-01-01
captureMethods: [manual_upload]
${residency}`;
const IN_MARK = "FR825S-input-bytes-Lw2Yb6";
const OUT_MARK = "FR825S-output-words-Gc9Pf4";

let kit: Kit;
let temp: OwnTempPlace;
let helper: HeldHelper;
let app: SecondApp | undefined;
let svc: LibraryService | undefined;
let logs = "";
const releases: Array<() => void> = [];

beforeEach(async () => {
  kit = await makeKit("ao-fr825-service-copies-");
  temp = ownTempPlace(kit.tmp);
  helper = await heldHelper(OUT_MARK);
  logs = "";
});
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  fsHooks.refuse = undefined;
  workingCopySeams.beforeClearing = undefined;
  workingCopySeams.locationEnv = undefined;
  await app?.kill();
  app = undefined;
  for (const j of helper.jobs) j.released = true;
  await svc?.close();
  svc = undefined;
  await helper.close();
  temp.restore();
  await kit.close();
});

const provider = (): WorkerProvider => ({
  start: async () => ({
    clientFor: (repo, index) => workerClientFor(WorkerClient, helper.endpoint, repo, index),
    versions: async () => ({}),
    updateTools: async () => ({ ytDlp: { old: null, new: null, managed: false }, galleryDl: { version: null, pinned: true } }),
    stop: async () => {},
  }),
});

async function start(over: Partial<ServiceOptions> = {}): Promise<void> {
  const logStream = new Writable({ write: (c, _e, cb) => ((logs += String(c)), cb()) });
  svc = await createService({ token: TOKEN, deps: { ...deviceDeps(join(kit.tmp, "service-config")), settleMs: 0 }, worker: null, logStream, pairing: { confirmPerMinute: 100 }, ...over });
}

async function call(r: { method?: "GET" | "POST"; url: string; body?: unknown }) {
  const res = await svc!.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { ...auth, ...(r.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(r.body !== undefined ? { payload: JSON.stringify(r.body) } : {}),
  });
  let json: any;
  try {
    json = res.json();
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, json, body: res.body };
}

async function until(fn: () => Promise<boolean> | boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end && !(await fn())) await new Promise((r) => setTimeout(r, 20));
}

/** The library's folder, wherever a test has put it. */
let library: string;
/** Every file with the recording or the helper's words in the clear: in the temporary place, and in the library. */
const everywhere = async () => [...(await readable(temp.dir, [IN_MARK, OUT_MARK])), ...(await readable(library, [IN_MARK, OUT_MARK]))];

/** The app was killed in the middle of a transcription of an encrypted project, on the computer called `host`; the library is closed. */
async function crashed(host = hostname()): Promise<{ project: Project; recording: SourceFile }> {
  const project = await makeProject(kit, GOV(), true);
  const recording = await addSource(kit, project, {
    type: "interview",
    title: "Interview",
    identifiable: true,
    files: [{ path: await scratchFile(kit, "interview.mp3", `RAW ${IN_MARK}`), role: "original", handling: "copy" }],
  });
  await kit.lib.close();
  library = kit.lib.root;
  app = await secondApp({ scratch: kit.tmp, temporary: temp.dir, root: kit.lib.root, project: project.id, source: recording.source.id, passphrase: PASS, hostname: host, helper });
  await app.kill();
  expect(await everywhere()).toHaveLength(3); // the recording, the words twice
  return { project, recording };
}

describe("decision 38 (b), service: what a crash left goes at the next start, whatever has become of the library", () => {
  it("the library is not opened", async () => {
    await crashed();
    await start();
    await until(async () => (await everywhere()).length === 0, 10_000);
    expect(await everywhere()).toEqual([]);
  }, 120_000);

  it("the library opens for reading only (another computer holds it)", async () => {
    await crashed("another-computer");
    await start();
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: library } })).json).toMatchObject({ mode: "read-only" });
    await until(async () => (await everywhere()).length === 0, 10_000);
    expect(await everywhere()).toEqual([]);
  }, 120_000);

  it("the library is not there", async () => {
    await crashed();
    library = join(kit.tmp, "Taken away");
    await rename(kit.lib.root, library);
    await start();
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: kit.lib.root } })).status).toBeGreaterThanOrEqual(400);
    await until(async () => (await everywhere()).length === 0, 10_000);
    expect(await everywhere()).toEqual([]);
  }, 120_000);
});

describe("decision 38 (b), service: who waits for the clearing", () => {
  it("the start does not; an opening for writing does, so that \"Destroy raw data\" after a crash leaves no readable copy", async () => {
    const { project, recording } = await crashed();
    let clearing = false;
    let go!: () => void;
    const held = new Promise<void>((r) => (go = r));
    releases.push(go);
    workingCopySeams.beforeClearing = async () => {
      clearing = true;
      await held;
    };
    await start();
    await until(() => clearing, 5_000);
    expect(clearing, "the start began a clearing").toBe(true);
    expect((await call({ url: "/libraries" })).status).toBe(200); // the app is up, the copies still there
    expect(await everywhere()).toHaveLength(3);
    let opened = false;
    const opening = call({ method: "POST", url: "/libraries/open", body: { path: library } }).finally(() => (opened = true));
    await new Promise((r) => setTimeout(r, 700));
    expect(opened, "the opening waits").toBe(false);
    go();
    expect((await opening).json).toMatchObject({ mode: "read-write" });
    expect(await everywhere()).toEqual([]);

    expect((await call({ method: "POST", url: `/projects/${project.id}/unlock`, body: { secret: PASS } })).status).toBe(200);
    const r = await call({ method: "POST", url: `/projects/${project.id}/retention/destroy`, body: { assetIds: [recording.assets[0]!.id], confirm: true } });
    expect(r.status, r.body).toBe(200);
    expect(await everywhere()).toEqual([]);
  }, 120_000);

  it("a removal the system refuses is tried again at the next opening; the log is told how many, and no place", async () => {
    await crashed();
    fsHooks.refuse = (p) => p.includes("ao-copies-") || p.startsWith(join(library, ".tmp", "worker-"));
    await start();
    await until(() => logs.includes("leftovers"), 5_000);
    const line = logs.split("\n").find((l) => l.includes("leftovers"));
    expect(line).toBeDefined();
    expect(JSON.parse(line!)).toMatchObject({ level: 40, leftovers: 1, msg: "working copies in the private folder could not be removed; the next clearing tries again" });
    expect(await everywhere()).toHaveLength(3);
    fsHooks.refuse = undefined;
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: library } })).status).toBe(200);
    expect(await everywhere()).toEqual([]);
    for (const place of [temp.dir, "ao-copies-"]) expect(logs).not.toContain(place);
  }, 120_000);
});

describe("decision 38 (b), service: the screens are told whose working copies lie in the private folder", () => {
  it("an encrypted project says so, and each of its transcriptions; a project that is not encrypted, or whose copies stay in the library's folder (design paper, section 6), does not; one that is run again after a lock says the same", async () => {
    library = join(kit.tmp, "Second");
    await start({ worker: provider(), autoStartWorker: true });
    expect((await call({ method: "POST", url: "/libraries", body: { path: library, name: "Second" } })).status).toBe(200);
    // The library is on a drive: that alone changes nothing.
    workingCopySeams.locationEnv = { homeDir: "/home/person", platform: "linux", mounts: [{ path: "/", removable: false, network: false }, { path: temp.dir.replace(/\/temporary$/, ""), removable: true, network: false }], mountsKnown: true };
    const make = async (name: string, governanceYaml: string, encrypted: boolean) => {
      const r = await call({ method: "POST", url: "/projects", body: { name, governanceYaml, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } } });
      expect(r.status, r.body).toBe(200);
      return r.json.project.id as string;
    };
    const ids = {
      sealed: await make("Sealed", GOV(), true),
      open: await make("Open", GOV(), false),
      stays: await make("Stays", GOV("residency:\n  allowed: [removable]\n"), true),
    };
    const listed = (await call({ url: "/projects" })).json.projects as Array<{ id: string; privateCopies?: boolean }>;
    const told = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, listed.find((p) => p.id === id)!.privateCopies ?? "not said"]));
    expect(told).toEqual({ sealed: true, open: "not said", stays: "not said" });

    await until(() => !!svc!.state.session?.workerClient, 20_000);
    kit.repo = svc!.state.session!.repo; // `addSource` stores through the service's own library
    for (const [k, projectId] of Object.entries(ids)) {
      const before = helper.jobs.length;
      const sf = await addSource(kit, { id: projectId } as Project, { type: "interview", title: "Interview", identifiable: true, files: [{ path: await scratchFile(kit, "talk.mp3", `RAW ${IN_MARK}`), role: "original", handling: "copy" }] });
      const started = await call({ method: "POST", url: `/projects/${projectId}/sources/${sf.source.id}/transcribe`, body: { model: "tiny" } });
      expect(started.status, started.body).toBe(202);
      await until(() => (helper.jobs[before]?.polls ?? 0) > 0, 20_000);
      // The helper has been asked; the service says "running" once it has taken in the answer.
      await until(async () => (await call({ url: `/projects/${projectId}/sources/${sf.source.id}/transcription` })).json.job?.status === "running", 20_000);
      const expected = k === "sealed" ? { privateCopy: true } : {};
      const shown = [
        (await call({ url: `/projects/${projectId}/sources/${sf.source.id}/transcription` })).json.job as Record<string, unknown>,
        ((await call({ url: "/jobs" })).json.transcriptions as Array<Record<string, unknown>>).find((t) => t.projectId === projectId)!,
      ];
      expect([k, ...shown.map((j) => ({ status: j.status, ...("privateCopy" in j ? { privateCopy: j.privateCopy } : {}) }))]).toEqual([k, { status: "running", ...expected }, { status: "running", ...expected }]);
      // What is said is where the copy lies.
      expect([k, helper.jobs[before]!.body.output.startsWith(join(temp.dir, "ao-copies-"))]).toEqual([k, k === "sealed"]);
      if (k !== "open") {
        // Locked and unlocked in the middle: the transcription is run again, and says the same of its new copy.
        expect((await call({ method: "POST", url: `/projects/${projectId}/lock` })).status).toBe(200);
        expect((await call({ method: "POST", url: `/projects/${projectId}/unlock`, body: { secret: PASS } })).status).toBe(200);
        await until(() => (helper.jobs[before + 1]?.polls ?? 0) > 0, 20_000);
        const again = async () => ((await call({ url: "/jobs" })).json.transcriptions as Array<Record<string, unknown>>).find((t) => t.projectId === projectId && t.status === "running");
        await until(async () => !!(await again()), 20_000);
        expect([k, (await again())?.privateCopy]).toEqual([k, k === "sealed" ? true : undefined]);
        expect([k, helper.jobs[before + 1]!.body.output.startsWith(join(temp.dir, "ao-copies-"))]).toEqual([k, k === "sealed"]);
      }
      for (const j of helper.jobs.slice(before)) j.released = true;
      await until(async () => ((await call({ url: "/jobs" })).json.transcriptions as unknown[]).length === 0, 20_000);
    }
  }, 120_000);
});
