<div style="text-align:center">

# haywire

Dependency injection for TypeScript that checks the wiring at compile time, without decorators or reflect-metadata.

[![npm package](https://badge.fury.io/js/haywire.svg)](https://www.npmjs.com/package/haywire)
[![License](https://img.shields.io/npm/l/haywire.svg)](https://github.com/JacobLey/leyman/blob/main/tools/haywire/LICENSE)

</div>

With dependency injection, a class takes what it needs (a logger, a database client) as constructor parameters, and a container builds those dependencies and passes them in. Most JavaScript containers only find out that a dependency was never registered when they try to build it, at runtime.

`haywire` is a dependency injection library that tracks every binding and dependency in TypeScript's types. A missing dependency, a second binding for the same id, the wrong id passed to `container.get()`, or a nullable value passed to a parameter that isn't nullable all fail to compile, so a container that compiles has a binding for everything it needs.

It is plain constructor injection, with no decorators, `experimentalDecorators` or `reflect-metadata`, so it works with private fields and in plain JavaScript too. Dependencies are identified by ids made with `identifier<T>()` rather than by strings, and two dependencies of the same type (say a database URL and password, both `string`) are told apart by a name that is part of the id's type, with `.named()`.

It has:

- Singleton, request and transient scopes.
- Async initialization, for the bindings that opt into it.
- Circular dependencies, when you declare them.
- Runtime values (like an HTTP request) supplied per call.
- Disposing what the container created, with `await using`.

Modules don't change once created, and containers share no global registry, so each test can build its own container and swap in fakes with `replaceBinding()`, which is type-checked as well.

Some mistakes can't be caught by types, like a circular dependency with no deferred side, or a sync supplier of an async value. `container.check()` finds those without building anything, so call it in a test.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/haywire/). For the full motivation and requirements, see [WHY-HAYWIRE.md](https://github.com/JacobLey/leyman/blob/main/tools/haywire/WHY-HAYWIRE.md).

## Contents

- [Install](#install)
- [Example](#example)
- [Concepts](#concepts)
  - [Type tracking](#type-tracking)
  - [Binding an implementation to an id](#binding-an-implementation-to-an-id)
  - [Scopes](#scopes)
  - [Supplying a value](#supplying-a-value)
  - [Circular dependencies](#circular-dependencies)
  - [Lists](#lists)
  - [Collecting bindings in modules](#collecting-bindings-in-modules)
  - [Requesting instances from a container](#requesting-instances-from-a-container)
  - [Replacing bindings in tests](#replacing-bindings-in-tests)
  - [Combining containers with dynamic runtime values](#combining-containers-with-dynamic-runtime-values)
  - [Disposing containers](#disposing-containers)
  - [Debugging a container](#debugging-a-container)
  - [Typescript configuration](#typescript-configuration)
- [Upgrading to 2.0](#upgrading-to-20)
- [API](#api)
- [Compared to alternatives](#compared-to-alternatives)
- [Also See](#also-see)

## Install

```sh
npm i haywire
```

Haywire is an ESM package for Node.js 24 or later. It _must_ be imported; from CommonJS, use a dynamic import: `const { bind } = await import('haywire');`.

It works in plain JavaScript with no build step, though the compile-time checks need TypeScript. It has one runtime dependency (`p-defer`) and no peer dependencies. With TypeScript, turn on `strict` and `exactOptionalPropertyTypes` (see [Typescript configuration](#typescript-configuration)).

## Example

Name each dependency with an id, bind each id to how it is built, collect the bindings in a module, and get instances from a container:

```ts
import { bind, createContainer, createModule, identifier, singletonScope } from 'haywire';

interface ILogger {
    info(message: string): void;
}
const loggerId = identifier<ILogger>();
const dbUrlId = identifier<string>().named('dbUrl');

// A class is its own id
class UserService {
    constructor(
        private readonly logger: ILogger,
        private readonly dbUrl: string
    ) {}

    connect(): void {
        this.logger.info(`Connecting to ${this.dbUrl}`);
    }
}

const appModule = createModule(bind(loggerId).withFactory(() => console).scoped(singletonScope))
    .addBinding(bind(dbUrlId).withInstance('postgres://localhost/app'))
    .addBinding(bind(UserService).withDependencies([loggerId, dbUrlId]).withConstructorProvider());

const container = createContainer(appModule);

const userService = container.get(UserService);
userService.connect();
```

The [Getting started](https://jacobley.github.io/leyman/packages/haywire/getting-started) guide goes through these steps one at a time.

## Concepts

Each of these has a guide on the docs site, with more examples. What follows is the short form, with the rules that are easy to miss.

### Type tracking

Types don't exist at runtime, so Haywire needs a value to stand for each one. A class is its own id. For an interface, a primitive or any other type, make one with `identifier<T>()`.

- Create each id once, and import it wherever it is needed. `identifier<T>()` returns a new id every time, and TypeScript can't tell two `identifier<number>()` calls apart, so a second one compiles and then isn't found at runtime.
- Two ids of the same type are told apart by `.named()`, with a literal string or a `unique symbol`. The string in `identifier<string>('dbUrl')` only labels the id in error messages, so two such ids still count as the same one, and binding both fails as already bound.
- TypeScript compares classes by their members, so two classes with the same ones, such as two empty classes, count as one id. Binding both fails as already bound, and requesting one when only the other is bound compiles, then throws. A `#private` field in either tells them apart, and so does a `.named()` id.

### Binding an implementation to an id

A binding lists the ids it depends on, and has a provider that receives their values in the same order. Haywire never infers a constructor or an implementation. The two are checked against each other, whichever comes first:

<!-- twoslash
// @errors: 2345
import { identifier } from 'haywire';
interface ILogger {
    info(message: string): void;
}
interface IDatabase {
    getRowById(table: string, id: number): unknown;
}
declare class Database implements IDatabase {
    constructor(url: string, logger: ILogger);
    getRowById(table: string, id: number): unknown;
}
declare class UserService {
    constructor(database: IDatabase, logger?: ILogger);
}
declare const loadSecret: (name: string) => Promise<string>;
const loggerId = identifier<ILogger>();
const databaseId = identifier<IDatabase>();
const dbUrlId = identifier<string>().named('dbUrl');
const dbPasswordId = identifier<string>().named('dbPassword');
-->

```ts
import { bind } from 'haywire';

// An interface, bound to the class that implements it
bind(databaseId)
    .withDependencies([dbUrlId, loggerId])
    .withProvider((url, logger) => new Database(url, logger));

// A class whose constructor takes the dependencies. The optional `logger` accepts `undefined`
bind(UserService).withDependencies([databaseId, loggerId.undefinable()]).withConstructorProvider();

// Values without dependencies
bind(loggerId).withFactory(() => console);
bind(dbPasswordId).withAsyncFactory(async () => loadSecret('db-password'));

// Type error: `database` can't be null
bind(UserService).withConstructorProvider().withDependencies([databaseId.nullable(), loggerId]);
```

An id's value is never `null` or `undefined` unless it is marked with `.nullable()` or `.undefinable()`. A provider that returns one anyway, such as an environment variable that isn't set, makes the request throw rather than passing it on.

See [Bindings](https://jacobley.github.io/leyman/packages/haywire/getting-started#bindings).

### Scopes

`.scoped()` sets how often a value is built. The default is `transientScope`.

| Scope                  | A new value is built                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `transientScope`       | For every dependent.                                                                                   |
| `singletonScope`       | Once per container, the first time it is needed.                                                       |
| `eagerSingletonScope`  | Once per container, when it is preloaded.                                                              |
| `requestScope`         | Once per request, shared by everything built during it. A request is one `get()` or `getAsync()` call. |
| `eagerRequestScope`    | Once per request, at the start of it.                                                                  |
| `isolatedRequestScope` | Once per request, and once per call to a supplier that continues the request.                          |

- A request isn't an HTTP request. For values shared across one of those, create [a container per request](#combining-containers-with-dynamic-runtime-values) and use `singletonScope`.
- A singleton that depends on a request-scoped value keeps the one from the request that first built it. An eager singleton is built in a request of its own.
- A transient value on a [cycle](#circular-dependencies) is built once for the cycle, which is how the cycle ends.

See [Scopes](https://jacobley.github.io/leyman/packages/haywire/guides/scopes).

### Supplying a value

To build a value on demand, depend on a supplier of it. `id.supplier()` changes the dependency from `T` to `() => T`, and `id.supplier('async')` to `() => Promise<T>`:

<!-- twoslash
import { bind, identifier } from 'haywire';
-->

```ts
const messageId = identifier<string>().named('messageId');
bind(messageId).withFactory(() => crypto.randomUUID());

class MessageHandler {
    constructor(private readonly nextId: () => string) {}

    handle(message: string) {
        return { id: this.nextId(), message };
    }
}
bind(MessageHandler).withDependencies([messageId.supplier()]).withConstructorProvider();
```

- Each call is a new request. Pass `{ sync, propagateScope: true }` to continue the request that built the dependent, and share its request-scoped values.
- A sync supplier can't wait for a promise, so what it builds must be synchronous, or already built by an eager scope. Types can't check that, but [`container.check()`](#requesting-instances-from-a-container) does. An async supplier is always safe.

In Guice and Dagger this is a `Provider<T>`. In Haywire, a provider is the function that builds a value. See [Suppliers](https://jacobley.github.io/leyman/packages/haywire/guides/suppliers).

### Circular dependencies

When two values depend on each other, neither can be built first. Break the cycle by marking one side `.deferred()`, which changes the dependency from `T` to `Promise<T>`:

<!-- twoslash
import { bind, identifier } from 'haywire';
-->

```ts
class Chicken {
    constructor(private readonly egg: Egg) {}
}
class Egg {
    chicken?: Chicken;

    constructor(chicken: Promise<Chicken>) {
        void chicken.then(resolved => {
            this.chicken = resolved;
        });
    }
}

bind(Chicken).withDependencies([Egg]).withConstructorProvider();
bind(Egg).withDependencies([identifier(Chicken).deferred()]).withConstructorProvider();
```

- Types can't detect a cycle, but `container.check()` does. It fails on one with no deferred side. A supplier alone doesn't break a cycle, and one that also closes through a supplier must reuse a value that is already built, such as a singleton.
- **Never wait for a deferred dependency in its provider.** The promise only resolves after the provider returns, so a provider that awaits it never finishes, and Haywire can't detect that. The same goes for awaiting an async supplier that leads back to the provider.
- **What a supplier returns can hold a deferred promise that still rejects.** `getAsync()` waits for every deferred dependency its value relies on, and rejects if one fails. A supplier doesn't promise that, since it may be called while building the very thing it would wait for.
- When a deferred dependency fails, the value it was for isn't kept, nor is anything built from it, and the next request builds them again.

See [Circular dependencies](https://jacobley.github.io/leyman/packages/haywire/guides/circular-dependencies) for cycles through suppliers, and when a value is handed out.

### Lists

Most ids have exactly one binding. Mark an id with `.list()` to let many bindings add to one array, such as a set of plugins:

<!-- twoslash
import { bind, createContainer, createModule, identifier } from 'haywire';
interface Plugin {
    name: string;
}
-->

```ts
const pluginId = identifier<Plugin>().list();

const container = createContainer(
    createModule(bind(pluginId).withFactory(() => ({ name: 'logging' })))
        // Returns several elements, or none
        .addBinding(bind(pluginId.list('multi')).withFactory(() => [{ name: 'auth' }, { name: 'cache' }]))
);

container.get(pluginId); // [{ name: 'logging' }, { name: 'auth' }, { name: 'cache' }]
```

Elements come in the order their bindings were added. `nullable()` applies to each element, and one nullable binding makes the whole list nullable. See [Lists](https://jacobley.github.io/leyman/packages/haywire/guides/lists).

### Collecting bindings in modules

A module is an immutable collection of bindings, as in Guice, and not an ES module. `createModule(binding)` starts one, and `addBinding()` and `mergeModule()` return a new module with more. It can be incomplete, so an app can be split into modules and put together in any order.

Each id gets one binding, except for lists. Adding a second one is a compile error and throws, and so does replacing one that isn't there. It is also a compile error to merge a binding that may be `null` with a dependent that needs a value.

### Requesting instances from a container

`createContainer(module)` compiles once every dependency is bound. When all bindings are synchronous the container has `get()` and `getAsync()`, and otherwise only `getAsync()`. Two containers made from the same module have their own singletons.

A container goes through four stages. Each one runs those before it first, and its result is kept:

1. `check()` finds the mistakes that types can't: cycles without a deferred side, sync suppliers of async values, and disposers on anything but a singleton. It builds nothing, so **call it in a test**.
2. `wire()` links the bindings, so that requests are fast. Call it at startup.
3. `preloadAsync()`, or `preload()`, builds the eager singletons. Call it at startup. It builds real values, so it doesn't belong in a test of the wiring.
4. `getAsync(id)`, or `get(id)`, builds a value.

See [Containers](https://jacobley.github.io/leyman/packages/haywire/getting-started#containers).

### Replacing bindings in tests

`replaceBinding()` swaps a real implementation for a fake. It returns a new module, so the original is untouched for other tests:

<!-- twoslash
// @filename: app.ts
import { bind, createModule, identifier } from 'haywire';
export interface IDatabase {
    getRowById(table: string, id: number): unknown;
}
export const databaseId = identifier<IDatabase>();
class UserService {
    constructor(private readonly database: IDatabase) {}
}
export const appModule = createModule(
    bind(databaseId).withFactory((): IDatabase => ({ getRowById: () => null }))
).addBinding(bind(UserService).withDependencies([databaseId]).withConstructorProvider());
// @filename: index.ts
import type { IDatabase } from './app.js';
-->

```ts
import { bind, createContainer } from 'haywire';
import { appModule, databaseId } from './app.js';

const fakeDatabase: IDatabase = { getRowById: () => ({ id: 1 }) };

const container = createContainer(
    appModule.replaceBinding(bind(databaseId).withInstance(fakeDatabase))
);
```

The replacement is checked like any other binding. To the types, the replaced binding's dependencies stay required, and a module with an async binding stays async. See [Testing](https://jacobley.github.io/leyman/packages/haywire/guides/testing).

### Combining containers with dynamic runtime values

Some values only exist later, like the HTTP request being handled. `createContainerFactory()` takes a module with those still unbound. Check and wire it once, then bind the missing values for each request:

<!-- twoslash
import { bind, createModule, identifier } from 'haywire';
interface User {
    id: string;
}
class RequestHandler {
    constructor(private readonly user: User) {}
    handle() {
        return this.user.id;
    }
}
-->

```ts
import { createContainerFactory } from 'haywire';

const userId = identifier<User>();

const factory = createContainerFactory(
    createModule(bind(RequestHandler).withDependencies([userId]).withConstructorProvider())
);
factory.check();
factory.wire();

const handleRequest = (user: User) => {
    const container = factory.bindInstance(userId, user).toContainer();
    return container.get(RequestHandler).handle();
};
```

Each container has its own singletons, so here `singletonScope` means once per request. A factory can only be given instances, and not other bindings. See [Runtime values](https://jacobley.github.io/leyman/packages/haywire/guides/runtime-values), and [Web frameworks](https://jacobley.github.io/leyman/packages/haywire/guides/frameworks) for Hono, Fastify and Next.js.

### Disposing containers

`container.disposeAsync()` releases every singleton the container created, each before the ones it depends on. `await using` does the same. An instance is disposed with its own `Symbol.asyncDispose` or `Symbol.dispose` method, or by what you pass to `.withDisposer()`:

<!-- twoslash
import { bind, createContainer, createModule, identifier, singletonScope } from 'haywire';
import pg from 'pg';
-->

```ts
const poolId = identifier<pg.Pool>();

const container = createContainer(
    createModule(
        bind(poolId)
            .withFactory(() => new pg.Pool())
            .scoped(singletonScope)
            .withDisposer(pool => pool.end())
    )
);

// On shutdown
await container.disposeAsync();
```

- Only singletons are disposed. Request-scoped and transient values belong to whoever requested them, and a disposer on one fails `check()`.
- Values given to `withInstance()` or `bindInstance()` aren't disposed, unless you set a disposer on them.
- Once disposal starts, requests in progress finish and new ones throw, including those from suppliers.

See [Disposal](https://jacobley.github.io/leyman/packages/haywire/guides/disposal).

### Debugging a container

Errors name the bindings involved: which ones need a missing id, the chain from a sync supplier to the async value, and the path from the id you requested to the provider that failed. `container.toMermaid()` draws the dependency graph as a [Mermaid](https://mermaid.js.org/) flowchart, and `container.describe()` returns it as data. See [Debugging](https://jacobley.github.io/leyman/packages/haywire/guides/debugging).

### Typescript configuration

Haywire's checks are only tested with [`strict`](https://www.typescriptlang.org/tsconfig/#strict) and [`exactOptionalPropertyTypes`](https://www.typescriptlang.org/tsconfig/#exactOptionalPropertyTypes) on. Looser settings may work.

Let TypeScript infer the types of bindings, modules and containers. Their generics track what is bound, and aren't part of the API. Only `identifier<T>()` and the [exported types](https://jacobley.github.io/leyman/packages/haywire/reference/api#types) are meant to be written out.

## Upgrading to 2.0

An error thrown by a provider is now wrapped in a `HaywireProviderError`, with the original as its `cause`. Code that catches a provider's error by its type must check the `cause`, or create the container with `{ unsafeRawProviderErrors: true }` to keep the old behavior. See [Upgrading to 2.0](https://jacobley.github.io/leyman/packages/haywire/upgrading).

## API

The [API reference](https://jacobley.github.io/leyman/packages/haywire/reference/api) lists every method, option and type.

| Export                                                                                                                       | What it does                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [`identifier()`](https://jacobley.github.io/leyman/packages/haywire/reference/api#identifier)                                | Makes the id of a type or class.                                                |
| [`bind()`](https://jacobley.github.io/leyman/packages/haywire/reference/api#bind-idorclass)                                  | Starts a binding, with `with*()` methods for its dependencies and provider.     |
| [`createModule()`](https://jacobley.github.io/leyman/packages/haywire/reference/api#createmodule-binding)                    | Starts a module from a binding.                                                 |
| [`createContainer()`](https://jacobley.github.io/leyman/packages/haywire/reference/api#createcontainer-moduleorfactory)      | Makes a container from a complete module or factory.                            |
| [`createContainerFactory()`](https://jacobley.github.io/leyman/packages/haywire/reference/api#createcontainerfactory-module) | Makes a container factory from a module with values still to bind.              |
| [`isSyncContainer()`](https://jacobley.github.io/leyman/packages/haywire/reference/api#issynccontainer-container)            | Whether a container has `get()`.                                                |
| [Types](https://jacobley.github.io/leyman/packages/haywire/reference/api#types)                                              | `HaywireIdType<typeof id>` is the type an id stands for.                        |
| [Errors](https://jacobley.github.io/leyman/packages/haywire/reference/api#errors)                                            | `HaywireError` is the base class, and each error has its details as properties. |

## Compared to alternatives

[InversifyJS](https://www.npmjs.com/package/inversify), [TSyringe](https://www.npmjs.com/package/tsyringe), [TypeDI](https://www.npmjs.com/package/typedi) and [NestJS](https://nestjs.com/)'s injector rely on decorators and string or token keys, and find missing bindings at runtime. [Awilix](https://www.npmjs.com/package/awilix) avoids decorators, but resolves by name at runtime. [typed-inject](https://www.npmjs.com/package/typed-inject) 5.0.0 also checks dependencies at compile time, without decorators. Its injectors are built one binding at a time, so there are no circular dependencies or async providers, and binding a token again replaces it rather than failing to compile.

## Also See

### [haywire-launcher](https://www.npmjs.com/package/haywire-launcher)

Manage dependency injection alongside entrypoint handling!

<!-- twoslash
// haywire-launcher depends on haywire, so haywire can't install it to compile this; haywire-launcher's README checks the same use
// @noErrors
-->

```ts
import { launch } from 'haywire-launcher';
import { myContainer } from './container.js';

export default launch(myContainer);
```
