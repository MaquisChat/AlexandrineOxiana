import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deviceDeps, readSavedComments, setProjectTimeZone } from "@ao/library";
import { COMMENTS_TEXT } from "@ao/shared";
import { createService, type LibraryService } from "./server.js";

vi.mock("@ao/library", async (original) => {
  const lib = await original<typeof import("@ao/library")>();
  return { ...lib, readSavedComments: vi.fn(lib.readSavedComments) };
});

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const secret = "correct horse battery staple";
const capturedAt = "2025-05-10T23:59:59.000Z";
const markup = "<img src=x onerror=alert(1)>";
const rows = [
  { id: "@name", author: "@name", author_id: "secret1", text: markup, timestamp: 1 },
  { id: "secret1", parent: "@name", author: "@name", author_id: "secret2", text: "reply" },
  { id: "third", author: "@renamed", author_id: "secret1", text: "third" },
  { id: "fourth", author: "@owner", author_is_uploader: true, text: "fourth" },
  { id: "fifth", text: "fifth" },
];
const rules = (numbered: boolean) => `identifiability:
  containsIdentifiable: false
  pseudonymizeFileNames: ${numbered}
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [downloader]
residency: { allowed: [device, removable, network] }
`;
let tmp: string, svc: LibraryService, pid: string, path: string;
function call(method: "GET" | "POST" = "GET", url = path, payload?: Record<string, unknown>) {
  return svc.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
}

beforeEach(async () => {
  vi.mocked(readSavedComments).mockReset();
  tmp = await mkdtemp(join(tmpdir(), "ao-comments-"));
  svc = await createService({ token, deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent" });
  expect((await call("POST", "/libraries", { path: join(tmp, "Lib"), name: "Lib" })).statusCode).toBe(200);
});

afterEach(async () => {
  await svc.close();
  await rm(tmp, { recursive: true, force: true });
});

async function post(enabled = false, numbered = enabled, body: string | null = JSON.stringify(rows), identifiable = true) {
  const result = await call("POST", "/projects", { name: "Study", governanceYaml: rules(numbered), encryption: enabled ? { enabled, passphrase: secret } : { enabled } });
  expect(result.statusCode, result.body).toBe(200);
  pid = result.json().project.id;
  const { repo } = svc.state.requireSession();
  const file = join(tmp, "comments.platform-comments.json");
  if (body !== null) await writeFile(file, body);
  const originalUrl = "https://example.invalid/post";
  const saved = await repo.createSource(pid, {
    projectIds: [pid], type: "video", title: { variants: [{ lang: "und", kind: "original", value: "Post" }] },
    creators: [], identifiers: { url: originalUrl }, caseAttributes: {},
    availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
  }, body === null ? [] : [{ path: file, role: "original", handling: "copy", kind: "platform-comments", metadata: { capturedAt } }], {
    provenance: { captureMethod: "downloader", capturedAt, originalUrl, tool: { name: "yt-dlp", version: "1" },
      fileHashes: {}, legal: { status: "public" }, identifiable },
  });
  path = `/projects/${pid}/sources/${saved.source.id}/comments`;
  return repo;
}

it("returns names in plain mode, opaque reply links, literal text and the project's zone", async () => {
  const repo = await post();
  await setProjectTimeZone(repo, pid, "Europe/Berlin");
  const response = await call();
  expect(response.statusCode, response.body).toBe(200);
  expect(response.body).not.toContain("secret");
  const answer = response.json();
  expect(answer).toMatchObject({ capturedAt, timeZone: "Europe/Berlin", total: 5, replies: 1, pseudonymized: false });
  expect(answer.comments[0]).toEqual({ id: expect.any(String), author: { kind: "name", text: "@name" }, text: markup, at: "1970-01-01T00:00:01.000Z" });
  expect(answer.comments[0].id).not.toBe("@name");
  expect(answer.comments[1].parentId).toBe(answer.comments[0].id);
});

it("numbers by first appearance in encrypted posts even when names collide or change and handles are used as IDs", async () => {
  await post(true, false);
  const { repo } = svc.state.requireSession();
  const { sha256 } = await repo.getGovernance(pid);
  await repo.setGovernance(pid, rules(true), { baseSha256: sha256 });
  const response = await call();
  expect(response.statusCode, response.body).toBe(200);
  expect(response.body).not.toMatch(/@|secret|author_id|authorId/);
  const answer = response.json();
  expect(answer.pseudonymized).toBe(true);
  expect(answer.comments.map((c: { author: unknown }) => c.author)).toEqual([
    { kind: "number", n: 1 }, { kind: "number", n: 2 }, { kind: "number", n: 1 }, { kind: "uploader" }, { kind: "unknown" },
  ]);
  expect(answer.comments[1].parentId).toBe(answer.comments[0].id);
});

it("counts the whole capture and only links displayed replies to displayed parents", async () => {
  const many = Array.from({ length: 2001 }, (_, i) => ({ id: String(i), parent: i ? "root" : "2000", text: "word" }));
  await post(false, false, JSON.stringify(many));
  const answer = (await call()).json();
  expect(answer).toMatchObject({ total: 2001, replies: 1 });
  expect(answer.comments).toHaveLength(2000);
  expect(answer.comments[0]).not.toHaveProperty("parentId");
});

it("distinguishes an absent capture and denies the paired extension", async () => {
  await post(false, false, null);
  const response = await call();
  expect(response.statusCode).toBe(404);
  expect(response.json().error.code).toBe("NO_COMMENTS");
  const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  const { code } = (await call("POST", "/extension/pair")).json();
  const paired = await svc.app.inject({ method: "POST", url: "/extension/pair/confirm", headers: { origin }, payload: { code } });
  expect(paired.statusCode).toBe(200);
  expect((await svc.app.inject({ method: "GET", url: path, headers: { origin, authorization: `Bearer ${paired.json().token}` } })).statusCode).toBe(403);
});

it("shows only N22 on malformed captures and unexpected read errors", async () => {
  await post(false, false, "{@name");
  for (const injected of [false, true]) {
    if (injected) vi.mocked(readSavedComments).mockRejectedValueOnce(new Error("/private/@name"));
    const response = await call();
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: { code: "COMMENTS_UNREADABLE", message: COMMENTS_TEXT.unreadable } });
  }
});

