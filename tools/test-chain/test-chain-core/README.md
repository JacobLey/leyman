<div style="text-align:center">

# test-chain-core

Framework-agnostic internals for chaining test hooks with typed context.

[![npm package](https://badge.fury.io/js/test-chain-core.svg)](https://www.npmjs.com/package/test-chain-core)
[![License](https://img.shields.io/npm/l/test-chain-core.svg)](https://github.com/JacobLey/leyman/blob/main/tools/test-chain/test-chain-core/LICENSE)

</div>

This is the shared implementation behind [mocha-chain](https://www.npmjs.com/package/mocha-chain) and [vitest-chain](https://www.npmjs.com/package/vitest-chain), which let test hooks return typed context to the hooks and tests chained from them. You probably want one of those instead, since this package is meant for writing a wrapper for another test framework.

## Contents

- [Install](#install)
- [Usage](#usage)
- [API](#api)
- [Also See](#also-see)

## Install

```sh
npm i test-chain-core
```

ESM only, for Node.js 22.12 or later. It has no peer dependencies, since the framework's native methods are passed in.

## Usage

This package is not intended to be used directly in tests. It implements context propagation for [mocha-chain](https://www.npmjs.com/package/mocha-chain) and [vitest-chain](https://www.npmjs.com/package/vitest-chain), which each describe their framework (native methods, how to identify the current test, and naming) and expose precise public types.

## API

### `createChain(framework)`

Builds entrypoint `suite`, `before`, `beforeEach`, `test`, `afterEach`, and `after` methods (with `.only`/`.skip` on `suite` and `test`) on top of a test framework's native methods.

Return values are loosely typed; framework packages cast them to their own public types.

**Parameters**

| Parameter   | Type                  | Description                                  |
| ----------- | --------------------- | -------------------------------------------- |
| `framework` | `ChainFramework<Key>` | Required. Description of the test framework. |

**Returns** `ChainEntrypoints`: `{ suite, before, beforeEach, test, afterEach, after }`. `suite` and `test` also have `.only` and `.skip`. Each hook returns an object of the chained methods, under the names in `names`.

`ChainFramework<Key>` (`Key` must be an object):

| Property             | Type                               | Description                                                                                                                                                                                          |
| -------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `methods`            | `NativeMethods`                    | The framework's native `suite`, `before`, `beforeEach`, `test`, `afterEach`, and `after` methods.                                                                                                    |
| `currentTest.inHook` | `(thisArg, args) => Key`           | Identify the executing test from a per-test hook's native `this`/arguments.                                                                                                                          |
| `currentTest.inTest` | `(thisArg, args) => Key`           | Identify the executing test from a test's native `this`/arguments.                                                                                                                                   |
| `trackRun`           | `(thisArg, args) => () => boolean` | Called as a native callback starts. Returns a check for whether the framework has moved on from it, as it does when a test times out.                                                                |
| `supportsDone`       | `boolean`                          | Whether callbacks that declare an extra parameter receive a `done` callback.                                                                                                                         |
| `allowAsyncSuites`   | `boolean`                          | Whether suite callbacks may return a promise.                                                                                                                                                        |
| `names`              | `ChainNames`                       | Property names (aliases) each chained method is exposed under: `before`, `beforeEach`, `test`, `skipTest` (aliases of `test.skip`, e.g. `xit`), `afterEach` and `after`, each a `readonly string[]`. |

`Key` identifies the currently executing test (e.g. Mocha's `Test`, Vitest's `task`), used to propagate per-test context.

Hooks, tests and suites take what the framework's own do. The callback is replaced by one that adds the context and has the same name, and every other argument (a title, options, a timeout) is passed on as it is. A test or suite without a callback goes to the framework untouched.

Chained callbacks are invoked with the propagated context, followed by whatever arguments the framework passed (and with the framework's `this` binding). Entrypoint callbacks, which aren't chained from a hook, receive only the framework's arguments.

Declaring a hook, test, or suite while a hook/test is executing throws an error.

### `HookOrderError`

Fails a chained hook or test that executes where the context of the hook it is chained from isn't available, rather than wait for context that never comes or hand over context from another suite:

- before that hook has run. Context only flows forward, so the framework must run hooks in the order they were registered.
- outside the suite that declares that hook (and suites nested in it), such as a sibling suite, or the parent of a suite whose `beforeEach` it is chained from. The one exception is an `after` hook chained from an `after` hook of a nested suite: a suite's `after` hooks run once its nested suites have finished, so that context is ready.

The message names the hook chained from, and the error's `cause` is created where that hook is declared, so its stack shows where.

To tell whether a `before` hook's suite has finished, `createChain` registers an internal `after` hook alongside it. An `after` hook chained from another hook also registers an internal `before` hook, which records the state of that hook as its suite starts.

### Failed hooks

A hook or test chained from a hook that failed doesn't run its callback, and adds no error of its own: the context it is typed to receive doesn't exist, and the framework already reports the failure. Neither does anything chained from it. Hooks that aren't chained from the failed hook run as the framework decides, so the suite's `after` hooks still run after a failed `before` hook, as in Mocha and Vitest.

The same holds for a hook the framework skipped because of a failure, as both frameworks skip a suite's remaining `before` (or a test's remaining `beforeEach`) hooks after one fails, and the suites nested in it. An `after` hook knows its suite's `before` hooks stopped at a failure when its internal `before` hook (see [`HookOrderError`](#hookordererror)) didn't run. An `afterEach` hook chained from another hook registers an internal `beforeEach` hook in the same way, which records each test whose `beforeEach` hooks reached it.

A skipped `done`-style callback has `done` called for it.

### Suites run again

A framework may run the same suites again in one process, as Mocha does when `run()` is called again on an instance kept with `cleanReferencesAfterRun(false)` (StrykerJS runs every mutant that way). Each run of a `before` or `after` hook makes a new context, so the hooks and tests chained from it get that run's context, and an `after` hook chained from it cleans up what that run made, never an earlier run's. Scope is checked per run in the same way: an `after` hook chained from a nested suite's `after` hook needs that hook to have run since its own suite started, in this run.

### `HookContextError`

Fails a hook that returns anything but a plain object (prototype `Object.prototype` or `null`), `undefined` or `null`. Only a plain object's own properties are merged into the context, so a class instance's methods or an array's items would be typed on the context but missing from it.

### Types

`Chain`, `ChainEntrypoints`, `ChainHook`, `ChainTest`, `ChainFramework`, `ChainNames`, `ChainSuite`, `NativeMethod`, `NativeMethods`, `NativeMethodWithModifiers` and `UserCallback` describe the framework side. `EmptyContext`, `AllowableAdditionalContext` (`object | null | undefined | void`), `CheckedAdditionalContext<Additional>` and `MergeContext<Existing, Additional>` are the types framework packages use to type the context: merging an object replaces the keys it has, value and type, as a spread does, and any other value leaves the context unchanged. A key the object may leave out has either type. Intersect a hook callback's return type with `CheckedAdditionalContext` to make returning an array, function, `Map`, `Set`, `Date` or `RegExp`, or a `Promise` of one or of a primitive, a type error. A `Promise` of a primitive is an `object`, so `AllowableAdditionalContext` alone accepts it.

## Also See

- [mocha-chain](https://www.npmjs.com/package/mocha-chain)
- [vitest-chain](https://www.npmjs.com/package/vitest-chain)
