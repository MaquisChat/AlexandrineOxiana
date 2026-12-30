/**
 * Scheduled profile checks (Phase 2, stage 1, Task 2): a project's schedules, kept in `<Project>/schedules.json`
 * (0600) or, in an encrypted project, sealed whole in `schedules.json.enc`; every change one governed, audited change
 * through `runMutation` whose audit entry names the schedule, its platform, its interval and an outcome's kind only.
 */
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuditEvent, Project } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import { DEID_GOV, FAST, OPEN_GOV, PASS, auditEvents, makeKit, makeProject, plainOf, type Kit } from "../export/test-kit.js";
import { openLibrary } from "../library.js";
import { plainReason } from "../capture/errors.js";
import { checkCaptureAllowed } from "../source-actions.js";
import { InvalidInputError, NotFoundError, PolicyDeniedError, ProjectLockedError, ReadOnlyLibraryError } from "./errors.js";
import { encryptBytes, openLine } from "./io.js";
import {
  listSchedules,
  pauseSchedule,
  projectDataKey,
  recordScheduleAttempt,
  recordScheduleOutcome,
  removeSchedule,
  resumeSchedule,
  setSchedule,
  type Repo,
} from "./repo.js";
import { SchedulesNewerError, type ScheduleInput } from "./schedules.js";
import { SimulatedCrash, openTestRepo, seams, type CrashPoint } from "./testing.js";

const HANDLE = "fake.dancer";
const IG = `https://www.instagram.com/${HANDLE}/`;
/** The same profile, spelled another way. */
const IG_OTHER = `https://instagram.com/${HANDLE}?igsh=Zm9vYmFy`;
const TITLE = "Fake Dancer Studio Title";
const BASIS = "Public task Art. 6(1)(e) basis-QX";
const REASON = "Protocol expired on 2026-12-01";

const input = (over: Partial<ScheduleInput> = {}): ScheduleInput => ({
  url: IG,
  every: "weekly",
  options: { since: "2026-01-01", contentTypes: ["posts", "reels"] },
  legalBasis: BASIS,
  title: TITLE,
  ...over,
});

let kit: Kit;
beforeEach(async () => {
  seams.crashAt = undefined;
  kit = await makeKit("ao-schedules-");
});
afterEach(async () => {
  seams.crashAt = undefined;
  await kit.close();
});

const folderOf = (p: Project) => join(kit.lib.root, kit.repo.getProject(p.id).folder);
const fileOf = (p: Project, encrypted = false) => join(folderOf(p), encrypted ? "schedules.json.enc" : "schedules.json");
const scheduleFiles = async (p: Project) => (await readdir(folderOf(p))).filter((n) => n.startsWith("schedules")).sort();
const opOf = (e: AuditEvent) => (e.details as { op?: string } | undefined)?.op;
const detailKeys = (e: AuditEvent) => Object.keys(e.details ?? {}).sort();
/** Nothing that names the profile, its title, the legal basis or a reason text. */
function expectNothingIdentifying(events: AuditEvent[]) {
  const text = JSON.stringify(events);
  for (const s of ["instagram.com", HANDLE, TITLE, BASIS, REASON, "Protocol expired"]) expect(text, s).not.toContain(s);
}
async function since(p: Project, n: number) {
  return (await auditEvents(kit, p)).slice(n);
}

