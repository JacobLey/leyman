<div style="text-align:center">

# mocha-chain

Mocha hooks that return typed context to the tests that use it, instead of `let` variables.

[![npm package](https://badge.fury.io/js/mocha-chain.svg)](https://www.npmjs.com/package/mocha-chain)
[![License](https://img.shields.io/npm/l/mocha-chain.svg)](https://github.com/JacobLey/leyman/blob/main/tools/test-chain/mocha-chain/LICENSE)

</div>

Mocha's `beforeEach` is the usual place to create fresh state for each test (a database connection, a Sinon stub). The hook has no way to hand that state to the test, though, so it gets assigned to a `let` variable in the suite. With TypeScript, that variable is typed `T | null` and asserted non-null in every test that uses it, or typed `T` though nothing checks that it's set.

`mocha-chain` wraps Mocha's hooks so they can return values instead. The object a hook returns is merged into a context, and the hooks and tests chained from that hook receive it as their first parameter, fully typed. Each test gets its own shallow copy of the context. `afterEach` and `after` receive it too, so teardown is typed as well.

Every function calls Mocha's own, so `this.timeout()`, `.only()`, `.skip()` and reporters work as usual, and you can mix native Mocha calls into the same suite. A test or hook declared inside another test or hook throws, where Mocha would silently ignore it.

For Vitest, use [vitest-chain](https://www.npmjs.com/package/vitest-chain), which chains hooks the same way. Its functions follow Vitest's, so code doesn't port between the two as is.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/mocha-chain/). For more on the problem and the design, see [WHY-MOCHA-CHAIN.md](https://github.com/JacobLey/leyman/blob/main/tools/test-chain/mocha-chain/WHY-MOCHA-CHAIN.md).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [Chaining hooks](#chaining-hooks)
- [API](#api)
  - [suite](#suitetitle-fn)
  - [before](#beforetitle-fn)
  - [beforeEach](#beforeeachtitle-fn)
  - [test](#testtitle-fn)
  - [afterEach](#aftereachtitle-fn)
  - [after](#aftertitle-fn)

## Install

```sh
npm i --save-dev mocha-chain mocha @types/mocha
```

`mocha-chain` is an ESM package for Node.js 22.12 or later, and must be imported (not required), so test files must be ES modules. It wraps mocha's native methods rather than replacing mocha, so `mocha` (11.1 or later) is a required peer dependency, and `@types/mocha` an optional one (for TypeScript). You can mix `mocha-chain` and native mocha calls in the same suite.

The package ships a skill for coding agents, `skills/mocha-chain/SKILL.md`, which covers chaining context and which hooks run for which tests. pnpm (12.11 or later) links it into your agent's skills once you approve it: `pnpm approve`, or `mocha-chain: { skills: true }` under `permissions` in `pnpm-workspace.yaml`.

## Example

<!-- twoslash
import { expect } from '@leyman/expect';
interface User {
    name: string;
}
declare function createFakeUserData(): User;
declare function connectToLocalDb(): Promise<{
    createTables: () => Promise<void>;
    populateData: () => Promise<void>;
    insert: (user: User) => Promise<boolean>;
    update: (user: User) => Promise<boolean>;
    delete: (user: User) => Promise<void>;
    clearData: () => Promise<void>;
    disconnect: () => Promise<void>;
}>;
-->

```ts
import { before, beforeEach, suite } from 'mocha-chain';

suite('Example Database Test', () => {

    // Optionally name hooks
    const withDb = before('Setup DB', async () => {
        const db = await connectToLocalDb();

        await db.createTables();

        return { db };
    });

    withDb.beforeEach(async ({ db }) => {
        // Both sync and async hooks supported!
        await db.populateData();
    });

    const withDbUser = withDb.beforeEach(() => {
        const user = createFakeUserData();
        // Merge `user` with existing `db`.
        return ({ user });
    });

    withDbUser.test('Can add user', async ({ db, user }) => {
        const success = await db.insert(user);
        expect(success).to.equal(true);
    });

    withDbUser.test('Cannot update user', async ({ db, user }) => {
        // This test uses the same `db` as the previous test,
        // but a new `user`!
        const success = await db.update({
            ...user,
            name: 'Johnny B. Goode',
        });
        expect(success).to.equal(false);
    });

    suite('User already exists', () => {

        // Just like normal mocha, this only runs for tests inside the suite
        withDbUser.beforeEach(async ({ db, user }) => {
            await db.insert(user);
        });

        withDbUser.test('Cannot re-add user', async ({ db, user }) => {
            const success = await db.insert(user);
            expect(success).to.equal(false);
        });

        withDbUser.test('Can update user', async ({ db, user }) => {
            const success = await db.update({
                ...user,
                name: 'Johnny B. Goode',
            });
            expect(success).to.equal(true);
        });
    });

    withDb.test.skip('Have not implemented yet', async ({ db }) => {
        const user = createFakeUserData();
        await db.delete(user);
    });

    withDb.afterEach(async ({ db }) => {
        // Successfully tear down data in a type safe way.
        await db.clearData();
    });

    withDb.after(async function ({ db }) {
        // Access the hook instance, just like mocha!
        this.timeout(1000);
        await db.disconnect();
    });
});
```

## Usage

`mocha-chain` exports hook and test methods that mirror mocha's API. Each method calls the native mocha equivalent under the hood, but extends it with context chaining: if a hook returns an object, all its keys are shallow-merged into a context object that is passed as a parameter to any chained hooks or tests.

Hooks and tests are chained by calling methods on the return value of a hook:

<!-- twoslash
import { expect } from '@leyman/expect';
import { beforeEach } from 'mocha-chain';
interface User {
    name: string;
}
declare function createFakeUserData(): User;
-->

```ts
const withUser = beforeEach(() => {
    return { user: createFakeUserData() };
});

// `user` is fully typed — no null assertions needed
withUser.test('User has a name', ({ user }) => {
    expect(user.name).to.be.a('string');
});
```

The context object passed to each hook or test is a **shallow clone** of the accumulated context, so reassigning a key in one test does not affect others. Objects inside it, like `db`, are shared.

A hook returns a plain object, a `Promise` of one, or nothing (`undefined`, `null` or a `Promise<void>`). Only the object's own enumerable properties are copied into the context, so return `{ db }` rather than a class instance (`return db`), whose methods would be missing from the context. A number, string or boolean is a type error, and so is an array, function, `Map`, `Set`, `Date` or `RegExp`, or a `Promise` of any of these. Types can't tell a class instance from a plain object either, so a hook that returns one (or any object whose prototype isn't `Object.prototype` or `null`) fails with `HookContextError` too (from [test-chain-core](https://www.npmjs.com/package/test-chain-core)). A hook written as an arrow function without braces (`beforeEach(() => db.clear())`) returns whatever that call returns, and merges it, so use braces when the hook shouldn't add context. With braces left out, `beforeEach(() => db.insert(user))` is a type error when `insert` resolves to a boolean.

If two hooks return the same key, the later value replaces the earlier, and has the later type.

A callback that declares a second parameter after the context gets mocha's `done` callback, as in mocha: `test('Name', (ctx, done) => { ... })`.

A test may return anything, as in mocha, which awaits a promise and ignores any other value, so an expression body such as `({ list }) => expect(list).to.have.length(3)` is a valid test. A test that declares `done` must not return a promise or another truthy value, which is a type error, and fails the test.

All mocha features are preserved: async callbacks, named hooks, `this` as the hook/test instance, `.only()`, `.skip()`, and tests with no callback yet, which mocha reports as pending.

`mocha-chain` also enforces that tests and hooks are not nested inside other tests or hooks. Native mocha silently ignores such nesting, while `mocha-chain` throws immediately, so the enclosing test fails.

A hook or test chained from a hook whose context isn't available to it fails with `HookOrderError`, instead of waiting for that context or receiving another suite's. That is a hook that runs before the one it is chained from, or a handle used outside the suite that declares its hook (and suites nested in it), such as in a sibling suite. The one exception is an `after` chained from a nested suite's `after`, in the parent suite: the parent's `after` hooks run once the nested suite's have. The message names the hook, and the error's `cause` shows where it is declared.

A hook belongs to the suite it is declared in, so one at the top level of a file is a root hook. In a module that several test files import, it belongs to the first of them that a process runs, as the module is only evaluated once: with `--parallel`, tests in the other files fail with `HookOrderError`. Export a function that declares the hooks instead, and call it in each suite: `const withDb = useDb();`.

When a hook fails, mocha still runs the suite's `after` hooks, and the `afterEach` hooks of a test whose `beforeEach` hook failed. `mocha-chain` runs them too, except the ones chained from the hook that failed: the context they're typed to receive doesn't exist, so they don't run, and mocha reports only the original failure. The same goes for hooks chained from a hook that mocha skipped because of the failure, such as a later `before` in the same suite, and for anything chained from those. A hook that times out has failed too, but it may still finish. An `after` chained from it waits for that, to clean up what it made, and when it never finishes times out as well, with an error of its own.

So chain a cleanup from the hook that creates what it cleans up: `withDb.after(({ db }) => db.close())` still runs when a later hook chained from `withDb` fails.

`HookOrderError` and `HookContextError` are exported from `mocha-chain`, for `instanceof` checks.

## Chaining hooks

Each hook can chain to a subset of other hooks. The table below shows which target hooks can be called on the return value of a source hook.

`suite` sets up hooks and tests but does not itself return chainable context. `test` can be called from hooks but does not return context to chain further.

| Source \ Target | `before` | `beforeEach` | `test` | `afterEach` | `after` |
| --------------- | :------: | :----------: | :----: | :---------: | :-----: |
| `before`        |    ✅    |      ✅      |   ✅   |     ✅      |   ✅    |
| `beforeEach`    |    ❌    |      ✅      |   ✅   |     ✅      |   ❌    |
| `afterEach`     |    ❌    |      ❌      |   ❌   |     ✅      |   ❌    |
| `after`         |    ❌    |      ❌      |   ❌   |     ❌      |   ✅    |

<!-- twoslash
import { expect } from '@leyman/expect';
import { before } from 'mocha-chain';
-->

```ts
before(() => {
    return { abc: 123 };
}).beforeEach(({ abc }) => {
    return { efg: abc + 333 };
}).test('Chained', ({ abc, efg }) => {
    expect(abc).to.equal(123);
    expect(efg).to.equal(456);
});
```

The chain only decides which context a test receives. Which hooks _run_ is up to Mocha, as usual, so every `beforeEach` in a suite runs before each of its tests, including tests chained from an earlier handle that never see its context. A hook whose side effects only some tests want (inserting rows, starting a server) belongs in a nested `suite` with those tests. See [Branching](https://jacobley.github.io/leyman/packages/mocha-chain/guides/chaining#branching).

A handle can be used inside nested suites, where a hook chained from it runs only for that suite's tests.

## API

### `suite(title, fn)`

Aliases: `describe`, `context`. Mirrors the mocha method of the same name.

**Parameters**

| Parameter | Type         | Default | Description                                                                                                                                                                            |
| --------- | ------------ | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`   | `string`     | —       | Required. Name of the suite.                                                                                                                                                           |
| `fn`      | `() => void` | —       | Required. Synchronous callback that registers hooks and tests. An async callback throws a `TypeError` ("Suite callback must be synchronous") when the file loads, and is a type error. |

`suite` does not return chainable context. Calling it inside a hook or test throws immediately.

Supports `.only()` and `.skip()` modifiers with the same parameters:

<!-- twoslash
import { describe, suite } from 'mocha-chain';
-->

```ts
suite.only('Only this suite runs', () => {});
describe.skip('This suite is skipped', () => {});
```

`xdescribe` is `suite.skip`, and `xit` is `test.skip`.

---

### `before(title?, fn)`

Alias: `suiteSetup`. Mirrors the mocha method of the same name.

Runs once at the start of the enclosing suite.

**Parameters**

| Parameter | Type                      | Default | Description                                                                                                       |
| --------- | ------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `title`   | `string`                  | —       | Optional. Name for the hook, shown in output on failure.                                                          |
| `fn`      | `(ctx) => object \| void` | —       | Required. The hook callback. May be async. If it returns an object, its keys are merged into the chained context. |

**Returns** a chainable handle. The context returned by this hook is accessible in chained `before`, `beforeEach`, `test`, `afterEach`, and `after` calls. When one Mocha instance runs its suites again (`run()` called again, as StrykerJS does for every mutant), the hook runs again, and what is chained from it gets that run's context, so an `after` hook cleans up what this run made.

<!-- twoslash
import { before, suiteSetup } from 'mocha-chain';
-->

```ts
before('Optional title', () => {});
suiteSetup(async () => {});
```

---

### `beforeEach(title?, fn)`

Alias: `setup`. Mirrors the mocha method of the same name.

Runs before every test in the enclosing suite.

**Parameters**

| Parameter | Type                      | Default | Description                                                                                                       |
| --------- | ------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `title`   | `string`                  | —       | Optional. Name for the hook.                                                                                      |
| `fn`      | `(ctx) => object \| void` | —       | Required. The hook callback. May be async. If it returns an object, its keys are merged into the chained context. |

**Returns** a chainable handle. The context returned by this hook is accessible in chained `beforeEach`, `test`, and `afterEach` calls.

---

### `test(title, fn)`

Aliases: `it`, `specify`. Mirrors the mocha method of the same name.

Runs the actual test.

**Parameters**

| Parameter | Type            | Default | Description                                |
| --------- | --------------- | ------- | ------------------------------------------ |
| `title`   | `string`        | —       | Required. Name of the test.                |
| `fn`      | `(ctx) => void` | —       | Required. The test callback. May be async. |

`test` does not return chainable context.

Supports `.only()` and `.skip()` modifiers:

<!-- twoslash
import { it, test } from 'mocha-chain';
-->

```ts
test.only('Only this test runs', () => {});
it.skip('This test is skipped', () => {});
```

---

### `afterEach(title?, fn)`

Alias: `teardown`. Mirrors the mocha method of the same name.

Runs after every test in the enclosing suite, even if the test or a `beforeEach` hook fails, unless it is chained from a hook that failed or was skipped (see [Usage](#usage)).

**Parameters**

| Parameter | Type                      | Default | Description                                                                                                       |
| --------- | ------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `title`   | `string`                  | —       | Optional. Name for the hook.                                                                                      |
| `fn`      | `(ctx) => object \| void` | —       | Required. The hook callback. May be async. If it returns an object, its keys are merged into the chained context. |

**Returns** a chainable handle. The context returned by this hook is accessible in chained `afterEach` calls only.

---

### `after(title?, fn)`

Alias: `suiteTeardown`. Mirrors the mocha method of the same name.

Runs once at the end of the enclosing suite, even if a test or a `before` hook fails, unless it is chained from a hook that failed or was skipped (see [Usage](#usage)).

**Parameters**

| Parameter | Type                      | Default | Description                                                                                                       |
| --------- | ------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `title`   | `string`                  | —       | Optional. Name for the hook.                                                                                      |
| `fn`      | `(ctx) => object \| void` | —       | Required. The hook callback. May be async. If it returns an object, its keys are merged into the chained context. |

**Returns** a chainable handle. The context returned by this hook is accessible in chained `after` calls only.

<!-- twoslash
import { after, suiteTeardown } from 'mocha-chain';
-->

```ts
after('Optional title', () => {});
suiteTeardown(async () => {});
```
