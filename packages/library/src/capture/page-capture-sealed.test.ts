import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import type { Project, SourceFile } from "@ao/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildPdf, tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { OPEN_GOV, PASS, auditEvents, makeKit, makeProject, plainOf, walk, type Kit } from "../export/test-kit.js";
import { INDEX_FILE, IndexHandle, createIndexSink, search } from "../index/index.js";
import { PolicyDeniedError, ProjectLockedError } from "../repo/errors.js";
import { decryptBytes } from "../repo/io.js";
import { projectDataKey } from "../repo/repo.js";
import { pauseBetweenSourceFilesForTests } from "../repo/sources.js";
import { seams, SimulatedCrash } from "../repo/testing.js";
import { TxnLog } from "../repo/txn.js";
import { stripHtmlSnapshot } from "./browser-capture.js";
import * as captureFile from "./capture-file.js";
import { capturePastedPage } from "./page-capture.js";
import { PageFetchEnded, type FetchedPage } from "./page-fetch/fetch.js";
import { pageTextIdle } from "./page-text.js";

// As in browser-capture-text.test, watch transient writes as well as the files left
// on disk. Take copies at the call so wiping an input later cannot mask a leak.
const writes: { path: string; bytes: Buffer; chunks?: number }[] = [];
function record(path: unknown, data: unknown) {
  if (typeof path === "string" && (typeof data === "string" || data instanceof Uint8Array)) {
    writes.push({ path, bytes: typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data) });
  }
}
let beforeRulesWrite: (() => void) | undefined;
let afterAuditWrite: (() => void) | undefined;
vi.mock("../fs/atomic.js", async (orig) => {
  const real = await orig<typeof import("../fs/atomic.js")>();
  return {
    ...real,
    writeFileAtomic(...a: Parameters<typeof real.writeFileAtomic>) {
      record(a[0], a[1]);
      return real.writeFileAtomic(...a);
    },
    writeSmallFileAtomic(...a: Parameters<typeof real.writeSmallFileAtomic>) {
      record(a[0], a[1]);
      if (a[0].endsWith(sep + "governance.yaml")) beforeRulesWrite?.();
      return real.writeSmallFileAtomic(...a);
    },
    writeFileAtomicSync(...a: Parameters<typeof real.writeFileAtomicSync>) {
      record(a[0], a[1]);
      return real.writeFileAtomicSync(...a);
    },
    async copyFileAtomic(...a: Parameters<typeof real.copyFileAtomic>) {
      const result = await real.copyFileAtomic(...a);
      record(a[1], await readFile(a[1]));
      return result;
    },
  };
});
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const writeFile = (...a: Parameters<typeof real.writeFile>) => {
    const [path, data, options] = a;
    if (typeof path === "string" && typeof data !== "string" && !ArrayBuffer.isView(data)) {
      // Observe each part as the real write pulls it. Also catch markers split across parts.
      const parts: Buffer[] = [];
      const observed = (async function* () {
        for await (const part of data) {
          parts.push(typeof part === "string" ? Buffer.from(part)
            : Buffer.from(new Uint8Array(part.buffer, part.byteOffset, part.byteLength)));
          yield part;
        }
      })();
      return real.writeFile(path, observed, options).finally(() => {
        writes.push({ path, bytes: Buffer.concat(parts), chunks: parts.length });
      });
    }
    record(a[0], a[1]);
    return real.writeFile(...a);
  };
  const appendFile = (...a: Parameters<typeof real.appendFile>) => {
    record(a[0], a[1]);
    return real.appendFile(...a);
  };
  return { ...real, default: { ...real, writeFile, appendFile }, writeFile, appendFile };
});
vi.mock("../repo/io.js", async (orig) => {
  const real = await orig<typeof import("../repo/io.js")>();
  return {
    ...real,
    async appendDurable(...a: Parameters<typeof real.appendDurable>) {
      record(a[0], a[1]);
      const undo = await real.appendDurable(...a);
      if (a[0].includes(sep + "audit" + sep)) afterAuditWrite?.();
      return undo;
    },
  };
});

