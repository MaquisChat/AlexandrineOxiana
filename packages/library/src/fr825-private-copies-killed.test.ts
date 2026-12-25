/**
 * Decision 38 (b), task 1: what is left of the unencrypted working copies when the app ends in the middle of a job of an
 * ENCRYPTED project. The app here is a real second process (working-copies-testing.ts); it is killed, or it quits, while
 * the media helper holds its transcription: the recording and the helper's words then lie in its private folder.
 *
 * The next start of the app clears them, whatever has become of the library: `clearWorkingCopies` is what the service
 * begins at its start (the service's own start: fr825-private-copies-service.test.ts there).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { cp, lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { OPEN_GOV, PASS, addSource, makeKit, makeProject, scratchFile, type Kit } from "./export/test-kit.js";
import { clearWorkingCopies, momentOf } from "./working-copies.js";
import { heldHelper, ownTempPlace, readable, secondApp, type HeldHelper, type OwnTempPlace, type SecondApp } from "./working-copies-testing.js";

const IN_MARK = "FR825K-input-bytes-Zp6Hd3";
const OUT_MARK = "FR825K-output-words-Tm8Ge5";
const MARKS = [IN_MARK, OUT_MARK];

let kit: Kit;
let temp: OwnTempPlace;
let helper: HeldHelper;
let project: Project;
let recording: SourceFile;
let app: SecondApp;
const others: ChildProcess[] = [];

/** The second app is in the middle of its transcription; this one has closed the library. */
beforeEach(async () => {
  kit = await makeKit("ao-fr825-killed-");
  temp = ownTempPlace(kit.tmp);
  helper = await heldHelper(OUT_MARK);
  project = await makeProject(kit, OPEN_GOV, true);
  recording = await addSource(kit, project, { type: "interview", title: "Interview", files: [{ path: await scratchFile(kit, "interview.mp3", `RAW ${IN_MARK}`), role: "original", handling: "copy" }] });
  await kit.lib.close();
  app = await secondApp({ scratch: kit.tmp, temporary: temp.dir, root: kit.lib.root, project: project.id, source: recording.source.id, passphrase: PASS, hostname: "host-A", helper });
}, 120_000);
afterEach(async () => {
  await app?.kill();
  for (const c of others.splice(0)) c.kill("SIGKILL");
  await helper.close();
  temp.restore();
  await kit.close();
});

/** Files that hold the recording or the helper's words in the clear, in the temporary place and in the library. */
const inPrivate = () => readable(temp.dir, MARKS);
const inLibrary = () => readable(kit.lib.root, MARKS);
const folders = async () => (await readdir(temp.dir)).filter((n) => n.startsWith("ao-copies-")).sort();
const isEmptyFile = async (path: string) => {
  const st = await lstat(path);
  return st.isFile() && st.size === 0;
};

describe("decision 38 (b): the app ends in the middle of a job of an encrypted project", () => {
  it("while it runs, another copy of the app leaves its folder alone; killed, its folder goes at the next start, the library closed; the helper that outlives it cannot make the folder again", async () => {
    expect(await inLibrary()).toEqual([]);
    const [folder, ...more] = await folders();
    expect(more).toEqual([]);
    expect(folder).toMatch(new RegExp(`^ao-copies-${app.pid}-${await momentOf(app.pid)}-[0-9A-Za-z]{6}$`));
    const during = await inPrivate();
    expect(during).toHaveLength(3); // the recording, the words twice
    expect(during.every((f) => f.startsWith(`${folder}/worker-`))).toBe(true);

    expect(await clearWorkingCopies()).toEqual({ removed: 0, left: 0 });
    expect(await inPrivate()).toEqual(during);
    const polls = app.job.polls;
    while (app.job.polls < polls + 2) await new Promise((r) => setTimeout(r, 20)); // its job goes on

    await app.kill();
    expect(await inPrivate()).toEqual(during);
    expect(await clearWorkingCopies()).toEqual({ removed: 1, left: 0 });
    expect([await inPrivate(), await inLibrary()]).toEqual([[], []]);

    const { output } = app.job.body;
    await expect(mkdir(output, { recursive: true })).rejects.toThrow();
    await expect(writeFile(join(output, "late.vtt"), OUT_MARK)).rejects.toThrow();
    expect(await folders()).toEqual([folder]);
    expect(await isEmptyFile(join(temp.dir, folder!))).toBe(true);
  });

  it("killed, its folder goes also when another program, or this app itself, has its number by the next start", async () => {
    await app.kill();
    expect(await inLibrary()).toEqual([]);
    const [folder] = await folders();
    expect(folder).toBeDefined();
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    others.push(other);
    await new Promise<void>((r) => other.once("spawn", () => r()));
    // As the system gives a number again: the same folder, its number now that of a program that runs.
    for (const pid of [other.pid!, process.pid]) await cp(join(temp.dir, folder!), join(temp.dir, folder!.replace(`-${app.pid}-`, `-${pid}-`)), { recursive: true });
    expect(await folders()).toHaveLength(3);
    expect(await inPrivate()).toHaveLength(9);
    expect(await clearWorkingCopies()).toEqual({ removed: 3, left: 0 });
    expect(await inPrivate()).toEqual([]);
    for (const f of await folders()) expect(await isEmptyFile(join(temp.dir, f))).toBe(true);
  });

  it("an app that quits in the middle of the job takes its folder with it, as its last step; an empty file keeps the place, because the helper may still be writing", async () => {
    const [folder] = await folders();
    const during = await inPrivate();
    await app.quit();
    expect({ during: during.length, after: await inPrivate(), library: await inLibrary() }).toEqual({ during: 3, after: [], library: [] });
    expect(await folders()).toEqual([folder]);
    expect(await isEmptyFile(join(temp.dir, folder!))).toBe(true);
    expect(basename(dirname(dirname(app.job.body.output)))).toBe(folder); // the place the helper was given
    await expect(mkdir(app.job.body.output, { recursive: true })).rejects.toThrow();
  });
});
