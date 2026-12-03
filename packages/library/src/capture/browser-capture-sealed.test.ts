/**
 * FR-821: a page saved with the browser extension into an ENCRYPTED project never lies unsealed on the disk. Its stripped
 * HTML and its screenshot wait in `<library>/.tmp/capture-<id>/` while the post's download runs (or the store is
 * evaluated); there they are sealed with the project's key, in the project's one file format, as link capture seals what
 * it writes there, and the store takes them as already sealed. Every file under the library's folder is read at each
 * seam INSIDE the capture (the downloader's stand-in, which runs between the write and the store; the store itself) and
 * after every outcome: none holds the page's text or the screenshot's bytes. What is stored is unchanged: the same
 * originals, and the hash recorded is that of the plain bytes. A locked encrypted project is refused before anything is
 * written. A plain project is pinned as it was.
 */
import { createHash } from "node:crypto";
import { cp, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Project } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { OPEN_GOV, addSource, auditEvents, makeKit, makeProject, plainOf, walk, type Kit } from "../export/test-kit.js";
import { ProjectLockedError } from "../repo/errors.js";
import { decryptBytes } from "../repo/io.js";
import { projectDataKey } from "../repo/repo.js";
import { captureBrowserPage, stripHtmlSnapshot } from "./browser-capture.js";
import { pageTextIdle } from "./page-text.js";
import type { CaptureOutcome, LinkCapture } from "./link-capture.js";

/** Test seam: run once before the next sealing of a file (a lock landing mid-capture). */
const sealSeam: { before?: () => Promise<void> } = {};
vi.mock("../repo/io.js", async (orig) => {
  const real = await orig<typeof import("../repo/io.js")>();
  return {
    ...real,
    encryptBytes: async (...a: Parameters<typeof real.encryptBytes>) => {
      const hook = sealSeam.before;
      sealSeam.before = undefined;
      await hook?.();
      return real.encryptBytes(...a);
    },
  };
});

const GOV = OPEN_GOV.replace("downloader]", "downloader, browser_capture]");
const MARKER = "FR821-page-text-Zq7Wv3";
const HTML = `<html><head><title>t</title></head><body><p>${MARKER}</p><script>var s = 1;</script></body></html>`;
// The screenshot: a real PNG with a tail of its own, so its bytes are found nowhere else.
const PNG = Buffer.concat([tinyPng(), Buffer.from("FR821-png-tail-Kp4Xr8")]);
const PNG_TAIL = Buffer.from("FR821-png-tail-Kp4Xr8");
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-browser-sealed-");
});
afterEach(async () => {
  sealSeam.before = undefined;
  vi.restoreAllMocks();
  await kit.close();
});

/** Every file under the library's folder that holds the page's text or the screenshot's bytes in the clear. */
async function clearFiles(): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walk(kit.lib.root)) {
    let raw: Buffer;
    try {
      raw = await readFile(join(kit.lib.root, rel));
    } catch {
      continue; // a folder, or a file gone since the walk
    }
    if (raw.includes(MARKER) || raw.includes(PNG) || raw.includes(PNG_TAIL)) found.push(rel);
  }
  return found;
}

/** The crash test's own copy of a work folder, under a name no process holds (the next open sweeps it). */
const CRASHED = "capture-crashed-fr821";

/**
 * Every capture work folder under `.tmp` now, whether a capture still holds it or not (each kit has a library of its own),
 * so a folder left behind after the capture has ended is seen; only the crash test's own copy is not counted.
 */
async function workDirs(): Promise<string[]> {
  try {
    return (await readdir(join(kit.lib.root, ".tmp"))).filter((n) => n.startsWith("capture-") && n !== CRASHED);
  } catch {
    return [];
  }
}

/** A downloader stand-in: at its call (between the write and the store) the library is walked; then it answers `answer`. */
function standIn(answer: () => CaptureOutcome, seen: string[][]): LinkCapture {
  return {
    captureUrl: async () => {
      expect(await workDirs()).toHaveLength(1); // the page's files are written by now
      seen.push(await clearFiles());
      return answer();
    },
  } as unknown as LinkCapture;
}

