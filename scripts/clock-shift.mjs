// A clock shift for a test run (FR-710): every test file's process starts its clock at a chosen instant.
//
// Use (the path must be absolute; TZ chooses the zone as usual):
//   AO_CLOCK_AT=2026-03-14T23:59:57Z TZ=UTC NODE_OPTIONS="--import $PWD/scripts/clock-shift.mjs" \
//     pnpm --filter @ao/library exec vitest run src/some.test.ts
//
// With AO_CLOCK_AT unset (or empty) this module changes nothing. With it set to an ISO time, it replaces the
// global `Date` so that `Date.now()`, `new Date()` and `Date()` read a clock that starts at that instant when
// the process loads and runs on at the real pace. `new Date(value)`, `Date.UTC`, `Date.parse`, the prototype
// (`instanceof Date` holds for every date) and a test's own fake timers (`vi.useFakeTimers`, which start from
// the shifted `Date.now()`, and `vi.setSystemTime`) behave as usual. `performance.now()` is not touched.
//
// Which process starts where: a Vitest worker (one per test file) always starts afresh at the instant. Any other
// process starts at the instant too, unless it inherits AO_CLOCK_OFFSET_MS from a parent that is shifted, in which
// case it keeps that parent's offset: a service or a command that a test spawns reads the same clock as the test.
// The module itself sets AO_CLOCK_OFFSET_MS for its process's children.
//
// What it cannot reach (R814): the file system's clock. A file's times (mtime, ctime) are set by the system at the
// real time, so code that compares a FILE's time with `Date.now()` sees every fresh file as old (or as dated in the
// future) whenever the shift is larger than its window. Such tests are red under any instant further from the real
// time than that window, with no fault of the product or the test, and cannot be run under the shift:
//   packages/library  src/fs/file-lock.test.ts and src/import/zotero-sync-settings.processes.test.ts (a lock is stale
//                     by its file's time, 30 s, fs/file-lock.ts), src/export/project-export.test.ts (a .partial
//                     folder is a crashed export's by its time, 1 hour);
//   apps/cli          src/commands/zotero.test.ts (the settings' lock, as above);
//   apps/library-service src/zotero-sync-routes.test.ts (the same lock).
// Each passes alone under the real clock and with the shift set a few seconds from the real time.

const at = process.env.AO_CLOCK_AT;

/** Whether this process is a Vitest worker (the forks pool's child, or a worker thread). */
export function isVitestWorker(argv, isMainThread) {
  if (!isMainThread) return true;
  const entry = String(argv[1] ?? "").replaceAll("\\", "/");
  // Vitest 3 starts its forks through tinypool's process entry; other versions through their own worker files.
  return /\/tinypool\/dist\/entry\//.test(entry) || /\/vitest\/dist\/workers\//.test(entry);
}

/** The offset in milliseconds this process's clock runs ahead of (or behind) the real one. */
export function clockOffset({ at, inherited, worker, realNow }) {
  if (!worker && inherited !== undefined && inherited !== "" && Number.isFinite(Number(inherited))) return Number(inherited);
  const target = Date.parse(at);
  if (!Number.isFinite(target)) throw new Error(`clock-shift: AO_CLOCK_AT is not a time: ${JSON.stringify(at)}`);
  return target - realNow;
}

/** A `Date` constructor that reads a clock `offset` milliseconds from `RealDate`'s, and is otherwise `RealDate`. */
export function shiftedDate(RealDate, offset) {
  const realNow = RealDate.now;
  function Date(...args) {
    if (new.target === undefined) return RealDate.prototype.toString.call(new RealDate(realNow() + offset));
    return Reflect.construct(RealDate, args.length === 0 ? [realNow() + offset] : args, new.target);
  }
  Object.defineProperty(Date, "prototype", { value: RealDate.prototype, writable: false, enumerable: false, configurable: false });
  Object.defineProperty(Date, "length", { value: RealDate.length });
  for (const key of ["parse", "UTC"]) {
    Object.defineProperty(Date, key, { value: RealDate[key], writable: true, enumerable: false, configurable: true });
  }
  Object.defineProperty(Date, "now", { value: function now() { return realNow() + offset; }, writable: true, enumerable: false, configurable: true });
  return Date;
}

if (at !== undefined && at !== "") {
  const { isMainThread } = await import("node:worker_threads");
  const RealDate = globalThis.Date;
  const offset = clockOffset({ at, inherited: process.env.AO_CLOCK_OFFSET_MS, worker: isVitestWorker(process.argv, isMainThread), realNow: RealDate.now() });
  globalThis.Date = shiftedDate(RealDate, offset);
  // Only the main thread's environment reaches its children; a worker thread's process.env is its own copy.
  process.env.AO_CLOCK_OFFSET_MS = String(offset);
}
