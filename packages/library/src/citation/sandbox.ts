/**
 * Imported styles run in a separate process with one heap-limited inner worker (R88, R89,
 * FR-928). The service's own V8 flags no longer override the worker's old-space limit. Each
 * worker has its own allowance, in addition to the hosts, their buffers and the service.
 *
 * One warm place per XML and heap, prepared once per language. A call owns its place across
 * startup and rendering. Failure settles the caller immediately, but the child occupies the
 * place through exit and pipe cleanup. Idle reuse ends after at most a minute from spawn,
 * even if another language keeps the style busy (FR-960).
 */
import { createHash } from "node:crypto";
import type { CitationFormat, CslItem } from "@ao/core";
import { HelperError, helpersStopped, startHelper, type Helper } from "../helper-process.js";
import { ResourceMissingError } from "../resources.js";
import { reserveInput, type HelperBudget, type ReservedInput } from "./sandbox-input.js";

export interface SandboxConfig {
  maxWorkers: number;
  renderTimeoutMs: number;
  startTimeoutMs: number;
  idleMs: number;
  maxHeapMb: number;
}

const DEFAULTS: SandboxConfig = { maxWorkers: 2, renderTimeoutMs: 5000, startTimeoutMs: 10_000, idleMs: 60_000, maxHeapMb: 512 };
export const SANDBOX_TIMEOUT_MS = DEFAULTS.renderTimeoutMs;
export const SANDBOX_MAX_HEAP_MB = DEFAULTS.maxHeapMb;
const MAX_REUSE_MS = 60_000;
const MAX_REUSE_ITEMS = 10_000;
const SANDBOX_MIN_HEAP_MB = 16;

export class SandboxError extends Error {
  constructor(
    message: string,
    readonly reason: "timeout" | "resources" | "error",
  ) {
    super(message);
    this.name = "SandboxError";
  }
}

export interface SandboxRequest {
  /** The independent style's XML. */
  styleXml: string;
  /** Locale XML by tag (the requested one and en-US). */
  locales: Record<string, string>;
  lang: string;
  format: CitationFormat;
  /** "probe": a citation and the bibliography, one per line (an import check). */
  kind: "citation" | "bibliography" | "probe";
  items: CslItem[];
  /** For citations: citeproc's cite items (citeprocCitationItems). */
  cites?: Array<{ id: string; locator?: string; label?: string }>;
}

interface Call {
  key: string;
  langKey: string;
  heap: number;
  input: ReservedInput;
  consumer?: HelperBudget;
  timeoutMs?: number;
  resolve: (out: string) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
}

interface Slot {
  key: string;
  localesByLang: Map<string, string>;
  helper?: Helper;
  call?: Call;
  retiring: boolean;
  expires: number;
  idle?: NodeJS.Timeout;
  idleUntil?: number;
  retained?: ReservedInput;
}

// UTF-8 would give distinct lone surrogates the same key. Keep only fixed-size keys in the
// language map and feed the hash in pieces even for direct calls with large styles or tags.
function keyOf(text: string): string {
  const hash = createHash("sha256");
  for (let i = 0; i < text.length; i += 32768) hash.update(text.slice(i, i + 32768), "utf16le");
  return hash.digest("hex");
}

function stopped(reason: "error" | "resources" = "resources"): SandboxError {
  return new SandboxError("The citation style renderer stopped.", reason);
}

function failure(error: unknown): Error {
  if (error instanceof ResourceMissingError) return error;
  if (error instanceof HelperError) {
    if (error.memory) return new SandboxError("The citation style needed too much memory to render.", "resources");
    return stopped(error.reason);
  }
  return stopped();
}

function stopChild(child: Helper): void {
  child.ref();
  try {
    child.kill();
  } catch {
    // Only exited proves completion, even when the kill itself failed.
  }
}

class SandboxPool {
  config = { ...DEFAULTS };
  private readonly slots = new Set<Slot>();
  private readonly queue: Call[] = [];
  private closing?: Promise<void>;
  private dispatching = false;
  spawned = 0;
  peakWorkers = 0;
  live = 0;

