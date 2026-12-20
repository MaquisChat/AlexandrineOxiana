# The coordinator's test helper (copied 20 December 2026 UTC, R1104)

`aotest` runs one check under the project's limits (R1062, R1086): at most three checks at once across all agents (three
file locks), `nice -n 10`, a ten-minute stop, an empty network namespace with only loopback up (`lo-up.py`), a temporary
HOME, and the output logged to the file named first. It was kept only on the coordinator's machine; to use it in a new
container, install both files where the script expects them:

```bash
mkdir -p /home/user/bin && cp docs/handoff/tools/aotest docs/handoff/tools/lo-up.py /home/user/bin/ && chmod +x /home/user/bin/aotest
```

Usage, from inside a worktree: `/home/user/bin/aotest <logfile> <command> [args...]`. The full verification is
`docs/handoff/verify-reader.sh` (it hard-resets the checkout named by `AO_VERIFY_CHECKOUT`: give it a worktree of its
own); run it alone, with nothing else testing.