/** The store of a source of its own, walked as it is called (the files are written by then); `fail` throws there instead. */
function watchCreate(seen: string[][], fail?: Error) {
  const real = kit.repo.createSource.bind(kit.repo);
  return vi.spyOn(kit.repo, "createSource").mockImplementation(async (...a: Parameters<typeof real>) => {
    expect(await workDirs()).toHaveLength(1);
    seen.push(await clearFiles());
    if (fail) throw fail;
    return real(...a);
  });
}

/** The audit entries as pinned, one line each: action, entity (an id named by what it is), decision, op, changes. */
function auditShape(events: Awaited<ReturnType<typeof auditEvents>>, sf: { source: { id: string }; assets: Array<{ id: string; kind: string }> }): string[] {
  const named = (e: (typeof events)[number]) =>
    !e.entity ? "-" : e.entity.type === "project" ? "project" : e.entity.id === sf.source.id ? "source" : `${e.entity.type}:${sf.assets.find((a) => a.id === e.entity!.id)?.kind ?? "?"}`;
  return events.map((e) => `${e.action} ${named(e)} ${e.decision?.result} ${String(e.details?.op)} changes=${String(e.details?.changes)} encrypted=${String(e.details?.encrypted)}`);
}

const input = { url: "https://example.org/page", screenshotPng: PNG.toString("base64"), html: HTML };

async function encrypted(gov = GOV): Promise<Project> {
  return makeProject(kit, gov, true);
}

