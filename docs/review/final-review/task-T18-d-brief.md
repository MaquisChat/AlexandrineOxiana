# Round 18, batch D — after a project is locked, do a Zotero import's own requests stop? (FR-771)

A CHECK first; a mend only if the check shows the fault.

## The question
After a project is locked, a Zotero Web import or sync for that project sends no more LOOKUPS (FR-769, build 16 batch A; Ruling R650). What was not checked: its OWN requests to Zotero — the items, collections and files it is fetching for that project. Do they stop at the lock, or do they go on until the next attempt to store something is refused? FR-764 ends them at the sync's own stop; whether a project's lock reaches that stop is the question.

Why it matters (the house rule): after a lock nothing about the project is asked of an outside service and nothing identifying about it stays in memory (Rulings R641 to R650 in `/home/user/AlexandrineOxiana/docs/handoff/LEDGER.md`; read the ones on FR-764 and FR-769, and the reports `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-B16-a-report.md` and `task-B16-a-review.md`, which name the code).

## How to work
1. Find the code: the Zotero Web import and the account sync in `packages/library/src` (grep `zotero`), their abort signals, where FR-764's stop and FR-769's lock stop are wired, and the service's lock path in `apps/library-service/src`.
2. Write the test that answers the question, for BOTH the one-off Zotero Web import and the scheduled/account sync if they are separate code: a fake Zotero whose answer is HELD; start the import/sync for a project; lock the project while the answer is held; then assert (a) the held request's signal is aborted at the lock (keep the mock's `request` object and read `request.signal.aborted`), (b) after releasing the held answer NO further request for that project goes to Zotero (count the requests exactly), (c) nothing of that project is stored after the lock, (d) what was stored before the lock stays and the import's record says truthfully where it stopped, with the existing sentence for an import ended by a lock (find it; no new sentence unless none exists — then NEEDS A RULING).
   Also the file downloads (attachments) if they are separate requests: the same four assertions.
3. If the test passes on today's code: the fault does not exist. Keep the test, change no product code, and say so plainly.
4. If it fails: mend with the SAME lock stop that FR-769 uses (one stop, not a second mechanism). Another project's import or sync that runs at the same time must NOT be stopped by this project's lock: test that too (two projects, lock one).
5. An encrypted project and a plain project: the lock path may differ; cover both if it does.

## Not yours
Lookups (done in FR-769), the interface, sentences. If the mend would need a change to the scheduler or the sync's records beyond passing a signal, stop and put it under NEEDS A RULING.
