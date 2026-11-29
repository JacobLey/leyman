---
"vitest-chain": patch
---

A hook or test chained from a handle used outside the suite that declares its hook now fails with `HookOrderError`, through `test-chain-core`. Before, a `beforeAll` handle reused in a sibling suite received that suite's stale context, or waited until Vitest's timeout under `-t`.