const GOV = OPEN_GOV.replace("downloader]", "downloader, page_fetch]");
const URL = "https://example.org/Requestqxj?token=Querysvq";
const FINAL = "https://example.org/Finalmxk?token=Redirectzmw";
const WORD = "Unlistedwordqxz";
const GIVEN = "Givenbasisqjk";
const HTML = `<html><head><title>A page</title></head><body><article><p>${WORD} is on the page.</p></article><script>Scriptqkp()</script></body></html>`;
const PNG = Buffer.concat([tinyPng(), Buffer.from("Picturebkw")]);
const PDF = Buffer.concat([await buildPdf(), Buffer.from("\n%Printphj\n")]);
const markers = [WORD, "Scriptqkp", "Picturebkw", "Printphj", "Requestqxj", "Querysvq", "Finalmxk", "Redirectzmw", GIVEN];
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function page(): FetchedPage {
  return {
    requestedUrl: URL, finalUrl: FINAL, browserVersion: "123.4.5.6", status: 200, redirects: 1, notes: [],
    title: "A page", html: HTML, png: Buffer.from(PNG), pngSize: { width: 64, height: 64 }, pdf: Buffer.from(PDF), pdfPages: 1,
  };
}

let kit: Kit;
let handle: IndexHandle | undefined;
let stop: AbortController;
beforeEach(async () => {
  stop = new AbortController();
  writes.length = 0;
  kit = await makeKit("ao-pasted-sealed-");
});
afterEach(async () => {
  beforeRulesWrite = afterAuditWrite = undefined;
  pauseBetweenSourceFilesForTests(undefined);
  delete seams.crashAt;
  delete seams.failAuditAppendFor;
  delete seams.failUndo;
  vi.restoreAllMocks();
  await kit.lib.close();
  await pageTextIdle(kit.repo);
  handle?.close();
  handle = undefined;
  await kit.close();
});

function capture(p: Project, fetch = async () => page(), legalBasis?: string) {
  return capturePastedPage(kit.repo, p.id, URL, { fetch, stop: stop.signal, legalBasis });
}

const tmp = async (prefix: string) => (await readdir(join(kit.lib.root, ".tmp"))).filter(n => n.startsWith(prefix));
const creation = async (p: Project) => (await auditEvents(kit, p)).filter(e => e.details?.op === "source.create");
const underRoot = () => writes.filter(w => w.path.startsWith(kit.lib.root + sep));

async function expectSealed() {
  const leaked = (bytes: Buffer) => markers.some(m => bytes.includes(m));
  expect(underRoot().filter(w => leaked(w.bytes)).map(w => w.path)).toEqual([]);
  const paths = await walk(kit.lib.root);
  if (handle) expect(paths).toEqual(expect.arrayContaining([INDEX_FILE, INDEX_FILE + "-wal", INDEX_FILE + "-shm"]));
  for (const rel of paths) {
    const path = join(kit.lib.root, rel);
    expect(leaked(Buffer.from(rel)), rel).toBe(false);
    if ((await stat(path)).isFile()) expect(leaked(await readFile(path)), rel).toBe(false);
  }
}

async function expectNothing(p: Project) {
  expect(kit.repo.listSourceIds(p.id)).toEqual([]);
  expect(await readdir(join(kit.lib.root, p.folder, "Sources"))).toEqual([]);
  expect(await tmp("capture-")).toEqual([]);
  expect(await tmp("txn-")).toEqual([]);
  expect((await creation(p)).filter(e => e.decision?.result !== "deny")).toEqual([]);
  await expectSealed();
}

async function expectOriginals(p: Project, id: string, html = HTML) {
  const sf = await kit.repo.getSource(p.id, id);
  const files = sf.assets.filter(a => a.role === "original");
  expect(files.map(a => a.kind).sort()).toEqual(["html-snapshot", "page-pdf", "screenshot"]);
  const stripped = Buffer.from(await stripHtmlSnapshot(html));
  expect(stripped.toString()).toContain(WORD);
  for (const a of files) {
    const expected = a.kind === "screenshot" ? PNG : a.kind === "page-pdf" ? PDF : stripped;
    expect(a).toMatchObject({ encrypted: p.encryption.enabled, bytes: expected.length, sha256: sha(expected) });
    expect((await plainOf(kit, p, a.path)).equals(expected)).toBe(true);
    expect(sf.source.provenance.fileHashes[a.id]).toBe(a.sha256);
  }
  return sf;
}

