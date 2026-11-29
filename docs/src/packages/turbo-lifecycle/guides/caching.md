---
description: Why a task's place in the lifecycle is part of its Turborepo cache key, and where to put cheap checks so they keep hitting the cache.
---

# Caching

Turborepo includes the hashes of every task a task depends on in that task's own hash. Ordering a task after another is enough to invalidate its cache whenever the other changes, whatever its own `inputs` say. Nx keeps the two apart: there, `dependsOn` only orders targets, and a target's hash covers what its `inputs` name.

## Cheap checks

Take a lint that only reads its config and `src/`, with `inputs` to match. Bound to a hook after `build`, it depends on `build`, which depends on the compiler, which reads every source file. Any source edit then changes its hash, and it reruns.

Put such checks in a stage that depends on nothing, and gather the results in a final stage:

```json
{
    "stages": {
        "check": { "hooks": ["lint"] },
        "build": { "dependsOn": ["^build"], "hooks": ["pre", "run"] },
        "test": { "dependsOn": ["build"], "hooks": ["run"] },
        "verify": { "dependsOn": ["check", "test"] }
    },
    "bindings": {
        "lint": "check:lint",
        "compile": "build:run",
        "unit": "test:run"
    }
}
```

`lint` now misses only when its own inputs change, and `turbo run verify` still runs everything. A check that really needs the build output, like a type check against generated declarations, belongs after `build`, where rerunning it after a build change is correct.

## Hooks in a stage

Within a stage, a task bound to `build:run` depends on `build:pre`, which depends on the tasks bound to it, so every `build:run` task misses when a `build:pre` task does. Add a hook only where the order is needed, and bind independent tasks to the same hook, where they run in parallel.
