/**
 * Decision 38 (b), task 1: the approved notice about the temporary, unencrypted copy. Word for word, from one place, only
 * where the service says the copy lies in the private folder of this computer, only while a job runs, once in a section,
 * and beside the parts a screen reader reads again at each change.
 *
 * The Capture screen's own tests are in screens/Capture.workingCopies.test.tsx, Governance's in
 * screens/GovernanceSettings.test.tsx.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadRunSummary, TranscriptionJob, TranscriptionListSummary } from "@ao/shared";
import { transcriptApi } from "../api/transcripts";
import { applyProgress, linkQueue } from "../api/capture";
import { Library } from "../screens/Library";
import { SourceDetail } from "../screens/SourceDetail";
import { TranscriptViewer } from "../screens/TranscriptViewer";
import { exampleRun, idleList, mockBackground } from "../test/backgroundService";
import { job, transcriptService } from "../test/msw-transcripts";
import { CURRENT_RW, libraryHandlers, PROJECTS, server, testApi, testClient, url, useMockService } from "../test/service";
import { PROXY_FAILED_SOURCE, sourceHandlers } from "../test/verification";
import { CaptureQueue } from "./CaptureQueue";
import { WorkLines } from "./WorkLines";

useMockService();

const NOTICE = "While this job runs, the app keeps a temporary, unencrypted copy in a private folder on this computer. It removes the copy when the job ends or you lock the project.";
const notices = () => screen.queryAllByText(NOTICE);
/** Not in a part that a screen reader reads again at each change. */
const outsideLiveParts = (el: Element) => expect(el.closest("[aria-live], [role=status], [role=alert], [role=log]")).toBeNull();
const follows = (a: Element, b: Element) => expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

it("the sentence stands in one file of the screens, the shared code and the command line", () => {
  const root = join(__dirname, "../../../..");
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== "dist") walk(rel);
      } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && readFileSync(join(root, rel), "utf8").includes("temporary, unencrypted copy in a private folder")) found.push(rel);
    }
  };
  for (const dir of ["packages/ui/src", "packages/shared/src", "apps/cli/src", "apps/library-service/src"]) walk(dir);
  expect(found).toEqual(["packages/shared/src/api/working-copies.ts"]);
});

