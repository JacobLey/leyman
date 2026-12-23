# lifecycle-planner

## 0.3.0

### Minor Changes

- 3a82294: New `validateDroppedDependencies`, which rejects the dependencies on an anchor, hook or stale target that `rewriteDependsOn` would drop and the lifecycle didn't generate. Call it before rewriting, so that no target silently loses what its user told it to wait for.

## 0.2.0

### Minor Changes

- 37d5d7a: Reject a stage with a field other than `hooks` and `dependsOn`. A misspelled `dependsOn` was ignored, so the stage didn't wait for anything.

## 0.1.1

### Patch Changes

- 82b90d4: README: state the Node.js version it supports.
- 09fde77: Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 0.1.0

### Minor Changes

- 4de8746: - First release: `planLifecycle(config, format)` turns lifecycle stages, hooks and bindings into the targets that implement them, rejecting configs that can't work. A task runner's backend supplies the dependency format, such as Nx's or Turborepo's.
  - Also exports `rewriteDependsOn`, `validateStaleDependencies`, `explainLifecycle`, `formatExplanation`, and Standard JSON Schemas of stages and bindings for a backend's config schema.
