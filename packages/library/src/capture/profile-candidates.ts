import { classifyUrl } from "@ao/core";
import type { ProfileCandidateView } from "@ao/shared";
import { readRuns } from "../lists/run-journal.js";
import type { Repo } from "../repo/repo.js";
import { scheduledOptions } from "../repo/schedules.js";

/** Only runs still in this project's journal. readRuns supplies the current records, newest first. */
export async function profileCandidates(repo: Repo, projectId: string): Promise<ProfileCandidateView[]> {
  const candidates: ProfileCandidateView[] = [];
  const seen = new Set<string>();
  for (const { record: { run, createdAt } } of await readRuns(repo, projectId)) {
    const { canonicalUrl: url, platform, kind } = classifyUrl(run.url);
    if (platform === "other" || (kind !== "profile" && kind !== "playlist") || seen.has(url)) continue;
    seen.add(url);
    // Captures can be bounded and carry extra journal fields. Use only options a schedule can store.
    try {
      const { until: _until, maxItems: _maxItems, ...capture } = run.options;
      const options = scheduledOptions(capture);
      candidates.push({ url, platform, title: run.title, lastCapturedAt: createdAt, options });
    } catch (err) {
      // An option this version cannot repeat makes only this candidate unavailable.
      if (!(err instanceof TypeError)) throw err;
    }
  }
  return candidates;
}
