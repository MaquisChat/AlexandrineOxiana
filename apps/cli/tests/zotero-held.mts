/**
 * Preloaded (`--import`) into a spawned `ao zotero sync` by lookup-cache-close.test.ts (FR-1109 (8)). The child gets
 * a stand-in Zotero with one article (no host is reached), a password store in memory with the stand-in's key, and,
 * when the test's own variable AO_TEST_ZOTERO_HOLD is "listing", a Zotero that takes the first page of the library's
 * listing and never answers it. The test is told "held" once the request is taken, and `{ cut: <the reason's name> }`
 * when the caller cuts it. The variable is read here only, never by the program.
 */
import { Dispatcher, setGlobalDispatcher } from "../../../packages/library/node_modules/undici/index.js";
import { setSecret } from "../../../packages/library/src/secrets.js";
import { useMemorySecrets } from "../../../packages/library/src/secrets-testing.js";
import { FakeZotero } from "../../../packages/library/tests/zotero/fake-zotero.js";

const z = new FakeZotero({ key: "Zk3yRecognisableAbCdEf12" });
// Keys come from the stand-in's counter: every child holds the same article under the same key.
z.addItem("user:42", { itemType: "journalArticle", title: "Tide tables of the northern coast", creators: [{ creatorType: "author", firstName: "Ada", lastName: "Writer" }], date: "2020", publicationTitle: "Journal" });
useMemorySecrets();
await setSecret("zotero-api-key", z.key);

const isListing = (origin: string, path: string): boolean => origin.startsWith("https://api.zotero.org") && /^\/users\/42\/items(\/top)?\?/u.test(path) && path.includes("format=json");

/** The first listing request is taken and never answered; only the caller's stop ends it. All else goes to the stand-in. */
class Quiet extends Dispatcher {
  private armed = process.env.AO_TEST_ZOTERO_HOLD === "listing";
  constructor(private readonly inner: Dispatcher) {
    super();
  }
  override dispatch(opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
    if (!this.armed || !isListing(String(opts.origin), String(opts.path))) return this.inner.dispatch(opts, handler);
    this.armed = false; // the first one only
    let over = false;
    // A server that went quiet still holds the connection: the program does not end by itself while the request is held.
    const connection = setInterval(() => {}, 1000);
    const controller = {
      paused: false,
      rawHeaders: null,
      rawTrailers: null,
      pause() {},
      resume() {},
      abort: (reason: unknown) => {
        if (over) return;
        over = true;
        clearInterval(connection);
        process.send?.({ cut: reason instanceof Error ? reason.name : String(reason) });
        handler.onResponseError?.(controller as never, reason as Error);
      },
    };
    handler.onRequestStart?.(controller as never, null);
    process.send?.("held");
    return true;
  }
  override close(): Promise<void> {
    return this.inner.close();
  }
  override destroy(): Promise<void> {
    return this.inner.destroy();
  }
}
setGlobalDispatcher(new Quiet(z.agent));
