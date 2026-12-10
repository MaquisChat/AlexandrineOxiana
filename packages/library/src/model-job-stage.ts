// Device-private scratch for one authenticated preparation. No path from the renderer or the
// worker's reply is used to launch with or remove a cache.
import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, renameSync, writeFileSync, type BigIntStats } from "node:fs";
import { rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";

const invalid = () => new Error("MODEL_UNAVAILABLE");
const identity = (stat: BigIntStats) => `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
const privateMode = (s: BigIntStats, mask: bigint) =>
  process.geteuid !== undefined && s.uid === BigInt(process.geteuid()) && (s.mode & mask) === 0n;

function entry(path: string, mask = 0o077n): BigIntStats {
  const stat = lstatSync(path, { bigint: true });
  if (!privateMode(stat, mask) || (!stat.isDirectory() && !(stat.isFile() && stat.nlink === 1n)) || realpathSync.native(path) !== path) throw invalid();
  return stat;
}

function directory(path: string, mask?: bigint): BigIntStats {
  const s = entry(path, mask);
  if (!s.isDirectory()) throw invalid();
  return s;
}

interface Owner {
  version: 1;
  config: string;
  root: string;
  dir: string;
  service: number;
  worker: number;
  /** Zero before spawn; null from the durable launch intent until the child PID has been recorded. */
  child: number | null;
  models?: string;
}

const marker = (job: string) => `.ao-model-job-${job}.json`;

function syncDirectory(path: string) {
  const fd = openSync(path, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function save(root: string, job: string, owner: Owner, first = false) {
  const target = join(root, marker(job));
  if (!first) {
    const previous = read(root, job);
    if (previous.dir !== owner.dir || previous.root !== owner.root || previous.config !== owner.config ||
        previous.service !== owner.service || previous.worker !== owner.worker) throw invalid();
  }
  const temp = first ? target : join(root, `.ao-model-write-${randomBytes(16).toString("hex")}`);
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(owner));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  if (!first) renameSync(temp, target);
  syncDirectory(root);
}

function read(root: string, job: string): Owner {
  const fd = openSync(join(root, marker(job)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || !privateMode(stat, 0o077n) || stat.nlink !== 1n || stat.size > 2048n) throw invalid();
    const o: Owner = JSON.parse(readFileSync(fd, "utf8"));
    const pid = (n: number) => Number.isSafeInteger(n) && n > 0;
    if (o?.version !== 1 || !pid(o.service) || !pid(o.worker) ||
        (o.child !== null && o.child !== 0 && !pid(o.child))) throw invalid();
    return o;
  } finally { closeSync(fd); }
}

function gone(pid: number): boolean {
  try { process.kill(pid, 0); }
  catch (err) { return (err as NodeJS.ErrnoException).code === "ESRCH"; }
  return false;
}

function stageAt(configDir: string, job: string, owner: Owner) {
  const root = join(configDir, "external-model-jobs");
  const path = join(root, job);
  const models = join(path, "models");
  const check = () => {
    const c = directory(configDir, 0o022n);
    const r = directory(root);
    const d = directory(path);
    if (identity(c) !== owner.config || identity(r) !== owner.root || identity(d) !== owner.dir ||
        c.dev !== r.dev || r.dev !== d.dev) throw invalid();
    return d.dev;
  };
  let inventory: Map<string, BigIntStats> | undefined;

  function tree(top: string, dev: bigint, entries: Map<string, BigIntStats>) {
    const stat = entry(top);
    if (stat.dev !== dev) throw invalid();
    entries.set(top, stat);
    if (stat.isDirectory()) for (const child of readdirSync(top)) tree(join(top, child), dev, entries);
  }
  function modelsDir() {
    const dev = check();
    const id = identity(directory(models));
    if (owner.models !== undefined && owner.models !== id) throw invalid();
    const entries = new Map<string, BigIntStats>();
    tree(models, dev, entries);
    if (inventory) {
      if (inventory.size !== entries.size) throw invalid();
      for (const [name, before] of inventory) {
        const now = entries.get(name);
        if (!now || identity(before) !== identity(now) || before.ctimeNs !== now.ctimeNs) throw invalid();
      }
    }
    owner.models = id;
    inventory = entries;
    return models;
  }
  return {
    job, modelsDir,
    beforeSpawn() {
      const dir = modelsDir();
      owner.child = null;
      save(root, job, owner);
      return dir;
    },
    started(pid: number | undefined) {
      owner.child = pid ?? 0;
      // If the update fails, recovery sees the durable "unknown child" intent and leaves the job.
      try { save(root, job, owner); } catch { /* the running service still owns and reaps the child */ }
    },
    async discard() {
      try {
        const dev = check();
        const disk = read(root, job);
        if (disk.dir !== owner.dir || disk.root !== owner.root || disk.config !== owner.config) return;
        const entries = new Map<string, BigIntStats>();
        for (const child of readdirSync(path)) {
          // These are the only top-level entries produced by model_prepare.py/model_stage.py.
          if (child !== "models" && child !== ".model-prepare" && !/^verified-model-[a-f0-9]{32}$/.test(child)) return;
          const name = join(path, child);
          const id = identity(directory(name));
          if (child === "models" && owner.models !== undefined && owner.models !== id) return;
          tree(name, dev, entries);
        }
        if (inventory) {
          for (const [name, stat] of entries) {
            const original = inventory.get(name);
            if (!original || identity(original) !== identity(stat)) return;
          }
        }
        for (const [name, before] of [...entries].reverse()) {
          check();
          if (identity(before) !== identity(entry(name))) return;
          if (before.isDirectory()) await rmdir(name);
          else await unlink(name);
        }
        check();
        await rmdir(path);
        if (identity(directory(root)) === owner.root && read(root, job).dir === owner.dir) await unlink(join(root, marker(job)));
      } catch { /* refuse unknown entries, replacement paths and uncertain storage */ }
    },
  };
}

const pendingChecks = new Map<string, NodeJS.Timeout>();

/** Reconcile only this app's recorded jobs. PID reuse, an unknown child, or uncertain identity always preserves the stage. */
export function reconcileModelJobStages(configDir: string): Promise<void> {
  return reconcile(configDir, 1_000);
}

async function reconcile(configDir: string, delay: number): Promise<void> {
  try {
    let waiting = false;
    const root = join(configDir, "external-model-jobs");
    const config = directory(configDir, 0o022n);
    if (directory(root).dev !== config.dev) return;
    for (const name of readdirSync(root)) {
      const job = /^\.ao-model-job-([0-9a-f]{32})\.json$/.exec(name)?.[1];
      if (!job) continue;
      try {
        const o = read(root, job);
        if (o.child === null || !gone(o.service)) continue;
        if (!gone(o.worker) || (o.child !== 0 && !gone(o.child))) {
          waiting = true;
          continue;
        }
        await stageAt(configDir, job, o).discard();
      } catch { /* unrecognized or no longer present */ }
    }
    // A previous shell may have exited before its lifeline closed both helpers. Recheck once
    // they have had a chance to exit; a still-live or reused PID never authorizes cleanup.
    if (waiting && !pendingChecks.has(configDir)) {
      const timer = setTimeout(() => {
        pendingChecks.delete(configDir);
        void reconcile(configDir, Math.min(60_000, delay * 2));
      }, delay);
      pendingChecks.set(configDir, timer.unref());
    }
  } catch { /* no verified previous root */ }
}

export function createModelJobStage(configDir: string, workerPid: number) {
  if (!Number.isSafeInteger(workerPid) || workerPid <= 0) throw invalid();
  const config = directory(configDir, 0o022n);
  const root = join(configDir, "external-model-jobs");
  try { mkdirSync(root, { mode: 0o700 }); }
  catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
  const parent = directory(root);
  if (parent.dev !== config.dev) throw invalid();
  syncDirectory(configDir);
  const job = randomBytes(16).toString("hex");
  const path = join(root, job);
  mkdirSync(path, { mode: 0o700 });
  const dir = directory(path);
  if (dir.dev !== parent.dev) throw invalid();
  const owner: Owner = {
    version: 1, config: identity(config), root: identity(parent), dir: identity(dir),
    service: process.pid, worker: workerPid, child: 0,
  };
  save(root, job, owner, true);
  return stageAt(configDir, job, owner);
}

export type ModelJobStage = ReturnType<typeof createModelJobStage>;
