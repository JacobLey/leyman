# haywire

## 2.1.1

### Patch Changes

- bd120fd: `HaywireCircularDependencyError` names every cycle that goes through a list. Before, it stopped at the first element of the list with one, so fixing that cycle could reveal another.
- 27e0076: A list with an eager element that reaches the same list again, through a deferred dependency, creates the eager request values its other elements need first. Before, `check()` accepted such a container, and requesting the list or preloading it threw `HaywireNotCreatedYetError`.

## 2.1.0

### Minor Changes

- 6cd853b: Clearer errors for mistakes types didn't catch:
  
  - A dependency that is only bound as something laxer says so: `DB_URL (only bound as DB_URL(nullable), needed by Database)`, rather than calling it missing. `HaywireProviderMissingError` has the ids as `laxerIds`.
  - An id created by another installed copy of haywire is refused with a `TypeError`. It used to be taken for a class with no name.
  - An `undefined` dependency, usually a class imported from a module that imports this one, is refused with its position. It used to become a new id that nothing provides.
  - A class without a name is called `(anonymous class)`, not an empty string.
- 003aa0b: Requests that share a value whose deferred dependencies are still being created no longer hang, leak or keep a broken value.
  
  - Concurrent `getAsync()` calls for singletons that defer each other could wait for each other forever. An async eager value could reach a provider as an internal promise, or be created twice.
  - When a deferred dependency failed, a singleton built from the one that needed it stayed cached with a promise that had rejected. Everything built from it is now created again by the next request, in sync and async containers.
  - `preloadAsync()` waits for every singleton it started before it rejects, so `disposeAsync()` disposes them all.
  
  **One guarantee is weaker.** A request that met a value still waiting for its deferred dependencies used to wait for them, so it never got a value whose deferred dependency then failed. Waiting in every request is what caused the hang. `getAsync()` still gives that guarantee, also for a dependency that a concurrent request is creating. A supplier no longer does: it gives the value as soon as the value's provider has returned, and a deferred promise in it can still reject. Handle that rejection where the promise is awaited.
  
  A sync supplier called before the async eager value it needs exists throws the new `HaywireNotCreatedYetError`, rather than returning a promise in place of the value.

### Patch Changes

- 995ec74: A provider that calls a supplier leading back to its own value, through a deferred dependency, no longer has that value created again.
  
  - The value was created again for every such call, a singleton too, until the stack overflowed. An async supplier now gets the value once the provider has returned, and a sync one throws a `HaywireNotCreatedYetError` that names the path.
  - When the provider then failed, an async supplier started it again without end, and the process hung. The supplier now fails with it.
  
  A supplier that is async and propagates scope starts once the code that calls it has returned, as other async suppliers do.
- 6cd853b: `container.get()` and `getAsync()` find what is bound for an id in less than half the time. Getting a singleton takes about 0.4 microseconds, down from 0.9.
- 291197d: `disposeAsync()` disposes each singleton before every singleton its binding depends on, also those reached by a supplier or a deferred dependency. Those are often created last, so a server that got its database from a supplier used to see the database closed first. In a cycle, the one created last goes first.
  
  An instance that several bindings return, such as one bound under two ids, is disposed once rather than once for each. If one of them sets a disposer, or is an instance bound with `withInstance()` or `bindInstance()`, that decides, and the default disposal of the others is skipped.
- 37cc2eb: Types no longer refuse two things that work:
  
  - `withDependencies()` after `withProvider()`, `withAsyncProvider()` or `withConstructorProvider()` accepts a list, supplier or deferred id for a parameter with the plain type: `A[]`, `() => A`, `() => Promise<A>` or `Promise<A>`. It already did when the dependencies came first.
  - `container.get()` and `getAsync()` accept a class that is abstract, or has a private constructor, when it is bound.
