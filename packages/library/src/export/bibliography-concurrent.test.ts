import { mkdir, readFile, readdir, realpath, rename, stat, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { IN_LIBRARY_TEXT } from "@ao/shared";
import { expect, it, vi } from "vitest";
import * as styles from "../citation/custom-styles.js";
import { shutdownSandbox } from "../citation/sandbox.js";
import * as atomic from "../fs/atomic.js";
import { InvalidInputError } from "../repo/errors.js";
import * as io from "../repo/io.js";
import { exportBibliography } from "./bibliography.js";
import { addSource, auditEvents, makeKit, makeProject, OPEN_GOV, type Kit } from "./test-kit.js";

const xml = `<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0" class="in-text">
  <info><title>Titles</title><id>https://example.invalid/styles/concurrent-titles</id></info>
  <citation><layout><text variable="title"/></layout></citation>
  <bibliography><layout><text variable="title"/></layout></bibliography>
</style>`;

// Release the real render results together, before any save can hold a repository
// turn or a shared folder. If one export fails, let all the others settle too.
async function saveTogether(work: { kit: Kit; project: { id: string }; sourceIds: string[]; dest?: string }[], style: string) {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  let rendered = 0;
  const render = styles.renderBibliographyIn;
  vi.spyOn(styles, "renderBibliographyIn").mockImplementation(async (...args) => {
    expect(work.some(({ kit }) => kit.repo["core"].inRunningTurn())).toBe(false);
    const body = await render(...args);
    if (++rendered === work.length) release();
    await ready;
    return body;
  });
  const settled = await Promise.allSettled(work.map(({ kit, project, sourceIds, dest }) =>
    exportBibliography(kit.repo, project.id, { sourceIds }, style, "text", dest).finally(release),
  ));
  const results = settled.map((reply) => {
    if (reply.status === "rejected") throw reply.reason;
    return reply.value;
  });
  expect(rendered).toBe(work.length);
  return results;
}

it.skipIf(!styles.bundleAvailable())("FR-963: concurrent bibliographies keep both files and audit each publication in its own write turn", async () => {
  const kit = await makeKit("ao-bib-concurrent-");
  try {
    const project = await makeProject(kit, OPEN_GOV, false, "Café");
    const style = await styles.addCustomStyle(kit.repo, project.id, xml);
    const a = await addSource(kit, project, { title: "Orchards" });
    const b = await addSource(kit, project, { title: "Rivers" });
    const c = await addSource(kit, project, { title: "Trails" });
    const dir = join(kit.lib.root, "Exports");
    const stem = `Café - bibliography - ${style} - modified 2026-11-10 0930`;
    const earlier = `${stem}.txt`.toUpperCase().normalize("NFD");
    await writeFile(join(dir, earlier), "Earlier work");

    // Every turn has its own stop signal. Observe the real queue, file operations and audit.
    const core = kit.repo["core"];
    const turns = new Map<AbortSignal | undefined, string[]>();
    function record(step: string) {
      const turn = core.inRunningTurn() ? core.turnStop() : undefined;
      const steps = turns.get(turn) ?? [];
      steps.push(step);
      turns.set(turn, steps);
    }

    const list = io.namesIn;
    vi.spyOn(io, "namesIn").mockImplementation((folder) => {
      if (folder === dir) record("list");
      return list(folder);
    });
    const publish = atomic.writeFileAtomic;
    vi.spyOn(atomic, "writeFileAtomic").mockImplementation(async (...args) => {
      await publish(...args);
      if (dirname(args[0]) === dir) record("published");
    });
    const audit = core.auditNow.bind(core);
    vi.spyOn(core, "auditNow").mockImplementation((state, event) => {
      if (event.action === "export.bibliography-started") record("started");
      if (event.action === "export.bibliography") record("audit");
      return audit(state, event);
    });

    const results = await saveTogether([
      { kit, project, sourceIds: [a.source.id] },
      { kit, project, sourceIds: [b.source.id, c.source.id] },
    ], style);
    const bodies = ["Orchards\n", "Rivers\nTrails\n"];
    expect(results.map((r) => r.content)).toEqual(bodies);
    const events = (await auditEvents(kit, project)).filter((e) => e.action === "export.bibliography");
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event.entity).toEqual({ type: "project", id: project.id });
      expect(event.decision).toEqual({ result: "allow" });
    }
    expect(events.map((e) => e.details)).toEqual(expect.arrayContaining([
      { saveId: expect.any(String), style, format: "text", exported: 1, withheld: 0 },
      { saveId: expect.any(String), style, format: "text", exported: 2, withheld: 0 },
    ]));
    expect(JSON.stringify(events).normalize("NFC")).not.toMatch(/Exports|Café|Orchards|Rivers|Trails/iu);
    expect(await kit.repo.verifyAudit(project.id)).toMatchObject({ ok: true, anchored: true });

    const names = [`${stem} (2).txt`, `${stem} (3).txt`];
    expect(await readFile(join(dir, earlier), "utf8")).toBe("Earlier work");
    expect.soft(results.map((r) => r.path).sort()).toEqual(names.map((name) => join(dir, name)));
    expect.soft(await Promise.all(results.map((r) => readFile(r.path!, "utf8")))).toEqual(bodies);
    expect.soft((await readdir(dir)).map((name) => name.normalize("NFC")).sort()).toEqual([...names, earlier.normalize("NFC")].sort());
    if (process.platform !== "win32") {
      for (const r of results) expect((await stat(r.path!)).mode & 0o777).toBe(0o600);
    }
    expect([...turns.values()]).toEqual([["started", "list", "published", "audit"], ["started", "list", "published", "audit"]]);
    expect(turns.has(undefined)).toBe(false);
  } finally {
    vi.restoreAllMocks();
    await shutdownSandbox();
    await kit.close();
  }
});

