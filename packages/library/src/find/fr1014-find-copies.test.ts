/**
 * FR-826 (2), FR-1014 (2) (decision 38 b, task 6): the readable copy of a publication that Find fetches, or is handed, for
 * an ENCRYPTED project lies in the private folder of this computer, never in the library's folder; and when
 * `lockProject` has returned nothing readable of it is left, in either place, also when nobody stopped the runner first.
 *
 * Every file under both folders is read. The services and the hosts are undici's MockAgent; the answer of a file's host
 * is given by hand, piece by piece. Every wait is for a state, never for a time.
 */
import { getEventListeners } from "node:events";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { newId, type Project } from "@ao/core";
import { LIBRARY_PAUSE_MS } from "@ao/shared";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildPdf } from "../../../../tests/fixtures/generate.mjs";
import { PASS, makeKit, type Kit } from "../export/test-kit.js";
import { IndexHandle, createIndexSink } from "../index/index.js";
import type { LocationEnv } from "../location.js";
import { HttpClient } from "../lookup/http.js";
import type { Repo } from "../repo/repo.js";
import { readReviewEntries } from "../repo/review.js";
import type { RepoCore } from "../repo/state.js";
import { activeTemp, heldTemp } from "../tmp-registry.js";
import { workingCopySeams } from "../working-copies.js";
import { ownTempPlace, type OwnTempPlace } from "../working-copies-testing.js";
import { fetchFile } from "./fetch-file.js";
import { checkFileAgainstRecord } from "./file-check.js";
import { FREE_COPY_MAX_BYTES } from "./free-copy.js";
import { appendFindEntries, readFindQueue } from "./queue-store.js";
import { FIND_RETRY_DELAYS_MS, FIND_TOOL, createFindRunner, type FindRunner, type HandedFile } from "./runner.js";
import { DEFAULT_SEARCH_SETTINGS, type FindEntry, type FindState, type SearchSettings } from "./types.js";
import type { LibraryAccess } from "./where.js";

/** The check of a file against its record, which a test can hold. */
vi.mock("./file-check.js", async (orig) => {
  const m = await orig<typeof import("./file-check.js")>();
  return { ...m, checkFileAgainstRecord: vi.fn(m.checkFileAgainstRecord) };
});
/** Called before a handed-over file's type is read by its bytes (the take has ended by then). */
const typeSeam: { before?: (path: string) => Promise<void> } = {};
vi.mock("./fetch-file.js", async (orig) => {
  const real = await orig<typeof import("./fetch-file.js")>();
  return {
    ...real,
    fileTypeByBytes: async (...a: Parameters<typeof real.fileTypeByBytes>) => {
      await typeSeam.before?.(a[0]);
      return real.fileTypeByBytes(...a);
    },
  };
});
/** Called once the private folder is known, before the caller hears of it. */
const placeSeam: { found?: () => void } = {};
vi.mock("../working-copies.js", async (orig) => {
  const real = await orig<typeof import("../working-copies.js")>();
  return {
    ...real,
    privateFolder: async (...a: Parameters<typeof real.privateFolder>) => {
      const at = await real.privateFolder(...a);
      placeSeam.found?.();
      return at;
    },
  };
});
/** Called before and after each atomic copy (the held file's sealing is one). */
const copySeam: { before?: (src: string) => void; after?: (src: string) => void } = {};
vi.mock("../fs/atomic.js", async (orig) => {
  const real = await orig<typeof import("../fs/atomic.js")>();
  return {
    ...real,
    copyFileAtomic: async (...a: Parameters<typeof real.copyFileAtomic>) => {
      copySeam.before?.(a[0]);
      const done = await real.copyFileAtomic(...a);
      copySeam.after?.(a[0]);
      return done;
    },
  };
});

const NOW = Date.parse("2026-11-13T10:00:00.000Z");
const GOV = (methods: string, residency = "") => `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: [crossref, openalex]
acquireMethods: [${methods}]
${residency}`;
const FREE = GOV("reference_lookup, free_copy");
/** Rules under which a resting entry stays as it is at a resume (free copies not allowed: nothing is asked). */
const NO_FREE = GOV("reference_lookup, library_access");
const DOI = "10.5555/ao.fr1014.zorblatt";
const TITLE = "Zorblatt Grammar of Habitus";
const FILE = "https://arxiv.org/pdf/2101.00001";
const EZ: LibraryAccess = { kind: "ezproxy-login", base: "https://ezproxy.lib-fr1014.example.edu/login?url=" };
const KEPT = "https://ezproxy.lib-fr1014.example.edu/login";
const INBOX_PATH = "/inbox-of-the-shell/0123456789abcdef0123456789abcdef.pdf";
/** What a readable publication holds, at its start and in its middle; a sealed one holds neither. */
const MARKS = ["%PDF-", "ao-fr1014-readable-mark"];

