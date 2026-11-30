---
"vitest-chain": patch
---

A hook or test chained from a handle used outside the suite that declares its hook (and suites nested in it) now fails with `HookOrderError`, through `test-chain-core`. The parent suite's `afterAll` may still chain from a nested suite's `afterAll`, which has run by then. Before, a `beforeAll` handle reused in a sibling suite received that suite's stale context, or waited until Vitest's timeout under `-t`.
