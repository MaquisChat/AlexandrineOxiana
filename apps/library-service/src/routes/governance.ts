/**
 * Governance (spec 6; R96): the project's governance.yaml as text. PUT validates it with the core
 * schema after a safe YAML pre-parse (no custom tags, at most 64 KB, alias expansion capped), and
 * returns the effective policy's violations; a change that loosens the rules needs a `reason`,
 * which is recorded on the audit event (Repo.setGovernance). An edit names the version it was made
 * from (If-Match / `baseSha256`, the sha256 GET returns); a file changed since → 409 CONFLICT.
 * Only an explicit pictureComments enable or carry can preserve approval after a save. Read and
 * save report effective approval for the returned revision, never the reason or approver.
 *
 * Also the two governance controls that keep files (Task 36): protocol approval documents dropped
 * onto the protocol record (stored under `<Project>/protocol/`, sealed in encrypted projects), and
 * retention — the raw originals due under `retention.rawDataDestroyAfter`, and their destruction
 * (only those due, only with `confirm: true`, and in no other library than the one the request names:
 * the list of what is due names its own; FR-839), answered with the destruction certificate. A
 * certificate is always shown as written at the destruction together with its amendments and the
 * resulting status of its backups step (R147): in the answer to a destruction, and in the list of
 * the project's certificates.
 *
 * The time zone, the approval documents and the certificates may name the library they are asked of (FR-1013), as the
 * rules (R1088) and a destruction do: with another one open they are refused before anything of it is read or written
 * (409 LIBRARY_CLOSED, reason `other-library`). A request that names none is served as before (an older screen).
 */
import { userInfo } from "node:os";
import type { FastifyInstance } from "fastify";
import { isAlias, isNode, parseDocument, visit } from "yaml";
import { GovernanceParseError, effectivePolicy, parseGovernance, parseGovernanceWithWarnings } from "@ao/core";
import { GOVERNANCE_NOTES_SHOWN, andMoreText, type GovernanceReadability, type GovernanceUnmet } from "@ao/shared";
import {
  GOVERNANCE_MAX_BYTES,
  GovernanceConflictError,
  GovernanceLooseningError,
  ProjectLockedError,
  addProtocolDocuments,
  destroyRaw,
  isClosed,
  listDestructions,
  listProtocolDocuments,
  researcherName,
  retentionDay,
  retentionDue,
  scrubPaths,
  setProjectTimeZone,
  whileOpen,
} from "@ao/library";
import { ApiError, badRequest } from "../errors.js";
import type { Session } from "../state.js";
import { bodyOf, optBool, optStr, projectParam, refuseOtherLibrary, str, strArray, type Ctx, type Obj } from "./util.js";
import { isLocalAbsolutePath } from "./local-path.js";


const whoAmI = (): string => {
  try {
    return userInfo().username;
  } catch {
    return "researcher";
  }
};

/** Aliases allowed in a governance file (each one may expand a whole subtree). */
const MAX_ALIASES = 20;

/** Refuses YAML that is too large, uses tags, or relies on alias expansion; then the schema decides. */
export function safeYamlCheck(text: string): void {
  if (Buffer.byteLength(text, "utf8") > GOVERNANCE_MAX_BYTES) throw badRequest(`governance.yaml must be at most ${GOVERNANCE_MAX_BYTES / 1024} KB.`);
  const doc = parseDocument(text, { schema: "core", customTags: [], uniqueKeys: true, prettyErrors: false });
  if (doc.errors.length) throw badRequest(`governance.yaml is not valid YAML: ${doc.errors[0]!.message.split("\n")[0]}`);
  let aliases = 0;
  let tagged = false;
  visit(doc, (_key, node) => {
    if (isAlias(node)) aliases++;
    else if (isNode(node) && node.tag && !/^tag:yaml\.org,2002:(str|int|float|bool|null|map|seq)$/.test(node.tag)) tagged = true;
  });
  if (tagged) throw badRequest("governance.yaml may not use YAML tags (such as !!binary or custom tags).");
  if (aliases > MAX_ALIASES) throw badRequest("governance.yaml uses too many aliases.");
  // Expansion itself is bounded by the parser's maxAliasCount when converting.
  try {
    doc.toJS({ maxAliasCount: MAX_ALIASES });
  } catch (err) {
    throw badRequest(`governance.yaml cannot be read safely: ${err instanceof Error ? err.message.split("\n")[0] : "alias expansion too large"}`);
  }
}

