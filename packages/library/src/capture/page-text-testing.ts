/**
 * Test-only helpers for a saved page's text (Ruling R847; not exported from the package): a seam worker in place of the
 * real page-text worker that is HELD — it reports loaded at once (as the real worker does after its imports, FR-928),
 * beats on a BroadcastChannel every 10 ms, each beat carrying the page's tag (`Tag<word>` in the page) and the run's mode,
 * and answers only once `release()` was called (a flag file) — and a listener that counts the beats, so a test can tell
 * that a worker really ended (its beats stop).
 *
 * FR-928 (R1101): with `{ loading: true }` each worker is also held in its LOADING, as the real worker is while its
 * modules load: a synchronous wait at the top of the module, beating "loading:<threadId>", until `releaseLoading()`;
 * then it reports that it has loaded ({ loaded: true }, as the real worker does after its imports) and goes on as above.
 * `posted(threadId)` is what the parent posted to that worker (every Worker's postMessage is recorded while the seam is
 * installed): nothing of a page may reach a worker before it has reported loaded. The posts are kept by the worker
 * itself, whose thread id is noted while it lives (a worker's `threadId` reads -1 once it has exited): a post to a
 * worker that has already exited is kept too.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BroadcastChannel, Worker } from "node:worker_threads";
import { sourceResolver, useResolverForTests } from "../resources.js";

export interface HeldPageTextWorker {
  /** Every held worker, and every one started later, answers "Heldtextqh <tag> pad pad …" (Readability's text). */
  release(): Promise<void>;
  /** `{ loading: true }`: every worker held in its loading, and every one started later, finishes loading. */
  releaseLoading(): Promise<void>;
  /** `{ loading: true }`: resolves once `n` workers have been seen loading, with their thread ids in that order. */
  loading(n?: number): Promise<number[]>;
  /** `{ loading: true }`: the thread ids of the workers still loading (beating) in a 400 ms window after a 200 ms grace. */
  loadingNow(): Promise<number[]>;
  /** Beats of `tag` (with ":article" or ":whole", or "loading:<threadId>"), or of every tag, so far. */
  count(tag?: string): number;
  /** What the parent posted to the worker of `threadId` so far (its posts are recorded while the seam is installed). */
  posted(threadId: number): unknown[];
  /** Resolves at the first beat of `tag`. */
  beating(tag: string): Promise<void>;
  /** Beats of `tag` (or of all) in a 400 ms window after a 200 ms grace: about 40 per worker still running. */
  quietAfter(tag?: string): Promise<number>;
  /** Puts the real worker back, closes the channel and removes the seam's folder (which also ends any loading). */
  dispose(): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Installs a held seam worker as the page-text worker (the resolver's test seam, R47). */
export async function holdPageTextWorkers(o: { loading?: boolean } = {}): Promise<HeldPageTextWorker> {
  const dir = await mkdtemp(join(tmpdir(), "ao-page-text-held-"));
  const flag = join(dir, "released");
  const loadedFlag = join(dir, "loaded");
  const name = `ao-page-text-held-${Math.random().toString(36).slice(2)}`;
  const file = join(dir, "worker.mjs");
  const loading = o.loading
    ? `const pause = new Int32Array(new SharedArrayBuffer(4));
while (!existsSync(${JSON.stringify(loadedFlag)}) && existsSync(${JSON.stringify(dir)})) {
  beats.postMessage("loading:" + threadId);
  Atomics.wait(pause, 0, 0, 10);
}
parentPort.postMessage({ loaded: true });
`
    : `parentPort.postMessage({ loaded: true });
`;
  const method = o.loading ? `m.mode === "whole" ? "whole-page" : "readability"` : `"readability"`;
  await writeFile(
    file,
    `import { existsSync } from "node:fs";
import { BroadcastChannel, parentPort, threadId } from "node:worker_threads";
const beats = new BroadcastChannel(${JSON.stringify(name)});
${loading}parentPort.once("message", (m) => {
  const tag = (/Tag(\\w+)/.exec(String(m.html)) ?? [])[1] ?? "none";
  setInterval(() => {
    beats.postMessage(tag + ":" + m.mode);
    if (existsSync(${JSON.stringify(flag)})) parentPort.postMessage({ ok: true, text: "Heldtextqh " + tag + " " + "pad ".repeat(150), method: ${method} });
  }, 10);
});
`,
  );
  const url = pathToFileURL(file);
  useResolverForTests({ ...sourceResolver(), pageTextWorkerUrl: () => url });
  // What is posted to each worker, kept by the worker object; each worker's thread id, noted while it lives (at its first
  // listener, which page-text.ts adds as it starts it, or at its first post).
  const posts = new Map<Worker, unknown[]>();
  const ids = new Map<Worker, number>();
  const note = (w: Worker) => {
    if (!ids.has(w) && w.threadId >= 0) ids.set(w, w.threadId);
  };
  const proto = Worker.prototype as unknown as Record<"on" | "postMessage", (...a: unknown[]) => unknown>;
  const own = { on: Object.hasOwn(proto, "on"), postMessage: Object.hasOwn(proto, "postMessage") };
  const orig = { on: proto.on, postMessage: proto.postMessage };
  proto.on = function (this: Worker, ...a: unknown[]) {
    note(this);
    return orig.on.apply(this, a);
  };
  proto.postMessage = function (this: Worker, ...a: unknown[]) {
    note(this);
    posts.set(this, [...(posts.get(this) ?? []), a[0]]);
    return orig.postMessage.apply(this, a);
  };
  const chan = new BroadcastChannel(name);
  const counts = new Map<string, number>();
  const firsts = new Map<string, Array<() => void>>();
  const loaders: number[] = [];
  const loadersWaiting: Array<() => void> = [];
  chan.onmessage = (e: unknown) => {
    const tag = String((e as { data: unknown }).data);
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
    for (const f of firsts.get(tag)?.splice(0) ?? []) f();
    const loader = /^loading:(\d+)$/.exec(tag);
    if (loader && !loaders.includes(Number(loader[1]))) {
      loaders.push(Number(loader[1]));
      for (const f of loadersWaiting.splice(0)) f();
    }
  };
  const count = (tag?: string) => (tag ? (counts.get(tag) ?? 0) : [...counts.values()].reduce((a, b) => a + b, 0));
  return {
    release: () => writeFile(flag, "1"),
    releaseLoading: () => writeFile(loadedFlag, "1"),
    async loading(n = 1) {
      while (loaders.length < n) await new Promise<void>((r) => loadersWaiting.push(r));
      return loaders.slice(0, n);
    },
    async loadingNow() {
      await sleep(200);
      const c0 = new Map(loaders.map((id) => [id, count(`loading:${id}`)]));
      await sleep(400);
      return loaders.filter((id) => count(`loading:${id}`) > (c0.get(id) ?? 0));
    },
    count,
    posted: (threadId) => [...ids].filter(([, id]) => id === threadId).flatMap(([w]) => posts.get(w) ?? []),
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
      for (const k of ["on", "postMessage"] as const) {
        if (own[k]) proto[k] = orig[k];
        else delete (proto as Partial<typeof proto>)[k];
      }
      chan.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
