import * as fs from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { OPEN_GOV, PASS, addSource, auditEvents, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { _renameRetry } from "../fs/atomic.js";
import { readJobJournal } from "../job-journal.js";
import { jobProcessSeams, type JobProcessLauncher } from "../job-process.js";
import { isClosed, whileOpen } from "../library.js";
import { LibraryClosedError, ProjectLockedError } from "../repo/errors.js";
import * as io from "../repo/io.js";
import { projectDataKey, setProjectAutomation } from "../repo/repo.js";
import { pauseBetweenSourceFilesForTests } from "../repo/sources.js";
import * as copies from "../stored-copies.js";
import { WorkerClient, publishSeams } from "../worker-client.js";
import { captureBrowserPage, htmlStripStats } from "./browser-capture.js";
import { createLinkCapture, type LinkCapture } from "./link-capture.js";
import { pageTextIdle, pageTextStats } from "./page-text.js";
import { ownTempPlace, type OwnTempPlace } from "../working-copies-testing.js";

const { readdir, writeFile } = fs;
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

/** The test's own temporary place: its helper jobs' working copies lie there (decision 38 b). */
let temp: OwnTempPlace;

beforeEach(async () => {
  kit = await makeKit("ao-browser-closing-");
  temp = ownTempPlace(kit.tmp);
  closing = new AbortController();
  staged.length = 0;
});
afterEach(async () => {
  afterWrite = undefined;
  delete publishSeams.afterFile;
  delete jobProcessSeams.beforeSpawn;
  _renameRetry.force = false;
  pauseBetweenSourceFilesForTests(undefined);
  vi.restoreAllMocks();
  await kit.lib.close();
  await pageTextIdle(kit.repo);
  temp.restore();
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

// Keep the real journal, private output, publication and cleanup. Only the worker's HTTP replies are synthetic.
function mediaWorker(onReply: (type: string) => void | Promise<void>, jobProcess?: JobProcessLauncher) {
  let job: { output: string; type: string };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    if (init?.method === "POST") {
      job = JSON.parse(String(init.body));
      if (job.type === "capture.download") {
        await writeFile(join(job.output, "page.mp4"), "synthetic");
        await writeFile(join(job.output, "page.info.json"), '{"title":"Partial"}');
      }
      return Response.json({ id: "fake" });
    }
    const { output, type } = job;
    await onReply(type);
    const data = type === "audio.transcribe"
      ? { texts: { "segments.json": "[]", "transcript.vtt": "WEBVTT" } }
      : { meta: { files: [join(output, "page.mp4")], infoJson: [join(output, "page.info.json")], partial: true, errorCode: "RATE_LIMITED" } };
    return Response.json({ status: "done", result: { output, ...data } });
  });
  return new WorkerClient({ repo: kit.repo, worker: { baseUrl: "http://127.0.0.1:1", token: "test" }, pollMs: 1, jobProcess });
}

function captureWithWorker(worker: WorkerClient, projectId: string, profile = false) {
  const url = profile ? "https://www.youtube.com/@aoTest00001" : "https://youtu.be/aoTest00001";
  const linkCapture = createLinkCapture({ repo: kit.repo, worker });
  return captureBrowserPage(kit.repo, projectId, { url, screenshotPng: page.screenshotPng }, { linkCapture });
}

it.each(["input directory creation", "rename retry", "project lock"])("does not stage decrypted media after session closure during %s", async when => {
  const p = await makeProject(kit, GOV, true);
  await setProjectAutomation(kit.repo, p.id, { transcribeNewMedia: true });
  const worker = mediaWorker(() => {});
  const { mkdir, rename } = fs;
  const opened = vi.spyOn(fs, "open");
  let inputDir: string | undefined;
  const published: string[] = [];
  vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
    const result = await mkdir(...args);
    const dir = String(args[0]);
    if (dir.includes(sep + "worker-") && dir.endsWith(sep + "in")) {
      inputDir = dir;
      if (when === "project lock") await kit.repo.lockProject(p.id);
      if (when !== "rename retry") closing.abort();
    }
    return result;
  });
  _renameRetry.force = when === "rename retry";
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (!inputDir || !String(to).startsWith(inputDir + sep)) return rename(from, to);
    if (!closing.signal.aborted) {
      closing.abort();
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    }
    await rename(from, to);
    published.push(await fs.readFile(to, "utf8"));
  });
  try {
    const locked = when === "project lock";
    await expect(whileOpen(kit.lib, closing.signal, () => captureWithWorker(worker, p.id))).rejects.toBeInstanceOf(locked ? ProjectLockedError : LibraryClosedError);
    expect(closing.signal.aborted).toBe(true);
    if (locked) await kit.repo.unlockProject(p.id, PASS);
    expect(kit.repo.listSourceIds(p.id)).toHaveLength(1);
    expect(published).toEqual([]);
    if (when !== "rename retry") expect(opened.mock.calls.some(([path]) => String(path).startsWith(inputDir + sep))).toBe(false);
    const journal = await readJobJournal(kit.lib.root, p.folder, p.id, projectDataKey(kit.repo, p.id));
    expect([...journal.records.values()]).toMatchObject([{ status: "done" }, { status: "cancelled", error: locked ? "PROJECT_LOCKED" : "CANCELLED" }]);
  } finally {
    await worker.close();
  }
});