/**
 * Whether the policy engine can read these rules (R379 FR-A18, R58): when it cannot, every request
 * in the project is refused, so the answer says so with the engine's own messages, one line per
 * problem (the key and what is wrong; no path, no stack); readable rules carry their non-fatal
 * warnings (a key in an old spelling, an exception that waives nothing).
 */
export function governanceReadability(yaml: string, roots: Iterable<string>): GovernanceReadability {
  // R397 c, d: one line; no control characters or marks that reorder or hide text (taken out before
  // the paths are scrubbed, so they cannot split a path); no path; at most MAX_LINE_CHARS (R397 b).
  const clean = (t: string) => {
    const line = scrubPaths(t.replace(/\s+/g, " ").replace(HIDDEN_CHARS, ""), roots).trim();
    // Cut by whole characters (code points), never half a surrogate pair (R421 c).
    const chars = [...line];
    return chars.length > MAX_LINE_CHARS ? `${chars.slice(0, MAX_LINE_CHARS - 1).join("")}…` : line;
  };
  try {
    const { config, warnings, notes } = parseGovernanceWithWarnings(yaml);
    effectivePolicy(config);
    // FR-636: the same warnings as a code and the rules file's key each (keys the parser makes; nothing is logged).
    // R770: bounded as the warnings are, with how many more there are.
    const more = notes.length - MAX_LINES;
    return {
      readable: true,
      issues: [],
      warnings: capped(warnings.map(clean).filter(Boolean)),
      notes: notes.slice(0, MAX_LINES),
      ...(more > 0 ? { notesMore: more } : {}),
    };
  } catch (err) {
    let issues: string[] = [];
    if (err instanceof GovernanceParseError && err.issues.length) issues = err.issues;
    else if (err instanceof Error) issues = [err.message.split("\n")[0]!.replace(/^governance\.yaml:\s*/, "").replace(/:\s*$/, "")];
    issues = issues.map(clean).filter(Boolean);
    return { readable: false, issues: issues.length ? capped(issues) : ["the rules file could not be read"], warnings: [], notes: [] };
  }
}

/**
 * FR-672 (R397 g): what readable rules ask that a project which is not encrypted cannot give, as the engine judges a
 * change (its `encrypt` and `pseudonymize-names` conditions, which such a project cannot honour); nothing for rules
 * that cannot be read (their own alert says it) or for an encrypted project.
 */
export function unmetRules(yaml: string, encrypted: boolean): GovernanceUnmet[] {
  if (encrypted) return [];
  let policy;
  try {
    policy = effectivePolicy(parseGovernance(yaml)).policy;
  } catch {
    return [];
  }
  const unmet: GovernanceUnmet[] = [];
  if (policy.encryption.atRest === "required") unmet.push("encryption");
  if (policy.identifiability.containsIdentifiable && policy.identifiability.pseudonymizeFileNames) unmet.push("pseudonymize-names");
  return unmet;
}

/** At most this many issues (or warnings, or notes) are sent, then "and N more." (R397 b, R770). */
const MAX_LINES = GOVERNANCE_NOTES_SHOWN;
/** Each issue or warning is at most this many characters (code points), cut with "…" (R397 b). */
const MAX_LINE_CHARS = 300;
/**
 * Taken out of issues and warnings (R397 d, R421 c): every control and format character (\p{Cc},
 * \p{Cf}: C0 and C1 controls, the soft hyphen, the bidi marks, embeddings, overrides and isolates,
 * the zero-width characters, the tag characters U+E0000–E007F), the invisible fillers U+034F,
 * U+115F, U+1160 and U+3164, and the variation selectors U+FE00–FE0F.
 */
const HIDDEN_CHARS = /[\p{Cc}\p{Cf}\u034F\u115F\u1160\u3164\uFE00-\uFE0F]/gu;

const capped = (lines: string[]): string[] => (lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), andMoreText(lines.length - MAX_LINES)] : lines);

/** The single issue when the project's rules file is missing (a link to nothing cannot be opened: R421 b) (R397 a). */
export const GOVERNANCE_MISSING_ISSUE = "The rules file (governance.yaml) is missing from this project's folder.";
/** The single issue when something that cannot be opened is in the rules file's place: a folder, a file without permission (R397 e), a link to a file that is not there (R421 b). */
export const GOVERNANCE_UNOPENABLE_ISSUE = "The rules file could not be opened.";

