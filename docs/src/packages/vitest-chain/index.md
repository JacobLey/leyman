---
description: Chain Vitest hooks so each one passes typed context to the next. The Vitest version of mocha-chain.
---

# vitest-chain

<ProjectHeader />

A `beforeEach` hook is the usual place to create what each test needs, such as a database connection. The hook can't hand it to the test, so it goes in a `let` variable. You either type that variable as possibly missing and check it in every test, or type it as always set, which nothing checks.

Ideally the hook would just return it. With `vitest-chain` it does, and the tests chained from that hook receive it as their first parameter, fully typed.

It needs Vitest's [`sequence.hooks: 'list'`](/packages/vitest-chain/getting-started#run-hooks-in-order), so that hooks run in the order they are chained.

```ts
class Counter {
    count = 0;
    increment(): number {
        return ++this.count;
    }
}
// ---cut---
import { expect } from 'vitest';
import { beforeEach, describe } from 'vitest-chain';

describe('Counter', () => {
    const withCounter = beforeEach(() => ({ counter: new Counter() }));

    withCounter.test('starts at zero', ({ counter }) => {
        expect(counter.increment()).toBe(1);
    });
});
```

**[Get started →](/packages/vitest-chain/getting-started)**

## Features

- A hook's return value is passed to the hooks and tests chained to it, so test state doesn't have to be typed `T | undefined`.
- Chained callbacks receive the chain's context first, then Vitest's usual arguments, like the test context.
- Hooks, tests and suites take Vitest's options, such as a longer timeout for the hook that starts a database.
- Every function calls Vitest's own, and you can mix in native Vitest calls.
- A hook that runs before one it's chained to, or a handle used outside the suite that declares its hook, fails with `HookOrderError` instead of waiting for the context or getting another suite's.

## Coming from mocha-chain

vitest-chain chains hooks the same way as [mocha-chain](/packages/mocha-chain/), but its functions follow Vitest's, so tests don't move from one to the other unchanged:

- `beforeAll` and `afterAll` replace Mocha's `before` and `after`. Only Vitest's names exist, `describe` or `suite` and `test` or `it`, and none of Mocha's aliases.
- Hooks take a callback and a timeout, with no title.
- There is no `done` callback and no Mocha `this`. Callbacks receive Vitest's arguments, such as the test context, after the chain's context.
- A `describe` callback may be async, as in Vitest.

[Why mocha-chain](/packages/mocha-chain/why) explains the problem both solve, and [Chaining hooks](/packages/mocha-chain/guides/chaining) how chains work. Both apply to vitest-chain, with `beforeAll` and `afterAll` for Mocha's `before` and `after`.

## Compared to

Vitest's [test context](https://vitest.dev/guide/test-context) can be extended with typed fixtures (`test.extend`), and for many projects those are the better choice:

- A fixture is set up only for the tests that use it, unless it is `auto`. A hook runs for every test of its suite.
- It is set up once per test, file or worker, as its `scope` says, and cleans up where it is defined.
- Files share fixtures by importing the extended `test`.
- They need no other package, and no `sequence.hooks` setting.

vitest-chain is for setup that has an order, or belongs to part of a file: steps that build on each other, for a suite and the suites nested in it. The hooks read from top to bottom in the order they run, and each suite can add its own. It also makes tests that move from Mocha to Vitest, or a repository that has both, read alike.

## Related

<ProjectRelated />
