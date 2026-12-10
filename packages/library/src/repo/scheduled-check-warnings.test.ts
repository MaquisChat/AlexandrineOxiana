import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SCHEDULED_CHECK_FAILED_WARNING as warning } from "@ao/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeKit, makeProject, OPEN_GOV, type Kit } from "../export/test-kit.js";
import { pauseSchedule, projectWarnings, recordScheduleOutcome, removeSchedule, resumeSchedule, setSchedule } from "./repo.js";
import * as schedules from "./schedules.js";

let kit: Kit;
beforeEach(async () => { kit = await makeKit(); });
afterEach(async () => { vi.restoreAllMocks(); await kit.close(); });
const input = { every: "daily", options: {}, url: "https://www.youtube.com/@study" } as const;

it("projectWarnings has scheduled-check-failed after a refused check; not after a later completed one, a pause or a removal", async () => {
  const { id } = await makeProject(kit);
  const { repo } = kit;
  const sch = await setSchedule(repo, id, input);
  const at = kit.clock.now.toISOString();
  const warnings = () => projectWarnings(repo, id);
  expect(await warnings()).not.toContain(warning);
  await recordScheduleOutcome(repo, id, sch.id, { kind: "refused", at, reason: "Private refusal" });
  expect(await warnings()).toContain(warning);
  await pauseSchedule(repo, id, sch.id);
  expect(await warnings()).not.toContain(warning);
  await resumeSchedule(repo, id, sch.id);
  expect(await warnings()).toContain(warning);
  await recordScheduleOutcome(repo, id, sch.id, { kind: "completed", at, created: 1, removed: 0, back: 0, edited: 0, notSaved: 0, runId: "completed" });
  expect(await warnings()).not.toContain(warning);
  await recordScheduleOutcome(repo, id, sch.id, { kind: "failed", at, code: "FAILED" });
  expect(await warnings()).toContain(warning);
  await removeSchedule(repo, id, sch.id);
  expect(await warnings()).not.toContain(warning);
});

it("unreadable and newer schedules contribute no warning", async () => {
  const { id, folder } = await makeProject(kit);
  const file = join(kit.lib.root, folder, "schedules.json");
  for (const data of ["{", JSON.stringify({ formatVersion: 2 })]) {
    await writeFile(file, data);
    expect(await projectWarnings(kit.repo, id)).not.toContain(warning);
  }
});

it("reads schedules only while the project is unlocked, including a pending lock", async () => {
  const { id } = await makeProject(kit, OPEN_GOV, true);
  const read = vi.spyOn(schedules, "listSchedules");
  await projectWarnings(kit.repo, id);
  expect(read).toHaveBeenCalledTimes(1);
  const pending = vi.spyOn(kit.repo, "lockPending").mockReturnValue(true);
  await projectWarnings(kit.repo, id);
  pending.mockRestore();
  await kit.repo.lockProject(id);
  await projectWarnings(kit.repo, id);
  expect(read).toHaveBeenCalledTimes(1);
});
