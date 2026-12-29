/**
 * FR-1207 (4): the three other files of this computer after a finished split move (some projects stay behind).
 * None of them is kept by a library's number, so a split carries nothing over; these tests pin what follows:
 * - `last-library.json` holds one library id. The half that moves keeps the old id and is the library open after the
 *   split, so the next start reopens it at its new place; once the half that stayed is opened, the next start
 *   reopens that half.
 * - `find-screen.json` and `extension-pairings.json` are left byte for byte by a split and by opening either half.
 *   The synthetic pairing is one of a known synthetic token, so the service itself is asked whether the browser is
 *   still paired: after the start, after the split, after opening the half that stayed, and after a restart.
 *   The service gives the remembered project as stored in either half; the screen is what declines a project the
 *   open library does not hold (packages/ui/src/screens/FindAcquire.tsx, `holds`; FindAcquire.test.tsx, "a stale
 *   remembered project falls back to the first unlocked one").
 * Not covered here: a split with an encrypted or locked project (none of the three files depends on a project's
 * encryption), and a finished split whose new place could not be opened (no seam for it without product code).
 * Tests only; the helpers are copies of the file-local ones in move-finish.test.ts.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deviceDeps, type Deps } from "@ao/library";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
`;
/** A synthetic browser's token (never a real one); the pairings file holds its SHA-256, as the service stores it. */
const EXT_TOKEN = "synthetic-extension-token-0123456789abcdef";
const PAIRING_ID = "synthetic-pairing-1";
/** A synthetic pairing: a usable entry needs a token hash and an extension origin (auth.ts, usablePairings). */
const PAIRINGS = JSON.stringify({
  v: 1,
  extensions: [
    {
      id: PAIRING_ID,
      origin: `chrome-extension://${"abcdefghijklmnop".repeat(2)}`,
      tokenSha256: createHash("sha256").update(EXT_TOKEN).digest("hex"),
      pairedAt: "2026-01-02T03:04:05.000Z",
    },
  ],
});
/** Whether the running service still takes the synthetic browser for paired (its memory, not the file). */
const pairedNow = () => svc!.pairing.extensionFor(EXT_TOKEN)?.id;

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;

async function start(over: Partial<ServiceOptions> = {}): Promise<LibraryService> {
  svc = await createService({ token: TOKEN, deps, worker: null, logLevel: "silent", ...over });
  return svc;
}
async function restart(over: Partial<ServiceOptions> = {}): Promise<LibraryService> {
  await svc?.close();
  svc = undefined;
  return start(over);
}

type Inject = { method?: "GET" | "POST" | "PUT"; url: string; body?: unknown };
async function call(r: Inject) {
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

async function pdf(name: string, title: string): Promise<string> {
  const p = join(tmp, "in", name);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, await buildPdf({ title, author: "Ana Souza", lines: [`${title}.`] }));
  return p;
}

/** The move's NDJSON lines. */
async function move(dest: string, excludeProjectIds?: string[]): Promise<any[]> {
  const r = await call({ method: "POST", url: "/libraries/move", body: { dest, attempt: "a1", ...(excludeProjectIds ? { excludeProjectIds } : {}) } });
  return r.body
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}
const lastLine = (lines: any[]) => lines[lines.length - 1];

/** A library with projects Study and Field (to move, with sources) and Kept (to stay, one source); `dest` is where it is to go. */
async function splitLibrary() {
  await start();
  const path = join(tmp, "Lib");
  expect((await call({ method: "POST", url: "/libraries", body: { path, name: "Lib" } })).status).toBe(200);
  const mk = async (name: string, files: string[]) => {
    const p = await call({ method: "POST", url: "/projects", body: { name, governanceYaml: OPEN_GOV, encryption: { enabled: false } } });
    expect(p.status, p.body).toBe(200);
    const id = p.json.project.id as string;
    const paths = await Promise.all(files.map((f) => pdf(f, `${name} notebook ${f}`)));
    const att = await call({ method: "POST", url: `/projects/${id}/attach`, body: { paths } });
    expect(att.status, att.body).toBe(200);
    return id;
  };
  const study = await mk("Study", ["a.pdf", "b.pdf"]);
  const field = await mk("Field", ["f.pdf"]);
  const kept = await mk("Kept", ["k.pdf"]);
  const dest = join(tmp, "Moved", "Lib");
  await mkdir(dirname(dest), { recursive: true });
  return { path, dest, study, field, kept };
}
const names = async () => ((await call({ url: "/projects" })).json.projects as Array<{ name: string }>).map((p) => p.name).sort();
const currentId = async () => (await call({ url: "/libraries" })).json.current?.libraryId as string | undefined;
const lastLibraryFile = async () => JSON.parse(await readFile(join(deps.appConfigDir, "last-library.json"), "utf8")) as unknown;
const rootNow = () => realpath(svc!.state.session!.lib.root);

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1207-device-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
});
afterEach(async () => {
  await svc?.close();
  svc = undefined;
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-1207 (4): last-library.json after a finished split", () => {
  it("after a split, the next start reopens the moved half at its new place", async () => {
    const f = await splitLibrary();
    const oldId = await currentId();
    expect(oldId).toEqual(expect.any(String));
    expect(await lastLibraryFile()).toEqual({ libraryId: oldId });
    expect(lastLine(await move(f.dest, [f.kept])).done).toBe(true);
    // The moved half keeps the number, and is the library open now.
    expect(await currentId()).toBe(oldId);
    expect(await lastLibraryFile()).toEqual({ libraryId: oldId });

    await restart();
    await svc!.state.reopenLast();
    expect(svc!.state.notFound).toBeUndefined();
    expect(svc!.state.session).toBeDefined();
    expect(await currentId()).toBe(oldId);
    expect(await rootNow()).toBe(await realpath(f.dest));
    expect(await names()).toEqual(["Field", "Study"]);
  });

  it("and after the half that stayed was opened, the next start reopens that half", async () => {
    const f = await splitLibrary();
    const oldId = await currentId();
    expect(lastLine(await move(f.dest, [f.kept])).done).toBe(true);
    const opened = await call({ method: "POST", url: "/libraries/open", body: { path: f.path } });
    expect(opened.status, opened.body).toBe(200);
    const stayedId = await currentId();
    expect(stayedId).toEqual(expect.any(String));
    expect(stayedId).not.toBe(oldId);
    expect(await lastLibraryFile()).toEqual({ libraryId: stayedId });

    await restart();
    await svc!.state.reopenLast();
    expect(svc!.state.notFound).toBeUndefined();
    expect(svc!.state.session).toBeDefined();
    expect(await currentId()).toBe(stayedId);
    expect(await rootNow()).toBe(await realpath(f.path));
    expect(await names()).toEqual(["Kept"]);
  });
});

