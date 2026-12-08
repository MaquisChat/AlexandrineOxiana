/**
 * FR-851: every overwrite acts only on the file it checked.
 *
 * The overwrite checks a path with `lstat` and then opens it by name. Another program of the same user that swaps the
 * file (or a folder above it) for a link in between would get a person's file zeroed or removed. Since FR-851 the open
 * does not follow a link at the last part (O_NOFOLLOW where the system has it), the opened file must be the regular file
 * that was checked (same inode, and same device except on Windows), a walk checks its folder again before each child, the
 * name is checked again before it is removed after a long overwrite, and a destruction's stray trash copies keep the
 * identity they were found with. A file that was NOT swapped is never refused (NF12).
 *
 * No product seam: `node:fs/promises` is wrapped here. `lstat` (after it answers, or after it fails), `open`, each
 * opened handle's `close`, and `rm` take one-shot hooks that swap names with synchronous `node:fs` calls at the exact moment between a check and a use.
 * Every test asserts that its hook fired. The person's files lie outside the library; their bytes, size, modification
 * time and inode are compared before and after.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { closeSync, constants, existsSync, fstatSync, linkSync, openSync, readSync, unlinkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { link, lstat, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { beginDestruction, endDestruction, removeStaleEntry } from "../destroy-jobs.js";
import { destroyRaw, retentionSeams } from "../retention.js";
import { dropStoredCopies } from "../stored-copies.js";
import { transcriptionJob } from "../transcription-jobs.js";
import { WorkerClient } from "../worker-client.js";
import { NotTheCheckedFile, openForOverwrite, openForOverwriteSync, overwriteDetachedSync, overwriteThrough, shredPath, shredSeams } from "./shred.js";

type Kind = "afterLstat" | "lstatFailed" | "beforeOpen" | "afterClose" | "afterRm";
interface Hook {
  kind: Kind;
  match: (path: string) => boolean;
  run: (path: string) => void;
  fired: boolean;
}

const hooks = vi.hoisted(() => ({
  list: [] as Array<{ kind: string; match: (p: string) => boolean; run: (p: string) => void; fired: boolean }>,
  opens: 0,
  closes: 0,
  openFlags: [] as Array<{ path: string; flags: unknown }>,
  /** FR-833 round 28 (H6): a one-shot hook right after a synchronous `lstatSync` of a matching path answers. */
  afterLstatSync: undefined as undefined | { match: (p: string) => boolean; run: (p: string) => void },
}));

vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  const lstatSync = ((p: Parameters<typeof real.lstatSync>[0], o?: Parameters<typeof real.lstatSync>[1]) => {
    const st = real.lstatSync(p, o as never);
    const h = hooks.afterLstatSync;
    if (h && h.match(String(p))) {
      hooks.afterLstatSync = undefined;
      h.run(String(p));
    }
    return st;
  }) as typeof real.lstatSync;
  const mocked = { ...real, lstatSync };
  return { ...mocked, default: mocked };
});

vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const fire = (kind: string, p: unknown) => {
    const path = String(p);
    const h = hooks.list.find((x) => !x.fired && x.kind === kind && x.match(path));
    if (!h) return;
    h.fired = true;
    h.run(path);
  };
  const lstat = (async (p: Parameters<typeof real.lstat>[0], o?: Parameters<typeof real.lstat>[1]) => {
    let st;
    try {
      st = await real.lstat(p, o as never);
    } catch (err) {
      fire("lstatFailed", p);
      throw err;
    }
    fire("afterLstat", p);
    return st;
  }) as typeof real.lstat;
  const open = (async (p: Parameters<typeof real.open>[0], flags?: Parameters<typeof real.open>[1], mode?: Parameters<typeof real.open>[2]) => {
    fire("beforeOpen", p);
    hooks.openFlags.push({ path: String(p), flags });
    const fh = await real.open(p, flags, mode);
    hooks.opens++;
    const close = fh.close.bind(fh);
    fh.close = async () => {
      await close();
      hooks.closes++;
      fire("afterClose", p);
    };
    return fh;
  }) as typeof real.open;
  const rm = (async (p: Parameters<typeof real.rm>[0], o?: Parameters<typeof real.rm>[1]) => {
    await real.rm(p, o);
    fire("afterRm", p);
  }) as typeof real.rm;
  const mocked = { ...real, lstat, open, rm };
  return { ...mocked, default: mocked };
});

const win = process.platform === "win32";
let kit: Kit;
const closers: Array<() => Promise<void> | void> = [];

beforeEach(async () => {
  kit = await makeKit("ao-fr851-");
  hooks.list.length = 0;
  hooks.opens = 0;
  hooks.closes = 0;
  hooks.openFlags.length = 0;
  await mkdir(tmpDir(), { recursive: true });
});
afterEach(async () => {
  hooks.list.length = 0;
  hooks.afterLstatSync = undefined;
  retentionSeams.betweenPlanAndChange = undefined;
  shredSeams.failFor = undefined;
  for (const c of closers.splice(0)) await c();
  await kit.close();
});