  run(req: SandboxRequest, opts: { timeoutMs?: number; maxHeapMb?: number }, consumer?: HelperBudget): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.closing || helpersStopped()) return reject(stopped());
      let input: ReservedInput | undefined;
      try {
        const heap = Math.max(SANDBOX_MIN_HEAP_MB, opts.maxHeapMb ?? this.config.maxHeapMb);
        const timeoutMs = opts.timeoutMs;
        input = reserveInput(req, consumer);
        const key = `${keyOf(input.styleXml)}|${heap}`;
        const langKey = keyOf(input.lang);
        if (this.closing || helpersStopped()) throw stopped();
        this.queue.push({ key, langKey, heap, input, timeoutMs, consumer, resolve, reject });
      } catch {
        input?.release();
        return reject(stopped());
      }
      this.dispatch();
    });
  }

  // Reserve synchronously in queue order. A blocked key doesn't block an unrelated style.
  // Count distinct cold keys needing space, so a single waiter retires at most one idle child.
  dispatch(): void {
    if (this.dispatching || this.closing || helpersStopped()) return;
    this.dispatching = true;
    try {
      const limit = this.config.maxWorkers;
      let retiring = 0;
      for (const slot of this.slots) {
        if (!slot.call && (slot.helper?.dead || performance.now() >= (slot.idleUntil ?? slot.expires) || this.slots.size - retiring > limit)) this.retire(slot);
        if (slot.retiring) retiring++;
      }
      const cold = new Set<string>();
      for (let i = 0; i < this.queue.length && !this.closing && !helpersStopped();) {
        const call = this.queue[i]!;
        const slots = [...this.slots];
        const match = slots.find((slot) => slot.key === call.key);
        if (match) {
          if (match.call || match.retiring || this.slots.size > limit) {
            i++;
            continue;
          }
          // A prepared engine keeps its locale lookup (including fallback data).
          // Leave the caller queued through retirement, then prepare on a fresh child.
          const prepared = match.localesByLang.get(call.langKey);
          if (match.helper?.dead || performance.now() >= (match.idleUntil ?? match.expires) ||
              (prepared !== undefined && prepared !== call.input.localeKey)) {
            this.retire(match);
            retiring++;
            i++;
            continue;
          }
        } else if (this.slots.size >= limit) {
          cold.add(call.key);
          if (this.slots.size - retiring + cold.size > limit) {
            const idle = slots.find((slot) => !slot.call && !slot.retiring);
            if (idle) {
              this.retire(idle);
              retiring++;
            }
          }
          i++;
          continue;
        }
        this.queue.splice(i, 1);
        const slot: Slot = match ?? { key: call.key, localesByLang: new Map(), retiring: false, expires: 0 };
        this.slots.add(slot);
        clearTimeout(slot.idle);
        slot.call = call;
        void this.execute(slot, call);
      }
    } finally {
      this.dispatching = false;
    }
  }

  private async execute(slot: Slot, call: Call): Promise<void> {
    const { input, langKey } = call;
    let loading = !slot.localesByLang.has(langKey);
    let deadline: number;
    const timeout = () => new SandboxError(loading ? "The citation style took too long to load." : "The citation style took too long to render.", "timeout");
    const tick = () => {
      if (slot.call !== call) return;
      const left = deadline - performance.now();
      if (left > 0) call.timer = setTimeout(tick, Math.ceil(left));
      else this.fail(slot, call, timeout());
    };
    const arm = (ms: number) => {
      clearTimeout(call.timer);
      deadline = performance.now() + (Number.isFinite(ms) ? ms : 1);
      call.timer = setTimeout(tick, ms);
    };
    // The call identity is revoked synchronously on shutdown, also during launch. Check
    // again before the transport sends (possibly after waiting for hello or a pipe drain).
    const allowed = () => slot.call === call && !helpersStopped() && performance.now() < deadline;
    const check = () => {
      if (!allowed()) throw stopped();
    };
    const renderBudget = () => call.timeoutMs ?? this.config.renderTimeoutMs;
    arm(loading ? this.config.startTimeoutMs : renderBudget());
    try {
      slot.helper?.ref();
      input.activate();
      check();
      if (!slot.helper) {
        slot.expires = performance.now() + MAX_REUSE_MS;
        const child = slot.helper = startHelper(call.heap);
        if (child.pid !== undefined) {
          this.spawned++;
          this.peakWorkers = Math.max(this.peakWorkers, ++this.live);
        }
        void child.exited.then(() => this.reap(slot));
        if (slot.retiring) return stopChild(child);
        check();
        const ready = await child.request("style", input.style, allowed);
        check();
        if (ready.op !== "ready") throw stopped();
      }
      if (loading) {
        const prepared = await slot.helper.request("prepare", input.prepare, allowed);
        check();
        if (prepared.op === "refused") return this.fail(slot, call, stopped("error"));
        if (prepared.op !== "prepared") throw stopped();
        slot.localesByLang.set(langKey, input.localeKey);
        loading = false;
        arm(renderBudget());
      }
      check();
      const result = await slot.helper.request("render", input.render, allowed, input.reserveReply);
      check();
      if (result.op === "refused") return this.fail(slot, call, stopped("error"));
      if (result.op !== "out" || typeof result.body !== "string") throw stopped();
      if (call.consumer) input.transferReply(call.consumer, result.body.length);
      const itemCount = input.itemCount;
      clearTimeout(call.timer);
      slot.call = undefined;
      input.release();
      call.resolve(result.body);
      this.idle(slot, itemCount);
    } catch (error) {
      if (slot.call === call) this.fail(slot, call, performance.now() >= deadline! ? timeout() : failure(error));
    } finally {
      if (!slot.helper) this.reap(slot); // no child was created
    }
  }

  private idle(slot: Slot, itemCount: number): void {
    const now = performance.now();
    slot.idleUntil = Math.min(now + this.config.idleMs, slot.expires);
    const left = slot.idleUntil - now;
    // Clearing a large citeproc registry can consume the next render's entire deadline (FR-965).
    if (itemCount > MAX_REUSE_ITEMS || left <= 0 || slot.helper!.dead) {
      this.retire(slot);
    } else {
      slot.idle = setTimeout(() => this.retire(slot), Math.ceil(left));
      slot.idle.unref();
      slot.helper!.unref();
    }
    this.dispatch();
  }

  private fail(slot: Slot, call: Call, error: Error): void {
    clearTimeout(call.timer);
    slot.call = undefined;
    call.reject(error);
    if (this.slots.has(slot)) slot.retained = call.input;
    else call.input.release();
    this.retire(slot);
  }

  private retire(slot: Slot): void {
    if (slot.retiring) return;
    slot.retiring = true;
    clearTimeout(slot.idle);
    if (slot.helper) stopChild(slot.helper);
  }

  private reap(slot: Slot): void {
    clearTimeout(slot.idle);
    if (slot.helper?.pid !== undefined) this.live--;
    slot.retained?.release();
    this.slots.delete(slot);
    this.dispatch();
  }

  shutdown(): Promise<void> {
    if (this.closing) return this.closing;
    const all = [...this.slots];
    // A resolver can call shutdown synchronously before startHelper returns its handle.
    // Cancel admission and ownership now, collect those handles on the next microtask.
    this.closing = Promise.resolve().then(async () => {
      await Promise.all(all.map((slot) => slot.helper?.exited));
      this.closing = undefined;
    });
    for (const call of this.queue.splice(0)) {
      call.input.release();
      call.reject(stopped());
    }
    for (const slot of all) {
      if (slot.call) this.fail(slot, slot.call, stopped());
      else this.retire(slot);
    }
    return this.closing;
  }
}

const pool = new SandboxPool();

/** Renders `req` in the pool. `timeoutMs` overrides the render timeout, `maxHeapMb` the heap cap. */
export function renderInSandbox(req: SandboxRequest, opts: { timeoutMs?: number; maxHeapMb?: number } = {}): Promise<string> {
  return pool.run(req, opts);
}

/** Internal: transfer the reply's memory charge to the downstream consumer on success. */
export function renderForConsumer(req: SandboxRequest, consumer: HelperBudget): Promise<string> {
  return pool.run(req, {}, consumer);
}

/** Sets the pool's limits (anything left out: the defaults). For tests and the app's settings. */
export function configureSandbox(config: Partial<SandboxConfig>): void {
  pool.config = { ...DEFAULTS, ...config };
  pool.dispatch();
}

/** Children started so far, the most alive at once, and those alive now (including retirement). */
export function sandboxStats(): { spawned: number; peakWorkers: number; live: number } {
  return { spawned: pool.spawned, peakWorkers: pool.peakWorkers, live: pool.live };
}

/** Interrupts the current calls and waits for every child to finish before reopening the pool. */
export function shutdownSandbox(): Promise<void> {
  return pool.shutdown();
}