it.each(["HTTP", "own process"])("stops before launching transcription when the library closes (%s)", async mode => {
  const p = await makeProject(kit, GOV, true);
  await setProjectAutomation(kit.repo, p.id, { transcribeNewMedia: true });
  const start = vi.fn(() => { throw new Error("unexpected launch"); });
  const worker = mediaWorker(() => {}, mode === "own process" ? { start } : undefined);
  if (mode === "own process") jobProcessSeams.beforeSpawn = () => kit.lib.close();
  else {
    const mkdir = fs.mkdir;
    let outputs = 0;
    vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
      const result = await mkdir(...args);
      const dir = String(args[0]);
      if (dir.includes(sep + "worker-") && dir.endsWith(sep + "out") && ++outputs === 2) await kit.lib.close();
      return result;
    });
  }
  try {
    await expect(captureWithWorker(worker, p.id)).rejects.toBeInstanceOf(LibraryClosedError);
    expect(isClosed(kit.lib)).toBe(true);
    expect(start).not.toHaveBeenCalled();
    // One job was handed to the worker: the download. Its end is acknowledged with one cancel (FR-863), which is a
    // POST too, so the jobs are counted by their address.
    const posts = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => new URL(String(url)).pathname);
    expect(posts.filter(path => path === "/jobs")).toHaveLength(1);
    expect(posts.filter(path => path !== "/jobs")).toEqual([expect.stringMatching(/^\/jobs\/[^/]+\/cancel$/)]);
  } finally {
    await worker.close();
  }
});

it.each(["download", "profile", "between files", "last file", "rename retry", "sealed rename retry", "transcript sealing"])(
  "worker publication stops at session closure (%s)", async when => {
    const transcript = when === "transcript sealing";
    const p = await makeProject(kit, GOV, transcript || when === "sealed rename retry");
    if (transcript) await setProjectAutomation(kit.repo, p.id, { transcribeNewMedia: true });
    const worker = mediaWorker(type => {
      if (when === "download" || when === "profile") closing.abort();
      if (type === "audio.transcribe") {
        const encrypt = io.encryptBytes;
        vi.spyOn(io, "encryptBytes").mockImplementationOnce(async (...args) => {
          const sealed = await encrypt(...args);
          closing.abort();
          return sealed;
        });
      }
    });
    const published: string[] = [];
    publishSeams.afterFile = async path => {
      published.push(basename(path));
      if (when === "between files" || (when === "last file" && published.length === 2)) closing.abort();
    };
    const unlink = vi.spyOn(fs, "unlink");
    let interrupted: string | undefined;
    if (when.endsWith("rename retry")) {
      _renameRetry.force = true;
      const rename = fs.rename;
      vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
        if (!interrupted && String(to).endsWith(sep + "page.info.json")) {
          interrupted = String(from);
          closing.abort();
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        }
        return rename(from, to);
      });
    }
    try {
      await expect(whileOpen(kit.lib, closing.signal, () => captureWithWorker(worker, p.id, when === "profile"))).rejects.toBeInstanceOf(LibraryClosedError);
      expect(published).toEqual(transcript || when === "last file" ? ["page.info.json", "page.mp4"] : when === "between files" ? ["page.info.json"] : []);
      if (when === "sealed rename retry") expect(unlink).toHaveBeenCalledWith(interrupted);
      expect(kit.repo.listSourceIds(p.id)).toHaveLength(transcript ? 1 : 0);
      expect((await readdir(join(kit.lib.root, ".tmp"))).filter(name => /^(capture|worker)-/.test(name))).toEqual([]);
      const journal = await readJobJournal(kit.lib.root, p.folder, p.id, projectDataKey(kit.repo, p.id));
      expect([...journal.records.values()].map(r => r.status)).toEqual(transcript ? ["done", "cancelled"] : ["cancelled"]);
    } finally {
      await worker.close();
    }
  },
);

