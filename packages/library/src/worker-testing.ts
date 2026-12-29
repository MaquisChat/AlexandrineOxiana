/**
 * Test-only (not exported from the package): an in-process stand-in for the Python media worker's
 * HTTP API (Task 15), shared by the worker client, capture and import suites. `onSubmit` plays each
 * submitted job (e.g. writes its output file) and returns the job's final state.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export const STUB_TOKEN = "stub-token-0123456789";

export interface StubJob {
  id: string;
  body: { type: string; input: string; output: string; params: Record<string, unknown> };
  polls: number;
  final: Record<string, unknown>;
  /** A cancel was asked before the stand-in had answered the job's end (a cancel of the work). */
  cancelled: boolean;
  /** FR-863: cancels that came after the stand-in had answered the job's end: the engine's "I have it". */
  acks: number;
}

export interface StubWorker {
  baseUrl: string;
  token: string;
  jobs: Map<string, StubJob>;
  requests: string[];
  close(): Promise<void>;
}

export async function stubWorker(
  onSubmit: (job: StubJob) => Promise<Record<string, unknown>> | Record<string, unknown>,
  opts: { pollsUntilDone?: number; failPolls?: number; token?: string; closers?: Array<() => Promise<void> | void> } = {},
): Promise<StubWorker> {
  const token = opts.token ?? STUB_TOKEN;
  const jobs = new Map<string, StubJob>();
  let failPolls = opts.failPolls ?? 0;
  const requests: string[] = [];
  /** The jobs whose end this stand-in has answered. */
  const ended = new Set<string>();
  let n = 0;
  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    requests.push(`${req.method} ${req.url}`);
    if (req.method === "GET" && failPolls > 0) {
      failPolls--;
      req.socket.destroy(); // the connection drops: the client sees a network error
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: { code: "UNAUTHORIZED", message: "no" } });
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
    if (req.method === "POST" && req.url === "/jobs") {
      const job: StubJob = { id: `j${++n}`, body, polls: 0, final: {}, cancelled: false, acks: 0 };
      try {
        job.final = await onSubmit(job);
      } catch (err) {
        job.final = { status: "failed", error: { code: "STUB_ASSERTION", message: String(err) } };
      }
      jobs.set(job.id, job);
      return send(202, { id: job.id });
    }
    const m = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(req.url ?? "");
    const job = m ? jobs.get(m[1]!) : undefined;
    if (!job) return send(404, { error: { code: "NOT_FOUND", message: "no" } });
    if (m![2]) {
      // FR-863: a cancel after the job's end was answered is the acknowledgement of that answer, counted apart.
      if (ended.has(job.id)) {
        job.acks++;
        return send(202, { id: job.id, type: job.body.type, status: "cancelled", progress: 1 });
      }
      job.cancelled = true;
      return send(202, { id: job.id, type: job.body.type, status: "running", progress: 0.5 });
    }
    job.polls++;
    if (job.cancelled) return send(200, { id: job.id, type: job.body.type, status: "cancelled", progress: 0.5 });
    if (job.polls < (opts.pollsUntilDone ?? 2)) return send(200, { id: job.id, type: job.body.type, status: "running", progress: 0.5 });
    ended.add(job.id);
    return send(200, { id: job.id, type: job.body.type, progress: 1, ...job.final });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  let closed = false;
  const close = () => {
    if (closed) return Promise.resolve();
    closed = true;
    return new Promise<void>((r) => server.close(() => r()));
  };
  opts.closers?.push(close);
  return { baseUrl: `http://127.0.0.1:${port}`, token, jobs, requests, close };
}

// ---------- FR-863: a stand-in that keeps and forgets its jobs as the real worker does ----------