// ---------- helpers ----------

function hook(kind: Kind, match: (path: string) => boolean, run: (path: string) => void): Hook {
  const h: Hook = { kind, match, run, fired: false };
  hooks.list.push(h);
  return h;
}

const tmpDir = () => join(kit.lib.root, ".tmp");

/** A folder like one a destruction sets aside, under the library's `.tmp`. */
async function aside(): Promise<string> {
  const dir = join(tmpDir(), `worker-${randomUUID()}-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** A person's own folder outside the library, holding the named files with known bytes. */
async function persons(names: string[]): Promise<{ dir: string; file: (n: string) => string }> {
  const dir = join(kit.tmp, "my-files", randomUUID());
  await mkdir(dir, { recursive: true });
  for (const n of names) await writeFile(join(dir, n), `a person's own ${n}: words that must not be lost ${randomUUID()}`);
  return { dir, file: (n) => join(dir, n) };
}

/** What must not change in a person's file: its bytes, size, modification time and inode. */
function snap(path: string) {
  const st = statSync(path, { bigint: true });
  return { bytes: readFileSync(path).toString("hex"), size: st.size.toString(), mtimeNs: st.mtimeNs.toString(), ino: st.ino.toString() };
}

/** A hard link (outside the library) to `path`: an overwrite in place shows through it, an unlink does not. */
async function linkTo(path: string): Promise<{ link: string; size: number }> {
  const into = join(kit.tmp, "links", randomUUID());
  await mkdir(into, { recursive: true });
  const l = join(into, "copy");
  await link(path, l);
  return { link: l, size: (await stat(l)).size };
}

/** Whether the linked file now holds only zeros at its full length. */
async function zeros(l: { link: string; size: number }): Promise<boolean> {
  const b = await readFile(l.link);
  return b.length === l.size && l.size > 0 && b.every((x) => x === 0);
}

/** Replaces the entry at `path` by a symbolic link to `target` (the entry itself is moved to `path.moved`). */
function swapForLink(path: string, target: string): void {
  renameSync(path, `${path}.moved`);
  symlinkSync(target, path);
}

const settle = <T>(p: Promise<T>) => p.then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e: e as NotTheCheckedFile & { code?: unknown } }));

// ---------- the guarded open ----------

