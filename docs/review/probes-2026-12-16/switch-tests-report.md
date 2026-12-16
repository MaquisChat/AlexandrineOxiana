# Two-library tests for the Governance read and save: report (`switch-tests`)

Written 16 December 2026. Tests only; no product code was changed.

## 1. Result in short

- **Both properties the handover asks about fail on the unchanged code (`e8beedbf`), as the map predicted.** A decision prepared for the first library approves the other library's project after an unseen switch, and the other library's status is given out for a read that was made for the first.
- The file `apps/library-service/src/picture-comment-approval.test.ts` gained the fixture `twoLibraries` and 12 new tests (seven test blocks; three of them run for several cases). On the unchanged code **2 pass and 10 fail**, which is exactly what the brief expected: Test 0 and the documented-limit run pass; every other new test is red. The 12 older tests still pass.
- No prediction of the map's section 4 was contradicted by anything I ran. One row (the copy with the same library ID) was not run; it is not in my brief.
- The fixture sketch of the map ran on the first attempt. **One change was needed:** a wait for the service's background work after each opening. Without it the "audit log bytes unchanged" assertion would have been a matter of timing once refusals exist (section 6).
- **The brief was corrected after it was handed out** (an intent that names no library is now to answer 409 `CONFLICT`, not 400 `VALIDATION`). I saw the correction only when I read the brief again before writing this report, after the commit. The correction assigns the change of that last assertion to the step that builds the service change, so I left my commit as it is. Section 3 lists the six lines concerned and what I checked for the corrected text.
- Commit: `135ddd940bd6d344a6ca48cf7124cc121d13b13d` on `wip/library-switch-check` in the checkout `the probe checkout`. Not pushed. The branch is red on purpose.

## 2. What was done

- Read the common rules, the brief, the map (whole) and the code the brief names.
- Ran the baseline before any edit (12 passed).
- Added to the one permitted file, after the last existing test: the constant `second`, the type `Rules`, the helpers `noDecisionText` and `twoLibraries`, and the tests listed in section 4. The first import line gained `cp`. No existing test, constant or helper was edited or removed (`git diff e8beedbf 135ddd94 --stat`: 1 file, 192 insertions, 1 deletion; the deletion is the old import line).
- One commit, file added by name, subject `test(service): show a rules decision reaching another library after an unseen switch`, ending with the two trailer lines the common rules give.
- The committed file has sha256 `786cebe5a7b1fbdfd6c592f9e35033cc5c7053bfef9936e80a325a3ce692f8a6`. Runs 20 and 21 below were made on exactly these bytes. After my last probe the working tree is clean and the file has this hash again.
- No helper or seam was missing. The fixture uses only what exists: the routes `POST /libraries`, `POST /libraries/close`, `POST /libraries/open`, `POST /projects/:id/unlock`; `svc.state.requireSession()`, `requireWritable()`, `idle()`; the repository's `setGovernance`, `getGovernance`, `hasPictureCommentApproval`, `integrityWarnings`; and `AnchorStore` (already imported by the file).

## 3. The correction to the brief, and this commit

The brief I started from said: an intent (`enable` or `carry`) without `libraryId` answers 400 `VALIDATION`. I wrote that as the last assertion of the "without naming a library" runs. When I read the brief again before writing this report, it had gained a section "Correction by the coordinator": that answer is now **409 `CONFLICT`**, and "that last assertion is corrected in the step that builds the service change. The safety assertions, which come first, are unaffected." I did as that says: the commit is unchanged.

**Lines of the committed file that still carry the earlier text** (for the step that corrects them):

| Test | Lines | Committed | Corrected contract |
|---|---|---|---|
| Test 1 (enable) | 307-308 | `toBe(named ? 409 : 400)` and `named ? "LIBRARY_CLOSED" : "VALIDATION"` | `toBe(409)` and `named ? "LIBRARY_CLOSED" : "CONFLICT"` |
| Test 2 (carry) | 329-330 | the same two lines | the same change |
| Encrypted pair, after the unlock | 412-413 | `toBe(400)` and `"VALIDATION"` | `toBe(409)` and `"CONFLICT"` |

