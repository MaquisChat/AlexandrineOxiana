import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HelperBudget } from "./sandbox-input.js";
import { ResourceMissingError } from "../resources.js";
import { SANDBOX_MAX_HEAP_MB, configureSandbox, renderForConsumer, renderInSandbox, sandboxStats, shutdownSandbox, type SandboxRequest } from "./sandbox.js";

type Op = "style" | "prepare" | "render";
type Reply = { op: string; body?: string };
const stopped = { name: "SandboxError", reason: "resources", message: "The citation style renderer stopped." };
const timeout = (phase: "load" | "render") => ({
  name: "SandboxError",
  reason: "timeout",
  message: `The citation style took too long to ${phase}.`,
});

// Keep control of each reply and of physical completion separately, including a failed kill.
const host = vi.hoisted(() => ({
  stopped: false,
  onStart: vi.fn<(heap: number) => void>(),
  onSend: vi.fn<(op: Op, pid: number, allowed: () => boolean) => Reply | Promise<Reply> | void>(),
  reserve: vi.fn<(consumer?: HelperBudget) => void>(),
  activate: vi.fn<() => void>(),
  transfer: vi.fn<(other: HelperBudget, units: number) => void>(),
  release: vi.fn<(key: string) => void>(),
  Failure: class extends Error {
    constructor(readonly reason: "error" | "resources", readonly memory = false) {
      super("untrusted text");
    }
  },
}));
vi.mock("../helper-process.js", () => ({
  startHelper: (heap: number) => {
    host.onStart(heap);
    return new Child();
  },
  HelperError: host.Failure,
  helpersStopped: () => host.stopped,
}));
vi.mock("./sandbox-input.js", () => ({
  reserveInput: ({ styleXml, lang, locales, items }: SandboxRequest, consumer?: HelperBudget) => {
    host.reserve(consumer);
    return {
      styleXml, lang, localeKey: JSON.stringify(locales), itemCount: items.length, style: {}, prepare: {}, render: {},
      activate: host.activate,
      transferReply: host.transfer,
      release: () => host.release(styleXml),
    };
  },
}));

const children: Child[] = [];
class Child {
  readonly pid = children.push(this);
  dead = false;
  referenced = true;
  autoExit = true;
  exit!: () => void;
  readonly exited = new Promise<void>((resolve) => {
    this.exit = () => {
      this.dead = true;
      resolve();
    };
  });
  ref() { this.referenced = true; }
  unref() { this.referenced = false; }
  readonly kill = vi.fn(() => {
    this.dead = true;
    if (this.autoExit) this.exit();
  });
  async request(op: Op, _body: unknown, allowed: () => boolean): Promise<Reply> {
    const reply = await host.onSend(op, this.pid, allowed);
    return reply ?? (op === "render" ? { op: "out", body: String(this.pid) } : { op: op === "style" ? "ready" : "prepared" });
  }
}

function run(styleXml = "A", lang = "en", opts: { maxHeapMb?: number; timeoutMs?: number } = {}) {
  return renderInSandbox({ styleXml, lang, locales: {}, format: "text", kind: "bibliography", items: [] }, opts)
    .catch((e: unknown) => e);
}

function hold(phase: Op, pid = 1) {
  let answer!: (reply: Reply) => void;
  const pending = new Promise<Reply>((resolve) => { answer = resolve; });
  host.onSend.mockImplementation((op, child) => op === phase && child === pid ? pending : undefined);
  return answer;
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  host.stopped = false;
  for (const child of children) child.kill.mockImplementation(() => child.exit());
  const done = shutdownSandbox();
  for (const child of children) child.exit();
  await done;
  children.length = 0;
  vi.resetAllMocks();
  vi.useRealTimers();
  configureSandbox({});
});

it("keeps the default, configured and per-call heap limits distinct, with the startup floor", async () => {
  expect(SANDBOX_MAX_HEAP_MB).toBe(512);
  expect(await run()).toBe("1");
  configureSandbox({ maxHeapMb: 128, maxWorkers: 3 });
  expect(await run()).toBe("2");
  expect(await run("A", "en", { maxHeapMb: 1 })).toBe("3");
  expect(await run("A", "en", { maxHeapMb: 512 })).toBe("1");
  expect(host.onStart.mock.calls).toEqual([[512], [128], [16]]);
  expect(sandboxStats().live).toBe(3);
});

it("preserves distinct XML and language keys even for lone surrogates", async () => {
  expect(await run("\ud800", "\ud800")).toBe("1");
  expect(await run("\ud800", "\ud801")).toBe("1");
  expect(await run("\ud801", "\ud800")).toBe("2");
  expect(host.onSend.mock.calls.filter(([op]) => op === "prepare")).toHaveLength(3);
});