export interface KeptJob {
  id: string;
  body: { type: string; input: string; output: string; params: Record<string, unknown> };
  /** As the real worker holds it; undefined once the worker has forgotten the job. */
  status: "running" | "done" | "failed" | "cancelled" | undefined;
  /** What the worker holds of the job's end (a result, or an error); undefined when it holds none. */
  result?: Record<string, unknown>;
  error?: Record<string, unknown>;
  /** The job's end as `onSubmit` gave it: what `finish` makes of the job unless a cancel was asked. */
  final: { status: "done" | "failed"; result?: Record<string, unknown>; error?: Record<string, unknown> };
  /** A cancel reached the worker (it was registered, answered or not). */
  cancelAsked: boolean;
  /** Cancel requests that arrived at all (dropped ones too). */
  cancelRequests: number;
  /** Cancels registered while the job ran. */
  cancels: number;
  /** Cancels registered after the job had ended: each dropped what the worker held of its end. */
  acks: number;
  /** GET requests that arrived. */
  polls: number;
  /** The states this stand-in answered with a whole body, in order. */
  answered: string[];
}

export interface KeepingOptions {
  /** "kept" (default): the worker as FR-863 made it. "forgetful": the worker before it (a finished job is forgotten at
   * the request that answers it; a cancel of a finished job returns it unchanged). */
  protocol?: "kept" | "forgetful";
  /** A job stays "running" until the test ends it (`finish`); otherwise it has ended before the first request. */
  hold?: boolean;
  /** The first so many answers that carry a job's end are cut half-way (half the body, then the connection is cut). */
  cutEnds?: number;
  /** The first answer that carries a job's end stops half-way and goes on only at `resume()`. */
  stallEnd?: boolean;
  /** The first so many cancel requests never reach the worker: the connection is cut, nothing is registered. */
  dropCancels?: number;
  /** The first so many cancel requests are neither registered nor answered (the connection stays open). */
  hangCancels?: number;
  /** A cancel of a job that had ended is never registered or answered (a worker that does not answer the acknowledgement). */
  hangAcks?: boolean;
  /** Each cancel is registered, then answered this many ms later; `cancelOutcomes` says whether the client waited. */
  cancelAnswerMs?: number;
  /** Called as a cancel request arrives, before it is looked at (a test ends the job there: a cancel that comes just too late). */
  onCancel?: (job: KeptJob) => void;
  /** While this says true, a question about a job is not answered: its connection is cut (a worker that has stopped answering). Cancels still arrive. */
  dropPolls?: () => boolean;
  token?: string;
  closers?: Array<() => Promise<void> | void>;
}

export interface KeepingWorker {
  baseUrl: string;
  token: string;
  jobs: KeptJob[];
  requests: string[];
  cancelOutcomes: Array<"answered" | "cut">;
  /** Ends a held job as the real worker does: "cancelled", without its result, when a cancel was asked meanwhile. */
  finish(job: KeptJob): void;
  /** Lets a stalled answer (`stallEnd`) go on. */
  resume(): void;
  /** Whether the worker still holds anything of the job's content (its result, or where it works and on what). */
  holds(job: KeptJob): boolean;
  close(): Promise<void>;
}

/**
 * FR-863: a stand-in for the media worker that keeps and forgets jobs as `ao_worker/jobs.py` does. A finished job
 * answers every request, result included, until one cancel reaches it; that cancel drops its result (a done job then
 * reads "cancelled", a failed one stays failed) and the next request for it is its last. A cancel asked while the job
 * runs ends it "cancelled", forgotten at the request that answers that. `onSubmit` plays the job and returns its end.
 */
