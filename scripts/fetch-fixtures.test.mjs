// The pinned test files: a copy outside the worktree makes a fresh one need no network; no file with other bytes is ever taken.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURES, fetchOne } from "./fetch-fixtures.mjs";

const BYTES = Buffer.from("invented test file");
const f = { name: "invented.bin", url: "https://example.org/invented.bin", sha256: createHash("sha256").update(BYTES).digest("hex") };
const offline = async () => {
  throw new TypeError("fetch failed");
};
const answers = (body) => async () => new Response(body);
// The pause between two tries of one file (FR-088), not slept through here.
const noWait = async () => {};

function places(t) {
  const tmp = mkdtempSync(join(tmpdir(), "ao-fixtures-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  return { out: join(tmp, "worktree"), cache: join(tmp, "cache") };
}

test("a fetched file is kept twice; a fresh worktree takes the second copy without a network", async (t) => {
  const { out, cache } = places(t);
  assert.equal(await fetchOne(f, { out, cache, get: answers(BYTES) }), `ok ${f.name} (${BYTES.length} bytes)`);
  assert.deepEqual([readdirSync(out), readdirSync(cache)], [[f.name], [f.name]]);
  const fresh = `${out}-2`;
  assert.equal(await fetchOne(f, { out: fresh, cache, get: offline }), `ok (cached) ${f.name}`);
  assert.deepEqual(readFileSync(join(fresh, f.name)), BYTES);
});

test("a worktree that has the file already gives the second copy", async (t) => {
  const { out, cache } = places(t);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, f.name), BYTES);
  assert.equal(await fetchOne(f, { out, cache, get: offline }), `ok (cached) ${f.name}`);
  assert.deepEqual(readFileSync(join(cache, f.name)), BYTES);
});

test("other bytes are never taken, neither from the second copy nor from the network", async (t) => {
  const { out, cache } = places(t);
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, f.name), "cut off");
  assert.match(await fetchOne(f, { out, cache, get: offline, wait: noWait }), /^SKIP invented\.bin: download failed/);
  assert.match(await fetchOne(f, { out, cache, get: answers("something else"), wait: noWait }), /^SKIP invented\.bin: sha256 mismatch/);
  assert.equal(existsSync(join(out, f.name)), false);
  assert.match(await fetchOne(f, { out, cache, get: answers(BYTES) }), /^ok invented\.bin/);
  assert.deepEqual(readFileSync(join(cache, f.name)), BYTES);
});

// What a folder kept between runs on GitHub leans on (FR-1311): the worktree's own folder is checked like the second copy.
test("other bytes in the worktree's own folder are never taken; the right file there needs no request", async (t) => {
  const { out, cache } = places(t);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, f.name), "a spoiled restore");
  assert.match(await fetchOne(f, { out, cache, get: offline, wait: noWait }), /^SKIP invented\.bin: download failed/);
  assert.equal(existsSync(join(cache, f.name)), false);
  assert.equal(await fetchOne(f, { out, cache, get: answers(BYTES) }), `ok ${f.name} (${BYTES.length} bytes)`);
  assert.deepEqual(readFileSync(join(out, f.name)), BYTES);
  assert.deepEqual(readdirSync(out), [f.name]);
  let calls = 0;
  const counted = async () => {
    calls++;
    throw new TypeError("fetch failed");
  };
  // No second copy either: the file in the folder alone must do.
  assert.equal(await fetchOne(f, { out, cache: join(cache, "absent"), get: counted }), `ok (cached) ${f.name}`);
  assert.equal(calls, 0);
});