it.skipIf(!styles.bundleAvailable()).each([
  { kind: "intact", name: "Field 😀", prefix: "Field 😀" },
  { kind: "clipped", name: "Field 😀".slice(0, -1), prefix: "Field \uFFFD" },
])("FR-963: both bibliographies survive with the project name's emoji $kind", async ({ name, prefix }) => {
  const kit = await makeKit("ao-bib-unicode-");
  try {
    const project = await makeProject(kit, OPEN_GOV, false, name);
    const a = await addSource(kit, project, { title: "Orchids" });
    const b = await addSource(kit, project, { title: "Rivulets" });
    const results = await saveTogether([
      { kit, project, sourceIds: [a.source.id] },
      { kit, project, sourceIds: [b.source.id] },
    ], "apa");
    expect(results.map((r) => r.content)).toEqual([expect.stringContaining("Orchids"), expect.stringContaining("Rivulets")]);
    expect(kit.repo.getProject(project.id).name).toBe(name);
    const events = (await auditEvents(kit, project)).filter((e) => e.action === "export.bibliography");
    expect(events.map((e) => e.decision)).toEqual([{ result: "allow" }, { result: "allow" }]);
    expect(await kit.repo.verifyAudit(project.id)).toMatchObject({ ok: true, anchored: true });

    const dir = join(kit.lib.root, "Exports");
    const stem = `${prefix} - bibliography - apa - modified 2026-11-10 0930`;
    const names = [`${stem} (2).txt`, `${stem}.txt`];
    expect.soft((await readdir(dir)).sort()).toEqual(names);
    expect.soft(results.map((r) => r.path).sort()).toEqual(names.map((n) => join(dir, n)));
    expect.soft(await Promise.all(results.map((r) => readFile(r.path!, "utf8")))).toEqual(results.map((r) => r.content));
  } finally {
    vi.restoreAllMocks();
    await kit.close();
  }
});

const externalFolders = [
  { kind: "ordinary", folder: "outside" },
  { kind: "clipped emoji", folder: "outside 😀".slice(0, -1) },
];

