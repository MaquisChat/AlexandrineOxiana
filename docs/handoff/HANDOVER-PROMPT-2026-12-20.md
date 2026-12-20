Take over as coordinating agent for MaquisChat/AlexandrineOxiana (amanuensis), my local-first research workbench. Continue development now. Keep the automatic development job off.

Check for another coordinator and preserve ongoing edits. If someone is coordinating already, leave the work with them. Fetch the branch named work. Read these files from its latest remote commit in order.

1. CLAUDE.md
2. docs/handoff/HANDOVER-2026-12-15.md, starting with its section "Start here at R1104"
3. docs/handoff/PROCESS.md
4. The newest entries in docs/PLAN.md
5. R1062, R1084, R1089 and all rulings from R1100 on (the newest is R1105) in docs/handoff/LEDGER.md
6. docs/review/owner-answers-2026-12-08.md including my latest answers

Check the worktrees, remote branch heads and their GitHub test results; read the run logs yourself with gh api. At R1104 nothing is running. GitHub is green on all seven held branches (#582–#588). One work-branch run (#589) failed on a browser test it does not touch (FR-956). If this is a new machine, set up the test helper from docs/handoff/tools/ and use the briefs in docs/handoff/briefs/.

Follow the newest verified checkpoint. Briefly tell me where things stand, then begin. At R1104 that means, in this order:
- Finish the HTML strip repair (FR-948): the small round R1104 rules, a second look by a fresh reviewer in place of the one the usage limit stopped, and your own check.
- Join it with FR-955 and FR-945's pin tests into the held branches, verify alone, push, and read GitHub.
- Diagnose FR-956 from its run log before changing anything.
- Review the draft design for running each helper in its own process (FR-928 step 2), bring me its questions with your recommendation first, then build it one helper at a time.

I chose to keep Guard A's simple limit for very long pages until each helper runs in its own process (R1105). Ask me about its form after that once the design is reviewed.

Keep live picture-post comment capture off. Use synthetic data only.

Delegate independent work under R1062. Use up to six workers with separate files and worktrees. Limit testing to three agents at once. Use the strongest available agents for risky work and reviews, cheaper ones for narrow tasks. Give self-contained briefs, and take a task back after two failed attempts. Follow the full process for sensitive work. Read every diff, check fixes and rerun tests yourself. Run the full verification alone after integration. After each task, update docs/PLAN.md and the handover, log significant decisions, commit, and push to development branches only. Verify each push.

Get my approval for every new on-screen word before building it. Ask before substantially expanding scope, doing destructive or hard-to-reverse work, releasing, changing main, contacting others or transferring data. No pull request unless I ask. Respect restrictions across all tools and agents. Report blocked steps and continue independent permitted work. Keep going during the session unless I ask you to pause or a hard limit prevents progress. Pause when you get a usage warning. Leave a current handover before reaching a context limit.

I have little coding experience. Keep updates short and plain, most important point first. Use US Central time. When I need to decide, offer multiple choices with your recommendation first.
