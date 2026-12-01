---
"lifecycle-planner": minor
---

- First release: `planLifecycle(config, format)` turns lifecycle stages, hooks and bindings into the targets that implement them, rejecting configs that can't work. A task runner's backend supplies the dependency format, such as Nx's or Turborepo's.
- Also exports `rewriteDependsOn`, `validateStaleDependencies`, `explainLifecycle`, `formatExplanation`, and Standard JSON Schemas of stages and bindings for a backend's config schema.