it("finishes the admitted render and waits for exit before timing a replacement locale's preparation", async () => {
  configureSandbox({ startTimeoutMs: 70, renderTimeoutMs: 5 });
  const render = (en: string) => renderInSandbox({
    styleXml: "A", lang: "en", locales: { en }, format: "text", kind: "bibliography", items: [],
  }).catch((e: unknown) => e);
  const answer = hold("render");
  const first = render("one");
  await flush();
  const old = children[0]!;
  old.autoExit = false;
  const next = render("two");
  expect(old.kill).not.toHaveBeenCalled();
  answer({ op: "out", body: "One" });
  expect(await first).toBe("One");
  expect(old.kill).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(100);
  expect(children).toHaveLength(1);
  expect(host.activate).toHaveBeenCalledTimes(1);
  hold("prepare", 2);
  old.exit();
  await flush();
  expect(host.onSend.mock.calls.map(([op, pid]) => [op, pid])).toEqual([
    ["style", 1], ["prepare", 1], ["render", 1], ["style", 2], ["prepare", 2],
  ]);
  await vi.advanceTimersByTimeAsync(69);
  expect(children[1]!.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await next).toMatchObject(timeout("load"));
  expect(host.release).toHaveBeenCalledTimes(2);
});

it("keeps both places counted during eviction and runs the oldest eligible waiter first", async () => {
  const answer = hold("render");
  const a = run();
  const same = run();
  const b = run("B");
  await flush();
  expect(await b).toBe("2");
  const idle = children[1]!;
  expect(idle.referenced).toBe(false);
  idle.autoExit = false;
  const c = run("C");
  const d = run("D");
  await flush();
  expect(idle.referenced).toBe(true);
  expect(idle.kill).toHaveBeenCalledTimes(1);
  expect(sandboxStats().live).toBe(2);
  expect(children).toHaveLength(2);
  idle.exit();
  expect(await c).toBe("3");
  expect(await d).toBe("4");
  answer({ op: "out", body: "" });
  expect(await a).toBe("");
  expect(await same).toBe("");
  expect(host.onSend.mock.calls.filter(([op, pid]) => op === "style" && pid === 1)).toHaveLength(1);
});

it("excludes the queue wait and holds admission and the input charge through a failed kill", async () => {
  configureSandbox({ maxWorkers: 1, startTimeoutMs: 7, renderTimeoutMs: 5 });
  const answer = hold("render");
  const a = run("A", "en", { timeoutMs: 25 });
  const b = run("B");
  await flush();
  const child = children[0]!;
  child.kill.mockImplementation(() => { throw new Error("not killed"); });
  await vi.advanceTimersByTimeAsync(25);
  expect(await a).toMatchObject(timeout("render"));
  answer({ op: "out", body: "late" });
  await flush();
  expect(host.release).not.toHaveBeenCalled();
  expect(host.activate).toHaveBeenCalledTimes(1);
  expect(sandboxStats().live).toBe(1);
  expect(children).toHaveLength(1);
  child.exit();
  expect(await b).toBe("2");
  expect(host.release.mock.calls).toEqual([["A"], ["B"]]);
});

it.each(["style", "prepare", "render"] as const)("rejects every old caller at shutdown during %s and waits for real exit", async (phase) => {
  configureSandbox({ maxWorkers: 1 });
  const answer = hold(phase);
  const work = [run(), run(), run("B")];
  await flush();
  const child = children[0]!;
  child.autoExit = false;
  const closing = shutdownSandbox();
  let finished = false;
  const again = shutdownSandbox().then(() => { finished = true; });
  const rejected = await Promise.all([...work, run("C")]);
  for (const error of rejected) expect(error).toMatchObject(stopped);
  expect(host.release).toHaveBeenCalledTimes(2); // queued only
  answer(phase === "render" ? { op: "out", body: "late" } : { op: phase === "prepare" ? "prepared" : "ready" });
  await flush();
  expect(finished).toBe(false);
  expect(host.onSend.mock.calls.at(-1)?.[0]).toBe(phase);
  expect(children).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
  child.exit();
  await Promise.all([closing, again]);
  expect(host.release).toHaveBeenCalledTimes(3);
  expect(sandboxStats().live).toBe(0);
  expect(await run()).toBe("2");
});

it("covers a shutdown re-entering start before the helper handle is returned", async () => {
  let closing: Promise<void> | undefined;
  host.onStart.mockImplementationOnce(() => { closing = shutdownSandbox(); });
  expect(await run()).toMatchObject(stopped);
  await closing;
  expect(host.onSend).not.toHaveBeenCalled();
  expect(children[0]!.kill).toHaveBeenCalled();
  expect(sandboxStats().live).toBe(0);
  expect(host.release).toHaveBeenCalledTimes(1);
});

