/**
 * Test-only helpers for a saved page's text (Ruling R847; not exported from the package): a seam worker in place of the
 * real page-text worker that is HELD — it beats on a BroadcastChannel every 10 ms, each beat carrying the page's tag
 * (`Tag<word>` in the page) and the run's mode, and answers only once `release()` was called (a flag file) — and a
 * listener that counts the beats, so a test can tell that a worker really ended (its beats stop).
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BroadcastChannel } from "node:worker_threads";
import { sourceResolver, useResolverForTests } from "../resources.js";

export interface HeldPageTextWorker {
  /** Every held worker, and every one started later, answers Readability's text "Heldtextqh <tag> pad pad …". */
  release(): Promise<void>;
  /** Beats of `tag` (with ":article" or ":whole"), or of every tag, so far. */
  count(tag?: string): number;
  /** Resolves at the first beat of `tag`. */
  beating(tag: string): Promise<void>;
  /** Beats of `tag` (or of all) in a 400 ms window after a 200 ms grace: about 40 per worker still running. */
  quietAfter(tag?: string): Promise<number>;
  /** Puts the real worker back, closes the channel and removes the seam's folder. */
  dispose(): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Installs a held seam worker as the page-text worker (the resolver's test seam, R47). */
export async function holdPageTextWorkers(): Promise<HeldPageTextWorker> {
  const dir = await mkdtemp(join(tmpdir(), "ao-page-text-held-"));
  const flag = join(dir, "released");
  const name = `ao-page-text-held-${Math.random().toString(36).slice(2)}`;
  const file = join(dir, "worker.mjs");
  await writeFile(
    file,
    `import { existsSync } from "node:fs";
import { BroadcastChannel, parentPort } from "node:worker_threads";
const beats = new BroadcastChannel(${JSON.stringify(name)});
parentPort.once("message", (m) => {
  const tag = (/Tag(\\w+)/.exec(String(m.html)) ?? [])[1] ?? "none";
  setInterval(() => {
    beats.postMessage(tag + ":" + m.mode);
    if (existsSync(${JSON.stringify(flag)})) parentPort.postMessage({ ok: true, text: "Heldtextqh " + tag + " " + "pad ".repeat(150), method: "readability" });
  }, 10);
});
`,
  );
  const url = pathToFileURL(file);
  useResolverForTests({ ...sourceResolver(), pageTextWorkerUrl: () => url });
  const chan = new BroadcastChannel(name);
  const counts = new Map<string, number>();
  const firsts = new Map<string, Array<() => void>>();
  chan.onmessage = (e: unknown) => {
    const tag = String((e as { data: unknown }).data);
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
    for (const f of firsts.get(tag)?.splice(0) ?? []) f();
  };
  const count = (tag?: string) => (tag ? (counts.get(tag) ?? 0) : [...counts.values()].reduce((a, b) => a + b, 0));
  return {
    release: () => writeFile(flag, "1"),
    count,
    beating: (tag) =>
      counts.get(tag)
        ? Promise.resolve()
        : new Promise<void>((r) => {
            const list = firsts.get(tag) ?? [];
            list.push(r);
            firsts.set(tag, list);
          }),
    async quietAfter(tag) {
      await sleep(200);
      const c0 = count(tag);
      await sleep(400);
      return count(tag) - c0;
    },
    async dispose() {
      useResolverForTests(undefined);
      chan.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
