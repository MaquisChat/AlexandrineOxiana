/**
 * FR-1209: two libraries behind one mocked service, for the tests of the pages that name their library. `door` stands
 * before every handler, as the real service's check does (apps/library-service/src/server.ts): a request that names
 * another library than the open one is answered 409 LIBRARY_CLOSED, reason `other-library`, and never reaches the mock's
 * own handlers. `watchText` keeps every text the document showed, so a test can say a sentence was never on screen.
 */
import { LIBRARY_CLOSED_TEXT, LIBRARY_HEADER } from "@ao/shared";
import { http, HttpResponse } from "msw";
import { onTestFinished } from "vitest";
import { BASE } from "./service";

export const LIB_A = "lib-a";
export const LIB_B = "lib-b";

export interface Sent {
  method: string;
  path: string;
  /** The library the request named, or null. */
  named: string | null;
  refused: boolean;
}

/**
 * No test of these pages has more refusals than this. A page that asks again and again for a library that went would
 * otherwise never come to rest and the test would hang; past this number a request is still noted as refused but is
 * let through to the open library, so the page settles and the test's own count of refusals fails.
 */
export const MOST_REFUSALS = 12;

export function twoLibraries(first: string = LIB_A) {
  let open: string | null = first;
  let refusals = 0;
  let holding: Promise<void> | undefined;
  const sent: Sent[] = [];
  const door = http.all(`${BASE}/*`, async ({ request }) => {
    const named = request.headers.get(LIBRARY_HEADER);
    const refused = named !== null && named !== open;
    sent.push({ method: request.method, path: new URL(request.url).pathname, named, refused });
    if (!refused || ++refusals > MOST_REFUSALS) return undefined;
    await holding;
    return HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT, reason: "other-library" } }, { status: 409 });
  });
  return {
    door,
    sent,
    /** The library the service has open now (null: none). */
    open: () => open,
    /** Another library takes the open one's place, with no word on the event stream. */
    serve: (library: string | null) => {
      open = library;
    },
    /** The refusals from now on stay unanswered until `until` settles. */
    holdRefusals: (until: Promise<void>) => {
      holding = until;
    },
    of: (method: string, path: string | RegExp) => sent.filter((s) => s.method === method && (typeof path === "string" ? s.path === path : path.test(s.path))),
    /** The requests sent from index `from` on, as "METHOD path → library". */
    since: (from: number) => sent.slice(from).map((s) => `${s.method} ${s.path} → ${s.named ?? "-"}`),
  };
}

/** A held answer, released by the test (or at its end). */
export function gate() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  onTestFinished(release);
  return { held, release };
}

/**
 * Every text the document shows from now on (the page, a dialog, a live region), noted at each change. `ever(text)`:
 * whether `text` was in the document at any of them, or is now.
 */
export function watchText() {
  const seen = new Set<string>();
  const note = () => {
    seen.add(document.body.textContent ?? "");
  };
  note();
  const watch = new MutationObserver(note);
  watch.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  onTestFinished(() => watch.disconnect());
  return {
    ever: (text: string) => {
      note();
      return [...seen].some((t) => t.includes(text));
    },
  };
}

/** A text/event-stream the test writes into while the page listens; each opening is a fresh one. */
export function liveEvents() {
  const enc = new TextEncoder();
  let ctl: ReadableStreamDefaultController<Uint8Array> | undefined;
  let connections = 0;
  return {
    handler: http.get(`${BASE}/events`, () => {
      connections++;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          ctl = c;
        },
      });
      return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
    }),
    open: () => ctl !== undefined,
    connections: () => connections,
    close: () => ctl!.close(),
    push(type: string, data: unknown) {
      ctl!.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
    },
  };
}