it.each([true, false])("stages large HTML in parts and reopens the exact UTF-8 snapshot (encrypted=%s)", async encrypted => {
  const p = await makeProject(kit, GOV, encrypted);
  // Place a surrogate pair across the first 64 Ki UTF-16 units of the cleaned page.
  const offset = (await stripHtmlSnapshot(HTML)).indexOf(WORD);
  expect(offset).toBeGreaterThan(0);
  const text = WORD.padEnd(64 * 1024 - 1 - offset, "界") + "📚" + WORD;
  const html = HTML.replace(WORD, text);
  const real = kit.repo.createSource.bind(kit.repo);
  const create = vi.spyOn(kit.repo, "createSource").mockImplementationOnce(async (...args) => {
    const path = args[2].find(a => a.kind === "html-snapshot")!.path;
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    const staged = underRoot().filter(w => w.path === path);
    expect(staged).toHaveLength(1);
    expect.soft(staged[0]!.chunks ?? 1).toBeGreaterThan(1);
    expect(staged[0]!.bytes.equals(await readFile(path))).toBe(true);
    if (encrypted) await expectSealed();
    return real(...args);
  });
  const { sourceId } = await capture(p, async () => ({ ...page(), html }));
  expect(create).toHaveBeenCalledTimes(1);
  await pageTextIdle(kit.repo);
  expect(await tmp("capture-")).toEqual([]);
  await kit.reopen();
  if (encrypted && !kit.repo.isUnlocked(p.id)) await kit.repo.unlockProject(p.id, PASS);
  await expectOriginals(p, sourceId, html);
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
  if (encrypted) await expectSealed();
});

it.each(["Stop", "lock", "Stop then lock"])("%s at the end of sealing large HTML prevents even a temporary write", async when => {
  const p = await makeProject(kit, GOV, true);
  const before = (await auditEvents(kit, p)).length;
  const real = captureFile.sealCaptureChunks;
  const seal = vi.spyOn(captureFile, "sealCaptureChunks").mockImplementationOnce(async (...args) => {
    const chunks = await real(...args);
    if (when !== "lock") stop.abort();
    if (when !== "Stop") await kit.repo.lockProject(p.id);
    return chunks;
  });
  const create = vi.spyOn(kit.repo, "createSource");
  const html = HTML.replace(WORD, WORD + "界".repeat(64 * 1024));
  const running = capture(p, async () => ({ ...page(), html, png: undefined, pdf: undefined }));
  if (when === "Stop") await expect(running).rejects.toMatchObject({ end: "stopped" });
  else {
    await expect(running).rejects.toBeInstanceOf(ProjectLockedError);
    await kit.repo.unlockProject(p.id, PASS);
  }
  expect(seal).toHaveBeenCalledTimes(1);
  expect(create).not.toHaveBeenCalled();
  expect((await auditEvents(kit, p)).slice(before).map(e => e.action)).toEqual(when === "Stop" ? [] : ["key.unlock"]);
  await expectNothing(p);
  expect(underRoot().filter(w => w.path.includes(sep + ".tmp" + sep + "capture-")).map(w => w.path)).toEqual([]);
});