describe("FR-851: the overwrite's open refuses what is not the file it checked", () => {
  it.skipIf(win)("NF1. the file swapped for a symbolic link to a person's file between the check and the open: refused as a link (no system code), the person's file identical, the link still at the name", async () => {
    const p = await persons(["notes.txt"]);
    const before = snap(p.file("notes.txt"));
    const dir = await aside();
    const a = join(dir, "a.bin");
    await writeFile(a, Buffer.alloc(4096, 7));
    const h = hook("afterLstat", (x) => x === a, () => swapForLink(a, p.file("notes.txt")));
    const r = await settle(shredPath(a));
    expect(h.fired).toBe(true);
    expect(snap(p.file("notes.txt"))).toEqual(before);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.e).toBeInstanceOf(NotTheCheckedFile);
    expect(r.e.kind).toBe("link");
    expect(r.e.code).toBeUndefined();
    expect(lstatSync(a).isSymbolicLink()).toBe(true);
  });

  it("NF2. the file replaced by a hard link to a person's file (renamed in) between the check and the open: refused (other), the person's file identical, same inode, no zero byte", async () => {
    const p = await persons(["notes.txt"]);
    const before = snap(p.file("notes.txt"));
    const H = join(p.dir, "hard-link-to-notes");
    linkSync(p.file("notes.txt"), H);
    const dir = await aside();
    const a = join(dir, "a.bin");
    await writeFile(a, Buffer.alloc(4096, 7));
    const h = hook("afterLstat", (x) => x === a, () => renameSync(H, a));
    const r = await settle(shredPath(a));
    expect(h.fired).toBe(true);
    expect(snap(p.file("notes.txt"))).toEqual(before);
    expect((await readFile(p.file("notes.txt"))).includes(0)).toBe(false);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.e).toBeInstanceOf(NotTheCheckedFile);
    expect(r.e.kind).toBe("other");
  });

  it.skipIf(win)("NF3. a folder in the middle of the path swapped for a link to a person's folder just before the open: refused, the person's same-named file identical", async () => {
    const p = await persons(["notes.txt"]);
    const before = snap(p.file("notes.txt"));
    const dir = await aside();
    const sub = join(dir, "sub");
    await mkdir(sub);
    await writeFile(join(sub, "notes.txt"), Buffer.alloc(8192, 9));
    const h = hook("beforeOpen", (x) => x === join(sub, "notes.txt"), () => swapForLink(sub, p.dir));
    const r = await settle(shredPath(dir));
    expect(h.fired).toBe(true);
    expect(snap(p.file("notes.txt"))).toEqual(before);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.e).toBeInstanceOf(NotTheCheckedFile);
    // The open went through the swapped folder to another regular file: refused by the identity compare.
    expect(r.e.kind).toBe("other");
  });

  it.skipIf(win)("NF4. the walked folder swapped for a link to a person's folder after its first child is done: the walk stops (folder), both of the person's same-named files identical and present", async () => {
    const p = await persons(["x.bin", "y.bin"]);
    const before = [snap(p.file("x.bin")), snap(p.file("y.bin"))];
    const dir = await aside();
    const F = join(dir, "F");
    await mkdir(F);
    await writeFile(join(F, "x.bin"), Buffer.alloc(64 * 1024, 1));
    await writeFile(join(F, "y.bin"), Buffer.alloc(64 * 1024, 2));
    const h = hook("afterRm", (x) => x.startsWith(F + sep), () => swapForLink(F, p.dir));
    const r = await settle(shredPath(dir));
    expect(h.fired).toBe(true);
    expect(existsSync(p.file("x.bin")) && existsSync(p.file("y.bin"))).toBe(true);
    expect([snap(p.file("x.bin")), snap(p.file("y.bin"))]).toEqual(before);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.e).toBeInstanceOf(NotTheCheckedFile);
    expect(r.e.kind).toBe("folder");
  });

  it.skipIf(win)("NF5. a folder above the file swapped for a link to a person's folder during the overwrite: the name is not removed through it; our file reads zeros, the person's same-named file is present and identical", async () => {
    const p = await persons(["notes.txt"]);
    const before = snap(p.file("notes.txt"));
    const dir = await aside();
    const sub = join(dir, "sub");
    await mkdir(sub);
    await writeFile(join(sub, "notes.txt"), Buffer.alloc(256 * 1024, 5));
    const ours = await linkTo(join(sub, "notes.txt"));
    const h = hook("afterClose", (x) => x === join(sub, "notes.txt"), () => swapForLink(sub, p.dir));
    const r = await settle(shredPath(dir));
    expect(h.fired).toBe(true);
    expect(existsSync(p.file("notes.txt"))).toBe(true);
    expect(snap(p.file("notes.txt"))).toEqual(before);
    expect(await zeros(ours)).toBe(true);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.e).toBeInstanceOf(NotTheCheckedFile);
  });

  it("NF10. openForOverwrite given another file's identity: refused (other), nothing written, the opened handle closed (opens equal closes)", async () => {
    const X = join(await aside(), "x.bin");
    const Y = join(await aside(), "y.bin");
    await writeFile(X, Buffer.alloc(1024, 3));
    await writeFile(Y, `the other file ${randomUUID()}`);
    const before = snap(Y);
    const seen = await lstat(X, { bigint: true });
    const r = await settle(openForOverwrite(Y, { dev: seen.dev, ino: seen.ino }));
    if (r.ok) await r.v.close();
    expect(snap(Y)).toEqual(before);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.e).toBeInstanceOf(NotTheCheckedFile);
    expect(r.e.kind).toBe("other");
    expect(hooks.opens).toBeGreaterThan(0);
    expect(hooks.closes).toBe(hooks.opens);
  });
});

// ---------- the sweep's overwrite ----------

