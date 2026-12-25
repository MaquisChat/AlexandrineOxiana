/**
 * Keeping the background awake while it waits for an answer (FR-986).
 *
 * Chrome and Edge stop an extension's service worker after 30 seconds without activity. A request that waits for its
 * answer is no activity, and neither is a timer: what counts is a call to the browser (or an event from it). So while
 * the worker waits for something the browser does not count — the app's answer to a capture — it calls the browser at
 * an interval well under those 30 seconds.
 *
 * `withKeepAlive` runs `work` and makes `call` every `every` milliseconds while the work is pending:
 *  - the calls are under way before the work is started, so the first comes one interval after it began;
 *  - they end when the work settles, and its value or its error is passed through unchanged;
 *  - they end when `longest` milliseconds are over, and no call is made at that moment or later. The work itself is
 *    left alone then: it is not stopped, and the browser does what it does without this.
 * What `call` does is the caller's own: a promise it makes has to be handled there.
 */
export async function withKeepAlive<T>(work: () => Promise<T>, call: () => void, waits: { every: number; longest: number }): Promise<T> {
  // Counted in whole intervals: a timer is never early, so no call is made once `longest` is over.
  let waited = 0;
  const keep = setInterval(() => {
    waited += waits.every;
    if (waited < waits.longest) call();
    else clearInterval(keep);
  }, waits.every);
  try {
    return await work();
  } finally {
    clearInterval(keep);
  }
}
