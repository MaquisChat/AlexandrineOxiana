/**
 * FR-897: a change made to a project's files outside the app (another program's write, a folder put back from a copy)
 * is not to be hidden by a later write through the index sink. After each of its own writes the sink records the
 * project's stamp as it then is, without knowing whether the index was current before that write. M6
 * (`rebuild-interrupted.test.ts`) covers the time before an open's staleness check; these tests cover the time after
 * it, and the command-line tool, which makes no such check.
 */
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Provenance, SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary, type Library } from "../library.js";
import type { Repo } from "../repo/index.js";
import { openTestRepo } from "../repo/testing.js";
import { IndexHandle, createIndexSink, isIndexStale, openIndexChecked, rebuildIndexIfNeeded, search } from "./index.js";

const NOW = "2026-11-12T10:00:00.000Z";
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
`;

let tmp: string;
let lib: Library;
let ring: KeyRing;
let pdf: string;
let pid: string;
/** The project's folder, as a path. */
let folder: string;
/** A source the app made: the one an ordinary edit changes. */
let first: string;
const handles: IndexHandle[] = [];

function deps(): Deps {
  return {
    clock: () => new Date(NOW),
    deviceId: "dev-A",
    hostname: "host-A",
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(tmp, "config"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  };
}

const draft = (title: string): SourceDraft => ({
  projectIds: [],
  type: "article-journal",
  title: { variants: [{ lang: "en", kind: "original", value: title }] },
  creators: [],
  identifiers: {},
  caseAttributes: {},
  availability: { status: "available" },
  collectionIds: [],
  tagIds: [],
  participantIds: [],
});
const prov = (): Provenance => ({ captureMethod: "manual_upload", capturedAt: NOW, tool: { name: "ao", version: "0" }, fileHashes: {}, legal: { status: "public" }, identifiable: false });
const files = () => [{ path: pdf, role: "original" as const, handling: "copy" as const }];

type Sink = ReturnType<typeof createIndexSink>;

/** A repo whose writes go to the index through `sink`, or to no index. */
const repoOver = (sink?: Sink): Promise<Repo> =>
  openTestRepo(lib, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, ...(sink ? { index: sink } : {}) });

const track = (h: IndexHandle) => (handles.push(h), h);

/**
 * As the service opens a library (apps/library-service/src/state.ts): the checked index, a sink that holds its stamps
 * until the staleness check has run (M6), then that check, with a rebuild when it says so.
 */
async function openAsTheApp(): Promise<{ h: IndexHandle; sink: Sink; repo: Repo }> {
  const c = await openIndexChecked(lib.root);
  const h = track(c.handle);
  let held = true;
  const sink = createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => held });
  const repo = await repoOver(sink);
  await rebuildIndexIfNeeded(h, ring, lib, { force: c.needsRebuild !== undefined, onChecked: () => { held = false; } });
  return { h, sink, repo };
}

/** As the command-line tool opens one (apps/cli/src/session.ts): the index as it is, no hold and no staleness check. */
async function openAsTheCommandLine(): Promise<{ h: IndexHandle; sink: Sink; repo: Repo }> {
  const h = track(new IndexHandle(lib.root));
  const sink = createIndexSink(h, { root: lib.root, keyRing: ring });
  return { h, sink, repo: await repoOver(sink) };
}

/** The change made outside the app: a source made in the project by something that feeds no index. */
const madeElsewhere = async () => (await repoOver()).createSource(pid, draft("Made elsewhere"), files(), { provenance: prov() });
/** One ordinary edit in the project. */
const edit = (repo: Repo) => repo.updateSource(pid, first, { publisher: "Port" });
/** What the index says of that change: whether it counts as needing a rebuild, and whether search finds the source. */
const seen = async (h: IndexHandle) => ({ stale: await isIndexStale(lib.root, h.db, ring), found: search(h.db, { text: "elsewhere" }).total === 1 });
/** The fault: the index counts as current and does not hold the change. */
const HIDDEN = { stale: false, found: false };

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr897-"));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  pdf = join(tmp, "input.pdf");
  await writeFile(pdf, Buffer.from("%PDF-1.7\nhello\n%%EOF\n"));
  // Three sources on disk, indexed: the index is current.
  const h = track(new IndexHandle(lib.root));
  const repo = await repoOver(createIndexSink(h, { root: lib.root, keyRing: ring }));
  const project = (await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project;
  pid = project.id;
  folder = join(lib.root, project.folder);
  first = (await repo.createSource(pid, draft("Harbour ledger"), files(), { provenance: prov() })).source.id;
  for (const t of ["Salt marsh survey", "Tide tables"]) await repo.createSource(pid, draft(t), files(), { provenance: prov() });
  h.close();
});

afterEach(async () => {
  for (const h of handles.splice(0)) {
    try {
      h.close();
    } catch {
      // closed
    }
  }
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-897: a change made outside the app is not hidden by a later write through the sink", () => {
  it("the app has made its staleness check: an edit in the same project does not make the index count as current while it does not hold the change", async () => {
    const app = await openAsTheApp();
    expect(await isIndexStale(lib.root, app.h.db, ring)).toBe(false);
    // The app stays open across the change, as a running app does: its repository does not read the files again.
    await madeElsewhere();
    // Until the app writes, a staleness check sees the change.
    expect(await seen(app.h)).toEqual({ stale: true, found: false });
    await edit(app.repo);
    expect(await seen(app.h)).not.toEqual(HIDDEN);
  });

  it("the next open of the library finds the change, whatever the app wrote in that project meanwhile", async () => {
    const app = await openAsTheApp();
    await madeElsewhere();
    await edit(app.repo);
    app.h.close();
    const again = await openAsTheApp();
    expect(search(again.h.db, { text: "elsewhere" }).total).toBe(1);
    expect(search(again.h.db, { projectId: pid }).total).toBe(4);
  });

  it("the command-line tool makes no staleness check: one write of it in that project does not hide the change from the app's next open", async () => {
    await madeElsewhere();
    const tool = await openAsTheCommandLine();
    expect(await seen(tool.h)).toEqual({ stale: true, found: false });
    await edit(tool.repo);
    tool.h.close();
    const app = await openAsTheApp();
    expect(search(app.h.db, { text: "elsewhere" }).total).toBe(1);
  });

  it("a write the sink cannot place in a project refreshes every project's stamp: it does not hide the change either", async () => {
    const app = await openAsTheApp();
    await madeElsewhere();
    expect(await seen(app.h)).toEqual({ stale: true, found: false });
    await app.sink.removeSource("unknown-id");
    expect(await seen(app.h)).not.toEqual(HIDDEN);
  });

  it("a project folder put back from an earlier copy: a later write does not keep a source listed whose files are gone", async () => {
    const copy = join(tmp, "copy-of-P");
    await cp(folder, copy, { recursive: true });
    const before = await openAsTheCommandLine();
    await before.repo.createSource(pid, draft("Added later"), files(), { provenance: prov() });
    before.h.close();
    // Put back outside the app: "Added later" is no longer in the files.
    await rm(folder, { recursive: true, force: true });
    await cp(copy, folder, { recursive: true });
    const tool = await openAsTheCommandLine();
    expect(await isIndexStale(lib.root, tool.h.db, ring)).toBe(true);
    expect(search(tool.h.db, { text: "later" }).total).toBe(1);
    await edit(tool.repo);
    tool.h.close();
    const app = await openAsTheApp();
    expect(search(app.h.db, { text: "later" }).total).toBe(0);
  });

  // The bound of the fault: a project's stamp is refreshed by a write in that project, not by one in another.
  it("a write in another project leaves the change to be found", async () => {
    const app = await openAsTheApp();
    const other = (await app.repo.createProject({ name: "Q", governanceYaml: OPEN_GOV, encryption: { enabled: false } })).project.id;
    await madeElsewhere();
    await app.repo.createSource(other, draft("Kept apart"), files(), { provenance: prov() });
    expect(await seen(app.h)).not.toEqual(HIDDEN);
    app.h.close();
    const again = await openAsTheApp();
    expect(search(again.h.db, { text: "elsewhere" }).total).toBe(1);
  });
});
