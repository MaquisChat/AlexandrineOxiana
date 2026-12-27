/**
 * Test-only (not exported from the package), FR-1151: several computers in one process, each with a heartbeat that the
 * test drives, on one library. "Sleep" is ten minutes on the clock and on the lock file's time without a sign of the
 * holder. The calls that touch the disk can be held or watched (`w.before`, `w.after`, `w.afterRename`, `w.beforeFsync`).
 */
import * as nodeModule from "node:module";
import fsDefault, { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import fspDefault from "node:fs/promises";
import { join } from "node:path";
import { verifyChain, type Project } from "@ao/core";
import { expect } from "vitest";
import type { Deps } from "../deps.js";
import { KeyRing } from "../crypto/keys.js";
import { FAST, OPEN_GOV, PASS, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { openLibrary, type Library } from "../library.js";
import { AuditStore } from "./audit-store.js";
import { importChange, type Repo } from "./repo.js";
import { openTestRepo, seams } from "./testing.js";

export { FAST, OPEN_GOV, PASS, makeProject };
export type Call = { name: string; path: string };

export const w: {
  kit: Kit;
  libs: Library[];
  /** Each computer's heartbeat, run when the test says so. */
  ticks: Map<string, () => Promise<void>>;
  /** The computers told that they lost the lock. */
  lost: string[];
  /** The clock that only goes forward; undefined: the real one. */
  mono: number | undefined;
  /** Asked before each asynchronous file call; what it returns is waited for. */
  before: ((e: Call) => unknown) | undefined;
  /** Asked when such a call has its answer, before the caller gets it. */
  after: ((e: Call) => unknown) | undefined;
  afterRename: ((path: string) => void) | undefined;
  beforeFsync: (() => void) | undefined;
} = { kit: undefined as never, libs: [], ticks: new Map(), lost: [], mono: undefined, before: undefined, after: undefined, afterRename: undefined, beforeFsync: undefined };

const real = { ...fspDefault } as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
for (const name of ["open", "rename", "readFile", "truncate", "stat", "lstat", "link", "unlink", "rm"]) {
  (fspDefault as unknown as Record<string, unknown>)[name] = async (...a: unknown[]) => {
    const call = { name, path: String(name === "rename" ? a[1] : a[0]) };
    const held = w.before?.(call);
    if (held) await held;
    const answer = await real[name]!(...a);
    const late = w.after?.(call);
    if (late) await late;
    return answer;
  };
}
const { renameSync, fsyncSync } = fsDefault;
Object.assign(fsDefault, {
  renameSync: (a: string, b: string) => {
    renameSync(a, b);
    w.afterRename?.(String(b));
  },
  fsyncSync: (fd: number) => {
    w.beforeFsync?.();
    fsyncSync(fd);
  },
});
nodeModule.syncBuiltinESMExports();

export const root = () => w.kit.lib.root;
export const lockFile = () => join(root(), ".lock");
export const at = (...rel: string[]) => join(root(), ...rel);
export const text = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), "utf8") : "GONE");
export const holder = () => (existsSync(lockFile()) ? (JSON.parse(readFileSync(lockFile(), "utf8")) as { deviceId: string }).deviceId : "none");
/** Notes of changes that are not finished. */
export const markers = () => readdirSync(at(".tmp")).filter((n) => /^txn-.*json$/.test(n));

export const deps = (id: string, over: Partial<Deps> & { lockAnswerMs?: number } = {}): Deps =>
  ({
    clock: () => w.kit.clock.now,
    deviceId: `dev-${id}`,
    hostname: `host-${id}`,
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(w.kit.tmp, `config-${id}`),
    settleMs: 0,
    monotonic: () => w.mono ?? performance.now(),
    setInterval: (fn: () => void) => {
      w.ticks.set(id, fn as never);
      return {};
    },
    clearInterval: () => {},
    ...over,
  }) as Deps;

/** A drive that does not answer is given up soon. */
export const SOON = { lockAnswerMs: 150 };

export async function openLib(id: string, over: Parameters<typeof deps>[1] = {}): Promise<Library> {
  const lib = await openLibrary(root(), deps(id, over), { onLockLost: () => w.lost.push(id) });
  w.libs.push(lib);
  return lib;
}
export const openRepoOn = (lib: Library, ring = new KeyRing()) =>
  openTestRepo(lib, ring, { clock: () => w.kit.clock.now, tz: "UTC", actor: "tester", scryptN: FAST });

