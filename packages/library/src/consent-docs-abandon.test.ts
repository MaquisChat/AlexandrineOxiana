/**
 * FR-780 (R715): a consent form whose drive stops answering lets go at the project's lock (an encrypted project's,
 * R717): its reads before the governed change are given up at once and the service answers as for any locked project;
 * a form from a folder whose earlier read is still outstanding is refused before anything is read. Reads are held by
 * the seam `sourceTest.before`; every hold is let go in `onTestFinished` and before `afterEach` closes anything (R706).
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { tinyPng } from "../../../tests/fixtures/generate.mjs";
import { KeyRing } from "./crypto/keys.js";
import type { Deps } from "./deps.js";
import { attachConsentDocument } from "./consent-docs.js";
import { shutdownExtractors } from "./extract/index.js";
import { walk } from "./export/test-kit.js";
import { SourceFolderNotAnsweringError, noteAbandonedRead, sourceReadsOutstandingUnder, sourceTest, type SourceStep } from "./fs/source-stop.js";
import { createLibrary, type Library } from "./library.js";
import { ProjectLockedError } from "./repo/errors.js";
import { projectDataKey, type Repo } from "./repo/repo.js";
import { openTestRepo } from "./repo/testing.js";
import { pendingMarkers } from "./repo/txn.js";

const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
captureMethods: [manual_upload]
`;

let tmp: string;
let lib: Library;
let ring: KeyRing;
let repo: Repo;
let seen: Array<[SourceStep, string]>;
const letGoBeforeClose: Array<() => void> = [];
const holds = new Map<string, { reach: () => void; gate: Promise<void> }>();

const deps = (): Deps => ({
  clock: () => new Date(),
  deviceId: "dev-A",
  hostname: "host-A",
  pid: process.pid,
  isPidAlive: () => true,
  appConfigDir: join(tmp, "config"),
  settleMs: 0,
  setInterval: () => ({}),
  clearInterval: () => {},
});

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-consent-abandon-")));
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
  repo = await openTestRepo(lib, ring, { scryptN: 2 ** 10, actor: "tester" });
  seen = [];
  holds.clear();
  sourceTest.before = async (step, path) => {
    seen.push([step, path]);
    const h = holds.get(`${step}\0${path}`);
    if (!h) return;
    h.reach();
    await h.gate;
  };
});
afterEach(async () => {
  for (const r of letGoBeforeClose.splice(0)) r();
  await sourceReadsOutstandingUnder(tmp);
  sourceTest.before = undefined;
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});
afterAll(async () => {
  await shutdownExtractors();
});

function holdAt(step: SourceStep, path: string): { reached: Promise<void>; released: () => boolean } {
  let release!: () => void;
  let wasReleased = false;
  const gate = new Promise<void>((r) => (release = () => ((wasReleased = true), r())));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  holds.set(`${step}\0${path}`, { reach, gate });
  onTestFinished(() => release());
  letGoBeforeClose.push(() => release());
  return { reached, released: () => wasReleased };
}

async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`${what} did not happen within ${ms} ms`)), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

async function snapshot(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const rel of (await walk(root)).sort()) {
    let digest = "dir";
    try {
      digest = createHash("sha256").update(await readFile(join(root, rel))).digest("hex");
    } catch {
      // a folder
    }
    out.push(`${rel} ${digest}`);
  }
  return out;
}

async function consentIn(encrypted: boolean) {
  const { project } = await repo.createProject({ name: `P${Math.random().toString(36).slice(2, 7)}`, governanceYaml: GOV, encryption: encrypted ? { enabled: true, passphrase: "a long passphrase" } : { enabled: false } });
  const part = await repo.createParticipant(project.id, {});
  const consent = await repo.createConsent(project.id, { participantId: part.id, scope: "audio", date: "2026-03-14" });
  return { pid: project.id, cid: consent.id };
}

async function form(name: string): Promise<string> {
  const p = join(tmp, "Share", name);
  await mkdir(join(tmp, "Share"), { recursive: true });
  await writeFile(p, "%PDF-1.7\nconsent form\n%%EOF\n");
  return p;
}

describe("a consent form that stops answering (FR-780)", () => {
  it("a lock while the consent form's hash is held rejects ProjectLockedError; nothing stored", async () => {
    const { pid, cid } = await consentIn(true);
    const path = await form("consent.pdf");
    const before = await snapshot(lib.root);
    const hold = holdAt("hash", path);
    const attaching = attachConsentDocument(repo, pid, cid, path).then(
      () => "resolved" as const,
      (e: unknown) => e,
    );
    await within(hold.reached, 20_000, "the hash to reach the seam");
    const ringKey = projectDataKey(repo, pid)!.key;
    await within(repo.lockProject(pid), 10_000, "the lock");
    expect(ringKey.every((x) => x === 0)).toBe(true);
    const err = await within(attaching, 10_000, "the consent form to answer");
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect((err as ProjectLockedError).projectId).toBe(pid);
    expect(hold.released()).toBe(false);
    expect(repo.listSourceIds(pid)).toEqual([]);
    expect(await pendingMarkers(lib.root)).toBe(0);
    expect(await snapshot(lib.root)).toEqual(before);
  });

  it.each(["stat", "sniff", "metadata"] as const)("a lock while the consent form's %s is held rejects ProjectLockedError; nothing stored", async (step) => {
    const { pid, cid } = await consentIn(true);
    const path = join(tmp, "Share", "consent.png");
    await mkdir(join(tmp, "Share"), { recursive: true });
    await writeFile(path, tinyPng()); // an image: its location metadata is read too
    const before = await snapshot(lib.root);
    const hold = holdAt(step, path);
    const attaching = attachConsentDocument(repo, pid, cid, path).then(
      () => "resolved" as const,
      (e: unknown) => e,
    );
    await within(hold.reached, 20_000, `the ${step} to reach the seam`);
    await within(repo.lockProject(pid), 10_000, "the lock");
    const err = await within(attaching, 10_000, "the consent form to answer");
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect((err as ProjectLockedError).projectId).toBe(pid);
    expect(hold.released()).toBe(false);
    expect(repo.listSourceIds(pid)).toEqual([]);
    expect(await snapshot(lib.root)).toEqual(before);
  });

  it("an outstanding folder: rejects SourceFolderNotAnsweringError and reads nothing", async () => {
    const { pid, cid } = await consentIn(false);
    const path = await form("consent.pdf");
    let answer!: () => void;
    const late = new Promise<void>((r) => (answer = r));
    onTestFinished(() => answer());
    letGoBeforeClose.push(() => answer());
    noteAbandonedRead(join(tmp, "Share", "an-earlier-form.pdf"), late);
    const before = await snapshot(lib.root);
    await expect(attachConsentDocument(repo, pid, cid, path)).rejects.toBeInstanceOf(SourceFolderNotAnsweringError);
    expect(seen.filter(([, p]) => p === path)).toEqual([]);
    expect(repo.listSourceIds(pid)).toEqual([]);
    expect(await snapshot(lib.root)).toEqual(before);
    // Once the earlier read has answered, the form is read and stored.
    answer();
    await sourceReadsOutstandingUnder(join(tmp, "Share"));
    const r = await attachConsentDocument(repo, pid, cid, path);
    expect(r.consent.documentAssetId).toBe(r.assetId);
  });
});