// A failed request is tried again (FR-088): at most 3 tries, pauses of 1 s and 2 s, one clock for all tries of a file.
// Each step answers one call of `get`; the last one answers every later call too. `wait` records and does not sleep.
function tries(...steps) {
  const seen = { calls: 0, pauses: [], signals: new Set() };
  seen.get = async (_url, opts) => (seen.signals.add(opts.signal), steps[Math.min(seen.calls++, steps.length - 1)](opts));
  seen.wait = async (ms) => void seen.pauses.push(ms);
  return seen;
}
const thrown = () => {
  throw new TypeError("fetch failed");
};
const right = () => new Response(BYTES);
const wrong = () => new Response("something else");
const status = (n) => () => new Response("no", { status: n });
const unreadable = (err) => () => new Response(new ReadableStream({ start: (c) => c.error(err) }));
const OK = `ok ${f.name} (${BYTES.length} bytes)`;
const OFFLINE = "SKIP invented.bin: download failed (offline?): fetch failed";
const MISMATCH = `SKIP invented.bin: sha256 mismatch (got ${createHash("sha256").update("something else").digest("hex")}); file not saved`;

test("a request that fails once is tried again after the first pause, and the file is kept twice", async (t) => {
  // Every status from 500 to 599 is one that may pass; the edges and the common ones are asked here.
  const firsts = [thrown, wrong, ...[429, 500, 502, 503, 504, 599].map(status)];
  for (const [i, first] of firsts.entries()) {
    const { out, cache } = places(t);
    const dir = join(out, String(i));
    const copy = join(cache, String(i));
    // Nothing with other bytes was ever in the folder: looked at when the second request is made.
    const s = tries(first, () => (assert.equal(existsSync(join(dir, f.name)), false), right()));
    assert.equal(await fetchOne(f, { out: dir, cache: copy, get: s.get, wait: s.wait }), OK);
    assert.deepEqual([s.calls, s.pauses], [2, [1000]]);
    assert.deepEqual([readFileSync(join(dir, f.name)), readFileSync(join(copy, f.name))], [BYTES, BYTES]);
    assert.deepEqual(readdirSync(dir), [f.name]);
  }
});

test("an answer that is tried again has its body given back first", async (t) => {
  const { out, cache } = places(t);
  let cancelled = 0;
  const busy = () => new Response(new ReadableStream({ cancel: () => void cancelled++ }), { status: 503 });
  const s = tries(busy, right);
  assert.equal(await fetchOne(f, { out, cache, get: s.get, wait: s.wait }), OK);
  assert.equal(cancelled, 1);
});

test("a request that keeps failing is made 3 times with pauses of 1 s and 2 s, and the line is the one of a single try", async (t) => {
  for (const [step, line] of [
    [thrown, OFFLINE],
    [status(503), "SKIP invented.bin: HTTP 503"],
    [status(429), "SKIP invented.bin: HTTP 429"],
    [wrong, MISMATCH],
  ]) {
    const { out, cache } = places(t);
    const s = tries(step);
    assert.equal(await fetchOne(f, { out, cache, get: s.get, wait: s.wait }), line);
    assert.deepEqual([s.calls, s.pauses], [3, [1000, 2000]]);
    // One clock for the three: with one each, a site that hangs would take three minutes for a file, not one.
    assert.equal(s.signals.size, 1);
    assert.ok([...s.signals][0] instanceof AbortSignal);
    assert.equal(existsSync(join(out, f.name)), false);
    assert.equal(existsSync(join(cache, f.name)), false);
  }
});

test("after tries that failed in different ways the line is the one of the latest", async (t) => {
  for (const [steps, line] of [
    [[status(503), wrong], MISMATCH],
    [[wrong, status(503)], "SKIP invented.bin: HTTP 503"],
    [[thrown, status(503), wrong], MISMATCH],
    [[wrong, status(503), thrown], OFFLINE],
  ]) {
    const { out, cache } = places(t);
    const s = tries(...steps);
    assert.equal(await fetchOne(f, { out, cache, get: s.get, wait: s.wait }), line);
    assert.deepEqual([s.calls, s.pauses], [3, [1000, 2000]]);
    assert.equal(existsSync(join(out, f.name)), false);
  }
});

