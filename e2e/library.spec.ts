/**
 * Scenarios 1, 2, 5 and 7 (Task 37's list; PLAN Task 44) against the real service and worker.
 *
 *  1. A library created at a typed folder; an IRB + GDPR project with encryption through the New
 *     project dialog; the recovery code shown once and not to be left before "I have saved it"
 *     (R134); the project encrypted on disk and its creation audited; locked, then unlocked with the
 *     passphrase and, separately, with the recovery code captured from the page.
 *  -  (FR-1092, not of Task 37's list) A project made by the New project dialog with its usual settings
 *     (identifiable data, encrypted) and a default legal basis typed there: the stored rules hold the
 *     basis, a file added by its path is stored with it, a fieldwork session with a date only is stored,
 *     and each is audited. Copying a citation there is not covered (it waits for C4 and D8).
 *  2. A PDF carrying a DOI attached by typing its path into the drop area; the source titled from the
 *     recorded Crossref answer; an APA citation copied from the cite panel equals what POST /cite
 *     returns; the stored source's evidence says where the title came from.
 *  5. Dark theme and another interface typeface survive a reload, stored in the app's settings
 *     folder and not in the library.
 *  7. With a few sources, the service stopped, library.sqlite (and its -wal and -shm) deleted, the
 *     service started again on the same library: the index is rebuilt, search finds a source by a
 *     word of its title, and nothing on disk was lost.
 *
 * Elements are found by role and accessible name. Steps the product could not do were
 * `blockedBy(<defect>)` (fixtures.ts); the one found here, D8 (Task 44 report), is fixed (Task 46a),
 * and scenario 7 now also checks that the relaunched app reopens the library by itself (D5).
 *
 * The recovery code and the passphrase are secrets: kept in variables, never logged, never in a
 * test or step title, never attached to the report.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { buildDoiPdf, buildPdf } from "../tests/fixtures/generate.mjs";
import { parseGovernance } from "../packages/core/src/governance/schema.js";
import { FILES_BASIS_LABEL } from "../packages/shared/src/api/governance.js";
import { APP_ORIGIN, expect, gotoWhenQuiet, libraryWithProject, test, type AppHarness, type Page } from "./fixtures.js";

// ---------- shared ----------

interface ProjectList {
  projects: Array<{ id: string; name: string; folder: string; encrypted: boolean; unlocked: boolean }>;
}
interface SourceList {
  total: number;
  items: Array<{ id: string; title: string }>;
}
/** source.json as GET /projects/:id/sources/:sid returns it (the parts read here). */
interface StoredSource {
  source: {
    id: string;
    title: { variants: Array<{ value: string }> };
    identifiers?: { doi?: string };
    provenance?: { captureMethod?: string; legal?: { basis?: string } };
  };
  fieldEvidence: Array<{ field: string; value: unknown; source: { kind: string; provider?: string; ref?: string } }>;
}

/** Every file under `dir`, relative to it ("/"-separated). */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split("\\").join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

/** Rules for a project without identifiable data, encryption optional, the default (public) metadata lookups. */
const LOOKUP_RULES = "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\n";

/** Types paths into the drop area ("Attach files…") and waits for the attach outcome list. */
async function attachByTyping(page: Page, paths: string[]): Promise<void> {
  await page.getByRole("button", { name: "Attach files…" }).click();
  await page.getByRole("textbox", { name: "File paths, one per line" }).fill(paths.join("\n"));
  await page.getByRole("button", { name: "Attach", exact: true }).click();
  // Attach hashes, extracts and looks up in the service (the worker on a cold library): a generous, explicit wait.
  await expect(page.getByRole("list", { name: "Attached files" }).getByRole("listitem")).toHaveCount(paths.length, { timeout: 60_000 });
}

// ---------- scenario 1 ----------

const S1_LIBRARY = "Fieldwork library";
const S1_PROJECT = "Riverbank oral histories";
/** Kept out of titles and logs; a test fixture, not a secret of anyone's. */
const PASSPHRASE = "correct horse battery staple river";
/** As the library formats it (crypto/keys.ts formatRecoveryCode): eight groups of four Crockford base32 characters. */
const RECOVERY_CODE = /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){7}$/;

