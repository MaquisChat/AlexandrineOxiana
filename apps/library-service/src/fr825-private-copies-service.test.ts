/**
 * Decision 38 (b), task 1, through the service: the unencrypted working copies a crash left behind go at the next start,
 * whatever has become of the library; the start does not wait for it, an opening of a library for writing does.
 *
 * The app that crashes is a real second process, killed in the middle of a transcription of an ENCRYPTED project
 * (packages/library/src/working-copies-testing.ts). Every test has a temporary place of its own.
 */
import { rename } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceDeps } from "@ao/library";
import type { Project, SourceFile } from "@ao/core";
import { PASS, addSource, makeKit, makeProject, scratchFile, type Kit } from "../../../packages/library/src/export/test-kit.js";
import { workingCopySeams } from "../../../packages/library/src/working-copies.js";
import { heldHelper, ownTempPlace, readable, secondApp, type HeldHelper, type OwnTempPlace, type SecondApp } from "../../../packages/library/src/working-copies-testing.js";
import { createService, type LibraryService } from "./server.js";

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
const GOV = `identifiability:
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
`;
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
  await app?.kill();
  app = undefined;
  for (const j of helper.jobs) j.released = true;
  await svc?.close();
  svc = undefined;
  await helper.close();
  temp.restore();
  await kit.close();
});

async function start(): Promise<void> {
  const logStream = new Writable({ write: (c, _e, cb) => ((logs += String(c)), cb()) });
  svc = await createService({ token: TOKEN, deps: { ...deviceDeps(join(kit.tmp, "service-config")), settleMs: 0 }, worker: null, logStream, pairing: { confirmPerMinute: 100 } });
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
  const project = await makeProject(kit, GOV, true);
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
