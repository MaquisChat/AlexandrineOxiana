// Launched from a file: `--import tsx` loads the library from its TypeScript source.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { KeyRing, createIndexSink, deviceDeps, openIndexChecked, openLibrary, openRepo } from "../packages/library/src/index.ts";
import { stripHtmlSnapshot } from "../packages/library/src/capture/browser-capture.ts";

const o = JSON.parse(process.env.AO_E2E_PLANT);
const lib = await openLibrary(o.libraryPath, deviceDeps(o.configDir));
const checked = await openIndexChecked(lib.root);
const ring = new KeyRing();
try {
  const repo = await openRepo(lib, ring, { index: createIndexSink(checked.handle, { root: lib.root, keyRing: ring }) });
  const original = join(o.root, "older-snapshot.html");
  await writeFile(original, await stripHtmlSnapshot(o.html));
  const address = new URL("https://estuary.example.invalid/old-tide-notes");
  const title = (value) => ({ variants: [{ lang: "und", kind: "original", value }] });
  const made = await repo.createSource(o.projectId, {
    projectIds: [o.projectId], type: "webpage", title: title(address.hostname + address.pathname), creators: [],
    identifiers: { url: address.href, platform: "other" }, caseAttributes: {}, availability: { status: "available" },
    collectionIds: [], tagIds: [], participantIds: [],
  }, [{ path: original, role: "original", handling: "copy", kind: "html-snapshot", ext: "html", mime: "text/html" }], {
    provenance: {
      captureMethod: "browser_capture", capturedAt: new Date().toISOString(), originalUrl: address.href,
      tool: { name: "ao-browser-extension", version: "1" }, fileHashes: {}, legal: { status: "unknown" },
      identifiable: false, access: "signed-in-session",
    },
    fieldEvidence: [],
  });
  await repo.recheckSource(o.projectId, made.source.id);
  await repo.updateSource(o.projectId, made.source.id, { title: title(o.editedTitle), creators: [o.editedCreator] });
  process.stdout.write(made.source.id);
} finally {
  checked.handle.close();
  await lib.close();
}
