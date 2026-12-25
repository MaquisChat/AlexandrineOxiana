# FR-986, the follow-up (FR-1104 point 1): the extension's wait belongs to the page, not to the tab

> Written 25 December 2026 UTC by a planner and corrected after a second reader's check (R1172). "(session folder)" was a folder on that session's machine and is gone.

A brief for a builder who has seen none of this. Ruling: R1171 (5 a) under R1168 (5): built without a new question, as long as no word on a screen is added, removed or changed. Marks: [V] ran, [R] read, [I] inferred.

**Commits read.** The built branch `wip/fr986-extension-waits` in `the worktree b-a986` at **9c5c06a5**, read with `git show 9c5c06a5:<path>`. It moved from 925a17e3 while I read: one commit, tests only, `background.ts` the same [V]. Records in `the worktree work` at 243adc9f.
**What I ran.** Nothing of the repository: no test, build, typecheck or browser. Only programs of my own in `(session folder)/follow/fix/`. `planned.ts` holds the code of section 3 word for word, beside my copies of the types; a strict `tsc` from outside the repository accepts it. `model.mjs` runs that text, the built function (lines 129-177 at 9c5c06a5, copied by a program) and the 22 faults of section 5 against the cases of section 4, in a stand-in of my own (`model.out`). `../mem.mjs` is the memory check (`../mem.out`). **[V mine]** below means this and no more: the logic, not the repository's test file. What others ran and I read in their logs is marked [R].

## 1. The fault

The owner's answer A2 (a) (`docs/review/open-decisions-2026-12-25.md:154`): "Yes, for ten minutes at most (recommended). No new words. If you press again meanwhile, you read “This tab is already being captured.”" The question spoke of pressing again on the same page: "If you press again, the page can be saved a second time" (:152).

Built (`apps/browser-extension/src/background.ts`): one mark a tab, `busy` (:120), set at the press (:131) and cleared after the app's answer (:174). The badge "…" is set and cleared at the same two moments (:132, :175). The worker now stays awake for the answer (:169), so the mark lasts the whole wait.

The fault (second reviewer; [R] :130): capture page A with "Also download media with the downloader" ticked. The popup closes. Go to page B in the same tab and press "Capture this page". You read "This tab is already being captured." and nothing is sent, until A's answer has come: minutes for a download. Before FR-986 the browser stopped the worker about 30 seconds after the popup closed (`docs/handoff/briefs/plans-r1163/FR-986.md:156`), the mark went with it, and B was captured. Also (FR-1104 point 4): the page's HTML, the picture's bytes and the request's body stay in the waiting worker's memory (:136-:169).

## 2. The rule

