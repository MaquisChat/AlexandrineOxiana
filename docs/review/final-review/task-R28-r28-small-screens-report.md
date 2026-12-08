# r28-small-screens report

(a) FR-847 point 1: packages/ui/src/screens/import/shared.tsx errorText: POLICY_DENIED with a service message omits the screen's lead. Tests in shared.test.ts (with reason, no reason, empty message keeps lead, other code unchanged); seen red, then green. Commit b66f028. ImportWizard.test.tsx "shows a service error in plain words" pinned the lead; its expectation changed (commit follows b66f028 on the branch).
(b) FR-847 point 3: apps/browser-extension/src/background.ts errorText (now exported for the test): POLICY_DENIED with a reason reads "<message> (<reason>)". New src/background.errorText.test.ts (3 tests; polyfill mocked); red then green. Commit 81ec964.

Checks: tsc clean for packages/ui and apps/browser-extension. UI import-folder tests all pass (ProjectReviewQueue 27, ImportWizard 64 (slowest whole file 15s), firstReads 20, ReviewQueue 130, firstReads 19, look 18, lookUp 31, StepReport 25, StepScan 3, StepSource.shell 7, shared 9).
Uncertain: the brief says the other path (line 205) uses brackets; it actually reads "the project's rules do not allow it: <reason>". I used the brackets form the brief's test text asks for, and only for POLICY_DENIED (other codes' reasons are code words such as browser-not-pdf). No e2e test pinned the old text.
