# Coordinator's rulings on the FR-1151 plan (26 December 2026, 07:45 UTC)
1. Missing lock file after a gap: lost. Library turns read-only.
2. (C4) A drive that does not answer refuses that one step only; it counts as loss only after two minutes of failures, as today. 30 s limit for the whole check; 20 tries one second apart stay.
3. (C10 c) A project's lock may wait for the check of a change in progress, with one limit for the whole check.
4. (C10 a) The gap inside a close stays open: accepted, named in the paper and in the list as its own entry.
5. C1, C2, C3, C5, C6, C7, C8, C9, C11, C14 are taken into build 1. No new word: the two sentences wait for the owner.

## Second set, after the second reader (26 December 2026)
6. Build 1 starts on a line that holds FR-1142, FR-946 and FR-1066 (the joined line). C16 to C23 are part of build 1; C24, C25, C27 are followed.
7. C20: an opening that gets no answer gives the handle up. C21: an unlock refused for lack of an answer locks the project again.
8. A short silence pauses a running import, to be resumed by hand: accepted. Find is woken again when the lock is good.
9. No new word. The sentences for a silent drive wait for the owner's next batch of words.
