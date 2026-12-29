/**
 * R641 D3: the missing-files check says how far it is. `GET /libraries/integrity` asked for NDJSON
 * (Accept: application/x-ndjson) streams `{ progress: { checked, total } }` lines and ends with
 * `{ result: <the plain answer> }`; a client that goes away aborts the check; the plain answer is
 * unchanged for every other caller.
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceDeps, type Deps, type IntegrityReport } from "@ao/library";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { createService, type LibraryService } from "./server.js";

/** A test's hold on the check: while set, the route's check waits for its signal (standing for a long check). */
const hold: { on: boolean; signal?: AbortSignal; started?: () => void } = { on: false };
/** A test's own report: while set, the route's check answers with it at once (standing for a library that has lost much). */
const fake: { report?: IntegrityReport } = {};
vi.mock("@ao/library", async (orig) => {
  const real = await orig<typeof import("@ao/library")>();
  return {
    ...real,
    checkIntegrity: async (...args: Parameters<typeof real.checkIntegrity>) => {
      if (fake.report) {
        args[2]?.onProgress?.(0, fake.report.checked);
        args[2]?.onProgress?.(fake.report.checked, fake.report.checked);
        return fake.report;
      }
      if (!hold.on) return real.checkIntegrity(...args);
      const signal = args[2]?.signal;
      hold.signal = signal;
      args[2]?.onProgress?.(0, 3);
      hold.started?.();
      await new Promise<void>((_, reject) => {
        if (!signal) return; // no signal: never ends (the test fails on its own)
        signal.addEventListener("abort", () => reject(Object.assign(new Error("stopped"), { name: "AbortError" })), { once: true });
      });
      throw new Error("unreachable");
    },
  };
});

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}`, origin: "http://tauri.localhost" };
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
`;

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-svc-integrity-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  hold.on = false;
  delete hold.signal;
  delete hold.started;
  delete fake.report;
});
afterEach(async () => {
  await svc?.close();
  svc = undefined;
  await rm(tmp, { recursive: true, force: true });
});

async function call(r: { method?: "GET" | "POST"; url: string; body?: unknown; headers?: Record<string, string> }) {
  const res = await svc!.app.inject({ method: r.method ?? "GET", url: r.url, headers: { ...auth, ...(r.body !== undefined ? { "content-type": "application/json" } : {}), ...r.headers }, ...(r.body !== undefined ? { payload: JSON.stringify(r.body) } : {}) });
  let json: any;
  try {
    json = res.json();
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, json, body: res.body, headers: res.headers };
}

