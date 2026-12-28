/**
 * FR-839, proof through the service: a destruction that is asked to take the texts too (`includeDerived`) takes every kind
 * of text this app makes from the raw files it destroys, and nothing else. In an encrypted project, with the press the
 * screen makes: all that is due. Every text is stored by the app's own writer, from what a stand-in for the media worker
 * gives it, and holds one invented word of its own, so that the search can be asked for it.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Asset, SourceFile } from "@ao/core";
import { WorkerClient, deviceDeps, ocrQueueFor, pageTextIdle } from "@ao/library";
import { openZip } from "../../../packages/library/src/extract/zip.js";
import { decryptBytes } from "../../../packages/library/src/repo/io.js";
import { projectDataKey, verifiedAuditEvents, type Repo } from "../../../packages/library/src/repo/repo.js";
import { useMemorySecrets } from "../../../packages/library/src/secrets-testing.js";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const PASS = "correct horse battery staple";
/** Identifiable sources, and a retention date long past: every raw file of an identifiable source is due at once. */
const RULES = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [manual_upload, downloader, browser_capture]
retention:
  rawDataDestroyAfter: 2020-01-01
`;

const VIDEO = "aoTest00021";
/** Of this one the platform gave its data and the subtitles, and no recording. */
const LONE = "aoTest00022";
const CHOIR = "https://www.tiktok.com/@harbour.choir";
const CHOIR_POST = "7100000000000000021";
/** The subtitles that come with each video, by its id. */
const SUBTITLES: Record<string, string> = { [VIDEO]: "Gorseparrow", [LONE]: "Hazelplover" };

let tmp: string;
let svc: LibraryService;
let repo: Repo;
let worker: Server;

// ---- a stand-in for the media worker ----

interface Job {
  type: string;
  input: string;
  output: string;
}
const vtt = (word: string) => `WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n${word}\n`;
/** What a recording says, or what stands on a scan: the last word of the invented file. */
const wordIn = async (file: string) => /(\w+)\s*$/.exec(await readFile(file, "utf8"))![1]!;

/** What the worker's tools give for each kind of job. In an encrypted project a transcription's texts come in the answer. */
async function run({ type, input, output }: Job): Promise<Record<string, unknown>> {
  if (type === "audio.transcribe") {
    const word = await wordIn(input);
    const segments = [{ start: 0, end: 2, text: word, lang: "en", flags: [] }];
    return { meta: { model: "small", detectedLanguages: ["en"], flaggedCount: 0 }, texts: { "transcript.vtt": vtt(word), "segments.json": JSON.stringify(segments) } };
  }
  if (type === "pdf.ocr") {
    await writeFile(output, "%PDF-1.4 the searchable copy");
    await writeFile(`${output}.txt`, `Read from the scan: ${await wordIn(input)}`);
    return { meta: {} };
  }
  if (type !== "capture.download") throw new Error(`no stand-in for ${type}`);
  const id = /(?:v=|\/video\/)(\w+)$/.exec(input)?.[1];
  const save = async (name: string, text: string) => {
    await writeFile(join(output, name), text);
    return join(output, name);
  };
  const post = (n: string) => ({ id: n, title: `Post ${n}`, description: "An invented post.", timestamp: 1767312000, webpage_url: input, language: "en", availability: "public" });
  const who = input.includes("tiktok") ? { channel: "Harbour Choir", uploader: "harbour.choir" } : { channel: "Harbour Channel", uploader: "Harbour Channel", uploader_id: "@harbour_channel" };
  const list = { _type: "playlist", id: "harbour.choir", title: "harbour.choir", description: "A choir that does not exist.", playlist_count: 1, webpage_url: input, entries: [{ _type: "url", id: CHOIR_POST, url: `${CHOIR}/video/${CHOIR_POST}`, title: "A song" }] };
  const info = await save(`${id ?? "list"}.info.json`, JSON.stringify({ ...(id ? post(id) : list), ...who }));
  const files: string[] = [];
  if (id && id !== LONE) files.push(await save(`${id}.mp4`, "an invented video"));
  if (id && SUBTITLES[id]) files.push(await save(`${id}.en.vtt`, vtt(SUBTITLES[id])));
  return { meta: { files, infoJson: [info], comments: [], tool: "yt-dlp", toolVersion: "2026.10.22", partial: false } };
}

async function standInWorker(): Promise<{ baseUrl: string; token: string }> {
  const jobs: Array<Record<string, unknown>> = [];
  worker = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    // FR-863: the engine acknowledges a job's end with a cancel; this stand-in has nothing more to drop.
    if (req.method === "POST" && (req.url ?? "").endsWith("/cancel")) return send(202, { id: (req.url ?? "").split("/")[2], status: "cancelled" });
    if (req.method === "POST") {
      const job = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Job;
      const ended = await run(job).then(
        (r) => ({ status: "done", progress: 1, result: { output: job.output, ...r } }),
        (err: unknown) => ({ status: "failed", error: { code: "TOOL_FAILED", message: String(err) } }),
      );
      return send(202, { id: `j${jobs.push(ended) - 1}` });
    }
    const id = /^\/jobs\/j(\d+)$/.exec(req.url ?? "")?.[1];
    return id === undefined ? send(404, {}) : send(200, { id: `j${id}`, ...jobs[Number(id)] });
  });
  await new Promise<void>((r) => worker.listen(0, "127.0.0.1", r));
  return { baseUrl: `http://127.0.0.1:${(worker.address() as { port: number }).port}`, token: "stub-token" };
}

