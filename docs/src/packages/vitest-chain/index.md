---
description: Chain Vitest hooks so each one passes typed context to the next. The Vitest version of mocha-chain.
---

# vitest-chain

<ProjectHeader />

Chain Vitest hooks so each one passes typed context to the next. It chains hooks like [mocha-chain](/packages/mocha-chain/), with functions that follow Vitest's: `beforeAll`/`afterAll`, no hook titles, no `done`, and Vitest's arguments after the context. It requires Vitest's `sequence.hooks: 'list'`.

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

[Why mocha-chain](/packages/mocha-chain/why) explains the problem both solve, and [Chaining hooks](/packages/mocha-chain/guides/chaining) how chains work. Both apply to vitest-chain, with `beforeAll` and `afterAll` for Mocha's `before` and `after`.

## Compared to

Vitest's [test context](https://vitest.dev/guide/test-context) can be extended with typed fixtures (`test.extend`), which are set up per test, on demand. vitest-chain uses hooks instead, so the same code works across Mocha and Vitest, and once-per-suite setup (`beforeAll`) can pass context as well.

## Related

<ProjectRelated />
