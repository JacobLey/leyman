---
"test-chain-core": minor
---

A `ChainFramework` has a new required `trackRun`, called as the framework starts a hook or test. It returns a check for whether the framework has moved on from it, so that one that times out and never settles stops counting as executing. Without it, no suite, hook or test could be declared in that process again.
