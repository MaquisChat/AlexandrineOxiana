import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { addCustomStyle, bundleAvailable } from "../citation/custom-styles.js";
import { shutdownSandbox } from "../citation/sandbox.js";
import * as atomic from "../fs/atomic.js";
import * as io from "../repo/io.js";
import { exportBibliography } from "./bibliography.js";
import { addSource, auditEvents, makeKit, makeProject, OPEN_GOV } from "./test-kit.js";

const xml = `<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0" class="in-text">
  <info><title>Titles</title><id>https://example.invalid/styles/concurrent-titles</id></info>
  <citation><layout><text variable="title"/></layout></citation>
  <bibliography><layout><text variable="title"/></layout></bibliography>
</style>`;

it.skipIf(!bundleAvailable())("FR-963: concurrent bibliographies keep both files and audit each publication in its own write turn", async () => {
  const kit = await makeKit("ao-bib-concurrent-");
  try {
    const project = await makeProject(kit, OPEN_GOV, false, "Café");
    const style = await addCustomStyle(kit.repo, project.id, xml);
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
      return turn;
    }

    // Outside the queue, let both reads finish before either writer can publish.
    // Never hold a running turn waiting for a second turn that cannot start yet.
    let release!: () => void;
    const bothListed = new Promise<void>((resolve) => { release = resolve; });
    let listed = 0;
    const list = io.namesIn;
    vi.spyOn(io, "namesIn").mockImplementation(async (folder) => {
      const names = await list(folder);
      if (folder === dir) {
        if (++listed === 2) release();
        if (!record("list")) await bothListed;
      }
      return names;
    });
    const publish = atomic.writeFileAtomic;
    vi.spyOn(atomic, "writeFileAtomic").mockImplementation(async (...args) => {
      await publish(...args);
      if (dirname(args[0]) === dir) record("published");
    });
    const audit = core.auditNow.bind(core);
    vi.spyOn(core, "auditNow").mockImplementation((state, event) => {
      if (event.action === "export.bibliography") record("audit");
      return audit(state, event);
    });

    const save = (sourceIds: string[]) => exportBibliography(kit.repo, project.id, { sourceIds }, style, "text").finally(release);
    const results = await Promise.all([save([a.source.id]), save([b.source.id, c.source.id])]);
    const bodies = ["Orchards\n", "Rivers\nTrails\n"];
    expect(results.map((r) => r.content)).toEqual(bodies);
    const events = (await auditEvents(kit, project)).filter((e) => e.action === "export.bibliography");
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event.entity).toEqual({ type: "project", id: project.id });
      expect(event.decision).toEqual({ result: "allow" });
    }
    expect(events.map((e) => e.details)).toEqual(expect.arrayContaining([
      { style, format: "text", exported: 1, withheld: 0 },
      { style, format: "text", exported: 2, withheld: 0 },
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
    expect([...turns.values()]).toEqual([["list", "published", "audit"], ["list", "published", "audit"]]);
    expect(turns.has(undefined)).toBe(false);
  } finally {
    vi.restoreAllMocks();
    await shutdownSandbox();
    await kit.close();
  }
});
