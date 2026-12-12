# Saved Pages and Saved Comments Become Searchable (Phase 2, stage 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A web page saved with the browser extension gets its own legal-basis category (borrowing the social-media one with a warning until it is set), its text (Readability, else the whole page) as a new derived text in the search index, and its declared details as evidence "from the page"; pages saved earlier become searchable through one press; saved comments are shown with their post and are searchable, a hit saying it is in a comment.

**Architecture:** The text is made in a worker thread (jsdom + Readability over the already stripped HTML, no script, no network) and stored by a new `addDerivedText` that writes the bytes inside the governed change (sealed in an encrypted project, never a plain temporary file). The index reads kind `page-text` as it reads `ocr-text` and `transcript`; comments get their own full-text table beside the annotations' (migration 0004), with a third tier `matchedIn: "comment"`. The press is a background job modelled on the project recheck.

**Tech Stack:** pnpm 10, Node 22, TypeScript strict, ESM, Vitest, Fastify, React 19, MSW stand-ins, Playwright; new runtime dependencies `@mozilla/readability` and `jsdom` in `@ao/library`.

**Spec:** `docs/superpowers/specs/2026-12-03-capture-more-design.md` (approved, R826; stage 2 only), Ruling R828 (4)(a) for comments; facts in `docs/superpowers/specs/2026-12-03-capture-more-recon.md`. Code read on `.claude/worktrees/p2-join`.

## Global Constraints

