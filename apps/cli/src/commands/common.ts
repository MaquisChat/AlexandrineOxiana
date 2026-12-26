import { SPEECH_MODELS } from "@ao/library";
import type { Command } from "commander";
import { COOKIES_ACKNOWLEDGEMENT, copiesInPrivateFolder, type BrowserName, type CaptureOutcome } from "@ao/library";
import type { Project, SourceFile } from "@ao/core";
import { WORKING_COPY_NOTICE } from "@ao/shared";
import { EXIT, ExitError, scrubPaths } from "../errors.js";
import { createOut, itemView, visible, type ItemView, type Out } from "../output.js";
import { confirm, isInteractive } from "../prompt.js";
import { openProject, openSession, type Session } from "../session.js";

export const BROWSERS: BrowserName[] = ["chrome", "firefox", "safari", "edge", "brave"];

export interface GlobalOpts {
  library?: string;
  json?: boolean;
}

/** Runs a command body with the library open (and always closed again). */
export interface IntegrityView {
  /** The project's name, or "library" for the library as a whole. */
  project: string;
  kind: string;
  detail: string;
  /** R798 7: the folder (`Projects/<place>`) of a project left out at the opening (its record damaged or not opened). */
  place?: string;
}

/** The library's integrity warnings (repo.integrityWarnings), in plain words without paths. */
export function integrityViews(s: Session): IntegrityView[] {
  const names = new Map(s.repo.listProjects().map((p) => [p.id, p.name]));
  return s.repo.integrityWarnings.map((w) => ({
    project: w.projectId === "*" ? "library" : (names.get(w.projectId) ?? "a project"),
    kind: w.kind,
    detail: scrubPaths(w.detail),
    ...((w.kind === "project-record-damaged" || w.kind === "project-record-unreadable") && w.file?.startsWith("Projects/") ? { place: w.file.slice("Projects/".length) } : {}),
  }));
}

/** The integrity warnings of the library most recently opened (for --json error output). */
let lastWarnings: IntegrityView[] = [];
export const lastIntegrityWarnings = (): IntegrityView[] => lastWarnings;

/**
 * Runs a command body with the library open (and always closed again). Integrity warnings found
 * when the library was opened (R81 C1) are printed on stderr and added to the --json document.
 */
export async function withSession<T>(
  cmd: Command,
  write: boolean,
  body: (s: Session, out: Out, opts: Record<string, unknown>) => Promise<T>,
  open: { noHeal?: boolean } = {},
): Promise<T> {
  const opts = cmd.optsWithGlobals() as GlobalOpts & Record<string, unknown>;
  const plain = createOut(opts.json === true);
  const s = await openSession({ library: opts.library, write, ...(open.noHeal ? { noHeal: true } : {}) });
  try {
    const warnings = integrityViews(s);
    lastWarnings = warnings;
    // R798 7: a project left out at the opening is named by its folder (outside text: made visible, one line).
    for (const w of warnings) plain.progress(`Warning: ${w.place !== undefined ? `Projects/${visible(w.place)}` : w.project}: ${w.detail}`);
    const out: Out = warnings.length
      ? { ...plain, data: (v) => plain.data(v && typeof v === "object" && !Array.isArray(v) ? { ...(v as object), integrityWarnings: warnings } : v) }
      : plain;
    return await body(s, out, opts);
  } finally {
    await s.close();
  }
}

export async function withProject<T>(
  cmd: Command,
  write: boolean,
  body: (s: Session, project: Project, out: Out, opts: Record<string, unknown>) => Promise<T>,
): Promise<T> {
  return withSession(cmd, write, async (s, out, opts) => body(s, await openProject(s, opts.project as string | undefined), out, opts));
}

/** Decision 38 (b): said once, before a helper job of an encrypted project begins, where its unencrypted copy lies in the private folder. */
export async function sayWorkingCopy(s: Session, projectId: string, out: Out): Promise<void> {
  if (await copiesInPrivateFolder(s.repo, projectId)) out.progress(WORKING_COPY_NOTICE);
}

// The speech models the app accepts (R158, one definition in @ao/shared).
const MODELS: readonly string[] = SPEECH_MODELS;