test("a request that failed below names the code of its cause before its own message", async (t) => {
  const { out, cache } = places(t);
  const reset = () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
  };
  const s = tries(reset);
  assert.equal(await fetchOne(f, { out, cache, get: s.get, wait: s.wait }), "SKIP invented.bin: download failed (offline?): ECONNRESET");
  assert.equal(s.calls, 3);
});

test("an answer that will not change is asked once, without a pause", async (t) => {
  for (const n of [404, 403, 410, 400, 499]) {
    const { out, cache } = places(t);
    const s = tries(status(n));
    assert.equal(await fetchOne(f, { out, cache, get: s.get, wait: s.wait }), `SKIP invented.bin: HTTP ${n}`);
    assert.deepEqual([s.calls, s.pauses], [1, []]);
  }
});

test("a body that cannot be read is tried again; when every try ends so, the error is thrown as before", async (t) => {
  const { out, cache } = places(t);
  const cut = new Error("the body was cut off");
  const once = tries(unreadable(cut), right);
  assert.equal(await fetchOne(f, { out, cache, get: once.get, wait: once.wait }), OK);
  assert.deepEqual([once.calls, once.pauses], [2, [1000]]);
  const always = tries(unreadable(cut));
  await assert.rejects(
    fetchOne(f, { out: `${out}-2`, cache: `${cache}-2`, get: always.get, wait: always.wait }),
    (err) => err === cut,
  );
  assert.deepEqual([always.calls, always.pauses], [3, [1000, 2000]]);
});

test("no new try begins once the file's clock has fired; the line is the one of the try that failed", async (t) => {
  const { out, cache } = places(t);
  const s = tries(thrown);
  const slow = async (ms) => {
    s.pauses.push(ms);
    await new Promise((done) => setTimeout(done, 20));
  };
  assert.equal(await fetchOne(f, { out, cache, get: s.get, wait: slow, limit: 1 }), OFFLINE);
  assert.equal(s.calls, 1);
});

// On the code without `limit` this one waits a minute; the limit of the test ends it there.
test("a request that hangs is ended by the file's clock and made once", { timeout: 5_000 }, async (t) => {
  const { out, cache } = places(t);
  // The clock of AbortSignal.timeout does not keep the process alive; a real request does, this invented one must.
  const awake = setTimeout(() => {}, 4_000);
  t.after(() => clearTimeout(awake));
  const hangs = ({ signal }) => new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason)));
  const s = tries(hangs);
  const line = await fetchOne(f, { out, cache, get: s.get, wait: s.wait, limit: 20 });
  assert.equal(line, "SKIP invented.bin: download failed (offline?): The operation was aborted due to timeout");
  assert.deepEqual([s.calls, s.pauses], [1, []]);
});

test("a later try that ends in an unreadable body leaves the line of the earlier try, not an error", async (t) => {
  for (const [first, line] of [
    [wrong, MISMATCH],
    [status(503), "SKIP invented.bin: HTTP 503"],
    [thrown, OFFLINE],
  ]) {
    const { out, cache } = places(t);
    const s = tries(first, unreadable(new Error("the body was cut off")));
    assert.equal(await fetchOne(f, { out, cache, get: s.get, wait: s.wait }), line);
    assert.deepEqual([s.calls, s.pauses], [3, [1000, 2000]]);
  }
});

