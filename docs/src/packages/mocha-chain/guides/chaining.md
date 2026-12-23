---
description: Which mocha-chain and vitest-chain hooks can follow which, how context merges, and when each hook runs.
---

# Chaining hooks

Every hook returns a handle with the hooks and tests that can follow it. A chained hook or test receives the context of every hook before it in the chain, merged into one object.

## What can follow what

A hook can only be followed by hooks that run after it, for the same tests:

| After \ Can chain | `before` | `beforeEach` | `test` | `afterEach` | `after` |
| ----------------- | :------: | :----------: | :----: | :---------: | :-----: |
| `before`          |    ✅    |      ✅      |   ✅   |     ✅      |   ✅    |
| `beforeEach`      |          |      ✅      |   ✅   |     ✅      |         |
| `afterEach`       |          |              |        |     ✅      |         |
| `after`           |          |              |        |             |   ✅    |

`suite` and `test` return nothing to chain. In [vitest-chain](/packages/vitest-chain/), `before` and `after` are `beforeAll` and `afterAll`.

So a value from `beforeEach` can never reach `after`, which runs once for the whole suite, and teardown hooks only see setup that ran for the same tests:

```ts
import { before } from 'mocha-chain';

before(() => ({ abc: 123 }))
    .beforeEach(({ abc }) => ({ efg: abc + 333 }))
    .test('Chained', ({ abc, efg }) => {
    //                       ^?
    });
```

## Branching

A handle can be chained more than once. Each chain is separate:

```ts
import { beforeEach, suite } from 'mocha-chain';

suite('Branches', () => {
    const withA = beforeEach(() => ({ a: 1 }));
    const withB = withA.beforeEach(() => ({ b: 2 }));

    // Gets `a` only: `withB`'s hook still runs (it is in the same suite), but its context isn't passed here
    withA.test('a', ({ a }) => {});
    withB.test('a and b', ({ a, b }) => {});
});
```

The chain only decides which context a hook or test receives. When hooks run is up to the framework, as usual: every `beforeEach` in a suite runs before each of its tests, chained or not, in the order they were declared.

## Suites

Hooks and chains cross into nested suites, as Mocha's hooks do. A hook declared in a nested suite only runs for that suite's tests:

```ts
import { beforeEach, suite } from 'mocha-chain';

suite('Outer', () => {
    const withUser = beforeEach(() => ({ user: { name: 'Ada', admin: false } }));

    suite('Admins', () => {
        const withAdmin = withUser.beforeEach(({ user }) => ({ admin: { ...user, admin: true } }));

        withAdmin.test('is an admin', ({ admin }) => {});
    });

    withUser.test('is not an admin', ({ user }) => {});
});
```

A field returned again replaces the earlier value, and its type. `withAdmin` could return `user` itself, and only the tests chained from it would see an admin.

## Sharing hooks between files

A hook belongs to the suite it's declared in, wherever the function that declares it comes from. So hooks several files need go in a function, which each suite calls:

```ts
interface Db {
    close: () => Promise<void>;
}
declare const connect: () => Promise<Db>;
// ---cut---
import { before, suite } from 'mocha-chain';

// In a module of its own
export const useDb = () => {
    const withDb = before(async () => ({ db: await connect() }));
    withDb.after(async ({ db }) => {
        await db.close();
    });
    return withDb;
};

suite('Users', () => {
    const withDb = useDb();

    withDb.test('starts empty', async ({ db }) => {});
});
```

Declared at the top level of that module instead, they would be root hooks of the first test file a process loads, as a module is only evaluated once. Mocha's `--parallel` runs several files in one process, and tests in all but the first would fail with `HookOrderError`.

## Failed hooks

When a hook fails, the framework still runs the suite's `after` hooks, and the `afterEach` hooks of a test whose `beforeEach` failed. Chained ones run too, unless they're chained from the hook that failed: the context they're typed to receive doesn't exist, so they don't run, and the framework reports only the original failure. The same goes for hooks chained from one the framework skipped because of the failure, such as a later `before` in the same suite.

A hook that times out has failed too, but may still finish. An `after` chained from it waits for that, to clean up what it made. If it never finishes, that `after` times out as well, with an error of its own.

So chain a cleanup from the hook that creates what it cleans up:

```ts
interface User {
    name: string;
}
interface Db {
    seedUsers: () => Promise<User[]>;
    deleteUsers: (users: readonly User[]) => Promise<void>;
    close: () => Promise<void>;
}
declare const connect: () => Promise<Db>;
// ---cut---
import { before, suite } from 'mocha-chain';

suite('Users', () => {
    const withDb = before(async () => ({ db: await connect() }));
    const withUsers = withDb.before(async ({ db }) => ({ users: await db.seedUsers() }));

    // Still runs if seeding the users fails
    withDb.after(async ({ db }) => {
        await db.close();
    });
    // Doesn't run if seeding the users fails, as there are no users to delete
    withUsers.after(async ({ db, users }) => {
        await db.deleteUsers(users);
    });
});
```

## Suites run again

One Mocha instance can run its suites more than once, when `run()` is called again (StrykerJS does that for every mutant). Each run of a `before` or `after` hook makes a new context, so the hooks and tests chained from it get that run's: in the example above, each run closes the connection it opened.

## Misplaced declarations

Declaring a test, hook or suite while a test or hook is running throws, failing the test it was declared in. Mocha would silently never run it.
