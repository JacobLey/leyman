---
"mocha-chain": patch
"test-chain-core": patch
"vitest-chain": patch
---

A context key that a later hook returns again has the type that hook returned, as it has its value. It used to be the intersection of both types, so a test could read `user.admin` though the later hook returned a user without it, and a key returned with another type became `never`. A test that relied on that no longer compiles: it was reading something that isn't there.