describe("FR-851: the sweep's overwrite of a set-aside folder acts only on what it checked", () => {
  for (const how of win ? (["hard link"] as const) : (["symbolic link", "hard link"] as const)) {
    it(`NF6 (${how}). partA swapped between the sweep's check and its open: the sweep resolves, the person's file identical and present (its link count as before), partB reads zeros, the entry is gone`, async () => {
      const p = await persons(["notes.txt"]);
      const before = snap(p.file("notes.txt"));
      const nlink = statSync(p.file("notes.txt")).nlink;
      const entry = await aside();
      const A = join(entry, "partA");
      const B = join(entry, "partB");
      await writeFile(A, Buffer.alloc(32 * 1024, 4));
      await writeFile(B, Buffer.alloc(32 * 1024, 6));
      const [, linkB] = [await linkTo(A), await linkTo(B)];
      const H = join(p.dir, "hard-link-to-notes");
      if (how === "hard link") linkSync(p.file("notes.txt"), H);
      const h = hook("afterLstat", (x) => x === A, () => (how === "hard link" ? renameSync(H, A) : swapForLink(A, p.file("notes.txt"))));
      await expect(removeStaleEntry(entry)).resolves.toBeUndefined();
      expect(h.fired).toBe(true);
      expect(existsSync(p.file("notes.txt"))).toBe(true);
      expect(snap(p.file("notes.txt"))).toEqual(before);
      expect(statSync(p.file("notes.txt")).nlink).toBe(nlink);
      expect(await zeros(linkB)).toBe(true);
      expect(existsSync(entry)).toBe(false);
    });
  }

  it.skipIf(win)("NF7. a sub-folder of the set-aside folder swapped for a link to a person's folder after its first file: the sweep resolves, both of the person's same-named files identical and present", async () => {
    const p = await persons(["a.bin", "b.bin"]);
    const before = [snap(p.file("a.bin")), snap(p.file("b.bin"))];
    const entry = await aside();
    const sub = join(entry, "sub");
    await mkdir(sub);
    await writeFile(join(sub, "a.bin"), Buffer.alloc(16 * 1024, 1));
    await writeFile(join(sub, "b.bin"), Buffer.alloc(16 * 1024, 2));
    const h = hook("afterClose", (x) => x.startsWith(sub + sep), () => swapForLink(sub, p.dir));
    await expect(removeStaleEntry(entry)).resolves.toBeUndefined();
    expect(h.fired).toBe(true);
    expect(existsSync(p.file("a.bin")) && existsSync(p.file("b.bin"))).toBe(true);
    expect([snap(p.file("a.bin")), snap(p.file("b.bin"))]).toEqual(before);
    expect(existsSync(entry)).toBe(false);
  });
});

// ---------- the stored-copies helper ----------

describe("FR-851: the helper does not fall back to a plain removal after a detected swap", () => {
  it.skipIf(win)("NF8. a destruction in the project, the folder above a stored copy swapped for a link to a person's folder before the open: the helper resolves, the person's same-named file present and identical; the work's own removal then leaves the person's folder intact", async () => {
    const p = await persons(["a.pdf"]);
    const before = snap(p.file("a.pdf"));
    const work = join(tmpDir(), `batch-${randomUUID()}`);
    const zip = join(work, "zip-1");
    mkdirSync(zip, { recursive: true });
    await writeFile(join(zip, "a.pdf"), Buffer.alloc(16 * 1024, 8));
    const real = join(realpathSync(zip), "a.pdf");
    const projectId = randomUUID();
    const d = beginDestruction(kit.lib.root, projectId);
    closers.push(() => endDestruction(d, false, 0));
    const h = hook("beforeOpen", (x) => x === real, () => swapForLink(realpathSync(zip), p.dir));
    await expect(dropStoredCopies({ root: kit.lib.root, projectId, work, paths: [join(zip, "a.pdf")] })).resolves.toBeUndefined();
    expect(h.fired).toBe(true);
    expect(existsSync(p.file("a.pdf"))).toBe(true);
    expect(snap(p.file("a.pdf"))).toEqual(before);
    await rm(work, { recursive: true, force: true });
    expect(existsSync(p.file("a.pdf"))).toBe(true);
    expect(snap(p.file("a.pdf"))).toEqual(before);
  });
});

// ---------- the destruction's stray trash copies ----------

const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;
const DAY = new Date("2026-12-02T10:15:00.000Z");

async function recording(p: Project, name = "interview.m4a") {
  const f = await scratchFile(kit, name, `RAW interview audio ${randomUUID()}`);
  return addSource(kit, p, { type: "interview", title: "Interview one", identifiable: true, files: [{ path: f, role: "original", handling: "copy" }] });
}

describe("FR-851 (Q2): a destruction's stray trash copies keep the identity they were found with", () => {
  it.skipIf(win)("NF9. the stray's folder swapped for a link to a person's folder between the plan and the change: the destruction rejects, the person's file identical; again without the swap it goes through, the person's file still identical, the stray reads zeros", async () => {
    const proj = await makeProject(kit, GOV);
    const sf = await recording(proj);
    const original = sf.assets[0]!;
    const base = original.path.slice(original.path.lastIndexOf("/") + 1);
    const p = await persons([base]);
    const before = snap(p.file(base));
    const trash = join(tmpDir(), `trash-${randomUUID()}-1`);
    const src = join(trash, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, base), Buffer.alloc(16 * 1024, 7));
    const stray = await linkTo(join(src, base));
    let fired = false;
    retentionSeams.betweenPlanAndChange = async () => {
      if (fired) return;
      fired = true;
      swapForLink(src, p.dir);
    };
    kit.clock.now = DAY;
    const first = await settle(destroyRaw(kit.repo, proj.id, [original.id], "tester"));
    expect(fired).toBe(true);
    expect(existsSync(p.file(base))).toBe(true);
    expect(snap(p.file(base))).toEqual(before);
    expect(first.ok).toBe(false);
    // The rejection is the guard's own (the stray is not the file found when it was collected), not some other failure.
    if (!first.ok) {
      expect(first.e).toBeInstanceOf(NotTheCheckedFile);
      expect(first.e.kind).toBe("other");
    }
    retentionSeams.betweenPlanAndChange = undefined;
    const again = await settle(destroyRaw(kit.repo, proj.id, [original.id], "tester"));
    expect(again.ok).toBe(true);
    expect(existsSync(p.file(base))).toBe(true);
    expect(snap(p.file(base))).toEqual(before);
    expect(await zeros(stray)).toBe(true);
  });
});

