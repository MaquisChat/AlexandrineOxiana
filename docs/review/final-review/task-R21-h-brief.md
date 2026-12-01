# Round 21, batch H — tests that are missing or uncertain, and three small technical edges (FR-631, FR-688, FR-712, FR-713, FR-747, FR-725 leftover, FR-740 leftover)

Read each entry in the list (grep the number). A test you add is PROVED: break the code it guards, see it fail, restore (`git checkout -- <file>`), and say so in your report.

## The items
**FR-631 — the field-evidence dialog: the `pressed` check and the key-up prevention have no test; a key-up lost to a window blur swallows one honest Enter afterwards.** Find the dialog (`packages/ui`, the field check's evidence popover). First the missing tests for what exists. Then the fault: a blur of the window clears `pressed`, so the next honest Enter works. Test: key-down, window blur, then a fresh Enter is honoured; without the blur everything as before.

**FR-688 — the worker client's check just before publishing a job's output** (`worker-client.ts` about :559) has no test that fails without it; the doc comments around `publish` / `outputInWork` are out of order. The test: a link planted during the job is refused (find the seam the neighbouring tests use). Put the comments in order; no behaviour changes.

**FR-712 — the desktop scenario's process-environment check can catch a process in the act of ending.** `apps/desktop/e2e/lifetime.ts` `processEnvProblems`, about :147–150: "its environment cannot be read" for a process that is gone or a zombie a moment later. It looks again once, a moment later (an injected wait, no real sleep in the test), before it reports; a process still there and still unreadable IS reported. A test with injected readers for each case.

**FR-713 — `apps/browser-extension/src/find.test.ts` about :625, "a tab whose file stops arriving: the wait for a piece ends…", ran past the 5-second limit once on GitHub.** It moves 3 MB through base64 in pieces. Time it alone here, three times, and say the numbers. Then give it a smaller file IF the test's point survives (more than one piece, the stop in the middle); otherwise its own limit. Do not weaken what it asserts.

**FR-747 — the reader's screen test "the library closed or another one opened ends the reader at once"** (`packages/ui/src/screens/Reader.test.tsx`) failed once under load: a canvas was still in the page when the test looked. First read the product: does the reader remove its canvases in the same step in which it shows "Library closed", or a moment later? If in the same step: the test waits for the true state (no canvas in the page) and asserts it exactly. If a moment later: say so with file:line, make the product remove them in that step if that is a few lines, and test that.

**FR-725 (what is still open) — joining the lines of a Chinese or Japanese quote in the reader.** Three cases: a note mark after a closing bracket or quote with no sentence end before it, and note marks in full-width digits, are joined to a number that starts the next line; a full-width space between a hyphen and the line break stops the hyphen's join. Find the line-join and its test file (the known-gaps round built points 1–3, R507, R512: read how). Mend each case with its test; every existing case of that test file untouched and passing. If one case cannot be told from an honest number by the rule's means, leave it and say exactly why.

**FR-740 (what is still open) — the web capture's HTML-strip worker** (`packages/library/src/capture/browser-capture.ts`) gives its worker memory limits that a process-wide `--max-old-space-size` overrides, as the citation sandbox's did. Do what was ruled for the sandbox (R501, R506: find its notes and its test): accept the service's ceiling (the app starts its service with 512 MB), correct the comments so they say what is true, and add a test under the app's own setting that a strip that grows without end ends ONLY its worker, and that the capture then fails with its existing sentence.

## Not yours
The suite's clock (FR-710: it is run after the join, by another agent), the reader's rendering beyond the line-join, the extension's product code beyond what FR-713 needs, anything under `.github/`.