class FakeTimers {
  now = NOW;
  private seq = 0;
  private readonly pending = new Map<number, { fn: () => void; at: number }>();
  setTimeout = (fn: () => void, ms: number): unknown => {
    this.pending.set(++this.seq, { fn, at: this.now + ms });
    return this.seq;
  };
  clearTimeout = (h: unknown): void => void this.pending.delete(h as number);
  advance(ms: number): void {
    this.now += ms;
    for (const [id, t] of [...this.pending].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at > this.now || !this.pending.delete(id)) continue;
      t.fn();
    }
  }
}

let kit: Kit;
let temp: OwnTempPlace;
let handle: IndexHandle;
let repo: Repo;
let agent: MockAgent;
let http: HttpClient;
let timers: FakeTimers;
let runners: FindRunner[];
let saved: Dispatcher;
let pdf: Buffer;
/** Each request for a file, answered by hand. */
type Asked = { aborted: boolean; piece(b: Buffer): void; end(): void };
let asked: Asked[];
/** Opened at the test's end, so that nothing held outlives it. */
let gates: Array<() => void>;

const answerByHand: Dispatcher.DispatcherComposeInterceptor = () => (_opts, handler) => {
  const h = handler as Dispatcher.DispatchHandler;
  let begun = false;
  const controller = {
    paused: false,
    aborted: false,
    reason: null,
    rawHeaders: null,
    rawTrailers: null,
    pause() {},
    resume() {},
    abort(reason: Error) {
      if (a.aborted) return;
      a.aborted = true;
      h.onResponseError?.(controller as never, reason);
    },
  };
  const a: Asked = {
    aborted: false,
    piece(b) {
      if (a.aborted) return;
      if (!begun) h.onResponseStart?.(controller as never, 200, {}, "OK");
      begun = true;
      h.onResponseData?.(controller as never, b);
    },
    end() {
      if (!a.aborted) h.onResponseEnd?.(controller as never, {});
    },
  };
  h.onRequestStart?.(controller as never, {});
  asked.push(a);
  return true;
};

beforeEach(async () => {
  kit = await makeKit("ao-fr1014-find-");
  temp = ownTempPlace(kit.tmp);
  handle = new IndexHandle(kit.lib.root);
  repo = await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
  timers = new FakeTimers();
  runners = [];
  asked = [];
  gates = [];
  agent = new MockAgent();
  agent.disableNetConnect();
  agent
    .get("https://api.openalex.org")
    .intercept({ path: (p: string) => p.startsWith("/works/doi:"), method: "GET" })
    .reply(200, JSON.stringify({ id: "https://openalex.org/W1", best_oa_location: { is_oa: true, pdf_url: FILE }, locations: [] }), { headers: { "content-type": "application/json" } })
    .persist();
  http = new HttpClient({ libraryRoot: kit.lib.root, dispatcher: agent, clock: () => timers.now, sleep: async () => {}, env: {}, maxRetries: 0 });
  http.setDiskCache(false);
  saved = getGlobalDispatcher();
  setGlobalDispatcher(agent.compose(answerByHand));
  const made = await buildPdf({
    title: TITLE,
    author: "Mirabel Quillfeather",
    lines: [TITLE, "Mirabel Quillfeather", `doi:${DOI}`, "Abstract. A grammar of habitus, invented for these tests, with enough words.", "The study reads how people speak of their habits over many years, drawing on letters and", "interviews kept in family hands, and argues that the words they choose shape what they", "are able to remember of the places they have lived in and of the work they have done there."],
  });
  // The second mark in a comment of the file: what the tool writes is packed and could not be found.
  pdf = Buffer.concat([made, Buffer.from(`\n%${MARKS[1]}\n`)]);
  expect(MARKS.every((m) => pdf.includes(m))).toBe(true);
});
afterEach(async () => {
  copySeam.before = undefined;
  copySeam.after = undefined;
  placeSeam.found = undefined;
  typeSeam.before = undefined;
  workingCopySeams.locationEnv = undefined;
  for (const g of gates) g();
  for (const r of runners) await r.stopAll();
  await http.cacheWritesSettled();
  setGlobalDispatcher(saved);
  await agent.close();
  handle.close();
  temp.restore();
  await kit.close();
});