- 9128617: The README fits on npm, which showed only its first 65,536 characters and so left out the API and the comparison. It is now a short guide to each concept, and the full reference is on the [docs site](https://jacobley.github.io/leyman/packages/haywire/).

## 2.0.12

### Patch Changes

- b44fa4d: README and WHY: compare with typed-inject, which also checks dependencies at compile time.

## 2.0.11

### Patch Changes

- a4f30be: - `HaywireCircularDependencyError`'s message says how to fix a cycle: mark one of its dependencies `.deferred()`, and, where it closes through a supplier, put a singleton on it or a request scope with every supplier propagating scope. The README now says first that `container.check()` needs a `.deferred()` dependency on every cycle, since a supplier alone doesn't break one.
- 3eeb525: README: a request to a disposed container throws `HaywireContainerDisposedError` (`HaywireError` is abstract).
- 2c2ec8a: Fix README examples that didn't compile: the supplier example's `IdMiddleware` called `randomSupplier()` instead of `this.randomSupplier()`, the seed provider's `seed` parameter had no type, the deferred example imported a `defer` named export that `p-defer` doesn't have (it's the default export), the container factory example called `express().get()` without a path and didn't import `createModule`, the modules example didn't import `bind`, the `PickySet` example's `has(2)` was meant to return `false` for a value already added, and two alternative bindings shared the name `userServiceBinding`.

## 2.0.10

### Patch Changes

- 4de8746: - `HaywireSyncSupplierError` lists exactly the unsafe synchronous suppliers. Which containers fail `check()` is unchanged.
  - The type error for `createContainer()`/`toContainer()` with unbound dependencies names them in a `missingDependencies` property, e.g. `[type: string, named: "dbUrl"] | [type: Logger, named: null]`.
  - `toMermaid()` numbers a list's bindings in list order (`binding 1 of 2`), so they are no longer drawn as identical nodes.
  - A failing async binding cached by its scope (`singletonScope`, `requestScope` and the like), or a dependency of one, no longer causes an unhandled rejection. The failure goes only to the requests waiting for it.
  - Ids named with a string and with a symbol stay apart: `id.named('sym:a')` no longer returns the id of `id.named(Symbol.for('a'))`.
  - A failure shared by several dependents is reported once: the request rejects with the error itself rather than a `HaywireMultiError` repeating it, and a `HaywireMultiError` lists each cause once.

## 2.0.9

### Patch Changes

- 754dbcc: Bring the WHY file in line with its docs site page, which is now generated from it, and drop its centered header, contents list and horizontal rules.

## 2.0.8

### Patch Changes

- 67434a9: Keep `describe()` and `toMermaid()` in a stable order after a container factory's `bindInstance()`: an instance bound for an id the module depends on takes its placeholder's place, rather than moving to the end.
- c2fe089: Document the order of a list's elements, which was always kept: the order their bindings were added, with `mergeModule(other)` putting `other`'s bindings after the module's, and a container factory's `bindInstance()` elements after the module's.
- f7504e3: Fix an async list request failing with a raw `TypeError` when one element is async and another was already created synchronously (an eager singleton, a `withInstance()` or `bindInstance()` element, or a singleton first created for a dependent). Each element of a list is now created on its own sync or async path.
- 81ec46e: Fix an async container never settling a request when a supplier is called back to a singleton (or a request-scoped value, with a propagating supplier) while that value's deferred dependency is still being created. `container.check()` accepts these cycles, and they already resolved in a sync container. The supplier now gets the value as soon as its provider returns, while any other request for it still waits for its deferred dependencies.

## 2.0.7

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 2.0.6

### Patch Changes

- b0484f9: Correct the spelling of "synchronous" in the sync-supplier error message. Update any code matching on the old text.

## 2.0.5

### Patch Changes

- 5f41957: Type-check a `ContainerFactory`'s list `bindInstance` calls in constant time. Each one used to roughly triple the type-check, and on a module of 100 bindings three of them ran TypeScript out of memory. `CombineListOutputs` no longer adds a member per pair of different outputs, and `ContainerFactory` carries list outputs in their own type parameter, in place of the union of instance bindings. Which calls compile is unchanged.
- 53f1fd5: Stop `wire()` and `check()` taking exponential time when a binding reaches the same dependency by many routes, which could stall a container of a few dozen bindings at startup. Each binding is now walked once per root, and an output with no cycle below it is only checked once. What they compute and the errors they throw are unchanged. `check()` still walks every route through bindings that are part of a deferred cycle, since whether a cycle is safe depends on the chain that closes it.

## 2.0.4

### Patch Changes

- 4c6cc67: Fix the README example so it compiles (missing imports and export), and document the Node.js version, CommonJS import and readonly `withDependencies()` arrays.
- bfbffcf: `withDependencies()` accepts a `readonly` tuple, such as an `as const` variable.
- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.

## 2.0.3

### Patch Changes

- 2612c29: `factory.toContainer()` on a factory with unbound dependencies now fails with `Property 'error' is missing ... '{ error: "Error: some dependencies have no binding. ..." }'` instead of `'[]' is not assignable to 'never'`.

## 2.0.2

### Patch Changes

- bec61e6: A `.supplier()` dependency on an instance already created earlier in the same chain of deferred dependencies receives a supplier, as typed, rather than the instance itself. For example a singleton `A` with a deferred dependency on `B`, where `B` depends on `identifier(A).supplier()`.
- 995c22e: `HaywireCircularDependencyError` and `HaywireSyncSupplierError` sort what they list the same way on every machine, as the other errors already did, rather than by the machine's locale. `HaywireSyncSupplierError` no longer sorts the array it is given in place.
- 4cbf98a: An error whose message names a value no longer throws while building that message. A plain object with a circular reference or a BigInt returned for a class id used to throw a `TypeError` from `JSON.stringify` instead of `HaywireInstanceOfResponseError`, and is now described by its type. A `HaywireMultiError` of raw provider errors (`unsafeRawProviderErrors`) that can't be converted to a string, like `Object.create(null)`, is described the same way.

## 2.0.1

### Patch Changes

- b40f828: More compile errors say what is wrong: a `named()` name that isn't a literal, dependencies that don't match a provider, async providers of a `Promise`, `withConstructorFactory()`/`withConstructorProvider()` on an identifier whose class doesn't fit, and `identifier()` with an invalid type and a name or class. They fail with `Property 'error' is missing ... '{ error: "Error: ..." }'` instead of `'[]' is not assignable to 'never'` or `Expected N arguments`.

## 2.0.0

### Major Changes

- f6c298e: Errors thrown by providers are wrapped in a `HaywireProviderError`, which names the path from the requested id to the binding that failed. The original error is its `cause`, unchanged:
  
  ```
  HaywireProviderError: Provider for DB_URL failed (requested via App -> Database -> DB_URL): DB_URL is missing
  ```
  
  Code that catches a provider's error by type around `get()` or `getAsync()` must check `err.cause` instead. To keep throwing provider errors as they are, create the container with `createContainer(module, { unsafeRawProviderErrors: true })` (also accepted by `createContainerFactory()`, `module.toContainer()` and `module.toContainerFactory()`).
  
  Errors thrown by Haywire itself, by a value's methods after it is created, and by disposers are not wrapped.

### Minor Changes

- 23a101a: Make containers easier to debug.
  
  - Missing provider errors name the bindings that need each missing id: `Providers missing for container: DB_URL (needed by Database, MigrationRunner)`.
  - Sync supplier errors name the binding that declares the supplier, and the chain of dependencies down to the async binding: `needed by: Handler, async: Repository->Database`.
  - `container.describe()` returns every binding with its scope, whether it is async, and its dependencies with the bindings that provide them. `container.toMermaid()` renders the same graph as a Mermaid flowchart. Neither checks the container, so both work on one that fails `check()`. The `ContainerDescription` and `BindingDescription` types are exported.
- 981857a: Errors for a provider's invalid value (`null` or `undefined` where the id doesn't allow it, the wrong class, or a `list('multi')` provider not returning an array) name the path from the requested id: `Null value returned for non-nullable provider: Config (requested via App -> Repo(supplier(sync)) -> Config)`.
- 20d431b: Export every error class, not only the abstract bases, so their properties are typed: for example `requestPath` on `HaywireNullResponseError`, or `dependentIds` on `HaywireProviderMissingError`.
- 54037a8: `ContainerFactory` has `describe()` and `toMermaid()`, describing the containers it creates. Ids still to be bound with `bindInstance()` are marked `unbound` in the description (a new `BindingDescription` property), and drawn with a dashed border labelled `bindInstance()`.

### Patch Changes

- 2851c68: Node prints haywire ids by name, e.g. `HaywireId<DB_URL(nullable)>`, in `console.log()` and in the properties of a crashed error, instead of every field of the id.

## 1.1.1

### Patch Changes

- 9469c47: Eager values are created first however deep they are in the dependency graph. Previously an async `eagerRequestScope` value more than one dependency away from the requested value, or reached only through a propagating supplier or deferred dependency, was passed to its dependent as an unresolved `Promise` (or rejected with `HaywireInstanceOfResponseError` for a class). Likewise an eager singleton reached through another binding was not always created before the eager singletons that depend on it.
  
  A supplier that does not propagate scope no longer creates eager request values in the request that receives it, since its own requests create them.
- ec5c0e6: Export the `CombineListOutputs` type. A module or container with list bindings could not be exported from a package that emits declarations, as TypeScript could not name its type (`TS2883`).
- 04f66c2: When a deferred dependency fails, the promise passed to the provider no longer causes an unhandled rejection. The request still rejects with the error, and handlers the provider attaches to the promise still run.

## 1.1.0

### Minor Changes

- 474fda9: Containers can now release the singletons they created. `container.disposeAsync()` (or `await using`) disposes every singleton in reverse creation order, using the instance's `Symbol.asyncDispose`/`Symbol.dispose` by default or a disposer set with `binding.withDisposer()`. Once disposed, a container rejects further requests.
  
  Also fixes `named()`, `nullable()`, `undefinable()` and `list()` on a binding resetting its scope to transient.
- 898a75c: Add `module.replaceBinding(binding)` to swap a binding for another, such as a fake in tests. It is type-checked like `addBinding`: a binding for the id must already exist, the replacement must still satisfy everything that depends on it, and its own dependencies must be provided by the module. For a list, it replaces every binding of that list.

### Patch Changes

- a59b9b4: Faster type-checking of large modules built with `addBinding()`. `addBinding()`, `replaceBinding()` and `createModule()` no longer recompute the base ids of every existing output to validate the incoming binding's dependencies, cutting check time by about a quarter to a third for a 200-binding module.
- 5ecdfe1: Type errors now say what is wrong, e.g. `{ error: "Error: an output is already bound. Use replaceBinding() on a module to swap it." }`, for module bindings, `toContainer()`/`createContainer()`, `container.get()`/`getAsync()` and `factory.bindInstance()`, instead of `'[]' is not assignable to 'never'` or `not assignable to 'IsClass'`.
  
  `module.toContainer()` now rejects a module with unbound dependencies at compile time, like `createContainer(module)` already did.
- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- ac478a2: Make the package easier to find and evaluate: a clearer npm description and keywords, and a README that opens with highlights and how it compares to alternatives.

## 1.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Minor Changes

- 9221852: Add `list()` annotations to haywire, allowing multiple bindings to contribute elements to a single array dependency (`list('multi')` providers contribute several elements at once).
- 3651dbf: Rename haywire APIs to clearer, less overloaded names. This is a breaking change:
  
  | Before | After |
  |--------|-------|
  | `Factory` | `ContainerFactory` |
  | `createFactory()` / `module.toFactory()` | `createContainerFactory()` / `module.toContainerFactory()` |
  | `factory.register(id, instance)` | `containerFactory.bindInstance(id, instance)` |
  | `AsyncContainer` | `Container` |
  | `optimisticSingletonScope` / `optimisticRequestScope` | `eagerSingletonScope` / `eagerRequestScope` |
  | `supplierScope` | `isolatedRequestScope` |
  | `withGenerator()` / `withAsyncGenerator()` / `withConstructorGenerator()` | `withFactory()` / `withAsyncFactory()` / `withConstructorFactory()` |
  | `id.lateBinding()` / `LateBinding<T>` / `id.annotations.lateBinding` | `id.deferred()` / `Deferred<T>` / `id.annotations.deferred` |
  
  `haywire-launcher` now requires the renamed `Container` type.

### Patch Changes

- f8cdb0e: Fix `identifier()` and other class-accepting APIs rejecting classes whose private constructor takes arguments. TypeScript strips private constructor parameters from emitted declarations, so the published types only accepted private constructors with no arguments. `Constructable` is now a hand-written declaration that ships as-is.
- 2ae16b8: Update READMEs to be more agent friendly
- b87bd62: Fixed typos in README and docstrings

## 0.1.8

### Patch Changes

- 2dfcf0d: Refactor dependencies to not require pnpmfile
- 9694f33: Bump dependencies

## 0.1.7

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin

## 0.1.6

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies

## 0.1.5

### Patch Changes

- e718f38: Update dependencies

## 0.1.4

### Patch Changes

- 19d5289: Fix missing test assertions
- 784035c: Ignore lint rules in test
- bcd9e61: Bump dependencies
- cbb9ef5: Replace type union with common alias
- 24d8e87: Enforce no-magic numbers/strings
- 1387a8c: Bump sonarjs eslint and fix/ignore issues
- c4af482: Enforce type-file coverage via explicit test suite

## 0.1.3

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 7d6f471: Add support for type-only exports to barrels
- 9b58c82: Bump typescript version
- 231acc9: Bump eslint import. Apply/ignore changes
- ff72123: Bump typescript eslint, apply/ignore rules

## 0.1.2

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file

## 0.1.1

### Patch Changes

- Fix badge links

## 0.1.0

### Minor Changes

- c2c0990: Distinguish abstract/private constructors in ids

### Patch Changes

- 3dc29d2: Update JSDoc
- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- cab8478: Include more types in export for container handling
- 9c786d0: Update dependencies
- 5984ed5: Add references to haywire-launcher