**The same page is the same tab under the same address, without what follows "#".** What follows "#" is a place in the page: an entry of its table of contents, a footnote. It counts only where it is itself an address, that is where it begins with "#/" or "#!": such sites hold their pages behind the "#". The address of an awaited capture is the one that was sent to the app (`collected.url`, the page's own `location.href` at the reading). The address of a press is what the browser gives for the tab then (`browser.tabs.get(tabId).url`). One small function, `pageAddress`, cuts both. The address counts, not the document: a site that changes pages without loading keeps one document for all of them.

Why the place does not count [R]: a person who captured an article, jumps to a footnote and presses again is on the same page, and the owner's answer says what they read. The capture can write a place itself: it scrolls the whole page for the screenshots (`content/screenshot.ts:139-144`), and a page may put the section into its address while it is scrolled. The app also files both under one address (`packages/core/src/capture/platforms.ts:149-151`).

- One list of captures under way, in the worker's memory. An entry is one capture: its tab and, from the moment its POST begins, the address that was sent.
- From the press until its page has been read, a capture holds the whole tab. Any press on that tab reads the sentence, whatever the tab shows (as before, and as built). Two readings would scroll and photograph one tab at once.
- Once only the answer is awaited, a capture holds only its page. A press first asks the browser for the tab's address, before anything is done in the page. The address of an awaited capture of this tab: the sentence, no script in the page, no change of the badge, no request. Any other address: a capture like any other.
- An address the browser does not give, or a lookup that fails, is no address. The press goes on and ends as it always did. The extension never refuses a page it cannot name.
- An entry goes when its POST settles, however it ends. The tab's "…" is set when a reading begins and cleared when the tab has no entry left. A refused press never touches it.

What the extension may read today [R]: `activeTab`, `scripting`, `storage` and the app's two local addresses (`manifest.json:8-9`). No `tabs`, no `webNavigation`: the worker hears of no navigation, so it can only ask at a press. For the tab whose toolbar button was pressed the browser gives the address. Chromium 159, in the popup [R, seen in FR-986's runs: FR-986.md:175, and `(session folder)/nine/a986/rv2-02-browser-e2e-and-four-runs.log:140`: the captured tab's address, and "(not given to the extension)" for another tab]. In the worker it is what Find already asks (`background.ts:46`, `find.ts:416`; `e2e/find.spec.ts:156-179` passes only if it is given) [R]. Firefox 162.0.2 and 128.0 by their source [R: `ext-tabs-base.js:212-219, 245-260` in 162, :164-171, :197-212 in 128; my copies in `follow/ff162` and `follow/ff128`]. The page's own word is `location.href` at the reading (`content/index.ts:86`).

| Case, while A's answer is awaited | After the follow-up |
|---|---|
| A's address pressed again; also after a reload, or after going away and coming back | the sentence, nothing sent |
| A's address with another place after "#", whether the person jumped or the page wrote it | the same page: the sentence, nothing sent |
| another address in the same tab, reached by a load or without one (pushState) | captured |
| an address whose "#" part begins with "#/" or "#!" and differs from A's | another page: captured |
| the address changes between the press and the reading (a redirect, replaceState) | held under the address that was read and sent, not under the press's |
| the tab moves on without a load after it was read, while it is photographed | held is the page that was sent; the page the tab shows now is captured |
| the page itself changes another part of its address after it was read (a list that writes `?page=9` as it scrolls; the capture's own scrolling can set it off) | not recognised: captured a second time (section 7, point 3) |
| the tab is closed | the entry goes when the POST settles; the badge call fails and is swallowed, as at :175 |
| the same address in another tab | captured there: each tab for itself (as today) |
| the ten minutes are over and the worker still lives | A is still refused, another page is captured |
| the worker was stopped and started again (as built: after the ten minutes) | no entries: a press captures, as built (FR-986.md:670) |

## 3. The code

Only `apps/browser-extension/src/background.ts` changes, and its test file. Nothing outside `apps/browser-extension/src`. No sentence is added, changed or removed: lines :134-:167 move into `readPage` as they are, but for :164 (`const body`), which becomes part of what `readPage` returns. The address filed is `page.body.url`: `fitCaptureBody` never changes it (`body-size.ts:22-38`). Do not retype a sentence; step 4 of section 6 checks it.

- Line 21: add `BrowserCaptureBody` to the type import.
- Line 120 (`const busy`) goes. Lines :121-:127 stay.
- Lines :129-:177 (`capturePage`) are replaced. The whole new text for :119-:120 and :129-:177:

```ts
// ---- capture this page ----
/**
 * A capture under way. From the press until its page has been read in the tab it holds the whole tab (`awaits` not set):
 * nothing else may read or scroll that tab. Once only the app's answer is awaited it holds its own page alone, which is
 * this tab under the address `awaits` (see pageAddress): another page in the same tab can be captured. In the worker's
 * memory only.
 */
interface UnderWay {
  tabId: number;
  /** The address of the page that was sent. Set at the moment the POST begins. */
  awaits?: string;
}
const underWay = new Set<UnderWay>();
const ALREADY_CAPTURED = "This tab is already being captured.";
// [a note of the plan, not code: CAPTURE_ANSWER_LONGEST and its comment, lines 121 to 127, stay here as they are]

/**
 * The address a page is known by while its answer is awaited: without what follows "#", which is a place in the page (an
 * entry of its table of contents, a footnote), and which a page may write into its address itself while it is scrolled
 * for the screenshots. "#/" and "#!" are kept: there the site holds its pages behind the "#".
 */
function pageAddress(address: string): string {
  const at = address.indexOf("#");
  return at < 0 || /^#[/!]/.test(address.slice(at)) ? address : address.slice(0, at);
}

/** A page as it was read in its tab: what goes to the app, and what is said beside the result. */
interface PageRead {
  body: BrowserCaptureBody;
  notes: string[];
}

/**
 * Reads the page in the tab: its fields and HTML and the stitched screenshot, fitted to the service's limit. A function
 * of its own, so that what it used, the screenshot's bytes above all, is let go when it returns, before the wait for the
 * app's answer begins. Only the body that is sent stays.
 */
async function readPage(tabId: number, projectId: string, alsoDownload: boolean): Promise<PageRead> {
  const sel = await loadSelectors();
  await injectContent(tabId);
  const collected = await inTab(tabId, "collect", sel);
  const tab = await browser.tabs.get(tabId);
  const shot = await captureFullPage({
    page: {
      metrics: () => inTab(tabId, "screenshotStart"),
      scrollTo: (y) => inTab(tabId, "screenshotScroll", y),
      hideFixed: () => inTab(tabId, "screenshotHideFixed"),
      restore: () => inTab(tabId, "screenshotRestore").catch(() => {}),
    },
    captureVisible: async () => {
      const now = await browser.tabs.get(tabId);
      if (!now.active || now.windowId !== tab.windowId) throw new Error("The capture stopped because another tab was brought to the front. Try again and stay on the page until it finishes.");
      return browser.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    },
    slot: captureSlot,
    deviceMemoryGb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
  });
  const notes: string[] = [];
  if (collected.htmlNote) notes.push(collected.htmlNote);
  // Within the service's 32 MB, in bytes: HTML, then media links are dropped, else refused here.
  const fitted = fitCaptureBody({
    projectId,
    url: collected.url,
    extracted: collected.extracted,
    screenshotPng: bytesToBase64(shot.png),
    ...(collected.html ? { html: collected.html } : {}),
    alsoDownload,
  });
  notes.push(...fitted.notes);
  if (shot.truncated) notes.push("The page is very long: the screenshot stops after 30,000 pixels.");
  else if (shot.scaled) notes.push("The screenshot was made smaller to fit in memory.");
  return { body: fitted.body, notes };
}

async function capturePage(tabId: number, projectId: string, alsoDownload: boolean): Promise<CaptureReply> {
  const held = (which: (c: UnderWay) => boolean): boolean => [...underWay].some((c) => c.tabId === tabId && which(c));
  // While a page of this tab is being read, the tab is held, whatever it shows now.
  if (held((c) => c.awaits === undefined)) return { ok: false, message: ALREADY_CAPTURED };
  const mine: UnderWay = { tabId };
  underWay.add(mine);
  try {
    // The page the tab shows now, asked of the browser before anything is done in the tab: is its answer still awaited?
    // An address that is not given, or a lookup that fails, is no address: the capture goes on and ends as it always did.
    const shown = await browser.tabs.get(tabId).then((t) => t.url, () => undefined);
    if (shown && held((c) => c.awaits === pageAddress(shown))) return { ok: false, message: ALREADY_CAPTURED };
    await browser.action.setBadgeText({ tabId, text: "…" }).catch(() => {});
    const page = await readPage(tabId, projectId, alsoDownload);
    // From here on only the answer is awaited: the tab is free for another page. Held is the page that is sent, whatever
    // the tab has moved on to since it was read.
    mine.awaits = pageAddress(page.body.url);
    // Kept awake for the answer, the popup open or not (keep-alive.ts): the calls are under way before the POST is sent.
    const r = await withKeepAlive(() => api.captureBrowser(page.body), keepAlive, { every: FIND_WAITS.keepAlive, longest: CAPTURE_ANSWER_LONGEST });
    return { ok: true, sourceId: r.sourceId, message: captureMessage(r, page.notes) };
  } catch (e) {
    return { ok: false, message: errorText(e) };
  } finally {
    underWay.delete(mine);
    // The tab's mark goes with the last capture of the tab: another page's may still be read or awaited.
    if (!held(() => true)) await browser.action.setBadgeText({ tabId, text: "" }).catch(() => {});
  }
}
```

Every ending [V mine; the last one I]:
- **Saved, refused by the app, connection lost:** `finally` takes the capture's own entry out. The badge is cleared if the tab has no other entry. The reply is as built.
- **A failure while the page is read** (a page that cannot be scripted, a page that went, another tab in front, a body too large): the entry never had an address. `finally` takes it out and the tab is free.
- **A refused press:** the first check returns before an entry exists. The lookup's refusal takes its own entry out; the awaited entry that caused it is left, so the badge is not touched.
- **Ten minutes over:** the calls end (`keep-alive.ts:19-23`), the request is left alone, the entry stays until the request settles (as built).
- **Worker stopped and started again:** the list is empty. The browser keeps the tab's "…" until the tab loads a page or a later capture of that tab ends (as built).

Memory (the fifth aim). The split is the cheap and safe part: `readPage` returns before the wait, so the picture's bytes (up to 18 MB, `content/screenshot.ts:19`) and what else the reading used are let go. [V mine, Node 22.24 with `--expose-gc`: in the built shape the bytes stay while the answer is awaited; in the split shape they are collected; the body stays in both.] The body itself (the picture as base64 and the HTML, up to 32 MB, `body-size.ts:9`) stays, and is **left out on purpose**. It is held by the waiting `capturePage` and by `authed` and `call` in `api.ts` (:147, :102), the one path of every request of the extension; the browser holds the request's text besides [I]. Letting it go means changing that shared path, and no test of this kind can show that memory was freed. The bodies of FR-986's runs were some hundred kilobytes (305,230 bytes at `rv2-02…log:79`) [R].

## 4. Tests first

File: `apps/browser-extension/src/background.capture.test.ts` (428 lines, 13 cases at 9c5c06a5; they stay as they are and stay green). `keep-alive.test.ts` needs nothing.

The stand-in gets (state :34-:49, browser :56-:96, reset :160):
- `shows: Map<number, string>`, the address a tab shows where it is not `PAGE`; `tabs.get` (:93) and `collect` (:84-:88, `url` and `canonicalUrl`) answer it.
- `withholdsAddress: boolean`: `tabs.get` answers without `url`. `lookupFails: string | undefined`: `tabs.get` rejects with it.
- `scripts: string[]`: every `executeScript` with its tab, as `"7:content.js"`, `"7:collect"` (from `d.target.tabId`).
- `readGate: Promise<void> | undefined`, awaited in `collect` before it answers. `whenRead: ((tabId: number) => void) | undefined`, called after the gate, before the answer is made. `afterRead`, the same, called once the answer is made and before it is given. `whilePhotographed: (() => void) | undefined`, called by the `captureFullPage` stand-in (:105).
- Helpers beside `settle` (:149): `go(tabId, address)`; `holdReads()`, which returns the function that lets the readings go on; `reads()`, the `…:collect` entries of `scripts`; `sent(i)`, the parsed body of `posts[i]`; `replyNow(reply)`, which lets everything run that waits for no timer and gives the reply, or `"no reply yet"`. Ask every press that must be refused through `replyNow`: a fault then fails by what it reads, not by the 5-second limit (both reviewers noted that of the built cases).

A new `describe` after :387: "another page of the same tab while an answer is awaited (FR-986, the follow-up)". `A` is `h.PAGE`; `B` and `C` are `https://fieldnotes.example/post/2` and `/post/3`. **Red** names the first expectation that fails at 9c5c06a5 [V mine, against my copy of :129-:177]. **Pin** passes there and is in for the faults of section 5.

1. **another page in the same tab is captured while the first page's answer is awaited.** Press 7; 40 s; `go(7, B)`; press 7. `posts` has 2 and `sent(1).url` is B. B answered: SAVED. Press on B again: a third POST. A answered, then the third: SAVED twice. One `{7,""}`, the last. Red: `posts` 1, wanted 2.
2. **while a page is being read, a press on that tab reads the sentence whatever the tab shows, and nothing is read twice.** `holdReads()`; press 7. Press 7: ALREADY. `go(7, B)`; press 7: ALREADY. `reads()` is `["7:collect"]`, badges `[{7,"…"}]`. Let go: one POST, SAVED, `{7,""}`. Pin.
3. **two presses in the same moment make one capture** (a quick double press can reach the worker twice: the popup's `run` shuts its button only at the next drawing, `popup/Popup.tsx:399-410`) [I]. `press(7); press(7)` with nothing between: the second ALREADY, one reading, one POST. Pin.
4. **a press refused during the wait does nothing in the page.** After POST 1 a second press: ALREADY; `scripts` as before it; badges `[{7,"…"}]`; `posts` 1; `vi.getTimerCount()` 1. Pin.
5. **each awaited page of the tab is refused, a third is captured, and a page is free again once it was answered.** A and B awaited. Press on B: ALREADY. `go(7, A)`: ALREADY. `go(7, C)`: POST 3. B answered; `go(7, B)`; press: POST 4. Red: `posts` 1.
6. **the first page's answer leaves the tab held and the mark standing while the second page is being read.** A awaited; `go(7, B)`; `holdReads()`; press. A answered: SAVED, and no `{7,""}`. A press now: ALREADY, and `reads()` still has 2. Let go; B answered: exactly one `{7,""}`, the last. Red: `reads()` has one entry.
7. **the mark goes with the last capture of the tab, whichever is answered first.** A and B awaited. B answered: no `{7,""}`. A answered: badges `[{7,"…"},{7,"…"},{7,""}]`. Red: `posts` 1.
8. **the first page's failure disturbs nothing of the second, and frees the first page** (`it.each`: the 403 of :338, the lost connection of :351). A's POST at 0 s, B's at 5 s. A fails: its reply as at :339 or :352; no `{7,""}`; press on B: ALREADY; at 25 s one keep-alive, B's. `go(7, A)`; press: POST 3. At the end `{7,""}` is the last and no timer runs. Red: `posts` 1.
9. **two captures of one tab keep the worker awake, each until its own answer.** The case at :283 with one tab and two pages. Red: `posts` 1.
10. **when the ten minutes are over the page is still awaited, and another page of the tab is captured.** 11 minutes after POST 1: press on A: ALREADY. `go(7, B)`; press: POST 2. Red: `posts` 1.
11. **a jump inside the page is the same page.** A awaited; `go(7, A + "#comments")`, then `A + "#"`, then `A + "#:~:text=tide"`; a press at each: ALREADY; `posts` 1. A answered. `go(7, A + "#comments")`; press: `sent(1).url` is A#comments, the address as the page says it. Press again: ALREADY. `go(7, A)`; press: ALREADY. Pin.
12. **a page that writes a place into its address while it is photographed is still the same page.** `whilePhotographed` does `go(7, A + "#section-3")`. Press: `sent(0).url` is A. Press: ALREADY; `posts` 1. Pin.
13. **where the site holds its pages behind "#/" or "#!", each is a page.** A awaited; `go` to `A + "#/letters/2"`, `"#/letters/3"`, `"#!letters/4"`, `"#!letters/5"`; at each a press makes one more POST and a second press reads ALREADY. Red: `posts` 1.
14. **a page whose address changes before it is read is awaited under the address that was sent.** `whenRead` moves tab 7 to B once. Press: `sent(0).url` is B. Press (the tab shows B): ALREADY. `go(7, A)`; press: POST 2. Red at the last step: `posts` 1.
15. **a tab that moves on after the page was read: held is the page that was sent, and the new one is captured** (`it.each`: `afterRead`, `whilePhotographed`; each moves tab 7 to B once). Press: `sent(0).url` is A. Press: POST 2, `sent(1).url` is B. `go(7, A)`; press: ALREADY. Red: `posts` 1.
16. **an address the browser does not give is no address: the press goes on, and a page that cannot be read says so as before.** A awaited; `withholdsAddress`; `refusesScripts` as at :379. Press: the reply of :380. `posts` 1. A answered: SAVED, `{7,""}` the last. Red: the reply is ALREADY.
17. **a lookup that fails is no address either: the capture ends as it always did.** `lookupFails = "the lookup failed"`, `refusesScripts = "the tab is gone"`. Press: `{ ok: false, message: "the tab is gone" }`; badges `[{7,"…"},{7,""}]`. Pin.
18. **the same address in two tabs: two captures, each tab for itself.** Press 7, press 8: two POSTs. Press 8: ALREADY. Tab 7 answered. Press 8: still ALREADY. Badges `[{7,"…"},{8,"…"},{7,""}]`. Press 7: POST 3. Pin.

Expected at 9c5c06a5: 13 failed (1, 5 to 10 with 8 twice, 13, 14, 15 twice, 16) and 20 passed. With section 3: 33 passed. [V mine: 13 of these 20 fail against the built function; all pass against the planned text.] Commit the tests first, red and said so, then the change.

## 5. Planted faults

Put each into `background.ts` alone, run the file, take it out (`git checkout -- apps/browser-extension/src/background.ts`). Never commit one. The cases that must fail [V mine; ":n" is a case already in the file]:

| Fault | Fails |
|---|---|
| F1 the tab is held as built: a press is refused while any other capture of the tab is under way | 1, 5 to 10, 13 to 16 |
| F2 the address alone is the key, without the tab | 18, :283, :309 |
| F3 the first check is dropped (no hold while a page is read) | 2, 3, 6 |
| F4 the entry is added only after the lookup | 3 |
| F5 the address is filed before the reading (`mine.awaits = pageAddress(shown)`) | 2 |
| F6 the press's address is filed, not the one that was sent | 14 |
| F7 the address of `readPage`'s own `tabs.get` is filed; F8 the tab's address after the screenshots | 15 (`afterRead`); 15 (both) |
| F9 the "#" part is cut nowhere; F10 only when filing; F11 only at the press | 11, 12; 11, 12; 11 |
| F12 the "#" part is always cut; F13 "#!" is not kept | 13; 13 |
| F14 an unknown address counts as held | 16 |
| F15 the lookup is awaited plainly, so its failure ends the capture | 17 |
| F16 the lookup comes after the reading; F17 the badge is set before the lookup | 4, 18, :215, :263 (each) |
| F18 `finally` always clears the badge (as built); F19 clears it when no reading is left | 1, 4, 6, 7, 8, 18, :215, :263; the same without 6 |
| F20 one capture's ending also drops another's entry that is still being read (a set of tab ids does this) | 6 |
| F21 the entry stays after a failed POST | 8, :333, :346 |
| F22 the keep-alive also runs while the page is read | :205 |

## 6. Commands

Tests only through the wrapper, from the worktree's root; it runs offline. R1171 (5) names the same branch: `wip/fr986-extension-waits` in `the worktree b-a986`, on top of 9c5c06a5 or what stands there then. Ask the coordinator if in doubt. Commit there with your session's own trailers. Do not push: the coordinator joins (R1171, ruling 1).

```sh
T=apps/browser-extension/src
# 1. red, the tests alone: 13 failed, 20 passed
/home/user/bin/aotest <log> pnpm exec vitest run $T/background.capture.test.ts
# 2. green, with the change
/home/user/bin/aotest <log> pnpm exec vitest run $T/background.capture.test.ts $T/keep-alive.test.ts $T/background.errorText.test.ts $T/find.test.ts
/home/user/bin/aotest <log> pnpm -r typecheck
# 3. the faults of section 5, one run of the first file each
# 4. the words (bash; it runs no test): no "<" line may come out, and ">" lines only for the marks "#", "#/" and "#!" [V mine for the text of section 3]
diff <(git show 9c5c06a5:$T/background.ts | grep -o '"[^"]*"' | sort) <(grep -o '"[^"]*"' $T/background.ts | sort)
# 5. in the browser: the extension's own end-to-end tests
/home/user/bin/aotest <log> pnpm e2e -- --extension-only e2e/extension.spec.ts e2e/find.spec.ts
```

6. In the browser, the run that decides risk R1: the experiment's `S-same-late` against the new build. Put the experiment in place as step 5 of `(session folder)/nine/a986/final.sh` does: `git apply` the records' `docs/handoff/briefs/plans-r1163/FR-986-experiment.patch.txt`, then `…/nine/a986/exp-prep/after-the-repair.diff`. Applied, never committed; take both out after the run (`git apply -R`, the second first); `git status --short` must then print nothing. Run `/home/user/bin/aotest <log> env AO_EXPERIMENT_OUT=<your folder> AO_EXPERIMENT_ONLY=S-same-late pnpm e2e -- --extension-only e2e/keepalive-experiment.spec.ts`. Wanted, as on the built branch (`rv2-02…log:88, :144`): the second press, 45 s in, reads "This tab is already being captured.", and the stand-in app finishes one save in all. Two saves mean the worker was not given the tab's address: stop and report.
7. **Required: the change's own purpose in a browser.** `S-same-late` stays on one address and shows only R1. Add one scenario to that file (scratch only), run three times. As `S-same-late`, but before the second opening the first tab (`/p/C0FAKEPOST1/`): (a) loads the fixtures' other page, `/fieldnotes.example/`; (b) goes there by `history.pushState` in the page; (c) sets `location.hash = "#comments"`. Then press, and in (a) and (b) press once more. Wanted: (a) and (b) a second request reaches the stand-in app while the first is held, and the press after it reads "This tab is already being captured."; (c) the sentence at the first press, one save in all. Note the badge after each step: it also answers the open point of R5.

Report: the commits, the red and green logs, the fault table as it came out, the output of step 4, the lines of steps 6 and 7.

## 7. What a person meets; the popup; the app

Against the built branch, all in words the extension has:
1. Page B, another address in the same tab, pressed while only A's answer is awaited. Built: "This tab is already being captured.", nothing sent, for the whole wait. After: B is captured. The popup reads "Capturing… keep this tab in front until it finishes." and then what any capture reads: "Captured: saved to your library.", "Captured: added to the downloaded source.", or B's own failure, for one "This page cannot be captured from here. Open the extension on the page itself and try again." on a page the extension may not read.
2. An address behind "#/" or "#!" that differs from A's: as 1. (A site that holds its pages behind a bare "#name" stays refused for the wait, as built.)
3. **Weaker than the built branch.** A page that changed its own address meanwhile, other than after "#", is not recognised. Example: a list that writes `?page=9` as it scrolls, which the capture's own scrolling can set off. Pressed again during the wait, the same page is sent and saved a second time, and no sentence says so: the popup reads "Capturing… keep this tab in front until it finishes." and "Captured: saved to your library." Built: the sentence, since every press in the tab was refused. Before FR-986: the second save too, once the worker had stopped. There is no clean cure: the extension hears of no navigation without a further permission, and holding the tab's address after the scrolling as well would refuse a page the person had moved to. The coordinator accepts this knowingly, or it goes to the owner (section 8, R2).
4. The "…" of a tab with two captures under way goes when the last has ended. A's answer does not empty it while B is under way. The other way round, "…" stands **on a page that is already saved**: B was answered, A is still awaited. With the popup closed, the "…" going away is the only sign that B is done, and it comes late. And it can **stay with nothing waiting**: if A's ten minutes end unanswered and the browser stops the worker, B's "…" stands until the tab loads a page or a later capture of the tab ends. Built: B could not begin; the same lasting "…" was met on A alone. It is also uneven: a load empties the badge, so without a press on B the tab shows no "…" for A (R5).
5. Six pages of one tab, each waiting for its answer, now fill the browser's six connections to the app. A popup opened then, on this tab too, reads "Loading projects…" (`popup/Popup.tsx:536-537`) and offers no "Capture this page" until an answer comes [R; the missing button was seen by the first reviewer with seven tabs, `…/nine/a986/rv1-03-browser-compare-and-more-faults.log:440`]. Built: that took six tabs (FR-1104 point 2; the owner's open question G2, point 1).

No difference: A's own address pressed again while A is read or awaited, also after a reload or a jump to another place after "#": the sentence, nothing sent. Any press while a page of the tab is being read: the sentence. Two tabs.

Against the state before FR-986: case 1 is what happened there once the worker had been stopped, about 30 seconds after the popup closed. New against it is the time before that stop: there the press on B read "This tab is already being captured."; now B is captured. And in case 4 the "…" went there when B's capture ended; now it waits for A's answer too. A's own page, whatever place in it, is as the owner answered.

The popup needs no change [R]. It keeps nothing of a capture between two openings and asks the worker nothing about captures when it opens (`refresh`, `Popup.tsx:155-184`); its own `busy` lasts one opening (:399-410). Nothing assumes one capture a tab, in `Popup.tsx` or in `Popup.test.tsx`. A popup opened on B shows nothing of A's wait: an empty status line, as on any page.

The app needs no change [R]. A capture is one request with no tab in it (`types.ts:26-34`; `apps/library-service/src/routes/capture.ts:438-500`). Nothing is kept by caller but the link queues (:414), and the one shared count is `browserSaves.pending` (:449, :498). Two captures of one tab are to the app what two tabs are. With the downloader, B's download waits behind A's when both are of one platform (`packages/library/src/capture/link-capture.ts:246, 264, 767`), for one tab as for two. Without it each capture makes a source of its own (`browser-capture.ts:349, 386`). Cleaning takes two pages at a time and lets eight wait (`strip-pool.ts:10, 12`). Pairing is one token for the extension, not for a tab.

## 8. Risks, and what is not established

- **R1. The lookup in a real browser.** If a browser does not give the worker the tab's address at the press, no press is refused once the reading is over. A can then be saved a second time during the wait, as before FR-986 after 30 s, and the owner's sentence is not read. Chromium: the evidence of section 2, and step 6 decides it. Chrome, Edge, Firefox, Windows, Mac: not run.
- **R2. Pages that change their own address** (section 7, point 3). For the coordinator to accept, or to put to the owner: "If you press again meanwhile, you read …" does not hold for them. How many sites do this was not measured.
- **R3. Two small gaps.** A page that moves by itself, without a load, to an awaited address while it is being read is captured again. A page that moves on while it is photographed is sent with its own HTML and a picture of the next page (as built and before; not part of this repair).
- **R4. The six** (section 7, point 5). The owner's question G2 point 1 says "on any other tab"; after this change it can be the same tab. If the owner takes its (a), five at a time, the turn fits between the reading and the POST: the entry holds the page from the end of the reading. G2 point 2 speaks only of the unanswered page itself. It should also cover the "…" left on another page of the tab that is already saved (section 7, point 4). Its (a) would take the entry and the badge away at the ten minutes, in one place, and cures both. Whether to add that to the question is the coordinator's.
- **R5. The browser empties the "…" too.** At a reload, Chromium 159 [R, seen in FR-986's runs: FR-986.md:156, :175]. At any new document, and not at a jump to "#" or a pushState, Firefox 162 and 128 [R: `ext-browser.js:259-263` (:206-210 in 128), `ExtensionActions.sys.mjs:172-176`; `browser_action.json:82` and the type package's `namespaces/action.d.ts:18`: "will automatically reset when the tab navigates"]. So after a load to B the tab shows no "…" while A is awaited (as built), and a refused press does not put it back: that would be the sign at a new moment. **Not established:** whether Chrome and Edge keep the badge over a pushState or a jump to "#" [I: they do]. No Chrome or Edge source or documentation is on this machine. The code does not depend on it. Step 7 (b) and (c) will show it for Chromium.
- **R6. The join.** The extension repairs that follow change the same files (R1170, ruling 5). Keep the change to the lines named.
- **Not established besides:** everything in the repository's own runner (I ran none of it); that the worker's `tabs.get` is treated exactly as the popup's `tabs.query` [I; Find's end-to-end test says so for Chromium]; memory in a browser (Node only); a wait near ten minutes in a browser (FR-986's own open point, 400 s); whether the browser's address for a tab and the page's `location.href` can differ elsewhere than after "#" (if so, a second press is captured again).

## Corrections from the check

A fresh reader checked the first version. Each finding was looked at in the code; all hold.
- **What follows "#" no longer makes another page**, but for "#/" and "#!" (sections 2, 3; cases 11 to 13; F9 to F13). The first version compared letter for letter. A jump to a footnote, or a page that writes the section into its address during the screenshots, would have let the second press through, against the owner's words.
- **The address filed is the one that was sent**, not the tab's address from a later call (section 3; cases 14, 15; F6 to F8). Before, a move between the two calls refused B, of which nothing had been sent, and let A through again. The fallback for a withheld address and its case are gone: nothing can be withheld any more.
- **Two consequences for the "…" are written out** (section 7, point 4), and G2 point 2 should cover the lasting one (R4).
- **A page that changes its own address is named as weaker than the built branch** (section 7, point 3; R2), no longer only as a risk.
- **The browser run of page B is required**, with a jump to "#" added (section 6, step 7).
- Counted anew with these cases: 13 red and 20 passing before the change, 33 after. Two fault rows were short: F2 also fails :309, F21 also fails :333.

## Ruling of the coordinator, 25 December 2026, 17:55 UTC

This counts more than R3. **The awaited address is checked once more after the page was read and before anything is sent.** If another capture of the same tab already awaits the address that the page turned out to have, nothing is sent and the press reads the existing sentence "This tab is already being captured." The capture that waits stays as it is, with its "…". Test first: the tab moves to an awaited page between the press and the end of the reading; one POST, the existing sentence. The same check covers an address the browser withheld at the press, and a mark such as ":~:text=" behind "#/".
