---
description: Every vitest-chain function, and the arguments its callbacks receive.
---

# API

Each function calls the Vitest function of the same name. vitest-chain is ESM only, with `vitest` as a peer dependency.

It chains hooks the same way as [mocha-chain](/packages/mocha-chain/), but its functions follow Vitest: `beforeAll` and `afterAll` in place of `before` and `after`, none of Mocha's aliases (`suiteSetup`, `setup`, `teardown`, `suiteTeardown`, `context`, `specify`, `xit`, `xdescribe`), no hook titles, no `done` callback and no Mocha `this`, and `describe` callbacks may be async.

| Function             | Alias   | Chains into                                                     | Vitest's arguments |
| -------------------- | ------- | --------------------------------------------------------------- | ------------------ |
| `describe(name, fn)` | `suite` | nothing                                                         | —                  |
| `beforeAll(fn)`      |         | `beforeAll`, `beforeEach`, `test`/`it`, `afterEach`, `afterAll` | `(context, suite)` |
| `beforeEach(fn)`     |         | `beforeEach`, `test`/`it`, `afterEach`                          | `(testContext)`    |
| `test(name, fn)`     | `it`    | nothing                                                         | `(testContext)`    |
| `afterEach(fn)`      |         | `afterEach`                                                     | `(testContext)`    |
| `afterAll(fn)`       |         | `afterAll`                                                      | `(context, suite)` |

Each also takes Vitest's options, where Vitest does: a timeout after a hook's or test's callback (`beforeAll(startDb, 60_000)`), or an object of options before the callback of a test or suite (`test(name, { timeout, retry }, fn)`). A test without a callback is reported as still to be written.

`describe` and `test` also have `.only` and `.skip`. There is no `.each`, `.for` or `.skipIf`: use Vitest's own functions, or a loop, for those.

From Vitest 5, `vitest list` reads test names from the source, and only knows Vitest's own functions, so it leaves out chained tests. `vitest list --no-static-parse` runs the files instead, and lists them all. Runs, and filters by file, line or name, aren't affected.

Callbacks that aren't chained receive Vitest's arguments. Chained ones receive the chain's context first, then Vitest's arguments. A hook may return a plain object, or a `Promise` of one, to add its keys to the context. A key returned twice has the later value, and its type. Returning nothing (`undefined` or `null`) keeps the context unchanged. Only the object's own enumerable properties are copied, so return `{ db }` rather than a class instance, whose methods would be missing from the context. A number, string or boolean is a type error, and so is an array, function, `Map`, `Set`, `Date` or `RegExp`, or a `Promise` of any of these. Types can't tell a class instance from a plain object either, so a hook that returns one (or any object whose prototype isn't `Object.prototype` or `null`) fails with `HookContextError` too. An arrow function without braces (`beforeEach(() => db.clear())`) returns, and merges, whatever the call returns.

A test may return anything, as in Vitest, which awaits a promise and ignores any other value, so an expression body such as `({ list }) => expect(list).toHaveLength(3)` is a valid test.

## Requirements and errors

- Vitest must run hooks in declaration order, so set `sequence.hooks: 'list'` in its config. A hook that runs before one it's chained to fails with `HookOrderError`. Under the default (`'stack'`), that only happens once an after hook is chained from another after hook, so a missing setting can go unnoticed until then.
- A handle reaches only the suite that declares its hook, and suites nested in it, except that the parent suite's `afterAll` may chain from a nested suite's `afterAll`, which has run by then. Used anywhere else, such as in a sibling suite, what's chained from it fails with `HookOrderError` rather than waiting for the context or receiving another suite's. The message names the hook, and the error's `cause` shows where it's declared.
- `HookOrderError` and `HookContextError` are exported from `vitest-chain`.
- Declaring a suite, hook or test while a hook or test is running throws.
- If a hook fails, the hooks and tests chained from it (or from a hook Vitest skipped because of the failure) don't run, and Vitest reports only the original failure. Other `afterEach`/`afterAll` hooks still run, as Vitest runs them.