// The steps of ci.yml and desktop-macos.yml that keep the folder between runs (FR-1311), read as text: nothing else
// in the repository would notice a later edit that lets a partly filled folder be saved or a missing file pass.
// Read with the names around them (FR-1316): the keys of the file, and of each job its keys, the names in its "env"
// and its steps. A blank line or a comment left of a step's keys ends nothing, as on GitHub. A job's keys stand at
// four spaces and its steps at six, as in the two files: a job written otherwise is not read past, it throws.
function workflow(text) {
  const top = [];
  const jobs = {};
  let job, cur;
  const pair = (l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).replace(/^ /, "")];
  for (const line of text.split("\n")) {
    if (/^\s*$/.test(line) || /^ {0,7}#/.test(line)) continue;
    const depth = line.search(/\S/);
    if (cur && depth === 8) cur.push(line.slice(8));
    else if (cur && depth > 8) cur[cur.length - 1] += `\n${line.slice(8)}`;
    else if (job?.at === "steps" && /^ {6}- /.test(line)) job.steps.push((cur = [line.slice(8)]));
    else {
      cur = undefined;
      if (depth === 0) job = void top.push(pair(line)[0]); // a key of the file: no job is open
      else if (depth === 2 && top.at(-1) === "jobs") jobs[pair(line.slice(2))[0]] = job = { keys: [], env: [], steps: [] };
      else if (job && (line.startsWith("    - ") || (!job.keys.length && depth !== 4))) throw new Error(`a job that is not indented as the two files are: ${line}`);
      else if (depth === 4 && job) job.keys.push((job.at = pair(line.slice(4))[0]));
      else if (depth === 6 && job?.at === "env") job.env.push(pair(line.slice(6))[0]);
      else if (job?.at === "steps") throw new Error(`a line among the steps that belongs to no step: ${line}`);
    }
  }
  for (const j of Object.values(jobs)) j.steps = j.steps.map((lines) => Object.fromEntries(lines.map(pair)));
  return { top, jobs };
}

// One folder under one key in all three places, so each job finds what another saved.
const FOLDER = "path: tests/fixtures/downloaded";
const RESTORE_WITH = `\n  ${FOLDER}\n  key: test-fixtures-\${{ hashFiles('scripts/fetch-fixtures.mjs') }}\n  restore-keys: |\n    test-fixtures-`;
const SAVE_WITH = `\n  ${FOLDER}\n  key: \${{ steps.fixtures-cache.outputs.cache-primary-key }}`;
const MAC_CACHE = "@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0";
const KEPT = [
  // "more" is what the two cache steps of that workflow carry besides; it follows "uses".
  // "top" and "jobs" are the keys of the file and of each job that fetches, and the names in the job's "env",
  // all of them: any new one, honest or not, must be written here too.
  {
    file: "ci.yml",
    top: ["name", "on", "concurrency", "jobs"],
    jobs: {
      test: { keys: ["runs-on", "timeout-minutes", "strategy", "steps"], env: [] },
      "worker-bundle": { keys: ["if", "runs-on", "timeout-minutes", "steps"], env: [] },
    },
    fetchKeys: ["name", "run"],
    run: /^(pnpm fetch-fixtures|node scripts\/fetch-fixtures\.mjs)$/,
    action: "@v4",
    more: { "timeout-minutes": "5" },
  },
  {
    file: "desktop-macos.yml",
    top: ["name", "on", "permissions", "concurrency", "jobs"],
    jobs: {
      build: {
        keys: ["needs", "name", "runs-on", "timeout-minutes", "strategy", "env", "steps"],
        env: ["MACOSX_DEPLOYMENT_TARGET", "CARGO_INCREMENTAL", "CARGO_TERM_COLOR", "PYTHON", "HOMEBREW_NO_AUTO_UPDATE", "HOMEBREW_NO_INSTALL_CLEANUP", "HOMEBREW_NO_ANALYTICS", "APP_DEBUG"],
      },
    },
    fetchKeys: ["name", "timeout-minutes", "run"],
    run: /^node scripts\/fetch-fixtures\.mjs$/,
    action: MAC_CACHE,
    more: { "timeout-minutes": "5" },
  },
];

