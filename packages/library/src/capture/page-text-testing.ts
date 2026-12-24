/**
 * Test-only helpers for a saved page's text (Ruling R847; not exported from the package). The text is made in a process
 * of its own (FR-928), whose worker can reach neither this process nor a file to write to, so what happened is known from
 * this side: `watchPageText` keeps what was sent to each process, by its PID, and tells whether that process still lives.
 *
 * `holdPageTextWorkers` puts a seam worker in place of the real one that is HELD: it reports loaded at once (as the real
 * worker does after its imports) and answers only once `release()` was called (a flag file). With `{ loading: true }`
 * each worker is also held in its LOADING, as the real worker is while its modules load, until `releaseLoading()`.
 */
import { realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { helperSeams } from "../helper-process.js";
import { sourceResolver, useResolverForTests } from "../resources.js";

/** What one page text process was sent: its requests in order, the page's named as "<tag>:<mode>". */
export interface PageTextProcess {
  readonly pid: number;
  readonly sent: readonly string[];
}

export interface PageTextWatch {
  /** Resolves once `n` processes have been told to load, with the first `n` of them. */
  loading(n?: number): Promise<PageTextProcess[]>;
  /** Pages sent so far: of `tag` (as "<tag>:article", ":whole" or ":social"), or all. A page's tag is `Tag<word>` in it. */
  count(tag?: string): number;
  /** Resolves once a page of `tag` has been sent. */
  given(tag: string): Promise<void>;
  /** The processes, or those that were sent a page of `tag`, that still live. */
  living(tag?: string): PageTextProcess[];
  /** Resolves once none of them lives. Throws after 10 s. */
  ended(tag?: string): Promise<void>;
  /** Ends the watch. */
  stop(): void;
}

export interface HeldPageTextWorker extends PageTextWatch {
  /** Every held worker, and every one started later, answers "Heldtextqh <tag> pad pad …" (Readability's text). */
  release(): Promise<void>;
  /** `{ loading: true }`: every worker held in its loading, and every one started later, finishes loading. */
  releaseLoading(): Promise<void>;
  /** Puts the real worker back, ends the watch and removes the seam's folder (which also ends any loading). */
  dispose(): Promise<void>;
}

const lives = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Watches every page text process from now on, through the supervisor's own seam. */
export function watchPageText(): PageTextWatch {
  const seen = new Map<number, { pid: number; sent: string[] }>();
  const pages: string[] = [];
  let changed: Array<() => void> = [];
  const before = helperSeams.beforeSend;
  const watch: typeof before = (op, pid, body) => {
    const page = op === "article" || op === "whole" || op === "social";
    if (page || op === "start" || op === "post") {
      let what = op;
      if (page) {
        const html = Buffer.concat([...body!.chunks()]).toString(body!.encoding === "u16" ? "utf16le" : "latin1");
        pages.push(what = `${/Tag(\w+)/.exec(html)?.[1] ?? "none"}:${op}`);
      }
      const known = seen.get(pid);
      // A system may use a PID again.
      if (known && op !== "start") known.sent.push(what);
      else seen.set(pid, { pid, sent: [what] });
      const due = changed;
      changed = [];
      for (const f of due) f();
    }
    return before?.(op, pid, body);
  };
  helperSeams.beforeSend = watch;
  const next = () => new Promise<void>((r) => changed.push(r));
  const living = (tag?: string) => [...seen.values()].filter((p) => (tag === undefined || p.sent.includes(tag)) && lives(p.pid));
  return {
    async loading(n = 1) {
      while (seen.size < n) await next();
      return [...seen.values()].slice(0, n);
    },
    count: (tag) => (tag === undefined ? pages.length : pages.filter((p) => p === tag).length),
    async given(tag) {
      while (!pages.includes(tag)) await next();
    },
    living,
    async ended(tag) {
      for (const end = Date.now() + 10_000; living(tag).length; await new Promise((r) => setTimeout(r, 5))) {
        if (Date.now() > end) throw new Error("a page text process still lives");
      }
    },
    stop() {
      if (helperSeams.beforeSend === watch) helperSeams.beforeSend = before;
    },
  };
}

/** Makes `file` the page text worker (the resolver's test seam, R47), with its folder readable in the process. */
export function usePageTextWorkerForTests(file: string): void {
  const real = realpathSync(file);
  const source = sourceResolver();
  useResolverForTests({
    ...source,
    pageTextWorkerUrl: () => pathToFileURL(real),
    helperReadRoots: (kind) => [...source.helperReadRoots(kind), ...(kind === "page" ? [dirname(real)] : [])],
  });
}

/** Installs a held seam worker as the page text worker. */
export async function holdPageTextWorkers(o: { loading?: boolean } = {}): Promise<HeldPageTextWorker> {
  const dir = await mkdtemp(join(tmpdir(), "ao-page-text-held-"));
  const file = join(dir, "worker.mjs");
  // The files as the process may read them: beside its script, whose real folder it is given.
  await writeFile(
    file,
    `import { existsSync } from "node:fs";
import { parentPort } from "node:worker_threads";
import { fileURLToPath } from "node:url";
const there = (name) => existsSync(fileURLToPath(new URL(name, import.meta.url)));
const pause = new Int32Array(new SharedArrayBuffer(4));
${o.loading ? `while (!there("loaded") && there("worker.mjs")) Atomics.wait(pause, 0, 0, 10);\n` : ""}parentPort.once("message", (m) => {
  const tag = (/Tag(\\w+)/.exec(m.html) ?? [])[1] ?? "none";
  const method = m.mode === "whole" ? "whole-page" : "readability";
  const timer = setInterval(() => {
    if (!there("released")) return;
    clearInterval(timer);
    parentPort.postMessage({ ok: true, text: "Heldtextqh " + tag + " " + "pad ".repeat(150), method });
  }, 10);
});
parentPort.postMessage({ loaded: true });
`,
  );
  usePageTextWorkerForTests(file);
  const watch = watchPageText();
  return {
    ...watch,
    release: () => writeFile(join(dir, "released"), "1"),
    releaseLoading: () => writeFile(join(dir, "loaded"), "1"),
    async dispose() {
      useResolverForTests(undefined);
      watch.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