/** A library with one project holding `n` sources of one PDF each. */
async function library(n: number): Promise<void> {
  svc = await createService({ token: TOKEN, deps, worker: null, logStream: new Writable({ write: (_c, _e, cb) => cb() }) });
  expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
  const made = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: OPEN_GOV, encryption: { enabled: false } } });
  expect(made.status, made.body).toBe(200);
  const pid = made.json.project.id as string;
  const repo = svc.state.session!.repo;
  await mkdir(join(tmp, "in"), { recursive: true });
  for (let i = 0; i < n; i++) {
    const file = join(tmp, "in", `p${i}.pdf`);
    await writeFile(file, await buildPdf({ title: `Paper ${i}`, author: "Ana Souza", lines: [`Line ${i}.`] }));
    await repo.createSource(
      pid,
      { projectIds: [pid], type: "report", title: { variants: [{ lang: "en", kind: "original", value: `Paper ${i}` }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
      [{ path: file, role: "original", handling: "copy" }],
      { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
    );
  }
}

describe("GET /libraries/integrity with its progress (R641 D3)", () => {
  it("asked for NDJSON: progress lines up to the total, then the plain answer as its result", async () => {
    await library(3);
    const plain = await call({ url: "/libraries/integrity?sample=full" });
    expect(plain.status, plain.body).toBe(200);
    const r = await call({ url: "/libraries/integrity?sample=full", headers: { accept: "application/x-ndjson" } });
    expect(r.status, r.body).toBe(200);
    expect(String(r.headers["content-type"])).toContain("application/x-ndjson");
    const lines = r.body.trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
    const progress = lines.filter((l) => l.progress).map((l) => l.progress as { checked: number; total: number });
    const total = plain.json.report.checked as number;
    expect(total).toBeGreaterThanOrEqual(3);
    expect(progress[0]).toEqual({ checked: 0, total });
    expect(progress.at(-1)).toEqual({ checked: total, total });
    for (let i = 1; i < progress.length; i++) expect(progress[i]!.checked).toBeGreaterThanOrEqual(progress[i - 1]!.checked);
    const last = lines.at(-1)!;
    expect(Object.keys(last)).toEqual(["result"]);
    expect(last.result).toEqual(plain.json);
  });

  it("the plain answer (not asked for NDJSON) is exactly as before: JSON, its three parts, no progress", async () => {
    await library(1);
    const r = await call({ url: "/libraries/integrity?sample=full" });
    expect(r.status).toBe(200);
    expect(String(r.headers["content-type"])).toContain("application/json");
    expect(Object.keys(r.json).sort()).toEqual(["integrityWarnings", "projectWarnings", "report"]);
    expect(r.body).not.toContain("progress");
  });

  it("refused before it starts (bad sample, no library) as before, with a plain error, even when asked for NDJSON", async () => {
    await library(0);
    const bad = await call({ url: "/libraries/integrity?sample=2", headers: { accept: "application/x-ndjson" } });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe("VALIDATION");
  });

  it("a client that goes away aborts the check (its signal), and a later check runs as usual", async () => {
    await library(1);
    const port = await svc!.listen(0);
    hold.on = true;
    const started = new Promise<void>((r) => (hold.started = r));
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/libraries/integrity?sample=full`, { headers: { authorization: auth.authorization, accept: "application/x-ndjson" }, signal: ac.signal });
    expect(res.status).toBe(200);
    await started;
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(JSON.parse(first.split("\n")[0]!)).toEqual({ progress: { checked: 0, total: 3 } });
    expect(hold.signal?.aborted).toBe(false);
    ac.abort();
    await vi.waitFor(() => expect(hold.signal?.aborted).toBe(true));
    hold.on = false;
    // Listening, the service checks the Host against its port.
    const again = await call({ url: "/libraries/integrity?sample=full", headers: { host: `127.0.0.1:${port}`, accept: "application/x-ndjson" } });
    expect(again.status).toBe(200);
    expect(again.body.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>).at(-1)).toHaveProperty("result");
  });
});

/**
 * FR-1238, recorded, not judged right. The check's whole answer is ONE line of the stream: every missing,
 * mismatched and online-only file with its asset id and path, and the id of every hashed asset. The page
 * (packages/ui/src/api/client.ts, MAX_NDJSON_LINE_BYTES) refuses a line above 1 MB, measured without its
 * newline in UTF-8, and shows its refusal where the list would be. These tests fix where that begins for
 * findings shaped as the real check gives them; they do not say it is right. Measured here: the line passes
 * 1 MB at 6,512 missing files (161 bytes each: a path of 100 bytes as the library names it for a project
 * "Study" and a source "Paper 0"; longer names bring it sooner, entries of a locked project, which have no
 * asset id, later).
 * Not built, by arithmetic only: the hashed ids alone (39 bytes each) pass 1 MB at about 26,900 ids, that is
 * a library of about 540,000 files with the usual 5 % hashed and nothing missing.
 */
describe("GET /libraries/integrity: the whole answer is one line, however long (FR-1238, recorded, not judged right)", () => {
  const LIMIT = 1024 * 1024; // packages/ui/src/api/client.ts MAX_NDJSON_LINE_BYTES (this package does not depend on the page)
  const NDJSON = { accept: "application/x-ndjson" };

  /** The first file with this ending under a folder. */
  async function find(dir: string, ending: string): Promise<string | undefined> {
    for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) if (e.isFile() && e.name.endsWith(ending)) return join(e.parentPath, e.name);
    return undefined;
  }
  /** `n` findings of the real one's shape: the same lengths, a different id and a different path each. */
  function findings(real: { assetId: string; path: string }, n: number) {
    // The four characters the library puts in brackets after a source folder's name are counted up, and the
    // last twelve digits of the id.
    expect(real.path).toMatch(/\[[0-9a-z]{4}\]/);
    return Array.from({ length: n }, (_, i) => ({
      assetId: `${real.assetId.slice(0, 24)}${i.toString(16).padStart(12, "0")}`,
      path: real.path.replace(/\[[0-9a-z]{4}\]/, `[${i.toString(36).padStart(4, "0")}]`),
    }));
  }
  const reportOf = (missing: IntegrityReport["missing"]): IntegrityReport => ({ checked: 20_000, hashed: 0, hashedAssetIds: [], presenceOnly: 0, missing, mismatched: [], placeholders: [], errors: [] });
  /** The stream's lines as sent (without their newlines) and as read. */
  async function ask() {
    const r = await call({ url: "/libraries/integrity?sample=full", headers: NDJSON });
    expect(r.status).toBe(200);
    expect(r.body.endsWith("\n")).toBe(true);
    const raw = r.body.slice(0, -1).split("\n");
    return { raw, lines: raw.map((l) => JSON.parse(l) as Record<string, any>) };
  }

  it("a library that has lost some seven thousand files answers with one line above 1 MB; one file fewer and it is within", async () => {
    await library(1);
    // A real finding: the stored file is taken away, and the real check says what it misses.
    const stored = await find(join(tmp, "Lib"), ".pdf");
    expect(stored).toBeDefined();
    await rm(stored!);
    const truth = await ask();
    const real = truth.lines.at(-1)!.result.report.missing[0] as { assetId: string; path: string };
    expect(truth.lines.at(-1)!.result.report.missing).toHaveLength(1);
    expect(real.assetId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(stored!.replaceAll("\\", "/").endsWith(real.path)).toBe(true);

    // The size of the line with no finding and of each finding more, measured from what the route sends.
    const size = async (n: number) => {
      fake.report = reportOf(findings(real, n));
      const got = await ask();
      return { ...got, bytes: Buffer.byteLength(got.raw.at(-1)!) };
    };
    const one = (await size(1)).bytes;
    const each = (await size(2)).bytes - one; // a finding and its comma
    expect((await size(5)).bytes).toBe(one + 4 * each);
    // The smallest number of findings whose line is above the limit: one + (n - 1) * each > LIMIT.
    const first = Math.floor((LIMIT - one) / each) + 2;
    expect(first).toBeGreaterThan(4_000);
    expect(first).toBeLessThan(12_000);

    const within = await size(first - 1);
    expect(within.bytes).toBeLessThanOrEqual(LIMIT);
    expect(within.lines.at(-1)!.result.report.missing).toHaveLength(first - 1);

    const over = await size(first);
    expect(over.bytes).toBeGreaterThan(LIMIT);
    // One line holds the result, it is the last, and it holds every finding: the service sends all of it.
    expect(over.lines.filter((l) => "result" in l)).toHaveLength(1);
    expect(Object.keys(over.lines.at(-1)!)).toEqual(["result"]);
    for (const l of over.lines.slice(0, -1)) expect(Object.keys(l)).toEqual(["progress"]);
    expect(over.lines.at(-1)!.result.report.missing).toEqual(fake.report!.missing);
    // And nothing more than the check's report: the measured size is that of the findings alone.
    expect(over.lines.at(-1)!.result.report).toEqual(fake.report);
    expect(over.lines.at(-1)!.result.report.missing).toHaveLength(first);
    // For the record (the number depends on the names this library gives its folders).
    console.info(`FR-1238: one finding is ${each} bytes (path ${Buffer.byteLength(real.path)}: ${real.path}); the line passes 1 MB at ${first} findings (${over.bytes} bytes); ${first - 1} findings are ${within.bytes} bytes`);
  });
});
