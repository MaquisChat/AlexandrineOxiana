/**
 * The mount probe of `defaultLocationEnv` when a program ends without an error and without any
 * output (FR-993): the answer is not taken for a known mount list. Only the EMPTY answer is held
 * here; an answer cut off half-way is not.
 *
 * `run` and `probeMounts` have no seam, so `execFile` and `readFile` are replaced for this file
 * alone (every other path is read for real), and `process.platform` is set per test.
 */
import type { ExecFileException } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyLocation, defaultLocationEnv, type LocationEnv } from "./location.js";

type ExecCallback = (err: ExecFileException | null, stdout: string, stderr: string) => void;
type ExecAnswer = { err?: Error; stdout?: string };

const fake = vi.hoisted(() => ({
  /** What each program answers, by its name; a program that is not listed fails. */
  programs: new Map<string, { err?: Error; stdout?: string }>(),
  /** `/proc/mounts`: its text, or null when it cannot be read. */
  procMounts: null as string | null,
  calls: [] as Array<{ cmd: string; args: string[]; opts: Record<string, unknown> }>,
}));

vi.mock("node:child_process", async (real) => ({
  ...(await real<typeof import("node:child_process")>()),
  execFile: (cmd: string, args: string[], opts: Record<string, unknown>, cb: ExecCallback) => {
    fake.calls.push({ cmd, args, opts });
    const answer: ExecAnswer = fake.programs.get(cmd) ?? { err: Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: "ENOENT" }) };
    queueMicrotask(() => cb((answer.err as ExecFileException | undefined) ?? null, answer.stdout ?? "", ""));
    return {};
  },
}));

vi.mock("node:fs/promises", async (real) => {
  const actual = await real<typeof import("node:fs/promises")>();
  const missing = (p: string) => Object.assign(new Error(`ENOENT: no such file or directory, open '${p}'`), { code: "ENOENT" });
  const readFile = ((...a: Parameters<typeof actual.readFile>) => {
    const p = a[0];
    if (p === "/proc/mounts") return fake.procMounts === null ? Promise.reject(missing(p)) : Promise.resolve(fake.procMounts);
    if (typeof p === "string" && /^\/sys\/block\/[^/]+\/removable$/.test(p)) return Promise.reject(missing(p));
    return actual.readFile(...a);
  }) as typeof actual.readFile;
  return { ...actual, readFile };
});

const ONEDRIVE_VARS = ["OneDrive", "OneDriveCommercial", "OneDriveConsumer"] as const;
const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
let savedVars: Array<[string, string | undefined]> = [];

function onPlatform(value: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { ...realPlatform, value });
}

beforeEach(() => {
  savedVars = ONEDRIVE_VARS.map((k) => [k, process.env[k]]);
  for (const k of ONEDRIVE_VARS) delete process.env[k];
});

afterEach(() => {
  Object.defineProperty(process, "platform", realPlatform);
  for (const [k, v] of savedVars) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fake.programs.clear();
  fake.procMounts = null;
  fake.calls.length = 0;
});

const HOME = { linux: "/home/person", darwin: "/Users/someone", win32: "C:\\Users\\someone" } as const;
const PLAIN = { linux: "/home/person/Lib", darwin: "/Users/someone/Lib", win32: "C:\\Users\\someone\\Lib" } as const;

/** The place of a plain folder on this platform, classified with what the probe found. */
function place(env: LocationEnv) {
  const platform = env.platform as keyof typeof PLAIN;
  return classifyLocation(PLAIN[platform], { ...env, homeDir: HOME[platform] });
}

function expectNoMountsKnown(env: LocationEnv, platform: NodeJS.Platform) {
  expect(env.platform).toBe(platform);
  expect(env.mounts).toEqual([]);
  expect(env.mountsKnown).toBe(false);
  expect(place(env)).toEqual({ kind: "device", certain: false });
}

describe("the mount probe when a program ends without an error and without any output (FR-993)", () => {
  it("linux: /proc/mounts cannot be read and mount answers nothing", async () => {
    onPlatform("linux");
    fake.procMounts = null;
    fake.programs.set("mount", { stdout: "" });
    const env = await defaultLocationEnv();
    expectNoMountsKnown(env, "linux");
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({ cmd: "mount", args: [] });
    expect(fake.calls[0]!.opts.timeout).toBe(5000);
  });

  it("linux, a neighbour (a file, not a program): /proc/mounts reads as empty", async () => {
    onPlatform("linux");
    fake.procMounts = "";
    const env = await defaultLocationEnv();
    expectNoMountsKnown(env, "linux");
    expect(fake.calls).toHaveLength(0);
  });

  it("macOS: mount answers nothing", async () => {
    onPlatform("darwin");
    fake.programs.set("mount", { stdout: "" });
    const env = await defaultLocationEnv();
    expectNoMountsKnown(env, "darwin");
    expect(fake.calls[0]).toMatchObject({ cmd: "mount", args: [] });
  });

  it("Windows: wmic answers nothing, or only its header", async () => {
    onPlatform("win32");
    fake.programs.set("wmic", { stdout: "" });
    expectNoMountsKnown(await defaultLocationEnv(), "win32");

    fake.programs.set("wmic", { stdout: "DeviceID  DriveType\r\n" });
    expectNoMountsKnown(await defaultLocationEnv(), "win32");
  });

  it("control: a real line from mount is a known mount list", async () => {
    onPlatform("darwin");
    fake.programs.set("mount", { stdout: "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n" });
    const env = await defaultLocationEnv();
    expect(env.mounts).toEqual([{ path: "/", removable: false, network: false }]);
    expect(env.mountsKnown).toBe(true);
    expect(place(env)).toEqual({ kind: "device", certain: true });
  });

  it("control: linux reads /proc/mounts when it is there, and mount is not asked", async () => {
    onPlatform("linux");
    fake.procMounts = "/dev/sda2 / ext4 rw,relatime 0 0\n";
    const env = await defaultLocationEnv();
    expect(env.mounts).toEqual([{ path: "/", removable: false, network: false }]);
    expect(env.mountsKnown).toBe(true);
    expect(fake.calls).toHaveLength(0);
  });

  it("control: an error from mount is an unknown mount list, whatever text came with it", async () => {
    onPlatform("darwin");
    // A program stopped at its time limit after part of its output: the text is thrown away with the error.
    fake.programs.set("mount", {
      err: Object.assign(new Error("Command failed: mount"), { killed: true, signal: "SIGTERM" }),
      stdout: "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n",
    });
    const env = await defaultLocationEnv();
    expectNoMountsKnown(env, "darwin");
    expect(fake.calls).toHaveLength(1);
  });
});