it.each([true, false])("the three private temporary files hold exactly the originals (encrypted=%s)", async encrypted => {
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
  const p = await makeProject(kit, GOV, encrypted);
  const real = kit.repo.createSource.bind(kit.repo);
  const create = vi.spyOn(kit.repo, "createSource").mockImplementation(async (...args) => {
    const dirs = await tmp("capture-");
    expect(dirs).toHaveLength(1);
    const dir = join(kit.lib.root, ".tmp", dirs[0]!);
    const staged = (await readdir(dir)).map(n => join(dir, n));
    expect(staged).toHaveLength(3);
    expect(underRoot().filter(w => w.path.startsWith(dir + sep)).map(w => w.path).sort()).toEqual(staged.sort());
    const key = projectDataKey(kit.repo, p.id);
    const hashes = [];
    for (const path of staged) {
      if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
      const raw = await readFile(path);
      hashes.push(sha(key ? await decryptBytes(id => id === key.keyId ? key.key : undefined, raw) : raw));
    }
    expect(hashes.sort()).toEqual([sha(PNG), sha(PDF), sha(Buffer.from(await stripHtmlSnapshot(HTML)))].sort());
    if (encrypted) await expectSealed();
    return real(...args);
  });
  const { sourceId } = await capture(p, undefined, GIVEN);
  expect(create).toHaveBeenCalledTimes(1);
  await pageTextIdle(kit.repo);
  expect(await tmp("capture-")).toEqual([]);
  const sf = await expectOriginals(p, sourceId);
  expect(sf.source.provenance.legal.basis).toBe(GIVEN);
  const text = sf.assets.find(a => a.kind === "page-text")!;
  expect(text.encrypted).toBe(encrypted);
  expect((await plainOf(kit, p, text.path)).toString()).toContain(WORD);
  expect(search(handle.db, { text: WORD }).items.map(i => i.id)).toEqual([sourceId]);
  for (const asset of sf.assets) {
    expect(underRoot().some(w => w.path === join(kit.lib.root, asset.path)), asset.kind).toBe(true);
  }
  if (encrypted) {
    await expectSealed();
    await kit.repo.lockProject(p.id);
    expect(search(handle.db, { text: WORD }).total).toBe(0);
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    await expectSealed();
  }
});

it.each(["before-changes", "before-audit", "between-audit", "before-marker-delete"] as const)(
  "a crash at %s leaves one complete sealed source or nothing after recovery", async point => {
    const p = await makeProject(kit, GOV, true);
    const manifest = join(kit.lib.root, p.folder, "manifest.json");
    const before = await readFile(manifest);
    seams.crashAt = point;
    await expect(capture(p)).rejects.toBeInstanceOf(SimulatedCrash);
    // The encrypted source replaces the manifest. Its old bytes wait beside the marker.
    const files = (await tmp("txn-")).sort();
    const txn = /^txn-([0-9a-f-]+)\.json$/.exec(files[0]!)?.[1];
    expect(txn).toBeDefined();
    expect(files).toEqual([`txn-${txn}.json`, `txn-${txn}.orig-0`]);
    expect(await readFile(join(kit.lib.root, ".tmp", files[1]!))).toEqual(before);
    await expectSealed();
    await kit.reopen();
    if (!kit.repo.isUnlocked(p.id)) await kit.repo.unlockProject(p.id, PASS);
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
    expect(await tmp("txn-")).toEqual([]);
    expect(await tmp("capture-")).toEqual([]);
    if (point !== "before-marker-delete") {
      expect(await readFile(manifest)).toEqual(before);
      await expectNothing(p);
      return;
    }
    const ids = kit.repo.listSourceIds(p.id);
    expect(ids).toHaveLength(1);
    await expectOriginals(p, ids[0]!);
    const events = await creation(p);
    expect(events.map(e => e.action)).toEqual(["capture", "store"]);
    expect(events.map(e => e.details?.txn)).toEqual([txn, txn]);
    await expectSealed();
  },
);

it("an audit write failure rolls the whole page back and discards the temporary copies", async () => {
  const p = await makeProject(kit, GOV, true);
  const before = await auditEvents(kit, p);
  seams.failAuditAppendFor = p.id;
  await expect(capture(p)).rejects.toThrow("simulated audit append failure");
  expect(await auditEvents(kit, p)).toEqual(before);
  await expectNothing(p);
});

