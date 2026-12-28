/**
 * FR-994 M6: the token that confirms "Delete the old copy" is compared the way every other secret of the
 * service is (sameSecret, R96), and every answer of the route stays what it was: the same refusal for a
 * wrong token of any shape, the pending move kept, nothing written.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceDeps, type Deps } from "@ao/library";
import { sameSecret } from "./auth.js";
import { createService, type LibraryService } from "./server.js";

// The real comparison, watched: the route and the bearer check both import it from this module.
vi.mock("./auth.js", async (orig) => {
  const a = await orig<typeof import("./auth.js")>();
  return { ...a, sameSecret: vi.fn(a.sameSecret) };
});

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
/** A token of the shape the library issues: 64 hex characters. */
const CONFIRM = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const ROUTE_SAYS = "That confirmation is not valid (it is single use and expires after 15 minutes).";
const LIBRARY_SAYS = "That confirmation is not valid (it is single use and expires).";

let tmp: string;
let deps: Deps;
let svc: LibraryService;
let ahead = 0;
const now = () => new Date(Date.now() + ahead);

type Inject = { method?: "GET" | "POST"; url: string; body?: unknown };
async function call(r: Inject) {
  const res = await svc.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { ...auth, ...(r.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(r.body !== undefined ? { payload: JSON.stringify(r.body) } : {}),
  });
  let json: any;
  try {
    json = res.json();
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, json, body: res.body };
}
const deleteOld = (token: unknown) => call({ method: "POST", url: "/libraries/move/delete-old", body: token === undefined ? {} : { token } });
const pending = async () => (await call({ url: "/libraries/move/status" })).json.pending;
const auditPage = async () => (await call({ url: "/libraries/audit?limit=50" })).body;

/** A finished move as the service remembers it; the folders are names only, nothing is there. */
function fabricateMove() {
  return svc.state.recordMove({ oldRoot: join(tmp, "Old place"), newRoot: join(tmp, "New place"), confirmToken: CONFIRM, warnings: [] });
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-svc-deltoken-"));
  ahead = 0;
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0, clock: now };
  const logStream = new Writable({ write: (_c, _e, cb) => cb() });
  svc = await createService({ token: TOKEN, deps, now, logStream, worker: null });
  const r = await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } });
  expect(r.status, r.body).toBe(200);
});
afterEach(async () => {
  await svc?.close();
  await rm(tmp, { recursive: true, force: true });
});

const WRONG: Array<[string, string]> = [
  ["the same length, last character changed", `${CONFIRM.slice(0, 63)}0`],
  ["the same length, first character changed", `f${CONFIRM.slice(1)}`],
  ["a strict prefix (63 characters)", CONFIRM.slice(0, 63)],
  ["the token and one character more", `${CONFIRM}0`],
  ["one character", "0"],
  ["a lone surrogate and 63 hex characters", `\ud800${CONFIRM.slice(1)}`],
  // Variants a loosened comparison (case folded, trimmed, normalised) would take for the token itself.
  ["the token in upper case", CONFIRM.toUpperCase()],
  ["the token and a space after it", `${CONFIRM} `],
  ["a space and the token", ` ${CONFIRM}`],
  ["the token with a full-width first digit", `\uff10${CONFIRM.slice(1)}`],
];

describe("FR-994 M6: the token of deleting the old copy", () => {
  it("is compared through sameSecret, with the pending token and the sent one", async () => {
    fabricateMove();
    const wrong = `${CONFIRM.slice(0, 63)}0`;
    const r = await deleteOld(wrong);
    expect(r.status, r.body).toBe(400);
    const calls = vi.mocked(sameSecret).mock.calls;
    // The bearer check calls it too: that call is proof the watched function is the one in use.
    expect(calls.some(([a, b]) => (a === TOKEN && b === TOKEN))).toBe(true);
    expect(calls.some(([a, b]) => (a === CONFIRM && b === wrong) || (a === wrong && b === CONFIRM))).toBe(true);
  });

  it.each(WRONG)("refuses a wrong token (%s) with the route's own sentence, and keeps the move", async (_what, token) => {
    const m = fabricateMove();
    const before = await auditPage();
    const r = await deleteOld(token);
    expect(r.status, r.body).toBe(400);
    expect(r.json.error.code).toBe("VALIDATION");
    expect(r.json.error.message).toBe(ROUTE_SAYS);
    // A wrong try does not use the move up, and writes nothing.
    expect(await pending()).toEqual(m);
    expect(await auditPage()).toBe(before);
  });

  it("tells the screens nothing on a wrong token, and tells them once the token is past the route's check", async () => {
    fabricateMove();
    const published = vi.spyOn(svc.state, "publishState");
    for (const [, token] of WRONG) {
      expect((await deleteOld(token)).json.error.message).toBe(ROUTE_SAYS);
      expect(published).not.toHaveBeenCalled();
    }
    // The watch does see the route's call: the right token reaches the library, and the route then publishes.
    expect((await deleteOld(CONFIRM)).json.error.message).toBe(LIBRARY_SAYS);
    expect(published).toHaveBeenCalledTimes(1);
  });

  it("keeps the move through all the wrong tries one after another", async () => {
    const m = fabricateMove();
    for (const [, token] of WRONG) expect((await deleteOld(token)).json.error.message).toBe(ROUTE_SAYS);
    expect(await pending()).toEqual(m);
  });

  it("answers the same when there is no finished move, and when its 15 minutes are over", async () => {
    expect(await pending()).toBeNull();
    const none = await deleteOld(CONFIRM);
    expect(none.status, none.body).toBe(400);
    expect(none.json.error).toMatchObject({ code: "VALIDATION", message: ROUTE_SAYS });

    fabricateMove();
    expect(await pending()).not.toBeNull();
    ahead = 16 * 60_000;
    const late = await deleteOld(CONFIRM);
    expect(late.status, late.body).toBe(400);
    expect(late.json.error).toMatchObject({ code: "VALIDATION", message: ROUTE_SAYS });
    expect(await pending()).toBeNull();
  });

  it("lets the right token through to the library, which does not know a token it never issued", async () => {
    const m = fabricateMove();
    const before = await auditPage();
    const r = await deleteOld(CONFIRM);
    // The other sentence: the library's own refusal, reached only past the route's check.
    expect(r.status, r.body).toBe(400);
    expect(r.json.error.code).toBe("VALIDATION");
    expect(r.json.error.message).toBe(LIBRARY_SAYS);
    expect(await pending()).toEqual(m);
    expect(await auditPage()).toBe(before);
  });

  it("keeps the refusals of a missing, empty, non-text or over-long token", async () => {
    const m = fabricateMove();
    for (const token of [undefined, "", 7]) {
      const r = await deleteOld(token);
      expect(r.status, r.body).toBe(400);
      expect(r.json.error.message).toBe('"token" is required (text).');
    }
    const long = await deleteOld("a".repeat(257));
    expect(long.status, long.body).toBe(400);
    expect(long.json.error.message).toBe('"token" is too long.');
    // 256 characters reach the comparison.
    expect((await deleteOld("a".repeat(256))).json.error.message).toBe(ROUTE_SAYS);
    expect(await pending()).toEqual(m);
  });
});