/** Another computer opens the library for writing. */
export async function computer(id: string, over: Parameters<typeof deps>[1] = {}): Promise<{ lib: Library; repo: Repo }> {
  const lib = await openLib(id, over);
  expect(lib.mode).toBe("read-write");
  return { lib, repo: await openRepoOn(lib) };
}

/** The wall clock alone goes on (or back). */
export const wall = (ms: number) => (w.kit.clock.now = new Date(w.kit.clock.now.getTime() + ms));
const pass = () => wall(10 * 60_000);
/** Ten minutes pass without a sign of the holder, by every clock. */
export async function sleep10(): Promise<void> {
  pass();
  if (!existsSync(lockFile())) return;
  const old = new Date(Date.now() - 10 * 60_000);
  await real.utimes!(lockFile(), old, old);
}
/** The other computer's sleep-time work done at once and by hand (for a stop between two calls that nothing waits between). */
export function byHand(files: () => void): void {
  pass();
  for (const n of markers()) unlinkSync(at(".tmp", n));
  lockOfB();
  files();
}
export function lockOfB(): void {
  const now = w.kit.clock.now.toISOString();
  writeFileSync(lockFile(), JSON.stringify({ deviceId: "dev-B", hostname: "host-B", pid: 1, openedAt: now, heartbeatAt: now }));
}

export const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };
export const note = async (r: Repo, p: Project, what: string) =>
  importChange(r, p.id, STORE, async (ops) => { ops.tx.record("project", p.id, { note: "" }, { note: what }); }, { op: "test.note" });
export const said = (p: Promise<unknown>) => p.then(() => "saved", (e: Error & { reason?: string }) => `${e.name}:${e.reason ?? ""}`);
/** Lost to another computer; and: no answer from the drive, so this step alone is refused. */
export const REFUSED = "ReadOnlyLibraryError:locked-by-other-device";
export const NO_ANSWER = "ReadOnlyLibraryError:";

export async function log(p: Project) {
  const ev = await AuditStore.read(at(p.folder, "audit"));
  const dir = at(p.folder, "changes");
  const changes = existsSync(dir) ? readdirSync(dir).map((n) => readFileSync(join(dir, n), "utf8")).join("") : "";
  return { ok: verifyChain(ev as never).ok, seqs: ev.map((e) => e?.seq), actions: ev.map((e) => e?.action), changes };
}
/** A library with one project, closed. */
export async function start(encrypted = false): Promise<Project> {
  w.kit = await makeKit("ao-1151-");
  const p = await makeProject(w.kit, OPEN_GOV, encrypted, "P1");
  await w.kit.lib.close();
  return p;
}
export function gate() {
  let go!: () => void;
  const opened = new Promise<void>((r) => (go = r));
  return { at: opened, go };
}
/** Holds the first call that `when` names (`after`: once it has its answer); `there` resolves when it is reached. */
export function holdAt(when: (e: Call) => boolean, side: "before" | "after" = "before") {
  const there = gate(), go = gate();
  let on = true;
  w[side] = (e) => {
    if (!on || !when(e)) return undefined;
    on = false;
    there.go();
    return go.at;
  };
  return { there: there.at, go: go.go };
}
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const soon = <T>(p: Promise<T>, ms = 5_000) => Promise.race([p, wait(ms).then(() => "HANGS")]);
/** The drive gives no answer about the lock; the returned call ends that. */
export function silent(): () => void {
  const g = gate();
  const mine = (w.before = (e: Call) => (e.path === lockFile() ? g.at : undefined));
  return () => {
    if (w.before === mine) w.before = undefined;
    g.go();
  };
}
export async function cleanUp(): Promise<void> {
  w.before = w.after = w.afterRename = w.beforeFsync = w.mono = undefined;
  w.lost = [];
  seams.crashAt = seams.failUndo = seams.beforeMkdir = undefined;
  for (const l of w.libs.splice(0)) await l.close().catch(() => {});
  await w.kit?.close().catch(() => {});
}
