---
description: Every mocha-chain function and alias.
---

# API

Each function calls the Mocha function of the same name, and takes the same arguments. mocha-chain is ESM only, with `mocha` and `@types/mocha` as peer dependencies.

| Function                 | Aliases               | Runs                                            | Returns                                                         |
| ------------------------ | --------------------- | ----------------------------------------------- | --------------------------------------------------------------- |
| `suite(title, fn)`       | `describe`, `context` | `fn` synchronously, to declare hooks and tests  | nothing                                                         |
| `before(title?, fn)`     | `suiteSetup`          | once, before the suite's tests                  | a chain of `before`, `beforeEach`, `test`, `afterEach`, `after` |
| `beforeEach(title?, fn)` | `setup`               | before each of the suite's tests                | a chain of `beforeEach`, `test`, `afterEach`                    |
| `test(title, fn?)`       | `it`, `specify`       | as a test, or none: Mocha reports it as pending | nothing                                                         |
| `afterEach(title?, fn)`  | `teardown`            | after each test, even a failed one              | a chain of `afterEach`                                          |
| `after(title?, fn)`      | `suiteTeardown`       | once, after the suite's tests, even failed ones | a chain of `after`                                              |

`suite.only`, `suite.skip`, `test.only` and `test.skip` (and their aliases) work as in Mocha. `xdescribe` is `suite.skip`, and `xit` is `test.skip`.

## Callbacks

| Called as                     | Receives                                                 | `this`          |
| ----------------------------- | -------------------------------------------------------- | --------------- |
| `before(fn)`, … (not chained) | nothing                                                  | Mocha's context |
| `chain.before(fn)`, …         | the context of every hook before it in the chain, merged | Mocha's context |

A hook may return a plain object, or a `Promise` of one, to add its keys to the context of what it chains to. Returning nothing (`undefined` or `null`) keeps the context unchanged. Only the object's own enumerable properties are copied, so return `{ db }` rather than a class instance, whose methods would be missing from the context. A number, string or boolean is a type error, and so is an array, function, `Map`, `Set`, `Date` or `RegExp`, or a `Promise` of any of these. Types can't tell a class instance from a plain object either, so a hook that returns one (or any object whose prototype isn't `Object.prototype` or `null`) fails with `HookContextError` too. An arrow function without braces (`beforeEach(() => db.clear())`) returns, and merges, whatever the call returns. Tests' return values are ignored, apart from Mocha waiting for a `Promise`.

A test may return anything, as in Mocha, which awaits a promise and ignores any other value, so an expression body such as `({ list }) => expect(list).to.have.length(3)` is a valid test. A test that declares `done` must not return a promise or another truthy value: that's a type error, and fails the test.

Each test, and each run of a per-test hook, gets a shallow copy of the context. A key returned twice has the later value, and its type. See [Chaining hooks](/packages/mocha-chain/guides/chaining).

## Errors

Declaring a suite, hook or test while a hook or test is running throws, failing it.

A hook or test chained from a hook whose context isn't available to it fails with a `HookOrderError`, rather than waiting for that context or receiving another suite's: when it runs before the hook it's chained to (e.g. hooks declared in an order the framework doesn't run them in), or when the handle is used outside the suite that declares its hook and suites nested in it (e.g. in a sibling suite, or in the parent of the suite that declares a `beforeEach`). Hooks at the top level of a module that several files import do that too: see [Sharing hooks between files](/packages/mocha-chain/guides/chaining#sharing-hooks-between-files). The one exception is an `after` chained from a nested suite's `after`, in the parent suite: the parent's `after` hooks run once the nested suite's have. The message names the hook, and the error's `cause` shows where it's declared.

A hook or test chained from a hook that failed, or from one Mocha skipped because of a failure, doesn't run, and Mocha reports only the original failure. Hooks that aren't chained from it still run as Mocha runs them, such as the suite's `after` hooks after a failed `before`. See [Failed hooks](/packages/mocha-chain/guides/chaining#failed-hooks).

Both `HookOrderError` and `HookContextError` are exported from `mocha-chain`.