- Stage 2 only. The extension stays the only way a page enters the library; nothing of stage 3 (address box, downloaded browser) is built.
- New legal-basis category `"web-page"` (key `consent.defaultLegalBasis.web-page`). Decision 4 (a): a page saved by the extension with no basis given uses the `web-page` default, else BORROWS the `social-media` default with a warning; a project's `governance.yaml` is never rewritten by this stage. Social posts keep `social-media`. The policy engine (`packages/core/src/governance/engine.ts`) is not changed: it is asked `store` with the chosen basis, as today.
- Text kind `"page-text"`, plain UTF-8 `.txt`, derived from the `html-snapshot` original (`derivation.parents = [htmlAssetId]`, `operation: "page-text"`, `provider: "ao-library"`, `ranAt: "local"`, `params: { method: "readability" | "whole-page" }`, `triggeredBy: "capture" | "researcher"`). Made only for sources of type `webpage` captured with `browser_capture` (Open point A).
- Readability's result is used when `parse()` returns an article whose text has at least `PAGE_TEXT_MIN_ARTICLE_CHARS = 500` characters (Readability's own `charThreshold`); otherwise the whole page's text by the existing `markupToText` (`extract/names.ts:110`). At most `PAGE_TEXT_MAX_CHARS = 1_000_000` characters are kept.
- Nothing of a saved page is ever executed or fetched: jsdom is built with `url: "about:blank"`, no `runScripts`, no `resources`, and a `VirtualConsole` with no listener (jsdom's default forwards page errors to the process console; nothing of a page may reach a log). Text goes in and out of the worker by message only.
- Worker limits as the page cleaner's (R104 I2, R107): at most 2 workers, 8 waiting, `PAGE_TEXT_TIMEOUT_MS = 15_000`, heap 256 MB; a worker that fails or times out falls back to `markupToText` on the main thread.
- Encrypted projects (R30, R50): page and comment text only sealed on disk (`.enc`) and only in the in-memory TEMP schema of the index while unlocked; no plain temporary file of an encrypted project's page, at capture or in the press.
- Commenters' names are never indexed, in any project. In a project whose rules pseudonymize names (`identifiability.pseudonymizeFileNames` and the source `identifiable`), the service replaces them before they leave it (Open point C).
- Every library change is one governed, audited `runMutation` (R26); audit details carry ids, kinds, counts and the category name only, never a basis, address, title or text (R177).
- Theme tokens for colours; page, comment and author text through `UserText`; never `innerHTML`; archived HTML only through `SnapshotFrame` (this stage shows none).
- Dates shown follow R824 (e): the project's zone if it has one, else the computer's, never the word "UTC"; formatted `Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone })`.
- Every sentence a person reads is copied word for word from "New sentences" below.
- Dependencies pinned exactly (R218): `@mozilla/readability` `0.6.0` (Apache-2.0) and `jsdom` `27.4.0` (MIT; already in `pnpm-lock.yaml` for the UI's tests, on the same `parse5` 8.0.1 as the page cleaner). The implementer first checks with `pnpm view @mozilla/readability time` that 0.6.0 is the newest release at least two weeks old; a newer one goes to the coordinator. Both join `KEPT` in `apps/library-service/scripts/build.mjs:74`; their licence and NOTICE files ship through the existing notices step (R165).
- Commits end with the trailers of the session that makes them; no model name in any file or commit; push the working branch after each task.

## Review Focus

1. **An encrypted project's page or comment text left readable.** Pinned in Task 2 (`an encrypted project's page text: sealed on disk, no plain file under .tmp at any point, none in library.sqlite, -wal or -shm`) and Task 6 (`a locked project's comment text is in no index file and gone from TEMP`).
2. **A commenter's name shown or indexed where it must not be.** Pinned in Task 5 (`a pseudonymizing project: the answer holds Commenter 1 and 2, never a handle or author id`) and Task 6 (`no commenter's name is in the index, in any project`).
3. **A saved page's script or markup reaching the screen or running.** Pinned in Task 2 (`no script of the page runs and nothing is fetched while its text is made`) and Task 5 (`a comment's markup is shown as text: no img element, the characters visible`).
4. **The one press overwriting researcher edits or using a different original.** Task 4 preserves existing field values, appends declarations as evidence and adds text derived from the verified local original in one governed change (R1044).
5. **A page stored on the wrong legal basis.** Pinned in Task 1 (`web-page default first, social-media borrowed only without one, a social post never takes the web-page basis, refused and audited when neither and one is required`).

## What reuses what

- **Recommended: Mozilla Readability 0.6.0 (Apache-2.0) on jsdom 27.4.0 (MIT).** jsdom is the larger choice (about twenty dependencies) but is already in the lockfile, is released every few weeks, is what Readability's own tests run on, parses with the cleaner's parse5, and runs no script unless asked (`runScripts`, never set here). **Not taken:** linkedom 0.18 (ISC; small, cannot run scripts at all, but a different parser, htmlparser2, and not what Readability is tested on); happy-dom (MIT; built to run page scripts, with two advisories in 2024–2025 about scripts escaping); trafilatura (Python, Apache-2.0 since 1.8; an encrypted project's page would pass through the media worker, in a second language); the rendering browser's text (stage 3).
- `stripHtmlSnapshot`, its pool and `htmlStripWorkerUrl` (`capture/browser-capture.ts:242-341`, `resources.ts:32-131`) as the model for the text worker; `captureBrowserPage` (`browser-capture.ts:121-228`) is where text and details are made.
- `deriveAssets` / `addDerivedAsset` (`repo/assets.ts:55-176`), `Tx.writeFile(rel, data, { encrypt, mode })`, `derivedFileName`, `fileMode`, `tx.index(sink.indexSource)`.
- `readExtractedText` (`index/load.ts:68-90`), `indexSource` / `putAnnotations` / `clearAnnotations` (`index/db.ts:284-420`), TEMP tables (`db.ts:132-170`), migration `0002.sql` (annotations' own table, chunks, `needsRebuild`) as the model for comments; `search` tiers and `matchedIn` (`index/search.ts:64-136`); `indexUnlockedProject` (`sink.ts:20`), `createIndexSink` (`sink.ts:120`), the rebuild (`index/rebuild.ts`) and the service's rebuild at opening (`state.ts:1022-1095`).
- `extractHtml` (`extract/html.ts:22`) for the declared details; `FieldEvidence` kind `page-dom` (`core/model/source.ts:72`) and `sourceName` (`core/verify/checks.ts:396`).
- The project recheck job (`apps/library-service/src/routes/sources.ts:288-347`: `startWork`, stop for a move, `job.progress`, FR-717's GET) and `RecheckProject.tsx` as the model for the press.
- `readAssetText` (`source-actions.ts:122`) as the model for reading the comments original; `projectDataKey`, `encryptBytes` and `writeSnapshot` (`link-capture.ts:368-377`) for sealing temporary inputs.
- `CaptureMethods`, `CommitInput`, `captureNeeds` (`GovernanceSettings.tsx:818-899`, `governanceModel.ts:62, 278`); the extension's notes (`background.ts:136-153`); `SourceTable`, `SourceDetail`, `UserText`; test kit `makeKit`, `makeProject`, `auditEvents`, `seams.crashAt`; e2e `libraryWithProject` and the pairing routes (`routes/capture.ts:325-340`).

## Decomposition and process weights

The coordinator's cut is kept with two changes: comments are split into their view (Task 5) and their index (Task 6), because the second carries a migration and the encrypted index and can be rejected alone; "details from the page" (Task 3) follows the text because both work on the same stripped HTML in `captureBrowserPage`.

---

### Task 1: The web-page legal basis and its warning

**Process:** FULL (R825): it decides which basis the policy engine is asked to accept for a stored page.

**Files:**
- Create: `packages/library/src/capture/legal-basis.ts` + `legal-basis.test.ts`
- Modify: `packages/library/src/capture/browser-capture.ts:180-223` (use it; `BrowserCaptureResult.legalNote`), `packages/library/src/repo/sources.ts` (`CreateSourceOptions.auditDetails?`)
- Modify: `apps/browser-extension/src/types.ts:39`, `background.ts:152` (append `legalNote`)
- Modify: `packages/ui/src/screens/governanceModel.ts:62-63, 278-294`, `GovernanceSettings.tsx:874-891`
- Test: `browser-capture-legal.test.ts`, `GovernanceSettings.test.tsx`, `apps/browser-extension/src/api.test.ts`

**Interfaces:**
- Produces:
```ts
export const WEB_PAGE_LEGAL_CATEGORY = "web-page";
export const SOCIAL_MEDIA_LEGAL_CATEGORY = "social-media";
export type LegalChoice = { basis?: string; category: "given" | "web-page" | "social-media" | "social-media-borrowed" | "none" };
export function legalBasisFor(policy: Pick<GovernanceConfig, "consent"> | null | undefined, kind: "web-page" | "social-media", given?: string): LegalChoice;
// browser-capture
export interface BrowserCaptureResult { /* as today */ legalNote?: string } // N1 when category is "social-media-borrowed"
// governanceModel
export const PAGE_LEGAL_CATEGORY = "web-page"; // WEB_LEGAL_CATEGORY keeps "social-media"
export function pageBasisBorrowed(cfg: Config): boolean; // social-media default set, web-page default not, browser_capture ticked
```
Decisions: `nonBlank` (core's one `blank()`, R391 c) for every value; `given` wins; for `"web-page"` the order is web-page default, then social-media default (`social-media-borrowed`); for `"social-media"` only the social-media default. The audit entry of a browser capture names `legalCategory` (the `category` value) and nothing else of the basis. `captureNeeds` gives its existing legal-basis need only when neither default is set. The Governance form adds the web-page field after the social-media one (N2, N3), relabels the existing one (N4, N5) and shows N6 when `pageBasisBorrowed`.

- [ ] **Step 1: Write the failing tests**

```ts
it("web-page default first, social-media borrowed only without one, a social post never takes the web-page basis, refused and audited when neither and one is required", …)
  // legalBasisFor(policy{web-page:"A", social-media:"B"}, "web-page") → {basis:"A", category:"web-page"}
  // only social-media:"B" → {basis:"B", category:"social-media-borrowed"}; legalBasisFor(…, "social-media") with only web-page:"A" → {category:"none"}
  // captureBrowserPage on https://example.org/a in a requireLegalBasis+identifiable project with neither: PolicyDeniedError, one deny event, no source
it("a borrowed basis is stored, the result carries N1, the audit entry says legalCategory social-media-borrowed and holds no basis text", …)
it("a zero-width web-page default counts as none and the social-media one is borrowed", …)
it("governance.yaml is byte-identical after a capture under a borrowed basis", …)
it("Governance: the web-page field writes consent.defaultLegalBasis.web-page as a loosening with a reason; N6 shows while borrowed and goes once it is set", …)
it("captureNeeds: no legal-basis need when either default is set", …)
it("extension: legalNote is appended to the capture message", …)
```

- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library exec vitest run src/capture/legal-basis.test.ts src/capture/browser-capture-legal.test.ts`; `pnpm --filter @ao/ui exec vitest run src/screens/GovernanceSettings.test.tsx`; `pnpm --filter @ao/browser-extension exec vitest run src/api.test.ts` → FAIL.
- [ ] **Step 3: Implement** as declared.
- [ ] **Step 4: Run the same commands** → PASS; also `src/capture/link-capture.test.ts src/capture/profile-capture.test.ts` unchanged and passing; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat: web pages get their own legal basis, borrowing social media's with a warning (stage 2, T1)`; push.

---

### Task 2: The page's text for new captures

**Process:** FULL (R825): a new kind of stored text in encrypted projects and in their index, and it ends an unsealed temporary file.

**Files:**
- Modify: `packages/library/package.json` (two dependencies, exact), `apps/library-service/scripts/build.mjs` (`KEPT`, `LAYOUT.pageTextWorker`), `packages/library/src/resources.ts` (`pageTextWorker: "workers/page-text-worker.mjs"`, `pageTextWorkerUrl`)
- Create: `packages/library/src/capture/page-text.ts`, `page-text-worker.mjs`, `page-text.test.ts`
- Modify: `packages/library/src/repo/assets.ts` (`addDerivedText`), `repo/repo.ts` (wrapper), `index/load.ts:71` (kinds `["ocr-text", "transcript", "page-text"]`), `capture/browser-capture.ts:140-223`
- Test: `page-text.test.ts`, `repo/derived-text.test.ts`, `capture/browser-capture-text.test.ts`, `index/index.test.ts`

**Interfaces:**
- Produces:
```ts
export const PAGE_TEXT_KIND = "page-text", PAGE_TEXT_MIN_ARTICLE_CHARS = 500, PAGE_TEXT_MAX_CHARS = 1_000_000, PAGE_TEXT_TIMEOUT_MS = 15_000;
export interface PageText { text: string; method: "readability" | "whole-page" }
export async function pageTextOf(strippedHtml: string): Promise<PageText | undefined>; // undefined: no text at all
export function pageTextNeeded(sf: SourceFile): Asset | undefined; // the webpage's browser_capture html-snapshot original without a page-text child
export interface DerivedTextInput { text: string; kind: string; tool: string; derivation: NonNullable<Asset["derivation"]> }
export async function addDerivedText(core: RepoCore, projectId: string, sourceId: string, input: DerivedTextInput): Promise<Asset>;
```
Decisions: `addDerivedText` is `deriveAssets`' path with the bytes written by `tx.writeFile(rel, bytes, { encrypt: tx.encrypted, mode })` and the hash computed from the bytes, same op `asset.derive`, same parent checks, same `tx.index`. `captureBrowserPage` makes the text from the STRIPPED HTML after `createSource` returns, as a second change (`triggeredBy: "capture"`, tool `readability` or `whole-page`); if that change fails (lock, close, refusal) the source stays and the press counts it later; the capture's answer does not fail for it. In an encrypted project the screenshot and HTML inputs are written to `.tmp/capture-*` sealed with `projectDataKey` and passed `encrypted: true`, as `writeSnapshot` does (found against the code: today they are plain, `browser-capture.ts:145-156`).

- [ ] **Step 1: Write the failing tests**

```ts
it("an article page gives Readability's text: the article's words, not the menu's", …)            // method "readability"
it("a page with no article (a list of links) gives the whole page's text", …)                     // method "whole-page"
it("no script of the page runs and nothing is fetched while its text is made", …)
  // unstripped input: <script>globalThis.__ran=1</script>, <img src="http://127.0.0.1:<port>/x" onerror=…>, <link rel=stylesheet href=…>,
  // <iframe src=…>; a local server counts requests: 0; the worker reports no __ran; no console output captured
it("a page that takes longer than 15 s or exhausts the heap falls back to markupToText and the service keeps answering", …)
it("text longer than 1,000,000 characters is cut there", …)
it("addDerivedText: one audited asset.derive, sealed in an encrypted project; a crash at each of before-changes, before-audit, before-marker-delete leaves it or nothing", …)
it("a new extension capture of a web page adds a page-text asset whose parent is the html-snapshot, found by search", …)
it("a social post captured by the extension gets no page-text", …)
it("an encrypted project's page text: sealed on disk, no plain file under .tmp at any point, none in library.sqlite, -wal or -shm", …)
  // a spy on fs writes under .tmp sees only sealed bytes; the page's rare word absent from the raw db files; after lock, search finds nothing
it("the page's HTML refused (only the screenshot kept): no text, the capture still succeeds", …)
```

- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library exec vitest run src/capture/page-text.test.ts src/repo/derived-text.test.ts src/capture/browser-capture-text.test.ts src/index/index.test.ts` → FAIL.
- [ ] **Step 3: Implement** the worker (`JSDOM` as in Global Constraints, `new Readability(doc, { serializer: (el) => el })`, a block-aware text walk: paragraphs, headings, list items and `br` give line breaks; never an HTML string out), the pool, `addDerivedText`, the index kind, the capture changes, the dependencies and the build entries.
- [ ] **Step 4: Run the same command** → PASS; `src/capture/html-strip.test.ts src/capture/browser-capture-legal.test.ts` passing; build the service folder (`node apps/library-service/scripts/build.mjs --out <scratch>`) and confirm `workers/page-text-worker.mjs` and `node_modules/jsdom` are in it; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat(library): a saved page's text, searchable, made without running the page (stage 2, T2)`; push.

---

**Note by the coordinator (Ruling R859, 3 December 2026), still to do for Task 2:** when FR-832 (a destruction checks its plan inside the change) is merged into `r24-join`, merge `r24-join` into this stage's join branch and add one test beside `capture/browser-capture-text.test.ts`: a captured page linked to a participant; the destruction's change held until the page's text job has stored its text; after `destroyRaw(..., { includeDerived: true })` the `page-text` is destroyed, its file is gone, search no longer finds its words, and the certificate lists it (the second look's probe P1, `docs/review/final-review/task-P2S2-t2-second-look.md`).

### Task 3: Details from the page

**Process:** lighter (R825): field values and their evidence on a new source, through the existing governed create.

**Files:**
- Modify: `packages/library/src/extract/html.ts` (split out `extractHtmlString`; add `site`), `extract/types.ts` (`site?: string`), `capture/browser-capture.ts:189-221`, `packages/core/src/verify/checks.ts:396` (`sourceName`)
- Test: `extract/html.test.ts`, `capture/browser-capture-details.test.ts`, `core/src/verify/checks.test.ts`

**Interfaces:**
- Consumes: Task 2 (the stripped HTML in hand in `captureBrowserPage`).
- Produces:
```ts
export function extractHtmlString(html: string, fileName: string): RawExtract; // extractHtml(path) reads and calls it
// RawExtract.site from og:site_name, then citation_publisher, then dc.publisher
export const PAGE_DECLARED = { kind: "page-dom", provider: "page-declared" } as const;
```
Decisions: the draft takes the declared title, else the extension's caption, else the address (as today); creators and `issued` the declared ones when the extension gave none; `site` → `container` (a website's name, as CSL's container-title; indexed in the container column). Each declared value is also `FieldEvidence` with `source: PAGE_DECLARED`, `quote` the raw meta value cut at 500 characters; the extension's `page-dom`/`browser-extension` evidence stays beside it, so the recheck flags a disagreement as today. `sourceName` gives N7 for `provider: "page-declared"`. Only new captures (Open point B).

- [ ] **Step 1: Write the failing tests**

```ts
it("extractHtmlString reads citation_*, Dublin Core, OpenGraph and <title> as extractHtml(path) does, plus site from og:site_name", …)
it("a captured page with citation_title, two citation_author, citation_publication_date and og:site_name gets them, each with page-declared evidence", …)
it("a page declaring nothing keeps today's title from the address and gets no page-declared evidence", …)
it("the extension's caption and a different declared title: the declared one is the title, the recheck shows a conflict naming N7", …)
it("sourceName({source:{kind:\"page-dom\",provider:\"page-declared\"}}) is N7; the extension's own stays \"the web page\"", …)
```

- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library exec vitest run src/extract/html.test.ts src/capture/browser-capture-details.test.ts`; `pnpm --filter @ao/core exec vitest run src/verify/checks.test.ts` → FAIL.
- [ ] **Step 3: Implement** as declared.
- [ ] **Step 4: Run the same commands** → PASS; the import tests that use `extractHtml` (`src/import/*.test.ts`) unchanged and passing; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat(library): a saved page's title, author, date and site from what it declares (stage 2, T3)`; push.

---

### Task 4: "Make saved pages searchable"

**Built and locally accepted for ordinary previously saved web pages (R1044, 12 December 2026 UTC).** Join `4299616e` is pushed to `held/p2s2-t4` and CI #483 is pending. Under owner decision B(b), N9 approval in R1042 and the field handling rule in R1043, the press preserves researcher fields including empty values. It appends available title, author, date and site declarations as field evidence. One governed, atomic `asset.derive` change uses the local original, rechecks eligibility and original identity before writing and keeps encrypted material sealed on disk. Pages with ambiguous originals or multiple HTML snapshots are skipped. Social posts are skipped pending A(b) isolation under R1040. [CI #483](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48923214661)

This implementation supersedes the historical text-only draft below, including its interfaces and test expectations. The count-read scale limit is recorded in FR-901. [FR-901](../../review/final-review/final-review-list.md#fr-901--the-saved-pages-button-can-be-absent-when-the-count-read-times-out)

**Process:** FULL (R825): one press writes into many existing sources, encrypted projects included; a fault here damages a library.

**Files:**
- Create: `packages/library/src/capture/page-text-backfill.ts` + `.test.ts`
- Modify: `apps/library-service/src/routes/sources.ts` (two routes beside the recheck), `packages/shared/src/api/sources.ts` (types, `PAGE_TEXT_TEXT`), `packages/ui/src/api/library.ts`
- Create: `packages/ui/src/components/SavedPagesButton.tsx` + `.test.tsx`; Modify: `packages/ui/src/screens/Library.tsx:899` (beside `RecheckProjectButton`)
- Test: `apps/library-service/src/page-text-routes.test.ts`

**Interfaces:**
- Consumes: Task 2 `pageTextNeeded`, `pageTextOf`, `addDerivedText`.
- Produces:
```ts
export function pagesWithoutText(repo: Repo, projectId: string): Promise<string[]>; // source ids, folder order
export type BackfillOne = "added" | "no-text" | "unreadable" | "gone";
export async function addPageText(repo: Repo, projectId: string, sourceId: string): Promise<BackfillOne>; // reads the html original (decrypted in memory), pageTextOf, addDerivedText triggeredBy "researcher"
// routes (desktop app only; 423 for a locked project before anything)
GET  /projects/:id/page-text → { missing: number; running: { jobId: string; done: number; total: number } | null }
POST /projects/:id/page-text → { jobId: string; total: number }   // 409 PAGE_TEXT_RUNNING (N14) while one runs
// job.progress events: { kind: "page-text", jobId, projectId, done, total, added?, failed?, finished, stopped?: "locked" | "closed" }
```
Decisions: modelled on the project recheck route: `state.startWork("page-text", …)`, stopped between sources by a move and continued on the moved library; a lock (`ProjectLockedError`) or the library's close ends it with `stopped`, and nothing resumes by itself (R668's spirit); pressing again goes on, because a page with text is no longer counted. Each page is one `asset.derive` change; nothing else of the source is written, no original is read from the network, the worker client is never asked.

- [ ] **Step 1: Write the failing tests**

```ts
it("the press adds one page-text asset per page and changes nothing else; no worker job, no network", …)
  // before/after source.json equal except assets (+1, kind page-text, parent the html-snapshot) and modifiedAt/modifiedBy;
  // provenance, title, creators, field evidence, other assets' bytes identical; worker stand-in submissions == []; http stand-in calls == 0
it("pages with text, social posts, imported HTML files and pages whose HTML was refused are not counted", …)
it("a lock half-way: the job ends stopped locked; pressing again after the unlock adds only the rest", …)
it("a crash during one page's change leaves that page with its text or without, never half; the next press finishes", …)
it("an encrypted project: the html is decrypted in memory only and the text written sealed", …)
it("GET answers missing and running; 423 for a locked project; POST twice answers 409 PAGE_TEXT_RUNNING", …)
it("the button shows N8/N9 with the count, the progress, then N11; hidden when nothing is missing; N12 after a lock", …)
```

- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library exec vitest run src/capture/page-text-backfill.test.ts`; `pnpm --filter @ao/library-service exec vitest run src/page-text-routes.test.ts`; `pnpm --filter @ao/ui exec vitest run src/components/SavedPagesButton.test.tsx` → FAIL.
- [ ] **Step 3: Implement** as declared.
- [ ] **Step 4: Run the same commands** → PASS; `src/screens/Library.recheck.test.tsx` passing; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat: Make saved pages searchable, one governed press (stage 2, T4)`; push.

---

### Task 5: Saved comments shown with their post

**Status (12 December 2026 UTC).** The ordinary viewer is pushed to `held/p2s2-t5` at `1b211c5a` (R1045). Full review with mutations and second looks, workspace typecheck, 128 focused tests and the Chromium viewer rehearsal passed. CI #484 is pending. The viewer uses approved wording. Numbered or shortened views show the first sentence of N16 and the capture date. N19 uses only its first sentence. [CI #484](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48926740542)

**Process:** FULL (R825): it shows third-party personal data, must hide it in a locked project and must not leak names a project pseudonymizes.

**Files:**
- Create: `packages/library/src/capture/saved-comments.ts` + `.test.ts`
- Modify: `apps/library-service/src/routes/sources.ts` (route), `packages/shared/src/api/sources.ts` (types, `COMMENTS_TEXT`), `packages/ui/src/api/library.ts`
- Create: `packages/ui/src/components/SavedComments.tsx`, `.css`, `.test.tsx`; Modify: `packages/ui/src/screens/SourceDetail.tsx` (after "Pictures", before "Files"; prop `openComments?: boolean`)
- Test: `apps/library-service/src/comments-routes.test.ts`

**Interfaces:**
- Produces:
```ts
export interface SavedComment { id: string; parentId?: string; author?: string; authorId?: string; byUploader?: true; text: string; at?: string }
export function parseSavedComments(raw: unknown): SavedComment[]; // yt-dlp shape: id, parent ("root" = none), text, author, author_is_uploader, timestamp (s)
export async function readSavedComments(repo: Repo, projectId: string, sourceId: string, stop?: AbortSignal): Promise<{
  assetId: string; capturedAt: string; comments: SavedComment[]; identifiable: boolean; stillCurrent: () => Promise<boolean>;
} | { unreadable: true } | undefined>;
export const COMMENTS_MAX_SHOWN = 2_000, COMMENT_MAX_CHARS = 10_000;
// shared
export type CommentAuthor = { kind: "name"; text: string } | { kind: "number"; n: number } | { kind: "uploader" } | { kind: "unknown" };
export interface SavedCommentView { id: string; parentId?: string; author: CommentAuthor; text: string; at?: string }
export interface SavedCommentsResponse { capturedAt: string; timeZone?: string; total: number; replies: number; pseudonymized: boolean; comments: SavedCommentView[] }
GET /projects/:id/sources/:sid/comments → SavedCommentsResponse | 404 NO_COMMENTS | 500 COMMENTS_UNREADABLE (N22) | 423
```
The viewer reads the newest uniquely dated local platform-comments snapshot. The reader enforces an 8 MiB per-file limit and JSON complexity checks and refuses tampering, a stale parent or source record, or tied capture times. The service sends at most 2,000 comments and 10,000 code units per comment text. Reply links are opaque, and author IDs stay in the service. The service numbers identifiable commenters when project rules require pseudonymization. The section starts closed for ordinary views. Lock and rule updates invalidate the view immediately. Hide persists across refresh and reconnect. Task 7 handles opening from a comment hit.

- [x] **Step 1: Write the failing tests**

```ts
it("parseSavedComments: top-level and replies, a missing parent shown at the top, entries without text skipped, timestamps as ISO", …)
it("the newest comments file of a source is read; a damaged one answers unreadable, the file untouched", …)
it("a pseudonymizing project: the answer holds Commenter 1 and 2, never a handle or author id", …)  // JSON.stringify(response) lacks every author and author_id
it("a plain project: names as saved; author_id in no answer", …)
it("423 for a locked project before anything is read", …)
it("a comment's markup is shown as text: no img element, the characters visible", …)  // text "<img src=x onerror=alert(1)>"
it("the section shows N15–N18 with the capture date in the project's zone, replies under their comment, N19 past 2,000", …)
```

- [x] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library exec vitest run src/capture/saved-comments.test.ts`; `pnpm --filter @ao/library-service exec vitest run src/comments-routes.test.ts`; `pnpm --filter @ao/ui exec vitest run src/components/SavedComments.test.tsx src/screens/SourceDetail.test.tsx` → FAIL.
- [x] **Step 3: Implement the viewer.**
- [x] **Step 4: Run the same focused tests and `pnpm -r typecheck`.**
- [x] **Step 5: Integrate and push the reviewed viewer.** `held/p2s2-t5` at `1b211c5a`.

---

### Task 6: Saved comments in the search index

**Status (12 December 2026 UTC).** Task 6 is pushed to `held/p2s2-t6` at `ffdbdfe0` (R1046). The listing fix cleared full review. Across the integrated checks, 239 distinct tests passed and one backup-restore test stopped when the backup policy reported an unknown host storage type. Workspace typecheck passed. The service package included migration `0005` and passed its smoke run outside the repository, including saved-page text and PDF search. CI #485 is pending, and Task 7 awaits acceptance. [CI #485](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48927381407)

**Process:** FULL (R825): a migration of the index and the encrypted projects' in-memory index (R30).

**Files:**
- Create: `packages/library/src/index/migrations/0005.sql` (`0004` is reserved for FR-833)
- Modify: `packages/library/src/index/db.ts` (TEMP tables, `putComments`, `clearComments`, `purgeProject`, `IndexSourceOptions.commentText`, `SourceRow.matchedIn`, `commentsPartial`), `index/load.ts` (`readCommentText`, `readIndexTexts`), `index/sink.ts:51, 155-161`, `index/rebuild.ts` (same reader), `index/search.ts`
- Test: `packages/library/src/index/comments-index.test.ts`, `packages/library/src/index/comments-load.test.ts`, `apps/library-service/src/comment-search-lock.test.ts`

**Interfaces:**
- Consumes: Task 5 `parseSavedComments`.
- Produces:
```ts
interface Location {
  projectId: string;
  project: string;
  folder: string;
  signal?: AbortSignal;
  canRead?: () => boolean;
}
export async function readIndexTexts(
  root: string, sf: SourceFile, k: ProjectKey | null | undefined,
  location: Location | undefined, replacement?: string,
): Promise<{ extracted?: string; comments?: string }>;
// SourceRow: matchedIn?: "annotation" | "comment"; commentsPartial?: true
```
Migration `0005` creates empty comment-search tables and preserves existing rebuild flags. An explicit yt-dlp `includeComments` request on a new capture records eligibility on the comments asset. Previously saved comments stay out of search through edit, restart, rebuild and restore. D(b) opt-in is pending, along with approval of its label and revised N19 wording. C(a) limits the comments index to text. Search supports mixed terms and ranks record matches first, then annotation matches, then comment matches. The index uses the first 2 MiB of UTF-8 comment text per source in 64 KiB chunks, independently of the display clip. Encrypted projects keep this index in memory. Review fixes cover stale replacements, chunk boundaries, lock or reload during edits, and ordering so the latest edit wins.

Additional tests cover a lock before or during a comment read, an edit during rebuild or unlock, and locked listings after failed in-memory cleanup. A lock discards pending route results across quick unlock or library switch. Locked listings use approved manifest details. Filters return no private results, including beyond the last page. R32 and R646 allow short titles in folder names.

- [x] **Step 1: Write the failing tests**

```ts
it("a word only in a saved comment finds the post with matchedIn comment, after a title or annotation hit", …)
it("no commenter's name is in the index, in any project", …)  // search for the author's handle finds nothing; raw db bytes lack it
it("a locked project's comment text is in no index file and gone from TEMP", …)
it("migration preserves rebuild flags and previously saved comments stay out of search across edit, restart, rebuild and restore", …)
it("comments beyond 2 MiB: the first 2 MiB indexed, commentsPartial set; a second write rewrites only changed chunks", …)
it("a source refreshed with a newer comments file is indexed from the newest", …)
```

- [x] **Step 2: Verify the tests detect faults.** Independent review included additional tests and mutations.
- [x] **Step 3: Implement comment search and the locked-listing fix.**
- [x] **Step 4: Run local verification.** Workspace typecheck, service package smoke and 239 distinct tests passed. One backup-restore test stopped at the host storage policy.
- [x] **Step 5: Integrate and push Task 6.** `held/p2s2-t6` at `ffdbdfe0`.

---

### Task 7: The search screen's changes

**Status (12 December 2026 UTC).** Task 7 is pushed to `held/p2s2-t7` at `d242f85b` (R1047). The search screen uses N24–N28. Deliberately opening a fresh comment hit opens the selected thread. Escape or changed text suppresses thread opening from stale hits. Restoring the original query before the timer fires makes its displayed hits current again, so a deliberate click opens the thread. The independent routine reviewer found the issue and the coordinator verified the fix. Workspace typecheck, 123 focused UI tests, style and colour checks, and three Chromium scenarios passed. CI #486 is pending. [CI #486](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48927598738)

**Process:** lighter (R825): words and one prop on reads already governed.

**Files:**
- Modify: `packages/ui/src/components/SourceTable.tsx:63-124`, `packages/ui/src/api/library.ts:237`, `packages/ui/src/screens/Library.tsx` (a comment hit opens the source with `openComments`), `packages/ui/src/test/` stand-ins
- Test: LibraryParts, Library, Library.titleClick, SavedComments and SearchBox.

**Interfaces:**
- Consumes: Task 6 `matchedIn: "comment"`, `commentsPartial`; Task 5 `openComments`.

- [x] **Step 1: Write tests for the approved notices and comment-hit navigation.**

```ts
it("a comment hit says N24 and opening it shows the comments open", …)
it("commentsPartial shows the N25 search limit", …)
it("the three index notices read N26, N27 and N28", …)
```
- [x] **Step 2: Reproduce the stale-hit issue identified in routine review.**
- [x] **Step 3: Implement the notices and guard comment opening against stale results.**
- [x] **Step 4: Run local verification.** Workspace typecheck, 123 focused UI tests, style and colour checks, and three Chromium scenarios passed.
- [x] **Step 5: Integrate and push Task 7.** `held/p2s2-t7` at `d242f85b`.

---

### Task 8: A browser scenario and the owner's checks

**Status (12 December 2026 UTC).** All three Chromium scenarios passed with the real app and service on the Task 7 integration (R1047). Steps 1.1 and 1.2 use the paired capture API (R1041). For step 1.3, the test planted an older page while the service was stopped and reopened the library before the press. The active search count rose from 0 to 1, N11 appeared, and the stored record held the researcher edits and all four field declarations (R1044). Step 1.4 used a synthetic YouTube channel with comments in an encrypted project and opened the selected thread from a mixed title and comment hit. The owner's checks remain pending. The owner has been sent choices for the D(b) opt-in label and revised N19 wording.

**Process:** routine (R825): a test and a list.

**Files:**
- Create: `e2e/saved-pages.spec.ts`, `tests/fixtures/pages/article.html` (an article with a menu, `citation_*` and `og:site_name`, one rare word in the body); Modify: `e2e/fixtures.ts` (`pairExtension(app): Promise<string>` through `/extension/pair` and `/extension/pair/confirm`), `docs/owner-checklist.md` ("Saved pages and comments (stage 2)")

- [x] **Step 1: Write the scenario** (Chromium only; sentences imported from `@ao/shared`, never retyped):
  1. a project whose rules require a basis, with only a social-media default; post `article.html` to `/capture/browser` with the extension token → the answer carries N1; searching the rare word finds the page; its details show the declared title, author and site with N7 in the check;
  2. the Governance screen shows N6; setting the web-page basis removes it; a second capture has no `legalNote`;
  3. a page planted as an earlier build stored it (no page-text, via the library's own `captureBrowserPage` with text-making off through a test seam, service stopped) → the Library screen shows N8, the press ends with N11, the rare word is found;
  4. capture a video with comments from a synthetic YouTube channel in an encrypted project. Search for terms from the title and a comment, check N24, and open the hit to see the selected thread.
- [x] **Step 2: Run the Chromium scenarios.** All three passed on the Task 7 integration.
- [ ] **Step 3: Write the owner's checks:** three real articles saved with the extension (a news site, a blog, a page behind a consent banner), a word of each found; N1 in the extension under a borrowed basis; the press on a library with pages from earlier builds; an encrypted project locked, a page's word no longer found; a real YouTube video's comments, numbered in a pseudonymizing project.
- [ ] **Step 4: Commit** `test(e2e): saved pages and comments searchable; owner's Mac checks (stage 2, T8)`; push.

---

## New sentences

`{n}` a number, `{v}` a typed basis, `{date}` formatted as in Global Constraints, `{error}` the service's own text (through `UserText`). Plurals as shown.

**The browser extension (after a capture)**
- N1: "This page was saved under the project's legal basis for social media, because none is set for web pages yet. Set one on the project's Governance screen in the app."

**Governance screen, "How sources may come in from the web"**
- N2 label: "Default legal basis for web pages saved with the browser extension (recorded with each page that gives none)" (its hint is the existing "For example: Public task, GDPR Art. 6(1)(e). Setting or changing it loosens the rules, so it asks for a reason.")
- N3 reason dialog: "Setting the default legal basis for web pages to “{v}”"
- N4 CHANGED label (was "Default legal basis for captures from the web (recorded with each capture that gives none)"): "Default legal basis for social-media captures (recorded with each capture that gives none)"
- N5 CHANGED reason dialog (was "Setting the default legal basis for captures from the web to “{v}”"): "Setting the default legal basis for social-media captures to “{v}”"
- N6 warning: "Web pages saved with the browser extension are recorded under the social-media basis above, because no basis for web pages is set. The extension says so with each page. Set a basis for web pages to stop this."
- (Not new: the existing "A legal basis, because this project holds identifiable data …" need keeps its words and is shown only when neither default is set.)

**Global notice**
- E(b), supplement to N6 approved by the owner on 11 December 2026 UTC: "Web pages use this project's social-media legal basis until you set one for web pages."

**Source details, field checks**
- N7 evidence name: "the details the page declares" (read as "… (from the details the page declares)")

**Library screen, the press**
- N8: "1 page saved with the browser extension is not searchable yet." / "{n} pages saved with the browser extension are not searchable yet."
- N9 for previously saved pages, approved by the owner on 12 December 2026 UTC (R1042): "The app makes the text of saved pages searchable. It also records any title, author, date and site the pages provide. Your edits are kept."
- N10 button and progress: "Make saved pages searchable"; progress label "Saved pages progress"; while running: "Reading the saved pages' text."
- N11: "Finished: 1 page made searchable." / "Finished: {n} pages made searchable." with, when some failed, ", {m} could not be read." in place of the full stop.
- N12: "Stopped before the end, because the project was locked or the library closed. Press “Make saved pages searchable” again to go on with the pages left."
- N13: "The saved pages could not be made searchable. {error}"
- N14: "The saved pages of this project are already being read."

**Source details, saved comments**
- N15 heading: "Saved comments"
- N16: "Comments are other people's words and names. They were saved with this post on {date} and are shown as they were saved."
- N17 buttons: "Show the comments" · "Hide the comments"
- N18 count: "1 comment" / "{n} comments" / "{n} comments, {r} of them replies"; a reply's line: "In reply to {author}"
- N19: "The first 2,000 of {n} comments are shown. All of them are searchable."
- N20 authors: "Commenter {n}" · "The account that posted" · "Unknown commenter"
- N21 pseudonymized: "This project's rules pseudonymize names, so commenters are shown by number."
- N22 unreadable: "The saved comments could not be read. The file is kept as it was."
- N23 loading: "Reading the saved comments…"

**Search results**
- N24 hit: "Found in a saved comment"
- N25 partial: "(Only part of its saved comments is searchable)"
- N26 CHANGED (was "The search index is being rebuilt: annotations become searchable when it finishes."): "The search index is being rebuilt: annotations and saved comments become searchable when it finishes."
- N27 CHANGED (was "Annotations are not searchable yet: …"): "Annotations and saved comments are not searchable yet: this library's search index needs rebuilding. To rebuild it now, close the library here and run the command-line tool's rebuild-index command on it; other searches work meanwhile."
- N28 CHANGED (was "… not the full text, and not annotations."): "This library is open read-only, so only titles are searched: not the full text, not annotations and not saved comments."

28 sentences in all: 23 new, 5 changes to existing ones (N4, N5, N26–N28). Tasks 2, 3 (apart from N7) and 6 add none and may be built before the owner has read them; Tasks 1, 4, 5 and 7 wait for the owner's answer, read on the checks page as R828 (1) set for stage 1.

## Open points

**Questions for the owner (my recommendation first)**

- **A. Which saved pages get their text in the search?** (a) Web pages only — recommended: a saved Instagram or TikTok page's text holds the visible comments, which would then be indexed without the comment rules (C). (b) Also pages of social posts saved with the extension.
- **B. What the press adds to pages saved earlier.** (a) Their text only — recommended, as the design says "only adding". (b) Also their declared title, author, date and site, which changes those sources' details (each marked as from the page).
- **C. Commenters' names.** (a) Never in the search; shown by name, except in a project whose rules pseudonymize names, where they read "Commenter 1, 2…" — recommended. (b) Shown by name in every project. (c) Never shown: always numbered.
- **D. Comments of videos saved before this build.** (a) They become searchable by themselves at the first opening after the update (the search index is rebuilt; nothing in the library changes) — recommended. (b) Only after a press, as pages.
- **E. Where the borrowed-basis warning shows.** (a) In the extension with each page, and on the Governance screen — recommended. (b) Also a notice on every screen until a web-page basis is set.

**Found against the code or the rulings**

- The brief cites R391 for "legal basis by category"; R391 is about secret names in addresses (its point (c), the one `blank()`, is what legal-basis checks use). The category rule is R41 I1, with Task 64's Governance field (ledger lines 759, 765).
- The policy engine knows no categories (`engine.ts` `store()` takes a basis string); each capture picks its own (`LEGAL_CATEGORY = "social-media"` in `link-capture.ts:226`, `profile-capture.ts:233`, `schedules.ts:74`; inline at `browser-capture.ts:185`). Task 1 adds a choice function and leaves the engine alone.
- `browser-capture.ts:145-156` writes an encrypted project's page HTML and screenshot unsealed into `.tmp/capture-*`, while link capture seals its inputs first (`link-capture.ts:368-377`). Against design point 7's aim and R30's; Task 2 seals them.
- The existing Governance label "captures from the web" writes the social-media key (`governanceModel.ts:62-63`, `GovernanceSettings.tsx:876`); it becomes wrong once pages have their own field (N4, N5).
- The index notices name annotations only (`SourceTable.tsx:69-79`); with comments they would mislead (N26–N28).
- `pseudonymizeFileNames` is the only pseudonymizing rule and speaks of file names; applying it to commenters on screen is a reading (C).
- jsdom's default virtual console prints a page's script and CSS errors to the process console; it must be silenced (Global Constraints).

## Self-review

- Spec coverage: text by Readability with the whole-page fallback, new derived kind, index under R30 (Task 2); pages saved earlier only on a press, nothing changed without it (Task 4); details from the page marked as such (Task 3); own legal-basis category, decision 4 (a), rules not rewritten (Task 1); comments shown, searchable, hit says so, third-party data (Tasks 5–7); browser scenario and Mac list (Task 8). Stage 3 untouched.
- Types: `legalBasisFor`, `LegalChoice`, `pageTextOf`, `pageTextNeeded`, `addDerivedText`, `PAGE_TEXT_KIND`, `parseSavedComments`, `readIndexTexts`, `matchedIn: "comment"` named the same in every task.
- Proportion: signatures, values, test names and assertions; no bodies.
