import { expect, it, vi } from "vitest";
import type { ApiClient } from "./client";
import { pageCaptureApi, pageCaptureProgress } from "./pageCapture";

const projectId = "019a6f00-0000-7000-8000-000000000001";
const captureId = "019a6f00-0000-4000-8000-000000000002";
const sourceId = "019a6f00-0000-7000-8000-000000000003";
const type = "capture.progress";
const progress = { kind: "page", projectId, captureId, phase: "opening", finished: false };
const saved = { captureId, sourceId, parts: ["picture", "pdf"], notes: ["picture-cut"] };
const privateFields = { title: "<img src=x>", url: "https://private.invalid/", reason: "private" };

it("keeps only the safe envelope and verified parts in the shared stream", () => {
  const current = { ...progress, ...privateFields };
  expect(pageCaptureProgress({ type, data: current }, projectId)).toEqual(progress);
  const finished = { ...progress, ...saved, phase: "saving", finished: true };
  expect(pageCaptureProgress({ type, data: { ...finished, ...privateFields } }, projectId)).toEqual(finished);
  expect(pageCaptureProgress({ type, data: { ...finished, sourceId: privateFields.url } }, projectId))
    .toEqual({ ...progress, phase: "saving", finished: true, end: "failed" });
});

it("ignores other projects, other queues, path fragments, and malformed messages", () => {
  expect(pageCaptureProgress({ type: "job.progress", data: progress }, projectId)).toBeUndefined();
  for (const data of [undefined, null, "unknown", [], { ...progress, projectId: sourceId },
    { ...progress, kind: "profile" }, { ...progress, captureId: "../stop" },
    { ...progress, phase: "reading" }, { ...progress, finished: 1 }]) {
    expect(pageCaptureProgress({ type, data }, projectId)).toBeUndefined();
  }
});

it("only sends a pasted address in the start body and never forwards unrecognised fields", async () => {
  const path = "/projects/" + projectId + "/page-capture";
  const signal = new AbortController().signal;
  const request = vi.fn().mockResolvedValueOnce({ captureId, ...privateFields })
    .mockResolvedValueOnce({ last: { ...saved, ...privateFields }, ...privateFields }).mockResolvedValueOnce(undefined);
  const page = pageCaptureApi({ request } as unknown as ApiClient, projectId);
  const input = { ...privateFields, legalBasis: "consent", useSession: true };
  expect(await page.start(input, signal)).toEqual({ captureId });
  expect(await page.status(signal)).toEqual({ last: saved });
  await page.stop(captureId, signal);
  expect(request.mock.calls).toEqual([
    ["POST", path, { body: { url: input.url, legalBasis: input.legalBasis }, signal }],
    ["GET", path, { signal }],
    ["POST", path + "/" + captureId + "/stop", { signal }],
  ]);
});

it("never accepts private or invalid capture ids from a start or status, or sends them to Stop", async () => {
  const signal = new AbortController().signal;
  for (const id of [privateFields.url, "__proto__", "..", "foo?token", "", null]) {
    const request = vi.fn().mockResolvedValueOnce({ captureId: id })
      .mockResolvedValueOnce({ running: { captureId: id, phase: "opening" } });
    const page = pageCaptureApi({ request } as unknown as ApiClient, projectId);
    await expect(page.start({ url: privateFields.url }, signal)).rejects.toThrow();
    await expect(page.status(signal)).rejects.toThrow();
    await expect(page.stop(id as string, signal)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
  }
});
