---
"mocha-chain": patch
"vitest-chain": patch
---

A test or hook that times out, or a `done` test that throws after it returned, no longer breaks the files run after it in the same process. Hooks and tests can't be declared while another is executing, and one that never settled counted as executing for good, so every later file failed to load with `Cannot create new hook/suite/test while executing a hook/test`. That happened with Mocha's `--parallel` and with Vitest's `isolate: false`.
