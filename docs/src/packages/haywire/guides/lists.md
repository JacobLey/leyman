---
description: Collect many independent bindings, like plugins or middleware, into one array.
---

# Lists

Most ids have exactly one binding. To let many independent bindings contribute to one collection, such as plugins or middleware, mark the id with `.list()`. Every binding for it is collected into an array:

```ts
import { bind, createContainer, createModule, identifier } from 'haywire';

interface Plugin {
    name: string;
}
const pluginId = identifier<Plugin>().list();

class PluginRunner {
    constructor(public readonly plugins: Plugin[]) {}
}

const container = createContainer(
    createModule(bind(pluginId).withFactory(() => ({ name: 'logging' })))
        // Adding more bindings to a list is allowed
        .addBinding(bind(pluginId).withFactory(() => ({ name: 'metrics' })))
        .addBinding(bind(PluginRunner).withDependencies([pluginId]).withConstructorProvider())
);

container.get(pluginId); // [{ name: 'logging' }, { name: 'metrics' }]
```

Each `list()` binding's provider returns one element. To contribute several, or none, bind with `.list('multi')` and return an array:

```ts
import { bind, identifier } from 'haywire';

interface Plugin {
    name: string;
}
const pluginId = identifier<Plugin>().list();
// ---cut---
bind(pluginId.list('multi')).withFactory(() => [{ name: 'auth' }, { name: 'cache' }]);
```

`list()` and `list('multi')` bindings for the same id are collected together, and depending on either resolves the whole list.

## Things to know

- Elements come in the order their bindings were added: `addBinding()` appends, `mergeModule(other)` puts `other`'s bindings after this module's, and a container factory's `bindInstance()` elements follow the module's, in the order they were bound. A `list('multi')` binding's elements keep the order its provider returned them in.
- `nullable()` and `undefinable()` apply to each element. A list can only be depended on as non-null if every binding is non-null, so one `.nullable()` binding makes the whole list nullable. The value of each element is checked too, so an unexpected `null` in a list throws.
- A nullable `list('multi')` provider that returns `null` contributes one `null` element, and likewise for `undefined`. Return `[]` to contribute nothing.
- The same binding added more than once, for example through two merged modules, is included once. Separate bindings are always included, even if they return equal values.
- Lists work with [scopes](/packages/haywire/guides/scopes), [suppliers](/packages/haywire/guides/suppliers) and [deferred ids](/packages/haywire/guides/circular-dependencies). Each binding in the list is scoped on its own.
- [`replaceBinding()`](/packages/haywire/guides/testing#replacing-bindings) replaces every binding in the list.
- A [container factory](/packages/haywire/guides/runtime-values) can `bindInstance()` a list id several times, each adding to the elements bound in the module. Each must satisfy everything that depends on the list.
