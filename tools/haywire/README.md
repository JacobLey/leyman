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
  - [A fuller example](#a-fuller-example)
- [Concepts](#concepts)
  - [Type tracking](#type-tracking)
  - [Binding an implementation to an id](#binding-an-implementation-to-an-id)
  - [Supplying a value](#supplying-a-value)
  - [Circular dependencies](#circular-dependencies)
  - [Lists](#lists)
  - [Collecting bindings in modules](#collecting-bindings-in-modules)
  - [Replacing bindings in tests](#replacing-bindings-in-tests)
  - [Requesting instances from a container](#requesting-instances-from-a-container)
  - [Combining containers with dynamic runtime values](#combining-containers-with-dynamic-runtime-values)
  - [Disposing containers](#disposing-containers)
  - [Debugging a container](#debugging-a-container)
  - [Scope Gotchas](#scope-gotchas)
  - [Validation using types](#validation-using-types)
  - [Typescript configuration](#typescript-configuration)
  - [Generics on classes and methods](#generics-on-classes-and-methods)
- [Upgrading to 2.0](#upgrading-to-20)
- [API](#api)
  - [Methods](#methods)
    - [identifier](#identifier)
    - [bind](#bind)
    - [createModule](#createmodule)
    - [createContainer](#createcontainer)
    - [isSyncContainer](#issynccontainer)
    - [createContainerFactory](#createcontainerfactory)
  - [Classes](#classes)
    - [HaywireId](#haywireid)
    - [Binding](#binding)
    - [Module](#module)
    - [Container](#container)
    - [SyncContainer](#synccontainer)
    - [ContainerFactory](#containerfactory)
  - [Types](#types)
    - [HaywireIdType](#haywireidtype)
    - [AsyncSupplier](#asyncsupplier)
    - [Supplier](#supplier)
    - [Deferred](#deferred)
    - [ContainerDescription](#containerdescription)
  - [Errors](#errors)
    - [HaywireError](#haywireerror)
    - [HaywireModuleValidationError](#haywiremodulevalidationerror)
    - [HaywireContainerValidationError](#haywirecontainervalidationerror)
    - [HaywireInstanceValidationError](#haywireinstancevalidationerror)
- [Compared to alternatives](#compared-to-alternatives)
- [Also See](#also-see)

## Install

`npm i haywire`

Haywire is an ESM package for Node.js 24 or later. It _must_ be imported; from CommonJS, use a dynamic import: `const { bind } = await import('haywire');`.

The type safety of haywire is a primary benefit, but does not require typescript or any further build step to support. It has one runtime dependency (`p-defer`) and no peer dependencies. With TypeScript, turn on `strict` and `exactOptionalPropertyTypes` (see [Typescript configuration](#typescript-configuration)).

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

### A fuller example

This one binds an interface to its implementation, gives `UserService` an optional dependency, and reads the database's credentials from the environment in a separate module. It is in one file for brevity: where you define ids and bindings is up to you.

<!-- twoslash
/// <reference types="node" />
// @errors: 2769 2345
declare class PostgresClient {
    constructor(url: string, password: string);
    query(sql: string, params: readonly unknown[]): unknown;
}
-->

```ts
import { bind, createContainer, createModule, identifier, singletonScope } from 'haywire';

interface ILogger {
    info(message: string): void;
}
const loggerId = identifier<ILogger>();

interface IDatabase {
    getRowById(table: string, id: number): unknown;
}
const databaseId = identifier<IDatabase>();

const dbUrlId = identifier<string>().named('dbUrl');
const dbPasswordId = identifier<string>().named('dbPassword');

class Database implements IDatabase {
    readonly #client: PostgresClient;

    constructor(
        private readonly logger: ILogger,
        url: string,
        password: string
    ) {
        this.#client = new PostgresClient(url, password);
    }

    getRowById(table: string, id: number): unknown {
        this.logger.info(`Loading ${id} from ${table}`);
        return this.#client.query(`SELECT * FROM ${table} WHERE id = $1`, [id]);
    }
}

class UserService {
    constructor(
        private readonly database: IDatabase,
        private readonly logger?: ILogger
    ) {}

    getUserById(id: number): unknown {
        this.logger?.info(`Loading user ${id}`);
        return this.database.getRowById('users', id);
    }
}

const appModule = createModule(bind(loggerId).withFactory(() => console).scoped(singletonScope))
    // Bindings can be added in any order
    .addBinding(
        bind(databaseId)
            .withDependencies([loggerId, dbUrlId, dbPasswordId])
            // Fully typed: `url` is a `string`
            .withProvider((logger, url, password) => new Database(logger, url, password))
    )
    .addBinding(
        // `undefinable()` because the `logger` parameter is optional
        bind(UserService).withDependencies([databaseId, loggerId.undefinable()]).withConstructorProvider()
    );

// Type error: nothing binds `dbUrlId` or `dbPasswordId` yet
createContainer(appModule);

const envModule = createModule(bind(dbUrlId).withInstance(process.env.DATABASE_URL!)).addBinding(
    // A missing variable throws when the value is requested, so `undefined` never reaches a dependent
    bind(dbPasswordId).withInstance(process.env.DATABASE_PASSWORD!)
);

const container = createContainer(appModule.mergeModule(envModule));

const userService = container.get(UserService);

// Type error, and throws: `databaseId` is bound, the `Database` class is not
container.get(Database);
```

The [Getting started](https://jacobley.github.io/leyman/packages/haywire/getting-started) guide goes through these steps one at a time, and the [docs site](https://jacobley.github.io/leyman/packages/haywire/) has guides for [scopes](https://jacobley.github.io/leyman/packages/haywire/guides/scopes), [testing](https://jacobley.github.io/leyman/packages/haywire/guides/testing), [runtime values](https://jacobley.github.io/leyman/packages/haywire/guides/runtime-values) and more.

## Concepts

### Type tracking

Types do not exist in Javascript, so we can't pass references to a type like we would in a strongly typed language.

However, we can pass classes around, and we can create a type "identifier" that will contain all necessary type identifier data.

When dealing with classes (such as the `UserService` above) we can simply pass the class directly to methods like `bind` and `get`.

TypeScript compares classes by their members, so two classes with the same ones, such as two empty classes, count as one id. Binding both fails as already bound, and requesting one when only the other is bound compiles, then throws. A `#private` field in either tells them apart, and so does a `.named()` id.

But sometimes we need a little extra data around a type, such as the fact that it can be `null`. Or maybe the class is too "generic" like a `Map` and needs some extra qualifiers.

This is where the `identifier()` method comes into play. It is the most basic building block of our dependency injection.

`identifier` takes the class as the only parameter to the method. The resulting typed `HaywireId` is interchangeable with the class in all APIs.

This `HaywireId` class has the extra perks of methods like `.nullable()` to indicate allowed values of `UserService | null`. We can also attach a name to the class to distinguish it from potential other implementations that are in use. `id.named('userService')`. A named id is _not_ interchangeable with a non-named, or other named id. If you aren't feeling particularly clever about naming, you can guarantee uniqueness of your implementation using symbols:

<!-- twoslash
import { identifier } from 'haywire';
declare class UserService {
    connect(): void;
}
-->

```ts
const sym = Symbol();
const namedId = identifier(UserService).named(sym);
```

This is type safe too. It is enforced that the symbol is "unique", and usages of a different unique symbol will result in different ids.

Sometimes we want to inject values that don't map directly to a class. Most likely because we are coding to an interface, or are dealing with combinations of types.

`identifier` can also be used parameter-less, passing the type as generic type parameter instead!

** **NOTE!!** ** This is the one place where Haywire is potentially type unsafe. Since types and generics do not exist at runtime, haywire has no way of knowing if an id has been instantiated before. Therefore it is _critical_ to only have a single instance of an id for a given type.

<!-- twoslash
// @errors: 2367
import { identifier } from 'haywire';
declare class UserService {
    connect(): void;
}
-->

```ts
const userServiceId = identifier(UserService);
// true (and type safe!) because we can cache the id for this class
userServiceId === identifier(UserService);

// false (and type safe!) because we know only one has a constructor
userServiceId === identifier<UserService>();

const numberId = identifier<number>();
// false (and not type safe!) so haywire will not be able to distinguish between the two at build time
numberId === identifier<number>();
```

The same goes for two ids that are meant to differ: to the types, `identifier<string>('dbUrl')` and `identifier<string>('dbPassword')` are the same id, because the string passed to `identifier()` only labels the id in error messages. Binding both in one module fails to compile as "already bound". Only `.named()` puts a name in the id's type, so give same-type ids different names: `identifier<string>().named('dbUrl')` and `identifier<string>().named('dbPassword')`.

See the full api for `HaywireId` below.

### Binding an implementation to an id

Now that we have our types declared in haywire, we need to tell Haywire how to construct a type. While there are a couple ways to write a binding, the information that is necessary is:

- What dependencies does this binding have?
- Can the instance be constructed synchronously?
- How often (and when) should this value be constructed?
- Is it acceptable to return `null`/`undefined`?
- How to generate the type?

Haywire cannot implicitly reference a constructor, nor will it infer how to bind interfaces to implementations. Haywire requires explicit instruction, but there are some shorthands to support instantiation.

All bindings begin with the `bind()` method. From there it expects both a provider and dependencies. The order in which you provide them is not enforced, and have competing benefits. If an instance has no dependencies, you can declare either an empty array, or use one of the `with*Factory` shorthands instead.

The parameters to the provider line up with order that dependencies are provided.

See below for examples of when/how to approach different binding patterns.

<!-- twoslash
/// <reference types="node" />
// @errors: 2345
import { bind, identifier } from 'haywire';
interface ILogger {
    info(message: string): void;
}
interface IDatabase {
    getRowById(table: string, id: number): unknown;
}
declare class UserService {
    constructor(database: IDatabase, logger?: ILogger);
}
declare class Database implements IDatabase {
    constructor(logger: ILogger, url: string, password: string);
    getRowById(table: string, id: number): unknown;
}
declare class Logger implements ILogger {
    info(message: string): void;
}
const loggerId = identifier<ILogger>();
const databaseId = identifier<IDatabase>();
const dbUrlId = identifier<string>().named('dbUrl');
const dbPasswordId = identifier<string>().named('dbPassword');
const fooId = identifier<number>().named('foo');
-->

```ts
// Provider before dependencies.
export const userServiceBinding = bind(UserService)
    .withProvider((database: IDatabase, logger?: ILogger) => new UserService(database, logger))
    // `withDependencies` will be type checked, and will create a build failure if the provided id does not satisfy requirements
    .withDependencies([
        // Type error! Cannot be null
        databaseId.nullable(),
        loggerId.undefinable(),
        // Type error! No matching parameter in provider
        dbUrlId,
    ]);


// Constructor provider before dependencies:
export const constructorUserServiceBinding = bind(UserService)
    // If the id is backed by a class, we can just use the constructor without explicitly writing it out!
    .withConstructorProvider()
    // `withDependencies` will be type checked, and will create a build failure if the provided id does not satisfy requirements
    .withDependencies([
        // Type error! Cannot be null
        databaseId.nullable(),
        loggerId.undefinable(),
        // Type error! No matching parameter in provider
        dbUrlId,
    ]);

// Dependencies before provider:
export const databaseBinding = bind(databaseId)
    .withDependencies([
        loggerId,
        dbUrlId,
        dbPasswordId,
        // Allowed to declare extra dependencies
        fooId,
    ])
    .withProvider((
        logger,
        // Error! url is known to be a string
        url: number,
        password
    ) => new Database(logger, url, password));

// Using a factory (shorthand for a provider with no dependencies):
export const loggerBinding = bind(loggerId)
    // Implicitly skip specifying an empty dependency list
    .withAsyncFactory(async () => new Logger());

// Passing an instance directly:
export const urlBinding = bind(dbUrlId)
    // Error! Value is string | undefined but id expects string
    .withInstance(process.env.DATABASE_URL);
```

Once a binding has been created, it may be modified further. Note that like everything else in haywire, binding methods return a _new_ instance, and will always leave the existing instance unchanged.

A common use case is attaching a scope to a binding. Scopes tell Haywire when and how often to construct an instance.

In the [Example](#example) above, we scoped the logger as a singleton, meaning it will only ever be created once and every dependent on logger will receive the same instance.

<!-- twoslash
import { bind, identifier, singletonScope } from 'haywire';
interface ILogger {
    info(message: string): void;
}
declare class Logger implements ILogger {
    info(message: string): void;
}
const loggerId = identifier<ILogger>();
const loggerBinding = bind(loggerId).withAsyncFactory(async () => new Logger());
-->

```ts
const scopedloggerBinding = loggerBinding.scoped(singletonScope);
```

Note that singletons are not _globally_ singular, and just singular for a given container.

Scopes can also be "eager". This means that containers will _immediately_ attempt to construct this instance when a dependent is requested. Usually this is unnecessary but has two main advantages:

1. Eager bindings can instantiate async providers, then `supply` them _synchronously_ to dependents.
2. Expensive/slow operations can be pushed toward the start of processing, so that they are available earlier and will not block future requests.

<!-- twoslash
import { bind, identifier } from 'haywire';
declare function aProvider(): Promise<A>;
declare function bProvider(a: A): B;
declare function cProvider(bSupplier: () => B): C;
-->

```ts
class A {}
class B {
    constructor(private readonly a: A) {}
}
class C {
    constructor(private readonly bSupplier: () => B) {}
}

// A is instantiated _asynchronously_
// Perhaps it contains data from a remote network call
const aBinding = bind(A).withAsyncFactory(async () => new A());
const bBinding = bind(B).withDependencies([A]).withProvider(a => new B(a));

const cBinding = bind(C).withDependencies([identifier(B).supplier({ sync: true, propagateScope: true })]).withProvider(bSupplier => new C(bSupplier));

// What the resulting container code looks like:
const c = cProvider(() => {
    // Invalid! A needs to be async
    const a = aProvider();
    return bProvider(a);
});
```

In the example above, combining these bindings into a module/container will not work as expected. `C` expects a method that _synchronously_ generates a new `B` every time. But `B` is dependent on `A` which is constructed _asynchronously_, which is impossible.

But if `A`'s binding were "eager", then `C` can generate `A` ahead of time!

<!-- twoslash
import { bind } from 'haywire';
class A {}
class B {
    constructor(private readonly a: A) {}
}
class C {
    constructor(private readonly bSupplier: () => B) {}
}
const aBinding = bind(A).withAsyncFactory(async () => new A());
declare function aProvider(): Promise<A>;
declare function bProvider(a: A): B;
declare function cProvider(bSupplier: () => B): C;
-->

```ts
import { eagerRequestScope } from 'haywire';

const eagerABinding = aBinding.scoped(eagerRequestScope);

// What the resulting container code now looks like:
const eagerA = await aProvider();
// Success! Full synchronous support
const c = cProvider(() => bProvider(eagerA));
```

You will see we also introduced a new type of scope "requestScope".

This is a middle ground between singletons (one for the entire container) and the default transient scope (new value for every dependent).

Every call to `container.get()` is a new "request". Any calls to a supplier are _also_ new requests, _unless_ the identifier is marked as propagating scope (as it is above).

A request scope means a single value is created and shared for all values instantiated during that request. On a separate future request, a new value will be instantiated.

Scope options are:

- `transientScope`
  - This is the simplest, and the default. If X is transient and a binding declares it as a dependency, it will create a new X. If there is more than one dependent, both will receive unique instances. The exception is a [cycle](#circular-dependencies): what X leads to is given that same X, which is how the cycle ends. There is no "eager" version.
- `singletonScope`
  - A single value is created the first time it is requested. All future requests and dependencies will receive this same value.
- `eagerSingletonScope`
  - Similar behavior as `singletonScope`, except this value is instantiated immediately during the "preload" stage.
- `requestScope`
  - A single value is created the first time it is requested for a single call to `container.get()`. All future dependencies will share this same value. Future requests will reinstantiate a new value.
- `eagerRequestScope`
  - Similar behavior as `requestScope`, except this value is instantiated at the very beginning of a request before any other values. The request of a sync supplier can't wait for an async one, so it leaves that for an async supplier to create when it is called.
- `isolatedRequestScope`
  - Similar to `requestScope`, but every call to a supplier that propagates the request creates a value of its own, shared only within that call. Only this value is isolated: its request-scoped dependencies still come from the request being continued. To create those again too, use a supplier that doesn't propagate scope.

### Supplying a value

In the [binding](#binding-an-implementation-to-an-id) section above, we introduced the concept that dependencies aren't only the literal type, but perhaps a function that instantiates these dependencies on-demand.

Naively, we could just type an id to be a method that returns our desired value:

<!-- twoslash
import { bind, identifier } from 'haywire';
// The reader's own request type
interface Request {
    id: string;
}
-->

```ts
const randomId = identifier<() => string>();

bind(randomId).withFactory(() => {
    return () => {
        const rand = Math.random();
        return rand.toString(36).slice(2);
    };
});

class IdMiddleware {

    constructor(private readonly randomSupplier: () => string) {}

    attachId(req: Request) {
        req.id = this.randomSupplier();
    }
}
bind(IdMiddleware).withDependencies([randomId]).withConstructorProvider();
```

There are a few problems with this though:

1. It makes it hard for downstream consumers to specify a dependency on the output of the method itself (`string` instead of `() => string`).
2. What if our "randomId" required dependencies of its own, such as a seed? In the implementation above, the inputs would be frozen when the method is generated, rather than dynamically refetching every time.

The solution is suppliers!

If you are coming from Guice or Dagger, a Haywire supplier is what those libraries call a `Provider<T>`. In Haywire, a "provider" is instead the function that constructs a value from its dependencies (see [binding](#binding-an-implementation-to-an-id)).

A supplier is declared on the identifier using the `.supplier()` annotation. This will update the type of the id from `T` to `() => T`. Don't worry, like all things Haywire this is type-safe, and won't interfere with other ids matching `() => T` (without the supplier annotation).

<!-- twoslash
import { bind, identifier } from 'haywire';
declare class IdMiddleware {
    constructor(randomSupplier: () => string);
}
-->

```ts
const randomId = identifier<string>();
const seedId = identifier<number>();

bind(randomId)
    .withProvider((seed: number) => {
        const rand = Math.random() + seed;
        return rand.toString(36).slice(2);
    })
    .withDependencies([seedId]);

bind(IdMiddleware)
    .withDependencies([randomId.supplier()])
    .withConstructorProvider();
```

Supplier can take 5 forms, indicated by the parameters passed to `supplier()`.

| parameter                                | resulting type     | shorthand                                | description                                                                                                       |
| ---------------------------------------- | ------------------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `{ sync: true, propagateScope: false }`  | `() => T`          | `true`, or even omitting all parameters. | A synchronous method which effectively acts like a new call to `container.get()` every time it is invoked.        |
| `{ sync: false, propagateScope: false }` | `() => Promise<T>` | `'async'`                                | An asynchronous method which effectively acts like a new call to `container.getAsync()` every time it is invoked. |
| `{ sync: true, propagateScope: true }`   | `() => T`          | ❌                                       | A synchronous method which will _retain_ the current request scope when instantiating more values.                |
| `{ sync: false, propagateScope: true }`  | `() => Promise<T>` | ❌                                       | An asynchronous method which will _retain_ the current request scope when instantiating more values.              |
| `false`                                  | `T`                | `false`                                  | "Reverts" a supplier id back to a non-supplier                                                                    |

Synchronous suppliers are usually ideal for developer experience, as they are simpler than promises. However that means the underlying bindings _must_ be able to instantiate every related dependency synchronously. See the above [bindings](#binding-an-implementation-to-an-id) section for discussion about "eager" scopes to work around internal async dependencies. Similarly see the `isolatedRequestScope` scope if you _need_ to opt out of scope propagation.

Even if a container is flagged as async, it is possible to create synchronous suppliers internally.

** **NOTE!!** ** Current Haywire containers do not have a way to tell at build time (with type checking) whether the supplier will be able to successfully create a synchronous supplier.

When in doubt, rely on asynchronous suppliers (which are fully type checked). It is also recommended to expose your container to unit tests and run `container.check()` to have it internally detect any possible issues during test time.

### Circular dependencies

In an ideal world, our dependencies map out linearly. A depends on B, B depends on C, and C depends on nothing so we can create that first.

Sometimes we end up with a literal chicken and egg problem. In order to create a chicken we need an egg, in order to create an egg we need a chicken.

A naive solution will either infinitely try to create chickens and eggs until dependencies are settled, or will deadlock on either being created first. Haywire at least will discover these kinds of issues during `container.check()` and will prevent usage of container until the circular dependency is resolved.

** **NOTE!!** ** Haywire is not able to detect circular dependencies at build time (using types). Similar to suppliers, it is recommended to expose your container to unit tests and run `container.check()` to enforce no circular dependencies exist.

Instead of expecting both the chicken and the egg to be synchronously available, we can instead "defer" one (or both...). This means accepting a `Promise` of the dependency rather than its actual value.

Similar to suppliers, we can indicate a deferred dependency by marking the identifier as `.deferred()`. Don't worry, like all things Haywire, this is type safe and will not interfere with other identifiers that might declare a promise returning a similar type.

<!-- twoslash
import { bind, identifier } from 'haywire';
-->

```ts
class Chicken {
    constructor(private readonly egg: Egg) {}
}
class Egg {
    chicken?: Chicken
    constructor(chickenProm: Promise<Chicken>) {
        chickenProm.then(chicken => {
            this.chicken = chicken;
        })
    }
}

const chickenBinding = bind(Chicken).withDependencies([Egg]).withConstructorProvider();
const eggBinding = bind(Egg).withDependencies([identifier(Chicken).deferred()]).withConstructorProvider();
```

Deferred dependencies can be mixed with suppliers, and enjoy the benefits of both. In this case, it will be a promise that resolves to a supplier.

`container.check()` only accepts a cycle with at least one `.deferred()` dependency: a supplier alone doesn't break a cycle. A cycle that also closes through a supplier must reuse a value the request already built: a singleton on the cycle, or a request-scoped binding with every supplier on the cycle propagating scope.

A value is handed out as soon as its provider has returned, which can be before its deferred dependencies are built. A second dependent, a concurrent request for the same singleton, or a supplier called at that moment may all get it then. `getAsync()` waits before it returns for every deferred dependency its value relies on, including one that another request is building, so it rejects rather than return a value whose deferred dependency fails. A supplier doesn't wait, since it may be called while building the very thing it would wait for: the deferred promise in what it returns can still reject. When a deferred dependency fails, the value it was for isn't kept, nor is anything built from it, and the next request builds them again.

A provider can keep a supplier that leads back to its own value, and call it later. Calling it while the provider runs asks for the value it is still creating. A sync supplier then throws a `HaywireNotCreatedYetError`. An async one starts once a sync provider has returned and gets its value, or fails if the provider does. An async provider that awaits it never finishes. An `eagerRequestScope` value, or one it depends on, shouldn't call such a supplier at all: every request starts by creating the eager value, which starts another request, without end.

** **NOTE!!** ** The promise passed to provider _will not_ resolve before the provider returns. You should _never_ block the provider on the result of a deferred promise. This will end up blocking the promise resolution infinitely. Since this issue is in provider implementation, it is not possible for Haywire to detect these kinds of issues at either build or execution time.

<!-- twoslash
import { bind, identifier } from 'haywire';
// An egg that needs the chicken itself, not a promise of it
declare class Egg {
    constructor(chicken: Chicken);
}
declare class Chicken {
    constructor(egg: Egg);
}
-->

```ts
const eggBinding = bind(Egg).withDependencies([identifier(Chicken).deferred()]).withAsyncProvider(async chickenPromise => {
    // This will never move forward!
    const chicken = await chickenPromise;
    return new Egg(chicken);
});
```

The promise passed to the provider _will_ resolve before `get()` or `getAsync()` returns to the caller. However it is recommended to not expect all promises to be fully resolved at this point, since the actual callback execution of chained `.then()`s is not guaranteed to have finished by then, especially for synchronous requests.

An oversimplified look at how the container handles deferred dependencies internally:
<!-- twoslash
declare class Chicken {
    constructor(egg: Egg);
}
declare class Egg {
    chicken?: Chicken;
    constructor(chickenProm: Promise<Chicken>);
}
-->

```ts
import pDefer from 'p-defer';

// Synchronous requests are still supported
const getChicken = () => {

    const deferredChickenPromise = pDefer<Chicken>();
    // The chicken hasn't even begun to be created by the time Egg is created
    const egg = new Egg(deferredChickenPromise.promise);
    const chicken = new Chicken(egg);

    // Promise is resolved _before_ returning
    deferredChickenPromise.resolve(chicken);

    return chicken;
};
```

### Lists

Most ids may only have a single binding. Sometimes you want many independent bindings to contribute to one collection, such as a set of plugins or middleware. Mark the id as a list with `.list()`, and every binding for that id is collected into a single array.

<!-- twoslash
import { bind, createContainer, createModule, identifier } from 'haywire';
-->

```ts
interface Plugin {
    name: string;
}
const pluginId = identifier<Plugin>().list();

const pluginModule = createModule(bind(pluginId).withFactory(() => ({ name: 'logging' })))
    // Unlike other ids, adding more bindings for a list is allowed
    .addBinding(bind(pluginId).withFactory(() => ({ name: 'metrics' })));

class PluginRunner {
    constructor(private readonly plugins: Plugin[]) {}
}
const runnerBinding = bind(PluginRunner)
    .withDependencies([pluginId])
    .withConstructorProvider();

const container = createContainer(pluginModule.addBinding(runnerBinding));
// [{ name: 'logging' }, { name: 'metrics' }]
container.get(pluginId);
```

A `list()` binding's provider returns a _single_ element. If one provider should contribute several elements at once, bind with `.list('multi')` and return an array (return `[]` to contribute nothing). `list()` and `list('multi')` bindings for the same id are collected together, and depending on either form resolves the full list.

<!-- twoslash
import { bind, identifier } from 'haywire';
interface Plugin {
    name: string;
}
const pluginId = identifier<Plugin>().list();
-->

```ts
bind(pluginId.list('multi')).withFactory(() => [{ name: 'a' }, { name: 'b' }]);
```

Things to keep in mind:

- Elements come in the order their bindings were added: `addBinding()` appends, `mergeModule(other)` puts `other`'s bindings after this module's, and a container factory's `bindInstance()` elements follow the module's, in the order they were bound. A `list('multi')` binding's elements keep the order its provider returned them in.
- `nullable()`/`undefinable()` apply to each _element_. A list can only be requested (or depended on) as non-null if _every_ binding is non-null, so a single `.nullable()` binding makes the whole list nullable.
- A nullable `list('multi')` provider that returns `null` contributes a single `null` element (same for `undefined`). Return `[]` for "no elements".
- Adding the exact same binding instance more than once (e.g. via merged modules) only includes it once. Separate bindings are always included, even if they return the same value.
- Lists work with scopes, suppliers, and deferred dependencies like any other id. Each element binding is scoped individually.
- A [`ContainerFactory`](#containerfactory) can `bindInstance()` list elements multiple times. Each bound element is appended to the elements bound in the module, and must still satisfy every dependency on that list.

### Collecting bindings in modules

Bindings are the way to tell Haywire how to instantiate a single instance based on its dependencies. Similarly we can define a binding for every dependency.

However bindings by themselves are meaningless, bindings do not mutate any sort of global state and two bindings are completely unrelated by default. In fact you can bind a single identifier to multiple different providers depending on your context (e.g. targeting a local DB client when testing instead of your production client).

So in order to collect a set of bindings into a full implementation of all your resources, we use Modules.

A Haywire `Module` is a module in the Guice sense (an immutable bundle of bindings), not an ES module. You can define several Haywire modules in one file, or build one up from bindings spread across many files.

You can turn a single binding into a Module using `createModule(<binding>)`. This method is an alias for `Module.fromBinding`, so use whichever you prefer.

You can continue to attach bindings to the module with `module.addBinding`. This is type safe, so attaching a binding is an immutable operation, it does not mutate the existing module, but instead return a _new_ module with updated types.

You can also attach an entire other module! `module.mergeModule(otherModule)` will return a new module that is a combination of both. The order that bindings and modules are combined does not matter, except for the order of [list](#lists) elements.

It is important that one-and-only-one binding is declared for every dependency, so Haywire enforces this with both type safety and runtime enforcement!

<!-- twoslash
// @errors: 2345
-->

```ts
import { bind, createModule } from 'haywire';

class A { a = 1 }
class B { b = 2 }
class C { c = 3 }

const aBinding = bind(A).withDependencies([B, C]).withConstructorProvider();
const bBinding = bind(B).withDependencies([C]).withConstructorProvider();
const cBinding = bind(C).withConstructorFactory();

const abModule = createModule(aBinding).addBinding(bBinding);

// Success
let abcModule = abModule.addBinding(cBinding);

// Type error! `A` binding is duplicate. Will also throw at runtime
abModule.addBinding(aBinding);

const cModule = createModule(cBinding);

// Also success!
abcModule = abModule.mergeModule(cModule);

const bcModule = createModule(bBinding).addBinding(cBinding);

// Type error! `B` binding is duplicate. Will also throw at runtime
abModule.mergeModule(bcModule);
```

Similarly to the enforcement that bindings are unique, there is enforcement that the collected module has outputs that successfully satisfy all dependencies. Note these enforcements are _only_ at build time. The equivalent runtime checks are enforced during the later `container.check()` stage.

`createContainer()` (or `toContainer()`) on a module with unbound dependencies names them in the type error, each as the type its provider receives and its `.named()` name:

```
... parameter of type '{ missingDependencies: [type: string, named: "dbUrl"] | [type: Logger, named: null];
error: "Error: some dependencies have no binding. Add bindings for them before creating a container."; } & Module<...>'.
```

If you declare a binding that returns a nullable value, Haywire will enforce that any and all dependencies on that type support null.

Similarly introducing dependencies that require a stricter version of existing outputs, is also an error.

<!-- twoslash
// @errors: 2345
import { bind, createModule, identifier } from 'haywire';
class A {
    constructor(b: B | null, c: C | undefined) {}
}
class B {
    constructor(c: C) {}
}
class C {}
-->

```ts
const aModule = createModule(
    bind(A).withDependencies([
        identifier(B).nullable(),
        identifier(C).undefinable()
    ]).withConstructorProvider()
);
const bModule = createModule(
    bind(B).withDependencies([C]).withConstructorProvider()
);
const cModule = createModule(
    bind(C).withFactory(() => new C()).undefinable()
);

// Allowed, A requires B | null and we have connected B.
aModule.mergeModule(bModule);

// Allowed, A requires C | undefined and we have connected C | undefined.
aModule.mergeModule(cModule);

// Error! B requires C, but we have connected C | undefined.
bModule.mergeModule(cModule);
// Same error, still enforced regardless of order
cModule.mergeModule(bModule);
```

### Replacing bindings in tests

Adding a second binding for an id is a type error, so swapping a real implementation for a fake uses `module.replaceBinding()` instead. It returns a new module, so the original stays untouched for other tests.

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

The replacement is type-checked like any other binding:

- There must already be a binding for the id.
- It must still satisfy everything that depends on the id. Replacing a `Database` with a nullable one fails if a service needs a non-null `Database`.
- Its own dependencies must be satisfied by the rest of the module.

For a [list](#lists), the replacement takes the place of every binding in that list.

The replaced binding's dependencies stay required by the module's types, even if the replacement doesn't use them. In practice the full app module already provides them.

### Requesting instances from a container

So far we have:

- Defined the type with identifiers
- Bind providers based on dependencies
- Collected these bindings in a Module

A module by itself is not guaranteed to be a complete set of bindings, and may be missing some bindings. This is a feature, as it allows you to mix and match partial modules at will, such as an `envModule`, a `databaseModule`, and a `servicesModule` which have inter-related dependencies.

Once we do have a full set of dependencies, and have told Haywire how to create every type we will need, we can create a container!

The `createContainer(<module>)` API will return a container that is capable of instantiating resources on request. Yet again, this is type safe! If you try to pass a module that does not have every dependency satisfied, it will result in a type error!

<!-- twoslash
// @errors: 2769
class A {
    constructor(b: B) {}
}
class B {}
-->

```ts
import { bind, createContainer, createModule } from 'haywire';

// Error! No binding for B is found.
createContainer(
    createModule(
        bind(A).withDependencies([B]).withConstructorProvider()
    )
);
```

The container is the final goal of Haywire, and exposes an API to finally instantiate the types and bindings you defined earlier.

There are two types of Containers:

- `Container`
  - The default, which only supports instantiating values asynchronously `container.getAsync(<identifier>)`
- `SyncContainer`
  - Only created if _every_ binding in the module is synchronous. Supports the full async API for consistency, but also a `container.get(<identifier>)` which synchronously instantiates a value.

If you _need_ synchronous access, but have promises internally you have two options:

1. Use synchronous suppliers internally to take advantage of cached eager promises.
2. Provide promises instead of literal values. This is different than a deferred promise though, and can quickly become unwieldy.

The container lifecycle happens in 4 stages. They may be explicitly activated or skipped, and internally any previous steps will be executed (and cached).

1. Checking: `container.check()`
   - Confirms the bindings from the module are complete and satisfy eachother.
   - This both reinforces any type checking that has been performed earlier, as well as additional checks like detecting circular dependencies and synchronous suppliers that have to be async.
   - It is highly recommended to expose this container to your test suite and call the check method to make sure the container will work at runtime.
2. Wiring: `container.wire()`
   - Links up bindings to their dependencies bindings. Ensures that later requests to the container execute with high performance.
   - Includes logic such as linking bindings to their internal eager dependencies which need to run before they are actually requested.
   - Safe to also run in tests, but shouldn't add any additional validations.
   - Recommended to run during startup, to perform any expensive compute ahead of time.
3. Preloading: `container.preloadAsync()` or `container.preload()` (SyncContainer only)
   - Initializes all eager singletons in the container.
   - The "request" to initialize is always unique to normal `.get()` requests, even if this step is invoked as part of a `get()`.
   - Unsafe to run at test time, since it instantiates real instances.
   - Recommended to run during startup, to perform any expensive compute ahead of time.
4. Instantiation: `container.getAsync(<identifier>)` or `container.get(<identifier>)` (SyncContainer only)
   - Initializes the requested value, respecting all dependencies, scopes, and bindings that have been declared up until this point.
   - Like other APIs, accepts both an identifier or a class.
   - Type checking enforces that the requested value is bound in the container. Requesting a non-declared identifier, or a value that is stricter than the binding (e.g. requesting `T` when binding is for `T | null`) will both raise a type failure and throw an error.

### Combining containers with dynamic runtime values

Creating a container directly from a module means that it is expected that every value is known or instantiatable at startup time. This is _usually_ the case, and can be considered the default way to use Haywire.

What if we wanted to inject values that aren't known until later though? Such as a `Request` object from an incoming request, or the corresponding `User` object from the authorization middleware?

Using normal modules and containers, we would need to create, check, wire, and preload a new container for every request, which is much more expensive than it should be.

What if we could check and wire an incomplete container, then bind the last few instances at runtime? We can use a `ContainerFactory` for this!

Instead of converting a module to a container, we can instead convert it to a container factory. Unlike containers, there is no check to enforce that the dependencies are all satisfied by outputs yet. Then we can bind instances for the remaining identifiers, and once we have provided them all, turn the container factory into a normal container for further usage using the same `createContainer` API.

Like everything else in Haywire, a `ContainerFactory` is immutable and type safe, so adding a binding returns a _new_ `ContainerFactory` with updated typing. Attempting to attach an implementation that already exists or does not satisfy the dependency requirements will result in both type and runtime errors.

<!-- twoslash
// @errors: 2345
class A {
    constructor(req: express.Request, res: express.Response) {}
}
class B {}
-->

```ts
import { bind, createContainer, createContainerFactory, createModule, identifier } from 'haywire';
import express from 'express';

const reqId = identifier<express.Request>();
const resId = identifier<express.Response>();

const factory = createContainerFactory(
    createModule(
        bind(A).withDependencies([reqId, resId]).withConstructorProvider()
    )
);

// Same as `container.check()`. Safe (and recommended) to run during unit tests
factory.check();
// Also same as `container.wire()`
factory.wire();

express().get('/', (req, res) => {

    // Error! We haven't bound all required dependencies.
    factory.toContainer();

    // Error! We require a non-null version.
    factory.bindInstance(reqId.nullable(), req);

    const boundFactory = factory
        .bindInstance(reqId, req)
        .bindInstance(resId, res);

    // Error! We already bound this value
    boundFactory.bindInstance(reqId, req);

    // Allowed to add new ids, even if not previously a dependency.
    boundFactory.bindInstance(B, new B());

    // This is a _unique_ container (unique singletons) for every request. But it inherits the existing checks + wiring, so it is initialized much faster!
    const container = boundFactory.toContainer();
    const a = container.get(A);
});
```

Container factories can only be provided with instances, you cannot define a new provider or dependencies at this stage.

### Disposing containers

Singletons often hold resources that must be released on shutdown, like database pools, sockets and file handles. `container.disposeAsync()` releases every singleton the container created, each before every singleton its binding depends on, whether directly, through other bindings, or by a supplier or deferred dependency. In a cycle, the one created last goes first. Containers are also `AsyncDisposable`, so `await using` works too.

By default, an instance is disposed with its own `Symbol.asyncDispose` or `Symbol.dispose` method, if it has one. Use `.withDisposer()` for anything else, or `.withDisposer(null)` to leave an instance alone.

<!-- twoslash
/// <reference types="node" />
declare class UserRepository {
    constructor(pool: pg.Pool);
    [Symbol.asyncDispose](): Promise<void>;
}
-->

```ts
import { bind, createContainer, createModule, identifier, singletonScope } from 'haywire';
import pg from 'pg';

const poolId = identifier<pg.Pool>();

const container = createContainer(
    createModule(
        bind(poolId)
            .withDependencies([])
            .withProvider(() => new pg.Pool())
            .scoped(singletonScope)
            .withDisposer(pool => pool.end())
    ).addBinding(
        // Implements `Symbol.asyncDispose`, so needs no disposer
        bind(UserRepository).withDependencies([poolId]).withConstructorProvider().scoped(singletonScope)
    )
);

process.on('SIGTERM', async () => {
    // Disposes the repository, then the pool
    await container.disposeAsync();
});
```

- Only singletons are disposed. Request-scoped and transient instances belong to whoever requested them, and setting a disposer on any other scope fails `container.check()`.
- Bindings made with `withInstance()` or `factory.bindInstance()` are not disposed, unless you set a disposer on them.
- An instance that several bindings return, such as one bound under two ids, is disposed once by default. If any of those bindings has a disposer, or `null`, only the disposers that are set run.
- Once disposal starts, the container is closed. Requests already in progress finish first, so their singletons are disposed too, but every new request (including from suppliers) throws.
- If disposers fail, the rest still run, and `disposeAsync()` rejects with the error (or a `HaywireMultiError` of all of them).

#### Per-request containers

Every container made by a [`ContainerFactory`](#combining-containers-with-dynamic-runtime-values) has its own singletons. So for a container per request, `singletonScope` means "once per request", and disposing the container at the end of the request releases exactly what that request created. App-wide instances passed in with `bindInstance()` belong to the app, so they are left alone.

<!-- twoslash
import { bind, createContainerFactory, createModule, identifier, singletonScope } from 'haywire';
import pg from 'pg';
declare class RequestHandler {
    constructor(connection: pg.PoolClient, requestId: string);
    handle(ctx: object): Promise<void>;
}
// The reader's web framework, such as Koa
declare const app: {
    use(middleware: (ctx: object, next: () => Promise<void>) => Promise<void>): void;
};
-->

```ts
const poolId = identifier<pg.Pool>();
const requestId = identifier<string>().named('requestId');
const connectionId = identifier<pg.PoolClient>();

// One pool for the whole app
const pool = new pg.Pool();

const requestFactory = createContainerFactory(
    createModule(
        bind(connectionId)
            .withDependencies([poolId])
            .withAsyncProvider(async pool => pool.connect())
            // Once per request container
            .scoped(singletonScope)
            .withDisposer(connection => connection.release())
    ).addBinding(
        bind(RequestHandler).withDependencies([connectionId, requestId]).withConstructorProvider()
    )
);
requestFactory.check();

app.use(async (ctx, next) => {
    await using container = requestFactory
        .bindInstance(poolId, pool)
        .bindInstance(requestId, crypto.randomUUID())
        .toContainer();

    await (await container.getAsync(RequestHandler)).handle(ctx);
    // Leaving the block releases this request's connection. The pool is not touched.
});
```

`requestScope` is narrower than an HTTP request, since it covers a single `get()` call. Those instances are never disposed by the container, so resources that should be released per HTTP request belong in `singletonScope` on a per-request container.

For this pattern in Hono, Fastify and Next.js route handlers, see [Web frameworks](https://jacobley.github.io/leyman/packages/haywire/guides/frameworks). Moving from InversifyJS or TSyringe? See [Migrating](https://jacobley.github.io/leyman/packages/haywire/guides/migrating).

### Debugging a container

Errors from `container.check()` name the bindings involved. A missing binding lists every binding that needs it, and a sync supplier of an async value shows the chain down to the async binding:

```
Providers missing for container: DB_URL (needed by Database, MigrationRunner)
Binding has dependency on synchronous supplier that must be async: [output id: Repository, dependency supplier id: Repository(supplier(sync)), needed by: Handler, async: Repository->Database]
```

To see the whole graph, `container.toMermaid()` returns it as a [Mermaid](https://mermaid.js.org/) flowchart, which GitHub and most Markdown editors render. Each binding is a node labeled with its id and scope. The bindings of a list share its id, so each is also numbered in list order (`binding 1 of 2`). Arrows point to dependencies, dotted for suppliers and deferred dependencies, and a dependency with no binding is drawn as a dashed red node.

<!-- twoslash
import { bind, createContainer, createModule, eagerSingletonScope, identifier, singletonScope } from 'haywire';
const dbUrlId = identifier<string>().named('dbUrl');
class Database {
    constructor(readonly url: string) {}
}
const container = createContainer(
    createModule(bind(dbUrlId).withFactory(() => 'postgres://localhost/app').scoped(eagerSingletonScope)).addBinding(
        bind(Database).withDependencies([dbUrlId]).withConstructorProvider().scoped(singletonScope)
    )
);
-->

```ts
console.log(container.toMermaid());
// flowchart LR
//     b0["haywire-id(named: dbUrl)<br/>eager-singleton"]
//     b1["Database<br/>singleton"]
//     b1 --> b0
```

`container.describe()` returns the same information as data: each binding's `outputId`, `scope`, `async`, and `dependencies` (each with its declared `id` and the `providers` bound for it). Neither method checks the container, so both work on one that fails `check()`.

A [`ContainerFactory`](#combining-containers-with-dynamic-runtime-values) has both methods too, describing the containers it creates. Ids still to be bound with `bindInstance()` are marked `unbound`, and drawn with a dashed border labeled `bindInstance()`. Binding one keeps its place in the description.

### Scope Gotchas

Most scopes work as expected. Requesting a transient dependency results in a new value for every dependency. Requesting a singleton will share the same value across every request.

What if there is a dependency on a binding that is a singleton, which itself has a dependency on a request-scoped value?

The initial request that generates the singleton will have its dependency shared with others in the same request, but will not in the future. To demonstrate:

```ts
import { bind, createContainer, createModule, requestScope, singletonScope } from 'haywire';

class A {
    constructor(public b: B, public c: C) {}
}
class B {
    constructor(public c: C) {}
}
class C {
    constructor() {}
}

const aBinding = bind(A).withConstructorProvider().withDependencies([B, C]);
const bBinding = bind(B).withConstructorProvider().withDependencies([C]).scoped(singletonScope);
const cBinding = bind(C).withConstructorFactory().scoped(requestScope);

const container = createContainer(createModule(aBinding).addBinding(bBinding).addBinding(cBinding));

const a1 = container.get(A);
a1.b.c === a1.c // true! `b` was created this request and `c` was shared between dependencies

const a2 = container.get(A);
a2.b.c === a2.c // false! `b` is an older value, and therefore has an older version of `c`

a1.c === a2.b.c; // true
```

In practice this shouldn't cause issues, but this may be a reason to use the `eagerSingletonScope`. That will ensure all values are created in a different "request" than the current one.

It is also not recommended to depend on your dependency's dependencies. So hopefully this is not much of an issue in the first place.

This issue is not unique to Haywire, and could potentially happen with any dependency injection library that supports singleton and request scoping.

### Validation using types

Many of the Haywire APIs enforce valid state both at build time and during runtime. Runtime validations are done via traditional errors being thrown when requested.

Errors are nasty though, and we prefer to catch errors at build time before we even have a chance to run our broken code!

A lot of type validation is done using classic typescript. For example `id.nullable()` accepts an optional boolean value, so it can be written as:

```ts
declare class HaywireId {
    // In practice it is more complicated, but you get the idea...
    nullable(enabled?: boolean): HaywireId;
}
```
So typescript enforces you can only pass a boolean, easy enough!

Other validations are much more complex though. Such as enforcing that a module does not have duplicate bindings, that a container's dependencies are all satisfied, or that a binding's dependencies match the type of the provider.

Where possible, the error says what is wrong. Adding a second binding for an id, for example, fails with:

```
Property 'error' is missing in type 'Binding<...>' but required in type
'{ error: "Error: an output is already bound. Use replaceBinding() on a module to swap it."; }'.
```

To the types, a second binding for the same id looks the same as a binding for another id of the same type and `.named()` name, so the message suggests `replaceBinding()` either way. When the two ids are meant to differ, give them different `.named()` names instead (see [Type tracking](#type-tracking)).

The same applies to bindings that are laxer or stricter than what they connect to, `replaceBinding()` without an existing binding, `toContainer()`/`createContainer()` on a module with unbound dependencies, `get()`/`getAsync()` for an id the container doesn't bind, a `named()` name that isn't a literal, dependencies that don't match a provider, async providers of a `Promise`, and `withConstructorFactory()`/`withConstructorProvider()` on an identifier whose class doesn't fit.

A few validations have no argument to attach a message to, like `identifier<unknown>()`. They instead attach a type-only parameter (does not exist at runtime) called `invalidInput` that when satisfied is spread as an empty array, but when not satisfied requires an impossible value, which fails with "Expected 1 arguments".

The best way to see this in action is the source code of this package, but a small example below can show an example of a "Set" that _only_ allows adding values that do not already exist.

<!-- twoslash
// @errors: 2345
-->

```ts
// This value will never exist at runtime, so it is impossible for callers to correctly reference
declare const impossibleSym: unique symbol;

type ValidateAdd<Values, T> =
    (
        // Wrapping in an array prevents the values from "spreading"
        [T] extends [Values]
            // "Illegal" state, so request an impossible value
            ? [typeof impossibleSym]
            // Happy state! Which will easily be satisfied by doing nothing
            : []
    )
    // Always join with an empty array to force to "never" when invalid
    & []

class PickySet<Values = never> {

    readonly #values: Values[] = [];

    public add<T>(
        value: T,
        // Only exists in typescript
        ...invalidInput: ValidateAdd<Values, T>
    ): PickySet<Values | T>;
    public add<T>(
        value: T
    ): PickySet<Values | T> {
        const cloned = new PickySet<Values | T>();
        cloned.#values.push(...this.#values, value);
        return cloned;
    }

    public has<T extends Values>(value: T): true;
    public has(value: unknown): false;
    public has(value: unknown): boolean {
        return new Set<unknown>(this.#values).has(value);
    }
}

const pickySet = new PickySet()
    .add(1 as const)
    .add(2 as const);

// Error! 2 has already been added!
pickySet.add(2 as const);

const yes: true = pickySet.has(1 as const);
const no: false = pickySet.has(3 as const);
```

Of course you can get around most of these validations by casting as `any` or using `// @ts-expect-error`, but then there is no reasonable expectation of type safety anyways.

### Typescript configuration

Due to the type safety requirements of Haywire, it is highly recommended to configure your `tsconfig.json` with the strictest possible configuration.

Haywire is 100% compatible with vanilla javascript, so using a laxer version of typescript _may_ work as intended. However it is only tested and maintained with the strictest settings.

These settings include:

- [strict](https://www.typescriptlang.org/tsconfig/#strict) `= true`
  - And all additional "strict" settings that are included in this
- [exactOptionalPropertyTypes](https://www.typescriptlang.org/tsconfig/#exactOptionalPropertyTypes) `= true`

### Generics on classes and methods

Haywire _extensively_ uses generics to track the state of various resources like bindings, modules, and containers. It is the secret sauce that allows so much type information to be passed around and [validated](#validation-using-types) to achieve type safety.

In general, users should _not_ consider the generics as part of the API. They should allow Typescript's default values to be used, perhaps with the occasional `as const` assertion to parameters.

That means the types of virtually all values should be inferred, rather than declared/enforced.

<!-- twoslash
// @noErrors
-->

```ts
// Do this!
const myModule = createModule(myBinding);

// Not this!
const myTypedModule: Module<OutputId, DependencyA, Async> = createModule<OutputId, [DependencyA, DependencyB]>(myBinding);
```

This means it may be tricky to use haywire instances as either the parameters or return type of methods. This is ok though, dependency injection libraries should run at the top level. You ideally are not passing around things like identifiers within your business logic.

Any sort of "conditional" and "DRY" logic should be handled by mixing and matching modules based on your environment.

The two exceptions to this rule are:

- `identifier<T>()` allows a generic to define a type
- All types publicly exposed in the [Types](#types) section of API.

## Upgrading to 2.0

- **Errors thrown by providers are wrapped in a `HaywireProviderError`**, which names the path from the requested id to the failing binding. The original error is its `cause`, unchanged, so Node still prints its stack:

  ```
  HaywireProviderError: Provider for DB_URL failed (requested via App -> Database -> DB_URL): DB_URL is missing
      at ...
    [cause]: MissingEnvError: DB_URL is missing
        at ...
  ```

  Code that catches a provider's error by type around `get()` or `getAsync()` must check the `cause` instead:

  <!-- twoslash
  import { bind, createContainer, createModule, HaywireProviderError } from 'haywire';
  declare class MissingEnvError extends Error {}
  class App {}
  const container = createContainer(createModule(bind(App).withConstructorFactory()));
  -->

  ```ts
  try {
      container.get(App);
  } catch (err) {
      if (err instanceof HaywireProviderError && err.cause instanceof MissingEnvError) {
          // ...
      }
  }
  ```

  Or create the container with `unsafeRawProviderErrors` to throw provider errors as they are, as before 2.0:

  <!-- twoslash
  import { bind, createContainer, createModule } from 'haywire';
  class App {}
  const appModule = createModule(bind(App).withConstructorFactory());
  -->

  ```ts
  const container = createContainer(appModule, { unsafeRawProviderErrors: true });
  ```

  Errors thrown by Haywire itself, errors thrown inside a value's own methods after it is created, and errors from disposers are not wrapped.

## API

### Methods

#### `identifier`

Returns a `HaywireId` to be used as a type tracker in all Haywire APIs.

Method signatures:

- `identifier<T>(name?: string)`
  - Returns an id for an arbitrary type `T`. It will produce a _new and unique_ id every time it is called, so it is critical to only instantiate once!
  - Optionally provide a `name` to be included whenever the id is stringified in debug logs or errors. Default is `'haywire-id'`. It is only a label, not part of the id's type, so it doesn't tell ids of the same type apart: use `.named()` for that.
  - If the type is optionally `null` or `undefined`, will throw a type error. Those are special cases that should be handled via the `nullable()` and `undefinable()` methods respectively.
- `identifier(Foo)`
  - Returns an id for the class `Foo`. It will return the _same_ id every time, and is generally interchangeable with providing the `Foo` class directly to APIs if necessary.
- `identifier(id)`
  - If a HaywireId is provided as input, the id is returned unchanged.

#### `bind`

Begins the process of binding an identifier to a provider with dependencies. Does not directly return a binding, but instead returns a chainable (and immutable) instance that further attaches more data.

| Instance                      | Method                                                   | Parameters                                                                                       | Return Type                   | Notes                                                                                 |
| ----------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------- | ------------------------------------------------------------------------------------- |
| ❌                            | `bind(idOrClass: HaywireId \| Foo)`                      | Either a `HaywireId` or a raw class (equivalent to `identifier(Foo)`)                            | `BindingBuilder`              |                                                                                       |
| `BindingBuilder`              | `withInstance(value: T)`                                 | A singleton instance that satisfies the type of id                                               | `Binding`                     | Scopes are irrelevant to resulting binding, because it is always a singleton          |
| `BindingBuilder`              | `withFactory(() => T)`                                   | A method with no parameters that returns the requested type                                      | `Binding`                     |                                                                                       |
| `BindingBuilder`              | `withAsyncFactory(() => T \| Promise<T>)`                | A method with no parameters that returns the requested type, or a `Promise` of it                | `Binding`                     | Will result in container being async.                                                 |
| `BindingBuilder`              | `withConstructorFactory()`                               | Instructs Haywire to use the classes constructor directly with no parameters                     | `Binding`                     | Only available to ids constructed via a class                                         |
| `BindingBuilder`              | `withProvider(provider: (X, Y) => T)`                    | Declare a method that will construct the type based on dependencies                              | `ProviderBindingBuilder`      |                                                                                       |
| `BindingBuilder`              | `withAsyncProvider(provider: (X, Y) => T \| Promise<T>)` | Declare a method that constructs the type, or a `Promise` of it, based on dependencies.          | `AsyncProviderBindingBuilder` | Will result in container being async.                                                 |
| `BindingBuilder`              | `withConstructorProvider()`                              | Tells Haywire to use the constructor of the class directly, and infer any dependencies for that. | `ProviderBindingBuilder`      | Only available to ids constructed via a class                                         |
| `BindingBuilder`              | `withDependencies([X, Y])`                               | A list of Haywire ids or classes to depend on                                                    | `DepsBindingBuilder`          |                                                                                       |
| `ProviderBindingBuilder`      | `withDependencies([X, Y])`                               | A list of Haywire ids or classes to depend on                                                    | `DepsBindingBuilder`          | The list is enforced via types to match types declared as parameters for the provider |
| `AsyncProviderBindingBuilder` | `withDependencies([X, Y])`                               | A list of Haywire ids or classes to depend on                                                    | `DepsBindingBuilder`          | The list is enforced via types to match types declared as parameters for the provider |
| `DepsBindingBuilder`          | `withProvider(provider: (X, Y) => T)`                    | Declare a method that will construct the type based on dependencies                              | `Binding`                     | Types of parameters are auto-populated based on provided ids                          |
| `DepsBindingBuilder`          | `withAsyncProvider(provider: (X, Y) => T \| Promise<T>)` | Declare a method that constructs the type, or a `Promise` of it, based on dependencies.          | `Binding`                     | Will result in container being async.                                                 |
| `DepsBindingBuilder`          | `withConstructorProvider()`                              | Tells Haywire to use the constructor of the class directly.                                      | `ProviderBindingBuilder`      | Enforces that the type signature of the constructor matches the provided dependencies |

#### `createModule`

Create a module out of a singular binding. If the binding happens to include an immediately circular dependency, will enforce that the output satisfies the type of dependency.

Alias for `Module.fromBinding()`

#### `createContainer`

Create a container from a module that has all dependencies satisfied.
Also creates a container from a container factory that has all dependencies bound.

If the module/container factory is not complete, will result in a type error.

For a module, takes optional `ContainerOptions` as a second parameter:

| Option                    | Type      | Default | Description                                                                                                                         |
| ------------------------- | --------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `unsafeRawProviderErrors` | `boolean` | `false` | Throw errors from providers as they are, rather than wrapped in a `HaywireProviderError`. See [Upgrading to 2.0](#upgrading-to-20). |

A container created from a factory uses the factory's options.

#### `isSyncContainer`

Takes a parameter of a `Container` or `SyncContainer`. Will return true if value is a `SyncContainer` and unlocks usage of the synchronous `preload()` and `get()` methods.

Persists types better than a class `instanceof SyncContainer` check (although that is essentially the internal logic of this method).

#### `createContainerFactory`

Create a container factory from a module that does not have all dependencies satisfied.

Takes the same optional `ContainerOptions` as `createContainer`, used by every container the factory creates.

### Classes

Note most classes are not directly instantiatable (private constructors) to enable additional validations. Instances should be created via their related methods.

Not every class is actually exposed as an explicit export, and are only available as types to facilitate usage.

#### `HaywireId`

Represents a type that can be used to reference binding outputs, dependencies, and request instances from a container. Output of `identifier()`.

All methods on an id are chainable and revertable. They will also produce the exact same instance as before so long as the types are still a match. Order that methods are applied does not matter.

<!-- twoslash
import { identifier } from 'haywire';
-->

```ts
const id = identifier<number>();

const modifiedId = id.nullable().undefinable().supplier('async').named('foo-bar');

const originalId = modifiedId.nullable(false).undefinable(false).supplier(false).named(null);
originalId === id; // true!
```

| Method                                         | Parameters                                                                                                                                                                                                                               | Type Modifier                   | Notes                                                                                                                                                                                                 |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toString()`                                   | ❌                                                                                                                                                                                                                                       | ❌                              | User friendly string representation of id. Based on class name or string parameter passed `identifier<T>('<foo-bar>') `                                                                               |
| `nullable(enabled?: boolean)`                  | boolean (default=`true`). If false will "revert" to a non-nullable type                                                                                                                                                                  | `T \| null`                     |                                                                                                                                                                                                       |
| `undefinable(enabled?: boolean)`               | boolean (default=`true`). If false, will "revert" to a non-undefined type                                                                                                                                                                | `T \| undefined`                |                                                                                                                                                                                                       |
| `named(name: string \| unique symbol \| null)` | A _literal_ string or a _unique_ symbol. Differentiates similarly typed ids. For example you may have multiple different strings representing various environment variables. A `null` value will "revert" the naming to default omission | `T`                             | String unions and non-unique symbols will be rejected.                                                                                                                                                |
| `supplier(options)`                            | `true` (default), `false`, `'async'` or an object `{ sync: boolean, propagateScope: boolean }`                                                                                                                                           | `() => T` or `() => Promise<T>` | See [Supplying A Value](#supplying-a-value) above for more context about suppliers                                                                                                                    |
| `deferred(enabled?: boolean)`                  | boolean (default=`true`)                                                                                                                                                                                                                 | `Promise<T>`                    | See [Circular Dependencies](#circular-dependencies) above for more context about deferred dependencies                                                                                                |
| `list(list?: boolean \| 'multi')`              | `true` (default), `false`, or `'multi'`                                                                                                                                                                                                  | `T[]`                           | See [Lists](#lists) above. `'multi'` bindings return an array of elements, but are requested/depended on the same as `true`. `baseId()` retains the list annotation (normalizing `'multi'` to `true`) |
| `baseId()`                                     | ❌                                                                                                                                                                                                                                       | `T`                             | Strips all modifiers (except `list`) from the id and returns the original id value that would have come from `identifier()`                                                                           |

#### `Binding`

Represents a combination of provider and dependencies. Eventual output of `bind()`.

| Method                                         | Parameters                                       | Notes                                                                                                                                                                                                                             |
| ---------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nullable(enabled?: true)`                     | _Only_ `true`                                    | Marks the output as if you originally provided a `nullable()` id to original `bind()`. Useful if a class literal was used instead. Since providers have already been attached and type checked, it is not possible to "revert"    |
| `undefinable(enabled?: true)`                  | _Only_ `true`                                    | Marks the output as if you originally provided a `undefinable()` id to original `bind()`. Useful if a class literal was used instead. Since providers have already been attached and type checked, it is not possible to "revert" |
| `named(name: string \| unique symbol \| null)` | A _literal_ string or a _unique_ symbol.         | Marks the output as if you originally provided a `named()` id to original `bind()`. Useful if a class literal was used instead.                                                                                                   |
| `list(enabled?: true)`                         | _Only_ `true`                                    | Converts the output to a list, where the provider's value is a single element. See [Lists](#lists) above                                                                                                                          |
| `scoped(scope)`                                | scope (default=`transientScope`)                 | See [Binding an Implementation](#binding-an-implementation-to-an-id) above for more context about scopes and their impact on resource lifecycles                                                                                  |
| `withDisposer(disposer)`                       | `(instance) => void \| Promise<void>`, or `null` | How the container releases instances when it is [disposed](#disposing-containers). Defaults to `Symbol.asyncDispose`/`Symbol.dispose` (`null` for `withInstance()`). Singletons only                                              |

#### `Module`

Represents a collection of `Binding`s, each for a unique identifier.

| Method                         | Parameters         | Return Type                  | Notes                                                                                                                                                                                                                                                                                    |
| ------------------------------ | ------------------ | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `addBinding(binding)`          | `Binding`          | `Module`                     | Returns a _new_ module with extra binding attached. Type+runtime validations ensure it is a unique output (except [lists](#lists)) and all dependencies are still satisfied                                                                                                              |
| `mergeModule(module)`          | `Module`           | `Module`                     | Returns a _new_ module with two modules merged. Order does not matter, except that `A.mergeModule(B)` puts `B`'s list elements after `A`'s. Type+runtime validations ensure all outputs are unique and all dependencies are still satisfied                                              |
| `replaceBinding(binding)`      | `Binding`          | `Module`                     | Returns a _new_ module with the existing binding for that output id (every binding, for a list) swapped for this one. Type+runtime validations ensure a binding already exists and all dependencies are still satisfied. See [Replacing bindings in tests](#replacing-bindings-in-tests) |
| `toContainer(options?)`        | `ContainerOptions` | `Container \| SyncContainer` | Returns a container of all bindings. Type enforcement ensures module is fully satisfied. Will be a `Container` if any binding's provider is async. Same as [`createContainer(module, options)`](#createcontainer).                                                                       |
| `toContainerFactory(options?)` | `ContainerOptions` | `ContainerFactory`           | Returns a container factory to bind instances for the remaining dependencies.                                                                                                                                                                                                            |

#### `Container`

A collection of bindings that is capable of _asynchronously_ instantiating any requested output.

| Method                | Parameters                                  | Return Type            | Notes                                                                                                                                                                                                                                                                            |
| --------------------- | ------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check()`             | ❌                                          | `void`                 | Performs runtime enforcement that all dependencies are satisfied by a binding, and any [circular dependencies](#circular-dependencies) and [sync suppliers](#supplying-a-value) are handled properly. Successful result is cached, and any future calls will return immediately. |
| `wire()`              | ❌                                          | `void`                 | Wires internal mappings to ensure proper ordering of dependency instantiation and eager bindings. Result is cached, and any future calls will return immediately. Calls `check()` internally first.                                                                              |
| `preloadAsync()`      | ❌                                          | `Promise<void>`        | Instantiates all eager singletons. Result is cached, and any future calls will return immediately. Calls `wire()` internally first.                                                                                                                                              |
| `getAsync(idOrClass)` | `HaywireId` or raw class of requested value | `Promise<T>`           | _Asynchronously_ instantiates the requested value. Each call counts as a separate "request" for scoping. Will throw error if requested value does not exist in bindings, including requesting a non-null value when binding is declared `.nullable()`                            |
| `disposeAsync()`      | ❌                                          | `Promise<void>`        | Releases every singleton the container created, each before those it depends on, then rejects all further requests. See [Disposing containers](#disposing-containers). Safe to call multiple times. Also available as `[Symbol.asyncDispose]()` for `await using`.               |
| `describe()`          | ❌                                          | `ContainerDescription` | Every binding with its output id, scope, whether it is async, and its dependencies with the bindings that provide them. Does not check the container. See [Debugging a container](#debugging-a-container).                                                                       |
| `toMermaid()`         | ❌                                          | `string`               | The dependency graph as a Mermaid flowchart. See [Debugging a container](#debugging-a-container).                                                                                                                                                                                |

#### `SyncContainer`

Extends `Container` and supports all methods in addition to synchronous versions of methods. Only available when every binding is synchronous.

| Method           | Parameters                                  | Return Type | Notes                                                                                              |
| ---------------- | ------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------- |
| `preload()`      | ❌                                          | `void`      | Same behavior as `preloadAsync()`, only synchronous. Calling either will perform caching for both. |
| `get(idOrClass)` | `HaywireId` or raw class of requested value | `T`         | Same behavior as `getAsync(idOrClass)`, only synchronous.                                          |

#### `ContainerFactory`

Collection of incomplete bindings that can still be checked and wired like a container. Once instances for the remaining dependencies are bound, can produce a container.

| Method                              | Parameters                                                                                                                              | Return Type                  | Notes                                                                                                                                                                                                                                                                                                   |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check()`                           | ❌                                                                                                                                      | `void`                       | Similar to `container.check()`. Assumes that all to-be-bound instances are synchronous, eager singletons, with no dependencies. Operation will be cached for all containers generated.                                                                                                                  |
| `wire()`                            | ❌                                                                                                                                      | `void`                       | Similar to `container.wire()`. Operation will be cached for all containers generated.                                                                                                                                                                                                                   |
| `describe()`                        | ❌                                                                                                                                      | `ContainerDescription`       | Like `container.describe()`, for the containers the factory creates: the module's bindings, the instances bound so far, and the ids still to be bound (marked `unbound`). See [Debugging a container](#debugging-a-container).                                                                          |
| `toMermaid()`                       | ❌                                                                                                                                      | `string`                     | Like `container.toMermaid()`. Ids still to be bound are drawn with a dashed border.                                                                                                                                                                                                                     |
| `bindInstance(idOrClass, instance)` | First parameter is either a `HaywireId` or raw class declaring the type. Second parameter is an instance satisfying the requested type. | `ContainerFactory`           | Returns a _new_ container factory with the value bound. [List](#lists) ids may be bound multiple times, each adding an element (or elements for `'multi'`). Because of this, a factory instance may be shared across multiple contexts. If the factory has been checked/wired, that state will persist. |
| `toContainer()`                     | ❌                                                                                                                                      | `Container \| SyncContainer` | Returns a container with bound instances attached. Will inherit factory's checked/wired state. Will be a `Container` if any module binding's provider is async.                                                                                                                                         |

### Types

The following types are exported and are part of the public interface. They may come in handy when typing providers based on your defined dependencies.

#### `HaywireIdType`

Takes one generic parameter that is the typeof a haywire id. Returns the type that the id represents. Mirrors the value that would be returned by `.get()`ing the id, or declaring it as a dependency.

<!-- twoslash
import { identifier, type HaywireIdType } from 'haywire';
-->

```ts
const id = identifier<number>().nullable().supplier();

// () => number | null
type Id = HaywireIdType<typeof id>;
```

#### `AsyncSupplier`

Takes one generic parameter that is an arbitrary type `T`. Returns the type of a parameter-less method that returns a `Promise<T>`.

Includes additional internal type annotations to distinguish between a normal asynchronous function, but otherwise effectively `() => Promise<T>`

This is the type used internally to represent `identifier<T>().supplier('async')`.

#### `Supplier`

Synchronous version of `AsyncSupplier`. A parameter-less method that returns `T`.

Includes additional internal type annotations to distinguish between a normal function, but otherwise effectively `() => T`

This is the type used internally to represent `identifier<T>().supplier()`.

#### `Deferred`

A `Promise` that resolves to `T`.

Includes additional internal type annotations to distinguish between a normal promise, but otherwise effectively `Promise<T>`.

This is the type used internally to represent `identifier<T>().deferred()`.

#### `ContainerDescription`

Returned by `container.describe()`. Has a `bindings` array of `BindingDescription`:

| Property       | Type                                          | Description                                                                                                                                                                                                                                           |
| -------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `outputId`     | `HaywireId`                                   | Id the binding provides.                                                                                                                                                                                                                              |
| `scope`        | `Scopes`                                      | One of the [scope](#binding-an-implementation-to-an-id) symbols.                                                                                                                                                                                      |
| `async`        | `boolean`                                     | Whether the provider is async.                                                                                                                                                                                                                        |
| `unbound`      | `boolean`                                     | Whether the id still has to be bound with `bindInstance()`. Only ever `true` in a container factory's description, where `scope` and `async` don't apply.                                                                                             |
| `dependencies` | `{ id: HaywireId; providers: HaywireId[] }[]` | Dependencies in provider order, as declared (including `.supplier()` and `.deferred()`), with the output ids of the bindings that provide each. `providers` has one entry per element for a [list](#lists), and is empty when no binding provides it. |

### Errors

These are errors that may be thrown by Haywire throughout the lifecycle of binding, wiring, and instantiating dependencies.

The actual error types may be more specific than what is provided, but will extend these classes.

It is not recommended to instantiate and throw these errors in your own code. Instead they can be used to detect existing thrown errors by comparing via `instanceof`.

Every specific error is exported too, with the details of the failure as properties:

| Error                            | Extends                           | Thrown                                                                                  | Properties                                                                                                                                                     |
| -------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HaywireDuplicateOutputError`    | `HaywireModuleValidationError`    | Two bindings for the same id                                                            | `outputIds`                                                                                                                                                    |
| `HaywireBindingNotFoundError`    | `HaywireModuleValidationError`    | `replaceBinding()` for an id with no binding                                            | `outputIds`                                                                                                                                                    |
| `HaywireProviderMissingError`    | `HaywireContainerValidationError` | A dependency, or a requested id, with no binding                                        | `dependencyIds`, `dependentIds` (bindings that need each id), `laxerIds` (what each id is bound as, when that allows `null` or `undefined` and the id doesn't) |
| `HaywireCircularDependencyError` | `HaywireContainerValidationError` | A cycle with no deferred dependency, or that a supplier would build again on every call | `circularChains`                                                                                                                                               |
| `HaywireSyncSupplierError`       | `HaywireContainerValidationError` | A sync supplier of a value that must be async                                           | `unsafeSupplierBindings` (each with `dependentOutputId` and `asyncChain`)                                                                                      |
| `HaywireDisposerScopeError`      | `HaywireContainerValidationError` | A disposer on a binding that isn't a singleton                                          | `outputIds`                                                                                                                                                    |
| `HaywireContainerDisposedError`  | `HaywireError`                    | A request to a disposed container                                                       |                                                                                                                                                                |
| `HaywireNullResponseError`       | `HaywireInstanceValidationError`  | `null` for an id that isn't `.nullable()`                                               | `outputId`, `requestPath`                                                                                                                                      |
| `HaywireUndefinedResponseError`  | `HaywireInstanceValidationError`  | `undefined` for an id that isn't `.undefinable()`                                       | `outputId`, `requestPath`                                                                                                                                      |
| `HaywireInstanceOfResponseError` | `HaywireInstanceValidationError`  | A value that isn't an instance of the id's class                                        | `outputId`, `value`, `requestPath`                                                                                                                             |
| `HaywireListResponseError`       | `HaywireInstanceValidationError`  | A `list('multi')` provider that doesn't return an array                                 | `outputId`, `value`, `requestPath`                                                                                                                             |
| `HaywireNotCreatedYetError`      | `HaywireInstanceValidationError`  | A sync supplier called before a value it needs is created                               | `outputId`, `requestPath`                                                                                                                                      |
| `HaywireProviderError`           | `HaywireInstanceValidationError`  | A provider throwing, unless the container has `unsafeRawProviderErrors`                 | `cause` (the thrown value), `outputId`, `requestPath`                                                                                                          |
| `HaywireMultiError`              | `HaywireInstanceValidationError`  | Several dependencies failing at once                                                    | `causes`                                                                                                                                                       |

#### `HaywireError`

All other errors thrown by Haywire will extend this class, and it is the most low level version.

It is abstract, so a request to a container that has been [disposed](#disposing-containers) throws its subclass `HaywireContainerDisposedError`.

#### `HaywireModuleValidationError`

Error potentially thrown during the `Module` stage of Haywire lifecycle.

Specific instances include attempting to add a binding for an id that already exists on the module, or replacing a binding for an id that has none.

#### `HaywireContainerValidationError`

Error potentially thrown during the `Container.check()` stage.

Specific instances may report missing providers (with the bindings that need them), circular dependencies, sync suppliers that are incorrectly backed by async providers (with the chain to the async binding), or disposers declared on bindings that are not singletons.

#### `HaywireInstanceValidationError`

Error thrown during request time, during `preload()` or `get()` (or will be rejected when using async versions).

Specific instances may report a provider that threw (wrapping the thrown value as `cause`), a value that is `null` for an id that is not declared as `.nullable()`, or the response is not an `instanceof` the requested class. For [lists](#lists) these checks apply to each element, and a `list('multi')` provider that does not return an array is rejected.

These errors name the path from the requested id to the failing binding, each id as its dependent declared it: `Null value returned for non-nullable provider: Config (requested via App -> Repo(supplier(sync)) -> Config)`. Eager values are created at the start of a request or during preload, so their path starts at the eager binding. A failing singleton is shared by every request waiting on it, so they all receive the path of the request that started creating it.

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