// What one workflow must hold; throws when "text" does not.
function kept(w, text) {
  const { top, jobs } = workflow(text);
  const fetches = (j) => j.steps.flatMap((s, i) => (s.name === "Pinned test fixtures" ? [i] : []));
  // The script fails the step only while CI is "true": no "env" or "defaults" above the jobs, and none on a job
  // that fetches, may change that; nor may the job go on after a failed step (FR-1316).
  assert.deepEqual(top, w.top);
  assert.deepEqual(Object.keys(jobs).filter((n) => fetches(jobs[n]).length > 0), Object.keys(w.jobs));
  for (const [name, { keys, env }] of Object.entries(w.jobs)) {
    const { steps } = jobs[name];
    assert.deepEqual([jobs[name].keys, jobs[name].env], [keys, env], name);
    const at = fetches(jobs[name]);
    assert.equal(at.length, 1, name);
    const [restore, fetch, save] = steps.slice(at[0] - 1, at[0] + 2);
    // The fetch step alone decides: no "continue-on-error", no "if".
    assert.deepEqual(Object.keys(fetch), w.fetchKeys);
    assert.match(fetch.run, w.run);
    assert.deepEqual(restore, {
      name: "Restore the pinned test fixtures",
      id: "fixtures-cache",
      uses: `actions/cache/restore${w.action}`,
      ...w.more,
      with: RESTORE_WITH,
    });
    // An "if" without a status function runs only when every step before it succeeded.
    assert.deepEqual(save, {
      name: "Save the pinned test fixtures (straight after fetching them)",
      if: "steps.fixtures-cache.outputs.cache-hit != 'true'",
      uses: `actions/cache/save${w.action}`,
      ...w.more,
      with: SAVE_WITH,
    });
  }
}

// The same file with lines put in at one place of the job (or, with no lines, the line there taken out).
function edited(text, job, where, lines) {
  const L = text.split("\n");
  const from = (re, i) => L.findIndex((l, n) => n >= i && re.test(l));
  const j = L.indexOf(`  ${job}:`);
  const fetch = from(/^ {6}- name: Pinned test fixtures$/, j);
  const save = from(/^ {6}- /, fetch + 1);
  const at = {
    top: L.indexOf("jobs:"),
    job: j + 1,
    env: from(/^ {4}env:$/, j) + 1,
    "restore limit": from(/^ {8}timeout-minutes: 5$/, L.lastIndexOf("      - name: Restore the pinned test fixtures", fetch)),
    fetch: save,
    "save limit": from(/^ {8}timeout-minutes: 5$/, save),
    save: from(/^ {0,6}\S/, save + 1),
    end: L.length,
  }[where];
  L.splice(at, lines.length ? 0 : 1, ...lines);
  return L.join("\n");
}

// Each of these lets a missing file pass, a partly filled folder be saved or a cache step hang (FR-1316), or is a
// line the reader must not pass over.
const COE = "        continue-on-error: true";
const EDITS = [
  ["fetch", "", COE],
  ["fetch", "        ", COE],
  ["fetch", "      # a comment left of the keys", COE],
  ["save", "# a comment at the margin", COE],
  ["fetch", "", "        env:", "          CI: ''"],
  ["fetch", "        # a comment among the keys is read as a key"],
  ["fetch", "      continue-on-error: true"],
  ["top", "env:", "  CI: ''"],
  ["top", "defaults:", "  run:", "    shell: bash"],
  ["job", "    continue-on-error: true"],
  ["save", "      - name: Pinned test fixtures", "        run: node scripts/fetch-fixtures.mjs", COE],
  ["end", "  another:", "    runs-on: ubuntu-latest", "    steps:", "      - name: Pinned test fixtures", "        run: node scripts/fetch-fixtures.mjs", COE],
  // A job written with another indentation than the file's own must not hide its steps from the reader.
  ["end", "  another:", "      runs-on: ubuntu-latest", "      steps:", "        - name: Pinned test fixtures", "          run: node scripts/fetch-fixtures.mjs"],
  ["end", "  another:", "    runs-on: ubuntu-latest", "    steps:", "    - name: Pinned test fixtures", "      run: node scripts/fetch-fixtures.mjs"],
  ["restore limit"],
  ["save limit"],
];