// Let the real read finish, then change the project before the route gets the result.
async function duringRead(change: () => Promise<void>) {
  const actual = await vi.importActual<typeof import("@ao/library")>("@ao/library");
  vi.mocked(readSavedComments).mockImplementationOnce(async (...args) => {
    const saved = await actual.readSavedComments(...args);
    await change();
    return saved;
  });
  return call();
}

it("applies freshly tightened rules, including profile minimums, and fails closed for unavailable rules", async () => {
  const repo = await post();
  const file = join(svc.state.requireSession().lib.root, repo.getProject(pid).folder, "governance.yaml");
  const response = await duringRead(() => writeFile(file, "profiles: [irb]\n" + rules(false)));
  expect(response.json().pseudonymized).toBe(true);
  expect(response.body).not.toMatch(/@|secret/);
  await writeFile(file, "profiles: [invalid@name");
  expect((await call()).json()).toEqual({ error: { code: "COMMENTS_UNREADABLE", message: COMMENTS_TEXT.unreadable } });
});

it("rejects a stale read after lock and unlock, and never enters the reader while locked", async () => {
  await post(true);
  const response = await duringRead(async () => {
    expect((await call("POST", `/projects/${pid}/lock`)).statusCode).toBe(200);
    expect((await call()).statusCode).toBe(423);
    expect(readSavedComments).toHaveBeenCalledTimes(1);
    expect((await call("POST", `/projects/${pid}/unlock`, { secret })).statusCode).toBe(200);
  });
  expect(response.statusCode).toBe(423);
  expect(response.body).not.toMatch(/@|secret|total|comments/);
  expect((await call()).statusCode).toBe(200);
});

