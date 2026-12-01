# Round 20, batch C — three notes the interface owes: a new library in a cloud-synced folder, and rules that cannot be read or met (FR-707, FR-672, FR-673)

Three small items from the final review's list, each ruled "worth fixing if cheap" and never built. They are rough edges: **a rough edge is a small fix.** For each item, in this order:
1. **Does it still hold?** Later rounds may have closed it. Prove it with a test that fails. If it no longer holds, keep the test as a guard, change no product code, and say so.
2. The smallest change that mends it; one commit per item.
3. Sentences: where an existing sentence says it, that sentence is used, from ONE shared place (a sentence shown by service and screen lives once). Where none exists, write one in the owner's plain style (look at its neighbours), keep it in one shared place, and report it word for word under NEEDS A RULING: the coordinator may change the words, so nothing else may depend on them.

Read each entry in `/home/user/AlexandrineOxiana/docs/review/final-review/final-review-list.md` (grep `FR-<number>`), and the ruling each names in `/home/user/AlexandrineOxiana/docs/handoff/LEDGER.md`.

## The items
**FR-707 — "Choose a library" does not warn when the folder chosen for a NEW library is in a cloud-synced place** (iCloud Drive, Dropbox, OneDrive …), though the Move library screen warns of the same (Ruling R448; FR-A23 made the SUGGESTED folder avoid such places; a typed or picked folder is not checked). Find Move library's check and its warning (where the detection lives, what it recognises, the exact words, and how strong it is: a note, a confirmation, a refusal). "Choose a library" then gives the SAME warning, by the same detection and the same words, with the same strength, for a typed and for a picked folder, before the library is made. Also find out and report (build only if it is the same mechanism and the same words): what happens today when an EXISTING library is opened from such a place. Accessibility as the house rules say (the warning is announced; focus is not stolen; the action that goes on has an accessible name). Tests in the screen's test file with MSW, and the service's route test if the route changes.

**FR-672 — rules that can be read but that this project cannot meet show no note on the Governance screen.** The named case: an empty rules file in a project that is not encrypted; the defaults require encryption, so every change is refused, and each refusal says why — but the Governance screen itself says nothing. Read Ruling R397 (g) and how FR-A18 built the note for rules that cannot be READ. The Governance screen then says once, in the place FR-A18's note uses, that this project cannot meet its own rules, with the reason the refusals already give and what the person can do. Find the other cases of "readable but unmeetable" the engine can tell (list them); the note covers each the engine can name, and says nothing where it cannot.

**FR-673 — the review queue, the Zotero sync's settings and the browser extension fall back to strict rules without saying so** when a project's rules cannot be read (FR-A18 covered Governance, Capture and the import wizard). Each of the three then says what FR-A18's places say, with the same words from the same shared place. For the browser extension, find what it receives from the service today and whether the note can be said with what it already gets; if the extension would need a new field from the service, say so and build it only if it is one field on an answer it already reads.

## Tests
Each in the test file of the screen it changes (and the extension's own tests), each seen failing first; the exact sentences asserted from the shared place; a project whose rules ARE readable and meetable shows no note (the guard against a note that is always there). Run the existing tests of every screen you touch.

## Not yours
The engine's policy decisions themselves (what is refused does not change: only what is SAID changes), the Move library screen's own behaviour, the library-wide notice another agent is designing (do not add a banner shared by every screen; your notes live on their own screens).