describe("Library screen, under the background jobs", () => {
  type Listed = Pick<TranscriptionJob, "jobId" | "projectId" | "status" | "progress" | "privateCopy">;
  const listed = (jobId: string, over: Partial<Listed> = {}): Listed => ({ jobId, projectId: "p2", status: "running", progress: 0.4, ...over });
  const open = (transcriptions: Listed[], events: Array<{ type: string; data: unknown }> = []) => {
    server.use(http.get(url("/jobs"), () => HttpResponse.json({ workerReady: true, imports: [], proxyFailures: [], ocrFailures: [], transcriptions })), ...libraryHandlers({ events }));
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
  };
  const event = (jobId: string, done: number, over: Partial<TranscriptionJob>) => ({
    type: "job.progress",
    data: { kind: "transcription", jobId, projectId: "p2", job: { ...listed(jobId, over) }, done, total: 100, finished: done === 100 },
  });

  it("once for two transcriptions whose copies lie there, outside the list that is read again", async () => {
    open([listed("j1", { privateCopy: true }), listed("j2", { privateCopy: true }), listed("j3")]);
    await waitFor(() => expect(screen.getAllByText(/Transcribing recordings 40\/100/)).toHaveLength(3));
    expect(notices()).toHaveLength(1);
    outsideLiveParts(notices()[0]!);
    follows(screen.getAllByText(/Transcribing recordings/)[0]!, notices()[0]!);
  });

  it("not for a transcription without such a copy", async () => {
    open([listed("j1")]);
    await screen.findByText(/Transcribing recordings 40\/100/);
    expect(notices()).toEqual([]);
  });

  it("from an event, until the job's end", async () => {
    let send!: (e: { type: string; data: unknown }) => void;
    const enc = new TextEncoder();
    server.use(
      http.get(url("/jobs"), () => HttpResponse.json({ workerReady: true, imports: [], proxyFailures: [], ocrFailures: [], transcriptions: [] })),
      http.get(url("/events"), () =>
        new HttpResponse(
          new ReadableStream<Uint8Array>({
            start(c) {
              send = (e) => c.enqueue(enc.encode(`event: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`));
              send({ type: "library.state", data: { open: true, ...CURRENT_RW, integrityWarnings: [], projectWarnings: {} } });
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
      ),
      ...libraryHandlers(),
    );
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await waitFor(() => expect(send).toBeDefined());
    await act(async () => send(event("j7", 10, { privateCopy: true })));
    await screen.findByText(/Transcribing recordings 10\/100/);
    expect(notices()).toHaveLength(1);
    await act(async () => send(event("j7", 100, { privateCopy: true })));
    await waitFor(() => expect(screen.queryByText(/Transcribing recordings/)).toBeNull());
    expect(notices()).toEqual([]);
  });

  it("hands the source page what the project's answer says", async () => {
    for (const privateCopies of [true, false]) {
      server.use(
        http.get(url("/projects"), () => HttpResponse.json({ projects: [{ ...PROJECTS.projects[0]!, encrypted: true, ...(privateCopies ? { privateCopies } : {}) }] })),
        http.get(url("/projects/:id/sources/:sid/watch-origin"), () => HttpResponse.json({ origins: [] })),
        ...sourceHandlers(PROXY_FAILED_SOURCE),
        ...libraryHandlers(),
      );
      render(<Library api={testApi()} current={CURRENT_RW as never} />);
      fireEvent.click(await screen.findByRole("button", { name: "Ethnography at Work" }));
      const work = await screen.findByRole("region", { name: "Viewing copies and text recognition" });
      expect(within(work).queryAllByText(NOTICE)).toHaveLength(privateCopies ? 1 : 0);
      cleanup();
    }
  });
});

describe("Transcript page, under \"Transcribing with the … model…\"", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/transcript?project=p1&source=s1");
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    Element.prototype.scrollIntoView = () => {};
    return () => vi.restoreAllMocks();
  });
  const open = async (j: TranscriptionJob) => {
    const svc = transcriptService({ job: j });
    server.use(...svc.handlers);
    render(<TranscriptViewer api={transcriptApi(testClient())} projectId="p1" sourceId="s1" />);
    await screen.findByText("Hello and welcome.");
    return svc;
  };

  it("while the transcription runs, beside the sentence that is read out; not once it has ended", async () => {
    const running = job({ status: "running", progress: 0.2, privateCopy: true });
    const svc = await open(running);
    const sentence = await screen.findByText(/^Transcribing with the medium model\./);
    expect(notices()).toHaveLength(1);
    outsideLiveParts(notices()[0]!);
    follows(sentence, notices()[0]!);
    await waitFor(() => expect(svc.streams()).toBe(1));
    await act(async () => svc.update({ ...running, status: "failed", error: { code: "FAILED", message: "The transcription did not finish." } }));
    await waitFor(() => expect(screen.queryByText(/^Transcribing with the medium model\./)).toBeNull());
    expect(notices()).toEqual([]);
  });

  it("not for a job without such a copy, nor for one that waits for another time", async () => {
    await open(job({ status: "running", progress: 0.2 }));
    await screen.findByText(/^Transcribing with the medium model\./);
    expect(notices()).toEqual([]);
    cleanup();
    await open(job({ status: "running", waiting: true, privateCopy: true }));
    await screen.findByText(/^The transcription with the medium model is not running/);
    expect(notices()).toEqual([]);
  });
});

describe("Source page, \"Viewing copies and text recognition\"", () => {
  const [failed, waiting] = PROXY_FAILED_SOURCE.pendingProxies;
  const open = async (pendingProxies: unknown[], privateCopies?: boolean) => {
    server.use(http.get(url("/projects/:id/sources/:sid/watch-origin"), () => HttpResponse.json({ origins: [] })), ...sourceHandlers({ ...PROXY_FAILED_SOURCE, pendingProxies }));
    render(<SourceDetail api={testApi()} projectId="p1" sourceId="s1" readOnly={false} onClose={vi.fn()} {...(privateCopies !== undefined ? { privateCopies } : {})} />);
    return screen.findByRole("region", { name: "Viewing copies and text recognition" });
  };

  it("under the list while a job of the file is not finished, once for two of them", async () => {
    const work = await open([failed, waiting, { ...waiting, id: "j3" }], true);
    expect(notices()).toHaveLength(1);
    outsideLiveParts(notices()[0]!);
    follows(within(work).getByRole("list"), within(work).getByText(NOTICE));
  });

  it("not where every job has failed, nor for a project whose copies do not lie there", async () => {
    await open([failed], true);
    expect(notices()).toEqual([]);
    cleanup();
    await open([failed, waiting]);
    expect(notices()).toEqual([]);
  });
});

describe("\"Downloads and transcriptions\"", () => {
  const list = (over: Partial<TranscriptionListSummary>) => idleList("p1", { state: "running", total: 12, done: 3, ...over });
  const current = { sourceId: "s1", title: "Interview" };
  const run = (state: DownloadRunSummary["state"]) => exampleRun({ state });
  const open = async (o: { runs?: DownloadRunSummary[]; list?: TranscriptionListSummary }, privateCopies?: boolean) => {
    const m = mockBackground({ runs: o.runs ?? [], ...(o.list ? { lists: { p1: o.list } } : {}) });
    server.use(...m.handlers);
    render(<WorkLines client={testClient()} projectId="p1" {...(privateCopies !== undefined ? { privateCopies } : {})} />);
    // One notice at most, in the section, with the lines read.
    const region = await screen.findByRole("region", { name: "Downloads and transcriptions" });
    await waitFor(() => expect(region.querySelectorAll(".ao-worklines__run, .ao-worklines__list")).toHaveLength((o.runs?.length ?? 0) + (o.list ? 1 : 0)));
  };

  it.each<[string, Parameters<typeof open>[0]]>([
    ["a download", { runs: [run("downloading")] }],
    ["the transcription in hand", { list: list({ current }) }],
    ["a paused list whose transcription in hand still finishes", { list: list({ state: "paused", current }) }],
    ["both", { runs: [run("downloading"), exampleRun({ runId: "run-2" })], list: list({ current }) }],
  ])("once for %s", async (_what, o) => {
    await open(o, true);
    expect(notices()).toHaveLength(1);
    outsideLiveParts(notices()[0]!);
  });

  it.each<[string, Parameters<typeof open>[0]]>([
    ["runs that wait, are paused or are over", { runs: (["queued", "waiting", "paused", "finished", "interrupted"] as const).map((s, i) => exampleRun({ state: s, runId: `run-${i}`, ...(s === "waiting" ? { wait: { ms: 120_000, why: "rate-limited" as const } } : {}) })) }],
    ["a list with nothing in hand", { list: list({}) }],
  ])("not for %s", async (_what, o) => {
    await open(o, true);
    expect(notices()).toEqual([]);
  });

  it("not for a project whose copies do not lie there", async () => {
    await open({ runs: [run("downloading")], list: list({ current }) });
    expect(notices()).toEqual([]);
  });
});

describe("\"Capture queue\"", () => {
  const A = "https://www.youtube.com/watch?v=aaaaaaaa";
  const going = (id: string) => linkQueue(id, [A]);
  const over = (id: string) => applyProgress(going(id), { queueId: id, projectId: "p1", done: 1, total: 1, finished: true, outcome: { url: A, status: "created", sourceId: "s1" } });

  it("once while a capture runs, not once all have ended, nor for a project whose copies do not lie there", () => {
    const view = render(<CaptureQueue queues={[going("q1"), going("q2"), over("q3")]} privateCopies />);
    expect(notices()).toHaveLength(1);
    outsideLiveParts(notices()[0]!);
    expect(screen.getByRole("region", { name: "Capture queue" }).contains(notices()[0]!)).toBe(true);
    view.rerender(<CaptureQueue queues={[over("q1"), over("q2")]} privateCopies />);
    expect(notices()).toEqual([]);
    view.rerender(<CaptureQueue queues={[going("q1")]} />);
    expect(notices()).toEqual([]);
    // One the service no longer knows is still listed, but nothing of it runs.
    view.rerender(<CaptureQueue queues={[{ ...going("q1"), forgotten: true }]} privateCopies />);
    expect(screen.getByRole("region", { name: "Capture queue" })).toBeTruthy();
    expect(notices()).toEqual([]);
  });
});
