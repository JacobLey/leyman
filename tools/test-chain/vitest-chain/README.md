<div style="text-align:center">

# vitest-chain

Vitest hooks that return typed context to the tests that use it, instead of `let` variables.

[![npm package](https://badge.fury.io/js/vitest-chain.svg)](https://www.npmjs.com/package/vitest-chain)
[![License](https://img.shields.io/npm/l/vitest-chain.svg)](https://github.com/JacobLey/leyman/blob/main/tools/test-chain/vitest-chain/LICENSE)

</div>

Setting up fresh state in a `beforeEach` usually means assigning it to a `let` variable in the suite, which is typed `T | undefined` and asserted to be set in every test, or typed `T` though nothing checks that it's set.

`vitest-chain` wraps Vitest's hooks so they can return that state instead. The object a hook returns is passed to the hooks and tests chained from it, merged with what earlier hooks returned, and fully typed. Chained callbacks still receive Vitest's own arguments (like the test context) after it, and you can mix native Vitest calls into the same suite.

It is the Vitest version of [mocha-chain](https://www.npmjs.com/package/mocha-chain), and chains hooks the same way. Its functions follow Vitest rather than Mocha, so mocha-chain code doesn't port as is:

- `beforeAll` and `afterAll` in place of Mocha's `before` and `after`, and only Vitest's names: `describe`/`suite` and `test`/`it`, none of Mocha's aliases (`suiteSetup`, `setup`, `teardown`, `suiteTeardown`, `context`, `specify`, `xit`, `xdescribe`).
- Hooks take a callback and a timeout, with no title. Tests and suites take a name, a callback, and Vitest's options.
- No `done` callback and no Mocha `this`: callbacks receive Vitest's arguments, such as the test context, after the chain's context.
- A `describe` callback may be async, as in Vitest.

It requires Vitest's `sequence.hooks: 'list'` (see [Usage](#usage)). Context only flows forward, and Vitest's default (`'stack'`) runs `afterEach` and `afterAll` hooks in reverse. Under it, nothing fails until an after hook is chained from another after hook, which then runs first and fails with `HookOrderError`, so a missing setting can go unnoticed for a while.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/vitest-chain/). For more on the problem, see [WHY-MOCHA-CHAIN.md](https://github.com/JacobLey/leyman/blob/main/tools/test-chain/mocha-chain/WHY-MOCHA-CHAIN.md).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
- [Also See](#also-see)

## Install

```sh
npm i --save-dev vitest-chain vitest
```

ESM only, for Node.js 22.12 or later. `vitest` (4.1 or later) is a required peer dependency.

## Example

<!-- twoslash
interface User {
    id: string;
}
declare function connect(): Promise<{
    createUser: () => Promise<User>;
    findUser: (id: string) => Promise<User | null>;
    deleteUser: (id: string) => Promise<void>;
    disconnect: () => Promise<void>;
}>;
-->

```ts
import { beforeAll, describe } from 'vitest-chain';
import { expect } from 'vitest';

describe('Example Database Test', () => {
    const withDb = beforeAll(async () => {
        const db = await connect();
        return { db };
    });

    const withUser = withDb.beforeEach(async ({ db }) => {
        const user = await db.createUser();
        return { user };
    });

    withUser.test('Finds user', async ({ db, user }) => {
        expect(await db.findUser(user.id)).toEqual(user);
    });

    withUser.afterEach(async ({ db, user }) => {
        await db.deleteUser(user.id);
    });

    withDb.afterAll(async ({ db }) => {
        await db.disconnect();
    });
});
```

## Usage

`vitest-chain` is an ESM package that wraps vitest's native methods (a peer dependency). It is the vitest equivalent of [mocha-chain](https://www.npmjs.com/package/mocha-chain), and [WHY-MOCHA-CHAIN.md](https://github.com/JacobLey/leyman/blob/main/tools/test-chain/mocha-chain/WHY-MOCHA-CHAIN.md) explains the problem both solve.

Native vitest methods and `vitest-chain` methods can be mixed in the same suite.

Vitest's own [fixtures](https://vitest.dev/guide/test-context) (`test.extend`) also pass typed state to tests, once per test, file or worker (`scope`), with the cleanup next to the setup. A fixture is only set up for the tests that use it, and importing the extended `test` is all it takes to share it between files. Prefer them for a project that only uses Vitest and has state each test picks from. `vitest-chain` suits setup that has an order: steps that build on each other for a suite and the suites nested in it, run for every test there whether or not it names them. It also suits tests moving from Mocha, or a repository with both.

Hooks must run in the order they're registered. Context flows forward from one hook to the next, but vitest's default `sequence.hooks` (`"stack"`) runs `afterEach`/`afterAll` in reverse, so set it to `"list"`. Without it, a suite with a single `afterEach` still passes, and only an after hook chained from another after hook fails, with `HookOrderError`:

```ts
// vitest.config.ts
export default {
    test: {
        sequence: { hooks: 'list' },
    },
};
```

A hook or test chained from a hook whose context isn't available to it fails with `HookOrderError`, instead of waiting for that context or receiving another suite's. That is a hook that runs before the one it is chained from, or a handle used outside the suite that declares its hook (and suites nested in it), such as in a sibling suite. The one exception is an `afterAll` chained from a nested suite's `afterAll`, in the parent suite: the parent's `afterAll` hooks run once the nested suite's have. The message names the hook, and the error's `cause` shows where it is declared.

`HookOrderError` and `HookContextError` are exported from `vitest-chain`, for `instanceof` checks.

## API

Each hook returns an object of chained hooks/tests, which receive the merged context returned by all previous hooks in the chain as their first parameter. Returning nothing (`undefined` or `null`) leaves the context unchanged.

A hook returns a plain object, a `Promise` of one, or nothing. Only the object's own enumerable properties are copied into the context, so return `{ db }` rather than a class instance (`return db`), whose methods would be missing from the context. A number, string or boolean is a type error, and so is an array, function, `Map`, `Set`, `Date` or `RegExp`, or a `Promise` of any of these. Types can't tell a class instance from a plain object either, so a hook that returns one (or any object whose prototype isn't `Object.prototype` or `null`) fails with `HookContextError` too. A hook written as an arrow function without braces (`beforeEach(() => db.clear())`) returns whatever that call returns, and merges it, so use braces when the hook shouldn't add context. With braces left out, `beforeEach(() => db.insert(user))` is a type error when `insert` resolves to a boolean. If two hooks return the same key, the later value replaces the earlier, and has the later type.

A test may return anything, as in Vitest, which awaits a promise and ignores any other value, so an expression body such as `({ list }) => expect(list).toHaveLength(3)` is a valid test.

Each test gets a shallow copy of the context, so reassigning a key in one test does not affect others, while objects inside it, like `db`, are shared.

Top-level ("entrypoint") hooks/tests receive vitest's native arguments. Chained hooks/tests receive the context, followed by vitest's native arguments.

| Method                         | Chains into                                                     | Native arguments   |
| ------------------------------ | --------------------------------------------------------------- | ------------------ |
| `beforeAll(fn)`                | `beforeAll`, `beforeEach`, `test`/`it`, `afterEach`, `afterAll` | `(context, suite)` |
| `beforeEach(fn)`               | `beforeEach`, `test`/`it`, `afterEach`                          | `(testContext)`    |
| `test(name, fn)` / `it`        | —                                                               | `(testContext)`    |
| `afterEach(fn)`                | `afterEach`                                                     | `(testContext)`    |
| `afterAll(fn)`                 | `afterAll`                                                      | `(context, suite)` |
| `describe(name, fn)` / `suite` | —                                                               | —                  |

Hooks, tests and suites also take vitest's own options in vitest's own places: `beforeAll(fn, timeout)`, `test(name, fn, timeout)`, and `test(name, options, fn)` or `describe(name, options, fn)` with `timeout`, `retry`, `concurrent`, `skip` and the rest. So a hook that starts a container can have longer than the others: `beforeAll(startDb, 60_000)`. A test without a callback is reported as still to be written.

`test` and `describe` also expose `.only` and `.skip`. There is no `.each`, `.for` or `.skipIf`: use vitest's own functions, or a loop, for those.

From Vitest 5, `vitest list` finds tests by reading the source, and only knows vitest's own names, so it leaves out chained ones (`withDb.test(...)`). `vitest list --no-static-parse` runs the files instead, and lists them all. Runs and filters by file, line or name aren't affected.

Declaring a hook, test, or suite while a hook/test is executing throws an error.

When a hook fails, vitest still runs the suite's `afterAll` hooks, and the `afterEach` hooks of a test whose `beforeEach` hook failed. `vitest-chain` runs them too, except the ones chained from the hook that failed: the context they're typed to receive doesn't exist, so they don't run, and vitest reports only the original failure. The same goes for hooks chained from a hook that vitest skipped because of the failure, such as a later `beforeAll` in the same suite, and for anything chained from those. So chain a cleanup from the hook that creates what it cleans up: `withDb.afterAll(({ db }) => db.disconnect())` still runs when a later hook chained from `withDb` fails.

## Also See

- [mocha-chain](https://www.npmjs.com/package/mocha-chain) — the same chaining for Mocha
- [test-chain-core](https://www.npmjs.com/package/test-chain-core) — framework-agnostic internals shared by both