// ---- the service, asked as the screens ask it ----

async function call(method: "GET" | "POST", url: string, body?: unknown, status = 200): Promise<any> {
  const res = await svc.app.inject({ method, url, headers: { authorization: `Bearer ${TOKEN}` }, ...(body !== undefined ? { payload: body as object } : {}) });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(status);
  return res.json();
}

const at = (path: string) => join(tmp, "Lib", ...path.split("/"));
const source = (pid: string, sid: string): Promise<SourceFile> => repo.getSource(pid, sid);
/** The sources the search finds for a word. */
const found = async (pid: string, word: string): Promise<string[]> => (await call("GET", `/projects/${pid}/sources?text=${word}`)).items.map((i: { id: string }) => i.id);

async function newProject(name: string): Promise<string> {
  return (await call("POST", "/projects", { name, governanceYaml: RULES, encryption: { enabled: true, passphrase: PASS } })).project.id;
}

/** A source with raw files of the researcher's own; each file's text ends with its word. */
async function newSource(pid: string, title: string, files: Array<[name: string, text: string]>, identifiable = true): Promise<SourceFile> {
  const dir = await mkdtemp(join(tmp, "in-"));
  for (const [name, text] of files) await writeFile(join(dir, name), text);
  return repo.createSource(
    pid,
    { projectIds: [pid], type: "interview", title: { variants: [{ lang: "en", kind: "original", value: title }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
    files.map(([name]) => ({ path: join(dir, name), role: "original" as const, handling: "copy" as const })),
    { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "consented" }, identifiable } },
  );
}

/** Does `make`, waits for the work it starts, and gives the files that were added to the source. */
async function added(pid: string, sid: string, make: () => Promise<unknown>): Promise<Asset[]> {
  const had = new Set((await source(pid, sid)).assets.map((a) => a.id));
  await make();
  await svc.state.idle();
  await pageTextIdle(repo);
  return (await source(pid, sid)).assets.filter((a) => !had.has(a.id));
}

/** The app's own transcript of the source's recording: its two files. */
async function transcribed(pid: string, sid: string): Promise<{ text: Asset; segments: Asset }> {
  const made = await added(pid, sid, () => call("POST", `/projects/${pid}/sources/${sid}/transcribe`, { model: "small" }, 202));
  expect(made.map((a) => [a.kind, a.path.replace(/^.*\.(?=\w+\.enc$)/, "")])).toEqual([["transcript", "vtt.enc"], ["transcript", "json.enc"]]);
  return { text: made[0]!, segments: made[1]! };
}

/** A person's correction of a transcript, saved as a version of its own. */
async function corrected(pid: string, sid: string, version: Asset, word: string): Promise<Asset> {
  const made = await added(pid, sid, () => call("POST", `/projects/${pid}/sources/${sid}/transcripts`, { format: "vtt", text: vtt(word), basedOn: version.id }));
  expect(made.map((a) => a.kind)).toEqual(["transcript"]);
  return made[0]!;
}

/** All that is due, as the screen lists it and as its press names it. */
const allDue = async (pid: string): Promise<string[]> => (await call("GET", `/projects/${pid}/retention`)).due.flatMap((d: { assetIds: string[] }) => d.assetIds);
const destroy = (pid: string, assetIds: string[], withTexts: boolean) => call("POST", `/projects/${pid}/retention/destroy`, { assetIds, confirm: true, ...(withTexts ? { includeDerived: true } : {}) });

/** What the audit log says of the project's last destruction. */
async function audited(pid: string): Promise<{ destroyedAssets: string[]; certificateSha256: string }> {
  const log = await verifiedAuditEvents(repo, pid);
  if (!log.ok) throw new Error("the audit log does not verify");
  const last = log.events.filter((e) => e.action === "delete" && (e.details as { op?: string }).op === "retention.destroy").at(-1);
  return last!.details as { destroyedAssets: string[]; certificateSha256: string };
}

const sha = async (path: string) => createHash("sha256").update(await readFile(path)).digest("hex");

/** Each backup in the library's folder and the files it holds, read out of the sealed archive itself, not from the app's list. */
async function backups(pid: string): Promise<Map<string, string[]>> {
  const { key, keyId } = projectDataKey(repo, pid)!;
  const out = new Map<string, string[]>();
  for (const name of (await readdir(at("Backups"))).filter((n) => n.endsWith(".zip.enc"))) {
    const opened = join(tmp, "opened.zip");
    await writeFile(opened, await decryptBytes((id) => (id === keyId ? key : undefined), await readFile(at(`Backups/${name}`))));
    const zip = await openZip(opened);
    out.set(name, zip.names());
    zip.close();
  }
  return out;
}

beforeAll(async () => {
  useMemorySecrets();
  tmp = await mkdtemp(join(tmpdir(), "ao-fr839-texts-"));
  const endpoint = await standInWorker();
  svc = await createService({
    token: TOKEN,
    deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 },
    logLevel: "silent",
    autoStartWorker: false,
    downloadSleep: async () => {},
    downloadFreeBytes: async () => null,
    worker: {
      start: async () => ({
        clientFor: (r, index) => new WorkerClient({ repo: r, worker: endpoint, pollMs: 5, ...(index ? { index } : {}) }),
        versions: async () => ({}),
        updateTools: async () => ({ ytDlp: { old: null, new: null, managed: false }, galleryDl: { version: null, pinned: true } }),
        stop: async () => {},
      }),
    },
  });
  await call("POST", "/libraries", { path: join(tmp, "Lib"), name: "Lib" });
  repo = svc.state.requireWritable().repo;
});
afterAll(async () => {
  await svc?.close();
  await new Promise((r) => (worker ? worker.close(r) : r(undefined)));
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-839: the raw files of an encrypted project destroyed with the texts made from them", () => {
  type Kind = "transcript" | "segments" | "correction" | "subtitles" | "loneSubtitles" | "scan" | "page";
  let pid: string;
  let folder: string;
  /** The interview in two parts, the interview that is not due, the scan and the profile. */
  let interview: string, other: string, scan: string, profile: string;
  /** The texts that go, each with its source and its word; the transcripts that stay. */
  let texts: Record<Kind, { sid: string; file: Asset; word: string }>;
  let earlier: { text: Asset; segments: Asset; correction: Asset };
  let others: { text: Asset; segments: Asset };
  let datedCopy: Asset;
  /** The raw files the press named, and what it was answered. */
  let named: string[];
  let certificate: { at: string; includeDerived: boolean; assets: Array<Record<string, unknown>> };
  /** As it was just before the press: every file the project's sources held, the profile's folder, the backups. */
  let files: Map<string, { sid: string; file: Asset; sha: string }>;
  let marks: unknown;
  let profileFolder: Record<string, string>;
  let heldBefore: Map<string, string[]>, heldAfter: Map<string, string[]>;

  /** A file's name in the project's folder, and so in a backup of the project. */
  const inProject = (a: Asset) => a.path.slice(folder.length + 1);
  const post = async (id: string) => {
    for (const sid of repo.listSourceIds(pid)) {
      const sf = await source(pid, sid);
      if (sf.source.identifiers.platformPostId === id) return sf;
    }
    throw new Error(`the post ${id} was not saved`);
  };
  const oneText = (sf: SourceFile, kind: string) => {
    const made = sf.assets.filter((a) => a.role === "derived" && a.kind === kind);
    expect(made, `${kind} of ${sf.source.title.variants[0]!.value}`).toHaveLength(1);
    return made[0]!;
  };
  const hashes = async (dir: string) => {
    const out: Record<string, string> = {};
    for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) if (e.isFile()) out[relative(dir, join(e.parentPath, e.name))] = await sha(join(e.parentPath, e.name));
    return out;
  };

  beforeAll(async () => {
    pid = await newProject("Harbour");
    folder = repo.getProject(pid).folder;

    // An interview in two parts. The first recording was destroyed earlier without its texts, and its transcript was corrected after that.
    const sf = await newSource(pid, "Interview in two parts", [["one.mp3", "It says Amberquay"], ["two.mp3", "It says Cobaltheron"]]);
    interview = sf.source.id;
    const first = await transcribed(pid, interview);
    await destroy(pid, [sf.assets[0]!.id], false);
    earlier = { ...first, correction: await corrected(pid, interview, first.text, "Birchlantern") };
    const second = await transcribed(pid, interview);
    expect(await found(pid, "Cobaltheron")).toEqual([interview]);
    const correction = await corrected(pid, interview, second.text, "Duskmarigold");
    expect(await found(pid, "Duskmarigold")).toEqual([interview]);

    // Another interview, not marked as identifiable: it is not due.
    const free = await newSource(pid, "Another interview", [["free.mp3", "It says Ivorycurlew"]], false);
    other = free.source.id;
    others = await transcribed(pid, other);

    // A scanned letter, with a highlight and a note.
    const letter = await newSource(pid, "Scanned letter", [["letter.pdf", "%PDF-1.4\nElderfinch"]]);
    scan = letter.source.id;
    const read = await added(pid, scan, () => ocrQueueFor(repo).enqueue(pid, scan));
    expect(read.map((a) => a.kind)).toEqual(["ocr-text"]);
    expect(await found(pid, "Elderfinch")).toEqual([scan]);
    const place = { assetId: letter.assets[0]!.id, colorName: "yellow", anchors: [{ page: 1, rects: [{ x: 72, y: 700, w: 200, h: 12 }] }] };
    await call("POST", `/projects/${pid}/sources/${scan}/annotations`, { ...place, kind: "highlight", quote: "as the Juniperstoat said" }, 201);
    await call("POST", `/projects/${pid}/sources/${scan}/annotations`, { ...place, kind: "note", body: "Ask about the Kelpmartin" }, 201);

    // A saved page; its text is made after the answer.
    const words = "Fernhollow stands among the ordinary words of a long paragraph. ".repeat(30);
    const saved = await call("POST", "/capture/browser", { projectId: pid, url: "https://example.org/harbour", html: `<html><head><title>A page</title></head><body><article><h1>A page</h1><p>${words}</p></article></body></html>` });
    await pageTextIdle(repo);
    expect(await found(pid, "Fernhollow")).toEqual([saved.sourceId]);

    // Two videos by their links, and a whole profile.
    await call("POST", `/projects/${pid}/capture`, { urls: [VIDEO, LONE].map((id) => `https://www.youtube.com/watch?v=${id}`) });
    await svc.state.idle();
    await call("POST", `/projects/${pid}/capture-profile`, { url: CHOIR });
    await svc.state.idle();
    const [video, lone, song] = [await post(VIDEO), await post(LONE), await post(CHOIR_POST)];
    expect(lone.assets.map((a) => [a.role, a.kind])).toEqual([["original", "platform-metadata"], ["derived", "platform-captions"]]);
    const profiles = (await Promise.all(repo.listSourceIds(pid).map((sid) => source(pid, sid)))).filter((s) => s.assets.some((a) => a.kind === "profile-snapshot"));
    expect(profiles).toHaveLength(1);
    profile = profiles[0]!.source.id;
    datedCopy = oneText(profiles[0]!, "profile-snapshot");

    texts = {
      transcript: { sid: interview, file: second.text, word: "Cobaltheron" },
      segments: { sid: interview, file: second.segments, word: "Cobaltheron" },
      correction: { sid: interview, file: correction, word: "Duskmarigold" },
      subtitles: { sid: video.source.id, file: oneText(video, "platform-captions"), word: SUBTITLES[VIDEO]! },
      loneSubtitles: { sid: lone.source.id, file: oneText(lone, "platform-captions"), word: SUBTITLES[LONE]! },
      scan: { sid: scan, file: read[0]!, word: "Elderfinch" },
      page: { sid: saved.sourceId, file: oneText(await source(pid, saved.sourceId), "page-text"), word: "Fernhollow" },
    };

    // Two backups hold the texts, so that it shows whether every one of them goes.
    for (let n = 0; n < 2; n++) await call("POST", `/projects/${pid}/backups`);
    await svc.state.idle();
    files = new Map();
    for (const sid of repo.listSourceIds(pid)) {
      for (const a of (await source(pid, sid)).assets) if (a.status !== "destroyed") files.set(a.id, { sid, file: a, sha: await sha(at(a.path)) });
    }
    marks = await call("GET", `/projects/${pid}/sources/${scan}/annotations`);
    profileFolder = await hashes(at(`${folder}/profiles`));
    heldBefore = await backups(pid);

    named = await allDue(pid);
    const due = [sf.assets[1]!, ...letter.assets, ...(await source(pid, saved.sourceId)).assets, ...video.assets, ...lone.assets, ...song.assets].filter((a) => a.role === "original");
    expect([...named].sort()).toEqual(due.map((a) => a.id).sort());
    ({ certificate } = await destroy(pid, named, true));
    await svc.state.idle();
    heldAfter = await backups(pid);
  });

  it.each<[string, Kind]>([
    ["a transcript made by the app", "transcript"],
    ["the segments file beside it", "segments"],
    ["a corrected version of it", "correction"],
    ["the subtitles saved with a video", "subtitles"],
    ["the subtitles saved when only the platform's data file came along", "loneSubtitles"],
    ["the text read from a scan", "scan"],
    ["the text of a saved page", "page"],
  ])("destroyed: %s", async (_what, kind) => {
    const { sid, file, word } = texts[kind];
    expect.soft(existsSync(at(file.path)), "its file is still there").toBe(false);
    expect.soft((await source(pid, sid)).assets.find((a) => a.id === file.id), "its record").toEqual({ ...file, status: "destroyed", destroyedAt: certificate.at });
    expect.soft(certificate.assets, "the certificate").toContainEqual({ assetId: file.id, sourceId: sid, role: "derived", kind: file.kind, path: file.path, sha256: file.sha256, bytes: file.bytes, encrypted: true });
    expect.soft((await audited(pid)).destroyedAssets, "the audit log").toContain(file.id);
    // Only the scan's and the page's words can still be in the search here: subtitles are in no search today, and the
    // interview's earlier transcript takes the place of its later ones. A transcript that is a source's last text: below.
    expect.soft(await found(pid, word), "found by the search").toEqual([]);
    const held = [...heldBefore].filter(([, names]) => names.includes(inProject(file))).map(([name]) => name);
    expect.soft(held, "the backups that held it").toHaveLength(2);
    expect.soft(held.filter((name) => existsSync(at(`Backups/${name}`))), "old backups that hold it").toEqual([]);
    expect.soft([...heldAfter].filter(([, names]) => names.includes(inProject(file))).map(([name]) => name), "backups that hold it now").toEqual([]);
  });

  it("nothing else is taken: the certificate and the audit log name what was due and these texts, and every other file is as it was", async () => {
    const taken = [...named, ...Object.values(texts).map((t) => t.file.id)].sort();
    expect(certificate.includeDerived).toBe(true);
    expect(certificate.assets.map((a) => a.assetId).sort()).toEqual(taken);
    const event = await audited(pid);
    expect([...event.destroyedAssets].sort()).toEqual(taken);
    const kept = [...files.values()].filter(({ file }) => !taken.includes(file.id));
    expect(kept.map(({ file }) => file.id).sort()).toEqual([earlier.text, earlier.segments, earlier.correction, ...(await source(pid, other)).assets, datedCopy].map((a) => a.id).sort());
    for (const { sid, file, sha: was } of kept) {
      expect((await source(pid, sid)).assets.find((a) => a.id === file.id), file.path).toEqual(file);
      expect(await sha(at(file.path)), file.path).toBe(was);
    }
    // The certificate as it is kept: the one the audit log records, its backups dealt with.
    const { certificates } = await call("GET", `/projects/${pid}/retention/certificates`);
    expect(certificates).toHaveLength(2);
    // Found by its hash: of two certificates of the same minute, the list has the second one, " (2)", first.
    expect(certificates.find((c: { certificateSha256?: string }) => c.certificateSha256 === event.certificateSha256)).toMatchObject({ verified: true, status: "deleted", outstanding: [], original: { includeDerived: true, assets: certificate.assets } });
    // The backup made afterwards holds what stays.
    expect([...heldAfter.values()].some((names) => kept.every(({ file }) => names.includes(inProject(file))))).toBe(true);
  });

  it("kept: a highlight with its quote, and a note, on a file that was destroyed with its text", async () => {
    expect(marks).toMatchObject({ count: 2 });
    expect(await call("GET", `/projects/${pid}/sources/${scan}/annotations`)).toEqual(marks);
    for (const word of ["Juniperstoat", "Kelpmartin"]) expect(await found(pid, word), word).toEqual([scan]);
  });

  it("kept: another source's transcript", async () => {
    expect((await call("GET", `/projects/${pid}/sources/${other}/transcripts/${others.text.id}`)).text).toContain("Ivorycurlew");
    expect(await found(pid, "Ivorycurlew")).toEqual([other]);
  });

  it("kept: the transcript of a recording that was destroyed earlier, and its correction, though the source's other recording went with its texts", async () => {
    const versions = (await call("GET", `/projects/${pid}/sources/${interview}/transcripts`)).versions.map((v: { id: string }) => v.id);
    expect(versions.sort()).toEqual([earlier.text.id, earlier.segments.id, earlier.correction.id].sort());
    for (const [version, word] of [[earlier.text, "Amberquay"], [earlier.correction, "Birchlantern"]] as const) {
      expect((await call("GET", `/projects/${pid}/sources/${interview}/transcripts/${version.id}`)).text).toContain(word);
    }
    // The search holds a source's newest text that is left.
    expect(await found(pid, "Birchlantern")).toEqual([interview]);
  });

  it("kept: a dated copy of a profile, beside the profile's source and in the profile's folder", async () => {
    expect((await source(pid, profile)).assets).toEqual([datedCopy]);
    expect(existsSync(at(datedCopy.path))).toBe(true);
    expect(Object.keys(profileFolder).filter((f) => /[\\/]snapshots[\\/]/.test(f))).toHaveLength(1);
    expect(await hashes(at(`${folder}/profiles`))).toEqual(profileFolder);
  });
});

