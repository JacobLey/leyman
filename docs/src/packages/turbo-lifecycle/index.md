---
description: Derives every dependsOn in a Turborepo turbo.json from declared lifecycle stages (build, test, …) and the tasks bound to them.
---

# turbo-lifecycle

<ProjectHeader />

Turborepo orders tasks with each one's `dependsOn` in `turbo.json`. Written by hand, adding a step in the middle means editing every task that should now wait for it.

turbo-lifecycle writes those `dependsOn` lists for you. You declare the stages of your workflow once in `lifecycle.json` (`build` runs hooks `pre` and `run`, and `test` runs after `build`), then bind your tasks to those hooks:

```json
// lifecycle.json
{
    "stages": {
        "build": { "dependsOn": ["^build"], "hooks": ["pre", "run"] },
        "test": { "dependsOn": ["build"], "hooks": ["run"] }
    },
    "bindings": {
        "codegen": "build:pre",
        "compile": "build:run",
        "unit": "test:run"
    }
}
```

Running `npx turbo-lifecycle --write` writes a task for each stage and hook into `turbo.json`, and rewires the bound tasks. `turbo run test` then runs codegen, the compiler and the tests of each package, in order, after the build of the packages it depends on.

**[Get started →](/packages/turbo-lifecycle/getting-started)**

## Features

- New steps go in as bindings, and the tasks after them are rewired in the root `turbo.json` and in package overrides.
- You commit the generated `turbo.json`. Each run changes only the entries it needs to, so comments and layout elsewhere survive, and nothing depends on turbo-lifecycle at run time.
- [Without `--write`](/packages/turbo-lifecycle/reference/cli) it writes nothing, and fails while `turbo.json` lags behind `lifecycle.json`, so CI can run it as a check.
- Stages and hooks you remove from `lifecycle.json` disappear from `turbo.json` on the next run.
- [`turbo-lifecycle explain`](/packages/turbo-lifecycle/reference/cli#explain) prints a package's stages in the order Turborepo runs them, with what is bound to each, read from Turborepo's own dry run.

## Compared to

The alternative is a hand-written `dependsOn` on every task. For an Nx workspace, [nx-lifecycle](/packages/nx-lifecycle/) does the same with a plugin.

## Related

<ProjectRelated />