it("a locked project refuses the fetch itself", async () => {
  const p = await makeProject(kit, GOV, true);
  await kit.repo.lockProject(p.id);
  const fetch = vi.fn(async () => page());
  await expect(capture(p, fetch)).rejects.toBeInstanceOf(ProjectLockedError);
  expect(fetch).not.toHaveBeenCalled();
  expect(await tmp("capture-")).toEqual([]);
});

it.each(["during fetch", "after sealing"])("a lock and unlock %s still prevent storage", async when => {
  const p = await makeProject(kit, GOV, true);
  const fetched = page();
  const buffers = [fetched.png!, fetched.pdf!];
  const cycle = async () => {
    await kit.repo.lockProject(p.id);
    await kit.repo.unlockProject(p.id, PASS);
  };
  const real = kit.repo.createSource.bind(kit.repo);
  const create = vi.spyOn(kit.repo, "createSource").mockImplementationOnce(async (...args) => {
    expect(await tmp("capture-")).toHaveLength(1);
    if (when === "after sealing") await cycle();
    return real(...args);
  });
  await expect(capture(p, async () => {
    if (when === "during fetch") await cycle();
    return fetched;
  })).rejects.toBeInstanceOf(ProjectLockedError);
  for (const bytes of buffers) expect(bytes.every(b => b === 0)).toBe(true);
  expect(create).toHaveBeenCalledTimes(when === "during fetch" ? 0 : 1);
  await expectNothing(p);
});

it.each(["during fetch", "writing source", "between audit entries"])("Stop %s rolls back the page", async when => {
  const p = await makeProject(kit, GOV, true);
  const before = await auditEvents(kit, p);
  if (when === "writing source") pauseBetweenSourceFilesForTests(async () => stop.abort());
  if (when === "between audit entries") afterAuditWrite = () => stop.abort();
  const running = capture(p, async () => {
    if (when === "during fetch") stop.abort();
    return page();
  });
  await expect(running).rejects.toBeInstanceOf(PageFetchEnded);
  await expect(running).rejects.toMatchObject({ end: "stopped" });
  expect(stop.signal.aborted).toBe(true);
  expect(await auditEvents(kit, p)).toEqual(before);
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
  await expectNothing(p);
});

it.each(["Stop", "lock", "Stop with interrupted rollback"])(
  "%s while recording undo for the final audit entry rolls back the page", async fault => {
    // Each decision starts a new segment, so rollback must also remove the first segment it wrote.
    await kit.reopen({ auditSegmentSize: 1 });
    const p = await makeProject(kit, GOV, true);
    const logs = async (name: string) => {
      const dir = join(kit.lib.root, p.folder, name);
      return Promise.all((await readdir(dir)).sort().map(async file => [file, await readFile(join(dir, file))]));
    };
    const before = [await logs("changes"), await logs("audit")];
    let plans = 0;
    let locking: Promise<void> | undefined;
    const append = TxnLog.prototype.append;
    const spy = vi.spyOn(TxnLog.prototype, "append").mockImplementation(async function (this: TxnLog, u) {
      await append.call(this, u);
      if (!u.path.includes(sep + "audit" + sep) || ++plans !== 2) return;
      // Lock signals immediately, but waits for this mutation to leave the write queue.
      if (fault === "lock") locking = kit.repo.lockProject(p.id);
      else {
        if (fault === "Stop with interrupted rollback") seams.failUndo = "append";
        stop.abort();
      }
    });
    const running = capture(p);
    if (fault === "lock") await expect(running).rejects.toBeInstanceOf(ProjectLockedError);
    else await expect(running).rejects.toMatchObject({ end: "stopped" });
    await locking;
    spy.mockRestore();
    expect(plans).toBe(2);
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);
    if (fault === "Stop with interrupted rollback") {
      expect(await tmp("txn-")).not.toHaveLength(0);
      delete seams.failUndo;
    } else {
      expect(await tmp("txn-")).toEqual([]);
      expect([await logs("changes"), await logs("audit")]).toEqual(before);
    }
    await kit.reopen({ auditSegmentSize: 1 });
    expect([await logs("changes"), await logs("audit")]).toEqual(before);
    if (!kit.repo.isUnlocked(p.id)) await kit.repo.unlockProject(p.id, PASS);
    expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
    await expectNothing(p);
  },
);