/** The chooser: a new library at a typed folder. */
async function createLibraryInChooser(app: AppHarness, page: Page, name: string): Promise<string> {
  await expect(page.getByRole("heading", { level: 1, name: "Choose a library" })).toBeVisible();
  const folder = join(app.librariesDir, name);
  await page.getByRole("textbox", { name: "Library folder" }).fill(folder);
  await page.getByRole("textbox", { name: "New library name" }).fill(name);
  await page.getByRole("button", { name: "Create a new library in that folder" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  return folder;
}

test("scenario 1: a library and an IRB + GDPR project with encryption; the recovery code shown once; lock, unlock with the passphrase and with the recovery code", async ({ page, app }) => {
  let libraryPath = "";
  let recoveryCode = "";
  let project: ProjectList["projects"][number] | undefined;
  let projectRoot = "";

  await test.step("create a library at a typed folder", async () => {
    libraryPath = await createLibraryInChooser(app, page, S1_LIBRARY);
    expect(JSON.parse(readFileSync(join(libraryPath, "library.json"), "utf8"))).toMatchObject({ name: S1_LIBRARY });
  });

  await test.step("the New project dialog: IRB and GDPR on, identifiable data, encryption required, the passphrase twice", async () => {
    await page.getByRole("button", { name: "New project" }).click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await dialog.getByRole("textbox", { name: "Project name" }).fill(S1_PROJECT);
    await dialog.getByRole("checkbox", { name: "University IRB" }).check();
    await dialog.getByRole("checkbox", { name: "GDPR" }).check();
    await expect(dialog.getByRole("checkbox", { name: "This project holds identifiable information about people" })).toBeChecked();
    const encrypt = dialog.getByRole("checkbox", { name: "Encrypt this project" });
    await expect(encrypt).toBeChecked();
    await expect(encrypt).toBeDisabled();
    await dialog.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
    await dialog.getByLabel("Passphrase again", { exact: true }).fill(PASSPHRASE);
    await dialog.getByRole("button", { name: "Create project" }).click();
  });

  await test.step("the recovery code is shown once, and is captured from the page", async () => {
    const dialog = page.getByRole("dialog", { name: "Save the recovery code" });
    // scrypt key wrapping (passphrase and recovery code) runs in the service: a generous, explicit wait.
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByText("This is the only time it is shown", { exact: false })).toBeVisible();
    const code = dialog.getByText(RECOVERY_CODE);
    await expect(code).toHaveCount(1);
    recoveryCode = ((await code.textContent()) ?? "").trim();
    expect(RECOVERY_CODE.test(recoveryCode), "a recovery code in the library's format").toBe(true);
  });

  await test.step("the dialog cannot be left before “I have saved the recovery code” (R134)", async () => {
    const dialog = page.getByRole("dialog", { name: "Save the recovery code" });
    const done = dialog.getByRole("button", { name: "Done" });
    await expect(done).toBeDisabled();
    // Escape does not close it.
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    // Back is refused, with a plain message, and the code stays on screen.
    await page.goBack();
    await expect(dialog.getByRole("alert")).toContainText("Save the recovery code first.");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(RECOVERY_CODE)).toHaveCount(1);
    // Tab stays inside the dialog: the page behind cannot be reached from the keyboard.
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate((d) => d.contains(document.activeElement)), `focus is still in the dialog after ${i + 1} Tab presses`).toBe(true);
    }
    await expect(done).toBeDisabled();
  });

  await test.step("“I have saved the recovery code”, then Done: the project is listed and selected, the code gone from the page", async () => {
    const dialog = page.getByRole("dialog", { name: "Save the recovery code" });
    await dialog.getByRole("checkbox", { name: "I have saved the recovery code" }).check();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
    const projects = page.getByRole("navigation", { name: "Projects" });
    await expect(projects.getByRole("button", { name: S1_PROJECT })).toHaveAttribute("aria-current", "true");
    await expect(page.getByText(recoveryCode)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Lock project" })).toBeVisible();
  });

  await test.step("what the service persisted: an encrypted, unlocked project with the IRB and GDPR rules", async () => {
    const listed = (await app.api<ProjectList>("GET", "/projects")).body.projects;
    expect(listed.map((p) => p.name)).toEqual([S1_PROJECT]);
    project = listed[0]!;
    expect(project).toMatchObject({ encrypted: true, unlocked: true });
    projectRoot = join(libraryPath, project.folder);
    const rules = (await app.api<{ yaml: string }>("GET", `/projects/${project.id}/governance`)).body.yaml;
    // What the governance screen writes when a profile is turned on (governanceModel.ts profileOnEntries).
    expect(rules).toMatch(/\birb\b/i);
    expect(rules).toMatch(/\bgdpr\b/i);
  });

  await test.step("on disk: the key file wraps the key with the passphrase and the recovery code; the change log is sealed; only project.json names the project", async () => {
    const keyFile = JSON.parse(readFileSync(join(projectRoot, "keys", "project-key.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(keyFile).sort()).toEqual(["keyId", "passphrase", "recovery"]);
    // FR-235: each wrapping is the project key, wrapped as the library wraps it (crypto/keys.ts, ADR 0006): bound to the
    // file's key id, scrypt with its own 16-byte salt, a 12-byte nonce, and 48 bytes (the 32-byte key and the GCM tag) —
    // nothing more; a wrong or empty wrapping fails here. (That each opens with its own secret: the unlocks below.)
    const bytes = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9+/]+={0,2}$/u.test(v) ? Buffer.from(v, "base64").length : -1);
    for (const which of ["passphrase", "recovery"] as const) {
      const w = keyFile[which] as Record<string, unknown>;
      expect(Object.keys(w).sort(), which).toEqual(["kdf", "keyId", "nonce", "wrapped"]);
      expect(w.keyId, which).toBe(keyFile.keyId);
      const kdf = w.kdf as { name: unknown; N: number; r: unknown; p: unknown; salt: unknown };
      expect(Object.keys(kdf).sort(), which).toEqual(["N", "name", "p", "r", "salt"]);
      expect([kdf.name, kdf.r, kdf.p], which).toEqual(["scrypt", 8, 1]);
      expect(Number.isInteger(Math.log2(kdf.N)) && kdf.N >= 2 ** 10 && kdf.N <= 2 ** 18, `${which}: scrypt N = ${kdf.N}`).toBe(true);
      expect([bytes(kdf.salt), bytes(w.nonce), bytes(w.wrapped)], which).toEqual([16, 12, 48]);
    }
    const [byPassphrase, byRecovery] = [keyFile.passphrase, keyFile.recovery] as Array<{ kdf: { salt: string }; wrapped: string }>;
    expect(byPassphrase!.kdf.salt).not.toBe(byRecovery!.kdf.salt);
    expect(byPassphrase!.wrapped).not.toBe(byRecovery!.wrapped);
    // The project record is readable and says it is encrypted, with that key.
    const projectJson = JSON.parse(readFileSync(join(projectRoot, "project.json"), "utf8")) as { project: { name: string; encryption: { enabled: boolean; keyId?: string } } };
    expect(projectJson.project.encryption).toEqual({ enabled: true, keyId: keyFile.keyId });
    // The structure stays readable (spec 4.3): an unencrypted manifest, with no sources yet.
    expect(JSON.parse(readFileSync(join(projectRoot, "manifest.json"), "utf8"))).toEqual({ formatVersion: 1, sources: [] });
    // The change log exists and is sealed: nothing in it names the project.
    const files = filesUnder(projectRoot);
    expect(files.filter((f) => f.startsWith("changes/")).length, files.join("\n")).toBeGreaterThan(0);
    // Neither the recovery code nor the passphrase is anywhere in the project folder, and the only
    // file that names the project in plain text is project.json (the project record itself; the
    // folder is named after the project too, by design: spec 4.1).
    const naming: string[] = [];
    for (const f of files) {
      const text = readFileSync(join(projectRoot, f)).toString("latin1");
      expect(text.includes(recoveryCode), `the recovery code is not in ${f}`).toBe(false);
      expect(text.includes(PASSPHRASE), `the passphrase is not in ${f}`).toBe(false);
      if (text.includes(S1_PROJECT)) naming.push(f);
    }
    expect(naming).toEqual(["project.json"]);
  });

  await test.step("the audit log records the creation, encrypted", async () => {
    const audit = (await app.api<{ events: Array<{ action: string; entity?: { type: string; id: string }; details?: Record<string, unknown> }> }>("GET", `/projects/${project!.id}/audit?limit=1000`)).body;
    const created = audit.events.filter((e) => e.details?.op === "project.create");
    expect(created, JSON.stringify(audit.events.map((e) => e.details?.op))).toHaveLength(1);
    expect(created[0]).toMatchObject({ action: "store", entity: { type: "project", id: project!.id }, details: { op: "project.create", encrypted: true } });
    const verified = await app.api<{ ok: boolean }>("GET", `/projects/${project!.id}/audit/verify`);
    expect(verified.body, JSON.stringify(verified.body)).toMatchObject({ ok: true });
  });

  const unlockScreen = () => page.getByRole("region", { name: `${S1_PROJECT} is locked` });
  const lock = async () => {
    await page.getByRole("button", { name: "Lock project" }).click();
    await expect(unlockScreen()).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Search sources" })).toHaveCount(0);
    // The screen counts the project locked at the press; the request to the service may still be under way then.
    await expect.poll(async () => (await app.api<ProjectList>("GET", "/projects")).body.projects[0]).toMatchObject({ encrypted: true, unlocked: false });
  };
  const unlockWith = async (secret: string) => {
    await unlockScreen().getByLabel("Passphrase or recovery code").fill(secret);
    await unlockScreen().getByRole("button", { name: "Unlock" }).click();
    // Unwrapping the key (scrypt) runs in the service: a generous, explicit wait.
    await expect(unlockScreen()).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByRole("searchbox", { name: "Search sources" })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect((await app.api<ProjectList>("GET", "/projects")).body.projects[0]).toMatchObject({ encrypted: true, unlocked: true });
  };

  await test.step("lock the project: the unlock screen takes the place of its sources", lock);

  await test.step("a wrong passphrase changes nothing, and says so", async () => {
    await unlockScreen().getByLabel("Passphrase or recovery code").fill("not the passphrase");
    await unlockScreen().getByRole("button", { name: "Unlock" }).click();
    await expect(unlockScreen().getByRole("alert")).toHaveText("That passphrase didn't unlock this project. Nothing was changed.", { timeout: 30_000 });
    expect((await app.api<ProjectList>("GET", "/projects")).body.projects[0]).toMatchObject({ unlocked: false });
  });

  await test.step("unlock with the passphrase", () => unlockWith(PASSPHRASE));

  await test.step("lock again", lock);

  await test.step("unlock with the recovery code captured from the page", () => unlockWith(recoveryCode));

  await test.step("both unlocks are in the audit log, and the log still verifies", async () => {
    const events = (await app.api<{ events: Array<{ action: string; entity?: { type: string; id: string } }> }>("GET", `/projects/${project!.id}/audit?limit=1000`)).body.events;
    expect(events.filter((e) => e.action === "key.unlock" && e.entity?.id === project!.id), JSON.stringify(events.map((e) => e.action))).toHaveLength(2);
    expect((await app.api<{ ok: boolean }>("GET", `/projects/${project!.id}/audit/verify`)).body).toMatchObject({ ok: true });
  });
});

