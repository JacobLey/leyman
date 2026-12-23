---
description: Chain Mocha hooks so each one passes typed context to the next, instead of sharing nullable variables.
---

# mocha-chain

<ProjectHeader />

A `beforeEach` hook is the usual place to create what each test needs, such as a database connection. The hook can't hand it to the test, so it goes in a `let` variable. You either type that variable as possibly missing and check it in every test, or type it as always set, which nothing checks.

Ideally the hook would just return it. With `mocha-chain` it does, and the tests chained from that hook receive it as their first parameter, fully typed.

```ts
class Counter {
    count = 0;
    increment(): number {
        return ++this.count;
    }
}
// ---cut---
import { expect } from 'chai';
import { beforeEach, suite } from 'mocha-chain';

suite('Counter', () => {
    const withCounter = beforeEach(() => ({ counter: new Counter() }));

    withCounter.test('counts from one', ({ counter }) => {
    //                                     ^?
        expect(counter.increment()).to.equal(1);
    });
});
```

`counter` is typed `Counter` in every test (not `Counter | undefined`), and each test gets a new one.

**[Get started →](/packages/mocha-chain/getting-started)**

## Features

- A hook returns an object, and the hooks and tests chained to it receive it as their first parameter, merged with what earlier hooks returned.
- Each test gets its own shallow copy of the context, from the hooks that ran for it.
- Every function calls Mocha's own, so `this.timeout()`, `.only()`, `.skip()`, retries and reporters all work, and you can mix in native Mocha calls.
- A test or hook declared inside another test or hook throws, where Mocha would silently ignore it.
- `afterEach` and `after` receive what setup returned, so cleanup is typed too.
- [vitest-chain](/packages/vitest-chain/) chains Vitest's hooks the same way.

## Compared to

- Plain Mocha: a `let` variable assigned in `beforeEach` is typed `T | undefined` and asserted non-null in every test, or typed `T` though nothing checks that it's set. See [Why mocha-chain](/packages/mocha-chain/why).
- [mocha-typescript](https://www.npmjs.com/package/mocha-typescript) and similar class-based wrappers give tests typed fields through decorators and class instances. mocha-chain keeps Mocha's functional style, and needs no decorators.
- Vitest's [test context](https://vitest.dev/guide/test-context) (`test.extend`) types fixtures for Vitest. [vitest-chain](/packages/vitest-chain/) brings the hook-based style to Vitest instead.

## Related

<ProjectRelated />
