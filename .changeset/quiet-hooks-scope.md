---
"test-chain-core": patch
---

A hook or test chained from a hook that isn't in scope for it now fails with `HookOrderError`, instead of waiting forever or receiving the wrong context. This covers a handle used in a sibling suite of the one that declares its hook (which received that suite's stale context, or waited forever when the suite's hooks didn't run, such as under `--grep`), and a test chained from a nested suite's `beforeEach` declared in the parent suite (which received `{}`). In scope means the suite that declares the hook and suites nested in it, plus, for an `after` hook, an `after` hook of a nested suite, which has run by then. The message names the hook, and its `cause` shows where the hook is declared.
