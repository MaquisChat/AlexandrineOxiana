import { execFileSync } from "node:child_process";
import { expect, it, onTestFinished, vi } from "vitest";
import { HelperBudget, helperUsage } from "../citation/sandbox-input.js";
import { STRIP_SLICE_LIMIT, STRIP_STRING_LIMIT, type BoundedStripFrame } from "../helper-frames.mjs";
import * as helpers from "../helper-process.js";
import { PRESCAN_LIMITS, SNAPSHOT_CHARSET, SNAPSHOT_CSP } from "./html-strip.mjs";
import { StripPool } from "./strip-pool.js";

function expected(text: string) {
  return {
    id: 1, op: "html",
    body: `<html><head>${SNAPSHOT_CSP}${SNAPSHOT_CHARSET}</head><body><p>${text}</p></body></html>`,
  };
}

function observePool() {
  // Count real launches independently of pool stats. Register before the pool
  // sees the helper, so the PID stays counted through process and pipe cleanup.
  const launch = helpers.startHelper;
  const children: helpers.Helper<BoundedStripFrame>[] = [];
  const budgets: HelperBudget[] = [];
  let live = 0;
  let peak = 0;
  const spy = vi.spyOn(helpers, "startHelper").mockImplementation((heap, kind) => {
    const child = launch(heap, kind);
    children.push(child);
    peak = Math.max(peak, ++live);
    void child.exited.then(() => { live--; });
    return child;
  });
  const pool = new StripPool();
  onTestFinished(async () => {
    spy.mockRestore();
    for (const child of children) child.kill();
    await Promise.all(children.map((child) => child.exited));
    for (const budget of budgets) budget.release();
  });

  function clean(html: string) {
    const budget = new HelperBudget();
    budgets.push(budget);
    return pool.run(html, budget);
  }

  async function checkRetirement(count: number, charge?: number) {
    await Promise.all(children.map((child) => child.exited));
    expect(live).toBe(0);
    expect(peak).toBeLessThanOrEqual(2);
    expect(children).toHaveLength(count);
    expect(new Set(children.map((child) => child.pid)).size).toBe(count);
    for (const child of children) {
      expect(child.pid).toBeGreaterThan(1);
      expect(child.pid).not.toBe(process.pid);
      if (process.platform !== "win32") {
        expect(() => process.kill(child.pid!, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
      }
    }
    expect(pool.stats()).toMatchObject({ active: 0, alive: 0, queued: 0, started: count });
    expect(helperUsage()).toBeGreaterThan(0);
    if (charge !== undefined) expect(helperUsage()).toBe(charge);
    for (const budget of budgets) budget.release();
    expect(helperUsage()).toBe(0);
  }

  return { pool, clean, checkRetirement };
}

it("runs ten distinct pages in two real slots, rejects the eleventh and recovers", async () => {
  const { pool, clean, checkRetirement } = observePool();
  const pages = Array.from({ length: 10 }, (_, i) => `page ${i}`);
  const pending = Promise.allSettled([...pages, "extra"].map((text) => clean(`<p>${text}</p><script>discard()</script>`)));
  const admitted = pool.stats();
  const answers = await pending;
  expect(admitted).toMatchObject({ active: 2, queued: 8 });
  expect(answers[10]).toMatchObject({ status: "rejected", reason: { reason: "busy" } });
  expect(answers.slice(0, 10)).toEqual(pages.map((text) => ({ status: "fulfilled", value: expected(text) })));
  expect(await clean("<p>again</p>")).toEqual(expected("again"));
  await checkRetirement(11);
  expect(pool.stats().peak).toBe(2);
});

it("returns a large real reply as bytes, charged at its wire size", async () => {
  const { clean, checkRetirement } = observePool();
  const text = "漢" + "x".repeat(STRIP_STRING_LIMIT);
  const { body } = await clean(`<p>${text}</p>`);
  if (!body || typeof body === "string") throw new Error("expected bounded HTML");
  const want = expected(text).body;
  expect(body.length).toBe(want.length);
  let same = true;
  for (let i = 0; i < want.length; i += STRIP_SLICE_LIMIT) {
    const end = Math.min(want.length, i + STRIP_SLICE_LIMIT);
    same &&= body.slice(i, end) === want.slice(i, end);
  }
  expect(same).toBe(true);
  await checkRetirement(1, 2 * want.length + 2 * STRIP_SLICE_LIMIT);
});

it("keeps larger direct imports and reports the cleaner's named depth refusal", async () => {
  const { clean, checkRetirement } = observePool();
  const tail = ">漢</p>";
  const page = "<p" + " ".repeat(10_485_761 - 2 - tail.length) + tail;
  expect(page.length).toBe(10_485_761);
  expect(await clean(page)).toEqual(expected("漢"));
  expect(await clean("<div>".repeat(PRESCAN_LIMITS.depth + 1))).toEqual({ id: 1, op: "depth" });
  await checkRetirement(2);
});

it("cleans ten direct imports of 10 Mi wide units at once under the app's own heap setting", () => {
  // The desktop app starts the service with this flag (service.rs). It also beats any NODE_OPTIONS here. The service's
  // own modules and the strings its callers hold leave no room for a second copy of every input.
  const result = execFileSync(process.execPath, ["--max-old-space-size=512", "--import", "tsx", "--input-type=module", "-e", `
    import { HelperBudget, helperUsage } from ${JSON.stringify(new URL("../citation/sandbox-input.ts", import.meta.url).href)};
    import ${JSON.stringify(new URL("../index.ts", import.meta.url).href)};
    import { StripPool } from ${JSON.stringify(new URL("./strip-pool.ts", import.meta.url).href)};
    const units = 10 * 1024 * 1024;
    // One flat string each on the V8 heap, as JSON.parse gives a capture. A large one decoded from a Buffer is not.
    const pages = Array.from({ length: 10 }, (_, i) =>
      JSON.parse(JSON.stringify("<p" + " ".repeat(units - 9) + ">漢" + i + "</p>")));
    const pool = new StripPool();
    const consumers = pages.map(() => new HelperBudget());
    const calls = pages.map((html, i) => pool.run(html, consumers[i]).then(frame => frame.body ?? frame.op, e => e.reason));
    const { active, queued } = pool.stats();
    const answers = await Promise.all(calls);
    while (pool.stats().alive) await new Promise(done => setTimeout(done, 10));
    for (const consumer of consumers) consumer.release();
    console.log(JSON.stringify({ units: pages.map(html => html.length), active, queued, answers, remaining: helperUsage() }));
  `], { encoding: "utf8" });
  expect(JSON.parse(result)).toEqual({
    units: Array(10).fill(10_485_760), active: 2, queued: 8,
    answers: Array.from({ length: 10 }, (_, i) => expected(`漢${i}`).body), remaining: 0,
  });
});

/** A pool in a process of its own under the app's own heap setting (service.rs), after `body` has prepared it. */
function inService(body: string) {
  return JSON.parse(execFileSync(process.execPath, ["--max-old-space-size=512", "--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import { getHeapStatistics } from "node:v8";
    import { HelperBudget, helperUsage } from ${JSON.stringify(new URL("../citation/sandbox-input.ts", import.meta.url).href)};
    import { stopHelperAdmissions } from ${JSON.stringify(new URL("../helper-process.ts", import.meta.url).href)};
    import { StripPool } from ${JSON.stringify(new URL("./strip-pool.ts", import.meta.url).href)};
    const MiB = 1024 * 1024;
    const pool = new StripPool();
    const consumer = new HelperBudget();
    const clean = html => pool.run(html, consumer).then(frame => frame.body ?? frame.op, e => e.reason);
    ${body}
  `], { encoding: "utf8" })) as unknown;
}

it.each([160, 100, 60])("keeps a small page on an idle service whose heap has %i MiB left", (left) => {
  expect(inService(`
    const kept = [];
    const free = () => getHeapStatistics().total_available_size;
    global.gc(); // Once: V8 ends a nearly full process that collects again and again.
    while (free() > ${left} * MiB) kept.push(new Array(MiB / 8).fill(kept.length + 0.5));
    const before = free();
    const answer = await clean("<p>small</p>");
    console.log(JSON.stringify({ answer, tight: before < ${left} * MiB && before > ${left - 10} * MiB, held: kept.length > 100 }));
  `)).toEqual({ answer: expected("small").body, tight: true, held: true });
});

it("keeps ten pages of 1 Mi wide units at once on a service whose heap has 60 MiB left", () => {
  // Their copies, one a page until its process has exited, would fill that heap and end the service.
  expect(inService(`
    await import(${JSON.stringify(new URL("../index.ts", import.meta.url).href)});
    const pages = Array.from({ length: 10 }, (_, i) => JSON.parse(JSON.stringify("<p>" + "漢".repeat(MiB - 8) + i + "</p>")));
    const kept = [];
    const free = () => getHeapStatistics().total_available_size;
    global.gc();
    global.gc();
    // From one reading after collection, so that live data fills the heap and not garbage that V8 can still free.
    for (let left = Math.floor(free() / MiB) - 60; left > 0; left--) kept.push(new Array(MiB / 8).fill(left + 0.5));
    const before = free();
    const answers = await Promise.all(pages.map(clean));
    const whole = answers.map((html, i) => html.endsWith("漢" + i + "</p></body></html>") && html.length > MiB);
    console.log(JSON.stringify({ whole, full: before < 64 * MiB, held: kept.length > 100 }));
  `)).toEqual({ whole: Array(10).fill(true), full: true, held: true });
});

it("ends a page that waits for memory when the service stops helper work", () => {
  expect(inService(`
    const other = new HelperBudget();
    for (let i = 0; i < 24; i++) other.grow((i ? 16 : 15) * MiB);
    const call = clean("<p>waits</p>");
    const waiting = pool.stats();
    await new Promise(setImmediate);
    stopHelperAdmissions();
    console.log(JSON.stringify({ queued: waiting.queued, active: waiting.active, answer: await call, held: helperUsage() / MiB }));
  `)).toEqual({ queued: 1, active: 0, answer: "failed", held: 383 });
});

it("decodes a slice or a short reply into at most a slice's size of V8 heap", () => {
  // Node keeps a longer decoded string outside the heap. So a page costs the service little heap, and the pool checks none.
  const grown = [["latin1", STRIP_STRING_LIMIT], ["utf16le", 2 * STRIP_STRING_LIMIT], ["utf16le", 2 * STRIP_SLICE_LIMIT], ["latin1", 1_000_000]] as const;
  for (const [encoding, bytes] of grown) {
    const wire = Buffer.alloc(bytes, 0x61);
    const before = process.memoryUsage().heapUsed;
    const text = wire.toString(encoding);
    expect.soft(process.memoryUsage().heapUsed - before).toBeLessThan(2 * STRIP_SLICE_LIMIT + 128 * 1024);
    expect(text.length).toBe(encoding === "latin1" ? bytes : bytes / 2);
  }
});
