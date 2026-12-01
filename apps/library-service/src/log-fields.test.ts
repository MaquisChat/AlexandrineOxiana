/**
 * FR-794 (R755): a log line about a failure carries the KIND of the error and codes, never its message. One helper
 * (`errorLogFields`) builds what such a line carries. R775: a guard reads the service's sources with the TypeScript
 * parser and lets a log call through only when everything it is handed is on an allow-list.
 */
// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { ApiError, errorLogFields, kindNote } from "./errors.js";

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

describe("kindNote (R775)", () => {
  it("keeps a note that begins with one of the sink's own beginnings, bounded; any other note is undefined", () => {
    expect(kindNote("find: a search did not answer in time", ["find:"])).toBe("find: a search did not answer in time");
    expect(kindNote("zotero sync: x".padEnd(400, "y"), ["zotero sync"], 300)).toHaveLength(300);
    expect(kindNote(`metadata lookup via openalex failed: ${MESSAGE}`, ["find:"])).toBeUndefined();
    expect(kindNote(`a find: ${MESSAGE}`, ["find:"])).toBeUndefined();
    expect(kindNote(new Error("find: x"), ["find:"])).toBeUndefined();
  });
});

// ---- the guard: what a log call of the service is handed (R775: an allow-list, read with the TypeScript parser) ----

interface Finding {
  file: string;
  line: number;
  rule: string;
  text: string;
}

/** A logger's methods. */
const LEVELS = new Set(["fatal", "error", "warn", "info", "debug", "trace"]);
/** Helpers whose result a log line may carry: they build it from an error's kind, codes and frames, or keep a note only when it names kinds. */
const HELPERS = new Set(["errorLogFields", "kindNote"]);
/** A call whose value a field may hold: the error's kind. */
const VALUE_CALLS = new Set([...HELPERS, "errorName"]);
/**
 * The names (a plain identifier, or the property read last) whose value a field may hold. Each holds an id, a count, a
 * kind or a code of the app's own, never a path, a file's name, a title, a person's name, an address or an error.
 */
const NAMES = new Set([
  "attempt", // which try of the moved library's opening (a count)
  "code", // an ApiError's code, or a child process's exit code (logged as `errCode`)
  "kind", // the label the service gives its own registered work ("find's opening", "backup" …)
  "length", // a count
  "signal", // a process signal's name (SIGTERM …)
  "what", // the label the service gives its own background work (a literal at every call)
  "when", // "before the first byte" | "while sending"
]);
/** Files allowed to use `console.`, each with its reason (none today: the launcher writes to stderr through `process.stderr`). */
const CONSOLE_FILES: Record<string, string> = {};

const isLogger = (e: ts.Expression): boolean => {
  const x = skip(e);
  if (ts.isIdentifier(x)) return x.text === "log" || x.text === "logger";
  return ts.isPropertyAccessExpression(x) && (x.name.text === "log" || x.name.text === "logger");
};
const skip = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) ? skip(e.expression) : e);
const isLiteralText = (e: ts.Expression): boolean => ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e);
const isHelperCall = (e: ts.Expression, names: Set<string>): boolean => ts.isCallExpression(e) && ts.isIdentifier(e.expression) && names.has(e.expression.text);

/** Whether a field's value is one a log line may carry. */
function allowedValue(x: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(x)) return allowedValue(x.expression);
  if (isLiteralText(x) || ts.isNumericLiteral(x)) return true;
  if (x.kind === ts.SyntaxKind.TrueKeyword || x.kind === ts.SyntaxKind.FalseKeyword || x.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(x)) return x.text === "undefined" || NAMES.has(x.text);
  if (ts.isPropertyAccessExpression(x)) return NAMES.has(x.name.text);
  return isHelperCall(x, VALUE_CALLS);
}

/**
 * Every call of a logger (`log.<level>(…)`, `x.log.<level>(…)`, `logger.<level>(…)`) in `src` must hand it a string
 * literal as its message and, as its fields, a helper's result or an object literal of allowed values; a logger's method
 * taken as a value, and `console.` outside the files named above, are refused.
 */
function checkSource(src: string, file: string): Finding[] {
  const f = file.split(sep).join("/");
  const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: Finding[] = [];
  const find = (node: ts.Node, rule: string): void => {
    out.push({ file: f, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, rule, text: node.getText(sf).replace(/\s+/gu, " ").slice(0, 120) });
  };
  const checkCall = (call: ts.CallExpression): void => {
    const [first, second, ...more] = call.arguments;
    if (more.length) find(call, "too many arguments");
    if (!first) return;
    if (isLiteralText(first)) {
      if (second) find(call, "message before fields");
      return;
    }
    if (second && !isLiteralText(second)) find(second, "message not a literal");
    if (isHelperCall(first, HELPERS)) return;
    if (!ts.isObjectLiteralExpression(first)) return find(first, "fields not an object literal");
    for (const p of first.properties) {
      if (ts.isSpreadAssignment(p)) {
        if (!isHelperCall(p.expression, HELPERS)) find(p, "spread");
      } else if (ts.isShorthandPropertyAssignment(p)) {
        if (!NAMES.has(p.name.text)) find(p, "field");
      } else if (ts.isPropertyAssignment(p)) {
        if (!allowedValue(p.initializer)) find(p, "field");
      } else find(p, "field");
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === "console" && !(f.split("/").pop()! in CONSOLE_FILES)) {
      const p = node.parent;
      const isName = (ts.isPropertyAccessExpression(p) && p.name === node) || (ts.isPropertyAssignment(p) && p.name === node);
      if (!isName) find(node, "console");
    }
    if ((ts.isPropertyAccessExpression(node) && LEVELS.has(node.name.text) && isLogger(node.expression))) {
      const p = node.parent;
      if (ts.isCallExpression(p) && p.expression === node) checkCall(p);
      else find(node, "logger method as a value");
    }
    if (ts.isElementAccessExpression(node) && isLogger(node.expression)) find(node, "logger method as a value");
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && isLogger(node.initializer)) find(node, "logger method as a value");
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function scanFiles(dir: string): Finding[] {
  const out: Finding[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.ts$/u.test(name) && !/\.test\.ts$/u.test(name)) out.push(...checkSource(readFileSync(p, "utf8"), relative(dir, p)));
    }
  };
  walk(dir);
  return out;
}