async function until(what: () => Promise<boolean> | boolean, label: string): Promise<void> {
  const end = Date.now() + 15_000;
  while (!(await what())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  gates.push(open);
  return { wait, open };
}

/** Every file under `dir` that holds one of MARKS, in one step (nothing else runs meanwhile). */
function plainNow(dir: string, base = ""): string[] {
  const out: string[] = [];
  if (!existsSync(join(dir, base))) return out;
  for (const e of readdirSync(join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...plainNow(dir, rel));
    else if (e.isFile() && MARKS.some((m) => readFileSync(join(dir, rel)).includes(m))) out.push(rel);
  }
  return out.sort();
}
const inLibrary = () => plainNow(kit.lib.root);
const inPrivate = () => plainNow(temp.copies());
const findFolders = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith("find-")) : []);
/** Who may enter the work folder in the private folder. */
const modeOf = (eid: string) => (statSync(join(temp.copies(), `find-${eid}`)).mode & 0o777).toString(8);
const names = (eid: string) => [activeTemp.has(`find-${eid}`), heldTemp.has(`find-${eid}`)];
/** The work has ended and left no folder, no empty file and no name; and no listener on the project's stop. */
async function nothingLeft(p: Project, eid: string): Promise<void> {
  const listeners = () => (repo.isUnlocked(p.id) ? getEventListeners(repo.lockStopOf(p.id), "abort").length : 0);
  // The name is given back just before the folder is removed, the listener after it.
  await until(() => !activeTemp.has(`find-${eid}`) && !heldTemp.has(`find-${eid}`) && listeners() === 0 && findFolders(temp.copies()).length === 0, "the work's place to be given back");
  expect([findFolders(temp.copies()), findFolders(join(kit.lib.root, ".tmp")), inPrivate(), inLibrary()]).toEqual([[], [], [], []]);
}

const project = async (gov: string, encrypted = true): Promise<Project> =>
  (await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: gov, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } })).project;