// ---------- a file and a session in a project made by the New project dialog (FR-1092) ----------

const NP_LIBRARY = "Valley library";
const NP_PROJECT = "Mill town interviews";
/** Typed into the dialog's field for the default legal basis. Synthetic; no space at either end (the dialog trims). */
const NP_BASIS = "Consent recorded on paper (synthetic test basis)";
const NP_PDF_TITLE = "Notes on a Mill Town Archive";
const NP_SESSION_DATE = "2026-03-14";

interface AuditEvents {
  events: Array<{ seq: number; action: string; details?: Record<string, unknown> }>;
}

// FR-1092. The joint this holds: the dialog's field → the rules text it writes → the service that stores them → the
// import of a file in an encrypted project about people. Nothing here writes rules by hand or makes the project
// through the service. Left out on purpose until the owner has answered (B1, C4, C9, D8): the words under the field
// and of any refusal, participant codes, the stored folder's name, the session's place and notes, and "Copy citation".
test("a project made by New project with its usual settings and a legal basis typed there: an added file is stored with that basis, and a session with a date only", async ({ page, app }) => {
  let projectId = "";
  let sourceId = "";
  const pdf = join(app.root, "sources", "mill-town-notes.pdf");

  await test.step("create a library at a typed folder", async () => {
    await createLibraryInChooser(app, page, NP_LIBRARY);
  });

  await test.step("the New project dialog as it comes, with a default legal basis for added files and the passphrase twice", async () => {
    await page.getByRole("button", { name: "New project" }).click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await dialog.getByRole("textbox", { name: "Project name" }).fill(NP_PROJECT);
    await expect(dialog.getByRole("checkbox", { name: "This project holds identifiable information about people" })).toBeChecked();
    await dialog.getByRole("textbox", { name: FILES_BASIS_LABEL, exact: true }).fill(NP_BASIS);
    await dialog.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
    await dialog.getByLabel("Passphrase again", { exact: true }).fill(PASSPHRASE);
    await dialog.getByRole("button", { name: "Create project" }).click();
  });

  await test.step("the recovery code is confirmed as saved; the project is listed and selected", async () => {
    const dialog = page.getByRole("dialog", { name: "Save the recovery code" });
    // scrypt key wrapping (passphrase and recovery code) runs in the service: a generous, explicit wait.
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole("checkbox", { name: "I have saved the recovery code" }).check();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Projects" }).getByRole("button", { name: NP_PROJECT })).toHaveAttribute("aria-current", "true");
  });

  await test.step("what the service persisted: an encrypted, unlocked project whose rules hold the typed basis", async () => {
    const listed = (await app.api<ProjectList>("GET", "/projects")).body.projects;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ name: NP_PROJECT, encrypted: true, unlocked: true });
    projectId = listed[0]!.id;
    const rules = parseGovernance((await app.api<{ yaml: string }>("GET", `/projects/${projectId}/governance`)).body.yaml);
    // The one line that tells something about the dialog: the parser fills in the two below for an empty text too.
    expect(rules.consent.defaultLegalBasis["manual-upload"]).toBe(NP_BASIS);
    expect(rules.identifiability.containsIdentifiable, "the usual settings: data about people").toBe(true);
    expect(rules.encryption.atRest, "the usual settings: encryption required").toBe("required");
  });

  await test.step("attach a PDF with a title only (no author, no identifier) by typing its path", async () => {
    mkdirSync(join(app.root, "sources"), { recursive: true });
    writeFileSync(pdf, await buildPdf({ title: NP_PDF_TITLE, extra: "fr1092-new-project-file" }));
    await expect(page.getByRole("region", { name: `Attach files to ${NP_PROJECT}` })).toBeVisible();
    await attachByTyping(page, [pdf]);
  });

  await test.step("the file is stored as a source, added by hand, with the basis typed in the dialog", async () => {
    // A refused file makes a line in "Attached files" as well: what was stored is read from the service.
    await expect.poll(async () => (await app.api<SourceList>("GET", `/projects/${projectId}/sources`)).body.total, { timeout: 30_000 }).toBe(1);
    sourceId = (await app.api<SourceList>("GET", `/projects/${projectId}/sources`)).body.items[0]!.id;
    const stored = (await app.api<StoredSource>("GET", `/projects/${projectId}/sources/${sourceId}`)).body;
    expect(stored.source.provenance?.captureMethod).toBe("manual_upload");
    expect(stored.source.provenance?.legal?.basis).toBe(NP_BASIS);
  });

  await test.step("to Fieldwork by the page's own links, the project still unlocked", async () => {
    await page.getByRole("link", { name: "Governance and records" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Governance" })).toBeVisible();
    await page.getByRole("navigation", { name: "Governance and library" }).getByRole("link", { name: "Fieldwork" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Fieldwork" })).toBeVisible();
    expect((await app.api<ProjectList>("GET", "/projects")).body.projects[0]).toMatchObject({ encrypted: true, unlocked: true });
  });

  await test.step("add a session with a date only: no place, no notes, no participant", async () => {
    const sessions = page.getByRole("region", { name: "Sessions" });
    await sessions.getByLabel("Date", { exact: true }).fill(NP_SESSION_DATE);
    await sessions.getByRole("button", { name: "Add session" }).click();
  });

  await test.step("the session is stored with its date, no participant, no place and no notes", async () => {
    type Stored = { sessions: Array<{ id: string; date: string; participantIds: string[]; place?: string; notes?: string }> };
    const read = async () => (await app.api<Stored>("GET", `/projects/${projectId}/sessions`)).body.sessions;
    await expect.poll(async () => (await read()).length, { timeout: 30_000 }).toBe(1);
    const session = (await read())[0]!;
    expect(session.date).toBe(NP_SESSION_DATE);
    expect(session.participantIds).toEqual([]);
    expect(session).not.toHaveProperty("place");
    expect(session).not.toHaveProperty("notes");
  });

  await test.step("both are in the audit log (the source captured, then stored; the session stored), and the log verifies", async () => {
    // The log is read newest first; put in the order written, so "captured, then stored" is what is compared.
    const events = (await app.api<AuditEvents>("GET", `/projects/${projectId}/audit?limit=1000`)).body.events.sort((x, y) => x.seq - y.seq);
    const ops = JSON.stringify(events.map((e) => [e.action, e.details?.op]));
    expect(events.filter((e) => e.details?.op === "source.create").map((e) => e.action), ops).toEqual(["capture", "store"]);
    expect(events.filter((e) => e.details?.op === "session.create").map((e) => e.action), ops).toEqual(["store"]);
    const verified = await app.api<{ ok: boolean }>("GET", `/projects/${projectId}/audit/verify`);
    expect(verified.body, JSON.stringify(verified.body)).toMatchObject({ ok: true });
  });
});

// ---------- scenario 2 ----------

const S2_LIBRARY = "Upland library";
const S2_PROJECT = "River memory";
/** The fixture DOI article (tests/fixtures/generate.mjs) and its recorded Crossref answer (packages/library/tests/fixtures/lookup). */
const DOI = "10.5555/ao.fixture.2021.001";
const CROSSREF_TITLE = "Rivers and Memory in Upland Villages";

test("scenario 2: attach a PDF with a DOI by typing its path; the title from the recorded Crossref answer; copy an APA citation", async ({ page, app, browserName }) => {
  let projectId = "";
  let sourceId = "";
  const pdf = join(app.root, "sources", "doi-article.pdf");

  await test.step("set-up: a library and a project with the default metadata lookups (through the service); the PDF on disk", async () => {
    // The page may read the clipboard back, for the app's origin only. Chromium needs both
    // permissions; WebKit knows only "clipboard-read" (Playwright refuses "clipboard-write" there)
    // and lets the click on "Copy citation" write without one.
    await page.context().grantPermissions(browserName === "webkit" ? ["clipboard-read"] : ["clipboard-read", "clipboard-write"], { origin: APP_ORIGIN });
    ({ projectId } = await libraryWithProject(app, page, { library: S2_LIBRARY, project: S2_PROJECT, governanceYaml: LOOKUP_RULES }));
    mkdirSync(join(app.root, "sources"), { recursive: true });
    writeFileSync(pdf, await buildDoiPdf());
  });

  await test.step("attach it by typing its path into the drop area", async () => {
    await expect(page.getByRole("region", { name: `Attach files to ${S2_PROJECT}` })).toBeVisible();
    await attachByTyping(page, [pdf]);
    const outcome = page.getByRole("list", { name: "Attached files" }).getByRole("listitem");
    await expect(outcome).toContainText("doi-article.pdf");
    await expect(outcome).not.toContainText(/failed/i);
  });

  await test.step("the source appears titled from the recorded Crossref answer", async () => {
    const table = page.getByRole("table", { name: "Sources" });
    await expect(table.getByRole("button", { name: CROSSREF_TITLE, exact: true })).toBeVisible();
    const listed = (await app.api<SourceList>("GET", `/projects/${projectId}/sources`)).body;
    expect(listed.items.map((i) => i.title)).toEqual([CROSSREF_TITLE]);
    sourceId = listed.items[0]!.id;
  });

  await test.step("the stored source says where its title came from: the Crossref lookup of its DOI", async () => {
    const stored = (await app.api<StoredSource>("GET", `/projects/${projectId}/sources/${sourceId}`)).body;
    expect(stored.source.identifiers?.doi).toBe(DOI);
    const title = stored.fieldEvidence.filter((e) => e.field === "/title");
    expect(title, JSON.stringify(stored.fieldEvidence)).toEqual(expect.arrayContaining([expect.objectContaining({ value: CROSSREF_TITLE, source: expect.objectContaining({ kind: "lookup", provider: "crossref" }) })]));
  });

  await test.step("open it", async () => {
    await page.getByRole("table", { name: "Sources" }).getByRole("button", { name: CROSSREF_TITLE, exact: true }).click();
    const detail = page.getByRole("region", { name: "Source details" });
    await expect(detail.getByRole("heading", { level: 2, name: CROSSREF_TITLE })).toBeVisible();
  });

  let copiedText = "";
  let sent: unknown;
  await test.step("copy an APA citation with the cite panel", async () => {
    const cite = page.getByRole("region", { name: "Source details" }).getByRole("region", { name: "Cite" });
    await expect(cite.getByText("Using: American Psychological Association 7th edition")).toBeVisible();
    const answered = page.waitForResponse((r) => r.url() === `${app.baseUrl}/cite` && r.request().method() === "POST");
    await cite.getByRole("button", { name: "Copy citation" }).click();
    const response = await answered;
    expect(response.status()).toBe(200);
    sent = response.request().postDataJSON();
    copiedText = ((await response.json()) as { text: string }).text;
    expect(sent).toEqual({ projectId, refs: [{ sourceId }], style: "apa", format: "text" });
    // The page shows the citation it copied, as text.
    await expect(cite.getByText(copiedText, { exact: true })).toBeVisible();
  });

  await test.step("the copied text equals what POST /cite returns for that source", async () => {
    const direct = await app.api<{ text: string }>("POST", "/cite", sent);
    expect(direct.status).toBe(200);
    expect(copiedText).toBe(direct.body.text);
    // The cite panel copies an in-text citation: APA's author-date form, from the Crossref authors and year.
    expect(copiedText).toBe("(Okafor & Lindqvist, 2021)");
    // The page says it copied, and the clipboard, read back by the page, holds exactly that text.
    const cite = page.getByRole("region", { name: "Source details" }).getByRole("region", { name: "Cite" });
    await expect(cite.getByText("Copied.", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(direct.body.text);
  });
});

// ---------- scenario 5 ----------

const INTERFACE_FACE = "Atkinson Hyperlegible";

test("scenario 5: dark theme and another interface typeface survive a reload, stored in the app's settings folder, not in the library", async ({ page, app }) => {
  let libraryPath = "";
  const html = () => page.locator("html");
  const interfaceFont = () => page.evaluate(() => getComputedStyle(document.body).fontFamily);

  await test.step("set-up: a library with a project (through the service); Appearance opened from the library", async () => {
    ({ libraryPath } = await libraryWithProject(app, page, { library: "Appearance library", project: "Any project" }));
    expect(await interfaceFont()).not.toMatch(new RegExp(`^["']?${INTERFACE_FACE}`));
    await page.getByRole("link", { name: "Appearance" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Appearance" })).toBeVisible();
  });

  await test.step("choose the dark theme and the Atkinson Hyperlegible interface typeface", async () => {
    const saved = () => page.waitForResponse((r) => r.url() === `${app.baseUrl}/settings/appearance` && r.request().method() === "PUT" && r.ok());
    let s = saved();
    await page.getByRole("group", { name: "Color theme" }).getByRole("radio", { name: "Dark" }).check();
    await s;
    await expect(html()).toHaveAttribute("data-theme", "dark");
    s = saved();
    await page.getByRole("combobox", { name: "Interface typeface" }).selectOption({ label: "Atkinson Hyperlegible (bundled, readability)" });
    await s;
    expect(await interfaceFont()).toMatch(new RegExp(`^["']?${INTERFACE_FACE}["']?,`));
  });

  await test.step("reload: both persist", async () => {
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Appearance" })).toBeVisible();
    await expect(html()).toHaveAttribute("data-theme", "dark");
    await expect.poll(interfaceFont).toMatch(new RegExp(`^["']?${INTERFACE_FACE}["']?,`));
    await expect(page.getByRole("group", { name: "Color theme" }).getByRole("radio", { name: "Dark" })).toBeChecked();
    await expect(page.getByRole("combobox", { name: "Interface typeface" })).toHaveValue(INTERFACE_FACE);
  });

  await test.step("stored in the app's settings folder (appearance.json), not in the library", async () => {
    const file = join(app.configDir, "appearance.json");
    const stored = JSON.parse(readFileSync(file, "utf8")) as { theme: string; fonts: { interface: { family: string; source: string } } };
    expect(stored.theme).toBe("dark");
    expect(stored.fonts.interface).toMatchObject({ family: INTERFACE_FACE, source: "bundled" });
    const inLibrary = filesUnder(libraryPath).filter((f) => /appearance/i.test(f) || readFileSync(join(libraryPath, f)).toString("latin1").includes(INTERFACE_FACE));
    expect(inLibrary).toEqual([]);
  });
});

// ---------- scenario 7 ----------

const S7_LIBRARY = "Coastal library";
const S7_PROJECT = "Harbour records";
const S7_TITLES = ["Tide notes from the estuary", "Harbour ledger of 1932", "Salt marsh survey"];

/** library.sqlite and its SQLite side files. */
const INDEX_FILES = ["library.sqlite", "library.sqlite-wal", "library.sqlite-shm"];

/**
 * Files whose content may change across a relaunch by design: the lock and the index. An audit
 * log (append-only .jsonl) may gain lines, so the old one must be its exact beginning.
 */
const VOLATILE = (f: string) => INDEX_FILES.includes(f) || f.startsWith("library.sqlite") || f === ".lock" || f.endsWith("/.lock") || f.startsWith(".tmp") || f.startsWith(".ao-");

/** Reads every file of the library except the index and the lock. */
function snapshot(root: string): Map<string, Buffer> {
  return new Map(filesUnder(root).filter((f) => !VOLATILE(f)).map((f) => [f, readFileSync(join(root, f))]));
}

/** Files of `before` missing or changed in `root` now. */
function lostOrChanged(root: string, before: Map<string, Buffer>): string[] {
  return [...before].flatMap(([f, was]) => {
    if (!existsSync(join(root, f))) return [`${f}: missing`];
    const now = readFileSync(join(root, f));
    const same = /(^|\/)audit\/[^/]+\.jsonl$/u.test(f) ? now.subarray(0, was.length).equals(was) : now.equals(was);
    return same ? [] : [`${f}: changed`];
  });
}

/** A library with a project and three attached PDFs, shown in the library list. */
async function threeSources(app: AppHarness, page: Page) {
  const made = await libraryWithProject(app, page, { library: S7_LIBRARY, project: S7_PROJECT });
  mkdirSync(join(app.root, "sources"), { recursive: true });
  const paths = [];
  for (const [i, title] of S7_TITLES.entries()) {
    const p = join(app.root, "sources", `source-${i + 1}.pdf`);
    writeFileSync(p, await buildPdf({ title, extra: `s7-${i}` }));
    paths.push(p);
  }
  await attachByTyping(page, paths);
  const table = page.getByRole("table", { name: "Sources" });
  for (const t of S7_TITLES) await expect(table.getByRole("button", { name: t, exact: true })).toBeVisible();
  return made;
}

/** Stops the service, deletes the index while it is stopped, and starts it again on the same settings. */
async function relaunchWithoutIndex(app: AppHarness, libraryPath: string): Promise<Map<string, Buffer>> {
  let before = new Map<string, Buffer>();
  await app.restart(async () => {
    expect(existsSync(join(libraryPath, "library.sqlite")), "the index exists before it is deleted").toBe(true);
    before = snapshot(libraryPath);
    for (const f of INDEX_FILES) rmSync(join(libraryPath, f), { force: true });
    expect(INDEX_FILES.filter((f) => existsSync(join(libraryPath, f)))).toEqual([]);
  });
  return before;
}

/** After a relaunch: the app reopens the library that was open (D5 fixed), never the chooser. */
async function reopenedAfterRelaunch(page: Page, name: string): Promise<void> {
  await page.goto(`${APP_ORIGIN}/`);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Choose a library" })).toHaveCount(0);
}

test("scenario 7: delete library.sqlite while the service is stopped, start it again: the index is rebuilt, search works, nothing on disk is lost", async ({ page, app }) => {
  let libraryPath = "";
  let projectId = "";
  let before = new Map<string, Buffer>();

  await test.step("set-up: a library with a project (through the service); three PDFs attached by typing their paths", async () => {
    ({ libraryPath, projectId } = await threeSources(app, page));
    expect((await app.api<SourceList>("GET", `/projects/${projectId}/sources`)).body.total).toBe(3);
  });

  await test.step("stop the service, delete library.sqlite and its -wal and -shm, start the service again", async () => {
    before = await relaunchWithoutIndex(app, libraryPath);
    expect(before.size).toBeGreaterThan(0);
  });

  await test.step("the relaunched app goes straight to the library", async () => {
    await reopenedAfterRelaunch(page, S7_LIBRARY);
    expect(existsSync(join(libraryPath, "library.sqlite")), "a new index file").toBe(true);
  });

  await test.step("nothing on disk was lost: every file but the index is still there, unchanged", async () => {
    expect(lostOrChanged(libraryPath, before)).toEqual([]);
  });

  await test.step("the index is rebuilt from the files in the background: the project's three sources are listed again", async () => {
    await page.getByRole("navigation", { name: "Projects" }).getByRole("button", { name: S7_PROJECT }).click();
    const table = page.getByRole("table", { name: "Sources" });
    for (const t of S7_TITLES) await expect(table.getByRole("button", { name: t, exact: true })).toBeVisible();
    // No rebuild banner is left once it has finished.
    await expect(page.getByText(/Index rebuilding/)).toHaveCount(0);
  });

  await test.step("search finds a source by a word in its title", async () => {
    await page.getByRole("searchbox", { name: "Search sources" }).fill("ledger");
    const table = page.getByRole("table", { name: "Sources" });
    await expect(table.getByRole("button", { name: "Harbour ledger of 1932", exact: true })).toBeVisible();
    await expect(table.getByRole("button", { name: "Salt marsh survey", exact: true })).toHaveCount(0);
    const found = (await app.api<SourceList>("GET", `/projects/${projectId}/sources?text=ledger`)).body;
    expect(found.items.map((i) => i.title)).toEqual(["Harbour ledger of 1932"]);
  });
});


// FR-756 A: the opening screen does not wait for ever on a look at the libraries the browser never settles. The look is
// held unanswered here (it stands for the request the test browser left unsettled at a reload, FR-750); the page gives
// it up at its twenty-second limit. No seam shortens the limit: the scenario waits for it, with room for a busy machine.
test("FR-756 A: opened while its look at the libraries is never answered, the opening screen says so within the limit and “Try again” opens the chooser", async ({ page, app }) => {
  await expect(page.getByRole("heading", { level: 1, name: "Choose a library" })).toBeVisible();
  // R602 I1: the chooser's own read of the list has been answered before the hold is set (the heading shows first).
  await expect(page.getByText(/^No libraries yet/)).toBeVisible();
  const isList = (url: URL) => url.origin === app.baseUrl && url.pathname === "/libraries";
  let held = 0;
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  await page.route(isList, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    held++;
    await released;
    await route.abort().catch(() => {});
  });
  try {
    await gotoWhenQuiet(page, `${APP_ORIGIN}/`);
    await expect(page.getByText("Connecting to the library…")).toBeVisible();
    const alert = page.getByRole("alert");
    await expect(alert).toHaveText("The library service did not answer in time.", { timeout: 40_000 });
    await expect(page.getByText("Connecting to the library…")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: "Choose a library" })).toHaveCount(0);
    expect(held).toBe(1);
  } finally {
    await page.unroute(isList);
    release();
  }
  // Answered again: the press looks again and the screen goes on (here, to the chooser: no library yet).
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Choose a library" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

// FR-754 (R641 C3): the project's settings offer "Back up now". Pressed, the real service makes the backup through its
// governed route: the button reads "Backing up…" meanwhile, the screen says "A backup of this project was made.", the
// file is in the library's Backups folder, and the project's audit log records it (its `backup.create` event).
test("FR-754: “Back up now” in the project's settings makes a backup, says so, and the backup is in the Backups folder and the audit log", async ({ page, app }) => {
  const { libraryPath, projectId } = await libraryWithProject(app, page, { library: "Backup library", project: "Harbour ledgers", governanceYaml: LOOKUP_RULES });
  await gotoWhenQuiet(page, `${APP_ORIGIN}/governance?project=${encodeURIComponent(projectId)}`);
  await expect(page.getByRole("heading", { level: 1, name: "Governance" })).toBeVisible();
  const button = page.getByRole("button", { name: "Back up now" });
  // The request is held in the browser until "Backing up…" has been seen, then sent on to the real service.
  const backupsUrl = `${app.baseUrl}/projects/${projectId}/backups`;
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  await page.route(backupsUrl, async (route) => {
    await released;
    await route.continue();
  });
  const answered = page.waitForResponse((r) => r.url() === backupsUrl && r.request().method() === "POST");
  try {
    await button.click();
    const working = page.getByRole("button", { name: "Backing up…" });
    await expect(working).toBeVisible();
    await expect(working).toHaveAttribute("aria-disabled", "true");
  } finally {
    release();
  }
  const response = await answered;
  await page.unroute(backupsUrl);
  expect(response.status()).toBe(200);
  const made = ((await response.json()) as { backup: { file: string } }).backup.file;
  await expect(page.getByRole("status").filter({ hasText: "A backup of this project was made." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Back up now" })).not.toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(readdirSync(join(libraryPath, "Backups"))).toContain(made);
  const audit = (await app.api<{ events: Array<{ action: string; details?: { file?: string } }> }>("GET", `/projects/${projectId}/audit?limit=100`)).body;
  expect(audit.events.filter((e) => e.action === "backup.create").map((e) => e.details?.file)).toEqual([made]);
});
