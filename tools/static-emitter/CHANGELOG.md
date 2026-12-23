# Change Log

## 4.1.5

### Patch Changes

- 611118b: The description on npm, and the first line of the README, say what the package does and what for.
- d5b7922: `on()`, `once()` and `next()` with a signal leave nothing on it once their listener is gone. Each call used to leave an abort listener behind until the signal aborted, so a loop of `next()` with a signal that lives as long as the process kept growing, and got slower with every call: 20,000 of them took 40 seconds, and now take 20 milliseconds.

## 4.1.4

### Patch Changes

- 77302b5: `dispatchEvent(new TypedCustomEvent('name'))` without a detail checks the event against `name`'s detail type: it type-checks when that detail accepts `null` (the detail it is dispatched with) and is an error otherwise. The detail was inferred as the union of every declared event's detail, so the call was rejected even for an event whose detail accepts `null`, and an error for a required detail named the wrong types.

## 4.1.3

### Patch Changes

- 7ea0670: README: the types need TypeScript's `dom` lib, since `@types/node` doesn't declare `EventInit`, `CustomEventInit` or `AddEventListenerOptions` globally.
- 358ae13: Type-check the README's examples against the package's types.
- b2950ed: The types compile with only `@types/node`, without the `dom` lib or `skipLibCheck`. They named `EventInit`, `CustomEventInit` and `AddEventListenerOptions`, which only the `dom` lib declares globally, and now reach the same types through `Event`, `CustomEvent` and `EventTarget`.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 4.1.2

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 4.1.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.

## 4.1.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

## 4.0.1

### Patch Changes

- df4726e: The event map can be an `interface`: `EventMap` is now `object` rather than `Record<string, unknown>`.
- 920cd66: Document that event maps must be type aliases rather than interfaces, how `null` and `undefined` details differ when emitting, and the runtime requirements.

## 4.0.0

### Major Changes

- 4ebf66d: Redesign as thin, typed subclasses of the native `EventTarget`/`Event`/`CustomEvent`.
  
  - Events are declared only via the class generic. The `events` symbol and `[events]` property declarations are removed.
  - `on()`/`once()` return an unsubscribe function and accept `{ signal }`. `off()`, `addListener()` and `removeListener()` are removed.
  - Every `on()`/`once()` call registers a new listener, even when the same function is already registered.
  - New `next(type, { signal })` resolves with the detail of the next occurrence of an event.
  - `emit()` returns `void`, and its detail may be omitted when the detail type accepts `undefined`.
  - Symbol event names are no longer supported.
  - `CustomEvent` is renamed to `TypedCustomEvent` (sub-path `static-emitter/typed-custom-event`), and an `undefined` detail is no longer coerced to `null`.
  - `StaticEventTarget`, `TypedEvent` and `TypedCustomEvent` are now real subclasses, rather than type-only casts of the native classes.
  - Helper types (`EventMap`, `EventOf`, `DetailListener`, etc.) are exported.

## 3.0.1

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.

## 3.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Patch Changes

- 2ae16b8: Update READMEs to be more agent friendly

## 2.0.9

### Patch Changes

- 9694f33: Bump dependencies

## 2.0.8

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin

## 2.0.7

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies

## 2.0.6

### Patch Changes

- e718f38: Update dependencies

## 2.0.5

### Patch Changes

- bcd9e61: Bump dependencies
- 1387a8c: Bump sonarjs eslint and fix/ignore issues
- c4af482: Enforce type-file coverage via explicit test suite

## 2.0.4

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 7d6f471: Add support for type-only exports to barrels
- 9b58c82: Bump typescript version
- ff72123: Bump typescript eslint, apply/ignore rules

## 2.0.3

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file

## 2.0.2

### Patch Changes

- 3dc29d2: Update JSDoc
- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies

## 2.0.0

### Changed

Static Emitter now is based off of `EventTarget` for environment-agnostic usage.

`EventTarget` itself only allow `string` for event names, and have a smaller set of native methods. It also requires every event that is emitted extend the `Event` class.

The exports have been split into a two classes:

- A type-only extension `StaticEventTarget` that _is_ `EventTarget` with support for type constraints on events.
- An extension of `StaticEventTarget`, `StaticEmitter` which includes the type constraints, as well as some lightweight helper methods for more "EventEmitter"-esque syntax with symbol support, and non-`Event` bodies. `StaticEmitter` is now a separate class from `EventTarget`, not just a type cast.

Declaring event structure has also been updated. There are now two methods for implementing.

The first is similar to original implementation, of explicitly declaring the `events` property of the emitter.

```ts
import { events, StaticEmitter } from "static-emitter";

class MyEmitter extends StaticEmitter {
  declare [events]: {
    foo: 123;
  };
}

new MyEmitter().emit("foo", 123);
```

Note that the attributes are no longer arrays, as `EventTarget` does not allow for arbitrary lengths of events.

The second is passing the event syntax via generic parameters. This can be done either when extending the class, or when instantiating the class directly.

```ts
import { StaticEmitter } from "static-emitter";

new StaticEmitter<{ foo: 123 }>().on("foo", (data: 123) =>
  console.log("My Data", data)
);
```

`StaticEventTarget` follows the same patterns.
