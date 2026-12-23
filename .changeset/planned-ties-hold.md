---
"lifecycle-planner": minor
---

New `validateDroppedDependencies`, which rejects the dependencies on an anchor, hook or stale target that `rewriteDependsOn` would drop and the lifecycle didn't generate. Call it before rewriting, so that no target silently loses what its user told it to wait for.