it("Stop after the two audit entries preserves the committed source and returns its id", async () => {
  const p = await makeProject(kit, GOV, true);
  let entries = 0;
  afterAuditWrite = () => { if (++entries === 2) stop.abort(); };
  const { sourceId } = await capture(p);
  expect(stop.signal.aborted).toBe(true);
  await pageTextIdle(kit.repo);
  expect(kit.repo.listSourceIds(p.id)).toEqual([sourceId]);
  await expectOriginals(p, sourceId);
  expect(await tmp("capture-")).toEqual([]);
  expect((await creation(p)).map(e => e.action)).toEqual(["capture", "store"]);
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
  await expectSealed();
});

const rules = (basis: string, method = "page_fetch", identifiable = true) =>
  `captureMethods: [${method}]
identifiability: { containsIdentifiable: ${identifiable} }
consent: { requireLegalBasis: true, defaultLegalBasis: { social-media: Socialsecret${basis ? ", web-page: " + basis : ""} } }
`;

// Start the real createSource while the edit owns the queue but before governance.yaml
// has changed. An out-of-queue read would still find the old default or permission.
function editAtStore(p: Project, edit: () => Promise<unknown>) {
  const create = kit.repo.createSource.bind(kit.repo);
  vi.spyOn(kit.repo, "createSource").mockImplementationOnce(async (...args) => {
    expect(args[0]).toBe(p.id);
    let queued: Promise<SourceFile> | undefined;
    beforeRulesWrite = () => { queued = create(...args); };
    await edit();
    expect(queued).toBeDefined();
    return queued!;
  });
}

for (const when of ["during fetch", "ahead of the queued store"]) {
  it.each([
    { what: "method disabled", next: rules("Oldsecret", ""), action: "capture", reason: "Capture method page_fetch is not enabled for this project" },
    { what: "web basis removed", next: rules(""), action: "store", reason: "Record a legal basis for identifiable data before storing it" },
  ])(`$what ${when} refuses the page and audits a single private denial`, async ({ next, action, reason }) => {
    const p = await makeProject(kit, rules("Oldsecret"), true);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    const edit = () => kit.repo.setGovernance(p.id, next, { baseSha256: sha256, reason: "Revise rules" });
    if (when !== "during fetch") editAtStore(p, edit);
    const running = capture(p, async () => {
      if (when === "during fetch") await edit();
      return page();
    });
    await expect(running).rejects.toBeInstanceOf(PolicyDeniedError);
    await expect(running).rejects.toMatchObject({ action, reason });
    const denied = (await auditEvents(kit, p)).filter(e => e.decision?.result === "deny");
    expect(denied).toMatchObject([{ action, decision: { reason } }]);
    expect(JSON.stringify(denied)).not.toMatch(/secret|example\.org/);
    await expectNothing(p);
  });
}

it.each([
  { given: undefined, expected: "Newsecret", category: "web-page" },
  { given: "  " + GIVEN + "  ", expected: GIVEN, category: "given" },
])("resolves the $category basis and identifiability under the rules in the write queue", async ({ given, expected, category }) => {
  const p = await makeProject(kit, rules("Oldsecret", "page_fetch", false), true);
  const { sha256 } = await kit.repo.getGovernance(p.id);
  editAtStore(p, () => kit.repo.setGovernance(p.id, rules("Newsecret"), { baseSha256: sha256, reason: "Revise rules" }));
  const { sourceId } = await capture(p, undefined, given);
  await pageTextIdle(kit.repo);
  const sf = await kit.repo.getSource(p.id, sourceId);
  expect(sf.source.provenance).toMatchObject({ identifiable: true, legal: { basis: expected } });
  const events = await creation(p);
  expect(events.map(e => [e.action, e.details?.method, e.details?.legalCategory])).toEqual([
    ["capture", "page_fetch", category], ["store", "page_fetch", category],
  ]);
  expect(JSON.stringify(events)).not.toMatch(/secret|example\.org/);
  await expectSealed();
});
