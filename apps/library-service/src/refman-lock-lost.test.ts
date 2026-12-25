/** FR-979. A reference file asked of the service whose library stops being changeable while the export is in its write
 * turn is answered as read-only: no entry, nothing written, an earlier file as it was. The export is held at the look at
 * its destination that it makes inside that turn: after the turn's check of the library, before the started entry. */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { deviceDeps, markOffline } from "@ao/library";
import * as folders from "../../../packages/library/src/fs/inside-library.js";
import { addSource, auditEvents, makeKit, makeProject, type Kit } from "../../../packages/library/src/export/test-kit.js";
import { createService, type LibraryService } from "./server.js";

const token = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const headers = { authorization: "Bearer " + token, origin: "tauri://localhost" };
let kit: Kit, service: LibraryService;

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function post(url: string, payload: Record<string, unknown> = {}) {
  return service.app.inject({ method: "POST", url, headers, payload });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await service.close();
  await kit.close();
});

it.each([false, true])("a reference export in its turn whose library is then read-only is answered as read-only, with no entry and nothing written (an earlier file there: %s)", async earlier => {
  kit = await makeKit("ao-refman-lock-lost-");
  const project = await makeProject(kit);
  const sourceId = (await addSource(kit, project, { title: "Harbour ledgers of Lamu" })).source.id;
  await kit.lib.close();
  service = await createService({ token, deps: { ...deviceDeps(join(kit.tmp, "config")), settleMs: 0 }, worker: null, logLevel: "silent" });
  expect((await post("/libraries/open", { path: kit.lib.root })).statusCode).toBe(200);
  const session = service.state.requireSession();
  const outputPath = join(kit.tmp, "Chosen Place", "refs.ris");
  await mkdir(dirname(outputPath));
  if (earlier) await writeFile(outputPath, "an earlier file");

  const core = session.repo["core"];
  const look = folders.exportDestinationInsideLibrary;
  const held = gate(), resume = gate();
  let once = false;
  vi.spyOn(folders, "exportDestinationInsideLibrary").mockImplementation(async (...args) => {
    if (!once && core.holdsTurn()) {
      once = true;
      held.release();
      await resume.promise;
    }
    return look(...args);
  });
  const request = post("/export/refman", { projectId: project.id, format: "ris", sourceIds: [sourceId], outputPath });
  try {
    await Promise.race([held.promise, request.then(() => { throw new Error("The export ended before it was held in its turn"); })]);
    await markOffline(session.lib);
  } finally {
    resume.release();
  }
  const response = await request;
  expect.soft(response.statusCode).toBe(409);
  expect.soft(response.json()).toEqual({ error: { code: "READ_ONLY", message: "This library is open read-only, so nothing can be changed." } });
  expect.soft((await auditEvents(kit, project)).filter(e => e.action.startsWith("export"))).toEqual([]);
  expect.soft(await readdir(dirname(outputPath))).toEqual(earlier ? ["refs.ris"] : []);
  if (earlier) expect(await readFile(outputPath, "utf8")).toBe("an earlier file");
});
