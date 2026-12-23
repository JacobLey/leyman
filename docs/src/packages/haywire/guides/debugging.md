---
description: Read Haywire's container and request errors, and draw a container's dependency graph with describe() and toMermaid().
---

# Debugging

## Reading type errors

Most type errors say what is wrong in an `error` property, e.g. `"Error: an output is already bound. Use replaceBinding() on a module to swap it."`. Creating a container from a module with unbound dependencies also names them, each as the type its provider receives and its `.named()` name:

```sh
... parameter of type '{ missingDependencies: [type: string, named: "dbUrl"] | [type: Logger, named: null];
error: "Error: some dependencies have no binding. Add bindings for them before creating a container."; } & Module<...>'.
```

To the types, a second binding for one id looks the same as a binding for another id of the same type and name, so the message above suggests `replaceBinding()` for both. When the two ids are meant to differ, give each its own [`.named()`](/packages/haywire/getting-started#ids) name.

A few checks have no argument to attach a message to, such as `identifier<unknown>()`. Those fail with "Expected 1 arguments", naming a parameter called `invalidInput`. [Why Haywire](/packages/haywire/why#how-the-checks-work) shows how they work.

## Reading check errors

Types catch most wiring mistakes, and [`container.check()`](/packages/haywire/guides/testing#check-the-container) catches the rest. Its errors name the bindings involved, not only the id that failed.

A missing binding lists each binding that depends on it:

```sh
Providers missing for container: DB_URL (needed by Database, MigrationRunner)
```

A binding that allows `null` or `undefined` doesn't satisfy a dependency that doesn't, so it is named too:

```sh
Providers missing for container: DB_URL (only bound as DB_URL(nullable), needed by Database)
```

Two mistakes are refused with a `TypeError` as soon as the binding is declared: an id created by another installed copy of Haywire, which this one doesn't know, and an `undefined` dependency, usually a class imported from a module that imports this one.

A [sync supplier](/packages/haywire/guides/suppliers#sync-suppliers-of-async-values) of a value that can't be built synchronously names the binding that declares the supplier, and the chain of dependencies down to the async binding:

```sh
Binding has dependency on synchronous supplier that must be async: [output id: Repository, dependency supplier id: Repository(supplier(sync)), needed by: Handler, async: Repository->Database]
```

Here `Handler` depends on `identifier(Repository).supplier()`, and `Repository` depends on `Database`, which has an async provider. Make the supplier async, or make `Database` an [eager singleton](/packages/haywire/guides/scopes) so it is ready before the supplier is called.

## Reading request errors

When a provider returns a value its id doesn't allow, like `null` for an id that isn't `.nullable()`, the error names the path from the id you requested to the binding that failed. Each id is shown as its dependent declared it:

```sh
Null value returned for non-nullable provider: Config (requested via App -> Repo(supplier(sync)) -> Config)
```

A provider that throws is reported the same way, with what it threw kept as the error's `cause`:

```sh
HaywireProviderError: Provider for DB_URL failed (requested via App -> Database -> DB_URL): DB_URL is missing
```

There is no path when the failing id is the one requested. [Eager](/packages/haywire/guides/scopes) values are created at the start of a request, or by `preload()`, so their path starts at the eager binding. A failing singleton is shared by every request waiting for it, so they all get the path of the request that started creating it.

## Drawing the dependency graph

`container.toMermaid()` returns the container's bindings as a [Mermaid](https://mermaid.js.org/) flowchart, which GitHub, GitLab and most Markdown editors render:

```ts
import { bind, createContainer, createModule, identifier, singletonScope } from 'haywire';

class Database {
    constructor(private readonly url: string) {}
}
class Repository {
    constructor(private readonly database: Database) {}
}
class Handler {
    constructor(private readonly repository: () => Repository) {}
}
const dbUrlId = identifier<string>().named('dbUrl');
// ---cut---
const container = createContainer(
    createModule(bind(dbUrlId).withInstance('postgres://localhost/app'))
        .addBinding(
            bind(Database)
                .withDependencies([dbUrlId])
                .withConstructorProvider()
                .scoped(singletonScope)
        )
        .addBinding(bind(Repository).withDependencies([Database]).withConstructorProvider())
        .addBinding(
            bind(Handler)
                .withDependencies([identifier(Repository).supplier()])
                .withConstructorProvider()
        )
);

console.log(container.toMermaid());
```

```sh
flowchart LR
    b0["haywire-id(named: dbUrl)<br/>eager-singleton"]
    b1["Database<br/>singleton"]
    b2["Repository<br/>transient"]
    b3["Handler<br/>transient"]
    b1 --> b0
    b2 --> b1
    b3 -. supplier .-> b2
```

Each node is a binding, labeled with its id and [scope](/packages/haywire/guides/scopes), and `async` if its provider is. The bindings of a [list](/packages/haywire/guides/lists) share its id, so each is also numbered in list order, as `binding 1 of 2`. Arrows point from a binding to its dependencies, dotted for suppliers and deferred dependencies, which aren't built before the binding. A dependency with no binding gets a dashed red node, since `toMermaid()` doesn't check the container: it can draw a container that fails `check()`.

For your own output, `container.describe()` returns the same information as data:

```ts
import { bind, createContainer, createModule } from 'haywire';

class Logger {}
const container = createContainer(createModule(bind(Logger).withConstructorFactory()));
// ---cut---
for (const binding of container.describe().bindings) {
    console.log(
        binding.outputId.toString(),
        binding.scope.description,
        binding.dependencies.map(({ id }) => id.toString())
    );
}
```

Each binding has its `outputId`, `scope`, whether it is `async`, and its `dependencies` in provider order. Each dependency has the `id` it was declared with, and the `providers` that satisfy it: one per element for a [list](/packages/haywire/guides/lists), and none when it is missing.

### Container factories

A [container factory](/packages/haywire/guides/runtime-values) has `describe()` and `toMermaid()` too, describing the containers it creates. Ids still to be bound with `bindInstance()` are marked `unbound` (and `scope` and `async` don't apply to them), and `toMermaid()` draws them with a dashed border. Binding one keeps its place in the description:

```ts
import { bind, createContainerFactory, createModule, identifier } from 'haywire';

interface IncomingRequest {
    url: string;
}
const requestId = identifier<IncomingRequest>('Request');
class RequestHandler {
    constructor(private readonly request: IncomingRequest) {}
}
// ---cut---
const factory = createContainerFactory(
    createModule(bind(RequestHandler).withDependencies([requestId]).withConstructorProvider())
);

console.log(factory.toMermaid());
```

```sh
flowchart LR
    b0["RequestHandler<br/>transient"]
    b1["Request<br/>bindInstance()"]:::unbound
    b0 --> b1
    classDef unbound stroke-dasharray:4
```