const coreOf = () => (repo as unknown as { core: RepoCore }).core;
const entryOf = async (p: Project, eid: string): Promise<FindEntry> => (await readFindQueue(coreOf(), p.id)).get(eid)!;
const waiting = async (p: Project) => (await readReviewEntries(coreOf(), coreOf().state(p.id))).filter((e) => e.status === "pending");
const heldFiles = (p: Project) => {
  const dir = join(kit.lib.root, repo.getProject(p.id).folder, "find", "held");
  return existsSync(dir) ? readdirSync(dir) : [];
};
/** An entry whose record is made and has no file, as `state`. */
async function entry(p: Project, state: FindState): Promise<FindEntry> {
  const at = new Date(NOW).toISOString();
  const sf = await repo.createSource(
    p.id,
    {
      projectIds: [],
      type: "article-journal",
      title: { variants: [{ lang: "en", kind: "original", value: TITLE }] },
      creators: [{ role: "author", family: "Quillfeather", given: "Mirabel" }],
      issued: "1999",
      identifiers: { doi: DOI },
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    },
    [],
    { provenance: { captureMethod: "reference_lookup", capturedAt: at, tool: { name: FIND_TOOL, version: "0" }, fileHashes: {}, legal: { status: "unknown" }, identifiable: false } },
  );
  const e: FindEntry = { id: newId(), projectId: p.id, typed: "Quillfeather Zorblatt 1999", state, createdAt: at, updatedAt: at, attempts: 0, sourceId: sf.source.id };
  await appendFindEntries(coreOf(), p.id, [e], "add");
  return e;
}
function runner(): FindRunner {
  const settings: SearchSettings = { ...DEFAULT_SEARCH_SETTINGS, copies: DEFAULT_SEARCH_SETTINGS.copies!.map((c) => ({ ...c, on: c.id === "openalex" })) };
  const r = createFindRunner({ repo, index: handle.db, http, settings: async () => settings, checkEverything: () => false, now: () => new Date(timers.now), onChange: () => {}, timers, debug: () => {} });
  runners.push(r);
  return r;
}
/** The copy part at work: its download asked for. */
async function fetching(gov = FREE, encrypted = true): Promise<{ p: Project; r: FindRunner; eid: string }> {
  const p = await project(gov, encrypted);
  const e = await entry(p, "looking-for-copy");
  const r = runner();
  void r.resume(p.id);
  await until(() => asked.length === 1, "the download to be asked for");
  return { p, r, eid: e.id };
}
/** Half of the file has come and is written. */
async function half(folder: string): Promise<void> {
  asked.at(-1)!.piece(pdf.subarray(0, pdf.length - 40));
  await until(() => plainNow(folder).length === 1, "the first bytes to be written");
}
/** Holds the next check of a file until opened. */
function holdCheck(): { begun: () => boolean; open: () => void } {
  const g = gate();
  let begun = false;
  const real = vi.mocked(checkFileAgainstRecord).getMockImplementation()!;
  vi.mocked(checkFileAgainstRecord).mockImplementationOnce(async (...a) => {
    begun = true;
    await g.wait;
    return real(...a);
  });
  return { begun: () => begun, open: g.open };
}
/** An entry whose file has been handed over by the sign-in window. */
async function handedOver(gov = NO_FREE, r = runner(), p?: Project, e?: FindEntry): Promise<{ p: Project; r: FindRunner; eid: string }> {
  const proj = p ?? (await project(gov));
  const eid = (e ?? (await entry(proj, "no-open-copy"))).id;
  const { ticket } = await r.libraryStart(proj.id, eid, EZ);
  expect(r.libraryHandedOver(ticket, "window")).toEqual({ projectId: proj.id, entryId: eid });
  return { p: proj, r, eid };
}
/** The handed file, as the service gives it: written into a new file; `held`: only half of it until opened. */
function handed(held?: { wait: Promise<void> }, whole = pdf): { file: HandedFile; at: () => string | undefined; discarded: () => number } {
  let at: string | undefined;
  let discarded = 0;
  return {
    at: () => at,
    discarded: () => discarded,
    file: {
      async take(_path, to) {
        try {
          const fh = await open(to, "wx", 0o600);
          try {
            await fh.write(whole.subarray(0, held ? 200 : whole.length));
            at = to;
            if (held) {
              await held.wait;
              await fh.write(whole.subarray(200));
            }
          } finally {
            await fh.close();
          }
          return { ok: true, bytes: whole.length };
        } catch {
          return { ok: false, why: "unreadable" };
        }
      },
      async discard() {
        discarded++;
      },
    },
  };
}
const accept = (r: FindRunner, p: Project, eid: string, file: HandedFile) => r.acceptLibraryFile(p.id, eid, INBOX_PATH, "sign-in-window", KEPT, file);

describe("while Find works on a publication of an encrypted project, the library's folder holds no readable byte of it", () => {
  it("a free copy, half downloaded and during its check", async () => {
    const { p, eid } = await fetching();
    const check = holdCheck();
    await half(kit.tmp);
    expect(inLibrary()).toEqual([]);
    expect(inPrivate()).toEqual([`find-${eid}/1.pdf.part`]);
    expect(modeOf(eid)).toBe("700");
    asked[0]!.piece(pdf.subarray(pdf.length - 40));
    asked[0]!.end();
    await until(check.begun, "the check");
    expect(inLibrary()).toEqual([]);
    expect(inPrivate()).toEqual([`find-${eid}/1.pdf`]);
    expect(names(eid)).toEqual([true, false]);
    check.open();
    await until(async () => (await entryOf(p, eid)).state === "needs-check", "the file to be held");
    await nothingLeft(p, eid);
    expect(heldFiles(p)).toEqual([`${eid}.pdf.enc`]);
  });

  it("a file handed over, while it is taken and during its check", async () => {
    const { p, r, eid } = await handedOver();
    const check = holdCheck();
    const g = gate();
    const h = handed(g);
    const done = accept(r, p, eid, h.file);
    await until(() => h.at() !== undefined, "the take");
    expect([inLibrary(), inPrivate()]).toEqual([[], [`find-${eid}/handed-over`]]);
    expect(modeOf(eid)).toBe("700");
    g.open();
    await until(check.begun, "the check");
    expect([inLibrary(), inPrivate()]).toEqual([[], [`find-${eid}/handed-over.pdf`]]);
    check.open();
    expect(await done).toEqual({ outcome: "held" });
    await nothingLeft(p, eid);
    expect(heldFiles(p)).toEqual([`${eid}.pdf.enc`]);
  });
});

