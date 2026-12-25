/**
 * FR-967, through the service: the one real use with two repositories on one library handle. `POST
 * /libraries/reconnect` records the reconnect in every project through a repository of its own, and the session then
 * opens its repository on the same handle. A change made afterwards in a project that was there before gets the next
 * number of that project's audit log, and the log verifies.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { deviceDeps, type Deps } from "@ao/library";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const GOV = "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\n";
let tmp: string;
let deps: Deps;
let svc: LibraryService;

const start = async () => (svc = await createService({ token: TOKEN, deps, worker: null, logLevel: "silent" }));
async function call(method: "GET" | "POST", url: string, body?: unknown) {
  const res = await svc.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
  return { status: res.statusCode, body: res.body, json: () => res.json() as Record<string, unknown> };
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr967-service-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
});
afterEach(async () => {
  await svc?.close().catch(() => {});
  await rm(tmp, { recursive: true, force: true });
});

it("after a reconnect, a change in a project that was there before gets the next number of its audit log, and the log verifies", async () => {
  const path = join(tmp, "Lib");
  await start();
  expect((await call("POST", "/libraries", { path, name: "Lib" })).status).toBe(200);
  const libraryId = svc.state.session!.lib.id;
  expect((await call("POST", "/projects", { name: "P", governanceYaml: GOV, encryption: { enabled: false } })).status).toBe(200);
  const pid = svc.state.session!.repo.listProjects()[0]!.id;
  await svc.close(); // the library stays remembered as the last one open
  await start();

  const reconnected = await call("POST", "/libraries/reconnect", { path, libraryId });
  expect(reconnected.status, reconnected.body).toBe(200);
  expect(reconnected.json().mode).toBe("read-write");
  const made = await call("POST", `/projects/${pid}/collections`, { name: "Later" });
  expect(made.status, made.body).toBe(200);

  const verify = await call("GET", `/projects/${pid}/audit/verify`);
  expect(verify.status, verify.body).toBe(200);
  expect(verify.json()).toMatchObject({ ok: true });
  // Newest first: every number once, the reconnect recorded once, and the collection's entry after it.
  const { events, total } = (await call("GET", `/projects/${pid}/audit`)).json() as { events: Array<{ seq: number; action: string }>; total: number };
  expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => total - i));
  expect(events.at(-1)!.seq).toBe(1);
  const reconnects = events.filter((e) => e.action === "library.reconnect");
  expect(reconnects).toHaveLength(1);
  expect(events[0]!.action).not.toBe("library.reconnect");
  expect(events[0]!.seq).toBeGreaterThan(reconnects[0]!.seq);
});
