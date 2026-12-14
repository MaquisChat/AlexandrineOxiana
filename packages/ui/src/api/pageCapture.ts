import { isId } from "@ao/core/ids";
import {
  cleanPageCaptureResult, type PageCaptureProgressEvent, type PageCaptureRequest,
  type PageCaptureStart, type PageCaptureStatus,
} from "@ao/shared";
import type { ApiClient, ServiceEvent } from "./client";

// PageCaptures reserves a random UUID (v4), not a library record id (v7).
function isCaptureId(id: unknown): id is string {
  return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function phaseOf(value: unknown) {
  if (!object(value) || !isCaptureId(value.captureId)) return undefined;
  const { phase, captureId } = value;
  if (phase === "opening" || phase === "saving") return { phase, captureId } as const;
  return undefined;
}

/** Rebuild the event from known fields. Never retain text, addresses or errors from the wire. */
export function pageCaptureProgress({ type, data }: ServiceEvent, projectId: string): PageCaptureProgressEvent | undefined {
  if (type !== "capture.progress" || !object(data) || data.kind !== "page" || data.projectId !== projectId) return;
  const run = phaseOf(data);
  if (!run || typeof data.finished !== "boolean") return;
  const base = { kind: "page" as const, projectId, ...run };
  return data.finished ? { ...base, finished: true, ...cleanPageCaptureResult(data) } : { ...base, finished: false };
}

export function pageCaptureApi(client: ApiClient, projectId: string) {
  function path() {
    if (!isId(projectId)) throw new Error();
    return "/projects/" + projectId + "/page-capture";
  }

  return {
    async status(signal: AbortSignal): Promise<PageCaptureStatus> {
      const data = await client.request<unknown>("GET", path(), { signal });
      if (!object(data)) throw new Error();
      const status: PageCaptureStatus = {};
      if (data.running !== undefined) {
        const running = phaseOf(data.running);
        if (!running) throw new Error();
        status.running = running;
      }
      if (data.last !== undefined) {
        if (!object(data.last) || !isCaptureId(data.last.captureId) ||
            status.running?.captureId === data.last.captureId) throw new Error();
        status.last = { captureId: data.last.captureId, ...cleanPageCaptureResult(data.last) };
      }
      return status;
    },
    async start({ url, legalBasis }: PageCaptureRequest, signal: AbortSignal): Promise<PageCaptureStart> {
      const body = legalBasis === undefined ? { url } : { url, legalBasis };
      const data = await client.request<unknown>("POST", path(), { body, signal });
      if (!object(data) || !isCaptureId(data.captureId)) throw new Error();
      return { captureId: data.captureId };
    },
    async stop(captureId: string, signal: AbortSignal): Promise<void> {
      if (!isCaptureId(captureId)) throw new Error();
      await client.request("POST", path() + "/" + captureId + "/stop", { signal });
    },
  };
}