describe("schedules inside the project", () => {
  it("setSchedule is governed and audited: one allow event with op schedule.set and details {platform, every} only", async () => {
    const p = await makeProject(kit);
    const n = (await auditEvents(kit, p)).length;
    const s = await setSchedule(kit.repo, p.id, input({ url: IG_OTHER }));
    expect(s).toMatchObject({ url: IG, platform: "instagram", every: "weekly", title: TITLE, legalBasis: BASIS, paused: false, setAt: kit.clock.now.toISOString() });
    expect(s.options).toEqual({ since: "2026-01-01", contentTypes: ["posts", "reels"] });
    expect(s.lastAttempt).toBeUndefined();
    expect(s.lastOutcome).toBeUndefined();
    const events = await since(p, n);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: "store", decision: { result: "allow" }, entity: { type: "schedule", id: s.id }, details: { op: "schedule.set", platform: "instagram", every: "weekly" } });
    // Besides the op, the platform and the interval: only the transaction's own bookkeeping.
    expect(detailKeys(events[0]!)).toEqual(["changes", "every", "op", "platform", "txn"]);
    expectNothingIdentifying(events);
    expect(await listSchedules(kit.repo, p.id)).toEqual([s]);
    // It holds handles: 0600 (R19). Not in project.json.
    expect((await stat(fileOf(p))).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(fileOf(p), "utf8"))).toEqual({ formatVersion: 1, schedules: [s] });
    const projectJson = await readFile(join(folderOf(p), "project.json"), "utf8");
    expect(projectJson).not.toContain("instagram.com");
    expect(projectJson).not.toContain(HANDLE);
  });

  it("each of pause, resume, remove, attempt and outcome is one audited change with its op", async () => {
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input());
    const all: AuditEvent[] = [];
    const step = async <T>(op: string, run: () => Promise<T>, keys = ["changes", "op", "txn"]): Promise<T> => {
      const n = (await auditEvents(kit, p)).length;
      const out = await run();
      const events = await since(p, n);
      expect(events, op).toHaveLength(1);
      expect(events[0], op).toMatchObject({ action: "store", decision: { result: "allow" }, entity: { type: "schedule", id: s.id }, details: { op } });
      expect(detailKeys(events[0]!), op).toEqual(keys);
      all.push(...events);
      return out;
    };

    kit.clock.now = new Date("2026-11-11T08:00:00.000Z");
    const paused = await step("schedule.pause", () => pauseSchedule(kit.repo, p.id, s.id));
    expect(paused.paused).toBe(true);
    kit.clock.now = new Date("2026-11-12T08:00:00.000Z");
    const resumed = await step("schedule.resume", () => resumeSchedule(kit.repo, p.id, s.id));
    expect(resumed).toMatchObject({ paused: false, resumedAt: "2026-11-12T08:00:00.000Z" });
    const attempted = await step("schedule.attempt", () => recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "now", runId: "run-1" }));
    expect(attempted.lastAttempt).toEqual({ at: "2026-11-12T08:00:00.000Z", trigger: "now", runId: "run-1" });
    const o = { kind: "refused", at: "2026-11-12T08:00:01.000Z", reason: REASON } as const;
    const recorded = await step("schedule.outcome", () => recordScheduleOutcome(kit.repo, p.id, s.id, o), ["changes", "op", "outcome", "txn"]);
    expect(recorded.lastOutcome).toEqual(o);
    expect(recorded.lastAttempt).toEqual(attempted.lastAttempt); // without `attempt`, the attempt is left as it was
    expect(all.at(-1)!.details).toMatchObject({ outcome: "refused" });
    expect(await listSchedules(kit.repo, p.id)).toEqual([recorded]);
    await step("schedule.remove", () => removeSchedule(kit.repo, p.id, s.id));
    expect(await listSchedules(kit.repo, p.id)).toEqual([]);
    expectNothingIdentifying(all);

    // A change for a schedule that is not there: NotFoundError, nothing written, no event.
    const n = (await auditEvents(kit, p)).length;
    const bytes = await readFile(fileOf(p));
    for (const run of [
      () => pauseSchedule(kit.repo, p.id, s.id),
      () => resumeSchedule(kit.repo, p.id, s.id),
      () => removeSchedule(kit.repo, p.id, s.id),
      () => recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "scheduled", runId: "run-2" }),
      () => recordScheduleOutcome(kit.repo, p.id, s.id, o),
    ]) await expect(run()).rejects.toBeInstanceOf(NotFoundError);
    expect(await readFile(fileOf(p))).toEqual(bytes);
    expect(await since(p, n)).toEqual([]);
  });

  it("FR-939: an outcome recovered from a run's journal is written only while that run is the last attempt's and has none; otherwise nothing is written, no event", async () => {
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input());
    await recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "scheduled", runId: "run-1" });
    const o = (runId: string) => ({ kind: "completed", at: kit.clock.now.toISOString(), runId, created: 1, removed: 0, back: 0, edited: 0, notSaved: 0 }) as const;
    const refused = async (runId: string) => {
      const n = (await auditEvents(kit, p)).length;
      const bytes = await readFile(fileOf(p));
      await expect(recordScheduleOutcome(kit.repo, p.id, s.id, o(runId), undefined, runId)).rejects.toBeInstanceOf(NotFoundError);
      expect(await readFile(fileOf(p))).toEqual(bytes);
      expect(await since(p, n)).toEqual([]);
    };
    // A newer check's attempt meanwhile, then its outcome: neither is written over.
    kit.clock.now = new Date(kit.clock.now.getTime() + 60_000);
    await recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "now", runId: "run-2" });
    await refused("run-1");
    expect((await recordScheduleOutcome(kit.repo, p.id, s.id, o("run-2"), undefined, "run-2")).lastOutcome).toEqual(o("run-2"));
    await refused("run-1");
    await refused("run-2");
  });

  it("an attempt or an outcome of the wrong shape is refused; nothing written, no event", async () => {
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input());
    const n = (await auditEvents(kit, p)).length;
    const bytes = await readFile(fileOf(p));
    const bad: Array<() => Promise<unknown>> = [
      () => recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "later" as "now", runId: "r" }),
      () => recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "now", runId: "" }),
      () => recordScheduleOutcome(kit.repo, p.id, s.id, { kind: "gone", at: "2026-11-10T09:30:00.000Z" } as never),
      () => recordScheduleOutcome(kit.repo, p.id, s.id, { kind: "refused", at: "2026-11-10T09:30:00.000Z" } as never),
      () => recordScheduleOutcome(kit.repo, p.id, s.id, { kind: "failed", at: "not a time", code: "X" }),
      () => recordScheduleOutcome(kit.repo, p.id, s.id, { kind: "completed", at: "2026-11-10T09:30:00.000Z", runId: "r", created: -1, removed: 0, back: 0, edited: 0, notSaved: 0 }),
      () => recordScheduleOutcome(kit.repo, p.id, s.id, { kind: "stopped", at: "2026-11-10T09:30:00.000Z", runId: "r" }, { trigger: "soon" as "now" }),
    ];
    for (const run of bad) await expect(run()).rejects.toBeInstanceOf(TypeError);
    expect(await readFile(fileOf(p))).toEqual(bytes);
    expect(await since(p, n)).toEqual([]);
  });

  it("kept across a reopen; a second set of the same profile (another spelling) replaces it and keeps lastAttempt", async () => {
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input());
    await recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "scheduled", runId: "run-1" });
    const done = { kind: "completed", at: "2026-11-10T10:00:00.000Z", runId: "run-1", created: 3, removed: 1, back: 0, edited: 2, notSaved: 0, profile: { bio: true } } as const;
    const before = await recordScheduleOutcome(kit.repo, p.id, s.id, done);
    await kit.reopen();
    expect(await listSchedules(kit.repo, p.id)).toEqual([before]);

    kit.clock.now = new Date("2026-11-20T12:00:00.000Z");
    const again = await setSchedule(kit.repo, p.id, { url: IG_OTHER, every: "daily", options: { metadataOnly: true }, title: "Another title" });
    expect(again).toEqual({
      id: s.id,
      url: IG,
      platform: "instagram",
      title: "Another title",
      every: "daily",
      options: { metadataOnly: true },
      setAt: "2026-11-20T12:00:00.000Z",
      paused: false,
      lastAttempt: { at: "2026-11-10T09:30:00.000Z", trigger: "scheduled", runId: "run-1" },
      lastOutcome: done,
    });
    expect(await listSchedules(kit.repo, p.id)).toEqual([again]);
    await kit.reopen();
    expect(await listSchedules(kit.repo, p.id)).toEqual([again]);
  });

  it("refuses until and maxItems, a post link, an unsupported site; nothing written, no event", async () => {
    const p = await makeProject(kit);
    const n = (await auditEvents(kit, p)).length;
    await expect(setSchedule(kit.repo, p.id, input({ options: { until: "2026-02-01" } as never }))).rejects.toBeInstanceOf(TypeError);
    await expect(setSchedule(kit.repo, p.id, input({ options: { maxItems: 10 } as never }))).rejects.toBeInstanceOf(TypeError);
    await expect(setSchedule(kit.repo, p.id, input({ options: { quality: "4k" } as never }))).rejects.toBeInstanceOf(TypeError);
    await expect(setSchedule(kit.repo, p.id, input({ every: "monthly" as never }))).rejects.toBeInstanceOf(TypeError);
    for (const url of ["https://www.instagram.com/p/ABCdef123/", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://example.com/fake.dancer"]) {
      const err = await setSchedule(kit.repo, p.id, input({ url })).catch((e: unknown) => e);
      expect(err, url).toBeInstanceOf(InvalidInputError);
      expect((err as Error).message).toBe(plainReason("UNSUPPORTED_URL"));
    }
    expect(await scheduleFiles(p)).toEqual([]);
    expect(await since(p, n)).toEqual([]);
    expect(await listSchedules(kit.repo, p.id)).toEqual([]);
    // A YouTube channel, a playlist and a TikTok profile are profiles a check can read.
    const yt = await setSchedule(kit.repo, p.id, input({ url: "https://www.youtube.com/@somechannel/videos" }));
    const pl = await setSchedule(kit.repo, p.id, input({ url: "https://www.youtube.com/playlist?list=PL1234567890" }));
    const tt = await setSchedule(kit.repo, p.id, input({ url: "https://www.tiktok.com/@someone" }));
    expect([yt.platform, pl.platform, tt.platform]).toEqual(["youtube", "youtube", "tiktok"]);
    expect((await listSchedules(kit.repo, p.id)).map((x) => x.id)).toEqual([yt.id, pl.id, tt.id]);
  });

  it("a set without a legal basis where the rules need one and give no default is refused and audited (PolicyDeniedError)", async () => {
    const needs = DEID_GOV.replace("requireLegalBasis: false", "requireLegalBasis: true");
    const p = await makeProject(kit, needs);
    const n = (await auditEvents(kit, p)).length;
    for (const legalBasis of [undefined, "   "]) {
      const err = await setSchedule(kit.repo, p.id, input({ legalBasis })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PolicyDeniedError);
    }
    const denied = await since(p, n);
    expect(denied).toHaveLength(2);
    for (const e of denied) expect(e).toMatchObject({ action: "store", decision: { result: "deny" }, details: { op: "schedule.set" } });
    expectNothingIdentifying(denied);
    expect(await scheduleFiles(p)).toEqual([]);
    // With a legal basis: allowed.
    const s = await setSchedule(kit.repo, p.id, input());
    expect(s.legalBasis).toBe(BASIS);

    // The rules' own default for social-media data stands in for one not given.
    const withDefault = await makeProject(kit, needs.replace("requireLegalBasis: true", 'requireLegalBasis: true\n  defaultLegalBasis:\n    social-media: "public task (Art. 6(1)(e))"'));
    const d = await setSchedule(kit.repo, withDefault.id, input({ legalBasis: undefined }));
    expect(d.legalBasis).toBeUndefined();
    expect(await listSchedules(kit.repo, withDefault.id)).toEqual([d]);
  });

  it("an encrypted project's schedules file holds no address in the clear; locked: listSchedules throws ProjectLockedError", async () => {
    const p = await makeProject(kit, OPEN_GOV, true);
    const s = await setSchedule(kit.repo, p.id, input());
    await recordScheduleOutcome(kit.repo, p.id, s.id, { kind: "refused", at: "2026-11-10T09:30:00.000Z", reason: REASON }, { trigger: "scheduled" });
    expect(await scheduleFiles(p)).toEqual(["schedules.json.enc"]);
    const raw = await readFile(fileOf(p, true));
    for (const t of ["instagram.com", HANDLE, TITLE, BASIS, REASON, "formatVersion"]) expect(raw.includes(Buffer.from(t)), t).toBe(false);
    expect((await stat(fileOf(p, true))).mode & 0o777).toBe(0o600);
    const plain = JSON.parse((await plainOf(kit, p, `${kit.repo.getProject(p.id).folder}/schedules.json.enc`)).toString("utf8")) as { formatVersion: number; schedules: Array<{ url: string }> };
    expect(plain.formatVersion).toBe(1);
    expect(plain.schedules.map((x) => x.url)).toEqual([IG]);
    // Neither project.json, the change log nor the audit log holds them in the clear.
    const clear = [await readFile(join(folderOf(p), "project.json"))];
    for (const dir of ["changes", "audit"]) for (const f of await readdir(join(folderOf(p), dir))) clear.push(await readFile(join(folderOf(p), dir, f)));
    for (const b of clear) for (const t of ["instagram.com", HANDLE, TITLE, BASIS, REASON]) expect(b.includes(Buffer.from(t)), t).toBe(false);

    const read = await listSchedules(kit.repo, p.id);
    expect(read.map((x) => x.url)).toEqual([IG]);
    // What a read hands out is the caller's own copy: changing it changes nothing kept.
    read[0]!.url = "changed";
    expect((await listSchedules(kit.repo, p.id))[0]!.url).toBe(IG);

    // Locked: nothing of them can be read (no copy kept from the reads above) and nothing written.
    await kit.repo.lockProject(p.id);
    await expect(listSchedules(kit.repo, p.id)).rejects.toBeInstanceOf(ProjectLockedError);
    const bytes = await readFile(fileOf(p, true));
    for (const run of [
      () => setSchedule(kit.repo, p.id, input()),
      () => pauseSchedule(kit.repo, p.id, s.id),
      () => resumeSchedule(kit.repo, p.id, s.id),
      () => removeSchedule(kit.repo, p.id, s.id),
      () => recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "now", runId: "r" }),
      () => recordScheduleOutcome(kit.repo, p.id, s.id, { kind: "failed", at: "2026-11-10T09:30:00.000Z", code: "X" }),
    ]) await expect(run()).rejects.toBeInstanceOf(ProjectLockedError);
    expect(await readFile(fileOf(p, true))).toEqual(bytes);
    await kit.repo.unlockProject(p.id, PASS);
    expect((await listSchedules(kit.repo, p.id)).map((x) => x.id)).toEqual([s.id]);
  });

  it("a locked encrypted project with no schedules file: listSchedules throws ProjectLockedError, never an empty list", async () => {
    // With a file there, the key's own check refuses a locked read too; with none, only the check before the read does.
    const p = await makeProject(kit, OPEN_GOV, true);
    expect(await scheduleFiles(p)).toEqual([]);
    expect(await listSchedules(kit.repo, p.id)).toEqual([]);
    await kit.repo.lockProject(p.id);
    await expect(listSchedules(kit.repo, p.id)).rejects.toBeInstanceOf(ProjectLockedError);
    expect(await scheduleFiles(p)).toEqual([]);
  });

  for (const encrypted of [false, true]) {
    it(`a schedules file of formatVersion 2: listSchedules throws SchedulesNewerError; every write refused; the file byte-identical${encrypted ? " (encrypted project)" : ""}`, async () => {
      const p = await makeProject(kit, OPEN_GOV, encrypted);
      const s = await setSchedule(kit.repo, p.id, input());
      const body = JSON.stringify({ formatVersion: 2, schedules: [{ ...s, newField: 1 }] });
      const k = projectDataKey(kit.repo, p.id);
      await writeFile(fileOf(p, encrypted), k ? await encryptBytes(k.key, k.keyId, body) : body);
      const bytes = await readFile(fileOf(p, encrypted));
      const n = (await auditEvents(kit, p)).length;
      await expect(listSchedules(kit.repo, p.id)).rejects.toBeInstanceOf(SchedulesNewerError);
      for (const run of [
        () => setSchedule(kit.repo, p.id, input({ every: "daily" })),
        () => setSchedule(kit.repo, p.id, input({ url: "https://www.tiktok.com/@someone" })),
        () => pauseSchedule(kit.repo, p.id, s.id),
        () => resumeSchedule(kit.repo, p.id, s.id),
        () => removeSchedule(kit.repo, p.id, s.id),
        () => recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "now", runId: "r" }),
        () => recordScheduleOutcome(kit.repo, p.id, s.id, { kind: "failed", at: "2026-11-10T09:30:00.000Z", code: "X" }, { trigger: "now" }),
      ]) await expect(run()).rejects.toBeInstanceOf(SchedulesNewerError);
      expect(await readFile(fileOf(p, encrypted))).toEqual(bytes);
      expect(await since(p, n)).toEqual([]);
    });
  }

  it("a schedules file that cannot be read is an error, never an empty list; no write replaces it", async () => {
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input());
    for (const body of ["{ not json", JSON.stringify({ formatVersion: 1 }), JSON.stringify({ schedules: [] }), JSON.stringify([s])]) {
      await writeFile(fileOf(p), body);
      const err = await listSchedules(kit.repo, p.id).catch((e: unknown) => e);
      expect(err, body).toBeInstanceOf(Error);
      expect(err, body).not.toBeInstanceOf(SchedulesNewerError);
      // The result is caught and judged with the file's text as the label: a resolved promise under ".rejects" prints no label.
      const paused = await pauseSchedule(kit.repo, p.id, s.id).catch((e: unknown) => e);
      expect(paused, `${body}: the pause`).toBeInstanceOf(Error);
      // Caught as well: a file that is gone would otherwise reject before the label is reached.
      const left = await readFile(fileOf(p), "utf8").catch((e: unknown) => e);
      expect(left, `${body}: the file`).toBe(body);
    }
  });

  for (const point of ["before-changes", "before-audit", "before-marker-delete"] as CrashPoint[]) {
    it(`a crash at ${point} during setSchedule leaves the old list or the new one once reopened, never half`, async () => {
      const p = await makeProject(kit, OPEN_GOV, true);
      const a = await setSchedule(kit.repo, p.id, input());
      seams.crashAt = point;
      await expect(setSchedule(kit.repo, p.id, input({ url: "https://www.tiktok.com/@someone", title: "B" }))).rejects.toBeInstanceOf(SimulatedCrash);
      await kit.reopen();
      if (!kit.repo.isUnlocked(p.id)) await kit.repo.unlockProject(p.id, PASS);
      const after = await listSchedules(kit.repo, p.id);
      if (point === "before-marker-delete") {
        expect(after.map((x) => x.url)).toEqual([IG, "https://www.tiktok.com/@someone"]);
        expect(after[0]).toEqual(a);
      } else expect(after).toEqual([a]);
      // One sealed file, never a second one beside it.
      expect(await scheduleFiles(p)).toEqual(["schedules.json.enc"]);
      const sets = (await auditEvents(kit, p)).filter((e) => e.decision?.result === "allow" && opOf(e) === "schedule.set");
      expect(sets).toHaveLength(point === "before-marker-delete" ? 2 : 1);
      expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
    });
  }

  it("read-only library: every write throws ReadOnlyLibraryError", async () => {
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input());
    const was = await readFile(fileOf(p));
    const ro = await openLibrary(kit.lib.root, {
      clock: () => kit.clock.now, deviceId: "dev-B", hostname: "host-B", pid: process.pid, isPidAlive: () => true,
      appConfigDir: join(kit.tmp, "config-B"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {},
    });
    onTestFinished(() => ro.close());
    expect(ro.mode).toBe("read-only");
    const roRepo: Repo = await openTestRepo(ro, new KeyRing(), { clock: () => kit.clock.now, tz: "UTC", actor: "tester", scryptN: FAST });
    expect(await listSchedules(roRepo, p.id)).toEqual([s]);
    for (const run of [
      () => setSchedule(roRepo, p.id, input({ every: "daily" })),
      () => pauseSchedule(roRepo, p.id, s.id),
      () => resumeSchedule(roRepo, p.id, s.id),
      () => removeSchedule(roRepo, p.id, s.id),
      () => recordScheduleAttempt(roRepo, p.id, s.id, { trigger: "now", runId: "r" }),
      () => recordScheduleOutcome(roRepo, p.id, s.id, { kind: "failed", at: "2026-11-10T09:30:00.000Z", code: "X" }),
    ]) await expect(run()).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    expect(await readFile(fileOf(p))).toEqual(was);
  });

  it("recordScheduleOutcome with attempt sets lastAttempt and lastOutcome in one change", async () => {
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input());
    const n = (await auditEvents(kit, p)).length;
    const o = { kind: "refused", at: "2026-11-10T09:31:00.000Z", reason: REASON } as const;
    const after = await recordScheduleOutcome(kit.repo, p.id, s.id, o, { trigger: "scheduled" });
    expect(after.lastAttempt).toEqual({ at: o.at, trigger: "scheduled" });
    expect(after.lastOutcome).toEqual(o);
    const events = await since(p, n);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ decision: { result: "allow" }, entity: { type: "schedule", id: s.id }, details: { op: "schedule.outcome", outcome: "refused" } });
    expect(detailKeys(events[0]!)).toEqual(["changes", "op", "outcome", "txn"]);
    expectNothingIdentifying(events);
    expect(await listSchedules(kit.repo, p.id)).toEqual([after]);
  });

  it("in a project whose protocol has expired (a capture is refused): an outcome is still recorded, and pause and remove still work", async () => {
    // Ruling R827 (5): otherwise a refused check could not say so, and a failing schedule could not be stopped.
    const gov = `${OPEN_GOV}protocol:\n  number: "X-1"\n  expires: "2026-12-01"\n`;
    const p = await makeProject(kit, gov);
    const s = await setSchedule(kit.repo, p.id, input());
    kit.clock.now = new Date("2026-12-05T10:00:00.000Z");
    const refusal = await checkCaptureAllowed(kit.repo, p.id, [IG]).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(PolicyDeniedError);
    expect((refusal as PolicyDeniedError).reason).toBe(REASON);

    const n = (await auditEvents(kit, p)).length;
    const o = { kind: "refused", at: "2026-12-05T10:00:00.000Z", reason: REASON } as const;
    expect((await recordScheduleOutcome(kit.repo, p.id, s.id, o, { trigger: "scheduled" })).lastOutcome).toEqual(o);
    expect((await pauseSchedule(kit.repo, p.id, s.id)).paused).toBe(true);
    expect((await resumeSchedule(kit.repo, p.id, s.id)).paused).toBe(false);
    expect((await recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "now", runId: "run-9" })).lastAttempt?.runId).toBe("run-9");
    await removeSchedule(kit.repo, p.id, s.id);
    expect(await listSchedules(kit.repo, p.id)).toEqual([]);
    const events = await since(p, n);
    expect(events.map((e) => [e.decision?.result, opOf(e)])).toEqual([
      ["allow", "schedule.outcome"],
      ["allow", "schedule.pause"],
      ["allow", "schedule.resume"],
      ["allow", "schedule.attempt"],
      ["allow", "schedule.remove"],
    ]);
    expectNothingIdentifying(events);
  });

  it("where the project's rules cannot be read, every change is refused (PolicyDeniedError): the file byte-identical, no txn marker left", async () => {
    // Fail closed, as every other change of the project (coordinator's ruling 1 on the T2 review).
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input());
    await writeFile(join(folderOf(p), "governance.yaml"), "identifiability: [unclosed\n");
    const bytes = await readFile(fileOf(p));
    for (const run of [
      () => setSchedule(kit.repo, p.id, input({ every: "daily" })),
      () => pauseSchedule(kit.repo, p.id, s.id),
      () => resumeSchedule(kit.repo, p.id, s.id),
      () => removeSchedule(kit.repo, p.id, s.id),
      () => recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "now", runId: "r" }),
      () => recordScheduleOutcome(kit.repo, p.id, s.id, { kind: "refused", at: "2026-11-10T09:30:00.000Z", reason: REASON }, { trigger: "scheduled" }),
    ]) await expect(run()).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(await readFile(fileOf(p))).toEqual(bytes);
    expect((await readdir(join(kit.lib.root, ".tmp"))).filter((n) => /^txn-/u.test(n))).toEqual([]);
  });

  it("a set clears the pause: paused false and no resume instant", async () => {
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input());
    await pauseSchedule(kit.repo, p.id, s.id);
    kit.clock.now = new Date("2026-11-11T08:00:00.000Z");
    await resumeSchedule(kit.repo, p.id, s.id);
    await pauseSchedule(kit.repo, p.id, s.id);
    kit.clock.now = new Date("2026-11-12T08:00:00.000Z");
    const again = await setSchedule(kit.repo, p.id, input({ every: "daily" }));
    expect(again.paused).toBe(false);
    expect("resumedAt" in again).toBe(false);
    expect(await listSchedules(kit.repo, p.id)).toEqual([again]);
  });

  it("the read is strict: each bad file reads as 'could not be read', and a set on top is refused with the file untouched", async () => {
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input());
    const AT = "2026-11-10T09:30:00.000Z";
    const other = { ...s, id: "other-id", url: "https://www.tiktok.com/@someone/", platform: "tiktok" };
    const without = (k: keyof typeof s) => {
      const c: Record<string, unknown> = { ...s };
      delete c[k];
      return c;
    };
    const one = (e: Record<string, unknown>) => JSON.stringify({ formatVersion: 1, schedules: [e] });
    const cases: Array<[string, string]> = [
      ["no setAt", one(without("setAt"))],
      ["setAt not an instant", one({ ...s, setAt: "garbage" })],
      ["setAt a number", one({ ...s, setAt: 5 })],
      ["setAt an instant not in the one form", one({ ...s, setAt: "2026-11-10T10:30:00+01:00" })],
      ["resumedAt not an instant", one({ ...s, resumedAt: "x" })],
      ["lastAttempt not an object", one({ ...s, lastAttempt: "x" })],
      ["lastAttempt.at not an instant", one({ ...s, lastAttempt: { at: "x", trigger: "now" } })],
      ["lastAttempt.trigger not a choice", one({ ...s, lastAttempt: { at: AT, trigger: "later" } })],
      ["lastAttempt.runId not text", one({ ...s, lastAttempt: { at: AT, trigger: "now", runId: 7 } })],
      ["lastOutcome of an unknown kind", one({ ...s, lastOutcome: { kind: "weird", at: AT } })],
      ["lastOutcome missing a field", one({ ...s, lastOutcome: { kind: "refused", at: AT } })],
      ["lastOutcome.at not an instant", one({ ...s, lastOutcome: { kind: "failed", at: "x", code: "X" } })],
      ["lastOutcome with a key outside its shape", one({ ...s, lastOutcome: { kind: "failed", at: AT, code: "X", extra: 1 } })],
      ["title not text", one({ ...s, title: 5 })],
      ["legalBasis not text", one({ ...s, legalBasis: { a: 1 } })],
      ["options.until", one({ ...s, options: { until: "2026-02-01" } })],
      ["options.maxItems", one({ ...s, options: { maxItems: 3 } })],
      ["an unknown option", one({ ...s, options: { foo: 1 } })],
      ["an option value not a choice", one({ ...s, options: { quality: "4k" } })],
      ["two entries with one id", JSON.stringify({ formatVersion: 1, schedules: [s, { ...other, id: s.id }] })],
      ["two entries with one address", JSON.stringify({ formatVersion: 1, schedules: [s, { ...other, url: s.url, platform: s.platform }] })],
      ["platform not one of the three", one({ ...s, platform: "facebook" })],
      ["platform in other letters", one({ ...s, platform: "Instagram" })],
      ["no platform", one(without("platform"))],
      ["paused as text", one({ ...s, paused: "no" })],
      ["paused a number", one({ ...s, paused: 0 })],
      ["paused null", one({ ...s, paused: null })],
      ["no paused", one(without("paused"))],
      ["id not text", one({ ...s, id: 5 })],
      ["address not text", one({ ...s, url: 5 })],
      ["every not a choice", one({ ...s, every: "monthly" })],
      ["an entry that is null", JSON.stringify({ formatVersion: 1, schedules: [null] })],
      ["formatVersion 1.5", JSON.stringify({ formatVersion: 1.5, schedules: [s] })],
    ];
    // The table's entries differ from a readable file by the one field only.
    await writeFile(fileOf(p), JSON.stringify({ formatVersion: 1, schedules: [s, other] }));
    expect((await listSchedules(kit.repo, p.id)).map((x) => x.id)).toEqual([s.id, "other-id"]);
    for (const [what, body] of cases) {
      await writeFile(fileOf(p), body);
      // The result is caught and judged with the row's label: a resolved promise under ".rejects" prints no label.
      const read = await listSchedules(kit.repo, p.id).catch((e: unknown) => e);
      expect(read, `${what}: the read`).toBeInstanceOf(Error);
      expect((read as Error).message, `${what}: the read`).toContain("The scheduled checks of this project could not be read");
      const set = await setSchedule(kit.repo, p.id, input({ every: "daily" })).catch((e: unknown) => e);
      expect(set, `${what}: the set on top`).toBeInstanceOf(Error);
      expect((set as Error).message, `${what}: the set on top`).toContain("The scheduled checks of this project could not be read");
      expect(await readFile(fileOf(p), "utf8"), what).toBe(body);
    }
  });

  it("comments need a legal basis at the set: none given and no default is refused at once (no event, no file, no marker)", async () => {
    const p = await makeProject(kit);
    const n = (await auditEvents(kit, p)).length;
    const err = await setSchedule(kit.repo, p.id, input({ legalBasis: undefined, options: { includeComments: true } })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidInputError);
    expect((err as Error).message).toBe(plainReason("LEGAL_BASIS_REQUIRED"));
    expect(await since(p, n)).toEqual([]);
    expect(await scheduleFiles(p)).toEqual([]);
    expect((await readdir(join(kit.lib.root, ".tmp"))).filter((n) => /^txn-/u.test(n))).toEqual([]);
    // Without comments the same set is allowed; with the rules' default for social-media data, comments are too
    // (in an encrypted project: identifiable names are pseudonymized there, as the rules' default asks).
    await setSchedule(kit.repo, p.id, input({ legalBasis: undefined }));
    const withDefault = await makeProject(kit, OPEN_GOV.replace("requireLegalBasis: false", 'requireLegalBasis: false\n  defaultLegalBasis:\n    social-media: "public task (Art. 6(1)(e))"'), true);
    const d = await setSchedule(kit.repo, withDefault.id, input({ legalBasis: undefined, options: { includeComments: true } }));
    expect(d.options).toEqual({ includeComments: true });
  });

  it("comments with a legal basis: the store is asked as identifiable", async () => {
    // Rules that do not call the project identifiable but pseudonymize identifiable names: an identifiable store
    // carries the pseudonymize-names condition, a plain one does not.
    const gov = OPEN_GOV.replace("containsIdentifiable: false", "containsIdentifiable: false\n  pseudonymizeFileNames: true");
    const p = await makeProject(kit, gov, true);
    let n = (await auditEvents(kit, p)).length;
    await setSchedule(kit.repo, p.id, input());
    expect((await since(p, n))[0]!.decision).toEqual({ result: "allow" });
    n = (await auditEvents(kit, p)).length;
    await setSchedule(kit.repo, p.id, input({ options: { includeComments: true } }));
    expect((await since(p, n))[0]!.decision).toEqual({ result: "allow_with_conditions", conditions: [{ type: "pseudonymize-names" }] });
  });

  for (const how of ["truncated", "another project's sealed file"] as const) {
    it(`a sealed schedules file that cannot be decrypted (${how}) reads as 'could not be read'; a set on top is refused, the bytes untouched`, async () => {
      const p = await makeProject(kit, OPEN_GOV, true);
      await setSchedule(kit.repo, p.id, input());
      let body: Buffer;
      if (how === "truncated") body = (await readFile(fileOf(p, true))).subarray(0, -10);
      else {
        const q = await makeProject(kit, OPEN_GOV, true);
        await setSchedule(kit.repo, q.id, input());
        body = await readFile(fileOf(q, true));
      }
      await writeFile(fileOf(p, true), body);
      await expect(listSchedules(kit.repo, p.id)).rejects.toThrow("The scheduled checks of this project could not be read");
      await expect(setSchedule(kit.repo, p.id, input({ url: "https://www.tiktok.com/@someone" }))).rejects.toThrow("The scheduled checks of this project could not be read");
      expect(await readFile(fileOf(p, true))).toEqual(body);
    });
  }

  for (const encrypted of [false, true]) {
    it(`the change log holds each change of a schedule with its before and after${encrypted ? " (encrypted project: sealed, nothing in the clear)" : ""}`, async () => {
      const p = await makeProject(kit, OPEN_GOV, encrypted);
      const dir = join(folderOf(p), "changes");
      const k = projectDataKey(kit.repo, p.id);
      const changes = async () => {
        const out: Array<Record<string, unknown>> = [];
        for (const f of (await readdir(dir).catch(() => [] as string[])).sort()) {
          for (const line of (await readFile(join(dir, f), "utf8")).split("\n").filter(Boolean)) {
            const c = JSON.parse(k ? openLine(k.key, p.id, line) : line) as Record<string, unknown> & { entity: { type: string } };
            if (c.entity.type === "schedule") out.push(c);
          }
        }
        return out;
      };
      const step = async (run: () => Promise<unknown>) => {
        const n = (await changes()).length;
        await run();
        return (await changes()).slice(n).map(({ entity, op, field, prev, value, removed }) => ({ entity, op, field, prev, value, removed }));
      };
      let s!: Awaited<ReturnType<typeof setSchedule>>;
      expect(await step(async () => (s = await setSchedule(kit.repo, p.id, input())))).toEqual([{ entity: { type: "schedule", id: s.id }, op: "create", value: s }]);
      const e = { type: "schedule", id: s.id };
      expect(await step(() => pauseSchedule(kit.repo, p.id, s.id))).toEqual([{ entity: e, op: "update", field: "/paused", prev: false, value: true }]);
      kit.clock.now = new Date("2026-11-11T08:00:00.000Z");
      expect(await step(() => resumeSchedule(kit.repo, p.id, s.id))).toEqual([
        { entity: e, op: "update", field: "/paused", prev: true, value: false },
        { entity: e, op: "update", field: "/resumedAt", value: "2026-11-11T08:00:00.000Z" },
      ]);
      expect(await step(() => recordScheduleAttempt(kit.repo, p.id, s.id, { trigger: "now", runId: "run-1" }))).toEqual([
        { entity: e, op: "update", field: "/lastAttempt", value: { at: "2026-11-11T08:00:00.000Z", trigger: "now", runId: "run-1" } },
      ]);
      const o = { kind: "refused", at: "2026-11-11T08:00:01.000Z", reason: REASON } as const;
      expect(await step(() => recordScheduleOutcome(kit.repo, p.id, s.id, o))).toEqual([{ entity: e, op: "update", field: "/lastOutcome", value: o }]);
      const last = (await listSchedules(kit.repo, p.id))[0]!;
      expect(await step(() => removeSchedule(kit.repo, p.id, s.id))).toEqual([{ entity: e, op: "delete", prev: last }]);
      if (encrypted) {
        for (const f of await readdir(dir)) {
          const raw = await readFile(join(dir, f));
          for (const t of ["instagram.com", HANDLE, TITLE, BASIS, REASON]) expect(raw.includes(Buffer.from(t)), t).toBe(false);
        }
      }
    });
  }

  it("unknown option keys given to setSchedule are dropped", async () => {
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input({ options: { since: "2026-01-01", fooBar: 1 } as never }));
    expect(s.options).toEqual({ since: "2026-01-01" });
    expect(await readFile(fileOf(p), "utf8")).not.toContain("fooBar");
  });

  it("an outcome's instant is stored in one form (UTC with milliseconds); a bad one is refused", async () => {
    const p = await makeProject(kit);
    const s = await setSchedule(kit.repo, p.id, input());
    const after = await recordScheduleOutcome(kit.repo, p.id, s.id, { kind: "failed", at: "2026-11-10T10:30:00+01:00", code: "X" }, { trigger: "now" });
    expect(after.lastOutcome).toEqual({ kind: "failed", at: "2026-11-10T09:30:00.000Z", code: "X" });
    expect(after.lastAttempt).toEqual({ at: "2026-11-10T09:30:00.000Z", trigger: "now" });
    expect(await listSchedules(kit.repo, p.id)).toEqual([after]);
    const bytes = await readFile(fileOf(p));
    await expect(recordScheduleOutcome(kit.repo, p.id, s.id, { kind: "failed", at: "tomorrow", code: "X" })).rejects.toBeInstanceOf(TypeError);
    expect(await readFile(fileOf(p))).toEqual(bytes);
  });

  it("a set without a title on a schedule that had one removes the title", async () => {
    const p = await makeProject(kit);
    await setSchedule(kit.repo, p.id, input());
    const again = await setSchedule(kit.repo, p.id, input({ title: undefined }));
    expect("title" in again).toBe(false);
    expect("title" in (await listSchedules(kit.repo, p.id))[0]!).toBe(false);
  });
});