/** Only omission is an ordinary edit. Let the repository validate both visible fields and their combined length. */
function pictureCommentIntent(body: Obj) {
  if (!Object.hasOwn(body, "pictureComments")) return undefined;
  const value = body.pictureComments;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const { action, reason, by } = value as Obj;
    const keys = Object.keys(value);
    if (action === "carry" && keys.length === 1 && keys.includes("action")) return { action } as const;
    if (action === "enable" && !Object.hasOwn(body, "reason") && typeof reason === "string" && typeof by === "string"
      && keys.length === 3 && keys.every((key) => key === "action" || key === "reason" || key === "by")) {
      return { action, reason, by } as const;
    }
  }
  throw new GovernanceLooseningError([], []);
}

export function registerGovernance(app: FastifyInstance, ctx: Ctx): void {
  const { state } = ctx;

  // Keep the stop from request start. An intervening lock still counts after a subsequent unlock.
  const current = (s: Session, lock: AbortSignal) =>
    state.session === s && !s.closing.signal.aborted && !isClosed(s.lib) && !lock.aborted;

  app.get("/projects/:id/governance", async (req, reply) => {
    const s = state.requireSession();
    // The raw query: a repeated value stays a list (and is refused), not its first copy.
    refuseOtherLibrary(s, (req.query ?? {}) as Obj);
    const projectId = projectParam(ctx, req);
    const lock = s.repo.lockStopOf(projectId);
    const { yaml, sha256, file } = await s.repo.getGovernance(projectId);
    // The version an edit is made from: send it back as If-Match (or `baseSha256`).
    void reply.header("ETag", `"${sha256}"`);
    let violations: unknown[] = [];
    let pictureCommentsRequested = false;
    try {
      const rules = parseGovernance(yaml);
      violations = effectivePolicy(rules).violations;
      pictureCommentsRequested = rules.consent.instagramPictureComments === true;
    } catch {
      // unreadable rules: every request is denied; the text is still shown for fixing
    }
    // R397 a, e: no file (or one that cannot be opened) is not an empty file: the engine refuses everything until rules are put back.
    const readability: GovernanceReadability =
      file === "missing"
        ? { readable: false, issues: [GOVERNANCE_MISSING_ISSUE], warnings: [], notes: [] }
        : file === "unopenable"
          ? { readable: false, issues: [GOVERNANCE_UNOPENABLE_ISSUE], warnings: [], notes: [] }
          : governanceReadability(yaml, state.roots);
    const project = s.repo.getProject(projectId);
    const unmet = readability.readable ? unmetRules(yaml, project.encryption.enabled) : [];
    const pictureCommentsApproved = pictureCommentsRequested && !lock.aborted
      && await s.repo.hasPictureCommentApproval(projectId, sha256) && current(s, lock);
    // FR-808: the project's time zone (null: none) comes with the rules, so the capture card reads them in it.
    return { yaml, sha256, violations, ...readability, unmet, timeZone: project.timeZone ?? null, pictureCommentsApproved, libraryId: s.lib.id };
  });

  app.put("/projects/:id/governance", async (req) => {
    // No library (or a move): 503 as before. A save meant for another library is answered as such before this one's
    // own refusals (read-only, no such project, locked, input), which would describe a library it was not made for.
    // A body that is not an object names no library, so it keeps today's order (read-only, no such project, body).
    state.assertNotMoving();
    const s = state.requireSession();
    const raw: unknown = req.body;
    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) refuseOtherLibrary(s, raw as Obj);
    state.requireWritable();
    const projectId = projectParam(ctx, req);
    const b = bodyOf(req);
    const yaml = str(b, "yaml", 2 * GOVERNANCE_MAX_BYTES);
    const pictureComments = pictureCommentIntent(b);
    const lock = s.repo.lockStopOf(projectId);
    const reason = optStr(b, "reason", 2000);
    // If-Match: one or more ETags (weak or strong); hex compared case-insensitively (R101 N3). Any
    // listed tag that is the current version counts; otherwise the first one is used (→ 409).
    const tags = typeof req.headers["if-match"] === "string" ? req.headers["if-match"].split(",").map((t) => t.trim().replace(/^W\//i, "").replace(/"/g, "").trim().toLowerCase()).filter(Boolean) : [];
    let baseSha256 = tags[0] ?? optStr(b, "baseSha256", 64)?.toLowerCase();
    if (tags.length > 1) {
      const { sha256 } = await s.repo.getGovernance(projectId);
      if (tags.includes(sha256)) baseSha256 = sha256;
    }
    if (!baseSha256 || !/^[0-9a-f]{64}$/.test(baseSha256)) {
      throw badRequest("Say which version of the rules this change was made from: the sha256 from GET, as If-Match or baseSha256.");
    }
    safeYamlCheck(yaml);
    // Resolving a list of ETags above may have waited through a lock or session switch.
    if (pictureComments && lock.aborted) throw new ProjectLockedError(projectId);
    // A decision must say which library it was made for (only ordinary saves of older screens may not).
    if (pictureComments && !Object.hasOwn(b, "libraryId")) throw new ApiError(409, "CONFLICT", new GovernanceConflictError().message, "library-unnamed");
    if (pictureComments && !current(s, lock)) throw new GovernanceConflictError();
    // An explicit edit reads the original rules before its write turn. A close during that read
    // must prevent the turn from starting, while a turn already in progress can still finish.
    const r = await whileOpen(s.lib, pictureComments ? s.closing.signal : undefined, () => s.repo.setGovernance(projectId, yaml, {
      baseSha256,
      ...(reason ? { reason } : {}),
      ...(pictureComments ? { pictureComments } : {}),
    })).catch((err: unknown) => {
      // A dedicated reason cannot cover other loosenings. Keep their internal names out of this dialog.
      if (pictureComments?.action === "enable" && err instanceof GovernanceLooseningError) throw new GovernanceLooseningError([], []);
      throw err;
    });
    state.publishState(s);
    // R282 f: the project's Find and acquire entries the rules had stopped are looked at again under the new rules.
    state.resumeFind(s, projectId);
    // FR-845: so are the files of its watched folders that the rules had refused.
    state.askWatchesAgain(s, projectId);
    // Ordinary commits always clear approval, even for identical bytes. Only explicit edits need proof.
    const pictureCommentsApproved = pictureComments !== undefined
      && await s.repo.hasPictureCommentApproval(projectId, r.sha256) && current(s, lock);
    if (pictureComments && !pictureCommentsApproved) throw new GovernanceConflictError();
    return { violations: r.violations, loosened: r.loosened, sha256: r.sha256, pictureCommentsApproved, ...governanceReadability(yaml, state.roots), unmet: unmetRules(yaml, s.repo.getProject(projectId).encryption.enabled), libraryId: s.lib.id };
  });

  app.get("/projects/:id/protocol/documents", async (req) => {
    const s = state.requireSession();
    refuseOtherLibrary(s, (req.query ?? {}) as Obj);
    const projectId = projectParam(ctx, req);
    return { documents: await listProtocolDocuments(s.repo, projectId) };
  });

  // Approval documents dropped onto the protocol record (absolute paths the researcher chose).
  app.post("/projects/:id/protocol/documents", async (req) => {
    // FR-1013: in the order of a save of the rules (above).
    state.assertNotMoving();
    const s = state.requireSession();
    const raw: unknown = req.body;
    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) refuseOtherLibrary(s, raw as Obj);
    state.requireWritable();
    const projectId = projectParam(ctx, req);
    const paths = strArray(bodyOf(req), "paths", { max: 50 });
    if (paths.some((p) => !isLocalAbsolutePath(p))) throw badRequest('"paths" must be absolute paths.');
    // One result per file (R117 I6): a refused file does not stop the others.
    // In the library session's closing scope, as a consent form is (FR-780): a close lets go of a picture that is being read (FR-1136).
    const results = (await whileOpen(s.lib, s.closing.signal, () => addProtocolDocuments(s.repo, projectId, paths))).map((r) => (r.reason ? { ...r, reason: scrubPaths(r.reason, state.roots) } : r));
    return { results, documents: await listProtocolDocuments(s.repo, projectId) };
  });

  app.get("/projects/:id/retention", async (req) => {
    const s = state.requireSession();
    const projectId = projectParam(ctx, req);
    const { yaml } = await s.repo.getGovernance(projectId);
    let destroyAfter: string | null = null;
    try {
      destroyAfter = effectivePolicy(parseGovernance(yaml)).policy.retention.rawDataDestroyAfter;
    } catch {
      // unreadable rules: nothing is listed as due (retentionDue fails closed the same way)
    }
    const now = state.deps.clock();
    // FR-1065 (fault 22): the later day of the rules saved last, where an older file has come back over them.
    if (destroyAfter) destroyAfter = await retentionDay(s.repo, projectId, now);
    const due = await retentionDue(s.repo, projectId, now);
    const out = [];
    for (const d of due) {
      const sf = await s.repo.getSource(projectId, d.sourceId);
      out.push({ sourceId: d.sourceId, title: sf.source.title.variants[0]?.value ?? "", assetIds: d.assetIds });
    }
    // The time zone the retention date is read in (R92, R93); null: UTC. The library that was read: a destruction of what
    // is listed here names it (FR-839).
    return { destroyAfter, timeZone: s.repo.getProject(projectId).timeZone ?? null, due: out, libraryId: s.lib.id };
  });

  // The project's time zone (R93): a real IANA zone name, or null to read its dates in UTC again.
  app.put("/projects/:id/time-zone", async (req) => {
    // FR-1013: in the order of a save of the rules (above); it moves the moment at which files become due for destruction.
    state.assertNotMoving();
    const s = state.requireSession();
    const raw: unknown = req.body;
    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) refuseOtherLibrary(s, raw as Obj);
    state.requireWritable();
    const projectId = projectParam(ctx, req);
    const b = bodyOf(req);
    if (!("timeZone" in b)) throw badRequest('"timeZone" is required (a time zone name such as Europe/Berlin, or null for UTC).');
    const tz = b.timeZone;
    if (tz !== null && (typeof tz !== "string" || tz.length > 64)) throw badRequest('"timeZone" must be a time zone name such as Europe/Berlin, or null for UTC.');
    const p = await setProjectTimeZone(s.repo, projectId, tz);
    return { timeZone: p.timeZone ?? null };
  });

  app.post("/projects/:id/retention/destroy", async (req) => {
    // FR-839: it cannot be undone, so it reaches only the library whose list it was made on. In the order of a save of the
    // rules (above): one made for another library is answered as such before anything of this one is read, and before this
    // one's own refusals. One that names no library (an older screen's) is served as before.
    state.assertNotMoving();
    const s = state.requireSession();
    const raw: unknown = req.body;
    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) refuseOtherLibrary(s, raw as Obj);
    state.requireWritable();
    const projectId = projectParam(ctx, req);
    const b = bodyOf(req);
    const assetIds = strArray(b, "assetIds", { max: 10_000, itemMax: 64 });
    if (optBool(b, "confirm") !== true) throw badRequest("Destroying raw data cannot be undone: confirm it (confirm: true).");
    const includeDerived = optBool(b, "includeDerived") ?? false;
    // Who destroys the data is the researcher named in this device's settings, else the OS user this
    // service runs as; never text from the request (R117).
    const by = (await researcherName(state.deps.appConfigDir)) ?? whoAmI();
    // Only originals that are due now can be destroyed through here; checked again inside the change.
    const now = state.deps.clock();
    const due = new Set((await retentionDue(s.repo, projectId, now)).flatMap((d) => d.assetIds));
    if (!assetIds.length || assetIds.some((id) => !due.has(id))) throw badRequest("Only raw originals that are due for destruction can be destroyed.");
    // R467 M3: a recording of these files playing now stops before any byte is overwritten, and its
    // player is told the app destroyed it (not that it changed outside the app).
    const ended = state.media.endDestroyed(projectId, new Set(assetIds));
    let r: Awaited<ReturnType<typeof destroyRaw>>;
    try {
      r = await destroyRaw(s.repo, projectId, assetIds, by, { includeDerived, onlyDue: now });
    } catch (err) {
      state.media.forgetDestroyed(ended);
      throw err;
    }
    // Derived files destroyed with them (a viewing copy) end too.
    const destroyedIds = (r.certificate.assets as Array<{ assetId?: unknown }> | undefined)?.map((a) => String(a.assetId)) ?? [];
    state.media.endDestroyed(projectId, new Set(destroyedIds));
    state.publishState();
    const root = s.lib.root.replace(/[\\/]+$/, "");
    const rel = r.certificatePath.startsWith(root) ? r.certificatePath.slice(root.length + 1).split(/[\\/]/).join("/") : "";
    // `certificate`: as presented (its backups as they stand now). `original`: the file as written,
    // never rewritten. `amendments`: what was recorded beside it since (library-relative files).
    return { certificate: r.certificate, certificateFile: rel, original: r.original, amendments: r.amendments, status: r.status };
  });

  // The project's destruction certificates, oldest first: each as written, with its amendments, the
  // resulting status, the backups still to be removed, and why the app does not remove them by
  // itself when its files and the audit log disagree (R147). Library-relative paths only.
  app.get("/projects/:id/retention/certificates", async (req) => {
    const s = state.requireSession();
    refuseOtherLibrary(s, (req.query ?? {}) as Obj);
    const projectId = projectParam(ctx, req);
    const certificates = (await listDestructions(s.repo, projectId)).map((d) => (d.problem ? { ...d, problem: scrubPaths(d.problem, state.roots) } : d));
    return { certificates };
  });
}
