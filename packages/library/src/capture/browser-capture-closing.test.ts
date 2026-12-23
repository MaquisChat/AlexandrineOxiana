import { readdir, writeFile } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { OPEN_GOV, PASS, addSource, auditEvents, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { whileOpen } from "../library.js";
import { LibraryClosedError, ProjectLockedError } from "../repo/errors.js";
import * as io from "../repo/io.js";
import { pauseBetweenSourceFilesForTests } from "../repo/sources.js";
import * as copies from "../stored-copies.js";
import type { WorkerClient } from "../worker-client.js";
import { captureBrowserPage, htmlStripStats } from "./browser-capture.js";
import { createLinkCapture, type LinkCapture } from "./link-capture.js";
import { pageTextIdle, pageTextStats } from "./page-text.js";

const GOV = OPEN_GOV.replace("downloader]", "downloader, browser_capture]");
const page = { url: "https://example.org/page", html: "<p>A saved page.</p>", screenshotPng: tinyPng().toString("base64") };
let kit: Kit;
let closing: AbortController;
let afterWrite: (() => void) | undefined;

// Observe transient staging as well as what remains after the capture cleans up.
const staged: string[] = [];
vi.mock("node:fs/promises", async orig => {
  const real = await orig<typeof import("node:fs/promises")>();
  return {
    ...real,
    async writeFile(...args: Parameters<typeof real.writeFile>) {
      const path = args[0];
      await real.writeFile(...args);
      if (typeof path === "string" && path.includes(sep + ".tmp" + sep + "capture-")) {
        staged.push(basename(path));
        afterWrite?.();
      }
    },
  };
});

beforeEach(async () => {
  kit = await makeKit("ao-browser-closing-");
  closing = new AbortController();
  staged.length = 0;
});
afterEach(async () => {
  afterWrite = undefined;
  pauseBetweenSourceFilesForTests(undefined);
  vi.restoreAllMocks();
  await kit.lib.close();
  await pageTextIdle(kit.repo);
  await kit.close();
});

it.each(["session", "handle"])("does not stage a page if its %s closes during HTML cleaning", async kind => {
  const p = await makeProject(kit, GOV);
  const before = await auditEvents(kit, p);
  const started = htmlStripStats().started;
  const save = () => captureBrowserPage(kit.repo, p.id, page);
  const running = kind === "session" ? whileOpen(kit.lib, closing.signal, save) : save();
  await Promise.resolve(); // stripHtmlSnapshot has taken a slot and started its worker.
  expect(htmlStripStats().started).toBe(started + 1);
  if (kind === "session") closing.abort();
  else await kit.lib.close();
  await expect(running).rejects.toBeInstanceOf(LibraryClosedError);
  expect(staged).toEqual([]);
  expect(await auditEvents(kit, p)).toEqual(before);
  expect(kit.repo.listSourceIds(p.id)).toEqual([]);
});

it.each(["sealing", "screenshot", "HTML"])("stops before the next write or store after closing during %s", async when => {
  const p = await makeProject(kit, GOV, true);
  const create = vi.spyOn(kit.repo, "createSource");
  if (when === "sealing") {
    const encrypt = io.encryptBytes;
    vi.spyOn(io, "encryptBytes").mockImplementationOnce(async (...args) => {
      const bytes = await encrypt(...args);
      closing.abort();
      return bytes;
    });
  } else {
    afterWrite = () => {
      if (staged.length === (when === "screenshot" ? 1 : 2)) closing.abort();
    };
  }
  await expect(whileOpen(kit.lib, closing.signal, () => captureBrowserPage(kit.repo, p.id, page))).rejects.toBeInstanceOf(LibraryClosedError);
  expect(staged).toEqual(when === "sealing" ? [] : when === "screenshot" ? ["screenshot.png"] : ["screenshot.png", "page.html"]);
  expect(create).not.toHaveBeenCalled();
  expect((await readdir(join(kit.lib.root, ".tmp"))).filter(name => name.startsWith("capture-"))).toEqual([]);
});

it("a lock and unlock outrank session closure before the storage turn", async () => {
  const p = await makeProject(kit, GOV, true);
  const create = kit.repo.createSource.bind(kit.repo);
  vi.spyOn(kit.repo, "createSource").mockImplementationOnce(async (...args) => {
    await kit.repo.lockProject(p.id);
    await kit.repo.unlockProject(p.id, PASS);
    closing.abort();
    return create(...args);
  });
  await expect(whileOpen(kit.lib, closing.signal, () => captureBrowserPage(kit.repo, p.id, page))).rejects.toBeInstanceOf(ProjectLockedError);
  expect(kit.repo.listSourceIds(p.id)).toEqual([]);
});

it("the active store finishes, but a closed session neither rechecks nor reports success", async () => {
  const p = await makeProject(kit, GOV);
  const recheck = vi.spyOn(kit.repo, "recheckSource");
  const started = pageTextStats().started;
  pauseBetweenSourceFilesForTests(async () => closing.abort());
  await expect(whileOpen(kit.lib, closing.signal, () => captureBrowserPage(kit.repo, p.id, page))).rejects.toBeInstanceOf(LibraryClosedError);
  expect(kit.repo.listSourceIds(p.id)).toHaveLength(1);
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
  expect(recheck).not.toHaveBeenCalled();
  expect(pageTextStats().started).toBe(started);
});

it("keeps a committed browser attachment on an incomplete download but withholds the merge result", async () => {
  const p = await makeProject(kit, GOV);
  const source = await addSource(kit, p, { title: "Partial download" });
  const id = source.source.id;
  const linkCapture = { captureUrl: async () => ({ status: "incomplete", sourceId: id }) } as unknown as LinkCapture;
  pauseBetweenSourceFilesForTests(async () => closing.abort());
  const shot = { url: page.url, screenshotPng: page.screenshotPng };
  await expect(whileOpen(kit.lib, closing.signal, () => captureBrowserPage(kit.repo, p.id, shot, { linkCapture }))).rejects.toBeInstanceOf(LibraryClosedError);
  expect((await kit.repo.getSource(p.id, id)).assets.map(a => a.kind)).toEqual(["screenshot"]);
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
});

it("an already ended session does not start a cleaner", async () => {
  const p = await makeProject(kit, GOV);
  const started = htmlStripStats().started;
  closing.abort();
  await expect(whileOpen(kit.lib, closing.signal, () => captureBrowserPage(kit.repo, p.id, page))).rejects.toBeInstanceOf(LibraryClosedError);
  expect(htmlStripStats().started).toBe(started);
  expect(staged).toEqual([]);
});

it.each(["download", "metadata", "store", "open"])("a partial download with session state %s", async when => {
  const p = await makeProject(kit, GOV);
  let workerStop: AbortSignal | undefined;
  const worker = {
    async submit(_projectId: string, job: { output: string; signal?: AbortSignal }) {
      workerStop = job.signal;
      const info = join(job.output, "info.json");
      const caption = join(job.output, "page.en.vtt");
      const video = join(job.output, "page.mp4");
      await writeFile(info, JSON.stringify({ title: "Partial" }));
      await writeFile(caption, "WEBVTT");
      await writeFile(video, "synthetic");
      if (when === "download") closing.abort();
      return { encrypted: false, meta: { infoJson: [info], files: [video, caption], partial: true, errorCode: "RATE_LIMITED" } };
    },
  } as unknown as WorkerClient;
  if (when === "metadata") {
    const drop = copies.dropStoredCopies;
    vi.spyOn(copies, "dropStoredCopies").mockImplementationOnce(async options => {
      await drop(options);
      closing.abort();
    });
  }
  if (when === "store") pauseBetweenSourceFilesForTests(async () => closing.abort());
  const derive = vi.spyOn(kit.repo, "addDerivedAsset");
  const linkCapture = createLinkCapture({ repo: kit.repo, worker });
  const post = { url: "https://youtu.be/aoTest00001", screenshotPng: page.screenshotPng };
  const running = whileOpen(kit.lib, closing.signal, () => captureBrowserPage(kit.repo, p.id, post, { linkCapture }));
  if (when === "open") {
    await expect(running).resolves.toMatchObject({ status: "merged", download: { status: "incomplete" } });
  } else {
    await expect(running).rejects.toBeInstanceOf(LibraryClosedError);
    expect(derive).not.toHaveBeenCalled();
    if (when !== "store") expect(staged).not.toContain("snapshot.platform-metadata.json");
    expect(workerStop?.aborted).toBe(true);
  }
  const ids = kit.repo.listSourceIds(p.id);
  if (when === "store" || when === "open") {
    expect(ids).toHaveLength(1);
    const sf = await kit.repo.getSource(p.id, ids[0]!);
    expect(sf.source.availability.status).toBe("incomplete");
    expect(sf.assets.map(a => a.kind)).toEqual(["video", "platform-metadata", ...(when === "open" ? ["platform-captions", "screenshot"] : [])]);
  } else expect(ids).toEqual([]);
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
});
