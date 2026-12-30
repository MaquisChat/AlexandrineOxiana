import { defineConfig } from "vitest/config";

// The tests spawn the CLI (and its media worker): each takes a few seconds.
// The network guard (FR-748, R544): no test reaches a host that is not this machine (packages/library/tests/net-guard.ts).
// It guards the tests' own process only; the CLI they spawn keeps off the network by its projects' rules.
// FR-1270: every test starts with the library's in-memory secret store, and none may reach the system keyring
// (tests/test-setup.ts). That too guards the tests' own process; a spawned CLI gets its store from tests/ao-child.ts.
export default defineConfig({ test: { testTimeout: 120_000, hookTimeout: 120_000, setupFiles: ["./tests/test-setup.ts", "../../packages/library/tests/net-guard.ts"] } });