**What I ran for the corrected text** (throw-away copies of the file, never committed; section 10):

| Run | What | Result |
|---|---|---|
| `switch-tests-25-probe-corrected-last-assertion` | The committed file with exactly those six lines changed, on the unchanged service | 9 failed, 15 passed |
| `switch-tests-26-probe-corrected-contract` | The same, with the corrected contract emulated in front of the unchanged routes | 24 passed |
| `switch-tests-27-probe-corrected-enable-only` | Emulation with the missing-library refusal for `enable` only | 1 failed (Test 2, other library approved, without naming a library, at the other library's rules), 23 passed |
| `switch-tests-28-probe-corrected-mismatch-only` | Emulation with no missing-library refusal at all | 3 failed (Test 1 without naming a library; Test 2 approved without naming a library; the encrypted pair), 21 passed |
| `switch-tests-29-probe-corrected-order` | Emulation with the missing-library refusal ahead of the lock check | 1 failed (the encrypted pair: `expected 409 to be 423`), 23 passed |

Two things follow that the coordinator should know:

1. **With the corrected last assertion, one more run passes on the unchanged code:** `does not carry approval into another library whose own rules are raw (without naming a library)`. The unchanged service already answers a carry into rules that hold no approval with 409 `CONFLICT` (map 4.2), and nothing is written. That run is then green before and after the change and **cannot tell the new refusal from the existing one**: both are 409 `CONFLICT`. The map names this kind of assertion in 5.6 ("pass for the wrong reason") and offers a machine word on the refusal in 6.3 (`library-not-named`). Run 27 shows the neighbouring run (other library approved) still catches a guard that forgets `carry`.
2. **The encrypted pair fixes the order of two checks:** a locked project answers 423 `PROJECT_LOCKED` before the missing-library refusal. That holds when the new refusal sits after the lock check at `apps/library-service/src/routes/governance.ts:227`, beside the session guard at line 228, where the map's 6.2 puts it. Placed before line 227, the test's locked phase fails at line 399 (run 29).

## 4. The new tests on the unchanged code

From `switch-tests-20-red-final` (the committed bytes): **24 tests, 10 failed, 14 passed, none skipped.** Line numbers are those of the committed file. "Other library" is the map's B; "first library" is A.

| Test | Name | On the unchanged code | First failing assertion and its message | Duration |
|---|---|---|---|---|
| 0 | `approves a project copied into another library when the decision is made there` | **passed** | none | 264 ms |
| 1 | `does not approve another library's project when the library changed before an enable arrived (without naming a library)` | failed | Line 304, the other library's `hasPictureCommentApproval(id)` is to be false: `expected true to be false` | 263 ms |
| 1 | `... (naming the first library)` | failed | Line 304, the same assertion and message | 244 ms |
| 2 | `does not carry approval into another library whose own rules are approved (without naming a library)` | failed | Line 323, the other library's rules are to be `{ yaml: on, sha256 }`: `expected { …(3) } to match object { …(2) }`. The received rules carry the added line `# Edited rules` and another hash. | 325 ms |
| 2 | `... approved (naming the first library)` | failed | Line 323, the same assertion and message | 285 ms |
| 2 | `... raw (without naming a library)` | failed, at the last step only | All safety assertions passed. Line 329, the status: `expected 409 to be 400` | 360 ms |
| 2 | `... raw (naming the first library)` | failed, at the last step only | All safety assertions and the status 409 passed. Line 330, the code: `expected 'CONFLICT' to be 'LIBRARY_CLOSED'` | 387 ms |
| 3 | `does not turn approval off in another library when the library changed before the save arrived` | failed | Line 340, the other library's rules are to be `{ yaml: on, sha256 }`: `expected { …(3) } to match object { …(2) }`. The received rules have lost the consent line and have another hash. | 293 ms |
| 3, second run | `keeps accepting an ordinary save that names no library (documented limit for older screens)` | **passed** | none | 345 ms |
| 4 | `says which library a status belongs to when the library changed before the read (first raw, other approved)` | failed | Line 376, the answer to the read that names the first library must not contain the status: `expected '{"yaml":"identifiability: { containsI…' not to contain 'pictureCommentsApproved'` | 316 ms |
| 4 | `... (first approved, other raw)` | failed | Line 376, the same assertion and message | 319 ms |
| Encrypted pair | `does not approve another library's encrypted project when the library changed before an enable arrived, locked or unlocked there` | failed | The locked phase passed (lines 394-400: nothing changed, 423 `PROJECT_LOCKED`). Line 409, after the unlock, the other library's `hasPictureCommentApproval(id)` is to be false: `expected true to be false` | 1240 ms |

- **Time.** No new test took more than 30 seconds. In no run did a new test take longer than 1.7 seconds (the longest: the encrypted pair, 1697 ms, in run 26). In run 20 the whole file took 9.8 seconds of test time and 14 seconds in all. The 60-second limit was not touched.
- **Failing for the right reason.** In the eight runs that show the gap, the first failure is a safety assertion about the other library (its approval, its rules) or about the answer's content, not a missing field or a status. The two "raw" runs of Test 2 show no gap: the unchanged service refuses there and writes nothing; they are red only because the brief asks for an exact status and code at the end.
- **No test failed for a reason other than the one designed**, and none failed only when the machine was busy. Runs 02, 06, 18 and 20 show the same ten failures at the same assertions.
- `it.fails`, `it.todo` and `it.skip` are not used. The red tests are plainly red.

## 5. The map's predictions (section 4)

"Test" means a committed test in run 20. "Probe" means a throw-away probe in run `switch-tests-07-probe-v2`, made with the same fixture helper as the committed one; it printed statuses, codes, booleans and event names only (section 10).

| Prediction | Confirmed? | Evidence |
|---|---|---|
| **4.1 Enable: accepted.** 200, `pictureCommentsApproved: true`; the other library becomes approved; the first library's reason and approver are written to the other library's audit log; the first library stays off. | **Confirmed** | Test 1, both runs, fails at line 304 (the other library is approved). Probe: 200, answer approved; the other library's rules are on and approved; its log gained exactly one event (`store`, `op: project.governance`) which holds the first library's reason and approver in the clear; its anchor pins that event at the head of the log. The first library: rules off, not approved, no pin, no trace of the reason in its log. Naming the first library made no difference (the extra field is ignored). |
| 4.1, last sentence: another hash in the other library refuses with 409 `CONFLICT`; rules that already ask for picture comments refuse. | Confirmed | Probe: 409 `CONFLICT` in both cases. |
| **4.2 Carry, other library approved: accepted.** Its rules are replaced by the edit made for the first library; it stays approved. | **Confirmed** | Test 2 "approved", both runs, fails at line 323 (rules replaced). Probe: 200, answer approved, rules revised, pin at the head; the first library unchanged. |
| **4.2 Carry, other library not approved: 409 `CONFLICT`, nothing written.** A carry cannot create approval. | **Confirmed** for rules that are on and unapproved ("raw") | Test 2 "raw", both runs: rules, approval (false) and audit log bytes of the other library unchanged, the first library unchanged; the answer is 409 `CONFLICT`. Probe: the same. A carry into a library whose rules are off was not run. |
| **4.3 Switch-off: accepted.** 200, `pictureCommentsApproved: false`; the other library's rules are rewritten and its approval cleared; the first library stays approved. | **Confirmed** | Test 3 fails at line 340 (rules rewritten). The documented-limit run passes while asserting 200, approval false in the answer, the other library off and unapproved, the first library on and approved. Probe: the other library's pin is cleared; a later read on the first library still says approved. |
| 4.3, last sentence: every ordinary save has this exposure. | Not run beyond the switch-off save | |
| **4.4 Read: answered with the other library's status;** nothing in the answer names the library. | **Confirmed** | Test 4, both runs, fails at line 376. Probe: the read answers 200 with the other library's status whether or not it names the first library; hash, rules text and `ETag` equal those of the first library's answer; no `libraryId`; the two libraries' answers differ only in `pictureCommentsApproved`. |
| 4.5 Encrypted, not unlocked in the other library: explicit edit 423 `PROJECT_LOCKED`; ordinary save 423; read 200 with approval off. | Confirmed | The explicit edit: the encrypted test's locked phase (passes). Ordinary save and read: probe only, also for a project that was approved in the other library before the switch locked it. |
| 4.5 Encrypted, unlocked in the other library after the switch: as 4.1 to 4.4; same key and passphrase. | Confirmed for 4.1; 4.2 to 4.4 not run for an encrypted pair | The encrypted test fails at line 409 (approved after the unlock). Probe: the same passphrase unlocks the copy (200); the enable answers 200; the log entry holds `reasonGiven` and `reasonMac`, not the reason text. |
| 4.5 Other library read-only: saves 409 `READ_ONLY`; read answered. | Confirmed, probe only | Explicit and ordinary save: 409 `READ_ONLY`. Read: 200 with the other library's status. |
| 4.5 No project with that ID: 404. | Confirmed, probe only | Explicit save, ordinary save and read: 404 `NOT_FOUND`. |
| 4.5 Another hash: saves 409 `CONFLICT`; read answered with the other library's rules and status. | Confirmed, probe only | |
| 4.5 Copy with the same library ID: shared anchor entry. | **Not run** | Not in my brief (the map's second "Optional" test). |
| 4.0 How the scenario can arise (restore and move paths). | Not run | Statements about code paths outside this file. One part was observed: a project folder copied on disk, with its anchor entry copied to the other library's key, opens read-write with no integrity warning. The fixture asserts this at every opening. The opposite case (no anchor entry copied) was not run. |
| 5.5 "Base" lines: Test 0 passes; Test 1 fails in both runs at the second assertion; Test 2 fails for "approved"; Test 3 fails; Test 4 fails in both runs. | Confirmed | Section 4 above. |
| 5.5 "Base" for Test 2 "raw": passes. | The service behaves as predicted (409 `CONFLICT`, nothing written). | With the map's own last assertion ("the status is not 200") the run would pass. With the exact status and code the brief asks for it is red at the last step (section 4); with the corrected code it passes without naming a library (section 3). |
| 5.7 "Whether the new tests fit was not measured." | Measured | At most 1.7 seconds each. |

## 6. The fixture: what I changed in the sketch (map 5.4), and why

The sketch's meaning is kept: two libraries with different IDs, the same project ID, byte-identical rules, a different invented reason and approver for the second library, the first library open on return.

| Change | Needed? | Why |
|---|---|---|
| `open()` waits with `await svc.state.idle()` after the opening answers (line 262, with a comment). | **Yes** | Every read-write opening starts the due daily backup of each unlocked project in the background (`apps/library-service/src/state.ts:1391-1394`). The backup writes two events to the project's audit log (`packages/library/src/export/backup.ts:1302` and `:1406`). With the sketch as written the fixture closed each library before that backup had finished, so it ran at the test's own switch: measured in `switch-tests-23-probe-race-v1`, the other library's log grew by two events between 13 and 48 ms **after** the switch had answered (three samples). A test that reads the log right after the switch and compares it after the request would then pass or fail by timing as soon as the request is refused. With the wait the log is complete before the fixture returns and stays still (`switch-tests-24-probe-race-final`: no change in 800 ms, three samples). On the unchanged code the wait changes no outcome: runs 02 (without it) and 20 (with it) show the same ten failures. |
| `open()` also asserts which library it opened: `libraryId` is added to the matcher on the opening's answer (line 260). | No; a soundness check | A test then cannot run against the wrong library unnoticed. |
| `open()` asserts `integrityWarnings` is empty (line 264). | No; a soundness check | The map's step 5 says the copy "is expected to be a clean twin" once the anchor entry is copied. This checks it at every opening instead of assuming it. It held in every run. |
| Third parameter `encrypted = false`, handed to the file's existing `project(encrypted)`; one more sentence in the doc comment. | For the encrypted pair | The brief's item 3. No existing helper had to change. |
| `cp` added to the first import line. | Yes | As the sketch says. This is the only existing line that changed. |

Everything else of the sketch (the `second` constant, the `Rules` type, the folder copy, the anchor entry written to `audit-anchors.json`, `bring`, the returned fields) is as written and worked unchanged, including under the strict type check.

Added beside the sketch: **`noDecisionText(text)`** (lines 228-233). The file's `noPrivateText` looks for the first library's reason and approver only; this helper also looks for the second library's, so that "no private reason or approver text in the answer" covers both decisions.

For the encrypted pair one more wait was needed in the test itself (line 405): the unlock is audited (`packages/library/src/repo/projects.ts:319`) and starts that project's backup (`apps/library-service/src/state.ts:2898-2900`), so the log is read again only after `svc.state.idle()`. The stillness probe in run 07 saw the log grow by two events during that wait and stay still afterwards.

## 7. Readings I made where the brief and the map differ

The brief asks for the tests "exactly as designed" in 5.5 and also for "the safety property first and the status and code last". Where the two did not agree I followed the brief's rule and kept the map's order among the safety assertions:

- **Order.** In the map's Tests 2 and 3 the status stands before the checks on the first library, and Test 4 starts with the refusal. In the committed tests the status and the code are the last two assertions everywhere. Test 4's order is: neither answer holds reason or approver text; the refused answer holds no status; the other library's approval, rules and audit log bytes are unchanged; the read without a named library answers 200 and names its library; the refused read's status and code.
- **The map's "status is not 200"** became the exact status and code, as the brief's fixed points say.
- **Audit log bytes** are compared in Tests 2, 3 and 4 and in the encrypted pair too (the map has this for Test 1 only); the brief's item 4 lists them for every refusal.
- **Test 2's name** got a second `(%s)`, so its four runs have four different names.
- **The encrypted pair** is one run, in the form "without naming a library". Before the unlock it asserts that nothing changed and then 423 `PROJECT_LOCKED`; after the unlock it asserts Test 1's safety property and then the refusal (written as 400 `VALIDATION`; see section 3). The first library stays locked in this test; it is not reopened.
- **The documented-limit run** also asserts where the save landed (the other library is off and unapproved, the first is still on and approved), so that the limit is written down and not only the status 200.

## 8. What surprised me

1. **Background backups write to the audit log shortly after an opening has answered**, and again after an unlock. This is what made the sketch's fixture a matter of timing (section 6). Any later test that compares audit log bytes around a library switch needs the same wait.
2. **The first library's reason and approver are stored in the clear in the other library's log** after the accepted enable (not encrypted project), while the first library's own log has no trace of the decision. The answer itself holds neither text, so the reason check on the answer passes even on the unchanged code; the fault shows at the next assertion (the other library is approved).
3. **The two libraries' read answers are identical in every field except `pictureCommentsApproved`,** including the `ETag`. A client has nothing to tell them apart by.
4. **Before the unlock the encrypted copy fails closed in all three directions** (explicit edit 423, ordinary save 423, read 200 with approval off). The read and the ordinary save do so also when the copy itself had been approved before the switch. After the unlock, with the same passphrase, the enable is accepted like any other.
5. **The two "raw" carry runs are red only at the last step.** The map's design had them green on the unchanged code; the exact final status and code turned them red, and the correction turns one of them green again (section 3).
6. The sketch otherwise ran and type-checked on the first attempt.
7. The brief changed while I was working (section 3).

## 9. Checks run

All through the helper, one at a time, in the foreground. Logs are in `session logs: <name>.log`. No run skipped a test. No run ended with exit code 75 or 124. The test command was always `pnpm exec vitest run apps/library-service/src/picture-comment-approval.test.ts`; the type check was `pnpm --filter @ao/library-service typecheck`.

**The three checks the brief names:**

| Check | Log name | What was run | Printed |
|---|---|---|---|
| Baseline, before any edit | `switch-tests-01-baseline` | the unchanged file | 12 passed (12); exit 0 |
| Red | `switch-tests-20-red-final` | **the committed bytes** | 10 failed, 14 passed (24); exit 1 |
| | `switch-tests-02-red` | the first written version | 10 failed, 14 passed (24); exit 1 |
| Types | `switch-tests-21-types-final` | **the committed bytes** | `tsc -p tsconfig.json` printed nothing; exit 0 |
| | `switch-tests-03-types` | the first written version | exit 0 |

**Every other run** (versions: v1 is the first written version; v2 adds the waits; v3 adds the other-library checks to Test 4; the committed file adds one comment to v3):

| Log name | What was run | Printed |
|---|---|---|
| `switch-tests-04-probe-facts` | v1 plus the facts probe (16 probe tests) | 10 failed, 30 passed (40); the ten are the designed failures |
| `switch-tests-05-probe-contract-v1` | v1 with the contract emulated | 24 passed |
| `switch-tests-06-red-v2` | v2 | 10 failed, 14 passed |
| `switch-tests-07-probe-v2` | v2 plus facts and stillness probes, contract emulated | 42 passed |
| `switch-tests-08-probe-contract` | v2 with the contract emulated | 24 passed |
| `switch-tests-09-probe-order` | emulation, missing-library refusal ahead of the lock | 1 failed (encrypted pair: `expected 400 to be 423`), 23 passed |
| `switch-tests-10-fault-intent-only` | planted fault: only a save with an intent is checked against the named library | 1 failed (Test 3, at the other library's rules), 23 passed |
| `switch-tests-11-fault-enable-only` | planted fault: only `enable` must name a library | 2 failed (Test 2 approved and Test 2 raw, both without naming a library), 22 passed |
| `switch-tests-12-fault-refuse-after-write` | planted fault: a mismatching save is written, then refused | 3 failed (Test 1 naming the first library, at the approval; Test 2 approved naming the first library, at the rules; Test 3, at the rules), 21 passed |
| `switch-tests-13-fault-read-leaks` | planted fault: the refused read still carries the status | 2 failed (Test 4, both runs, at line 376), 22 passed |
| `switch-tests-14-fault-no-echo` | planted fault: no answer carries `libraryId` | 2 failed (Test 4, both runs, at the read without a named library), 22 passed |
| `switch-tests-15-fault-mismatch-only` | planted fault: no missing-library refusal | 4 failed (Test 1 and both Test 2 runs without naming a library; the encrypted pair), 20 passed |
| `switch-tests-16-probe-contract-v3` | v3 with the contract emulated | 24 passed |
| `switch-tests-17-fault-no-echo-v3` | v3, the no-echo fault | 2 failed, 22 passed |
| `switch-tests-18-red-final` | v3 | 10 failed, 14 passed |
| `switch-tests-19-types-final` | type check, v3 | exit 0 |
| `switch-tests-22-probe-contract-final` | the committed bytes with the contract emulated | 24 passed |
| `switch-tests-23-probe-race-v1` | v1 plus the race probe (3 probe tests) | 10 failed, 17 passed (27) |
| `switch-tests-24-probe-race-final` | the committed bytes plus the race probe | 10 failed, 17 passed (27) |
| `switch-tests-25` to `-29` | the corrected contract | see section 3 |

## 10. The throw-away probes

- **What they are.** Extra code appended for one run to the permitted test file, then removed by copying the saved file back; after each probe the file's hash and `git status` were checked. Nothing of them is in the commit. They are kept in `session scratch: ` (`probe1-facts.ts.txt` to `probe6-corrected-contract.ts.txt`, with the file versions `designed-v1` to `-v4`, `committed.test.ts.txt` and `corrected-last-assertion.test.ts.txt`).
- **Facts probes** printed what the unchanged service did in each scenario of section 4: statuses, codes, booleans, event names and key names. No reason or approver text was printed.
- **The emulation** is a stand-in I wrote from the contract's text: it wraps `svc.app.inject` for the new tests only and refuses as the contract says. It is not product code and proves nothing about a real change. It shows two things: the 24 tests can all be green together under the decided contract (and under the corrected one, run 26), and each planted fault is caught by a test, at a safety assertion where the fault is a safety fault.

## 11. Not done, and limits

- **No product code.** Nothing outside the one test file was changed in the checkout.
- **Only this one test file was run.** I ran no other test file and claim nothing about the rest of the suite. The package's type check passes.
- **Not covered by the new tests** (none of it is in the brief's design):
  - the save answer's `libraryId`. No test asserts it; a service that left it out would pass all 24 (run 14 fails only in the read test). Test 0 is the natural place but must pass on the unchanged code, so I did not add it.
  - a read or a save that names the library that is open (other than Test 0's save);
  - a `libraryId` that is not text, or too long;
  - which refusal wins when the named library is not the open one **and** the open library is read-only or has no such project (the map's 6.2 puts the mismatch first);
  - a switch while a request is under way (the brief's case is a switch before the request enters);
  - the copy with the same library ID (map 4.5, last row);
  - carry, switch-off and read for an encrypted pair after the unlock.
- **An ordinary save that names no library still lands in the open library.** The documented-limit run states this on purpose; it is the direction the map's 4.3 calls the most important for privacy, and it stays open for screens that send no library.
- **The older twelve tests** were not touched. The map's 5.6 lists what the change forces on them. The new tests do not use the file's `put` helper, so a change to that helper leaves them as they are.
- **The fixture writes `audit-anchors.json` directly**, in the format the store reads today (`{ formatVersion: 1, anchors }`), as `packages/library/src/repo/picture-comment-evidence.test.ts` does. If that format changes, the fixture must follow.
- A failure of an "audit log bytes" assertion prints a diff of the test project's audit log into the test output. Everything in it is invented text.

## 12. For the coordinator to decide

1. **The six lines of section 3** carry the superseded 400 `VALIDATION`. The correction already assigns them to the service-change step; they are listed there with their line numbers.
2. **Should the "raw, without naming a library" carry run be able to tell the new refusal from the existing one?** Under the correction it is green before and after the change. A machine word on the refusal (map 6.3) would let it tell them apart; without one it documents only that nothing is written.
3. **Lock check before the missing-library refusal?** The encrypted pair expects 423 first (brief, item 3). If the other order is wanted, lines 399-400 change and the comment at line 393 with them.
4. **Should a test assert `libraryId` in the save answer?** The contract says the answer gains it; nothing checks it today.
5. **Which of the uncovered cases of section 11 should get a test** in the service-change step.
6. **How the red tests are kept** until the change lands. `wip/library-switch-check` is red at `135ddd94` (10 failing tests in this file) and has not been pushed.

## 13. Rules

- No command was refused by a permission check.
- Invented data only; no network use; no downloader tool; no personal names, addresses or account names.
- No new dependency; no change to `package.json`, lockfiles or anything under `.github/`.
- No new sentence, label or message that a person using the app could see.
- No reason, approver, comment text or ID in a test name or a log line of mine.
- Nothing was pushed, stashed, rebased, reset or amended, and no other checkout was touched.
