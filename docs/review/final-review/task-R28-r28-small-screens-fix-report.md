# r28-small-screens: fix report

Worktree fr-837, branch r28-small-screens. Three ruled points (F1, F2, F3), all tests only. No product code changed. One commit holds all three.

Logs are in /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/.

## F1
Test "an answer that is not a refusal reads its message alone, even with a reason" in apps/browser-extension/src/background.errorText.test.ts. An ApiError UNAVAILABLE 503 with reason "extension-pairings" reads the message alone.
Seen failing under m4 (the POLICY_DENIED guard dropped in background.ts errorText): AssertionError, log r28-small-screens-fix-1.log. Mutation undone with git checkout, test passes.

## F2
Test "a refusal whose reason is only spaces reads without brackets", same file. Reason of two spaces gives the message alone.
Seen failing under m5 (`e.reason?.trim()` changed to `e.reason !== undefined`): AssertionError, log r28-small-screens-fix-2.log. Undone, passes.

## F3
Added to the existing case "a reason that is a code word is never shown; one that is a sentence for people is" in packages/ui/src/screens/import/shared.test.ts: a POLICY_DENIED with message of two spaces and a reason reads the lead and the reason.
Seen failing under m7 (`err.message` used instead of `messageOf(err)` in shared.tsx errorText): AssertionError, log r28-small-screens-fix-3.log. That mutation also made the older blank-LIBRARY_OFFLINE case fail, as it should. Undone, passes.

## Stopped
Nothing.

## Checks
Type check, both clean (exit 0): r28-small-screens-fix-tsc-1.log (apps/browser-extension), r28-small-screens-fix-tsc-2.log (packages/ui).
No other test file imports a changed product file, since no product file changed.

| File | Result | Duration | Slowest test |
|---|---|---|---|
| apps/browser-extension/src/background.errorText.test.ts | 5/5 (log fix-4, verbose fix-6) | 782 ms | 3 ms (a refusal with a reason: the service's sentence, then the reason in brackets) |
| packages/ui/src/screens/import/shared.test.ts | 9/9 (log fix-5, verbose fix-7) | 1.09 s | 4 ms (a full disk is shown in the service's own words, with no lead and nothing after) |

No test timed out.

## Worktree
git status --short is empty after the commit.