// ---------- a refusal inside a destruction adds no words ----------

/** A stand-in media worker: holds each job "running", writes a transcript into its output folder, ends it "cancelled" at a cancel. */
async function heldWorker() {
  const jobs: Array<{ id: string; output: string; polls: number; cancelled: boolean }> = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "POST" && req.url === "/jobs") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { output: string };
      const job = { id: `h${jobs.length + 1}`, output: body.output, polls: 0, cancelled: false };
      await mkdir(job.output, { recursive: true });
      await writeFile(join(job.output, "transcript.vtt"), "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\na participant's words\n");
      await writeFile(join(job.output, "segments.json"), JSON.stringify([{ start: 0, end: 1, text: "a participant's words" }]));
      jobs.push(job);
      return send(202, { id: job.id });
    }
    const m = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(req.url ?? "");
    const job = jobs.find((j) => j.id === m?.[1]);
    if (!job) return send(404, { error: { code: "NOT_FOUND", message: "no" } });
    if (m![2]) {
      job.cancelled = true;
      return send(202, { id: job.id, status: "running" });
    }
    job.polls++;
    return send(200, { id: job.id, status: job.cancelled ? "cancelled" : "running", progress: 0.5 });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, jobs };
}

async function until(fn: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("FR-851: a refusal inside a destruction", () => {
  it("NF11. a job cut by a destruction, a file of its set-aside folder replaced by a hard link to a person's file just before the open: the destruction rejects with an error that carries no system code and is of no class the service maps (the general answer, as for a failed overwrite); the person's file identical", async () => {
    const proj = await makeProject(kit, GOV);
    const sf = await recording(proj, "interview.mp3");
    const p = await persons(["notes.txt"]);
    const before = snap(p.file("notes.txt"));
    const H = join(p.dir, "hard-link-to-notes");
    linkSync(p.file("notes.txt"), H);
    const worker = await heldWorker();
    const c = new WorkerClient({ repo: kit.repo, worker: { baseUrl: worker.baseUrl, token: "stub-token-0123456789" }, pollMs: 10 });
    closers.unshift(() => c.close());
    const id = randomUUID();
    const job = await transcriptionJob(kit.repo, proj.id, sf.source.id, {}, { id });
    const run = c.submit(proj.id, job).then(
      (v) => v,
      (e: unknown) => e,
    );
    await until(() => (worker.jobs[0]?.polls ?? 0) > 0);
    const dir = `worker-${id}-`;
    const h = hook("beforeOpen", (x) => x.includes(dir) && x.endsWith("transcript.vtt"), (x) => renameSync(H, x));
    kit.clock.now = DAY;
    const r = await settle(destroyRaw(kit.repo, proj.id, [sf.assets[0]!.id], "tester", { includeDerived: true }));
    await run;
    expect(h.fired).toBe(true);
    expect(snap(p.file("notes.txt"))).toEqual(before);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.e.code).toBeUndefined();
    expect("errno" in (r.e as object)).toBe(false);
    // Its class extends Error directly: no class the service maps is on its chain, so the answer is the general one.
    expect(Object.getPrototypeOf(Object.getPrototypeOf(r.e))).toBe(Error.prototype);
    expect(r.e).toBeInstanceOf(NotTheCheckedFile);
  });
});

// ---------- the review's additions (Ruling R919 Q-D) ----------

/** A person's folder outside the library holding `F/x.bin` and `F/y.bin` (a real folder of the walked folder's name). */
async function personsWithF(): Promise<{ dir: string; x: string; y: string }> {
  const dir = join(kit.tmp, "my-files", randomUUID());
  await mkdir(join(dir, "F"), { recursive: true });
  const x = join(dir, "F", "x.bin");
  const y = join(dir, "F", "y.bin");
  await writeFile(x, `a person's own x.bin ${randomUUID()}`);
  await writeFile(y, `a person's own y.bin ${randomUUID()}`);
  return { dir, x, y };
}

