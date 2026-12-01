/**
 * FR-794 (R755): a log line about a failure carries the KIND of the error and codes, never its message. One helper
 * (`errorLogFields`) builds what such a line carries; a scan of the service's sources refuses a log call that is
 * handed an error's message, its text (`String(err)`, `describe(…)`) or the error object itself.
 */
// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ApiError, errorLogFields } from "./errors.js";

const SRC = dirname(fileURLToPath(import.meta.url));
const REPO = join(SRC, "..", "..", "..");

/** What a message can hold that identifies a project: none of it may reach a log line. */
const PLANTED = [
  "Interviews with Maria Okafor",
  "“Fieldnotes from the harbour”",
  '"consent form.pdf"',
  "Projects/Fieldwork 2024/sources/2024-03-01 Talk/original.mp4",
  "Maria Okafor",
  "https://host.example/x?key=SECRET123",
  "SECRET123",
  "Fieldwork 2024",
  "consent form",
];
const MESSAGE = `Could not read "consent form.pdf" of “Fieldnotes from the harbour” (Interviews with Maria Okafor) at Projects/Fieldwork 2024/sources/2024-03-01 Talk/original.mp4 from https://host.example/x?key=SECRET123`;

describe("errorLogFields (FR-794)", () => {
  it("a TypeError: its kind and its frames, nothing of its message", () => {
    const fields = errorLogFields(new TypeError(MESSAGE));
    const text = JSON.stringify(fields);
    for (const bad of PLANTED) expect(text, bad).not.toContain(bad);
    expect(fields.err).toBe("TypeError");
    expect(fields.at?.length).toBeGreaterThan(0);
    for (const f of fields.at!) expect(f).toMatch(/^at /u);
    // Each frame's path is made relative to the app: the checkout's own place is not in it.
    expect(text).not.toContain(REPO);
    expect(fields.at!.some((f) => f.includes("log-fields.test.ts"))).toBe(true);
  });

  it("a system error: its kind and the system's code under `errno` (a field called `code` is blanked by the logger)", () => {
    const e = Object.assign(new Error(`ENOENT: no such file or directory, open '/Users/ana/Library Root/${PLANTED[3]}'`), { code: "ENOENT", errno: -2, syscall: "open", path: `/Users/ana/${PLANTED[3]}` });
    const fields = errorLogFields(e);
    expect(fields).toMatchObject({ err: "Error", errno: "ENOENT" });
    expect(fields).not.toHaveProperty("code");
    const text = JSON.stringify(fields);
    for (const bad of [...PLANTED, "/Users/ana", "no such file"]) expect(text, bad).not.toContain(bad);
  });

  it("an error of the app's own with a code: the code under `errCode`", () => {
    const fields = errorLogFields(new ApiError(409, "CONFLICT", MESSAGE, "Maria Okafor"));
    expect(fields).toMatchObject({ err: "ApiError", errCode: "CONFLICT" });
    const text = JSON.stringify(fields);
    for (const bad of PLANTED) expect(text, bad).not.toContain(bad);
  });

  it("a message whose own lines look like the stack's frames: they are not taken as frames", () => {
    const e = new Error(`first line\n    at Projects/Fieldwork 2024/notes.txt:1:1\n    at Maria Okafor (https://host.example/x?key=SECRET123:2:2)`);
    const text = JSON.stringify(errorLogFields(e));
    for (const bad of PLANTED) expect(text, bad).not.toContain(bad);
    expect(text).not.toContain("notes.txt");
  });

  it("a message changed after the stack was read (so it is not found in the stack): no frames are logged (R775, Minor 1)", () => {
    const e = new Error(`first line\n    at Projects/Fieldwork 2024/consent form.pdf:1:1\n    at x (https://host.example/x?key=SECRET123:1:1)`);
    void e.stack;
    e.message = "changed afterwards";
    const fields = errorLogFields(e);
    const text = JSON.stringify(fields);
    for (const bad of PLANTED) expect(text, bad).not.toContain(bad);
    expect(fields).toEqual({ err: "Error" });
  });

  it("a code that is not of the expected form is left out; a name that is not a plain word is Error", () => {
    const e = Object.assign(new Error("x"), { code: "Maria Okafor's file" });
    e.name = "Interviews with Maria";
    expect(errorLogFields(e)).toEqual({ err: "Error", at: expect.any(Array) });
    expect(errorLogFields("Projects/Fieldwork 2024 failed")).toEqual({ err: "Error" });
    expect(errorLogFields(undefined)).toEqual({ err: "Error" });
    expect(errorLogFields({ message: MESSAGE })).toEqual({ err: "Error" });
  });
});

// ---- the guard: what a log call of the service is handed --------------------------------------

interface Finding {
  file: string;
  line: number;
  rule: string;
  text: string;
}

