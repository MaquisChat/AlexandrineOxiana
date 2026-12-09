// FR-887: can a file whose name was removed be overwritten through an open descriptor on this file
// system? When a person locks an encrypted project, the app opens the working copies of its jobs,
// removes their names, and later writes zeros through the open descriptors, but only into a file
// whose link count reads 0. This program asks the same questions of the machine it runs on (the Mac
// build runs it on GitHub's Mac runners and puts its one line, starting `held-copy:`, in the run's
// summary). Plain Node modules only; no network.
//
//   node held-copy-probe.mjs [--size-mb 2048] [--dir <folder>] [--out <file>]
//
// It works only inside one folder of its own under --dir and removes it at the end, also after an
// error. It prints the line and exits 0 whenever it got as far as printing it, also when an answer
// is NO; it exits 1 only if it could not print the line at all.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  fsync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  unlinkSync,
  write,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const MB = 1024 * 1024;
const OPEN_FLAGS = constants.O_RDWR | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const MAX_OPEN = 64;

/** The code of a thrown error, as one plain word (it goes into a line that must hold no quotation mark). */
export const codeOf = (e) => String(e?.code ?? e?.name ?? "ERROR").replace(/[^\w.-]/g, "") || "ERROR";

/** Runs one measurement; a throw becomes { error: <code> } so the others still run. */
const attempt = async (fn) => {
  try {
    return await fn();
  } catch (e) {
    return { error: codeOf(e) };
  }
};

const failed = (v) => v !== null && typeof v === "object" && typeof v.error === "string";
const word = (v, ok) => (failed(v) ? `failed (${v.error})` : ok(v));
const yesNo = (v) => word(v, (b) => (b ? "yes" : "NO"));
const millis = (v) => word(v, (n) => `${n} ms`);

/** The one line for the run's summary. A result's fields are values, or { error } for a measurement that threw. */
export function formatLine(r) {
  const open = word(r.openFiles, (v) => String(v));
  return (
    `held-copy: link count 0 after the name went: ${yesNo(r.linkCountZero)}; zeros read back: ${yesNo(r.zerosReadBack)}; ` +
    `zeroing ${r.sizeMb} MB took ${millis(r.zeroingMs)}, largest pause ${millis(r.largestPauseMs)}; ` +
    `a lock's own part: ${millis(r.lockLargeMs)} (${r.sizeMb} MB and 20 files), ${millis(r.lockManyMs)} (500 files); ` +
    `open files for a Node process started at 256: ${open}`
  ).replace(/"/g, "");
}

const patternChunk = () => Buffer.alloc(MB, 0xa5);

/** Writes `sizeMb` MB of a known non-zero pattern to `path`. */
function writePatternFile(path, sizeMb) {
  const fd = openSync(path, "w");
  try {
    const chunk = patternChunk();
    for (let i = 0; i < sizeMb; i++) writeSync(fd, chunk);
  } finally {
    closeSync(fd);
  }
}

const writeAsync = (fd, buf) =>
  new Promise((resolve, reject) => {
    let done = 0;
    const step = () =>
      write(fd, buf, done, buf.length - done, null, (err, n) => {
        if (err) return reject(err);
        done += n;
        if (done < buf.length) return step();
        resolve();
      });
    step();
  });

/** (a) The link count after the name went, and the zeros written through the open descriptor. */
async function measureZeroing(root, sizeMb) {
  const path = join(root, "held.bin");
  writePatternFile(path, sizeMb);
  const out = { linkCountZero: null, zerosReadBack: null, zeroingMs: null, largestPauseMs: null };
  let fd1;
  let fd2;
  try {
    fd1 = openSync(path, OPEN_FLAGS);
    fd2 = openSync(path, "r");
    unlinkSync(path);
    out.linkCountZero = await attempt(() => fstatSync(fd1, { bigint: true }).nlink === 0n);
    const zeros = Buffer.alloc(MB);
    let largest = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      largest = Math.max(largest, now - last);
      last = now;
    }, 5);
    const started = performance.now();
    try {
      const zeroed = await attempt(async () => {
        for (let i = 0; i < sizeMb; i++) await writeAsync(fd1, zeros);
        await new Promise((resolve, reject) => fsync(fd1, (err) => (err ? reject(err) : resolve())));
      });
      const ended = performance.now();
      largest = Math.max(largest, performance.now() - last);
      if (failed(zeroed)) {
        out.zeroingMs = zeroed;
        out.largestPauseMs = zeroed;
        out.zerosReadBack = zeroed;
      } else {
        out.zeroingMs = Math.round(ended - started);
        out.largestPauseMs = Math.round(largest);
      }
    } finally {
      clearInterval(timer);
    }
    if (!failed(out.zerosReadBack)) {
      out.zerosReadBack = await attempt(() => {
        if (fstatSync(fd2).size !== sizeMb * MB) return false;
        const buf = Buffer.alloc(MB);
        const zero = Buffer.alloc(MB);
        for (let i = 0; i < sizeMb; i++) {
          let got = 0;
          while (got < MB) {
            const n = readSync(fd2, buf, got, MB - got, i * MB + got);
            if (n === 0) return false;
            got += n;
          }
          if (buf.compare(zero) !== 0) return false;
        }
        return true;
      });
    }
  } finally {
    for (const fd of [fd1, fd2]) {
      try {
        if (fd !== undefined) closeSync(fd);
      } catch {}
    }
  }
  return out;
}

