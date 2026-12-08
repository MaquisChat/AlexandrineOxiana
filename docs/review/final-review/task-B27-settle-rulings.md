# Build 27: rulings on the two short rehearsals that settled cards T1 and T5 (coordinator, 8 December 2026)

Sources: `rehearsal-b27-settle.md` with its check `rehearsal-b27-settle-check.md` (the second rehearsal), and
`rehearsal-b27-settle-2.md` with its check `rehearsal-b27-settle-2-check.md` (the third). Evidence:
`<scratchpad>/rehearsal-b27/S-…` and `S3-…`. Rulings R925 and R926 in the ledger.

## TEXT CHANGES (applied like the ten of `rehearsal-b27.md` section 6; each OLD occurs exactly once in `test-build-26.md`)

**S-1. Card T1 (`b24-1`), step 4.**
OLD: `Under “Speech model” check that a model you have installed is shown (the list starts on “medium” if you have installed it, otherwise on the most accurate model you have installed; a model that is not installed has “(not installed)” after its name). Press “Re-transcribe”.`
NEW: `Look at the list “Speech model”: check that a model you have installed is shown (the list starts on “medium” if you have installed it, otherwise on the most accurate model you have installed; a model that is not installed has “(not installed)” after its name). If you have not installed “medium”, the list may show “medium” for a moment after the screen opens, before it moves to your model: wait until it shows a model you have installed. Then press “Re-transcribe”.`
Evidence: `S-S1-timeline-1.txt` to `-5.txt`, `S-S1-1-after-5s.txt`, `S-S1-timeline-d1.txt` (with “medium” installed the list stays on it).

**S-2. Card T1 (`b24-1`), "You should see", step 4.**
OLD: `and a button “Stop transcribing”. Step 5:`
NEW: `and a button “Stop transcribing”. A small fault seen in the rehearsal (listed, not yet mended): if “Re-transcribe” is pressed in that first moment, while the list still shows a “medium” you have not installed, nothing is transcribed and a red line says “The speech model “medium” is not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.”; the line stays when the list moves to your model. Press “Re-transcribe” again then: the transcription starts and the red line goes. Step 5:`
Evidence: `S-S1c-2-right-after-press.txt`, `S-S1c-3-after-answer.txt`, `S3-S3a-refused.txt`, `S3-S3a-moved.txt`, `S3-S3a-again-at-once.txt` and `-state.txt`, `S3-S3a-again-2s.txt`.

**S-3. Card T5 (`b24-5`), step 3. ALREADY APPLIED** by the coordinator on 8 December (the page's Version 19 and
`test-build-26.md`), because the step was wrong for the build the owner is testing. Nothing to do; only verify
that this text occurs exactly once in the card and in `test-build-27.md`:
`In the app press “Back to library”, then open “Governance and records”, box “Capture methods”.`
and that the old text `In the app open “Governance and records”, box “Capture methods”.` occurs nowhere.
Evidence: `S-S2-03a-where-step3-starts.txt`, `S-S2-03b-back-on-library.txt`, `S-S2-03c-governance.txt`.

None of these three touches a sentence that one of the ten changes of section 6 touches.

## NOT TO BE WRITTEN into any card

- No number of milliseconds or seconds for the list's first moment (the card says "a moment").
- Nothing about what picking another model by hand does to the red line, and nothing about leaving the screen
  and coming back (seen, but the card gives the one simple way out: press again).
- Nothing about a list that never moves, and nothing about a slow computer.
- Card T5 step 2 keeps “Show a pairing code” (the button reads so before a code is shown, and “Show a new code”
  afterwards).

## LIST ENTRIES

None for the documentation agent: FR-862 and its added sentence are already in the list (done by the coordinator).

## WHERE I WAS WRONG (for part 27 of the owner's document)

- Card T5, step 3 told the owner to open “Governance and records” from the screen “Browser extension”, which has
  no such link (only “Back to library”). It was wrong for builds 24 to 26 too. The two steps had each been
  rehearsed, but the sentence that joins them was mine and nobody had walked from one to the other. Corrected at
  once on the checks page and in the file for build 26.
- Card T1, step 4 said the list starts on a model you have installed. For a moment it does not (FR-862). The
  first rehearsals looked a few seconds after the screen opened.

## FAULTS (for part 27)

- FR-862 (new): for a moment after the Transcript screen opens, the “Speech model” list shows “medium” and
  “Re-transcribe” can be pressed before the app knows which models are installed; a press then transcribes
  nothing and leaves a red line; pressing again once the list has moved works. No data is touched. Its mend
  (no new words) is being built in round 28.

## For both agents: what is being built now (round 28; `task-R28-scope.md`)

Full process: a transcript of an encrypted project no longer lies as a plain file while it is made (FR-825
point 4); the search index's log is overwritten, not just cut short, when a text is destroyed (FR-833); a
working folder's overwrite that failed is tried again (FR-837's listed point); two Bulk import points (FR-831's
lock half, FR-856). Lighter process: the “Transcribing recordings” line on the Library screen (FR-852 points 2
and 5); FR-862; four small engine points (FR-838, FR-836, FR-832's list, FR-835); two refusal texts that say a
sentence twice or leave out the reason (FR-847 points 1 and 3). Nothing in the owner's file waits for them.

## Amended after the check of the cards (coordinator, 8 December, ruled with R927)

The checker of the cards found every ordered change applied word for word and four weak points in wording that
was mine or older. All four are taken; the page and `docs/review/test-build-27.md` carry the final text:
- **S-1, final:** after "…the list may show “medium” for a moment after the screen opens," the card adds
  `with no “(not installed)” after any name,` (so that an unmarked “medium” is not read as installed).
  Evidence: `S-S1-timeline-1.txt` (the first moment shows no mark on any entry).
- **Card T1, "You should see", step 4:** `and (unless you pressed too early, see the fault below) no line saying
  “… is not installed on this computer. …”` (the first clause no longer contradicts the fault named after it).
- **Card T4 (`b24-4`), step 1:** `Do this during the card before: right after its step 6 and before its step 7,
  stay on the Governance screen and look at the newest entry under “Destruction certificates”.` (the older
  wording "Right after step 6 of the card before" could not be followed by someone who had walked T3 to its
  end, because T3's steps 7 and 8 leave that screen; the rehearsal read the certificate right after step 6:
  `A-C1-10f-after-destroy-card.txt`).
- **The header paragraph of the one file** names the changed steps one by one and no longer calls them "small".
