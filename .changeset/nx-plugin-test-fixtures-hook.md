---
"@leyman/nx-plugin": minor
---

The `init` generator's `test` stage has a `fixtures` hook between `compile` and `run`, for a target that makes what the test suites read out of the compiled tests. Nothing of the plugin's is bound to it: bind your own target to `test:fixtures`.
