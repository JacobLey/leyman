---
"lifecycle-planner": minor
---

First release: `planLifecycle(config, format)` turns lifecycle stages, hooks and bindings into the targets that implement them (an anchor `stage:_`, a `stage:hook` per hook and the `stage` target) and the hook each bound target runs in, rejecting configs that can't work. `rewriteDependsOn` rewrites a target's existing `dependsOn` to match, `validateStaleDependencies` rejects a stage that depends on a target an earlier config generated, and Standard JSON Schemas describe stages and bindings, for a backend to put in its own config schema. Dependencies are read through a format the task runner's backend supplies, such as Nx's `^build` and `{ "target": "build" }`, or Turborepo's `web#build`.
