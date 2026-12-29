/**
 * FR-1110: a move asked right after an import was asked to pause. Two logs once showed such a move answered with
 * success where a test expected a refusal; the fear was that a move could begin copying while the import is still
 * coming to rest. This file asks the move at several moments after the pause and looks at the instant right before
 * the copy begins (the service's existing test seam `beforeExecuteMove`).
 *
 * What it proves, and what it does not:
 *   - The assertion that carries the test: at the seam the import's run HAS ENDED (`state.batchSettled`). A run that
 *     has ended writes nothing more, so nothing of it can land in the folder being copied.
 *   - A second, weaker sign: no change with an `import.` operation begins on the old library's repo once the seam was
 *     reached. That list sees only the run's bookkeeping (`import.batch.save`, `import.report`): an item's store and
 *     a merge do not pass `repo.mutate`, and the run's last clean-up is not seen either. A late item would be followed
 *     by a late checkpoint, which the list does catch; the store itself it does not.
 *   - The moment inside one item's own store is reached only by chance.
 *
 * The real `handle.suspend` is never replaced and the time limits are the product's own (60 s): a short limit would
 * bring back the early refusal of FR-982. A refusal (409 with one of the product's existing sentences) is therefore
 * not expected; it is allowed, so that a loaded machine does not turn the test red, and then the library must be whole
 * at its old place. One refusal says nothing; a move that is refused nearly every time does (the imports are then not
 * being waited for at all), so the last test counts the refusals of this file's runs and allows two. That count is a
 * coarse guard only: that a move asked after a pause is answered with success is pinned in server.test.ts ("hold, move,
 * finished at the new place"), not here.
 *
 * The run with the slowed save is the one that carries the proof against a suspend that answers a little before the
 * run has ended: at the other moments, and above all at the two inside the paused save, such a fault is seen only by
 * chance. It must not be dropped.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceDeps, type BatchHandle, type Deps } from "@ao/library";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { ownTempPlace, type OwnTempPlace } from "../../../packages/library/src/working-copies-testing.js";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };

/** Unencrypted, not identifying, no network lookups. */
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
`;

/** What a move answers when an import could not be paused for it (state.ts, `quiesce`). Quoted for comparison only. */
const IMPORT_NOT_PAUSED = "An import could not be paused in time, so the library was not moved; try again in a moment.";
/** What a move answers when background work could not be stopped for it (state.ts, `quiesce`). Quoted for comparison only. */
const WORK_NOT_PAUSED = "Some background work could not be paused in time, so the library was not moved; try again in a moment.";
/** What a move answers when another change stayed in flight for a minute (routes/libraries.ts). Quoted for comparison only. */
const CHANGES_IN_FLIGHT = "Some changes are still being made. Try the move again in a moment.";

const ITEMS = 12;
/** How many of this file's moves may be refused (a loaded machine) before the refusals themselves are the finding. */
const REFUSALS_ALLOWED = 2;
/** The moves of this file that were answered, and those of them that were refused, each with its moment and sentence. */
let answered = 0;
const refusals: string[] = [];

let tmp: string;
let deps: Deps;
let svc: LibraryService;
/** The test's own temporary place: its helper jobs' working copies lie there. */
let temp: OwnTempPlace;

async function start(over: Partial<ServiceOptions> = {}): Promise<LibraryService> {
  const logStream = new Writable({
    write(_chunk, _enc, cb) {
      cb();
    },
  });
  svc = await createService({ token: TOKEN, deps, logStream, worker: null, ...over });
  return svc;
}

type Inject = { method?: "GET" | "POST"; url: string; body?: unknown };
async function call(r: Inject) {
  const res = await svc.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { ...auth, ...(r.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(r.body !== undefined ? { payload: JSON.stringify(r.body) } : {}),
  });
  let json: any;
  try {
    json = res.json();
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, json, body: res.body };
}
type Answer = Awaited<ReturnType<typeof call>>;

async function openNewLibrary(name = "Lib"): Promise<string> {
  const path = join(tmp, name);
  const r = await call({ method: "POST", url: "/libraries", body: { path, name } });
  expect(r.status, r.body).toBe(200);
  return path;
}

async function newProject(): Promise<string> {
  const r = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: OPEN_GOV, encryption: { enabled: false } } });
  expect(r.status, r.body).toBe(200);
  return r.json.project.id as string;
}

/** n small PDFs in a fresh folder (each a distinct title). */
async function pdfFolder(n: number, name: string): Promise<string> {
  const dir = join(tmp, name);
  await mkdir(dir, { recursive: true });
  for (let i = 0; i < n; i++) await writeFile(join(dir, `p${String(i).padStart(3, "0")}.pdf`), await buildPdf({ title: `Fieldwork Report Number ${i} on ${name} Fisheries`, author: "Ana Souza", lines: [`Report ${i}.`] }));
  return dir;
}

const batchState = async (pid: string, batchId: string) => ((await call({ url: `/projects/${pid}/imports` })).json.batches as Array<{ batchId: string; state: string }>).find((b) => b.batchId === batchId)?.state;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1110-"));
  temp = ownTempPlace(tmp);
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
});
afterEach(async () => {
  vi.restoreAllMocks();
  await svc?.close();
  temp.restore();
  await rm(tmp, { recursive: true, force: true });
});

/**
 * When the move is asked, counted from the call of `pause()`:
 *   turn / microtask / immediate / a number of ms: from the event handler that asked the pause;
 *   save-begins / save-ends: inside the change that saves the batch after the pause (the `paused` save), before and
 *   after the change's own work, still inside the library's write turn (the move is started there, never awaited there).
 * `slowSaveMs` makes that save take longer once its record is written (a busy machine's change log and audit entry):
 * a run of its own, which shows the mechanism; the other runs leave the save as it is.
 */
type Moment = { name: string; at: "turn" | "microtask" | "immediate" | "save-begins" | "save-ends" | number; slowSaveMs?: number };
const MOMENTS: Moment[] = [
  { name: "in the same turn", at: "turn" },
  { name: "one microtask", at: "microtask" },
  { name: "one setImmediate", at: "immediate" },
  { name: "2 ms", at: 2 },
  { name: "10 ms", at: 10 },
  { name: "40 ms", at: 40 },
  { name: "at the beginning of the change that saves it paused,", at: "save-begins" },
  { name: "at the end of the change that saves it paused,", at: "save-ends" },
  { name: "in the same turn, the paused save slowed by 500 ms (a run of its own),", at: "turn", slowSaveMs: 500 },
];

describe("FR-1110: a move right after an import was asked to pause", () => {
  it.each(MOMENTS)(
    "FR-1110: a move asked $name after an import was asked to pause begins its copy only once the import's run has ended",
    async (moment) => {
      const dest = join(tmp, "Moved");
      let handle: BatchHandle | undefined;
      let moving: Promise<Answer> | undefined;
      let pauseAsked = false;
      let copyBegun = false;
      let seamReached = 0;
      const atSeam: { settled?: boolean; record?: string | undefined } = {};
      const lateImportChanges: string[] = [];
      const fire = () => {
        moving ??= call({ method: "POST", url: "/libraries/move", body: { dest } });
      };

      await start({
        // Recorded here, asserted after the move's answer: an `expect` thrown here would become a failed move.
        beforeExecuteMove: async () => {
          seamReached++;
          copyBegun = true;
          atSeam.settled = handle !== undefined && svc.state.batchSettled(handle);
          try {
            atSeam.record = (await bulk.listBatches(pid)).find((b) => b.batchId === handle?.batchId)?.state;
          } catch (err) {
            atSeam.record = `unreadable: ${String(err)}`;
          }
        },
      });
      const oldPath = await openNewLibrary();
      const pid = await newProject();
      const first = svc.state.session!;
      const repo = first.repo;
      const bulk = first.bulk!;

      // A pass-through wrap of the old library's governed write path: it notes the import's bookkeeping changes that
      // begin once the copy was about to begin, and gives the two "save" moments.
      const mutate = repo.mutate.bind(repo);
      let saveSeen = false;
      vi.spyOn(repo, "mutate").mockImplementation(((p, req, fn, opts) => {
        const op = opts?.op ?? "";
        if (copyBegun && op.startsWith("import.")) lateImportChanges.push(op);
        if (op !== "import.batch.save" || !pauseAsked || saveSeen) return mutate(p, req, fn, opts);
        saveSeen = true; // the first save after the pause: the one that leaves the batch `paused`
        return mutate(
          p,
          req,
          async (tx) => {
            if (moment.at === "save-begins") fire();
            const r = await fn(tx);
            if (moment.at === "save-ends") fire();
            if (moment.slowSaveMs) await new Promise((end) => setTimeout(end, moment.slowSaveMs));
            return r;
          },
          opts,
        );
      }) as typeof repo.mutate);

      const dir = await pdfFolder(ITEMS, "fr1110");
      // The pause is asked inside the handler of the first `running` event with two items done, as a person's Pause
      // would arrive in the middle of a run; the run then takes one more item, saves `paused` and waits at its gate.
      const asked = new Promise<void>((resolve) => {
        const off = svc.state.events.subscribe((e) => {
          const d = e.data as { batchId: string; state?: string; done?: number };
          if (e.type !== "import.progress" || d.state !== "running" || !((d.done ?? 0) >= 2)) return;
          const h = svc.state.session?.batches.get(d.batchId)?.handle;
          if (!h) return;
          off();
          handle = h;
          h.pause();
          pauseAsked = true;
          if (moment.at === "turn") fire();
          else if (moment.at === "microtask") void Promise.resolve().then(fire);
          else if (moment.at === "immediate") setImmediate(fire);
          else if (typeof moment.at === "number") setTimeout(fire, moment.at);
          resolve();
        });
      });
      const started = Date.now();
      try {
        const imp = await call({ method: "POST", url: `/projects/${pid}/import`, body: { adapter: { kind: "folder", path: dir } } });
        expect(imp.status, imp.body).toBe(200);
        const batchId = imp.json.batchId as string;
        await asked;
        expect(handle!.batchId).toBe(batchId);
        // The two "save" moments start the move from inside the paused save: waited for here, outside the write turn.
        // (A run that ended by itself before its pause was seen has no such save: said plainly instead of a time-out.)
        if (!moving) {
          await Promise.race([vi.waitFor(() => expect(moving).toBeDefined(), { timeout: 60_000, interval: 5 }), handle!.done.then(() => new Promise((r) => setTimeout(r, 200)))]);
        }
        expect(moving, "the move was never asked: no save of the batch followed the pause").toBeDefined();
        const moved = await moving!;
        const outcome = moved.status === 200 ? "moved" : `refused: ${moved.json?.error?.message}`;
        if (process.env.AO_FR1110_LOG) console.info(`[fr1110] moment="${moment.name}" status=${moved.status} ${outcome} seam=${seamReached} settledAtSeam=${atSeam.settled} recordAtSeam=${atSeam.record} late=${lateImportChanges.join(",")} ms=${Date.now() - started}`);

        answered++;
        // Nothing of the import's bookkeeping began in the old library once the copy was about to begin. Asked first,
        // so that a late change is named as such and not as whatever it broke in the move's answer.
        expect(lateImportChanges, "a change of the import began in the old library after the copy was about to begin").toEqual([]);

        if (moved.status === 409) {
          refusals.push(`${moment.name}: ${String(moved.json?.error?.message)}`);
          // Not expected with the product's own limits; allowed (one of the product's existing sentences), and then
          // nothing was copied and the library is whole at its old place.
          expect([IMPORT_NOT_PAUSED, WORK_NOT_PAUSED, CHANGES_IN_FLIGHT]).toContain(moved.json?.error?.message);
          expect(seamReached).toBe(0);
          expect(svc.state.session!.lib.root).toBe(oldPath);
          if (!svc.state.batchSettled(handle!)) {
            try {
              handle!.resume();
            } catch {
              // already ended
            }
          }
          await svc.state.idle();
          if ((await batchState(pid, batchId)) === "paused") {
            expect((await call({ method: "POST", url: `/imports/${batchId}/resume` })).status).toBe(200);
            await svc.state.idle();
          }
        } else {
          expect(moved.status, moved.body).toBe(200);
          const last = JSON.parse(moved.body.trim().split("\n").at(-1)!);
          expect(last.done, moved.body).toBe(true);
          expect(last.result.newRoot).toBe(dest);
          // The copy was about to begin exactly once, and by then the import's run had ended, left paused (or finished).
          expect(seamReached).toBe(1);
          expect(atSeam.settled, "the import's run had not ended when the copy was about to begin").toBe(true);
          expect(["paused", "finished"]).toContain(atSeam.record);
          expect(svc.state.session!.lib.root).toBe(dest);
          // The library at its new place has a repo of its own: the wrap on the old one sees nothing of the resumed import.
          expect(svc.state.session!.repo).not.toBe(repo);
          await svc.state.idle();
          expect((await call({ url: "/libraries/audit/verify" })).json).toMatchObject({ ok: true });
        }
        // Still nothing of it there, now that the import has run to its end at the place it is in.
        expect(lateImportChanges).toEqual([]);
        // Either way the import ends whole: every item once, none failed, the audit log sound.
        expect(await batchState(pid, batchId)).toBe("finished");
        expect((await call({ url: `/projects/${pid}/sources?limit=100` })).json.total).toBe(ITEMS);
        expect((await call({ url: `/imports/${batchId}/report` })).json.counts).toMatchObject({ failed: 0, duplicates: 0 });
        expect((await call({ url: `/projects/${pid}/audit/verify` })).json.ok).toBe(true);
      } finally {
        // A run still held at its gate (a failed run) would keep the service's close waiting for a minute.
        if (handle && !svc.state.batchSettled(handle)) {
          try {
            handle.cancel();
          } catch {
            // already ended
          }
        }
        // A move still in flight ends before the service is closed and the folder removed.
        await moving?.catch(() => undefined);
      }
    },
    120_000,
  );

  it("FR-1110: no more than two of the moves above were refused (a move that is refused nearly every time is not waiting for the import)", () => {
    // Counts the runs of this file that came before it; run alone (a name filter) it has nothing to count and passes.
    expect(refusals.length, `${refusals.length} of ${answered} moves were refused:\n${refusals.join("\n")}`).toBeLessThanOrEqual(REFUSALS_ALLOWED);
  });
});
