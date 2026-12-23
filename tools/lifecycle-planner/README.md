<div style="text-align:center">

# lifecycle-planner

Plans lifecycle stages, hooks and the tasks bound to them as a task dependency graph, for any monorepo task runner.

[![npm package](https://badge.fury.io/js/lifecycle-planner.svg)](https://www.npmjs.com/package/lifecycle-planner)
[![License](https://img.shields.io/npm/l/lifecycle-planner.svg)](https://github.com/JacobLey/leyman/blob/main/tools/lifecycle-planner/LICENSE)

</div>

A monorepo task runner, such as Nx or Turborepo, orders tasks by each task's `dependsOn`. Written by hand, every task has to know about the tasks before it, so adding a step in the middle (codegen before `tsc`, say) means editing every task that came after it.

A lifecycle splits this in two. You declare the stages once, like a `build` stage with the hooks `pre`, `run` and `post`, and a `test` stage that runs after `build`. Then you bind each task to a hook (`tsc` to `build:run`, `mocha` to `test:run`), and every `dependsOn` follows from that.

`lifecycle-planner` is the part of that which doesn't depend on the task runner. For each stage it generates an anchor `stage:_` that waits for what the stage depends on, a `stage:hook` target per hook that runs after the one before it, and the `stage` target that runs after the last hook. It works out which hook each bound task runs in, and rewrites a task's existing `dependsOn` to match. A config that can't work, such as a hook listed twice, a binding to a missing hook, or a stage that depends on the middle of another stage, is rejected with an error that says what to change.

It reads dependencies through a small format you supply, so the same planner handles Nx's `{ "target": "build", "dependencies": true }` and Turborepo's `web#build`. It also builds the outline a backend's `explain` command prints, from what the backend reads in its task runner's graph, so every backend prints the same format. [`nx-lifecycle`](https://www.npmjs.com/package/nx-lifecycle) and [`turbo-lifecycle`](https://www.npmjs.com/package/turbo-lifecycle) are built on it.

It doesn't read or write config files, or run anything. If you use Nx, use `nx-lifecycle` instead, since this package is meant for building the same thing for another task runner. For a worked example of the problem, see [WHY-NX-LIFECYCLE.md](https://github.com/JacobLey/leyman/blob/main/apps/nx-lifecycle/WHY-NX-LIFECYCLE.md).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [`planLifecycle(config, format)`](#planlifecycleconfig-format)
  - [`rewriteDependsOn(params, format)`](#rewritedependsonparams-format)
  - [`validateDroppedDependencies(params, format)`](#validatedroppeddependenciesparams-format)
  - [`validateStaleDependencies(params, format)`](#validatestaledependenciesparams-format)
  - [`getInternalTargets(plan)`](#getinternaltargetsplan)
  - [`explainLifecycle(params)`](#explainlifecycleparams)
  - [`formatExplanation(explanation, options?)`](#formatexplanationexplanation-options)
  - [`getStageNames(plan)`](#getstagenamesplan)
  - [Schemas](#schemas)
  - [Types](#types)
- [Also See](#also-see)

## Install

```sh
npm i lifecycle-planner
```

## Example

```ts
import { type DependencyFormat, planLifecycle, rewriteDependsOn } from 'lifecycle-planner';

// Turborepo writes a dependency as `task`, `^task` or `pkg#task`
const turboFormat: DependencyFormat<string> = {
    getTaskName: dependency => dependency.replace(/^\^/v, '').replace(/^[^#]*#/v, ''),
    getLabel: dependency => dependency,
};

const plan = planLifecycle(
    {
        stages: {
            build: { dependsOn: ['^build'], hooks: ['pre', 'run'] },
            test: { dependsOn: ['build'] },
        },
        bindings: { codegen: 'build:pre', tsc: 'build:run', mocha: 'test' },
    },
    turboFormat
);

[...plan.lifecycleTargets.keys()];
// ['build:_', 'build:pre', 'build:run', 'build', 'test:_', 'test']

plan.boundTargets.get('tsc');
// { name: 'build:run', stage: 'build', kind: 'hook', dependsOn: ['build:pre'], previousHook: 'build:pre' }

// `tsc` drops its old dependency on the anchor, and runs after `build:pre`
rewriteDependsOn(
    { plan, staleTargets: new Set(), target: 'tsc', dependsOn: ['^tsc', 'build:_'] },
    turboFormat
);
// ['^tsc', 'build:pre']
```

Each lifecycle target in the plan depends only on what comes before it. The task runner's backend writes them out, adding to each hook (or stage without hooks) the bound tasks that run in it, so the hook waits for them. Nx, for example, only adds the bound tasks a project has.

## Usage

`lifecycle-planner` is an ESM module, for Node.js 22.13 or later. It must be `import`ed. To load it from a CJS module, use dynamic import: `const { planLifecycle } = await import('lifecycle-planner');`.

Every function that reads dependencies takes the same `format` as its last argument, and the format sets the type of the dependencies. Generated dependencies (a hook on the hook before it, a bound task on its hook) are plain target names, so `rewriteDependsOn` returns `(Dependency | string)[]`.

It throws plain `Error`s, and each message names the stage, hook or binding to change.

## API

### `planLifecycle(config, format)`

Generates the lifecycle targets of each stage, and finds the hook each bound target runs in.

**Parameters**

| Parameter | Type                           | Default | Description                                           |
| --------- | ------------------------------ | ------- | ----------------------------------------------------- |
| `config`  | `LifecycleConfig<Dependency>`  | —       | Required. Stages and bindings.                        |
| `format`  | `DependencyFormat<Dependency>` | —       | Required. How to read the task runner's dependencies. |

**Returns** `LifecyclePlan<Dependency>`: `lifecycleTargets` maps each anchor, hook and stage target to its definition, in the order the stages and hooks are configured, and `boundTargets` maps each bound target to the hook (or stage without hooks) it runs in.

**Throws** `Error` when:

- a hook name is empty, `_` (the anchor), or listed twice in a stage;
- two stages or hooks generate the same target name, such as stage `build:pre` and hook `pre` of stage `build`;
- a stage depends on the anchor or a hook of another stage. The error suggests the stage instead, written the same way (`^build` for `^build:pre`);
- a binding's target is a lifecycle target, its hook doesn't exist or is an anchor, or it is bound to a stage that has hooks.

### `rewriteDependsOn(params, format)`

Returns the dependencies a target has once the lifecycle is written. It drops every dependency on an anchor or hook, which the lifecycle wires itself, and on a stale target, which writing removes. Then a bound target gets the hook before its own (`previousHook`), so it runs in its hook. Rewriting the result again gives the same dependencies, so it can run over files it already wrote.

| Parameter             | Type                           | Default | Description                                              |
| --------------------- | ------------------------------ | ------- | -------------------------------------------------------- |
| `params.plan`         | `LifecyclePlan<Dependency>`    | —       | Required. From `planLifecycle`.                          |
| `params.staleTargets` | `ReadonlySet<string>`          | —       | Required. Names of stale lifecycle targets (see below).  |
| `params.target`       | `string`                       | —       | Required. Name of the target the dependencies belong to. |
| `params.dependsOn`    | `readonly Dependency[]`        | —       | Required. Its dependencies, as configured.               |
| `format`              | `DependencyFormat<Dependency>` | —       | Required.                                                |

**Returns** `(Dependency | string)[]`: the dependencies kept, in order, then the hook before its own for a bound target.

### `validateDroppedDependencies(params, format)`

`rewriteDependsOn` drops dependencies on anchors, hooks and stale targets, whoever wrote them. Call this first, with every target of the task runner's config, to reject the ones the user wrote: their target would run without what it was told to wait for. The ones the lifecycle generated are accepted, for these bindings or the ones before, as rewriting replaces them.

| Parameter             | Type                                                                           | Default | Description                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `params.plan`         | `LifecyclePlan<Dependency>`                                                    | —       | Required. From `planLifecycle`.                                                                                                                                                      |
| `params.staleTargets` | `ReadonlySet<string>`                                                          | —       | Required. Names of stale lifecycle targets (see below).                                                                                                                              |
| `params.generated`    | `Readonly<Record<string, readonly Dependency[]>>`                              | —       | Required. Dependencies of every generated target the config holds, stale ones too, by name: the hook before it, then the targets bound to it. They tell which entries are generated. |
| `params.targets`      | `readonly { name: string; label: string; dependsOn: readonly Dependency[] }[]` | —       | Required. Every other target. `label` starts its error message, e.g. `Task lint in turbo.json`.                                                                                      |
| `format`              | `DependencyFormat<Dependency>`                                                 | —       | Required.                                                                                                                                                                            |

**Throws** `Error` that names each such dependency and its target, one on each line, with the stage to depend on instead.

### `validateStaleDependencies(params, format)`

A stale target is one that an earlier config generated and the task runner's config still holds, such as a stage that was renamed. This function rejects a stage that depends on one, because writing the new lifecycle removes the stale target and the stage would silently depend on nothing. How to find stale targets depends on the backend: `nx-lifecycle` marks every target it writes to `nx.json`, and treats a marked target the plan no longer has as stale.

| Parameter             | Type                                    | Default | Description                                                         |
| --------------------- | --------------------------------------- | ------- | ------------------------------------------------------------------- |
| `params.stages`       | `LifecycleConfig<Dependency>['stages']` | —       | Required. Stages, as configured.                                    |
| `params.staleTargets` | `ReadonlySet<string>`                   | —       | Required. Names of the stale targets.                               |
| `params.configFile`   | `string`                                | —       | Required. File that holds them, named in the error, e.g. `nx.json`. |
| `format`              | `DependencyFormat<Dependency>`          | —       | Required.                                                           |

**Throws** `Error` when a stage depends on a stale target.

### `getInternalTargets(plan)`

**Returns** `Set<string>`: the names of every anchor and hook. Only the lifecycle depends on these, while anything may depend on a `stage` target.

### `explainLifecycle(params)`

Describes what runs, and in which order, for the stages of one package: each stage after the stages of the same package it depends on, its dependencies, its hooks, and the bound targets the package runs in each. The stages and their dependencies come from the plan. What only the task runner knows (which bound targets the package runs, their other dependencies, and the upstream packages a `^` dependency runs) comes from a `view` the backend builds from its graph.

| Parameter      | Type                        | Default | Description                                            |
| -------------- | --------------------------- | ------- | ------------------------------------------------------ |
| `params.plan`  | `LifecyclePlan<Dependency>` | —       | Required. From `planLifecycle`.                        |
| `params.view`  | `LifecycleView<Dependency>` | —       | Required. The package, as the task runner resolves it. |
| `params.stage` | `string`                    | —       | Only explain this stage, and the stages it runs after. |

**Returns** `LifecycleExplanation`: the package's name and its stages, in the order they run. Without `stage`, every stage; stages that don't depend on each other keep the order they are declared in.

**Throws** `Error` when `stage` isn't a stage of the plan, listing the stages.

<!-- twoslash
import type { DependencyFormat } from 'lifecycle-planner';
declare const turboFormat: DependencyFormat<string>;
-->

```ts
import { explainLifecycle, formatExplanation, planLifecycle } from 'lifecycle-planner';

const plan = planLifecycle(
    {
        stages: { build: { dependsOn: ['^build'], hooks: ['pre', 'run'] } },
        bindings: { codegen: 'build:pre', compile: 'build:run' },
    },
    turboFormat
);

const explanation = explainLifecycle({
    plan,
    view: {
        project: 'web',
        getLocalTask: dependency => (/[#^]/v.test(dependency) ? undefined : dependency),
        explainStageDependency: dependency =>
            dependency.startsWith('^') ? { label: dependency, upstream: ['ui'] } : { label: dependency },
        // `web` has a `compile` script, but no `codegen`
        explainBoundTarget: task => (task === 'compile' ? [] : null),
    },
});

formatExplanation(explanation, { packages: 'packages' });
// web
//
// 1. build
//    after: ^build (ui)
//    build:pre (nothing bound)
//    build:run
//      compile
```

#### `LifecycleView<Dependency>`

| Property                 | Type                                                                              | Description                                                                                                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `project`                | `string`                                                                          | Name of the package (or Nx project), printed first.                                                                                                                            |
| `getLocalTask`           | `(dependency: Dependency) => string \| undefined`                                 | The task a dependency runs in the same package (`build` for `build`), or `undefined` for one that runs in other packages (`^build`, `web#build`). Stages are ordered by these. |
| `explainStageDependency` | `(dependency: Dependency, stage: string) => DependencyExplanation`                | A stage's dependency, rendered by the backend. For a `^` dependency, include the `upstream` packages it runs.                                                                  |
| `explainBoundTarget`     | `(target: string, hook: BoundLifecycleTarget) => DependencyExplanation[] \| null` | The target's dependencies besides `hook.previousHook`, or `null` when the package doesn't run the target, which leaves it out.                                                 |

#### `LifecycleExplanation`

`project`, and `stages` in run order. Each stage has a `name`, its `dependsOn` (`DependencyExplanation[]`), `hasHooks`, and `hooks` in order (a stage without hooks has one entry, the stage itself), each with the `targets` the package runs: `{ name, dependsOn }`. A `DependencyExplanation` is `{ label, upstream? }`: the dependency as the backend writes it, and for a `^` dependency, the upstream packages.

### `formatExplanation(explanation, options?)`

Prints an explanation as an indented outline: the package, then each numbered stage with an `after:` line for its dependencies, each hook with its bound targets (or `(nothing bound)`), and `(also after: ...)` for a bound target's other dependencies. A `^` dependency lists its upstream packages in parentheses.

| Parameter          | Type                   | Default      | Description                                                           |
| ------------------ | ---------------------- | ------------ | --------------------------------------------------------------------- |
| `explanation`      | `LifecycleExplanation` | —            | Required. From `explainLifecycle`.                                    |
| `options.packages` | `string`               | `'projects'` | What the task runner calls its packages, in `(no upstream projects)`. |

**Returns** `string`, without a trailing newline.

### `getStageNames(plan)`

**Returns** `string[]`: the plan's stages, in the order they are configured.

### Schemas

Schemas of a config file, so a backend's JSON schema describes stages and bindings the same way. Each one is a [Standard JSON Schema](https://standardschema.dev/json-schema), so `schema['~standard'].jsonSchema.input({ target })` returns its JSON Schema, which you can pass to a validator or put in your own config schema. The type each one describes is the planner's own, so a validated config can go straight to `planLifecycle`.

- `bindingsSchema`: an object of target names mapped to their hook, in `stage:hook` format. Its type is `Readonly<Record<string, string>>`.
- `makeStagesSchema(dependsOnSchema)`: an object of stages by name, each with optional `hooks` (unique, non-empty names other than `_`) and a `dependsOn` in the task runner's own schema. Any other field of a stage is rejected, so a misspelled `dependsOn` isn't a stage that waits for nothing. Its type is `StagesSchema<Dependency>`, which describes `LifecycleConfig<Dependency>['stages']`.

The schemas support the `draft-2020-12`, `draft-07` and `openapi-3.0` targets, and render the same JSON Schema for each, as they only use keywords all three read the same way. Any other target throws.

`dependsOnSchema` is any Standard JSON Schema of an array, such as a Juniper schema. The stages schema renders it with the same options it is given, so the target reaches it too. `Dependency` is inferred from the Standard types the schema declares, as Juniper's do. For a schema that doesn't declare them, pass the type yourself: `makeStagesSchema<string>(schema)`.

```ts
import { arraySchema, customSchema, objectSchema, stringSchema } from 'juniper';
import { bindingsSchema, type LifecycleConfig, makeStagesSchema } from 'lifecycle-planner';

const stagesSchema = makeStagesSchema(arraySchema(stringSchema()));

const configSchema = objectSchema({
    properties: {
        stages: customSchema<LifecycleConfig<string>['stages']>(
            stagesSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
        ),
        bindings: customSchema<LifecycleConfig<string>['bindings']>(
            bindingsSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
        ),
    },
    required: ['stages', 'bindings'],
});
```

### Types

#### `DependencyFormat<Dependency>`

| Property      | Type                                 | Description                                                                                                                          |
| ------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `getTaskName` | `(dependency: Dependency) => string` | Name of the target a dependency refers to, without what says which packages run it: `build` for `^build`, `web#build` or `//#build`. |
| `getLabel`    | `(dependency: Dependency) => string` | The dependency as written, for error messages. An error replaces the task name in it to suggest a fix.                               |

#### `LifecycleConfig<Dependency>`

| Property   | Type                                         | Description                                                                                                   |
| ---------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `stages`   | `Record<string, LifecycleStage<Dependency>>` | Stages by name. Each has an optional `dependsOn` (`readonly Dependency[]`) and `hooks` (`readonly string[]`). |
| `bindings` | `Record<string, string>`                     | Target names mapped to the hook they run in, or to a stage without hooks.                                     |

#### `LifecycleTarget<Dependency>`

Every target has a `name` and the `stage` it belongs to, and a `kind`:

- `AnchorTarget<Dependency>` (`kind: 'anchor'`): the `stage:_` target. `dependsOn` is the stage's own.
- `HookTarget` (`kind: 'hook'`): a `stage:hook` target. `dependsOn` is `[previousHook]`, the hook before it or the anchor.
- `StageTarget` (`kind: 'base'`): the `stage` target, after its last hook. `hasHooks` says whether targets are bound to its hooks or to the stage itself.

`BoundLifecycleTarget` is a `HookTarget` or `StageTarget`, which bound targets run in, after its `previousHook`.

## Also See

- [`nx-lifecycle`](https://www.npmjs.com/package/nx-lifecycle): the Nx plugin built on this package.
- [`turbo-lifecycle`](https://www.npmjs.com/package/turbo-lifecycle): the Turborepo command line tool built on this package.
- [Standard JSON Schema](https://standardschema.dev/json-schema): the interface the schemas implement.