describe("FR-821: an encrypted project's page is sealed in the temporary folder", () => {
  it("the marker survives the stripping (the test's premise)", async () => {
    expect(await stripHtmlSnapshot(HTML)).toContain(MARKER);
  });

  it("a page of its own: nothing in the clear at the store, nor after; the originals decrypt to the stripped HTML and the PNG, their hashes those of the plain bytes", async () => {
    const p = await encrypted();
    const seen: string[][] = [];
    watchCreate(seen);
    const r = await captureBrowserPage(kit.repo, p.id, input);
    expect(r.status).toBe("created");
    expect(seen).toEqual([[]]);
    expect(await clearFiles()).toEqual([]);
    const stripped = await stripHtmlSnapshot(HTML);
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    const page = sf.assets.find((a) => a.kind === "html-snapshot")!;
    const shot = sf.assets.find((a) => a.kind === "screenshot")!;
    expect(page.encrypted && shot.encrypted).toBe(true);
    expect((await plainOf(kit, p, page.path)).toString("utf8")).toBe(stripped);
    expect((await plainOf(kit, p, shot.path)).equals(PNG)).toBe(true);
    expect([page.sha256, page.bytes, page.mime]).toEqual([sha(stripped), Buffer.byteLength(stripped), "text/html"]);
    expect([shot.sha256, shot.bytes, shot.mime]).toEqual([sha(PNG), PNG.length, "image/png"]);
    expect(sf.source.provenance.captureMethod).toBe("browser_capture");
    expect(await workDirs()).toEqual([]);
  });

  // The page's HTML refused by the pre-scan (deeper than its limit of 2,000), so only the screenshot is kept, with a note.
  const DEEP = `<html><body><p>${MARKER}</p>${"<div>".repeat(2_100)}</body></html>`;
  it.each([
    { name: "only a screenshot", given: { url: input.url, screenshotPng: input.screenshotPng }, kinds: ["screenshot"], note: undefined },
    { name: "only the HTML", given: { url: input.url, html: HTML }, kinds: ["html-snapshot"], note: undefined },
    {
      name: "HTML refused (too deeply nested), the screenshot kept",
      given: { url: input.url, screenshotPng: input.screenshotPng, html: DEEP },
      kinds: ["screenshot"],
      note: "The page's HTML was not kept (too deeply nested); its screenshot was.",
    },
  ])("$name: nothing in the clear at the store, nor after; what is stored is sealed and decrypts to the PNG and/or the stripped HTML", async ({ given, kinds, note }) => {
    const p = await encrypted();
    const seen: string[][] = [];
    watchCreate(seen);
    const r = await captureBrowserPage(kit.repo, p.id, given);
    expect(r.status).toBe("created");
    expect(r.htmlNote).toBe(note);
    expect(seen).toEqual([[]]);
    expect(await clearFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    const originals = sf.assets.filter((a) => a.role === "original");
    expect(originals.map((a) => a.kind).sort()).toEqual(kinds);
    for (const a of originals) {
      expect(a.encrypted).toBe(true);
      // The stored file itself is sealed: its plain bytes are nowhere in it.
      const raw = await readFile(join(kit.lib.root, ...a.path.split("/")));
      expect(raw.includes(PNG_TAIL) || raw.includes(MARKER)).toBe(false);
      const plain = await plainOf(kit, p, a.path);
      const want = a.kind === "screenshot" ? PNG : Buffer.from(await stripHtmlSnapshot(HTML));
      expect(plain.equals(want)).toBe(true);
      expect([a.sha256, a.bytes]).toEqual([sha(want), want.length]);
    }
  });

  it("joined to the downloaded post: nothing in the clear while the download runs, nor after; the originals decrypt, hashed as plain", async () => {
    const p = await encrypted();
    const post = await addSource(kit, kit.repo.getProject(p.id), { title: "A post" });
    const seen: string[][] = [];
    const r = await captureBrowserPage(kit.repo, p.id, input, { linkCapture: standIn(() => ({ status: "created", sourceId: post.source.id }) as CaptureOutcome, seen) });
    expect(r.status).toBe("merged");
    expect(seen).toEqual([[]]);
    expect(await clearFiles()).toEqual([]);
    const stripped = await stripHtmlSnapshot(HTML);
    const sf = await kit.repo.getSource(p.id, post.source.id);
    const page = sf.assets.find((a) => a.kind === "html-snapshot")!;
    const shot = sf.assets.find((a) => a.kind === "screenshot")!;
    expect((await plainOf(kit, p, page.path)).toString("utf8")).toBe(stripped);
    expect((await plainOf(kit, p, shot.path)).equals(PNG)).toBe(true);
    expect([page.sha256, shot.sha256]).toEqual([sha(stripped), sha(PNG)]);
    expect(await workDirs()).toEqual([]);
  });

  it("the post's download fails: nothing in the clear while it runs, at the store of the page's own source, nor after", async () => {
    const p = await encrypted();
    const seen: string[][] = [];
    watchCreate(seen);
    const r = await captureBrowserPage(kit.repo, p.id, input, { linkCapture: standIn(() => ({ status: "failed", url: input.url }) as unknown as CaptureOutcome, seen) });
    expect(r.status).toBe("created");
    expect(seen).toEqual([[], []]);
    expect(await clearFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
  });

  it("refused by the project's rules: nothing in the clear at the store, nor after", async () => {
    const p = await encrypted(OPEN_GOV); // browser capture not allowed
    const seen: string[][] = [];
    watchCreate(seen);
    await expect(captureBrowserPage(kit.repo, p.id, input)).rejects.toThrow();
    expect(seen).toEqual([[]]);
    expect(await clearFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
  });

  it("an exception at the store: nothing in the clear at it, nor after", async () => {
    const p = await encrypted();
    const seen: string[][] = [];
    watchCreate(seen, new Error("the store broke"));
    await expect(captureBrowserPage(kit.repo, p.id, input)).rejects.toThrow("the store broke");
    expect(seen).toEqual([[]]);
    expect(await clearFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
  });

  it("a crash between the write and the store leaves sealed files in the project's format, which the next open sweeps", async () => {
    const p = await encrypted();
    const left = join(kit.lib.root, ".tmp", CRASHED);
    // What a crash at the store leaves is what the work folder holds then: copied under a name no process holds.
    vi.spyOn(kit.repo, "createSource").mockImplementation(async () => {
      const [dir] = await workDirs();
      await cp(join(kit.lib.root, ".tmp", dir!), left, { recursive: true });
      throw new Error("the process died");
    });
    await expect(captureBrowserPage(kit.repo, p.id, input)).rejects.toThrow("the process died");
    expect(await clearFiles()).toEqual([]);
    const k = projectDataKey(kit.repo, p.id)!;
    const names = (await readdir(left)).sort();
    expect(names).toHaveLength(2);
    const plain = await Promise.all(names.map(async (n) => decryptBytes((id) => (id === k.keyId ? k.key : undefined), await readFile(join(left, n)))));
    expect(plain.some((b) => b.equals(PNG))).toBe(true);
    expect(plain.some((b) => b.includes(MARKER))).toBe(true);
    vi.restoreAllMocks();
    await kit.reopen();
    expect((await walk(join(kit.lib.root, ".tmp"))).filter((n) => n.startsWith(CRASHED))).toEqual([]);
  });

  it("a locked encrypted project: refused before anything of the page is written, the downloader not asked", async () => {
    const p = await encrypted();
    await kit.repo.lockProject(p.id);
    const before = await walk(kit.lib.root);
    const seen: string[][] = [];
    const create = watchCreate(seen);
    const ask = vi.fn(async () => ({ status: "failed" }) as unknown as CaptureOutcome);
    await expect(captureBrowserPage(kit.repo, p.id, input)).rejects.toBeInstanceOf(ProjectLockedError);
    await expect(captureBrowserPage(kit.repo, p.id, input, { linkCapture: { captureUrl: ask } as unknown as LinkCapture })).rejects.toBeInstanceOf(ProjectLockedError);
    expect(create).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(await walk(kit.lib.root)).toEqual(before);
  });
});

describe("FR-821: a lock landing mid-capture", () => {
  it("as the page's files are sealed: refused as for a locked project (PROJECT_LOCKED), nothing of the page in the clear, nothing left", async () => {
    const p = await encrypted();
    sealSeam.before = () => kit.repo.lockProject(p.id);
    const seen: string[][] = [];
    const create = watchCreate(seen);
    await expect(captureBrowserPage(kit.repo, p.id, input)).rejects.toBeInstanceOf(ProjectLockedError);
    expect(create).not.toHaveBeenCalled();
    expect(await clearFiles()).toEqual([]);
    expect(await workDirs()).toEqual([]);
  });
});

describe("FR-821: what an encrypted project stores is as it was (pinned on the unchanged code)", () => {
  const shape = (sf: { assets: Array<{ role: string; kind: string; path: string; encrypted: boolean; sha256: string; bytes: number; mime: string }> }) =>
    sf.assets
      .filter((a) => a.role === "original")
      .map((a) => ({ kind: a.kind, name: a.path.slice(a.path.lastIndexOf("/") + 1), encrypted: a.encrypted, sha256: a.sha256, bytes: a.bytes, mime: a.mime }))
      .sort((a, b) => a.kind.localeCompare(b.kind));

  it("a page of its own", async () => {
    const p = await encrypted();
    const r = await captureBrowserPage(kit.repo, p.id, input);
    await pageTextIdle(kit.repo); // Ruling R847 (1): the page's text is made after the answer; its audit line is read below
    const stripped = await stripHtmlSnapshot(HTML);
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    expect(shape(sf)).toEqual([
      { kind: "html-snapshot", name: "2026-11-10 Unknown - example.org-page.html.enc", encrypted: true, sha256: "dbad5e013af25e297c6e610714d88aac090db24852315636fc2e72d597acb9b6", bytes: 289, mime: "text/html" },
      { kind: "screenshot", name: "2026-11-10 Unknown - example.org-page.png.enc", encrypted: true, sha256: "4c013845fe691a185faa83ccc16af627bd2efb54d27095cc3298e04e010d5d8b", bytes: 178, mime: "image/png" },
    ]);
    // The recorded hash is that of the plain bytes (the stripped HTML, the PNG as sent), not of the sealed file.
    expect([sha(stripped), sha(PNG)]).toEqual(["dbad5e013af25e297c6e610714d88aac090db24852315636fc2e72d597acb9b6", "4c013845fe691a185faa83ccc16af627bd2efb54d27095cc3298e04e010d5d8b"]);
    expect(auditShape(await auditEvents(kit, p), sf)).toEqual([
      "store project allow project.create changes=undefined encrypted=true",
      "capture source allow source.create changes=3 encrypted=undefined",
      "store source allow source.create changes=3 encrypted=undefined",
      "store source allow source.update changes=0 encrypted=undefined",
      // Stage 2, Task 2: the page's text, a derived asset in a change of its own after the source's.
      "store asset:page-text allow asset.derive changes=1 encrypted=undefined",
    ]);
  });

  it("joined to the downloaded post", async () => {
    const p = await encrypted();
    const post = await addSource(kit, kit.repo.getProject(p.id), { title: "A post" });
    const linkCapture = { captureUrl: async () => ({ status: "created", sourceId: post.source.id }) } as unknown as LinkCapture;
    await captureBrowserPage(kit.repo, p.id, input, { linkCapture });
    const stripped = await stripHtmlSnapshot(HTML);
    const sf = await kit.repo.getSource(p.id, post.source.id);
    expect(shape(sf)).toEqual([
      { kind: "html-snapshot", name: "2026-11-10 Smith - A post - page snapshot 2026-11-10 UTC.html.enc", encrypted: true, sha256: "dbad5e013af25e297c6e610714d88aac090db24852315636fc2e72d597acb9b6", bytes: 289, mime: "text/html" },
      { kind: "screenshot", name: "2026-11-10 Smith - A post - page screenshot 2026-11-10 UTC.png.enc", encrypted: true, sha256: "4c013845fe691a185faa83ccc16af627bd2efb54d27095cc3298e04e010d5d8b", bytes: 178, mime: "image/png" },
    ]);
    // The recorded hash is that of the plain bytes (the stripped HTML, the PNG as sent), not of the sealed file.
    expect([sha(stripped), sha(PNG)]).toEqual(["dbad5e013af25e297c6e610714d88aac090db24852315636fc2e72d597acb9b6", "4c013845fe691a185faa83ccc16af627bd2efb54d27095cc3298e04e010d5d8b"]);
    expect(auditShape(await auditEvents(kit, p), sf)).toEqual([
      "store project allow project.create changes=undefined encrypted=true",
      "capture source allow source.create changes=1 encrypted=undefined",
      "store source allow source.create changes=1 encrypted=undefined",
      "capture asset:screenshot allow asset.add-original changes=1 encrypted=undefined",
      "store asset:screenshot allow asset.add-original changes=1 encrypted=undefined",
      "capture asset:html-snapshot allow asset.add-original changes=1 encrypted=undefined",
      "store asset:html-snapshot allow asset.add-original changes=1 encrypted=undefined",
    ]);
  });
});

describe("FR-821: a plain project is as it was", () => {
  it("a page of its own: the same originals, kinds, names, hashes and audit entries", async () => {
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, input);
    await pageTextIdle(kit.repo); // Ruling R847 (1): the page's text is made after the answer; its audit line is read below
    const stripped = await stripHtmlSnapshot(HTML);
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    const originals = sf.assets
      .filter((a) => a.role === "original")
      .map((a) => ({ kind: a.kind, name: a.path.slice(a.path.lastIndexOf("/") + 1), encrypted: a.encrypted, sha256: a.sha256, bytes: a.bytes, mime: a.mime }))
      .sort((a, b) => a.kind.localeCompare(b.kind));
    expect(originals).toEqual([
      { kind: "html-snapshot", name: "2026-11-10 Unknown - example.org-page.html", encrypted: false, sha256: sha(stripped), bytes: Buffer.byteLength(stripped), mime: "text/html" },
      { kind: "screenshot", name: "2026-11-10 Unknown - example.org-page.png", encrypted: false, sha256: sha(PNG), bytes: PNG.length, mime: "image/png" },
    ]);
    // The stored files are the plain bytes.
    for (const a of sf.assets) {
      const raw = await readFile(join(kit.lib.root, ...a.path.split("/")));
      expect(sha(raw)).toBe(a.sha256);
    }
    expect(auditShape(await auditEvents(kit, p), sf)).toEqual([
      "store project allow project.create changes=undefined encrypted=false",
      "capture source allow source.create changes=3 encrypted=undefined",
      "store source allow source.create changes=3 encrypted=undefined",
      "store source allow source.update changes=0 encrypted=undefined",
      // Stage 2, Task 2: the page's text, a derived asset in a change of its own after the source's.
      "store asset:page-text allow asset.derive changes=1 encrypted=undefined",
    ]);
  });

  it("joined to the downloaded post: the same originals, labels, hashes and audit entries", async () => {
    const p = await makeProject(kit, GOV);
    const post = await addSource(kit, kit.repo.getProject(p.id), { title: "A post" });
    const linkCapture = { captureUrl: async () => ({ status: "created", sourceId: post.source.id }) } as unknown as LinkCapture;
    const r = await captureBrowserPage(kit.repo, p.id, input, { linkCapture });
    expect(r.status).toBe("merged");
    const stripped = await stripHtmlSnapshot(HTML);
    const sf = await kit.repo.getSource(p.id, post.source.id);
    const originals = sf.assets
      .filter((a) => a.role === "original")
      .map((a) => ({ kind: a.kind, name: a.path.slice(a.path.lastIndexOf("/") + 1), encrypted: a.encrypted, sha256: a.sha256, bytes: a.bytes, mime: a.mime }))
      .sort((a, b) => a.kind.localeCompare(b.kind));
    expect(originals).toEqual([
      { kind: "html-snapshot", name: "2026-11-10 Smith - A post - page snapshot 2026-11-10 UTC.html", encrypted: false, sha256: sha(stripped), bytes: Buffer.byteLength(stripped), mime: "text/html" },
      { kind: "screenshot", name: "2026-11-10 Smith - A post - page screenshot 2026-11-10 UTC.png", encrypted: false, sha256: sha(PNG), bytes: PNG.length, mime: "image/png" },
    ]);
    for (const a of sf.assets) {
      const raw = await readFile(join(kit.lib.root, ...a.path.split("/")));
      expect(sha(raw)).toBe(a.sha256);
    }
    expect(auditShape(await auditEvents(kit, p), sf)).toEqual([
      "store project allow project.create changes=undefined encrypted=false",
      "capture source allow source.create changes=1 encrypted=undefined",
      "store source allow source.create changes=1 encrypted=undefined",
      "capture asset:screenshot allow asset.add-original changes=1 encrypted=undefined",
      "store asset:screenshot allow asset.add-original changes=1 encrypted=undefined",
      "capture asset:html-snapshot allow asset.add-original changes=1 encrypted=undefined",
      "store asset:html-snapshot allow asset.add-original changes=1 encrypted=undefined",
    ]);
  });
});

describe("FR-821: a page that is not ASCII, and the temporary files' mode", () => {
  const TEXT = "Zoë café — 研究ノート 📚";
  const UNICODE_HTML = `<html><head><title>t</title></head><body><p>${TEXT}</p></body></html>`;

  it("accented letters, CJK and an emoji: an encrypted project's stored page decrypts to exactly the bytes a plain project stores (same sha256, recorded as such)", async () => {
    const sealed = await encrypted();
    const plain = await makeProject(kit, GOV);
    const stored: Buffer[] = [];
    const recorded: string[] = [];
    for (const p of [sealed, plain]) {
      const r = await captureBrowserPage(kit.repo, p.id, { url: input.url, html: UNICODE_HTML });
      const sf = await kit.repo.getSource(p.id, r.sourceId);
      const page = sf.assets.find((a) => a.kind === "html-snapshot")!;
      expect(page.encrypted).toBe(p === sealed);
      stored.push(page.encrypted ? await plainOf(kit, p, page.path) : await readFile(join(kit.lib.root, ...page.path.split("/"))));
      recorded.push(page.sha256);
    }
    expect(stored[0]!.equals(stored[1]!)).toBe(true);
    expect(sha(stored[0]!)).toBe(sha(stored[1]!));
    expect(stored[0]!.toString("utf8")).toContain(`<p>${TEXT}</p>`);
    expect(recorded).toEqual([sha(stored[1]!), sha(stored[1]!)]);
  });

  it.each([{ name: "an encrypted project" }, { name: "a plain project" }])("$name: every file in the work folder has mode 0600 when the store is called", async ({ name }) => {
    const p = name === "a plain project" ? await makeProject(kit, GOV) : await encrypted();
    const { stat } = await import("node:fs/promises"); // imported here: the file's own import lines stay untouched
    const modes: Array<[string, number]> = [];
    const real = kit.repo.createSource.bind(kit.repo);
    vi.spyOn(kit.repo, "createSource").mockImplementation(async (...a: Parameters<typeof real>) => {
      const tmp = join(kit.lib.root, ".tmp");
      for (const dir of (await readdir(tmp)).filter((n) => n.startsWith("capture-"))) {
        for (const f of await readdir(join(tmp, dir))) modes.push([`${dir.slice(0, 8)}/${f}`, (await stat(join(tmp, dir, f))).mode & 0o777]);
      }
      return real(...a);
    });
    const r = await captureBrowserPage(kit.repo, p.id, input);
    expect(r.status).toBe("created");
    expect(modes.map(([f]) => f).sort()).toEqual(["capture-/page.html", "capture-/screenshot.png"]);
    expect(modes.map(([, m]) => m.toString(8))).toEqual(["600", "600"]);
  });
});