describe("a lock: when lockProject has returned nothing readable is left, and none comes back (nobody stopped the runner first)", () => {
  /** In the step after the lock's call: nothing runs in between. */
  const lockNow = (p: Project): string[][] => {
    void repo.lockProject(p.id);
    return [inPrivate(), inLibrary()];
  };
  /** Unlocked and resumed, the free copy is fetched and held once. */
  async function fetchedAgain(p: Project, r: FindRunner, eid: string): Promise<void> {
    const before = asked.length;
    await repo.unlockProject(p.id, PASS);
    void r.resume(p.id);
    await until(() => asked.length === before + 1, "the download to be asked for again");
    asked.at(-1)!.piece(pdf);
    asked.at(-1)!.end();
    await until(async () => (await entryOf(p, eid)).state === "needs-check", "the file to be held");
    await nothingLeft(p, eid);
    expect([heldFiles(p), (await waiting(p)).length]).toEqual([[`${eid}.pdf.enc`], 1]);
  }

  it("during a download; after the unlock it is fetched and held", async () => {
    const { p, r, eid } = await fetching();
    await half(kit.tmp);
    expect(lockNow(p)).toEqual([[], []]);
    await until(() => asked[0]!.aborted, "the download to be ended");
    await nothingLeft(p, eid);
    await fetchedAgain(p, r, eid);
  });

  it("before the first byte has come: no folder is made in the place", async () => {
    const { p, r, eid } = await fetching();
    expect(lockNow(p)).toEqual([[], []]);
    await until(() => asked[0]!.aborted, "the download to be ended");
    await nothingLeft(p, eid);
    await fetchedAgain(p, r, eid);
  });

  it("while the private folder is looked for: a free copy is not asked for, and nothing is made; after the unlock it is fetched and held", async () => {
    const p = await project(FREE);
    const { id: eid } = await entry(p, "looking-for-copy");
    const r = runner();
    let locked: string[][] | undefined;
    placeSeam.found = () => (locked ??= lockNow(p));
    void r.resume(p.id);
    await until(() => locked !== undefined, "the place to be looked for");
    await until(() => !r.atWork(p.id, eid), "the work to end");
    await nothingLeft(p, eid);
    expect(asked).toEqual([]);
    await until(() => !coreOf().pendingLocks.has(p.id), "the lock to end");
    await fetchedAgain(p, r, eid);
  });

  it("while the private folder is looked for: a handed-over file is not taken, and is discarded", async () => {
    const { p, r, eid } = await handedOver();
    let locked: string[][] | undefined;
    placeSeam.found = () => (locked ??= lockNow(p));
    const h = handed();
    expect(await accept(r, p, eid, h.file)).toEqual({ outcome: "gone" });
    expect([locked, h.at(), h.discarded()]).toEqual([[[], []], undefined, 1]);
    await nothingLeft(p, eid);
  });

  it("during the check of a free copy", async () => {
    const { p, r, eid } = await fetching();
    const check = holdCheck();
    asked[0]!.piece(pdf);
    asked[0]!.end();
    await until(check.begun, "the check");
    expect([...inPrivate(), ...inLibrary()]).toHaveLength(1);
    expect(lockNow(p)).toEqual([[], []]);
    check.open();
    await nothingLeft(p, eid);
    await fetchedAgain(p, r, eid);
  });

  for (const quick of [false, true]) {
    it(`while a handed-over file is taken${quick ? ", unlocked again before the take has ended" : ""}: the entry comes back as it was, never as a file that is no PDF, and a new start works`, async () => {
      const { p, r, eid } = await handedOver();
      const g = gate();
      const h = handed(g);
      const done = accept(r, p, eid, h.file);
      await until(() => h.at() !== undefined, "the take");
      if (quick) r.stop(p.id); // as the service does before the lock
      expect(lockNow(p)).toEqual([[], []]);
      if (quick) {
        await repo.unlockProject(p.id, PASS);
        void r.resume(p.id);
      }
      g.open();
      const end = await done;
      expect(end.outcome === "not-kept" ? end.why : end.outcome).not.toBe("not-pdf");
      expect(end.outcome).not.toBe("held");
      await nothingLeft(p, eid);
      if (!quick) {
        await repo.unlockProject(p.id, PASS);
        void r.resume(p.id);
      }
      await until(async () => (await entryOf(p, eid)).state === "no-open-copy", "the entry to come back");
      expect(heldFiles(p)).toEqual([]);
      timers.now += LIBRARY_PAUSE_MS;
      await handedOver(NO_FREE, r, p, await entryOf(p, eid));
      expect(await accept(r, p, eid, handed().file)).toEqual({ outcome: "held" });
      await nothingLeft(p, eid);
      expect(heldFiles(p)).toEqual([`${eid}.pdf.enc`]);
    });
  }

  it("unlocked again before the work saw the lock: a free copy's cut work holds nothing and ends as no failure; it is fetched again", async () => {
    const { p, r, eid } = await fetching();
    const check = holdCheck();
    asked[0]!.piece(pdf);
    asked[0]!.end();
    await until(check.begun, "the check");
    expect(lockNow(p)).toEqual([[], []]);
    await repo.unlockProject(p.id, PASS); // nobody called the runner
    check.open();
    await nothingLeft(p, eid);
    await until(() => !r.atWork(p.id, eid), "the work to end");
    expect((await entryOf(p, eid)).state).toBe("fetching");
    expect((await entryOf(p, eid)).reason).toBeUndefined();
    expect([heldFiles(p), await waiting(p)]).toEqual([[], []]);
    r.stop(p.id);
    await repo.lockProject(p.id);
    await fetchedAgain(p, r, eid);
  });

  it("unlocked again before the work saw the lock: a handed-over file's cut work never says the file is no PDF", async () => {
    const { p, r, eid } = await handedOver();
    const g = gate();
    const h = handed(g);
    const done = accept(r, p, eid, h.file);
    await until(() => h.at() !== undefined, "the take");
    expect(lockNow(p)).toEqual([[], []]);
    await repo.unlockProject(p.id, PASS); // nobody called the runner
    g.open();
    expect(await done).toEqual({ outcome: "not-kept", why: "unreadable" });
    await nothingLeft(p, eid);
    expect(await entryOf(p, eid)).toMatchObject({ state: "no-open-copy" });
    expect(heldFiles(p)).toEqual([]);
  });

  it("unlocked again before a take that refuses the file as too large has ended: the cut work says nothing of the file's size (FR-1203)", async () => {
    const { p, r, eid } = await handedOver();
    const g = gate();
    let taking = false;
    let discarded = 0;
    // A take that writes nothing and, once let go, refuses the file for its size: only the guard after the take
    // stands between that answer and the entry.
    const file: HandedFile = {
      async take() {
        taking = true;
        await g.wait;
        return { ok: false, why: "too-large" };
      },
      async discard() {
        discarded++;
      },
    };
    const done = accept(r, p, eid, file);
    await until(() => taking, "the take");
    expect(lockNow(p)).toEqual([[], []]);
    await repo.unlockProject(p.id, PASS); // nobody called the runner
    g.open();
    expect(await done).toEqual({ outcome: "not-kept", why: "unreadable" });
    expect(discarded).toBe(0);
    await nothingLeft(p, eid);
    const back = await entryOf(p, eid);
    expect(back).toMatchObject({ state: "no-open-copy" });
    expect(JSON.stringify(back)).not.toContain("too-large");
    expect(heldFiles(p)).toEqual([]);
  });

  it("unlocked again while the type of a handed-over file, taken whole, is read: the cut work never says the file is no PDF (FR-1203)", async () => {
    const { p, r, eid } = await handedOver();
    const h = handed();
    let reads = 0;
    // What was seen where the type is read. Kept and compared after the work has ended: the runner does not hear of
    // what is thrown while the type is read.
    const seen: { path?: string; before?: string[]; atLock?: unknown } = {};
    typeSeam.before = async (path) => {
      reads++;
      // The take has ended and answered ok: the whole file is there. The lock takes it away before its type is read.
      seen.path = path;
      seen.before = [...inPrivate(), ...inLibrary()];
      seen.atLock = lockNow(p);
      await repo.unlockProject(p.id, PASS); // nobody called the runner
    };
    const end = await accept(r, p, eid, h.file).finally(() => { typeSeam.before = undefined; });
    expect(reads).toBe(1);
    expect(seen.path).toBe(h.at());
    expect(seen.before).toHaveLength(1);
    expect(seen.atLock).toEqual([[], []]);
    expect(end).toEqual({ outcome: "not-kept", why: "unreadable" });
    await nothingLeft(p, eid);
    const back = await entryOf(p, eid);
    expect(back).toMatchObject({ state: "no-open-copy" });
    expect(JSON.stringify(back)).not.toContain("not-pdf");
    expect(heldFiles(p)).toEqual([]);
  });

  it("during the check of a handed-over file", async () => {
    const { p, r, eid } = await handedOver();
    const check = holdCheck();
    const done = accept(r, p, eid, handed().file);
    await until(check.begun, "the check");
    expect(lockNow(p)).toEqual([[], []]);
    check.open();
    expect(await done).toEqual({ outcome: "gone" });
    await nothingLeft(p, eid);
  });

  for (const when of ["before", "after"] as const) {
    it(`${when} the copy inside the change that holds the file: all of it is there or nothing; after the unlock the file is held once`, async () => {
      const { p, r, eid } = await fetching();
      let locked: string[][] | undefined;
      copySeam[when] = (src) => {
        if (locked || !src.includes(`find-${eid}`)) return;
        locked = lockNow(p);
      };
      asked[0]!.piece(pdf);
      asked[0]!.end();
      await until(() => locked !== undefined, "the hold's copy");
      expect(locked).toEqual([[], []]);
      await nothingLeft(p, eid);
      await until(() => !coreOf().pendingLocks.has(p.id), "the lock to end");
      expect(heldFiles(p)).toEqual(when === "after" ? [`${eid}.pdf.enc`] : []);
      if (when === "before") return fetchedAgain(p, r, eid);
      await repo.unlockProject(p.id, PASS);
      expect([(await entryOf(p, eid)).state, (await waiting(p)).length]).toEqual(["needs-check", 1]);
    });
  }
});

