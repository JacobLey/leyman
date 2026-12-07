<div style="text-align:center">

# haywire-launcher

Instantiate and execute your haywire-managed entry script in one line.

[![npm package](https://badge.fury.io/js/haywire-launcher.svg)](https://www.npmjs.com/package/haywire-launcher)
[![License](https://img.shields.io/npm/l/haywire-launcher.svg)](https://github.com/JacobLey/leyman/blob/main/tools/haywire-launcher/LICENSE)

</div>

An [entry script](https://www.npmjs.com/package/entry-script) is a class whose `main(argv)` runs when its file is the one Node started. When that class is built by a [haywire](https://www.npmjs.com/package/haywire) container, the obvious way to get it is to call `container.getAsync()` at the top level of the module. But then the container builds every dependency (and opens every connection) as soon as anything imports the file, which makes it impossible to mock dependencies in tests.

`haywire-launcher` exports one function, `launch()`, which returns an `EntryScript` subclass right away without touching the container. Only when the file runs as the entry point does it get your class from the container and call its `main()`. A container that can't provide the class is a type error, and with `dispose: true` the container is disposed once `main()` finishes.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/haywire-launcher/).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [launch](#launchcontainer-id-options)
- [Also See](#also-see)

## Install

```sh
npm i haywire-launcher haywire entry-script
```

`haywire` (`^2.0.0`) and `entry-script` (`^3.0.0 || ^4.0.0`) are required peer dependencies (not optional), so install them too. Node.js 24 or later; ESM only.

## Example

With the default `EntryScript` id (container must bind `EntryScript`):

<!-- twoslash
// @filename: container.ts
import EntryScript from 'entry-script';
import { bind, createContainer, createModule } from 'haywire';
class MyEntry extends EntryScript {}
export const myHaywireContainer = createContainer(createModule(bind(EntryScript).withFactory(() => new MyEntry())));
// @filename: index.ts
-->

```ts
import { launch } from 'haywire-launcher';
import { myHaywireContainer } from './container.js';

export default launch(myHaywireContainer);
```

With your own class (any class implementing the `Main` interface), or its id:

<!-- twoslash
// @filename: cli.ts
import type { Main } from 'entry-script';
export class MyCli implements Main {
    async main(argv: string[]): Promise<void> {}
}
// @filename: container.ts
import { bind, createContainer, createModule } from 'haywire';
import { MyCli } from './cli.js';
export const myHaywireContainer = createContainer(createModule(bind(MyCli).withConstructorFactory()));
// @filename: index.ts
-->

```ts
import { launch } from 'haywire-launcher';
import { MyCli } from './cli.js';
import { myHaywireContainer } from './container.js';

export default launch(myHaywireContainer, MyCli);
```

With an id, for a type that isn't a class:

<!-- twoslash
// @filename: container.ts
import type { Main } from 'entry-script';
import { bind, createContainer, createModule, identifier } from 'haywire';
const mainId = identifier<Main>();
export const myHaywireContainer = createContainer(createModule(bind(mainId).withInstance({ async main() {} })));
// @filename: index.ts
-->

```ts
import type { Main } from 'entry-script';
import { identifier } from 'haywire';
import { launch } from 'haywire-launcher';
import { myHaywireContainer } from './container.js';

// Import the real mainId from wherever it is defined in your project
const mainId = identifier<Main>();

export default launch(myHaywireContainer, mainId);
```

## Usage

`haywire-launcher` is an ESM module. It _must_ be `import`ed. To load from a CJS module, use dynamic import: `const { launch } = await import('haywire-launcher');`.

`launch()` returns its `EntryScript` subclass synchronously, and the container is only used when the script is executed as the entry point, so importing the file (from a test, say) builds nothing.

## API

### `launch(container, id?, options?)`

Returns an `EntryScript` subclass that, when invoked as the entry point, resolves the given id from the container and delegates execution to it.

**Parameters**

| Parameter         | Type                 | Default       | Description                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | -------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `container`       | `Container`          | —             | Required. A haywire container (from `createContainer()`, sync or async) that can provide the target instance.                                                                                                                                                                                                                                                                      |
| `id`              | `HaywireId` or class | `EntryScript` | Optional. The haywire id, or class, to request from the container. Must resolve to a type implementing `Main`.                                                                                                                                                                                                                                                                     |
| `options.dispose` | `boolean`            | `false`       | Optional. Dispose the container (`container.disposeAsync()`) once `main()` resolves or rejects, or when getting the id fails. Off by default, for a `main()` that returns while what it started (like a server) keeps running. The options are typed `LaunchOptions`. If disposing fails after `main()` rejected, rejects with a `SuppressedError` of both, as `await using` does. |

**Returns** `WrapperMain` (an `EntryScript` subclass), a class that can be exported as `default` and will be picked up by the `entry-script` lifecycle. Its members are static, so use it as the class itself, not an instance:

| Member          | Description                                                                                                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main(argv)`    | Gets the id from the container with `getAsync()` and calls its `main(argv)`. Called by `entry-script` when the module is the entry point.                                                            |
| `getOriginal()` | Gets the id from the container without calling `main`, to test the wiring. Typed as the id's type: the entry class's instance when launched with a class, `EntryScript` when launched without an id. |

Passing a container that cannot provide a binding for the given id, or an id whose type does not implement `Main`, is a compile-time error that says which, e.g. `Property 'error' is missing ... '{ error: "Error: the container has no binding for this id."; }'`.

<!-- twoslash
// @filename: container.ts
import EntryScript from 'entry-script';
import { bind, createContainer, createModule } from 'haywire';
class MyEntry extends EntryScript {}
export const myHaywireContainer = createContainer(createModule(bind(EntryScript).withFactory(() => new MyEntry())));
// @filename: index.ts
-->

```ts
import { launch } from 'haywire-launcher';
import { myHaywireContainer } from './container.js';

// Container must have a binding for EntryScript
export default launch(myHaywireContainer);
```

## Also See

- [`haywire`](https://www.npmjs.com/package/haywire) — the type-safe dependency injection library used to build containers
- [`entry-script`](https://www.npmjs.com/package/entry-script) — the base class that controls entry point execution
