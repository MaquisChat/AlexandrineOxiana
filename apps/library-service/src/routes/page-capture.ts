/** Save a pasted address from the desktop shell. The request never chooses a browser, folder or network exception. */
import { isAbsolute } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { classifyUrl, isWebAddress } from "@ao/core";
import { captureBasis } from "@ao/core/blank";
import {
  LibraryClosedError, NoPagePartsError, PageFetchEnded, PagePlatformError, PolicyDeniedError,
  ProjectLockedError, capturePastedPage, checkBrowserBeforeStart, fetchPage, pageWorkRoot, preflightPastedPage,
} from "@ao/library";
import {
  PAGE_CAPTURE_TEXT, PAGE_TRIAL_ERRORS, type PageCaptureRequest, type PageCaptureResult,
  type PageCaptureStart, type PageCaptureStatus,
} from "@ao/shared";
import { isDesktopShell } from "../auth.js";
import { ApiError, badRequest } from "../errors.js";
import type { Session } from "../state.js";
import { toolConflict } from "./page-trial.js";
import { bodyAs, bodyOf, paramsOf, projectParam, type Ctx } from "./util.js";

export const PAGE_CAPTURE_ROUTE = "/projects/:id/page-capture";
export const PAGE_STOP_ROUTE = PAGE_CAPTURE_ROUTE + "/:cid/stop";

function input(req: FastifyRequest): PageCaptureRequest {
  const body = bodyAs<PageCaptureRequest>(req);
  if (Object.keys(body).some(k => k !== "url" && k !== "legalBasis")) throw badRequest("Some values are not valid.");
  const { url, legalBasis } = body;
  if (typeof url !== "string" || !url.trim()) throw badRequest(PAGE_CAPTURE_TEXT.address);
  if (!isWebAddress(url) || /[\p{Cc}\p{Cs}]/u.test(url)) throw badRequest(PAGE_CAPTURE_TEXT.invalid);
  const parsed = new URL(url);
  if (parsed.username || parsed.password) throw badRequest(PAGE_CAPTURE_TEXT.credentials);
  // As in the library's socialAddress, classify an absolute DNS name without its root dot.
  parsed.hostname = parsed.hostname.replace(/\.$/u, "");
  if (classifyUrl(parsed.href).platform !== "other") throw badRequest(PAGE_CAPTURE_TEXT.platform);
  if (legalBasis === undefined) return { url };
  if (typeof legalBasis !== "string" || legalBasis.length > 2000 || !captureBasis(legalBasis)) throw badRequest("Some values are not valid.");
  return { url, legalBasis };
}

async function managedBrowser() {
  const toolsDir = process.env.AO_TOOLS_DIR;
  // Only the installation whose contents the service can verify. Never forward an executable override.
  const check = toolsDir && isAbsolute(toolsDir)
    ? await checkBrowserBeforeStart(toolsDir, {}).catch(() => ({ ok: false, code: "changed" } as const))
    : { ok: false, code: "not-installed" } as const;
  if (check.ok && check.found.source === "managed") return check.found;
  if (!check.ok && check.code === "not-installed") {
    throw new ApiError(409, "TOOL_NOT_INSTALLED", PAGE_TRIAL_ERRORS["not-installed"], "page-browser");
  }
  const code = !check.ok && check.code === "outdated" ? "outdated" : "changed";
  const size = process.platform === "darwin" ? "105 MB" : "132 MB";
  throw new ApiError(409, "TOOL_FAILED", PAGE_TRIAL_ERRORS[code].replace("{size}", size), code);
}

function failure(error: unknown): PageCaptureResult {
  if (error instanceof PageFetchEnded) return { end: error.end, ...(error.detail ? { detail: error.detail } : {}) };
  if (error instanceof PagePlatformError) return { end: "platform" };
  if (error instanceof NoPagePartsError) return { end: "no-parts" };
  if (error instanceof PolicyDeniedError) return { end: "denied" };
  return { end: "failed" };
}

export function registerPageCapture(app: FastifyInstance, ctx: Ctx, browserBusy: () => boolean): void {
  const { state } = ctx;
  const workRoot = pageWorkRoot(state.deps.appConfigDir);
  // Either permission check can append a refusal. The POST can end first, so keep
  // the check in the work registry independently until its library work ends.
  function trackPreflight(): () => void {
    let finish!: () => void;
    void state.startWork("page-preflight", () => new Promise<void>(resolve => { finish = resolve; }));
    return finish;
  }

  // Authenticate and check the lock before Fastify reads the body. A slow upload cannot follow a
  // project through a lock and unlock or cross into a replacement session with the same project id.
  const requests = new WeakMap<FastifyRequest, { session: Session; projectId: string; lock: AbortSignal }>();
  async function onRequest(req: FastifyRequest) {
    if (!isDesktopShell(req)) throw new ApiError(403, "FORBIDDEN", "Requests from this origin are not allowed.");
    const session = state.requireSession();
    const projectId = projectParam(ctx, req);
    const lock = session.repo.lockStopOf(projectId);
    if (lock.aborted) throw new ProjectLockedError(projectId);
    if (req.url.includes("?")) throw badRequest("That address is not valid.");
    requests.set(req, { session, projectId, lock });
  }

  function current(req: FastifyRequest) {
    const request = requests.get(req);
    if (!request || request.session !== state.requireSession() || request.session.closing.signal.aborted) throw new LibraryClosedError();
    if (request.lock.aborted) throw new ProjectLockedError(request.projectId);
    return request;
  }

  app.get(PAGE_CAPTURE_ROUTE, { onRequest }, async (req): Promise<PageCaptureStatus> => {
    const { session, projectId } = current(req);
    return state.pageCaptures.status(session, projectId);
  });

  app.post(PAGE_STOP_ROUTE, { onRequest, bodyLimit: 1024 }, async (req, reply) => {
    const { session, projectId } = current(req);
    if (req.body === null || Object.keys(bodyOf(req)).length) throw badRequest("Some values are not valid.");
    state.pageCaptures.stopPage(session, projectId, paramsOf(req).cid ?? "");
    return reply.status(204).send();
  });

  app.post(PAGE_CAPTURE_ROUTE, { onRequest, bodyLimit: 16 * 1024 }, async (req, reply): Promise<PageCaptureStart> => {
    const { session, projectId } = current(req);
    const { url, legalBasis } = input(req);
    const { repo } = session;
    const started = await state.pageCaptures.beginPage(session, projectId, async signal => {
      // The reservation excludes a trial or tool change throughout both asynchronous checks.
      const checked = trackPreflight();
      try {
        await preflightPastedPage(repo, projectId, url, legalBasis);
      } finally {
        checked();
      }
      signal.throwIfAborted();
      if (browserBusy()) throw toolConflict();
      return managedBrowser();
    }, async (found, stop, saving) => {
      const checked = trackPreflight();
      try {
        return await capturePastedPage(repo, projectId, url, {
          stop,
          ...(legalBasis !== undefined ? { legalBasis } : {}),
          async fetch(signal) {
            // The library has finished its own preflight. Never drain the browser.
            checked();
            const page = await fetchPage(url, { found, workRoot, allowLoopback: false, stop: signal });
            saving();
            return page;
          },
        });
      } catch (error) {
        return failure(error);
      } finally {
        checked(); // Also release on a refusal or cancellation before fetch.
      }
    });
    reply.status(202);
    return started;
  });
}