describe("the places", () => {
  it("work that ends after the library was closed leaves nothing in the private folder and writes nothing in the library", async () => {
    const { p, r, eid } = await handedOver();
    const g = gate();
    const h = handed(g);
    const done = accept(r, p, eid, h.file);
    await until(() => h.at() !== undefined, "the take");
    await r.stopAll(); // returns at its bound: the take goes on
    expect(names(eid)).toEqual([true, false]);
    const library = () => readdirSync(kit.lib.root, { recursive: true }).map(String).sort();
    const before = library();
    g.open();
    expect(await done).toEqual({ outcome: "gone" });
    await nothingLeft(p, eid);
    expect(library()).toEqual(before);
  }, 30_000);

  it("work that ends after the library was closed leaves the folder of the same entry's new work alone", async () => {
    const { p, r, eid } = await handedOver();
    const g = gate();
    let asks = 0;
    // The first work's take has not written yet.
    const late: HandedFile = { take: async () => (asks++, await g.wait, { ok: false, why: "unreadable" }), discard: async () => {} };
    const first = accept(r, p, eid, late);
    await until(() => asks === 1, "the first take");
    await r.stopAll();
    const again = runner();
    void again.resume(p.id);
    await until(async () => (await entryOf(p, eid)).state === "no-open-copy", "the entry to come back");
    await handedOver(NO_FREE, again, p, await entryOf(p, eid));
    const check = holdCheck();
    const second = accept(again, p, eid, handed().file);
    await until(check.begun, "the second work's check");
    g.open();
    expect(await first).toEqual({ outcome: "gone" });
    expect(inPrivate()).toEqual([`find-${eid}/handed-over.pdf`]);
    check.open();
    expect(await second).toEqual({ outcome: "held" });
    await nothingLeft(p, eid);
  }, 30_000);

  it("no private folder can be made: nothing is written in the library's; the entry waits and then says the copy could not be downloaded; a handed-over file is discarded as unreadable", async () => {
    const inside = join(kit.lib.root, "inside");
    await mkdir(inside);
    process.env.TMPDIR = inside;
    const p = await project(GOV("reference_lookup, free_copy, library_access"));
    const { id: eid } = await entry(p, "looking-for-copy");
    const r = runner();
    void r.resume(p.id);
    for (const [i, ms] of FIND_RETRY_DELAYS_MS.entries()) {
      await until(async () => {
        timers.advance(0); // a timer that was armed after the time had been moved
        return (await entryOf(p, eid)).attempts === i + 1;
      }, `try ${i + 1}`);
      expect(await entryOf(p, eid)).toMatchObject({ state: "looking-for-copy", nextTryAt: expect.any(String) });
      await until(() => !activeTemp.has(`find-${eid}`), "the name to be given back");
      timers.advance(ms);
    }
    await until(async () => {
      timers.advance(0);
      return (await entryOf(p, eid)).state === "no-open-copy";
    }, "the entry to rest");
    expect((await entryOf(p, eid)).reason).toEqual({ code: "copy-not-downloaded" });
    expect(asked).toEqual([]);
    await until(() => !r.atWork(p.id, eid), "the work to end");
    await handedOver(NO_FREE, r, p, await entryOf(p, eid));
    const h = handed();
    expect(await accept(r, p, eid, h.file)).toEqual({ outcome: "not-kept", why: "unreadable" });
    expect([h.at(), h.discarded()]).toEqual([undefined, 1]);
    await nothingLeft(p, eid);
    expect(readdirSync(inside)).toEqual([]);
  });

  it("rules that leave out this computer, the library on a drive: in the library's folder as before, and the lock removes it too", async () => {
    const env: LocationEnv = { homeDir: "/home/person", platform: "linux", mounts: [{ path: "/", removable: false, network: false }, { path: realpathSync(kit.tmp), removable: true, network: false }], mountsKnown: true };
    workingCopySeams.locationEnv = env;
    const { p, eid } = await fetching(GOV("reference_lookup, free_copy", "residency:\n  allowed: [removable]\n"));
    await half(kit.lib.root);
    expect(inLibrary()).toEqual([`.tmp/find-${eid}/1.pdf.part`]);
    void repo.lockProject(p.id);
    expect(inLibrary()).toEqual([]);
    await until(() => asked[0]!.aborted, "the download to be ended");
    await nothingLeft(p, eid);
  });

  it("in the library's folder, a lock and then a close before the work has ended: the name is no longer held", async () => {
    workingCopySeams.locationEnv = { homeDir: "/home/person", platform: "linux", mounts: [{ path: "/", removable: false, network: false }, { path: realpathSync(kit.tmp), removable: true, network: false }], mountsKnown: true };
    const { p, r, eid } = await handedOver(GOV("reference_lookup, library_access", "residency:\n  allowed: [removable]\n"));
    const g = gate();
    const h = handed(g);
    const done = accept(r, p, eid, h.file);
    await until(() => h.at() !== undefined, "the take");
    expect(inLibrary()).toEqual([`.tmp/find-${eid}/handed-over`]);
    await repo.lockProject(p.id);
    expect([names(eid), inLibrary()]).toEqual([[true, true], []]);
    await r.stopAll(); // returns at its bound: the take goes on
    g.open();
    expect(await done).toEqual({ outcome: "gone" });
    expect([names(eid), inLibrary(), inPrivate()]).toEqual([[false, false], [], []]);
  }, 30_000);

  it("a project that is not encrypted: in the library's folder as before; the lock of another project does not touch it", async () => {
    const other = await project(FREE);
    const { p, r, eid } = await fetching(FREE, false);
    await half(kit.lib.root);
    const place = [`.tmp/find-${eid}/1.pdf.part`];
    expect([inLibrary(), findFolders(temp.copies())]).toEqual([place, []]);
    void repo.lockProject(other.id);
    r.stop(other.id);
    expect([inLibrary(), asked[0]!.aborted]).toEqual([place, false]);
    asked[0]!.piece(pdf.subarray(pdf.length - 40));
    asked[0]!.end();
    await until(async () => (await entryOf(p, eid)).state === "needs-check", "the file to be held");
    await until(() => !activeTemp.has(`find-${eid}`) && findFolders(join(kit.lib.root, ".tmp")).length === 0, "its folder to go");
    expect(heldFiles(p)).toEqual([`${eid}.pdf`]);
  });

  it("the download refuses a folder that is only named like a private folder", async () => {
    const named = join(temp.dir, "ao-copies-1-a-abcdef");
    await mkdir(join(named, "find-x"), { recursive: true });
    await writeFile(join(named, "other"), "");
    await expect(fetchFile(FILE, { maxBytes: FREE_COPY_MAX_BYTES, deadlineMs: 180_000, into: join(named, "find-x", "1.pdf") })).rejects.toThrow(TypeError);
    expect(asked).toEqual([]);
  });
});
