---
description: Every function, class and method in Haywire.
---

# API

Most classes have private constructors, so their checks can't be skipped. Create them with the functions below.

## Functions

### `identifier`

Returns a [`HaywireId`](#haywireid), which stands for a type in every other API.

| Signature               | Returns                                                                                                                                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `identifier(SomeClass)` | The id for the class. Always the same id, and interchangeable with passing the class itself.                                                                                                                                                                       |
| `identifier<T>(name?)`  | A new id for `T`. Create each one once: TypeScript can't tell two ids for the same `T` apart. `name` is used when the id is printed in errors, and defaults to `'haywire-id'`. It isn't part of the type, so only `.named()` tells two ids for the same `T` apart. |
| `identifier(id)`        | `id`, unchanged.                                                                                                                                                                                                                                                   |

`T` can't include `null` or `undefined`. Use [`nullable()` and `undefinable()`](#haywireid) instead.

### `bind(idOrClass)`

Starts a binding for an id or class. Returns a builder: see [Bindings](#bindings).

### `createModule(binding)`

Creates a [`Module`](#module) from one binding. Alias of `Module.fromBinding()`. A binding that depends on its own id, by a supplier or a deferred id, must satisfy that dependency.

### `createContainer(moduleOrFactory)`

Creates a [container](#container) from a module whose dependencies are all bound, or a container factory whose remaining dependencies are all bound. Anything unbound is a compile error.

Returns a [`SyncContainer`](#synccontainer) when every binding is synchronous, otherwise a [`Container`](#container).

For a module, takes optional `ContainerOptions` as a second argument. A container from a factory uses the factory's options.

| Option                    | Default | Description                                                                                                                                    |
| ------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `unsafeRawProviderErrors` | `false` | Throw errors from providers as they are, rather than wrapped in a `HaywireProviderError`. See [Upgrading to 2.0](/packages/haywire/upgrading). |

### `createContainerFactory(module)`

Creates a [`ContainerFactory`](#containerfactory) from a module that may have unbound dependencies. See [Runtime values](/packages/haywire/guides/runtime-values). Takes the same optional `ContainerOptions` as `createContainer()`, for every container the factory creates.

### `isSyncContainer(container)`

Whether a container is a [`SyncContainer`](#synccontainer), narrowing its type. Keeps types better than `instanceof SyncContainer`.

## `HaywireId`

Stands for a type. Every method returns an id for the modified type, and can be reverted: modifiers can be applied in any order, and an id modified back to an earlier type is the same instance.

```ts
import { identifier } from 'haywire';

const id = identifier<number>();
const modified = id.nullable().supplier('async').named('count');

modified.nullable(false).supplier(false).named(null) === id; // true
```

| Method                        | Type                            | Description                                                                                                                                                  |
| ----------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `nullable(enabled = true)`    | `T \| null`                     | Allows `null`.                                                                                                                                               |
| `undefinable(enabled = true)` | `T \| undefined`                | Allows `undefined`.                                                                                                                                          |
| `named(name)`                 | `T`                             | Distinguishes ids of the same type. A string literal or `unique symbol`, or `null` to remove. Unions and non-unique symbols are rejected.                    |
| `supplier(options = true)`    | `() => T` or `() => Promise<T>` | Depends on a function that builds the value. `true`, `'async'`, `false`, or `{ sync, propagateScope }`. See [Suppliers](/packages/haywire/guides/suppliers). |
| `deferred(enabled = true)`    | `Promise<T>`                    | Depends on a promise of the value. See [Circular dependencies](/packages/haywire/guides/circular-dependencies).                                              |
| `list(list = true)`           | `T[]`                           | Collects every binding into an array. `'multi'` for a binding whose provider returns several elements. See [Lists](/packages/haywire/guides/lists).          |
| `baseId()`                    | `T`                             | The id without modifiers, except `list` (`'multi'` becomes `true`).                                                                                          |
| `toString()`                  |                                 | The class name or `name`, for debugging.                                                                                                                     |

## Bindings

`bind()` returns a builder. Set its dependencies and provider in either order, or use a shorthand for values with no dependencies.

| Method                                        | Description                                                                                                                       |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `withDependencies([...ids])`                  | Ids or classes to build first, passed to the provider in order. Checked against the provider's parameters when both are set.      |
| `withProvider((...deps) => value)`            | Builds the value from its dependencies.                                                                                           |
| `withAsyncProvider(async (...deps) => value)` | Builds the value asynchronously. May also return it directly. Makes the container async.                                          |
| `withConstructorProvider()`                   | Calls the class's constructor with the dependencies. Class ids only.                                                              |
| `withFactory(() => value)`                    | Builds the value, with no dependencies.                                                                                           |
| `withAsyncFactory(async () => value)`         | Builds the value asynchronously, with no dependencies. May also return it directly. Makes the container async.                    |
| `withConstructorFactory()`                    | Calls the class's constructor with no arguments. Class ids only.                                                                  |
| `withInstance(value)`                         | A value that already exists. Always a singleton, and never [disposed](/packages/haywire/guides/disposal) unless given a disposer. |

### `Binding`

Once both are set, the result is a `Binding`. Its methods return a new binding:

| Method                   | Description                                                                                                                                                                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scoped(scope)`          | How often the value is built. Defaults to `transientScope`. See [Scopes](/packages/haywire/guides/scopes).                                                                                                                                           |
| `withDisposer(disposer)` | `(instance) => void \| Promise<void>`, or `null`, called when the container is [disposed](/packages/haywire/guides/disposal). Defaults to the instance's `Symbol.asyncDispose` or `Symbol.dispose`, or `null` for `withInstance()`. Singletons only. |
| `nullable(true)`         | Marks the output nullable, as if the id passed to `bind()` were. Useful when binding a class directly. Can't be reverted.                                                                                                                            |
| `undefinable(true)`      | Marks the output undefinable. Can't be reverted.                                                                                                                                                                                                     |
| `named(name)`            | Names the output, as if the id passed to `bind()` were named.                                                                                                                                                                                        |
| `list(true)`             | Makes the output a [list](/packages/haywire/guides/lists), with the provider's value as one element.                                                                                                                                                 |

## `Module`

An immutable collection of bindings, one per id (except [lists](/packages/haywire/guides/lists)). Every method returns a new module, and checks at compile time and runtime that outputs are unique and dependencies are satisfied.

| Method                         | Description                                                                                                                                           |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `addBinding(binding)`          | Adds a binding.                                                                                                                                       |
| `mergeModule(module)`          | Adds every binding of another module. Order doesn't matter, except that its [list](/packages/haywire/guides/lists) elements come after this module's. |
| `replaceBinding(binding)`      | Replaces the binding for an id, or every binding of a list. See [Replacing bindings](/packages/haywire/guides/testing#replacing-bindings).            |
| `toContainer(options?)`        | Same as [`createContainer(module, options)`](#createcontainer-moduleorfactory).                                                                       |
| `toContainerFactory(options?)` | Same as [`createContainerFactory(module, options)`](#createcontainerfactory-module).                                                                  |

## `Container`

Builds values asynchronously. A container goes through four stages. Each runs the stages before it first, and is cached.

| Method                | Description                                                                                                                                                                                                                                        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check()`             | Validates bindings, [circular dependencies](/packages/haywire/guides/circular-dependencies), [sync suppliers](/packages/haywire/guides/suppliers) and [disposers](/packages/haywire/guides/disposal), without building anything. Run it in a test. |
| `wire()`              | Links each binding to its dependencies, so requests are fast. Run it at startup. It builds nothing and finds no mistakes that `check()` doesn't.                                                                                                   |
| `preloadAsync()`      | Builds every `eagerSingletonScope` value, in a request of its own. Run it at startup, not in a test of the wiring, since it builds the real values.                                                                                                |
| `getAsync(idOrClass)` | Builds a value. Each call is a new [request](/packages/haywire/guides/scopes#requests). Requesting an id the container doesn't bind, or a non-null id bound as nullable, is a compile error and throws.                                            |
| `disposeAsync()`      | Releases every singleton the container created, then rejects all further requests. Also `[Symbol.asyncDispose]()`. See [Disposal](/packages/haywire/guides/disposal).                                                                              |
| `describe()`          | Returns every binding with its scope and dependencies, as a `ContainerDescription`. Doesn't check the container. See [Debugging](/packages/haywire/guides/debugging#drawing-the-dependency-graph).                                                 |
| `toMermaid()`         | Returns the dependency graph as a Mermaid flowchart. See [Debugging](/packages/haywire/guides/debugging#drawing-the-dependency-graph).                                                                                                             |

### `SyncContainer`

A `Container` whose bindings are all synchronous, which adds:

| Method           | Description                                                   |
| ---------------- | ------------------------------------------------------------- |
| `preload()`      | Synchronous `preloadAsync()`. Calling either counts for both. |
| `get(idOrClass)` | Synchronous `getAsync()`.                                     |

## `ContainerFactory`

An immutable module with some dependencies left unbound, that can be checked and wired once and then bound per use. See [Runtime values](/packages/haywire/guides/runtime-values).

| Method                           | Description                                                                                                                                                                                                                    |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `check()`                        | Like `container.check()`, assuming the values bound later are synchronous singletons with no dependencies. Shared by every container it creates.                                                                               |
| `wire()`                         | Like `container.wire()`. Shared by every container it creates.                                                                                                                                                                 |
| `describe()`, `toMermaid()`      | Like `container.describe()` and `container.toMermaid()`, for the containers the factory creates. Ids still to be bound are marked `unbound`. See [Debugging](/packages/haywire/guides/debugging#drawing-the-dependency-graph). |
| `bindInstance(idOrClass, value)` | Returns a new factory with the value bound. List ids can be bound repeatedly, each adding elements.                                                                                                                            |
| `toContainer()`                  | Same as [`createContainer(factory)`](#createcontainer-moduleorfactory).                                                                                                                                                        |

## Scopes

`transientScope`, `singletonScope`, `eagerSingletonScope`, `requestScope`, `eagerRequestScope` and `isolatedRequestScope`. See [Scopes](/packages/haywire/guides/scopes).

## Types

Haywire tracks a lot in generics, but they are not part of the API: let TypeScript infer them. Instead of typing a variable as a module or container, create modules and containers where they are used, and choose between modules for each environment rather than passing them through functions.

```ts
import { bind, createModule } from 'haywire';

class Logger {}
// ---cut---
// Do this
const loggerModule = createModule(bind(Logger).withConstructorFactory());
```

The exceptions are `identifier<T>()`, and these types:

| Type                                         | Description                                                                |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| `HaywireIdType<typeof id>`                   | The type an id stands for, as returned by `get()` or passed to a provider. |
| `Supplier<T>`                                | `() => T`, as depended on with `.supplier()`.                              |
| `AsyncSupplier<T>`                           | `() => Promise<T>`, as depended on with `.supplier('async')`.              |
| `Deferred<T>`                                | `Promise<T>`, as depended on with `.deferred()`.                           |
| `ContainerDescription`, `BindingDescription` | Returned by `container.describe()`.                                        |
| `ContainerOptions`                           | Options for `createContainer()` and `createContainerFactory()`.            |

```ts
import { identifier, type HaywireIdType } from 'haywire';

const id = identifier<number>().nullable().supplier();

type Id = HaywireIdType<typeof id>;
//   ^?
```

## Errors

Haywire throws these, or subclasses of them. Compare thrown errors with `instanceof`; don't throw them yourself.

| Error                             | Thrown                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `HaywireError`                    | Abstract base class of every error. A request to a [disposed](/packages/haywire/guides/disposal) container throws its subclass `HaywireContainerDisposedError`.                                                                                                                                                                                                                                                                                  |
| `HaywireModuleValidationError`    | When building a module: a duplicate binding, or replacing a binding that doesn't exist.                                                                                                                                                                                                                                                                                                                                                          |
| `HaywireContainerValidationError` | By `check()`: a dependency with no binding, a circular dependency, a sync supplier of an async value, or a disposer on a binding that isn't a singleton.                                                                                                                                                                                                                                                                                         |
| `HaywireInstanceValidationError`  | When building a value: a provider that threw (wrapping what it threw as `cause`), `null` or `undefined` for an id that doesn't allow it, a value that isn't an instance of the requested class, a `list('multi')` provider that doesn't return an array, or a sync supplier called before a value it needs exists. The message names the path from the requested id, see [Debugging](/packages/haywire/guides/debugging#reading-request-errors). |

Each of these is thrown as a more specific subclass, also exported, with the details of the failure as properties:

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