for (const w of KEPT) {
  const text = readFileSync(new URL(`../.github/workflows/${w.file}`, import.meta.url), "utf8");
  test(`${w.file}: wherever the files are fetched the folder is restored, then fetched and checked, then saved only after a fetch that succeeded (FR-1311)`, () => {
    kept(w, text);
  });

  // Holds the reader and the checks themselves: on the files as they are, a softer one would stay green.
  test(`${w.file}: an edit that lets a missing file pass or leaves a cache step without a limit is noticed (FR-1316)`, () => {
    for (const [name, { env }] of Object.entries(w.jobs)) {
      const inEnv = env.length ? ["env", "      CI: ''"] : ["job", "    env:", "      CI: ''"];
      for (const [where, ...lines] of [...EDITS, inEnv]) {
        const other = edited(text, name, where, lines);
        assert.notEqual(other, text);
        assert.throws(
          () => kept(w, other),
          (e) => e.code === "ERR_ASSERTION" || /^a (line among the steps|job that is not indented)/.test(e.message),
          `${name}, at "${where}": ${JSON.stringify(lines)}`,
        );
      }
    }
  });
}

test("the reader of the workflows skips blank lines and comments left of a step's keys, and nothing else", () => {
  const read = (...lines) => workflow(lines.join("\n"));
  assert.deepEqual(
    read(
      "name: invented",
      "# a comment",
      "env:",
      "  CI: ''",
      "jobs:",
      "  one:",
      "    runs-on: x",
      "    env:",
      "      A: 1",
      '      "B": 2',
      "    steps:",
      "      - name: first",
      "",
      "      # a comment",
      "   ",
      "        run: |",
      "          a",
      "          # not a comment",
      "        # a key: kept",
      "      - run: b",
      "    continue-on-error: true",
      "  two:",
      "    steps:",
      "      - run: c",
      "after:",
      "  one: 1",
    ),
    {
      top: ["name", "env", "jobs", "after"],
      jobs: {
        one: {
          keys: ["runs-on", "env", "steps", "continue-on-error"],
          env: ["A", '"B"'],
          at: "continue-on-error",
          steps: [{ name: "first", run: "|\n  a\n  # not a comment", "# a key": "kept" }, { run: "b" }],
        },
        two: { keys: ["steps"], env: [], at: "steps", steps: [{ run: "c" }] },
      },
    },
  );
  for (const stray of ["      run: b", "       run: b", "  # a comment\n      run: b"])
    assert.throws(() => read("jobs:", "  one:", "    steps:", "      - run: a", stray), /^Error: a line among the steps that belongs to no step/, stray);
  for (const job of [["   runs-on: x"], ["      runs-on: x"], ["    runs-on: x", "    steps:", "    - run: a"]])
    assert.throws(() => read("jobs:", "  one:", ...job), /^Error: a job that is not indented as the two files are/, job.at(-1));
});

test("no room for the second copy is no failure", async (t) => {
  const { out, cache } = places(t);
  writeFileSync(cache, "a file where the folder should be");
  assert.match(await fetchOne(f, { out, cache, get: answers(BYTES) }), /^ok invented\.bin/);
  assert.deepEqual(readFileSync(join(out, f.name)), BYTES);
});

test("every pinned file has a name of its own, a checksum and a line in the attributions", () => {
  const text = readFileSync(new URL("../tests/fixtures/ATTRIBUTION.md", import.meta.url), "utf8");
  assert.equal(new Set(FIXTURES.map((x) => x.name)).size, FIXTURES.length);
  for (const x of FIXTURES) {
    assert.match(x.sha256, /^[0-9a-f]{64}$/);
    assert.ok(text.includes(`| \`${x.name}\` |`) && text.includes(`- \`${x.name}\`: \`${x.sha256}\``), x.name);
  }
});
