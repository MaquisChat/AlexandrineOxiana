# Round 18, batch E — a destruction certificate a person can read (FR-770)

## What this is
When a project's data is destroyed, the app writes a DESTRUCTION CERTIFICATE: evidence an ethics board may read (SPEC 6.3 (5), `/home/user/AlexandrineOxiana/docs/handoff/SPEC.md`). Its line on backups is a raw code — `"status": "pending" | "unknown-pending" | "none"` (and later `"deleted"`, `"no-longer-present"`: `BackupsStepStatus` in `packages/library/src/retention.ts` ≈ line 212) — frozen at the moment of destruction; what became of the backups later appears only as amendments, again as raw codes. The Governance screen already says these states in sentences (FR-751, build 16: `packages/shared/src/api/destruction.ts` ≈ line 88 holds them). The certificate itself does not.

Code to read first: `packages/library/src/destruction-record.ts`, `packages/library/src/retention.ts`, `packages/library/src/repo/destroy.ts`, `packages/shared/src/api/destruction.ts`, `apps/library-service/src/routes/governance.ts`, `packages/ui/src/api/governance.ts`, `packages/ui/src/screens/GovernanceSettings.tsx`, and the command line (`apps/cli/src`, grep `certificate`). Find out and write down: where a certificate is stored, how it is verified (a hash over which bytes? a chain?), every place a person can SEE one, and every way a person can TAKE one out of the app (save, export, copy, the command line).

## The coordinator's ruling for this item (R704)
1. **The certificate file does not change.** No existing certificate or amendment is rewritten; the stored format of new ones is not changed in this item; every existing certificate verifies exactly as before (prove it with a test over a certificate made by today's code, kept as a literal fixture in the test).
2. **The codes stay** in the file: they are what is verified.
3. **The reading is made where a person reads.** Wherever the app SHOWS a certificate, and wherever it hands one OUT for a person to read, the backup line and every amendment are said in the sentences of `packages/shared/src/api/destruction.ts` (one definition; do not write a second copy of any sentence), each with its date, in the order they happened: first how the backups stood at the destruction, then each later change. This holds for certificates made by older builds too, because the reading is made from the codes at the time of reading.
4. **If the app hands a certificate out as a file** (an export, a save, the command line printing or writing it): beside the verifiable file it also gives the same reading as plain text — the sentences of rule 3 with their dates, what was destroyed and when in the words the Governance screen already uses, and the SHA-256 of the certificate file it is a reading of, so that a reader can tie the reading to the file that is verified. The plain-text reading is not evidence by itself and says so in one sentence.
5. **If today there is NO way to take a certificate out of the app**, do not invent one in this item. Build rule 3 on the screen, and put under NEEDS A RULING what exists, what an ethics board would be handed today, and your recommendation for the smallest honest way out.
6. A code the reader does not know (a certificate from a NEWER build) is shown as the code itself with the existing "not recognised by this version" wording if one exists for this screen; never dropped, never guessed.

## Tests
- The fixture certificate of rule 1 verifies before and after your change (same bytes, same result).
- For each status code and each amendment code: the screen (and the hand-out, if any) shows the sentence from the shared definition and the date; a certificate with two amendments shows them in order.
- An unknown code is shown as itself.
- Outside text (a project's name, a researcher's name) is shown with `UserText`; nothing identifying is logged.
- A locked project / a destroyed project: whatever the screen shows today about certificates in these states is unchanged.

## Report, in addition to the common list
The facts you found (storage, verification, where seen, how taken out), each with file:line; every sentence shown, word for word, and which existing definition it comes from; anything new you had to word (NEEDS A RULING if it is more than a label).

## Not yours
The destruction itself, retention, backups, the meaning of any code.