describe("FR-851 (Ruling R919 Q-D): a folder above the walked folder swapped for a link to a person's folder with a real folder of the same name", () => {
  it.skipIf(win)("NF14. shredPath: the walk's start swapped after the first child of F is removed, so F's name now reaches the person's real F: refused (folder), both of the person's files present and identical", async () => {
    const p = await personsWithF();
    const before = [snap(p.x), snap(p.y)];
    const dir = await aside();
    const F = join(dir, "F");
    await mkdir(F);
    await writeFile(join(F, "x.bin"), Buffer.alloc(16 * 1024, 1));
    await writeFile(join(F, "y.bin"), Buffer.alloc(16 * 1024, 2));
    const h = hook("afterRm", (x) => x.startsWith(F + sep), () => swapForLink(dir, p.dir));
    const r = await settle(shredPath(dir));
    expect(h.fired).toBe(true);
    expect(existsSync(p.x) && existsSync(p.y)).toBe(true);
    expect([snap(p.x), snap(p.y)]).toEqual(before);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.e).toBeInstanceOf(NotTheCheckedFile);
    expect(r.e.kind).toBe("folder");
  });

  it.skipIf(win)("NF15. the sweep's overwrite: the set-aside folder swapped after the first file of F is overwritten, so F's name now reaches the person's real F: the sweep resolves, both of the person's files present and identical, the entry's name is gone", async () => {
    const p = await personsWithF();
    const before = [snap(p.x), snap(p.y)];
    const entry = await aside();
    const F = join(entry, "F");
    await mkdir(F);
    await writeFile(join(F, "x.bin"), Buffer.alloc(16 * 1024, 1));
    await writeFile(join(F, "y.bin"), Buffer.alloc(16 * 1024, 2));
    const h = hook("afterClose", (x) => x.startsWith(F + sep), () => swapForLink(entry, p.dir));
    await expect(removeStaleEntry(entry)).resolves.toBeUndefined();
    expect(h.fired).toBe(true);
    expect(existsSync(p.x) && existsSync(p.y)).toBe(true);
    expect([snap(p.x), snap(p.y)]).toEqual(before);
    expect(existsSync(entry)).toBe(false);
  });
});

describe("FR-851 (Ruling R919 Q-D): the guarded open's seam, device compare and flags", () => {
  it("NF16. the seam fails openForOverwrite before anything is opened: it rejects with the seam's error and no open is made", async () => {
    const X = join(await aside(), "x.bin");
    await writeFile(X, Buffer.alloc(1024, 3));
    const before = snap(X);
    const seen = await lstat(X, { bigint: true });
    shredSeams.failFor = (q) => q === X;
    const r = await settle(openForOverwrite(X, { dev: seen.dev, ino: seen.ino }));
    if (r.ok) await r.v.close();
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.e).not.toBeInstanceOf(NotTheCheckedFile);
    expect((r.e as Error).message).toBe("simulated overwrite failure");
    expect(hooks.opens).toBe(0);
    expect(snap(X)).toEqual(before);
  });

  it.skipIf(win)("NF17. the same inode on another device is not the checked file: openForOverwrite refuses (other), nothing written, the handle closed", async () => {
    const X = join(await aside(), "x.bin");
    await writeFile(X, `our own file ${randomUUID()}`);
    const before = snap(X);
    const seen = await lstat(X, { bigint: true });
    const r = await settle(openForOverwrite(X, { dev: seen.dev + 1n, ino: seen.ino }));
    if (r.ok) await r.v.close();
    expect(snap(X)).toEqual(before);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.e).toBeInstanceOf(NotTheCheckedFile);
    expect(r.e.kind).toBe("other");
    expect(hooks.opens).toBeGreaterThan(0);
    expect(hooks.closes).toBe(hooks.opens);
  });

  it.skipIf(win)("NF18. every overwrite's open (shredPath, a direct openForOverwrite, the sweep's overwrite) asks for read and write, no link followed at the last part, and no wait", async () => {
    const dir = await aside();
    const a = join(dir, "a.bin");
    const b = join(dir, "b.bin");
    await writeFile(a, Buffer.alloc(1024, 1));
    await writeFile(b, Buffer.alloc(1024, 2));
    await shredPath(a);
    const seen = await lstat(b, { bigint: true });
    const fh = await openForOverwrite(b, { dev: seen.dev, ino: seen.ino });
    await fh.close();
    const entry = await aside();
    const c = join(entry, "c.bin");
    await writeFile(c, Buffer.alloc(1024, 3));
    await removeStaleEntry(entry);
    const opened = hooks.openFlags.filter((o) => o.path === a || o.path === b || o.path === c);
    expect(opened.map((o) => o.path)).toEqual([a, b, c]);
    for (const o of opened) {
      expect(typeof o.flags).toBe("number");
      const f = o.flags as number;
      expect(f & (constants.O_RDONLY | constants.O_WRONLY | constants.O_RDWR)).toBe(constants.O_RDWR);
      expect(f & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
      expect(f & constants.O_NONBLOCK).toBe(constants.O_NONBLOCK);
    }
  });
});

// ---------- a walked folder that is gone ----------