it("a caller's own cancellation still wins when a lock and session closure coincide", async () => {
  const p = await makeProject(kit, GOV, true);
  const cancel = new AbortController();
  const worker = mediaWorker(() => {});
  vi.mocked(fetch).mockImplementation(async (_url, init) => {
    if (init?.method === "POST") return Response.json({ id: "fake" });
    cancel.abort();
    await kit.repo.lockProject(p.id);
    closing.abort();
    return Response.json({ status: "cancelled" });
  });
  try {
    const output = join(kit.lib.root, ".tmp", "capture-cancel");
    await expect(whileOpen(kit.lib, closing.signal, () => worker.submit(p.id, {
      type: "capture.download", input: "https://youtu.be/aoTest00001", output, signal: cancel.signal,
    }))).rejects.toMatchObject({ code: "CANCELLED" });
    expect(closing.signal.aborted).toBe(true);
  } finally {
    await worker.close();
  }
});

it("a worker that finishes before an ordinary cancellation takes effect still publishes its files", async () => {
  const p = await makeProject(kit, GOV);
  const cancel = new AbortController();
  const worker = mediaWorker(() => cancel.abort());
  try {
    const output = join(kit.lib.root, ".tmp", "capture-ordinary");
    const done = await whileOpen(kit.lib, closing.signal, () => worker.submit(p.id, {
      type: "capture.download", input: "https://youtu.be/aoTest00001", output, signal: cancel.signal,
    }));
    expect(done.files.map(file => basename(file))).toEqual(["page.info.json", "page.mp4"]);
  } finally {
    await worker.close();
  }
});

it("a direct browser capture without a session stops publishing if its library closes", async () => {
  const p = await makeProject(kit, GOV);
  const worker = mediaWorker(() => kit.lib.close());
  const published: string[] = [];
  publishSeams.afterFile = async path => void published.push(path);
  try {
    await expect(captureWithWorker(worker, p.id)).rejects.toBeInstanceOf(LibraryClosedError);
    expect(published).toEqual([]);
    const journal = await readJobJournal(kit.lib.root, p.folder, p.id, null);
    expect([...journal.records.values()].map(r => r.status)).toEqual(["running"]);
  } finally {
    await worker.close();
  }
});

it("a lock during publication takes precedence over browser session closure", async () => {
  const p = await makeProject(kit, GOV, true);
  const worker = mediaWorker(() => {});
  publishSeams.afterFile = async () => {
    await kit.repo.lockProject(p.id);
    closing.abort();
  };
  try {
    await expect(whileOpen(kit.lib, closing.signal, () => captureWithWorker(worker, p.id))).rejects.toBeInstanceOf(ProjectLockedError);
    await kit.repo.unlockProject(p.id, PASS);
    const journal = await readJobJournal(kit.lib.root, p.folder, p.id, projectDataKey(kit.repo, p.id));
    expect([...journal.records.values()]).toMatchObject([{ status: "cancelled", error: "PROJECT_LOCKED" }]);
  } finally {
    await worker.close();
  }
});
