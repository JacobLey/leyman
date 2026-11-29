---
"mocha-chain": minor
"vitest-chain": minor
---

Export `HookOrderError` and `HookContextError`, which chained hooks and tests fail with. Under pnpm they couldn't be imported from `test-chain-core` without adding it as a direct dependency.
