---
"juniper-arbitrary": patch
---

Require `fast-check` 4.9.0 or later, raising the peer range from `^4.0.0`. With an older fast-check, an arbitrary made from a `pattern` can't shrink a value it didn't generate (`canShrinkWithoutContext` returns `false`), such as a counterexample given to fast-check by hand.