/** Every regular file below `folder`, with its size, by readdirSync and lstatSync. */
function walk(folder, found = []) {
  for (const name of readdirSync(folder)) {
    const p = join(folder, name);
    const st = lstatSync(p);
    if (st.isDirectory()) walk(p, found);
    else if (st.isFile()) found.push({ path: p, size: st.size });
  }
  return found;
}

/** A lock's own part, in one go and synchronously: walk, open up to 64 files (largest first), remove the folder. */
function timeLockPart(folder) {
  const fds = [];
  try {
    const started = performance.now();
    const files = walk(folder).sort((a, b) => b.size - a.size).slice(0, MAX_OPEN);
    for (const f of files) fds.push(openSync(f.path, OPEN_FLAGS));
    rmSync(folder, { recursive: true, force: true });
    return Math.round(performance.now() - started);
  } finally {
    for (const fd of fds) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

const smallFiles = (folder, count) => {
  mkdirSync(folder, { recursive: true });
  const kb = Buffer.alloc(1024, 0xa5);
  for (let i = 0; i < count; i++) writeFileSync(join(folder, `f${i}.bin`), kb);
};

/** (b) One large copy and twenty small files. */
function measureLockLarge(root, sizeMb) {
  const folder = join(root, "job-a");
  mkdirSync(join(folder, "in"), { recursive: true });
  writePatternFile(join(folder, "in", "copy.bin"), sizeMb);
  smallFiles(join(folder, "out"), 20);
  return timeLockPart(folder);
}

/** (c) Five hundred small files. */
function measureLockMany(root) {
  const folder = join(root, "job-b");
  smallFiles(folder, 500);
  return timeLockPart(folder);
}

/** (d) The open-files limit a Node process reports for itself after being started with a soft limit of 256 (the hard limit stays). */
function measureOpenFiles() {
  if (process.platform === "win32") return "not measured";
  const inner = "process.stdout.write(String(process.report.getReport().userLimits.open_files.soft))";
  const r = spawnSync("sh", ["-c", `ulimit -S -n 256; exec "$0" -e "${inner}"`, process.execPath], { encoding: "utf8", timeout: 30000 });
  if (r.error) throw r.error;
  const said = (r.stdout ?? "").trim();
  if (!/^(\d+|unlimited)$/.test(said)) throw Object.assign(new Error(said || r.stderr), { code: "EBADOUT" });
  return said;
}

/** Runs the four measurements inside one folder of its own under `dir`, and removes it at the end. */
export async function runProbe({ sizeMb = 2048, dir = tmpdir() } = {}) {
  const root = mkdtempSync(join(dir, "ao-held-copy-"));
  try {
    const a = await attempt(() => measureZeroing(root, sizeMb));
    const aFields = failed(a) ? { linkCountZero: a, zerosReadBack: a, zeroingMs: a, largestPauseMs: a } : a;
    const result = {
      sizeMb,
      ...aFields,
      lockLargeMs: await attempt(() => measureLockLarge(root, sizeMb)),
      lockManyMs: await attempt(() => measureLockMany(root)),
      openFiles: await attempt(() => measureOpenFiles()),
    };
    return result;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function parseArgs(argv) {
  const o = { sizeMb: 2048, dir: tmpdir(), out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--size-mb") o.sizeMb = Number(argv[++i]);
    else if (a === "--dir") o.dir = argv[++i];
    else if (a === "--out") o.out = argv[++i];
    else throw new Error(`unknown option ${a}`);
  }
  if (!Number.isInteger(o.sizeMb) || o.sizeMb < 1) throw new Error("--size-mb needs a whole number of at least 1");
  return o;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const result = await runProbe(opts);
  const line = formatLine(result);
  console.log(line);
  if (opts.out) {
    try {
      writeFileSync(opts.out, JSON.stringify({ ...result, line }, null, 2) + "\n");
    } catch (e) {
      console.error(`could not write ${opts.out}: ${codeOf(e)}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    () => process.exit(0),
    (e) => {
      console.error(`held-copy-probe: no line: ${e?.message ?? e}`);
      process.exit(1);
    },
  );
}
