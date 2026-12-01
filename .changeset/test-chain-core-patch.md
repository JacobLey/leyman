---
"test-chain-core": patch
---

- A hook or test chained from a hook that isn't in scope fails with `HookOrderError`, instead of waiting forever or receiving the wrong context. The message names the hook, and its `cause` shows where the hook is declared.
- In scope means the suite that declares the hook and suites nested in it, plus, for an `after` hook, an `after` hook of a nested suite.
