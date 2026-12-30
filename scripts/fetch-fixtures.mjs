#!/usr/bin/env node
// Downloads pinned third-party test fixtures into tests/fixtures/downloaded/ (gitignored).
// Each file is pinned by URL and sha256; a file that is already present with the right hash is
// kept. A copy of each stays in ~/.cache/ao-test-fixtures (or AO_TEST_FIXTURES), so a fresh worktree
// needs no network. A request that fails is tried again twice within the same minute. Offline (or any download
// failure that lasts) skips that file with a reason and exits 0, so tests
// that need it skip too (with CI=true it exits 1 instead). Licenses and sources: tests/fixtures/ATTRIBUTION.md.
// Later tasks add entries to FIXTURES.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "tests", "fixtures", "downloaded");
const cacheDir = process.env.AO_TEST_FIXTURES ?? join(homedir(), ".cache", "ao-test-fixtures");

export const FIXTURES = [
  {
    // LibriSpeech utterance (speaker 307) as distributed in the VOiCES corpus "source" set; CC BY 4.0.
    name: "librispeech-voices-sp0307-sg0042.wav",
    url: "https://download.pytorch.org/torchaudio/tutorial-assets/Lab41-SRI-VOiCES-src-sp0307-ch127535-sg0042.wav",
    sha256: "c65fcd726d6b08c82c1e5dc7558f863cd8d483e3ed2f4a7bcf271dc1865ada14",
  },
  {
    // raw.pixls.us sample, Canon EOS 5D Mark III, 14-bit DNG; CC0 1.0.
    name: "canon-eos-5d-mark-iii-14bit.dng",
    url: "https://raw.pixls.us/getfile.php/2204/nice/Canon%20-%20EOS%205D%20Mark%20III%20-%2014bit%2014bit%20(2.3471882640587).dng",
    sha256: "1d77dcc6cdb839b10c1948f0b4471984ab48cf15e973fb77520584cee72b603e",
  },
  {
    // raw.pixls.us sample, Canon EOS R6, C-RAW 1.6x crop (3:2) CR3 (file id 4659, 5.0 MB); CC0 1.0.
    // Task 21: camera metadata (DateTimeOriginal with OffsetTimeOriginal, lens) in extract.test.ts.
    name: "canon-eos-r6-craw-crop.cr3",
    url: "https://raw.pixls.us/getfile.php/4659/nice/Canon%20-%20EOS%20R6%20-%203:2.CR3",
    sha256: "74abb0a113d075ad9887a058082f40dd2a938c4813a08474d82356f11a027778",
  },
  {
    // The real yt-dlp, run by tests only, as its own program and without a network (FR-1006); Unlicense. A newer version is a
    // new entry here, in tests/fixtures/ATTRIBUTION.md and in the two tests that name the file.
    name: "yt_dlp-2026.11.23-py3-none-any.whl",
    url: "https://files.pythonhosted.org/packages/30/1e/f4bf64ca733135e609696c6df77a6c22c6d4909b6e293e4563ae51ea335c/yt_dlp-2026.11.23-py3-none-any.whl",
    sha256: "e9188e0c559905f7ee05acc1ba0b6fb3f310e7565bf6dea5f62b5300e0775e35",
  },
  {
    // The real gallery-dl, the same file as the app's own pin (GALLERYDL in services/media-worker/ao_worker/toolpins.py), run by
    // tests only, as its own program and without a network (FR-1129); GPL-2.0-only, not shipped. A newer pin is changed here, in
    // tests/fixtures/ATTRIBUTION.md and in services/media-worker/tests/test_real_gallerydl.py too, which holds this file to it.
    name: "gallery_dl-1.32.19-py3-none-any.whl",
    url: "https://files.pythonhosted.org/packages/5d/c3/87c38fa0d392455a14b3f32b8a3acf0887ced4689a7b5fc6e0d9f761213f/gallery_dl-1.32.19-py3-none-any.whl",
    sha256: "f6b1eb5e9a7409a988b754335d99dbb1873e130d133ed5d164d32e5e645d1c50",
  },
];

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Written beside its place and moved there, so a file cut off is never taken for one. */
function put(dir, name, buf) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `${name}.${process.pid}.part`);
  writeFileSync(tmp, buf);
  renameSync(tmp, join(dir, name));
}

/** The pauses between the tries of one file: at most 3 tries, all within the one minute a file may take. */
const PAUSES = [1_000, 2_000];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function fetchOne(f, { out = outDir, cache = cacheDir, get = fetch, wait = sleep, limit = 60_000 } = {}) {
  const has = (dir) => {
    const path = join(dir, f.name);
    const buf = existsSync(path) ? readFileSync(path) : undefined;
    return buf && sha256(buf) === f.sha256 ? buf : undefined;
  };
  /** The second copy is a help, no condition. */
  const keep = (buf) => {
    try {
      if (!has(cache)) put(cache, f.name, buf);
    } catch {
      // no home, or no room there
    }
  };
  const here = has(out);
  const kept = here ?? has(cache);
  if (kept) {
    if (!here) put(out, f.name, kept);
    keep(kept);
    return `ok (cached) ${f.name}`;
  }
  // One clock for all tries of this file: a request that hangs is made once, as before.
  const signal = AbortSignal.timeout(limit);
  /** One request: the right bytes, or today's line and whether another try may help, or the error of a body that broke. */
  const once = async () => {
    let res;
    try {
      res = await get(f.url, { signal });
    } catch (err) {
      return { line: `SKIP ${f.name}: download failed (offline?): ${err?.cause?.code ?? err?.message ?? err}`, again: true };
    }
    if (!res.ok) {
      const again = res.status === 429 || (res.status >= 500 && res.status <= 599);
      if (again) await res.body?.cancel().catch(() => {});
      return { line: `SKIP ${f.name}: HTTP ${res.status}`, again };
    }
    let buf;
    try {
      buf = Buffer.from(await res.arrayBuffer());
    } catch (error) {
      return { error, again: true };
    }
    const got = sha256(buf);
    if (got !== f.sha256) return { line: `SKIP ${f.name}: sha256 mismatch (got ${got}); file not saved`, again: true };
    return { buf };
  };
  let line;
  for (let n = 0; ; n++) {
    const r = await once();
    if (r.buf) {
      put(out, f.name, r.buf);
      keep(r.buf);
      return `ok ${f.name} (${r.buf.length} bytes)`;
    }
    line = r.line ?? line;
    const again = r.again && n < PAUSES.length && !signal.aborted;
    if (again) await wait(PAUSES[n]);
    if (!again || signal.aborted) {
      // The latest line of any try; an error only where no try gave a line, as a single try did before.
      if (line === undefined) throw r.error;
      return line;
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  mkdirSync(outDir, { recursive: true });
  let skipped = 0;
  for (const f of FIXTURES) {
    const line = await fetchOne(f);
    if (line.startsWith("SKIP")) skipped++;
    console.log(line);
  }
  // Locally a missing fixture only skips the tests that need it; CI must have them all.
  if (skipped && process.env.CI === "true") process.exit(1);
}