const findingsOf = (code: string): string[] => checkSource(code, "x.ts").map((x) => `${x.line} ${x.rule}`);

describe("the service's log calls (FR-794, R775)", () => {
  it("every log call in the service's sources hands its logger only what the allow-list lets through", () => {
    expect(scanFiles(SRC).map((x) => `${x.file}:${x.line} ${x.rule}: ${x.text}`)).toEqual([]);
  });

  it("refuses an error, a part of one or its text under any name, and a logger's method taken as a value", () => {
    for (const code of [
      // The review's 28 shapes (R775 I2), caught and missed alike.
      `log.warn({ err: err.message }, "x");`,
      `log.warn({ err: (err as Error).message }, "x");`,
      `log.warn({ err: String(err) }, "x");`,
      "log.warn({ err: `${err}` }, \"x\");",
      `log.warn({ err: this.describe(err) }, "x");`,
      `log.warn({ err }, "x");`,
      `log.warn({ err: JSON.stringify(err) }, "x");`,
      `log.warn({ err: inspect(err) }, "x");`,
      `log.warn(err, "x");`,
      `log.warn({ stack: e.stack }, "x");`,
      `log.warn({ note: err instanceof Error ? err.name : "error" }, "x");`,
      `log.warn({ err: err.cause }, "x");`,
      `log.warn({ errors: agg.errors }, "x");`,
      `log.warn({ reason: r.reason }, "x");`,
      `log.warn({ reason }, "x");`,
      `log.warn({ x }, "x");`,
      `log.warn({ why }, "x");`,
      `log.warn({ ex }, "x");`,
      `log.warn({ err: err.toString() }, "x");`,
      `log.warn({ err: "" + err }, "x");`,
      `log.warn({ err: err["message"] }, "x");`,
      `log.warn({ ...err }, "x");`,
      `log.warn({ err: err as Error }, "x");`,
      `log.warn({ body }, "x");`,
      `log.warn({ path: p }, "x");`,
      `log.warn({ name: project.name }, "x");`,
      `logger.warn({ err }, "x");`,
      `console.error(err);`,
      `const { warn } = log; warn({ err }, "x");`,
      `p.catch(log.warn);`,
      `log.warn("a) b", { err });`,
      // And the brief's: a message that is not a literal, a logger's method passed on, an error by any other way.
      "log.warn({}, `${title} failed`);",
      `log.warn({}, msg);`,
      `log.warn(why instanceof Error ? errorLogFields(why) : (why as object), "x");`,
      `x.then(null, log.error);`,
      `this.opts.log.warn({ err: describe(err) }, "x");`,
      `request.log.error({ note: err.message.slice(0, 80) }, "x");`,
      `app.log.info({ ...note }, "x");`,
      `this.log?.warn({ title: source.title }, "x");`,
      `log["warn"]({}, "x");`,
      `const warn = log.warn.bind(log);`,
      `console.log("started");`,
      `const c = console; c.warn("x");`,
      `log.warn({ note }, "find and acquire");`,
      `log.warn({ warning: scrubPaths(w, roots) }, "x");`,
    ]) {
      expect(findingsOf(code), code).not.toEqual([]);
    }
  });

  it("a finding names its file and line", () => {
    expect(checkSource(`const a = 1;\n\nlog.warn({ err }, "x");\n`, "dir/y.ts")).toEqual([{ file: "dir/y.ts", line: 3, rule: "field", text: "err" }]);
  });

  it("lets through each shape the service's sources use", () => {
    for (const code of [
      `this.opts.log.warn(errorLogFields(err), "x");`,
      `state.opts.log.warn({ ...errorLogFields(err), attempt }, "x");`,
      `this.opts.log.warn({ ...errorLogFields(err), work: what }, "background work failed");`,
      `this.opts.log.warn({ ...errorLogFields(err), work: kind }, "work failed");`,
      `req.log.info({ errCode: e.code, when }, "a media address ended");`,
      `this.log?.warn({ errCode: code, signal }, "keeping the Mac awake stopped");`,
      `this.log?.warn(errorLogFields(err), "keeping the Mac awake could not start");`,
      `this.opts.log.warn({ errors: r.errors.length }, "index rebuild");`,
      `svc.app.log.info({ signal }, "shutting down");`,
      `this.opts.log.info({}, "x");`,
      `app.log.warn("A paired browser's new port could not be saved.");`,
      "req.log.warn(`A fixed sentence.`);",
      `this.opts.log.warn({ warning: kindNote(w, ["library.sqlite could not be opened"]) }, "index");`,
      `if (note.startsWith("find:")) this.opts.log.info({ note: kindNote(note, ["find:"]) }, "find and acquire");`,
      `state.opts.log.info({ note: kindNote(scrubPaths(String(note), state.roots), ["zotero sync"], 300) }, "zotero sync");`,
      `const state = new State({ log: app.log });`,
    ]) {
      expect(findingsOf(code), code).toEqual([]);
    }
  });
});
