---
"mocha-chain": patch
---

A hook or test chained from a handle used outside the suite that declares its hook (and suites nested in it) now fails with `HookOrderError`, through `test-chain-core`. The parent suite's `after` may still chain from a nested suite's `after`, which has run by then. Before, a `before` handle reused in a sibling suite received that suite's stale context, or waited until Mocha's timeout under `--grep`, and a test chained from a nested suite's `beforeEach` in the parent received `{}` while typed with its context.