describe("FR-1207 (4): find-screen.json and extension-pairings.json over a finished split", () => {
  it("a split leaves both files byte for byte; the remembered project is still given as stored in either half", async () => {
    // The pairings file is there before the service starts (its read at start writes nothing).
    await mkdir(deps.appConfigDir, { recursive: true });
    await writeFile(join(deps.appConfigDir, "extension-pairings.json"), PAIRINGS);
    const f = await splitLibrary();
    // Kept is the project that will NOT be in the moved half.
    const remembered = { checkEverything: true, projectId: f.kept };
    const put = await call({ method: "PUT", url: "/find/screen", body: remembered });
    expect(put.status, put.body).toBe(200);
    const bytes = async () => ({
      find: (await readFile(join(deps.appConfigDir, "find-screen.json"))).toString("base64"),
      pairings: (await readFile(join(deps.appConfigDir, "extension-pairings.json"))).toString("base64"),
    });
    // The baseline is read after the start and the library's making, so nothing of those is taken for the split's doing.
    const baseline = await bytes();
    expect(JSON.parse(Buffer.from(baseline.find, "base64").toString("utf8"))).toMatchObject(remembered);
    // The pairings file is also the very bytes written before the start: reading it at start writes nothing, so a
    // start that rewrote it the same way every time would show here (the baseline alone would hide it).
    expect(Buffer.from(baseline.pairings, "base64").toString("utf8")).toBe(PAIRINGS);
    expect(pairedNow()).toBe(PAIRING_ID);

    expect(lastLine(await move(f.dest, [f.kept])).done).toBe(true);
    await svc!.state.idle();
    expect(await bytes()).toEqual(baseline);
    expect(pairedNow()).toBe(PAIRING_ID);
    // In the moved half (open now) the service gives the settings as stored, though this half does not hold Kept:
    // the screen declines it (FindAcquire.tsx, `holds`; FindAcquire.test.tsx, the stale remembered project).
    expect(await names()).toEqual(["Field", "Study"]);
    const moved = await call({ url: "/find/screen" });
    expect([moved.status, moved.json]).toEqual([200, remembered]);
    const movedQueue = await call({ url: `/projects/${f.study}/find` });
    expect([movedQueue.status, movedQueue.json.checkEverything]).toEqual([200, true]);

    // The half that stayed: the same answers, and still the same bytes.
    const opened = await call({ method: "POST", url: "/libraries/open", body: { path: f.path } });
    expect(opened.status, opened.body).toBe(200);
    await svc!.state.idle();
    expect(await names()).toEqual(["Kept"]);
    const stayed = await call({ url: "/find/screen" });
    expect([stayed.status, stayed.json]).toEqual([200, remembered]);
    const stayedQueue = await call({ url: `/projects/${f.kept}/find` });
    expect([stayedQueue.status, stayedQueue.json.checkEverything]).toEqual([200, true]);
    expect(await bytes()).toEqual(baseline);
    expect(pairedNow()).toBe(PAIRING_ID);

    // A start after it all reads the same pairing and the same settings.
    await restart();
    expect(await bytes()).toEqual(baseline);
    expect(pairedNow()).toBe(PAIRING_ID);
    expect((await call({ url: "/find/screen" })).json).toEqual(remembered);
  });
});
