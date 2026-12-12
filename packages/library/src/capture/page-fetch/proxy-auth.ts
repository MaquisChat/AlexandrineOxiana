import type { Page } from "playwright-core";
import type { FetchProxy } from "./proxy.js";

interface Challenge {
  requestId: string;
  authChallenge: { source?: string; origin: string; scheme: string; realm: string };
}

/**
 * R865. Launch with proxy: { server } only. Await this before navigating the single page.
 * Chromium caches successful proxy auth. Give the secret once per capture, even if a
 * second challenge races the first. Dispose only at shutdown (it cannot clear that cache).
 */
export async function installProxyAuth(
  page: Page,
  { server, username, password }: Pick<FetchProxy, "server" | "username" | "password">,
  signal: AbortSignal,
): Promise<() => void> {
  if (signal.aborted) throw new Error("proxy-auth");
  const session = await page.context().newCDPSession(page).catch(() => { throw new Error("proxy-auth"); });
  let disposed = false;
  let supplied = false;

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    session.off("Fetch.requestPaused", resume);
    session.off("Fetch.authRequired", answer);
    session.off("close", fail);
    void session.detach().catch(() => {});
  }

  function fail(): void {
    if (disposed) return;
    // A broken CDP session cannot enforce cancellation. End the page without
    // propagating protocol errors (which can include command parameters).
    void page.close().catch(() => {});
    dispose();
  }

  function resume({ requestId }: { requestId: string }): void {
    if (disposed) return;
    void session.send("Fetch.continueRequest", { requestId }).catch(fail);
  }

  function answer({ requestId, authChallenge: challenge }: Challenge): void {
    if (disposed) return;
    const provide = !supplied && challenge.source === "Proxy" && challenge.origin === server &&
      challenge.scheme === "basic" && challenge.realm === "page";
    if (provide) supplied = true;
    void session.send("Fetch.continueWithAuth", {
      requestId,
      authChallengeResponse: provide ? { response: "ProvideCredentials", username, password } : { response: "CancelAuth" },
    }).catch(fail);
  }

  try {
    if (signal.aborted) throw new Error("proxy-auth");
    signal.addEventListener("abort", dispose, { once: true });
    session.on("close", fail);
    session.on("Fetch.requestPaused", resume);
    session.on("Fetch.authRequired", answer);
    await session.send("Fetch.enable", { handleAuthRequests: true });
    if (disposed) throw new Error("proxy-auth");
    return dispose;
  } catch {
    dispose();
    throw new Error("proxy-auth");
  }
}
