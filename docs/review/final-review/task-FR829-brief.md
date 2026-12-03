# FR-829 — the shell's address rule refuses seven more special-purpose ranges (one Rust file). Lighter process.

You change ONE file: `/home/user/AlexandrineOxiana/.claude/worktrees/fr-829/apps/desktop/src-tauri/src/library_window.rs` (worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-829`, branch `fr-829-special-ranges`, cut from 4f3a401). Work only there. You make one commit. You do NOT run `cargo`, `pnpm`, an install, a build or the project's tests (the machine is busy with other work; the project's Rust tests are run later by the coordinator). The only programs you run are `rustfmt`, `rustc` on ONE small scratch file as described below, `git`, and ordinary file tools. Never `git stash`; never push; do not edit anything else; a command a permission check refuses is not tried again in another spelling or with another tool; remove only files you created, by exact name, never a wildcard. No model name anywhere except the two commit trailers below.

## What it is
The desktop app's shell (Rust) has one rule that says which network addresses it may connect to: `v4_allowed` and `address_allowed` in that file (about lines 533 to 588), with two tests: `private_and_loopback_addresses_are_refused_outside_test_mode` and `transition_reserved_and_documentation_ranges_are_refused` (about lines 2874 to 2925; find them by name). A security review found seven special-purpose ranges that the rule still lets through and that lead nowhere public. They are now refused.

## The change (exactly this)
1. In `v4_allowed`, add to the refused list, with a short comment (`192.88.99.0/24`, the deprecated 6to4 relay anycast; FR-829):
   `|| (o[0] == 192 && o[1] == 88 && o[2] == 99)`
2. In `address_allowed`, in the IPv6 arm, directly AFTER the `if transition { return false; }` block and BEFORE the `let embedded = …` line, add:
   ```rust
   // Special-purpose ranges that lead nowhere public (FR-829): discard-only (100::/64) and the dummy
   // prefix (100:0:0:1::/64), benchmarking (2001:2::/48), deprecated ORCHID (2001:10::/28),
   // documentation (3fff::/20) and segment-routing identifiers (5f00::/16).
   let special = (s[0] == 0x100 && s[1] == 0 && s[2] == 0 && s[3] <= 1)
       || (s[0] == 0x2001 && s[1] == 2 && s[2] == 0)
       || (s[0] == 0x2001 && (s[1] & 0xfff0) == 0x10)
       || (s[0] == 0x3fff && (s[1] & 0xf000) == 0)
       || s[0] == 0x5f00;
   if special {
       return false;
   }
   ```
3. In the doc comment above `address_allowed`, add these ranges in one clause in the comment's own style (for example after the documentation range: "…, nor one of the special-purpose ranges that lead nowhere public (the deprecated 6to4 relay anycast 192.88.99.0/24, 100::/64, 100:0:0:1::/64, 2001:2::/48, 2001:10::/28, 3fff::/20, 5f00::/16; FR-829)").
4. A NEW test directly after `transition_reserved_and_documentation_ranges_are_refused`, named `special_purpose_ranges_that_lead_nowhere_public_are_refused`, in the same style (`address_allowed(a.parse().unwrap(), false)`), with EXACTLY these rows:
   - refused (also assert each is refused with `allow_loopback` true): `192.88.99.0`, `192.88.99.255`, `100::`, `100::ffff:ffff:ffff:ffff`, `100:0:0:1::`, `100:0:0:1:ffff:ffff:ffff:ffff`, `2001:2::`, `2001:2:0:ffff:ffff:ffff:ffff:ffff`, `2001:10::`, `2001:1f:ffff:ffff:ffff:ffff:ffff:ffff`, `3fff::`, `3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff`, `5f00::`, `5f00:ffff:ffff:ffff:ffff:ffff:ffff:ffff`, `::ffff:192.88.99.1`, `64:ff9b::c058:6301`;
   - allowed (just outside each range): `192.88.98.255`, `192.88.100.0`, `ff:ffff:ffff:ffff:ffff:ffff:ffff:ffff`, `100:0:0:2::`, `2001:1:ffff:ffff:ffff:ffff:ffff:ffff`, `2001:2:1::`, `2001:f:ffff:ffff:ffff:ffff:ffff:ffff`, `2001:20::`, `3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff`, `3fff:1000::`, `5eff:ffff:ffff:ffff:ffff:ffff:ffff:ffff`, `5f01::`.
   Change NOTHING in the two existing tests and nothing else in the file.

## Check (light)
- `rustfmt --edition 2021 --check <the file>`: if it reports differences ONLY in lines you added, format those lines as it asks (by hand or with `rustfmt --edition 2021 <the file>` if that changes nothing but your lines: look at `git diff --stat` afterwards; if it reformats other lines, undo with `git -C <worktree> checkout -- <file>`, redo your edit by hand, and say so). If `rustfmt` cannot be run on the file alone, say so and leave the formatting as the neighbouring lines have it.
- A scratch proof without the project's build: in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/fr829/` (create it) write `rule.rs` made of: the line `use std::net::{IpAddr, Ipv4Addr};`, then the two functions `v4_allowed` and `address_allowed` copied BY A SCRIPT from the edited file (for example with `awk` between the line `fn v4_allowed(` and the closing `}` of `address_allowed`: do not retype them), then a `#[cfg(test)] mod tests { use super::*; … }` holding the THREE tests copied by a script from the file in the same way (the two existing ones and yours). Compile and run it: `rustc --edition 2021 --test rule.rs -o rule-test && ./rule-test` (run inside that scratch folder). All three tests must pass. Then prove your test can fail: in the SCRATCH copy only, delete the `special` block's `return false;` effect (or comment the block out), rebuild, and see `special_purpose_ranges_that_lead_nowhere_public_are_refused` FAIL; restore nothing in the scratch copy (it is thrown away). Remove the files you created there by exact name (`rule.rs`, `rule-test`, and any other you made), then the empty folder with `rmdir`.
- `git -C <worktree> diff --stat` shows the one file; `git status --short` is empty after the commit.

## Commit
`fix(desktop): the shell's address rule refuses seven special-purpose ranges that lead nowhere public (FR-829)`, ending with exactly:

```
Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

Do not push.

## Report (final message, at most 100 words)
The commit; the scratch run's result (three tests passed; your test failed without the block); what `rustfmt` said; anything you could not do as written.
