/**
 * FR-1014 (2), (3): a file on its way to Find for an ENCRYPTED project when the project is locked through the service's
 * lock route. When the route has answered, nothing of it is left in the browser's inbox (also not of a file that is still
 * arriving) nor, of a file being taken, in the sign-in window's; no more of a body is taken; a file of another project in
 * the same inbox stays. No request leaves the service.
 */
import { readdirSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@ao/core";
import { deviceDeps, type FindEntry } from "@ao/library";
import { FIND_BROWSER_TEXT, LIBRARY_PAUSE_MS } from "@ao/shared";
import { appendFindEntriesIn } from "../../../packages/library/src/repo/repo.js";
import { privateFolder } from "../../../packages/library/src/working-copies.js";
import { ownTempPlace, type OwnTempPlace } from "../../../packages/library/src/working-copies-testing.js";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { discardInboxFile, discardInboxFileNow, inboxOf } from "./file-grants.js";
import { browserInboxOf } from "./routes/find-browser.js";
import { libraryFileHandler } from "./routes/your-library.js";
import { createService, type LibraryService } from "./server.js";

/** What a test does around the service's opening of a file in one of the inboxes (and the making of an inbox). */
const inboxFs = vi.hoisted(() => ({
  making: undefined as undefined | ((path: string) => Promise<unknown>),
  before: undefined as undefined | ((path: string) => Promise<unknown>),
  after: undefined as undefined | ((path: string) => Promise<unknown>),
  /** Just after a file opened there was closed (a body written into it has been read whole by then). */
  closed: undefined as undefined | ((path: string) => Promise<unknown>),
  /** Pieces written through a file opened there. */
  pieces: 0,
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const isInbox = (p: unknown): p is string => typeof p === "string" && /-inbox(\/|$)/u.test(p);
  const open = (async (path: string, ...rest: unknown[]) => {
    if (!isInbox(path)) return (real.open as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
    await inboxFs.before?.(path);
    const fh = await (real.open as (...a: unknown[]) => Promise<import("node:fs/promises").FileHandle>)(path, ...rest);
    const write = fh.write.bind(fh) as (...a: unknown[]) => unknown;
    fh.write = ((...a: unknown[]) => (inboxFs.pieces++, write(...a))) as typeof fh.write;
    const close = fh.close.bind(fh);
    fh.close = async () => {
      await close();
      await inboxFs.closed?.(path);
    };
    await inboxFs.after?.(path);
    return fh;
  }) as typeof real.open;
  const mkdirHere = (async (path: string, ...rest: unknown[]) => {
    const done = await (real.mkdir as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
    if (isInbox(path)) await inboxFs.making?.(path);
    return done;
  }) as typeof real.mkdir;
  return { ...real, default: { ...real, open, mkdir: mkdirHere }, open, mkdir: mkdirHere };
});

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const PASS = "correct horse battery staple";
const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
acquireMethods: [reference_lookup, library_access]
`;
const TITLE = "Quillbrook Ledger of Habits";
const EZ = { kind: "ezproxy-login", base: "https://ezproxy.lib-fr1014.example.edu/login?url=" };
const TAB = "https://pdfs.fr1014.example.com/content/quillbrook.pdf";

let tmp: string;
let temp: OwnTempPlace;
let svc: LibraryService;
let ext: string;
let pdf: Buffer;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1014-lock-"));
  temp = ownTempPlace(tmp);
  svc = await createService({ token: TOKEN, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, logStream: new Writable({ write: (_c, _e, cb) => cb() }), worker: null });
  await ok("POST", "/libraries", { path: join(tmp, "Lib"), name: "Lib" });
  await ok("PUT", "/settings/your-library", { name: "Made-up University", access: EZ });
  const { code } = await ok("POST", "/extension/pair");
  const c = await svc.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { origin: EXT, "content-type": "application/json" }, payload: JSON.stringify({ code }) });
  ext = c.json().token as string;
  pdf = await buildPdf({
    title: TITLE,
    author: "Ottoline Mirabelle",
    lines: [TITLE, "Ottoline Mirabelle", "Abstract. A ledger of invented habits, made up for these tests, with enough words to be read as text.", "The study reads how people speak of their habits over many years, drawing on letters and", "interviews kept in family hands, and argues that the words they choose shape what they", "are able to remember of the places they have lived in and of the work they have done there."],
  });
  inboxFs.pieces = 0;
});
afterEach(async () => {
  inboxFs.making = inboxFs.before = inboxFs.after = inboxFs.closed = undefined;
  vi.useRealTimers();
  await svc.close();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});

async function call(method: "GET" | "POST" | "PUT", url: string, body?: unknown) {
  const r = await svc.app.inject({ method, url, headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { payload: JSON.stringify(body) } : {}) });
  return { status: r.statusCode, json: r.json() as any, body: r.body };
}
async function ok(method: "GET" | "POST" | "PUT", url: string, body?: unknown): Promise<any> {
  const r = await call(method, url, body);
  expect(r.status, r.body).toBe(200);
  return r.json;
}
const project = async (encrypted = true): Promise<string> => (await ok("POST", "/projects", { name: `Study ${newId().slice(-6)}`, governanceYaml: GOV, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } })).project.id;
const lock = (pid: string) => ok("POST", `/projects/${pid}/lock`);
const unlock = (pid: string) => ok("POST", `/projects/${pid}/unlock`, { secret: PASS });
async function entry(pid: string): Promise<string> {
  const { repo } = svc.state.session!;
  const at = new Date().toISOString();
  const sf = await repo.createSource(
    pid,
    {
      projectIds: [],
      type: "article-journal",
      title: { variants: [{ lang: "en", kind: "original", value: TITLE }] },
      creators: [{ role: "author", family: "Mirabelle", given: "Ottoline" }],
      issued: "1999",
      identifiers: { doi: "10.5555/ao.fr1014.quillbrook" },
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    },
    [],
    { provenance: { captureMethod: "reference_lookup", capturedAt: at, tool: { name: "find-and-acquire", version: "0" }, fileHashes: {}, legal: { status: "unknown" }, identifiable: false } },
  );
  const e: FindEntry = { id: newId(), projectId: pid, typed: "Mirabelle 1999 ledger", state: "no-open-copy", createdAt: at, updatedAt: at, attempts: 0, sourceId: sf.source.id };
  await appendFindEntriesIn(repo, pid, [e], "add");
  return e.id;
}
const stateOf = async (pid: string, eid: string): Promise<string> => (await ok("GET", `/projects/${pid}/find`)).entries.find((e: { id: string }) => e.id === eid).state;
async function until(fn: () => Promise<boolean> | boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!(await fn())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
/** The work waits in the browser: its ticket. */
async function browserWaits(pid: string, eid: string): Promise<string> {
  await ok("POST", `/projects/${pid}/find/${eid}/browser/start`);
  const list = await svc.app.inject({ method: "POST", url: "/find/browser/waiting", headers: { authorization: `Bearer ${ext}`, origin: EXT, "content-type": "application/json" }, payload: "{}" });
  return list.json().waiting[0].ticket as string;
}
async function send(ticket: string, payload: Buffer | PassThrough) {
  const r = await svc.app.inject({ method: "POST", url: `/find/browser/file/${ticket}`, headers: { authorization: `Bearer ${ext}`, origin: EXT, "content-type": "application/pdf", "x-ao-page": TAB }, payload });
  return { status: r.statusCode, json: r.json() as any, connection: r.headers.connection };
}
const browserInbox = () => readdir(browserInboxOf(svc.state.deps.appConfigDir)).catch(() => [] as string[]);
const NOT_WAITING = { status: 404, json: { error: { code: "NOT_FOUND", reason: "browser-not-waiting", message: FIND_BROWSER_TEXT.notWaiting } }, connection: "close" };

describe("a file from the browser that is still arriving", () => {
  it("is gone from the inbox when the lock route has answered, and no more of it is taken; the next file is not refused as busy", async () => {
    const pid = await project();
    const eid = await entry(pid);
    const ticket = await browserWaits(pid, eid);
    const body = new PassThrough();
    const answer = send(ticket, body);
    body.write(pdf.subarray(0, 400));
    await until(() => inboxFs.pieces === 1, "the first piece");
    expect(await browserInbox()).toHaveLength(1);
    await lock(pid);
    expect(await browserInbox()).toEqual([]);
    for (let at = 400; at < 700; at += 100) {
      body.write(pdf.subarray(at, at + 100));
      await new Promise((r) => setTimeout(r, 20));
      expect(await browserInbox()).toEqual([]);
    }
    expect(inboxFs.pieces).toBe(1);
    // Answered although the body never ends.
    expect(await answer).toMatchObject(NOT_WAITING);
    body.end();
    await unlock(pid);
    await until(async () => (await stateOf(pid, eid)) === "no-open-copy", "the entry to come back");
    expect((await send(await browserWaits(pid, eid), pdf)).json).toEqual({ outcome: "held", sentence: FIND_BROWSER_TEXT.held });
    expect(await browserInbox()).toEqual([]);
  });

  for (const when of ["making", "before", "after"] as const) {
    it(`a lock ${{ making: "after the ticket's check, before the file is opened", before: "just before the file is made", after: "just after the file was made, before its first piece" }[when]}: nothing is written, no file is left`, async () => {
      const pid = await project();
      const ticket = await browserWaits(pid, await entry(pid));
      let locks = 0;
      inboxFs[when] = async () => {
        if (locks++ === 0) await lock(pid);
      };
      expect(await send(ticket, pdf)).toMatchObject(NOT_WAITING);
      expect([locks, inboxFs.pieces, await browserInbox()]).toEqual([1, 0, []]);
    });
  }

  it("a lock after the last piece, before the file is handed to Find: the answer of a ticket that does not wait, no file is left, the entry comes back (FR-1203)", async () => {
    const pid = await project();
    const eid = await entry(pid);
    const ticket = await browserWaits(pid, eid);
    let locks = 0;
    let whole: Buffer | undefined;
    let leftAtLock: string[] | undefined;
    inboxFs.closed = async (path) => {
      if (locks++ > 0) return;
      // The body was read whole: the file in the inbox is complete.
      whole = await readFile(path);
      await lock(pid);
      // Before the route itself has done anything more with the file.
      leftAtLock = await browserInbox();
    };
    const answer = await send(ticket, pdf);
    inboxFs.closed = undefined;
    expect(whole).toEqual(pdf);
    // When the lock has answered, the whole file is gone from the inbox.
    expect(leftAtLock).toEqual([]);
    expect(locks).toBe(1);
    // The body was read to its end, so the connection is not closed with the answer.
    expect({ ...answer, connection: undefined }).toEqual({ ...NOT_WAITING, connection: undefined });
    expect(answer.connection).not.toBe("close");
    expect(await browserInbox()).toEqual([]);
    await unlock(pid);
    await until(async () => (await stateOf(pid, eid)) === "no-open-copy", "the entry to come back");
    expect((await send(await browserWaits(pid, eid), pdf)).json).toEqual({ outcome: "held", sentence: FIND_BROWSER_TEXT.held });
    expect(await browserInbox()).toEqual([]);
  });

  it("a lock on the repository after the last piece, the ticket still open: the answer of a ticket that does not wait, not the answer of a file that was handed over; no file is left (FR-1241 (2))", async () => {
    const pid = await project();
    const eid = await entry(pid);
    const ticket = await browserWaits(pid, eid);
    let locks = 0;
    let whole: Buffer | undefined;
    let leftAtLock: string[] | undefined;
    inboxFs.closed = async (path) => {
      if (locks++ > 0) return;
      // The body was read whole: the file in the inbox is complete.
      whole = await readFile(path);
      // The repository's own lock, not the lock route: the route stops Find first, the ticket is gone with that, and the
      // hand-over then refuses by itself. Here the ticket stays open, so only the route's look at the lock refuses.
      await svc.state.session!.repo.lockProject(pid);
      // Before the route itself has done anything more with the file.
      leftAtLock = await browserInbox();
    };
    const answer = await send(ticket, pdf);
    inboxFs.closed = undefined;
    expect(whole).toEqual(pdf);
    // With the lock, the whole file is gone from the inbox.
    expect(leftAtLock).toEqual([]);
    expect(locks).toBe(1);
    // The body was read to its end, so the connection is not closed with the answer.
    expect({ ...answer, connection: undefined }).toEqual({ ...NOT_WAITING, connection: undefined });
    expect(answer.connection).not.toBe("close");
    expect(await browserInbox()).toEqual([]);
    await unlock(pid);
  });

  it("the lock of another project does not cut it", async () => {
    const pid = await project();
    const eid = await entry(pid);
    const other = await project();
    const ticket = await browserWaits(pid, eid);
    const body = new PassThrough();
    const answer = send(ticket, body);
    body.write(pdf.subarray(0, 400));
    await until(() => inboxFs.pieces === 1, "the first piece");
    await lock(other);
    expect(await browserInbox()).toHaveLength(1);
    body.end(pdf.subarray(400));
    expect((await answer).json).toEqual({ outcome: "held", sentence: FIND_BROWSER_TEXT.held });
    expect(await stateOf(pid, eid)).toBe("needs-check");
  });
});

describe("a file from the sign-in window that is being taken", () => {
  const [ONE, TWO] = ["0123456789abcdef0123456789abcdef", "fedcba9876543210fedcba9876543210"];

  it("is gone from its inbox when the lock route has answered; another project's file in it stays and is taken afterwards", async () => {
    const [p, q] = [await project(), await project()];
    const [e, f] = [await entry(p), await entry(q)];
    const inbox = inboxOf(svc.state.deps.appConfigDir);
    await mkdir(inbox, { recursive: true, mode: 0o700 });
    await chmod(inbox, 0o700);
    for (const id of [ONE, TWO]) await writeFile(join(inbox, `${id}.pdf`), pdf, { mode: 0o600 });
    const handle = libraryFileHandler(svc.state);
    const { ticket } = await ok("POST", `/projects/${p}/find/${e}/library/start`);
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    let taking = false;
    inboxFs.before = async (path) => {
      if (basename(path) !== `${ONE}.pdf`) return;
      taking = true;
      await gate;
    };
    const done = handle({ id: ONE, ticket, path: join(inbox, `${ONE}.pdf`) });
    try {
      await until(() => taking, "the take");
      await lock(p);
      expect(await readdir(inbox)).toEqual([`${TWO}.pdf`]);
    } finally {
      go();
    }
    await done;
    expect(await readFile(join(inbox, `${TWO}.pdf`))).toEqual(pdf);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + LIBRARY_PAUSE_MS });
    const next = await ok("POST", `/projects/${q}/find/${f}/library/start`);
    await handle({ id: TWO, ticket: next.ticket, path: join(inbox, `${TWO}.pdf`) });
    expect(await stateOf(q, f)).toBe("needs-check");
    expect(await readdir(inbox)).toEqual([]);
    await unlock(p);
    await until(async () => (await stateOf(p, e)) === "no-open-copy", "the entry to come back");
  });
});

describe("a file from the sign-in window for a project locked on the repository, its ticket still open (FR-1203)", () => {
  it("is gone from its inbox when the handler has returned; another project's file in it stays; the entry comes back", async () => {
    const [ONE, TWO] = ["0123456789abcdef0123456789abcdef", "fedcba9876543210fedcba9876543210"];
    const p = await project();
    const e = await entry(p);
    const inbox = inboxOf(svc.state.deps.appConfigDir);
    await mkdir(inbox, { recursive: true, mode: 0o700 });
    await chmod(inbox, 0o700);
    for (const id of [ONE, TWO]) await writeFile(join(inbox, `${id}.pdf`), pdf, { mode: 0o600 });
    const { ticket } = await ok("POST", `/projects/${p}/find/${e}/library/start`);
    // Not through the lock route, which stops Find first and so ends the ticket: the repository's own lock, as the
    // reopen of a library whose folder was gone locks a project whose time ran out.
    await svc.state.session!.repo.lockProject(p);
    expect(svc.state.session!.repo.lockStopOf(p).aborted).toBe(true);
    let opened = 0;
    inboxFs.before = async (path) => {
      if (basename(path) === `${ONE}.pdf`) opened++;
    };
    const handled = libraryFileHandler(svc.state)({ id: ONE, ticket, path: join(inbox, `${ONE}.pdf`) });
    // In the handler's first step, before it waits for anything: the file is gone as soon as the ticket has ended.
    const leftAtOnce = readdirSync(inbox);
    await handled;
    expect(leftAtOnce).toEqual([`${TWO}.pdf`]);
    expect(await readdir(inbox)).toEqual([`${TWO}.pdf`]);
    expect(await readFile(join(inbox, `${TWO}.pdf`))).toEqual(pdf);
    // Nothing of the file was read.
    expect(opened).toBe(0);
    await unlock(p);
    await until(async () => (await stateOf(p, e)) === "no-open-copy", "the entry to come back");
  });
});

describe("discardInboxFileNow removes and leaves what discardInboxFile does", () => {
  const there = (path: string) => lstat(path).then(() => true, () => false);
  for (const [how, discard] of [
    ["in one step", async (inbox: string, path: string) => discardInboxFileNow(inbox, path)],
    ["the asynchronous one", (inbox: string, path: string) => discardInboxFile(inbox, path)],
  ] as const) {
    it(how, async () => {
      const inbox = join(tmp, "inbox");
      await mkdir(inbox, { mode: 0o700 });
      const [outside, folder, link, file] = [join(tmp, "outside.pdf"), join(inbox, "folder.pdf"), join(inbox, "link.pdf"), join(inbox, "file.pdf")];
      await writeFile(outside, "%PDF- outside");
      await mkdir(folder);
      await symlink(outside, link);
      await writeFile(file, "%PDF- inside");
      // Left alone: what is not directly in the inbox, however it is spelled, and a folder. Nothing throws.
      for (const path of [outside, `${inbox}/../outside.pdf`, join(folder, "x.pdf"), folder, join(inbox, "none.pdf"), "file.pdf", inbox]) await discard(inbox, path);
      expect([await there(outside), await there(folder), await there(file)]).toEqual([true, true, true]);
      // An inbox open to others, or one that is a link, is not the app's to clean.
      await chmod(inbox, 0o755);
      await discard(inbox, file);
      expect(await there(file)).toBe(true);
      await chmod(inbox, 0o700);
      const other = join(tmp, "inbox-link");
      await symlink(inbox, other);
      await discard(other, join(other, "file.pdf"));
      expect(await there(file)).toBe(true);
      // A link goes, never what it points to; a file goes.
      await discard(inbox, link);
      await discard(inbox, file);
      expect([await there(link), await there(outside), await there(file)]).toEqual([false, true, false]);
    });
  }
});

it("a wait on a copy in the private folder names no folder, as one in the library's folder does not", async () => {
  const pid = await project();
  const s = svc.state.session!;
  const place = await privateFolder(s.lib.root);
  const wait = (path: string) => vi.spyOn(s.repo, "sourceWait").mockReturnValueOnce({ id: "w1", projectId: pid, path, stopping: false } as NonNullable<ReturnType<typeof s.repo.sourceWait>>);
  wait(join(tmp, "Drive", "paper.pdf"));
  expect(svc.state.sourceWaitOf(s)).toMatchObject({ folder: "Drive" });
  for (const root of [join(s.lib.root, ".tmp"), place]) {
    wait(join(root, "find-x", "1.pdf"));
    expect(svc.state.sourceWaitOf(s)).not.toHaveProperty("folder");
  }
});
