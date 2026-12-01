/**
 * FR-700 (R435 f): the link capture's readers that answered "nothing" when a lock landed mid-read — the worker's info
 * file (`readAny`) and the look-up of a post already captured (`findExisting`) — now answer as for a locked project:
 * the capture ends PROJECT_LOCKED, never "nothing was saved" and never a second download of a post taken as new. The
 * lock lands through the seam the lock tests use (`openingSeam`). A file that is not there answers as before.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Project } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPEN_GOV, addSource, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { encryptBytes } from "../repo/io.js";
import { projectDataKey } from "../repo/repo.js";
import { openingSeam } from "../repo/testing.js";
import type { JobResult, WorkerClient } from "../worker-client.js";
import { createLinkCapture } from "./link-capture.js";

const YT = "https://www.youtube.com/watch?v=aoTest00001";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-capture-locked-");
});
afterEach(async () => {
  openingSeam.onOpen = undefined;
  await kit.close();
});

/** The project is locked at the next opening of a sealed file, which then finds the key wiped. */
function lockAtNextOpening(p: Project): void {
  openingSeam.onOpen = () => {
    openingSeam.onOpen = undefined;
    void kit.repo.lockProject(p.id);
  };
}

/**
 * A stand-in worker: the download writes the info file (sealed with the project's key) into the work folder, or lists
 * one that is not there (`missing`); `after` runs as it returns.
 */
function fakeWorker(p: Project, o: { missing?: boolean; after?: () => void } = {}): { worker: WorkerClient; submits: () => number } {
  let n = 0;
  const worker = {
    async submit(_projectId: string, job: { type: string; output: string }): Promise<JobResult> {
      n++;
      await mkdir(job.output, { recursive: true });
      const info = join(job.output, "aoTest00001.info.json");
      if (!o.missing) {
        const k = projectDataKey(kit.repo, p.id)!;
        await writeFile(info, await encryptBytes(k.key, k.keyId, JSON.stringify({ id: "aoTest00001", title: "A talk", uploader: "Ama Test" })));
      }
      o.after?.();
      return { id: "job-1", type: job.type, output: job.output, files: o.missing ? [] : [info], meta: { infoJson: [info], files: [], tool: "yt-dlp", toolVersion: "1" }, encrypted: true } as unknown as JobResult;
    },
  } as unknown as WorkerClient;
  return { worker, submits: () => n };
}

describe("FR-700: the link capture's readers under a lock landing mid-read", () => {
  it("the worker's info file: a lock as it is read ends the capture PROJECT_LOCKED, never 'nothing was saved'", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const { worker } = fakeWorker(p, { after: () => lockAtNextOpening(p) });
    const capture = createLinkCapture({ repo: kit.repo, worker });
    const [out] = await capture.captureUrls(p.id, [YT], { transcribe: false });
    expect(out).toMatchObject({ status: "failed", errorCode: "PROJECT_LOCKED" });
  });

  it("an info file that is not there answers as before: nothing was saved", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const { worker } = fakeWorker(p, { missing: true });
    const capture = createLinkCapture({ repo: kit.repo, worker });
    const [out] = await capture.captureUrls(p.id, [YT], { transcribe: false });
    expect(out).toMatchObject({ status: "failed", errorCode: "NOTHING_SAVED" });
  });

  it("the look-up of a post already captured: a lock as a source is read ends the capture PROJECT_LOCKED before any download", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    await addSource(kit, p, { title: "Already here" });
    const { worker, submits } = fakeWorker(p);
    const capture = createLinkCapture({ repo: kit.repo, worker });
    lockAtNextOpening(p);
    const [out] = await capture.captureUrls(p.id, [YT], { transcribe: false });
    expect(out).toMatchObject({ status: "failed", errorCode: "PROJECT_LOCKED" });
    expect(submits()).toBe(0);
  });
});
