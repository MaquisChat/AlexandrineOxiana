// Runs stripHtml for one snapshot in the cleaner process (R101 N2, FR-928); helper-host.mjs caps its heap, the service its time.
import { parentPort, workerData } from "node:worker_threads";
import { SnapshotRefused, stripHtml } from "./html-strip.mjs";

try {
  parentPort.postMessage({ ok: true, html: stripHtml(workerData.html) });
} catch (err) {
  parentPort.postMessage({ ok: false, refused: err instanceof SnapshotRefused, reason: err instanceof SnapshotRefused ? err.message : undefined });
}