it.skipIf(!styles.bundleAvailable()).each(externalFolders)("FR-963: a 234-byte external bibliography and its second copy both save and can move ($kind folder name)", async ({ folder }) => {
  const kit = await makeKit("ao-bib-long-");
  try {
    const name = "林".repeat(56);
    const project = await makeProject(kit, OPEN_GOV, false, name);
    const style = await styles.addCustomStyle(kit.repo, project.id, xml);
    const a = await addSource(kit, project, { title: "Meadows" });
    const b = await addSource(kit, project, { title: "Woodlands" });
    const dest = join(kit.tmp, folder);
    const stem = `${name} - bibliography - ${style} - modified 2026-11-10 0930`;
    const first = `${stem}.txt`;
    const second = `${stem} (2).txt`;
    expect([Buffer.byteLength(first), Buffer.byteLength(second)]).toEqual([234, 238]);
    // Some filesystems will accept even the second name with its 21-byte temp suffix.
    let expected = second;
    try {
      await writeFile(atomic.tempPathFor(join(kit.tmp, second)), "probe", { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENAMETOOLONG") throw error;
      expected = `${name} - bibliography - concurrent… - modified 2026-11-10 0930 (2).txt`;
    }
    const results = await saveTogether([
      { kit, project, sourceIds: [a.source.id], dest },
      { kit, project, sourceIds: [b.source.id], dest },
    ], style);
    expect(results.map((r) => r.content)).toEqual(["Meadows\n", "Woodlands\n"]);
    expect(results.map((r) => r.path).sort()).toEqual([join(dest, first), join(dest, expected)].sort());
    expect((await readdir(dest)).sort()).toEqual([first, expected].sort());
    const moved = join(kit.tmp, "copies");
    await mkdir(moved);
    for (const r of results) {
      expect(await readFile(r.path!, "utf8")).toBe(r.content);
      if (process.platform !== "win32") expect((await stat(r.path!)).mode & 0o777).toBe(0o600);
      const copy = join(moved, basename(r.path!));
      await atomic.copyFileAtomic(r.path!, copy);
      expect(await readFile(copy, "utf8")).toBe(r.content);
    }
    const events = (await auditEvents(kit, project)).filter((e) => e.action === "export.bibliography");
    expect(events.map((e) => e.decision)).toEqual([{ result: "allow" }, { result: "allow" }]);
    for (const event of events) expect(event.details).toEqual({ saveId: expect.any(String), style, format: "text", exported: 1, withheld: 0 });
    expect(await kit.repo.verifyAudit(project.id)).toMatchObject({ ok: true, anchored: true });
  } finally {
    vi.restoreAllMocks();
    await shutdownSandbox();
    await kit.close();
  }
});

function tooLong(file: string) {
  return Object.assign(new Error("Name too long"), { code: "ENAMETOOLONG", syscall: "open", path: atomic.tempPathFor(file) });
}

it("FR-963: an overflow skips folded original and shortened names and allows room for (10)", async () => {
  const kit = await makeKit("ao-bib-suffix-");
  try {
    const name = "Café" + "林".repeat(58);
    const project = await makeProject(kit, OPEN_GOV, false, name + "\uD83D");
    const dir = join(kit.lib.root, "Exports");
    const date = " - modified 2026-11-10 0930";
    const full = `${name}\uFFFD - bibliography - apa${date}`;
    const short = `${name}\uFFFD - bibliograph…${date}`;
    const previous = [`${full}.txt`, `${short} (2).txt`, `${full} (3).txt`];
    for (let i = 4; i <= 9; i++) previous.push(`${short} (${i}).txt`);
    const existing = previous.map((n) => n.toUpperCase().normalize("NFD"));
    for (const n of existing.slice(0, -1)) await writeFile(join(dir, n), n);
    const publish = atomic.writeFileAtomic;
    vi.spyOn(atomic, "writeFileAtomic").mockImplementation(async (file, ...args) => {
      if (file === join(dir, `${full} (2).txt`)) {
        const ninth = existing.at(-1)!;
        await writeFile(join(dir, ninth), ninth);
        kit.clock.now = new Date("2026-11-10T09:31:00Z");
        throw tooLong(file);
      }
      return publish(file, ...args);
    });
    const result = await exportBibliography(kit.repo, project.id, { sourceIds: [] }, "apa", "text");
    const expected = `${name}\uFFFD - bibliograp…${date} (10).txt`;
    expect(Buffer.byteLength(expected)).toBe(234);
    expect(result.path).toBe(join(dir, expected));
    expect(await readFile(result.path!, "utf8")).toBe(result.content);
    for (const n of existing) expect(await readFile(join(dir, n), "utf8")).toBe(n);
    expect((await auditEvents(kit, project)).filter((e) => e.action === "export.bibliography")).toHaveLength(1);
  } finally {
    vi.restoreAllMocks();
    await kit.close();
  }
});

it.each(externalFolders)("FR-963: only an oversized temp open retries once, with no success audit on failure ($kind folder name)", async ({ folder }) => {
  const kit = await makeKit("ao-bib-retry-");
  try {
    const name = "林".repeat(60) + "AB";
    const project = await makeProject(kit, OPEN_GOV, false, name);
    const dest = join(kit.tmp, folder);
    const full = join(dest, `${name} - bibliography - apa - modified 2026-11-10 0930`);
    const file = `${full}.html`;
    const fits = `${full}.txt`;
    expect([Buffer.byteLength(basename(file)), Buffer.byteLength(basename(fits))]).toEqual([235, 234]);
    const save = (format: "text" | "html") => exportBibliography(kit.repo, project.id, { sourceIds: [] }, "apa", format, dest);
    const publish = atomic.writeFileAtomic;
    const attempts: string[] = [];
    const retryError = new Error("Retry failed");
    let refusal: Error | undefined;
    vi.spyOn(atomic, "writeFileAtomic").mockImplementation(async (path, data, options) => {
      if (dirname(path) !== dest) return publish(path, data, options);
      attempts.push(path);
      if (refusal) throw attempts.length === 1 ? refusal : retryError;
      // Model a volume that accepts the original temp name.
      await writeFile(path, data, { flag: "wx", mode: options?.mode });
    });
    for (const [target, error] of [
      [file, Object.assign(tooLong(file), { code: "EACCES" })],
      [file, Object.assign(tooLong(file), { syscall: "rename" })],
      [file, tooLong(join(kit.tmp, basename(file)))],
      [file, tooLong(`${full}.HTML`)],
      [file, Object.assign(tooLong(file), { path: `${atomic.tempPathFor(file)}a` })],
      [fits, tooLong(fits)],
    ] as const) {
      attempts.length = 0;
      refusal = error;
      await expect(save(target === fits ? "text" : "html")).rejects.toBe(error);
      expect(attempts).toEqual([target]);
    }
    attempts.length = 0;
    // Preserve the retry if the failed open reports the supplied path verbatim.
    refusal = tooLong(file);
    await expect(save("html")).rejects.toBe(retryError);
    expect(attempts).toEqual([file, join(dest, `${name} - bibliography -… - modified 2026-11-10 0930.html`)]);
    expect(await readdir(dest)).toEqual([]);
    expect((await auditEvents(kit, project)).filter((e) => e.action === "export.bibliography")).toEqual([]);
    attempts.length = 0;
    refusal = undefined;
    expect((await save("html")).path).toBe(file);
    expect(attempts).toEqual([file]);
  } finally {
    vi.restoreAllMocks();
    await kit.close();
  }
});

it.skipIf(!styles.bundleAvailable())("FR-963: separate repositories keep every bibliography saved through two names for one external folder", async () => {
  const kits = await Promise.all(Array.from({ length: 5 }, () => makeKit("ao-shared-dest-")));
  try {
    const dest = join(kits[0]!.tmp, "shared");
    const alias = join(kits[0]!.tmp, "alias");
    await mkdir(dest);
    await symlink(dest, alias, "junction");
    const work = await Promise.all(kits.map(async (kit, i) => {
      const project = await makeProject(kit, OPEN_GOV, false, "Same");
      const title = `Independent ${i}`;
      const { source } = await addSource(kit, project, { title });
      return { kit, project, title, sourceIds: [source.id], dest: i % 2 ? alias : dest };
    }));
    const results = await saveTogether(work, "apa");
    for (const [i, { kit, project, title }] of work.entries()) {
      expect(results[i]!.content).toContain(title);
      const events = (await auditEvents(kit, project)).filter((e) => e.action === "export.bibliography");
      expect(events).toMatchObject([{
        projectId: project.id, decision: { result: "allow" },
        details: { style: "apa", format: "text", exported: 1, withheld: 0 },
      }]);
    }
    const stem = "Same - bibliography - apa - modified 2026-11-10 0930";
    const names = work.map((_, i) => `${stem}${i ? ` (${i + 1})` : ""}.txt`).sort();
    const folder = await realpath(dest);
    const paths = await Promise.all(results.map((r) => realpath(r.path!)));
    expect.soft(paths.sort()).toEqual(names.map((name) => join(folder, name)));
    expect.soft((await readdir(dest)).sort()).toEqual(names);
    expect(await Promise.all(results.map((r) => readFile(r.path!, "utf8")))).toEqual(results.map((r) => r.content));
  } finally {
    vi.restoreAllMocks();
    await Promise.all(kits.map((kit) => kit.close()));
  }
});

it.skipIf(!styles.bundleAvailable())("FR-963: a destination redirected into the project during rendering is refused before creating a folder", async () => {
  const kit = await makeKit("ao-redirect-");
  try {
    const project = await makeProject(kit);
    const { source } = await addSource(kit, project, { title: "Test study" });
    const outside = join(kit.tmp, "outside");
    const alias = join(kit.tmp, "alias");
    const inside = join(kit.lib.root, project.folder);
    await mkdir(outside);
    await symlink(outside, alias, "junction");
    const render = styles.renderBibliographyIn;
    const redirect = vi.spyOn(styles, "renderBibliographyIn").mockImplementation(async (...args) => {
      const body = await render(...args);
      await rename(alias, join(kit.tmp, "original"));
      await symlink(inside, alias, "junction");
      return body;
    });
    const outcome = await exportBibliography(kit.repo, project.id, { sourceIds: [source.id] }, "apa", "text", join(alias, "new"))
      .catch((error: unknown) => error);
    expect(redirect).toHaveBeenCalledOnce();
    expect.soft(outcome).toBeInstanceOf(InvalidInputError);
    expect.soft(outcome).toMatchObject({ message: IN_LIBRARY_TEXT.exportFile });
    expect.soft(await readdir(inside)).not.toContain("new");
    expect.soft(await readdir(outside)).toEqual([]);
    expect((await auditEvents(kit, project)).filter((e) => e.action === "export.bibliography")).toEqual([]);
  } finally {
    vi.restoreAllMocks();
    await kit.close();
  }
});
