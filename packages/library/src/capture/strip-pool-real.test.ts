import { execFileSync } from "node:child_process";
import { expect, it, onTestFinished, vi } from "vitest";
import { HelperBudget, helperUsage } from "../citation/sandbox-input.js";
import { STRIP_SLICE_LIMIT, STRIP_STRING_LIMIT, type BoundedStripFrame } from "../helper-frames.mjs";
import * as helpers from "../helper-process.js";
import { PRESCAN_LIMITS, SNAPSHOT_CSP } from "./html-strip.mjs";
import { StripPool } from "./strip-pool.js";

function expected(text: string) {
  return {
    id: 1, op: "html",
    body: `<html><head>${SNAPSHOT_CSP}</head><body><p>${text}</p></body></html>`,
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
  await checkRetirement(1, 2 * want.length);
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