export async function keepingWorker(
  onSubmit: (job: KeptJob) => Promise<KeptJob["final"]> | KeptJob["final"],
  opts: KeepingOptions = {},
): Promise<KeepingWorker> {
  const token = opts.token ?? STUB_TOKEN;
  const kept = (opts.protocol ?? "kept") === "kept";
  const jobs: KeptJob[] = [];
  const requests: string[] = [];
  const cancelOutcomes: Array<"answered" | "cut"> = [];
  const hanging: ServerResponse[] = [];
  let cutEnds = opts.cutEnds ?? 0;
  let stallEnd = opts.stallEnd === true;
  let dropCancels = opts.dropCancels ?? 0;
  let hangCancels = opts.hangCancels ?? 0;
  let resume: () => void = () => {};
  const resumed = new Promise<void>((r) => {
    resume = r;
  });
  let n = 0;
  const finish = (job: KeptJob) => {
    if (job.status !== "running") return;
    if (job.cancelAsked) job.status = "cancelled";
    else {
      job.status = job.final.status;
      if (job.final.result !== undefined) job.result = job.final.result;
      if (job.final.error !== undefined) job.error = job.final.error;
    }
  };
  const view = (job: KeptJob) => ({
    id: job.id,
    type: job.body.type,
    status: job.status,
    progress: job.status === "done" || job.acks > 0 ? 1 : 0.5,
    ...(job.result !== undefined ? { result: job.result } : {}),
    ...(job.error !== undefined ? { error: job.error } : {}),
  });
  const forget = (job: KeptJob) => {
    job.status = undefined;
    delete job.result;
    delete job.error;
  };
  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: { code: "UNAUTHORIZED", message: "no" } });
    requests.push(`${req.method} ${req.url}`);
    if (req.method === "POST" && req.url === "/jobs") {
      const job: KeptJob = {
        id: `k${++n}`, body: JSON.parse(Buffer.concat(chunks).toString("utf8")), status: "running", final: { status: "failed" },
        cancelAsked: false, cancelRequests: 0, cancels: 0, acks: 0, polls: 0, answered: [],
      };
      try {
        job.final = await onSubmit(job);
      } catch {
        job.final = { status: "failed", error: { code: "FAILED", message: "the job failed" } }; // a place taken away
      }
      jobs.push(job);
      if (!opts.hold) finish(job);
      return send(202, { id: job.id });
    }
    const m = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(req.url ?? "");
    const job = jobs.find((j) => j.id === m?.[1]);
    const gone = () => send(404, { error: { code: "NOT_FOUND", message: "no such job" } });
    if (!job) return gone();
    if (m![2]) {
      job.cancelRequests++;
      opts.onCancel?.(job);
      if (dropCancels > 0) {
        dropCancels--;
        return void req.socket.destroy();
      }
      if (hangCancels > 0 || (opts.hangAcks && job.status !== undefined && job.status !== "running")) {
        if (hangCancels > 0) hangCancels--;
        return void hanging.push(res);
      }
      if (job.status === undefined) return gone();
      let answer: Record<string, unknown>;
      if (job.status === "running") {
        job.cancelAsked = true;
        job.cancels++;
        answer = view(job);
      } else if (kept) {
        // The job had ended: what the worker held of it goes; a bare record stays for the next request.
        job.cancelAsked = true;
        job.acks++;
        if (job.status === "done") job.status = "cancelled";
        delete job.result;
        answer = view(job);
      } else answer = view(job); // the worker before FR-863: returned unchanged, and it stays
      if (opts.cancelAnswerMs !== undefined) {
        let cut = false;
        res.on("close", () => {
          if (!res.writableEnded) cut = true;
        });
        await new Promise((r) => setTimeout(r, opts.cancelAnswerMs));
        if (cut || res.destroyed) return void cancelOutcomes.push("cut");
        send(202, answer);
        return void cancelOutcomes.push("answered");
      }
      return send(202, answer);
    }
    if (opts.dropPolls?.()) return void req.socket.destroy();
    job.polls++;
    if (job.status === undefined) return gone();
    const body = JSON.stringify(view(job));
    const ended = job.status !== "running";
    // Forgotten at the request that answers its end: always before FR-863; since then only once a cancel was asked.
    const state = job.status;
    if (ended && (!kept || job.cancelAsked)) forget(job);
    if (ended && (cutEnds > 0 || stallEnd)) {
      const stall = cutEnds === 0;
      if (stall) stallEnd = false;
      else cutEnds--;
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.write(body.slice(0, Math.floor(body.length / 2)));
      if (!stall) return void setTimeout(() => req.socket.destroy(), 5);
      await resumed;
      if (res.destroyed) return;
      job.answered.push(state);
      return void res.end(body.slice(Math.floor(body.length / 2)));
    }
    job.answered.push(state);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  let closed = false;
  const close = () => {
    if (closed) return Promise.resolve();
    closed = true;
    resume();
    return new Promise<void>((r) => {
      for (const h of hanging.splice(0)) h.destroy();
      server.closeAllConnections();
      server.close(() => r());
    });
  };
  opts.closers?.push(close);
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    jobs,
    requests,
    cancelOutcomes,
    finish,
    resume: () => resume(),
    holds: (job) => job.result !== undefined,
    close,
  };
}
