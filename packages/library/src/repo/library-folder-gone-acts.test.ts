/**
 * FR-795 (7): in the seconds before the app notices that the library's folder was renamed away (or its disk pulled out),
 * an act must not make the folder again at its old place: an empty folder there would keep the library from being renamed
 * back. Each act here loses the library in the very step in which it makes its folder.
 */
import { existsSync, renameSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addCustomStyle } from "../citation/custom-styles.js";
import { captureBrowserPage } from "../capture/browser-capture.js";
import { capturePastedPage } from "../capture/page-capture.js";
import { exportBibliography } from "../export/bibliography.js";
import { OPEN_GOV, addSource, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { appendJobRecords } from "../job-journal.js";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { makeInside } from "./io.js";
import { setSchedule } from "./repo.js";

/** Told of each folder about to be made, before it is made. */
let beforeMkdir: ((path: string) => void) | undefined;
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const mkdir = ((path: string, opts?: never) => {
    beforeMkdir?.(String(path));
    return real.mkdir(path, opts);
  }) as typeof real.mkdir;
  return { ...real, default: { ...real, mkdir }, mkdir };
});

const GOV = OPEN_GOV.replace("downloader]", "downloader, page_fetch, browser_capture]");
const URL = "https://example.org/a-synthetic-page";
const STYLE = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0"><info><title>Synthetic</title><id>http://example.org/styles/synthetic-gone</id><updated>2026-01-01T00:00:00+00:00</updated></info><citation><layout><text variable="title"/></layout></citation><bibliography><layout><text variable="title"/></layout></bibliography></style>`;

let kit: Kit;
let p: Project;
let sourceId: string;
beforeEach(async () => {
  kit = await makeKit("ao-folder-gone-");
  p = await makeProject(kit, GOV);
  sourceId = (await addSource(kit, p, { title: "A synthetic article" })).source.id;
});
afterEach(async () => {
  beforeMkdir = undefined;
  await kit.close();
});

const page = async () =>
  ({ requestedUrl: URL, finalUrl: URL, browserVersion: "1.2.3.4", status: 200, redirects: 0, notes: [], title: "A page", png: tinyPng(), pngSize: { width: 64, height: 64 } }) as never;

const acts: Array<{ name: string; at: string; run: () => Promise<unknown> }> = [
  { name: "a new project", at: "Projects", run: () => kit.repo.createProject({ name: "Second", governanceYaml: GOV, encryption: { enabled: false } }) },
  { name: "a change of a project", at: ".tmp", run: () => setSchedule(kit.repo, p.id, { url: "https://www.tiktok.com/@synthetic", every: "daily", options: {} }) },
  { name: "a page fetched by its address", at: join(".tmp", "capture-"), run: () => capturePastedPage(kit.repo, p.id, URL, { fetch: page, stop: new AbortController().signal }) },
  { name: "a page saved with the extension", at: join(".tmp", "capture-"), run: () => captureBrowserPage(kit.repo, p.id, { url: URL, screenshotPng: tinyPng().toString("base64") }) },
  {
    name: "a line of the job journal",
    at: join("Projects", "*", "jobs"),
    run: () => appendJobRecords(kit.lib.root, kit.repo.getProject(p.id).folder, null, [{ v: 1, id: "j", projectId: p.id, kind: "capture.item", status: "queued", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]),
  },
  { name: "a citation style", at: "styles", run: () => addCustomStyle(kit.repo, p.id, STYLE) },
  { name: "a bibliography into the library's Exports", at: "Exports", run: () => exportBibliography(kit.repo, p.id, { sourceIds: [sourceId] }, "apa", "text") },
];

describe("FR-795 (7): the library's folder goes just before an act makes its folder", () => {
  for (const { name, at, run } of acts) {
    it(`${name}: refused as for a folder that is not there; nothing is made at the old place, and the library can be renamed back`, async () => {
      const root = kit.lib.root;
      const aside = join(kit.tmp, "Renamed");
      // The act's own folder: made anew here, so that it is this act that makes it.
      const own = at.replace("*", kit.repo.getProject(p.id).folder.split("/")[1]!);
      let gone = false;
      beforeMkdir = (path) => {
        if (gone || !path.startsWith(join(root, own))) return;
        gone = true;
        renameSync(root, aside);
      };
      const err = await run().then(() => undefined, (e: NodeJS.ErrnoException) => e);
      expect(gone, "the library went during the act").toBe(true);
      expect(existsSync(root), "made again at its old place").toBe(false);
      expect(err).toMatchObject({ code: "ENOENT" });
      renameSync(aside, root);
      expect((await readdir(join(root, "Projects"))).filter((n) => !n.startsWith("."))).toHaveLength(1);
    });
  }
});

describe("makeInside", () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "ao-make-inside-"));
  });
  afterEach(() => rm(tmp, { recursive: true, force: true }));

  it("makes the folders below the base with their mode, keeps those there, and refuses a file in the way", async () => {
    await makeInside(tmp, join(tmp, "a", "b"), 0o700);
    await makeInside(tmp, join(tmp, "a", "b"), 0o700);
    expect((await stat(join(tmp, "a", "b"))).mode & 0o777).toBe(0o700);
    await writeFile(join(tmp, "file"), "x");
    await expect(makeInside(tmp, join(tmp, "file"))).rejects.toMatchObject({ code: "EEXIST" });
    await expect(makeInside(tmp, join(tmp, "file", "c"))).rejects.toMatchObject({ code: "EEXIST" });
  });

  it("never makes the base; a folder outside the base is made with its parents", async () => {
    const base = join(tmp, "Gone");
    await expect(makeInside(base, join(base, "a", "b"))).rejects.toMatchObject({ code: "ENOENT" });
    await makeInside(base, base);
    expect(existsSync(base)).toBe(false);
    await mkdir(base);
    await makeInside(base, join(tmp, "Elsewhere", "x"));
    expect(existsSync(join(tmp, "Elsewhere", "x"))).toBe(true);
  });
});
