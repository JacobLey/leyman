---
description: Break a circular dependency by deferring one side.
---

# Circular dependencies

When two values depend on each other, neither can be built first. Haywire refuses to build them, and `container.check()` reports the cycle.

Circular dependencies are best avoided, but when one can't be, break it by **deferring** one side. Mark the dependency with `.deferred()`, which changes its type from `T` to `Promise<T>`. The dependent is built first, and receives a promise that resolves once the other side is built:

```ts
import { bind, createContainer, createModule, identifier } from 'haywire';

class Chicken {
    constructor(public readonly egg: Egg) {}
}
class Egg {
    chicken?: Chicken;

    constructor(chicken: Promise<Chicken>) {
        void chicken.then(resolved => {
            this.chicken = resolved;
        });
    }
}

const container = createContainer(
    createModule(bind(Chicken).withDependencies([Egg]).withConstructorProvider()).addBinding(
        bind(Egg).withDependencies([identifier(Chicken).deferred()]).withConstructorProvider()
    )
);

const chicken = container.get(Chicken);
```

Deferred ids work in synchronous containers too. Internally, the container does roughly this:

```ts
class Chicken {
    constructor(public readonly egg: Egg) {}
}
class Egg {
    constructor(chicken: Promise<Chicken>) {}
}
// ---cut---
const getChicken = () => {
    const { promise, resolve } = Promise.withResolvers<Chicken>();
    // Chicken hasn't started building when Egg is built
    const egg = new Egg(promise);
    const chicken = new Chicken(egg);
    resolve(chicken);
    return chicken;
};
```

The promise resolves before `get()` or `getAsync()` returns. Callbacks chained on it with `.then()` may not have run yet, so don't rely on them having finished.

A deferred id can also be a [supplier](/packages/haywire/guides/suppliers): a promise that resolves to the supplier.

## Cycles through a supplier

A deferred id doesn't break a cycle that closes through a supplier on its own: each call to the supplier builds the cycle again. `container.check()` accepts such a cycle only when it reuses a value the request already built: when a binding on the cycle is a singleton, or is request-scoped and every supplier on the cycle has `propagateScope: true`.

```ts
import { bind, createContainer, createModule, identifier, singletonScope } from 'haywire';

class Parent {
    constructor(public readonly child: Promise<Child>) {}
}
class Child {
    constructor(public readonly parent: Parent) {}
}

const container = createContainer(
    createModule(
        bind(Parent)
            .withDependencies([identifier(Child).deferred()])
            .withConstructorProvider()
            .scoped(singletonScope)
    ).addBinding(
        bind(Child)
            .withDependencies([identifier(Parent).supplier('async')])
            .withAsyncProvider(async getParent => new Child(await getParent()))
    )
);

const parent = await container.getAsync(Parent);
```

`getParent()` is called here while the parent's deferred dependency is still being built, and gets the parent anyway: a supplier doesn't wait for deferred dependencies.

### Calling the supplier in the provider

A provider that keeps such a supplier, and leaves calling it for later, has nothing to watch for. One that calls it while it runs asks for the very value it is building:

- A sync supplier has nothing to return, and throws a `HaywireNotCreatedYetError` that names the path back to the value.
- An async supplier starts once a sync provider has returned, and gets its value. If the provider fails, so does the supplier.
- An async provider that awaits the supplier never finishes, as the two wait for each other.

An `eagerRequestScope` value, or one it depends on, shouldn't call a supplier that leads back to it at all. Every request starts by building the eager value, which starts another request, without end.

## When a deferred dependency fails

A value is handed out as soon as its provider has returned, which can be before its deferred dependencies are built. A second dependent, a concurrent request for the same singleton, or a supplier called at that moment may all get it then.

- `getAsync()` waits before it returns for every deferred dependency its value relies on, including one that another request is building. If one fails, it rejects.
- A supplier doesn't wait, since it may be called while building the very thing it would wait for. The deferred promise in what it returns can still reject.

When a deferred dependency fails, the value it was for isn't kept, nor is anything built from it, and the next request builds them again.

::: danger Never wait for a deferred dependency in its provider
The promise resolves only after the provider returns, so a provider that awaits it never
finishes. Nor does one that awaits an async supplier [that leads back to it](#calling-the-supplier-in-the-provider).
Haywire can't detect this.

```ts
import { bind, identifier } from 'haywire';

class Chicken {
    constructor(public readonly egg: Egg) {}
}
class Egg {
    constructor(public readonly chicken: Chicken) {}
}
// ---cut---
bind(Egg)
    .withDependencies([identifier(Chicken).deferred()])
    .withAsyncProvider(async chicken => new Egg(await chicken)); // Never resolves
```

:::

::: warning Not checked by types
Types can't detect a cycle. `container.check()` can, so [call it in a test](/packages/haywire/guides/testing).
:::