describe("FR-851 (Ruling R919 Q-B): a walked folder whose name is gone ends its walk without an error", () => {
  it("NF13. a folder inside the walk removed by another program after its first child: shredPath resolves (a missing name follows nothing) and the walked folder is gone", async () => {
    const dir = await aside();
    const F = join(dir, "F");
    await mkdir(F);
    await writeFile(join(F, "x.bin"), Buffer.alloc(16 * 1024, 1));
    await writeFile(join(F, "y.bin"), Buffer.alloc(16 * 1024, 2));
    const h = hook("afterRm", (x) => x.startsWith(F + sep), () => rmSync(F, { recursive: true, force: true }));
    const r = await settle(shredPath(dir));
    expect(h.fired).toBe(true);
    expect(r.ok ? "resolved" : (r.e as { code?: unknown }).code ?? r.e).toBe("resolved");
    expect(existsSync(dir)).toBe(false);
  });
});

describe("FR-851 (Ruling R920 Q-1): the edges of a walk's re-check", () => {
  it.skipIf(win)("NF19. a system error other than a gone name at the re-check (the walked folder's parent replaced by a plain file, ENOTDIR): the walk is refused with that error, and the file not yet reached is not removed", async () => {
    const dir = await aside();
    const T = join(dir, "T");
    const F = join(T, "F");
    await mkdir(F, { recursive: true });
    await writeFile(join(F, "x.bin"), Buffer.alloc(16 * 1024, 1));
    await writeFile(join(F, "y.bin"), Buffer.alloc(16 * 1024, 2));
    const h = hook("afterRm", (x) => x.startsWith(F + sep), () => {
      renameSync(T, `${T}.moved`);
      writeFileSync(T, "a plain file where the folder was");
    });
    const r = await settle(shredPath(F));
    expect(h.fired).toBe(true);
    expect(r.ok ? "resolved" : (r.e as { code?: unknown }).code ?? r.e).toBe("ENOTDIR");
    expect(readdirSync(join(`${T}.moved`, "F")).length).toBe(1);
  });

  it("NF20. the walk's start folder gone at the re-check, and a person's folder renamed in at that name afterwards: the walk ends without removing the folder at that name, the person's file present and identical", async () => {
    const p = await persons(["notes.txt"]);
    const before = snap(p.file("notes.txt"));
    const dir = await aside();
    const T = join(dir, "T");
    await mkdir(T);
    await writeFile(join(T, "x.bin"), Buffer.alloc(16 * 1024, 1));
    await writeFile(join(T, "y.bin"), Buffer.alloc(16 * 1024, 2));
    const away = hook("afterRm", (x) => x.startsWith(T + sep), () => renameSync(T, `${T}.moved`));
    const back = hook("lstatFailed", (x) => x === T, () => renameSync(p.dir, T));
    const r = await settle(shredPath(T));
    expect(away.fired).toBe(true);
    expect(back.fired).toBe(true);
    expect(r.ok ? "resolved" : (r.e as { code?: unknown }).code ?? r.e).toBe("resolved");
    expect(existsSync(join(T, "notes.txt"))).toBe(true);
    expect(snap(join(T, "notes.txt"))).toEqual(before);
  });
});

// ---------- the press point: an unswapped file is never refused ----------

describe("FR-851 (Q7): a file that was not swapped is overwritten as before", () => {
  it("NF12. nothing swapped: a 3 MiB file, a folder with two levels, and a direct guarded open with its own lstat: every hard link reads zeros over its full length, the paths are gone, nothing rejects", async () => {
    const dir = await aside();
    const big = join(dir, "big.bin");
    await writeFile(big, Buffer.alloc(3 * 1024 * 1024, 0x5a));
    const bigLink = await linkTo(big);
    await expect(shredPath(big)).resolves.toBeUndefined();
    expect(existsSync(big)).toBe(false);
    expect(await zeros(bigLink)).toBe(true);

    const tree = join(dir, "tree");
    await mkdir(join(tree, "one", "two"), { recursive: true });
    const files = [join(tree, "a.bin"), join(tree, "one", "b.bin"), join(tree, "one", "two", "c.bin")];
    for (const [i, f] of files.entries()) await writeFile(f, Buffer.alloc(20_000 + i, 0x41 + i));
    const links = [];
    for (const f of files) links.push(await linkTo(f));
    await expect(shredPath(tree)).resolves.toBeUndefined();
    expect(existsSync(tree)).toBe(false);
    expect(await Promise.all(links.map(zeros))).toEqual([true, true, true]);

    const one = join(dir, "one.bin");
    await writeFile(one, Buffer.alloc(70_000, 0x33));
    const oneLink = await linkTo(one);
    const seen = await lstat(one, { bigint: true });
    const fh = await openForOverwrite(one, { dev: seen.dev, ino: seen.ino });
    try {
      await overwriteThrough(fh);
    } finally {
      await fh.close();
    }
    expect(await zeros(oneLink)).toBe(true);
    expect(hooks.closes).toBe(hooks.opens);
  });
});

