import { basename } from "node:path";
import type { CaptureOutcome, ProfileCaptureReport } from "@ao/library";
import type { SourceFile } from "@ao/core";
import { classifyUrl, plainReason } from "@ao/library";
import { editsNotCheckedText } from "@ao/shared";

/** C0 and C1 control characters (ESC among them), DEL, and the characters that reorder or break a line (FR-651). */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;
const NAMED: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };
const escapeOf = (c: string): string => {
  const n = c.charCodeAt(0);
  return NAMED[c] ?? (n < 0x100 ? `\\x${n.toString(16).toUpperCase().padStart(2, "0")}` : `\\u${n.toString(16).toUpperCase().padStart(4, "0")}`);
};

/**
 * Text from outside (a file name, a title, a message quoted from a file) as the terminal may show it
 * (FR-651): every control or direction character becomes a visible escape (`\x1B`, `\n`, `\u202E`), so
 * nothing in it acts on the terminal or fakes a line. Every other character is kept as it is. Every
 * command that prints one item per line (import, capture, capture-profile, list, recheck, transcribe, export,
 * verify-audit, project create, library create/open, tools versions, zotero sync) puts outside text through
 * it, so one item is one line; the passphrase prompt shows the project's name through it too.
 * The debug-only sinks (AO_DEBUG: the stack in index.ts, the worker's log lines in worker.ts, the Zotero
 * debug notes) stay raw on purpose: they are for a developer reading a trace.
 */
export function visible(text: string): string {
  return text.replace(CONTROL, escapeOf);
}

/** A whole message the tool writes: as `visible`, but the tool's own line breaks stay. */
export function visibleLines(text: string): string {
  return text.split("\n").map(visible).join("\n");
}

/** What JSON.stringify leaves raw inside a string (it escapes C0 itself; the line breaks between its tokens stay). */
const JSON_RAW = /[\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;

/** JSON text whose strings carry DEL, C1 or direction characters as `\uXXXX`: the same document, nothing raw on the terminal. */
export function jsonVisible(json: string): string {
  return json.replace(JSON_RAW, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export interface Out {
  json: boolean;
  /** Human text (or the single JSON document at the end) to stdout. */
  line(text?: string): void;
  /** Progress and hints to stderr. */
  progress(text: string): void;
  /** Emits the machine document (only in --json mode). */
  data(value: unknown): void;
}

export function createOut(json: boolean): Out {
  return {
    json,
    line(text = "") {
      if (!json) process.stdout.write(`${visibleLines(text)}\n`);
    },
    progress(text) {
      process.stderr.write(`${visibleLines(text)}\n`);
    },
    data(value) {
      if (json) process.stdout.write(`${jsonVisible(JSON.stringify(value, null, 2))}\n`);
    },
  };
}

/** `Projects/<P>/Sources/<folder>` -> `<folder>` (the readable label of a source). */
export const folderLabel = (folder: string): string => basename(folder);

/** A link without tracking parameters or credentials: safe to print and to put in machine output. */
export function safeUrl(url: string): string {
  return classifyUrl(url).canonicalUrl;
}

export interface ItemView {
  url: string;
  status: CaptureOutcome["status"];
  sourceId?: string;
  folder?: string;
  title?: string;
  reason?: string;
  errorCode?: string;
}

/** An outcome plus where its source lives (library-relative) and its readable title. */
/** The library's "Use my browser session" wording, as this tool says it. */
export const loginHint = (reason: string): string => reason.replace("'Use my browser session'", "--cookies-from-browser <browser> (chrome, firefox, safari, edge or brave)");

export function itemView(o: CaptureOutcome, sf?: SourceFile): ItemView {
  return {
    url: safeUrl(o.url),
    status: o.status,
    ...(o.sourceId ? { sourceId: o.sourceId } : {}),
    ...(sf ? { folder: sf.source.folder, title: folderLabel(sf.source.folder) } : {}),
    ...(o.reason ? { reason: loginHint(o.reason) } : {}),
    ...(o.errorCode ? { errorCode: o.errorCode } : {}),
  };
}

const pad = (s: string) => s.padEnd(12);

/** One human line per item, plus the reason (if any) on an indented line. */
export function itemLines(v: ItemView): string[] {
  const where = v.folder ? `${visible(v.title ?? "")}  →  ${visible(v.folder)}` : visible(v.url);
  const lines = [`${pad(v.status)}${where}`];
  if (v.reason) lines.push(`${" ".repeat(12)}${visible(v.reason)}`);
  return lines;
}

export function profileLines(r: ProfileCaptureReport): string[] {
  const head =
    r.status === "completed" ? "Profile capture finished." : r.status === "paused-rate-limited" ? "Profile capture paused." : "Profile capture did not finish.";
  const lines = [head];
  if (r.reason) lines.push(loginHint(r.reason));
  lines.push(
    `  saved ${r.created}, already had ${r.duplicates}, partly saved ${r.incomplete}, failed ${r.failed}`,
    `  edited since last time ${r.edited}, no longer on the platform ${r.newlyUnavailable}, back again ${r.reappeared}`,
  );
  // FR-106: posts that look edited but whose own data could not be fetched to check.
  if (r.editsNotChecked) lines.push(`  ${editsNotCheckedText(r.editsNotChecked)}`);
  if (r.status === "completed" && !r.listComplete) {
    // FR-1035: a list that was not whole can still have shown that a post is gone.
    if (!r.newlyUnavailable) lines.push("  The list was filtered or cut short, so removed posts were not checked.");
    else if (r.errorCode !== "LIST_INCOMPLETE") lines.push(`  ${plainReason("LIST_INCOMPLETE")}`);
  }
  if (r.status === "paused-rate-limited") lines.push("  Run the same command later: it continues where it stopped.");
  return lines;
}