/** A logger's call: `log.warn(`, `this.log?.error(`, `opts.log.info(`, `req.log.warn(`, `app.log.error(` … */
const LOG_CALL = /\blog\??\s*\.\s*(?:fatal|error|warn|info|debug|trace)\s*\(/gu;
/** A name an error is held by in this code. */
const ERR_NAME = String.raw`(?:err\w*|e|e\d|error|failure|cause)`;
const RULES: Array<{ rule: string; re: RegExp }> = [
  { rule: "message", re: /\.message\b/u },
  { rule: "stack", re: /\.stack\b/u },
  // Its kind goes through the helper too, which keeps the frames and codes with it.
  { rule: "name-of-error", re: new RegExp(String.raw`\b${ERR_NAME}\.name\b`, "u") },
  { rule: "string-of-error", re: new RegExp(String.raw`\bString\(\s*${ERR_NAME}\s*\)`, "u") },
  { rule: "template-of-error", re: new RegExp(String.raw`\$\{\s*${ERR_NAME}\s*\}`, "u") },
  { rule: "describe", re: /\bdescribe\s*\(/u },
  // The error object itself: as a property's value, in shorthand, or as the first argument.
  { rule: "error-object", re: new RegExp(String.raw`(?:[:{,(]\s*)${ERR_NAME}\s*(?=[,})])`, "u") },
];

/** The text of the balanced (...) starting at `open` (the index of "("). */
function parenthesised(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}

const lineOf = (src: string, index: number): number => src.slice(0, index).split("\n").length;

function scanSource(src: string, file: string): Finding[] {
  const f = file.split(sep).join("/");
  if (/\.test\.ts$/u.test(f)) return [];
  const out: Finding[] = [];
  LOG_CALL.lastIndex = 0;
  for (let m = LOG_CALL.exec(src); m; m = LOG_CALL.exec(src)) {
    // What the helper builds from an error is what a log line may carry.
    const args = parenthesised(src, m.index + m[0].length - 1).replace(/\berrorLogFields\s*\(\s*\w+\s*\)/gu, "FIELDS");
    for (const { rule, re } of RULES) {
      if (re.test(args)) out.push({ file: f, line: lineOf(src, m.index), rule, text: args.replace(/\s+/gu, " ").slice(0, 120) });
    }
  }
  return out;
}

function scanFiles(dir: string): Finding[] {
  const out: Finding[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.ts$/u.test(name)) out.push(...scanSource(readFileSync(p, "utf8"), relative(dir, p)));
    }
  };
  walk(dir);
  return out;
}

const rulesOf = (code: string): string[] => scanSource(code, "src/x.ts").map((f) => f.rule);

describe("the service's log calls (FR-794)", () => {
  it("the service's sources hand no log call an error's message, its text or the error itself", () => {
    expect(scanFiles(SRC).map((f) => `${f.file}:${f.line} ${f.rule}: ${f.text}`)).toEqual([]);
  });

  it("refuses each way of handing a log call an error", () => {
    for (const [code, rule] of [
      [`this.opts.log.warn({ err: err.message }, "x");`, "message"],
      [`this.log?.warn({ err: err instanceof Error ? err.message : err }, msg);`, "message"],
      [`req.log.error({ stack: e.stack }, "x");`, "stack"],
      [`state.opts.log.info({ note: err instanceof Error ? err.name : "error" }, "x");`, "name-of-error"],
      [`state.opts.log.info({ note: String(err) }, "x");`, "string-of-error"],
      ["log.warn({ note: `failed: ${err}` }, \"x\");", "template-of-error"],
      [`this.opts.log.warn({ err: this.describe(err) }, "x");`, "describe"],
      [`state.opts.log.warn({ err: state.describe(failure) }, "x");`, "describe"],
      [`app.log.error({ err }, "x");`, "error-object"],
      [`app.log.error({ err: e }, "x");`, "error-object"],
      [`app.log.error({ error: failure, attempt }, "x");`, "error-object"],
      [`req.log.warn(err, "x");`, "error-object"],
      [`opts.log.warn({\n  err: err2,\n}, "x");`, "error-object"],
    ] as const) {
      expect(rulesOf(code), code).toContain(rule);
    }
  });

  it("lets through what the helper builds, codes and plain notes", () => {
    for (const code of [
      `this.opts.log.warn(errorLogFields(err), "x");`,
      `state.opts.log.warn({ ...errorLogFields(err), attempt }, "x");`,
      `req.log.info({ code: e.code, when }, "a media address ended");`,
      `this.opts.log.warn({ errors: r.errors.length }, "index rebuild");`,
      `app.log.warn("A paired browser's new port could not be saved.");`,
      `this.opts.log.info({ note }, "find and acquire");`,
    ]) {
      expect(rulesOf(code), code).toEqual([]);
    }
  });
});