/** `--model`: one of the transcription models, or undefined. */
export function parseModel(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (!MODELS.includes(String(v))) throw new ExitError(`"${String(v)}" is not a transcription model.`, EXIT.failure, `Choose one of: ${MODELS.join(", ")}`);
  return String(v);
}

/** `--language`: `auto` or a language code such as en or pt-BR. */
export function parseLanguage(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  const l = String(v);
  if (l !== "auto" && !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(l)) {
    throw new ExitError(`"${l}" is not a language code.`, EXIT.failure, "Use auto, or a code such as en, fr or pt-BR.");
  }
  return l;
}

export function parseBrowser(v: unknown): BrowserName | undefined {
  if (v === undefined) return undefined;
  const b = String(v).toLowerCase() as BrowserName;
  if (!BROWSERS.includes(b)) throw new ExitError(`"${String(v)}" is not a supported browser.`, EXIT.failure, `Choose one of: ${BROWSERS.join(", ")}`);
  return b;
}

/**
 * Using the browser session needs the project's one-time acknowledgement. Interactive: show the
 * library's exact text and ask. Otherwise `--acknowledge-cookies`. Nothing about the cookies
 * themselves is ever read, printed or logged here.
 */
export async function ensureCookieAcknowledgement(s: Session, project: Project, browser: BrowserName | undefined, flag: boolean): Promise<void> {
  if (!browser || project.captureAcknowledgements?.cookies) return;
  if (flag) {
    await s.repo.acknowledge(project.id, "cookies");
    return;
  }
  if (!isInteractive()) {
    throw new ExitError(COOKIES_ACKNOWLEDGEMENT, EXIT.acknowledgement, "Run again with --acknowledge-cookies to confirm this, or run it in a terminal to be asked.");
  }
  process.stderr.write(`\n${COOKIES_ACKNOWLEDGEMENT}\n\n`);
  if (!(await confirm("Do you want to use your browser session for this project?"))) {
    throw new ExitError("Understood. Nothing was captured.", EXIT.acknowledgement);
  }
  await s.repo.acknowledge(project.id, "cookies");
}

export const LEGAL_BASIS_HINT =
  'Add --legal-basis "<text>" to this command, or give the project a default when you create it with: ao project create <name> --default-legal-basis "<text>"';

/**
 * Exit code of a run of items: denial 2, then needs-the-researcher 4 (legal basis missing, or a
 * profile paused by the platform's rate limit), then any failure 1, else 0.
 */
export function exitForItems(items: Array<Pick<CaptureOutcome, "status" | "errorCode">>): number {
  const failed = items.filter((i) => i.status === "failed");
  if (failed.some((i) => i.errorCode === "POLICY_DENIED")) return EXIT.denied;
  if (failed.some((i) => i.errorCode === "LEGAL_BASIS_REQUIRED")) return EXIT.needsAction;
  if (items.some((i) => i.status === "incomplete" && i.errorCode === "RATE_LIMITED")) return EXIT.needsAction;
  if (failed.length > 0) return EXIT.failure;
  return EXIT.ok;
}

export async function viewOf(s: Session, projectId: string, o: CaptureOutcome): Promise<ItemView> {
  let sf: SourceFile | undefined;
  if (o.sourceId) sf = await s.repo.getSource(projectId, o.sourceId).catch(() => undefined);
  return itemView(o, sf);
}

/**
 * Rate-limit waits are 60/120/240 s. AO_RATE_LIMIT_WAIT_MS shortens them, but only under test
 * (NODE_ENV=test or VITEST set): outside tests it is ignored so a platform that is already
 * limiting requests is never hammered.
 */
export function rateLimitWaitOverride(env: NodeJS.ProcessEnv = process.env): { sleep: (ms: number) => Promise<void> } | undefined {
  if (env.NODE_ENV !== "test" && !env.VITEST) return undefined;
  const raw = env.AO_RATE_LIMIT_WAIT_MS;
  const ms = Number(raw);
  return raw && Number.isFinite(ms) && ms >= 0 ? { sleep: () => new Promise((r) => setTimeout(r, ms)) } : undefined;
}
