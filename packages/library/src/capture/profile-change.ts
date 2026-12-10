import { aborted } from "node:util";
import type { ProfileFieldsChanged } from "@ao/shared";
import type { Repo } from "../repo/repo.js";
import { readAssetText } from "../source-actions.js";

interface SnapshotFields {
  displayName?: string;
  bio?: string;
  links: ReadonlySet<string>;
}

function snapshotFields(text: string): SnapshotFields {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The parser's message can quote the profile text.
    throw new Error("Invalid profile snapshot");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid profile snapshot");
  const { displayName, bio, links = [] } = value as Record<string, unknown>;
  if ((displayName !== undefined && typeof displayName !== "string") || (bio !== undefined && typeof bio !== "string") ||
      !Array.isArray(links) || links.some((link) => typeof link !== "string")) throw new Error("Invalid profile snapshot");
  return { displayName, bio, links: new Set(links) };
}

/** Release already-read snapshot fields even if the next filesystem operation takes time to stop. */
function readWhileActive<T>(stop: AbortSignal, read: () => Promise<T>): Promise<T> {
  stop.throwIfAborted();
  const pending = read();
  return Promise.race([pending, aborted(stop, pending).then((): never => { throw stop.reason; })]);
}

/** Compare the latest two dated profile snapshots using the repository's locked-project checks. */
export async function profileFieldsChanged(repo: Repo, projectId: string, profileSourceId: string, signal?: AbortSignal): Promise<ProfileFieldsChanged> {
  const locking = repo.lockStopOf(projectId);
  const stop = signal ? AbortSignal.any([locking, signal]) : locking;
  const { assets } = await readWhileActive(stop, () => repo.getSourceRecordWithAssets(projectId, profileSourceId));
  stop.throwIfAborted();
  // Assets are appended. Prefer the most recently added snapshot when capture times tie.
  const [latest, previous] = assets.flatMap((asset) => {
    const at = asset.metadata?.capturedAt;
    return asset.role === "derived" && asset.kind === "profile-snapshot" && asset.status !== "destroyed" && at
      ? [{ id: asset.id, at: Date.parse(at) }]
      : [];
  }).reverse().sort((a, b) => b.at - a.at);
  if (!latest || !previous) return {};

  const readSnapshot = async (id: string) => {
    const text = await readWhileActive(stop, () => readAssetText(repo, projectId, profileSourceId, id, stop));
    stop.throwIfAborted();
    return snapshotFields(text);
  };
  const current = await readSnapshot(latest.id);
  const before = await readSnapshot(previous.id);
  stop.throwIfAborted();

  const changed: ProfileFieldsChanged = {};
  if (current.displayName !== before.displayName) changed.name = true;
  if (current.bio !== before.bio) changed.bio = true;
  if (current.links.size !== before.links.size || [...current.links].some((link) => !before.links.has(link))) changed.links = true;
  return changed;
}
