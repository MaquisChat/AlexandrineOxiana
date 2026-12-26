/**
 * Decision 38 (b), task 1, on the Capture screen: the approved notice stands once in "Downloads and transcriptions" and once
 * in "Capture queue" while a job of the project runs, when the service says that the project's unencrypted copies lie in the
 * private folder of this computer. Which jobs count is tested in components/WorkingCopyNotice.test.tsx.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { CaptureQueueDetail } from "@ao/shared";
import { exampleRun, mockBackground } from "../test/backgroundService";
import { BASE, mockCapture, P1, server } from "../test/captureService";
import { Capture } from "./Capture";

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

const NOTICE = "While this job runs, the app keeps a temporary, unencrypted copy in a private folder on this computer. It removes the copy when the job ends or you lock the project.";
const queue: CaptureQueueDetail = {
  queueId: "q1", projectId: P1, kind: "links", startedBy: "desktop", done: 0, total: 1, finished: false,
  startedAt: "2026-11-12T10:00:00.000Z", urls: ["https://www.youtube.com/watch?v=dQw4w9WgXcQ"], items: [],
};

it.each([
  ["an encrypted project whose copies lie in the private folder", { encrypted: true, privateCopies: true }, 1],
  ["an encrypted project whose copies stay in the library's folder", { encrypted: true }, 0],
  ["a project that is not encrypted", { encrypted: false }, 0],
] as const)("%s", async (_what, project, times) => {
  const bg = mockBackground({ runs: [exampleRun({ projectId: P1 })], noEvents: true }, BASE);
  const m = mockCapture({
    queues: [queue],
    extra: [...bg.handlers, http.get(`${BASE}/projects`, () => HttpResponse.json({ projects: [{ id: P1, name: "Thesis", folder: "Thesis", unlocked: true, profiles: [], ...project }] }))],
  });
  render(<Capture client={m.client} projectId={P1} />);
  const sections = [await screen.findByRole("region", { name: "Downloads and transcriptions" }), await screen.findByRole("region", { name: "Capture queue" })];
  await screen.findByRole("button", { name: "Capture links" });
  await waitFor(() => expect(m.settled("GET /projects")).toBeGreaterThan(0)); // the project's answer has come
  await waitFor(() => expect(sections.map((s) => within(s).queryAllByText(NOTICE).length)).toEqual([times, times]));
  expect(screen.queryAllByText(NOTICE)).toHaveLength(2 * times);
});