it("FR-839: a transcript, or its correction, that was a source's last text leaves the search with it", async () => {
  const pid = await newProject("Slipway");
  const plain = (await newSource(pid, "Interview", [["talk.mp3", "It says Nettlewhimbrel"]])).source.id;
  await transcribed(pid, plain);
  const edited = (await newSource(pid, "Corrected interview", [["more.mp3", "It says Ospreythistle"]])).source.id;
  await corrected(pid, edited, (await transcribed(pid, edited)).text, "Pebblegannet");
  expect(await found(pid, "Nettlewhimbrel")).toEqual([plain]);
  expect(await found(pid, "Pebblegannet")).toEqual([edited]);
  await destroy(pid, await allDue(pid), true);
  for (const word of ["Nettlewhimbrel", "Ospreythistle", "Pebblegannet"]) expect(await found(pid, word), word).toEqual([]);
});

it("FR-839: a text that is missing on the disk stops nothing: the destruction succeeds, and marks it like the others", async () => {
  const pid = await newProject("Quay");
  const { source: src, assets: [recording] } = await newSource(pid, "Interview", [["talk.mp3", "It says Lindenrook"]]);
  const { text, segments } = await transcribed(pid, src.id);
  const correction = await corrected(pid, src.id, text, "Mossplover");
  await rm(at(correction.path));
  const all = [recording!, text, segments, correction];
  const { certificate } = await destroy(pid, await allDue(pid), true);
  const now = (await source(pid, src.id)).assets;
  expect(now).toEqual(all.map((a) => ({ ...a, status: "destroyed", destroyedAt: certificate.at })));
  for (const a of all) expect(existsSync(at(a.path)), a.path).toBe(false);
  expect(certificate.assets.map((a: { assetId: string }) => a.assetId).sort()).toEqual(all.map((a) => a.id).sort());
  expect([...(await audited(pid)).destroyedAssets].sort()).toEqual(all.map((a) => a.id).sort());
  for (const word of ["Lindenrook", "Mossplover"]) expect(await found(pid, word), word).toEqual([]);
});