// ---------- FR-833 round 28 (H6): the synchronous twins for the index's log ----------

describe("FR-833 round 28 (H6): openForOverwriteSync opens only the checked file with one name; overwriteDetachedSync writes only a file no name reaches", () => {
  /** The descriptors open in this process (Linux), to see that a refusal closed what it opened. */
  const openFds = (): number | undefined => (existsSync("/proc/self/fd") ? readdirSync("/proc/self/fd").length : undefined);

  it.skipIf(win)("H6a. a symbolic link to a person's file, a folder, a FIFO and a second name are refused: undefined, nothing written, nothing left open", async () => {
    const p = await persons(["notes.txt", "thesis.docx"]);
    const before = { notes: snap(p.file("notes.txt")), thesis: snap(p.file("thesis.docx")) };
    const dir = await aside();
    const fds = openFds();
    const link = join(dir, "link.sqlite-wal");
    symlinkSync(p.file("notes.txt"), link);
    expect(openForOverwriteSync(link)).toBeUndefined();
    const folder = join(dir, "folder.sqlite-wal");
    mkdirSync(folder);
    expect(openForOverwriteSync(folder)).toBeUndefined();
    const fifo = join(dir, "fifo.sqlite-wal");
    let madeFifo = true;
    try {
      execFileSync("mkfifo", [fifo]);
    } catch {
      madeFifo = false;
    }
    if (madeFifo) expect(openForOverwriteSync(fifo)).toBeUndefined();
    const second = join(dir, "second.sqlite-wal");
    linkSync(p.file("thesis.docx"), second);
    expect(openForOverwriteSync(second)).toBeUndefined();
    expect(openForOverwriteSync(join(dir, "absent.sqlite-wal"))).toBeUndefined();
    expect(openFds()).toBe(fds);
    expect(snap(p.file("notes.txt"))).toEqual(before.notes);
    expect(snap(p.file("thesis.docx"))).toEqual(before.thesis);
  });

  it.skipIf(win)("H6b. a file swapped (a person's file renamed in) between the check and the open is refused; the seam refuses before anything is opened", async () => {
    const p = await persons(["diary.txt"]);
    const before = snap(p.file("diary.txt"));
    const dir = await aside();
    const wal = join(dir, "x.sqlite-wal");
    await writeFile(wal, Buffer.alloc(4096, 9));
    const theirs = join(dir, "theirs");
    linkSync(p.file("diary.txt"), theirs);
    unlinkSync(p.file("diary.txt")); // the person's file now has one name, in the folder: renamed in at the check
    hooks.afterLstatSync = { match: (x) => x === wal, run: () => renameSync(theirs, wal) };
    const fds = openFds();
    expect(openForOverwriteSync(wal)).toBeUndefined();
    expect(hooks.afterLstatSync).toBeUndefined(); // fired
    expect(openFds()).toBe(fds);
    const now = snap(wal);
    expect({ ...now, ino: before.ino }).toEqual(before); // the person's bytes, size and time, at its own inode
    expect(now.ino).toBe(before.ino);

    const y = join(dir, "y.sqlite-wal");
    await writeFile(y, Buffer.alloc(1024, 4));
    shredSeams.failFor = (q) => q === y;
    const opens = hooks.opens;
    expect(openForOverwriteSync(y)).toBeUndefined();
    expect(hooks.opens).toBe(opens);
    expect(readFileSync(y).every((b) => b === 4)).toBe(true);
  });

  it.skipIf(win)("H6c. an unswapped file with one name is opened; overwriteDetachedSync writes nothing while a name reaches it, and zeros its whole length once none does", async () => {
    const dir = await aside();
    const wal = join(dir, "z.sqlite-wal");
    await writeFile(wal, Buffer.alloc(3 * 1024 * 1024 + 17, 0x5a));
    const fd = openForOverwriteSync(wal);
    expect(fd).toBeTypeOf("number");
    const reader = openSync(wal, "r");
    try {
      expect(overwriteDetachedSync(fd!)).toBe(false);
      expect(readFileSync(wal).every((b) => b === 0x5a)).toBe(true);
      unlinkSync(wal);
      expect(overwriteDetachedSync(fd!)).toBe(true);
      const size = fstatSync(reader).size;
      expect(size).toBe(3 * 1024 * 1024 + 17);
      const buf = Buffer.alloc(size);
      expect(readSync(reader, buf, 0, size, 0)).toBe(size);
      expect(buf.every((b) => b === 0)).toBe(true);
    } finally {
      closeSync(fd!);
      closeSync(reader);
    }
  });
});
