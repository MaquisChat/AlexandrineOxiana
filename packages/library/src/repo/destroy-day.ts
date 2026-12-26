/**
 * FR-1065 (fault 22): the day from which raw data may be destroyed. A destruction cannot be taken back, and in a synced
 * folder an older rules file can come back over a newer one. So with several computers the day in the file counts only
 * together with the day that the log names for the rules saved last.
 */
import { AuditStore } from "./audit-store.js";
import { isDue } from "../retention-date.js";
import { noteDevices, severalComputers, type ProjectState, type RepoCore } from "./state.js";

/**
 * The day that counts, given the one the rules file names: that one, or, once it has passed and several computers use the
 * library, the later day of the rules saved last (since the project was restored, if it was). Null: nothing is due, because
 * those rules name no day, or because an older version of the app saved them, which does not record it, after a save that
 * did. While no save recorded a day, the file's counts.
 */
export async function destroyDay(core: RepoCore, st: ProjectState, inFile: string | null, now: Date, tz: string): Promise<string | null> {
  if (!inFile || !isDue(inFile, now, tz)) return inFile;
  const { events } = await AuditStore.readMatching(st.audit.dir, ['"project.governance"', '"project.restored"']);
  noteDevices(core, events);
  if (!severalComputers(core)) return inFile;
  let stated: string | null | undefined;
  for (const e of events) {
    if (e.action === "project.restored") stated = undefined;
    else if (e.details?.op === "project.governance" && e.decision?.result !== "deny") {
      const day = e.details.destroyAfter;
      stated = day === null || typeof day === "string" ? day : stated === undefined ? undefined : null;
    }
  }
  if (stated === undefined) return inFile;
  return stated === null || !isDue(stated, now, tz) || stated > inFile ? stated : inFile;
}