it("checks a shared cold deadline before each send and before accepting the reply", async () => {
  configureSandbox({ startTimeoutMs: 100 });
  const now = vi.spyOn(performance, "now");
  let clock = 0;
  now.mockImplementation(() => clock);
  try {
    host.onStart.mockImplementationOnce(() => { clock += 50; });
    host.onSend.mockImplementation((op, _pid, allowed) => {
      clock += 25;
      if (op === "prepare") expect(allowed()).toBe(false);
    });
    expect(await run()).toMatchObject(timeout("load"));
    expect(host.onSend.mock.calls.map(([op]) => op)).toEqual(["style", "prepare"]);
    host.onSend.mockImplementation((op) => { if (op === "render") clock += 5_000; });
    expect(await run()).toMatchObject(timeout("render"));
  } finally {
    now.mockRestore();
  }
});

it("lets the admitted request finish across age expiry and retires before a queued same-style call", async () => {
  expect(await run()).toBe("1");
  await vi.advanceTimersByTimeAsync(59_999);
  const answer = hold("prepare");
  const a = run("A", "fr");
  const b = run();
  await vi.advanceTimersByTimeAsync(2);
  expect(children[0]!.referenced).toBe(true);
  expect(children[0]!.kill).not.toHaveBeenCalled();
  answer({ op: "prepared" });
  expect(await a).toBe("1");
  expect(await b).toBe("2");
  expect(children[0]!.kill).toHaveBeenCalledTimes(1);
});

it("keeps the earlier of the idle and absolute expiry times even after reuse", async () => {
  configureSandbox({ idleMs: 45_000 });
  expect(await run()).toBe("1");
  await vi.advanceTimersByTimeAsync(40_000);
  expect(await run()).toBe("1");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(children[0]!.kill).toHaveBeenCalledTimes(1);
  expect(await run()).toBe("2");
  await vi.advanceTimersByTimeAsync(45_000);
  expect(sandboxStats().live).toBe(0);
});

it("never revives an unexpectedly dying idle child or admits a call during service exit", async () => {
  expect(await run()).toBe("1");
  children[0]!.dead = true;
  expect(await run()).toBe("2");
  host.stopped = true;
  expect(await run()).toMatchObject(stopped);
  await shutdownSandbox();
  expect(await run()).toMatchObject(stopped);
  expect(children).toHaveLength(2);
});

it("maps launch and reservation failures to fixed words and preserves missing resources", async () => {
  host.activate.mockImplementationOnce(() => { throw new Error("untrusted text"); });
  expect(await run()).toMatchObject(stopped);
  expect(host.onStart).not.toHaveBeenCalled();
  const missing = new ResourceMissingError("the citation style sandbox");
  host.onStart.mockImplementationOnce(() => { throw missing; });
  expect(await run()).toBe(missing);
  host.onStart.mockImplementationOnce(() => { throw new Error("untrusted text"); });
  expect(await run()).toMatchObject(stopped);
  expect(sandboxStats().live).toBe(0);
  expect(host.release).toHaveBeenCalledTimes(3);
  expect(await run()).toBe("1");
});

it.each([
  ["inner error", new host.Failure("error"), { ...stopped, reason: "error" }],
  ["host fault", new host.Failure("resources"), stopped],
  ["memory end", new host.Failure("resources", true), { ...stopped, message: "The citation style needed too much memory to render." }],
  ["write throw", new Error("untrusted text"), stopped],
  ["refusal", { op: "refused" }, { ...stopped, reason: "error" }],
  ["absent output", { op: "out" }, stopped],
] as const)("discards a helper after %s and exposes no exception text", async (_name, failure, expected) => {
  host.onSend.mockImplementation((op) => {
    if (op !== "render") return;
    if (failure instanceof Error) throw failure;
    return failure;
  });
  expect(await run()).toMatchObject(expected);
  host.onSend.mockReset();
  expect(await run()).toBe("2");
  expect(host.release).toHaveBeenCalledTimes(2);
});


it("moves the result charge to the consumer before releasing the input", async () => {
  const consumer = {} as HelperBudget;
  const request: SandboxRequest = { styleXml: "A", lang: "fr", locales: {}, format: "text", kind: "bibliography", items: [] };
  host.onSend.mockImplementation((op) => op === "render" ? { op: "out", body: "notes 😀" } : undefined);
  await expect(renderForConsumer(request, consumer)).resolves.toBe("notes 😀");
  expect(host.reserve).toHaveBeenCalledExactlyOnceWith(consumer);
  expect(host.transfer).toHaveBeenCalledExactlyOnceWith(consumer, 8);
  expect(host.transfer.mock.invocationCallOrder[0]).toBeLessThan(host.release.mock.invocationCallOrder[0]!);
  host.onSend.mockImplementation((op) => op === "render" ? { op: "refused" } : undefined);
  await expect(renderForConsumer(request, consumer)).rejects.toMatchObject({ reason: "error" });
  expect(host.transfer).toHaveBeenCalledTimes(1);
});

it("checks the configured idle cutoff on acquisition even if the timer has not run", async () => {
  configureSandbox({ idleMs: 50 });
  const now = vi.spyOn(performance, "now").mockReturnValue(10);
  try {
    expect(await run()).toBe("1");
    now.mockReturnValue(60);
    expect(await run()).toBe("2");
  } finally {
    now.mockRestore();
  }
});
