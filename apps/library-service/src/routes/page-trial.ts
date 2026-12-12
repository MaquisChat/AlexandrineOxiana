/** Temporary desktop trial. Nothing from the request reaches the verifier or browser. */
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { TrialError, checkBrowserBeforeStart, pageWorkRoot, runTrial } from "@ao/library";
import { PAGE_TRIAL_ERRORS, type PageTrialStart, type PageTrialStatus } from "@ao/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ApiError, badRequest } from "../errors.js";
import { bodyOf, queryOf, type Ctx } from "./util.js";

const route = "/tools/page-browser/trial";
export const toolConflict = () => new ApiError(409, "CONFLICT", "This tool is being changed already. Wait until that has finished.");

function failure(code: keyof typeof PAGE_TRIAL_ERRORS) {
  // Rounded decimal MB as on Optional tools, for the two PAGE_BROWSER downloads.
  return { code, message: PAGE_TRIAL_ERRORS[code].replace("{size}", process.platform === "darwin" ? "105 MB" : "132 MB") };
}

export function registerPageTrial(app: FastifyInstance, { state }: Ctx, requireShell: (req: FastifyRequest) => void, changing: () => boolean) {
  const root = pageWorkRoot(state.deps.appConfigDir);
  let status: PageTrialStatus = { running: false };
  const shutdown = new AbortController();
  let pending: Promise<void> | undefined;
  const stop = () => shutdown.abort();
  app.addHook("onClose", async () => {
    stop();
    await pending;
    status = { running: false };
  });

  async function run(trialId: string): Promise<void> {
    const finished = { trialId, running: false };
    try {
      // Same explicit desktop setting as the worker. Never search PATH, cwd or a fallback cache.
      const toolsDir = process.env.AO_TOOLS_DIR;
      if (!toolsDir || !isAbsolute(toolsDir)) {
        status = { ...finished, error: failure("not-installed") };
        return;
      }
      const check = await checkBrowserBeforeStart(toolsDir, process.env);
      if (!check.ok) {
        status = { ...finished, error: failure(check.code) };
        return;
      }
      shutdown.signal.throwIfAborted();
      const result = await runTrial(check.found, root, shutdown.signal);
      status = { ...finished, result };
    } catch (err) {
      status = { ...finished, error: failure(err instanceof TrialError ? err.code : "crashed") };
    }
  }

  function validate(req: FastifyRequest): void {
    requireShell(req);
    if (Object.keys(queryOf(req)).length) throw badRequest("That address is not valid.");
  }

  app.get(route, async (req, reply): Promise<PageTrialStatus> => {
    reply.header("Cache-Control", "no-store");
    validate(req);
    return status;
  });
  app.post(route, { bodyLimit: 1024 }, async (req, reply): Promise<PageTrialStart> => {
    reply.header("Cache-Control", "no-store");
    validate(req);
    if (!req.body || Object.keys(bodyOf(req)).length) throw badRequest("The request body must be a JSON object.");
    if (state.shuttingDown) throw new ApiError(503, "UNAVAILABLE", "The library service is shutting down.");
    if (status.running || changing()) throw toolConflict();
    const trialId = randomUUID();
    status = { trialId, running: true };
    pending = run(trialId);
    reply.status(202);
    return { trialId };
  });
  return { stop, running: () => status.running };
}
