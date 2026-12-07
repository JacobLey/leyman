---
"test-chain-core": patch
"mocha-chain": patch
---

Give hooks and tests chained from a `before` or `after` hook the context of its latest run when the framework runs the same suites again in one process, as Mocha does when `run()` is called again (StrykerJS runs every mutant that way). They used to get the first run's context, so an `after` hook cleaned up only what the first run made, and an `after` hook chained from a nested suite's `after` hook failed with a `HookOrderError` from the second run on.