it("discards the old library's result after close and switch", async () => {
  await post();
  const response = await duringRead(async () => {
    expect((await call("POST", "/libraries/close")).statusCode).toBe(200);
    expect((await call("POST", "/libraries", { path: join(tmp, "Other"), name: "Other" })).statusCode).toBe(200);
  });
  expect(response.statusCode).toBe(409);
  expect(response.json().error.code).toBe("LIBRARY_CLOSED");
  expect(response.body).not.toMatch(/@|secret|total|comments/);
});

it("applies the name rule only to identifiable sources", async () => {
  await post(false, true, JSON.stringify(rows), false);
  const response = await call();
  expect(response.json()).toMatchObject({ pseudonymized: false });
  expect(response.body).toContain("@name");
});

it.each(["source", "original"])("rejects a changed %s after reading the capture", async (which) => {
  const repo = await post();
  const id = repo.listSourceIds(pid)[0]!;
  const { source, assets } = await repo.getSourceRecordWithAssets(pid, id);
  const file = which === "source" ? join(source.folder, "source.json") : assets[0]!.path;
  const response = await duringRead(() => writeFile(join(svc.state.requireSession().lib.root, file), "{}"));
  expect(response.statusCode).toBe(500);
  expect(response.json()).toEqual({ error: { code: "COMMENTS_UNREADABLE", message: COMMENTS_TEXT.unreadable } });
});

it.each(["lock", "governance"])("sends a prompt library.state on %s even when refreshing notices stalls", async (change) => {
  const repo = await post(change === "lock", false);
  await svc.state.idle();
  expect((await call()).body).toContain("@name");
  const frames = vi.spyOn(svc.state.events, "publish");
  let done!: () => void;
  const wait = new Promise<void>(resolve => { done = resolve; });
  const delay = vi.spyOn(svc.state, "refreshNotices").mockImplementation(() => wait);
  try {
    const result = change === "lock" ? await call("POST", `/projects/${pid}/lock`) :
      await svc.app.inject({ method: "PUT", url: `/projects/${pid}/governance`, headers: { authorization: `Bearer ${token}` },
        payload: { yaml: rules(true), baseSha256: (await repo.getGovernance(pid)).sha256 } });
    expect(result.statusCode, result.body).toBe(200);
    const next = await call();
    if (change === "lock") expect(next.statusCode).toBe(423);
    else expect(next.json().pseudonymized).toBe(true);
    expect(delay).toHaveBeenCalledTimes(1);
    const updates = () => frames.mock.calls.filter(([type]) => type === "library.state");
    expect(updates()).toHaveLength(1);
    expect(frames.mock.invocationCallOrder[frames.mock.calls.indexOf(updates()[0]!)]).toBeLessThan(delay.mock.invocationCallOrder[0]!);
    done();
    await svc.state.idle();
    expect(updates()).toHaveLength(1);
  } finally {
    done();
    delay.mockRestore();
    frames.mockRestore();
  }
});

it("does not return names when the on-disk policy tightens during final record stat", async () => {
  const repo = await post();
  const file = join(svc.state.requireSession().lib.root, repo.getProject(pid).folder, "governance.yaml");
  const actual = await vi.importActual<typeof import("@ao/library")>("@ao/library");
  vi.mocked(readSavedComments).mockImplementationOnce(async (...args) => {
    const saved = await actual.readSavedComments(...args);
    if (!saved || "unreadable" in saved) return saved;
    return { ...saved, stillCurrent: async () => {
      await writeFile(file, rules(true));
      return saved.stillCurrent();
    }};
  });
  const result = await call();
  expect((await call()).json().pseudonymized).toBe(true);
  expect(result.json().pseudonymized).toBe(true);
  expect(result.body).not.toContain("@name");
});

it("keeps names hidden on an in-flight read when the rules loosen", async () => {
  const repo = await post(true);
  const file = join(svc.state.requireSession().lib.root, repo.getProject(pid).folder, "governance.yaml");
  const result = await duringRead(() => writeFile(file, rules(false)));
  expect(result.json().pseudonymized).toBe(true);
  expect(result.body).not.toMatch(/@|secret/);
  expect((await call()).body).toContain("@name");
});
